import "server-only";
import { randomInt } from "node:crypto";
import type { PoolClient } from "pg";
import { one, query, tx } from "@/lib/db";
import { notify } from "@/lib/push";
import { walletPost } from "./wallet";

/**
 * Refer & Earn (db/161). A customer shares their code; a friend types it while creating their account. When the friend's
 * first order (of at least the minimum) is delivered, both get money in their Gaia wallets - the amounts promised on the
 * day the friend joined, once. The office sets the amounts and switches it on in Marketing > Refer & Earn.
 */

export interface ReferralSetting { enabled: boolean; referrerAmount: number; friendAmount: number; minOrder: number; updatedAt: Date; updatedBy: string | null }

export async function referralSetting(): Promise<ReferralSetting> {
  return (await one<ReferralSetting>(
    `select enabled, referrer_amount::float8 as "referrerAmount", friend_amount::float8 as "friendAmount", min_order::float8 as "minOrder",
            updated_at as "updatedAt", updated_by as "updatedBy" from shop_referral_setting`,
  )) ?? { enabled: false, referrerAmount: 0, friendAmount: 0, minOrder: 0, updatedAt: new Date(0), updatedBy: null };
}

export async function saveReferralSetting(s: { enabled: boolean; referrerAmount: number; friendAmount: number; minOrder: number }, by: string) {
  await query(
    `insert into shop_referral_setting (id, enabled, referrer_amount, friend_amount, min_order, updated_at, updated_by) values (true, $1, $2, $3, $4, now(), $5)
     on conflict (id) do update set enabled = $1, referrer_amount = $2, friend_amount = $3, min_order = $4, updated_at = now(), updated_by = $5`,
    [s.enabled, s.referrerAmount, s.friendAmount, s.minOrder, by],
  );
}

/** What the app shows before anyone signs in: null while Refer & Earn is off. */
export async function referralOffer() {
  const s = await referralSetting();
  return s.enabled ? { referrerAmount: s.referrerAmount, friendAmount: s.friendAmount, minOrder: s.minOrder } : null;
}

// no 0/O, 1/I/L: codes are read out and typed by hand
const LETTERS = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
export const cleanCode = (v: unknown) => (typeof v === "string" ? v.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 12) : "");

/** The customer's own code, made the first time it is asked for: GAIA + 5 letters. */
export async function codeOf(customerId: number): Promise<string> {
  for (let i = 0; i < 8; i++) {
    const have = await one<{ code: string | null }>(`select referral_code as code from shop_customer where id = $1`, [customerId]);
    if (have?.code) return have.code;
    const code = `GAIA${Array.from({ length: 5 }, () => LETTERS[randomInt(LETTERS.length)]).join("")}`;
    try {
      await query(`update shop_customer set referral_code = $2 where id = $1 and referral_code is null`, [customerId, code]);
    } catch (e) {
      if ((e as { code?: string }).code !== "23505") throw e; // someone has that code: another one
    }
  }
  throw new Error("Could not make a referral code");
}

/** Whose code is this? Only while Refer & Earn is on. */
export const referrerBy = (code: string) =>
  code.length < 6 ? Promise.resolve(null)
    : one<{ id: number; name: string }>(
      `select c.id, coalesce(c.first_name, split_part(trim(c.name), ' ', 1)) as name
         from shop_customer c, shop_referral_setting s where c.referral_code = $1 and not c.blocked and s.enabled`, [code]);

/** The new account was brought by [code]: remembered with today's amounts, inside the sign-up's transaction. */
export async function recordReferral(c: PoolClient, friendId: number, code: string): Promise<void> {
  await c.query(
    `insert into shop_referral (referrer_id, friend_id, code, referrer_amount, friend_amount, min_order)
     select r.id, $1, $2, s.referrer_amount, s.friend_amount, s.min_order
       from shop_customer r, shop_referral_setting s where r.referral_code = $2 and r.id <> $1 and not r.blocked and s.enabled
     on conflict (friend_id) do nothing`,
    [friendId, code],
  );
}

