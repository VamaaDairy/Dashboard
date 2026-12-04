-- Banners for every app, so no home carousel is empty: each app its own set. They are ordinary banners: the office
-- edits, switches off or deletes them in App orders / Distributor & Retail -> Marketing -> Banners like any other.
-- Low priority, so the office's own banners come first. The Salesforce app (sales officers) gets its own audience.
alter table shop_banner drop constraint if exists shop_banner_audience_check;
alter table shop_banner add constraint shop_banner_audience_check check (audience in ('d2c', 'distributor', 'retailer', 'partners', 'salesforce'));

insert into shop_banner (title, subtitle, cta, sku_code, bg_color, priority, audience)
select v.* from (values
  -- the Gaia app: customers at home
  ('Farm-fresh goodness at your doorstep', 'Antibiotic free. Untouched by hand.', null, null, '#2F3992', 5, 'd2c'),
  ('Quality products curated for your healthy routine', 'Gaia Toned Milk, packed fresh every morning', 'Order milk', '1003', '#3A44A0', 4, 'd2c'),
  ('Pure Desi Ghee, slow-cooked the traditional way', null, 'Shop ghee', '1031', '#2F3992', 3, 'd2c'),
  ('Soft, fresh paneer, rich in protein', null, 'Add paneer', '1005', '#3A44A0', 2, 'd2c'),
  ('Pin your exact doorstep for perfectly timed delivery', 'Drop a pin on the map at checkout', null, null, '#2F3992', 1, 'd2c'),
  -- the Distributors app: distributors and retailers
  ('Order today, on your counter tomorrow morning', 'Book your milk and dairy for the next delivery right here', null, null, '#2F3992', 5, 'partners'),
  ('Gaia Toned Milk, the everyday seller', 'Packed fresh every morning for your shop', 'Order milk', '1003', '#3A44A0', 4, 'partners'),
  ('Your account with Gaia, always up to date', 'Every bill, payment and credit in your ledger', null, null, '#2F3992', 3, 'partners'),
  ('Pure Desi Ghee for your shelves', null, 'Order ghee', '1031', '#3A44A0', 2, 'partners'),
  ('Something wrong with a delivery?', 'Raise a complaint product by product and follow it to the end', null, null, '#2F3992', 1, 'partners'),
  -- the Salesforce app: sales officers
  ('Book orders for your parties on the spot', 'Pick the party, fill the cart, done', null, null, '#2F3992', 5, 'salesforce'),
  ('Plan your day on the map', 'All your parties pinned, nearest first', null, null, '#3A44A0', 4, 'salesforce'),
  ('Check the ledger before you visit', 'What each party owes, straight from the books', null, null, '#2F3992', 3, 'salesforce'),
  ('Keep your monthly target in sight', 'Every order you book counts towards it', null, null, '#3A44A0', 2, 'salesforce'),
  ('Paneer moves fast, offer it on every visit', null, 'Add paneer', '1005', '#2F3992', 1, 'salesforce')
) as v(title, subtitle, cta, sku_code, bg_color, priority, audience)
-- once only: not again over a banner of the same title for the same app (kept or already deleted by hand)
where not exists (select 1 from master_audit where slug = 'defaultBanners141')
  and not exists (select 1 from shop_banner b where b.title = v.title and b.audience = v.audience);
insert into master_audit (actor, slug, record_id, action, summary, before, after)
select 'migration 141', 'defaultBanners141', '141', 'create', 'Default banners for the Gaia, Distributors and Salesforce apps', null, null
where not exists (select 1 from master_audit where slug = 'defaultBanners141');
