import type { Express } from "express";
import { z } from "zod";
import { pool } from "../db/pool.js";
import { books, requireAdmin, requireAuth, type AuthedRequest } from "../http/auth.js";
import { hashPassword, hashSessionToken, newSessionToken, verifyPassword } from "../http/password.js";
import { sanitizePermissions, STAFF_PERMISSIONS } from "../http/permissions.js";
import { validateBody } from "../http/validate.js";
import { isoDateFromDb, toISODate } from "../domain/dates.js";
import { formatRupees, rupeesToPaise } from "../domain/money.js";
import { renderTextPdf } from "../domain/pdf.js";
import { computeNextDueOn, effectiveSchedule } from "../domain/schedule.js";
import { saveUserAutopaySchedule, scheduleError } from "../domain/userSchedule.js";
import { generateInAppReminders } from "../reminders/generate.js";
import { env } from "../env.js";
import {
  confirmRazorpayMandate,
  createRazorpayRegistrationLink,
  startRazorpayMandateRegistration,
  syncRazorpayMandate
} from "../razorpay/mandate.js";
import { adjustQueuedAttemptsAfterManualRepayment } from "../collections/engine.js";

const DateString = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const Rupees = z.number().positive();

function booksOf(req: AuthedRequest) {
  return { userId: req.auth!.booksUserId, businessId: req.auth!.businessId, actorId: req.auth!.userId };
}

async function loanOutstanding(loanId: string): Promise<number> {
  const totals = await pool.query(
    `select coalesce(sum(amount_paise),0) as total
       from ledger_entries
      where loan_id=$1 and deleted_at is null`,
    [loanId]
  );
  return Number(totals.rows[0].total);
}

async function ownLoan(loanId: string, userId: string, businessId: string) {
  const r = await pool.query(
    `select l.*, p.name as party_name, p.phone as party_phone
       from loans l
       join parties p on p.id = l.party_id
      where l.id=$1 and l.user_id=$2 and l.business_id=$3`,
    [loanId, userId, businessId]
  );
  return r.rows[0] ?? null;
}

function signedAmount(entryType: string, paise: number, direction?: "increase" | "decrease") {
  if (entryType === "repayment") return -Math.abs(paise);
  if (entryType === "adjustment" && direction === "decrease") return -Math.abs(paise);
  return Math.abs(paise);
}