/**
 * An order was delivered: if its customer was referred and has not been rewarded yet, both wallets are paid, once.
 * Never throws - a delivery must not fail because of it; the next delivered order tries again.
 */
export async function rewardReferral(orderId: number): Promise<void> {
  try {
    const paid = await tx(async (c) => {
      const r = (await c.query<{ id: number; referrer_id: number; friend_id: number; ra: number; fa: number; friend: string }>(
        `select r.id, r.referrer_id, r.friend_id, r.referrer_amount::float8 as ra, r.friend_amount::float8 as fa,
                coalesce(f.first_name, split_part(trim(f.name), ' ', 1)) as friend
           from shop_order o join shop_referral r on r.friend_id = o.customer_id join shop_customer f on f.id = r.friend_id
          where o.id = $1 and o.status = 'delivered' and r.status = 'joined' and o.total >= r.min_order for update of r`,
        [orderId],
      )).rows[0];
      if (!r) return null;
      // always the lower id first, so two rewards at once cannot wait on each other
      const sides = [{ id: r.friend_id, amt: r.fa, note: "Welcome reward" }, { id: r.referrer_id, amt: r.ra, note: `${r.friend} joined with your code` }].sort((a, b) => a.id - b.id);
      for (const s of sides) if (s.amt > 0) await walletPost(c, s.id, s.amt, "referral", { referralId: r.id, note: s.note });
      await c.query(`update shop_referral set status = 'rewarded', rewarded_at = now(), order_id = $2 where id = $1`, [r.id, orderId]);
      return r;
    });
    if (!paid) return;
    const rs = (n: number) => `₹${n.toLocaleString("en-IN")}`;
    if (paid.ra > 0) await notify("customer", paid.referrer_id, { title: `${rs(paid.ra)} added to your Gaia wallet`, body: `${paid.friend} received their first order. Thank you for sharing Gaia!`, data: { type: "wallet" } });
    if (paid.fa > 0) await notify("customer", paid.friend_id, { title: `${rs(paid.fa)} added to your Gaia wallet`, body: "Your welcome reward for joining with a friend's code.", data: { type: "wallet" } });
  } catch (e) {
    console.error(`[referral] reward for order ${orderId} failed:`, e);
  }
}

/** The customer's Refer & Earn screen: their code, what they earned, and the friends who joined (first names only). */
export async function referralView(customerId: number) {
  const [setting, code, friends] = await Promise.all([
    referralOffer(),
    codeOf(customerId),
    query<{ name: string; status: string; amount: number; joined_at: Date; rewarded_at: Date | null }>(
      `select coalesce(f.first_name, split_part(trim(f.name), ' ', 1)) as name, r.status, r.referrer_amount::float8 as amount, r.joined_at, r.rewarded_at
         from shop_referral r join shop_customer f on f.id = r.friend_id where r.referrer_id = $1 order by r.joined_at desc limit 200`,
      [customerId],
    ),
  ]);
  return {
    offer: setting,
    code,
    earned: friends.filter((f) => f.status === "rewarded").reduce((n, f) => n + f.amount, 0),
    friends: friends.map((f) => ({ name: f.name, rewarded: f.status === "rewarded", amount: f.amount, joinedAt: new Date(f.joined_at).toISOString() })),
  };
}

/** The office's list, newest first. */
export const listReferrals = () =>
  query<{ id: number; referrer_id: number; referrer: string; referrer_phone: string; friend_id: number; friend: string; friend_phone: string; code: string; status: string;
          referrer_amount: number; friend_amount: number; joined_at: Date; rewarded_at: Date | null; order_id: number | null; order_no: string | null }>(
    `select r.id, r.referrer_id, a.name as referrer, a.phone as referrer_phone, r.friend_id, f.name as friend, f.phone as friend_phone, r.code, r.status,
            r.referrer_amount::float8 as referrer_amount, r.friend_amount::float8 as friend_amount, r.joined_at, r.rewarded_at, r.order_id, o.order_no
       from shop_referral r join shop_customer a on a.id = r.referrer_id join shop_customer f on f.id = r.friend_id left join shop_order o on o.id = r.order_id
      order by r.joined_at desc limit 500`,
  );
