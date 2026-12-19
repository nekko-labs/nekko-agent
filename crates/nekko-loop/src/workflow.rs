//! Explicit turn-local profiles. Never interpret tool outputs or previous messages.
#[derive(Debug, Default, PartialEq)]
pub struct Workflow {
    pub single: Option<String>,
    pub no_cache: bool,
    pub no_retry: bool,
    pub no_fit: bool,
    pub history: Option<u32>,
}

pub fn select(text: &str) -> Result<(Workflow, &str), &'static str> {
    let mut plan = Workflow::default();
    let Some(header) = text.strip_prefix("@workflow ") else { return Ok((plan, text)) };
    let (name, body) = header.split_once('\n').ok_or("Put your prompt below the workflow line.")?;
    if body.trim().is_empty() {
        return Err("A workflow needs a prompt.");
    }
    match name.trim() {
        "recommended" => (),
        "baseline-v1" => plan.single = Some(body.into()),
        "failures-v1" => plan.single = Some(without_passes(body)),
        "compact-v1" => plan.history = Some(4),
        value if value.starts_with("agent-v1 ") => {
            for token in value[9..].split_ascii_whitespace() {
                match token {
                    "no-cache" if !plan.no_cache => plan.no_cache = true,
                    "no-retry" if !plan.no_retry => plan.no_retry = true,
                    "no-fit" if !plan.no_fit => plan.no_fit = true,
                    _ if plan.history.is_none() && token.starts_with("history=") => {
                        let n = token[8..]
                            .parse::<u32>()
                            .ok()
                            .filter(|n| (1..=100).contains(n))
                            .ok_or("Workflow history must be 1 to 100 turns.")?;
                        plan.history = Some(n);
                    }
                    _ => return Err("Unknown or duplicate agent-v1 option."),
                }
            }
        }
        _ => return Err("Unknown workflow. Choose recommended, baseline-v1, failures-v1, compact-v1 or agent-v1."),
    }
    Ok((plan, body))
}

fn without_passes(body: &str) -> String {
    body.split_inclusive('\n')
        .enumerate()
        .filter_map(|(i, line)| {
            let passed =
                line.trim_end().strip_prefix("test_").and_then(|s| s.strip_suffix(": ok")).is_some_and(|name| {
                    !name.is_empty() && name.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'_')
                });
            (i == 0 || !passed).then_some(line)
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn opt_in_only() {
        for input in ["hello", "log\n@workflow baseline-v1\nx"] {
            assert_eq!(select(input), Ok((Workflow::default(), input)));
        }
        for bad in ["baseline-v2", "agent-v1 history=0", "agent-v1 history=4 history=2", "agent-v1 enable-tools"] {
            assert!(select(&format!("@workflow {bad}\nhello")).is_err());
        }
        assert_eq!(
            select("@workflow agent-v1 history=2 no-cache\r\nx"),
            Ok((Workflow { no_cache: true, history: Some(2), ..Default::default() }, "x"))
        );
        assert_eq!(
            without_passes("why?\ntest_one: ok\ntest_two: FAILED\nunknown: ok"),
            "why?\ntest_two: FAILED\nunknown: ok"
        );
    }
}
