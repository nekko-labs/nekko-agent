//! The few PDFium calls reading a document needs (its text, and a picture of a page), bound at run time from the
//! library beside the executable. PDFium is not thread-safe: one lock holds
//! the library for a whole document.

use std::ffi::{c_char, c_float, c_int, c_ulong, c_void};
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
    page_width: unsafe extern "system" fn(Handle) -> c_float,
    page_height: unsafe extern "system" fn(Handle) -> c_float,
    bitmap: unsafe extern "system" fn(c_int, c_int, c_int) -> Handle,
    fill: unsafe extern "system" fn(Handle, c_int, c_int, c_int, c_int, c_ulong),
    render: unsafe extern "system" fn(Handle, Handle, c_int, c_int, c_int, c_int, c_int, c_int),
    buffer: unsafe extern "system" fn(Handle) -> *const u8,
    stride: unsafe extern "system" fn(Handle) -> c_int,
    free_bitmap: unsafe extern "system" fn(Handle),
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
            page_width: f!(b"FPDF_GetPageWidthF\0"),
            page_height: f!(b"FPDF_GetPageHeightF\0"),
            bitmap: f!(b"FPDFBitmap_Create\0"),
            fill: f!(b"FPDFBitmap_FillRect\0"),
            render: f!(b"FPDF_RenderPageBitmap\0"),
            buffer: f!(b"FPDFBitmap_GetBuffer\0"),
            stride: f!(b"FPDFBitmap_GetStride\0"),
            free_bitmap: f!(b"FPDFBitmap_Destroy\0"),
            _library: lib,
        }))
    }
});

/// A page as RGB pixels with their size, at `dpi` unless its long side would pass `max_side`.
pub fn page_pixels(bytes: &[u8], index: usize, dpi: f32, max_side: f32) -> Result<(Vec<u8>, u32, u32), String> {
    const ANNOTATIONS: c_int = 1;
    const WHITE: c_ulong = 0xFFFF_FFFF;
    let pdfium = PDFIUM.as_ref().map_err(Clone::clone)?.lock().unwrap_or_else(|e| e.into_inner());
    // SAFETY: as in `page_texts`; the bitmap is ours from creation to its one
    // destroy, and rows are read within the height and stride PDFium reports.
    unsafe {
        let doc = open(&pdfium, bytes)?;
        let page = (pdfium.load_page)(doc, index as c_int);
        let out = if page.is_null() {
            Err("This PDF has no such page.".to_string())
        } else {
            let (w, h) = ((pdfium.page_width)(page).max(1.0), (pdfium.page_height)(page).max(1.0));
            let scale = (dpi / 72.0).min(max_side / w.max(h));
            let (w, h) = (((w * scale) as c_int).max(1), ((h * scale) as c_int).max(1));
            let bitmap = (pdfium.bitmap)(w, h, 0);
            let out = if bitmap.is_null() {
                Err("This page is too large to draw.".to_string())
            } else {
                (pdfium.fill)(bitmap, 0, 0, w, h, WHITE);
                (pdfium.render)(bitmap, page, 0, 0, w, h, 0, ANNOTATIONS);
                let (start, stride) = ((pdfium.buffer)(bitmap), (pdfium.stride)(bitmap).max(0) as usize);
                let mut rgb = Vec::with_capacity((w * h) as usize * 3);
                for y in 0..h as usize {
                    // BGRx, as FPDFBitmap_Create makes without alpha.
                    let row = std::slice::from_raw_parts(start.add(y * stride), w as usize * 4);
                    rgb.extend(row.chunks_exact(4).flat_map(|p| [p[2], p[1], p[0]]));
                }
                (pdfium.free_bitmap)(bitmap);
                Ok((rgb, w as u32, h as u32))
            };
            (pdfium.close_page)(page);
            out
        };
        (pdfium.close)(doc);
        out
    }
}

/// # Safety
/// `bytes` must outlive the document, which the caller closes once.
unsafe fn open(pdfium: &Pdfium, bytes: &[u8]) -> Result<Handle, String> {
    // SAFETY: the pointer and length are one live slice; no password is a null pointer.
    unsafe {
        let doc = (pdfium.load)(bytes.as_ptr().cast(), bytes.len(), std::ptr::null());
        if doc.is_null() {
            return Err(match (pdfium.last_error)() {
                4 => "This PDF needs a password.".into(),
                _ => "This PDF is damaged or is not a PDF.".into(),
            });
        }
        Ok(doc)
    }
}

/// The text of each page, at most `max_pages` of them and `max_chars` in all,
/// with the document's real page count.
pub fn page_texts(bytes: &[u8], max_pages: usize, max_chars: usize) -> Result<(Vec<String>, usize), String> {
    let pdfium = PDFIUM.as_ref().map_err(Clone::clone)?.lock().unwrap_or_else(|e| e.into_inner());
    // SAFETY: `bytes` outlives the document, every handle is checked before use
    // and closed once, and the text buffer holds the count PDFium reported plus its NUL.
    unsafe {
        let doc = open(&pdfium, bytes)?;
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
