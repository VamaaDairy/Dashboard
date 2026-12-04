-- A product a trade list sells by the whole crate / box only: no loose pieces (Product Master > the list > the pack
-- button). The apps show only the crate / box stepper for it and the server refuses an order line in loose pieces.
alter table app_product add column if not exists whole_packs boolean not null default false;

-- Shahi Rabdi 80 g box of 6 (1057) is sold to distributors by the box only: on the Distributors list, shown, boxes only.
-- Once only, so the office can change it later in Product Master.
update app_product a set visible = true, whole_packs = true, updated_at = now()
from fp_product p
where p.uid = a.product_uid and p.sku_code = '1057' and a.channel = 'distributor'
  and not exists (select 1 from master_audit where slug = 'wholePacks142');

insert into master_audit (actor, slug, record_id, action, summary, before, after)
select 'migration 142', 'wholePacks142', '1057', 'update', 'Wholesale (Distributors): Shahi Rabdi box (1057) shown, sold by the box only',
       '{"visible": false, "wholePacks": false}'::jsonb, '{"visible": true, "wholePacks": true}'::jsonb
where not exists (select 1 from master_audit where slug = 'wholePacks142');
