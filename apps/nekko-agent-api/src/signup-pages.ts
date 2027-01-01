import { escape, LINK_DAYS, type ConfirmedSignup } from "./confirmations.js";
import { DOJO_URL } from "./emails/night.js";
import { AUTO_SUBMIT, AUTO_SUBMIT_SOURCE, PAGE_SCRIPT, PAGE_SCRIPT_SOURCE } from "./signup-page-script.js";

/**
 * The pages the confirm and unsubscribe links in our emails open, newsletters included
 * (spec/platform/customer-email-design.md, "The pages the links open"): the
 * website's look, light or dark with the browser. The card shows only when
 * someone has just joined something.
 */

const SITE = "https://nekkoagent.com";
/** The beta form. This, never the page's own address, is what people share. */
export const BETA_URL = `${SITE}/beta`;

/** What these pages may load on top of the server's own page policy: the website's fonts, and exactly the scripts they carry. */
export const signupPagePolicy = (base: string) => `${base}; font-src ${SITE}; script-src ${PAGE_SCRIPT_SOURCE} ${AUTO_SUBMIT_SOURCE}`;

const FONTS = [["Inter Tight", "inter-tight"], ["Handjet", "handjet"], ["Geist", "geist"]] as const;
const fontUrl = (file: string) => `${SITE}/fonts/${file}-latin-wght-normal.woff2`;

const LOGO = `<svg class="logo" viewBox="2.049 1.416 19.902 15.19" aria-hidden="true"><path fill="currentColor" fill-rule="evenodd" stroke="currentColor" stroke-width=".5" d="M4.059,10.357C4.034,10.285 4.015,10.212 4.003,10.138L3.007,4.165L2.649,2.016L9.117,5.897C11.039,5.29 12.961,5.29 14.883,5.897L21.351,2.016L20.005,10.088C19.987,10.199 19.959,10.308 19.921,10.415L19.921,10.416C18.733,13.756 15.551,16.006 12,16.006C8.428,16.006 5.23,13.729 4.059,10.357ZM5.009,10.027C6.04,12.996 8.856,15 12,15C15.126,15 17.927,13.019 18.973,10.079C18.991,10.028 19.004,9.976 19.013,9.923L20,4L15,7C13,6.267 11,6.267 9,7L4,4L4.995,9.972C4.999,9.991 5.003,10.009 5.009,10.027Z"/></svg>`;
const ARROW = `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.5 8h11M9 3.5L13.5 8 9 12.5"/></svg>`;

/** The website's pixel cat (index.html), with the eyes it already has there. */
type Mood = "watching" | "happy" | "asleep";
const EYES: Record<Mood, string> = {
  watching: "M11 15H13V18H11Z M20 15H22V18H20Z",
  happy: "M9 17H10V15H11V14H12V15H13V17H12V16H10V17Z M19 17H20V15H21V14H22V15H23V17H22V16H20V17Z",
  asleep: "M10 17H14V18H10Z M19 17H23V18H19Z",
};
const cat = (mood: Mood) => `<svg class="cat ${mood}" viewBox="0 0 32 32" shape-rendering="crispEdges" role="img" aria-label="Nekko, a pixel cat"><path class="head" stroke-width="2" d="M4 5H6V7H8V9H11V10H21V9H24V7H26V5H28V19H27V22H25V24H22V26H10V24H7V22H5V19H4Z"/><path class="eyes" d="${EYES[mood]}"/>${mood === "watching" ? `<path class="blink" d="${EYES.asleep}"/>` : ""}<path class="nose" d="M15 20H17V21H15Z"/></svg>`;

