-- Complaints settle with a sales return (in this project a credit note IS the sales return: Tally books it as a
-- "Sales Return" voucher, SR/NNNN). A complaint is about products (each product with its own quantity and issue, in
-- `items`) or about the service (late delivery, billing ...). On approval the sales return is prepared from the
-- product lines - Tally items, rates on the invoice, tax, round-off, the party's ledger, against the invoice - and the
-- office downloads it as a Tally import file. cn_number / cn_date / cn_value hold the sales return's number, date and
-- value. Nothing is written to Tally from here.
alter table cn_complaint
  add column if not exists kind          text not null default 'product' check (kind in ('product', 'service')),
  -- what a service complaint is about (late delivery, billing / price ...)
  add column if not exists service_issue text,
  -- the prepared Sales Return voucher (party, ledger, invoice, lines, totals, narration)
  add column if not exists sales_return  jsonb,
  -- when its Tally file was downloaded, and when the Tally copy showed it booked
  add column if not exists sr_xml_at     timestamptz,
  add column if not exists sr_in_tally_at timestamptz;

create index if not exists cn_complaint_cn_number on cn_complaint (cn_number) where cn_number is not null;

-- a complaint about the service (late delivery, billing ...) claims nothing and names no quantity
alter table cn_complaint drop constraint if exists cn_complaint_claim_value_check;
alter table cn_complaint add constraint cn_complaint_claim_value_check check (claim_value > 0 or kind = 'service');
alter table cn_complaint drop constraint if exists cn_complaint_qty_affected_check;
alter table cn_complaint add constraint cn_complaint_qty_affected_check check (qty_affected > 0 or kind = 'service');
