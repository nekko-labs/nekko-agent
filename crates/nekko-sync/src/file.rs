//! Sealed files (decision 0162, #4434): a Library file too big to travel inside a
//! record is sealed in chunks that each open by themselves, so a 2 GiB file
//! streams in both directions, resumes at any chunk and can be read by range,
//! with one chunk in memory at a time.
//!
//! ```text
//! file bytes ‖ zeros up to the Padmé length          (the true size is in the manifest)
//!   └─ cut into 4 MiB chunks, the last one shorter
//! sealed file = AES-256-GCM(chunk 0) ‖ AES-256-GCM(chunk 1) ‖ …   each: ciphertext ‖ tag[16]
//!
//! key   = HKDF-SHA256(ikm = content key, salt = empty, info = "nekko-sync/v1 file")
//! nonce = 00×7 ‖ chunk index (4 bytes, big-endian) ‖ 01 for the last chunk, else 00
//! aad   = "nekko-sync/v1 file⏎1⏎" ‖ the file's size in decimal
//! ```
//!
//! There is no header, so sealed chunk `i` starts at byte `i × (4 MiB + 16)`.
//! The content key is 32 random bytes made for one upload and kept in the
//! file's sealed `library` record; it seals nothing else, so a nonce never
//! repeats. The index and the last-chunk flag in the nonce (the STREAM
//! construction of Hoang, Reyhanitabar, Rogaway and Vizár) mean a chunk moved,
//! repeated or taken from another file fails its tag, and a file cut short has
//! no last chunk. The size in the associated data ties every chunk to the one
//! shape the manifest states.

use crate::Error;
use crate::hkdf::{derive32, open, seal};
use zeroize::{Zeroize, ZeroizeOnDrop};

/// The format number a manifest carries in `content.format`.
pub const FILE_FORMAT: u32 = 1;
/// Plaintext bytes in every chunk but the last.
pub const FILE_CHUNK_BYTES: usize = 4 << 20;
/// What sealing adds to each chunk: the GCM tag.
pub const FILE_TAG_BYTES: usize = 16;
/// The largest file: 2 GiB.
pub const MAX_FILE_BYTES: u64 = 1 << 31;
/// The smallest padded length, as for records: short files look alike.
const MIN_PADDED: u64 = 256;

/// The key of one sealed file. Made fresh for every upload and zeroed when dropped.
#[derive(Clone, Zeroize, ZeroizeOnDrop)]
pub struct FileKey([u8; 32]);

impl FileKey {
    pub fn generate() -> FileKey {
        FileKey(crate::random())
    }

    pub fn from_bytes(bytes: &[u8]) -> Result<FileKey, Error> {
        bytes.try_into().map(FileKey).map_err(|_| Error::Invalid)
    }

    pub fn to_bytes(&self) -> [u8; 32] {
        self.0
    }

    /// The AES key every chunk of the file is sealed with.
    fn chunk_key(&self) -> [u8; 32] {
        derive32(&self.0, format!("{} file", crate::VERSION).as_bytes())
    }
}

impl std::fmt::Debug for FileKey {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("FileKey(..)")
    }
}

/// Padmé on 64 bits (`pad::padme` is `usize`, which is 32 bits on some targets).
fn padme(len: u64) -> u64 {
    if len < 2 {
        return len;
    }
    let e = u64::BITS - 1 - len.leading_zeros();
    let s = u32::BITS - e.leading_zeros();
    let mask = (1u64 << (e - s)) - 1;
    (len + mask) & !mask
}

/// The shape of a sealed file, worked out from the file's true size alone.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct FileShape {
    size: u64,
    padded: u64,
}

impl FileShape {
    /// The shape of a file of `size` bytes, or `Invalid` over [`MAX_FILE_BYTES`].
    pub fn new(size: u64) -> Result<FileShape, Error> {
        if size > MAX_FILE_BYTES {
            return Err(Error::Invalid);
        }
        Ok(FileShape { size, padded: padme(size.max(MIN_PADDED)) })
    }

    /// The file's true size.
    pub fn size(&self) -> u64 {
        self.size
    }

    /// How many chunks the file is sealed in (at least one).
    pub fn chunks(&self) -> u32 {
        self.padded.div_ceil(FILE_CHUNK_BYTES as u64) as u32
    }

    /// The sealed file's length: the padded plaintext and one tag a chunk.
    pub fn sealed_len(&self) -> u64 {
        self.padded + u64::from(self.chunks()) * FILE_TAG_BYTES as u64
    }

    /// Where sealed chunk `index` starts in the sealed file, and how long it is.
    pub fn sealed_range(&self, index: u32) -> Result<(u64, usize), Error> {
        let plain = self.padded_chunk_len(index)?;
        Ok((u64::from(index) * (FILE_CHUNK_BYTES + FILE_TAG_BYTES) as u64, plain + FILE_TAG_BYTES))
    }

