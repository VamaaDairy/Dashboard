-- MIS sends a delivery day's confirmed orders to Logistics. A sent order is fixed: it can no longer be edited,
-- reopened or cancelled by anyone (the route sheet, the order page or the apps), and only sent orders go on trips.
-- Orders that come in after a send go in a later lot (lot 2, 3 ...) when MIS sends again.
create table if not exists route_order_sent (
  order_uid     uuid primary key references fp_booking_order (uid) on delete cascade,
  delivery_date date not null,
  lot           int not null,
  sent_at       timestamptz not null default now(),
  sent_by       text not null
);
create index if not exists route_order_sent_day on route_order_sent (delivery_date, lot);