export function registerFeatureRoutes(app: Express) {
  app.post(
    "/auth/login",
    validateBody(z.object({ identifier: z.string().min(3), password: z.string().min(1) })),
    async (req, res) => {
      const { identifier, password } = req.body as { identifier: string; password: string };
      const key = identifier.trim();
      const r = await pool.query(
        `select id, name, role, status, password_hash, permissions
           from users
          where lower(email)=lower($1) or phone=$1
          limit 1`,
        [key]
      );
      const user = r.rows[0];
      if (!user || !verifyPassword(password, user.password_hash)) {
        return res.status(401).json({ error: "invalid_login" });
      }
      if (user.role === "user") {
        return res.status(403).json({ error: "borrowers_do_not_login" });
      }
      if (user.status !== "active") return res.status(403).json({ error: "user_disabled" });

      const token = newSessionToken();
      const expires = new Date(Date.now() + 14 * 24 * 60 * 60 * 1000);
      await pool.query(`insert into sessions(user_id, token_hash, expires_at) values ($1,$2,$3)`, [
        user.id,
        hashSessionToken(token),
        expires.toISOString()
      ]);
      res.json({
        token,
        user: {
          id: user.id,
          name: user.name,
          role: user.role,
          permissions: user.permissions ?? []
        }
      });
    }
  );

  app.post("/auth/logout", requireAuth, async (req: AuthedRequest, res) => {
    await pool.query(`delete from sessions where id=$1`, [req.auth!.sessionId]);
    res.json({ ok: true });
  });

  app.get("/parties", requireAuth, books("parties"), async (req: AuthedRequest, res) => {
    const { userId, businessId } = booksOf(req);
    const q = typeof req.query.q === "string" ? req.query.q.trim() : "";
    const params: unknown[] = [userId, businessId];
    let filter = "";
    if (q) {
      params.push(`%${q}%`);
      filter = `and (p.name ilike $3 or coalesce(p.phone,'') ilike $3)`;
    }
    const r = await pool.query(
      `select p.id, p.name, p.phone, p.created_at,
              count(l.id)::int as loan_count,
              coalesce(sum(t.total),0) as outstanding_paise
         from parties p
         left join loans l on l.party_id = p.id and l.business_id = p.business_id
         left join (
           select loan_id, sum(amount_paise) as total
             from ledger_entries
            where deleted_at is null
            group by loan_id
         ) t on t.loan_id = l.id
        where p.user_id=$1 and p.business_id=$2 ${filter}
        group by p.id
        order by p.name asc
        limit 300`,
      params
    );
    res.json({ parties: r.rows });
  });

  app.put(
    "/parties/:partyId",
    requireAuth,
    books("parties"),
    validateBody(z.object({ name: z.string().min(1), phone: z.string().min(5).optional().nullable() })),
    async (req: AuthedRequest, res) => {
      const { userId, businessId } = booksOf(req);
      const { partyId } = req.params;
      const body = req.body as { name: string; phone?: string | null };
      const r = await pool.query(
        `update parties set name=$4, phone=$5
          where id=$1 and user_id=$2 and business_id=$3
          returning id, name, phone, created_at`,
        [partyId, userId, businessId, body.name, body.phone ?? null]
      );
      if (!r.rowCount) return res.status(404).json({ error: "party_not_found" });
      res.json({ party: r.rows[0] });
    }
  );

  app.post(
    "/loans/:loanId/entries",
    requireAuth,
    books("ledger"),
    validateBody(
      z.object({
        entry_type: z.enum(["disbursement", "repayment", "adjustment"]),
        amount_rupees: Rupees,
        direction: z.enum(["increase", "decrease"]).optional(),
        occurred_on: DateString,
        note: z.string().max(500).optional()
      })
    ),
    async (req: AuthedRequest, res) => {
      const { userId, businessId, actorId } = booksOf(req);
      const { loanId } = req.params;
      const loan = await ownLoan(loanId, userId, businessId);
      if (!loan) return res.status(404).json({ error: "loan_not_found" });
      if (loan.status !== "active") return res.status(400).json({ error: "loan_closed" });
      const b = req.body as {
        entry_type: "disbursement" | "repayment" | "adjustment";
        amount_rupees: number;
        direction?: "increase" | "decrease";
        occurred_on: string;
        note?: string;
      };
      const amount = signedAmount(b.entry_type, rupeesToPaise(b.amount_rupees), b.direction);
      if (amount === 0) return res.status(400).json({ error: "amount_too_small" });
      const client = await pool.connect();
      try {
        await client.query("begin");
        const inserted = await client.query(
          `insert into ledger_entries(loan_id, entry_type, amount_paise, occurred_on, note)
           values ($1,$2,$3,$4,$5)
           returning id, entry_type, amount_paise, occurred_on::text as occurred_on, note, created_at`,
          [loanId, b.entry_type, amount, b.occurred_on, b.note ?? null]
        );
        const entry = inserted.rows[0];
        await client.query(
          `insert into ledger_audit(entry_id, loan_id, action, actor_user_id, after_json)
           values ($1,$2,'create',$3,$4::jsonb)`,
          [entry.id, loanId, actorId, JSON.stringify(entry)]
        );
        await client.query("commit");
        let autopay_adjustment: { adjusted: number; dueOn?: string; remaining?: number } | null = null;
        if (b.entry_type === "repayment") {
          autopay_adjustment = await adjustQueuedAttemptsAfterManualRepayment(loanId, b.occurred_on);
        }
        res.status(201).json({ entry, autopay_adjustment });
      } catch (e) {
        await client.query("rollback");
        throw e;
      } finally {
        client.release();
      }
    }
  );

  app.put(
    "/ledger/:entryId",
    requireAuth,
    books("ledger"),
    validateBody(
      z.object({
        amount_rupees: Rupees,
        direction: z.enum(["increase", "decrease"]).optional(),
        occurred_on: DateString,
        note: z.string().max(500).optional().nullable()
      })
    ),
    async (req: AuthedRequest, res) => {
      const { userId, businessId, actorId } = booksOf(req);
      const { entryId } = req.params;
      const found = await pool.query(
        `select e.*, l.user_id, l.business_id, l.status
           from ledger_entries e
           join loans l on l.id = e.loan_id
          where e.id=$1 and e.deleted_at is null`,
        [entryId]
      );
      const entry = found.rows[0];
      if (!entry || entry.user_id !== userId || entry.business_id !== businessId) {
        return res.status(404).json({ error: "entry_not_found" });
      }
      if (entry.status !== "active") return res.status(400).json({ error: "loan_closed" });
      if (entry.payment_attempt_id) return res.status(400).json({ error: "autopay_entry_locked" });
      const b = req.body as {
        amount_rupees: number;
        direction?: "increase" | "decrease";
        occurred_on: string;
        note?: string | null;
      };
      const amount = signedAmount(entry.entry_type, rupeesToPaise(b.amount_rupees), b.direction ?? (Number(entry.amount_paise) < 0 ? "decrease" : "increase"));
      if (amount === 0) return res.status(400).json({ error: "amount_too_small" });
      const before = {
        amount_paise: Number(entry.amount_paise),
        occurred_on: String(entry.occurred_on).slice(0, 10),
        note: entry.note
      };
      const updated = await pool.query(
        `update ledger_entries
            set amount_paise=$2, occurred_on=$3, note=$4, updated_at=now()
          where id=$1
          returning id, loan_id, entry_type, amount_paise, occurred_on::text as occurred_on, note`,
        [entryId, amount, b.occurred_on, b.note ?? null]
      );
      await pool.query(
        `insert into ledger_audit(entry_id, loan_id, action, actor_user_id, before_json, after_json)
         values ($1,$2,'update',$3,$4::jsonb,$5::jsonb)`,
        [entryId, entry.loan_id, actorId, JSON.stringify(before), JSON.stringify(updated.rows[0])]
      );
      res.json({ entry: updated.rows[0] });
    }
  );

  app.delete("/ledger/:entryId", requireAuth, books("ledger"), async (req: AuthedRequest, res) => {
    const { userId, businessId, actorId } = booksOf(req);
    const { entryId } = req.params;
    const found = await pool.query(
      `select e.id, e.loan_id, e.entry_type, e.amount_paise, e.occurred_on, e.note, e.payment_attempt_id, l.user_id, l.business_id, l.status
         from ledger_entries e
         join loans l on l.id = e.loan_id
        where e.id=$1 and e.deleted_at is null`,
      [entryId]
    );
    const entry = found.rows[0];
    if (!entry || entry.user_id !== userId || entry.business_id !== businessId) {
      return res.status(404).json({ error: "entry_not_found" });
    }
    if (entry.status !== "active") return res.status(400).json({ error: "loan_closed" });
    if (entry.payment_attempt_id) return res.status(400).json({ error: "autopay_entry_locked" });
    await pool.query(`update ledger_entries set deleted_at=now(), updated_at=now() where id=$1`, [entryId]);
    await pool.query(
      `insert into ledger_audit(entry_id, loan_id, action, actor_user_id, before_json)
       values ($1,$2,'delete',$3,$4::jsonb)`,
      [entryId, entry.loan_id, actorId, JSON.stringify(entry)]
    );
    res.json({ ok: true });
  });

  app.get("/loans/:loanId/audit", requireAuth, books("ledger"), async (req: AuthedRequest, res) => {
    const { userId, businessId } = booksOf(req);
    const loan = await ownLoan(req.params.loanId, userId, businessId);
    if (!loan) return res.status(404).json({ error: "loan_not_found" });
    const r = await pool.query(
      `select a.id, a.action, a.before_json, a.after_json, a.created_at, u.name as actor_name
         from ledger_audit a
         left join users u on u.id = a.actor_user_id
        where a.loan_id=$1
        order by a.created_at desc
        limit 100`,
      [loan.id]
    );
    res.json({ audit: r.rows });
  });

  app.post("/loans/:loanId/close", requireAuth, books("loans"), async (req: AuthedRequest, res) => {
    const { userId, businessId } = booksOf(req);
    const loan = await ownLoan(req.params.loanId, userId, businessId);
    if (!loan) return res.status(404).json({ error: "loan_not_found" });
    if (loan.status === "closed") return res.json({ loan: { id: loan.id, status: "closed" } });
    const outstanding = await loanOutstanding(loan.id);
    if (outstanding > 0) {
      return res.status(400).json({ error: "loan_still_outstanding", outstanding_paise: outstanding });
    }
    await pool.query(`update loans set status='closed' where id=$1`, [loan.id]);
    res.json({ loan: { id: loan.id, status: "closed" } });
  });

  app.get("/loans/:loanId/statement.pdf", requireAuth, books("ledger"), async (req: AuthedRequest, res) => {
    const { userId, businessId } = booksOf(req);
    const loan = await ownLoan(req.params.loanId, userId, businessId);
    if (!loan) return res.status(404).json({ error: "loan_not_found" });
    const biz = await pool.query(`select name, gstin, address from businesses where id=$1`, [businessId]);
    const entries = await pool.query(
      `select occurred_on::text as occurred_on, entry_type, amount_paise, note
         from ledger_entries
        where loan_id=$1 and deleted_at is null
        order by occurred_on asc, created_at asc`,
      [loan.id]
    );
    const outstanding = await loanOutstanding(loan.id);
    const cfg = await pool.query(
      `select autopay_frequency, autopay_day_of_week, autopay_day_of_month
         from user_interest_config where user_id=$1`,
      [userId]
    );
    const schedule = effectiveSchedule({
      frequency: loan.frequency,
      start_date: isoDateFromDb(loan.start_date),
      day_of_week: loan.day_of_week,
      day_of_month: loan.day_of_month,
      autopay_frequency: cfg.rows[0]?.autopay_frequency,
      autopay_day_of_week: cfg.rows[0]?.autopay_day_of_week == null ? null : Number(cfg.rows[0].autopay_day_of_week),
      autopay_day_of_month: cfg.rows[0]?.autopay_day_of_month == null ? null : Number(cfg.rows[0].autopay_day_of_month)
    });
    const debitDay =
      schedule.frequency === "weekly" ? `weekday ${schedule.day_of_week}` : `day ${schedule.day_of_month} of the month`;
    const business = biz.rows[0];
    const lines = [
      business?.name ?? "FinanceApp",
      business?.gstin ? `GSTIN ${business.gstin}` : "",
      business?.address ?? "",
      "",
      "Loan statement",
      `Party: ${loan.party_name}${loan.party_phone ? ` (${loan.party_phone})` : ""}`,
      `Frequency: ${schedule.frequency} (${debitDay})    Installment: ${formatRupees(Number(loan.fixed_installment_paise))}`,
      `Status: ${loan.status}    Outstanding: ${formatRupees(outstanding)}`,
      "",
      "Date        Type            Amount          Note",
      ...entries.rows.map((e) => {
        const date = String(e.occurred_on).slice(0, 10).padEnd(12);
        const type = String(e.entry_type).padEnd(16);
        const amt = formatRupees(Number(e.amount_paise)).padEnd(16);
        return `${date}${type}${amt}${e.note ?? ""}`;
      }),
      "",
      `Outstanding ${formatRupees(outstanding)}`
    ].filter((line) => line !== undefined);
    const pdf = renderTextPdf(lines);
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `attachment; filename="statement-${String(loan.id).slice(0, 8)}.pdf"`);
    res.send(pdf);
  });

  app.get("/reminders", requireAuth, books("reminders"), async (req: AuthedRequest, res) => {
    const { userId, businessId } = booksOf(req);
    await generateInAppReminders(new Date());
    const status = req.query.status === "read" ? "read" : req.query.status === "all" ? null : "open";
    const params: unknown[] = [userId, businessId];
    let where = `where r.user_id=$1 and (l.id is null or l.business_id=$2)`;
    if (status) {
      params.push(status);
      where += ` and r.status=$3`;
    }
    const r = await pool.query(
      `select r.id, r.loan_id, r.kind, r.message, r.channel, r.status, r.due_on::text as due_on, r.created_at, r.read_at
         from reminders r
         left join loans l on l.id = r.loan_id
        ${where}
        order by r.created_at desc
        limit 200`,
      params
    );
    res.json({ reminders: r.rows });
  });

  app.post("/reminders/:id/read", requireAuth, books("reminders"), async (req: AuthedRequest, res) => {
    const { userId } = booksOf(req);
    const r = await pool.query(
      `update reminders set status='read', read_at=now()
        where id=$1 and user_id=$2
        returning id, status`,
      [req.params.id, userId]
    );
    if (!r.rowCount) return res.status(404).json({ error: "reminder_not_found" });
    res.json({ reminder: r.rows[0] });
  });

  app.get("/reports/summary", requireAuth, books("reports"), async (req: AuthedRequest, res) => {
    const { userId, businessId } = booksOf(req);
    const today = toISODate(new Date());
    const from = typeof req.query.from === "string" && DateString.safeParse(req.query.from).success ? req.query.from : `${today.slice(0, 8)}01`;
    const to = typeof req.query.to === "string" && DateString.safeParse(req.query.to).success ? req.query.to : today;
    const partyId =
      typeof req.query.party_id === "string" && z.string().uuid().safeParse(req.query.party_id).success
        ? req.query.party_id
        : null;
    const params: unknown[] = [userId, businessId, from, to];
    let partyFilter = "";
    if (partyId) {
      params.push(partyId);
      partyFilter = `and p.id=$${params.length}`;
    }
    const rows = await pool.query(
      `select p.id as party_id, p.name as party_name,
              coalesce(sum(case when e.entry_type='disbursement' then e.amount_paise else 0 end),0) as given_paise,
              coalesce(sum(case when e.entry_type='repayment' then -e.amount_paise else 0 end),0) as received_paise,
              coalesce(sum(case when e.entry_type in ('interest','late_fee') then e.amount_paise else 0 end),0) as interest_paise,
              coalesce(sum(case when e.entry_type='adjustment' then e.amount_paise else 0 end),0) as adjustment_paise
         from parties p
         left join loans l on l.party_id=p.id
         left join ledger_entries e
           on e.loan_id=l.id
          and e.deleted_at is null
          and e.occurred_on between $3 and $4
        where p.user_id=$1 and p.business_id=$2 ${partyFilter}
        group by p.id
        order by p.name asc`,
      params
    );
    const outstandingParams: unknown[] = [userId, businessId];
    let outstandingParty = "";
    if (partyId) {
      outstandingParams.push(partyId);
      outstandingParty = `and p.id=$${outstandingParams.length}`;
    }
    const outstanding = await pool.query(
      `select p.id as party_id,
              coalesce(sum(e.amount_paise),0) as outstanding_paise
         from parties p
         left join loans l on l.party_id=p.id
         left join ledger_entries e on e.loan_id=l.id and e.deleted_at is null
        where p.user_id=$1 and p.business_id=$2 ${outstandingParty}
        group by p.id`,
      outstandingParams
    );
    const outstandingByParty = new Map(outstanding.rows.map((r) => [r.party_id, Number(r.outstanding_paise)]));
    const parties = rows.rows.map((r) => ({
      ...r,
      given_paise: Number(r.given_paise),
      received_paise: Number(r.received_paise),
      interest_paise: Number(r.interest_paise),
      adjustment_paise: Number(r.adjustment_paise),
      outstanding_paise: outstandingByParty.get(r.party_id) ?? 0
    }));
    const totals = parties.reduce(
      (acc, r) => {
        acc.given_paise += r.given_paise;
        acc.received_paise += r.received_paise;
        acc.interest_paise += r.interest_paise;
        acc.adjustment_paise += r.adjustment_paise;
        acc.outstanding_paise += r.outstanding_paise;
        return acc;
      },
      { given_paise: 0, received_paise: 0, interest_paise: 0, adjustment_paise: 0, outstanding_paise: 0 }
    );
    res.json({ from, to, parties, totals });
  });

  app.get("/businesses", requireAuth, books("businesses"), async (req: AuthedRequest, res) => {
    const { userId } = booksOf(req);
    const r = await pool.query(
      `select id, name, gstin, address, created_at
         from businesses
        where owner_user_id=$1
        order by created_at asc`,
      [userId]
    );
    res.json({ businesses: r.rows, active_business_id: req.auth!.businessId });
  });

  app.post(
    "/businesses",
    requireAuth,
    books("businesses"),
    validateBody(
      z.object({
        name: z.string().min(1),
        gstin: z.string().max(20).optional().nullable(),
        address: z.string().max(400).optional().nullable()
      })
    ),
    async (req: AuthedRequest, res) => {
      const { userId } = booksOf(req);
      const b = req.body as { name: string; gstin?: string | null; address?: string | null };
      const r = await pool.query(
        `insert into businesses(owner_user_id, name, gstin, address)
         values ($1,$2,$3,$4)
         returning id, name, gstin, address, created_at`,
        [userId, b.name, b.gstin ?? null, b.address ?? null]
      );
      res.status(201).json({ business: r.rows[0] });
    }
  );

  app.post("/businesses/:businessId/activate", requireAuth, books("businesses"), async (req: AuthedRequest, res) => {
    const { userId, actorId } = booksOf(req);
    const ok = await pool.query(`select id from businesses where id=$1 and owner_user_id=$2`, [
      req.params.businessId,
      userId
    ]);
    if (!ok.rowCount) return res.status(404).json({ error: "business_not_found" });
    await pool.query(`update users set active_business_id=$2 where id=$1`, [actorId, req.params.businessId]);
    res.json({ active_business_id: req.params.businessId });
  });

  app.get("/items", requireAuth, books("inventory"), async (req: AuthedRequest, res) => {
    const { businessId } = booksOf(req);
    const r = await pool.query(
      `select id, name, sku, unit, gst_rate_percent, price_paise, stock_qty, updated_at
         from items
        where business_id=$1
        order by name asc`,
      [businessId]
    );
    res.json({ items: r.rows });
  });

  app.post(
    "/items",
    requireAuth,
    books("inventory"),
    validateBody(
      z.object({
        name: z.string().min(1),
        sku: z.string().max(40).optional().nullable(),
        unit: z.string().min(1).max(20).default("pcs"),
        gst_rate_percent: z.number().min(0).max(100),
        price_rupees: z.number().min(0),
        stock_qty: z.number().min(0)
      })
    ),
    async (req: AuthedRequest, res) => {
      const { businessId } = booksOf(req);
      const b = req.body as {
        name: string;
        sku?: string | null;
        unit: string;
        gst_rate_percent: number;
        price_rupees: number;
        stock_qty: number;
      };
      const r = await pool.query(
        `insert into items(business_id, name, sku, unit, gst_rate_percent, price_paise, stock_qty)
         values ($1,$2,$3,$4,$5,$6,$7)
         returning *`,
        [businessId, b.name, b.sku ?? null, b.unit, b.gst_rate_percent, rupeesToPaise(b.price_rupees), b.stock_qty]
      );
      res.status(201).json({ item: r.rows[0] });
    }
  );

  app.put(
    "/items/:itemId",
    requireAuth,
    books("inventory"),
    validateBody(
      z.object({
        name: z.string().min(1),
        sku: z.string().max(40).optional().nullable(),
        unit: z.string().min(1).max(20),
        gst_rate_percent: z.number().min(0).max(100),
        price_rupees: z.number().min(0),
        stock_qty: z.number().min(0)
      })
    ),
    async (req: AuthedRequest, res) => {
      const { businessId } = booksOf(req);
      const b = req.body as {
        name: string;
        sku?: string | null;
        unit: string;
        gst_rate_percent: number;
        price_rupees: number;
        stock_qty: number;
      };
      const r = await pool.query(
        `update items
            set name=$3, sku=$4, unit=$5, gst_rate_percent=$6, price_paise=$7, stock_qty=$8, updated_at=now()
          where id=$1 and business_id=$2
          returning *`,
        [req.params.itemId, businessId, b.name, b.sku ?? null, b.unit, b.gst_rate_percent, rupeesToPaise(b.price_rupees), b.stock_qty]
      );
      if (!r.rowCount) return res.status(404).json({ error: "item_not_found" });
      res.json({ item: r.rows[0] });
    }
  );

  app.delete("/items/:itemId", requireAuth, books("inventory"), async (req: AuthedRequest, res) => {
    const { businessId } = booksOf(req);
    const r = await pool.query(`delete from items where id=$1 and business_id=$2`, [req.params.itemId, businessId]);
    if (!r.rowCount) return res.status(404).json({ error: "item_not_found" });
    res.json({ ok: true });
  });

  const LineSchema = z.object({
    item_id: z.string().uuid().optional().nullable(),
    description: z.string().min(1),
    qty: z.number().positive(),
    rate_rupees: z.number().min(0),
    gst_rate_percent: z.number().min(0).max(100)
  });

  app.get("/invoices", requireAuth, books("invoices"), async (req: AuthedRequest, res) => {
    const { businessId } = booksOf(req);
    const r = await pool.query(
      `select i.id, i.invoice_no, i.party_name, i.invoice_date::text as invoice_date, i.supply, i.status, i.notes,
              coalesce(sum(round(l.qty * l.rate_paise, 0)),0) as taxable_paise
         from invoices i
         left join invoice_lines l on l.invoice_id = i.id
        where i.business_id=$1
        group by i.id
        order by i.created_at desc
        limit 200`,
      [businessId]
    );
    res.json({ invoices: r.rows });
  });

  app.get("/invoices/:invoiceId", requireAuth, books("invoices"), async (req: AuthedRequest, res) => {
    const { businessId } = booksOf(req);
    const inv = await pool.query(
      `select id, party_id, party_name, invoice_no, invoice_date::text as invoice_date, supply, notes, status
         from invoices where id=$1 and business_id=$2`,
      [req.params.invoiceId, businessId]
    );
    if (!inv.rowCount) return res.status(404).json({ error: "invoice_not_found" });
    const lines = await pool.query(
      `select id, item_id, description, qty, rate_paise, gst_rate_percent
         from invoice_lines where invoice_id=$1 order by id`,
      [req.params.invoiceId]
    );
    res.json({ invoice: inv.rows[0], lines: lines.rows, totals: invoiceTotals(inv.rows[0].supply, lines.rows) });
  });

  app.post(
    "/invoices",
    requireAuth,
    books("invoices"),
    validateBody(
      z.object({
        party_id: z.string().uuid().optional().nullable(),
        party_name: z.string().min(1),
        invoice_date: DateString,
        supply: z.enum(["intra", "inter"]),
        notes: z.string().max(500).optional().nullable(),
        lines: z.array(LineSchema).min(1)
      })
    ),
    async (req: AuthedRequest, res) => {
      const { userId, businessId } = booksOf(req);
      const b = req.body as {
        party_id?: string | null;
        party_name: string;
        invoice_date: string;
        supply: "intra" | "inter";
        notes?: string | null;
        lines: Array<{ item_id?: string | null; description: string; qty: number; rate_rupees: number; gst_rate_percent: number }>;
      };
      if (b.party_id) {
        const party = await pool.query(`select 1 from parties where id=$1 and user_id=$2 and business_id=$3`, [
          b.party_id,
          userId,
          businessId
        ]);
        if (!party.rowCount) return res.status(400).json({ error: "party_not_found" });
      }
      const client = await pool.connect();
      try {
        await client.query("begin");
        const count = await client.query(`select count(*)::int as c from invoices where business_id=$1`, [businessId]);
        const invoiceNo = `INV-${String(Number(count.rows[0].c) + 1).padStart(4, "0")}`;
        const inv = await client.query(
          `insert into invoices(business_id, party_id, party_name, invoice_no, invoice_date, supply, notes)
           values ($1,$2,$3,$4,$5,$6,$7)
           returning id, invoice_no, status`,
          [businessId, b.party_id ?? null, b.party_name, invoiceNo, b.invoice_date, b.supply, b.notes ?? null]
        );
        for (const line of b.lines) {
          await client.query(
            `insert into invoice_lines(invoice_id, item_id, description, qty, rate_paise, gst_rate_percent)
             values ($1,$2,$3,$4,$5,$6)`,
            [inv.rows[0].id, line.item_id ?? null, line.description, line.qty, rupeesToPaise(line.rate_rupees), line.gst_rate_percent]
          );
        }
        await client.query("commit");
        res.status(201).json({ invoice: inv.rows[0] });
      } catch (e) {
        await client.query("rollback");
        throw e;
      } finally {
        client.release();
      }
    }
  );

  app.post("/invoices/:invoiceId/issue", requireAuth, books("invoices"), async (req: AuthedRequest, res) => {
    const { businessId } = booksOf(req);
    const client = await pool.connect();
    try {
      await client.query("begin");
      const inv = await client.query(`select id, status from invoices where id=$1 and business_id=$2 for update`, [
        req.params.invoiceId,
        businessId
      ]);
      if (!inv.rowCount) {
        await client.query("rollback");
        return res.status(404).json({ error: "invoice_not_found" });
      }
      if (inv.rows[0].status !== "draft") {
        await client.query("rollback");
        return res.status(400).json({ error: "invoice_not_draft" });
      }
      const lines = await client.query(
        `select item_id, qty from invoice_lines where invoice_id=$1 and item_id is not null`,
        [req.params.invoiceId]
      );
      for (const line of lines.rows) {
        const item = await client.query(`select stock_qty from items where id=$1 and business_id=$2 for update`, [
          line.item_id,
          businessId
        ]);
        if (!item.rowCount) {
          await client.query("rollback");
          return res.status(400).json({ error: "item_not_found" });
        }
        if (Number(item.rows[0].stock_qty) < Number(line.qty)) {
          await client.query("rollback");
          return res.status(400).json({ error: "insufficient_stock", item_id: line.item_id });
        }
        await client.query(`update items set stock_qty = stock_qty - $2, updated_at=now() where id=$1`, [
          line.item_id,
          line.qty
        ]);
      }
      await client.query(`update invoices set status='issued' where id=$1`, [req.params.invoiceId]);
      await client.query("commit");
      res.json({ ok: true, status: "issued" });
    } catch (e) {
      await client.query("rollback");
      throw e;
    } finally {
      client.release();
    }
  });

  app.post("/invoices/:invoiceId/cancel", requireAuth, books("invoices"), async (req: AuthedRequest, res) => {
    const { businessId } = booksOf(req);
    const client = await pool.connect();
    try {
      await client.query("begin");
      const inv = await client.query(`select id, status from invoices where id=$1 and business_id=$2 for update`, [
        req.params.invoiceId,
        businessId
      ]);
      if (!inv.rowCount) {
        await client.query("rollback");
        return res.status(404).json({ error: "invoice_not_found" });
      }
      const status = inv.rows[0].status as string;
      if (status === "cancelled") {
        await client.query("rollback");
        return res.json({ ok: true, status: "cancelled" });
      }
      if (status === "issued") {
        const lines = await client.query(
          `select item_id, qty from invoice_lines where invoice_id=$1 and item_id is not null`,
          [req.params.invoiceId]
        );
        for (const line of lines.rows) {
          await client.query(`update items set stock_qty = stock_qty + $2, updated_at=now() where id=$1 and business_id=$3`, [
            line.item_id,
            line.qty,
            businessId
          ]);
        }
      }
      await client.query(`update invoices set status='cancelled' where id=$1`, [req.params.invoiceId]);
      await client.query("commit");
      res.json({ ok: true, status: "cancelled" });
    } catch (e) {
      await client.query("rollback");
      throw e;
    } finally {
      client.release();
    }
  });

  app.get("/invoices/:invoiceId/pdf", requireAuth, books("invoices"), async (req: AuthedRequest, res) => {
    const { businessId } = booksOf(req);
    const inv = await pool.query(
      `select i.*, b.name as business_name, b.gstin, b.address
         from invoices i
         join businesses b on b.id = i.business_id
        where i.id=$1 and i.business_id=$2`,
      [req.params.invoiceId, businessId]
    );
    if (!inv.rowCount) return res.status(404).json({ error: "invoice_not_found" });
    const invoice = inv.rows[0];
    const lines = await pool.query(
      `select description, qty, rate_paise, gst_rate_percent from invoice_lines where invoice_id=$1`,
      [invoice.id]
    );
    const totals = invoiceTotals(invoice.supply, lines.rows);
    const pdfLines = [
      invoice.business_name,
      invoice.gstin ? `GSTIN ${invoice.gstin}` : "",
      invoice.address ?? "",
      "",
      `Tax invoice ${invoice.invoice_no}`,
      `Date ${String(invoice.invoice_date).slice(0, 10)}    Status ${invoice.status}`,
      `Bill to: ${invoice.party_name}`,
      `Supply: ${invoice.supply === "intra" ? "Intra-state (CGST + SGST)" : "Inter-state (IGST)"}`,
      "",
      "Description                  Qty      Rate         GST%",
      ...lines.rows.map((l) => {
        const desc = String(l.description).slice(0, 28).padEnd(28);
        const qty = String(l.qty).padEnd(8);
        const rate = formatRupees(Number(l.rate_paise)).padEnd(13);
        return `${desc}${qty}${rate}${l.gst_rate_percent}`;
      }),
      "",
      `Taxable ${formatRupees(totals.taxable_paise)}`,
      invoice.supply === "intra"
        ? `CGST ${formatRupees(totals.cgst_paise)}    SGST ${formatRupees(totals.sgst_paise)}`
        : `IGST ${formatRupees(totals.igst_paise)}`,
      `Total ${formatRupees(totals.total_paise)}`,
      invoice.notes ? `Notes: ${invoice.notes}` : ""
    ];
    const pdf = renderTextPdf(pdfLines);
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `attachment; filename="${invoice.invoice_no}.pdf"`);
    res.send(pdf);
  });

  app.get("/autopay/status", requireAuth, books("autopay"), async (req: AuthedRequest, res) => {
    const { userId } = booksOf(req);
    const mandate = await pool.query(
      `select id, status, max_amount_paise, frequency, day_of_week, day_of_month, provider,
              provider_customer_id, provider_mandate_id, provider_order_id, registration_url, created_at, updated_at
         from mandates where user_id=$1 order by created_at desc limit 1`,
      [userId]
    );
    const config = await pool.query(
      `select weekly_rate_percent, monthly_rate_percent, grace_days, rounding_mode,
              autopay_frequency, autopay_day_of_week, autopay_day_of_month
         from user_interest_config where user_id=$1`,
      [userId]
    );
    const lastAttempt = await pool.query(
      `select id, due_on::text as due_on, attempt_no, amount_paise, status, failure_reason, updated_at
         from payment_attempts where user_id=$1 order by updated_at desc limit 1`,
      [userId]
    );
    const loans = await pool.query(
      `select l.id, p.name as party_name, l.frequency, l.start_date, l.day_of_week, l.day_of_month, l.fixed_installment_paise,
              ic.autopay_frequency, ic.autopay_day_of_week, ic.autopay_day_of_month
         from loans l
         join parties p on p.id = l.party_id
         left join user_interest_config ic on ic.user_id = l.user_id
        where l.user_id=$1 and l.status='active'`,
      [userId]
    );
    const today = toISODate(new Date());
    let next: { loan_id: string; party_name: string; due_on: string; amount_paise: number } | null = null;
    for (const loan of loans.rows) {
      const due = computeNextDueOn(
        effectiveSchedule({
          frequency: loan.frequency,
          start_date: isoDateFromDb(loan.start_date),
          day_of_week: loan.day_of_week,
          day_of_month: loan.day_of_month,
          autopay_frequency: loan.autopay_frequency,
          autopay_day_of_week: loan.autopay_day_of_week == null ? null : Number(loan.autopay_day_of_week),
          autopay_day_of_month: loan.autopay_day_of_month == null ? null : Number(loan.autopay_day_of_month)
        }),
        today
      );
      if (!due) continue;
      if (!next || due < next.due_on) {
        next = {
          loan_id: loan.id,
          party_name: loan.party_name,
          due_on: due,
          amount_paise: Number(loan.fixed_installment_paise)
        };
      }
    }
    const cfg = config.rows[0] ?? null;
    res.json({
      mandate: mandate.rows[0] ?? null,
      schedule: cfg
        ? {
            frequency: cfg.autopay_frequency,
            day_of_week: cfg.autopay_day_of_week,
            day_of_month: cfg.autopay_day_of_month,
            weekly_rate_percent: cfg.weekly_rate_percent,
            monthly_rate_percent: cfg.monthly_rate_percent,
            grace_days: cfg.grace_days,
            rounding_mode: cfg.rounding_mode
          }
        : null,
      last_attempt: lastAttempt.rows[0] ?? null,
      next_debit: next,
      payments_mode: env.PAYMENTS_MODE,
      razorpay_key_id: env.PAYMENTS_MODE === "razorpay" ? env.RAZORPAY_KEY_ID ?? null : null
    });
  });

  const ScheduleBody = z.object({
    frequency: z.enum(["weekly", "monthly"]),
    day_of_week: z.number().int().min(0).max(6).optional(),
    day_of_month: z.number().int().min(1).max(28).optional()
  });

  const MandateBody = ScheduleBody.extend({
    max_amount_rupees: Rupees,
    method: z.enum(["upi", "card"]).optional()
  });

  app.put("/autopay/schedule", requireAuth, books("autopay"), validateBody(ScheduleBody), async (req: AuthedRequest, res) => {
    const { userId } = booksOf(req);
    const b = req.body as { frequency: "weekly" | "monthly"; day_of_week?: number; day_of_month?: number };
    const error = scheduleError(b);
    if (error) return res.status(400).json({ error });
    const schedule = await saveUserAutopaySchedule(userId, b);
    res.json({ schedule });
  });

  app.post(
    "/autopay/mock/activate",
    requireAuth,
    books("autopay"),
    validateBody(MandateBody),
    async (req: AuthedRequest, res) => {
      if (env.PAYMENTS_MODE !== "mock") {
        return res.status(400).json({ error: "use_razorpay_register" });
      }
      const { userId } = booksOf(req);
      const b = req.body as {
        max_amount_rupees: number;
        frequency: "weekly" | "monthly";
        day_of_week?: number;
        day_of_month?: number;
      };
      const error = scheduleError(b);
      if (error) return res.status(400).json({ error });
      const schedule = await saveUserAutopaySchedule(userId, b);
      const paise = rupeesToPaise(b.max_amount_rupees);
      const latest = await pool.query(
        `select id, status from mandates where user_id=$1 order by created_at desc limit 1`,
        [userId]
      );
      const current = latest.rows[0];
      if (current && (current.status === "active" || current.status === "paused")) {
        const r = await pool.query(
          `update mandates
              set status='active', max_amount_paise=$2, frequency=$3, day_of_week=$4, day_of_month=$5, updated_at=now()
            where id=$1
            returning *`,
          [current.id, paise, schedule.frequency, schedule.day_of_week, schedule.day_of_month]
        );
        return res.json({ mandate: r.rows[0], schedule });
      }
      const r = await pool.query(
        `insert into mandates(user_id, status, max_amount_paise, frequency, day_of_week, day_of_month, provider)
         values ($1,'active',$2,$3,$4,$5,'mock')
         returning *`,
        [userId, paise, schedule.frequency, schedule.day_of_week, schedule.day_of_month]
      );
      res.status(201).json({ mandate: r.rows[0], schedule });
    }
  );

  app.post(
    "/autopay/razorpay/register",
    requireAuth,
    books("autopay"),
    validateBody(MandateBody),
    async (req: AuthedRequest, res) => {
      if (env.PAYMENTS_MODE !== "razorpay") {
        return res.status(400).json({ error: "payments_mode_not_razorpay" });
      }
      const { userId } = booksOf(req);
      const b = req.body as {
        max_amount_rupees: number;
        frequency: "weekly" | "monthly";
        day_of_week?: number;
        day_of_month?: number;
        method?: "upi" | "card";
      };
      const error = scheduleError(b);
      if (error) return res.status(400).json({ error });
      try {
        const schedule = await saveUserAutopaySchedule(userId, b);
        const started = await startRazorpayMandateRegistration({
          userId,
          maxAmountPaise: rupeesToPaise(b.max_amount_rupees),
          schedule,
          method: b.method ?? "card"
        });
        res.status(201).json({ ...started, schedule });
      } catch (e: any) {
        const msg = String(e?.error?.description || e?.message || "razorpay_register_failed");
        if (msg.includes("phone_required_for_razorpay")) {
          return res.status(400).json({ error: "phone_required_for_razorpay" });
        }
        if (msg.includes("razorpay_not_configured")) {
          return res.status(400).json({ error: "razorpay_not_configured" });
        }
        return res.status(400).json({ error: "razorpay_register_failed", detail: msg.slice(0, 300) });
      }
    }
  );

  app.post(
    "/autopay/razorpay/confirm",
    requireAuth,
    books("autopay"),
    validateBody(
      z.object({
        razorpay_order_id: z.string().min(1),
        razorpay_payment_id: z.string().min(1),
        razorpay_signature: z.string().min(1)
      })
    ),
    async (req: AuthedRequest, res) => {
      const { userId } = booksOf(req);
      const b = req.body as {
        razorpay_order_id: string;
        razorpay_payment_id: string;
        razorpay_signature: string;
      };
      try {
        const mandate = await confirmRazorpayMandate({
          userId,
          orderId: b.razorpay_order_id,
          paymentId: b.razorpay_payment_id,
          signature: b.razorpay_signature
        });
        res.json({ mandate });
      } catch (e: any) {
        const msg = String(e?.message || "razorpay_confirm_failed");
        return res.status(400).json({ error: msg });
      }
    }
  );

  app.post(
    "/autopay/razorpay/registration-link",
    requireAuth,
    books("autopay"),
    validateBody(MandateBody),
    async (req: AuthedRequest, res) => {
      if (env.PAYMENTS_MODE !== "razorpay") {
        return res.status(400).json({ error: "payments_mode_not_razorpay" });
      }
      const { userId } = booksOf(req);
      const b = req.body as {
        max_amount_rupees: number;
        frequency: "weekly" | "monthly";
        day_of_week?: number;
        day_of_month?: number;
        method?: "upi" | "card";
      };
      const error = scheduleError(b);
      if (error) return res.status(400).json({ error });
      try {
        const schedule = await saveUserAutopaySchedule(userId, b);
        const created = await createRazorpayRegistrationLink({
          userId,
          maxAmountPaise: rupeesToPaise(b.max_amount_rupees),
          schedule,
          method: b.method ?? "card"
        });
        res.status(201).json({ ...created, schedule });
      } catch (e: any) {
        const msg = String(e?.error?.description || e?.message || "registration_link_failed");
        if (msg.includes("phone_required_for_razorpay")) {
          return res.status(400).json({ error: "phone_required_for_razorpay" });
        }
        return res.status(400).json({ error: "registration_link_failed", detail: msg.slice(0, 300) });
      }
    }
  );

  app.post("/autopay/razorpay/sync", requireAuth, books("autopay"), async (req: AuthedRequest, res) => {
    if (env.PAYMENTS_MODE !== "razorpay") {
      return res.status(400).json({ error: "payments_mode_not_razorpay" });
    }
    try {
      const mandate = await syncRazorpayMandate(req.auth!.booksUserId);
      res.json({ mandate });
    } catch (e: any) {
      return res.status(400).json({ error: String(e?.message || "sync_failed") });
    }
  });

  app.post("/autopay/pause", requireAuth, books("autopay"), async (req: AuthedRequest, res) => {
    const row = await setLatestMandate(req.auth!.booksUserId, ["active"], "paused");
    if (!row) return res.status(404).json({ error: "active_mandate_not_found" });
    res.json({ mandate: row });
  });

  app.post("/autopay/resume", requireAuth, books("autopay"), async (req: AuthedRequest, res) => {
    const row = await setLatestMandate(req.auth!.booksUserId, ["paused"], "active");
    if (!row) return res.status(404).json({ error: "paused_mandate_not_found" });
    res.json({ mandate: row });
  });

  app.post("/autopay/cancel", requireAuth, books("autopay"), async (req: AuthedRequest, res) => {
    const row = await setLatestMandate(req.auth!.booksUserId, ["active", "paused", "created"], "cancelled");
    if (!row) return res.status(404).json({ error: "mandate_not_found" });
    res.json({ mandate: row });
  });

  app.post(
    "/autopay/replace",
    requireAuth,
    books("autopay"),
    validateBody(MandateBody),
    async (req: AuthedRequest, res) => {
      const userId = req.auth!.booksUserId;
      const b = req.body as {
        max_amount_rupees: number;
        frequency: "weekly" | "monthly";
        day_of_week?: number;
        day_of_month?: number;
      };
      const error = scheduleError(b);
      if (error) return res.status(400).json({ error });
      const schedule = await saveUserAutopaySchedule(userId, b);
      await pool.query(
        `update mandates set status='cancelled', updated_at=now()
          where user_id=$1 and status in ('active','paused','created')`,
        [userId]
      );
      const r = await pool.query(
        `insert into mandates(user_id, status, max_amount_paise, frequency, day_of_week, day_of_month, provider)
         values ($1,'active',$2,$3,$4,$5,'mock')
         returning *`,
        [userId, rupeesToPaise(b.max_amount_rupees), schedule.frequency, schedule.day_of_week, schedule.day_of_month]
      );
      res.status(201).json({ mandate: r.rows[0], schedule });
    }
  );

  app.get("/admin/staff", requireAuth, requireAdmin, async (_req, res) => {
    const r = await pool.query(
      `select s.id, s.name, s.phone, s.email, s.status, s.permissions, s.created_at,
              s.owner_user_id, o.name as owner_name
         from users s
         left join users o on o.id = s.owner_user_id
        where s.role='staff'
        order by s.created_at desc`
    );
    res.json({ staff: r.rows, permissions: STAFF_PERMISSIONS });
  });

  app.post(
    "/admin/staff",
    requireAuth,
    requireAdmin,
    validateBody(
      z.object({
        name: z.string().min(1),
        phone: z.string().min(5).optional(),
        email: z.string().email().optional(),
        password: z.string().min(6),
        owner_user_id: z.string().uuid(),
        permissions: z.array(z.string())
      })
    ),
    async (req, res) => {
      const b = req.body as {
        name: string;
        phone?: string;
        email?: string;
        password: string;
        owner_user_id: string;
        permissions: string[];
      };
      const owner = await pool.query(`select id from users where id=$1 and role in ('admin','user')`, [b.owner_user_id]);
      if (!owner.rowCount) return res.status(400).json({ error: "owner_not_found" });
      if (!b.phone && !b.email) return res.status(400).json({ error: "phone_or_email_required" });
      const perms = sanitizePermissions(b.permissions);
      const r = await pool.query(
        `insert into users(name, phone, email, role, status, password_hash, owner_user_id, permissions)
         values ($1,$2,$3,'staff','active',$4,$5,$6)
         returning id, name, phone, email, role, status, permissions, owner_user_id`,
        [b.name, b.phone ?? null, b.email ?? null, hashPassword(b.password), b.owner_user_id, perms]
      );
      res.status(201).json({ staff: r.rows[0] });
    }
  );

  app.put(
    "/admin/staff/:staffId",
    requireAuth,
    requireAdmin,
    validateBody(
      z.object({
        name: z.string().min(1),
        status: z.enum(["active", "disabled"]),
        permissions: z.array(z.string()),
        password: z.string().min(6).optional()
      })
    ),
    async (req, res) => {
      const b = req.body as { name: string; status: "active" | "disabled"; permissions: string[]; password?: string };
      const perms = sanitizePermissions(b.permissions);
      const r = await pool.query(
        `update users
            set name=$2,
                status=$3,
                permissions=$4,
                password_hash=coalesce($5, password_hash)
          where id=$1 and role='staff'
          returning id, name, phone, email, status, permissions, owner_user_id`,
        [req.params.staffId, b.name, b.status, perms, b.password ? hashPassword(b.password) : null]
      );
      if (!r.rowCount) return res.status(404).json({ error: "staff_not_found" });
      res.json({ staff: r.rows[0] });
    }
  );
}