    /// Which of the file's own bytes chunk `index` holds: an offset and a length.
    /// The length is zero for a chunk that is all padding.
    pub fn file_range(&self, index: u32) -> Result<(u64, usize), Error> {
        self.padded_chunk_len(index)?;
        let start = u64::from(index) * FILE_CHUNK_BYTES as u64;
        let end = (start + FILE_CHUNK_BYTES as u64).min(self.size);
        Ok((start.min(self.size), end.saturating_sub(start) as usize))
    }

    /// The chunk's plaintext length, padding included.
    fn padded_chunk_len(&self, index: u32) -> Result<usize, Error> {
        if index >= self.chunks() {
            return Err(Error::Invalid);
        }
        let start = u64::from(index) * FILE_CHUNK_BYTES as u64;
        Ok((self.padded - start).min(FILE_CHUNK_BYTES as u64) as usize)
    }

    fn nonce(&self, index: u32) -> [u8; 12] {
        let mut nonce = [0u8; 12];
        nonce[7..11].copy_from_slice(&index.to_be_bytes());
        nonce[11] = u8::from(index + 1 == self.chunks());
        nonce
    }

    fn aad(&self) -> String {
        format!("{} file\n{FILE_FORMAT}\n{}", crate::VERSION, self.size)
    }
}

/// Seal chunk `index`. `bytes` is exactly the part of the file that
/// [`FileShape::file_range`] names for it; the padding is added here.
pub fn seal_file_chunk(key: &FileKey, shape: &FileShape, index: u32, bytes: &[u8]) -> Result<Vec<u8>, Error> {
    let (_, len) = shape.file_range(index)?;
    if bytes.len() != len {
        return Err(Error::Invalid);
    }
    let mut plain = Vec::with_capacity(shape.padded_chunk_len(index)?);
    plain.extend_from_slice(bytes);
    plain.resize(shape.padded_chunk_len(index)?, 0);
    let mut k = key.chunk_key();
    let sealed = seal(&k, &shape.nonce(index), shape.aad().as_bytes(), &plain);
    k.zeroize();
    plain.zeroize();
    Ok(sealed)
}

/// Open sealed chunk `index`, giving the file's own bytes for it (padding
/// removed). A chunk of the wrong length is `Malformed`; anything that does
/// not verify (wrong key, size or place, a changed byte) is `Unauthentic`.
pub fn open_file_chunk(key: &FileKey, shape: &FileShape, index: u32, sealed: &[u8]) -> Result<Vec<u8>, Error> {
    let (_, sealed_len) = shape.sealed_range(index)?;
    if sealed.len() != sealed_len {
        return Err(Error::Malformed);
    }
    let mut k = key.chunk_key();
    let opened = open(&k, &shape.nonce(index), shape.aad().as_bytes(), sealed);
    k.zeroize();
    let mut plain = opened?;
    let (_, len) = shape.file_range(index)?;
    // The padding is under the tag, so only the file's key holder could have put anything but zeros there.
    if plain[len..].iter().any(|b| *b != 0) {
        plain.zeroize();
        return Err(Error::Malformed);
    }
    plain.truncate(len);
    Ok(plain)
}

#[cfg(test)]
mod tests {
    use super::*;

    const C: u64 = FILE_CHUNK_BYTES as u64;

    fn pattern(offset: u64, len: usize) -> Vec<u8> {
        (0..len as u64).map(|i| ((offset + i) % 251) as u8).collect()
    }

    fn seal_all(key: &FileKey, shape: &FileShape) -> Vec<Vec<u8>> {
        (0..shape.chunks())
            .map(|i| {
                let (at, len) = shape.file_range(i).unwrap();
                seal_file_chunk(key, shape, i, &pattern(at, len)).unwrap()
            })
            .collect()
    }

    #[test]
    fn padme_agrees_with_the_record_padding() {
        for n in [0u64, 1, 2, 255, 256, 257, 1000, 1025, 1_000_000, C, C + 1, 10_000_000] {
            assert_eq!(padme(n), crate::pad::padme(n as usize) as u64, "{n}");
        }
        // 2 GiB is its own Padmé length, so the largest file adds only tags.
        assert_eq!(padme(MAX_FILE_BYTES), MAX_FILE_BYTES);
    }

    #[test]
    fn shapes() {
        let s = |n| FileShape::new(n).unwrap();
        // Short files look alike: one chunk of 256 bytes and a tag.
        for n in [0, 1, 200, 256] {
            assert_eq!((s(n).chunks(), s(n).sealed_len()), (1, 272), "{n}");
        }
        assert_eq!((s(C).chunks(), s(C).sealed_len()), (1, C + 16));
        // One byte over a chunk pads to 4,325,376: a full chunk and a 131,072-byte one.
        assert_eq!((s(C + 1).chunks(), s(C + 1).sealed_len()), (2, 4_325_376 + 32));
        assert_eq!(s(C + 1).sealed_range(1).unwrap(), (C + 16, 131_072 + 16));
        assert_eq!(s(C + 1).file_range(1).unwrap(), (C, 1));
        assert_eq!((s(MAX_FILE_BYTES).chunks(), s(MAX_FILE_BYTES).sealed_len()), (512, MAX_FILE_BYTES + 8192));
        assert_eq!(FileShape::new(MAX_FILE_BYTES + 1), Err(Error::Invalid));
        assert_eq!(s(10).sealed_range(1), Err(Error::Invalid));
        assert_eq!(s(10).file_range(1), Err(Error::Invalid));
        // Sealed chunks sit end to end with no gaps.
        let big = s(3 * C + 5);
        let mut at = 0;
        for i in 0..big.chunks() {
            let (start, len) = big.sealed_range(i).unwrap();
            assert_eq!(start, at);
            at += len as u64;
        }
        assert_eq!(at, big.sealed_len());
    }

