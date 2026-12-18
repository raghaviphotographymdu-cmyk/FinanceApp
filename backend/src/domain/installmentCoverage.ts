import { pool } from "../db/pool.js";
import { addDaysISO } from "./dates.js";
import { type LoanSchedule, isScheduledDueOn } from "./schedule.js";

/** Inclusive installment window for a due date (previous due exclusive → due + grace). */
export function installmentPeriodBounds(
  schedule: LoanSchedule,
  dueOn: string,
  startDate: string,
  graceDays = 0
): { from: string; to: string } {
  const prev = previousScheduledDueOn(schedule, dueOn, startDate);
  const from = prev ? addDaysISO(prev, 1) : startDate;
  const to = addDaysISO(dueOn, Math.max(0, graceDays));
  return { from, to };
}

/** Previous scheduled due strictly before dueOn, or null. */
export function previousScheduledDueOn(
  schedule: LoanSchedule,
  dueOn: string,
  startDate: string
): string | null {
  for (let back = 1; back <= 400; back++) {
    const d = addDaysISO(dueOn, -back);
    if (d < startDate) return null;
    if (isScheduledDueOn(schedule, d)) return d;
  }
  return null;
}

/** Which due date a payment date belongs to (supports early pay and grace). */
export function dueOnCoveringDate(
  schedule: LoanSchedule,
  occurredOn: string,
  startDate: string,
  graceDays = 0
): string | null {
  for (let delta = -40; delta <= 40; delta++) {
    const d = addDaysISO(occurredOn, delta);
    if (d < startDate) continue;
    if (!isScheduledDueOn(schedule, d)) continue;
    const { from, to } = installmentPeriodBounds(schedule, d, startDate, graceDays);
    if (occurredOn >= from && occurredOn <= to) return d;
  }
  return null;
}

/** Manual (non-Autopay) repayments toward this due period, in paise. */
export async function manualPaidTowardDue(params: {
  loanId: string;
  dueOn: string;
  schedule: LoanSchedule;
  startDate: string;
  graceDays?: number;
}): Promise<number> {
  const graceDays = params.graceDays ?? 0;
  const { from, to } = installmentPeriodBounds(
    params.schedule,
    params.dueOn,
    params.startDate,
    graceDays
  );
  const r = await pool.query(
    `select coalesce(sum(abs(amount_paise)), 0) as paid
       from ledger_entries
      where loan_id = $1
        and entry_type = 'repayment'
        and payment_attempt_id is null
        and deleted_at is null
        and occurred_on >= $2::date
        and occurred_on <= $3::date`,
    [params.loanId, from, to]
  );
  return Number(r.rows[0]?.paid ?? 0);
}

/** How much Autopay should still charge for this due (0 = skip). */
export async function remainingForDue(params: {
  loanId: string;
  dueOn: string;
  installmentPaise: number;
  schedule: LoanSchedule;
  startDate: string;
  graceDays?: number;
}): Promise<number> {
  const paid = await manualPaidTowardDue(params);
  return Math.max(0, Math.min(params.installmentPaise, params.installmentPaise - paid));
}
