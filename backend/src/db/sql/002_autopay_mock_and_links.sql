-- Add fields needed for real Razorpay integration + mock mode
alter table if exists mandates
  add column if not exists provider_subscription_id text,
  add column if not exists provider_plan_id text;

-- Link attempts to webhook events / external entities (future-proof)
alter table if exists payment_attempts
  add column if not exists provider_order_id text;

