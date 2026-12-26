//! Read-only organization costs. The key never goes to a configured model URL.
use crate::profiles::{MachineDir, ProfileScope};
use nekko_usage::date::{iso_date, parse};
use serde_json::{Value, json};
use std::time::Duration;

const INVALID: &str = "Incomplete or unsupported billing report.";

#[derive(Clone, Copy, PartialEq)]
enum Source {
    OpenAi,
    Claude,
}

fn page(source: Source, body: &Value) -> Result<(f64, Option<&str>), &'static str> {
    let mut sum = 0.0;
    for bucket in body["data"].as_array().ok_or(INVALID)? {
        for row in bucket["results"].as_array().ok_or(INVALID)? {
            let (currency, amount) = match source {
                Source::OpenAi => (&row["amount"]["currency"], row["amount"]["value"].as_f64()),
                Source::Claude => {
                    (&row["currency"], row["amount"].as_str().and_then(|s| s.parse::<f64>().ok()).map(|c| c / 100.0))
                }
            };
            if !currency.as_str().is_some_and(|s| s.eq_ignore_ascii_case("usd")) {
                return Err(INVALID);
            }
            sum += amount.ok_or(INVALID)?;
            if !sum.is_finite() {
                return Err(INVALID);
            }
        }
    }
    let cursor = if body["has_more"].as_bool().ok_or(INVALID)? {
        Some(body["next_page"].as_str().filter(|s| !s.is_empty()).ok_or(INVALID)?)
    } else {
        None
    };
    Ok((sum, cursor))
}

async fn report(source: Source, key: &str) -> Result<Value, String> {
    let now = nekko_js::now_ms_f64();
    let today = iso_date(now).ok_or(INVALID)?;
    let month = &today[..7];
    let start = format!("{month}-01T00:00:00Z");
    let end = format!("{today}T00:00:00Z");
    if source == Source::Claude && start == end {
        return Err("Claude has no completed UTC days this month yet.".into());
    }
    let client = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(12))
        .build()
        .map_err(|_| "Cannot start billing request.")?;
    let mut total = 0.0;
    let mut cursor = None::<String>;
    for _ in 0..32 {
        let mut req = match source {
            Source::OpenAi => client
                .get("https://api.openai.com/v1/organization/costs")
                .bearer_auth(key)
                .query(&[("start_time", (parse(&start) / 1000.0) as i64), ("end_time", (now / 1000.0) as i64)]),
            Source::Claude => client
                .get("https://api.anthropic.com/v1/organizations/cost_report")
                .header("x-api-key", key)
                .header("anthropic-version", "2023-06-01")
                .query(&[("starting_at", &start), ("ending_at", &end)]),
        };
        if let Some(c) = &cursor {
            req = req.query(&[("page", c)]);
        }
        let response = req.send().await.map_err(|_| "Billing request failed.")?;
        if !response.status().is_success() {
            return Err(format!("Billing request returned HTTP {}.", response.status().as_u16()));
        }
        let body = response.json::<Value>().await.map_err(|_| INVALID)?;
        let (amount, next) = page(source, &body)?;
        total += amount;
        if !total.is_finite() {
            return Err(INVALID.into());
        }
        let Some(next) = next else {
            return Ok(
                json!({"month":month, "organizationUsd":total, "endExclusiveMs":if source == Source::Claude {parse(&end)} else {now.floor()}, "scope":"organization"}),
            );
        };
        if cursor.as_deref() == Some(next) {
            return Err(INVALID.into());
        }
        cursor = Some(next.to_owned());
    }
    Err(INVALID.into())
}

pub async fn route(keys: &(MachineDir, ProfileScope), channel: &str, args: &[Value]) -> Result<Value, String> {
    let (source, slot) = match args.first().and_then(Value::as_str) {
        Some("openai") => (Source::OpenAi, "billing.openai"),
        Some("anthropic") => (Source::Claude, "billing.anthropic"),
        _ => return Err("Unknown billing provider.".into()),
    };
    let vault =
        crate::keys::profile_keystore(&keys.0, &keys.1, "settings").ok_or("Billing requires a secure keystore.")?;
    if channel == "billing:disconnect" {
        vault.delete(slot);
        return if vault.get(slot).is_none() {
            Ok(Value::Null)
        } else {
            Err("Could not remove the billing key.".into())
        };
    }
    if channel == "billing:connect" {
        let key = args
            .get(1)
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .ok_or("Missing billing key.")?;
        let result = report(source, key).await?;
        vault.set(slot, key).map_err(|_| "Could not save the billing key.")?;
        return Ok(result);
    }
    let Some(key) = vault.get(slot) else { return Ok(Value::Null) };
    report(source, &key).await
}

#[test]
fn billing_units_and_incomplete_pages() {
    let mut body =
        json!({"data":[{"results":[{"amount":"123.45","currency":"USD"}]}],"has_more":true,"next_page":"two"});
    let (cost, next) = page(Source::Claude, &body).unwrap();
    assert!((cost - 1.2345).abs() < 1e-10);
    assert_eq!(next, Some("two"));
    body["next_page"] = Value::Null;
    assert!(page(Source::Claude, &body).is_err());
    body["has_more"] = json!(false);
    body["data"][0]["results"][0] = json!({"amount":{"value":1.23,"currency":"usd"}});
    assert_eq!(page(Source::OpenAi, &body), Ok((1.23, None)));
    body["data"][0]["results"][0]["amount"]["currency"] = json!("EUR");
    assert!(page(Source::OpenAi, &body).is_err());
    assert!(page(Source::OpenAi, &Value::Null).is_err());
}
