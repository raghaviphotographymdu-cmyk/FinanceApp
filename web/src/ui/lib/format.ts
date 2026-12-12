export function formatINRFromPaise(paise: number): string {
  const value = paise / 100;
  return new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    maximumFractionDigits: 2
  }).format(value);
}

export function shortId(id: string): string {
  if (!id) return "";
  return id.length <= 10 ? id : `${id.slice(0, 8)}…`;
}

export function todayISO(): string {
  const d = new Date();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${d.getFullYear()}-${m}-${day}`;
}

const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

export function debitDayLabel(
  frequency: string | null | undefined,
  dayOfWeek: number | null | undefined,
  dayOfMonth: number | null | undefined
): string {
  if (frequency === "weekly" && dayOfWeek != null) return `Every ${WEEKDAYS[Number(dayOfWeek)] ?? "week"}`;
  if (frequency === "monthly" && dayOfMonth != null) return `Day ${dayOfMonth} of each month`;
  return "Not set";
}

