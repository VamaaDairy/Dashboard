import "server-only";
import { randomBytes } from "node:crypto";
import type { NextRequest } from "next/server";
import { one, query, tx } from "@/lib/db";
import { firstAddress, parseAddress, type AddressInput } from "./addresses";
import { recordReferral } from "./referral";
import { consumeOtp, OTP_WRONG } from "./otp";
import { hashPin, pinMatches } from "./rider";

export interface Customer {
  id: number;
  name: string;
  phone: string;
  /** Where they last ordered to - pre-fills checkout. */
  address: string | null;
  pincode: string | null;
  lat: number | null;
  lng: number | null;
  email?: string | null;
  area?: string | null;
  society?: string | null;
  city?: string | null;
  walletBalance?: number;
  firstName?: string | null;
  lastName?: string | null;
  /** YYYY-MM-DD; both optional */
  dob?: string | null;
  anniversary?: string | null;
}

const COLS = `id, name, phone, address, pincode, lat, lng, email, area, society, city, wallet_balance::float8 as "walletBalance", first_name as "firstName", last_name as "lastName", dob::text as dob, anniversary::text as anniversary`;

/** What the app is told about the signed-in customer. */
export const customerJson = (c: Customer) => ({
  name: c.name, phone: c.phone, address: c.address, pincode: c.pincode, lat: c.lat, lng: c.lng,
  email: c.email ?? null, area: c.area ?? null, society: c.society ?? null, city: c.city ?? null, walletBalance: c.walletBalance ?? 0,
  firstName: c.firstName ?? null, lastName: c.lastName ?? null, dob: c.dob ?? null, anniversary: c.anniversary ?? null,
});

const BLOCKED = "This account is blocked. Please contact Gaia Dairy.";
const NO_ACCOUNT = "No account with this number yet. Create one to continue.";

const MAX_TRIES = 5;
const LOCK_MINUTES = 15;

/** What the sign-up form of the app asks for (1.4.0 on; older versions send only a name). */
export interface SignupDetails {
  firstName: string;
  lastName: string;
  dob: string | null;
  anniversary: string | null;
  address: AddressInput;
  /** a friend's referral code, already checked */
  referralCode: string | null;
}

const person = (v: unknown) => (typeof v === "string" ? v.trim().replace(/\s+/g, " ").slice(0, 40) : "");

/** An optional past date, YYYY-MM-DD: null when not given, undefined when it is not a real one. */
function pastDate(v: unknown): string | null | undefined {
  if (v === undefined || v === null || v === "") return null;
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return undefined;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v && v >= "1900-01-01" && d.getTime() <= Date.now() ? v : undefined;
}

/** Checks the sign-up form; the address has to be a Raipur one. */
export function parseSignup(v: unknown): { ok: true; details: SignupDetails } | { ok: false; error: string } {
  const b = (v && typeof v === "object" ? v : {}) as Record<string, unknown>;
  const firstName = person(b.firstName), lastName = person(b.lastName);
  if (firstName.length < 2) return { ok: false, error: "Enter your first name." };
  if (!lastName) return { ok: false, error: "Enter your last name." };
  const dob = pastDate(b.dob), anniversary = pastDate(b.anniversary);
  if (dob === undefined) return { ok: false, error: "That date of birth is not valid." };
  if (anniversary === undefined) return { ok: false, error: "That anniversary date is not valid." };
  const a = parseAddress(b.address);
  if (!a.ok) return { ok: false, error: a.error };
  return { ok: true, details: { firstName, lastName, dob, anniversary, address: a.input, referralCode: null } };
}

/** Saves the sign-up form on the account just made (or claimed). A friend's code counts for a new customer only. */
async function saveSignup(customerId: number, d: SignupDetails, isNew: boolean): Promise<Customer> {
  return tx(async (c) => {
    await c.query(
      `update shop_customer set first_name = $2, last_name = $3, dob = coalesce($4::date, dob), anniversary = coalesce($5::date, anniversary),
              legacy = case when coalesce(trim(address), '') <> '' then coalesce(legacy, '{}'::jsonb) || jsonb_build_object('Address there', address) else legacy end
        where id = $1`,
      [customerId, d.firstName, d.lastName, d.dob, d.anniversary],
    );
    await firstAddress(c, customerId, d.address);
    if (isNew && d.referralCode) await recordReferral(c, customerId, d.referralCode);
    return (await c.query<Customer>(`select ${COLS} from shop_customer where id = $1`, [customerId])).rows[0];
  });
}

export type LoginResult =
  | { ok: true; token: string; customer: Customer; created: boolean }
  | { ok: false; status: number; error: string };

/**
 * Phone + 5-digit PIN -> a new session token for this phone. Other phones stay signed in;
 * a session lasts until the customer signs out on that phone.
 * mode "signup" creates the account (name and the SMS code sent to that number needed) and refuses
 * a number that already has one; mode "signin" refuses a number with no account. Without a mode
 * (older apps) an unknown number is refused: accounts are only made with a verified number.
 */
