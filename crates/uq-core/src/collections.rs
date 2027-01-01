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

/// Pre-normalized per-song values cached inside `LibraryIndex` so repeated
/// collection evaluations avoid regexes, Unicode folding, and HashMap lookups.
struct SongMeta {
    id: String,
    song_key: String,
    year: Option<f64>,
    decade: Option<String>,
    artist: String,
    genres: Vec<String>,
    languages: Vec<String>,
    tags: Vec<String>,
    album: Option<String>,
    duet: bool,
    never_sung: bool,
    sung_tonight: bool,
    plays: f64,
    best_score: f64,
    bpm: Option<f64>,
    difficulty: Option<f64>,
    length_s: Option<f64>,
}

fn build_song_meta(
    s: &CollectionSong,
    plays: f64,
    last_sung_at: f64,
    best_score: f64,
    now: f64,
) -> SongMeta {
    static YEAR: Lazy<Regex> = Lazy::new(|| Regex::new(r"^\d{4}$").unwrap());
    static GENRE_SPLIT: Lazy<Regex> = Lazy::new(|| Regex::new(r"[,;]").unwrap());

    let sk = song_key(&s.artist, &s.title);
    let year = if YEAR.is_match(&s.year) { s.year.parse::<f64>().ok() } else { None };
    let decade = year.map(|y| format!("{}s", (y / 10.0).floor() * 10.0));
    let artist = norm_artist(&s.artist);
    let genres: Vec<String> = GENRE_SPLIT
        .split(&s.genre)
        .map(genre_key)
        .filter(|g| !g.is_empty())
        .collect();
    let lang_src = if s.languages.is_empty() {
        std::slice::from_ref(&s.language)
    } else {
        s.languages.as_slice()
    };
    let languages: Vec<String> = lang_src
        .iter()
        .map(|l| language_key(l))
        .filter(|l| !l.is_empty())
        .collect();
    let tags: Vec<String> = s
        .tags
        .iter()
        .map(|t| norm_text(t))
        .filter(|t| !t.is_empty())
        .collect();
    let album = if s.album.is_empty() { None } else { Some(norm_text(&s.album)) };
    let never_sung = plays == 0.0;
    let sung_tonight = now - last_sung_at < 16.0 * 3_600_000.0;
    let b = real_bpm(s);
    let bpm = if b != 0.0 { Some(b) } else { None };
    let difficulty = if s.note_count != 0 {
        Some(js_round(s.note_count as f64 / 120.0).min(5.0))
    } else {
        None
    };
    let length_s = match s.length_ms.or(s.est_length_ms) {
        Some(ms) if ms != 0.0 => Some(ms / 1000.0),
        _ => None,
    };

    SongMeta {
        id: s.id.clone(),
        song_key: sk,
        year,
        decade,
        artist,
        genres,
        languages,
        tags,
        album,
        duet: s.duet,
        never_sung,
        sung_tonight,
        plays,
        best_score,
        bpm,
        difficulty,
        length_s,
    }
}

fn insert_sorted(list: &mut Vec<usize>, slot: usize) {
    if let Some(&last) = list.last() {
        if slot > last {
            list.push(slot);
            return;
        }
        if slot == last {
            return;
        }
    } else {
        list.push(slot);
        return;
    }
    if let Err(pos) = list.binary_search(&slot) {
        list.insert(pos, slot);
    }
}

fn remove_sorted(list: &mut Vec<usize>, slot: usize) {
    if let Ok(pos) = list.binary_search(&slot) {
        list.remove(pos);
    }
}

struct CompiledRule {
    field: RuleField,
    op: RuleOp,
    wants: Vec<Val>,
    lo: f64,
    hi: f64,
}

