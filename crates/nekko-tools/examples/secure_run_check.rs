//! Reads a reply on stdin and prints how the engine reads its `secure-run`
//! blocks: how the taught rule is tried against real models.
//! `cargo run -p nekko-tools --example secure_run_check < reply.md`
use nekko_tools::secure_run::{blocks, mend, parse};

fn main() {
    let reply = std::io::read_to_string(std::io::stdin()).unwrap_or_default();
    let mended = mend(&reply);
    if mended.is_some() {
        println!("MENDED");
    }
    let reply = mended.unwrap_or(reply);
    let found = blocks(&reply);
    println!("{} block(s)", found.len());
    for body in found {
        match parse(body) {
            Ok(card) => println!("OK {}", serde_json::to_string(&card).unwrap_or_default()),
            Err(why) => println!("REFUSED {why}"),
        }
    }
}
