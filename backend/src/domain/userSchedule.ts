import { pool } from "../db/pool.js";
import { isoDateFromDb, weekdayUTC } from "./dates.js";

export type AutopayScheduleInput = {
  frequency: "weekly" | "monthly";
  day_of_week?: number | null;
  day_of_month?: number | null;
};

export function scheduleError(input: AutopayScheduleInput): string | null {
  if (input.frequency === "weekly" && typeof input.day_of_week !== "number") return "day_of_week_required";
  if (input.frequency === "monthly" && typeof input.day_of_month !== "number") return "day_of_month_required";
  return null;
}

/** Saves this user's debit day and applies it to their active loans and mandate. */
export async function saveUserAutopaySchedule(userId: string, input: AutopayScheduleInput) {
  const dayOfWeek = input.frequency === "weekly" ? input.day_of_week ?? null : null;
  const dayOfMonth = input.frequency === "monthly" ? input.day_of_month ?? null : null;

  const client = await pool.connect();
  try {
    await client.query("begin");
    await client.query(
      `insert into user_interest_config(user_id, autopay_frequency, autopay_day_of_week, autopay_day_of_month)
       values ($1,$2,$3,$4)
       on conflict (user_id) do update set
         autopay_frequency=excluded.autopay_frequency,
         autopay_day_of_week=excluded.autopay_day_of_week,
         autopay_day_of_month=excluded.autopay_day_of_month,
         updated_at=now()`,
      [userId, input.frequency, dayOfWeek, dayOfMonth]
    );

    await client.query(
      `update loans
          set frequency=$2, day_of_week=$3, day_of_month=$4
        where user_id=$1 and status='active'`,
      [userId, input.frequency, dayOfWeek, dayOfMonth]
    );

    await client.query(
      `update mandates
          set frequency=$2, day_of_week=$3, day_of_month=$4, updated_at=now()
        where user_id=$1 and status in ('active','paused','created')`,
      [userId, input.frequency, dayOfWeek, dayOfMonth]
    );

    const queued = await client.query(
      `select id, due_on from payment_attempts where user_id=$1 and status='queued'`,
      [userId]
    );
    for (const row of queued.rows) {
      const due = isoDateFromDb(row.due_on);
      const matches =
        input.frequency === "weekly" ? weekdayUTC(due) === dayOfWeek : Number(due.slice(8, 10)) === dayOfMonth;
      if (!matches) {
        await client.query(`delete from payment_attempts where id=$1 and status='queued'`, [row.id]);
      }
    }
    await client.query("commit");
  } catch (e) {
    await client.query("rollback");
    throw e;
  } finally {
    client.release();
  }

  return { frequency: input.frequency, day_of_week: dayOfWeek, day_of_month: dayOfMonth };
}
