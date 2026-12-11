//! Prints the catalog release entry for one of Nekko's official plugins (#4338).
//!
//! ```sh
//! cargo run -q -p nekko-plugins --example catalog_release -- plugins/<name> <commit>
//! ```
//!
//! `<commit>` is the commit on `main` that last changed the plugin's folder
//! (`git log -1 --format=%H main -- plugins/<name>`). Put the output first in
//! the plugin's `releases` in `plugins/index.json`. See `plugins/README.md`.

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let [folder, commit] = args.as_slice() else {
        eprintln!("usage: catalog_release <plugin folder> <commit>");
        std::process::exit(2);
    };
    let files = match nekko_plugins::claude_code::read_dir(std::path::Path::new(folder)) {
        Ok(f) => f,
        Err(e) => fail(&e),
    };
    match nekko_plugins::catalog::release_of(files, commit) {
        Ok(r) => println!("{}", serde_json::to_string_pretty(&r).unwrap_or_default()),
        Err(e) => fail(&e),
    }
}

fn fail(errors: &[String]) -> ! {
    for e in errors {
        eprintln!("{e}");
    }
    std::process::exit(1);
}
