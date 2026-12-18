import express from "express";
import cors from "cors";
import helmet from "helmet";
import { env } from "./env.js";
import { pool } from "./db/pool.js";
import { books, requireAdmin, requireAuth, type AuthedRequest } from "./http/auth.js";
import { hashPassword } from "./http/password.js";
import { registerFeatureRoutes } from "./routes/features.js";
import { validateBody } from "./http/validate.js";
import { z } from "zod";
import { verifyRazorpayWebhook } from "./razorpay/webhook.js";
import {
  applyRazorpayWebhook,
  createRazorpayRegistrationLink,
  razorpayPhone,
  syncRazorpayMandate
} from "./razorpay/mandate.js";
import { runCollectionsTick, runCollectionsTickForUser } from "./collections/engine.js";
import { isoDateFromDb, toISODate } from "./domain/dates.js";
import { computeNextDueOn, effectiveSchedule } from "./domain/schedule.js";
import { saveUserAutopaySchedule, scheduleError } from "./domain/userSchedule.js";
import { rupeesToPaise } from "./domain/money.js";

const app = express();

// Capture raw body for Razorpay webhook signature verification
app.use(
  express.json({
    verify: (req, _res, buf) => {
      (req as any).rawBody = buf;
    }
  })
);

app.use(helmet());

const allowedOrigins = new Set(
  [env.APP_BASE_URL, "http://localhost:5173", "http://localhost:5174", "http://127.0.0.1:5173", "http://127.0.0.1:5174"].filter(
    Boolean
  )
);
app.use(
  cors({
    origin(origin, callback) {
      if (!origin || allowedOrigins.has(origin)) return callback(null, true);
      return callback(new Error(`cors_blocked:${origin}`));
    },
    credentials: true
  })
);

app.get("/health", async (_req, res) => {
  const r = await pool.query("select 1 as ok");
  res.json({ ok: true, db: r.rows[0]?.ok === 1 });
});

// ----- Admin APIs (localhost auth via headers) -----
app.get("/admin/users", requireAuth, requireAdmin, async (_req, res) => {
  const r = await pool.query(
    `select u.id, u.name, u.phone, u.email, u.role, u.status, u.created_at,
            ic.weekly_rate_percent, ic.monthly_rate_percent, ic.grace_days, ic.rounding_mode,
            ic.late_fee_percent_per_day,
            ic.autopay_frequency, ic.autopay_day_of_week, ic.autopay_day_of_month
       from users u
       left join user_interest_config ic on ic.user_id = u.id
     order by u.created_at desc
     limit 200`
  );
  res.json({ users: r.rows });
});

app.get("/admin/users/:userId/detail", requireAuth, requireAdmin, async (req, res) => {
  const { userId } = req.params;
  const userRes = await pool.query(
    `select u.id, u.name, u.phone, u.email, u.role, u.status, u.created_at,
            ic.weekly_rate_percent, ic.monthly_rate_percent, ic.grace_days, ic.rounding_mode,
            ic.late_fee_percent_per_day,
            ic.autopay_frequency, ic.autopay_day_of_week, ic.autopay_day_of_month
       from users u
       left join user_interest_config ic on ic.user_id=u.id
      where u.id=$1`,
    [userId]
  );
  const user = userRes.rows[0] ?? null;
  if (!user) return res.status(404).json({ error: "user_not_found" });

  const [mandates, loans, attempts] = await Promise.all([
    pool.query(
      `select id, status, max_amount_paise, provider, registration_url, provider_order_id, created_at, updated_at
         from mandates
        where user_id=$1
        order by created_at desc
        limit 20`,
      [userId]
    ),
    pool.query(
      `select l.id, p.name as party_name, p.phone as party_phone, l.frequency, l.fixed_installment_paise, l.status,
              l.autopay_upi_url, l.autopay_card_url,
              coalesce(t.total,0) as outstanding_paise
         from loans l
         join parties p on p.id=l.party_id
         left join (select loan_id, sum(amount_paise) as total from ledger_entries where deleted_at is null group by loan_id) t on t.loan_id=l.id
        where l.user_id=$1
        order by l.created_at desc
        limit 20`,
      [userId]
    ),
    pool.query(
      `select id, loan_id, due_on, attempt_no, amount_paise, status, failure_reason, updated_at
         from payment_attempts
        where user_id=$1
        order by updated_at desc
        limit 50`,
      [userId]
    )
  ]);

  res.json({ user, mandates: mandates.rows, loans: loans.rows, attempts: attempts.rows });
});

app.post(
  "/admin/users/:userId/collections/run-once",
  requireAuth,
  requireAdmin,
  async (req, res) => {
    const { userId } = req.params;
    const exists = await pool.query(`select 1 from users where id=$1`, [userId]);
    if (exists.rowCount === 0) return res.status(404).json({ error: "user_not_found" });
    const forceToday =
      req.query.force === "1" ||
      req.query.force === "true" ||
      (req.body && typeof req.body === "object" && (req.body as { force?: boolean }).force === true);
    const r = await runCollectionsTickForUser(userId, new Date(), { forceToday });
    res.json(r);
  }
);

