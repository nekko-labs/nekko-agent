//! Reads documents a user attaches. A PDF is someone else's file and PDFium is
//! C++, so the daemon reads each one in a short-lived copy of itself
//! (`nekkod --read-pdf <path>`): a crash, a hang or a huge page ends that
//! process, not the daemon.

mod pdfium;

use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::{Arc, LazyLock, Mutex};
use std::time::{Duration, Instant, SystemTime};

/// The argument that makes `nekkod` read one PDF, print it as JSON and exit.
pub const READ_PDF_ARG: &str = "--read-pdf";

const MAX_FILE: u64 = 200 * 1024 * 1024;
const MAX_PAGES: usize = 2000;
const MAX_CHARS: usize = 4_000_000;
/// The child's JSON: the text as UTF-8, with room for escapes.
const MAX_OUTPUT: u64 = 32 * 1024 * 1024;
const TIMEOUT: Duration = Duration::from_secs(20);
const CACHE: usize = 16;

/// A PDF's text, page by page. `pages` can stop short of `total` in a very long one.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Pdf {
    pub pages: Vec<String>,
    pub total: usize,
}

impl Pdf {
    /// No page has any text: pictures of pages, which only a model that sees or OCR can read.
    pub fn is_scan(&self) -> bool {
        self.pages.iter().all(|p| p.trim().is_empty())
    }

    /// The document as the model reads it, each page under its number, and a
    /// page without text said to be one rather than left out.
    pub fn to_text(&self) -> String {
        if self.is_scan() {
            return format!(
                "(This PDF is a scan: {} with no text in the file, so its contents are not included. Say so rather than guessing what it says.)",
                count(self.total)
            );
        }
        let mut out = format!("(PDF, {})", count(self.total));
        for (i, page) in self.pages.iter().enumerate() {
            let text = page.trim();
            if text.is_empty() {
                out.push_str(&format!("\n\n[Page {}: no text on this page; it may be a scan or a picture]", i + 1));
            } else {
                out.push_str(&format!("\n\n[Page {}]\n{}", i + 1, text.replace("\r\n", "\n")));
            }
        }
        if self.pages.len() < self.total {
            out.push_str(&format!("\n\n(Pages after {} were not read.)", self.pages.len()));
        }
        out
    }
}

fn count(pages: usize) -> String {
    if pages == 1 { "1 page".into() } else { format!("{pages} pages") }
}

/// Whether the path names a PDF.
pub fn is_pdf(path: &str) -> bool {
    Path::new(path).extension().is_some_and(|e| e.eq_ignore_ascii_case("pdf"))
}

/// Read a PDF in this process. The daemon calls [`read_pdf`] instead.
pub fn read_pdf_here(path: &Path) -> Result<Pdf, String> {
    let file = std::fs::File::open(path).map_err(|e| format!("Could not open the PDF: {e}"))?;
    let mut bytes = Vec::new();
    file.take(MAX_FILE + 1).read_to_end(&mut bytes).map_err(|e| format!("Could not read the PDF: {e}"))?;
    if bytes.len() as u64 > MAX_FILE {
        return Err("This PDF is over 200 MB.".into());
    }
    let (pages, total) = pdfium::page_texts(&bytes, MAX_PAGES, MAX_CHARS)?;
    Ok(Pdf { pages, total })
}

/// `nekkod --read-pdf <path>`: one line of JSON, `{"ok": Pdf}` or `{"error": text}`.
pub fn read_pdf_command(path: &str) {
    let answer = match read_pdf_here(Path::new(path)) {
        Ok(pdf) => serde_json::json!({ "ok": pdf }),
        Err(e) => serde_json::json!({ "error": e }),
    };
    println!("{answer}");
}

/// The file as it was read: a changed file is read again.
type Key = (PathBuf, u64, Option<SystemTime>);
type Answer = Result<Arc<Pdf>, String>;

static READ: LazyLock<Mutex<HashMap<Key, (Instant, Answer)>>> = LazyLock::new(Default::default);

/// A PDF's text, kept while the file is unchanged: a chat sends its attached
/// files on every turn.
pub fn read_pdf(path: &str) -> Answer {
    let meta = std::fs::metadata(path).map_err(|e| format!("Could not open the PDF: {e}"))?;
    let key: Key = (PathBuf::from(path), meta.len(), meta.modified().ok());
    if let Some((used, answer)) = READ.lock().unwrap_or_else(|e| e.into_inner()).get_mut(&key) {
        *used = Instant::now();
        return answer.clone();
    }
    let exe = std::env::current_exe().ok().filter(|e| e.file_stem().is_some_and(|s| s == "nekkod"));
    let answer = match exe {
        Some(exe) => read_in_child(&exe, path),
        None => read_pdf_here(Path::new(path)),
    }
    .map(Arc::new);
    let mut read = READ.lock().unwrap_or_else(|e| e.into_inner());
    if read.len() >= CACHE
        && let Some(oldest) = read.iter().min_by_key(|(_, (used, _))| *used).map(|(k, _)| k.clone())
    {
        read.remove(&oldest);
    }
    read.insert(key, (Instant::now(), answer.clone()));
    answer
}

