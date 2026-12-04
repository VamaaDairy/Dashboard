-- Loading at the plant is a handover: before a trip can start, its transporter accepts in the Gaia Delivery app that the
-- load shown (product by product, crates + pieces) is on the vehicle. From then the load is the transporter's.
--
-- dist_trip.loaded_at / loaded_by  when and by whom the load was accepted (null: not yet)
-- dist_trip.loaded                 what was accepted, as shown: [{ sku, name, qty, unit, packs, loose, base }]
-- A change to the trip's stops before it starts clears these: the new load has to be accepted again.
alter table dist_trip add column if not exists loaded_at timestamptz;
alter table dist_trip add column if not exists loaded_by text;
alter table dist_trip add column if not exists loaded jsonb;
