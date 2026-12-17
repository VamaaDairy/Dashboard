import { NextResponse, type NextRequest } from "next/server";
import { fail, readJson } from "@/lib/shop/api";
import { customerFromRequest } from "@/lib/shop/customer";
import { listAddresses, outsideArea, parseAddress, removeAddress, updateAddress } from "@/lib/shop/addresses";

export const dynamic = "force-dynamic";

/** Changes a saved address (same body as adding one). */
export async function PUT(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const me = await customerFromRequest(req);
  if (!me) return fail(401, "Please sign in again.");
  const b = (await readJson(req, 3000)) as Record<string, unknown> | null;
  const p = parseAddress(b);
  if (!p.ok) return fail(400, p.error, p.fields);
  const outside = await outsideArea(p.input);
  if (outside) return fail(409, outside);
  const r = await updateAddress(me.id, Number((await ctx.params).id) || 0, p.input, b?.makeDefault === true);
  if (!r.ok) return fail(r.status, r.error);
  return NextResponse.json({ address: r.address, addresses: await listAddresses(me.id) });
}

export async function DELETE(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const me = await customerFromRequest(req);
  if (!me) return fail(401, "Please sign in again.");
  const r = await removeAddress(me.id, Number((await ctx.params).id) || 0);
  if (!r.ok) return fail(r.status, r.error);
  return NextResponse.json({ addresses: await listAddresses(me.id) });
}
