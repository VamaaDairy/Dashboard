-- Logistics confirms each trip before the transporter sees it (the dispatch). Trips made when MIS sends the day wait
-- for this; trips Logistics plans by hand on the Dispatch board are confirmed as they are made.
-- dist_trip.dispatched_at / dispatched_by  when and by whom Logistics confirmed it (null: waiting for Logistics)
alter table dist_trip add column if not exists dispatched_at timestamptz;
alter table dist_trip add column if not exists dispatched_by text;
-- trips that already left or ended were dispatched
update dist_trip set dispatched_at = coalesce(started_at, created_at), dispatched_by = coalesce(created_by, 'Logistics')
 where dispatched_at is null and status in ('on_the_way', 'completed');
