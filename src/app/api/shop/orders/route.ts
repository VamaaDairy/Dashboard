import { NextResponse, type NextRequest } from "next/server";
import { fail, orderJson, readJson, tooMany } from "@/lib/shop/api";
import { customerFromRequest } from "@/lib/shop/customer";
import { getOrderByKey, placeOrder } from "@/lib/shop/orders";
import { addressOf } from "@/lib/shop/addresses";
import { parseOrderBody } from "@/lib/shop/validate";
import { easebuzzReady } from "@/lib/payments/easebuzz";
import { deliveryArea } from "@/lib/shop/area";

export const dynamic = "force-dynamic";

/**
 * The app places an order - only for a signed-in customer (Authorization: Bearer <token>). Body:
 *   { name, phone, address, pincode?, notes?, addressId?, lines: [{ sku, qty }] }
 * Prices are always taken from the database, never from the app.
 * Returns 201 with the order (including `accessKey`, which the app keeps to look the order up again).
 */
export async function POST(req: NextRequest) {
  if (tooMany(req, "order", 10)) return fail(429, "Too many requests. Please wait a minute.");
  const customer = await customerFromRequest(req);
  if (!customer) return fail(401, "Please sign in or create an account to place your order.");
  const body = await readJson(req);
  if (body === null) return fail(400, "Send a JSON body of at most 20 KB.");

  const parsed = parseOrderBody(body);
  if (!parsed.ok) return fail(400, parsed.error, parsed.fields);

  // an address from the customer's book: the order goes exactly there, and their main address is left alone
  const addressId = Number((body as { addressId?: unknown }).addressId) || null;
  if (addressId) {
    const a = await addressOf(customer.id, addressId);
    if (!a) return fail(409, "That address no longer exists. Please choose another.");
    Object.assign(parsed.input, { address: a.address, pincode: a.pincode, lat: a.lat, lng: a.lng, addressId: a.id });
  }

  // orders are taken only in Raipur and a few km around it (anyone can browse)
  const area = await deliveryArea(parsed.input);
  if (!area.ok) return fail(409, area.message);

  if (parsed.input.paymentMethod === "online" && !easebuzzReady()) return fail(409, "Online payment is not available right now. Please choose cash on delivery.");
  const r = await placeOrder({ ...parsed.input, customerId: customer.id });
  if (!r.ok) return fail(409, r.error);

  const order = await getOrderByKey(r.accessKey);
  return NextResponse.json(orderJson(order!), { status: 201 });
}