app.post(
  "/admin/users",
  requireAuth,
  requireAdmin,
  validateBody(
    z.object({
      name: z.string().min(1),
      phone: z.string().min(10),
      email: z.string().email().optional(),
      password: z.string().min(6).optional()
    })
  ),
  async (req, res) => {
    const { name, phone, email, password } = req.body as any;
    const contact = razorpayPhone(phone);
    if (!contact) {
      return res.status(400).json({
        error: "Add a real 10-digit mobile number. Razorpay needs it to create the Autopay link."
      });
    }
    const client = await pool.connect();
    try {
      await client.query("begin");
      const r = await client.query(
        `insert into users(name, phone, email, role, status, password_hash)
         values ($1, $2, $3, 'user', 'active', $4)
         returning id, name, phone, email, role, status, created_at`,
        [name, contact, email ?? null, password ? hashPassword(password) : null]
      );
      const user = r.rows[0];
      const biz = await client.query(
        `insert into businesses(owner_user_id, name) values ($1, 'Primary') returning id`,
        [user.id]
      );
      await client.query(`update users set active_business_id=$2 where id=$1`, [user.id, biz.rows[0].id]);
      await client.query("commit");
      res.status(201).json({ user });
    } catch (e: any) {
      await client.query("rollback");
      if (String(e?.code) === "23505") {
        return res.status(400).json({ error: "That mobile number is already used by another person." });
      }
      throw e;
    } finally {
      client.release();
    }
  }
);

app.put(
  "/admin/users/:userId/phone",
  requireAuth,
  requireAdmin,
  validateBody(z.object({ phone: z.string().min(10) })),
  async (req, res) => {
    const { userId } = req.params;
    const contact = razorpayPhone((req.body as { phone: string }).phone);
    if (!contact) {
      return res.status(400).json({
        error: "Add a real 10-digit mobile number. Razorpay needs it to create the Autopay link."
      });
    }
    try {
      const r = await pool.query(
        `update users set phone=$2 where id=$1 and role='user' returning id, name, phone`,
        [userId, contact]
      );
      if (!r.rowCount) return res.status(404).json({ error: "user_not_found" });
      res.json({ user: r.rows[0] });
    } catch (e: any) {
      if (String(e?.code) === "23505") {
        return res.status(400).json({ error: "That mobile number is already used by another person." });
      }
      throw e;
    }
  }
);

