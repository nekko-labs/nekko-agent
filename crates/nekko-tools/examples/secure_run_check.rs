//! Reads a reply on stdin and prints how the engine reads its `secure-run`
//! blocks: how the taught rule is tried against real models.
//! `cargo run -p nekko-tools --example secure_run_check < reply.md`
use nekko_tools::secure_run::{blocks, parse};

fn main() {
    let reply = std::io::read_to_string(std::io::stdin()).unwrap_or_default();
    let found = blocks(&reply);
    println!("{} block(s)", found.len());
    for body in found {
        match parse(body) {
            Ok(card) => println!("OK {}", serde_json::to_string(&card).unwrap_or_default()),
            Err(why) => println!("REFUSED {why}"),
        }
    }
}
