import type { NextRequest } from "next/server";
import { fail, jsonWithEtag } from "@/lib/shop/api";
import { sfFromRequest } from "@/lib/salesforce";
import { liveBanners } from "@/lib/shop/banners";

export const dynamic = "force-dynamic";

/** The Salesforce app's home carousel: the banners made for sales officers (Distributor & Retail -> Banners). */
export async function GET(req: NextRequest) {
  const login = await sfFromRequest(req);
  if (!login) return fail(401, "Please sign in again.");
  return jsonWithEtag(req, { banners: await liveBanners(["salesforce"]) }, 0, "private");
}