const STYLE = `${FONTS.map(([name, file]) => `@font-face{font-family:'${name}';font-weight:100 900;font-display:swap;src:url(${fontUrl(file)}) format('woff2')}`).join("\n")}
:root{color-scheme:light dark;--ink:#16161c;--mut:#5d5970;--logo:#5a2352;--face:#fff;--line:#190019;--led:linear-gradient(100deg,#854f6c,#c084b5);--btn:#4a1c46;--btn-hover:#5f2859;--btn-ink:#fff;--btn-shadow:inset 0 1px 0 #ffffff24,0 10px 24px -8px #4a1c4680;--sheet:#fff;--on:#5a2352;--card-shadow:0 30px 60px -12px #19001966,0 10px 20px -6px #19001940;
--page:radial-gradient(60% 70% at 8% 0%,#c9afc4 0%,transparent 70%),radial-gradient(50% 70% at 100% 45%,#cdb8ca 0%,transparent 72%),radial-gradient(40% 50% at 12% 100%,#eadfe8,transparent 70%),#fbf6f8}
@media (prefers-color-scheme:dark){:root{--ink:#fff;--mut:#e6d0dc;--logo:#e6d0dc;--face:#16161c;--line:#f3e8ee;--led:linear-gradient(100deg,#e6d0dc,#a9659c);--btn:#f6edf3;--btn-hover:#fff;--btn-ink:#22101f;--btn-shadow:0 10px 34px -8px #e3b5cf59;--sheet:#1d1b22;--on:#a9659c;--card-shadow:0 30px 70px -10px #000,0 0 90px #a9659c3d;
--page:radial-gradient(60% 80% at 12% 0%,#854f6c55,transparent 70%),radial-gradient(50% 70% at 100% 50%,#854f6c3a,transparent 70%),#0c0c11}}
*{box-sizing:border-box;margin:0}[hidden]{display:none!important}
body{position:relative;min-height:100vh;min-height:100dvh;display:flex;flex-direction:column;overflow-x:hidden;color:var(--ink);background:var(--page);font-family:'Inter Tight',system-ui,-apple-system,'Segoe UI',sans-serif;-webkit-font-smoothing:antialiased}
body>canvas{position:absolute;inset:0;width:100%;height:100%;pointer-events:none;-webkit-mask-image:radial-gradient(38% 46% at 50% 54%,transparent 55%,#000 100%),linear-gradient(#000 80%,transparent 90%);-webkit-mask-composite:source-in;mask-image:radial-gradient(38% 46% at 50% 54%,transparent 55%,#000 100%),linear-gradient(#000 80%,transparent 90%);mask-composite:intersect}
header,main,footer{position:relative}
header{padding:30px 40px}header a{display:inline-flex;align-items:center;gap:12px;color:inherit;text-decoration:none;font-size:15px;font-weight:800;letter-spacing:.09em}header .logo{width:30px;color:var(--logo)}
main{flex:1;display:grid;place-content:center;justify-items:center;text-align:center;padding:0 24px}
footer{padding:26px 40px;display:flex;flex-wrap:wrap;justify-content:center;gap:6px 22px;font-size:14px;color:var(--mut)}footer a{color:inherit;text-decoration:none}footer a:hover{text-decoration:underline}
h1{font-size:84px;line-height:1;letter-spacing:-.045em;font-weight:800;max-width:13ch;text-wrap:balance}
.led{font:500 44px/1.05 Handjet,monospace;margin-top:14px;background:var(--led);-webkit-background-clip:text;background-clip:text;color:transparent}
.t{font-size:19px;line-height:1.5;color:var(--mut);max-width:44ch;margin-top:18px;text-wrap:pretty}.t a,.back a{color:inherit;text-underline-offset:3px}
.back{margin-top:22px;font-size:16px;color:var(--mut)}
.cat{width:132px;height:132px;margin-bottom:14px}.cat .head{fill:var(--face);stroke:var(--line)}.eyes,.blink{fill:var(--line)}.nose{fill:#a9659c}
.blink{opacity:0;animation:shut 5s steps(1) infinite}.watching .eyes{animation:open 5s steps(1) infinite}
.btn{display:inline-flex;align-items:center;justify-content:center;gap:10px;margin-top:28px;min-height:52px;padding:0 28px;border:0;border-radius:999px;font:600 17px 'Inter Tight',system-ui,sans-serif;letter-spacing:-.01em;text-decoration:none;color:var(--btn-ink);background:var(--btn);box-shadow:var(--btn-shadow);cursor:pointer;transition:background .2s,transform .12s}
.btn:hover{background:var(--btn-hover)}.btn:active{transform:scale(.98)}.btn svg{width:16px;height:16px;transition:transform .2s cubic-bezier(.22,1,.36,1)}.btn:hover svg{transform:translateX(4px)}
.quiet{margin-top:12px;min-height:44px;padding:0 12px;border:0;background:none;font:500 16px 'Inter Tight',system-ui,sans-serif;color:var(--mut);text-decoration:underline;text-underline-offset:4px;text-decoration-thickness:1px;cursor:pointer}.quiet:hover{color:var(--ink)}
a:focus-visible,button:focus-visible{outline:3px solid #a9659c;outline-offset:3px}
main>*{animation:up .5s cubic-bezier(.22,1,.36,1) both}
.moment h1{font-size:76px}.moment>*{animation:show .5s cubic-bezier(.22,1,.36,1) both}.moment>.stage{animation:none}
.moment>h1{animation-delay:.95s}.moment>.led{animation-delay:1.05s}.moment>.t{animation-delay:1.15s}.moment>.btn{animation-delay:1.25s}.moment>.quiet{animation-delay:1.35s}
.stage{position:relative;perspective:1100px;margin-bottom:26px}.tilt{transform-style:preserve-3d;transition:transform .2s ease-out}
.card{position:relative;width:410px;aspect-ratio:1.586;transform-style:preserve-3d;text-align:left;color:#fff;font-family:Geist,system-ui,sans-serif;animation:turn 1.5s cubic-bezier(.22,1,.36,1) both}
.face{position:absolute;inset:0;border-radius:20px;-webkit-backface-visibility:hidden;backface-visibility:hidden;background:linear-gradient(140deg,#d9a9cd 0%,#7d3f73 22%,#3a1438 50%,#5e2a57 78%,#c48fb8 100%);box-shadow:var(--card-shadow)}
.metal{position:absolute;inset:1.5px;border-radius:18.5px;overflow:hidden;background:repeating-linear-gradient(90deg,#ffffff07 0 1px,transparent 1px 3px),linear-gradient(135deg,#6a2c61 0%,#3a1438 48%,#190019 100%)}
.metal::before{content:"";position:absolute;inset:0;background:radial-gradient(75% 95% at var(--mx,22%) var(--my,0%),#f3c9e526,transparent 70%)}
.metal::after{content:"";position:absolute;inset:-20% -80%;background:linear-gradient(105deg,transparent 36%,#ffffff24 50%,transparent 64%);transform:translateX(-75%);animation:shine 1.8s .8s cubic-bezier(.4,0,.2,1) both}
.metal canvas{position:absolute;inset:0;width:100%;height:100%;opacity:.7}
.rear{transform:rotateY(180deg)}.rear .metal{display:grid;place-items:center}.rear .metal::after{display:none}.rear .logo{position:relative;width:84px;color:#f3e8ee}
.words{position:absolute;inset:0;padding:26px 28px;display:flex;flex-direction:column;justify-content:space-between}
.name{font-size:23px;line-height:1.2;font-weight:600;letter-spacing:-.02em}.number{display:block;font-size:19px;font-weight:500;letter-spacing:.1em;font-variant-numeric:tabular-nums;margin-bottom:5px}.joined{display:block;font-size:15px;color:#ecd9e6}
.card .cat{position:absolute;right:24px;bottom:16px;width:84px;height:84px;margin:0;--face:transparent;--line:#fff}
dialog{position:fixed;inset:0;margin:auto;width:calc(100% - 40px);max-width:468px;height:fit-content;max-height:calc(100% - 24px);overflow:auto;padding:28px;border:0;border-radius:22px;background:var(--sheet);color:var(--ink);box-shadow:0 30px 70px #19001959}
dialog::backdrop{background:#190f1a99}dialog[open]{animation:up .26s cubic-bezier(.22,1,.36,1) both}
dialog h2{font-size:26px;line-height:1.15;letter-spacing:-.03em;font-weight:700;padding-right:36px}dialog p{font-size:16px;line-height:1.45;color:var(--mut);margin-top:6px}
.x{position:absolute;right:14px;top:14px;width:44px;height:44px;display:grid;place-items:center;border:0;background:none;color:inherit;cursor:pointer}.x svg{width:18px}
dialog canvas{display:block;width:100%;height:auto;aspect-ratio:1200/630;margin-top:20px;border-radius:12px;background:#fbf6f8}
.switch{width:100%;display:flex;align-items:center;justify-content:space-between;min-height:44px;margin-top:12px;padding:0;border:0;background:none;color:inherit;font:500 16px 'Inter Tight',system-ui,sans-serif;cursor:pointer}
.switch i{width:44px;height:26px;border-radius:13px;background:#8b8795;padding:3px;transition:background .12s}.switch i::after{content:"";display:block;width:20px;height:20px;border-radius:50%;background:#fff;transition:transform .12s}
.switch[aria-checked=true] i{background:var(--on)}.switch[aria-checked=true] i::after{transform:translateX(18px)}
.do{display:flex;align-items:center;gap:12px;margin-top:16px}.do .btn{margin:0;min-height:48px;padding:0 24px;font-size:16px}.do .quiet{margin:0}dialog .say{min-height:20px;font-size:14px;overflow-wrap:anywhere}
@keyframes up{from{transform:translateY(10px)}}@keyframes show{from{opacity:0;transform:translateY(12px)}}
@keyframes turn{from{transform:translateY(40px) rotateY(180deg) scale(.9)}to{transform:none}}@keyframes shine{to{transform:translateX(75%)}}
@keyframes open{0%,94%{opacity:1}95%,99%{opacity:0}}@keyframes shut{0%,94%{opacity:0}95%,99%{opacity:1}}
@media (max-width:700px){header{padding:22px 20px}footer{padding:20px;font-size:13px}.cat{width:104px;height:104px}h1,.moment h1{font-size:46px}.led{font-size:33px}.t{font-size:17px}.quiet{margin-top:8px}
.card{width:min(318px,calc(100vw - 40px))}.face{border-radius:16px}.metal{border-radius:14.5px}.words{padding:19px 21px}.name{font-size:19px}.number{font-size:16px;margin-bottom:3px}.joined{font-size:14px}.card .cat{width:64px;height:64px;right:17px;bottom:11px}dialog{padding:22px}}
@media (prefers-reduced-motion:reduce){*,*::before,*::after{animation:none!important;transition:none!important}.metal::after{display:none}}`;

