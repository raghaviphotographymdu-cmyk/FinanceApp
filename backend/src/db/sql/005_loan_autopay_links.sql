-- Store shareable Autopay registration links on each loan (UPI + card).
alter table loans add column if not exists autopay_upi_url text;
alter table loans add column if not exists autopay_card_url text;

-- Track which payment method a mandate registration link was created for.
alter table mandates add column if not exists registration_method text;
