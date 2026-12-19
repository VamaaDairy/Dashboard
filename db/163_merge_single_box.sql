-- One SKU for the product, with the single piece and the box of 6 as its pack-types:
--   1043 Shrikhand 80 g  + 1044 (box of 6)      1011 Dahi cup 200 g + 1056 (box of 6)
-- The box keeps its own case size (a box is a case of 6 pieces), batch letters, sale code, packing list and cost, so
-- nothing packed or printed before changes; only the SKU it is counted under does. Its old SKU row stays, switched
-- off, so older credit notes still find it. A pair is left alone when either SKU is missing, or when the two don't
-- hold the same quantity or come from different bulk products. Safe to run again.
do $$
declare p record; box_type uuid;
begin
  for p in
    select a.id as base, b.id as box, b.code as box_code, b.master_sku_no as box_master, a.is_active or b.is_active as active,
           a.is_active as base_active, b.is_active as box_active,
           coalesce(a.bulk_product_id, b.bulk_product_id) as bulk, coalesce(a.bulk_qty_per_pc, b.bulk_qty_per_pc) as per_pc,
           coalesce(a.shelf_life_days, b.shelf_life_days) as shelf
      from (values ('1043', '1044'), ('1011', '1056')) v(base, box)
      join sku a on a.code = v.base
      join sku b on b.code = v.box and b.scenario_id = a.scenario_id
     where coalesce(a.bulk_qty_per_pc, b.bulk_qty_per_pc, 0) = coalesce(b.bulk_qty_per_pc, a.bulk_qty_per_pc, 0)
       and coalesce(a.bulk_product_id, b.bulk_product_id) is not distinct from coalesce(b.bulk_product_id, a.bulk_product_id)
  loop
    select t.id into box_type from sku_pack_type t where t.sku_id = p.box order by t.sort_order, t.created_at limit 1;
    continue when box_type is null;   -- already joined
    update sku_pack_type set is_active = p.base_active where sku_id = p.base and p.active;
    update sku_pack_type set sku_id = p.base, name = 'Box of 6', sort_order = 1, is_active = p.box_active or not p.active,
           master_sku_no = coalesce(master_sku_no, p.box_master, case when p.box_code ~ '^[0-9]+$' then p.box_code::bigint end)
     where id = box_type;
    update sku_pack_day set sku_id = p.base where sku_id = p.box;
    update sku_packing_item set sku_id = p.base where sku_id = p.box;
    update sku_pack_material set sku_id = p.base where sku_id = p.box;
    update sku set is_active = p.active, bulk_product_id = p.bulk, bulk_qty_per_pc = p.per_pc, shelf_life_days = p.shelf where id = p.base;
    update sku set is_active = false where id = p.box;
  end loop;
end $$;
