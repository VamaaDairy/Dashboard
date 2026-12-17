import "server-only";
import type { PoolClient } from "pg";
import { one, query, tx } from "@/lib/db";
import { deliveryArea, raipurPincode } from "./area";

/**
 * A customer's delivery addresses (db/161). The default one is also kept on shop_customer (address, pincode, lat, lng):
 * older app versions only know that one, and write it with every order, so it is brought into the book when read.
 */

export interface Address {
  id: number;
  label: string;
  houseNo: string | null;
  street: string | null;
  landmark: string | null;
  address: string;
  pincode: string | null;
  lat: number | null;
  lng: number | null;
  isDefault: boolean;
}

const COLS = `id, label, house_no as "houseNo", street, landmark, address, pincode, lat, lng, is_default as "isDefault"`;
const MAX = 10;

export interface AddressInput {
  label: string;
  houseNo: string;
  street: string;
  landmark: string | null;
  pincode: string;
  lat: number;
  lng: number;
}

const str = (v: unknown, max: number) => (typeof v === "string" ? v.trim().replace(/\s+/g, " ").slice(0, max) : "");

/** Checks an address form: house number, street, a Raipur pincode and a pin on the map are needed. */
export function parseAddress(body: unknown): { ok: true; input: AddressInput } | { ok: false; error: string; fields: Record<string, string> } {
  const b = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
  const fields: Record<string, string> = {};
  const houseNo = str(b.houseNo, 60), street = str(b.street, 120), landmark = str(b.landmark, 80), pincode = str(b.pincode, 10);
  if (!houseNo) fields.houseNo = "Enter the house or flat number";
  if (street.length < 3) fields.street = "Enter the street or colony";
  if (!/^\d{6}$/.test(pincode)) fields.pincode = "Pincode must be 6 digits";
  else if (!raipurPincode(pincode)) fields.pincode = "We deliver only in Raipur. Enter a Raipur pincode (4920xx)";
  const num = (v: unknown, max: number) => (typeof v === "number" && Number.isFinite(v) && Math.abs(v) <= max ? v : null);
  const lat = num(b.lat, 90), lng = num(b.lng, 180);
  if (lat === null || lng === null) fields.location = "Mark the location on the map";
  const first = Object.values(fields)[0];
  if (first) return { ok: false, error: first, fields };
  return { ok: true, input: { label: str(b.label, 30) || "Home", houseNo, street, landmark: landmark || null, pincode, lat: lat!, lng: lng! } };
}

/** The address as it is printed on an order: "12, Shankar Nagar, near City Mall, Raipur, Chhattisgarh". */
export const addressText = (a: Pick<AddressInput, "houseNo" | "street" | "landmark">) =>
  [a.houseNo, a.street, a.landmark ? (/^(near|opp|opposite|behind|beside|next)\b/i.test(a.landmark) ? a.landmark : `near ${a.landmark}`) : null, "Raipur, Chhattisgarh"]
    .filter(Boolean).join(", ").slice(0, 300);

/** Can we deliver to this pin? Returns the message to show when not. */
export async function outsideArea(i: Pick<AddressInput, "lat" | "lng" | "pincode">): Promise<string | null> {
  const a = await deliveryArea(i);
  return a.ok ? null : a.message;
}

const insert = (c: PoolClient, customerId: number, i: AddressInput, isDefault: boolean) =>
  c.query<Address>(
    `insert into shop_address (customer_id, label, house_no, street, landmark, address, pincode, lat, lng, is_default)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) returning ${COLS}`,
    [customerId, i.label, i.houseNo, i.street, i.landmark, addressText(i), i.pincode, i.lat, i.lng, isDefault],
  );

/** shop_customer's copy of the default address. */
const mirror = (c: PoolClient, customerId: number) =>
  c.query(
    `update shop_customer s set address = a.address, pincode = a.pincode, lat = a.lat, lng = a.lng
       from shop_address a where a.customer_id = s.id and a.is_default and s.id = $1`,
    [customerId],
  );

/** One change to the book at a time per customer. */
const lock = (c: PoolClient, customerId: number) => c.query(`select 1 from shop_customer where id = $1 for update`, [customerId]);

