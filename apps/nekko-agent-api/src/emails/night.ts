/**
 * The night layout for customer emails: Nekko on the website's dot wave, a
 * headline, a short letter and a footer. Built from tables with every style
 * inline, because Outlook for Windows ignores most modern CSS. The page has to
 * read well with images off, so nothing is said only in the picture.
 * Kept short: a simple email should fit a laptop's mail window without scrolling.
 * Design: spec/platform/customer-email-design.md.
 */
import { esc } from "./layout.js";

/** Where the website serves the email pictures (apps/website/email). */
const ART = "https://nekkoagent.com/email";
/** The company's public address, as in the privacy policy. Marketing email must carry one. */
export const COMPANY_ADDRESS = "Nekko Labs LLC, 30 North Gould Street, Suite N, Sheridan, WY 82801, United States";

const FONT = "font-family:'Inter Tight',-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";
const GROUND = "#0b0c14";

export interface NightEmail {
  /** The line inboxes show after the subject. */
  preview: string;
  /** File name in apps/website/email, and what it shows. */
  art: { file: string; alt: string };
  title: string;
  /** Plain-text paragraphs before the button, then after it. Escaped here. */
  before: string[];
  button: { label: string; url: string };
  after: string[];
  /** The sign-off, one line each. */
  signOff: string[];
  /** Why this person got the email. */
  why: string;
  unsubscribeUrl: string;
}

const p = (html: string) => `<p style="margin:0 0 14px;font-size:16px;line-height:25px;color:#eaeaf4">${html}</p>`;

/** Both versions of the email, so the words can't drift apart. */
export function nightEmail(e: NightEmail): { html: string; text: string } {
  const text = [
    ...e.before,
    `${e.button.label}: ${e.button.url}`,
    ...e.after,
    e.signOff.join("\n"),
    `---\n${e.why}\nUnsubscribe: ${e.unsubscribeUrl}\n${COMPANY_ADDRESS}`,
  ].join("\n\n");
  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="dark">
<meta name="supported-color-schemes" content="dark">
<title>${esc(e.title)}</title>
</head>
<body style="margin:0;padding:0;background:${GROUND}">
<div style="display:none;max-height:0;overflow:hidden">${esc(e.preview)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="${GROUND}" style="background:${GROUND}"><tr><td align="center">
<!--[if mso]><table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0"><tr><td><![endif]-->
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:600px;${FONT}">
<tr><td><img src="${ART}/${e.art.file}" width="600" alt="${esc(e.art.alt)}" style="display:block;width:100%;max-width:600px;height:auto;border:0;color:#c99bb3;font-size:14px;text-align:center"></td></tr>
<tr><td align="center" style="padding:4px 24px 0"><h1 style="margin:0;font-size:38px;line-height:42px;font-weight:800;letter-spacing:-0.03em;color:#ffffff;${FONT}">${esc(e.title)}</h1></td></tr>
<tr><td align="center" style="padding:20px 24px 10px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:480px"><tr><td align="left" style="${FONT}">
${e.before.map((t) => p(esc(t))).join("\n")}
<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:4px 0 20px"><tr><td bgcolor="#e3b5cf" style="border-radius:12px;background:#e3b5cf"><a href="${esc(e.button.url)}" style="display:inline-block;padding:14px 26px;font-size:16px;line-height:20px;font-weight:700;color:#190019;text-decoration:none;${FONT}">${esc(e.button.label)}</a></td></tr></table>
${e.after.map((t) => p(esc(t))).join("\n")}
${p(e.signOff.map(esc).join("<br>"))}
</td></tr></table>
</td></tr>
<tr><td style="padding:16px 24px 22px;border-top:1px solid #252735;font-size:12px;line-height:18px;color:#a3a4b6;${FONT}">${esc(e.why)} <a href="${esc(e.unsubscribeUrl)}" style="color:#a3a4b6;text-decoration:underline">Unsubscribe</a><br>${esc(COMPANY_ADDRESS)}</td></tr>
</table>
<!--[if mso]></td></tr></table><![endif]-->
</td></tr></table>
</body>
</html>`;
  return { html, text };
}
