//! A local ledger contributes one cumulative amount per credential each UTC month.
//! Re-reading a ledger replaces its earlier snapshot; it is not a new charge.
use std::collections::BTreeMap;

#[derive(Clone, Copy)]
pub struct Reading<'a> {
    pub month: &'a str,
    pub ledger: &'a str,
    pub credential: &'a str,
    pub provider: &'a str,
    pub revision: u64,
    pub micros: u64,
}

#[derive(Default, Debug, PartialEq)]
pub struct Totals<'a> {
    pub paid_micros: u128,
    pub by_provider: BTreeMap<&'a str, u128>,
    pub by_credential: BTreeMap<(&'a str, &'a str), u128>,
}

/// Only incremental paid usage belongs here. Provider-wide reports and plan
/// quotas are separate views, never another ledger to add to the bill.
pub fn totals<'a>(month: &str, readings: impl IntoIterator<Item = Reading<'a>>) -> Totals<'a> {
    let mut latest = BTreeMap::new();
    for r in readings {
        if r.month != month {
            continue;
        }
        let slot = latest.entry((r.provider, r.credential, r.ledger)).or_insert((0, 0));
        *slot = (*slot).max((r.revision, r.micros));
    }
    let mut result = Totals::default();
    for ((provider, credential, _), (_, micros)) in latest {
        let paid = u128::from(micros);
        result.paid_micros += paid;
        *result.by_provider.entry(provider).or_default() += paid;
        *result.by_credential.entry((provider, credential)).or_default() += paid;
    }
    result
}

/// Compare against the highest already announced level for this scope and month.
/// A jump past both thresholds emits only the more urgent warning.
pub fn next_alert(spent: u128, limit: Option<u64>, announced: u8) -> Option<u8> {
    let cap = u128::from(limit?);
    let level = if spent >= cap {
        100
    } else if spent * 5 >= cap * 4 {
        80
    } else {
        return None;
    };
    (level > announced).then_some(level)
}

#[test]
fn shared_key_is_not_a_per_machine_budget() {
    let a = Reading { month: "2026-12", ledger: "a", credential: "key", provider: "openai", revision: 2, micros: 45 };
    let b = Reading { ledger: "b", micros: 35, ..a };
    let rows = [
        a,
        b,
        a,
        Reading { revision: 1, micros: 30, ..a },
        Reading { month: "2026-11", micros: 999, ..a },
        Reading { provider: "anthropic", credential: "other", micros: 20, ..a },
    ];
    let t = totals(a.month, rows);
    assert_eq!(t.by_credential[&("openai", "key")], 80);
    assert_eq!(next_alert(t.by_provider["openai"], Some(100), 0), Some(80));
    assert_eq!(next_alert(t.paid_micros, Some(100), 80), Some(100));
    assert_eq!(next_alert(79, Some(100), 0), None);
    assert_eq!(next_alert(80, Some(100), 80), None);
    assert_eq!(next_alert(101, Some(100), 100), None);
    assert_eq!(next_alert(101, None, 0), None);
}
