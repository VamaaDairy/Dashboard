import "server-only";
import { createHash } from "node:crypto";
import { one, query } from "@/lib/db";
import { pushConfigured, sendPush, type PushMessage } from "./fcm";

/** staff: the Gaia Salesforce app (employees and sales officers), by their employee sign-in (emp_login.id). */
export type PushRole = "customer" | "rider" | "distributor" | "staff";

const hashSession = (bearer: string) => createHash("sha256").update(bearer).digest("hex");

/** The Bearer token of a request, if it is shaped like one of ours. */
export const bearerOf = (authorization: string | null) => /^Bearer ([0-9a-f]{64})$/.exec(authorization ?? "")?.[1] ?? null;

/** Remembers this phone for a signed-in role. The same phone can be registered for several roles. */
export async function registerDevice(role: PushRole, ownerId: number, bearer: string, token: string, platform: "android" | "ios") {
  await query(
    `insert into push_device (token, role, owner_id, session_hash, platform) values ($1, $2, $3, $4, $5)
     on conflict (token, role) do update set owner_id = $3, session_hash = $4, platform = $5, updated_at = now()`,
    [token, role, ownerId, hashSession(bearer), platform],
  );
}

export const unregisterDevice = (role: PushRole, token: string) => query(`delete from push_device where token = $1 and role = $2`, [token, role]);

/** Phones to push to for one account: only those registered with that account's live session. */
const LIVE: Record<PushRole, string> = {
  customer: `select d.token from push_device d
               join shop_customer_session s on encode(sha256(convert_to(s.token, 'UTF8')), 'hex') = d.session_hash and s.customer_id = d.owner_id
              where d.role = 'customer' and ($1::int is null or d.owner_id = $1)`,
  rider: `select d.token from push_device d
            join shop_rider r on r.id = d.owner_id and r.active
            join shop_rider_session s on s.rider_id = r.id and encode(sha256(convert_to(s.token, 'UTF8')), 'hex') = d.session_hash
           where d.role = 'rider' and ($1::int is null or d.owner_id = $1)`,
  distributor: `select d.token from push_device d
                  join dist_login l on l.id = d.owner_id and l.active
                  join dist_session s on s.login_id = l.id and encode(sha256(convert_to(s.token, 'UTF8')), 'hex') = d.session_hash
                 where d.role = 'distributor' and ($1::int is null or d.owner_id = $1)
                   -- a sales officer's Sales team sign-in hears only what is meant for them (notifyStaff), never the
                   -- distributors' and retailers' messages
                   and (l.kind = $2 or ($2::text is null and l.kind <> 'salesman'))`,
  staff: `select d.token from push_device d
            join emp_login l on l.id = d.owner_id and l.active
            join emp_session s on s.login_id = l.id and encode(sha256(convert_to(s.token, 'UTF8')), 'hex') = d.session_hash
           where d.role = 'staff' and ($1::int is null or d.owner_id = $1)`,
};

/** The phones live for one account (or a whole role), as pushToRole sends to them. */
export async function liveTokens(role: PushRole, ownerId: number | null, loginKind?: "distributor" | "retailer" | "salesman"): Promise<string[]> {
  const rows = await query<{ token: string }>(LIVE[role], role === "distributor" ? [ownerId, loginKind ?? null] : [ownerId]);
  return [...new Set(rows.map((r) => r.token))];
}

/**
 * Pushes to every live phone of one account, or - with a null owner - of every account of that role. Never throws.
 * For the distributor role, `loginKind` narrows it to distributor or retailer sign-ins (both use that app).
 */
export async function pushToRole(
  role: PushRole, ownerId: number | null, m: PushMessage, loginKind?: "distributor" | "retailer" | "salesman",
): Promise<{ sent: number; failed: number }> {
  const out = { sent: 0, failed: 0 };
  if (!pushConfigured()) return out;
  try {
    await Promise.all(
      (await liveTokens(role, ownerId, loginKind)).map(async (token) => {
        const r = await sendPush({ token }, m);
        if (r === "sent") out.sent++;
        else out.failed++;
        if (r === "gone") await unregisterDevice(role, token);
      }),
    );
  } catch (e) {
    console.error("[push] notify failed:", e);
  }
  return out;
}

/** Pushes to every live phone of one account. Never throws: a failed notification must not fail the action behind it. */
export async function notify(role: PushRole, ownerId: number | null | undefined, m: PushMessage): Promise<void> {
  if (ownerId == null) return;
  await pushToRole(role, ownerId, m);
}

/** Pushes to everyone subscribed to a topic (every phone is on "all"). */
export async function notifyTopic(topic: string, m: PushMessage): Promise<boolean> {
  if (!pushConfigured()) return false;
  return (await sendPush({ topic }, m)) === "sent";
}

// ---- shop orders ----

