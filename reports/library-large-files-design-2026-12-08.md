# Library on Nekko Cloud: 25 GB and files up to 2 GB

Technical and UX design, 2026-12-08. Issue [#4434](https://github.com/nekko-labs/nekko-agent/issues/4434), decision [0162](../docs/decisions/0162-large-library-files-are-sealed-in-chunks-and-stored-outside-the-database.md), screens in [nekko-designs/library-large-files-design.html](../nekko-designs/library-large-files-design.html). Nothing here is built yet.

## The ask

Philip, 2026-12-08: "let's up the storage cap. total library on paid can be 25gb. individual items can be up to 2gb. consider what technical design changes we need for the api to support this and the UX for showing progress bars, caching downloads, and chunking uploads, and processing on the backend thumbnails and previews."

## Where we are

| | Today | Asked |
| --- | --- | --- |
| Storage on Pro | 5 GB | 25 GB |
| Largest file whose contents sync | 8 MB | 2 GB |
| Largest sealed record | 16 MiB | unchanged for records |
| Where sealed bytes live | rows in Postgres (`sync_objects.blob`) | cannot stay there |
| How a file travels | one JSON request, base64, whole file in memory on both ends and in the service | cannot stay that way |
| Thumbnail | made by the desktop app, up to 200 KB, inside the sealed record | keep, and add previews |
| Other computers | copy every synced file automatically | cannot be automatic at 25 GB |
| Phones | Library layer landing now; contents arrive in the sync pull | fetch on open, with a cache |

Three things in the current design stop at about 16 MB and none of them can be stretched:

1. **The record is sealed in one piece.** AES-256-GCM over the whole plaintext means the whole file is in memory to seal it and to open it. A phone cannot hold 2 GB in memory, and neither can the service's 256 MB machine.
2. **The bytes are database rows.** Postgres is the most expensive place we have to keep bytes, every read and write of a row copies it through the API process, and a pull page is bounded at 8 MB.
3. **A push is one request.** A dropped connection at 1.9 GB starts again from zero.

## The design in one paragraph

A file's sealed record stays what it is today, small, and becomes a **manifest**: the file's details, its thumbnail, and for a file too big to carry inline, the key and shape of a **sealed file** stored beside it. The sealed file is the file's bytes sealed in 4 MiB chunks, each checkable and openable by itself, kept in object storage, uploaded in parts straight to the store with links the service signs, resumable part by part, and downloaded by byte range. The service counts the bytes and knows which record a sealed file hangs from, so it can enforce the plan and clean up, and it still cannot read a name, a type or a byte of contents. The computer that owns a file makes its thumbnail and preview, because nothing else can read it.

```mermaid
sequenceDiagram
  participant E as Engine on the computer
  participant A as Nekko Cloud API
  participant S as Object storage
  participant P as Phone or another computer
  E->>E: thumbnail and preview, seal the manifest
  E->>A: push manifest (thumbnail, "uploading")
  A-->>P: pull: the row appears, "Uploading from Desk"
  E->>A: POST /v1/sync/blobs (size)
  A-->>E: blob id, part size, part count
  loop each part, 3 at a time
    E->>A: POST /blobs/:id/parts
    A-->>E: signed PUT links
    E->>S: PUT sealed part
  end
  E->>A: POST /blobs/:id/complete
  E->>A: push manifest (content key, blob id)
  A-->>P: pull: the file can be opened
  P->>A: POST /blobs/:id/download
  A-->>P: signed GET link
  P->>S: GET with Range, chunk by chunk
  P->>P: check and open each chunk, write to disk
```

## 1. The record: a manifest that old builds still read

A `library` record stays `"v": 1`. A file small enough to travel inline is exactly today's record. A larger file leaves `data` out and adds `content`:

```json
{
  "v": 1,
  "file": { "deviceId": "…", "device": "Desk", "path": "/…/launch.mp4", "title": "Launch video",
            "kind": "video", "chat": "Launch", "modifiedAt": 1796700000000, "size": 1503238553,
            "media": { "durationMs": 184000, "width": 1920, "height": 1080 } },
  "thumb": "data:image/webp;base64,…",
  "content": { "format": 1, "blob": "<blob id>", "key": "<32 bytes, base64url>",
               "size": 1503238553, "chunk": 4194304, "digest": "<SHA-256 of the file>" },
  "preview": { "format": 1, "blob": "<blob id>", "key": "…", "size": 412000, "chunk": 4194304,
               "type": "image/webp" }
}
```

- **Old builds keep working.** A build that does not know `content` reads this as the thumbnail-only record it already understands (no `data`, a `thumb`): it lists the file with its thumbnail and says the contents are on the computer. That is today's behaviour for a file over 8 MB, so nothing gets worse on a device that has not updated. `[check in the build: the three parsers ignore unknown fields]`
- **While it uploads** the engine pushes the same record without `content` and with `"uploading": true`, so the row and thumbnail reach every device in seconds and say "Uploading from Desk". The second push, with `content`, is what makes it openable.
- **New kinds.** Library lists seven kinds today and none of them is a large file's kind. `video` (mp4, mov, m4v, webm, mkv) and `audio` (mp3, m4a, wav, flac, ogg) join them, and `data` grows to take the big data files agents write (parquet, jsonl, sqlite, zip). An older build ignores a kind it does not know, as it does now.
- **A fresh key for every version of a file.** `content.key` is 32 random bytes made for this upload and used for nothing else. A changed file is a new sealed file with a new key; nothing is ever rewritten in place.
- **Key rotation costs nothing.** When the account's keys rotate (a device removed), only the small manifest is sealed again under the new epoch. The 2 GB stays where it is. A removed device that had already opened the manifest had the file anyway; it can no longer ask the service for the bytes.
- **Inline limit.** The largest file that travels inline stays 8 MB until both phones read `content`, then drops (to about 256 KB) so that Postgres holds manifests and little else. The engine reads the limit from the service (`limits.inlineBytes`), never from a constant.

## 2. The sealed file: chunks that open by themselves

Format 1, `nekko-sync/v1 file`. Reference implementation in `crates/nekko-sync`, matched byte for byte by Swift and Kotlin and held to shared golden vectors, like records.

- **Plaintext**: the file's bytes, zero-padded to the Padmé length of its size (the rule records use). At these sizes Padmé adds at most about 3%. The true size is in the manifest.
- **Chunks**: the padded plaintext cut into 4 MiB chunks (the last one shorter). Each is sealed with AES-256-GCM into `ciphertext ‖ tag[16]`. The sealed file is the sealed chunks one after another and nothing else: no header, so chunk *i* starts at byte *i* × 4,194,320.
- **Key**: `HKDF-SHA256(ikm = content.key, salt = empty, info = "nekko-sync/v1 file")` to 32 bytes.
- **Nonce**: 7 zero bytes, the chunk's index as 4 bytes big-endian, and one last byte that is 1 for the final chunk and 0 otherwise (the STREAM construction). The key is used for one file only, so a nonce never repeats.
- **What that buys**: a chunk moved, repeated, dropped from the middle or taken from another file fails its tag; a file cut short has no final chunk and is refused; any chunk can be fetched and opened without the others, which is what resume, range download and seeking in a video need. The manifest's `digest` lets a device confirm the whole file once it is assembled, and lets the owning computer notice an unchanged file without sealing it again.
- **Limits**: a file is at most 2 GiB (2,147,483,648 bytes), so at most 512 chunks and a sealed file of 2 GiB plus 8,192 bytes. Sizes are 64-bit everywhere; a chunk index is 32-bit.
- **Memory**: sealing and opening hold one chunk at a time. Peak memory per transfer is a few chunks (parallel parts), not the file.

Why 4 MiB: small enough for a phone to hold a few in memory and for a seek to cost one fetch, large enough that a 2 GB file is 512 chunks and the tags add 8 KB. Two sealed chunks (8 MiB and 32 bytes) make one upload part, above the 5 MiB minimum every S3-compatible store sets for a multipart part.

## 3. The service

### Where the bytes go

Object storage with the S3 API, behind one small interface in the API (`BlobStore`: start an upload, sign a part, list parts, complete, abort, sign a read, delete, delete by prefix). Keys are `<account id>/<blob id>`, so removing an account's files is one prefix delete.

| | Storage, per GB a month | Download fees | Notes |
| --- | --- | --- | --- |
| **Tigris** (recommended) | $0.02 | none | Sold through Fly, where the API already runs; `fly storage create` sets the bucket and its secrets on the app |
| Cloudflare R2 | $0.015 | none | Cheapest; a second vendor and account; signed links work only on its S3 domain |
| AWS S3 | about $0.023 | charged per GB | Download fees make a 25 GB account that syncs to three devices cost more in transfer than in storage |

Prices as published on 2026-12-08 ([Tigris](https://www.tigrisdata.com/pricing), [R2](https://developers.cloudflare.com/r2/pricing/)). A full 25 GB account costs about $0.50 a month on Tigris and $0.38 on R2, with no charge for downloads on either; kept versions count inside the 25 GB, so that is the ceiling per account. The code is the same for any of them. **The choice of vendor, and creating the bucket, is Philip's.** It adds a subprocessor that holds customer data (sealed), so the subprocessors page, the privacy policy and the DPA change before it is turned on.

Without a store configured the service says so (`limits.fileBytes` equals the inline limit) and everything behaves as today, so the API can deploy before the bucket exists. For development, tests and a self-hosted service there is a second `BlobStore` that keeps sealed files in a folder and serves its own signed links from the API process, streaming to and from disk; clients cannot tell the difference.

### Routes

All under the sync guard that exists (signed in, a device that holds the keys for writes, the `library-cloud` switch). Bodies are JSON; no file bytes pass through the API.

| Route | What it does |
| --- | --- |
| `GET /v1/sync/status` (exists) | adds `limits: { inlineBytes, fileBytes, chunkBytes, partBytes }` and splits `usage` further: `files`, `versions`, `uploading` |
| `POST /v1/sync/blobs` `{ collection, objectId, size }` | Checks the plan, the 2 GiB limit and the space left, reserves `size`, starts the upload. Answers `{ id, partSize, parts, expiresAt }`. `413 too-large` with the limit, or `413 quota` with `limit` and `used` |
| `POST /v1/sync/blobs/:id/parts` `{ parts: [{ n, md5 }] }` | Up to 16 signed PUT links, good for 15 minutes, each fixed to its part number, length and checksum so the store refuses a damaged or oversized part |
| `GET /v1/sync/blobs/:id` | `{ state: "uploading" or "ready", size, parts, uploaded: [n], expiresAt }`, for resume after a restart |
| `POST /v1/sync/blobs/:id/complete` | Checks every part is there and the total is the size reserved, then closes the upload |
| `DELETE /v1/sync/blobs/:id` | Gives up an upload, or removes a finished one that no record names |
| `POST /v1/sync/push` (exists) | an object may add `blobs: [id]` (at most 4): each must be ready, the caller's, and made for this `objectId`. The link is recorded with the revision |
| `POST /v1/sync/blobs/:id/download` | A signed GET link, good for 10 minutes, that accepts `Range`. Only for a blob one of the caller's current or kept revisions names. Works on any plan, like every read |

A sealed file never changes once complete, so a client keeps what it has fetched for good and never asks whether it is still current: a new version is a new blob id.

### Counting and limits

- **Plans**: Pro 25 GB (from 5). Enterprise is 20 GB today, which would be less than Pro, so it becomes 25 GB a person too `[to confirm]`.
- **What counts**: sealed records, shares, sealed files a current or kept revision names, and uploads in progress (reserved when they start, so two computers cannot both pass the limit). One number, `used`, with the breakdown the Storage page already shows plus **Uploading**.
- **A file's size** is checked three times: when the upload starts (declared), by the store on each part (signed length), and when it completes (total).
- **Old versions never block a new one.** Replaced revisions are kept 30 days and count, so a 2 GB file saved five times could fill half a plan. When a new upload does not fit, the service first drops that same file's kept versions, oldest first, and only then answers "full". Other files' versions are never dropped silently; the Storage page offers **Clear older versions** with the size.
- **Uploads that stop**: an unfinished upload is kept 7 days from its last part, then abandoned and its reservation released. A finished sealed file no record names within 24 hours is deleted. The bucket also abandons unfinished multipart uploads after 8 days by its own rule, as a backstop.
- **Clean-up**: the six-hourly purge that already removes old revisions also removes sealed files no revision names any more, through a retry queue so a store error cannot leak bytes. "Delete everything synced" and closing the account delete the account's prefix.
- **Rate limits**: starting uploads and asking for links are limited per account with the sync routes. Downloads cost us nothing per byte on the recommended stores; a daily cap on signed links per account stops a leaked token being used as a file host.

### What the service learns

What it already knows about a record (opaque id, padded size, revision, time), and now also: the padded size of each sealed file, which opaque record id it hangs from, and when its parts arrived. Not the name, kind, path, chat, contents, thumbnail, preview, or any key. A signed link is a capability for one sealed file for ten minutes; what it serves is ciphertext.

### Schema (one migration)

- `sync_blobs (id, user_id, collection, object_id, bytes, part_bytes, parts, upload_id, state, created_at, touched_at, completed_at)`
- `sync_blob_refs (user_id, collection, object_id, revision, blob_id)`: which revisions, current and kept, name a blob
- `sync_blob_deletes (key, queued_at, attempts)`: the retry queue for the store
- `sync_usage` gains `blob_bytes` and `reserved_bytes`

## 4. The engine

Everything heavy happens in `nekkod`, as sync does today; the apps show state.

- **A transfer queue** with its own state on disk: for each transfer the blob id, the file's size and modified time when it started, the parts or chunks done, and the content key sealed with the account's sync keys. A restart, a sleep or a dropped connection resumes from the last finished part; a link that expired is asked for again.
- **Uploads**: wait until a file has stopped changing for 10 seconds (a video still rendering is not uploaded half-written), read it as a stream, seal chunk by chunk, send 3 parts at a time, retry a part with backoff. If the file changes mid-upload the upload is abandoned and queued again. Small files go ahead of large ones so a 2 GB upload never holds a document back. One large upload at a time.
- **Unchanged means not uploaded**: the engine remembers each file's digest. A file saved again unchanged uploads nothing, and a file moved or renamed pushes a new manifest that names the sealed file it already uploaded.
- **Downloads**: ranged, chunk-aligned, 3 at a time; each chunk is checked and opened as it lands and written at its place in a `.part` file with a record of which chunks are done; the finished file is cut to its true size, checked against the digest and renamed into place.
- **What a computer keeps of other computers' files**: files up to 32 MB copy automatically, which covers everything that is automatic today. A larger file shows its thumbnail and downloads when opened, or when someone chooses **Keep on this computer**. Opened large files that are not kept are a cache with a limit (10 GB by default, least recently opened leaves first), listed on the Storage page with **Clear**.
- **Status to the apps**: per file `{ state, doneBytes, totalBytes, reason }` with states `waiting`, `preparing`, `uploading`, `downloading`, `paused`, `retrying`, `failed`, `done`, sent at most four times a second, plus totals and a smoothed time left for the header.
- **Free disk**: a download checks the space first and refuses with the two numbers rather than filling the disk.

## 5. Thumbnails and previews

"Processing on the backend" cannot mean the service: it holds ciphertext and no key, and that is the promise. The backend that can read a file is the computer it is on, so that is where its thumbnail and preview are made, and they are sealed and uploaded like the file.

| Kind | Thumbnail (in the manifest, up to 200 KB) | Preview (its own small sealed file) | Extra details in the manifest |
| --- | --- | --- | --- |
| Image | 320 px | longest side 2048 px, WebP, when the original is over 2 MB | width, height |
| Video | a frame from 10% in | that frame at 1280 px | duration, width, height |
| Audio | waveform drawn small | none; 2,000 waveform peaks sit in the manifest | duration |
| PDF | first page | first page at 1600 px | page count |
| Design, page, document, diagram, data | as today | none (the file is small) | |
| Office | as today, when the desktop can draw one | none | |

- **Order**: thumbnail and preview first, then the file. A phone shows a sharp poster and the details seconds after the file is made, long before 2 GB has uploaded, and for many files the preview is all anyone opens.
- **Who makes them**: the desktop app, which already makes Library's thumbnails, using the decoders it ships with (Chromium's, for images, video frames and PDF pages). Nothing third-party is added. A computer with no app window (the Docker image, `computer serve`) uploads the file with its kind's glyph until the engine can draw images itself.
- **Not in this version: smaller copies of a video.** A phone plays the original, streamed by range, with the system's own player. Making a 720p copy needs a video encoder, which means shipping one (FFmpeg and x264 are LGPL or GPL, and H.264 has patent terms). That is a licence decision for Philip before any code, and it is listed as a question, not assumed.
- **Processing is visible**: a file being prepared says **Preparing** before **Uploading**, so a long hash or seal of a big file never looks like a stall.

## 6. What people see

Screens: [nekko-designs/library-large-files-design.html](../nekko-designs/library-large-files-design.html).

### On the computer that owns the file

- **The file's cloud** (the corner badge that exists) becomes a ring that fills while it uploads. Hover or focus gives one line: "Uploading, 412 MB of 1.4 GB, about 3 minutes left". States: Waiting, Preparing, Uploading, Paused, Waiting for a connection, Backed up, Not backed up (with the reason: larger than 2 GB, storage full, sync off here, unreadable).
- **The header** already says "Backing up N files". It gains the amount, "Backing up 3 files, 1.2 GB of 4.8 GB", and opens a short **transfers list**: each active file with its bar, Pause or Resume, and Cancel; finished ones leave by themselves. One Pause all.
- **Too big**: a file over 2 GB is listed, never uploaded, and says "Larger than 2 GB: stays on this computer".
- **Storage**: the Storage page's Nekko Cloud bar reads against 25 GB and adds **Uploading** to its parts. At 90% the Library header says how much is left; when full it says what stopped and offers **Clear older versions (6.1 GB)** when that would help, otherwise the plan page.

### On another computer

- A large file from another computer shows its thumbnail, "From Desk", its size and a cloud with a down arrow: **On Nekko Cloud, 1.4 GB**. Opening it starts the download in place with a bar, and it opens when ready; a video or sound file starts playing as soon as enough has arrived `[streaming is a later step; first version waits for the whole file]`.
- **Keep on this computer** in the file's menu downloads it and exempts it from the cache limit. **Remove download** gives the space back and leaves the row.
- Still uploading at its own computer: "Uploading from Desk", thumbnail only, no action.

### On the phones

- **The list never waits for a big file.** Rows, thumbnails and previews come with the sync. Contents of files over 8 MB are fetched when opened.
- **Opening**: the preview shows at once with the size and one button, **Download, 1.4 GB**. While it downloads: a bar, the amount, Pause, and it opens when done. It continues if the app is left (a system background transfer on iPhone, a visible notification on Android).
- **Mobile data**: over 100 MB on mobile data, the button asks first: "Download 1.4 GB on mobile data?" with **Download** and **Wait for Wi-Fi**. A setting, off by default, lets large files use mobile data without asking.
- **Not enough room**: "This iPhone has 600 MB free. This file needs 1.4 GB." No partial download is started.
- **What the phone keeps**: downloaded files are a cache, 2 GB by default (1, 2, 5 or 10 GB in the app's settings), least recently opened leaves first, and the newest opened file always stays even if it alone is over the limit. They live where the system may reclaim them when the phone is short of space, so the limit is a ceiling, not a reservation. **Keep on this phone** in a file's menu holds it outside the cache until removed. Signing out removes all of it.
- **Can't play it here**: a format the phone has no player for says so and offers Share and "Open on a computer".
- This replaces the 500 MB rule in the phones' Library spec, which could not hold one large file.

### Words

Everything says **Backed up**, **Uploading**, **Downloading**, **On Nekko Cloud**, **Kept on this phone**. Never "blob", "chunk", "part" or "sealed" in the interface.

## 7. Order of work

Each step is its own PR and leaves `main` working; nothing is visible until the `library-cloud` switch is on for an account and a store is configured.

1. **This design**: report, decision, spec, screens.
2. **Sealed-file format** in `crates/nekko-sync` with golden vectors, then Swift and Kotlin against the same vectors.
3. **Service**: the store interface with the folder store, the migration, the routes, counting, clean-up, the plan numbers. Tested on PGlite with the folder store.
4. **Engine**: transfer queue, chunked upload and download, the manifest's `content`, status events. Live test with two engines against the local service.
5. **Desktop and Local Web UI**: the ring, the transfers list, On Nekko Cloud files, Keep on this computer, Storage page.
6. **Phones**: read `content`, download on open, the cache, mobile data and space checks. Then the inline limit drops.
7. **Previews and the new kinds**: video, audio, PDF and image previews.
8. **The real store**: bucket, secrets, legal pages, then the switch for the team.
9. Later: play while downloading, sharing a large file by link, smaller video copies if the licence question is settled.

## 8. Questions for Philip

1. **Storage vendor**: Tigris (recommended, through Fly) or R2? Either way it is a new subprocessor, and I need your go-ahead to create the bucket.
2. **Enterprise**: 25 GB a person too, so it is never below Pro? Or a larger number?
3. **Where the bytes are kept**: one region near the API (US East) to start. Is an EU location needed before EU and UK sales open?
4. **Video copies for phones**: is shipping an encoder (LGPL or GPL, H.264 patent terms) acceptable, or do phones play originals only?
5. **Defaults**: 32 MB automatic on computers, 10 GB cache on computers, 2 GB cache on phones, ask above 100 MB on mobile data. Change any?
6. **Pricing page**: it says 5 GB and 20 GB. It should change when the store is live, not before.

## Risks

- **Three crypto implementations must agree.** Same answer as for records: one reference, shared vectors, device tests on the phones' own crypto providers.
- **We cannot look inside what we store.** 25 GB of private storage we cannot scan is the product's promise and also a hosting risk. Files reach only the owner's own devices (sharing stays at 10 MB), links last minutes, and limits are per account.
- **Cost is bounded per account** by the cap, and the stores recommended charge nothing for downloads.
- **Phones in the background** are the hardest part to get right (iPhone background transfers hand back whole files, so the sealed file is fetched first and opened in place, chunk by chunk, needing one spare chunk of room rather than a second copy).
