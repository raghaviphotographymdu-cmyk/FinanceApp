export function rupeesToPaise(rupees: number): number {
  if (!Number.isFinite(rupees)) throw new Error("invalid_amount");
  return Math.round(rupees * 100);
}

export function formatRupees(paise: number): string {
  const sign = paise < 0 ? "-" : "";
  const abs = Math.abs(paise);
  const rupees = Math.floor(abs / 100);
  const rem = String(abs % 100).padStart(2, "0");
  return `${sign}Rs ${rupees}.${rem}`;
}
