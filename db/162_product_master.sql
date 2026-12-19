-- Product Master, part 2: recipe quantities on the production ingredient list, and a pack-type layer
-- so one SKU can be packed several ways (a single piece, a box of 6, ...) while sales and stock still count
-- under the one SKU. Every existing SKU gets one pack-type here, and everything saved before is put on it; the split
-- single/box SKUs are joined in 163_merge_single_box.sql. Safe to run again.
--
-- Why: Shrikhand, Rabdi etc. were sold both as a single piece and as a 6-pc box under *different* SKU codes,
-- so their sales split and totals were hard. Now the single and the box are pack-types of the same SKU; each
-- pack-type keeps its own batch letters (so batch numbers stay distinct) and its own packing list, so stock and
-- sales add up in base pieces: (cases x pcs_per_case + loose) x pieces. A box of 6 counted as a case is
-- pcs_per_case 6, pieces 1; `pieces` is only for packs whose loose unit is itself a bundle.

-- ---- recipe quantity / formula on the production ingredient list (today only ingredient + unit are stored) ----
alter table bulk_product_ingredient add column if not exists qty numeric(20, 6);
alter table bulk_product_ingredient add column if not exists qty_formula text;

-- ---- pack-types: the ways one SKU is packed and sold ----
create table if not exists sku_pack_type (
  id                uuid primary key default gen_random_uuid(),
  scenario_id       uuid not null references scenario(id) on delete cascade,
  sku_id            uuid not null references sku(id) on delete cascade,
  name              text not null,                              -- "Single", "Box of 6", ...
  master_sku_no     bigint,                                     -- the Product Master (fp_product) sale code for this pack-type
  pieces            numeric(20, 4) not null default 1 check (pieces > 0),   -- base pieces in one counted unit (1 unless the unit is itself a bundle)
  case_unit         text not null default 'PCS',                -- CRT / CBX / PCS / KG
  pcs_per_case      int not null default 1 check (pcs_per_case > 0),
  batch_product     text check (batch_product ~ '^[A-Z]$'),
  batch_size        text check (batch_size ~ '^[A-Z]$'),
  pack_rate_per_pc  numeric(20, 4),                             -- ₹ packing cost per piece; null = use packing list
  cases_only        boolean not null default false,            -- counted in whole cases only (Peda: boxes of 20)
  made_outside      boolean not null default false,            -- bought in packed (UHT): no batch of ours
  is_active         boolean not null default true,
  sort_order        int not null default 0,
  created_at        timestamptz not null default now(),
  unique (sku_id, name)
);
create index if not exists sku_pack_type_sku on sku_pack_type (sku_id, sort_order);
-- no two pack-types share batch letters, so batch numbers never clash (replaces sku_batch_letters_uq)
create unique index if not exists sku_pack_type_batch_uq on sku_pack_type (scenario_id, batch_product, batch_size)
  where batch_product is not null and batch_size is not null;

-- ---- a packing day is now one pack-type on one day (was one SKU on one day) ----
alter table sku_pack_day add column if not exists pack_type_id uuid references sku_pack_type(id) on delete cascade;
alter table sku_pack_day drop constraint if exists sku_pack_day_sku_id_day_key;
-- a full index (not a partial one), so saving a day can use it in ON CONFLICT
drop index if exists sku_pack_day_packtype_day_uq;
create unique index sku_pack_day_packtype_day_uq on sku_pack_day (pack_type_id, day);

-- ---- a packing list belongs to a pack-type ----
alter table sku_packing_item add column if not exists pack_type_id uuid references sku_pack_type(id) on delete cascade;
alter table sku_packing_item drop constraint if exists sku_packing_item_sku_id_packaging_id_per_key;
create unique index if not exists sku_packing_item_packtype_uq on sku_packing_item (pack_type_id, packaging_id, per)
  where pack_type_id is not null;

-- ---- daily packing material belongs to a pack-type too (a box's carton, a single's cup) ----
alter table sku_pack_material add column if not exists pack_type_id uuid references sku_pack_type(id) on delete cascade;
create index if not exists sku_pack_material_pack_type on sku_pack_material (pack_type_id, day);

-- ---- every SKU always has a pack-type: existing ones now, new ones as they are added ----
create or replace function sku_first_pack_type() returns trigger language plpgsql as $$
begin
  insert into sku_pack_type (scenario_id, sku_id, name, master_sku_no, case_unit, pcs_per_case, batch_product, batch_size,
                             pack_rate_per_pc, cases_only, made_outside)
  values (new.scenario_id, new.id, 'Single', new.master_sku_no, new.case_unit, new.pcs_per_case, new.batch_product, new.batch_size,
          new.pack_rate_per_pc, new.cases_only, new.made_outside);
  return null;
end $$;
drop trigger if exists sku_first_pack_type on sku;
create trigger sku_first_pack_type after insert on sku for each row execute function sku_first_pack_type();

-- is_active stays on the SKU; a pack-type is switched off only by itself
insert into sku_pack_type (scenario_id, sku_id, name, master_sku_no, case_unit, pcs_per_case, batch_product, batch_size,
                           pack_rate_per_pc, cases_only, made_outside)
select s.scenario_id, s.id, 'Single', s.master_sku_no, s.case_unit, s.pcs_per_case, s.batch_product, s.batch_size,
       s.pack_rate_per_pc, s.cases_only, s.made_outside
  from sku s
 where not exists (select 1 from sku_pack_type t where t.sku_id = s.id)
   -- a SKU joined into another one (163) has none of its own
   and not (not s.is_active and exists (select 1 from sku_pack_type t where t.scenario_id = s.scenario_id
                                           and t.batch_product = s.batch_product and t.batch_size = s.batch_size));

update sku_pack_day d set pack_type_id = (select t.id from sku_pack_type t where t.sku_id = d.sku_id order by t.sort_order, t.created_at limit 1)
 where d.pack_type_id is null;
update sku_packing_item i set pack_type_id = (select t.id from sku_pack_type t where t.sku_id = i.sku_id order by t.sort_order, t.created_at limit 1)
 where i.pack_type_id is null;
update sku_pack_material m set pack_type_id = (select t.id from sku_pack_type t where t.sku_id = m.sku_id order by t.sort_order, t.created_at limit 1)
 where m.pack_type_id is null;

-- ---- a row saved with only its SKU (seed scripts) goes on the SKU's first pack-type ----
create or replace function sku_row_pack_type() returns trigger language plpgsql as $$
begin
  if new.pack_type_id is null then
    select t.id into new.pack_type_id from sku_pack_type t where t.sku_id = new.sku_id order by t.sort_order, t.created_at limit 1;
  end if;
  return new;
end $$;
do $$ declare t text; begin
  foreach t in array array['sku_pack_day', 'sku_packing_item', 'sku_pack_material'] loop
    execute format('drop trigger if exists %1$s_pack_type on %1$s', t);
    execute format('create trigger %1$s_pack_type before insert on %1$s for each row execute function sku_row_pack_type()', t);
  end loop;
end $$;
