import { pool } from "../db/pool.js";
import { addDaysISO, isoDateFromDb, toISODate } from "../domain/dates.js";
import {
  dueOnCoveringDate,
  remainingForDue
} from "../domain/installmentCoverage.js";
import {
  computeRunDateForAttempt,
  effectiveSchedule,
  isScheduledDueOn,
  type LoanSchedule
} from "../domain/schedule.js";
import { chargeFixedInstallment, NON_RETRY_REASONS } from "../payments/payments.js";
import { accrueLateFeePaise, accrueSimpleInterestPaise } from "../domain/interest.js";

function normalizeDbDate(v: unknown): string {
  return isoDateFromDb(v);
}

type ActiveLoanRow = {
  id: string;
  user_id: string;
  fixed_installment_paise: string | number;
  start_date: string;
  frequency: "weekly" | "monthly";
  day_of_week: number | null;
  day_of_month: number | null;
  autopay_frequency: string | null;
  autopay_day_of_week: number | null;
  autopay_day_of_month: number | null;
  grace_days: number | null;
  late_fee_percent_per_day: string | number | null;
  rounding_mode: string | null;
};

export async function runCollectionsTick(now = new Date()) {
  await recoverStuckAttempts();
  const today = toISODate(now);

  const loans = await loadActiveLoansWithGrace();
  const lateFees = await accrueOverdueLateFees(loans, today);
  const queued = await queueDueAttemptsForDate(loans, today);
  const processed = await processQueuedAttemptsForDate(today);
  return { today, queued, processed, lateFees };
}

/** Run queue + process only for a single user (admin trigger). */
export async function runCollectionsTickForUser(
  userId: string,
  now = new Date(),
  opts: { forceToday?: boolean } = {}
) {
  await recoverStuckAttempts();
  const today = toISODate(now);
  const loans = (await loadActiveLoansWithGrace()).filter((l) => l.user_id === userId);
  const forceToday = opts.forceToday === true;
  const lateFees = await accrueOverdueLateFees(loans, today);
  const queued = await queueDueAttemptsForDate(loans, today, { forceToday });
  const processed = await processQueuedAttemptsForUser(today, userId, { skipGrace: forceToday });
  return { today, queued, processed, userId, forceToday, lateFees };
}

async function loadActiveLoansWithGrace(): Promise<ActiveLoanRow[]> {
  const r = await pool.query(
    `select l.id, l.user_id, l.fixed_installment_paise, l.start_date, l.frequency, l.day_of_week, l.day_of_month,
            ic.autopay_frequency, ic.autopay_day_of_week, ic.autopay_day_of_month,
            coalesce(ic.grace_days, 0) as grace_days,
            coalesce(ic.late_fee_percent_per_day, 1) as late_fee_percent_per_day,
            coalesce(ic.rounding_mode, 'rupee') as rounding_mode
       from loans l
       left join user_interest_config ic on ic.user_id = l.user_id
      where l.status='active'`
  );
  return r.rows;
}

async function recoverStuckAttempts() {
  await pool.query(
    `update payment_attempts
        set status='queued', updated_at=now()
      where status='processing'
        and updated_at < now() - interval '2 minutes'`
  );
}

async function outstandingPaise(loanId: string): Promise<number> {
  const r = await pool.query(
    `select coalesce(sum(amount_paise),0) as total
       from ledger_entries
      where loan_id=$1 and deleted_at is null`,
    [loanId]
  );
  return Number(r.rows[0].total);
}

