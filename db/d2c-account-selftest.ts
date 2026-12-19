/**
 * Runs the Gaia app's sign-up, addresses, wallet recharge, wallet payment, subscriptions paid from the wallet, the
 * office's cash recharge, Refer & Earn and the "recharge soon" reminders through the real API handlers,
 * with Easebuzz and Ola answered here. It writes customers and orders, so it only runs on a database named *test*:
 *
 *   DATABASE_URL=postgres://.../costing_d2c_test EASEBUZZ_KEY=k EASEBUZZ_SALT=s npx tsx --conditions=react-server db/d2c-account-selftest.ts
 */
import "dotenv/config";
import { createHash, createHmac } from "node:crypto";
import { NextRequest } from "next/server";

if (!/test/.test(new URL(process.env.DATABASE_URL ?? "postgres://x/none").pathname)) throw new Error("Only on a *test* database.");
process.env.EASEBUZZ_KEY ||= "testkey";
process.env.EASEBUZZ_SALT ||= "testsalt";

let failed = 0;
const ok = (what: string, cond: unknown, got?: unknown) => {
  if (!cond) failed++;
  console.log(`${cond ? "ok  " : "FAIL"} ${what}${cond ? "" : ` -> ${JSON.stringify(got)}`}`);
};

async function main() {
  const { query, one } = await import("../src/lib/db");
  const { setLocalityLookup } = await import("../src/lib/shop/area");
  setLocalityLookup(async (lat) => (lat > 21 && lat < 21.5 ? "Raipur" : "Bhilai"));
  const login = await import("../src/app/api/shop/customer/login/route");
  const addresses = await import("../src/app/api/shop/customer/addresses/route");
  const address1 = await import("../src/app/api/shop/customer/addresses/[id]/route");
  const me = await import("../src/app/api/shop/customer/me/route");
  const orders = await import("../src/app/api/shop/orders/route");
  const wallet = await import("../src/app/api/shop/wallet/route");
  const topup = await import("../src/app/api/shop/wallet/topup/route");
  const topupCheck = await import("../src/app/api/shop/wallet/topup/[txnid]/route");
  const hook = await import("../src/app/api/payments/easebuzz/route");
  const referral = await import("../src/app/api/shop/referral/route");
  const subsApi = await import("../src/app/api/shop/subscriptions/route");
  const payBy = await import("../src/app/api/shop/subscriptions/pay-by/route");
  const { setOrderStatus } = await import("../src/lib/shop/orders");
  const { saveReferralSetting } = await import("../src/lib/shop/referral");
  const { depositToWallet } = await import("../src/lib/shop/wallet");
  const { walletPlan, stepFor, runReminders } = await import("../src/lib/shop/wallet-subs");
  const { customerCalendar, setSubscriptionDelivery, setVacation, addDays, todayIST, generateOrders, updateSubscription } = await import("../src/lib/shop/subscriptions");
  const { listProducts } = await import("../src/lib/shop/catalog");

  let ip = 0;
  type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
  const req = (path: string, method = "GET", body?: unknown, token?: string) =>
    new NextRequest(`http://x${path}`, {
      method, body: body === undefined ? undefined : JSON.stringify(body),
      headers: { "content-type": "application/json", "x-forwarded-for": `10.0.${++ip >> 8}.${ip & 255}`, ...(token ? { authorization: `Bearer ${token}` } : {}) },
    });
  const j = async (r: Response): Promise<{ s: number; b: Json }> => ({ s: r.status, b: (await r.json()) as Json });

  // Easebuzz: initiate hands out a key; the Transaction API answers what [gateway] holds
  const sha = (s: string) => createHash("sha512").update(s).digest("hex");
  const KEY = process.env.EASEBUZZ_KEY!, SALT = process.env.EASEBUZZ_SALT!;
  const sign = (r: Json) => ({ ...r, hash: sha([SALT, r.status, ...Array(9).fill(""), r.udf1 ?? "", r.email, r.firstname, r.productinfo, r.amount, r.txnid, KEY].join("|")) });
  const reply = (txnid: string, amount: string, status = "success") =>
    sign({ key: KEY, txnid, amount, status, udf1: "wallet", email: "a@b.c", firstname: "T", productinfo: "Gaia wallet", easepayid: `E${txnid}`, mode: "UPI" });
  const gateway = new Map<string, Json>();
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    const p = new URLSearchParams(String(init?.body ?? ""));
    if (String(url).includes("initiateLink")) return Response.json({ status: 1, data: `ak-${p.get("txnid")}` });
    if (String(url).includes("retrieve")) { const t = gateway.get(p.get("txnid")!); return Response.json(t ? { status: true, msg: t } : { status: false, msg: "none" }); }
    return Response.json({});
  }) as typeof fetch;

  const run = String(Date.now()).slice(-7);
  let seq = 0;
  const phone = () => `91${run}${seq++}`;
  const otpFor = async (p: string) => {
    const hash = createHmac("sha256", process.env.JWT_SECRET || "dev-secret-change-me").update(`${p}:signup:123456`).digest("hex");
    await query(`insert into shop_customer_otp (phone, purpose, code_hash, expires_at) values ($1, 'signup', $2, now() + interval '10 minutes')
                 on conflict (phone) do update set purpose = 'signup', code_hash = $2, attempts = 0, expires_at = excluded.expires_at`, [p, hash]);
  };
  const home = { houseNo: "12", street: "Shankar Nagar", landmark: "City Mall", pincode: "492007", lat: 21.25, lng: 81.63 };
  const signUp = async (p: string, details: Json) => { await otpFor(p); return j(await login.POST(req("/login", "POST", { phone: p, pin: "12345", mode: "signup", otp: "123456", details }))); };
  const bal = async (p: string) => {
    const r = await one<{ b: number; s: number }>(`select c.wallet_balance::float8 as b, coalesce((select sum(amount) from shop_wallet_txn where customer_id = c.id), 0)::float8 as s from shop_customer c where phone = $1`, [p]);
    ok("balance equals its ledger", r!.b === r!.s, r);
    return r!.b;
  };

  console.log("\n-- sign-up");
  const A = phone();
  const bad = async (what: string, d: Json, want: RegExp) => { const r = await signUp(A, { firstName: "Asha", lastName: "Rao", address: home, ...d }); ok(what, r.s >= 400 && want.test(r.b.error), r); };
  await bad("last name needed", { lastName: "" }, /last name/);
  await bad("Bhilai pincode refused", { address: { ...home, pincode: "490001" } }, /only in Raipur/);
  await bad("house number needed", { address: { ...home, houseNo: " " } }, /house/i);
  await bad("map pin needed", { address: { ...home, lat: null } }, /map/);
  await bad("pin outside Raipur refused", { address: { ...home, lat: 20.1 } }, /only in Raipur/);
  await bad("a future birthday refused", { dob: "2999-01-01" }, /date of birth/);
  await bad("30 February refused", { anniversary: "2020-02-30" }, /anniversary/);
  await bad("unknown referral code refused", { referralCode: "GAIAZZZZZ" }, /referral code/);
  ok("no account from refused forms", !(await one(`select 1 from shop_customer where phone = $1`, [A])));
  const a = await signUp(A, { firstName: " Asha ", lastName: "Rao", dob: "1990-05-04", address: home });
  ok("account made with the full form", a.s === 200 && a.b.customer.name === "Asha Rao" && a.b.customer.address === "12, Shankar Nagar, near City Mall, Raipur, Chhattisgarh" && a.b.customer.dob === "1990-05-04" && a.b.customer.anniversary === null, a);
  const tA = a.b.token as string;
  const O = phone(); await otpFor(O);
  const old = await j(await login.POST(req("/login", "POST", { phone: O, pin: "12345", mode: "signup", otp: "123456", name: "Old App" })));
  ok("older app still signs up with a name", old.s === 200 && old.b.customer.name === "Old App", old);

  console.log("\n-- addresses");
  const list = async (t: string) => (await j(await addresses.GET(req("/a", "GET", undefined, t)))).b.addresses as Json[];
  ok("the sign-up address is the main one", (await list(tA)).length === 1 && (await list(tA))[0].isDefault, await list(tA));
  const work = await j(await addresses.POST(req("/a", "POST", { ...home, label: "Work", houseNo: "Office 4", street: "Pandri" }, tA)));
  ok("second address saved, main one unchanged", work.s === 201 && work.b.addresses.length === 2 && work.b.addresses[0].label === "Home", work);
  ok("outside pincode refused", (await addresses.POST(req("/a", "POST", { ...home, pincode: "400001" }, tA))).status === 400);
  ok("the main address cannot be removed", (await address1.DELETE(req("/a", "DELETE", undefined, tA), { params: Promise.resolve({ id: String(work.b.addresses[0].id) }) })).status === 409);
  ok("another customer cannot touch it", (await address1.PUT(req("/a", "PUT", home, old.b.token), { params: Promise.resolve({ id: String(work.b.address.id) }) })).status === 404);
  await me.PATCH(req("/me", "PATCH", { address: "Old style address, Tatibandh", pincode: "492099", lat: 21.26, lng: 81.5 }, tA));
  const after = await list(tA);
  ok("an address saved by an older app becomes the main one, others kept", after.length === 3 && after[0].address === "Old style address, Tatibandh", after);

  console.log("\n-- money into the wallet");
  ok("bad amounts refused", (await Promise.all([0, 5, 10.5, 99999, "x"].map(async (x) => (await topup.POST(req("/t", "POST", { amount: x }, tA))).status))).every((s) => s === 400));
  const t1 = (await j(await topup.POST(req("/t", "POST", { amount: 500 }, tA)))).b;
  const check = async (x: string, t = tA) => j(await topupCheck.POST(req("/t", "POST", {}, t), { params: Promise.resolve({ txnid: x }) }));
  ok("not paid yet: nothing added", (await check(t1.txnid)).b.added === false && (await bal(A)) === 0);
  const post = async (r: Json) => (await hook.POST(new NextRequest("http://x/h", { method: "POST", body: JSON.stringify(r), headers: { "content-type": "application/json" } }))).status;
  ok("forged reply refused", (await post({ ...reply(t1.txnid, "500.00"), hash: "0".repeat(128) })) === 400 && (await bal(A)) === 0);
  await post(reply(t1.txnid, "500.00"));
  await Promise.all([post(reply(t1.txnid, "500.00")), post(reply(t1.txnid, "500.00")), post(reply(t1.txnid, "500.00", "failure"))]);
  ok("paid once, however often it is heard", (await bal(A)) === 500);
  const t2 = (await j(await topup.POST(req("/t", "POST", { amount: 100 }, tA)))).b;
  await post(reply(t2.txnid, "1.00"));
  ok("a smaller amount than asked is not credited", (await bal(A)) === 500);
  const t3 = (await j(await topup.POST(req("/t", "POST", { amount: 200 }, tA)))).b;
  ok("another customer cannot check it", (await check(t3.txnid, old.b.token)).s === 404);
  gateway.set(t3.txnid, reply(t3.txnid, "200.0"));
  const w = await j(await wallet.GET(req("/wallet?check=1", "GET", undefined, tA)));
  ok("app closed early: opening the wallet finds the payment", w.b.balance === 700 && w.b.entries[0].label === "Money added", w);

  console.log("\n-- one-time order paid from the wallet, to another address");
  const p = (await listProducts()).find((x) => x.price > 0)!;
  const line = { name: "Asha Rao", phone: A, address: "12, Shankar Nagar", lines: [{ sku: p.sku, qty: 1 }], paymentMethod: "wallet", notes: "Ring the bell twice", addressId: work.b.address.id };
  const o = await j(await orders.POST(req("/o", "POST", line, tA)));
  ok("order goes to the chosen address with the instructions", o.s === 201 && /Office 4/.test(o.b.address) && o.b.notes === "Ring the bell twice", o);
  ok("the wallet went down by the order", (await bal(A)) === Math.round((700 - o.b.total) * 100) / 100, o.b.total);
  ok("the main address is unchanged", (await list(tA))[0].address === "Old style address, Tatibandh");
  ok("someone else's address refused", (await orders.POST(req("/o", "POST", line, old.b.token))).status === 409);
  const oid = (await one<{ id: number }>(`select id from shop_order where access_key = $1`, [o.b.accessKey]))!.id;
  await setOrderStatus(oid, "cancelled"); await setOrderStatus(oid, "cancelled");
  ok("cancelled: money back once", (await bal(A)) === 700);

  console.log("\n-- refer and earn");
  await saveReferralSetting({ enabled: false, referrerAmount: 50, friendAmount: 30, minOrder: 0 }, "selftest");
  const code = (await j(await referral.GET(req("/referral", "GET", undefined, tA)))).b.code as string;
  ok("a code is made", /^GAIA[A-Z2-9]{5}$/.test(code), code);
  ok("switched off: the code does not work", (await referral.GET(req(`/referral?code=${code}`))).status === 404);
  await saveReferralSetting({ enabled: true, referrerAmount: 50, friendAmount: 30, minOrder: 0 }, "selftest");
  const who = await j(await referral.GET(req(`/referral?code=${code.toLowerCase()}`)));
  ok("switched on: first name only", who.b.name === "Asha" && who.b.friendAmount === 30, who);
  const F = phone();
  const f = await signUp(F, { firstName: "Ravi", lastName: "Sahu", address: home, referralCode: code });
  ok("friend joined, nothing paid yet", f.s === 200 && (await bal(F)) === 0 && (await bal(A)) === 700, f);
  const fo = await j(await orders.POST(req("/o", "POST", { ...line, phone: F, addressId: undefined, pincode: "492007", lat: 21.25, lng: 81.63, paymentMethod: "cod" }, f.b.token)));
  const fid = (await one<{ id: number }>(`select id from shop_order where access_key = $1`, [fo.b.accessKey]))!.id;
  await saveReferralSetting({ enabled: true, referrerAmount: 999, friendAmount: 999, minOrder: 0 }, "selftest");
  await Promise.all([setOrderStatus(fid, "delivered"), setOrderStatus(fid, "delivered")]);
  await setOrderStatus(fid, "confirmed"); await setOrderStatus(fid, "delivered");
  ok("first delivery pays both once, as promised on joining", (await bal(F)) === 30 && (await bal(A)) === 750);
  const v = (await j(await referral.GET(req("/referral", "GET", undefined, tA)))).b;
  ok("the screen shows it", v.earned === 50 && v.friends.length === 1 && v.friends[0].name === "Ravi", v);
  const I = phone();
  await query(`insert into shop_customer (name, phone, address, imported_at) values ('Old Name', $1, 'Old house, Raipur', now())`, [I]);
  const i = await signUp(I, { firstName: "Imran", lastName: "Khan", address: home, referralCode: code });
  ok("an existing customer gets the account but is not a new friend", i.s === 200 && /Shankar Nagar/.test(i.b.customer.address)
    && !(await one(`select 1 from shop_referral r join shop_customer c on c.id = r.friend_id where c.phone = $1`, [I])), i);
  await saveReferralSetting({ enabled: false, referrerAmount: 50, friendAmount: 50, minOrder: 0 }, "selftest");

  console.log("\n-- subscription paid from the wallet");
  const W = phone();
  const wsu = await signUp(W, { firstName: "Meena", lastName: "Joshi", address: home });
  const tW = wsu.b.token as string;
  const wid = (await one<{ id: number }>(`select id from shop_customer where phone = $1`, [W]))!.id;
  const tomorrow = addDays(todayIST(), 1);
  const plan = { sku: p.sku, qty: 1, frequency: "daily", startDate: tomorrow, payBy: "wallet" };
  const empty = await j(await subsApi.POST(req("/s", "POST", plan, tW)));
  ok("empty wallet: asks for a recharge, saves nothing", empty.s === 409 && empty.b.needed > 0
    && !(await one(`select 1 from shop_subscription where customer_id = $1`, [wid])), empty);
  const office = await depositToWallet(wid, 250, "cash", "R-101", "Selftest");
  ok("office cash recharge", office.ok && (await bal(W)) === 250, office);
  ok("a bad mode is refused", !(await depositToWallet(wid, 10, "gold", "", "Selftest")).ok);
  const ws = await j(await subsApi.POST(req("/s", "POST", plan, tW)));
  ok("subscribed from the wallet, no UPI page", ws.s === 201 && !ws.b.url && ws.b.payBy === "wallet" && ws.b.wallet.deliveriesLeft > 0, ws);
  const plan1 = await walletPlan(wid);
  const each = Math.round((250 / Math.max(plan1.deliveriesLeft, 1)) * 100) / 100;
  ok("shows how long it lasts and when to recharge", plan1.paidTill !== null && plan1.runsOutOn !== null && plan1.runsOutOn > plan1.paidTill!, { plan1, each });
  const wv = (await j(await wallet.GET(req("/wallet", "GET", undefined, tW)))).b;
  ok("the wallet screen gets the same", wv.subscription.payBy === "wallet" && wv.subscription.wallet.runsOutOn === plan1.runsOutOn
    && wv.entries.some((e: Json) => e.label === "Recharge (cash)" && e.note === "R-101"), wv.subscription);
  await generateOrders(tomorrow); await generateOrders(tomorrow);
  const wo = await one<{ id: number; total: number; payment_method: string }>(
    `select id, total::float8 as total, payment_method from shop_order where customer_id = $1 and subscription_day = $2`, [wid, tomorrow]);
  ok("tomorrow's order made once, paid from the wallet", wo?.payment_method === "wallet" && (await bal(W)) === Math.round((250 - wo.total) * 100) / 100, wo);
  await updateSubscription(wid, ws.b.id, { status: "paused" });
  ok("paused before it left: the money comes back", (await bal(W)) === 250);
  await updateSubscription(wid, ws.b.id, { status: "active" });
  ok("resumed: taken again", (await bal(W)) === Math.round((250 - wo!.total) * 100) / 100);
  await setOrderStatus(wo!.id, "cancelled"); await setOrderStatus(wo!.id, "cancelled");
  ok("order cancelled: everything back, once", (await bal(W)) === 250);
  const d2 = addDays(todayIST(), 2);
  await query(`update shop_customer set wallet_balance = 0 where id = $1`, [wid]);
  await query(`insert into shop_wallet_txn (customer_id, amount, balance_after, kind, note) values ($1, -250, 0, 'adjust', 'selftest empty')`, [wid]);
  await generateOrders(d2);
  ok("not enough in the wallet: no order, nothing taken", !(await one(`select 1 from shop_order where customer_id = $1 and subscription_day = $2`, [wid, d2])) && (await bal(W)) === 0);

  console.log("\n-- recharge reminders");
  ok("steps 7, 3, 1 and on the day", stepFor(9) === null && stepFor(7) === 7 && stepFor(5) === 7 && stepFor(3) === 3 && stepFor(2) === 3 && stepFor(1) === 1 && stepFor(0) === 0);
  const noon = new Date(`${todayIST()}T06:30:00Z`); // 12 noon in India
  await runReminders(noon);
  const sent = await query<{ step: number }>(`select step from shop_wallet_reminder where customer_id = $1 and kind = 'wallet'`, [wid]);
  const due = await walletPlan(wid);
  const daysTo = Math.round((Date.parse(due.runsOutOn!) - Date.parse(todayIST())) / 86_400_000);
  ok("one reminder, the latest step due (no burst of the older ones)", sent.length === 1 && sent[0].step === stepFor(daysTo), { sent, daysTo });
  await runReminders(noon);
  ok("not sent twice", (await query(`select 1 from shop_wallet_reminder where customer_id = $1`, [wid])).length === 1);
  await query(`delete from shop_wallet_reminder where customer_id = $1`, [wid]);
  await runReminders(new Date(`${todayIST()}T17:00:00Z`)); // 10:30 PM in India
  ok("nothing at night", !(await one(`select 1 from shop_wallet_reminder where customer_id = $1`, [wid])));

  console.log("\n-- back to autopay and again to the wallet");
  const back = await j(await payBy.POST(req("/p", "POST", { payBy: "autopay" }, tW)));
  const nowPay = (await one<{ s: string }>(`select sub_pay as s from shop_customer where id = $1`, [wid]))!.s;
  ok("autopay could not be opened: it stays on the wallet", back.s === 200 ? nowPay === "autopay" : nowPay === "wallet", { back, nowPay });
  await query(`update shop_customer set sub_pay = 'autopay' where id = $1`, [wid]);
  const again = await j(await payBy.POST(req("/p", "POST", { payBy: "wallet" }, tW)));
  ok("switch to the wallet when no autopay days are left", again.s === 200 && again.b.payBy === "wallet", again);

  console.log("\n-- subscription summary");
  const cid = (await one<{ id: number }>(`select id from shop_customer where phone = $1`, [A]))!.id;
  await query(`insert into shop_subscription (customer_id, sku_code, qty, frequency, start_date, name, phone, address) values ($1, $2, 1, 'daily', $3, 'A', $4, 'X')`, [cid, p.sku, todayIST(), A]);
  await query(`insert into shop_charge (customer_id, kind, days, amount, status) values ($1, 'pack', 30, 1800, 'paid')`, [cid]);
  await query(`insert into shop_order (name, phone, address, subtotal, delivery_fee, total, status, customer_id, subscription_day, payment_method, payment_status) values ('A', $2, 'X', 60, 0, 60, 'delivered', $1, $3, 'prepaid', 'paid')`, [cid, A, addDays(todayIST(), -1)]);
  await setVacation(cid, addDays(todayIST(), 3), addDays(todayIST(), 5), true);
  await setSubscriptionDelivery(cid, { to: { address: "New place, Raipur", pincode: "492001", lat: 21.2, lng: 81.6 }, notes: "Leave at the gate" });
  const cal = await customerCalendar(cid, todayIST(), 10);
  ok("amount left, deliveries left, vacation, address, instructions", cal.pack?.balance === 1740 && cal.pack.daysLeft === 29 && cal.vacationDays.length === 3 && cal.deliverTo?.address === "New place, Raipur" && cal.deliverTo.notes === "Leave at the gate", { pack: cal.pack, v: cal.vacationDays, d: cal.deliverTo });

  console.log(failed ? `\n${failed} FAILED` : "\nall passed");
  process.exit(failed ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
