-- The Gaia Delivery app login (a transporter partner) that runs each route. When MIS sends a day to Logistics, every
-- route with orders that day gets a trip for this login automatically (src/lib/dispatch autoTrips).
alter table route_order_route add column if not exists rider_id int references shop_rider (id) on delete set null;