app.post(
  "/admin/users/:userId/loans",
  requireAuth,
  requireAdmin,
  validateBody(
    z.object({
      principal_paise: z.number().int().positive(),
      fixed_installment_paise: z.number().int().positive(),
      start_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      party_name: z.string().min(1).optional(),
      phone: z.string().optional(),
      method: z.enum(["upi", "card"]).optional(),
      max_amount_rupees: z.number().positive().optional(),
      frequency: z.enum(["weekly", "monthly"]).optional(),
      day_of_week: z.number().int().min(0).max(6).optional(),
      day_of_month: z.number().int().min(1).max(28).optional()
    })
  ),
  async (req, res) => {
    const { userId } = req.params;
    const body = req.body as {
      principal_paise: number;
      fixed_installment_paise: number;
      start_date: string;
      party_name?: string;
      phone?: string;
      method?: "upi" | "card";
      max_amount_rupees?: number;
      frequency?: "weekly" | "monthly";
      day_of_week?: number;
      day_of_month?: number;
    };
    const userRes = await pool.query(
      `select id, name, phone, active_business_id from users where id=$1 and role='user'`,
      [userId]
    );
    const user = userRes.rows[0];
    if (!user) return res.status(404).json({ error: "user_not_found" });
    if (typeof body.phone === "string" && body.phone.trim()) {
      const contact = razorpayPhone(body.phone);
      if (!contact) {
        return res.status(400).json({
          error: "Add a real 10-digit mobile number. Razorpay needs it to create the Autopay link."
        });
      }
      try {
        const updated = await pool.query(
          `update users set phone=$2 where id=$1 and role='user' returning phone`,
          [userId, contact]
        );
        if (!updated.rowCount) return res.status(404).json({ error: "user_not_found" });
        user.phone = updated.rows[0].phone;
      } catch (e: any) {
        if (String(e?.code) === "23505") {
          return res.status(400).json({ error: "That mobile number is already used by another person." });
        }
        throw e;
      }
    }
    if (!razorpayPhone(user.phone)) {
      return res.status(400).json({
        error: "Add a real 10-digit mobile number on this borrower. Razorpay needs it to create the Autopay link."
      });
    }
    if (body.frequency === "weekly" || body.frequency === "monthly") {
      const error = scheduleError({
        frequency: body.frequency,
        day_of_week: body.day_of_week,
        day_of_month: body.day_of_month
      });
      if (error) return res.status(400).json({ error });
      await saveUserAutopaySchedule(userId, {
        frequency: body.frequency,
        day_of_week: body.day_of_week,
        day_of_month: body.day_of_month
      });
    }

    const scheduleCfg = await pool.query(
      `select autopay_frequency, autopay_day_of_week, autopay_day_of_month
         from user_interest_config where user_id=$1`,
      [userId]
    );
    const schedule = scheduleCfg.rows[0];
    const frequency = schedule?.autopay_frequency === "monthly" ? "monthly" : schedule?.autopay_frequency === "weekly" ? "weekly" : null;
    if (!frequency) return res.status(400).json({ error: "set_autopay_frequency_first" });
    const dayOfWeek = frequency === "weekly" ? Number(schedule.autopay_day_of_week) : null;
    const dayOfMonth = frequency === "monthly" ? Number(schedule.autopay_day_of_month) : null;
    if (frequency === "weekly" && !Number.isInteger(dayOfWeek)) {
      return res.status(400).json({ error: "day_of_week_required_for_weekly" });
    }
    if (frequency === "monthly" && !Number.isInteger(dayOfMonth)) {
      return res.status(400).json({ error: "day_of_month_required_for_monthly" });
    }

    const client = await pool.connect();
    try {
      await client.query("begin");
      let businessId = user.active_business_id as string | null;
      if (businessId) {
        const ok = await client.query(`select 1 from businesses where id=$1 and owner_user_id=$2`, [businessId, userId]);
        if (!ok.rowCount) businessId = null;
      }
      if (!businessId) {
        const existing = await client.query(
          `select id from businesses where owner_user_id=$1 order by created_at asc limit 1`,
          [userId]
        );
        businessId = existing.rows[0]?.id ?? null;
      }
      if (!businessId) {
        const created = await client.query(
          `insert into businesses(owner_user_id, name) values ($1, 'Primary') returning id`,
          [userId]
        );
        businessId = created.rows[0].id as string;
        await client.query(`update users set active_business_id=$2 where id=$1`, [userId, businessId]);
      }

      const partyName = body.party_name?.trim() || user.name;
      const party = await client.query(
        `insert into parties(user_id, business_id, name, phone) values ($1,$2,$3,$4) returning id`,
        [userId, businessId, partyName, user.phone]
      );
      const loan = await client.query(
        `insert into loans(user_id, business_id, party_id, principal_paise, start_date, frequency, fixed_installment_paise, day_of_week, day_of_month)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9)
         returning *`,
        [
          userId,
          businessId,
          party.rows[0].id,
          body.principal_paise,
          body.start_date,
          frequency,
          body.fixed_installment_paise,
          dayOfWeek,
          dayOfMonth
        ]
      );
      await client.query(
        `insert into ledger_entries(loan_id, entry_type, amount_paise, occurred_on, note)
         values ($1,'disbursement',$2,$3,'Loan created by admin')`,
        [loan.rows[0].id, body.principal_paise, body.start_date]
      );
      await client.query("commit");
      const loanId = loan.rows[0].id as string;
      const installmentRupees = body.fixed_installment_paise / 100;
      const maxRupees = Math.max(body.max_amount_rupees ?? 0, installmentRupees * 5, installmentRupees);
      const mandateSchedule = {
        frequency: frequency as "weekly" | "monthly",
        day_of_week: dayOfWeek,
        day_of_month: dayOfMonth
      };
      let registration_url: string | null = null;
      let registration_url_upi: string | null = null;
      let registration_url_card: string | null = null;
      let registration_error: string | null = null;
      if (env.PAYMENTS_MODE === "razorpay") {
        const errors: string[] = [];
        for (const method of ["upi", "card"] as const) {
          try {
            const created = await createRazorpayRegistrationLink({
              userId,
              maxAmountPaise: rupeesToPaise(maxRupees),
              schedule: mandateSchedule,
              method,
              loanId
            });
            if (method === "upi") registration_url_upi = created.registration_url;
            else registration_url_card = created.registration_url;
          } catch (e: any) {
            const msg = String(e?.error?.description || e?.message || "registration_link_failed");
            errors.push(
              /phone_required_for_razorpay|phone.*(required|invalid|missing)|contact.*(required|invalid|missing)/i.test(msg)
                ? "Add a real 10-digit mobile number on this borrower. Razorpay needs it to create the Autopay link."
                : `${method}: ${msg.slice(0, 200)}`
            );
          }
        }
        registration_url = registration_url_upi ?? registration_url_card;
        if (!registration_url && errors.length) registration_error = errors.join(" · ");
        else if (errors.length) registration_error = errors.join(" · ");
        const refreshed = await pool.query(
          `select * from loans where id=$1`,
          [loanId]
        );
        if (refreshed.rows[0]) loan.rows[0] = refreshed.rows[0];
      }
      res.status(201).json({
        loan: loan.rows[0],
        registration_url,
        registration_url_upi,
        registration_url_card,
        registration_error,
        max_amount_rupees: maxRupees
      });
    } catch (e) {
      await client.query("rollback");
      throw e;
    } finally {
      client.release();
    }
  }
);

app.put(
  "/admin/users/:userId/interest-config",
  requireAuth,
  requireAdmin,
  validateBody(
    z.object({
      weekly_rate_percent: z.number().min(0).max(100),
      monthly_rate_percent: z.number().min(0).max(100),
      grace_days: z.number().int().min(0).max(60),
      rounding_mode: z.enum(["rupee", "paise"]),
      late_fee_percent_per_day: z.number().min(0).max(100).optional()
    })
  ),
  async (req, res) => {
    const { userId } = req.params;
    const body = req.body as any;
    const lateFee = body.late_fee_percent_per_day ?? 1;
    await pool.query(
      `insert into user_interest_config(user_id, weekly_rate_percent, monthly_rate_percent, grace_days, rounding_mode, late_fee_percent_per_day)
       values ($1, $2, $3, $4, $5, $6)
       on conflict (user_id) do update set
         weekly_rate_percent=excluded.weekly_rate_percent,
         monthly_rate_percent=excluded.monthly_rate_percent,
         grace_days=excluded.grace_days,
         rounding_mode=excluded.rounding_mode,
         late_fee_percent_per_day=excluded.late_fee_percent_per_day,
         updated_at=now()`,
      [userId, body.weekly_rate_percent, body.monthly_rate_percent, body.grace_days, body.rounding_mode, lateFee]
    );
    res.json({ ok: true });
  }
);

