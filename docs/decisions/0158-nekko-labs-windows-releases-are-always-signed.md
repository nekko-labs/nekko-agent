# 0158 - Nekko Labs Windows releases are always signed

**Date:** 2026-12-07
**Status:** Accepted

## Context

Windows signing went live with v0.10.1011 (Azure Artifact Signing, profile
`nekko-agent-public`, `CN=Nekko Labs LLC`). The Release workflow still treated
a missing `AZURE_SIGNING_CLIENT_ID` as a supported outcome from before the
account existed: it built the installers unsigned, skipped "Verify the signed
installer" and published. Philip asked to make sure the installer is signed and
does not trip Microsoft Defender, as with Hypergate (#4352).

An unsigned release now does more harm than it used to. SmartScreen calls it
"unknown publisher", and every install signed as Nekko Labs LLC refuses it as
an update, because electron-updater checks the publisher. Hypergate already
showed how this fails: its Windows builds read secret names that never existed
and shipped unsigned for months while every run stayed green.

## Decision

On `nekko-labs/nekko-agent`, "Validate Windows signing configuration" fails
before building when the service principal is not configured, and "Verify the
signed installer" always runs. The check covers both installers and every
`.exe` under `win-unpacked` (`NekkoAgent.exe`, `resources/bin/nekkod.exe`,
`agent-browser.exe`). It requires a `Valid`, timestamped signature from
`AZURE_SIGNING_PUBLISHER`.

A fork has no signing account, so on any other repository the old behaviour
stays: no client id means an unsigned build.

## Consequences

- If the org secrets go missing, or the client secret expires (2028-11-22),
  the Windows release leg stops with a message pointing at `docs/signing.md`.
  macOS and Linux still build, and the release stays a draft until Windows is
  fixed and re-run. That is the point: a late release beats an unsigned one.
- macOS keeps its existing rule (no certificate means an ad-hoc-signed build).
  Changing it is a separate decision.

## Alternatives not taken

- **Warn and publish anyway:** nobody reads warnings on green runs.
- **Require signing everywhere, forks included:** that would break every
  contributor's release dry run for no gain.
