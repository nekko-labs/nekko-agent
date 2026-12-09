//! Profiles sealed at rest (spec/platform/profiles.md, enforcement layer 4).
//!
//! Each profile has one 256-bit data key, made on first use and kept in that
//! profile's vault namespace under [`KEY_NAME`]. A profile's chats, notes and
//! settings are written in the format below, so a shell command from another
//! profile that reads the folder directly gets ciphertext.
//!
//! # Format, version 1
//!
//! ```text
//! header  magic 89 4E 4B 53 ("\x89NKS") | version 01 | key id (8) | salt (32)
//! body    chunk 0 | chunk 1 | ... | final chunk
//! chunk   AES-256-GCM(file key, nonce, aad = header, plaintext) | tag (16)
//! ```
//!
//! - Every chunk but the last holds exactly [`CHUNK`] bytes of plaintext; the
//!   last holds 0 to [`CHUNK`] (an empty file is one empty final chunk).
//! - The file key is `HKDF-SHA256(ikm = data key, salt, info = "nekko-seal v1
//!   file" | len(label) as u32 BE | label)`. The salt is random per write, so
//!   every write has its own key and the per-chunk nonces never repeat under
//!   one key. The label (the file's path relative to the profile folder) is in
//!   the key, so a sealed file moved or swapped to another path fails to open.
//! - The nonce is `00 00 00 | chunk index as u64 BE | 01 if final else 00`, so
//!   chunks cannot be reordered, dropped, or cut at a chunk boundary.
//! - The key id is `HKDF-SHA256(ikm = data key, info = "nekko-seal v1 key
//!   id")[..8]`. It lets a reader tell "this profile's data key is gone or was
//!   replaced" ([`Error::WrongKey`]) from a damaged file ([`Error::Unauthentic`]).
//!
//! The magic's first byte, 0x89, never starts a UTF-8 text file, so the JSON,
//! JSONL and Markdown files written before sealing are told apart from sealed
//! ones by their first four bytes ([`is_sealed`]).
//!
//! Errors carry no plaintext, and a failed open wipes what it had decrypted.

use std::fmt;
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};

use aes_gcm::Aes256Gcm;
use aes_gcm::aead::{AeadInPlace, KeyInit};
use base64::Engine;
use base64::engine::general_purpose::STANDARD as B64;
use nekko_vault::Vault;
use sha2::Sha256;
use zeroize::{Zeroize, ZeroizeOnDrop, Zeroizing};

#[cfg(test)]
mod tests;

/// The vault item that holds a profile's data key (base64 of 32 bytes).
pub const KEY_NAME: &str = "seal.data-key";

/// The first four bytes of every sealed file.
pub const MAGIC: [u8; 4] = [0x89, b'N', b'K', b'S'];
/// The format this crate writes.
pub const VERSION: u8 = 1;
/// Plaintext bytes per chunk.
pub const CHUNK: usize = 64 * 1024;

const KEY_ID_LEN: usize = 8;
const SALT_LEN: usize = 32;
const TAG_LEN: usize = 16;
/// Magic, version, key id, salt.
pub const HEADER_LEN: usize = MAGIC.len() + 1 + KEY_ID_LEN + SALT_LEN;

/// Why a profile's data could not be sealed or opened. No variant carries
/// plaintext or key material.
#[derive(Debug)]
pub enum Error {
    /// The profile's vault has no data key, and the caller asked not to make one.
    MissingKey,
    /// The vault holds something under [`KEY_NAME`] that is not a 32-byte key.
    /// It is left as it is: replacing it would orphan every file sealed with it.
    KeyUnreadable,
    /// The vault refused to save a new data key, or did not return it.
    Vault(String),
    /// [`Sealer::open`] was given bytes that are not a sealed file.
    NotSealed,
    /// A sealed file from a newer format.
    UnsupportedVersion(u8),
    /// The file was sealed with a data key this profile no longer has.
    WrongKey,
    /// The file failed authentication: changed, truncated, extended, or
    /// opened under a different label than it was sealed with.
    Unauthentic,
    /// Reading or writing a file.
    Io { path: Option<PathBuf>, source: io::Error },
}

impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Error::MissingKey => f.write_str("this profile's data key is missing"),
            Error::KeyUnreadable => f.write_str("this profile's data key in the vault is unreadable"),
            Error::Vault(e) => write!(f, "could not save this profile's data key: {e}"),
            Error::NotSealed => f.write_str("not a sealed file"),
            Error::UnsupportedVersion(v) => {
                write!(f, "sealed file version {v} is newer than this version of Nekko Agent can read")
            }
            Error::WrongKey => f.write_str(
                "this file was sealed with a different data key: this profile's data key is missing or was replaced",
            ),
            Error::Unauthentic => {
                f.write_str("sealed file failed authentication (changed, truncated, or not the file it claims to be)")
            }
            Error::Io { path: Some(p), source } => write!(f, "{}: {source}", p.display()),
            Error::Io { path: None, source } => source.fmt(f),
        }
    }
}

impl std::error::Error for Error {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        match self {
            Error::Io { source, .. } => Some(source),
            _ => None,
        }
    }
}

pub type Result<T> = std::result::Result<T, Error>;

fn io_at(path: &Path) -> impl FnOnce(io::Error) -> Error + '_ {
    move |source| Error::Io { path: Some(path.to_path_buf()), source }
}

fn io_err(source: io::Error) -> Error {
    Error::Io { path: None, source }
}

/// True when `bytes` start like a sealed file (any version).
pub fn is_sealed(bytes: &[u8]) -> bool {
    bytes.starts_with(&MAGIC)
}

/// How a file read by [`Sealer::read_file_with_state`] was stored.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Stored {
    Sealed,
    /// Written before sealing (or by the migration's first step): passed through.
    Plain,
}

#[derive(Zeroize, ZeroizeOnDrop)]
struct DataKey([u8; 32]);

/// A profile's data key, ready to seal and open that profile's files.
pub struct Sealer {
    key: DataKey,
    key_id: [u8; KEY_ID_LEN],
}

impl fmt::Debug for Sealer {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let id: String = self.key_id.iter().map(|b| format!("{b:02x}")).collect();
        f.debug_struct("Sealer").field("key_id", &id).finish_non_exhaustive()
    }
}

impl Sealer {
    /// The profile's data key, made and saved on first use.
    ///
    /// Call it once per profile, under the data-folder lock: two callers that
    /// both find no key would each make one, and the files sealed with the
    /// losing one would no longer open. After saving, the key is read back and
    /// whatever the vault returns is used, so a racing creator's key wins
    /// consistently rather than this one being kept in memory alone.
    pub fn open_or_create(vault: &dyn Vault) -> Result<Sealer> {
        if let Some(stored) = read_key(vault)? {
            return Ok(stored);
        }
        let mut key = DataKey([0; 32]);
        getrandom::fill(&mut key.0).map_err(|e| Error::Vault(format!("no OS random source: {e}")))?;
        let encoded = Zeroizing::new(B64.encode(key.0));
        vault.set(KEY_NAME, &encoded).map_err(Error::Vault)?;
        read_key(vault)?.ok_or_else(|| Error::Vault("the vault did not return the key it saved".into()))
    }

    /// The profile's existing data key; [`Error::MissingKey`] when there is
    /// none. For a profile known to have sealed files, where making a new key
    /// would hide the loss behind "wrong key" errors.
    pub fn open_existing(vault: &dyn Vault) -> Result<Sealer> {
        read_key(vault)?.ok_or(Error::MissingKey)
    }

    fn from_key(key: DataKey) -> Sealer {
        let key_id = key_id(&key.0);
        Sealer { key, key_id }
    }

    /// `plaintext` sealed for the file at `label` (its path relative to the
    /// profile folder, with `/` separators).
    pub fn seal(&self, label: &str, plaintext: &[u8]) -> Vec<u8> {
        let chunks = plaintext.len().div_ceil(CHUNK).max(1);
        let mut out = Vec::with_capacity(HEADER_LEN + plaintext.len() + chunks * TAG_LEN);
        let header = self.header();
        out.extend_from_slice(&header);
        let cipher = self.file_cipher(&header, label);
        let mut pieces = plaintext.chunks(CHUNK).peekable();
        if pieces.peek().is_none() {
            push_sealed(&cipher, &header, 0, true, &[], &mut out);
        }
        let mut index = 0;
        while let Some(piece) = pieces.next() {
            push_sealed(&cipher, &header, index, pieces.peek().is_none(), piece, &mut out);
            index += 1;
        }
        out
    }

