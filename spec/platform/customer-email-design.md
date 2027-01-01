---
title: Customer email design
area: platform
status: in-progress
---

# Customer email design

## Intent

Emails from Nekko Agent should look like the app and read like a person on the team wrote them.

## The look

`[implemented 2026-12-16; not deployed]` One layout, `apps/nekko-agent-api/src/emails/night.ts`: Nekko on the website's dot wave beside or above a headline and a short letter with one button, then a footer.

- **One picture.** An animated GIF in `apps/website/email`, served from nekkoagent.com, with a different Nekko pose per email. Poses come from the app; a new pose needs approval under the brand rules. The first frame works as a still, for mail apps that don't play GIFs.
- **Two layouts.** With 960 px or more to fill, the letter sits on the left and a large Nekko on the right. Narrower than that, it is one column with a smaller Nekko on top. The columns wrap on their own, so it works in mail apps that ignore media queries.
- **Fits without scrolling.** A short email such as the confirmation fits a laptop's mail window, and on a phone its button shows without scrolling. The wave fades out on every side, so it has no hard edge.
- **Reads fully with images off.** Nothing is said only in the picture, and it has alt text.
- **No tracking.** The picture's address is the same for everyone, so it can't tell who opened an email. No tracking pixels.
- **Tables and inline styles,** because Outlook for Windows ignores most modern CSS.

## Which emails use it

| Email | When it goes out | Nekko | Signed by |
| --- | --- | --- | --- |
| Confirm your email | Someone enters an address on the beta form, the Nekko Cloud waitlist or the app's setup | Keeping watch | The Nekko Agent team |
| You're in the beta | Once, when a beta signup is confirmed | Happy | Philip and the team |
| Welcome to Nekko Agent | Once, on first sign-in | Peeking | Philip and the team |
| What's new (any newsletter) | Staff send it from the team dashboard | Building | Whoever writes it; Nekko for light updates |
| Your payment didn't go through | Each failed attempt; the last one says what happens next | Startled | The Nekko Agent team |
| Your account is closing | The account is set to be deleted | Asleep | The Nekko Agent team |

The sign-in code emails (sent by Supabase, `scripts/supabase-auth-templates`) use the same colours in one column, with an 8 KB still instead of the GIF so the code is there at once: Nekko peeking and "Welcome to Nekko Agent" for a new address, Nekko keeping watch and "Welcome back" for one that has signed in before. `[implemented 2026-12-24; not applied to Supabase]`

The other account and billing emails (trial, receipt, plan changes and so on), the beta invite and shared-file emails keep the older look. `[planned]` Move them over.

- **Newsletters** are written in Markdown. A paragraph that is only a link becomes the button, and two spaces at the end of a line break it.
- **The beta welcome** points to the Nekko Dojo, not to an account: new accounts are by invitation, and the invite is a separate email. It is not tried again if sending fails; the failure is logged. It shows the member number, the same one as on the page the confirm link opens. It says people are early and can help shape Nekko Agent, and invites ideas; it doesn't ask them to test or report problems.

## The pages the links open

`[implemented 2026-12-28; not deployed]` Confirming, joined, link expired, unsubscribing and link not recognised, in `apps/nekko-agent-api/src/signup-pages.ts`. They look like the website's front page (haze, dot wave, large headline, pixel lettering) so people land somewhere they recognise, and follow the browser's light or dark setting.

- **The card is for joining something.** A plum metal card turns over when someone confirms the beta or the Nekko Cloud waitlist. Every other page shows Nekko instead.
- **Beta members have a number.** It is given in the order people confirm (`signups.beta_number`), never changes and is never reused, so a deleted signup leaves a gap. Members from before numbers existed got theirs in the same order. The waitlist card has none: it would read as a place in a queue.
- **One main step.** Joined pages lead to the Nekko Dojo. The button is a plain pill, not the website's raised one.
- **Sharing is offered, not pushed.** The beta page has a small "Share your card" link under the button. It shares the public beta form and a picture drawn in the browser, and the number can be left off. No rewards, no counting, and no asking for friends' addresses. The page's own address is never shared, because it holds a private token.
- **Everything reads without scripts,** and motion stops for people who ask for less. The only scripts allowed are the two these pages carry, by hash.
- **Newsletters and account emails** open the same unsubscribe pages, which say that account emails still come.

## The words

- Short, plain sentences. No marketing tone, and no promises about what the beta will bring.
- Philip signs the important letters (beta welcome, first welcome). The Nekko Agent team signs practical ones. Nekko signs only light product updates.
- Emails don't invite replies. Where people need somewhere to talk, link to `nekkoagent.com/discord` and name the Nekko Dojo.
- The click in the confirmation is the only one: the page it opens confirms by itself in a browser, with a button as the fallback. Unsubscribing still asks, so a scanner can't do it.
- The confirmation never includes a name typed into the form: anyone can sign up any address, so it would deliver a stranger's words.

## The footer

Why the person got the email, an unsubscribe link (account emails say "Unsubscribe from updates", which stops newsletters and never account or billing email), and the company's public address from the privacy policy.
