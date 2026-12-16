---
title: Customer email design
area: platform
status: in-progress
---

# Customer email design

## Intent

Emails from Nekko Agent should look like the app and read like a person on the team wrote them.

## The look

`[implemented 2026-12-16 for the signup confirmation; not deployed]` One layout, `apps/nekko-agent-api/src/emails/night.ts`: Nekko on the website's dot wave beside or above a headline and a short letter with one button, then a footer. Other customer emails keep their old look until each is moved over.

- **One picture.** An animated GIF in `apps/website/email`, served from nekkoagent.com, with a different Nekko pose per email. Poses come from the app; a new pose needs approval under the brand rules. The first frame works as a still, for mail apps that don't play GIFs.
- **Two layouts.** With 960 px or more to fill, the letter sits on the left and a large Nekko on the right. Narrower than that, it is one column with a smaller Nekko on top. The columns wrap on their own, so it works in mail apps that ignore media queries.
- **Fits without scrolling.** A short email such as the confirmation fits a laptop's mail window, and on a phone its button shows without scrolling. The wave fades out on every side, so it has no hard edge.
- **Reads fully with images off.** Nothing is said only in the picture, and it has alt text.
- **No tracking.** The picture's address is the same for everyone, so it can't tell who opened an email. No tracking pixels.
- **Tables and inline styles,** because Outlook for Windows ignores most modern CSS.

## The words

- Short, plain sentences. No marketing tone, and no promises about what the beta will bring.
- Philip signs the important letters (beta welcome, first welcome). The Nekko Agent team signs practical ones. Nekko signs only light product updates.
- Emails don't invite replies. Where people need somewhere to talk, link to `nekkoagent.com/discord` and name the Nekko Dojo.
- The confirmation never includes a name typed into the form: anyone can sign up any address, so it would deliver a stranger's words.

## The footer

Why the person got the email, an unsubscribe link, and the company's public address from the privacy policy.
