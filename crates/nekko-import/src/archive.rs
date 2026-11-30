//! Bounded reading of an export archive.

use std::io::{Read, Seek};

/// The most an archive may hold before it is refused whole.
#[derive(Clone, Copy, Debug)]
pub struct Limits {
    pub entries: usize,
    /// Sum of the sizes the archive declares for its entries.
    pub expanded_bytes: u64,
    /// The most one entry may expand to when read.
    pub entry_bytes: u64,
}

impl Default for Limits {
    fn default() -> Self {
        Limits { entries: 20_000, expanded_bytes: 4 * 1024 * 1024 * 1024, entry_bytes: 512 * 1024 * 1024 }
    }
}

/// An opened archive: the entries that may be read, and the ones that were refused.
pub struct Archive<R> {
    zip: zip::ZipArchive<R>,
    limits: Limits,
    names: Vec<String>,
    /// The archive's own index of each readable entry, in step with `names`.
    indexes: Vec<usize>,
    rejected: Vec<String>,
}

/// Whether an entry name stays inside the archive: relative, no `..`, no drive or backslash path.
fn stays_inside(name: &str) -> bool {
    !name.is_empty()
        && !name.starts_with('/')
        && !name.contains('\\')
        && !name.contains('\0')
        && !name.split('/').any(|part| part == "..")
        && !name.split('/').next().is_some_and(|first| first.ends_with(':'))
}

impl<R: Read + Seek> Archive<R> {
    /// Open an archive and sort its entries into readable and refused, reading no entry's bytes.
    /// An archive over a limit is refused whole.
    pub fn open(reader: R, limits: Limits) -> Result<Self, String> {
        let mut zip = zip::ZipArchive::new(reader).map_err(|_| "This file is not a zip archive.".to_string())?;
        if zip.len() > limits.entries {
            return Err(format!("This archive has too many files ({}).", zip.len()));
        }

        let (mut names, mut indexes, mut rejected, mut expanded) = (Vec::new(), Vec::new(), Vec::new(), 0u64);
        for i in 0..zip.len() {
            // `by_index_raw` reads the entry's header only: nothing is decompressed here.
            let entry = zip.by_index_raw(i).map_err(|e| format!("This archive could not be read: {e}"))?;
            let name = String::from_utf8_lossy(entry.name_raw()).into_owned();
            expanded = expanded.saturating_add(entry.size());
            if entry.is_dir() {
                continue;
            }
            if entry.is_symlink() || entry.encrypted() || !stays_inside(&name) {
                rejected.push(name);
            } else {
                names.push(name);
                indexes.push(i);
            }
        }
        if expanded > limits.expanded_bytes {
            return Err(format!("This archive is too large to import ({expanded} bytes when opened)."));
        }

        Ok(Archive { zip, limits, names, indexes, rejected })
    }

    /// Entries that may be read, by the name the archive gives them.
    pub fn names(&self) -> &[String] {
        &self.names
    }

    /// Entries refused for where they point or what they are. They are never read.
    pub fn rejected(&self) -> &[String] {
        &self.rejected
    }

    /// One entry as a stream, or `None` when the archive has no readable entry of that name.
    /// The size an entry declares is not trusted: the stream fails once it passes the limit.
    pub fn open_entry(&mut self, name: &str) -> Result<Option<Limited<zip::read::ZipFile<'_, R>>>, String> {
        let Some(nth) = self.names.iter().position(|n| n == name) else { return Ok(None) };
        let left = self.limits.entry_bytes;
        let entry = self.zip.by_index(self.indexes[nth]).map_err(|e| format!("{name} could not be read: {e}"))?;

        Ok(Some(Limited { inner: entry, left }))
    }

    /// One entry's bytes, or `None` when the archive has no readable entry of that name.
    pub fn read(&mut self, name: &str) -> Result<Option<Vec<u8>>, String> {
        let Some(mut entry) = self.open_entry(name)? else { return Ok(None) };

        let mut bytes = Vec::new();
        match entry.read_to_end(&mut bytes) {
            Ok(_) => Ok(Some(bytes)),
            Err(e) if is_too_large(&e) => Err(format!("{name} is too large to import.")),
            Err(e) => Err(format!("{name} could not be read: {e}")),
        }
    }
}

const TOO_LARGE: &str = "entry larger than the import limit";

/// Whether a read failed because the entry passed its limit.
pub fn is_too_large(e: &std::io::Error) -> bool {
    e.to_string().contains(TOO_LARGE)
}

/// A reader that fails, rather than quietly ending, once more than its limit has come through.
pub struct Limited<T> {
    inner: T,
    left: u64,
}

impl<T: Read> Read for Limited<T> {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        let n = self.inner.read(buf)?;
        if n as u64 > self.left {
            return Err(std::io::Error::other(TOO_LARGE));
        }
        self.left -= n as u64;

