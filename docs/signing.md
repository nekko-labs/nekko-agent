# Release signing

How Nekko Agent's macOS and Windows builds get signed (and, on macOS,
notarized), what is wired, and what needs a human with an Apple or Azure account.

Everything here is **secret-gated**. With no signing secrets configured the
release still builds and publishes, just unsigned, so nothing below can block a
release. A *partially* configured set fails the job before building, because a
signed-but-unnotarized app is still blocked by Gatekeeper while looking like it
worked.

## Status at a glance

| Platform | Mechanism | Wired | Blocked on |
| --- | --- | --- | --- |
| macOS | Developer ID codesign + notarization + provisioning profile | ✅ live since v0.6.0; profile secret-required | nothing; the first signed release with the [profile](#provisioning-profile) is not verified yet |
| Windows | Authenticode via Azure Artifact Signing | ✅ live since v0.10.1011; required on nekko-labs releases | nothing; the client secret expires 2028-11-22 ([rotate](#windows)) |
| Linux | none (AppImage/deb are unsigned) | n/a | n/a |
| Update feed (all) | Ed25519 signature beside each `latest*.yml` | ✅ secret-gated | Philip generating the release key ([below](#the-release-signing-key)) |

## How the app checks an update before installing it

Before anything in the release feed is read, once a real release key is built
in, the updater fetches `<feed>.sig` beside it (`latest.yml.sig`,
`latest-mac.yml.sig`, `latest-linux.yml.sig`) and checks it over the feed
file's exact bytes against the
[release signing key](#the-release-signing-key). A missing or wrong signature
refuses the update: the version pill shows the usual update error with the
reason, and nothing is downloaded. While the built-in key is still the
all-zero placeholder, no signature is fetched and the feed is read as before.

Besides the SHA-512 from the release feed, the in-app updater checks the
publisher of what it is about to install against the app that is running, so
the check does not depend on `publisherName` in `app-update.yml`:

- **macOS:** when the running app is signed by a Developer ID team, the new
  bundle must pass `codesign --verify --deep --strict` against a requirement
  anchored to Apple that names the same team, before it replaces the app. If
  it does not, the update is dropped and the running app is reopened.
- **Windows:** when the running app is validly Authenticode-signed, the
  installer must be validly signed with the same certificate subject (and,
  when `publisherName` is set, by one of those names, as before).
- A local or unsigned build skips these checks, since it has no publisher to
  compare against.

## The release signing key

One Ed25519 key signs what a release says about itself: the update feed
(`latest*.yml`, signed into `latest*.yml.sig`) and the
[Claude policy override](../spec/product/claude-policy.md)
(`claude-policy.json`) and for a newer model list (`model-feed.json`, signed by `scripts/sign-model-feed.mjs` in the release workflow and verified by `crates/nekkod/src/model_feed.rs`). Its public half is the `RELEASE_SIGNING_KEY` constant
in `crates/nekko-native/src/release_key.rs`, which every verifier reads. Its
private half is the `NEKKO_RELEASE_SIGNING_KEY` **repository** secret (not an
organization secret: only this repo's release workflow signs with it), plus
one offline copy. Decision:
[0039](https://github.com/nekko-labs/nekko-brain/blob/main/products/nekko-agent/decisions/0039-one-release-signing-key-signs-the-update-feed.md).

**Today the constant is the all-zero placeholder.** Until it is replaced, the
release workflow's "Sign the update feed" step warns and publishes the feed
unsigned (or signs it anyway, if the secret is set), the updater checks
nothing, and every Claude policy override is refused.

### Generating it (Philip, once)

1. On a trusted machine, from the repo root, run
   `node scripts/release-key.mjs`. It writes nothing to disk; it prints the
   public key as the Rust constant, and the private key (the base64 of the
   32-byte Ed25519 seed).
2. Run `gh secret set NEKKO_RELEASE_SIGNING_KEY --repo nekko-labs/nekko-agent`
   and paste the private key at the prompt (stdin keeps it out of shell
   history).
3. Save the private key in the Nekko Labs password manager as "Nekko Agent
   release signing key", with the date. That is the only other copy. Then
   clear the terminal.
4. In a PR, replace the constant in `crates/nekko-native/src/release_key.rs`
   with the printed one and drop its TODO. To check the secret and the
   constant match, `node scripts/release-key.mjs public` with the private key
   in `$NEKKO_RELEASE_SIGNING_KEY` prints the constant again.

From the first release built with that constant, the signing step fails when
the secret is missing or does not match the constant, so a release the app
would refuse is never published. Apps from before it check nothing, so the
first signed release still reaches every install.

### Custody

- The private key never goes into the repo, an issue, a PR, a log or a chat.
  CI reads it in one place: the release job's "Sign the update feed" step
  (`scripts/sign-update-feed.mjs`), which only signs `latest*.yml`.
- GitHub never shows a secret's value again; only repository admins can
  replace it.
- The signature says the feed came from our release job. The SHA-512 in the
  feed still pins the installer, and Authenticode and Developer ID still pin
  the publisher; the three checks are independent.

### Rotating it

The app trusts exactly one key, and an installed app always reads the
**latest** release's feed. So a rotation goes through one bridge release:

1. Generate the new pair with `node scripts/release-key.mjs`; keep the old
   secret in place for now.
2. **Bridge release:** set the repository variable
   `NEKKO_RELEASE_KEY_ROTATION=1`, change the constant to the **new** public
   key, and release. The feed is signed with the **old** key (the variable
   lets the secret differ from the constant), so every install updates to it.
3. Once installs have had time to move to the bridge release, set the new
   private key as `NEKKO_RELEASE_SIGNING_KEY`, delete the variable, and
   release as normal. From here the feed is signed with the new key.
4. Replace the password manager entry; keep the old key only until step 3.

An install that skipped the bridge release refuses later feeds and needs one
manual download from the releases page. If the key leaks, skip the bridge:
set the new secret and constant in the same release, and tell users of older
versions to download that release once.

## macOS

Nekko Agent is packaged by electron-builder, which does the signing, hardened
runtime, and notarization itself. There is no hand-rolled `codesign` pipeline
here, and no `Developer ID Installer` certificate is needed, because the
artifacts are `.dmg`/`.zip` rather than a `.pkg`.

What is configured, in `apps/desktop/electron-builder.yml`:

- `hardenedRuntime: true` — required for notarization
- `entitlements` → `build/entitlements.mac.plist` (the main executable)
- `entitlementsInherit` → `build/entitlements.mac.inherit.plist` (helpers,
  nekkod, everything in `Resources/bin`): the same keys minus the restricted ones
- `provisioningProfile` → `build/nekko-agent.provisionprofile`, never committed;
  see [Provisioning profile](#provisioning-profile)
- `notarize: false` by default, flipped on with `-c.mac.notarize=true` by the
  release workflow, so a local `npm run dist` does not need the Apple API key

`apps/desktop/scripts/after-pack.cjs` ad-hoc signs the app **only when no real
certificate is present**, so unsigned local builds still launch on Apple
Silicon. It steps aside when `CSC_LINK` is set.

### The entitlements, and why each one is there

The hardened runtime disables things Electron and Nekko Agent need. See the
comments in [`build/entitlements.mac.plist`](../apps/desktop/build/entitlements.mac.plist);
the short version:

| Entitlement | Needed for |
| --- | --- |
| `allow-jit`, `allow-unsigned-executable-memory` | V8 |
| `disable-library-validation` | the `@lydell/node-pty` prebuilt `.node`, dlopen'd from outside the asar |
| `allow-dyld-environment-variables` | spawning shells, agents, and MCP servers |
| `files.user-selected.read-write` | the user's project folders |
| `network.client` / `network.server` | model providers and the local phone-relay server |
| `device.camera` | the QR pairing scanner |
| `keychain-access-groups` | Settings → Security's Touch ID passkeys (main executable only) |
| `com.apple.application-identifier`, `com.apple.developer.team-identifier` | required beside it by the provisioning profile (main executable only) |

`NSCameraUsageDescription` is set via `mac.extendInfo`. Without it macOS kills
the process instead of prompting when the QR scanner opens.

`keychain-access-groups` is the one entitlement whose value has to be kept in
step with the code: it holds `3HM5598S99.dev.nekkolabs.nekkoagent.webauthn`,
the group Electron's Touch ID authenticator stores WebAuthn credentials in, and
`WEBAUTHN_KEYCHAIN_ACCESS_GROUP` in `apps/desktop/src/main/webauthnPlatform.ts`
passes the same string to `app.configureWebAuthn`. A test fails if they drift.
The team id is spelled out because `codesign` expands no build variable:
`$(AppIdentifierPrefix)` is an Xcode substitution, and nothing here runs Xcode.

### Provisioning profile

`keychain-access-groups`, `com.apple.application-identifier` and
`com.apple.developer.*` are **restricted**: macOS refuses to launch a Developer
ID app carrying one unless `Contents/embedded.provisionprofile` authorizes it
(`amfid ... Code=-413 "No matching profile found"`). `codesign --verify`,
notarization and `spctl` all pass regardless. 0.10.1000 shipped
`keychain-access-groups` with no profile and did not open on any Mac (#2688).
So:

- The main executable carries the three keys and the profile authorizes them.
  The helpers, nekkod and `Resources/bin` have no profile of their own, so they
  are signed with `entitlements.mac.inherit.plist`, which has none of them; a
  test in `webauthnPlatform.test.ts` holds that.
- `scripts/sign-mac.cjs` fails a signed build when the profile file is missing.
  A signed release never ships without Touch ID, and never ships an app macOS
  kills.
- A local `npm run dist` without `CSC_LINK` is unaffected: `after-pack.cjs`
  ad-hoc signs with no entitlements, so it launches, with no Touch ID passkeys.
  A local signed build (`CSC_NAME`, below) needs the file in
  `apps/desktop/build/`. So does a plain `npm run dist` on a Mac whose keychain
  holds the Developer ID identity, since electron-builder finds and uses it on
  its own: set `CSC_IDENTITY_AUTO_DISCOVERY=false` for an unsigned build there.
- In `release.yml`, *Validate macOS signing configuration* requires
  `MACOS_PROVISIONING_PROFILE` whenever the certificate is set, *Install the
  macOS provisioning profile* writes it and runs
  `apps/desktop/scripts/check-provisioning-profile.cjs` on it,
  *Check the entitlements* runs `check-mac-entitlements.sh --signed` on the
  built app, and *Verify the signed app* starts the app's binary
  (`ELECTRON_RUN_AS_NODE=1 ... -e 'process.exit(0)'`), the one check that sees
  what AMFI sees.
- `check-mac-entitlements.sh` fails any build whose main executable carries a
  restricted entitlement without an embedded profile, signed or not: 0.10.1000
  fails it. When a profile is embedded it runs
  `check-provisioning-profile.cjs --app` on the built app, which checks the
  profile authorizes every restricted key the main executable actually carries
  (not only the three expected ones) and was issued for the certificate the
  app is signed with. Either mismatch is a launch failure on users' Macs.

**Creating it.** Needs Account Holder or Admin on team `3HM5598S99` and
org-admin on `nekko-labs`. Any Mac works: the certificate is read from a
release, not the keychain.

1. Find the certificate the release signs with, to pick the same one in the
   portal. Every signed release carries it, so extract it from the latest
   macOS build (about 190 MB):

   ```bash
   cd "$(mktemp -d)" && gh release download -R nekko-labs/nekko-agent -p 'NekkoAgent-*-arm64.zip' && ditto -x -k NekkoAgent-*-arm64.zip . && codesign -d --extract-certificates "Nekko Agent.app" && openssl x509 -inform DER -in codesign0 -noout -subject -serial -enddate
   ```

   With a signed Nekko Agent already in `/Applications`, run the last two
   commands on `/Applications/Nekko Agent.app` instead. In the portal, the
   **Developer ID Application** certificate whose expiry matches `notAfter` is
   the one (the portal shows local time, so the date can differ by one day).
   Ignore Developer ID *Installer* certificates: they sign `.pkg` files, which
   this release does not ship. This assumes the latest release was signed with
   the certificate now in `MACOS_SIGNING_CERTS_P12`; after replacing the
   certificate, read it from the new `.p12` instead.

2. developer.apple.com → Account → Certificates, Identifiers & Profiles →
   **Profiles** → **+** → under Distribution, **Developer ID** → Continue →
   profile type **Mac** → App ID `dev.nekkolabs.nekkoagent` → that certificate
   → name it `Nekko Agent Developer ID` → **Generate** → **Download**. No
   capability needs ticking on the App ID: a Developer ID profile grants
   `keychain-access-groups` = `3HM5598S99.*` on its own.
3. Check it. It must print `provisioning profile OK`:

   ```bash
   node apps/desktop/scripts/check-provisioning-profile.cjs ~/Downloads/Nekko_Agent_Developer_ID.provisionprofile
   ```

4. Store it, alone (not pasted with other commands: `gh secret set` reads stdin):

   ```bash
   gh secret set MACOS_PROVISIONING_PROFILE --org nekko-labs --visibility all < <(base64 -i ~/Downloads/Nekko_Agent_Developer_ID.provisionprofile)
   ```

**Renewing it.** The profile expires (the portal shows when; the check warns
30 days ahead and fails after) and names the certificate it was made for.
Regenerate it when it nears expiry or when the Developer ID certificate is
replaced, then repeat steps 3 and 4.

### The VM helper's entitlement

`Contents/Resources/bin/nekko-vm`, the CI runner VM helper, is the only binary
that carries `com.apple.security.virtualization`. Virtualization.framework
refuses to create a VM without it. It is never in `build/entitlements.mac.plist`
or `entitlements.mac.inherit.plist`: the app, its helpers, nekkod and
everything nekkod starts would hold it too, and any agent process could then
boot a VM.

- **Release signing:** `mac.sign` in `electron-builder.yml` points at
  `apps/desktop/scripts/sign-mac.cjs`, the stock osx-sign run (through
  `app-builder-lib`, pinned to the same version as `electron-builder`) except
  that `nekko-vm` is signed with `crates/nekkod/vm/nekko-vm.entitlements`, which
  grants that one entitlement and nothing else.
- **Unsigned builds:** `after-pack.cjs` ad-hoc signs the app with `--deep`,
  then signs `nekko-vm` again with its own file and reseals the app.
- **Staging:** `stage-daemon.mjs` builds `nekko-vm` with `xcrun swiftc` and
  stages it beside nekkod. On Apple silicon a packaged build fails if it cannot.
  The image builder's guest scripts go beside it in `runner-image/`. They are
  text, so they are never signed, and `check-mac-entitlements.sh` skips that folder.
  Building with the macOS 27 SDK is what gives `nekko-vm` first-boot support, so
  `release.yml` and `installers.yml` build macOS on the `xcode-27` runner.

`scripts/check-mac-entitlements.sh <app>` reads the entitlements of the app,
every helper app under `Contents/Frameworks` and every file under
`Contents/Resources/bin`, and fails if `nekko-vm` is missing, lacks the
entitlement, anything else has it, anything but the main executable carries a
restricted entitlement, or `codesign` cannot read a file. If the main
executable carries a restricted entitlement, the app must embed a profile that
authorizes it ([Provisioning profile](#provisioning-profile)). With `--signed`
it also requires the three restricted entitlements on the main executable.
`--ad-hoc`, for the dry-run only, skips the profile: that copy is never
launched. Where it runs:

- `release.yml`, step `Check the entitlements`, right after the build, on
  every macOS release: `--signed` when the certificate is set.
- `installers.yml`, on PRs that touch packaging: the same check on the unsigned
  build, then `Signed dry-run through the release hook`, which runs
  `apps/desktop/scripts/sign-mac-dry-run.cjs` on a copy of the app. That is the
  real `sign-mac.cjs` hook with the ad-hoc identity `-` in place of the
  Developer ID, followed by `codesign --verify --deep --strict`, the check
  with `--ad-hoc`, and `nekko-vm count-vms`.

By hand, on an Apple silicon Mac, with no credentials (build first: the
workspace `dist` packages what `npm run build` left, and the root `npm run dist`
does both):

```bash
npm run build
CSC_IDENTITY_AUTO_DISCOVERY=false npm run dist -w @nekko-agent/desktop -- --publish never
scripts/check-mac-entitlements.sh "apps/desktop/release/mac-arm64/Nekko Agent.app"
ditto "apps/desktop/release/mac-arm64/Nekko Agent.app" /tmp/dry-run.app
node apps/desktop/scripts/sign-mac-dry-run.cjs /tmp/dry-run.app
```

Still needs Philip (Developer ID certificate, a real release):

- [ ] `npm run build`, then
  `CSC_NAME="Nekko Labs LLC (3HM5598S99)" npm run dist -w @nekko-agent/desktop -- --publish never`,
  then the check above exits 0 and `codesign --verify --deep --strict --verbose=2`
  passes on the app; open it, connect a runner and see one VM boot from the
  signed `nekko-vm`.
- [ ] On the next tag, `Check the entitlements` is green on the
  signed, notarized macOS build and `Verify the signed app` still passes.

## Secrets

These are **`nekko-labs` organization secrets**, shared with `hypergate` and
`lightwrite`, so the certificate is uploaded and rotated in exactly one place.

| Secret | What it is |
| --- | --- |
| `MACOS_SIGNING_CERTS_P12` | base64 of the Developer ID `.p12` (→ `CSC_LINK`) |
| `MACOS_CERT_PASSWORD` | password for that `.p12` (→ `CSC_KEY_PASSWORD`) |
| `APPLE_API_KEY_P8` | App Store Connect API key contents |
| `APPLE_API_KEY_ID` | ASC key id |
| `APPLE_API_ISSUER` | ASC issuer id (a UUID) |
| `MACOS_PROVISIONING_PROFILE` | base64 of the Developer ID `.provisionprofile` ([Provisioning profile](#provisioning-profile)) |
| `AZURE_SIGNING_TENANT_ID` | Entra tenant of the signing service principal |
| `AZURE_SIGNING_CLIENT_ID` | its application (client) id; the Windows gate |
| `AZURE_SIGNING_CLIENT_SECRET` | its client secret |

Plus four non-secret **organization variables** (`gh variable set --org`), also
read by the Windows leg: `AZURE_SIGNING_ENDPOINT`, `AZURE_SIGNING_ACCOUNT`,
`AZURE_SIGNING_PROFILE`, `AZURE_SIGNING_PUBLISHER`. See [Windows](#windows).

One more, a **repository** secret rather than an organization one:
`NEKKO_RELEASE_SIGNING_KEY`, the release signing key that signs the update
feed. See [The release signing key](#the-release-signing-key).

Certificate: `Developer ID Application: Nekko Labs LLC (3HM5598S99)`.

### Uploading them

Run on a Mac that has the Developer ID certificate **and its private key** in
the login keychain (`security find-identity -v -p codesigning` to confirm).
Requires org-admin on `nekko-labs`.

Export the `.p12` from **Keychain Access** (login → My Certificates → expand the
`Developer ID Application: Nekko Labs LLC` row so the private key goes with it →
Export), rather than with `security export -t identities`, which dumps *every*
identity in the keychain into one bundle. Either way you choose an export
password, which becomes `MACOS_CERT_PASSWORD`.

Then, and read the warning below before pasting:

```bash
gh secret set MACOS_SIGNING_CERTS_P12 --org nekko-labs --visibility all < <(base64 -i /tmp/nekko-signing.p12)
gh secret set APPLE_API_KEY_P8 --org nekko-labs --visibility all < AuthKey_XXXXXXXX.p8
gh secret set APPLE_API_KEY_ID --org nekko-labs --visibility all --body AuthKeyIdHere
```

> **Do not paste those as a block with the two interactive ones.** `gh secret
> set` without `--body` reads its value from **stdin**, so a pasted command on
> the following line is consumed as the secret. That is how `MACOS_CERT_PASSWORD`
> once ended up holding the literal text `gh secret set MACOS_CERT_PASSWORD
> --org nekko-labs --visibility all`, which surfaced only as `MAC verification
> failed during PKCS12 import (wrong password?)` in a release job.

Set the two interactive secrets one at a time. In zsh the prompt form is
`"VAR?prompt"`, not bash's `-p`:

```bash
read -rs "P?p12 password: " && gh secret set MACOS_CERT_PASSWORD --org nekko-labs --visibility all --body "$P" && unset P
read -rs "P?issuer UUID: " && gh secret set APPLE_API_ISSUER --org nekko-labs --visibility all --body "$P" && unset P
```

Then delete the export: `rm -P /tmp/nekko-signing.p12`.

**Verifying the `.p12` locally is a trap.** Keychain encrypts the payload with
`RC2-40-CBC`, which OpenSSL 3 moved to the legacy provider, so
`openssl pkcs12 -info` fails with `unsupported ... RC2-40-CBC` and reads like a
bad password. Pass `-legacy`. The password check that actually matters is the
MAC: a genuinely wrong password says `Mac verify error: invalid password?`,
while reaching the cipher error at all means the password was accepted.

```bash
openssl pkcs12 -in /tmp/nekko-signing.p12 -info -noout -legacy
```

Look for a **Shrouded Keybag** line, which confirms the private key is in the
export. macOS `security import` reads the legacy encryption natively, so no
re-export is needed for CI.

### When the App Store Connect key rotates

The notary key is the one credential here that can die without any secret
changing: an App Store Connect API key gets revoked or rotated in Apple's
portal, and `APPLE_API_KEY_ID` / `APPLE_API_KEY_P8` quietly keep pointing at a
key that no longer exists. That happened on 2026-09-06, when the team's key was
replaced and the old one revoked. Every release from v0.7.1 on then signed
fine and died in notarization, five minutes into the job, with:

```
Failed to notarize via notarytool. ... HTTP status code: 401. Unauthenticated.
```

The release workflow now checks the key *before* building ("Validate the
notary credentials"), using the same read-only call you can run locally
against a candidate `.p8`:

```bash
xcrun notarytool history --key AuthKey_XXXXXXXX.p8 --key-id XXXXXXXX --issuer <issuer UUID>
```

A live key lists past submissions (Nekko Agent's and hypergate's, since they
share the team). A revoked one returns the 401 above. The issuer id is per
team and does not change when the key does.

To rotate, with a key whose App Store Connect role is Developer or above, and
after confirming the file really is a private key
(`openssl pkey -in AuthKey_XXXXXXXX.p8 -noout` exits 0):

```bash
gh secret set APPLE_API_KEY_P8 --org nekko-labs --visibility all < AuthKey_XXXXXXXX.p8
gh secret set APPLE_API_KEY_ID --org nekko-labs --visibility all --body XXXXXXXX
```

Then re-run the Release workflow at the tag that failed:

```bash
gh workflow run release.yml --repo nekko-labs/nekko-agent --ref vX.Y.Z
```

The secrets are organization-wide, so one rotation also repairs hypergate and
lightwrite.

## Windows

Windows installers are signed with **Azure Artifact Signing** (Microsoft's
managed code signing, formerly Trusted Signing). A `.p12` is no longer an
option: since June 2023 the CA/B Forum requires every new code-signing key to
live in a hardware module, so no new Authenticode certificate can be exported
to a file for CI. Artifact Signing holds the key, issues short-lived
certificates in the validated organization's name, and costs about $10 a month
on the Basic tier.

electron-builder 26 signs through it natively (`win.azureSignOptions`, which
runs the `TrustedSigning` PowerShell module on the runner). The release
workflow passes the options as `-c` flags only when `AZURE_SIGNING_CLIENT_ID`
is set, so a local `npm run dist` never tries to reach Azure. It signs the app
`.exe`, the uninstaller and the NSIS installer, and then "Verify the signed
installer" fails the job unless each one has a `Valid` signature from
`CN=<AZURE_SIGNING_PUBLISHER>` with a timestamp. That check covers both
installers (NSIS and the Setup card) and every `.exe` under `win-unpacked`,
including `resources/bin/nekkod.exe` and `agent-browser.exe`.

A release from `nekko-labs/nekko-agent` is never unsigned (#4352, decision 0158):
with no client id, "Validate Windows signing configuration" fails before
building, and a client id without the rest fails there too. Only a fork, which
has no signing account, still builds unsigned (SmartScreen then shows "unknown
publisher"). If a release stops at that step, restore the org secrets and
variables below and re-run the job.

`AZURE_SIGNING_PUBLISHER` is also written into `app-update.yml`, and
electron-updater refuses an update not signed by that publisher. Set it to the
certificate's common name exactly (the validated legal name, e.g.
`Nekko Labs LLC`) and never change it casually: installs on the old name would
stop accepting updates.

### One-time setup (needs Philip: Azure owner + company documents)

1. In the Azure portal, register the `Microsoft.CodeSigning` resource provider
   on the subscription, then create an **Artifact Signing account** (Basic)
   in a supported region, e.g. East US (`https://eus.codesigning.azure.net`).
2. **Identity validation → Public Trust → Organization** for Nekko Labs LLC.
   This is the slow, human step: Microsoft verifies the business (registration
   documents, a domain email) and usually answers in a few business days. Only
   a validated identity can back a public certificate.
3. Create a **certificate profile** (type *Public Trust*) on that identity.
4. Create the CI identity and give it signing rights on the account only:

```bash
az ad sp create-for-rbac --name nekko-agent-release-signing
# note appId (client id), password (client secret), tenant
az role assignment create --assignee <appId> \
  --role "Trusted Signing Certificate Profile Signer" \
  --scope <the signing account's resource id>
```

   (Newer tenants may list it as "Artifact Signing Certificate Profile
   Signer" after the rename; it is the same role.)

5. Store them on the org. Set the client secret interactively, one command at
   a time (see the stdin warning under macOS):

```bash
gh secret set AZURE_SIGNING_TENANT_ID --org nekko-labs --visibility all --body <tenant>
gh secret set AZURE_SIGNING_CLIENT_ID --org nekko-labs --visibility all --body <appId>
read -rs "P?client secret: " && gh secret set AZURE_SIGNING_CLIENT_SECRET --org nekko-labs --visibility all --body "$P" && unset P
gh variable set AZURE_SIGNING_ENDPOINT --org nekko-labs --visibility all --body https://eus.codesigning.azure.net
gh variable set AZURE_SIGNING_ACCOUNT --org nekko-labs --visibility all --body <account name>
gh variable set AZURE_SIGNING_PROFILE --org nekko-labs --visibility all --body <certificate profile name>
gh variable set AZURE_SIGNING_PUBLISHER --org nekko-labs --visibility all --body "Nekko Labs LLC"
```

6. Re-run the release at the latest tag
   (`gh workflow run release.yml --repo nekko-labs/nekko-agent --ref vX.Y.Z`)
   and check the "Verify the signed installer" step.

The client secret expires (two years by default with `create-for-rbac`); when
it does, the Windows leg fails in the signing step with an Entra `AADSTS7000222`
error. Rotate with `az ad sp credential reset --id <appId>` and re-set
`AZURE_SIGNING_CLIENT_SECRET`.

SmartScreen reputation: Artifact Signing certificates carry the validated
organization name, and reputation accrues to that identity rather than to one
certificate, so warnings fade as installs accumulate instead of resetting with
every short-lived certificate.

### The installer itself

People download `NekkoAgent-Setup-<version>-x64.exe`, the **installer card**
(`crates/nekko-setup`, [decision 0135](https://github.com/nekko-labs/nekko-brain/blob/main/products/nekko-agent/decisions/0135-one-click-installer-card-wraps-each-platforms-installer.md)):
nekko-setup with the NSIS installer appended. It runs NSIS silently, draws the
progress, and offers Open. `scripts/setup-card.cjs` builds it after NSIS (the
artifactBuildCompleted hook), signs it with the same `signIf` electron-builder
signs everything else with, and publishes it with the release; the `Verify the
signed installer` step checks it with the other `.exe` files. `nekko-setup
inspect <file>` prints what a setup file carries.

The NSIS installer inside is **one click**: it installs per user into
`%LOCALAPPDATA%\Programs`, adds Start Menu and desktop shortcuts and the
Add/Remove Programs entry. There is no UAC prompt and no wizard page. It still
ships on its own beside the card, because electron-updater runs it for
updates. Uninstalling still asks whether
to remove chats and settings (`build/installer.nsh`); a silent uninstall,
including the one electron-updater runs, keeps them.

Certificates expire (Developer ID is 5 years). When it rolls, re-export and
re-run the two `MACOS_*` commands; nothing in this repo changes.

## The macOS disk image window

The `.dmg` opens to a Finder window with one icon, **Install Nekko Agent**,
under "Double-click to install", and the app itself in an `install` folder for
anyone who would rather drag. The installer app is nekko-setup in a bundle
(`scripts/setup-card.cjs`): it copies the app into Applications, drops the
quarantine flag on the copy, ejects the image and opens the app. It is staged
in `release/dmg/stage` by the afterSign hook (afterPack on an unsigned build,
since electron-builder skips afterSign then), signed with the same Developer ID
and the hardened runtime, and notarized and stapled on its own: a quarantined
disk image only opens a notarized installer. The release's `Verify the signed
installer app` step checks it. The art is generated, not drawn by hand:

```bash
node apps/desktop/scripts/gen-dmg-art.mjs
```

writes `build/background.png` (640x400) and `build/background@2x.png`, which
dmg-builder merges into a HiDPI `.background.tiff`. The icon positions in the
`dmg` section of `electron-builder.yml` must match `INSTALLER_X/Y` and
`FOLDER_X/Y` in the script. Two Finder facts shaped the layout: icon labels are
drawn **black** even in dark mode, so they sit on light plum ledges, and a user
who shows Finder's path and status bars loses the bottom ~50px of the window,
so the copy is at the top.

The `Installers` workflow (`.github/workflows/installers.yml`) builds both
installers unsigned on any PR that touches their config, installs and
uninstalls the Windows one silently and then again through the setup card,
checks the disk image has its background, layout, installer app and install
folder, and installs through the card into a scratch folder. The nightly also
installs the Linux AppImage through the card it carries.

## npm publishing

The `publish-cli` job uses npm Trusted Publishing as its primary authentication
path. npm's documented requirements are Node `22.14.0` or newer and npm
`11.5.1` or newer; the workflow uses Node 24 and installs npm 11.5.1
explicitly. It prints both versions before publishing and disables
`setup-node` dependency caching because npm's release guidance says not to use
package-manager caching in release builds.

Trusted Publishing uses the GitHub Actions OIDC token from
`id-token: write`. npm automatically generates provenance attestations for
trusted publishes, so the OIDC path does not need `--provenance`. While
bootstrapping, `NPM_TOKEN` remains an optional fallback; that path explicitly
adds `--provenance`. If neither credential works, the workflow prints a
message directing the maintainer to configure the trusted publisher or add
`NPM_TOKEN`.

### First publish bootstrap

npm's documented setup is under an existing package's settings, and npm does
not currently provide a PyPI-style pending publisher for a package name that
has never been published. Publish `nekko-agent` once manually with account
authentication and 2FA:

```bash
npm login
npm publish --workspace=apps/cli --access public
```

Then open the `nekko-agent` package settings on npmjs.com and add a GitHub Actions
trusted publisher with:

| Field | Value |
| --- | --- |
| Organization or user | `nekko-labs` |
| Repository | `nekko-agent` |
| Workflow filename | `release.yml` |
| Allowed action | `npm publish` |

The workflow file is `.github/workflows/release.yml`; npm wants only the
filename in this field. After confirming a tagged publish succeeds through
OIDC, harden the package's Publishing access settings by requiring 2FA and
disallowing token-based publishing, then revoke the temporary `NPM_TOKEN`
secret. The release job will continue using OIDC after the token is removed.

### The @nekko-agent scope

`publish-web` publishes the engine as one package per platform
(`@nekko-agent/nekkod-win32-x64`, `-linux-x64`, `-linux-arm64`,
`-darwin-arm64`) before `nekko-agent-local-web-ui`, and `publish-cli` pins the
same packages, so both jobs need the scope. v0.8.1 failed here with
`404 Not Found - PUT .../@nekko-agent%2fnekkod-darwin-arm64`: npm answers 404,
not 403, when the scope's organization does not exist or the token cannot
write to it. Every tag from v0.8.1 to v0.10.1017 failed the same way (#2277),
because the organization was never created: the registry answers
`https://registry.npmjs.org/-/org/nekko-agent/package` with 404 "Scope not
found". `publish-web` now checks that endpoint first and names the cause.
`nekko-agent` on npm stays at 0.8.0 until this is done, since `publish-cli`
waits for the engine packages it pins.

One-time setup, on npmjs.com, signed in as the account that owns
`nekko-agent`:

1. Create the free organization `nekko-agent` (this is the `@nekko-agent` scope).
2. Create a granular access token with **Read and write** on **All
   packages**: `nekko-agent-local-web-ui` is a new unscoped package, and a
   token limited to selected packages and scopes cannot create one. Replace
   the existing `NPM_TOKEN` rather than trusting its old scopes: it has
   never published to `@nekko-agent`. Store the new token as the
   repository secret `NPM_TOKEN`. If the account or packages require 2FA,
   tick **Bypass two-factor authentication**, or CI cannot publish with it.
3. Re-run the failed jobs of the latest tagged release run. It publishes the
   four `@nekko-agent/nekkod-*` packages, `nekko-agent-local-web-ui` and then
   the CLI.
4. Add the same trusted publisher as above to each `@nekko-agent/nekkod-*`
   package and to `nekko-agent-local-web-ui` (and to `nekko-agent` if it has
   none), then harden and revoke the token as above. A trusted publisher can
   only be added once the package exists, and a new one must see a successful
   publish within 2 days or it expires, so add them shortly before the next
   tag.

Do step 4 before January 2027: npm then removes direct publishing with
granular access tokens, so after that date the token path can only stage a
publish and only OIDC can publish from CI.

Re-running a failed release is safe: each publish skips a version that is
already on npm.

## Verifying a release

## Installer and updater targets

The release workflow intentionally publishes only targets with a clear
installation story:

| Platform | Artifact | `electron-updater` support |
| --- | --- | --- |
| Windows | `NekkoAgent-Setup-*.exe` (the card people download) and the NSIS `.exe` | ✅ automatic updates, through the NSIS `.exe` |
| macOS | `.dmg` plus required `.zip` metadata artifact | ✅ automatic updates |
| Linux | AppImage | ✅ automatic updates |
| Linux | `.deb` | ✅ supported by current electron-builder updater docs |

The Windows MSI and ZIP targets are not built: MSI is not an updater target and
the ZIP would duplicate the NSIS installation path without adding an updater
benefit. The current electron-builder documentation lists macOS DMG, Windows
NSIS, and Linux AppImage/DEB as auto-updatable targets. Unsigned builds can
still be installed, but signing warnings are independent of updater support.

The release workflow already runs these on every signed macOS build and fails
if any of them do. To check a downloaded `.dmg` by hand:

```bash
codesign --verify --deep --strict --verbose=2 /Applications/Nekko Agent.app
spctl --assess --type execute --verbose=4 /Applications/Nekko Agent.app
xcrun stapler validate /Applications/Nekko Agent.app
```

`spctl` should say `accepted` with `source=Notarized Developer ID`.

## Development builds: keeping Keychain answers across rebuilds

nekkod keeps API keys and sign-ins in the macOS Keychain. The login keychain
checks two things before nekkod may read its item, and asks for your password
for each one it does not recognise:

1. **The item's access list**, which names programs by their signature. A
   development nekkod is ad-hoc signed by the linker, and an ad-hoc signature
   is the binary's own hash, so every rebuild is a new program to it.
2. **The item's partition list**, which names programs by team ID or, without
   one, by binary hash. A self-signed certificate has no team ID, so every
   rebuild is new here too.

"Allow" answers once and asks again on the next start. "Always Allow" adds the
running nekkod to the list, so restarts of the same build stay silent.

### Use an Apple Development identity to keep both approvals

If this Mac already has an **Apple Development** code-signing identity, use it
instead of the self-signed certificate. Apple Development includes a team ID,
so both the code identity and the team can stay the same across rebuilds. From
this repository:

```bash
security find-identity -v -p codesigning
# Replace the example with the SHA-1 fingerprint of your Apple Development identity.
git config --local nekko.devSigningIdentity YOUR_CERTIFICATE_FINGERPRINT
```

`npm run dev` and `npm run local` pick up this setting on the next rebuild. It
is stored in this clone's Git metadata, shared by its worktrees, and never
committed. It does not change release CI signing or grant access to any Keychain
item. If macOS asks about the existing Nekko credentials item on the first
launch with the new signature, verify the item and requester, then choose
**Always Allow** to remember the approval. The first switch can still trigger
both checks. Test the result by rebuilding with a code change and relaunching
with the same identity: there should be no Nekko credential-access prompt on an
unlocked Keychain. The two-rebuild check on a real login Keychain has not yet
been verified for Apple Development signing. A locked Keychain can still ask
you to unlock it.

`NEKKO_DEV_SIGN_IDENTITY` overrides the saved choice for one invocation;
`NEKKO_DEV_SIGN_IDENTITY=-` overrides certificate selection with ad-hoc. To remove the
saved choice, run `git config --local --unset nekko.devSigningIdentity`.

### Without a team-backed identity

If you do not have an Apple Development identity, run this once per Mac:

```bash
apps/desktop/scripts/dev-signing-identity.sh
```

It creates **Nekko Agent Development**, a self-signed code-signing certificate
in your login keychain that only your Mac trusts, and asks for your password
once to trust it. From then on `npm run dev` (`stage-daemon.mjs --dev`) signs
`target/dev-daemon/nekkod`, and `npm run local` (or `npm run build:nekkod`)
signs `target/release/nekkod`, with it under the identifier
`dev.nekkolabs.nekkod`. A local `npm run dist` without `CSC_LINK` signs the
app with it instead of ad-hoc (`after-pack.cjs`). `npm run dev` also signs its
`Nekko Agent.app` dev runtime (`dev-launch.mjs`, `com.nekkoagent.desktop.dev`)
with it, which is what keeps macOS privacy grants such as Screen Recording: an
ad-hoc runtime's grant is pinned to its hash, so each rebuild of the runtime (an
Electron upgrade, a new icon) leaves System Settings showing it on while the app
is refused (the agent's `capture` tool then failed with "Failed to get sources.",
#2762). Answer the Keychain once more
with **Always Allow** on both prompts. After that the access list keeps
matching, and each rebuild asks once (the partition list): Always Allow again.
The first signing may also ask to let `codesign` use the key: Always Allow.

- Without the identity nothing breaks: the build stays ad-hoc, says so, and the
  Keychain asks twice after every rebuild. The dev runtime's Screen Recording
  grant is lost whenever it is rebuilt: remove Nekko Agent from System Settings >
  Privacy & Security > Screen & System Audio Recording (or run
  `tccutil reset ScreenCapture com.nekkoagent.desktop.dev`), grant it again when
  asked, and restart the app.
- A `cargo build -p nekkod` run by hand is not re-signed. The app runs the
  newest of `target/release`, `target/dev-daemon` and `target/debug`, so that
  build asks twice.
- Undo: delete "Nekko Agent Development" (certificate and key) in Keychain
  Access.

Waiting on a Keychain dialog no longer gets nekkod killed either way: it tells
the app (`NEKKOD_WAITING`), and the app holds its 30-second ready timeout
until the dialog is answered (`engine-process.ts`).

## Building signed locally

Only needed when debugging the signing config itself.

```bash
CSC_NAME="Nekko Labs LLC (3HM5598S99)" npm run dist -w @nekko-agent/desktop
```

`CSC_NAME` takes the certificate's **common name without the type prefix**.
Passing the full `Developer ID Application: ...` string fails with *"Please
remove prefix ... appropriate certificate will be chosen automatically"*.

That signs with the local keychain identity but does **not** notarize, so
`stapler validate` will fail on the result. That is expected; Gatekeeper on the
build machine still accepts it because the machine trusts the developer.
