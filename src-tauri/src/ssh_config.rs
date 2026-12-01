//! `~/.ssh/config` okuyucusu. OpenSSH kuralı: her seçenek için ilk eşleşen değer geçerlidir.
//! Yalnızca içe aktarma için gereken alanlar okunur. `Match` blokları ve `Include` satırları
//! uygulanmaz, sayıları kullanıcıya bildirilir.

use serde::Serialize;

#[derive(Clone, Debug, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    pub alias: String,
    pub address: String,
    pub port: u16,
    pub user: String,
    pub identity_file: String,
    pub proxy_jump: String,
}

#[derive(Default, Serialize)]
pub struct Parsed {
    pub entries: Vec<Entry>,
    /// Uygulanmayan Match/Include satırı sayısı
    pub skipped: usize,
}

struct Block {
    patterns: Vec<String>,
    options: Vec<(String, String)>,
}

/// `*` ve `?` destekleyen eşleştirme (geri izlemeli, regex yok).
fn glob(pattern: &str, text: &str) -> bool {
    let (p, t): (Vec<char>, Vec<char>) = (pattern.chars().collect(), text.chars().collect());
    let (mut i, mut j, mut star, mut mark) = (0, 0, None, 0);
    while j < t.len() {
        if i < p.len() && (p[i] == '?' || p[i] == t[j]) && p[i] != '*' {
            i += 1;
            j += 1;
        } else if i < p.len() && p[i] == '*' {
            star = Some(i);
            mark = j;
            i += 1;
        } else if let Some(s) = star {
            i = s + 1;
            mark += 1;
            j = mark;
        } else {
            return false;
        }
    }
    p[i..].iter().all(|c| *c == '*')
}

fn block_matches(patterns: &[String], alias: &str) -> bool {
    let mut hit = false;
    for p in patterns {
        match p.strip_prefix('!') {
            Some(neg) if glob(neg, alias) => return false,
            Some(_) => {}
            None => hit |= glob(p, alias),
        }
    }
    hit
}

fn words(s: &str) -> Vec<String> {
    let mut out = vec![];
    let mut cur = String::new();
    let mut quoted = false;
    for c in s.chars() {
        match c {
            '"' => quoted = !quoted,
            c if c.is_whitespace() && !quoted => {
                if !cur.is_empty() {
                    out.push(std::mem::take(&mut cur));
                }
            }
            c => cur.push(c),
        }
    }
    if !cur.is_empty() {
        out.push(cur);
    }
    out
}

pub fn parse(text: &str, home: &str) -> Parsed {
    let mut blocks = vec![Block { patterns: vec!["*".into()], options: vec![] }];
    let mut skipped = 0;
    for line in text.lines() {
        let line = line.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        let split = line.find(|c: char| c.is_whitespace() || c == '=').unwrap_or(line.len());
        let key = line[..split].to_lowercase();
        let value = line[split..].trim_start_matches(|c: char| c.is_whitespace() || c == '=').trim();
        match key.as_str() {
            "host" => blocks.push(Block { patterns: words(value), options: vec![] }),
            "match" => {
                skipped += 1;
                blocks.push(Block { patterns: vec![], options: vec![] });
            }
            "include" => skipped += 1,
            _ => {
                if let (Some(b), Some(v)) = (blocks.last_mut(), words(value).into_iter().next()) {
                    b.options.push((key, v));
                }
            }
        }
    }

    let mut aliases: Vec<&String> = vec![];
    for p in blocks.iter().flat_map(|b| &b.patterns) {
        if !p.contains(['*', '?', '!']) && !aliases.contains(&p) {
            aliases.push(p);
        }
    }
    let entries = aliases
        .into_iter()
        .map(|alias| {
            let get = |key: &str| {
                blocks
                    .iter()
                    .filter(|b| block_matches(&b.patterns, alias))
                    .flat_map(|b| &b.options)
                    .find(|(k, _)| k == key)
                    .map(|(_, v)| v.clone())
            };
            let identity = get("identityfile").unwrap_or_default();
            let identity = match identity.strip_prefix("~/") {
                Some(rest) => format!("{home}/{rest}"),
                None => identity.replace("%d", home),
            };
            Entry {
                alias: alias.clone(),
                address: get("hostname").unwrap_or_else(|| alias.clone()).replace("%h", alias),
                port: get("port").and_then(|p| p.parse().ok()).unwrap_or(22),
                user: get("user").unwrap_or_default(),
                identity_file: identity,
                proxy_jump: get("proxyjump").filter(|j| j != "none").unwrap_or_default(),
            }
        })
        .collect();
    Parsed { entries, skipped }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn first_match_wins_and_wildcards_apply() {
        let p = parse(
            "# yorum\nHost bastion\n  HostName 10.0.0.1\n  Port=2222\n\
             Host db* !db-eski\n  ProxyJump bastion\n  User postgres\n\
             Host db1 db-eski\n  HostName %h.lan\n  User ignored\n  IdentityFile \"~/.ssh/my key\"\n\
             Include conf.d/*\nMatch host x\n  User nobody\nHost *\n  User core\n",
            "/home/u",
        );
        assert_eq!(p.skipped, 2);
        let by = |a: &str| p.entries.iter().find(|e| e.alias == a).unwrap().clone();
        assert_eq!(
            (by("bastion").address.as_str(), by("bastion").port, by("bastion").user.as_str()),
            ("10.0.0.1", 2222, "core")
        );
        let db = by("db1");
        assert_eq!((db.address.as_str(), db.user.as_str(), db.proxy_jump.as_str()), ("db1.lan", "postgres", "bastion"));
        assert_eq!(db.identity_file, "/home/u/.ssh/my key");
        assert_eq!((by("db-eski").user.as_str(), by("db-eski").proxy_jump.as_str()), ("ignored", ""));
        assert_eq!(p.entries.len(), 3);
    }

    #[test]
    fn glob_handles_edges() {
        assert!(glob("*", "") && glob("a*c", "abbc") && glob("?b", "ab") && glob("*.lan", "x.y.lan"));
        assert!(!glob("a*c", "abd") && !glob("", "a") && !glob("?", ""));
    }
}