const AutopayScheduleBody = z.object({
  frequency: z.enum(["weekly", "monthly"]),
  day_of_week: z.number().int().min(0).max(6).optional(),
  day_of_month: z.number().int().min(1).max(28).optional()
});

app.put(
  "/admin/users/:userId/autopay-schedule",
  requireAuth,
  requireAdmin,
  validateBody(AutopayScheduleBody),
  async (req, res) => {
    const { userId } = req.params;
    const exists = await pool.query(`select 1 from users where id=$1 and role in ('admin','user')`, [userId]);
    if (exists.rowCount === 0) return res.status(404).json({ error: "user_not_found" });
    const body = req.body as { frequency: "weekly" | "monthly"; day_of_week?: number; day_of_month?: number };
    const error = scheduleError(body);
    if (error) return res.status(400).json({ error });
    const schedule = await saveUserAutopaySchedule(userId, body);
    res.json({ schedule });
  }
);

app.post(
  "/admin/users/:userId/autopay/registration-link",
  requireAuth,
  requireAdmin,
  validateBody(
    AutopayScheduleBody.extend({
      max_amount_rupees: z.number().positive(),
      method: z.enum(["upi", "card"]).default("card")
    })
  ),
  async (req, res) => {
    if (env.PAYMENTS_MODE !== "razorpay") {
      return res.status(400).json({ error: "payments_mode_not_razorpay" });
    }
    const { userId } = req.params;
    const exists = await pool.query(`select 1 from users where id=$1 and role in ('admin','user')`, [userId]);
    if (exists.rowCount === 0) return res.status(404).json({ error: "user_not_found" });
    const body = req.body as {
      frequency: "weekly" | "monthly";
      day_of_week?: number;
      day_of_month?: number;
      max_amount_rupees: number;
      method?: "upi" | "card";
    };
    const error = scheduleError(body);
    if (error) return res.status(400).json({ error });
    try {
      const schedule = await saveUserAutopaySchedule(userId, body);
      const created = await createRazorpayRegistrationLink({
        userId,
        maxAmountPaise: rupeesToPaise(body.max_amount_rupees),
        schedule,
        method: body.method ?? "card"
      });
      res.status(201).json({ ...created, schedule });
    } catch (e: any) {
      const msg = String(e?.error?.description || e?.message || "registration_link_failed");
      if (/phone_required_for_razorpay|phone.*(required|invalid|missing)|contact.*(required|invalid|missing)/i.test(msg)) {
        return res.status(400).json({
          error: "Add a real 10-digit mobile number on this borrower. Razorpay needs it to create the Autopay link."
        });
      }
      return res.status(400).json({ error: "registration_link_failed", detail: msg.slice(0, 300) });
    }
  }
);

app.post("/admin/users/:userId/autopay/sync", requireAuth, requireAdmin, async (req, res) => {
  if (env.PAYMENTS_MODE !== "razorpay") {
    return res.status(400).json({ error: "payments_mode_not_razorpay" });
  }
  try {
    const mandate = await syncRazorpayMandate(req.params.userId);
    res.json({ mandate });
  } catch (e: any) {
    return res.status(400).json({ error: String(e?.message || "sync_failed") });
  }
});

app.post("/admin/collections/run-once", requireAuth, requireAdmin, async (_req, res) => {
  const r = await runCollectionsTick(new Date());
  res.json(r);
});

app.get("/admin/payment-attempts", requireAuth, requireAdmin, async (req, res) => {
  const StatusSchema = z.enum(["queued", "processing", "succeeded", "failed", "skipped"]);
  const status = req.query.status ? StatusSchema.safeParse(req.query.status).data : undefined;
  const from = typeof req.query.from === "string" ? req.query.from : undefined; // YYYY-MM-DD
  const to = typeof req.query.to === "string" ? req.query.to : undefined; // YYYY-MM-DD
  const userIdFilter =
    typeof req.query.user_id === "string" && z.string().uuid().safeParse(req.query.user_id).success
      ? (req.query.user_id as string)
      : undefined;

  const where: string[] = [];
  const params: any[] = [];

  if (userIdFilter) {
    params.push(userIdFilter);
    where.push(`pa.user_id = $${params.length}`);
  }
  if (status) {
    params.push(status);
    where.push(`pa.status = $${params.length}`);
  }
  if (from) {
    params.push(`${from}T00:00:00.000Z`);
    where.push(`pa.created_at >= $${params.length}`);
  }
  if (to) {
    params.push(`${to}T23:59:59.999Z`);
    where.push(`pa.created_at <= $${params.length}`);
  }

  const r = await pool.query(
    `select pa.*
       from payment_attempts pa
      ${where.length ? `where ${where.join(" and ")}` : ""}
      order by pa.created_at desc
      limit 500`,
    params
  );
  res.json({
    attempts: r.rows,
    applied_filters: { user_id: userIdFilter ?? null, status: status ?? null, from: from ?? null, to: to ?? null }
  });
});

