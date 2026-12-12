-- Late fee: % of outstanding per overdue day (default 1%)
alter table user_interest_config
  add column if not exists late_fee_percent_per_day numeric(7,4) not null default 1;

-- Allow late_fee ledger entries
do $$ begin
  alter table ledger_entries drop constraint if exists ledger_entries_entry_type_check;
exception when undefined_object then null;
end $$;

alter table ledger_entries
  add constraint ledger_entries_entry_type_check
  check (entry_type in ('disbursement','repayment','interest','adjustment','late_fee'));

-- One late-fee posting per loan per calendar day
create unique index if not exists ledger_entries_late_fee_day_uidx
  on ledger_entries (loan_id, occurred_on)
  where entry_type = 'late_fee' and deleted_at is null;