const FOR_CUSTOMER: Record<string, (no: string, otp: string) => PushMessage> = {
  placed: (no) => ({ title: "Order placed", body: `We have your order ${no}. We will confirm it shortly.` }),
  confirmed: (no) => ({ title: "Order confirmed", body: `Your order ${no} is confirmed and being prepared.` }),
  out_for_delivery: (no, otp) => ({ title: "On its way", body: `Your order ${no} is out for delivery.${otp ? ` Delivery code: ${otp}` : ""}` }),
  delivered: (no) => ({ title: "Delivered", body: `Your order ${no} was delivered. Thank you for choosing Gaia!` }),
  cancelled: (no) => ({ title: "Order cancelled", body: `Your order ${no} was cancelled.` }),
  // made each day for a customer's subscription, already confirmed
  subscription: (no) => ({ title: "Subscription delivery", body: `Your subscription order ${no} is confirmed and will be delivered soon.` }),
};

/** Tells the customer an order reached a new status (nothing for orders placed without an account). */
export async function notifyOrderStatus(orderId: number, status: string): Promise<void> {
  const make = FOR_CUSTOMER[status];
  if (!make || !pushConfigured()) return;
  try {
    // subscription orders are delivered without a code, so none is sent for them
    const o = await one<{ order_no: string; access_key: string; customer_id: number | null; delivery_otp: string }>(
      `select order_no, access_key, customer_id, case when subscription_day is null then delivery_otp else '' end as delivery_otp from shop_order where id = $1`,
      [orderId],
    );
    if (o) await notify("customer", o.customer_id, { ...make(o.order_no, o.delivery_otp), data: { type: "order", status, orderKey: o.access_key } });
  } catch (e) {
    console.error("[push] order notification failed:", e);
  }
}

/** Tells a rider an order was given to them. */
export async function notifyRiderAssigned(orderId: number, riderId: number): Promise<void> {
  try {
    const o = await one<{ order_no: string; address: string }>(`select order_no, address from shop_order where id = $1`, [orderId]);
    if (o) await notify("rider", riderId, { title: "New delivery", body: `${o.order_no} - ${o.address}`.slice(0, 160), data: { type: "assigned", orderId: String(orderId) } });
  } catch (e) {
    console.error("[push] rider notification failed:", e);
  }
}

const FOR_SUBSCRIPTION = {
  created: { title: "Subscription started", body: "Your subscription is active. We will deliver as per your plan." },
  paused: { title: "Subscription paused", body: "Your subscription is paused. No deliveries until you resume it." },
  resumed: { title: "Subscription resumed", body: "Your subscription is active again." },
  cancelled: { title: "Subscription cancelled", body: "Your subscription was cancelled." },
  ending: { title: "Subscription will not renew", body: "Your subscription is cancelled. The deliveries you already paid for still come; it ends after them." },
  updated: { title: "Subscription updated", body: "Gaia updated your subscription. Open the app to see your deliveries." },
} as const;

/** Tells the customer their subscription was started, paused, resumed or cancelled. */
export async function notifySubscription(customerId: number, event: keyof typeof FOR_SUBSCRIPTION): Promise<void> {
  await notify("customer", customerId, { ...FOR_SUBSCRIPTION[event], data: { type: "subscription", event } });
}

/** Pushes to an employee's phone(s) in the Gaia Salesforce app, by their staff record. Never throws. */
/** Pushes to every phone one employee has signed in to the Salesforce app with: Employee (emp_login) or Sales team (a dist_login of kind salesman). */
export async function staffPush(staffUid: string, m: PushMessage): Promise<{ sent: number; failed: number }> {
  const out = { sent: 0, failed: 0 };
  const add = (r: { sent: number; failed: number }) => { out.sent += r.sent; out.failed += r.failed; };
  const logins = await query<{ id: number }>(`select id from emp_login where staff_uid = $1 and active`, [staffUid]);
  for (const l of logins) add(await pushToRole("staff", l.id, m));
  const team = await query<{ id: number }>(`select id from dist_login where staff_uid = $1 and kind = 'salesman' and active`, [staffUid]);
  for (const l of team) add(await pushToRole("distributor", l.id, m, "salesman"));
  return out;
}

/**
 * Tells one employee (a sales officer) in the Salesforce app, and logs it for Salesforce > Notifications - with how many
 * phones it reached, so "no phone signed in" shows. Never throws.
 */
export async function notifyStaff(staffUid: string | null | undefined, m: PushMessage): Promise<void> {
  if (!staffUid) return;
  try {
    const r = await staffPush(staffUid, m);
    await query(
      `insert into push_log (audience, title, body, sent, failed, sent_by)
       select 'Salesforce app: ' || trim(concat_ws(' ', first_name, last_name)), $2, $3, $4, $5, 'Automatic' from fp_staff where uid = $1`,
      [staffUid, m.title, m.body ?? "", r.sent, r.failed],
    );
  } catch (e) {
    console.error("[push] staff notify failed:", e);
  }
}
