---
title: Windows development firewall prompt
area: platform
---

# Windows development firewall prompt

**Intent:** Running `npm run dev` should not make Windows Firewall see the Nekko service as a new program each time, and nobody should be asked about network access before they use a feature that needs it.

- On Windows, the dev app runs a copy of `nekkod.exe` at one stable path per checkout and Electron profile. Cargo can still replace its build while the app runs. Rebuilding or switching Cargo profiles does not change the copy's path.
- **No startup card** `[removed 2026-12-20 from product-owner feedback]`. Until then the first `npm run dev` launch for a path opened an installer-style "Windows may ask about network access" card before setup. It is gone: by default the service, the Model Server and the app listen on `127.0.0.1` only (checked on a Windows dev machine: every listener loopback), so Windows has nothing to ask about until the person turns on a feature that accepts connections from other devices: **Relay on this computer** (Remote access), the **API server** or **Model Server** set to the local network. The prompt comes from that action, or at launch when the switch was already on (corrected 2026-12-27: it is saved, so a new install path asks at startup). Either way the app now [says why first](windows-network-prompts.md).
- Nekko does not grant firewall access, check Public networks, or change where any service listens. If Windows asks, leave Public networks unchecked and allow Private networks only on a trusted network. Windows owns the decision and may ask again if the path, network profile, or firewall policy changes.

**Verification:** Windows regression tests cover stable paths and replacing a locked daemon's Cargo output. Not verified: a fresh Windows profile walked through setup with firewall notifications on, to confirm no prompt appears until a LAN feature is turned on.