fn read_in_child(exe: &Path, path: &str) -> Result<Pdf, String> {
    let mut cmd = std::process::Command::new(exe);
    cmd.arg(READ_PDF_ARG)
        .arg(path)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    let mut child = cmd.spawn().map_err(|e| format!("Could not start the PDF reader: {e}"))?;
    let stdout = child.stdout.take().ok_or("The PDF reader has no output.")?;
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let mut out = Vec::new();
        let _ = stdout.take(MAX_OUTPUT).read_to_end(&mut out);
        let _ = tx.send(out);
    });
    let out = rx.recv_timeout(TIMEOUT);
    // Finished, over the cap or out of time: either way it has nothing more to say.
    let _ = child.kill();
    let _ = child.wait();
    let out = out.map_err(|_| "This PDF took too long to read.".to_string())?;
    let mut answer: serde_json::Value =
        serde_json::from_slice(&out).map_err(|_| "This PDF could not be read.".to_string())?;
    match answer.get("error").and_then(|e| e.as_str()) {
        Some(e) => Err(e.to_string()),
        None => serde_json::from_value(answer["ok"].take()).map_err(|_| "This PDF could not be read.".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A PDF whose Japanese font is named but not embedded, in the predefined
    /// `UniJIS-UCS2-H` encoding: what TCPDF writes for Japanese quotes and
    /// invoices. Readers without the CMap return nothing and report success.
    /// `None` is a page with no text.
    fn pdf(pages: &[Option<&[&str]>]) -> Vec<u8> {
        let mut objects = vec![
            "<< /Type /Catalog /Pages 2 0 R >>".to_string(),
            format!(
                "<< /Type /Pages /Count {} /Kids [{}] >>",
                pages.len(),
                (0..pages.len()).map(|i| format!("{} 0 R", 6 + i * 2)).collect::<Vec<_>>().join(" ")
            ),
            "<< /Type /Font /Subtype /Type0 /BaseFont /KozGoPro-Medium-Acro-UniJIS-UCS2-H /Encoding /UniJIS-UCS2-H /DescendantFonts [4 0 R] >>".into(),
            "<< /Type /Font /Subtype /CIDFontType0 /BaseFont /KozGoPro-Medium-Acro /CIDSystemInfo << /Registry (Adobe) /Ordering (Japan1) /Supplement 4 >> /FontDescriptor 5 0 R /DW 1000 >>".into(),
            "<< /Type /FontDescriptor /FontName /KozGoPro-Medium-Acro /Flags 4 /FontBBox [-149 -374 1254 1008] /ItalicAngle 0 /Ascent 880 /Descent -120 /CapHeight 763 /StemV 99 >>".into(),
        ];
        for (i, page) in pages.iter().enumerate() {
            objects.push(format!("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R >> >> /Contents {} 0 R >>", 7 + i * 2));
            let mut content = String::new();
            for (n, line) in page.unwrap_or_default().iter().enumerate() {
                let hex: String = line.encode_utf16().map(|u| format!("{u:04X}")).collect();
                content.push_str(&format!("BT /F1 12 Tf 50 {} Td <{hex}> Tj ET\n", 780 - n * 30));
            }
            objects.push(format!("<< /Length {} >>\nstream\n{content}endstream", content.len()));
        }
        let mut out = b"%PDF-1.7\n".to_vec();
        let mut offsets = Vec::new();
        for (i, body) in objects.iter().enumerate() {
            offsets.push(out.len());
            out.extend_from_slice(format!("{} 0 obj\n{body}\nendobj\n", i + 1).as_bytes());
        }
        let xref = out.len();
        out.extend_from_slice(format!("xref\n0 {}\n0000000000 65535 f \n", objects.len() + 1).as_bytes());
        for o in offsets {
            out.extend_from_slice(format!("{o:010} 00000 n \n").as_bytes());
        }
        out.extend_from_slice(
            format!("trailer\n<< /Size {} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF", objects.len() + 1).as_bytes(),
        );
        out
    }

    fn write(name: &str, bytes: &[u8]) -> String {
        let dir = std::env::temp_dir().join(format!("nekko-docs-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join(name);
        std::fs::write(&path, bytes).unwrap();
        path.to_string_lossy().into_owned()
    }

    #[test]
    fn reads_japanese_whose_font_is_not_embedded() {
        let path = write("quote.pdf", &pdf(&[Some(&["御見積書", "エアコン 3台 ￥965,000"]), Some(&["合計"])]));
        let read = read_pdf(&path).unwrap();
        assert_eq!(read.total, 2);
        let text = read.to_text();
        assert!(text.starts_with("(PDF, 2 pages)\n\n[Page 1]\n御見積書"), "{text}");
        assert!(text.contains("エアコン 3台 ￥965,000") && text.contains("[Page 2]\n合計"), "{text}");
    }

    #[test]
    fn a_page_without_text_is_said_to_have_none() {
        let mixed = read_pdf(&write("mixed.pdf", &pdf(&[Some(&["表紙"]), None]))).unwrap();
        assert!(!mixed.is_scan());
        assert!(mixed.to_text().contains("[Page 2: no text on this page"));
        let scan = read_pdf(&write("scan.pdf", &pdf(&[None]))).unwrap();
        assert!(scan.is_scan());
        assert!(scan.to_text().contains("is a scan: 1 page with no text"));
    }

    #[test]
    fn a_file_that_is_not_a_pdf_is_an_error_and_a_changed_one_is_read_again() {
        let path = write("later.pdf", b"%PDF-1.7 \x00\x01binary");
        assert!(read_pdf(&path).unwrap_err().contains("damaged"));
        write("later.pdf", &pdf(&[Some(&["今読める"])]));
        assert!(read_pdf(&path).unwrap().to_text().contains("今読める"));
    }
}
