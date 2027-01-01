//! The shared vectors for sealed files in `golden/sync-file.json` (decision 0162).
//! The phones' implementations are held to the same file. A chunk is 4 MiB, so a
//! vector gives each sealed chunk's SHA-256 rather than its bytes; the shortest
//! file is also given whole. The file's bytes are a pattern anyone can make:
//! the byte at offset `i` is `i mod 251`.
//!
//! `UPDATE_GOLDEN=1 cargo test -p nekko-sync --test file_golden` rewrites the
//! file, which only a deliberate format change should ever need.

use aes_gcm::aead::{Aead, KeyInit, Payload};
use nekko_sync::*;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

fn pattern(offset: u64, len: usize) -> Vec<u8> {
    (0..len as u64).map(|i| ((offset + i) % 251) as u8).collect()
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

const SHAPES: [u64; 12] = [
    0,
    1,
    256,
    257,
    4_194_303,
    4_194_304,
    4_194_305,
    10_000_000,
    1_073_741_825,
    1_503_238_553,
    2_147_483_647,
    2_147_483_648,
];
const SEALED: [u64; 6] = [0, 5, 300, 4_194_304, 4_194_305, 10_000_000];

fn vectors() -> Value {
    let key_bytes: [u8; 32] = Sha256::digest(b"file-key").into();
    let key = FileKey::from_bytes(&key_bytes).unwrap();
    // The chunk key, worked out here with the hkdf crate rather than taken from the code under test.
    let mut chunk_key = [0u8; 32];
    hkdf::Hkdf::<Sha256>::new(None, &key_bytes).expand(b"nekko-sync/v1 file", &mut chunk_key).unwrap();

    let shapes: Vec<Value> = SHAPES
        .iter()
        .map(|&size| {
            let s = FileShape::new(size).unwrap();
            let last = s.chunks() - 1;
            json!({
                "size": size, "chunks": s.chunks(), "sealedLength": s.sealed_len(),
                "lastChunk": { "index": last, "sealedOffset": s.sealed_range(last).unwrap().0, "sealedLength": s.sealed_range(last).unwrap().1,
                               "fileOffset": s.file_range(last).unwrap().0, "fileLength": s.file_range(last).unwrap().1 },
            })
        })
        .collect();

    let files: Vec<Value> = SEALED
        .iter()
        .map(|&size| {
            let s = FileShape::new(size).unwrap();
            let aad = format!("nekko-sync/v1 file\n1\n{size}");
            let mut whole = Vec::new();
            let chunks: Vec<Value> = (0..s.chunks())
                .map(|i| {
                    let (file_offset, file_len) = s.file_range(i).unwrap();
                    let (sealed_offset, sealed_len) = s.sealed_range(i).unwrap();
                    let sealed = seal_file_chunk(&key, &s, i, &pattern(file_offset, file_len)).unwrap();
                    assert_eq!(sealed.len(), sealed_len);
                    let mut nonce = [0u8; 12];
                    nonce[7..11].copy_from_slice(&i.to_be_bytes());
                    nonce[11] = u8::from(i + 1 == s.chunks());
                    // The same chunk sealed with the cipher directly, from the layout the format documents.
                    let mut plain = pattern(file_offset, file_len);
                    plain.resize(sealed_len - FILE_TAG_BYTES, 0);
                    let direct = aes_gcm::Aes256Gcm::new((&chunk_key).into())
                        .encrypt((&nonce).into(), Payload { msg: &plain, aad: aad.as_bytes() })
                        .unwrap();
                    assert_eq!(sealed, direct, "size {size} chunk {i}");
                    if size <= 300 {
                        whole.extend_from_slice(&sealed);
                    }
                    json!({ "index": i, "fileOffset": file_offset, "fileLength": file_len, "sealedOffset": sealed_offset,
                            "sealedLength": sealed_len, "nonce": hex(&nonce), "sha256": hex(&Sha256::digest(&sealed)) })
                })
                .collect();
            let mut v = json!({ "size": size, "aad": aad, "chunks": chunks });
            if !whole.is_empty() {
                v["sealed"] = json!(b64_encode(&whole));
            }
            v
        })
        .collect();

    json!({
        "format": FILE_FORMAT, "chunkBytes": FILE_CHUNK_BYTES, "tagBytes": FILE_TAG_BYTES, "maxFileBytes": MAX_FILE_BYTES,
        "plaintext": "the byte at file offset i is i mod 251",
        "contentKey": b64_encode(&key_bytes), "chunkKey": b64_encode(&chunk_key),
        "shapes": shapes, "files": files,
    })
}

#[test]
fn vectors_match_the_shared_file() {
    let path = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/golden/sync-file.json");
    let got = vectors();
    if std::env::var_os("UPDATE_GOLDEN").is_some() {
        std::fs::write(path, serde_json::to_string_pretty(&got).unwrap() + "\n").unwrap();
    }
    let want: Value = serde_json::from_str(&std::fs::read_to_string(path).expect("the vectors exist")).unwrap();
    assert_eq!(got, want, "sealed files changed: only a new format may change these vectors");
}

#[test]
fn every_vector_opens_and_is_what_its_digest_says() {
    let path = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/golden/sync-file.json");
    let v: Value = serde_json::from_str(&std::fs::read_to_string(path).expect("the vectors exist")).unwrap();
    let key = FileKey::from_bytes(&b64_decode(v["contentKey"].as_str().unwrap()).unwrap()).unwrap();
    for file in v["files"].as_array().unwrap() {
        let shape = FileShape::new(file["size"].as_u64().unwrap()).unwrap();
        let Some(sealed) = file["sealed"].as_str() else { continue };
        let sealed = b64_decode(sealed).unwrap();
        assert_eq!(sealed.len() as u64, shape.sealed_len());
        let mut opened = Vec::new();
        for i in 0..shape.chunks() {
            let (at, len) = shape.sealed_range(i).unwrap();
            let chunk = &sealed[at as usize..at as usize + len];
            assert_eq!(hex(&Sha256::digest(chunk)), file["chunks"][i as usize]["sha256"].as_str().unwrap());
            opened.extend(open_file_chunk(&key, &shape, i, chunk).unwrap());
        }
        assert_eq!(opened, pattern(0, shape.size() as usize));
    }
}
