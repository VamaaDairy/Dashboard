-- DMart (Avenue Supermarts) and Reliance Retail purchase orders, read from their PO mails to mfs@ and placed as orders
-- (src/lib/chain-po), as the store's sales officer, marked AI - the same way as Instamart's (db/153).

-- their articles by barcode (EAN) -> our product
create table if not exists chain_po_item (
  ean        text primary key,
  sku        text not null,
  name       text not null,
  updated_at timestamptz not null default now()
);

-- a chain's store (DMart's store number, Reliance's site code) -> the customer it orders as
create table if not exists chain_po_store (
  chain      text not null check (chain in ('dmart', 'reliance')),
  store      text not null,
  store_name text not null,
  firm_uid   uuid not null references fp_firm (uid) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (chain, store)
);

-- every PO read, and what became of it (a Reliance change order is a later revision of the same PO)
create table if not exists chain_po (
  chain         text not null,
  po_number     text not null,
  revision      int not null default 0,
  message_id    text,
  store         text not null,
  store_name    text,
  firm_uid      uuid references fp_firm (uid) on delete set null,
  po_date       date,
  delivery_date date,
  lines         jsonb not null,
  status        text not null check (status in ('placed', 'changed', 'skipped', 'failed')),
  order_id      int,
  note          text,
  created_at    timestamptz not null default now(),
  primary key (chain, po_number, revision)
);

-- every mail read (once)
create table if not exists chain_po_mail (
  message_id  text primary key,
  mailbox     text not null,
  sender      text,
  subject     text,
  received_at timestamptz,
  pos         int not null default 0,
  note        text,
  read_at     timestamptz not null default now()
);

insert into chain_po_item (ean, sku, name) values
  ('8906101510146', '1005', 'Gaia Paneer 200 g'),
  ('8906101510528', '1006', 'Gaia Paneer 500 g'),
  ('8906101510252', '1023', 'Gaia Lassi glass 180 ml'),
  ('8906101510443', '1024', 'Gaia Mango Lassi 180 ml'),
  ('8906101510573', '1057', 'Gaia Shahi Rabdi 80 g (pieces)'),
  ('8906101510054', '1014', 'Gaia Dahi pouch 1 kg'),
  ('8906101510450', '1013', 'Gaia Dahi pouch 400 g'),
  ('8906101510214', '1020', 'Gaia Kadhi Dahi pouch 200 g'),
  ('8906101510320', '1019', 'Gaia Kadhi Dahi pouch 1 kg'),
  ('8906101510627', '999',  'Gaia Cow Milk 500 ml (470 ml)'),
  ('8906101510009', '1003', 'Gaia Toned Milk 500 ml'),
  ('8906101510559', '1034', 'Gaia Milk Peda 200 g'),
  ('8906101510467', '1017', 'Gaia Lychee Dahi 90 g'),
  ('8906101510689', '1037', 'Gaia Cow Ghee CEKA pack 1 L'),
  ('8906101510696', '1038', 'Gaia Ghee CEKA pack 1 L')
on conflict (ean) do nothing;

insert into chain_po_store (chain, store, store_name, firm_uid)
select s.chain, s.store, s.name, f.uid
  from (values
    ('dmart', '4901', 'City Mall Raipur', 'CGMFS00002'),
    ('dmart', '4902', 'NH-6 Bhilai', 'CGMFS00015'),
    ('dmart', '4903', 'Ring Road Raipur', 'CGMFS00012'),
    ('dmart', '4904', 'Ambadi Nagar (Charoda) Bhilai', 'CGMFS00013'),
    ('dmart', '4905', 'Rajnandgaon', 'CGMFS00016'),
    ('dmart', '4906', 'Potiyakala Durg', 'CGMFS00011'),
    ('dmart', '4907', 'Devpuri Raipur', 'CGMFS00119'),
    ('dmart', '4952', 'Sarkanda Bilaspur', 'CGMFS00120'),
    ('reliance', 'SA5J', 'Raipur FFDC (fresh), DC Dumartarai', 'CGPT00164'),
    ('reliance', 'SAQN', 'Raipur VFDC (ghee), DC Dumartarai', 'CGPT00164')
  ) as s (chain, store, name, code)
  join fp_firm f on f.firm_code = s.code
on conflict (chain, store) do nothing;