export interface MemberCard { name: string; number: number | null; joinedAt: Date }

const cardHtml = (c: MemberCard) => `<div class="stage"><div class="tilt"><div class="card"><div class="face"><div class="metal"><canvas data-wave="card" aria-hidden="true"></canvas><div class="words"><span class="name">${escape(c.name)}</span><span>${c.number ? `<span class="number">No. ${String(c.number).padStart(4, "0")}</span>` : ""}<span class="joined">Joined ${c.joinedAt.toLocaleDateString("en-US", { month: "long", year: "numeric", timeZone: "UTC" })}</span></span></div>${cat("happy")}</div></div><div class="face rear" aria-hidden="true"><div class="metal">${LOGO}</div></div></div></div></div>`;

const shareHtml = (c: MemberCard) => `<dialog aria-label="Share your card" data-link="${BETA_URL}"><button class="x" type="button" data-close aria-label="Close"><svg viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M3 3l12 12M15 3L3 15"/></svg></button><h2>Share your card</h2><p>Your friends can join the beta from the link.</p><canvas width="1200" height="630" role="img" aria-label="The picture that gets shared: your card, with nekkoagent.com under it"></canvas>${c.number ? `<button class="switch" type="button" role="switch" aria-checked="true">Show my number<i></i></button>` : ""}<div class="do"><button class="btn" type="button" data-go>Copy link</button><button class="quiet" type="button" data-save>Save picture</button></div><p class="say" role="status"></p></dialog>`;

