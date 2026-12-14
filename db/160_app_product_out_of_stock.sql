-- A product on an app list can be marked out of stock: still shown in the app, but greyed and
-- not orderable - which is different from hidden (visible = false, not shown at all). The Product
-- Master has a separate toggle (and icon) for each.
alter table app_product add column if not exists out_of_stock boolean not null default false;
