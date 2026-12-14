//! Normalize user-supplied HEIC before preview or provider dispatch. The decoder
//! takes bytes, never a user path, URL, or anything from the saved chat store.

use base64::{Engine as _, engine::general_purpose::STANDARD};
use nekko_agent::{ChatMessage, Role};

#[cfg(any(windows, target_os = "macos"))]
const MAX_BYTES: usize = 18 * 1024 * 1024;
const ENCODED_HEADER: usize = 344;
#[cfg(not(windows))]
const UNSUPPORTED: &str =
    "This computer can't open HEIC photos. Export the photo as JPEG or PNG and replace the attachment.";
#[cfg(any(windows, target_os = "macos"))]
const INVALID: &str = "Couldn't open the HEIC photo. Export it as JPEG or PNG and try again.";

fn source(data_url: &str) -> Option<(&str, &str)> {
    let (header, data) = data_url.strip_prefix("data:")?.split_once(',')?;
    Some((header.strip_suffix(";base64")?, data))
}

fn heic_brand(bytes: &[u8]) -> bool {
    if bytes.len() < 16 || &bytes[4..8] != b"ftyp" {
        return false;
    }
    let end = (u32::from_be_bytes(bytes[..4].try_into().unwrap()) as usize).min(bytes.len());
    end >= 16
        && std::iter::once(&bytes[8..12])
            .chain(bytes[16..end].chunks_exact(4))
            .any(|brand| matches!(brand, b"heic" | b"heix" | b"hevc" | b"hevx" | b"heim" | b"heis" | b"hevm" | b"hevs"))
}

fn is_heic(data_url: &str) -> bool {
    let Some((mime, data)) = source(data_url) else { return false };
    match mime.to_ascii_lowercase().as_str() {
        "image/heic" | "image/heif" | "image/heic-sequence" | "image/heif-sequence" => true,
        // FileReader may have stored a generic type for a .heic file before this fix.
        "" | "application/octet-stream" => {
            let n = data.len().min(ENCODED_HEADER) / 4 * 4;
            data.get(..n).and_then(|v| STANDARD.decode(v).ok()).is_some_and(|bytes| heic_brand(&bytes))
        }
        _ => false,
    }
}

/// Retry and follow-ups reuse saved user images. Only change the in-memory
/// provider request, not saved messages, output images, or tool results.
pub async fn normalize_history(messages: &mut [ChatMessage]) -> Result<(), String> {
    for message in messages {
        if message.role != Role::User {
            continue;
        }
        if let Some(images) = &mut message.images {
            for image in images {
                if is_heic(image) {
                    *image = normalize(image).await?;
                }
            }
        }
    }
    Ok(())
}

pub async fn normalize(data_url: &str) -> Result<String, String> {
    #[cfg(not(any(windows, target_os = "macos")))]
    {
        let _ = data_url;
        Err(UNSUPPORTED.into())
    }
    #[cfg(any(windows, target_os = "macos"))]
    {
        use std::time::Duration;
        use tokio::{sync::Semaphore, time::timeout};
        const SIDE: u32 = 2048;
        static DECODERS: Semaphore = Semaphore::const_new(2);
        let (_, data) = source(data_url).ok_or(INVALID)?;
        if data.len() > MAX_BYTES.div_ceil(3) * 4 {
            return Err("This HEIC photo is over 18 MB. Export it as a smaller JPEG and try again.".into());
        }
        let _slot =
            timeout(Duration::from_secs(20), DECODERS.acquire()).await.map_err(|_| INVALID)?.map_err(|_| INVALID)?;
        let bytes = STANDARD.decode(data).map_err(|_| INVALID)?;
        if !heic_brand(&bytes) {
            return Err(INVALID.into());
        }
        #[cfg(windows)]
        let pixels = timeout(
            Duration::from_secs(15),
            tokio::task::spawn_blocking(move || {
                // Keep the permit until the native call returns, even after a timeout.
                let _permit = _slot;
                decode_windows(&bytes, SIDE)
            }),
        )
        .await
        .map_err(|_| INVALID)?
        .map_err(|_| INVALID)??;
        #[cfg(target_os = "macos")]
        let pixels = decode_mac(bytes, SIDE).await?;
        // Re-encode only pixels, never source EXIF (including location) or auxiliary data.
        tokio::task::spawn_blocking(move || {
            let mut jpeg = Vec::new();
            image::codecs::jpeg::JpegEncoder::new_with_quality(&mut jpeg, 90)
                .encode_image(&pixels)
                .map_err(|_| INVALID)?;
            Ok(format!("data:image/jpeg;base64,{}", STANDARD.encode(jpeg)))
        })
        .await
        .map_err(|_| INVALID)?
    }
}

