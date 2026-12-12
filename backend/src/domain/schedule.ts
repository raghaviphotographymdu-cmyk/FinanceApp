import { weekdayUTC, addDaysISO } from "./dates.js";

export type LoanFrequency = "weekly" | "monthly";

export type LoanSchedule = {
  frequency: LoanFrequency;
  start_date: string; // YYYY-MM-DD
  day_of_week: number | null; // 0..6 (weekly)
  day_of_month: number | null; // 1..28 (monthly)
  autopay_frequency?: string | null;
  autopay_day_of_week?: number | null;
  autopay_day_of_month?: number | null;
};

function dayNumber(value: number | null | undefined): number | null {
  if (value == null) return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

/** User autopay settings override the day stored on an individual loan. */
export function effectiveSchedule(schedule: LoanSchedule): LoanSchedule {
  const frequency = schedule.autopay_frequency;
  if (frequency !== "weekly" && frequency !== "monthly") {
    return {
      frequency: schedule.frequency,
      start_date: schedule.start_date,
      day_of_week: dayNumber(schedule.day_of_week),
      day_of_month: dayNumber(schedule.day_of_month)
    };
  }
  return {
    frequency,
    start_date: schedule.start_date,
    day_of_week: frequency === "weekly" ? dayNumber(schedule.autopay_day_of_week) : null,
    day_of_month: frequency === "monthly" ? dayNumber(schedule.autopay_day_of_month) : null
  };
}

export function isScheduledDueOn(schedule: LoanSchedule, isoDate: string): boolean {
  if (isoDate < schedule.start_date) return false;

  if (schedule.frequency === "weekly") {
    if (schedule.day_of_week == null) return false;
    return weekdayUTC(isoDate) === schedule.day_of_week;
  }

  if (schedule.day_of_month == null) return false;
  const d = new Date(`${isoDate}T00:00:00.000Z`);
  return d.getUTCDate() === schedule.day_of_month;
}

export function computeRunDateForAttempt(dueOn: string, graceDays: number, attemptNo: number): string {
  // Attempt #1 runs at dueOn + graceDays. Retry #2 = +1 day, Retry #3 = +2 days.
  return addDaysISO(dueOn, graceDays + (attemptNo - 1));
}

export function computeNextDueOn(schedule: LoanSchedule, fromIsoDate: string): string | null {
  const start = fromIsoDate < schedule.start_date ? schedule.start_date : fromIsoDate;

  if (schedule.frequency === "weekly") {
    if (schedule.day_of_week == null) return null;
    // Find next date >= start with matching weekday
    for (let i = 0; i < 14; i++) {
      const d = addDaysISO(start, i);
      if (weekdayUTC(d) === schedule.day_of_week) return d;
    }
    return null;
  }

  if (schedule.day_of_month == null) return null;
  const dt = new Date(`${start}T00:00:00.000Z`);
  const y = dt.getUTCFullYear();
  const m = dt.getUTCMonth();
  const day = dt.getUTCDate();

  if (day <= schedule.day_of_month) {
    const d = new Date(Date.UTC(y, m, schedule.day_of_month));
    return d.toISOString().slice(0, 10);
  }
  const next = new Date(Date.UTC(y, m + 1, schedule.day_of_month));
  return next.toISOString().slice(0, 10);
}

