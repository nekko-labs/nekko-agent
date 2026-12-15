//! The few PDFium calls text extraction needs, bound at run time from the
//! library beside the executable. PDFium is not thread-safe: one lock holds
//! the library for a whole document.

use std::ffi::{c_char, c_int, c_ulong, c_void};
use std::path::PathBuf;
use std::sync::{LazyLock, Mutex};

type Handle = *mut c_void;

struct Pdfium {
    load: unsafe extern "system" fn(*const c_void, usize, *const c_char) -> Handle,
    last_error: unsafe extern "system" fn() -> c_ulong,
    close: unsafe extern "system" fn(Handle),
    page_count: unsafe extern "system" fn(Handle) -> c_int,
    load_page: unsafe extern "system" fn(Handle, c_int) -> Handle,
    close_page: unsafe extern "system" fn(Handle),
    load_text: unsafe extern "system" fn(Handle) -> Handle,
    close_text: unsafe extern "system" fn(Handle),
    count_chars: unsafe extern "system" fn(Handle) -> c_int,
    get_text: unsafe extern "system" fn(Handle, c_int, c_int, *mut u16) -> c_int,
    /// Keeps the functions above valid.
    _library: libloading::Library,
}

const NAME: &str = if cfg!(windows) {
    "pdfium.dll"
} else if cfg!(target_os = "macos") {
    "libpdfium.dylib"
} else {
    "libpdfium.so"
};

/// Beside the executable, or one folder up (a test runs from `deps`). Never the
/// system's search path: only the copy this build shipped is loaded.
fn library_path() -> Option<PathBuf> {
    let exe = std::env::current_exe().ok()?;
    exe.ancestors().skip(1).take(2).map(|d| d.join(NAME)).find(|p| p.is_file())
}

static PDFIUM: LazyLock<Result<Mutex<Pdfium>, String>> = LazyLock::new(|| {
    let path = library_path().ok_or("This build cannot read PDFs: its PDFium library is missing.")?;
    // SAFETY: the library is the pinned PDFium build.rs checked, and the
    // signatures are those of its public headers (fpdfview.h, fpdf_text.h).
    unsafe {
        let lib = libloading::Library::new(&path).map_err(|e| format!("Could not load PDFium: {e}"))?;
        macro_rules! f {
            ($name:literal) => {
                *lib.get($name).map_err(|e| format!("PDFium is missing a function: {e}"))?
            };
        }
        let init: unsafe extern "system" fn() = f!(b"FPDF_InitLibrary\0");
        init();
        Ok(Mutex::new(Pdfium {
            load: f!(b"FPDF_LoadMemDocument64\0"),
            last_error: f!(b"FPDF_GetLastError\0"),
            close: f!(b"FPDF_CloseDocument\0"),
            page_count: f!(b"FPDF_GetPageCount\0"),
            load_page: f!(b"FPDF_LoadPage\0"),
            close_page: f!(b"FPDF_ClosePage\0"),
            load_text: f!(b"FPDFText_LoadPage\0"),
            close_text: f!(b"FPDFText_ClosePage\0"),
            count_chars: f!(b"FPDFText_CountChars\0"),
            get_text: f!(b"FPDFText_GetText\0"),
            _library: lib,
        }))
    }
});

/// The text of each page, at most `max_pages` of them and `max_chars` in all,
/// with the document's real page count.
pub fn page_texts(bytes: &[u8], max_pages: usize, max_chars: usize) -> Result<(Vec<String>, usize), String> {
    let pdfium = PDFIUM.as_ref().map_err(Clone::clone)?.lock().unwrap_or_else(|e| e.into_inner());
    // SAFETY: `bytes` outlives the document, every handle is checked before use
    // and closed once, and the text buffer holds the count PDFium reported plus its NUL.
    unsafe {
        let doc = (pdfium.load)(bytes.as_ptr().cast(), bytes.len(), std::ptr::null());
        if doc.is_null() {
            return Err(match (pdfium.last_error)() {
                4 => "This PDF needs a password.".into(),
                _ => "This PDF is damaged or is not a PDF.".into(),
            });
        }
        let total = (pdfium.page_count)(doc).max(0) as usize;
        let mut left = max_chars;
        let mut pages = Vec::new();
        for i in 0..total.min(max_pages) {
            if left == 0 {
                break;
            }
            let mut text = String::new();
            let page = (pdfium.load_page)(doc, i as c_int);
            if !page.is_null() {
                let handle = (pdfium.load_text)(page);
                if !handle.is_null() {
                    let count = ((pdfium.count_chars)(handle).max(0) as usize).min(left);
                    let mut buf = vec![0u16; count + 1];
                    let wrote = (pdfium.get_text)(handle, 0, count as c_int, buf.as_mut_ptr()).max(0) as usize;
                    left -= count;
                    let units = &buf[..wrote.min(buf.len())];
                    let units = units.split(|u| *u == 0).next().unwrap_or_default();
                    text = String::from_utf16_lossy(units);
                    (pdfium.close_text)(handle);
                }
                (pdfium.close_page)(page);
            }
            pages.push(text);
        }
        (pdfium.close)(doc);
        Ok((pages, total))
    }
}