impl CompiledRule {
    fn from_rule(r: &crate::types::CollectionRule) -> Self {
        let want: Vec<&serde_json::Value> = match &r.value {
            serde_json::Value::Array(a) => a.iter().collect(),
            v => vec![v],
        };
        let wants = want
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
        let to_num = |w: &serde_json::Value| match w {
            serde_json::Value::Number(n) => n.as_f64().unwrap_or(f64::NAN),
            serde_json::Value::String(s) => crate::util::parse_float(s),
            serde_json::Value::Bool(b) => if *b { 1.0 } else { 0.0 },
            _ => f64::NAN,
        };
        let lo = want.first().copied().map(to_num).unwrap_or(f64::NAN);
        let hi = want.get(1).copied().map(to_num).unwrap_or(f64::NAN);
        Self { field: r.field, op: r.op, wants, lo, hi }
    }

    fn matches(&self, m: &SongMeta) -> bool {
        let has_val = match self.field {
            RuleField::Year => m.year.is_some(),
            RuleField::Decade => m.decade.is_some(),
            RuleField::Artist => true,
            RuleField::Genre => !m.genres.is_empty(),
            RuleField::Language => !m.languages.is_empty(),
            RuleField::Tag => !m.tags.is_empty(),
            RuleField::Album => m.album.is_some(),
            RuleField::Duet | RuleField::NeverSung | RuleField::SungTonight | RuleField::Plays | RuleField::BestScore => true,
            RuleField::Bpm => m.bpm.is_some(),
            RuleField::Difficulty => m.difficulty.is_some(),
            RuleField::Length => m.length_s.is_some(),
        };
        if !has_val {
            return self.op == RuleOp::Ne;
        }
        let check_num = |vn: f64| match self.op {
            RuleOp::Eq | RuleOp::In => self.wants.iter().any(|w| matches!(w, Val::N(wn) if *wn == vn)),
            RuleOp::Ne => !self.wants.iter().any(|w| matches!(w, Val::N(wn) if *wn == vn)),
            RuleOp::Gte => self.wants.iter().any(|w| matches!(w, Val::N(wn) if vn >= *wn)),
            RuleOp::Lte => self.wants.iter().any(|w| matches!(w, Val::N(wn) if vn <= *wn)),
            RuleOp::Range => vn >= self.lo && vn <= self.hi,
            RuleOp::Contains => false,
        };
        let check_bool = |vb: bool| match self.op {
            RuleOp::Eq | RuleOp::In => self.wants.iter().any(|w| matches!(w, Val::B(wb) if *wb == vb)),
            RuleOp::Ne => !self.wants.iter().any(|w| matches!(w, Val::B(wb) if *wb == vb)),
            _ => false,
        };
        let check_str = |vs: &str| match self.op {
            RuleOp::Eq | RuleOp::In => self.wants.iter().any(|w| matches!(w, Val::S(ws) if ws == vs)),
            RuleOp::Ne => !self.wants.iter().any(|w| matches!(w, Val::S(ws) if ws == vs)),
            RuleOp::Contains => self.wants.iter().any(|w| matches!(w, Val::S(ws) if vs.contains(ws.as_str()))),
            _ => false,
        };
        let check_strs = |list: &[String]| match self.op {
            RuleOp::Eq | RuleOp::In => list.iter().any(|vs| self.wants.iter().any(|w| matches!(w, Val::S(ws) if ws == vs))),
            RuleOp::Ne => !list.iter().any(|vs| self.wants.iter().any(|w| matches!(w, Val::S(ws) if ws == vs))),
            RuleOp::Contains => list.iter().any(|vs| self.wants.iter().any(|w| matches!(w, Val::S(ws) if vs.contains(ws.as_str())))),
            _ => false,
        };
        match self.field {
            RuleField::Year => check_num(m.year.unwrap()),
            RuleField::Decade => check_str(m.decade.as_deref().unwrap()),
            RuleField::Artist => check_str(&m.artist),
            RuleField::Genre => check_strs(&m.genres),
            RuleField::Language => check_strs(&m.languages),
            RuleField::Tag => check_strs(&m.tags),
            RuleField::Album => check_str(m.album.as_deref().unwrap()),
            RuleField::Duet => check_bool(m.duet),
            RuleField::NeverSung => check_bool(m.never_sung),
            RuleField::SungTonight => check_bool(m.sung_tonight),
            RuleField::Plays => check_num(m.plays),
            RuleField::BestScore => check_num(m.best_score),
            RuleField::Bpm => check_num(m.bpm.unwrap()),
            RuleField::Difficulty => check_num(m.difficulty.unwrap()),
            RuleField::Length => check_num(m.length_s.unwrap()),
        }
    }
}

