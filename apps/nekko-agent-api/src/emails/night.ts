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
import { COMPANY_ADDRESS, esc } from "./layout.js";

/** Where the website serves the email pictures (apps/website/email). */
const ART_URL = "https://nekkoagent.com/email";
/** Where every email points people who want to talk to us: the Nekko Dojo on Discord. */
export const DOJO_URL = "https://nekkoagent.com/discord";

/** Nekko's poses, one per email. All come from art already in the app. */
export const ART = {
  watching: { file: "nekko-watching.gif", alt: "Nekko, a small pixel cat, keeping watch" },
  happy: { file: "nekko-happy.gif", alt: "Nekko, a small pixel cat, smiling with sparkles around him" },
  peeking: { file: "nekko-peeking.gif", alt: "Nekko, a small pixel cat, peeking over an edge" },
  building: { file: "nekko-building.gif", alt: "Nekko, a small pixel cat, building with a hammer" },
  startled: { file: "nekko-startled.gif", alt: "Nekko, a small pixel cat, looking startled" },
  asleep: { file: "nekko-asleep.gif", alt: "Nekko, a small pixel cat, asleep" },
};

const FONT = "font-family:'Inter Tight',-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";
const GROUND = "#0b0c14";
const PARA = "margin:0 0 14px;font-size:16px;line-height:25px;color:#eaeaf4";
const LINK = "color:#e3b5cf;text-decoration:underline";

/** Part of a letter in both versions, so the words can't drift apart. Make one with the helpers below. */
export interface Block { html: string; text: string }

/** A paragraph. Strings are escaped; pass a `link` for a link inside it. */
export function para(...parts: (string | Block)[]): Block {
  const blocks = parts.map((x) => (typeof x === "string" ? { html: esc(x), text: x } : x));
  return { html: `<p style="${PARA}">${blocks.map((b) => b.html).join("")}</p>`, text: blocks.map((b) => b.text).join("") };
}

export const link = (label: string, url: string): Block =>
  ({ html: `<a href="${esc(url)}" style="${LINK}">${esc(label)}</a>`, text: `${label} (${url})` });

export const dojo = (): Block => link("Nekko Dojo", DOJO_URL);

export const action = (label: string, url: string): Block => ({
  html: `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:4px 0 20px"><tr><td bgcolor="#e3b5cf" style="border-radius:12px;background:#e3b5cf"><a href="${esc(url)}" style="display:inline-block;padding:14px 26px;font-size:16px;line-height:20px;font-weight:700;color:#190019;text-decoration:none;${FONT}">${esc(label)}</a></td></tr></table>`,
  text: `${label}: ${url}`,
});

/** A small box of facts, such as an amount and a date. Rows with no value are left out. */
export function facts(...rows: [string, string][]): Block {
  const shown = rows.filter(([, v]) => v);
  if (!shown.length) return { html: "", text: "" };
  const cell = (i: number) => `padding:10px 0;font-size:16px;line-height:22px;${i ? "border-top:1px solid #252735;" : ""}${FONT}`;
  return {
    html: `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="#14151f" style="margin:4px 0 18px;background:#14151f;border:1px solid #3a3c50;border-radius:12px"><tr><td style="padding:4px 18px"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">${shown
      .map(([k, v], i) => `<tr><td align="left" style="${cell(i)};color:#b9bac9">${esc(k)}</td><td align="right" style="${cell(i)};font-weight:700;color:#ffffff">${esc(v)}</td></tr>`)
      .join("")}</table></td></tr></table>`,
    text: shown.map(([k, v]) => `${k}: ${v}`).join("\n"),
  };
}

export const signOff = (...lines: string[]): Block =>
  ({ html: `<p style="${PARA}">${lines.map(esc).join("<br>")}</p>`, text: lines.join("\n") });

