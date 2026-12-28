//! uq-core — UQ domain logic in Rust for the incremental Rust adoption.
//! Mirrors the TypeScript implementations so the conformance suite (Rust 3)
//! can run the same cases against both, and the WASM build can take over
//! behind `?core=wasm` (Rust 4).

pub mod collections;
pub mod hitlist;
pub mod matching;
pub mod scoring;
pub mod types;
pub mod ultrastar;
pub mod util;

#[cfg(feature = "wasm")]
mod wasm;

pub use collections::{eval_collection, match_rule};
pub use hitlist::{
    build_hit_list_teams, clip_spec, make_team_shells, pair_teams, plan_rounds, solo_teams,
    HITLIST_TEAM_COLORS,
};
pub use matching::{
    artist_guess_matches, loose_eq, match_artist, match_title, norm_artist, norm_artist_strict,
    norm_guess, norm_text, norm_title, song_key,
};
pub use scoring::{
    buzz_at, buzz_winner, buzzer_points, chart_points, score_answer, sing_points, trivia_points,
    HitListBuzz, HITLIST_ANSWER_WINDOW_MS, HITLIST_MAX_LATENCY_MS, HITLIST_MIN_SONGS,
    HITLIST_TYPE_WINDOW_MS, HITLIST_WRONG_LOCKOUT_MS,
};
pub use types::{
    BestScore, ChartNote, ChartPart, ChartPhrase, Collection, CollectionCtx, CollectionRule,
    CollectionSong, EvalResult, HitListPlayer, HitListRoundKind, HitListRoundPlan,
    HitListTeamMode, HitListTeamSeed, NoteType, ParsedUlt, RuleField, RuleOp, ScoreResult,
};
pub use ultrastar::{merge_editable_ult, parse_ult, serialize_phrase_body, serialize_ult};