export async function customerLogin(phone: string, pin: string, name: string, mode?: "signin" | "signup", otp = "", details: SignupDetails | null = null): Promise<LoginResult> {
  const c = await one<Customer & { pin_hash: string | null; failed_tries: number; locked: boolean; blocked: boolean }>(
    `select ${COLS}, pin_hash, failed_tries, coalesce(locked_until > now(), false) as locked, blocked from shop_customer where phone = $1`,
    [phone],
  );
  const token = randomBytes(32).toString("hex");

  if (c?.blocked) return { ok: false, status: 403, error: BLOCKED };
  // An account brought over from the old system has no PIN yet. To the customer it is a new number like any other:
  // signing in says there is no account, and "Create account" (SMS code, name, PIN) makes it theirs, with the
  // address and wallet we already hold attached. The name they type is the one used; the old one stays on record.
  if (c && c.pin_hash === null) {
    if (mode !== "signup") return { ok: false, status: 404, error: NO_ACCOUNT };
    if (name.length < 2) return { ok: false, status: 400, error: "Enter your name to create your account." };
    if (!/^\d{6}$/.test(otp) || !(await consumeOtp(phone, "signup", otp))) return { ok: false, status: 401, error: OTP_WRONG };
    const claimed = await one<Customer>(
      `update shop_customer set pin_hash = $2, name = $3,
              legacy = case when coalesce(trim(name), '') <> '' and name <> $3 then coalesce(legacy, '{}'::jsonb) || jsonb_build_object('Name there', name) else legacy end,
              failed_tries = 0, locked_until = null, last_login = now()
        where id = $1 and pin_hash is null returning ${COLS}`,
      [c.id, hashPin(pin), name.slice(0, 80)],
    );
    if (!claimed) return { ok: false, status: 409, error: "This number already has an account. Please sign in." };
    await query(`insert into shop_customer_session (token, customer_id) values ($1, $2)`, [token, claimed.id]);
    await query(`update shop_order set customer_id = $1 where customer_id is null and phone = $2`, [claimed.id, phone]);
    return { ok: true, token, customer: details ? await saveSignup(claimed.id, details, false) : claimed, created: true };
  }

  if (c && mode === "signup") return { ok: false, status: 409, error: "This number already has an account. Please sign in." };
  if (!c && mode === "signin") return { ok: false, status: 404, error: "No account with this number yet. Create one to continue." };

  if (!c) {
    if (mode !== "signup") return { ok: false, status: 404, error: "No account with this number yet. Create one to continue." };
    if (name.length < 2) return { ok: false, status: 400, error: "Enter your name to create your account." };
    if (!/^\d{6}$/.test(otp) || !(await consumeOtp(phone, "signup", otp))) return { ok: false, status: 401, error: OTP_WRONG };
    const made = await one<Customer>(
      `insert into shop_customer (name, phone, pin_hash, last_login) values ($1, $2, $3, now())
       on conflict (phone) do nothing returning ${COLS}`,
      [name.slice(0, 80), phone, hashPin(pin)],
    );
    if (!made) return { ok: false, status: 409, error: "This number already has an account. Please sign in." };
    await query(`insert into shop_customer_session (token, customer_id) values ($1, $2)`, [token, made.id]);
    // orders placed with this number before the account existed are theirs
    await query(`update shop_order set customer_id = $1 where customer_id is null and phone = $2`, [made.id, phone]);
    return { ok: true, token, customer: details ? await saveSignup(made.id, details, true) : made, created: true };
  }

  if (c.locked) return { ok: false, status: 429, error: `Too many wrong PINs. Try again in ${LOCK_MINUTES} minutes.` };
  if (!pinMatches(pin, c.pin_hash!)) {
    await query(
      `update shop_customer set
         locked_until = case when failed_tries + 1 >= $2 then now() + make_interval(mins => $3) end,
         failed_tries = case when failed_tries + 1 >= $2 then 0 else failed_tries + 1 end
       where id = $1`,
      [c.id, MAX_TRIES, LOCK_MINUTES],
    );
    return { ok: false, status: 401, error: "Wrong PIN for this number." };
  }
  await query(`update shop_customer set failed_tries = 0, locked_until = null, last_login = now() where id = $1`, [c.id]);
  await query(`insert into shop_customer_session (token, customer_id) values ($1, $2)`, [token, c.id]);
  const { pin_hash: _h, failed_tries: _f, locked: _l, blocked: _b, ...customer } = c;
  return { ok: true, token, customer, created: false };
}

/**
 * Forgotten PIN: the SMS code proves the phone is theirs, then the new PIN replaces the old one,
 * the wrong-PIN lock is lifted, and every other phone is signed out (whoever knew the old PIN loses access).
 */
