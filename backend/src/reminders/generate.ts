import { pool } from "../db/pool.js";
import { addDaysISO, isoDateFromDb, toISODate } from "../domain/dates.js";
import { effectiveSchedule, isScheduledDueOn } from "../domain/schedule.js";
import { formatRupees } from "../domain/money.js";

function asDate(v: unknown): string {
  return isoDateFromDb(v);
}

/** In-app due and failed-debit reminders. SMS and WhatsApp can use the same rows later. */
export async function generateInAppReminders(now = new Date()) {
  const today = toISODate(now);
  let created = 0;

  const loans = await pool.query(
    `select l.id, l.user_id, l.frequency, l.start_date, l.day_of_week, l.day_of_month, l.fixed_installment_paise,
            p.name as party_name,
            ic.autopay_frequency, ic.autopay_day_of_week, ic.autopay_day_of_month,
            coalesce(t.total, 0) as outstanding_paise
       from loans l
       join parties p on p.id = l.party_id
       left join user_interest_config ic on ic.user_id = l.user_id
       left join (
         select loan_id, sum(amount_paise) as total
           from ledger_entries
          where deleted_at is null
          group by loan_id
       ) t on t.loan_id = l.id
      where l.status = 'active'`
  );

  for (const loan of loans.rows) {
    const outstanding = Number(loan.outstanding_paise);
    if (outstanding <= 0) continue;
    const schedule = effectiveSchedule({
      frequency: loan.frequency,
      start_date: asDate(loan.start_date),
      day_of_week: loan.day_of_week,
      day_of_month: loan.day_of_month,
      autopay_frequency: loan.autopay_frequency,
      autopay_day_of_week: loan.autopay_day_of_week == null ? null : Number(loan.autopay_day_of_week),
      autopay_day_of_month: loan.autopay_day_of_month == null ? null : Number(loan.autopay_day_of_month)
    });
    for (let back = 0; back <= 7; back++) {
      const dueOn = addDaysISO(today, -back);
      if (!isScheduledDueOn(schedule, dueOn)) continue;

      const paid = await pool.query(
        `select 1 from payment_attempts
          where loan_id=$1 and due_on=$2 and status='succeeded'
          limit 1`,
        [loan.id, dueOn]
      );
      if (paid.rowCount) continue;

      const exists = await pool.query(
        `select 1 from reminders where loan_id=$1 and kind='due' and due_on=$2 limit 1`,
        [loan.id, dueOn]
      );
      if (exists.rowCount) continue;

      const amount = formatRupees(Number(loan.fixed_installment_paise));
      const inserted = await pool.query(
        `insert into reminders(user_id, loan_id, kind, message, channel, due_on)
         values ($1,$2,'due',$3,'in_app',$4)
         on conflict (loan_id, due_on) where kind = 'due' and due_on is not null do nothing`,
        [loan.user_id, loan.id, `${loan.party_name}: installment ${amount} is due on ${dueOn}.`, dueOn]
      );
      created += inserted.rowCount ?? 0;
    }
  }

  const failures = await pool.query(
    `select pa.id, pa.user_id, pa.loan_id, pa.due_on, pa.amount_paise, pa.failure_reason, p.name as party_name
       from payment_attempts pa
       left join loans l on l.id = pa.loan_id
       left join parties p on p.id = l.party_id
      where pa.status = 'failed'
        and pa.updated_at > now() - interval '14 days'
        and not exists (
          select 1 from payment_attempts ok
           where ok.loan_id = pa.loan_id and ok.due_on = pa.due_on and ok.status = 'succeeded'
        )
        and not exists (select 1 from reminders r where r.attempt_id = pa.id)`
  );

  for (const row of failures.rows) {
    const dueOn = asDate(row.due_on);
    const who = row.party_name ?? "Loan";
    const reason = row.failure_reason ?? "failed";
    const inserted = await pool.query(
      `insert into reminders(user_id, loan_id, attempt_id, kind, message, channel, due_on)
       values ($1,$2,$3,'failed_debit',$4,'in_app',$5)
       on conflict (attempt_id) where attempt_id is not null do nothing`,
      [
        row.user_id,
        row.loan_id,
        row.id,
        `${who}: debit of ${formatRupees(Number(row.amount_paise))} for ${dueOn} failed (${reason}).`,
        dueOn
      ]
    );
    created += inserted.rowCount ?? 0;
  }

  return { created };
}
