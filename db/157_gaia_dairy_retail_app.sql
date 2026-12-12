-- The Gaia (D2C) app's daily orders go in as one distributor order for our own retail account
-- (src/lib/shop/retail-order.ts). That account was "Gaia Fresh Foods Mobile App"; it is now "Gaia Dairy Retail App".
-- Its Tally ledger stays "Gaia Fresh Foods ( Mobile App)" (tally_name), so bills still land on the same ledger.
update fp_firm
   set tally_name = coalesce(nullif(trim(tally_name), ''), 'Gaia Fresh Foods ( Mobile App)'),
       name = 'Gaia Dairy Retail App'
 where firm_code = 'CGDB00194';

update route_order_party pt
   set name = 'Gaia Dairy Retail App'
  from fp_firm f
 where f.uid = pt.firm_uid and f.firm_code = 'CGDB00194';