export async function resetPin(phone: string, otp: string, pin: string): Promise<LoginResult> {
  // an account not yet claimed is, to the customer, no account: it is made theirs through "Create account"
  const c = await one<Customer & { blocked: boolean }>(`select ${COLS}, blocked from shop_customer where phone = $1 and pin_hash is not null`, [phone]);
  if (!c) return { ok: false, status: 404, error: NO_ACCOUNT };
  if (c.blocked) return { ok: false, status: 403, error: BLOCKED };
  if (!(await consumeOtp(phone, "reset", otp))) return { ok: false, status: 401, error: OTP_WRONG };
  const token = randomBytes(32).toString("hex");
  await query(`update shop_customer set pin_hash = $2, failed_tries = 0, locked_until = null, last_login = now() where id = $1`, [c.id, hashPin(pin)]);
  await query(`delete from shop_customer_session where customer_id = $1`, [c.id]);
  await query(`insert into shop_customer_session (token, customer_id) values ($1, $2)`, [token, c.id]);
  return { ok: true, token, customer: c, created: false };
}

export type ProfileChange = { name?: string; firstName?: string; lastName?: string; dob?: string | null; anniversary?: string | null; address?: string; pincode?: string | null; lat?: number | null; lng?: number | null };

/** Checks a profile change from the app; null fields are left as they are. */
export function parseProfile(body: unknown): { ok: true; change: ProfileChange } | { ok: false; error: string } {
  const b = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
  const change: ProfileChange = {};
  if (b.name !== undefined) {
    const name = typeof b.name === "string" ? b.name.trim().replace(/\s+/g, " ") : "";
    if (name.length < 2 || name.length > 80) return { ok: false, error: "Enter your name (2 to 80 letters)." };
    change.name = name;
  }
  // first and last name (app 1.4.0 on) make the full name
  if (b.firstName !== undefined) {
    const first = person(b.firstName), last = person(b.lastName);
    if (first.length < 2) return { ok: false, error: "Enter your first name." };
    if (!last) return { ok: false, error: "Enter your last name." };
    Object.assign(change, { firstName: first, lastName: last, name: `${first} ${last}`.slice(0, 80) });
  }
  for (const k of ["dob", "anniversary"] as const) {
    if (b[k] === undefined) continue;
    const d = pastDate(b[k]);
    if (d === undefined) return { ok: false, error: k === "dob" ? "That date of birth is not valid." : "That anniversary date is not valid." };
    change[k] = d;
  }
  if (b.address !== undefined) {
    const address = typeof b.address === "string" ? b.address.trim() : "";
    if (address.length < 5 || address.length > 300) return { ok: false, error: "Enter a full delivery address." };
    const pin = typeof b.pincode === "string" ? b.pincode.trim() : "";
    if (pin && !/^\d{6}$/.test(pin)) return { ok: false, error: "Pincode must be 6 digits." };
    const num = (v: unknown, lo: number, hi: number) => (typeof v === "number" && Number.isFinite(v) && v >= lo && v <= hi ? v : null);
    Object.assign(change, { address, pincode: pin || null, lat: num(b.lat, -90, 90), lng: num(b.lng, -180, 180) });
  }
  if (!Object.keys(change).length) return { ok: false, error: "Nothing to change." };
  return { ok: true, change };
}

/** Saves the customer's name and/or delivery address. */
export async function updateProfile(id: number, ch: ProfileChange): Promise<Customer> {
  const c = await one<Customer>(
    `update shop_customer set
       name = coalesce($2::text, name),
       address = case when $3::boolean then $4 else address end,
       pincode = case when $3::boolean then $5 else pincode end,
       lat = case when $3::boolean then $6 else lat end,
       lng = case when $3::boolean then $7 else lng end,
       -- an older app changes only the full name: the two parts would no longer match it
       first_name = case when $8::text is not null then $8 when $2::text is not null and $2::text <> name then null else first_name end,
       last_name = case when $8::text is not null then $9 when $2::text is not null and $2::text <> name then null else last_name end,
       dob = case when $10::boolean then $11::date else dob end,
       anniversary = case when $12::boolean then $13::date else anniversary end
     where id = $1 returning ${COLS}`,
    [id, ch.name ?? null, ch.address !== undefined, ch.address ?? null, ch.pincode ?? null, ch.lat ?? null, ch.lng ?? null,
      ch.firstName ?? null, ch.lastName ?? null, ch.dob !== undefined, ch.dob ?? null, ch.anniversary !== undefined, ch.anniversary ?? null],
  );
  return c!;
}

export async function customerFromRequest(req: NextRequest): Promise<Customer | null> {
  const t = /^Bearer ([0-9a-f]{64})$/.exec(req.headers.get("authorization") ?? "")?.[1];
  if (!t) return null;
  const c = await one<Customer>(
    `select ${COLS.split(", ").map((x) => `c.${x}`).join(", ")} from shop_customer_session s join shop_customer c on c.id = s.customer_id where s.token = $1 and not c.blocked`,
    [t],
  );
  // "last seen" at most once an hour - enough to tell live sessions from forgotten phones
  if (c) await query(`update shop_customer_session set last_seen = now() where token = $1 and last_seen < now() - interval '1 hour'`, [t]);
  return c;
}

/** Signs this phone out: its session ends; the customer's other phones stay signed in. */
export async function endSession(req: NextRequest): Promise<void> {
  const t = /^Bearer ([0-9a-f]{64})$/.exec(req.headers.get("authorization") ?? "")?.[1];
  if (t) await query(`delete from shop_customer_session where token = $1`, [t]);
}