/** Gives the plain HTML a newsletter's Markdown makes (no attributes except a link's href) the letter's styles. */
export function styleMarkdown(html: string): string {
  return html
    .replace(/<h[1-3]>/g, `<h2 style="margin:22px 0 4px;font-size:19px;line-height:26px;font-weight:700;color:#ffffff;${FONT}">`)
    .replace(/<\/h[1-3]>/g, "</h2>")
    // A paragraph that is only a link is the letter's button.
    .replace(/<p>\s*<a href="([^"]*)">([^<]*)<\/a>\s*<\/p>/g, (_, url: string, label: string) => action("\0", "\0").html.replace("\0", () => url).replace("\0", () => label))
    .replace(/<p>/g, `<p style="${PARA}">`)
    .replace(/<ul>/g, '<ul style="margin:0 0 14px;padding:0 0 0 22px;color:#eaeaf4">')
    .replace(/<li>/g, '<li style="margin:0 0 6px;font-size:16px;line-height:25px">')
    .replace(/<hr>/g, '<hr style="border:0;border-top:1px solid #252735;margin:22px 0">')
    .replace(/<a href="([^"]*)">/g, `<a href="$1" style="${LINK}">`);
}

export interface NightEmail {
  /** The line inboxes show after the subject. */
  preview: string;
  art: { file: string; alt: string };
  title: string;
  body: Block[];
  /** Why this person got the email. */
  why: string;
  /** Left out when there is no link to give. Account emails say "Unsubscribe from updates", because they keep coming. */
  unsubscribe?: { url: string; label?: string };
  /** Defaults to the company address; `NEKKO_POSTAL_ADDRESS` can replace it. */
  address?: string;
  /** Where Nekko sits beside the letter: the top suits a long one. */
  align?: "middle" | "top";
}

/** Both versions of the email. */
export function nightEmail(e: NightEmail): { html: string; text: string } {
  const address = e.address || COMPANY_ADDRESS;
  const unsubscribe = e.unsubscribe && { url: e.unsubscribe.url, label: e.unsubscribe.label ?? "Unsubscribe" };
  const align = e.align ?? "middle";
  const text = [
    ...e.body.map((b) => b.text),
    ["---", e.why, unsubscribe && `${unsubscribe.label}: ${unsubscribe.url}`, address].filter(Boolean).join("\n"),
  ].filter(Boolean).join("\n\n");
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
<!--[if mso]><table role="presentation" dir="rtl" width="960" cellpadding="0" cellspacing="0" border="0"><tr><td width="480" valign="${align}"><![endif]-->
<div dir="ltr" style="display:inline-block;width:100%;max-width:480px;vertical-align:${align}"><img src="${ART_URL}/${e.art.file}" class="art" width="480" alt="${esc(e.art.alt)}" style="display:block;width:100%;max-width:480px;height:auto;margin:0 auto;border:0;color:#c99bb3;font-size:14px;text-align:center"></div>
<!--[if mso]></td><td width="480" valign="${align}"><![endif]-->
<div dir="ltr" style="display:inline-block;width:100%;max-width:480px;vertical-align:${align};text-align:left">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr><td align="left" style="padding:8px 24px;color:#eaeaf4;${FONT}">
<h1 style="margin:0 0 18px;font-size:38px;line-height:42px;font-weight:800;letter-spacing:-0.03em;color:#ffffff;${FONT}">${esc(e.title)}</h1>
${e.body.map((b) => b.html).filter(Boolean).join("\n")}
</td></tr></table>
</div>
<!--[if mso]></td></tr></table><![endif]-->
</td></tr>
<tr><td style="padding:16px 24px 22px;border-top:1px solid #252735;font-size:12px;line-height:18px;color:#a3a4b6;${FONT}">${esc(e.why)}${
    unsubscribe ? ` <a href="${esc(unsubscribe.url)}" style="color:#a3a4b6;text-decoration:underline">${esc(unsubscribe.label)}</a>` : ""
  }<br><a href="https://nekkoagent.com" style="color:#a3a4b6;text-decoration:none">${esc(address)}</a></td></tr>
</table>
<!--[if mso]></td></tr></table><![endif]-->
</td></tr></table>
</body>
</html>`;
  // The address is a link in the footer's grey because Gmail otherwise turns a street address into a bright blue map link.
  return { html, text };
}
