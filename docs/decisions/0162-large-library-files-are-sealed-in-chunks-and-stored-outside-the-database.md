---
status: proposed
date: 2026-12-08
---

# 0162. Large Library files are sealed in chunks and stored outside the database; the record becomes a manifest

## Context

Library on Nekko Cloud syncs a file's contents only up to 8 MB, inside one sealed
record of at most 16 MiB kept as a database row, and a paid plan holds 5 GB. The ask
(#4434) is 25 GB on a paid plan and files up to 2 GB, with progress, resumable
uploads, cached downloads, thumbnails and previews.

A record is sealed in one piece, so sealing or opening it needs the whole file in
memory; a push is one request, so a dropped connection starts over; and the bytes
pass through, and rest in, the most expensive store we have. None of the three
stretches to 2 GB. The full design is in
[the report](../../reports/library-large-files-design-2026-12-08.md).

## Decision

1. **The `library` record stays small and becomes a manifest.** It keeps `"v": 1`.
   A file too big to travel inline leaves `data` out and adds `content`: a blob id, a
   32-byte key made for that one upload, the size, the chunk size and a digest. A
   build that does not know `content` reads the record as the thumbnail-only record
   it already lists, so older devices lose nothing.
2. **The file itself is a sealed file in 4 MiB chunks** (`nekko-sync/v1 file`):
   AES-256-GCM per chunk under a key derived from the content key, the nonce carrying
   the chunk's index and a last-chunk flag, the plaintext padded with the rule
   records use. Any chunk opens alone; reordering, dropping and truncation fail.
3. **Sealed files live in S3-compatible object storage**, uploaded in parts and read
   by range through links the service signs. No file bytes pass through the API. The
   service is written against one interface with a folder-backed store for
   development, tests and self-hosting.
4. **The service links a sealed file to its record in the clear** (the opaque object
   id and revision), so it can count it against the plan, keep it for the 30 days a
   replaced revision is kept, and delete it when nothing names it.
5. **A new key per version, never the account's keys.** Key rotation seals the
   manifest again and leaves the sealed file alone.
6. **Thumbnails and previews are made by the computer that owns the file** and
   sealed like the file. The service never processes contents, because it cannot
   read them.
7. **Devices stop copying everything.** Small files still copy automatically; a
   large one downloads when opened or when kept on purpose, into a cache with a
   limit.
8. **Plans**: 25 GB on a paid plan, 2 GiB a file. Kept versions count, and a file's
   own kept versions are dropped before a new version of it is refused for space.

## Alternatives

- **Raise the record cap and keep rows.** Fails on memory at both ends and in the
  API, and on database cost.
- **Split a file into many ordinary records.** Resumable, and needs no new store,
  but 2 GB is 250 rows of 8 MB each pulled through the API as base64, and the bytes
  stay in Postgres.
- **Proxy uploads and downloads through the API.** One small machine would carry
  every byte twice; signed links carry none.
- **Seal sealed files with the account's record key.** Every rotation would mean
  sealing 25 GB again, on a device that may not have the files any more.
- **Convergent encryption for deduplication.** Tells the service when two accounts
  hold the same file. Refused; the engine avoids repeat uploads from its own digests
  instead.
- **Thumbnails made by the service.** Needs the key. Refused.

## Consequences

- A third wire format (records, wraps, sealed files) that Rust, Swift and Kotlin
  must agree on, held to shared vectors.
- The service learns each sealed file's padded size and which opaque record it
  belongs to.
- A storage vendor becomes a subprocessor holding sealed customer data: the
  subprocessors page, the privacy policy and the DPA change before it is turned on.
- The phones' 500 MB rule is replaced by a download-on-open cache
  ([phone Library](../../spec/phone/phone-library.md)).
- Open, for Philip: the vendor, the Enterprise number, the storage region, whether
  to ship a video encoder for smaller copies, and the default limits. Status stays
  `proposed` until those are answered.
