/**
 * The night layout for customer emails: Nekko on the website's dot wave, a
 * headline, a short letter and a footer. Built from tables with every style
 * inline, because Outlook for Windows ignores most modern CSS. The page has to
 * read well with images off, so nothing is said only in the picture.
 * Two layouts in one: side by side when there is room for both 480 px columns
 * (letter left, Nekko right), otherwise one column with Nekko on top. The
 * columns wrap by themselves, so this works in mail apps that drop <style>;
 * the one media query only makes Nekko smaller when stacked. `dir="rtl"` puts
 * the picture on the right while it stays first, so it stacks on top.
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

/** Already a link, in the footer's grey: Gmail otherwise turns a street address into a bright blue map link. */
const address = `<a href="https://nekkoagent.com" style="color:#a3a4b6;text-decoration:none">${esc(COMPANY_ADDRESS)}</a>`;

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
<style>@media (max-width:959px){.art{max-width:270px !important}}</style>
</head>
<body style="margin:0;padding:0;background:${GROUND}">
<div style="display:none;max-height:0;overflow:hidden">${esc(e.preview)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="${GROUND}" style="background:${GROUND}"><tr><td align="center">
<!--[if mso]><table role="presentation" width="960" cellpadding="0" cellspacing="0" border="0"><tr><td><![endif]-->
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:960px;${FONT}">
<tr><td dir="rtl" align="center" style="padding:16px 0 12px;font-size:0;text-align:center">
<!--[if mso]><table role="presentation" dir="rtl" width="960" cellpadding="0" cellspacing="0" border="0"><tr><td width="480" valign="middle"><![endif]-->
<div dir="ltr" style="display:inline-block;width:100%;max-width:480px;vertical-align:middle"><img src="${ART}/${e.art.file}" class="art" width="480" alt="${esc(e.art.alt)}" style="display:block;width:100%;max-width:480px;height:auto;margin:0 auto;border:0;color:#c99bb3;font-size:14px;text-align:center"></div>
<!--[if mso]></td><td width="480" valign="middle"><![endif]-->
<div dir="ltr" style="display:inline-block;width:100%;max-width:480px;vertical-align:middle;text-align:left">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr><td align="left" style="padding:8px 24px;${FONT}">
<h1 style="margin:0 0 18px;font-size:38px;line-height:42px;font-weight:800;letter-spacing:-0.03em;color:#ffffff;${FONT}">${esc(e.title)}</h1>
${e.before.map((t) => p(esc(t))).join("\n")}
<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:4px 0 20px"><tr><td bgcolor="#e3b5cf" style="border-radius:12px;background:#e3b5cf"><a href="${esc(e.button.url)}" style="display:inline-block;padding:14px 26px;font-size:16px;line-height:20px;font-weight:700;color:#190019;text-decoration:none;${FONT}">${esc(e.button.label)}</a></td></tr></table>
${e.after.map((t) => p(esc(t))).join("\n")}
${p(e.signOff.map(esc).join("<br>"))}
</td></tr></table>
</div>
<!--[if mso]></td></tr></table><![endif]-->
</td></tr>
<tr><td style="padding:16px 24px 22px;border-top:1px solid #252735;font-size:12px;line-height:18px;color:#a3a4b6;${FONT}">${esc(e.why)} <a href="${esc(e.unsubscribeUrl)}" style="color:#a3a4b6;text-decoration:underline">Unsubscribe</a><br>${address}</td></tr>
</table>
<!--[if mso]></td></tr></table><![endif]-->
</td></tr></table>
</body>
</html>`;
  return { html, text };
}
