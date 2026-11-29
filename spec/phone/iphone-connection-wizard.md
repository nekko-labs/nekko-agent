---
title: "iPhone connection wizard"
area: phone
---

# iPhone connection wizard

Implemented in the #3669 follow-up to #3664; live connection verification pending. Android parity: #3670.

- Show a phone connected to three computers through a golden cloud with a lock above the word “Nekko” inside it. Dashes drift gently in the direction of the connection; with Reduce Motion enabled they stay still. Nekko hangs over the choice card, looking up, forward and down and occasionally blinking. On Cloud, Nekko smiles while the panel crossfades to the next step. With Reduce Motion, idle poses do not animate and the panel uses a crossfade only.
- **Nekko Cloud** is recommended for secure, reliable access from anywhere. Continue to existing Cloud sign-in or account controls. No separate pairing code for eligible computers on the account.
- **Tailscale** shows tailnet setup and then the existing QR or paste pairing form.
- **Direct Connect** shows setup for a self-hosted LAN relay, not the desktop's Tailscale-dependent built-in relay. QR and paste pairing reject links containing non-LAN routes before connecting. No new transport, credential format, or desktop switch.
- Back returns to the choices. Skip and model providers on the phone remain available; existing paired users and ordinary pairing screens keep their current behavior.