    /// The plaintext of a sealed file. [`Error::NotSealed`] for anything else.
    pub fn open(&self, label: &str, sealed: &[u8]) -> Result<Vec<u8>> {
        if !is_sealed(sealed) {
            return Err(Error::NotSealed);
        }
        self.open_owned(label, sealed.to_vec())
    }

    /// [`Sealer::open`], decrypting in place in `sealed`'s own buffer.
    pub fn open_owned(&self, label: &str, mut buf: Vec<u8>) -> Result<Vec<u8>> {
        match self.open_in_place(label, &mut buf) {
            Ok(len) => {
                buf.truncate(len);
                Ok(buf)
            }
            Err(e) => {
                buf.zeroize();
                Err(e)
            }
        }
    }

    /// Decrypts each chunk where it lies and moves its plaintext down over the
    /// header and the tags before it; returns the plaintext's length.
    fn open_in_place(&self, label: &str, buf: &mut [u8]) -> Result<usize> {
        if !is_sealed(buf) {
            return Err(Error::NotSealed);
        }
        let header: [u8; HEADER_LEN] = match buf.get(..HEADER_LEN) {
            Some(h) => h.try_into().expect("HEADER_LEN bytes"),
            None => return Err(self.check_header(buf).err().unwrap_or(Error::Unauthentic)),
        };
        self.check_header(&header)?;
        let cipher = self.file_cipher(&header, label);
        let body = buf.len() - HEADER_LEN;
        let chunks = body.div_ceil(CHUNK + TAG_LEN).max(1);
        let last = body - (chunks - 1) * (CHUNK + TAG_LEN);
        if last < TAG_LEN {
            return Err(Error::Unauthentic);
        }
        let mut src = HEADER_LEN;
        let mut dst = 0;
        for index in 0..chunks {
            let fin = index + 1 == chunks;
            let n = if fin { last - TAG_LEN } else { CHUNK };
            let tag: [u8; TAG_LEN] = buf[src + n..src + n + TAG_LEN].try_into().expect("TAG_LEN bytes");
            cipher
                .decrypt_in_place_detached(
                    &nonce(index as u64, fin).into(),
                    &header,
                    &mut buf[src..src + n],
                    &tag.into(),
                )
                .map_err(|_| Error::Unauthentic)?;
            buf.copy_within(src..src + n, dst);
            src += n + TAG_LEN;
            dst += n;
        }
        // The tail past `dst` still holds plaintext copied down from.
        buf[dst..].zeroize();
        Ok(dst)
    }

    /// Seal everything `reader` yields into `writer`, one chunk in memory at a
    /// time. Returns the plaintext length.
    pub fn seal_stream(&self, label: &str, reader: &mut dyn Read, writer: &mut dyn Write) -> Result<u64> {
        let header = self.header();
        writer.write_all(&header).map_err(io_err)?;
        let cipher = self.file_cipher(&header, label);
        // One byte past a chunk tells whether it is the last.
        let mut buf = Zeroizing::new(vec![0u8; CHUNK + 1]);
        let mut held = 0;
        let mut index = 0u64;
        let mut total = 0u64;
        loop {
            held += fill(reader, &mut buf[held..]).map_err(io_err)?;
            let fin = held <= CHUNK;
            let n = held.min(CHUNK);
            let tag = cipher
                .encrypt_in_place_detached(&nonce(index, fin).into(), &header, &mut buf[..n])
                .expect("AES-GCM seals a 64 KiB chunk");
            writer.write_all(&buf[..n]).map_err(io_err)?;
            writer.write_all(&tag).map_err(io_err)?;
            total += n as u64;
            if fin {
                return Ok(total);
            }
            buf[0] = buf[CHUNK];
            held = 1;
            index += 1;
        }
    }

