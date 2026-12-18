-- Allow payment attempts to be skipped when a manual repayment covers the installment.
alter table payment_attempts drop constraint if exists payment_attempts_status_check;
alter table payment_attempts
  add constraint payment_attempts_status_check
  check (status in ('queued', 'processing', 'succeeded', 'failed', 'skipped'));