async function queueDueAttemptsForDate(
  loans: ActiveLoanRow[],
  today: string,
  opts: { forceToday?: boolean } = {}
) {
  let created = 0;

  for (const l of loans) {
    const schedule = effectiveSchedule({
      frequency: l.frequency,
      start_date: normalizeDbDate(l.start_date),
      day_of_week: l.day_of_week,
      day_of_month: l.day_of_month,
      autopay_frequency: l.autopay_frequency,
      autopay_day_of_week: l.autopay_day_of_week == null ? null : Number(l.autopay_day_of_week),
      autopay_day_of_month: l.autopay_day_of_month == null ? null : Number(l.autopay_day_of_month)
    });
    const owed = await outstandingPaise(l.id);
    if (owed <= 0) continue;

    const dueDates: string[] = [];
    if (opts.forceToday) {
      // Test path: charge today even if it is not the configured debit day.
      dueDates.push(today);
    } else {
      for (let back = 0; back <= 7; back++) {
        const dueOn = addDaysISO(today, -back);
        if (isScheduledDueOn(schedule, dueOn)) dueDates.push(dueOn);
      }
    }

    for (const dueOn of dueDates) {
      const installmentPaise =
        typeof l.fixed_installment_paise === "string"
          ? Number(l.fixed_installment_paise)
          : l.fixed_installment_paise;
      const graceDays = Number(l.grace_days ?? 0);
      const remaining = await remainingForDue({
        loanId: l.id,
        dueOn,
        installmentPaise,
        schedule,
        startDate: normalizeDbDate(l.start_date),
        graceDays
      });

      const mandateRes = await pool.query(
        `select id from mandates where user_id=$1 order by created_at desc limit 1`,
        [l.user_id]
      );
      const mandateId = mandateRes.rows[0]?.id ?? null;

      let attemptNo = 1;
      if (opts.forceToday) {
        const maxRes = await pool.query(
          `select coalesce(max(attempt_no), 0) as m
             from payment_attempts
            where user_id=$1 and loan_id=$2 and due_on=$3`,
          [l.user_id, l.id, dueOn]
        );
        attemptNo = Number(maxRes.rows[0]?.m ?? 0) + 1;
      }

      if (remaining <= 0) {
        const ins = await pool.query(
          `insert into payment_attempts(user_id, loan_id, mandate_id, due_on, attempt_no, amount_paise, status, failure_reason)
           values ($1,$2,$3,$4,$5,$6,'skipped','manual_payment')
           on conflict (user_id, loan_id, due_on, attempt_no) do nothing`,
          [l.user_id, l.id, mandateId, dueOn, attemptNo, installmentPaise]
        );
        created += ins.rowCount ?? 0;
        continue;
      }

      const ins = await pool.query(
        `insert into payment_attempts(user_id, loan_id, mandate_id, due_on, attempt_no, amount_paise, status)
         values ($1,$2,$3,$4,$5,$6,'queued')
         on conflict (user_id, loan_id, due_on, attempt_no) do nothing`,
        [l.user_id, l.id, mandateId, dueOn, attemptNo, remaining]
      );
      created += ins.rowCount ?? 0;
    }
  }

  return created;
}

async function processQueuedAttemptsForDate(today: string) {
    const r = await pool.query(
      `select pa.*
         from payment_attempts pa
        where pa.status='queued'
        order by pa.due_on asc, pa.attempt_no asc`
    );
  return settleQueued(r.rows, today);
}

async function processQueuedAttemptsForUser(
  today: string,
  userId: string,
  opts: { skipGrace?: boolean } = {}
) {
    const r = await pool.query(
      `select pa.*
         from payment_attempts pa
        where pa.status='queued' and pa.user_id=$1
        order by pa.due_on asc, pa.attempt_no asc`,
      [userId]
    );
  return settleQueued(r.rows, today, opts);
}

