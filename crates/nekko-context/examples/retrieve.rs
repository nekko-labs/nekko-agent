//! Local, single-snapshot JSONL adapter for Bench. Each request carries a query or a document.
use nekko_context::hybrid::Index;
use serde_json::{Value, json};
use std::io::{self, BufRead, Write};
fn main() -> Result<(), Box<dyn std::error::Error>> {
    let mut index = Index::default();
    for line in io::stdin().lock().lines() {
        let row: Value = serde_json::from_str(&line?)?;
        let vector: Vec<f32> = serde_json::from_value(row.get("vector").cloned().unwrap_or(json!([])))?;
        let reply = if let Some(id) = row["id"].as_str() {
            index.insert(id.to_owned(), row["text"].as_str().ok_or("missing text")?, &vector);
            json!(true)
        } else {
            let q = row["query"].as_str().ok_or("missing query")?;
            if row["exact"] == true { json!(index.exact(q)) } else { json!(index.rank(q, &vector, 3)) }
        };
        println!("{reply}");
        io::stdout().flush()?;
    }
    Ok(())
}