function invoiceTotals(
  supply: string,
  lines: Array<{ qty: string | number; rate_paise: string | number; gst_rate_percent: string | number }>
) {
  let taxable = 0;
  let gst = 0;
  for (const line of lines) {
    const lineTaxable = Math.round(Number(line.qty) * Number(line.rate_paise));
    taxable += lineTaxable;
    gst += Math.round((lineTaxable * Number(line.gst_rate_percent)) / 100);
  }
  if (supply === "inter") {
    return { taxable_paise: taxable, cgst_paise: 0, sgst_paise: 0, igst_paise: gst, total_paise: taxable + gst };
  }
  const cgst = Math.floor(gst / 2);
  const sgst = gst - cgst;
  return { taxable_paise: taxable, cgst_paise: cgst, sgst_paise: sgst, igst_paise: 0, total_paise: taxable + gst };
}

async function setLatestMandate(userId: string, from: string[], to: string) {
  const latest = await pool.query(
    `select id from mandates where user_id=$1 and status = any($2::text[]) order by created_at desc limit 1`,
    [userId, from]
  );
  if (!latest.rowCount) return null;
  const r = await pool.query(
    `update mandates set status=$2, updated_at=now() where id=$1 returning id, status, max_amount_paise, frequency, updated_at`,
    [latest.rows[0].id, to]
  );
  return r.rows[0];
}
