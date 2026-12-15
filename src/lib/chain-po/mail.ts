import "server-only";
import { one, pool, query } from "@/lib/db";
import { getGraphToken } from "@/lib/outstandings/graph";
import { readChainPo } from "./pdf";
import { placeChainPo, type ChainPoResult } from "./po";

/**
 * The DMart / Reliance PO trigger: every 10 minutes (src/instrumentation.ts) the mailbox their POs come to (mfs@) is
 * read through Microsoft Graph (the Dashboard's own Azure app, Mail.Read), and the PDF attached to each new mail from a
 * DMart store (purchase.<store>@dmartindia.com) or from Reliance's replenishment desk (rrho.replenishment@ril.com) is
 * placed as an order (src/lib/chain-po/po.ts). Each mail is read once (chain_po_mail); a PDF that is not a PO (a
 * complaint's photo, a credit note) is passed over.
 *
 *   CHAIN_PO=on                    turns it on
 *   CHAIN_PO_MAILBOX=...           the mailbox to read (default mfs@vamaadairy.com)
 *   CHAIN_PO_SINCE=2026-12-10      the first run reads mail from this day on (default: the last 2 days)
 */
const LOCK = 7_310_156;
const RELIANCE = "rrho.replenishment@ril.com";

interface GraphMessage { id: string; subject: string | null; receivedDateTime: string; hasAttachments?: boolean; from?: { emailAddress?: { address?: string } } }
interface GraphAttachment { "@odata.type": string; name: string; contentBytes?: string }

/**
 * mfs@ (the DMart / Reliance mailbox) is read by its own Azure app: the shared
 * accounts@ app has no access to it. Set GRAPH_MFS_CLIENT_ID / GRAPH_MFS_CLIENT_SECRET
 * to that app; if unset, this falls back to the shared GRAPH_* app.
 */
const mfsGraphCreds = { clientId: process.env.GRAPH_MFS_CLIENT_ID, clientSecret: process.env.GRAPH_MFS_CLIENT_SECRET };

async function graph<T>(path: string): Promise<T> {
  const res = await fetch(`https://graph.microsoft.com/v1.0${path}`, { headers: { Authorization: `Bearer ${await getGraphToken(mfsGraphCreds)}` } });
  const body = await res.json().catch(() => null);
  if (!res.ok) throw new Error(`Graph ${res.status}: ${body?.error?.message ?? body?.error?.code ?? "error"}`);
  return body as T;
}

const senderOf = (m: Pick<GraphMessage, "from">) => (m.from?.emailAddress?.address ?? "").toLowerCase();
/** A mail a PO can come in: from a DMart store's purchase desk, or from Reliance's replenishment desk. */
export const isChainPoMail = (m: Pick<GraphMessage, "from">) => /^purchase\.\d{3,5}@dmartindia\.com$/.test(senderOf(m)) || senderOf(m) === RELIANCE;

export interface ChainPoRun { ran: boolean; mails: number; results: ChainPoResult[]; error?: string }

export async function runChainPo(): Promise<ChainPoRun> {
  const mailbox = process.env.CHAIN_PO_MAILBOX || "mfs@vamaadairy.com";
  const client = await pool.connect();
  try {
    if (!(await client.query<{ ok: boolean }>(`select pg_try_advisory_lock($1) as ok`, [LOCK])).rows[0]?.ok) return { ran: false, mails: 0, results: [] };
    try {
      const last = await one<{ at: string | null }>(`select max(received_at)::text as at from chain_po_mail where mailbox = $1`, [mailbox]);
      const since = last?.at
        ? new Date(new Date(last.at).getTime() - 60 * 60_000) // an hour back, for mail that arrives late
        : process.env.CHAIN_PO_SINCE ? new Date(`${process.env.CHAIN_PO_SINCE}T00:00:00+05:30`) : new Date(Date.now() - 2 * 86_400_000);
      const box = encodeURIComponent(mailbox);
      // mail with attachments only (Graph cannot filter on a sender's domain): the senders are picked here
      const filter = `receivedDateTime ge ${since.toISOString()} and hasAttachments eq true`;
      const mails: GraphMessage[] = [];
      let next: string | null = `/users/${box}/messages?$filter=${encodeURIComponent(filter)}&$orderby=receivedDateTime asc&$top=50&$select=id,subject,receivedDateTime,from,hasAttachments`;
      while (next) {
        const page: { value: GraphMessage[]; "@odata.nextLink"?: string } = await graph(next);
        mails.push(...page.value);
        next = page["@odata.nextLink"]?.replace("https://graph.microsoft.com/v1.0", "") ?? null;
      }
      const out: ChainPoRun = { ran: true, mails: 0, results: [] };
      for (const m of mails.filter(isChainPoMail)) {
        if (await one(`select 1 from chain_po_mail where message_id = $1`, [m.id])) continue;
        const files = await graph<{ value: GraphAttachment[] }>(`/users/${box}/messages/${encodeURIComponent(m.id)}/attachments`);
        const pdfs = files.value.filter((a) => a["@odata.type"] === "#microsoft.graph.fileAttachment" && /\.pdf$/i.test(a.name) && a.contentBytes);
        let pos = 0;
        for (const a of pdfs) {
          const po = await readChainPo(new Uint8Array(Buffer.from(a.contentBytes!, "base64")), senderOf(m)).catch(() => null);
          if (!po) continue;
          pos++;
          out.results.push(await placeChainPo(po, m.id));
        }
        await query(`insert into chain_po_mail (message_id, mailbox, sender, subject, received_at, pos, note) values ($1, $2, $3, $4, $5, $6, $7) on conflict do nothing`,
          [m.id, mailbox, senderOf(m), m.subject, m.receivedDateTime, pos, pos ? null : pdfs.length ? "No PO in its PDF" : "No PDF attached"]);
        out.mails++;
      }
      return out;
    } finally {
      await client.query(`select pg_advisory_unlock($1)`, [LOCK]);
    }
  } finally {
    client.release();
  }
}