    #[test]
    fn a_file_round_trips_chunk_by_chunk_in_any_order() {
        let key = FileKey::generate();
        for size in [0u64, 1, 300, C - 1, C, C + 1, 2 * C + 12_345] {
            let shape = FileShape::new(size).unwrap();
            let sealed = seal_all(&key, &shape);
            let mut total = 0u64;
            for i in (0..shape.chunks()).rev() {
                assert_eq!(sealed[i as usize].len(), shape.sealed_range(i).unwrap().1);
                let (at, len) = shape.file_range(i).unwrap();
                assert_eq!(
                    open_file_chunk(&key, &shape, i, &sealed[i as usize]).unwrap(),
                    pattern(at, len),
                    "{size} {i}"
                );
                total += len as u64;
            }
            assert_eq!(total, size);
            assert_eq!(sealed.iter().map(|c| c.len() as u64).sum::<u64>(), shape.sealed_len());
        }
    }

    #[test]
    fn a_chunk_that_was_changed_moved_or_cut_is_refused() {
        let key = FileKey::generate();
        let shape = FileShape::new(2 * C + 100).unwrap();
        let sealed = seal_all(&key, &shape);
        assert_eq!(shape.chunks(), 3);

        // A changed byte, in the ciphertext or the tag.
        for at in [0, 1000, sealed[0].len() - 1] {
            let mut bad = sealed[0].clone();
            bad[at] ^= 1;
            assert_eq!(open_file_chunk(&key, &shape, 0, &bad), Err(Error::Unauthentic));
        }
        // Chunk 1 presented as chunk 0 (they are the same length).
        assert_eq!(open_file_chunk(&key, &shape, 0, &sealed[1]), Err(Error::Unauthentic));
        // Another file's chunk, same shape.
        let other = seal_all(&FileKey::generate(), &shape);
        assert_eq!(open_file_chunk(&key, &shape, 0, &other[0]), Err(Error::Unauthentic));
        // The wrong length never reaches the cipher.
        assert_eq!(open_file_chunk(&key, &shape, 0, &sealed[0][..sealed[0].len() - 1]), Err(Error::Malformed));
        assert_eq!(open_file_chunk(&key, &shape, 2, &sealed[0]), Err(Error::Malformed));
        assert_eq!(open_file_chunk(&key, &shape, 3, &sealed[0]), Err(Error::Invalid));
    }

    #[test]
    fn a_file_cut_short_has_no_last_chunk() {
        let key = FileKey::generate();
        // Two files whose first chunk is full: one ends there, the other goes on.
        let (one, two) = (FileShape::new(C).unwrap(), FileShape::new(2 * C).unwrap());
        let sealed = seal_all(&key, &two);
        // The longer file's first chunk is not accepted as the whole of a one-chunk file,
        // even with the same key: the size and the last-chunk flag both differ.
        assert_eq!(open_file_chunk(&key, &one, 0, &sealed[0]), Err(Error::Unauthentic));
    }

    #[test]
    fn the_size_a_manifest_states_must_be_the_size_sealed() {
        let key = FileKey::generate();
        // Both pad to 256 bytes, so only the associated data tells them apart.
        let (a, b) = (FileShape::new(10).unwrap(), FileShape::new(11).unwrap());
        let sealed = seal_file_chunk(&key, &a, 0, &pattern(0, 10)).unwrap();
        assert_eq!(open_file_chunk(&key, &b, 0, &sealed), Err(Error::Unauthentic));
    }

    #[test]
    fn sealing_takes_exactly_the_chunks_own_bytes() {
        let key = FileKey::generate();
        let shape = FileShape::new(10).unwrap();
        assert_eq!(seal_file_chunk(&key, &shape, 0, &[0; 9]), Err(Error::Invalid));
        assert_eq!(seal_file_chunk(&key, &shape, 0, &[0; 11]), Err(Error::Invalid));
        assert_eq!(seal_file_chunk(&key, &shape, 1, &[]), Err(Error::Invalid));
        assert_eq!(FileKey::from_bytes(&[0; 31]).err(), Some(Error::Invalid));
    }

    #[test]
    fn the_same_chunk_seals_the_same_way_twice() {
        // Sealing is deterministic by design (no random nonce), which is safe only because a key
        // seals one file: a resumed upload sends a part again and the store sees the same bytes.
        let key = FileKey::generate();
        let shape = FileShape::new(5000).unwrap();
        let a = seal_file_chunk(&key, &shape, 0, &pattern(0, 5000)).unwrap();
        assert_eq!(a, seal_file_chunk(&key, &shape, 0, &pattern(0, 5000)).unwrap());
    }
}
