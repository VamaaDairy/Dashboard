-- Raipur Office: the city office's own round, as a route of Route orders and Dispatch. It sets out from House of
-- Gaia (Gaia Fresh retail outlet, Pandri) and comes back there; Raipur 1 and 2 drop its stock at the office.
-- Its stops are kept in the order of the handwritten list (route_order_party.stop_no), not re-planned by road.

-- where a route's trips start and end, when not the plant
alter table route_order_route add column if not exists start_name text;
alter table route_order_route add column if not exists start_lat double precision;
alter table route_order_route add column if not exists start_lng double precision;
-- the stop an outlet is on its route, when fixed by hand (else trips go by road)
alter table route_order_party add column if not exists stop_no int check (stop_no > 0);

-- right after Raipur 1
update route_order_route set sort = sort + 1 where sort >= 2 and name <> 'Raipur Office' and not exists (select 1 from route_order_route where name = 'Raipur Office');
insert into route_order_route (name, sort, transporter_id, start_name, start_lat, start_lng)
values ('Raipur Office', 2, (select id from transporter where name = 'Vamaa Dairy' order by created_at limit 1),
        'House of Gaia, Pandri (Gaia Fresh retail outlet)', 21.2558427, 81.6459396)
on conflict (name) do nothing;

-- Padma departmental store (Kalibadi Chowk), new on a route; no Tally ledger yet
insert into route_order_party (name, channel, state, firm_uid, review_note)
select 'Padma Departmental Store Kalibadi', 'GT', 'Chhattisgarh', f.uid, 'No Tally ledger yet: add it before billing'
  from fp_firm f
 where f.uid = 'aa7a0ac0-8b07-57c8-b13f-5b45b6c91073'
   and not exists (select 1 from route_order_party p where p.firm_uid = f.uid)
on conflict do nothing;

-- the stops, in order
update route_order_party p
   set route_id = (select id from route_order_route where name = 'Raipur Office'), stop_no = s.no, updated_at = now()
  from (values
    (1, 'Swinsta Ent Pvt Ltd - Devendra Nagar'),
    (2, 'Skm-Devendra Nagar'),
    (3, 'Sukh Sagar Restaurants'),
    (4, 'Skm Sunder Nagar'),
    (5, 'Swinsta Ent Pvt Ltd - Saraswati Nagar'),
    (6, 'Skm-Kota'),
    (7, 'Skm-Gudhiyari'),
    (8, 'Bs Hospitality Service Pind Balluchi Restaurant'),
    (9, 'United Foodbrands Limited'),
    (10, 'Tao Hospitality Private Limited'),
    (11, 'Skm-Vidhansabha'),
    (12, 'Skm-Pandri'),
    (13, 'Anantra Mart Kt'),
    (14, 'Padma Departmental Store Kalibadi'),
    (15, 'Shree Mega Mart Bhanpuri'),
    (16, 'Skm-Birgaon'),
    (17, 'Shree Mega Mart Birgaon')
  ) as s (no, name)
 where p.name_key = regexp_replace(lower(s.name), '[^a-z0-9]', '', 'g');
