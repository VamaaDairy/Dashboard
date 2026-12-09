-- Instamart's Dahi 400 g (item 112816, in 64 PO lines of Nov-Dec 2026) is our Gaia Dahi Pouch 400 g (1013),
-- billed in Tally as "Gaia Dahi 400 Gms (Crt) 30 Pkt" and on the Swinsta Ent price list.
insert into instamart_item (code, sku, name) values ('112816', '1013', 'Gaia Thick & Creamy Dahi 400 g')
on conflict (code) do nothing;