async function settleQueued(rows: any[], today: string, opts: { skipGrace?: boolean } = {}) {
  let succeeded = 0;
  let failed = 0;
  let skipped = 0;

  for (const pa of rows) {
    const loanRes = await pool.query(
      `select l.status, l.start_date, l.frequency, l.day_of_week, l.day_of_month, l.fixed_installment_paise,
              coalesce(ic.grace_days,0) as grace_days,
              ic.autopay_frequency, ic.autopay_day_of_week, ic.autopay_day_of_month
         from loans l
         left join user_interest_config ic on ic.user_id=l.user_id
        where l.id=$1`,
      [pa.loan_id]
    );
    const loan = loanRes.rows[0];
    if (!loan || loan.status !== "active") {
      await markFailed(pa.id, "loan_closed");
      failed++;
      continue;
    }

    const graceDays = opts.skipGrace ? 0 : Number(loan.grace_days ?? 0);
    const dueOn = normalizeDbDate(pa.due_on);
    // Force-test path skips grace; treat every queued attempt as runnable today.
    const shouldRunOn = opts.skipGrace ? today : computeRunDateForAttempt(dueOn, graceDays, pa.attempt_no);
    if (shouldRunOn > today) continue;

    const claimed = await pool.query(
      `update payment_attempts
          set status='processing', updated_at=now()
        where id=$1 and status='queued'
        returning id`,
      [pa.id]
    );
    if (!claimed.rowCount) continue;

    const schedule = loanScheduleFromRow(loan);
    const installmentPaise = Number(loan.fixed_installment_paise);
    const remaining = await remainingForDue({
      loanId: pa.loan_id,
      dueOn,
      installmentPaise,
      schedule,
      startDate: normalizeDbDate(loan.start_date),
      graceDays: opts.skipGrace ? 0 : graceDays
    });
    if (remaining <= 0) {
      await markSkipped(pa.id, "manual_payment");
      skipped++;
      continue;
    }

    const activeMandate = await pool.query(
      `select id from mandates where user_id=$1 and status='active' order by created_at desc limit 1`,
      [pa.user_id]
    );
    let mandateId = (activeMandate.rows[0]?.id as string | undefined) ?? (pa.mandate_id as string | null);
    if (!mandateId) {
      const latest = await pool.query(
        `select id from mandates where user_id=$1 order by created_at desc limit 1`,
        [pa.user_id]
      );
      mandateId = latest.rows[0]?.id ?? null;
    }
    if (mandateId && mandateId !== pa.mandate_id) {
      await pool.query(`update payment_attempts set mandate_id=$2, updated_at=now() where id=$1`, [pa.id, mandateId]);
    }

    const owedBefore = await outstandingPaise(pa.loan_id);
    if (owedBefore <= 0) {
      await markFailed(pa.id, "nothing_outstanding");
      failed++;
      continue;
    }

    await maybePostInterest(pa.loan_id, dueOn);
    const owed = await outstandingPaise(pa.loan_id);
    const amount = Math.min(Number(pa.amount_paise), remaining, Math.max(owed, 0));
    if (amount <= 0) {
      await markFailed(pa.id, "nothing_outstanding");
      failed++;
      continue;
    }
    if (amount !== Number(pa.amount_paise)) {
      await pool.query(`update payment_attempts set amount_paise=$2, updated_at=now() where id=$1`, [pa.id, amount]);
      pa.amount_paise = amount;
    }

    const charge = await chargeFixedInstallment({
      userId: pa.user_id,
      mandateId,
      amountPaise: amount,
      attemptId: pa.id
    });

    if (!charge.ok) {
      await markFailed(pa.id, charge.failure_reason);
      failed++;
      if (!NON_RETRY_REASONS.has(charge.failure_reason)) await maybeQueueRetry(pa);
      continue;
    }

    const client = await pool.connect();
    try {
      await client.query("begin");
      await client.query(
        `insert into ledger_entries(loan_id, entry_type, amount_paise, occurred_on, note, payment_attempt_id)
         values ($1,'repayment',$2,$3,$4,$5)
         on conflict (payment_attempt_id) where payment_attempt_id is not null do nothing`,
        [pa.loan_id, -Math.abs(amount), dueOn, "Autopay debit", pa.id]
      );
      await client.query(
        `update payment_attempts
            set status='succeeded',
                mandate_id=coalesce($4, mandate_id),
                provider_payment_id=$2,
                provider_status=$3,
                updated_at=now()
          where id=$1`,
        [pa.id, charge.provider_payment_id, charge.provider_status, mandateId]
      );
      await client.query("commit");
    } catch (e) {
      await client.query("rollback");
      await markFailed(pa.id, "ledger_post_failed");
      failed++;
      continue;
    } finally {
      client.release();
    }
    succeeded++;
  }

  return { succeeded, failed, skipped };
}

/**
 * If an installment was due and remains unpaid after grace, charge late_fee_percent_per_day
 * of outstanding for each overdue calendar day (default 1%/day).
 */
async function accrueOverdueLateFees(loans: ActiveLoanRow[], today: string) {
  let posted = 0;
  for (const l of loans) {
    const rate = Number(l.late_fee_percent_per_day ?? 1);
    if (rate <= 0) continue;

    const owed = await outstandingPaise(l.id);
    if (owed <= 0) continue;

    const firstLateDay = await findFirstLateFeeDay(l, today);
    if (!firstLateDay || firstLateDay > today) continue;

    const rounding = (l.rounding_mode === "paise" ? "paise" : "rupee") as "rupee" | "paise";
    // Cap backfill so a long-stopped worker does not loop forever.
    let day = firstLateDay;
    let steps = 0;
    while (day <= today && steps < 366) {
      steps++;
      const exists = await pool.query(
        `select 1 from ledger_entries
          where loan_id=$1 and entry_type='late_fee' and occurred_on=$2 and deleted_at is null
          limit 1`,
        [l.id, day]
      );
      if (!exists.rowCount) {
        const outstanding = await outstandingPaise(l.id);
        if (outstanding <= 0) break;
        const fee = accrueLateFeePaise({
          outstanding_paise: outstanding,
          late_fee_percent_per_day: rate,
          rounding_mode: rounding
        });
        if (fee > 0) {
          try {
            await pool.query(
              `insert into ledger_entries(loan_id, entry_type, amount_paise, occurred_on, note)
               values ($1,'late_fee',$2,$3,$4)`,
              [l.id, fee, day, `Late fee ${rate}%/day`]
            );
            posted++;
          } catch {
            // unique day index — already posted
          }
        }
      }
      day = addDaysISO(day, 1);
    }
  }
  return posted;
}

