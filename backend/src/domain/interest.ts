export type RoundingMode = "rupee" | "paise";

export type UserInterestConfig = {
  weekly_rate_percent: number;
  monthly_rate_percent: number;
  rounding_mode: RoundingMode;
};

export type InterestFrequency = "weekly" | "monthly";

export function accrueSimpleInterestPaise(params: {
  outstanding_principal_paise: number;
  interestFrequency: InterestFrequency;
  config: UserInterestConfig;
}): number {
  const { outstanding_principal_paise, interestFrequency, config } = params;
  const rate =
    interestFrequency === "weekly" ? config.weekly_rate_percent : config.monthly_rate_percent;

  const interest = (outstanding_principal_paise * rate) / 100;
  return roundPaise(interest, config.rounding_mode);
}

/** Late charge: percent of outstanding per overdue calendar day. */
export function accrueLateFeePaise(params: {
  outstanding_paise: number;
  late_fee_percent_per_day: number;
  rounding_mode: RoundingMode;
}): number {
  if (params.outstanding_paise <= 0 || params.late_fee_percent_per_day <= 0) return 0;
  const fee = (params.outstanding_paise * params.late_fee_percent_per_day) / 100;
  return roundPaise(fee, params.rounding_mode);
}

function roundPaise(amountPaiseFloat: number, mode: RoundingMode): number {
  if (mode === "paise") return Math.round(amountPaiseFloat);
  // rupee rounding: round to nearest 100 paise
  return Math.round(amountPaiseFloat / 100) * 100;
}

