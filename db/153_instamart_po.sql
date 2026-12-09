-- Instamart (Swinsta Ent Pvt Ltd) purchase orders, read from the mail and placed as orders (src/lib/instamart/po.ts).
-- Each PO email (from noreply@insta-sellers.com, "DSD PO || ...") carries an Excel of one or more store POs; every PO
-- becomes one order for that store, at the customer's own price list, for the PO's expected delivery date.

-- Instamart's item code -> our product (fp_product.sku_code)
create table if not exists instamart_item (
  code       text primary key,
  sku        text not null,
  name       text,
  updated_at timestamptz not null default now()
);
insert into instamart_item (code, sku, name) values
  ('298152', '1003', 'Gaia Toned Milk 500 ml'),
  ('641587', '1050', 'Gaia Premium Milk 1 ltr'),
  ('248009', '1014', 'Gaia Thick & Creamy Dahi 1 kg')
on conflict (code) do nothing;

-- Instamart's store (POD ID) -> our customer; filled in by name the first time a store's PO comes
create table if not exists instamart_store (
  pod_id     text primary key,
  pod_name   text not null,
  firm_uid   uuid not null,
  created_at timestamptz not null default now()
);

-- every PO read, once: placed, skipped (already ordered) or failed (with why)
create table if not exists instamart_po (
  po_number     text primary key,
  message_id    text,
  pod_id        text,
  pod_name      text,
  firm_uid      uuid,
  po_date       date,
  delivery_date date,
  lines         jsonb not null default '[]',
  status        text not null check (status in ('placed', 'skipped', 'failed')),
  order_id      integer,
  note          text,
  created_at    timestamptz not null default now()
);

-- every PO mail read, so none is read twice
create table if not exists instamart_mail (
  message_id  text primary key,
  subject     text,
  received_at timestamptz,
  pos         integer not null default 0,
  note        text,
  read_at     timestamptz not null default now()
);
