import { env } from "../env.js";
import { pool } from "../db/pool.js";
import { chargeRazorpayMandate } from "../razorpay/mandate.js";

export type ChargeResult =
  | { ok: true; provider: "mock" | "razorpay"; provider_payment_id: string; provider_status: string }
  | { ok: false; provider: "mock" | "razorpay"; failure_reason: string; provider_status?: string };

const provider = (): "mock" | "razorpay" => (env.PAYMENTS_MODE === "mock" ? "mock" : "razorpay");

export async function chargeFixedInstallment(params: {
  userId: string;
  mandateId?: string | null;
  amountPaise: number;
  attemptId: string;
}): Promise<ChargeResult> {
  let mandateId = params.mandateId ?? null;
  if (!mandateId) {
    const latest = await pool.query(
      `select id from mandates where user_id=$1 order by created_at desc limit 1`,
      [params.userId]
    );
    mandateId = latest.rows[0]?.id ?? null;
  }

  if (!mandateId) {
    return { ok: false, provider: provider(), failure_reason: "no_active_mandate" };
  }

  const mandateRes = await pool.query(
    `select id, status, max_amount_paise, provider from mandates where id=$1 and user_id=$2`,
    [mandateId, params.userId]
  );
  const mandate = mandateRes.rows[0];
  if (!mandate || mandate.status !== "active") {
    return { ok: false, provider: provider(), failure_reason: "mandate_not_active" };
  }
  if (mandate.max_amount_paise != null && params.amountPaise > Number(mandate.max_amount_paise)) {
    return { ok: false, provider: provider(), failure_reason: "above_mandate_cap" };
  }

  if (env.PAYMENTS_MODE === "mock" || mandate.provider === "mock") {
    return {
      ok: true,
      provider: "mock",
      provider_payment_id: `mock_pay_${params.attemptId}`,
      provider_status: "captured"
    };
  }

  const charged = await chargeRazorpayMandate({
    userId: params.userId,
    mandateId,
    amountPaise: params.amountPaise,
    attemptId: params.attemptId
  });
  if (!charged.ok) {
    return {
      ok: false,
      provider: "razorpay",
      failure_reason: charged.failure_reason,
      provider_status: charged.provider_status
    };
  }
  return {
    ok: true,
    provider: "razorpay",
    provider_payment_id: charged.provider_payment_id,
    provider_status: charged.provider_status
  };
}

export const NON_RETRY_REASONS = new Set([
  "no_active_mandate",
  "mandate_not_active",
  "above_mandate_cap",
  "loan_closed",
  "ledger_post_failed",
  "razorpay_not_configured",
  "razorpay_token_missing",
  "razorpay_charge_no_payment_id",
  "razorpay_charge_failed",
  "nothing_outstanding",
  "phone_required_for_razorpay"
]);
