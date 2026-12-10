import "server-only";

/**
 * DMart (Avenue Supermarts) and Reliance Retail purchase orders come as PDFs. These read one into its PO: the text is
 * laid out again line by line (pdf.js gives each word with its place on the page), then read with the shapes those
 * two PDFs always have.
 */

export type Chain = "dmart" | "reliance";
export interface ChainPoLine { ean: string; desc: string; /** pieces */ qty: number; /** base cost a piece, before tax */ rate: number; mrp: number }
export interface ChainPo {
  chain: Chain;
  poNumber: string;
  /** DMart: the store's number (4907 = Devpuri); Reliance: the site code (SA5J) */
  store: string;
  storeName: string;
  poDate: string | null;
  deliveryDate: string | null;
  /** Reliance's change order: the PO's quantities revised (its amendment number) */
  revision: number;
  /** a draft (Reliance's FTPO alignment): not ordered */
  draft: boolean;
  lines: ChainPoLine[];
}

/** The PDF's text, one string per line on the page (words in order, a wide gap kept as two spaces). */
export async function pdfLines(data: Uint8Array): Promise<string[]> {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const doc = await pdfjs.getDocument({ data, useSystemFonts: false, disableFontFace: true, verbosity: 0 }).promise;
  const out: string[] = [];
  for (let n = 1; n <= doc.numPages; n++) {
    const page = await doc.getPage(n);
    const items = (await page.getTextContent()).items as Array<{ str: string; transform: number[]; width: number }>;
    const rows: Array<{ y: number; words: Array<{ x: number; w: number; s: string }> }> = [];
    for (const it of items) {
      if (!it.str?.trim()) continue;
      const x = it.transform[4], y = it.transform[5];
      let row = rows.find((r) => Math.abs(r.y - y) < 2.5);
      if (!row) { row = { y, words: [] }; rows.push(row); }
      row.words.push({ x, w: it.width, s: it.str.trim() });
    }
    rows.sort((a, b) => b.y - a.y);
    for (const r of rows) {
      r.words.sort((a, b) => a.x - b.x);
      let line = "", end = -Infinity;
      for (const w of r.words) {
        line += line ? (w.x - end > 12 ? "  " : " ") + w.s : w.s;
        end = w.x + w.w;
      }
      out.push(line);
    }
    page.cleanup();
  }
  await doc.destroy();
  return out;
}

const num = (s: string | undefined) => Number(String(s ?? "").replace(/,/g, "")) || 0;
/** "20.11.2026" -> "2026-11-20" */
const ddmmyyyy = (s: string | undefined) => {
  const m = /(\d{2})\.(\d{2})\.(\d{4})/.exec(s ?? "");
  return m ? `${m[3]}-${m[2]}-${m[1]}` : null;
};