#[cfg(target_os = "macos")]
async fn decode_mac(bytes: Vec<u8>, side: u32) -> Result<image::RgbImage, String> {
    use std::{process::Stdio, time::Duration};
    use tokio::time::timeout;
    let dir = tempfile::tempdir().map_err(|_| INVALID)?;
    let input = dir.path().join("input.heic");
    let output = dir.path().join("output.png");
    tokio::fs::write(&input, bytes).await.map_err(|_| INVALID)?;
    let mut child = tokio::process::Command::new("/usr/bin/sips")
        .args(["-s", "format", "png", "--resampleHeightWidthMax", "2048", "--optimizeColorForSharing"])
        .arg(input)
        .arg("--out")
        .arg(&output)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .spawn()
        .map_err(|_| UNSUPPORTED)?;
    let status = timeout(Duration::from_secs(15), child.wait()).await.map_err(|_| INVALID)?.map_err(|_| INVALID)?;
    if !status.success() {
        return Err(INVALID.into());
    }
    tokio::task::spawn_blocking(move || {
        let _dir = dir;
        let mut reader = image::ImageReader::open(output).map_err(|_| INVALID)?;
        let mut limits = image::Limits::default();
        limits.max_image_width = Some(side);
        limits.max_image_height = Some(side);
        reader.limits(limits);
        Ok(reader.decode().map_err(|_| INVALID)?.into_rgb8())
    })
    .await
    .map_err(|_| INVALID)?
}

