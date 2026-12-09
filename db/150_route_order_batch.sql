-- Batch numbers typed for a day's sales invoices before they are made (Sales invoices > Batch numbers).
-- One per bill line: the delivery day, the draft bill's key (calc.ts buildDrafts: "party:12", "ledger:...:MILK") and
-- the Tally stock item. A line with no row here goes on Primary Batch. Made bills keep their batch in route_order_bill.data.
create table if not exists route_order_batch (
  delivery_date date not null,
  bill_key      text not null,
  item          text not null,
  batch         text not null,
  updated_by    text not null,
  updated_at    timestamptz not null default now(),
  primary key (delivery_date, bill_key, item)
);
