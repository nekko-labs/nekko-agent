# End-to-end encrypted sync

Nekko Cloud **Pro** and **Enterprise** sync your chats between your computers and phones. The sync is end-to-end encrypted: your devices lock every chat before it leaves them, and Nekko Cloud only ever stores the locked copy. Nekko Labs can't read your synced chats. We don't hold the keys, and nobody can make us produce something we don't have.

If you turn on **Help improve Nekko Agent** (off unless you turn it on), samples you share are encrypted too, with a key that never sits on any server, and carry nothing that ties them to your account.

> **Status (2026-10-22):** sign-in (Supabase Auth), the sync engine, Settings → Sync on the computer and the iPhone's screens are built and tested end to end against a local copy of Nekko Cloud, and the findings of an internal adversarial review are fixed. Sync stays off for users until the Supabase project is connected, Nekko Cloud is deployed with it, and an outside cryptography review is done. See [What's built](#whats-built).

## What Nekko Cloud can and can't see

| Nekko Cloud stores | Nekko Cloud never has |
| --- | --- |
| Your account email and plan | The text of any chat, title, prompt, reply or file |
| Each device's public key and the short name you gave it | Any key that can decrypt a chat |
| Encrypted records, their approximate size (padded), revision number and an opaque id | Which chat a record belongs to (ids are keyed hashes) |
| When a record last changed | Your recovery key |
| Encrypted donations, with the day they arrived | Who sent a donation, or their IP address |

## How it works

```mermaid
flowchart TB
  RK["Recovery key<br/>(256 bits, shown once,<br/>kept by you)"] -- wraps --> KR
  DK["Device keys<br/>(P-256, one per device;<br/>Secure Enclave on iPhone)"] -- wrap --> KR
  KR["Keyring for this key epoch<br/>record key ‖ id key (64 bytes)"]
  KR -- "HKDF(record key, fresh salt)" --> REC["One AES-256-GCM key per record"]
  KR -- "HMAC(id key, collection ‖ chat id)" --> OID["Opaque object id"]
  REC --> BLOB["Sealed blob<br/>(all Nekko Cloud keeps)"]
```

- **Keyring.** The first device you turn sync on with creates a random 64-byte keyring: a record key and an id key. It never leaves your devices unencrypted.
- **Records.** Each chat is stored as records (`chat`, `chat-part`, and later `prompt` and others). Every revision of a record gets its own AES-256-GCM key and nonce, derived with HKDF-SHA256 from the record key and a fresh 32-byte random salt, so no key is used twice and there is no limit on how many records one key can protect. The account, key epoch, record type, object id and revision are authenticated with it, so the server can't swap a record into another chat, another account, or roll it back to an older revision without the device noticing. The plaintext is padded (Padmé) to hide its exact length.
- **Object ids.** The server files a record under `HMAC-SHA256(id key, type ‖ chat id)`. Every one of your devices computes the same id; the server can't link it to a chat.
- **Devices.** Each device has its own P-256 key pair. On the iPhone the private key is created inside the Secure Enclave and never leaves it. The keyring is encrypted to each device's public key and **authenticated by the sending device's key**: ECIES (ephemeral ECDH, HKDF-SHA256, AES-256-GCM) with a second, static-static ECDH secret between the sender and the recipient mixed into the key, the shape of HPKE's Auth mode. The wrap names the account, key epoch, recipient and sender, so it can't be handed to another device, and only the sender could have made it.
- **Trust.** Each device holds one key epoch and that epoch's sealed account record, which lists the devices the account trusts. A device takes a newer epoch only from a wrap made by a device in that list, one epoch at a time, and only once the new epoch's own record lists it. Someone who can sign in to your account (with an emailed code, say) or who runs the server can't hand your devices a keyring of their own.
- **Adding a device.** Two ways. With the recovery key, the new device opens the current epoch itself. Or by approval: the new device shows a one-time **join code** (16 characters), and on a device that already syncs you choose Approve and type it. The code does two jobs. The new device published a tag of its key made with the code, so the approving device checks that the key Nekko Cloud shows is really the new device's (a key swapped in by anyone else fails). And the keyring is wrapped with a key derived from the code, so the new device knows the wrap came from someone you showed the code to. The code never reaches the server.
- **Removing a device.** Revoking a device cuts its sign-in and deletes its wrapped keyring. The device that removed it then starts a new **key epoch**: a new record key, wrapped only to the devices you kept, and seals every chat again under it: each remaining computer re-seals its own chats and its copies of other computers' chats, unchanged, so a removed computer's chats stay readable. Your devices ignore anything written under an older epoch and forget the old keyring, so the removed device can neither read what is written afterwards nor plant a change with the key it kept. Nekko Cloud only accepts writes under the newest epoch.
- **Recovery key.** When you turn sync on, you get a recovery key: 55 characters in groups of five, with a checksum that catches a typo. You save it (copy it, or save the printable recovery kit with a QR code), then type it back so we know it was saved right. The recovery key stands for a P-256 key pair; every key epoch's keyring is also sealed to its public half, so your devices never hold the recovery secret, yet a rotation after removing a device is still recoverable. If you lose every device, the recovery key on a new one gets your chats back; without it, nobody can, including us. There is deliberately no password option: a password-derived key could be guessed by whoever holds the encrypted keyring, and that is the server.
- **The account record.** Each key epoch has one more sealed record: the epoch number, the devices the account trusts, and the recovery key's public half. Only a holder of that epoch's keyring can write it, so the server can't slip a device of its own into the next key rotation, or swap the recovery key that new epochs are sealed to. A device refuses an account record that names another epoch or a different recovery key from the one it pinned, and never accepts an older revision of any record than one it has seen.

## Signing in the first time

Settings > Account > **Sign up or sign in** opens a short walkthrough: what Nekko Cloud is, then GitHub, Google, Apple or an emailed code, then a plan, then sync. On a Pro or Enterprise account the Sync step turns sync on for this computer and shows your recovery key to save, as above; an account that already syncs on another device is sent to add this computer instead. Later sign-ins on the same computer skip the opening page. The plan step compares Free, Pro and Enterprise, with the full list one click away. Until billing goes live, choosing Pro there runs a test checkout that shows the ways to pay where you are (cards, Apple Pay or Google Pay, Link, and local options such as ACH, SEPA debit, iDEAL, UPI or Pix): nothing is charged and your plan stays as it is.

After signing in on another computer, open Settings > Account > Sync. That computer needs the encryption key you already set up to read your synced chats. Choose **Approve from another device** if you can access one that already syncs. Otherwise choose **Use my recovery key**, paste the key, and choose **Unlock**. The button says **Checking recovery key…** until it finishes. If the check fails, correct the key and try again. This step unlocks encrypted sync; it does not verify your sign-in.

## Plans

- **Pro and Enterprise** can turn sync on. Without the blob store: 5 GB (Pro) and 20 GB (Enterprise) of encrypted storage. With the blob store: 25 GB per account (both plans), with Library files up to 2 GB each (#4434).
- **Free** keeps everything on your own devices, as today.
- **Downgrading never locks you out.** If a Pro plan ends, your devices can still download and decrypt what was synced, and you can delete it; only new uploads stop.
- **Delete everything synced** removes every record, keyring and device from Nekko Cloud at once. Your account stays, and your chats stay on your devices.
- **Delete account** (Settings > Account > Privacy and data) deletes your Nekko Cloud account itself: what's synced, your keys and devices, your sign-ins and any cloud computer. You type your account's email to confirm. Every device is signed out, and your chats stay on your devices; to remove those from a computer too, use **Settings > System > Delete everything** there.

## Help improve Nekko Agent (opt-in)

Off unless you turn it on, and turning it off changes no feature. When it is on:

1. You choose what to share (a chat, or a single reply you rated).
2. Your device removes secrets, email addresses, file paths and anything that looks like a key or token before anything else happens.
3. The sample is encrypted on your device to Nekko Labs' **research key**. Its private half is kept offline, never on a server, so the donation is ciphertext in Nekko Cloud's database just like your synced chats.
4. It is uploaded without your sign-in. Nekko Cloud doesn't record your account, device or IP address with it, and keeps only the day it arrived.
5. Your device keeps a delete token for each donation, so you can withdraw it later. Anything not withdrawn is deleted after 180 days.

## Threat model

| If someone… | They get |
| --- | --- |
| Copies Nekko Cloud's database | Ciphertext, padded sizes, opaque ids, device public keys, account emails and plans |
| Signs in to your account (gets an emailed code) | Your email and plan, the device list, and the power to delete what's synced. Not your chats: without a device your other devices trust, nothing they accept comes from them, and Nekko Cloud refuses key, device and data changes from a sign-in that hasn't proved it holds the current epoch's keyring |
| Runs a malicious Nekko Cloud | The same, plus the ability to withhold or delete records and to refuse service. It can't read, forge or relabel records, roll a device back to a revision it has seen, or get a key of its own trusted. See the limits below |
| Steals an unlocked device | That device's synced chats, until you revoke it from another device; then nothing new |
| Learns your recovery key | Everything synced, so keep it like a password manager's emergency kit |
| Obtains a donation | Nothing without the offline research key |

What is not hidden: how many records you have, roughly how big they are, when they change, how many times each chat has changed (its revision), device names, and which record is the account record.

**Limits, stated plainly** (from the internal review; the outside review is asked about each):

- **A malicious server colluding with a device you removed** can show your other devices different views (a fork). It can keep the rotation away from a device that hasn't seen it yet, so that device keeps writing under the old epoch the removed device can read, and it can serve a new device that restores with the recovery key an epoch the removed device made up. Devices that have seen the rotation refuse all of it. Stopping a forking server completely needs devices to cross-check what they have seen (fork consistency), which is future work.
- **The id key doesn't rotate.** A removed device can still compute the object ids of chats it knows, so it can tell when those chats change (not what changes).
- **Deleting is a server's power.** Nekko Cloud, or someone signed in to your account right after a fresh sign-in, can delete what's synced. Your devices keep their copies.

## Wire format

The reference implementation is `crates/nekko-sync`; `apps/ios/Protocol/Sources/NekkoProtocol/SyncCrypto.swift` and Android's `apps/android/protocol/src/main/kotlin/com/nekko/protocol/SyncCrypto.kt` match it byte for byte, and all three are tested against `crates/nekko-sync/tests/golden/sync-crypto.json` (Android on the JVM and, in `SealedBoxDeviceTest`, on the phone's own crypto providers). All binary values are base64url without padding.

| Blob | Layout | Key and nonce | Associated data |
| --- | --- | --- | --- |
| Record | `01 ‖ salt[32] ‖ ct ‖ tag[16]` | HKDF-SHA256(record key, salt, `nekko-sync/v1 record`) → 44 bytes | `nekko-sync/v1 record⏎account⏎keyId⏎collection⏎objectId⏎revision` |
| Device wrap | `01 ‖ ephemeral P-256 public[65] ‖ ct ‖ tag` | HKDF-SHA256(ikm = ECDH(ephemeral, recipient) x ‖ ECDH(sender, recipient) x, salt = ephemeral ‖ recipient public ‖ sender public, info = context) | context = `nekko-sync/v1 wrap⏎account⏎keyId⏎recipientId⏎senderId` |
| Join wrap | as a device wrap | HKDF-SHA256(ikm = ECDH(ephemeral, recipient) x ‖ psk, salt = ephemeral ‖ recipient public, info = context); psk = HKDF-SHA256(code, empty salt, `nekko-sync/v1 join-psk⏎account⏎deviceId`) | context = `nekko-sync/v1 join-wrap⏎account⏎keyId⏎deviceId` |
| Recovery wrap | as a device wrap, to the recovery public key, without a sender | HKDF-SHA256(ECDH x, ephemeral ‖ recovery public, context) | context = `nekko-sync/v1 recovery⏎account⏎keyId` |
| Donation | as a recovery wrap, to the research key | as a recovery wrap | context = `nekko-donation/v1⏎donationId` |
| Fleet descriptor | as a record (`01 ‖ salt[32] ‖ ct ‖ tag[16]`, at least 305 bytes) | as a record, with the **org keyring** | `nekko-sync/v1 record⏎org:orgId⏎orgKeyId⏎fleet⏎deviceId⏎revision` |
| Fleet connect block | as a record | as a record, with the **account keyring** | `nekko-sync/v1 fleet-connect⏎account⏎keyId⏎orgId⏎deviceId⏎revision` |
| Fleet HELLO proof | as a record | as a record, with the **account keyring** | `nekko-sync/v1 fleet-hello⏎account⏎keyId⏎deviceId` |
| Sealed file chunk (format 1, not yet used by any app) | `ct ‖ tag[16]`, chunks end to end with no header | key = HKDF-SHA256(ikm = the file's content key, salt = empty, `nekko-sync/v1 file`); nonce = `00×7 ‖ chunk index[4, big-endian] ‖ 01 for the last chunk, else 00` | `nekko-sync/v1 file⏎1⏎size` |

### Sealed files

`[Format implemented in crates/nekko-sync and pinned by vectors; nothing uploads or reads a sealed file yet. Design: decision 0162, #4434]` A Library file too big to travel inside a record is sealed in chunks that each open alone, so a file of up to 2 GiB streams in both directions, resumes at any chunk and can be read by range with one chunk in memory. The file's bytes are zero-padded to the Padmé length of its size (at least 256 bytes) and cut into 4 MiB chunks, the last one shorter; each chunk is sealed with AES-256-GCM, and the sealed file is the sealed chunks one after another, so sealed chunk *i* starts at byte *i* × 4,194,320. The content key is 32 random bytes made for one upload and kept in the file's sealed `library` record; it seals nothing else, so a nonce never repeats, and rotating the account's keys seals the record again without touching the file. The chunk index and the last-chunk flag in the nonce mean a chunk that is moved, repeated or taken from another file fails its tag and a file cut short has no last chunk; the size in the associated data ties every chunk to the shape the record states. The reference code is `seal_file_chunk` / `open_file_chunk` and `FileShape` in `crates/nekko-sync`, and `tests/golden/sync-file.json` holds the vectors (each sealed chunk's SHA-256 for files up to 10 MB, whose bytes are `i mod 251` at offset `i`, and the layout of files up to the limit); the Rust test also seals every vector chunk with the cipher directly from the layout above. Swift and Kotlin implementations are not written yet.

A record blob is `version ‖ salt[32] ‖ ciphertext ‖ tag[16]`. Version 1 seals the plaintext. Version 2 seals the raw deflate (RFC 1951) of it and appends `⏎codec⏎deflate` to the associated data, so the version byte cannot be changed without failing the tag; a record opens to at most 16,000,000 bytes, deflated or not. Only `chat` records are ever deflated, and only when every device in the account record lists `z1`. Deflate output is not the same across implementations, so `tests/golden/sync-compressed.json` holds records each of Rust and Swift made and each must open both. Compression happens before sealing, on the device, so Nekko Cloud still sees only ciphertext; what it can learn changes from a chat's length to its compressed length, in the same Padmé buckets, and no attacker-chosen text is compressed together with a secret in one record, so the compression-ratio attacks (CRIME, BREACH) do not apply.

Record and donation plaintext is framed as a 4-byte big-endian length and the bytes, zero-padded to the Padmé size of the frame (at least 256 bytes). The keyring is `record key[32] ‖ id key[32]`. Object ids are `base64url(HMAC-SHA256(id key, "nekko-sync/v1 object⏎" ‖ collection ‖ "⏎" ‖ localId))`. The recovery key text is Crockford base32 of `key[32] ‖ SHA-256(key)[0..2]`, in groups of five. Its P-256 key pair is the first valid scalar among `HKDF-SHA256(recovery key, salt = empty, info = "nekko-sync/v1 recovery-key" ‖ counter)` for counter = 0, 1, …. The join code is 10 random bytes as 16 Crockford base32 characters in groups of four; the tag a joining device publishes is `HMAC-SHA256(HKDF-SHA256(code, empty salt, "nekko-sync/v1 join-tag"), account ‖ "⏎" ‖ public key)`. Typed codes and recovery keys are read as ASCII only. The account record of epoch *n* is the `account` collection with local id `epoch-n`: `{"v":2,"epoch":n,"recoveryPublic":…,"devices":[{"id","publicKey","label","caps"?}],"compressed"?}`; `caps` is a list of what the device can do beyond the base format (`"z1"`: it opens deflated records) and `compressed` is true once a device has sealed one ([decision 0124](https://github.com/nekko-labs/nekko-brain/blob/main/products/nekko-agent/decisions/0124-compress-chat-records-before-sealing.md)); an older build ignores both. The org-key record is the `org-key` collection with local id `orgId:orgKeyId`: `{"v":1,"orgId","orgKeyId","orgName","keyring":base64url(64 bytes)}`, sealed with the account keyring like a chat. A fleet descriptor is the record envelope under an org keyring, with the organization standing in for the account in the associated data and the publishing device's id standing in for the object id (ids of 64 characters or fewer made of letters, digits, `-` and `_`, so none can carry a separator); its plaintext is `{"v":1,"deviceId","accountId","name","os":"windows|macos|linux","arch","appVersion","models":[{"id","label","runtime","sizeBytes?"}],"hostKey":base64url(device P-256 public key),"publishedAt":RFC 3339}`. The reference code is `seal_descriptor` / `open_descriptor` in `crates/nekko-sync`, pinned by a test vector that an independent Node implementation also produced.

### Choices and alternatives

- **AES-256-GCM with a derived key per record** rather than XChaCha20-Poly1305: CryptoKit, Android and WebCrypto all have AES-GCM with hardware support, none of them have XChaCha. Deriving a fresh key per record from a 32-byte salt removes GCM's random-nonce limit.
- **P-256** rather than X25519: the iPhone's Secure Enclave only does P-256, and Android before API 31 has no X25519.
- **Hand-rolled ECIES** rather than HPKE (RFC 9180): CryptoKit has HPKE from iOS 17, but Node and the RustCrypto stack used here don't ship it yet. Device wraps follow HPKE's Auth mode in spirit (ephemeral and static-static ECDH, all public keys in the KDF, the context as associated data), join wraps its PSK mode, and recovery wraps and donations its base mode. Moving to HPKE is a version bump (`01` → `02`).
- **Authenticated wraps** rather than signatures: the Secure Enclave key is a key-agreement key, and a static-static ECDH secret authenticates the sender to the one recipient without a second key per device.
- **A typed join code** rather than comparing fingerprints on two screens: comparing only checked the new device's key, one way, and only if the user looked closely. The code checks both ways and can't be skipped.
- **Whole-record last-writer conflicts with revisions** rather than a CRDT: the server enforces `revision = previous + 1`, a losing device pulls, merges in plaintext and pushes again. Transcripts are append-only, so merges are rare.
- **No server-side search.** Search runs on your devices over decrypted chats. Encrypted search schemes leak access patterns and weren't worth that.

## Organizations and the computer list

An organization (Nekko Labs, say) owns a list of computers its members see. The first use is discovery: which computers are shared with the org and which local models each can serve. Opening a chat on one of **your own** listed computers is described under "Connecting to your own computer" below; another member's computer can't be opened. The list follows the same rule as the account's own fleet ([decision 0066](https://github.com/nekko-labs/nekko-brain/blob/main/products/nekko-agent/decisions/0066-account-fleet-reuses-encrypted-account-trust.md)): signing in is not enough, so a signed-in but locked device lists nothing.

- **The org keyring.** Each org has its own keyring (64 random bytes, the same shape as the account keyring) per **org-key epoch** (1, 2, ...). Nekko Cloud stores only the epoch number, never key material. The device that creates the org makes epoch 1; an owner or admin device makes the next one when a member is removed or when one of the account's devices is revoked. Whichever device writes an epoch's `org-key` record first wins, and a device that loses that race uses the winner's key.
- **Within one account.** The org keyring is stored as an ordinary sealed record of the account (`org-key`, local id `orgId:orgKeyId`), sealed with the account keyring exactly like a chat, so every unlocked device of the account can fetch it with the account's own object route. **It syncs whether or not chat sync is on:** an org key is not a transcript, and sharing a computer with an org is a separate consent from uploading chats. Each device also keeps the org keyring in its OS keystore (`org-keyring:orgId:orgKeyId`). When the account rotates its key epoch (a device was revoked), the device that did it writes the org-key records again under the new epoch.
- **Descriptors.** A computer that is sharing with an org seals a small descriptor (its name, OS, app version, the local models it can serve, and its device public key) under the org keyring and publishes it. The associated data names the org, the org-key epoch, the publishing device and the fleet revision, so Nekko Cloud can't show one computer's descriptor as another's, in another org, under another epoch, or roll it back. Models are the ones installed in the local model library only: never a cloud provider's models, and never a URL, port, path, token or room secret. Nekko Cloud sees ciphertext, the org id, the device id, the epoch, the revision and when it last heard from the computer.
- **Reading.** A reader checks the associated data, and drops a descriptor that doesn't open, is below a revision already seen for that device (a rollback), or names a different device or account than the row Nekko Cloud sent. What it drops is counted, not shown. Descriptors from older org-key epochs are ignored.
- **Your own computers are verified.** For a descriptor from the reader's own account, the reader also checks that the descriptor's device key is the one the account record (which only a holder of the account keyring can write) lists for that device, and marks it verified.
- **Sharing is off until the computer's owner turns it on, per org.** While on, the computer renews its lease every 30 seconds and publishes again when its name or models change. It withdraws when sharing is turned off, on sign-out, when another account signs in, and when the device is forgotten. An org's list never includes a computer that was revoked or whose org-key epoch is old.

**Stated limit: any holder of the org key can author a descriptor.** Descriptors are sealed with a key all key holders share, not signed. A key holder can't pass a descriptor off as another account's or device's row (the reader checks it names the account and device Nekko Cloud says published it), but it can say anything else about itself. In v1 every key holder is an org member who got the key from a trusted device, so the list is as trustworthy as the org's members. For the reader's own computers the host-key check above closes this. Signed descriptors, which would let a reader verify any member's computer, are future work and need members to publish verified device keys.

**Handing the key to another member's account is designed, not built.** Today the org key reaches only the devices of the account that made it. The deferred design: after the invitee accepts, the inviter shows a one-time 16-character code; the invitee's device publishes a join tag made with it, and the inviter's device wraps the org keyring to the invitee's device with the existing PSK-mode join wrap (context `nekko-org/v1 join-wrap⏎orgId⏎orgKeyId⏎deviceId`); the invitee's device stores the key as its own `org-key` record. The code never reaches the server, as when adding a device. Until then a member without the key sees the org and its members, and "Computers need the org key, ask an admin": it can't read the list and can't publish.

**Rotation.** Removing a member, or revoking one of the account's devices, moves the org to the next epoch. A key-holding owner or admin device makes the next keyring, writes its `org-key` record, advances the epoch at Nekko Cloud, and publishes its own descriptor again; the account's other sharing devices find the epoch moved on their next beat, fetch the new key and publish again. Nekko Cloud hides descriptors from older epochs the moment the epoch moves.

### Connecting to your own computer in an org's list

[Decision 0102](https://github.com/nekko-labs/nekko-brain/blob/main/products/nekko-agent/decisions/0102-fleet-links-open-on-the-account-keys.md). A computer of your own account that you see in an org's list can be opened from your desktop with no pairing code. Nothing new is trusted: a device that holds the account's current keys is a device the account already trusts.

- **The connect block.** While remote access is on, a sharing computer adds `connect: {keyId, blob}` to its descriptor. The blob is the record envelope under the **account** keyring of epoch `keyId`, not the org keyring, with the associated data above. Its plaintext is `{"v":1,"orgId","routes":[ws:// or wss:// relay addresses, at most 4],"room","secret","hostKey"}`: how to reach the computer's relay agent, including the room secret. Only the account's own unlocked devices can open it; another member who holds the org key sees the descriptor but not the block. A reader opens it only for a descriptor from its own account that it verified against the account record. Readers from before this ignore the field.
- **The HELLO proof.** Connecting runs the ordinary protocol-6 handshake: the computer's challenge signed with the host key the device pins from the block, a one-use key exchange, and a HELLO signed with a fresh HELLO key. The HELLO also carries `fleet: {v:1, accountId, keyId, deviceId, proof}`, where `proof` is the record envelope under the account keyring of the current epoch, with the associated data above, over `{"v":1,"orgId","room","challenge","hostEph","clientEph","helloKey"}`. The computer opens it with its own keyring of the same epoch and compares every field with the handshake it ran, so a proof is good for one exchange only.
- **The computer's check, from local state.** Signed in and unlocked; the same account; the proof's epoch is the computer's current epoch; the device is in the current account record; and the computer is sharing with that org. The device is let in under the id `fleet:<deviceId>`, which no pairing can take, with its HELLO key as its Change key, and it is never written to the paired-device registry. The same phone access policy and step-up checks apply to it as to a paired computer.
- **Revocation cuts live links.** The computer checks every fleet device again on each account change and every 15 seconds. Signing out, locking, a new key epoch (revoking any device rotates it), the device leaving the account record, or sharing turned off for that org kicks the live connection, not only the listing. On the connecting desktop, signing out or locking drops its fleet links.
- **Stated limit.** The proof shows a holder of the account's current keyring, and every such holder is a trusted device of the account, so one trusted device could claim to be another of the same account. That is no more than each of them can already do with the account's data. Another member's account cannot connect: v1 is one account only, and handing the org key to another member is not built either.

## Signing in

Supabase Auth proves who you are; Nekko Cloud keeps the account. The app signs in to Supabase with an emailed 6-digit code, or with Apple, GitHub or Google in the browser (PKCE; the computer listens on a loopback port for the redirect, the iPhone uses `nekko-agent://cloud-callback`). It trades the Supabase access token once, at `POST /v1/auth/session`, for this device's own Nekko Cloud token, and drops the Supabase session. Nekko Cloud checks the token against the project's published keys (JWKS), its issuer, audience and expiry, and refuses anonymous users. An existing account (a beta signup's, say) is linked by email only when Supabase vouches for the email. A device token lasts 180 days from its last use; signing out revokes it, and signing in again binds the new token to the same device, so removing the device always ends it. The loopback page shows no text from the request, and a request without a code that PKCE accepts doesn't end the wait.

Where the keys live: on a Mac, the Keychain; on Windows, Credential Manager; on Linux, a file only your user can read (like the app's other sign-ins); on the iPhone, a Secure Enclave key-agreement key plus the Keychain (this device only).

## What syncs

Every chat, except incognito chats (never) and chats you turned **Sync** off for (the switch beside the message box, shown while this computer syncs). Pictures in a chat (pasted, attached or made by a tool) travel as their own sealed `picture` records, named by a hash of their bytes, so a chat's record stays mostly text and a picture used in several chats goes up once ([decision 0120](https://github.com/nekko-labs/nekko-brain/blob/main/products/nekko-agent/decisions/0120-chat-pictures-sync-as-their-own-records.md)). Your other computers show them in the chat; one still on its way shows as *Picture on its way*. A picture over 8 MB, and any other inline file, is left out (a short note stands in), and a chat synced before pictures synced is sent again with its pictures once its computer updates; a chat whose text is over 16 MB isn't synced and Settings says how many (long agent sessions run to a few MB, mostly tool output). Each chat belongs to the computer it was started on ([decision 0112](https://github.com/nekko-labs/nekko-brain/blob/main/products/nekko-agent/decisions/0112-each-chat-belongs-to-the-computer-that-started-it.md)): its record names that computer (`home: { deviceId, device }`, inside the sealed record), and only that computer changes it in Nekko Cloud. Your other computers list it, named by its computer on its card, as a read-only copy; **Continue here** forks it into a chat of the computer you are on. A copy keeps how you arranged it there (pinned, order, archived), and removing a copy removes it from that computer only. A chat a reply is being written in is never overwritten from the cloud. Deleting a chat on its own computer deletes it on your other devices. The iPhone reads synced chats (they stay readable offline) but doesn't change them.

**Library files** (while the `library-cloud` switch is on for the account, #2748): each file Library lists on a computer, up to 8 MB, is a sealed `library` record, sealed with the account keyring exactly like a chat. Its local id is the computer's device id and the file's path there (`deviceId⏎path`), so two computers never write the same record and an opened record must hash back to the object id it came under. The plaintext is `{"v":1,"file":{"deviceId","device","path","title","kind","chat","modifiedAt","size"},"data":base64url}`, or the tombstone `{"v":1,"deleted":true,"deletedAt","deviceId","path"}` once the file is gone from that computer's disk (a file Library merely stops listing stays synced). Another computer keeps a read-only copy under its cloud folder, filed by a keyed digest of the source computer and folder, never by a name from the record; the copies go with the sync keys. Nekko Cloud keeps each replaced revision of a `library` record for 30 days ([Library on Nekko Cloud](../spec/platform/library-on-nekko-cloud.md)).

**Settings and look** (#4335; the profile's settings since 2026-12-31): one sealed `prefs` record per field, plaintext `{"field","value"}`, `value` null when the field is back at its default. The look's fields are `pieces`, `theme`, `nav`, `placements`, `fleetCanvas`, `composerStyle` and `agentsView`: which pieces of the interface show, the theme (mode, preset, accents, font names, text size), the side bar's order and optional views, where surfaces were moved, and how the message box and open chats are drawn. A setting's field is `setting:<key>`, for the keys listed in `SETTINGS` (`crates/nekko-cloud/src/prefs.rs`), each checked against its kind both ways; they include what you wrote about yourself and your instructions for agents. Never chats, folders, keys, sign-ins, machine names, or a setting that decides what agents may do. The newest change of a field wins. They sync whenever sync is on: no switch leaves them out and no field can be kept on one computer. A computer that joins takes the profile's values. (Spending caps stay a choice for each computer.)

**Not end-to-end encrypted:** the profile's name, colour and icon (`look`) are kept readable with the account, like the setup answers, so every signed-in device shows them on any plan.

**How a computer is reached** (decision 0128): while remote access is on, each computer keeps one sealed `reach` record, local id its own device id, plaintext `{"v":1,"deviceId","name","routes","room","secret","hostKey"}` (every relay its room is on, main first, at most four), and the tombstone `{"v":1,"deleted":true,"deviceId"}` once remote access is off or the owner turned account devices off. It is written whatever the per-kind switches say, as org keys are. A phone of the account reads it to reach the computer without pairing, then proves itself in the HELLO with the fleet proof (an empty `orgId`, sealed under the account keyring). Nekko Cloud stores only the sealed blob, and holding the room secret alone admits no one.

## Locked out?

No company that runs real end-to-end encryption keeps a key it can use on its own. They combine a key you keep, your other devices, a trusted contact, a PIN held in tamper-proof hardware that erases after a few wrong guesses, or (for businesses) an admin key. The research is in [reports/e2ee-lockout-recovery-2026-10-22.md](https://github.com/nekko-labs/nekko-brain/blob/main/products/nekko-agent/reports/e2ee-lockout-recovery-2026-10-22.md). Nekko Agent does the first two today, with the recovery kit, the confirm step and the prompt to add a second device. The next options (a recovery contact, a Team admin key, PIN recovery in an enclave) are open decisions.

## Nekko Cloud API

All sync routes take `Authorization: Bearer nk_…`. Writes answer `402 {"error":"plan-required"}` on the Free plan.

| Sign-in route | What it does |
| --- | --- |
| `GET /v1/auth/config` | The Supabase project URL and its public anon key |
| `POST /v1/auth/session` `{accessToken, label}` | A Supabase access token for this device's token and the account (30 per IP per minute) |
| `GET /v1/auth/me` | The account and plan |
| `DELETE /v1/auth/session` | Sign this device out |

| Route | What it does |
| --- | --- |
"Holds the keys" below means the token is bound to a live device that has a wrap of the current epoch, **and** the token has shown the epoch proof for it. The epoch proof is `HKDF-SHA256(ikm = the 64-byte keyring, salt = empty, info = "nekko-sync-epoch-proof/v1\n" ‖ keyId)`, 32 bytes (`epoch_proof` in `crates/nekko-sync`, `SyncCrypto.epochProof` on the iPhone, held to the same bytes by the shared vectors). Only a holder of the keyring can compute it; Nekko Cloud keeps only its SHA-256 per epoch, compares in constant time, and can derive no key from it. The device that starts an epoch sends it with the keyring, a device that restored with the recovery key sends it with its own wrap, and any other device sends it once per sign-in and epoch to `POST /v1/sync/keyrings/:keyId/proof`. A wrap row or a registered public key alone never counts, so a sign-in that holds no keys can't change keys, devices or data. Nekko Cloud checks this to stop someone who can only sign in; the devices' own checks are what stop a malicious server.

| Route | What it does |
| --- | --- |
| `GET /v1/sync/state` | Plan, whether it can write, this device, the current key epoch, devices (with any join tag), storage used |
| `POST /v1/sync/devices` `{publicKey, label, joinTag?}` | Register this device's public key; the token becomes this device's. The same key again binds a new sign-in's token to it |
| `DELETE /v1/sync/devices/:id` | Revoke a device: its tokens and wraps go; then rotate. Holds the keys, or removes itself while it has no wrap of the current epoch (still waiting to join) |
| `PUT /v1/sync/keyrings/:keyId` `{recoveryWrap, proof, wraps[]}` | Start key epoch `keyId` (must be the next one), storing the hash of its epoch proof; the calling token holds the keys of the new epoch. The first from a registered device wrapping to itself; later ones only from a device holding the keys |
| `PUT /v1/sync/keyrings/:keyId/wraps/:deviceId` `{wrap, proof?}` | Add a wrap to the current epoch: for an approved device (holds the keys), or to itself after a restore with the epoch's proof (which then counts the token as holding the keys). Never over an existing wrap |
| `POST /v1/sync/keyrings/:keyId/proof` `{proof}` | Show the current epoch's proof: `204` and the token holds the keys (with its device's wrap); `403 bad-proof` on a mismatch, `409` for an older epoch |
| `GET /v1/sync/keyrings/:keyId` | The recovery wrap, and this device's wrap |
| `POST /v1/sync/push` `{objects[], blobs?[]}` | Up to 200 sealed revisions; optional `blobs` (1-4 ready blob ids) for `library` only; per object `ok`, `conflict` or `stale-key`. Holds the keys |
| `GET /v1/sync/pull?since=&limit=` | Changes after a sequence number, oldest first |
| `GET /v1/sync/objects/:collection/:objectId` | One object, out of order (a new epoch's account record) |
| `DELETE /v1/sync` | Delete everything synced. Holds the keys, or signed in within the last 10 minutes |
| `POST /v1/donations` `{id, blob, deleteHash}` | Unauthenticated; not logged |
| `DELETE /v1/donations/:id` with `x-delete-token` | Withdraw a donation |

**Sealed-file storage** (requires the blob store and the `library-cloud` feature flag; requires a paid plan and a keyed device; `503 blob-store-unavailable` when no store is configured):

| Route | What it does |
| --- | --- |
| `POST /v1/sync/blobs` `{collection, objectId, size}` | Start a multipart upload for a sealed file (up to 2 GB) in the `library` collection. Returns `{id, parts, partSize, expiresAt}`. Each part is at most 8,388,640 bytes; the last may be smaller. Reserves `size` bytes against the account's quota. |
| `POST /v1/sync/blobs/:id/parts` `{parts[{n, md5}]}` | Sign upload URLs for the named parts. Returns `{links[{n, url, expiresAt}]}`. The URL is a short-lived signed token; the client PUTs the bytes directly to it. |
| `GET /v1/sync/blobs/:id` | Resume status: `{state, uploaded[]}`, where `uploaded` is the list of part numbers already received. |
| `POST /v1/sync/blobs/:id/complete` `{parts[{n, etag}]}` | Complete the upload. All parts must be present. Idempotent if already complete. Moves `size` bytes from reserved to blob quota. |
| `DELETE /v1/sync/blobs/:id` | Abort an in-progress upload and release its reservation. |
| `POST /v1/sync/blobs/:id/download` | Get a short-lived signed read URL for a blob the caller's account has referenced in a pushed revision. Returns `{url, expiresAt}`. |
| `PUT /v1/store/parts?token=…` | (FolderBlobStore only) Receive one sealed part; streams bytes to disk, verifies byte count and MD5. Returns `{etag}`. |
| `GET /v1/store/read?token=…` | (FolderBlobStore only) Stream a sealed file; supports `Range` with `206`. |

The `state` field on `GET /v1/sync/state` gains `limits.fileBytes` (the maximum file size the service accepts for blobs; `INLINE_BYTES` = 8 MB when no store is configured, 2 GB with one) and `usage.parts.{files, uploading}` (committed blob bytes and in-progress reserved bytes, respectively).

## What's built

- [x] Encryption format and reference implementation (`crates/nekko-sync`), with tests for tampering, relabelling, rollback, rotation, wrong devices and recovery-key typos; vectors cross-checked against Node's `crypto`.
- [x] Nekko Cloud: Supabase sign-in, device tokens, the storage API, Pro and Enterprise gating, quotas, revocation, delete everything, anonymous donations (`apps/nekko-agent-api`), and `npm run dev:local`, the whole service with a stand-in Supabase on one machine.
- [x] Sealed-file storage for Library blobs up to 2 GB on paid plans (#4434, service side): multipart upload routes, signed upload and download URLs (HMAC-SHA256), quota accounting (25 GB per account when a store is configured), old-revision freeing before a quota refusal, async deletion retry queue, and purge-job integration. `FolderBlobStore` streams bytes to/from disk with no full-body buffer; a real S3-compatible store can drop in by implementing the `BlobStore` interface. No client uses these routes yet.
- [x] The sync engine (`crates/nekko-cloud`) in nekkod, tested with three devices against the local service (`tests/live.rs`): sign-in, turn on, recovery-key restore, approval by join code, edits both ways, revoke, rotate and seal again, deletes, and no plaintext on the server. `tests/attacks.rs` runs the internal review's attacks through a proxy that rewrites the server's answers: a keyring from an untrusted key, a swapped key at approval, a lowered rollback guard and a replayed revision, writes under an old epoch, and a withheld account record. Each is refused.
- [x] An internal adversarial review ([reports/crypto-review-internal-2026-10-22.md](https://github.com/nekko-labs/nekko-brain/blob/main/products/nekko-agent/reports/crypto-review-internal-2026-10-22.md)) and its fixes ([decision 0008](https://github.com/nekko-labs/nekko-brain/blob/main/products/nekko-agent/decisions/0008-authenticated-wraps-and-join-codes.md)).
- [x] Settings → Sync and the sign-in screen on the computer, with the animated sync picture, the recovery key and kit, devices, approve and remove.
- [x] The iPhone: sign-in, join by recovery key or approval, approve a computer, read synced chats offline (`CloudSync` tests on an in-memory server; screens built on macOS CI).
- [x] The offline research-key tooling and runbook ([research-key-ceremony.md](research-key-ceremony.md)).
- [x] Organizations in the engine (`crates/nekko-cloud`, `crates/nekko-sync`): the org keyring as an account record, descriptors with the associated-data binding above, the sharing loop, key rotation, and tests for tampering, rollback, a wrong org, epoch or device, and verified own computers. `tests/live_orgs.rs` runs it against the local service: two devices of one account with chat sync off, listing, republishing, withdrawal, revoking a device and removing a member.
- [x] Opening your own computer from an org's list (decision 0102): the connect block, the HELLO proof and the computer's check, in `crates/nekko-sync` (`fleet_link.rs`), `crates/nekko-cloud` (`fleet_link.rs`) and `crates/nekko-remote` (`fleet.rs`). `tests/live_fleet_connect.rs` runs two devices of one account against the local service with a real relay agent and client: a chat turn through the link, a replayed or misbound proof refused, and the live link cut when sharing is turned off and when the connecting device is revoked.
- [ ] Handing the org key to another member's account (designed above, not built).
- [ ] Connect the Supabase project and deploy Nekko Cloud with it (settings in `apps/nekko-agent-api/README.md`).
- [ ] Stripe plans into `users.plan`.
- [ ] Generate the research key offline, pin it, and build donation redaction and sharing.
- [ ] Android: the crypto is ported and held to the shared vectors, and `CloudSync` (sign-in, join by recovery key or approval, approve a computer, epoch moves, read synced chats) passes the iPhone's tests on an in-memory server (#2835, 2026-11-26). The screens (Settings → Nekko Cloud) shipped 2026-11-29; the device key is an Android Keystore agreement key from API 31 and a software key sealed by the Keystore below that.
- [ ] The outside cryptography review ([scope and RFP](https://github.com/nekko-labs/nekko-brain/blob/main/products/nekko-agent/reports/crypto-review-scope-2026-10-22.md)) before sync is switched on for anyone.