app.get("/admin/mandates", requireAuth, requireAdmin, async (_req, res) => {
  const r = await pool.query(
    `select m.id, m.user_id, u.name as user_name, u.phone, u.email,
            m.status, m.max_amount_paise, m.frequency, m.created_at, m.updated_at,
            la.status as last_attempt_status, la.failure_reason as last_failure, la.due_on as last_due_on
       from mandates m
       join users u on u.id = m.user_id
       left join lateral (
         select status, failure_reason, due_on
           from payment_attempts pa
          where pa.user_id = m.user_id
          order by pa.updated_at desc
          limit 1
       ) la on true
     order by m.created_at desc
     limit 200`
  );
  res.json({ mandates: r.rows });
});

app.get("/admin/dashboard", requireAuth, requireAdmin, async (_req, res) => {
  const today = toISODate(new Date());
  const since = `${today}T00:00:00.000Z`;

  const [activeMandates, totalMandates, attemptsToday, failedToday, succeededToday] = await Promise.all([
    pool.query(`select count(*)::int as c from mandates where status='active'`),
    pool.query(`select count(*)::int as c from mandates`),
    pool.query(`select count(*)::int as c from payment_attempts where created_at >= $1`, [since]),
    pool.query(`select count(*)::int as c from payment_attempts where created_at >= $1 and status='failed'`, [since]),
    pool.query(`select count(*)::int as c from payment_attempts where created_at >= $1 and status='succeeded'`, [since])
  ]);

  const recentFailures = await pool.query(
    `select id, user_id, loan_id, due_on, attempt_no, amount_paise, failure_reason, updated_at
       from payment_attempts
      where status='failed'
      order by updated_at desc
      limit 20`
  );

  res.json({
    today,
    kpis: {
      mandates_active: activeMandates.rows[0].c,
      mandates_total: totalMandates.rows[0].c,
      attempts_today: attemptsToday.rows[0].c,
      succeeded_today: succeededToday.rows[0].c,
      failed_today: failedToday.rows[0].c
    },
    recent_failures: recentFailures.rows
  });
});

// ----- User APIs -----
app.get("/me", requireAuth, async (req: AuthedRequest, res) => {
  const actorId = req.auth!.userId;
  const booksUserId = req.auth!.booksUserId;
  const r = await pool.query(
    `select u.id, u.name, u.phone, u.email, u.role, u.permissions,
            ic.weekly_rate_percent, ic.monthly_rate_percent, ic.grace_days, ic.rounding_mode,
            ic.late_fee_percent_per_day,
            ic.autopay_frequency, ic.autopay_day_of_week, ic.autopay_day_of_month
       from users u
       left join user_interest_config ic on ic.user_id = $2
      where u.id = $1`,
    [actorId, booksUserId]
  );
  const business = await pool.query(`select id, name, gstin, address from businesses where id=$1`, [
    req.auth!.businessId
  ]);
  res.json({ me: r.rows[0] ?? null, business: business.rows[0] ?? null, books_user_id: booksUserId });
});

app.post(
  "/parties",
  requireAuth,
  books("parties"),
  validateBody(z.object({ name: z.string().min(1), phone: z.string().min(5).optional() })),
  async (req: AuthedRequest, res) => {
    const userId = req.auth!.booksUserId;
    const businessId = req.auth!.businessId;
    const body = req.body as any;
    const r = await pool.query(
      `insert into parties(user_id, business_id, name, phone) values ($1, $2, $3, $4)
       returning id, user_id, business_id, name, phone, created_at`,
      [userId, businessId, body.name, body.phone ?? null]
    );
    res.status(201).json({ party: r.rows[0] });
  }
);

