-- Dispatch planning and the Gaia Delivery app use the Transport master (Logistics > Transport > Delivery outside plant):
--   * each Delivery app login (shop_rider kind 'transporter') belongs to a transporter of the master, whose vehicles
--     and drivers it can be sent with;
--   * a trip remembers which of the master's vehicles goes, and its driver, as they were when the trip was planned.
-- Safe for the old code: only new nullable columns.

alter table shop_rider add column if not exists transporter_id uuid references transporter (id) on delete set null;

alter table dist_trip
  add column if not exists vehicle_id   uuid references transporter_vehicle (id) on delete set null,
  add column if not exists driver_name  text,
  add column if not exists driver_phone text;

-- A login already set on routes that all go with one transporter belongs to that transporter.
update shop_rider s set transporter_id = x.transporter_id
  from (select rider_id, min(transporter_id::text)::uuid as transporter_id
          from route_order_route
         where rider_id is not null and transporter_id is not null
         group by rider_id
        having count(distinct transporter_id) = 1) x
 where s.id = x.rider_id and s.transporter_id is null;