/** A DMart PO: "PO # 4551217473", "PO Date 20.11.2026", "Delivery Dt 20.11.2026", the store's grn.4907@ mail, then one line per article. */
export function readDmart(lines: string[], sender = ""): ChainPo | null {
  const text = lines.join("\n");
  const poNumber = /PO\s*#\s*(\d{6,})/.exec(text)?.[1];
  if (!poNumber || !/Avenue Supermarts/i.test(text)) return null;
  // the store's number: its GRN mail in the PO, else the purchase.4907@ address the PO came from
  const store = /grn\.(\d{3,5})@dmartindia\.com/i.exec(text)?.[1] ?? /purchase\.(\d{3,5})@dmartindia\.com/i.exec(sender)?.[1] ?? "";
  // the line after "Ship To  Avenue Supermarts Ltd." names the store's place ("Devpuri, Raipur")
  const at = lines.findIndex((l) => /Ship To\s+Avenue Supermarts/i.test(l));
  const storeName = at >= 0 ? (lines[at + 1] ?? "").split(/\s{2,}/)[0].trim() : "";
  const po: ChainPo = {
    chain: "dmart", poNumber, store, storeName, revision: 0, draft: false,
    poDate: ddmmyyyy(/PO Date\s+(\d{2}\.\d{2}\.\d{4})/.exec(text)?.[1]),
    deliveryDate: ddmmyyyy(/Delivery Dt\s+(\d{2}\.\d{2}\.\d{4})/.exec(text)?.[1]),
    lines: [],
  };
  // 1  8906101510528 GAIA MALAI PANEER(500G)  EA  3  0  196.80  0.00  0.00  0.00  0.00  0.00  196.80  240.00  590.40
  const row = /^\s*\d{1,3}\s+(\d{13})\s+(.+?)\s+(EA|CAR|CS|PAC|BOX|C\d\d)\s+(\d+(?:\.\d+)?)\s+(\d+(?:\.\d+)?)\s+([\d,]+\.\d+)(?:\s+[\d,.]+){5}\s+([\d,]+\.\d+)\s+([\d,]+\.\d+)\s+[\d,]+\.\d+\s*$/;
  for (const l of lines) {
    const m = row.exec(l);
    if (!m) continue;
    po.lines.push({ ean: m[1], desc: m[2].replace(/\s*\[HSN.*$/i, "").trim(), qty: num(m[4]) + num(m[5]), rate: num(m[6]), mrp: num(m[8]) });
  }
  return po;
}

/**
 * A Reliance PO (or its change order): "PO NO.: 9202857513 Site : SA5J", "PO Date : 20.11.2026", "DELIVERY DATE :
 * 21.11.2026", then per article "1 493911954 8906101510627 GAIA COW MILK 470 ML PP 5.000 C01 744.00 698.40 ..." and,
 * for a case, a later line with its pieces and the piece MRP ("120.000 EA 31.00").
 */
export function readReliance(lines: string[]): ChainPo | null {
  const text = lines.join("\n");
  const head = /PO NO\.\s*:\s*(\d{6,})\s+Site\s*:\s*(\w+)/i.exec(text);
  if (!head || !/Reliance Retail/i.test(text)) return null;
  const change = /PURCHASE CHANGE ORDER/i.test(text);
  const po: ChainPo = {
    chain: "reliance", poNumber: head[1], store: head[2].toUpperCase(),
    storeName: (lines.find((l) => /^\s*(VF|For)\b.*(FDC|DC|SIS)/i.test(l)) ?? "").replace(/^\s*For\s+/i, "").split(/\s{2,}/)[0].trim(),
    poDate: ddmmyyyy(/PO Date\s*:\s*(\d{2}\.\d{2}\.\d{4})/i.exec(text)?.[1]),
    deliveryDate: ddmmyyyy(/DELIVERY DATE\s*:\s*(\d{2}\.\d{2}\.\d{4})/i.exec(text)?.[1]),
    revision: change ? num(/Amendment No\.?\s*(\d+)/i.exec(text)?.[1]) || 1 : 0,
    draft: /DRAFT PURCHASE ORDER/i.test(text),
    lines: [],
  };
  const item = /^\s*\d{1,3}\s+\d{6,}\s+(\d{13})\s+(.+?)\s+([\d,]+\.\d{3})\s+(\w+)\s+([\d,]+\.\d{2})\s+([\d,]+\.\d{2})\s/;
  const pieces = /^\s*([\d,]+\.\d{3})\s+EA\s+([\d,]+\.\d{2})/;
  let last: { line: ChainPoLine; uom: string; cases: number; caseCost: number } | null = null;
  for (const l of lines) {
    const m = item.exec(l);
    if (m) {
      const qty = num(m[3]), uom = m[4].toUpperCase();
      const line: ChainPoLine = { ean: m[1], desc: m[2].trim(), qty, rate: num(m[6]), mrp: num(m[5]) };
      po.lines.push(line);
      last = uom === "EA" ? null : { line, uom, cases: qty, caseCost: num(m[6]) };
      continue;
    }
    const p = last && pieces.exec(l);
    if (p && last) {
      // a case line: its pieces, the piece cost and MRP
      const pcs = num(p[1]);
      last.line.qty = pcs;
      last.line.mrp = num(p[2]);
      last.line.rate = pcs ? Math.round((last.caseCost * last.cases / pcs) * 100) / 100 : last.line.rate;
      last = null;
    }
  }
  return po;
}

/** A PO PDF of either chain, else null. */
export async function readChainPo(data: Uint8Array, sender = ""): Promise<ChainPo | null> {
  const lines = await pdfLines(data);
  return readDmart(lines, sender) ?? readReliance(lines);
}