#[cfg(windows)]
fn decode_windows(bytes: &[u8], side: u32) -> Result<image::RgbImage, String> {
    use windows::{
        Graphics::Imaging::*,
        Storage::Streams::{DataWriter, InMemoryRandomAccessStream},
    };
    const CODEC: &str = "Couldn't open this HEIC. Check Windows HEIF and HEVC extensions or export as JPEG or PNG.";
    let decode = || -> windows::core::Result<_> {
        let stream = InMemoryRandomAccessStream::new()?;
        let writer = DataWriter::CreateDataWriter(&stream)?;
        writer.WriteBytes(bytes)?;
        writer.StoreAsync()?.join()?;
        writer.DetachStream()?;
        stream.Seek(0)?;
        let decoder = BitmapDecoder::CreateWithIdAsync(BitmapDecoder::HeifDecoderId()?, &stream)?.join()?;
        let (w, h) = (decoder.PixelWidth()?, decoder.PixelHeight()?);
        // Reject implausibly large frames before requesting any pixels.
        if w == 0 || h == 0 || u64::from(w) * u64::from(h) > 64_000_000 {
            return Ok(None);
        }
        let scale = (f64::from(side) / f64::from(w.max(h))).min(1.0);
        let scaled = |n| ((f64::from(n) * scale).round() as u32).max(1);
        let transform = BitmapTransform::new()?;
        transform.SetScaledWidth(scaled(w))?;
        transform.SetScaledHeight(scaled(h))?;
        let data = decoder
            .GetPixelDataTransformedAsync(
                BitmapPixelFormat::Rgba8,
                BitmapAlphaMode::Ignore,
                &transform,
                ExifOrientationMode::RespectExifOrientation,
                ColorManagementMode::ColorManageToSRgb,
            )?
            .join()?;
        let pixels = data.DetachPixelData()?;
        Ok(image::RgbaImage::from_raw(
            scaled(decoder.OrientedPixelWidth()?),
            scaled(decoder.OrientedPixelHeight()?),
            pixels.to_vec(),
        ))
    };
    let rgba = decode().map_err(|_| CODEC)?.ok_or(INVALID)?;
    Ok(image::DynamicImage::ImageRgba8(rgba).into_rgb8())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn recognizes_legacy_heic_but_not_other_images() {
        let header = b"\0\0\0\x18ftypmif1\0\0\0\0mif1heic";
        assert!(is_heic(&format!("data:application/octet-stream;base64,{}", STANDARD.encode(header))));
        assert!(is_heic("data:image/heif;base64,yet-to-validate"));
        assert!(!is_heic("data:image/heif;base64"));
        assert!(!heic_brand(b"\0\0\0\x18ftypavif\0\0\0\0mif1avif"));
        assert!(!is_heic("data:image/jpeg;base64,abc"));
        assert!(!is_heic("https://example.com/photo.heic"));
    }

    #[cfg(windows)]
    #[tokio::test]
    async fn rejects_invalid_or_oversized_input_before_codec() {
        assert_eq!(normalize("data:image/heic;base64,AAAA").await.unwrap_err(), INVALID);
        let large = format!("data:image/heic;base64,{}", "A".repeat(MAX_BYTES / 3 * 4 + 1));
        assert!(normalize(&large).await.unwrap_err().contains("18 MB"));
    }

    #[cfg(any(windows, target_os = "macos"))]
    #[cfg_attr(windows, ignore = "requires optional Windows HEIF and HEVC codecs")]
    #[tokio::test]
    async fn converts_a_saved_user_photo_for_retry_without_changing_the_saved_message() {
        #[cfg(windows)]
        let bytes = {
            use windows::{
                Graphics::Imaging::*,
                Storage::Streams::{DataReader, InMemoryRandomAccessStream},
            };
            let stream = InMemoryRandomAccessStream::new().unwrap();
            let enc =
                BitmapEncoder::CreateAsync(BitmapEncoder::HeifEncoderId().unwrap(), &stream).unwrap().join().unwrap();
            enc.SetPixelData(
                BitmapPixelFormat::Bgra8,
                BitmapAlphaMode::Ignore,
                160,
                100,
                96.,
                96.,
                &[220, 135, 45, 255].repeat(160 * 100),
            )
            .unwrap();
            enc.FlushAsync().unwrap().join().unwrap();
            stream.Seek(0).unwrap();
            let reader = DataReader::CreateDataReader(&stream).unwrap();
            let mut bytes = vec![0; stream.Size().unwrap() as usize];
            reader.LoadAsync(bytes.len() as u32).unwrap().join().unwrap();
            reader.ReadBytes(&mut bytes).unwrap();
            bytes
        };
        #[cfg(target_os = "macos")]
        let bytes = {
            let dir = tempfile::tempdir().unwrap();
            let png = dir.path().join("source.png");
            let heic = dir.path().join("source.heic");
            image::RgbImage::from_pixel(160, 100, image::Rgb([45, 135, 220])).save(&png).unwrap();
            let result = std::process::Command::new("/usr/bin/sips")
                .args(["-s", "format", "heic"])
                .arg(png)
                .arg("--out")
                .arg(&heic)
                .output()
                .unwrap();
            assert!(result.status.success(), "{}", String::from_utf8_lossy(&result.stderr));
            std::fs::read(&heic).unwrap()
        };
        let raw = format!("data:application/octet-stream;base64,{}", STANDARD.encode(bytes));
        let mut saved = ChatMessage::new(Role::User, "Photo");
        saved.images = Some(vec![raw.clone(), "data:image/png;base64,unchanged".into()]);
        let mut outgoing = [saved.clone()];
        normalize_history(&mut outgoing).await.unwrap();
        let images = outgoing[0].images.as_ref().unwrap();
        let (mime, payload) = source(&images[0]).unwrap();
        assert_eq!(mime, "image/jpeg");
        let jpeg = image::load_from_memory(&STANDARD.decode(payload).unwrap()).unwrap().to_rgb8();
        assert_eq!(jpeg.dimensions(), (160, 100));
        assert!(jpeg.get_pixel(80, 50)[2] > 200);
        assert_eq!(images[1], "data:image/png;base64,unchanged");
        assert_eq!(saved.images.unwrap()[0], raw);
        assert!(normalize("data:image/heic;base64,AAAA").await.is_err());
    }
}
