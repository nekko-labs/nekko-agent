//! Make an inspection copy without writing to the original (including via a symlink).
use std::io::Write;

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let args: Vec<_> = std::env::args().skip(1).collect();
    let [source, output] = args.as_slice() else {
        return Err("usage: evidence_preview <screenshot.png> <new-inspection-copy.webp>".into());
    };
    if !output.to_ascii_lowercase().ends_with(".webp") {
        return Err("the inspection copy must end in .webp".into());
    }
    let preview = nekko_workspace::files::make_image_preview(source, 1_200)?.ok_or("image could not be decoded")?;
    let mut file = std::fs::OpenOptions::new().write(true).create_new(true).open(output)?;
    file.write_all(&preview)?;
    println!("{output} ({} bytes)", preview.len());
    Ok(())
}