async function findFirstLateFeeDay(loan: ActiveLoanRow, today: string): Promise<string | null> {
  const schedule = effectiveSchedule({
    frequency: loan.frequency,
    start_date: normalizeDbDate(loan.start_date),
    day_of_week: loan.day_of_week,
    day_of_month: loan.day_of_month,
    autopay_frequency: loan.autopay_frequency,
    autopay_day_of_week: loan.autopay_day_of_week == null ? null : Number(loan.autopay_day_of_week),
    autopay_day_of_month: loan.autopay_day_of_month == null ? null : Number(loan.autopay_day_of_month)
  });
  const graceDays = Number(loan.grace_days ?? 0);
  const start = normalizeDbDate(loan.start_date);

  let oldestUnpaidDue: string | null = null;
  for (let back = 0; back <= 400; back++) {
    const dueOn = addDaysISO(today, -back);
    if (dueOn < start) break;
    if (!isScheduledDueOn(schedule, dueOn)) continue;

    const graceEnd = addDaysISO(dueOn, graceDays);
    if (graceEnd >= today) continue; // still within grace / not yet late

    const paid = await pool.query(
      `select 1 from payment_attempts
        where loan_id=$1 and due_on=$2 and status in ('succeeded','skipped')
        limit 1`,
      [loan.id, dueOn]
    );
    if (paid.rowCount) continue;

    oldestUnpaidDue = dueOn;
  }

  if (!oldestUnpaidDue) return null;
  return addDaysISO(oldestUnpaidDue, graceDays + 1);
}

async function maybePostInterest(loanId: string, dueOn: string) {
  const exists = await pool.query(
    `select 1 from ledger_entries where loan_id=$1 and entry_type='interest' and occurred_on=$2 and deleted_at is null limit 1`,
    [loanId, dueOn]
  );
  if (exists.rowCount) return;

  const cfgRes = await pool.query(
    `select l.frequency,
            ic.autopay_frequency,
            coalesce(ic.weekly_rate_percent,0) as weekly_rate_percent,
            coalesce(ic.monthly_rate_percent,0) as monthly_rate_percent,
            coalesce(ic.rounding_mode,'rupee') as rounding_mode
       from loans l
       left join user_interest_config ic on ic.user_id=l.user_id
      where l.id=$1`,
    [loanId]
  );
  const row = cfgRes.rows[0];
  if (!row) return;

  const outstanding = await getOutstandingPrincipalPaise(loanId);
  if (outstanding <= 0) return;

  const interestFrequency =
    row.autopay_frequency === "weekly" || row.autopay_frequency === "monthly" ? row.autopay_frequency : row.frequency;
  const interestPaise = accrueSimpleInterestPaise({
    outstanding_principal_paise: outstanding,
    interestFrequency,
    config: {
      weekly_rate_percent: Number(row.weekly_rate_percent),
      monthly_rate_percent: Number(row.monthly_rate_percent),
      rounding_mode: row.rounding_mode
    }
  });
  if (interestPaise <= 0) return;

  await pool.query(
    `insert into ledger_entries(loan_id, entry_type, amount_paise, occurred_on)
     values ($1,'interest',$2,$3)`,
    [loanId, interestPaise, dueOn]
  );
}

async function getOutstandingPrincipalPaise(loanId: string): Promise<number> {
  const r = await pool.query(
    `select l.principal_paise,
            coalesce(sum(case when e.entry_type in ('disbursement','repayment','adjustment') then e.amount_paise else 0 end),0) as delta
       from loans l
       left join ledger_entries e on e.loan_id=l.id and e.deleted_at is null
      where l.id=$1
      group by l.principal_paise`,
    [loanId]
  );
  const row = r.rows[0];
  if (!row) return 0;
  // Principal is represented by ledger disbursement entries (auto-posted at loan creation).
  return Number(row.delta);
}