        Ok(n)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Cursor, Write};
    use zip::write::SimpleFileOptions;

    fn zipped(build: impl FnOnce(&mut zip::ZipWriter<Cursor<Vec<u8>>>)) -> Cursor<Vec<u8>> {
        let mut w = zip::ZipWriter::new(Cursor::new(Vec::new()));
        build(&mut w);
        Cursor::new(w.finish().unwrap().into_inner())
    }

    fn file(w: &mut zip::ZipWriter<Cursor<Vec<u8>>>, name: &str, bytes: &[u8]) {
        w.start_file(name, SimpleFileOptions::default()).unwrap();
        w.write_all(bytes).unwrap();
    }

    #[test]
    fn reads_an_entry_by_name_and_says_none_for_a_missing_one() {
        let z = zipped(|w| file(w, "export/a.json", b"{\"ok\":true}"));

        let mut a = Archive::open(z, Limits::default()).unwrap();

        assert_eq!(a.names(), ["export/a.json"]);
        assert_eq!(a.read("export/a.json").unwrap().as_deref(), Some(&b"{\"ok\":true}"[..]));
        assert_eq!(a.read("export/missing.json").unwrap(), None);
    }

    #[test]
    fn entries_that_point_outside_the_archive_are_refused_and_never_read() {
        let z = zipped(|w| {
            file(w, "export/a.json", b"1");
            file(w, "../../escape.txt", b"x");
            file(w, "/abs/path.txt", b"x");
            file(w, "export/../../up.txt", b"x");
            file(w, "C:\\win\\path.txt", b"x");
            w.add_symlink("export/link", "/etc/passwd", SimpleFileOptions::default()).unwrap();
        });

        let mut a = Archive::open(z, Limits::default()).unwrap();

        assert_eq!(a.names(), ["export/a.json"]);
        assert_eq!(
            a.rejected(),
            ["../../escape.txt", "/abs/path.txt", "export/../../up.txt", "C:\\win\\path.txt", "export/link"]
        );
        assert_eq!(a.read("../../escape.txt").unwrap(), None);
        assert_eq!(a.read("export/link").unwrap(), None);
    }

    #[test]
    fn a_doubled_slash_inside_a_name_is_read_as_it_is() {
        // Grok's export names its assets `.../prod-mc-asset-server//<id>/content`.
        let z = zipped(|w| file(w, "export/assets//id/content", b"bytes"));

        let mut a = Archive::open(z, Limits::default()).unwrap();

        assert_eq!(a.read("export/assets//id/content").unwrap().as_deref(), Some(&b"bytes"[..]));
    }

    #[test]
    fn an_archive_with_too_many_entries_is_refused_whole() {
        let z = zipped(|w| {
            for i in 0..4 {
                file(w, &format!("f{i}"), b"x");
            }
        });

        let refused = Archive::open(z, Limits { entries: 3, ..Limits::default() }).err().unwrap();

        assert!(refused.contains("too many files"), "{refused}");
    }

    #[test]
    fn an_archive_that_would_expand_past_the_limit_is_refused_whole() {
        let z = zipped(|w| {
            file(w, "a", &vec![0u8; 600]);
            file(w, "b", &vec![0u8; 600]);
        });

        let refused = Archive::open(z, Limits { expanded_bytes: 1000, ..Limits::default() }).err().unwrap();

        assert!(refused.contains("too large"), "{refused}");
    }

    #[test]
    fn one_entry_larger_than_its_limit_is_not_read() {
        let z = zipped(|w| file(w, "big", &vec![0u8; 5000]));
        let mut a = Archive::open(z, Limits { entry_bytes: 1000, ..Limits::default() }).unwrap();

        let refused = a.read("big").err().unwrap();

        assert!(refused.contains("too large"), "{refused}");
    }

    #[test]
    fn bytes_that_are_not_an_archive_are_refused() {
        let refused = Archive::open(Cursor::new(b"not a zip at all".to_vec()), Limits::default()).err().unwrap();

        assert!(refused.contains("not a zip archive"), "{refused}");
    }

    /// Rewrite the size an entry declares, in its local header and in the central directory.
    fn lie_about_size(zip: &mut [u8], declared: u32) {
        for (signature, offset) in [(&[0x50, 0x4b, 0x03, 0x04][..], 22), (&[0x50, 0x4b, 0x01, 0x02][..], 24)] {
            let at = zip.windows(4).position(|w| w == signature).expect("a header");
            zip[at + offset..at + offset + 4].copy_from_slice(&declared.to_le_bytes());
        }
    }

    #[test]
    fn an_entry_that_expands_past_the_size_it_declares_never_yields_more_than_the_limit() {
        let mut bytes = zipped(|w| file(w, "bomb", &vec![0u8; 200_000])).into_inner();
        lie_about_size(&mut bytes, 10);

        // The declared total (10 bytes) passes the archive check; the read is what has to hold.
        let mut a =
            Archive::open(Cursor::new(bytes), Limits { expanded_bytes: 1000, entry_bytes: 1000, ..Limits::default() })
                .unwrap();

        match a.read("bomb") {
            Ok(Some(read)) => assert!(read.len() <= 1000, "{} bytes came out", read.len()),
            Ok(None) => panic!("the entry is listed"),
            Err(_) => {}
        }
    }

    #[test]
    fn two_entries_with_one_name_are_one_entry_so_preview_and_import_agree() {
        let z = zipped(|w| {
            file(w, "conversations.json", b"first");
            // The writer refuses a repeated name, so the second is renamed in place afterwards.
            file(w, "conversations.jsoN", b"second");
        });
        let mut bytes = z.into_inner();
        while let Some(at) = bytes.windows(18).position(|w| w == b"conversations.jsoN") {
            bytes[at + 17] = b'n';
        }

        let mut a = Archive::open(Cursor::new(bytes), Limits::default()).unwrap();

        // The zip reader keeps one entry per name, the later one. What matters is that a preview
        // and the import that follows read the same bytes: there is one entry, so they do.
        assert_eq!(a.names(), ["conversations.json"]);
        assert_eq!(a.read("conversations.json").unwrap().as_deref(), Some(&b"second"[..]));
    }
}
