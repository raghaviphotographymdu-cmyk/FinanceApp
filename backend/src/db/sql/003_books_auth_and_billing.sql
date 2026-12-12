-- Idempotent migration: login, businesses, khata audit, reminders, inventory, invoices.
-- Safe to re-run because migrate applies every file on each run.

alter table users drop constraint if exists users_role_check;
alter table users add constraint users_role_check check (role in ('admin', 'user', 'staff'));

alter table users add column if not exists password_hash text;
alter table users add column if not exists owner_user_id uuid;
alter table users add column if not exists permissions text[] not null default '{}';
alter table users add column if not exists active_business_id uuid;

do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'users_owner_user_id_fkey') then
    alter table users
      add constraint users_owner_user_id_fkey
      foreign key (owner_user_id) references users(id);
  end if;
end $$;

create table if not exists sessions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id) on delete cascade,
  token_hash text not null unique,
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);

create table if not exists businesses (
  id uuid primary key default gen_random_uuid(),
  owner_user_id uuid not null references users(id) on delete cascade,
  name text not null,
  gstin text,
  address text,
  created_at timestamptz not null default now()
);

do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'users_active_business_id_fkey') then
    alter table users
      add constraint users_active_business_id_fkey
      foreign key (active_business_id) references businesses(id);
  end if;
end $$;

alter table parties add column if not exists business_id uuid references businesses(id);
alter table loans add column if not exists business_id uuid references businesses(id);

insert into businesses (owner_user_id, name)
select u.id, 'Primary'
  from users u
 where u.role in ('admin', 'user')
   and not exists (select 1 from businesses b where b.owner_user_id = u.id);

update parties p
   set business_id = b.id
  from (
    select distinct on (owner_user_id) id, owner_user_id
      from businesses
     order by owner_user_id, created_at asc
  ) b
 where p.business_id is null
   and b.owner_user_id = p.user_id;

update loans l
   set business_id = p.business_id
  from parties p
 where l.party_id = p.id
   and l.business_id is null;

update users u
   set active_business_id = b.id
  from (
    select distinct on (owner_user_id) id, owner_user_id
      from businesses
     order by owner_user_id, created_at asc
  ) b
 where u.active_business_id is null
   and b.owner_user_id = u.id;

alter table ledger_entries add column if not exists note text;
alter table ledger_entries add column if not exists deleted_at timestamptz;
alter table ledger_entries add column if not exists updated_at timestamptz;
alter table ledger_entries add column if not exists payment_attempt_id uuid references payment_attempts(id);

alter table user_interest_config add column if not exists autopay_frequency text;
alter table user_interest_config add column if not exists autopay_day_of_week int;
alter table user_interest_config add column if not exists autopay_day_of_month int;

alter table mandates add column if not exists day_of_week int;
alter table mandates add column if not exists day_of_month int;
alter table mandates add column if not exists provider_order_id text;
alter table mandates add column if not exists registration_url text;

do $$ begin
  alter table user_interest_config
    add constraint user_interest_config_autopay_frequency_check
    check (autopay_frequency is null or autopay_frequency in ('weekly', 'monthly'));
exception when duplicate_object then null;
end $$;

do $$ begin
  alter table user_interest_config
    add constraint user_interest_config_autopay_day_of_week_check
    check (autopay_day_of_week is null or autopay_day_of_week between 0 and 6);
exception when duplicate_object then null;
end $$;

do $$ begin
  alter table user_interest_config
    add constraint user_interest_config_autopay_day_of_month_check
    check (autopay_day_of_month is null or autopay_day_of_month between 1 and 28);
exception when duplicate_object then null;
end $$;

create unique index if not exists ledger_entries_payment_attempt_uidx
  on ledger_entries (payment_attempt_id)
  where payment_attempt_id is not null;

create table if not exists ledger_audit (
  id uuid primary key default gen_random_uuid(),
  entry_id uuid,
  loan_id uuid not null references loans(id) on delete cascade,
  action text not null check (action in ('create', 'update', 'delete')),
  actor_user_id uuid references users(id),
  before_json jsonb,
  after_json jsonb,
  created_at timestamptz not null default now()
);

alter table ledger_audit drop constraint if exists ledger_audit_actor_user_id_fkey;
alter table ledger_audit
  add constraint ledger_audit_actor_user_id_fkey
  foreign key (actor_user_id) references users(id) on delete set null;

create table if not exists reminders (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id) on delete cascade,
  loan_id uuid references loans(id) on delete cascade,
  attempt_id uuid references payment_attempts(id) on delete set null,
  kind text not null check (kind in ('due', 'failed_debit')),
  message text not null,
  channel text not null default 'in_app',
  status text not null check (status in ('open', 'read')) default 'open',
  due_on date,
  created_at timestamptz not null default now(),
  read_at timestamptz
);

create unique index if not exists reminders_due_uidx
  on reminders (loan_id, due_on)
  where kind = 'due' and due_on is not null;

create unique index if not exists reminders_attempt_uidx
  on reminders (attempt_id)
  where attempt_id is not null;

create table if not exists items (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references businesses(id) on delete cascade,
  name text not null,
  sku text,
  unit text not null default 'pcs',
  gst_rate_percent numeric(5,2) not null default 0,
  price_paise bigint not null default 0,
  stock_qty numeric(12,3) not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists invoices (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references businesses(id) on delete cascade,
  party_id uuid references parties(id),
  party_name text not null,
  invoice_no text not null,
  invoice_date date not null,
  supply text not null check (supply in ('intra', 'inter')) default 'intra',
  notes text,
  status text not null check (status in ('draft', 'issued', 'cancelled')) default 'draft',
  created_at timestamptz not null default now()
);

create unique index if not exists invoices_business_no_uidx on invoices (business_id, invoice_no);

create table if not exists invoice_lines (
  id uuid primary key default gen_random_uuid(),
  invoice_id uuid not null references invoices(id) on delete cascade,
  item_id uuid references items(id) on delete set null,
  description text not null,
  qty numeric(12,3) not null check (qty > 0),
  rate_paise bigint not null check (rate_paise >= 0),
  gst_rate_percent numeric(5,2) not null default 0
);
