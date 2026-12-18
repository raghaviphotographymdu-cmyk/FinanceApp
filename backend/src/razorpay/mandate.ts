import crypto from "node:crypto";
import { env } from "../env.js";
import { pool } from "../db/pool.js";
import { getRazorpay } from "./client.js";

export type MandateSchedule = {
  frequency: "weekly" | "monthly";
  day_of_week: number | null;
  day_of_month: number | null;
};

/** Razorpay registration links accept one method per link. */
export type RegistrationMethod = "upi" | "card";

function requireRazorpay() {
  const razorpay = getRazorpay();
  if (!razorpay) throw new Error("razorpay_not_configured");
  if (!env.RAZORPAY_KEY_ID) throw new Error("razorpay_not_configured");
  return razorpay;
}

/** Razorpay weekly recurring_value is 1..7 (Mon=1 ... Sun=7). Our day_of_week is 0=Sun..6=Sat. */
export function razorpayRecurringValue(schedule: MandateSchedule): number {
  if (schedule.frequency === "weekly") {
    const dow = schedule.day_of_week ?? 1;
    return dow === 0 ? 7 : dow;
  }
  return schedule.day_of_month ?? 1;
}

function mandateExpireAt(): number {
  // ~10 years
  return Math.floor(Date.now() / 1000) + 10 * 365 * 24 * 60 * 60;
}

/** Last 10 digits of an Indian mobile number. Razorpay rejects missing or all-zero numbers. */
export function razorpayPhone(raw: unknown): string | null {
  const digits = String(raw ?? "").replace(/\D/g, "");
  const contact = digits.length >= 10 ? digits.slice(-10) : "";
  if (!contact || /^0+$/.test(contact)) return null;
  return contact;
}

export type RazorpayContact = { name: string; contact: string; email: string };

async function loadUserContact(userId: string, override?: { name?: string; phone?: string | null; email?: string | null }): Promise<RazorpayContact> {
  const r = await pool.query(`select id, name, phone, email from users where id=$1`, [userId]);
  const user = r.rows[0];
  if (!user) throw new Error("user_not_found");
  const contact = razorpayPhone(override?.phone ?? user.phone);
  if (!contact) {
    throw new Error("phone_required_for_razorpay");
  }
  const email =
    (override?.email ? String(override.email) : null) ||
    (user.email ? String(user.email) : null) ||
    `${user.id.replace(/-/g, "").slice(0, 12)}@financeapp.local`;
  return {
    name: String(override?.name || user.name || "Customer"),
    contact,
    email
  };
}

export async function startRazorpayMandateRegistration(params: {
  userId: string;
  maxAmountPaise: number;
  schedule: MandateSchedule;
  method?: RegistrationMethod;
}) {
  const razorpay = requireRazorpay();
  const contact = await loadUserContact(params.userId);
  const method: RegistrationMethod = params.method === "card" ? "card" : "upi";

  const customer = (await razorpay.customers.create({
    name: contact.name,
    email: contact.email,
    contact: contact.contact,
    fail_existing: 0,
    notes: { financeapp_user_id: params.userId }
  })) as { id: string };

  const order = (await razorpay.orders.create({
    amount: 100,
    currency: "INR",
    customer_id: customer.id,
    method,
    receipt: `ap-${params.userId.slice(0, 8)}-${Date.now().toString(36)}`.slice(0, 40),
    notes: {
      financeapp_user_id: params.userId,
      purpose: `${method}_autopay_registration`
    },
    token: {
      max_amount: params.maxAmountPaise,
      expire_at: mandateExpireAt(),
      frequency: params.schedule.frequency,
      recurring_value: razorpayRecurringValue(params.schedule),
      recurring_type: "on"
    }
  } as any)) as { id: string };

  await pool.query(
    `update mandates set status='cancelled', updated_at=now()
      where user_id=$1 and status in ('active','paused','created')`,
    [params.userId]
  );

  const inserted = await pool.query(
    `insert into mandates(
        user_id, status, max_amount_paise, frequency, day_of_week, day_of_month,
        provider, provider_customer_id, provider_order_id
      ) values ($1,'created',$2,$3,$4,$5,'razorpay',$6,$7)
      returning *`,
    [
      params.userId,
      params.maxAmountPaise,
      params.schedule.frequency,
      params.schedule.day_of_week,
      params.schedule.day_of_month,
      customer.id,
      order.id
    ]
  );

  return {
    mandate: inserted.rows[0],
    checkout: {
      key_id: env.RAZORPAY_KEY_ID!,
      order_id: order.id,
      customer_id: customer.id,
      name: contact.name,
      email: contact.email,
      contact: contact.contact,
      description: `${method === "card" ? "Card" : "UPI"} Autopay registration`,
      amount: 100,
      currency: "INR",
      recurring: "1"
    }
  };
}

