//! Reads documents a user attaches. A PDF is someone else's file and PDFium is
//! C++, so the daemon reads each one in a short-lived copy of itself
//! (`nekkod --read-pdf <path>`): a crash, a hang or a huge page ends that
//! process, not the daemon. A scan has no text to read: each page is drawn the
//! same way (`--draw-pdf-page`) and goes to the recognizer, when one is set.

mod pdfium;

use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::{Arc, LazyLock, Mutex, OnceLock};
use std::time::{Duration, Instant, SystemTime};

/// The argument that makes `nekkod` read one PDF, print it as JSON and exit.
pub const READ_PDF_ARG: &str = "--read-pdf";

/// The argument that makes `nekkod` draw one page of a PDF, print it as a PNG and exit.
pub const DRAW_PAGE_ARG: &str = "--draw-pdf-page";

/// Sharp enough for small print; the long side is held to what the recognizer takes in.
const DRAW_DPI: f32 = 200.0;
pub const DRAW_MAX_SIDE: u32 = 2400;

const MAX_FILE: u64 = 200 * 1024 * 1024;
const MAX_PAGES: usize = 2000;
const MAX_CHARS: usize = 4_000_000;
/// The child's JSON: the text as UTF-8, with room for escapes.
const MAX_OUTPUT: u64 = 32 * 1024 * 1024;
/// One drawn page: more than its raw pixels at the longest side.
const MAX_DRAWN: u64 = 24 * 1024 * 1024;
const TIMEOUT: Duration = Duration::from_secs(20);
const CACHE: usize = 16;

/// A PDF's text, page by page. `pages` can stop short of `total` in a very long one.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Pdf {
    pub pages: Vec<String>,
    pub total: usize,
    /// The text was recognized from pictures of the pages, so it can be wrong.
    #[serde(default)]
    pub recognized: bool,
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
        let mut out = if self.recognized {
            format!("(PDF scan, {}. {RECOGNIZED})", count(self.total))
        } else {
            format!("(PDF, {})", count(self.total))
        };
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

/// What the model is told about recognized text.
const RECOGNIZED: &str =
    "The text was recognized from a picture and can be wrong: say so when a name, number or date matters";

fn count(pages: usize) -> String {
    if pages == 1 { "1 page".into() } else { format!("{pages} pages") }
}

/// Whether the path names a PDF.
pub fn is_pdf(path: &str) -> bool {
    Path::new(path).extension().is_some_and(|e| e.eq_ignore_ascii_case("pdf"))
}

/// Read a PDF in this process. The daemon calls [`read_pdf`] instead.
pub fn read_pdf_here(path: &Path) -> Result<Pdf, String> {
    let bytes = open(path)?;
    let (pages, total) = pdfium::page_texts(&bytes, MAX_PAGES, MAX_CHARS)?;
    Ok(Pdf { pages, total, recognized: false })
}

fn open(path: &Path) -> Result<Vec<u8>, String> {
    let file = std::fs::File::open(path).map_err(|e| format!("Could not open the PDF: {e}"))?;
    let mut bytes = Vec::new();
    file.take(MAX_FILE + 1).read_to_end(&mut bytes).map_err(|e| format!("Could not read the PDF: {e}"))?;
    if bytes.len() as u64 > MAX_FILE {
        return Err("This PDF is over 200 MB.".into());
    }
    Ok(bytes)
}

/// `nekkod --read-pdf <path>`: one line of JSON, `{"ok": Pdf}` or `{"error": text}`.
pub fn read_pdf_command(path: &str) {
    let answer = match read_pdf_here(Path::new(path)) {
        Ok(pdf) => serde_json::json!({ "ok": pdf }),
        Err(e) => serde_json::json!({ "error": e }),
    };
    println!("{answer}");
}

/// Draw a page (from 0) in this process, as a PNG. Empty when the page is blank.
fn draw_page_here(path: &Path, index: usize) -> Result<Vec<u8>, String> {
    let (rgb, width, height) = pdfium::page_pixels(&open(path)?, index, DRAW_DPI, DRAW_MAX_SIDE as f32)?;
    // A recognizer makes text up for an empty page.
    if rgb.iter().all(|v| *v > 245) {
        return Ok(Vec::new());
    }
    let mut out = Vec::new();
    let mut encoder = png::Encoder::new(&mut out, width, height);
    encoder.set_color(png::ColorType::Rgb);
    encoder.set_depth(png::BitDepth::Eight);
    encoder.set_compression(png::Compression::Fast);
    let mut writer = encoder.write_header().map_err(|e| e.to_string())?;
    writer.write_image_data(&rgb).map_err(|e| e.to_string())?;
    writer.finish().map_err(|e| e.to_string())?;
    Ok(out)
}

/// `nekkod --draw-pdf-page <path> <page from 0>`: `.` and the PNG, or `!` and why not.
pub fn draw_page_command(path: &str, index: &str) {
    use std::io::Write;
    let answer = index.parse().map_err(|_| "No page was asked for.".to_string());
    let mut out = std::io::stdout().lock();
    let _ = match answer.and_then(|i| draw_page_here(Path::new(path), i)) {
        Ok(png) => out.write_all(b".").and_then(|()| out.write_all(&png)),
        Err(e) => write!(out, "!{e}"),
    };
    let _ = out.flush();
}

