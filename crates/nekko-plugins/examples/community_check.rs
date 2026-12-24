//! Checks a change to the community plugin catalog (#4704), as its repository's CI does.
//!
//! ```sh
//! cargo run -q -p nekko-plugins --example community_check -- <index.json> <the base's index.json> <GitHub login>
//! ```
//!
//! People change only their own entries, a listed version never changes, and each new release's files, fetched at the
//! commit it pins, are what the entry says. Nothing from a plugin is run.

use nekko_plugins::catalog::{
    Catalog, CatalogEntry, Release, check_listed, new_releases, parse_catalog, review_change,
};

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let [head, base, login] = args.as_slice() else {
        eprintln!("usage: community_check <index.json> <the base's index.json> <GitHub login>");
        std::process::exit(2);
    };
    let (head, base) = (read(head), read(base));
    let mut problems = review_change(&base, &head, login);
    // Someone who may not change an entry doesn't get its files fetched either.
    if problems.is_empty() {
        for (entry, release) in new_releases(&base, &head) {
            println!("Checking {} {} from {}", entry.id, release.version, entry.source.repo);
            problems.extend(files_at(entry, release).map_or_else(|e| e, |files| check_listed(entry, release, files)));
        }
    }
    if problems.is_empty() {
        return println!("This change can be listed.");
    }
    problems.iter().for_each(|p| eprintln!("{p}"));
    std::process::exit(1);
}

fn read(path: &str) -> Catalog {
    std::fs::read_to_string(path).map_err(|e| e.to_string()).and_then(|t| parse_catalog(&t, false)).unwrap_or_else(
        |e| {
            eprintln!("{path}: {e}");
            std::process::exit(1);
        },
    )
}

type Files = std::collections::BTreeMap<String, Vec<u8>>;

fn files_at(entry: &CatalogEntry, release: &Release) -> Result<Files, Vec<String>> {
    let at = |e: String| vec![format!("{} {}: {e}", entry.id, release.version)];
    let url = format!("https://github.com/{}", entry.source.repo);
    let fetched = nekko_plugins::git::fetch(&url, Some(&release.commit)).map_err(at)?;
    let folder = entry.source.path.as_ref().map_or_else(|| fetched.path().to_path_buf(), |p| fetched.path().join(p));
    nekko_plugins::claude_code::read_dir(&folder)
}