/** Creates a shareable Razorpay link. The borrower opens it and approves Autopay without logging into this app. */
export async function createRazorpayRegistrationLink(params: {
  userId: string;
  maxAmountPaise: number;
  schedule: MandateSchedule;
  method?: RegistrationMethod;
  loanId?: string | null;
  /** Prefer the borrower's / party's mobile when the books owner has no phone. */
  contactOverride?: { name?: string; phone?: string | null; email?: string | null };
}) {
  const razorpay = requireRazorpay();
  const contact = await loadUserContact(params.userId, params.contactOverride);
  const method: RegistrationMethod = params.method === "card" ? "card" : "upi";
  const nowSec = Math.floor(Date.now() / 1000);
  const linkExpireBy = nowSec + 7 * 24 * 60 * 60;
  const label = method === "card" ? "Card Autopay" : "UPI Autopay";

  const link = (await razorpay.subscriptions.createRegistrationLink({
    customer: {
      name: contact.name,
      email: contact.email,
      contact: contact.contact
    },
    type: "link",
    amount: 100,
    currency: "INR",
    description: `${label} for ${contact.name}`.slice(0, 50),
    subscription_registration: {
      method,
      max_amount: params.maxAmountPaise,
      expire_at: mandateExpireAt(),
      // as_presented: no fixed Razorpay Plan. Debit amount/day are decided by our
      // collections job (per-borrower installment, outstanding, late fees).
      frequency: "as_presented"
    },
    receipt: `rl-${params.userId.slice(0, 8)}-${Date.now().toString(36)}`.slice(0, 40),
    email_notify: false,
    sms_notify: false,
    expire_by: linkExpireBy,
    notes: {
      financeapp_user_id: params.userId,
      financeapp_loan_id: params.loanId ?? "",
      purpose: `${method}_autopay_registration_link`,
      method
    }
  } as any)) as {
    id?: string;
    short_url?: string;
    customer_id?: string;
    order_id?: string;
    customer_details?: { id?: string };
  };

  const shortUrl = link.short_url;
  if (!shortUrl) throw new Error("registration_link_missing_url");

  const customerId =
    link.customer_id ??
    link.customer_details?.id ??
    null;

  // Keep other method's pending links. Only replace active/paused or same-method drafts.
  await pool.query(
    `update mandates set status='cancelled', updated_at=now()
      where user_id=$1
        and status in ('active','paused','created')
        and (
          status in ('active','paused')
          or coalesce(registration_method, '') = $2
          or (registration_method is null and $2 = 'upi')
        )`,
    [params.userId, method]
  );

  const inserted = await pool.query(
    `insert into mandates(
        user_id, status, max_amount_paise, frequency, day_of_week, day_of_month,
        provider, provider_customer_id, provider_order_id, registration_url, registration_method
      ) values ($1,'created',$2,$3,$4,$5,'razorpay',$6,$7,$8,$9)
      returning *`,
    [
      params.userId,
      params.maxAmountPaise,
      params.schedule.frequency,
      params.schedule.day_of_week,
      params.schedule.day_of_month,
      customerId,
      link.order_id ?? link.id ?? null,
      shortUrl,
      method
    ]
  );

  if (params.loanId) {
    const col = method === "card" ? "autopay_card_url" : "autopay_upi_url";
    await pool.query(`update loans set ${col}=$2 where id=$1 and user_id=$3`, [
      params.loanId,
      shortUrl,
      params.userId
    ]);
  }

  return {
    mandate: inserted.rows[0],
    registration_url: shortUrl,
    method,
    expires_at: new Date(linkExpireBy * 1000).toISOString()
  };
}

