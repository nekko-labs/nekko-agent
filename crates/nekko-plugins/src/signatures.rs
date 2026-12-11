//! `SIGNATURES` in a `.nekko` package (decisions 0032 and 0157): a sorted
//! SHA-256 listing of every other file, then one ECDSA P-256 signature per key
//! over that listing.
//!
//! ```text
//! nekko-signatures 1
//! <sha256 hex>  <path>
//! --
//! sig <key id> <base64 signature>
//! ```
//!
//! **Verified by Nekko** means a pinned Nekko Labs key signed these exact
//! bytes. Signatures are the 64-byte `r || s` form WebCrypto makes, so
//! packages signed by the earlier TypeScript signer still verify.

use crate::manifest::SIGNATURES_FILE;
use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as B64;
use p256::ecdsa::signature::{Signer, Verifier};
use p256::ecdsa::{Signature, SigningKey, VerifyingKey};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;

const HEADER: &str = "nekko-signatures 1\n";
const SEPARATOR: &str = "\n--\n";

/// The listing every signature covers: each file but `SIGNATURES`, sorted by path (byte order).
pub fn listing(files: &BTreeMap<String, Vec<u8>>) -> String {
    let digests: BTreeMap<&str, String> = files
        .iter()
        .map(|(path, bytes)| (path.as_str(), Sha256::digest(bytes).iter().map(|b| format!("{b:02x}")).collect()))
        .collect();
    listing_of(digests.iter().map(|(p, d)| (*p, d.as_str())))
}

/// The same listing from each file's SHA-256 (lowercase hex), as a catalog
/// release lists them (#4338). Paths must come sorted by byte order.
pub(crate) fn listing_of<'a>(digests: impl IntoIterator<Item = (&'a str, &'a str)>) -> String {
    let mut out = String::from(HEADER);
    for (path, digest) in digests {
        if path == SIGNATURES_FILE {
            continue;
        }
        out.push_str(digest);
        out.push_str("  ");
        out.push_str(path);
        out.push('\n');
    }
    out
}

/// Whether a key id fits on a signature line: 1 to 64 letters, digits, `.`, `_` or `-`.
pub fn is_key_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 64 && id.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'))
}

/// The full `SIGNATURES` text for a listing, signed by one key. For the offline signing tool and tests.
pub fn sign_listing(listing: &str, key_id: &str, key: &SigningKey) -> Result<String, String> {
    if !is_key_id(key_id) {
        return Err(format!("\"{key_id}\" is not a usable key id"));
    }
    let sig: Signature = key.sign(listing.as_bytes());
    Ok(format!("{listing}--\nsig {key_id} {}\n", B64.encode(sig.to_bytes())))
}

/// Whether a trusted key signed exactly these files.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Verification {
    pub verified: bool,
    /// The trusted key that signed, when verified.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub key_id: Option<String>,
    /// Why not, in plain words, when not verified.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
}

impl Verification {
    fn no(reason: &str) -> Self {
        Verification { verified: false, key_id: None, reason: Some(reason.to_string()) }
    }
}

/// Checks `SIGNATURES` against the files and the trusted keys. Never panics.
pub fn verify(files: &BTreeMap<String, Vec<u8>>, trusted: &[(String, VerifyingKey)]) -> Verification {
    let Some(sig_file) = files.get(SIGNATURES_FILE) else {
        return Verification::no("no SIGNATURES file");
    };
    let Ok(text) = std::str::from_utf8(sig_file) else {
        return Verification::no("SIGNATURES is not text");
    };
    let Some(cut) = text.find(SEPARATOR) else {
        return Verification::no("SIGNATURES has no signature section");
    };
    let signed = &text[..cut + 1];
    if signed != listing(files) {
        return Verification::no("the files do not match the signed listing");
    }
    for line in text[cut + SEPARATOR.len()..].lines() {
        let mut parts = line.split(' ');
        let (Some("sig"), Some(key_id), Some(sig), None) = (parts.next(), parts.next(), parts.next(), parts.next())
        else {
            continue;
        };
        let Some((_, key)) = trusted.iter().find(|(id, _)| id == key_id) else { continue };
        let Some(sig) = B64.decode(sig).ok().and_then(|b| Signature::from_slice(&b).ok()) else { continue };
        if key.verify(signed.as_bytes(), &sig).is_ok() {
            return Verification { verified: true, key_id: Some(key_id.to_string()), reason: None };
        }
    }
    Verification::no("no signature from a trusted key")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn files(pairs: &[(&str, &str)]) -> BTreeMap<String, Vec<u8>> {
        pairs.iter().map(|(p, b)| (p.to_string(), b.as_bytes().to_vec())).collect()
    }

    fn key() -> SigningKey {
        SigningKey::from_slice(&[7u8; 32]).unwrap()
    }

    type Files = BTreeMap<String, Vec<u8>>;

    fn signed() -> (Files, Vec<(String, VerifyingKey)>) {
        let mut f = files(&[("nekko.json", "{}"), ("panel.html", "<p>hi</p>")]);
        let text = sign_listing(&listing(&f), "nekko-2026", &key()).unwrap();
        f.insert(SIGNATURES_FILE.into(), text.into_bytes());
        (f, vec![("nekko-2026".into(), *key().verifying_key())])
    }

    #[test]
    fn the_listing_is_sorted_and_leaves_out_signatures() {
        let l = listing(&files(&[("b.txt", "b"), ("a.txt", "a"), ("SIGNATURES", "x")]));
        let lines: Vec<&str> = l.lines().collect();
        assert_eq!(lines[0], "nekko-signatures 1");
        assert_eq!(lines.len(), 3);
        assert!(lines[1].ends_with("  a.txt") && lines[1].len() == 64 + 2 + 5);
        assert!(lines[2].ends_with("  b.txt"));
    }

    #[test]
    fn a_package_signed_by_a_trusted_key_verifies() {
        let (f, trusted) = signed();
        assert_eq!(
            verify(&f, &trusted),
            Verification { verified: true, key_id: Some("nekko-2026".into()), reason: None }
        );
    }

    #[test]
    fn any_change_or_an_unknown_key_fails() {
        let (f, trusted) = signed();
        let mut changed = f.clone();
        changed.insert("panel.html".into(), b"<p>hI</p>".to_vec());
        let mut extra = f.clone();
        extra.insert("extra.js".into(), b"evil()".to_vec());
        let mut missing = f.clone();
        missing.remove("panel.html");
        let mut edited = f.clone();
        let text = String::from_utf8(f[SIGNATURES_FILE].clone()).unwrap().replace("panel.html", "panel.htm");
        edited.insert(SIGNATURES_FILE.into(), text.into_bytes());
        let mut unsigned = f.clone();
        unsigned.remove(SIGNATURES_FILE);
        for (name, case, reason) in [
            ("changed byte", &changed, "the files do not match the signed listing"),
            ("extra file", &extra, "the files do not match the signed listing"),
            ("missing file", &missing, "the files do not match the signed listing"),
            ("edited listing", &edited, "the files do not match the signed listing"),
            ("no signatures", &unsigned, "no SIGNATURES file"),
        ] {
            let v = verify(case, &trusted);
            assert!(!v.verified, "{name}");
            assert_eq!(v.reason.as_deref(), Some(reason), "{name}");
        }
        assert_eq!(verify(&f, &[]).reason.as_deref(), Some("no signature from a trusted key"));
    }

    #[test]
    fn a_bad_key_id_is_refused_when_signing() {
        assert!(sign_listing("x", "two words", &key()).is_err());
    }
}
