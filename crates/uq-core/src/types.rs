// Shared domain types — serde-compatible with the TypeScript shapes in
// web/src/api.ts, server/types.ts and server/collections.ts.
use serde::{Deserialize, Deserializer, Serialize, Serializer};
#[cfg(test)]
use ts_rs::TS;
use std::collections::HashMap;

// ---------- chart ----------

/// Note type as stored in the UltraStar file / TS `':' | '*' | 'F'` union.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = "./"))]
#[cfg_attr(test, ts(type = "':' | '*' | 'F'"))]
pub enum NoteType {
    Normal,
    Golden,
    Freestyle,
}

impl NoteType {
    pub fn as_str(self) -> &'static str {
        match self {
            NoteType::Normal => ":",
            NoteType::Golden => "*",
            NoteType::Freestyle => "F",
        }
    }
}

impl Serialize for NoteType {
    fn serialize<S: Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        s.serialize_str(match self {
            NoteType::Normal => ":",
            NoteType::Golden => "*",
            NoteType::Freestyle => "F",
        })
    }
}

impl<'de> Deserialize<'de> for NoteType {
    fn deserialize<D: Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        match String::deserialize(d)?.as_str() {
            "*" => Ok(NoteType::Golden),
            "F" => Ok(NoteType::Freestyle),
            _ => Ok(NoteType::Normal),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = "./"))]
#[serde(rename_all = "camelCase")]
pub struct ChartNote {
    pub start: f64,
    pub duration: f64,
    pub pitch: f64,
    #[serde(rename = "type")]
    pub note_type: NoteType,
    pub text: String,
    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub confidence: Option<f64>,
    /// Studio-assigned stable identity — optional, parsers don't produce it.
    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub id: Option<String>,
}

/// Duet part — TS `1 | 2 | 'both'`. Serialises as the number or the string.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = "./"))]
#[cfg_attr(test, ts(type = "1 | 2 | 'both'"))]
pub enum ChartPart {
    P1,
    P2,
    Both,
}

impl ChartPart {
    /// 1 | 2 | 0 for 'both' — driver-side numeric view.
    pub fn as_u8(self) -> u8 {
        match self {
            ChartPart::P1 => 1,
            ChartPart::P2 => 2,
            ChartPart::Both => 0,
        }
    }
}

impl Serialize for ChartPart {
    fn serialize<S: Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        match self {
            ChartPart::P1 => s.serialize_i64(1),
            ChartPart::P2 => s.serialize_i64(2),
            ChartPart::Both => s.serialize_str("both"),
        }
    }
}

impl<'de> Deserialize<'de> for ChartPart {
    fn deserialize<D: Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        let v = serde_json::Value::deserialize(d)?;
        match &v {
            serde_json::Value::Number(n) if n.as_i64() == Some(1) => Ok(ChartPart::P1),
            serde_json::Value::Number(n) if n.as_i64() == Some(2) => Ok(ChartPart::P2),
            serde_json::Value::String(s) if s == "both" => Ok(ChartPart::Both),
            _ => Err(serde::de::Error::custom("expected 1 | 2 | 'both'")),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = "./"))]
pub struct ChartPhrase {
    pub id: String,
    pub part: ChartPart,
    pub notes: Vec<ChartNote>,
}

// ---------- parsed UltraStar document ----------

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = "./"))]
#[serde(rename_all = "camelCase")]
pub struct ParsedUlt {
    /// Raw header map (upper-case keys, `#` stripped) — untouched headers ride
    /// along for mergeEditableUlt-style rewrites.
    pub headers: HashMap<String, String>,
    pub bpm: f64,
    pub gap_ms: f64,
    pub duet: bool,
    pub duet_p1: String,
    pub duet_p2: String,
    pub phrases: Vec<ChartPhrase>,
}

// ---------- collections ----------

/// The subset of server/types.ts `Song` the collection rules read.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = "./"))]
#[serde(rename_all = "camelCase", default)]
pub struct CollectionSong {
    pub id: String,
    pub artist: String,
    pub title: String,
    pub year: String,
    pub genre: String,
    pub language: String,
    pub languages: Vec<String>,
    pub tags: Vec<String>,
    pub album: String,
    pub duet: bool,
    #[cfg_attr(test, ts(optional))]
    pub bpm: Option<f64>,
    pub note_count: i64,
    #[cfg_attr(test, ts(optional))]
    pub length_ms: Option<f64>,
    #[cfg_attr(test, ts(optional))]
    pub est_length_ms: Option<f64>,
}

#[allow(clippy::derivable_impls)]
impl Default for CollectionSong {
    fn default() -> Self {
        CollectionSong {
            id: String::new(), artist: String::new(), title: String::new(),
            year: String::new(), genre: String::new(), language: String::new(),
            languages: vec![], tags: vec![], album: String::new(), duet: false,
            bpm: None, note_count: 0, length_ms: None, est_length_ms: None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = "./"))]
pub struct BestScore {
    pub score: f64,
    pub player: String,
    pub date: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = "./"))]