/// A page (from 0) of a PDF as a PNG; empty for a blank page.
pub fn draw_page(path: &str, index: usize) -> Result<Vec<u8>, String> {
    let Some(exe) = daemon() else { return draw_page_here(Path::new(path), index) };
    let mut out = run_child(&exe, &[DRAW_PAGE_ARG, path, &index.to_string()], MAX_DRAWN)?;
    match out.first() {
        Some(b'.') => {
            out.remove(0);
            Ok(out)
        }
        Some(b'!') => Err(String::from_utf8_lossy(&out[1..]).into_owned()),
        _ => Err("This page could not be drawn.".into()),
    }
}

type Recognizer = Box<dyn Fn(&str) -> Option<Answer> + Send + Sync>;

static RECOGNIZER: OnceLock<Recognizer> = OnceLock::new();

/// Set what reads scans and photos (OCR). It answers `None` when it is not
/// installed, and blocks while it reads, so it is called off the async threads.
pub fn set_recognizer(recognizer: impl Fn(&str) -> Option<Answer> + Send + Sync + 'static) {
    let _ = RECOGNIZER.set(Box::new(recognizer));
}

/// A PDF's text, recognized from its pages when it is a scan and OCR is installed.
pub fn read_document(path: &str) -> Answer {
    let pdf = read_pdf(path)?;
    if !pdf.is_scan() {
        return Ok(pdf);
    }
    RECOGNIZER.get().and_then(|r| r(path)).unwrap_or(Ok(pdf))
}

/// The text in a photo as the model reads it; `None` without OCR.
pub fn read_photo(path: &str) -> Option<String> {
    Some(match RECOGNIZER.get()?(path)? {
        Ok(read) if read.is_scan() => {
            "(a photo with no text clear enough to read. What it shows is not included.)".into()
        }
        Ok(read) => {
            format!("(Text in a photo. {RECOGNIZED}. What else it shows is not included.)\n{}", read.pages.join("\n"))
        }
        Err(e) => format!("(a photo: contents not included. {e})"),
    })
}

/// The file as it was read: a changed file is read again.
pub type Key = (PathBuf, u64, Option<SystemTime>);
pub type Answer = Result<Arc<Pdf>, String>;

pub fn key_of(path: &str) -> Result<Key, String> {
    let meta = std::fs::metadata(path).map_err(|e| format!("Could not open the file: {e}"))?;
    Ok((PathBuf::from(path), meta.len(), meta.modified().ok()))
}

/// The daemon's own executable; in a test there is none, and the work is done in place.
fn daemon() -> Option<PathBuf> {
    std::env::current_exe().ok().filter(|e| e.file_stem().is_some_and(|s| s == "nekkod"))
}

static READ: LazyLock<Mutex<HashMap<Key, (Instant, Answer)>>> = LazyLock::new(Default::default);

/// A PDF's text, kept while the file is unchanged: a chat sends its attached
/// files on every turn.
pub fn read_pdf(path: &str) -> Answer {
    let key = key_of(path)?;
    if let Some((used, answer)) = READ.lock().unwrap_or_else(|e| e.into_inner()).get_mut(&key) {
        *used = Instant::now();
        return answer.clone();
    }
    let answer = match daemon() {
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
    let out = run_child(exe, &[READ_PDF_ARG, path], MAX_OUTPUT)?;
    let mut answer: serde_json::Value =
        serde_json::from_slice(&out).map_err(|_| "This PDF could not be read.".to_string())?;
    match answer.get("error").and_then(|e| e.as_str()) {
        Some(e) => Err(e.to_string()),
        None => serde_json::from_value(answer["ok"].take()).map_err(|_| "This PDF could not be read.".into()),
    }
}

/// What a copy of the daemon prints for `args`, held to `max` bytes and [`TIMEOUT`].
fn run_child(exe: &Path, args: &[&str], max: u64) -> Result<Vec<u8>, String> {
    let mut cmd = std::process::Command::new(exe);
    cmd.args(args)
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
        let _ = stdout.take(max).read_to_end(&mut out);
        let _ = tx.send(out);
    });
    let out = rx.recv_timeout(TIMEOUT);
    // Finished, over the cap or out of time: either way it has nothing more to say.
    let _ = child.kill();
    let _ = child.wait();
    out.map_err(|_| "This PDF took too long to read.".to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn draws_a_page_and_says_when_it_is_blank() {
        let page = |content: &str| {
            format!(
                "%PDF-1.4\n1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n2 0 obj << /Type /Pages /Count 1 /Kids [3 0 R] >> endobj\n3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R >> endobj\n4 0 obj << /Length {} >> stream\n{content}\nendstream endobj\ntrailer << /Root 1 0 R >>\n%%EOF",
                content.len()
            )
        };
        let path = std::env::temp_dir().join(format!("nekko-docs-draw-{}.pdf", std::process::id()));
        std::fs::write(&path, page("1 0 0 rg 0 421 595 421 re f")).unwrap();
        let png = draw_page_here(&path, 0).unwrap();
        let mut reader = png::Decoder::new(std::io::Cursor::new(png)).read_info().unwrap();
        let mut pixels = vec![0; reader.output_buffer_size().unwrap()];
        let info = reader.next_frame(&mut pixels).unwrap();
        assert_eq!((info.width, info.height), (1652, 2338));
        assert_eq!(pixels[..3], [255, 0, 0], "red at the top, not blue");
        assert_eq!(pixels[pixels.len() - 3..], [255, 255, 255]);
        std::fs::write(&path, page("")).unwrap();
        assert_eq!(draw_page_here(&path, 0).unwrap(), Vec::<u8>::new());
        assert!(draw_page_here(&path, 5).is_err());
        let _ = std::fs::remove_file(&path);
    }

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
