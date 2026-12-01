-- The rest of a voucher as Tally holds it, for the full voucher view: bill-to (the party: name, address, GSTIN, state,
-- pincode, place, place of supply), ship-to (the consignee), dispatch-from, our GSTIN, reference date, e-invoice /
-- e-way / dispatch documents, who entered it and when it was last changed. Items gain their HSN and godown.
alter table tally_voucher add column if not exists details jsonb;
alter table tally_voucher_item add column if not exists hsn text;
alter table tally_voucher_item add column if not exists godown text;

-- copy every voucher again (a week a minute, from today back), so the ones already copied get these details too
update tally_sync set backfill_to = '2099-12-31' where last_ok is not null;
