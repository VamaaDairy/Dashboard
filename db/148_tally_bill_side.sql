-- The Dr / Cr side of each bill allocation in the Tally copy (Tally sends it as the amount's sign; the copy kept only
-- the amount until now). 1 = credit (a receipt, a sales return against the bill), -1 = debit (a sale, an amount taken
-- back). Null: copied before this column, side not known - Bill-wise payments works it out from the voucher then.
alter table tally_voucher_bill add column if not exists side smallint;

-- Read the books again, a week at a time from today back to the start (the sync's first-copy path), so the bills
-- already copied get their side too. Once only: skipped when a re-read is already under way.
update tally_sync set backfill_to = date '2099-12-31'
 where id = 1 and backfill_to is null
   and not exists (select 1 from tally_voucher_bill where side is not null);