/** An older app (or an order from one) saved a different address on the account: it becomes the default in the book. */
async function bringIn(customerId: number) {
  await tx(async (c) => {
    await lock(c, customerId);
    const s = (await c.query<{ address: string | null; pincode: string | null; lat: number | null; lng: number | null }>(
      `select nullif(trim(address), '') as address, pincode, lat, lng from shop_customer where id = $1`, [customerId])).rows[0];
    if (!s?.address) return;
    const d = (await c.query<{ id: number; address: string }>(`select id, address from shop_address where customer_id = $1 and is_default`, [customerId])).rows[0];
    if (d?.address === s.address) return;
    await c.query(`update shop_address set is_default = false where customer_id = $1 and is_default`, [customerId]);
    const same = await c.query(`update shop_address set is_default = true, pincode = $3, lat = $4, lng = $5, updated_at = now()
                                  where id = (select id from shop_address where customer_id = $1 and address = $2 order by id limit 1) returning id`,
      [customerId, s.address, s.pincode, s.lat, s.lng]);
    if (!same.rows.length) {
      await c.query(`insert into shop_address (customer_id, label, address, pincode, lat, lng, is_default) values ($1, 'Home', $2, $3, $4, $5, true)`,
        [customerId, s.address, s.pincode, s.lat, s.lng]);
    }
  });
}

export async function listAddresses(customerId: number): Promise<Address[]> {
  const stale = await one(
    `select 1 from shop_customer s where s.id = $1 and nullif(trim(s.address), '') is not null
        and not exists (select 1 from shop_address a where a.customer_id = s.id and a.is_default and a.address = trim(s.address))`,
    [customerId],
  );
  if (stale) await bringIn(customerId);
  return query<Address>(`select ${COLS} from shop_address where customer_id = $1 order by is_default desc, updated_at desc, id desc`, [customerId]);
}

export const addressOf = (customerId: number, id: number) =>
  one<Address>(`select ${COLS} from shop_address where id = $1 and customer_id = $2`, [id, customerId]);

export type SaveResult = { ok: true; address: Address } | { ok: false; status: number; error: string };

/** A new address; the first one, or one saved with [makeDefault], becomes the default. */
export async function addAddress(customerId: number, i: AddressInput, makeDefault: boolean): Promise<SaveResult> {
  await listAddresses(customerId);
  return tx(async (c) => {
    await lock(c, customerId);
    const n = (await c.query<{ n: number; d: boolean }>(`select count(*)::int as n, coalesce(bool_or(is_default), false) as d from shop_address where customer_id = $1`, [customerId])).rows[0];
    if (n.n >= MAX) return { ok: false as const, status: 409, error: `You can save up to ${MAX} addresses. Remove one first.` };
    const def = makeDefault || !n.d;
    if (def) await c.query(`update shop_address set is_default = false where customer_id = $1 and is_default`, [customerId]);
    const a = (await insert(c, customerId, i, def)).rows[0];
    if (def) await mirror(c, customerId);
    return { ok: true as const, address: a };
  });
}

export async function updateAddress(customerId: number, id: number, i: AddressInput, makeDefault: boolean): Promise<SaveResult> {
  return tx(async (c) => {
    await lock(c, customerId);
    const was = (await c.query<{ is_default: boolean }>(`select is_default from shop_address where id = $1 and customer_id = $2`, [id, customerId])).rows[0];
    if (!was) return { ok: false as const, status: 404, error: "That address no longer exists." };
    if (makeDefault && !was.is_default) await c.query(`update shop_address set is_default = false where customer_id = $1 and is_default`, [customerId]);
    const a = (await c.query<Address>(
      `update shop_address set label = $3, house_no = $4, street = $5, landmark = $6, address = $7, pincode = $8, lat = $9, lng = $10,
              is_default = is_default or $11, updated_at = now() where id = $1 and customer_id = $2 returning ${COLS}`,
      [id, customerId, i.label, i.houseNo, i.street, i.landmark, addressText(i), i.pincode, i.lat, i.lng, makeDefault],
    )).rows[0];
    if (a.isDefault) await mirror(c, customerId);
    return { ok: true as const, address: a };
  });
}

/** Removes an address. The default one stays: another has to be made the default first. */
export async function removeAddress(customerId: number, id: number): Promise<{ ok: true } | { ok: false; status: number; error: string }> {
  const r = await one<{ id: number }>(`delete from shop_address where id = $1 and customer_id = $2 and not is_default returning id`, [id, customerId]);
  if (r) return { ok: true };
  return (await addressOf(customerId, id))
    ? { ok: false, status: 409, error: "This is your main address. Make another address the main one first." }
    : { ok: false, status: 404, error: "That address no longer exists." };
}

/** The address given while creating the account, inside its transaction: it becomes the default. */
export async function firstAddress(c: PoolClient, customerId: number, i: AddressInput): Promise<void> {
  await c.query(`update shop_address set is_default = false where customer_id = $1 and is_default`, [customerId]);
  await insert(c, customerId, i, true);
  await mirror(c, customerId);
}
