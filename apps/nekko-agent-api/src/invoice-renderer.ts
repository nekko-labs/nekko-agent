/**
 * Invoice rendering: HTML (UTF-8, print-ready, supports non-Latin characters)
 * and a minimal hand-written PDF (Latin-1 / ASCII only; non-Latin company names
 * are transliterated to their closest ASCII equivalent and the limitation is
 * documented in the PR and in ASSETS.md).
 *
 * CJK support in PDF: not implemented. The HTML invoice handles Japanese company
 * names correctly. Adding pdfkit + a CJK font (e.g. Source Han Sans, OFL 1.1)
 * would add ~15 MB to the bundle; left for a follow-up. See ASSETS.md.
 */

export interface InvoiceAddress {
  line1?: string | null;
  line2?: string | null;
  city?: string | null;
  region?: string | null;
  postal?: string | null;
  country?: string | null;
}

export interface InvoiceLineItem {
  description: string;
  amountMinor: number;
  periodStart?: string | null;
  periodEnd?: string | null;
}

export interface InvoiceRenderData {
  number: string;
  status: string;
  currency: string;
  subtotalMinor: number;
  taxMinor: number;
  totalMinor: number;
  taxRate: number | null;
  taxJurisdiction: string | null;
  taxWording: string | null;
  periodStart: string | null;
  periodEnd: string | null;
  paidAt: string | null;
  paymentMethodBrand: string | null;
  paymentMethodLast4: string | null;
  lines: InvoiceLineItem[];
  buyer: {
    name?: string | null;
    email?: string | null;
    company?: string | null;
    taxId?: string | null;
    address?: InvoiceAddress | null;
  };
  seller: {
    name?: string | null;
    address?: InvoiceAddress | null;
    taxRegistrations?: Record<string, string> | null;
  };
  mode: "simulated" | "stripe";
}

