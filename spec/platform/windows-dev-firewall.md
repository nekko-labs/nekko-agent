---
title: Windows development firewall prompt
area: platform
---

# Windows development firewall prompt

**Intent:** Running `npm run dev` should not make Windows Firewall see the Nekko service as a new program each time. Explain the possible Windows prompt before starting the service, and let the user decline.

- On Windows, the dev app runs a copy of `nekkod.exe` at one stable path per checkout and Electron profile. Cargo can still replace its build while the app runs. Rebuilding or switching Cargo profiles does not change the copy's path.
- On the first normal Windows `npm run dev` launch for that path, Nekko Agent opens a standalone [installer-style card](https://github.com/nekko-labs/nekko-brain/blob/main/nekko-designs/windows-network-access-design.html) before starting the service. It explains why Windows may ask for incoming access: connecting to your other computers or fleet machines on the same network. **Got it** remembers the explanation for this path and continues startup, not the Windows permission. **Quit for now**, Escape, or closing the window cancels without saving. Existing acknowledgments stay valid.
- Nekko does not grant firewall access, check Public networks, or change where any service listens. If Windows asks, leave Public networks unchecked and allow Private networks only on a trusted network if you need devices on that network to connect. Windows owns the decision and may ask again if the path, network profile, or firewall policy changes.
- The explainer does not apply to packaged apps, preview launches, other operating systems, or an explicit `NEKKOD_PATH` override.

**Verification:** Windows regression tests cover stable paths and replacing a locked daemon's Cargo output. The redesigned card was exercised on an isolated Windows desktop at 125% scaling: Quit for now, Escape and closing cancelled startup; Got it was remembered and the next launch skipped the card. The actual Windows Firewall prompt across repeated launches needs a disposable Windows desktop with firewall notifications enabled.
