//! Domain rule matching: suffix match on labels, most specific rule wins.

use std::collections::HashMap;

use smartdns_shared::{Rule, RuleAction, normalize_domain};

#[derive(Debug, Default)]
pub struct Matcher {
    rules: HashMap<String, RuleAction>,
}

impl Matcher {
    /// Builds a matcher. When a pattern appears twice, the later rule wins.
    pub fn new(rules: &[Rule]) -> Self {
        let mut map = HashMap::with_capacity(rules.len());
        for r in rules {
            let p = normalize_domain(&r.pattern);
            let p = p.trim_start_matches("*.").to_string();
            if !p.is_empty() {
                map.insert(p, r.action.clone());
            }
        }
        Self { rules: map }
    }

    /// `name` must already be normalised (lowercase, no trailing dot).
    pub fn lookup(&self, name: &str) -> Option<&RuleAction> {
        let mut n = name;
        loop {
            if let Some(a) = self.rules.get(n) {
                return Some(a);
            }
            let dot = n.find('.')?;
            n = &n[dot + 1..];
        }
    }

    pub fn len(&self) -> usize {
        self.rules.len()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rule(p: &str, a: RuleAction) -> Rule {
        Rule {
            pattern: p.into(),
            action: a,
        }
    }

    #[test]
    fn most_specific_wins() {
        let m = Matcher::new(&[
            rule("example.com", RuleAction::Proxy),
            rule("cdn.example.com", RuleAction::Direct),
            rule("*.ads.net", RuleAction::Block),
        ]);
        assert_eq!(m.lookup("example.com"), Some(&RuleAction::Proxy));
        assert_eq!(m.lookup("a.b.example.com"), Some(&RuleAction::Proxy));
        assert_eq!(m.lookup("x.cdn.example.com"), Some(&RuleAction::Direct));
        assert_eq!(m.lookup("t.ads.net"), Some(&RuleAction::Block));
        assert_eq!(m.lookup("notexample.com"), None);
        assert_eq!(m.lookup("com"), None);
    }
}
