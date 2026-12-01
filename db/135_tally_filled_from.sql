-- How far back our copy of Tally has ever been filled (it never moves forward again). A re-fill (as after 134, for the
-- voucher details) starts again from today, but everything older than where it has reached is still in the copy, so
-- the ledger keeps reading the copy for it. Until the first fill reaches the start of the books, "All time" shows what
-- the copy has.
alter table tally_sync add column if not exists filled_from date;
update tally_sync set filled_from = (select min(date) from tally_voucher) where filled_from is null;
