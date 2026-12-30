// Collection rule evaluation — faithful port of server/collections.ts:
// ruleValues, matchRule, evalCollection (pack/manual/rules).
use crate::matching::{norm_artist, norm_text, song_key};
use crate::types::{Collection, CollectionCtx, CollectionSong, EvalResult, RuleField, RuleOp};
use crate::util::js_round;
use once_cell::sync::Lazy;
use regex::Regex;
use std::collections::HashSet;

fn real_bpm(s: &CollectionSong) -> f64 {
    match s.bpm {
        Some(b) if b > 240.0 => b / 4.0,
        other => other.unwrap_or(0.0),
    }
}

fn decade_of(s: &CollectionSong) -> Option<String> {
    static YEAR: Lazy<Regex> = Lazy::new(|| Regex::new(r"^\d{4}$").unwrap());
    if YEAR.is_match(&s.year) {
        let y: f64 = s.year.parse().ok()?;
        Some(format!("{}s", (y / 10.0).floor() * 10.0))
    } else {
        None
    }
}

/// Rule operand — the TS code produces (string|number|boolean)[] then
/// compares with === (strict): a string never equals a number.
#[derive(Debug, Clone, PartialEq)]
enum Val {
    S(String),
    N(f64),
    B(bool),
}

fn genre_key(value: &str) -> String {
    static SLASH_WS: Lazy<Regex> = Lazy::new(|| Regex::new(r"\s*/\s*").unwrap());
    static DASH_WS: Lazy<Regex> = Lazy::new(|| Regex::new(r"\s*-\s*").unwrap());
    let n = norm_text(value);
    let n = SLASH_WS.replace_all(&n, "/");
    let n = DASH_WS.replace_all(&n, "-");
    match n.as_ref() {
        "r and b/soul" | "r&b & soul" => "r&b/soul".to_string(),
        "hip hop/rap" => "hip-hop/rap".to_string(),
        other => other.to_string(),
    }
}

fn language_key(value: &str) -> String {
    let raw = value.trim();
    if raw.is_empty() {
        return String::new();
    }
    let lower = raw.to_ascii_lowercase();
    let mapped = match lower.as_str() {
        "en" | "eng" => "english",
        "es" | "spa" => "spanish",
        "fr" | "fra" | "fre" => "french",
        "de" | "deu" | "ger" => "german",
        "ja" | "jpn" => "japanese",
        "ko" | "kor" => "korean",
        "it" | "ita" => "italian",
        "pt" | "por" => "portuguese",
        "nl" | "nld" | "dut" => "dutch",
        "sv" | "swe" => "swedish",
        "no" | "nor" => "norwegian",
        "da" | "dan" => "danish",
        "fi" | "fin" => "finnish",
        "pl" | "pol" => "polish",
        "ru" | "rus" => "russian",
        "zh" | "zho" | "chi" => "chinese",
        "ar" | "ara" => "arabic",
        "hi" | "hin" => "hindi",
        "tr" | "tur" => "turkish",
        "el" | "ell" | "gre" => "greek",
        _ => return norm_text(raw),
    };
    mapped.to_string()
}

