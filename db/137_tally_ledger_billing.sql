-- The billing details Tally keeps on each ledger, copied with the masters (src/lib/tally/sync.ts) so the Customer Master can
-- show them beside our own record: the name and address bills are printed with, state, pincode, PAN, contact, and the
-- credit limit and credit days set in Tally. Only read from Tally; nothing is written to it.
alter table tally_ledger
  add column if not exists mailing_name text,
  add column if not exists address      text,
  add column if not exists state        text,
  add column if not exists pincode      text,
  add column if not exists country      text,
  add column if not exists pan          text,
  add column if not exists contact      text,
  add column if not exists mobile       text,
  add column if not exists gst_type     text,
  add column if not exists credit_limit numeric(16, 2),
  add column if not exists credit_days  text;

-- copy the masters again on the next run, so every ledger gets these fields now rather than at its next change
update tally_sync set masters_at = null where id = 1;