async function markFailed(id: string, reason: string) {
  await pool.query(
    `update payment_attempts
        set status='failed', failure_reason=$2, updated_at=now()
      where id=$1`,
    [id, reason]
  );
}

async function markSkipped(id: string, reason: string) {
  await pool.query(
    `update payment_attempts
        set status='skipped', failure_reason=$2, updated_at=now()
      where id=$1`,
    [id, reason]
  );
}

function loanScheduleFromRow(loan: {
  frequency: "weekly" | "monthly";
  start_date: unknown;
  day_of_week: number | null;
  day_of_month: number | null;
  autopay_frequency?: string | null;
  autopay_day_of_week?: number | null;
  autopay_day_of_month?: number | null;
}): LoanSchedule {
  return effectiveSchedule({
    frequency: loan.frequency,
    start_date: normalizeDbDate(loan.start_date),
    day_of_week: loan.day_of_week,
    day_of_month: loan.day_of_month,
    autopay_frequency: loan.autopay_frequency,
    autopay_day_of_week: loan.autopay_day_of_week == null ? null : Number(loan.autopay_day_of_week),
    autopay_day_of_month: loan.autopay_day_of_month == null ? null : Number(loan.autopay_day_of_month)
  });
}

/**
 * After a manual ledger repayment, skip or reduce any queued Autopay for that installment period.
 */
export async function adjustQueuedAttemptsAfterManualRepayment(loanId: string, occurredOn: string) {
  const loanRes = await pool.query(
    `select l.id, l.user_id, l.start_date, l.frequency, l.day_of_week, l.day_of_month, l.fixed_installment_paise,
            coalesce(ic.grace_days, 0) as grace_days,
            ic.autopay_frequency, ic.autopay_day_of_week, ic.autopay_day_of_month
       from loans l
       left join user_interest_config ic on ic.user_id = l.user_id
      where l.id = $1`,
    [loanId]
  );
  const loan = loanRes.rows[0];
  if (!loan) return { adjusted: 0 };

  const schedule = loanScheduleFromRow(loan);
  const startDate = normalizeDbDate(loan.start_date);
  const graceDays = Number(loan.grace_days ?? 0);
  const dueOn = dueOnCoveringDate(schedule, occurredOn, startDate, graceDays);
  if (!dueOn) return { adjusted: 0 };

  const installmentPaise = Number(loan.fixed_installment_paise);
  const remaining = await remainingForDue({
    loanId,
    dueOn,
    installmentPaise,
    schedule,
    startDate,
    graceDays
  });

  const queued = await pool.query(
    `select id, amount_paise
       from payment_attempts
      where loan_id = $1 and due_on = $2 and status = 'queued'`,
    [loanId, dueOn]
  );

  let adjusted = 0;
  for (const row of queued.rows) {
    if (remaining <= 0) {
      await markSkipped(row.id, "manual_payment");
      adjusted++;
    } else if (Number(row.amount_paise) !== remaining) {
      await pool.query(
        `update payment_attempts set amount_paise=$2, updated_at=now() where id=$1`,
        [row.id, remaining]
      );
      adjusted++;
    }
  }

  if (remaining <= 0 && queued.rowCount === 0) {
    const exists = await pool.query(
      `select 1 from payment_attempts
        where loan_id=$1 and due_on=$2 and attempt_no=1
        limit 1`,
      [loanId, dueOn]
    );
    if (!exists.rowCount) {
      await pool.query(
        `insert into payment_attempts(user_id, loan_id, due_on, attempt_no, amount_paise, status, failure_reason)
         values ($1,$2,$3,1,$4,'skipped','manual_payment')
         on conflict (user_id, loan_id, due_on, attempt_no) do nothing`,
        [loan.user_id, loanId, dueOn, installmentPaise]
      );
      adjusted++;
    }
  }

  return { adjusted, dueOn, remaining };
}

async function maybeQueueRetry(pa: any) {
  // 2 retries total => attempt_no can be 1,2,3 (max 3 attempts)
  if (pa.attempt_no >= 3) return;

  const nextAttempt = pa.attempt_no + 1;
  await pool.query(
    `insert into payment_attempts(user_id, loan_id, due_on, attempt_no, amount_paise, status)
     values ($1,$2,$3,$4,$5,'queued')
     on conflict (user_id, loan_id, due_on, attempt_no) do nothing`,
    [pa.user_id, pa.loan_id, pa.due_on, nextAttempt, pa.amount_paise]
  );
}