#[serde(rename_all = "camelCase", default)]
pub struct CollectionCtx {
    pub songs: Vec<CollectionSong>,
    /// songId -> times sung
    pub plays: HashMap<String, f64>,
    /// songId -> last sung timestamp
    pub last_sung_at: HashMap<String, f64>,
    /// songId -> vote count this session
    pub votes: HashMap<String, f64>,
    /// "artist::title" (lower) -> best score
    pub best: HashMap<String, BestScore>,
    pub now: f64,
}

impl Default for CollectionCtx {
    fn default() -> Self {
        CollectionCtx {
            songs: vec![], plays: HashMap::new(), last_sung_at: HashMap::new(),
            votes: HashMap::new(), best: HashMap::new(), now: 0.0,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = "./"))]
#[serde(rename_all = "camelCase")]
pub enum RuleField {
    Year, Decade, Artist, Genre, Language, Tag, Album, Duet,
    #[serde(rename = "neverSung")] NeverSung,
    #[serde(rename = "sungTonight")] SungTonight,
    Plays,
    #[serde(rename = "bestScore")] BestScore,
    Bpm, Difficulty, Length,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = "./"))]
#[serde(rename_all = "camelCase")]
pub enum RuleOp {
    Eq, Ne, In, Contains, Gte, Lte, Range,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = "./"))]
#[serde(rename_all = "camelCase")]
pub struct CollectionRule {
    pub field: RuleField,
    pub op: RuleOp,
    /// string | number | boolean | (string|number)[]
    #[cfg_attr(test, ts(type = "string | number | boolean | (string | number)[]"))]
    pub value: serde_json::Value,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = "./"))]
#[serde(rename_all = "lowercase")]
pub enum CollectionSort {
    Curated,
    Title,
    Rating,
    Plays,
    Recent,
    Shuffle,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = "./"))]
#[serde(rename_all = "camelCase", default)]
pub struct Collection {
    pub id: String,
    pub name: String,
    /// 'auto' | 'generated' | 'pack' | 'manual' | 'custom' — free-form, callers
    /// only branch on pack/manual vs rules.
    pub kind: String,
    #[cfg_attr(test, ts(optional))]
    pub icon: Option<String>,
    /// 'all' = every rule must match, 'any' = at least one
    #[serde(rename = "match")]
    #[cfg_attr(test, ts(optional))]
    pub match_mode: Option<String>,
    #[cfg_attr(test, ts(optional))]
    pub rules: Option<Vec<CollectionRule>>,
    /// pack: "Artist : Title" entries to match
    #[cfg_attr(test, ts(optional))]
    pub entries: Option<Vec<String>>,
    /// manual/pack: explicit song ids
    #[cfg_attr(test, ts(optional))]
    pub song_ids: Option<Vec<String>>,
    #[cfg_attr(test, ts(optional))]
    pub min_songs: Option<f64>,
    #[cfg_attr(test, ts(optional))]
    pub sort: Option<CollectionSort>,
}

#[allow(clippy::derivable_impls)]
impl Default for Collection {
    fn default() -> Self {
        Collection {
            id: String::new(), name: String::new(), kind: String::new(),
            icon: None, match_mode: None, rules: None, entries: None,
            song_ids: None, min_songs: None, sort: None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = "./"))]
#[serde(rename_all = "camelCase")]
pub struct EvalResult {
    /// Evaluated song ids (TS returns Set<string>).
    pub ids: Vec<String>,
    /// pack: entries that matched (of entries.length)
    #[serde(skip_serializing_if = "Option::is_none")]
    pub matched: Option<f64>,
}

// ---------- scoring ----------

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = "./"))]
pub struct ScoreResult {
    pub song: bool,
    pub artist: bool,
    pub points: i64,
}

// ---------- hit list ----------

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = "./"))]
#[serde(rename_all = "camelCase")]
pub struct HitListTeamSeed {
    pub id: String,
    pub name: String,
    pub color: String,
    pub player_ids: Vec<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = "./"))]
#[serde(rename_all = "lowercase")]
pub enum HitListRoundKind {
    Five,
    Buzzer,
    Intros,
    Chart,
    Sing,
}

impl HitListRoundKind {
    pub fn as_str(self) -> &'static str {
        match self {
            HitListRoundKind::Five => "five",
            HitListRoundKind::Buzzer => "buzzer",
            HitListRoundKind::Intros => "intros",
            HitListRoundKind::Chart => "chart",
            HitListRoundKind::Sing => "sing",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = "./"))]
#[serde(rename_all = "camelCase")]
pub struct HitListRoundPlan {
    pub kind: HitListRoundKind,
    pub song_id: String,
}

/// Minimal player shape the team builders consume (mode + picks are game
/// state; the builder only needs id/name/color).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = "./"))]
pub struct HitListPlayer {
    pub id: String,
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub color: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = "./"))]
#[serde(rename_all = "lowercase")]
pub enum HitListTeamMode {
    Solo,
    Pairs,
    Teams,
}