fn rule_values(s: &CollectionSong, ctx: &CollectionCtx, field: RuleField) -> Vec<Val> {
    static YEAR: Lazy<Regex> = Lazy::new(|| Regex::new(r"^\d{4}$").unwrap());
    static GENRE_SPLIT: Lazy<Regex> = Lazy::new(|| Regex::new(r"[,;]").unwrap());
    match field {
        RuleField::Year => {
            if YEAR.is_match(&s.year) {
                s.year.parse::<f64>().map(|y| vec![Val::N(y)]).unwrap_or_default()
            } else {
                vec![]
            }
        }
        RuleField::Decade => decade_of(s).map(|d| vec![Val::S(d)]).unwrap_or_default(),
        RuleField::Artist => vec![Val::S(norm_artist(&s.artist))],
        RuleField::Genre => GENRE_SPLIT
            .split(&s.genre)
            .map(genre_key)
            .filter(|g| !g.is_empty())
            .map(Val::S)
            .collect(),
        RuleField::Language => {
            let src = if s.languages.is_empty() { vec![s.language.clone()] } else { s.languages.clone() };
            src.iter().map(|l| language_key(l)).filter(|l| !l.is_empty()).map(Val::S).collect()
        }
        RuleField::Tag => s.tags.iter().map(|t| norm_text(t)).filter(|t| !t.is_empty()).map(Val::S).collect(),
        RuleField::Album => {
            if s.album.is_empty() { vec![] } else { vec![Val::S(norm_text(&s.album))] }
        }
        RuleField::Duet => vec![Val::B(s.duet)],
        RuleField::NeverSung => vec![Val::B(ctx.plays.get(&s.id).copied().unwrap_or(0.0) == 0.0)],
        RuleField::SungTonight => {
            vec![Val::B(ctx.now - ctx.last_sung_at.get(&s.id).copied().unwrap_or(0.0) < 16.0 * 3_600_000.0)]
        }
        RuleField::Plays => vec![Val::N(ctx.plays.get(&s.id).copied().unwrap_or(0.0))],
        RuleField::BestScore => vec![Val::N(
            ctx.best.get(&song_key(&s.artist, &s.title)).map(|b| b.score).unwrap_or(0.0),
        )],
        RuleField::Bpm => {
            let b = real_bpm(s);
            if b != 0.0 { vec![Val::N(b)] } else { vec![] }
        }
        RuleField::Difficulty => {
            if s.note_count != 0 {
                vec![Val::N(js_round(s.note_count as f64 / 120.0).min(5.0))]
            } else {
                vec![]
            }
        }
        RuleField::Length => {
            match s.length_ms.or(s.est_length_ms) {
                Some(ms) if ms != 0.0 => vec![Val::N(ms / 1000.0)],
                _ => vec![],
            }
        }
    }
}

/// matchRule — vals compared strictly (no coercion) against wants; strings
/// are normText'd. Empty vals -> only 'ne' matches.
pub fn match_rule(s: &CollectionSong, ctx: &CollectionCtx, r: &crate::types::CollectionRule) -> bool {
    let vals = rule_values(s, ctx, r.field);
    if vals.is_empty() {
        return r.op == RuleOp::Ne;
    }
    let want: Vec<serde_json::Value> = match &r.value {
        serde_json::Value::Array(a) => a.clone(),
        v => vec![v.clone()],
    };
    let wants: Vec<Val> = want
        .iter()
        .map(|w| match w {
            serde_json::Value::String(s) => match r.field {
                RuleField::Genre => Val::S(genre_key(s)),
                RuleField::Language => Val::S(language_key(s)),
                _ => Val::S(norm_text(s)),
            },
            serde_json::Value::Number(n) => Val::N(n.as_f64().unwrap_or(f64::NAN)),
            serde_json::Value::Bool(b) => Val::B(*b),
            _ => Val::S(String::new()),
        })
        .collect();
    let eq = |v: &Val, w: &Val| v == w;
    match r.op {
        RuleOp::Eq | RuleOp::In => vals.iter().any(|v| wants.iter().any(|w| eq(v, w))),
        RuleOp::Ne => !vals.iter().any(|v| wants.iter().any(|w| eq(v, w))),
        RuleOp::Contains => vals.iter().any(|v| {
            wants.iter().any(|w| matches!((v, w), (Val::S(vs), Val::S(ws)) if vs.contains(ws.as_str())))
        }),
        RuleOp::Gte => vals
            .iter()
            .any(|v| wants.iter().any(|w| matches!((v, w), (Val::N(vn), Val::N(wn)) if vn >= wn))),
        RuleOp::Lte => vals
            .iter()
            .any(|v| wants.iter().any(|w| matches!((v, w), (Val::N(vn), Val::N(wn)) if vn <= wn))),
        RuleOp::Range => {
            let to_num = |w: &serde_json::Value| match w {
                serde_json::Value::Number(n) => n.as_f64().unwrap_or(f64::NAN),
                serde_json::Value::String(s) => crate::util::parse_float(s),
                serde_json::Value::Bool(b) => if *b { 1.0 } else { 0.0 },
                _ => f64::NAN,
            };
            let lo = want.first().map(to_num).unwrap_or(f64::NAN);
            let hi = want.get(1).map(to_num).unwrap_or(f64::NAN);
            vals.iter()
                .any(|v| matches!(v, Val::N(vn) if *vn >= lo && *vn <= hi))
        }
    }
}