interface Landing {
  title: string;
  /** The pixel-lettered line under the title. */
  line: string;
  /** Trusted HTML: escape anything that isn't ours. */
  text: string;
  mood?: Mood;
  card?: MemberCard;
  share?: boolean;
  link?: { label: string; url: string };
  /** Posts back to `action`, for links that must not act on being opened. */
  form?: { label: string; action: string; auto?: boolean };
  /** Ends with a plain link to the website, where there is no other step. */
  home?: boolean;
}

function landing(p: Landing): string {
  const fonts = FONTS.filter(([name]) => p.card || name !== "Geist");
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light dark"><meta name="robots" content="noindex">
<title>${escape(p.title)} · Nekko Agent</title>
${fonts.map(([, file]) => `<link rel="preload" as="font" type="font/woff2" href="${fontUrl(file)}" crossorigin>`).join("")}
<style>
${STYLE}
</style></head><body><canvas data-wave="page" aria-hidden="true"></canvas><header><a href="${SITE}">${LOGO}NEKKO AGENT</a></header><main${p.card ? ' class="moment"' : ""}>${p.card ? cardHtml(p.card) : cat(p.mood ?? "watching")}<h1>${escape(p.title)}</h1><p class="led">${escape(p.line)}</p><p class="t">${p.text}</p>${
    p.link ? `<a class="btn" href="${escape(p.link.url)}">${escape(p.link.label)}${ARROW}</a>` : ""}${
    p.form ? `<form method="post" action="${escape(p.form.action)}"><button class="btn" type="submit">${escape(p.form.label)}</button></form>` : ""}${
    p.card && p.share ? `<button class="quiet" type="button" data-share hidden>Share your card</button>` : ""}${
    p.home ? `<p class="back"><a href="${SITE}">Go to nekkoagent.com</a></p>` : ""}</main><footer><span>Nekko Labs</span><a href="${SITE}/privacy">Privacy</a><a href="mailto:hello@nekkoagent.com">hello@nekkoagent.com</a></footer>${p.card && p.share ? shareHtml(p.card) : ""}${p.form?.auto ? `<script>${AUTO_SUBMIT}</script>` : ""}<script>${PAGE_SCRIPT}</script></body></html>`;
}

/**
 * Where the confirm link lands. It confirms by itself, so the click in the
 * email is the only one. The link still never acts on a plain request: mail
 * security scanners open every link in a message, and most don't run the page.
 * Without scripts, the button does it.
 */
export const confirmingPage = (action: string) => landing({
  title: "Confirming your email", line: "One moment", text: "This only takes a second.",
  form: { label: "Confirm my email", action, auto: true },
});

/** After confirming. `again` is a later visit from the same link, when the welcome letter is old news. */
export function confirmedPage(s: Pick<ConfirmedSignup, "list" | "betaNumber" | "confirmedAt">, again = false): string {
  if (s.list === "app") return landing({
    title: "You're on the list", line: "Updates are on", mood: "happy",
    text: "We'll email you once a month at most, with new features and important fixes.",
    link: { label: "See what's new", url: `${SITE}/whatsnew` },
  });
  const dojo = { label: "Join the Nekko Dojo", url: DOJO_URL };
  if (s.list === "cloud") return landing({
    title: "You're on the waitlist", line: "Your place is saved",
    text: "Your email is confirmed. We'll write to you when Nekko Cloud opens.",
    card: { name: "Nekko Cloud waitlist", number: null, joinedAt: s.confirmedAt }, link: dojo,
  });
  return landing({
    title: "You're in the beta", line: "It's good to have you",
    text: again ? "Your email is confirmed. While you're here, come and meet the team."
      : "Your email is confirmed, and a welcome letter is on its way to you. While you're here, come and meet the team.",
    card: { name: "Nekko Agent beta", number: s.betaNumber, joinedAt: s.confirmedAt }, share: true, link: dojo,
  });
}

/** An expired, replaced or unknown confirm link. `list` is what it was for, when that is still known. */
export function expiredPage(list: string | null): string {
  const app = list === "app";
  return landing({
    title: "This link has expired", line: "No harm done",
    text: `Confirm links last ${LINK_DAYS} days. ${app ? "Ask for updates again in the Nekko Agent app" : "Sign up again"} and we'll send you a fresh one.`,
    ...(app ? { home: true } : { link: { label: "Sign up again", url: list === "cloud" ? `${SITE}/account` : BETA_URL } }),
  });
}

