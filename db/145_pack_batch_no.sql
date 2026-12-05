-- Batch numbers for what we pack (no longer read from the plant stock app).
--
-- Every SKU packed on a day is one batch. Its number follows the plant's printed format:
--   A <product letter> <day 01-31> <month A-L> <year letter, A = 2018> <size letter>      e.g. AA02EIO
-- Product and size letters are kept on the SKU. They start from the stock app's formula, so codes already printed
-- stay the same; where that formula gave two SKUs the same letters (5 kg Dahi pouch and bucket, the 200 g Dahi cups
-- and pouch, the Ceka packs, Shrikhand single and box, Kesar and Milk Peda, the 1 L UHT packs, the two Khowas), one
-- of them gets a free size letter (R, S, T ...). A unique index keeps any two SKUs from sharing letters, and one SKU
-- packs once a day (sku_pack_day is unique on sku + day), so no two batches can get the same number. The number is
-- stored when the day is saved and never rewritten, so changing a SKU's letters later leaves old batches as printed.

alter table sku add column if not exists batch_product text check (batch_product ~ '^[A-Z]$');
alter table sku add column if not exists batch_size text check (batch_size ~ '^[A-Z]$');
create unique index if not exists sku_batch_letters_uq on sku (scenario_id, batch_product, batch_size)
  where batch_product is not null and batch_size is not null;

alter table sku_pack_day add column if not exists batch_no text;
alter table sku_pack_day add column if not exists shelf_days int;
alter table sku_pack_day add column if not exists ubd date;
create unique index if not exists sku_pack_day_batch_no_uq on sku_pack_day (scenario_id, batch_no) where batch_no is not null;

with letters (code, p, s) as (values
  ('1003', 'R', 'D'), ('999',  'S', 'D'),                                         -- Toned / Cow milk 500 ml
  ('1042', 'T', 'Q'), ('1045', 'T', 'K'), ('1050', 'T', 'M'), ('1051', 'T', 'R'),   -- UHT 110 ml, 400 ml, Premium 1 L, Lite 1 L
  ('1052', 'U', 'M'),                                                             -- Gold UHT 1 L
  ('1012', 'A', 'J'), ('1013', 'A', 'K'), ('1014', 'A', 'M'), ('1015', 'A', 'N'),   -- Dahi pouch 200 g, 400 g, 1 kg, 5 kg
  ('1047', 'A', 'R'), ('1016', 'A', 'O'),                                         -- Dahi bucket 5 kg, 15 kg
  ('1011', 'A', 'S'), ('1056', 'A', 'T'),                                         -- Dahi cup 200 g, cup box of 6
  ('1010', 'F', 'Q'), ('1026', 'C', 'Q'), ('1027', 'D', 'Q'),                     -- Mishti Doi, Lychee, Muskmelon
  ('1020', 'B', 'J'), ('1019', 'B', 'M'), ('1021', 'B', 'N'),                     -- Kadhi Dahi pouch 200 g, 1 kg, 5 kg
  ('1018', 'B', 'R'), ('1022', 'B', 'O'),                                         -- Kadhi Dahi bucket 1.5 kg, 15 kg
  ('1023', 'H', 'B'), ('1024', 'I', 'B'), ('1046', 'E', 'B'),                     -- Lassi, Mango Lassi, Masala Chaas glass
  ('1028', 'H', 'A'), ('1049', 'J', 'A'),                                         -- Sweet Lassi pouch, Strawberry Lassi
  ('1005', 'K', 'J'), ('1006', 'K', 'L'), ('1007', 'K', 'M'),                     -- Malai Paneer 200 g, 500 g, 1 kg
  ('1008', 'K', 'R'), ('1009', 'K', 'N'),                                         -- Loose Paneer 1 kg, 5 kg
  ('1055', 'L', 'B'), ('1029', 'L', 'C'), ('1030', 'L', 'D'), ('1031', 'L', 'E'),   -- Desi Ghee 20 ml, 200 ml, 500 ml, 1 L
  ('1032', 'L', 'F'), ('1033', 'L', 'O'),                                         -- Desi Ghee 5 L, 15 kg
  ('1039', 'M', 'C'), ('1040', 'M', 'D'), ('1041', 'M', 'E'),                     -- Cow Ghee 200 ml, 500 ml, 1 L
  ('1038', 'X', 'E'), ('1053', 'X', 'R'), ('1054', 'X', 'S'), ('1037', 'X', 'T'),   -- Ceka: Ghee 1 L, Desi 900 ml, Cow 900 ml, Cow 1 L
  ('1048', 'V', 'Q'), ('1044', 'G', 'Q'), ('1043', 'G', 'R'),                     -- Rabdi, Shrikhand box of 6 x 80 g, single 80 g (hidden)
  ('1034', 'N', 'J'), ('1035', 'O', 'J'),                                         -- Milk Peda, Kesar Peda
  ('1058', 'P', 'M'), ('1059', 'P', 'R')                                          -- Khowa White, Khowa Brown
)
update sku s set batch_product = l.p, batch_size = l.s
  from letters l
 where s.code = l.code and s.batch_product is null and s.batch_size is null
   and not exists (select 1 from sku o where o.scenario_id = s.scenario_id and o.batch_product = l.p and o.batch_size = l.s);

-- the days already packed get their numbers (made outside = UHT bought in packed: not our batch)
update sku_pack_day d
   set batch_no = 'A' || s.batch_product || to_char(d.day, 'DD') || chr(64 + extract(month from d.day)::int)
                  || chr(65 + extract(year from d.day)::int - 2018) || s.batch_size,
       shelf_days = s.shelf_life_days,
       ubd = case when s.shelf_life_days > 0 then d.day + s.shelf_life_days end
  from sku s
 where s.id = d.sku_id and d.batch_no is null and s.batch_product is not null and s.batch_size is not null
   and not s.made_outside and (d.cases > 0 or d.loose_pcs > 0);