/// Stateful library index keeping pre-normalized song metadata and inverted
/// posting lists resident in memory so repeated eval calls and single-song
/// updates avoid both full re-indexing and redundant regex/text folding.
pub struct LibraryIndex {
    songs: Vec<Option<SongMeta>>,
    id_to_slot: std::collections::HashMap<String, usize>,
    free_slots: Vec<usize>,
    live_count: usize,
    now: f64,
    by_song_key: std::collections::HashMap<String, String>,
    known_ids: HashSet<String>,
    by_decade: std::collections::HashMap<String, Vec<usize>>,
    by_genre: std::collections::HashMap<String, Vec<usize>>,
    by_language: std::collections::HashMap<String, Vec<usize>>,
    by_artist: std::collections::HashMap<String, Vec<usize>>,
    by_tag: std::collections::HashMap<String, Vec<usize>>,
    duet_true: Vec<usize>,
    duet_false: Vec<usize>,
    never_sung_true: Vec<usize>,
    never_sung_false: Vec<usize>,
    sung_tonight_true: Vec<usize>,
    sung_tonight_false: Vec<usize>,
}

impl LibraryIndex {
    pub fn new(ctx: CollectionCtx) -> Self {
        let n = ctx.songs.len();
        let mut idx = Self {
            songs: Vec::with_capacity(n),
            id_to_slot: std::collections::HashMap::with_capacity(n),
            free_slots: Vec::new(),
            live_count: 0,
            now: ctx.now,
            by_song_key: std::collections::HashMap::with_capacity(n),
            known_ids: HashSet::with_capacity(n),
            by_decade: std::collections::HashMap::new(),
            by_genre: std::collections::HashMap::new(),
            by_language: std::collections::HashMap::new(),
            by_artist: std::collections::HashMap::new(),
            by_tag: std::collections::HashMap::new(),
            duet_true: Vec::new(),
            duet_false: Vec::new(),
            never_sung_true: Vec::new(),
            never_sung_false: Vec::new(),
            sung_tonight_true: Vec::new(),
            sung_tonight_false: Vec::new(),
        };

        for s in &ctx.songs {
            let sk = song_key(&s.artist, &s.title);
            let plays = ctx.plays.get(&s.id).copied().unwrap_or(0.0);
            let last_sung = ctx.last_sung_at.get(&s.id).copied().unwrap_or(0.0);
            let best_score = ctx.best.get(&sk).map(|b| b.score).unwrap_or(0.0);
            idx.upsert_song(s, plays, last_sung, best_score, ctx.now);
        }

        idx
    }

    fn index_slot(&mut self, slot: usize, m: &SongMeta) {
        self.by_song_key.insert(m.song_key.clone(), m.id.clone());
        self.known_ids.insert(m.id.clone());
        self.id_to_slot.insert(m.id.clone(), slot);
        if let Some(ref d) = m.decade {
            insert_sorted(self.by_decade.entry(d.clone()).or_default(), slot);
        }
        insert_sorted(self.by_artist.entry(m.artist.clone()).or_default(), slot);
        for g in &m.genres {
            insert_sorted(self.by_genre.entry(g.clone()).or_default(), slot);
        }
        for l in &m.languages {
            insert_sorted(self.by_language.entry(l.clone()).or_default(), slot);
        }
        for t in &m.tags {
            insert_sorted(self.by_tag.entry(t.clone()).or_default(), slot);
        }
        if m.duet {
            insert_sorted(&mut self.duet_true, slot);
        } else {
            insert_sorted(&mut self.duet_false, slot);
        }
        if m.never_sung {
            insert_sorted(&mut self.never_sung_true, slot);
        } else {
            insert_sorted(&mut self.never_sung_false, slot);
        }
        if m.sung_tonight {
            insert_sorted(&mut self.sung_tonight_true, slot);
        } else {
            insert_sorted(&mut self.sung_tonight_false, slot);
        }
    }