/** The unsubscribe link asks first: a mail scanner opening it would otherwise unsubscribe people who never asked. */
export const unsubscribePage = (action: string) => landing({
  title: "Unsubscribe?", line: "One press and it's done", text: "We'll take this address off our lists and stop emailing it.",
  form: { label: "Unsubscribe", action },
});

/** The same for the link in newsletters and account emails, which stops our news and nothing else. */
export const newsUnsubscribePage = (action: string) => landing({
  title: "Unsubscribe?", line: "One press and it's done", text: "We'll stop sending you news and updates. Emails about your account still come.",
  form: { label: "Unsubscribe", action },
});
export const newsUnsubscribedPage = () => landing({
  title: "You're unsubscribed", line: "Take care", mood: "asleep", home: true,
  text: "We won't send you news and updates any more. Emails about your account still come.",
});
/** The link in a newsletter preview or test, which belongs to nobody. */
export const previewLinkPage = () => landing({
  title: "This is a preview", line: "Nothing has changed", text: "In a newsletter you receive, this link lets you unsubscribe.", home: true,
});

const HELLO = `<a href="mailto:hello@nekkoagent.com">hello@nekkoagent.com</a>`;
export const unsubscribedPage = () => landing({
  title: "You're unsubscribed", line: "Take care", mood: "asleep", home: true,
  text: `We won't email you again. If you change your mind, write to ${HELLO}.`,
});

export const unknownLinkPage = () => landing({
  title: "We don't know this link", line: "Let's try that again", home: true,
  text: `Part of it may be missing, so try the link in the email again. If that doesn't work, write to ${HELLO} and we'll take you off by hand.`,
});