    /// Open a sealed stream into `writer`, one chunk in memory at a time.
    /// Each chunk is authenticated before it is written, but a cut or damaged
    /// stream is only found at the chunk where it fails: on an error `writer`
    /// may already hold the chunks before it and must be discarded.
    pub fn open_stream(&self, label: &str, reader: &mut dyn Read, writer: &mut dyn Write) -> Result<u64> {
        let mut header = [0u8; HEADER_LEN];
        let got = fill(reader, &mut header).map_err(io_err)?;
        if !is_sealed(&header[..got]) {
            return Err(Error::NotSealed);
        }
        if got < HEADER_LEN {
            return Err(self.check_header(&header[..got]).err().unwrap_or(Error::Unauthentic));
        }
        self.check_header(&header)?;
        let cipher = self.file_cipher(&header, label);
        let full = CHUNK + TAG_LEN;
        let mut buf = Zeroizing::new(vec![0u8; full + 1]);
        let mut held = 0;
        let mut index = 0u64;
        let mut total = 0u64;
        loop {
            held += fill(reader, &mut buf[held..]).map_err(io_err)?;
            let fin = held <= full;
            let len = held.min(full);
            if len < TAG_LEN {
                return Err(Error::Unauthentic);
            }
            let n = len - TAG_LEN;
            let tag: [u8; TAG_LEN] = buf[n..len].try_into().expect("TAG_LEN bytes");
            if cipher.decrypt_in_place_detached(&nonce(index, fin).into(), &header, &mut buf[..n], &tag.into()).is_err()
            {
                return Err(Error::Unauthentic);
            }
            writer.write_all(&buf[..n]).map_err(io_err)?;
            total += n as u64;
            if fin {
                return Ok(total);
            }
            buf[0] = buf[full];
            held = 1;
            index += 1;
        }
    }

    /// The file at `path`, opened if sealed and passed through if plain, so
    /// files written before sealing (or mid-migration) still read.
    /// A missing file is an [`Error::Io`] with [`io::ErrorKind::NotFound`].
    pub fn read_file(&self, path: &Path, label: &str) -> Result<Vec<u8>> {
        self.read_file_with_state(path, label).map(|(bytes, _)| bytes)
    }

    /// [`Sealer::read_file`], also saying whether the file was sealed, so a
    /// migration can re-write the plain ones.
    pub fn read_file_with_state(&self, path: &Path, label: &str) -> Result<(Vec<u8>, Stored)> {
        let bytes = std::fs::read(path).map_err(io_at(path))?;
        if is_sealed(&bytes) {
            Ok((self.open_owned(label, bytes)?, Stored::Sealed))
        } else {
            Ok((bytes, Stored::Plain))
        }
    }

    /// Seal `plaintext` to `path` whole or not at all. See
    /// [`Sealer::write_file_atomic_from`].
    pub fn write_file_atomic(&self, path: &Path, label: &str, plaintext: &[u8]) -> Result<()> {
        self.write_file_atomic_from(path, label, &mut &plaintext[..])
    }

    /// Seal what `reader` yields to `path`, streaming: into a temp file beside
    /// it (owner-only on Unix, flushed to disk), renamed over it. A reader sees
    /// the old file or the new one; on any failure, the reader's included, the
    /// temp file is removed and the old file is untouched. Missing folders
    /// above `path` are created.
    pub fn write_file_atomic_from(&self, path: &Path, label: &str, reader: &mut dyn Read) -> Result<()> {
        let dir = match path.parent() {
            Some(d) if !d.as_os_str().is_empty() => d,
            _ => Path::new("."),
        };
        std::fs::create_dir_all(dir).map_err(io_at(dir))?;
        let name = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
        let mut tag = [0u8; 8];
        getrandom::fill(&mut tag).map_err(|e| io_err(io::Error::other(e.to_string())))?;
        let tag: String = tag.iter().map(|b| format!("{b:02x}")).collect();
        let temp = dir.join(format!(".{name}.{tag}.seal.tmp"));
        let written = (|| {
            let mut o = std::fs::OpenOptions::new();
            o.write(true).create_new(true);
            #[cfg(unix)]
            {
                use std::os::unix::fs::OpenOptionsExt;
                o.mode(0o600);
            }
            let mut f = o.open(&temp).map_err(io_at(&temp))?;
            self.seal_stream(label, reader, &mut f)?;
            f.sync_all().map_err(io_at(&temp))?;
            drop(f);
            nekko_js::fs::rename_retrying(&temp, path).map_err(io_at(path))
        })();
        if let Err(e) = written {
            let _ = std::fs::remove_file(&temp);
            return Err(e);
        }
        #[cfg(unix)]
        if let Ok(d) = std::fs::File::open(dir) {
            let _ = d.sync_all();
        }
        Ok(())
    }

