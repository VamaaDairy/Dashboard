import "server-only";
import { one, pool, query } from "@/lib/db";
import { getGraphToken } from "@/lib/outstandings/graph";
import { placePo, readPoExcel, type PoResult } from "./po";

/**
 * The Instamart PO trigger: every 10 minutes (src/instrumentation.ts) the mailbox the POs come to is read through
 * Microsoft Graph (the Dashboard's own Azure app, application permission Mail.Read), and each new PO mail from
 * noreply@insta-sellers.com is placed as orders (src/lib/instamart/po.ts). Each mail is read once (instamart_mail).
 *
 *   INSTAMART_PO=on                  turns it on
 *   INSTAMART_PO_MAILBOX=...         the mailbox to read (default GRAPH_SENDER_EMAIL, accounts@, which the POs go to)
 *   INSTAMART_PO_SINCE=2026-12-09    the first run reads mail from this day on (default: the last 2 days)
 */
const SENDER = "noreply@insta-sellers.com";
const LOCK = 7_310_153;

interface GraphMessage { id: string; subject: string | null; receivedDateTime: string; from?: { emailAddress?: { address?: string } } }
interface GraphAttachment { "@odata.type": string; name: string; contentBytes?: string }

async function graph<T>(path: string): Promise<T> {
  const res = await fetch(`https://graph.microsoft.com/v1.0${path}`, { headers: { Authorization: `Bearer ${await getGraphToken()}` } });
  const body = await res.json().catch(() => null);
  if (!res.ok) throw new Error(`Graph ${res.status}: ${body?.error?.message ?? body?.error?.code ?? "error"}`);
  return body as T;
}

export const isPoMail = (m: Pick<GraphMessage, "subject" | "from">) =>
  (m.from?.emailAddress?.address ?? "").toLowerCase() === SENDER && /^\s*DSD PO\b/i.test(m.subject ?? "");

export interface PoRun { ran: boolean; mails: number; results: PoResult[]; error?: string }

export async function runInstamartPo(): Promise<PoRun> {
  const mailbox = process.env.INSTAMART_PO_MAILBOX || process.env.GRAPH_SENDER_EMAIL;
  if (!mailbox) return { ran: false, mails: 0, results: [], error: "No mailbox: set INSTAMART_PO_MAILBOX." };
  const client = await pool.connect();
  try {
    if (!(await client.query<{ ok: boolean }>(`select pg_try_advisory_lock($1) as ok`, [LOCK])).rows[0]?.ok) return { ran: false, mails: 0, results: [] };
    try {
      const last = await one<{ at: string | null }>(`select max(received_at)::text as at from instamart_mail`);
      const since = last?.at
        ? new Date(new Date(last.at).getTime() - 60 * 60_000) // an hour back, for mail that arrives late
        : process.env.INSTAMART_PO_SINCE ? new Date(`${process.env.INSTAMART_PO_SINCE}T00:00:00+05:30`) : new Date(Date.now() - 2 * 86_400_000);
      const box = encodeURIComponent(mailbox);
      // only Instamart's mail, asked of Graph itself (the mailbox gets many others), every page of it
      const filter = `receivedDateTime ge ${since.toISOString()} and from/emailAddress/address eq '${SENDER}'`;
      const mails: GraphMessage[] = [];
      let next: string | null = `/users/${box}/messages?$filter=${encodeURIComponent(filter)}&$orderby=receivedDateTime asc&$top=50&$select=id,subject,receivedDateTime,from`;
      while (next) {
        const page: { value: GraphMessage[]; "@odata.nextLink"?: string } = await graph(next);
        mails.push(...page.value);
        next = page["@odata.nextLink"]?.replace("https://graph.microsoft.com/v1.0", "") ?? null;
      }
      const out: PoRun = { ran: true, mails: 0, results: [] };
      for (const m of mails.filter(isPoMail)) {
        if (await one(`select 1 from instamart_mail where message_id = $1`, [m.id])) continue;
        const files = await graph<{ value: GraphAttachment[] }>(`/users/${box}/messages/${encodeURIComponent(m.id)}/attachments`);
        const xlsx = files.value.filter((a) => a["@odata.type"] === "#microsoft.graph.fileAttachment" && /\.xlsx$/i.test(a.name) && a.contentBytes);
        let pos = 0;
        for (const a of xlsx) {
          for (const po of await readPoExcel(Buffer.from(a.contentBytes!, "base64"))) {
            pos++;
            out.results.push(await placePo(po, m.id));
          }
        }
        await query(`insert into instamart_mail (message_id, subject, received_at, pos, note) values ($1, $2, $3, $4, $5) on conflict do nothing`,
          [m.id, m.subject, m.receivedDateTime, pos, xlsx.length ? null : "No Excel attached"]);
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
