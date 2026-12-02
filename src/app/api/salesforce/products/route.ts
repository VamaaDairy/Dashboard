import type { NextRequest } from "next/server";
import { fail, jsonWithEtag } from "@/lib/shop/api";
import { catalogFor } from "@/lib/distributor";
import { sfFromRequest } from "@/lib/salesforce";
import { categoryIcons } from "@/lib/products/app-products";

export const dynamic = "force-dynamic";

/** The catalogue at a distributor's dealer price. ?firm=<uid> */
export async function GET(req: NextRequest) {
  const login = await sfFromRequest(req);
  if (!login) return fail(401, "Please sign in again.");
  const products = await catalogFor(login, req.nextUrl.searchParams.get("firm") ?? undefined);
  if (!products) return fail(400, "Choose the party first.");
  // each category with its icon from Product Master, as the Distributors app gets them (the app otherwise shows a
  // product photo in the category rail); the retail icons fill any the distributor list has none for
  const [dist, retail] = await Promise.all([categoryIcons("distributor"), categoryIcons("retail")]);
  const categories = [...new Set(products.map((p) => p.category))].map((name) => ({ name, image: dist.get(name) ?? retail.get(name) ?? null }));
  return jsonWithEtag(req, { products, categories }, 0, "private");
}