/** Pulls the latest Razorpay token for a pending mandate so Test mode works without a public webhook. */
export async function syncRazorpayMandate(userId: string) {
  const razorpay = requireRazorpay();
  const pending = await pool.query(
    `select id, provider_customer_id, provider_mandate_id, status
       from mandates
      where user_id=$1 and provider='razorpay'
      order by created_at desc
      limit 1`,
    [userId]
  );
  const mandate = pending.rows[0];
  if (!mandate) throw new Error("mandate_not_found");
  if (mandate.status === "active" && mandate.provider_mandate_id) return mandate;
  if (!mandate.provider_customer_id) throw new Error("razorpay_customer_missing");

  const tokens = (await razorpay.customers.fetchTokens(mandate.provider_customer_id)) as {
    items?: Array<{ id: string; status?: string }>;
  };
  const confirmed = (tokens.items ?? []).find((t) => t.status === "confirmed");
  if (!confirmed) {
    return { ...mandate, sync: "waiting_for_approval", tokens: tokens.items ?? [] };
  }

  const r = await pool.query(
    `update mandates
        set status='active', provider_mandate_id=$2, updated_at=now()
      where id=$1
      returning *`,
    [mandate.id, confirmed.id]
  );
  return { ...r.rows[0], sync: "activated" };
}