/// evalCollection — pack (entry keys, curated order), manual (id intersection) or rules.
pub fn eval_collection(col: &Collection, ctx: &CollectionCtx) -> EvalResult {
    if col.kind == "pack" {
        let mut wanted = std::collections::HashMap::new();
        for s in &ctx.songs {
            wanted.insert(song_key(&s.artist, &s.title), s.id.clone());
        }
        let mut seen = HashSet::new();
        let mut ids = Vec::new();
        let mut matched = 0;
        for e in col.entries.clone().unwrap_or_default() {
            let Some(i) = e.find(':') else { continue };
            let key = song_key(e[..i].trim(), e[i + 1..].trim());
            if let Some(id) = wanted.get(&key) {
                if seen.insert(id.clone()) {
                    ids.push(id.clone());
                }
                matched += 1;
            }
        }
        return EvalResult { ids, matched: Some(matched as f64) };
    }
    if col.kind == "manual" {
        let known: HashSet<&str> = ctx.songs.iter().map(|s| s.id.as_str()).collect();
        let ids: Vec<String> = col
            .song_ids
            .clone()
            .unwrap_or_default()
            .into_iter()
            .filter(|id| known.contains(id.as_str()))
            .collect();
        return EvalResult { ids, matched: None };
    }
    let rules = col.rules.clone().unwrap_or_default();
    if rules.is_empty() {
        return EvalResult { ids: vec![], matched: None };
    }
    let any = col.match_mode.as_deref() == Some("any");
    let mut ids = Vec::new();
    for s in &ctx.songs {
        let hits: Vec<bool> = rules.iter().map(|r| match_rule(s, ctx, r)).collect();
        if if any { hits.iter().any(|&h| h) } else { hits.iter().all(|&h| h) } {
            ids.push(s.id.clone());
        }
    }
    EvalResult { ids, matched: None }
}

/// Stateful library index keeping CollectionCtx and lookup maps resident in
/// memory so repeated eval calls avoid re-marshalling 20k+ song objects across
/// the JS<->WASM boundary.
pub struct LibraryIndex {
    ctx: CollectionCtx,
    by_song_key: std::collections::HashMap<String, String>,
    known_ids: HashSet<String>,
}

impl LibraryIndex {
    pub fn new(ctx: CollectionCtx) -> Self {
        let mut by_song_key = std::collections::HashMap::with_capacity(ctx.songs.len());
        let mut known_ids = HashSet::with_capacity(ctx.songs.len());
        for s in &ctx.songs {
            by_song_key.insert(song_key(&s.artist, &s.title), s.id.clone());
            known_ids.insert(s.id.clone());
        }
        Self { ctx, by_song_key, known_ids }
    }

    pub fn len(&self) -> usize {
        self.ctx.songs.len()
    }

    pub fn is_empty(&self) -> bool {
        self.ctx.songs.is_empty()
    }

    pub fn eval(&self, col: &Collection) -> EvalResult {
        if col.kind == "pack" {
            let mut seen = HashSet::new();
            let mut ids = Vec::new();
            let mut matched = 0;
            for e in col.entries.as_deref().unwrap_or(&[]) {
                let Some(i) = e.find(':') else { continue };
                let key = song_key(e[..i].trim(), e[i + 1..].trim());
                if let Some(id) = self.by_song_key.get(&key) {
                    if seen.insert(id.clone()) {
                        ids.push(id.clone());
                    }
                    matched += 1;
                }
            }
            return EvalResult { ids, matched: Some(matched as f64) };
        }
        if col.kind == "manual" {
            let ids: Vec<String> = col
                .song_ids
                .as_deref()
                .unwrap_or(&[])
                .iter()
                .filter(|id| self.known_ids.contains(id.as_str()))
                .cloned()
                .collect();
            return EvalResult { ids, matched: None };
        }
        let rules = col.rules.as_deref().unwrap_or(&[]);
        if rules.is_empty() {
            return EvalResult { ids: vec![], matched: None };
        }
        let any = col.match_mode.as_deref() == Some("any");
        let mut ids = Vec::new();
        for s in &self.ctx.songs {
            let hit = if any {
                rules.iter().any(|r| match_rule(s, &self.ctx, r))
            } else {
                rules.iter().all(|r| match_rule(s, &self.ctx, r))
            };
            if hit {
                ids.push(s.id.clone());
            }
        }
        EvalResult { ids, matched: None }
    }
}
