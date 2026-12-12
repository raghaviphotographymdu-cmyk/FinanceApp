-- Extensions
create extension if not exists pgcrypto;

-- Core auth/users (simple for MVP; expand later)
create table if not exists users (
  id uuid primary key default gen_random_uuid(),
  phone text unique,
  email text unique,
  name text not null,
  role text not null check (role in ('admin', 'user')) default 'user',
  status text not null check (status in ('active', 'disabled')) default 'active',
  created_at timestamptz not null default now()
);

-- Per-user interest config (Option A: weekly + monthly rates)
create table if not exists user_interest_config (
  user_id uuid primary key references users(id) on delete cascade,
  weekly_rate_percent numeric(7,4) not null default 0,
  monthly_rate_percent numeric(7,4) not null default 0,
  grace_days int not null default 0,
  rounding_mode text not null check (rounding_mode in ('rupee', 'paise')) default 'rupee',
  updated_at timestamptz not null default now()
);

create table if not exists parties (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id) on delete cascade,
  name text not null,
  phone text,
  created_at timestamptz not null default now()
);

create table if not exists loans (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id) on delete cascade,
  party_id uuid not null references parties(id) on delete restrict,
  principal_paise bigint not null check (principal_paise > 0),
  start_date date not null,
  currency text not null default 'INR',
  frequency text not null check (frequency in ('weekly', 'monthly')),
  fixed_installment_paise bigint not null check (fixed_installment_paise > 0),
  day_of_week int check (day_of_week between 0 and 6),
  day_of_month int check (day_of_month between 1 and 28),
  status text not null check (status in ('active', 'closed')) default 'active',
  created_at timestamptz not null default now()
);

-- Ledger entries: disbursement (+), repayment (-), interest (+), adjustment (+/-)
create table if not exists ledger_entries (
  id uuid primary key default gen_random_uuid(),
  loan_id uuid not null references loans(id) on delete cascade,
  entry_type text not null check (entry_type in ('disbursement','repayment','interest','adjustment')),
  amount_paise bigint not null,
  occurred_on date not null,
  created_at timestamptz not null default now()
);

-- Razorpay mandate/subscription tracking (simplified)
create table if not exists mandates (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id) on delete cascade,
  provider text not null default 'razorpay',
  provider_customer_id text,
  provider_mandate_id text,
  status text not null check (status in ('created','active','paused','cancelled','expired','failed')) default 'created',
  max_amount_paise bigint,
  frequency text check (frequency in ('weekly','monthly')),
  start_at timestamptz,
  end_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists payment_attempts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id) on delete cascade,
  loan_id uuid references loans(id) on delete set null,
  mandate_id uuid references mandates(id) on delete set null,
  due_on date not null,
  attempt_no int not null default 1,
  amount_paise bigint not null check (amount_paise > 0),
  status text not null check (status in ('queued','processing','succeeded','failed')) default 'queued',
  provider_payment_id text,
  provider_status text,
  failure_reason text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index if not exists payment_attempts_unique_due
  on payment_attempts(user_id, loan_id, due_on, attempt_no);

create table if not exists webhook_events (
  id uuid primary key default gen_random_uuid(),
  provider text not null default 'razorpay',
  event_id text,
  event_type text,
  payload jsonb not null,
  signature_verified boolean not null default false,
  processed_at timestamptz,
  received_at timestamptz not null default now()
);