    fn unindex_slot(&mut self, slot: usize, m: &SongMeta) {
        if self.by_song_key.get(&m.song_key).map(String::as_str) == Some(m.id.as_str()) {
            self.by_song_key.remove(&m.song_key);
        }
        self.known_ids.remove(&m.id);
        self.id_to_slot.remove(&m.id);
        if let Some(ref d) = m.decade {
            if let Some(list) = self.by_decade.get_mut(d) {
                remove_sorted(list, slot);
                if list.is_empty() {
                    self.by_decade.remove(d);
                }
            }
        }
        if let Some(list) = self.by_artist.get_mut(&m.artist) {
            remove_sorted(list, slot);
            if list.is_empty() {
                self.by_artist.remove(&m.artist);
            }
        }
        for g in &m.genres {
            if let Some(list) = self.by_genre.get_mut(g) {
                remove_sorted(list, slot);
                if list.is_empty() {
                    self.by_genre.remove(g);
                }
            }
        }
        for l in &m.languages {
            if let Some(list) = self.by_language.get_mut(l) {
                remove_sorted(list, slot);
                if list.is_empty() {
                    self.by_language.remove(l);
                }
            }
        }
        for t in &m.tags {
            if let Some(list) = self.by_tag.get_mut(t) {
                remove_sorted(list, slot);
                if list.is_empty() {
                    self.by_tag.remove(t);
                }
            }
        }
        if m.duet {
            remove_sorted(&mut self.duet_true, slot);
        } else {
            remove_sorted(&mut self.duet_false, slot);
        }
        if m.never_sung {
            remove_sorted(&mut self.never_sung_true, slot);
        } else {
            remove_sorted(&mut self.never_sung_false, slot);
        }
        if m.sung_tonight {
            remove_sorted(&mut self.sung_tonight_true, slot);
        } else {
            remove_sorted(&mut self.sung_tonight_false, slot);
        }
    }

    /// Incrementally insert a new song or update an existing song in place.
    /// Keeps all inverted posting lists sorted and avoids rebuilding the index.
    pub fn upsert_song(
        &mut self,
        s: &CollectionSong,
        plays: f64,
        last_sung_at: f64,
        best_score: f64,
        now: f64,
    ) -> usize {
        self.now = now;
        let meta = build_song_meta(s, plays, last_sung_at, best_score, now);
        if let Some(&slot) = self.id_to_slot.get(&meta.id) {
            if let Some(old) = self.songs[slot].take() {
                self.unindex_slot(slot, &old);
            }
            self.index_slot(slot, &meta);
            self.songs[slot] = Some(meta);
        } else if let Some(slot) = self.free_slots.pop() {
            self.index_slot(slot, &meta);
            self.songs[slot] = Some(meta);
            self.live_count += 1;
        } else {
            let slot = self.songs.len();
            self.index_slot(slot, &meta);
            self.songs.push(Some(meta));
            self.live_count += 1;
        }
        self.live_count
    }

    /// Incrementally remove a song by id, freeing its slot for reuse.
    pub fn remove_song(&mut self, id: &str) -> bool {
        let Some(slot) = self.id_to_slot.get(id).copied() else {
            return false;
        };
        if let Some(old) = self.songs[slot].take() {
            self.unindex_slot(slot, &old);
            self.free_slots.push(slot);
            self.live_count = self.live_count.saturating_sub(1);
            return true;
        }
        false
    }

    pub fn current_now(&self) -> f64 {
        self.now
    }

    pub fn len(&self) -> usize {
        self.live_count
    }

    pub fn is_empty(&self) -> bool {
        self.live_count == 0
    }

