-- A product marked out of stock by hand on an app list (Product Master > the list > In stock / Out of stock). The app
-- still shows it, with the OUT OF STOCK band, and the server takes no order for it.
alter table app_product add column if not exists out_of_stock boolean not null default false;

-- Shrikhand, Rabdi and Mishti Doi go to the trade by the box of 6 only (2026-12-05). Once only, so the office can
-- change any of it later in Product Master.
--   Shrikhand KE box of 6 (1058): shown on Distributors and Retail, by the box only, as Rabdi (1057) already is.
update app_product a set visible = true, whole_packs = true, updated_at = now()
from fp_product p
where p.uid = a.product_uid and p.sku_code = '1058' and a.channel in ('distributor', 'retail')
  and not exists (select 1 from master_audit where slug = 'stock147');
--   the single Shrikhand cup (1043) is not sold to the trade by the piece: hidden on Distributors and Retail (D2C keeps it)
update app_product a set visible = false, updated_at = now()
from fp_product p
where p.uid = a.product_uid and p.sku_code = '1043' and a.channel in ('distributor', 'retail')
  and not exists (select 1 from master_audit where slug = 'stock147');
--   Mishti Doi (1044): a box of 6, by the box only on the trade lists, out of stock for now
update app_product a set whole_packs = (a.channel <> 'd2c'), out_of_stock = true, updated_at = now()
from fp_product p
where p.uid = a.product_uid and p.sku_code = '1044'
  and not exists (select 1 from master_audit where slug = 'stock147');
update app_product a set size = '6 x 80 g', updated_at = now()
from fp_product p
where p.uid = a.product_uid and p.sku_code = '1044' and a.channel = 'd2c'
  and not exists (select 1 from master_audit where slug = 'stock147');
update fp_product set secondary_units = '{"BOX": 0.166666667, "PCS": 1}'::jsonb
where sku_code = '1044' and not exists (select 1 from master_audit where slug = 'stock147');

insert into master_audit (actor, slug, record_id, action, summary, before, after)
select 'migration 147', 'stock147', '1058,1043,1044', 'update',
       'Trade lists: Shrikhand KE box of 6 (1058) shown by the box only; single Shrikhand (1043) hidden; Mishti Doi (1044) box of 6, by the box only, out of stock',
       '{"1058": {"visible": false, "wholePacks": false}, "1043": {"visible": true}, "1044": {"box": 12, "wholePacks": false, "outOfStock": false}}'::jsonb,
       '{"1058": {"visible": true, "wholePacks": true}, "1043": {"visible": false}, "1044": {"box": 6, "size": "6 x 80 g", "wholePacks": true, "outOfStock": true}}'::jsonb
where not exists (select 1 from master_audit where slug = 'stock147');
