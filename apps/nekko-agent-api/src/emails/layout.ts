/**
 * Shared HTML layout for lifecycle emails.
 * Colors are hard-coded (emails cannot use CSS custom properties).
 * Values taken from docs/design-system.md and apps/nekko-agent-api/src/confirmations.ts:
 *   background #fbf6f8, logo/accent #5a2352, text #000000, muted #52525e,
 *   button gradient #190019 -> #3a1438, button text #ffffff.
 */

/** Escapes HTML special characters. */
export const esc = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/** The company's public address, as in the privacy policy. Marketing email must carry one. */
export const COMPANY_ADDRESS = "Nekko Labs LLC, 30 North Gould Street, Suite N, Sheridan, WY 82801, United States";

/**
 * Config that every server provides for footers (CAN-SPAM / GDPR Art. 13).
 * The postal address is required by CAN-SPAM for transactional email.
 */
export interface EmailSettings {
  /** The legal seller name shown in footers. */
  sellerName: string;
  /** The company name and full postal address. CAN-SPAM requires a physical or P.O. Box address. */
  postalAddress: string;
  /** Base URL for account links, e.g. https://nekkoagent.com */
  baseUrl: string;
  /** This API's public address, for links it answers itself (unsubscribe). */
  apiUrl?: string;
  /** This person's "stop the updates" link, filled in per email. */
  unsubscribeUrl?: string;
}

export const DEFAULT_EMAIL_SETTINGS: EmailSettings = {
  sellerName: "Nekko Labs LLC",
  postalAddress: COMPANY_ADDRESS,
  baseUrl: "https://nekkoagent.com",
};

/**
 * Wraps body content in the standard email shell.
 * No remote images, no tracking pixels.
 * `footerExtra` is optional extra text before the postal address (e.g. a plan name).
 * Transactional mail never includes an unsubscribe link.
 */
export function htmlLayout(body: string, settings: EmailSettings, footerExtra?: string): string {
  const footer = [
    settings.postalAddress,
    footerExtra,
  ]
    .filter((s): s is string => Boolean(s))
    .map(esc)
    .join(" &middot; ");

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light">
</head>
<body style="margin:0;padding:0;background:#fbf6f8;font-family:'Inter Tight',system-ui,-apple-system,'Segoe UI',sans-serif;color:#000000">
<div style="max-width:560px;margin:0 auto;padding:40px 24px 32px">
  <p style="font-size:20px;font-weight:700;color:#5a2352;margin:0 0 32px">Nekko Agent</p>
  ${body}
  <hr style="border:none;border-top:1px solid #e5dde8;margin:32px 0 20px">
  <p style="color:#52525e;font-size:12px;line-height:1.6;margin:0">
    ${footer}
    <br>Questions? Reply to this email or write to <a href="mailto:hello@nekkoagent.com" style="color:#52525e">hello@nekkoagent.com</a>.
  </p>
</div>
</body>
</html>`;
}

/**
 * Plain-text wrapper: adds the standard footer to plain text.
 */
export function textLayout(body: string, settings: EmailSettings): string {
  return `${body}

---
${settings.postalAddress}
Questions? Reply to this email or write to hello@nekkoagent.com.
`;
}

/** A primary call-to-action button. */
export function button(label: string, url: string): string {
  return `<p style="margin:28px 0"><a href="${esc(url)}" style="background:linear-gradient(115deg,#190019,#3a1438);color:#ffffff;text-decoration:none;font-weight:600;padding:12px 24px;border-radius:999px;display:inline-block">${esc(label)}</a></p>`;
}

/** Formats a money amount in minor units (e.g. 999 + "USD" -> "$9.99"). */
export function formatMoney(minorUnits: number, currency: string): string {
  try {
    return new Intl.NumberFormat("en-US", {
      style: "currency",
      currency: currency.toUpperCase(),
      minimumFractionDigits: 2,
    }).format(minorUnits / 100);
  } catch {
    return `${(minorUnits / 100).toFixed(2)} ${currency.toUpperCase()}`;
  }
}

/** Formats an ISO 8601 date string as "14 December 2026" (UTC). */
export function formatDate(iso: string): string {
  try {
    const d = new Date(iso);
    return d.toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
  } catch {
    return iso;
  }
}

/** Safely reads a string from the data bag, returning "" when absent. */
export function str(data: Record<string, string | number | boolean | null> | undefined, key: string): string {
  const v = data?.[key];
  if (v === null || v === undefined) return "";
  return String(v);
}

/** Safely reads a number from the data bag, returning the fallback when absent or invalid. */
export function num(data: Record<string, string | number | boolean | null> | undefined, key: string, fallback = 0): number {
  const v = data?.[key];
  if (typeof v === "number") return v;
  if (typeof v === "string") {
    const n = Number(v);
    if (!Number.isNaN(n)) return n;
  }
  return fallback;
}

/** Safely reads a boolean from the data bag. */
export function bool(data: Record<string, string | number | boolean | null> | undefined, key: string): boolean {
  const v = data?.[key];
  return v === true || v === "true" || v === 1;
}