app.post(
  "/loans",
  requireAuth,
  books("loans"),
  validateBody(
    z.object({
      party_id: z.string().uuid(),
      principal_paise: z.number().int().positive(),
      start_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      frequency: z.enum(["weekly", "monthly"]),
      fixed_installment_paise: z.number().int().positive(),
      day_of_week: z.number().int().min(0).max(6).optional(),
      day_of_month: z.number().int().min(1).max(28).optional()
    })
  ),
  async (req: AuthedRequest, res) => {
    const userId = req.auth!.booksUserId;
    const businessId = req.auth!.businessId;
    const b = req.body as any;
    const scheduleCfg = await pool.query(
      `select autopay_frequency, autopay_day_of_week, autopay_day_of_month
         from user_interest_config where user_id=$1`,
      [userId]
    );
    const userSchedule = scheduleCfg.rows[0];
    if (userSchedule?.autopay_frequency === "weekly" || userSchedule?.autopay_frequency === "monthly") {
      b.frequency = userSchedule.autopay_frequency;
      b.day_of_week =
        userSchedule.autopay_frequency === "weekly" && userSchedule.autopay_day_of_week != null
          ? Number(userSchedule.autopay_day_of_week)
          : null;
      b.day_of_month =
        userSchedule.autopay_frequency === "monthly" && userSchedule.autopay_day_of_month != null
          ? Number(userSchedule.autopay_day_of_month)
          : null;
    }
    if (b.frequency === "weekly" && typeof b.day_of_week !== "number") {
      return res.status(400).json({ error: "day_of_week_required_for_weekly" });
    }
    if (b.frequency === "monthly" && typeof b.day_of_month !== "number") {
      return res.status(400).json({ error: "day_of_month_required_for_monthly" });
    }
    const client = await pool.connect();
    try {
      await client.query("begin");
      const party = await client.query(
        `select id, name, phone from parties where id=$1 and user_id=$2 and business_id=$3`,
        [b.party_id, userId, businessId]
      );
      if (party.rowCount === 0) {
        await client.query("rollback");
        return res.status(400).json({ error: "party_not_found" });
      }
      const partyRow = party.rows[0] as { id: string; name: string; phone: string | null };
      const r = await client.query(
        `insert into loans(user_id, business_id, party_id, principal_paise, start_date, frequency, fixed_installment_paise, day_of_week, day_of_month)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9)
         returning *`,
        [userId, businessId, b.party_id, b.principal_paise, b.start_date, b.frequency, b.fixed_installment_paise, b.day_of_week ?? null, b.day_of_month ?? null]
      );
      const loan = r.rows[0];
      await client.query(
        `insert into ledger_entries(loan_id, entry_type, amount_paise, occurred_on)
         values ($1,'disbursement',$2,$3)`,
        [loan.id, b.principal_paise, b.start_date]
      );
      await client.query("commit");

      const installmentRupees = Number(b.fixed_installment_paise) / 100;
      const maxRupees = Math.max(installmentRupees * 5, installmentRupees);
      const mandateSchedule = {
        frequency: b.frequency as "weekly" | "monthly",
        day_of_week: b.day_of_week ?? null,
        day_of_month: b.day_of_month ?? null
      };
      let registration_url_upi: string | null = null;
      let registration_url_card: string | null = null;
      let registration_error: string | null = null;
      if (env.PAYMENTS_MODE === "razorpay") {
        const contactPhone = razorpayPhone(partyRow.phone);
        if (!contactPhone) {
          registration_error =
            "Add a 10-digit mobile number on this party. Razorpay needs it to create the Autopay link.";
        } else {
          const errors: string[] = [];
          for (const method of ["upi", "card"] as const) {
            try {
              const created = await createRazorpayRegistrationLink({
                userId,
                maxAmountPaise: rupeesToPaise(maxRupees),
                schedule: mandateSchedule,
                method,
                loanId: loan.id,
                contactOverride: { name: partyRow.name, phone: contactPhone }
              });
              if (method === "upi") registration_url_upi = created.registration_url;
              else registration_url_card = created.registration_url;
            } catch (e: any) {
              const msg = String(e?.error?.description || e?.message || "registration_link_failed");
              errors.push(
                /phone_required_for_razorpay|phone.*(required|invalid|missing)|contact.*(required|invalid|missing)/i.test(
                  msg
                )
                  ? "Add a 10-digit mobile number on this party. Razorpay needs it to create the Autopay link."
                  : `${method}: ${msg.slice(0, 200)}`
              );
            }
          }
          if (errors.length) registration_error = errors.join(" · ");
          const refreshed = await pool.query(`select * from loans where id=$1`, [loan.id]);
          if (refreshed.rows[0]) Object.assign(loan, refreshed.rows[0]);
        }
      }

      res.status(201).json({
        loan,
        registration_url: registration_url_upi ?? registration_url_card,
        registration_url_upi,
        registration_url_card,
        registration_error,
        max_amount_rupees: maxRupees
      });
    } catch (e) {
      await client.query("rollback");
      throw e;
    } finally {
      client.release();
    }
  }
);

app.get("/loans", requireAuth, books("loans"), async (req: AuthedRequest, res) => {
  const userId = req.auth!.booksUserId;
  const businessId = req.auth!.businessId;
  const r = await pool.query(
    `select l.*, p.name as party_name
       from loans l
       join parties p on p.id = l.party_id
      where l.user_id = $1 and l.business_id = $2
      order by l.created_at desc
      limit 200`,
    [userId, businessId]
  );
  res.json({ loans: r.rows });
});

app.get("/loans/summary", requireAuth, books("loans"), async (req: AuthedRequest, res) => {
  const userId = req.auth!.booksUserId;
  const businessId = req.auth!.businessId;
  const loansRes = await pool.query(
    `select l.id, p.name as party_name, p.phone as party_phone, l.frequency, l.start_date, l.day_of_week, l.day_of_month,
            l.fixed_installment_paise, l.status, l.principal_paise,
            l.autopay_upi_url, l.autopay_card_url,
            ic.autopay_frequency, ic.autopay_day_of_week, ic.autopay_day_of_month,
            coalesce(t.total, l.principal_paise) as outstanding_paise
       from loans l
       join parties p on p.id = l.party_id
       left join user_interest_config ic on ic.user_id = l.user_id
       left join (
         select loan_id, sum(amount_paise) as total
           from ledger_entries
          where deleted_at is null
          group by loan_id
       ) t on t.loan_id = l.id
      where l.user_id=$1 and l.business_id=$2
      order by l.created_at desc
      limit 200`,
    [userId, businessId]
  );

  const mandateRes = await pool.query(
    `select status
       from mandates
      where user_id=$1
      order by created_at desc
      limit 1`,
    [userId]
  );
  const autopay_status = mandateRes.rows[0]?.status ?? null;

  // Repair loans that were saved without a disbursement ledger row.
  for (const l of loansRes.rows) {
    const hasLedger = await pool.query(
      `select 1 from ledger_entries where loan_id=$1 and deleted_at is null limit 1`,
      [l.id]
    );
    if (!hasLedger.rowCount && Number(l.principal_paise) > 0) {
      await pool.query(
        `insert into ledger_entries(loan_id, entry_type, amount_paise, occurred_on, note)
         values ($1,'disbursement',$2,$3,'Backfilled missing disbursement')`,
        [l.id, l.principal_paise, isoDateFromDb(l.start_date)]
      );
      l.outstanding_paise = l.principal_paise;
    }
  }

  const today = toISODate(new Date());
  const loans = loansRes.rows.map((l) => {
    const start_date = isoDateFromDb(l.start_date);
    const schedule = effectiveSchedule({
      frequency: l.frequency,
      start_date,
      day_of_week: l.day_of_week,
      day_of_month: l.day_of_month,
      autopay_frequency: l.autopay_frequency,
      autopay_day_of_week: l.autopay_day_of_week,
      autopay_day_of_month: l.autopay_day_of_month
    });
    return {
      ...l,
      start_date,
      frequency: schedule.frequency,
      day_of_week: schedule.day_of_week,
      day_of_month: schedule.day_of_month,
      next_due_on:
        l.status === "closed" || Number(l.outstanding_paise) <= 0 ? null : computeNextDueOn(schedule, today)
    };
  });

  res.json({ loans, autopay_status });
});