export function verifyCheckoutSignature(params: {
  orderId: string;
  paymentId: string;
  signature: string;
}): boolean {
  if (!env.RAZORPAY_KEY_SECRET) return false;
  const expected = crypto
    .createHmac("sha256", env.RAZORPAY_KEY_SECRET)
    .update(`${params.orderId}|${params.paymentId}`)
    .digest("hex");
  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(params.signature, "utf8");
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export async function confirmRazorpayMandate(params: {
  userId: string;
  orderId: string;
  paymentId: string;
  signature: string;
}) {
  if (!verifyCheckoutSignature(params)) throw new Error("invalid_payment_signature");
  const razorpay = requireRazorpay();
  const payment = (await razorpay.payments.fetch(params.paymentId)) as {
    id: string;
    status: string;
    order_id?: string;
    customer_id?: string;
    token_id?: string;
  };
  if (payment.order_id && payment.order_id !== params.orderId) throw new Error("order_mismatch");

  let tokenId = payment.token_id ?? null;
  if (!tokenId && payment.customer_id) {
    const tokens = (await razorpay.customers.fetchTokens(payment.customer_id)) as { items?: Array<{ id: string; status?: string }> };
    const confirmed = (tokens.items ?? []).find((t) => t.status === "confirmed") ?? tokens.items?.[0];
    tokenId = confirmed?.id ?? null;
  }
  if (!tokenId) throw new Error("token_not_ready");

  const r = await pool.query(
    `update mandates
        set status='active',
            provider_mandate_id=$3,
            provider_customer_id=coalesce(provider_customer_id, $4),
            updated_at=now()
      where user_id=$1
        and provider_order_id=$2
        and status in ('created','active')
      returning *`,
    [params.userId, params.orderId, tokenId, payment.customer_id ?? null]
  );
  if (!r.rowCount) throw new Error("mandate_not_found");
  return r.rows[0];
}

export async function chargeRazorpayMandate(params: {
  userId: string;
  mandateId: string;
  amountPaise: number;
  attemptId: string;
}): Promise<
  | { ok: true; provider_payment_id: string; provider_status: string }
  | { ok: false; failure_reason: string; provider_status?: string }
> {
  const razorpay = getRazorpay();
  if (!razorpay) return { ok: false, failure_reason: "razorpay_not_configured" };

  const mandateRes = await pool.query(
    `select id, status, max_amount_paise, provider_customer_id, provider_mandate_id
       from mandates where id=$1 and user_id=$2`,
    [params.mandateId, params.userId]
  );
  const mandate = mandateRes.rows[0];
  if (!mandate || mandate.status !== "active") return { ok: false, failure_reason: "mandate_not_active" };
  if (!mandate.provider_customer_id || !mandate.provider_mandate_id) {
    return { ok: false, failure_reason: "razorpay_token_missing" };
  }
  if (mandate.max_amount_paise != null && params.amountPaise > Number(mandate.max_amount_paise)) {
    return { ok: false, failure_reason: "above_mandate_cap" };
  }

  const contact = await loadUserContact(params.userId);
  try {
    const order = (await razorpay.orders.create({
      amount: params.amountPaise,
      currency: "INR",
      payment_capture: true,
      receipt: `deb-${params.attemptId.replace(/-/g, "").slice(0, 32)}`,
      notes: {
        financeapp_user_id: params.userId,
        financeapp_attempt_id: params.attemptId,
        purpose: "upi_autopay_debit"
      }
    })) as { id: string };

    const payment = (await razorpay.payments.createRecurringPayment({
      email: contact.email,
      contact: contact.contact,
      amount: params.amountPaise,
      currency: "INR",
      order_id: order.id,
      customer_id: mandate.provider_customer_id,
      token: mandate.provider_mandate_id,
      recurring: "1",
      description: "Loan installment autopay",
      notes: {
        financeapp_attempt_id: params.attemptId
      }
    } as any)) as { razorpay_payment_id?: string; razorpay_order_id?: string };

    const paymentId = payment.razorpay_payment_id;
    if (!paymentId) return { ok: false, failure_reason: "razorpay_charge_no_payment_id" };

    const fetched = (await razorpay.payments.fetch(paymentId)) as { id: string; status: string };
    if (fetched.status === "captured" || fetched.status === "authorized") {
      return { ok: true, provider_payment_id: fetched.id, provider_status: fetched.status };
    }
    return { ok: false, failure_reason: `razorpay_${fetched.status}`, provider_status: fetched.status };
  } catch (e: any) {
    const reason =
      e?.error?.description ||
      e?.error?.code ||
      e?.message ||
      "razorpay_charge_failed";
    return { ok: false, failure_reason: String(reason).slice(0, 200) };
  }
}

export async function applyRazorpayWebhook(payload: any): Promise<{ applied: boolean; reason?: string }> {
  const event = String(payload?.event ?? "");
  const token = payload?.payload?.token?.entity;
  const payment = payload?.payload?.payment?.entity;

  if (event.startsWith("token.") && token?.id) {
    const status = String(token.status ?? "");
    const customerId = token.customer_id ? String(token.customer_id) : null;
    let next: string | null = null;
    if (status === "confirmed") next = "active";
    else if (status === "rejected" || status === "cancelled" || status === "paused") {
      next = status === "paused" ? "paused" : status === "cancelled" ? "cancelled" : "failed";
    }
    if (!next) return { applied: false, reason: "token_status_ignored" };

    const r = await pool.query(
      `update mandates
          set status=$2,
              provider_mandate_id=coalesce(provider_mandate_id, $1),
              updated_at=now()
        where provider='razorpay'
          and (
            provider_mandate_id=$1
            or ($3::text is not null and provider_customer_id=$3 and status in ('created','active','paused'))
          )
        returning id`,
      [String(token.id), next, customerId]
    );
    return { applied: (r.rowCount ?? 0) > 0 };
  }

  if ((event === "payment.captured" || event === "payment.authorized") && payment?.token_id) {
    const userIdFromNotes = payment?.notes?.financeapp_user_id ? String(payment.notes.financeapp_user_id) : null;
    const r = await pool.query(
      `update mandates
          set status='active',
              provider_mandate_id=coalesce(provider_mandate_id, $1),
              provider_customer_id=coalesce(provider_customer_id, $2),
              updated_at=now()
        where provider='razorpay'
          and (
            provider_order_id=$3
            or provider_mandate_id=$1
            or ($2::text is not null and provider_customer_id=$2 and status='created')
            or ($4::uuid is not null and user_id=$4::uuid and status='created')
          )
        returning id`,
      [
        String(payment.token_id),
        payment.customer_id ? String(payment.customer_id) : null,
        payment.order_id ? String(payment.order_id) : null,
        userIdFromNotes
      ]
    );
    return { applied: (r.rowCount ?? 0) > 0 };
  }

  return { applied: false, reason: "event_ignored" };
}