    fn header(&self) -> [u8; HEADER_LEN] {
        let mut h = [0u8; HEADER_LEN];
        h[..4].copy_from_slice(&MAGIC);
        h[4] = VERSION;
        h[5..5 + KEY_ID_LEN].copy_from_slice(&self.key_id);
        getrandom::fill(&mut h[5 + KEY_ID_LEN..]).expect("the OS random source is available");
        h
    }

    /// The version and key id of a (possibly short) header.
    fn check_header(&self, header: &[u8]) -> Result<()> {
        match header.get(4) {
            Some(&VERSION) => {}
            Some(&v) => return Err(Error::UnsupportedVersion(v)),
            None => return Err(Error::Unauthentic),
        }
        match header.get(5..5 + KEY_ID_LEN) {
            Some(id) if id == self.key_id => Ok(()),
            Some(_) => Err(Error::WrongKey),
            None => Err(Error::Unauthentic),
        }
    }

    fn file_cipher(&self, header: &[u8; HEADER_LEN], label: &str) -> Aes256Gcm {
        let salt = &header[5 + KEY_ID_LEN..];
        let len = (label.len() as u32).to_be_bytes();
        let mut okm = Zeroizing::new([0u8; 32]);
        hkdf::Hkdf::<Sha256>::new(Some(salt), &self.key.0)
            .expand_multi_info(&[b"nekko-seal v1 file", &len, label.as_bytes()], &mut okm[..])
            .expect("32 bytes is a valid HKDF-SHA256 length");
        Aes256Gcm::new((&*okm).into())
    }
}

fn read_key(vault: &dyn Vault) -> Result<Option<Sealer>> {
    let Some(stored) = vault.get(KEY_NAME) else { return Ok(None) };
    let stored = Zeroizing::new(stored);
    let bytes = Zeroizing::new(B64.decode(stored.trim()).map_err(|_| Error::KeyUnreadable)?);
    let raw: [u8; 32] = bytes.as_slice().try_into().map_err(|_| Error::KeyUnreadable)?;
    Ok(Some(Sealer::from_key(DataKey(raw))))
}

fn key_id(key: &[u8; 32]) -> [u8; KEY_ID_LEN] {
    let mut id = [0u8; KEY_ID_LEN];
    hkdf::Hkdf::<Sha256>::new(None, key)
        .expand(b"nekko-seal v1 key id", &mut id)
        .expect("8 bytes is a valid HKDF-SHA256 length");
    id
}

fn nonce(index: u64, fin: bool) -> [u8; 12] {
    let mut n = [0u8; 12];
    n[3..11].copy_from_slice(&index.to_be_bytes());
    n[11] = fin as u8;
    n
}

fn push_sealed(cipher: &Aes256Gcm, header: &[u8], index: u64, fin: bool, piece: &[u8], out: &mut Vec<u8>) {
    let at = out.len();
    out.extend_from_slice(piece);
    let tag = cipher
        .encrypt_in_place_detached(&nonce(index, fin).into(), header, &mut out[at..])
        .expect("AES-GCM seals a 64 KiB chunk");
    out.extend_from_slice(&tag);
}

/// Read until `buf` is full or the reader ends; the count read.
fn fill(reader: &mut dyn Read, buf: &mut [u8]) -> io::Result<usize> {
    let mut got = 0;
    while got < buf.len() {
        match reader.read(&mut buf[got..]) {
            Ok(0) => break,
            Ok(n) => got += n,
            Err(e) if e.kind() == io::ErrorKind::Interrupted => {}
            Err(e) => return Err(e),
        }
    }
    Ok(got)
}
