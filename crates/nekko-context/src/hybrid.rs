//! Opt-in retrieval for one caller-authorized snapshot. No filesystem or network access.
use std::collections::{BTreeMap, BTreeSet};

#[derive(Default)]
pub struct Index {
    docs: BTreeMap<String, (BTreeSet<String>, Vec<f32>)>,
}

fn terms(text: &str) -> BTreeSet<String> {
    text.split(|c: char| !c.is_alphanumeric()).filter(|s| s.len() > 1).map(str::to_lowercase).collect()
}

fn unit(v: &[f32]) -> Vec<f32> {
    let norm = v.iter().map(|x| x * x).sum::<f32>().sqrt();
    if norm.is_finite() && norm > 0.0 { v.iter().map(|x| x / norm).collect() } else { vec![] }
}

impl Index {
    /// Replace a document by unique key. Use a separate index per scope and encoder revision.
    pub fn insert(&mut self, id: String, text: &str, embedding: &[f32]) {
        let mut words = terms(text);
        words.extend(terms(&id));
        self.docs.insert(id, (words, unit(embedding)));
    }

    /// Resolve a bare name or call before paying for query embedding.
    pub fn exact(&self, query: &str) -> Option<&str> {
        let name = query.split('(').next()?.trim();
        self.docs.get_key_value(name).map(|(k, _)| k.as_str())
    }

    /// Rank by reciprocal rank fusion. Empty or unusable vectors contribute no votes.
    pub fn rank(&self, query: &str, embedding: &[f32], limit: usize) -> Vec<&str> {
        if limit == 0 || query.trim().is_empty() {
            return vec![];
        }
        let exact = self.exact(query);
        if limit == 1
            && let Some(id) = exact
        {
            return vec![id];
        }
        let words = terms(query);
        let vector = unit(embedding);
        let mut lexical = vec![];
        let mut dense = vec![];
        for (id, (tokens, v)) in &self.docs {
            let count = words.intersection(tokens).count();
            if count > 0 {
                lexical.push((id.as_str(), count as f32 / (tokens.len() as f32).sqrt()));
            }
            if !vector.is_empty() && vector.len() == v.len() {
                let score = vector.iter().zip(v).map(|(a, b)| a * b).sum::<f32>();
                if score > 0.0 {
                    dense.push((id.as_str(), score));
                }
            }
        }
        let mut scores = BTreeMap::new();
        for mut channel in [lexical, dense] {
            channel.sort_by(|a, b| b.1.total_cmp(&a.1));
            let mut previous = None;
            let mut position = 0;
            for (i, (name, value)) in channel.into_iter().enumerate() {
                if previous != Some(value) {
                    position = i;
                    previous = Some(value);
                }
                *scores.entry(name).or_insert(0.0_f32) += 1.0 / (11.0 + position as f32);
            }
        }
        if let Some(name) = exact {
            scores.insert(name, 1.0);
        }
        let mut hits: Vec<_> = scores.into_iter().collect();
        hits.sort_by(|a, b| b.1.total_cmp(&a.1));
        hits.into_iter().take(limit).map(|(k, _)| k).collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn exact_and_dense() {
        let mut idx = Index::default();
        idx.insert("foo".into(), "alpha", &[1., 0.]);
        idx.insert("bar".into(), "beta", &[0., 2.]);
        assert_eq!(idx.rank("foo(beta)", &[0., 1.], 2), ["foo", "bar"]);
        assert_eq!(idx.rank("unrelated", &[0., 1.], 1), ["bar"]);
        assert!(idx.rank("foo", &[], 0).is_empty());
        assert!(Index::default().rank("foo", &[], 1).is_empty());
    }
    #[test]
    fn replacement_and_fallback() {
        let mut idx = Index::default();
        idx.insert("a".into(), "stale", &[1., 2.]);
        idx.insert("a".into(), "new", &[f32::NAN]);
        assert!(idx.rank("stale", &[1., 2.], 1).is_empty());
        idx.insert("b".into(), "new", &[1., 0.]);
        for v in [vec![1.], vec![0., 0.], vec![], vec![f32::INFINITY]] {
            assert_eq!(idx.rank("new", &v, 2), ["a", "b"]);
        }
    }
}
