export const STAFF_PERMISSIONS = [
  "parties",
  "loans",
  "ledger",
  "reports",
  "reminders",
  "invoices",
  "inventory",
  "businesses",
  "autopay"
] as const;

export type StaffPermission = (typeof STAFF_PERMISSIONS)[number];

export function sanitizePermissions(input: string[]): StaffPermission[] {
  const allowed = new Set<string>(STAFF_PERMISSIONS);
  return input.filter((p): p is StaffPermission => allowed.has(p));
}
