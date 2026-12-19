import { NextResponse, type NextRequest } from "next/server";
import { fail, readJson } from "@/lib/shop/api";
import { customerFromRequest } from "@/lib/shop/customer";
import { addAddress, listAddresses, outsideArea, parseAddress } from "@/lib/shop/addresses";

export const dynamic = "force-dynamic";

/** The signed-in customer's saved addresses, the main one first. */
export async function GET(req: NextRequest) {
  const me = await customerFromRequest(req);
  if (!me) return fail(401, "Please sign in again.");
  return NextResponse.json({ addresses: await listAddresses(me.id) });
}

/** Saves a new address. Body: { label?, houseNo, street, landmark?, pincode, lat, lng, makeDefault? }. */
export async function POST(req: NextRequest) {
  const me = await customerFromRequest(req);
  if (!me) return fail(401, "Please sign in again.");
  const b = (await readJson(req, 3000)) as Record<string, unknown> | null;
  const p = parseAddress(b);
  if (!p.ok) return fail(400, p.error, p.fields);
  const outside = await outsideArea(p.input);
  if (outside) return fail(409, outside);
  const r = await addAddress(me.id, p.input, b?.makeDefault === true);
  if (!r.ok) return fail(r.status, r.error);
  return NextResponse.json({ address: r.address, addresses: await listAddresses(me.id) }, { status: 201 });
}