app.get("/me/summary", requireAuth, async (req: AuthedRequest, res) => {
  const userId = req.auth!.booksUserId;
  const businessId = req.auth!.businessId;
  const summary = await pool.query(
    `select coalesce(sum(amount_paise),0) as total_outstanding_paise
       from ledger_entries e
       join loans l on l.id = e.loan_id
      where l.user_id=$1 and l.business_id=$2 and e.deleted_at is null`,
    [userId, businessId]
  );

  const loansRes = await pool.query(
    `select l.id, p.name as party_name, l.frequency, l.status, l.start_date, l.day_of_week, l.day_of_month,
            ic.autopay_frequency, ic.autopay_day_of_week, ic.autopay_day_of_month,
            coalesce(t.total,0) as outstanding_paise
       from loans l
       join parties p on p.id = l.party_id
       left join user_interest_config ic on ic.user_id = l.user_id
       left join (
         select loan_id, sum(amount_paise) as total
           from ledger_entries
          where deleted_at is null
          group by loan_id
       ) t on t.loan_id = l.id
      where l.user_id=$1 and l.business_id=$2
      order by l.created_at desc
      limit 200`,
    [userId, businessId]
  );

  const today = toISODate(new Date());
  const loans = loansRes.rows.map((l) => {
    const start_date = isoDateFromDb(l.start_date);
    const schedule = effectiveSchedule({
      frequency: l.frequency,
      start_date,
      day_of_week: l.day_of_week,
      day_of_month: l.day_of_month,
      autopay_frequency: l.autopay_frequency,
      autopay_day_of_week: l.autopay_day_of_week,
      autopay_day_of_month: l.autopay_day_of_month
    });
    return {
      ...l,
      start_date,
      frequency: schedule.frequency,
      day_of_week: schedule.day_of_week,
      day_of_month: schedule.day_of_month,
      next_due_on:
        l.status === "closed" || Number(l.outstanding_paise) <= 0 ? null : computeNextDueOn(schedule, today)
    };
  });

  const nextDue = loans.map((l) => l.next_due_on).filter(Boolean).sort()?.[0] ?? null;

  const mandateRes = await pool.query(
    `select id, status, max_amount_paise, created_at
       from mandates
      where user_id=$1
      order by created_at desc
      limit 1`,
    [userId]
  );

  res.json({
    totals: { outstanding_paise: Number(summary.rows[0].total_outstanding_paise) },
    next_due_on: nextDue,
    autopay: { mandate: mandateRes.rows[0] ?? null },
    loans
  });
});

app.get("/loans/:loanId/ledger", requireAuth, books("ledger"), async (req: AuthedRequest, res) => {
  const userId = req.auth!.booksUserId;
  const businessId = req.auth!.businessId;
  const { loanId } = req.params;
  const owns = await pool.query(
    `select principal_paise from loans where id=$1 and user_id=$2 and business_id=$3`,
    [loanId, userId, businessId]
  );
  if (owns.rowCount === 0) return res.status(404).json({ error: "loan_not_found" });

  const entries = await pool.query(
    `select id, entry_type, amount_paise, occurred_on::text as occurred_on, note, payment_attempt_id, created_at
       from ledger_entries
      where loan_id=$1 and deleted_at is null
      order by occurred_on asc, created_at asc`,
    [loanId]
  );

  const totals = await pool.query(
    `select
        coalesce(sum(case when entry_type in ('disbursement','adjustment') then amount_paise else 0 end),0) as added,
        coalesce(sum(case when entry_type='repayment' then amount_paise else 0 end),0) as repaid,
        coalesce(sum(case when entry_type in ('interest','late_fee') then amount_paise else 0 end),0) as interest
       from ledger_entries
      where loan_id=$1 and deleted_at is null`,
    [loanId]
  );

  const principal = Number(owns.rows[0].principal_paise);
  const added = Number(totals.rows[0].added);
  const repaid = Number(totals.rows[0].repaid); // negative
  const interest = Number(totals.rows[0].interest);
  const outstanding = added + repaid + interest;

  res.json({ entries: entries.rows, summary: { principal, added, repaid, interest, outstanding } });
});