    /// Return sorted unique posting list for an `Eq`/`In` rule when indexable.
    fn lookup_posting(&self, rule: &CompiledRule) -> Option<Vec<usize>> {
        if !matches!(rule.op, RuleOp::Eq | RuleOp::In) {
            return None;
        }
        let map = match rule.field {
            RuleField::Decade => Some(&self.by_decade),
            RuleField::Genre => Some(&self.by_genre),
            RuleField::Language => Some(&self.by_language),
            RuleField::Artist => Some(&self.by_artist),
            RuleField::Tag => Some(&self.by_tag),
            _ => None,
        };
        if let Some(m) = map {
            let mut out: Vec<usize> = Vec::new();
            for w in &rule.wants {
                if let Val::S(ref k) = w {
                    if let Some(list) = m.get(k) {
                        out.extend_from_slice(list);
                    }
                }
            }
            if rule.wants.len() > 1 {
                out.sort_unstable();
                out.dedup();
            }
            return Some(out);
        }
        let (t_list, f_list) = match rule.field {
            RuleField::Duet => (&self.duet_true, &self.duet_false),
            RuleField::NeverSung => (&self.never_sung_true, &self.never_sung_false),
            RuleField::SungTonight => (&self.sung_tonight_true, &self.sung_tonight_false),
            _ => return None,
        };
        let want_true = rule.wants.iter().any(|w| matches!(w, Val::B(true)));
        let want_false = rule.wants.iter().any(|w| matches!(w, Val::B(false)));
        let out = match (want_true, want_false) {
            (true, true) => (0..self.songs.len()).filter(|&i| self.songs[i].is_some()).collect(),
            (true, false) => t_list.clone(),
            (false, true) => f_list.clone(),
            (false, false) => Vec::new(),
        };
        Some(out)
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
        let raw_rules = col.rules.as_deref().unwrap_or(&[]);
        if raw_rules.is_empty() {
            return EvalResult { ids: vec![], matched: None };
        }
        let compiled: Vec<CompiledRule> = raw_rules.iter().map(CompiledRule::from_rule).collect();
        let any = col.match_mode.as_deref() == Some("any");

        if any {
            let mut postings: Vec<Vec<usize>> = Vec::with_capacity(compiled.len());
            let mut all_indexed = true;
            for r in &compiled {
                if let Some(p) = self.lookup_posting(r) {
                    postings.push(p);
                } else {
                    all_indexed = false;
                    break;
                }
            }
            if all_indexed {
                let mut merged: Vec<usize> = postings.into_iter().flatten().collect();
                merged.sort_unstable();
                merged.dedup();
                let ids = merged
                    .into_iter()
                    .filter_map(|i| self.songs[i].as_ref().map(|m| m.id.clone()))
                    .collect();
                return EvalResult { ids, matched: None };
            }
            let ids = self
                .songs
                .iter()
                .filter_map(|opt| opt.as_ref())
                .filter(|m| compiled.iter().any(|r| r.matches(m)))
                .map(|m| m.id.clone())
                .collect();
            return EvalResult { ids, matched: None };
        }

        // match == "all": seed from the smallest indexable posting list if any.
        let mut best_seed: Option<(usize, Vec<usize>)> = None;
        for (ri, r) in compiled.iter().enumerate() {
            if let Some(p) = self.lookup_posting(r) {
                if p.is_empty() {
                    return EvalResult { ids: vec![], matched: None };
                }
                if best_seed.as_ref().is_none_or(|(_, cur)| p.len() < cur.len()) {
                    best_seed = Some((ri, p));
                }
            }
        }
        if let Some((seed_idx, candidates)) = best_seed {
            let mut ids = Vec::new();
            for i in candidates {
                let Some(m) = self.songs[i].as_ref() else { continue };
                if compiled.iter().enumerate().all(|(ri, r)| ri == seed_idx || r.matches(m)) {
                    ids.push(m.id.clone());
                }
            }
            return EvalResult { ids, matched: None };
        }

        let ids = self
            .songs
            .iter()
            .filter_map(|opt| opt.as_ref())
            .filter(|m| compiled.iter().all(|r| r.matches(m)))
            .map(|m| m.id.clone())
            .collect();
        EvalResult { ids, matched: None }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;

    fn song(id: &str, artist: &str, title: &str, year: &str, genre: &str, duet: bool) -> CollectionSong {
        CollectionSong {
            id: id.to_string(),
            title: title.to_string(),
            artist: artist.to_string(),
            album: String::new(),
            year: year.to_string(),
            genre: genre.to_string(),
            language: "English".to_string(),
            languages: vec![],
            tags: vec![],
            duet,
            bpm: Some(120.0),
            note_count: 100,
            length_ms: Some(180_000.0),
            est_length_ms: None,
        }
    }

    fn ctx_of(songs: Vec<CollectionSong>) -> CollectionCtx {
        CollectionCtx {
            songs,
            plays: HashMap::new(),
            last_sung_at: HashMap::new(),
            votes: HashMap::new(),
            best: HashMap::new(),
            now: 1_800_000_000_000.0,
        }
    }

    #[test]
    fn incremental_upsert_and_remove_match_fresh_index() {
        let s1 = song("1", "Oasis", "Wonderwall", "1995", "Britpop", false);
        let s2 = song("2", "Blur", "Song 2", "1997", "Rock", false);
        let s3 = song("3", "Queen", "Under Pressure", "1981", "Rock", true);
        let mut inc = LibraryIndex::new(ctx_of(vec![s1.clone(), s2.clone()]));
        assert_eq!(inc.len(), 2);

        // Insert new song
        inc.upsert_song(&s3, 2.0, 0.0, 9000.0, 1_800_000_000_000.0);
        assert_eq!(inc.len(), 3);

        // Update s2 decade & genre & duet
        let s2_edit = song("2", "Blur", "Song 2", "2001", "Pop", true);
        inc.upsert_song(&s2_edit, 1.0, 0.0, 8000.0, 1_800_000_000_000.0);
        assert_eq!(inc.len(), 3);

        // Remove s1 and verify slot reuse on s4
        assert!(inc.remove_song("1"));
        assert!(!inc.remove_song("missing"));
        assert_eq!(inc.len(), 2);
        let s4 = song("4", "ABBA", "Dancing Queen", "1976", "Pop", false);
        inc.upsert_song(&s4, 0.0, 0.0, 0.0, 1_800_000_000_000.0);
        assert_eq!(inc.len(), 3);

        let mut fresh_ctx = ctx_of(vec![s2_edit, s3, s4]);
        fresh_ctx.plays.insert("2".to_string(), 1.0);
        fresh_ctx.plays.insert("3".to_string(), 2.0);
        let fresh = LibraryIndex::new(fresh_ctx);

        let col_90s = Collection {
            id: "test:90s".to_string(),
            kind: "auto".to_string(),
            match_mode: Some("all".to_string()),
            rules: Some(vec![crate::types::CollectionRule {
                field: RuleField::Decade,
                op: RuleOp::Eq,
                value: serde_json::json!("1990s"),
            }]),
            ..Default::default()
        };
        let col_duet_or_pop = Collection {
            id: "test:duet-or-pop".to_string(),
            kind: "auto".to_string(),
            match_mode: Some("any".to_string()),
            rules: Some(vec![
                crate::types::CollectionRule {
                    field: RuleField::Duet,
                    op: RuleOp::Eq,
                    value: serde_json::json!(true),
                },
                crate::types::CollectionRule {
                    field: RuleField::Genre,
                    op: RuleOp::Eq,
                    value: serde_json::json!("Pop"),
                },
            ]),
            ..Default::default()
        };
        let col_pack = Collection {
            id: "test:pack".to_string(),
            kind: "pack".to_string(),
            entries: Some(vec![
                "Oasis : Wonderwall".to_string(),
                "ABBA : Dancing Queen".to_string(),
                "Queen : Under Pressure".to_string(),
            ]),
            ..Default::default()
        };
        let col_manual = Collection {
            id: "test:manual".to_string(),
            kind: "manual".to_string(),
            song_ids: Some(vec!["1".to_string(), "2".to_string(), "4".to_string()]),
            ..Default::default()
        };

        for col in [col_90s, col_duet_or_pop, col_pack, col_manual] {
            let mut a = inc.eval(&col).ids;
            let mut b = fresh.eval(&col).ids;
            if col.kind != "pack" {
                a.sort();
                b.sort();
            }
            assert_eq!(a, b, "mismatch for id={}", col.id);
        }
    }
}