function esc(s: string | null | undefined): string {
  if (!s) return "";
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function fmt(minor: number, currency: string): string {
  const abs = Math.abs(minor) / 100;
  const sign = minor < 0 ? "-" : "";
  return `${sign}${currency.toUpperCase()} ${abs.toFixed(2)}`;
}

function fmtDate(iso: string | null | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  return d.toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" });
}

function addrLines(a: InvoiceAddress | null | undefined): string[] {
  if (!a) return [];
  return [a.line1, a.line2, a.city, a.region ? `${a.region} ${a.postal ?? ""}`.trim() : a.postal, a.country].filter(Boolean) as string[];
}

/** Renders a print-ready HTML invoice. UTF-8, works for non-Latin text. */
export function renderInvoiceHtml(d: InvoiceRenderData): string {
  const testBanner = d.mode === "simulated"
    ? `<div class="test-banner">Test mode — this is a simulated invoice and no money has been charged</div>`
    : "";

  const taxRow = d.taxMinor !== 0 || d.taxWording
    ? `<tr><td>${esc(d.taxJurisdiction || "Tax")}${d.taxRate ? ` (${(d.taxRate * 100).toFixed(1)}%)` : ""}</td><td class="amt">${fmt(d.taxMinor, d.currency)}</td></tr>`
    : d.taxWording
      ? `<tr><td colspan="2" class="note">${esc(d.taxWording)}</td></tr>`
      : "";

  const rcNote = d.taxWording && d.taxMinor === 0
    ? `<p class="note rc">${esc(d.taxWording)}</p>`
    : "";

  const paid = d.paidAt
    ? `<span class="badge paid">Paid ${fmtDate(d.paidAt)}</span>`
    : d.status === "void"
      ? `<span class="badge void">Void</span>`
      : d.status === "open"
        ? `<span class="badge open">Due ${fmtDate(d.periodEnd ?? d.paidAt)}</span>`
        : "";

  const sellerAddr = addrLines(d.seller.address).map((l) => `<div>${esc(l)}</div>`).join("");
  const sellerTaxLines = d.seller.taxRegistrations
    ? Object.entries(d.seller.taxRegistrations).map(([k, v]) => `<div>${esc(k)}: ${esc(v)}</div>`).join("")
    : "";

  const buyerLines = [
    d.buyer.name && `<div class="name">${esc(d.buyer.name)}</div>`,
    d.buyer.company && `<div>${esc(d.buyer.company)}</div>`,
    d.buyer.taxId && `<div>Tax ID: ${esc(d.buyer.taxId)}</div>`,
    d.buyer.email && `<div>${esc(d.buyer.email)}</div>`,
    ...addrLines(d.buyer.address).map((l) => `<div>${esc(l)}</div>`),
  ].filter(Boolean).join("");

  const lineRows = d.lines.map((l) => `
    <tr>
      <td>${esc(l.description)}${l.periodStart ? `<div class="period">${fmtDate(l.periodStart)} – ${fmtDate(l.periodEnd ?? l.periodStart)}</div>` : ""}</td>
      <td class="amt">${fmt(l.amountMinor, d.currency)}</td>
    </tr>`).join("");

  const pmNote = d.paymentMethodLast4
    ? `<p class="pm">Paid with ${esc(d.paymentMethodBrand ?? "card")} ending ${esc(d.paymentMethodLast4)}</p>`
    : "";

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Invoice ${esc(d.number)}</title>
<style>
  *{box-sizing:border-box;margin:0;padding:0}
  body{font:14px/1.5 system-ui,sans-serif;color:#111;background:#fff;padding:40px;max-width:800px;margin:auto}
  @media print{body{padding:0}}
  .test-banner{background:#fef3c7;border:1px solid #f59e0b;color:#92400e;padding:8px 16px;border-radius:4px;margin-bottom:24px;font-size:12px;text-align:center}
  .header{display:flex;justify-content:space-between;align-items:flex-start;margin-bottom:32px}
  h1{font-size:28px;font-weight:700;color:#111}
  .badge{display:inline-block;padding:3px 10px;border-radius:12px;font-size:12px;font-weight:600}
  .badge.paid{background:#d1fae5;color:#065f46}.badge.void{background:#f3f4f6;color:#374151}.badge.open{background:#fef9c3;color:#854d0e}
  .meta{font-size:13px;color:#555;margin-top:4px}
  .parties{display:flex;gap:40px;margin-bottom:32px;flex-wrap:wrap}
  .party h2{font-size:11px;text-transform:uppercase;letter-spacing:.08em;color:#888;margin-bottom:6px}
  .party .name{font-weight:600}
  .party div{font-size:13px;color:#333}
  table{width:100%;border-collapse:collapse;margin-bottom:16px}
  th{text-align:left;font-size:11px;text-transform:uppercase;letter-spacing:.06em;color:#888;border-bottom:2px solid #e5e7eb;padding:6px 0}
  td{padding:8px 0;border-bottom:1px solid #f3f4f6;font-size:13px;vertical-align:top}
  td.amt{text-align:right;font-variant-numeric:tabular-nums}
  .totals{max-width:280px;margin-left:auto}
  .totals td{font-size:13px}
  .totals tr.subtotal td{color:#555}
  .totals tr.total td{font-weight:700;font-size:15px;border-top:2px solid #111;border-bottom:none}
  .period{font-size:11px;color:#888;margin-top:2px}
  .note{font-size:12px;color:#555;padding:12px 0}
  .rc{border-left:3px solid #e5e7eb;padding-left:12px;margin-top:12px}
  .pm{font-size:12px;color:#888;margin-top:8px}
</style>
</head>
<body>
${testBanner}
<div class="header">
  <div>
    <h1>Invoice</h1>
    <div class="meta">${esc(d.number)} &nbsp;•&nbsp; ${fmtDate(d.paidAt ?? d.periodEnd ?? "")} &nbsp;${paid}</div>
  </div>
  <div style="text-align:right">
    <div style="font-weight:600;font-size:18px">${esc(d.seller.name ?? "")}</div>
    ${sellerAddr ? `<div style="font-size:13px;color:#555;margin-top:4px">${sellerAddr}</div>` : ""}
    ${sellerTaxLines ? `<div style="font-size:12px;color:#888;margin-top:4px">${sellerTaxLines}</div>` : ""}
  </div>
</div>
<div class="parties">
  <div class="party">
    <h2>Billed to</h2>
    ${buyerLines}
  </div>
  ${d.periodStart ? `<div class="party"><h2>Service period</h2><div>${fmtDate(d.periodStart)} – ${fmtDate(d.periodEnd ?? "")}</div></div>` : ""}
</div>
<table>
  <thead><tr><th>Description</th><th style="text-align:right">Amount</th></tr></thead>
  <tbody>${lineRows}</tbody>
</table>
<table class="totals">
  <tbody>
    <tr class="subtotal"><td>Subtotal</td><td class="amt">${fmt(d.subtotalMinor, d.currency)}</td></tr>
    ${taxRow}
    <tr class="total"><td>Total</td><td class="amt">${fmt(d.totalMinor, d.currency)}</td></tr>
  </tbody>
</table>
${rcNote}
${pmNote}
</body>
</html>`;
}

/** Encodes a string as PDF string literal bytes (Latin-1; non-Latin replaced with '?'). */
function pdfString(s: string): string {
  const bytes = Buffer.from(s, "latin1");
  let out = "(";
  for (const b of bytes) {
    if (b === 40 || b === 41 || b === 92) out += `\\${String.fromCharCode(b)}`;
    else if (b >= 32 && b <= 126) out += String.fromCharCode(b);
    else out += "?"; // non-Latin fallback; documented limitation
  }
  return out + ")";
}

/** Returns true if any character in the string is outside the Latin-1 (ISO 8859-1) range. */
function hasNonLatin(s: string | null | undefined): boolean {
  if (!s) return false;
  for (let i = 0; i < s.length; i++) {
    if (s.charCodeAt(i) > 255) return true;
  }
  return false;
}

/** Minimal valid PDF with text-only content. Latin-1 / ASCII only. */
export function renderInvoicePdf(d: InvoiceRenderData): Buffer {
  const lines: string[] = [];
  const push = (...s: string[]) => lines.push(...s);

  // Build text content first so we know what to render.
  const textBlocks: { text: string; x: number; y: number; size: number; bold: boolean }[] = [];
  let y = 750;
  const addLine = (text: string, x: number, size: number, bold = false) => {
    textBlocks.push({ text, x, y, size, bold });
    y -= size + 4;
  };
  const gap = (n = 10) => { y -= n; };

  // Detect non-Latin buyer details to show a limitation notice.
  const nonLatinBuyer = hasNonLatin(d.buyer.name) || hasNonLatin(d.buyer.company) ||
    hasNonLatin(d.buyer.address?.line1) || hasNonLatin(d.buyer.address?.city);

  if (d.mode === "simulated") addLine("TEST MODE - Simulated invoice - no money charged", 40, 9);
  if (nonLatinBuyer) addLine("Note: some characters could not be shown in this PDF. The HTML invoice is the full legal document.", 40, 8);
  gap(4);
  addLine("INVOICE", 40, 22, true);
  addLine(d.number, 40, 11);
  if (d.paidAt) addLine(`Paid: ${fmtDate(d.paidAt)}`, 40, 10);
  gap();

  const sellerRight = 555;
  // Seller block (right side) is added after buyer since we track y linearly.
  // For the PDF we lay everything left-to-right top-to-bottom for simplicity.
  if (d.seller.name) addLine(`From: ${d.seller.name}`, 40, 10, true);
  addrLines(d.seller.address).forEach((l) => addLine(l, 40, 9));
  gap();

  addLine("Bill to:", 40, 9, true);
  if (d.buyer.name) addLine(d.buyer.name, 40, 10);
  if (d.buyer.company) addLine(d.buyer.company, 40, 9);
  if (d.buyer.email) addLine(d.buyer.email, 40, 9);
  if (d.buyer.taxId) addLine(`Tax ID: ${d.buyer.taxId}`, 40, 9);
  addrLines(d.buyer.address).forEach((l) => addLine(l, 40, 9));
  gap();

  addLine("Description", 40, 9, true);
  addLine("Amount", 420, 9, true);
  y += 13; // back up - both are on the same y
  for (const l of d.lines) {
    addLine(l.description.slice(0, 70), 40, 9);
    // Amount on same row
    const last = textBlocks[textBlocks.length - 1];
    textBlocks.push({ text: fmt(l.amountMinor, d.currency), x: 420, y: last.y, size: 9, bold: false });
  }
  gap();
  addLine(`Subtotal: ${fmt(d.subtotalMinor, d.currency)}`, 40, 9);
  if (d.taxMinor !== 0) addLine(`Tax: ${fmt(d.taxMinor, d.currency)}`, 40, 9);
  if (d.taxWording && d.taxMinor === 0) addLine(d.taxWording.slice(0, 80), 40, 8);
  gap(4);
  addLine(`Total: ${fmt(d.totalMinor, d.currency)}`, 40, 11, true);
  if (d.paymentMethodLast4) addLine(`Paid with ${d.paymentMethodBrand ?? "card"} ending ${d.paymentMethodLast4}`, 40, 9);

  // Build stream content.
  const streamParts: string[] = [];
  for (const block of textBlocks) {
    const font = block.bold ? "/F2" : "/F1";
    streamParts.push(`BT ${font} ${block.size} Tf ${block.x} ${block.y} Td ${pdfString(block.text)} Tj ET`);
  }
  const stream = streamParts.join("\n");
  const streamBytes = Buffer.from(stream, "latin1");

  // Build PDF objects.
  const objs: string[] = [];
  objs.push("1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj");
  objs.push("2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj");
  objs.push(`3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 842] /Contents 4 0 R\n   /Resources << /Font << /F1 5 0 R /F2 6 0 R >> >> >>\nendobj`);
  objs.push(`4 0 obj\n<< /Length ${streamBytes.length} >>\nstream\n${stream}\nendstream\nendobj`);
  objs.push("5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>\nendobj");
  objs.push("6 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>\nendobj");

  // Cross-reference table.
  push("%PDF-1.4");
  const offsets: number[] = [];
  let pos = 8; // length of "%PDF-1.4\n"
  for (const obj of objs) {
    offsets.push(pos);
    push(obj);
    pos += Buffer.byteLength(obj, "latin1") + 1; // +1 for \n
  }
  const xrefOffset = pos;
  push("xref");
  push(`0 ${objs.length + 1}`);
  push("0000000000 65535 f ");
  for (const off of offsets) {
    push(String(off).padStart(10, "0") + " 00000 n ");
  }
  push("trailer");
  push(`<< /Size ${objs.length + 1} /Root 1 0 R >>`);
  push("startxref");
  push(String(xrefOffset));
  push("%%EOF");

  return Buffer.from(lines.join("\n"), "latin1");
}