app.get("/loans/:loanId/statement", requireAuth, books("ledger"), async (req: AuthedRequest, res) => {
  const userId = req.auth!.booksUserId;
  const businessId = req.auth!.businessId;
  const { loanId } = req.params;

  const loanRes = await pool.query(
    `select id, user_id, party_id, principal_paise, start_date, frequency, fixed_installment_paise, day_of_week, day_of_month, status
       from loans
      where id=$1 and user_id=$2 and business_id=$3`,
    [loanId, userId, businessId]
  );
  const loan = loanRes.rows[0];
  if (!loan) return res.status(404).json({ error: "loan_not_found" });

  const totals = await pool.query(
    `select
        coalesce(sum(case when entry_type in ('disbursement','adjustment') then amount_paise else 0 end),0) as disbursed_and_adjusted,
        coalesce(sum(case when entry_type='repayment' then amount_paise else 0 end),0) as repaid,
        coalesce(sum(case when entry_type in ('interest','late_fee') then amount_paise else 0 end),0) as interest
       from ledger_entries
      where loan_id=$1 and deleted_at is null`,
    [loanId]
  );

  const disbursed = Number(totals.rows[0].disbursed_and_adjusted);
  const repaid = Number(totals.rows[0].repaid); // negative
  const interest = Number(totals.rows[0].interest);
  const outstanding = disbursed + repaid + interest;

  const cfg = await pool.query(
    `select autopay_frequency, autopay_day_of_week, autopay_day_of_month
       from user_interest_config where user_id=$1`,
    [userId]
  );
  const startDate = isoDateFromDb(loan.start_date);
  const schedule = effectiveSchedule({
    frequency: loan.frequency,
    start_date: startDate,
    day_of_week: loan.day_of_week,
    day_of_month: loan.day_of_month,
    autopay_frequency: cfg.rows[0]?.autopay_frequency,
    autopay_day_of_week: cfg.rows[0]?.autopay_day_of_week,
    autopay_day_of_month: cfg.rows[0]?.autopay_day_of_month
  });
  const nextDueOn =
    loan.status === "closed" || outstanding <= 0 ? null : computeNextDueOn(schedule, toISODate(new Date()));

  // Autopay status for user
  const mandateRes = await pool.query(
    `select id, status, max_amount_paise, created_at
       from mandates
      where user_id=$1
      order by created_at desc
      limit 1`,
    [userId]
  );
  const mandate = mandateRes.rows[0] ?? null;

  res.json({
    loan,
    totals: { disbursed, repaid, interest, outstanding },
    schedule: { next_due_on: nextDueOn },
    autopay: { mandate }
  });
});

app.post(
  "/loans/:loanId/disburse",
  requireAuth,
  books("ledger"),
  validateBody(z.object({ amount_paise: z.number().int().positive(), occurred_on: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) })),
  async (req: AuthedRequest, res) => {
    const userId = req.auth!.booksUserId;
    const businessId = req.auth!.businessId;
    const { loanId } = req.params;
    const b = req.body as any;
    const owns = await pool.query(`select status from loans where id=$1 and user_id=$2 and business_id=$3`, [
      loanId,
      userId,
      businessId
    ]);
    if (owns.rowCount === 0) return res.status(404).json({ error: "loan_not_found" });
    if (owns.rows[0].status !== "active") return res.status(400).json({ error: "loan_closed" });
    const r = await pool.query(
      `insert into ledger_entries(loan_id, entry_type, amount_paise, occurred_on)
       values ($1,'disbursement',$2,$3) returning *`,
      [loanId, b.amount_paise, b.occurred_on]
    );
    res.status(201).json({ entry: r.rows[0] });
  }
);

app.post(
  "/loans/:loanId/repay",
  requireAuth,
  books("ledger"),
  validateBody(z.object({ amount_paise: z.number().int().positive(), occurred_on: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) })),
  async (req: AuthedRequest, res) => {
    const userId = req.auth!.booksUserId;
    const businessId = req.auth!.businessId;
    const { loanId } = req.params;
    const b = req.body as any;
    const owns = await pool.query(`select status from loans where id=$1 and user_id=$2 and business_id=$3`, [
      loanId,
      userId,
      businessId
    ]);
    if (owns.rowCount === 0) return res.status(404).json({ error: "loan_not_found" });
    if (owns.rows[0].status !== "active") return res.status(400).json({ error: "loan_closed" });
    const r = await pool.query(
      `insert into ledger_entries(loan_id, entry_type, amount_paise, occurred_on)
       values ($1,'repayment',$2,$3) returning *`,
      [loanId, -Math.abs(b.amount_paise), b.occurred_on]
    );
    res.status(201).json({ entry: r.rows[0] });
  }
);

registerFeatureRoutes(app);

app.post("/webhooks/razorpay", async (req, res) => {
  const verified = verifyRazorpayWebhook(req);
  const eventType = req.body?.event ?? null;
  const eventId =
    req.body?.payload?.payment?.entity?.id ??
    req.body?.payload?.token?.entity?.id ??
    req.body?.payload?.order?.entity?.id ??
    null;

  let applied = false;
  let applyReason: string | undefined;
  if (verified) {
    const result = await applyRazorpayWebhook(req.body);
    applied = result.applied;
    applyReason = result.reason;
  }

  await pool.query(
    `insert into webhook_events(provider, event_id, event_type, payload, signature_verified, processed_at)
     values ('razorpay', $1, $2, $3::jsonb, $4, now())`,
    [eventId, eventType, JSON.stringify({ ...(req.body ?? {}), _applied: applied, _apply_reason: applyReason }), verified]
  );

  res.json({ ok: true, signature_verified: verified, applied });
});

app.listen(env.PORT, () => {
  // eslint-disable-next-line no-console
  console.log(`backend listening on http://localhost:${env.PORT}`);
});

