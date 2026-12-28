// Stage scoring maths — faithful port of server/hitlist.ts (buzzAt,
// buzzWinner, buzzerPoints, chartPoints, scoreAnswer) and the points formula
// inside server/stage/modes/trivia.ts (scoreTriviaAnswer).
use crate::matching::{match_artist, match_title};
use crate::types::ScoreResult;
use crate::util::js_round;
use serde::{Deserialize, Serialize};

pub const HITLIST_MIN_SONGS: i64 = 12;
/// Max calibrated-latency credit applied to a buzz (clamps cheating/bugs).
pub const HITLIST_MAX_LATENCY_MS: f64 = 300.0;
/// Lockout after a wrong buzz-in answer before the team may buzz again.
pub const HITLIST_WRONG_LOCKOUT_MS: i64 = 5000;
/// How long a buzzed-in team has to type before the buzz is forfeit.
pub const HITLIST_ANSWER_WINDOW_MS: i64 = 10_000;
/// Answer window for all-play rounds once the clip ends.
pub const HITLIST_TYPE_WINDOW_MS: i64 = 15_000;

// ---------- buzzer fairness ----------

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HitListBuzz {
    pub player_id: String,
    pub team_id: String,
    pub at: f64,
}

/// hitlist.buzzAt — adjusted receipt time, crediting calibrated phone latency.
pub fn buzz_at(server_now: f64, latency_ms: Option<f64>) -> f64 {
    let lat = match latency_ms {
        Some(l) if l.is_finite() => l.max(0.0).min(HITLIST_MAX_LATENCY_MS),
        _ => 0.0,
    };
    server_now - lat
}

/// hitlist.buzzWinner — earliest adjusted buzz wins.
pub fn buzz_winner(buzzes: &[HitListBuzz]) -> Option<HitListBuzz> {
    let mut best: Option<&HitListBuzz> = None;
    for b in buzzes {
        if best.map_or(true, |w| b.at < w.at) {
            best = Some(b);
        }
    }
    best.cloned()
}

// ---------- per-round scoring ----------

/// hitlist.buzzerPoints — decays with how long the clip ran before the win.
pub fn buzzer_points(elapsed_ms: f64, clip_ms: f64, max: f64, floor: f64) -> i64 {
    let frac = if clip_ms > 0.0 {
        (elapsed_ms / clip_ms).max(0.0).min(1.0)
    } else {
        0.0
    };
    js_round(max - (max - floor) * frac) as i64
}

/// hitlist.chartPoints — Chart Rundown: points collapse after the 5s grace.
pub fn chart_points(elapsed_ms: f64) -> i64 {
    let over = (elapsed_ms - 5000.0).max(0.0);
    (js_round(800.0 - over / 20.0) as i64).max(100)
}

/// hitlist.singPoints — Sing It Back: straight slice of the max by pitch accuracy.
pub fn sing_points(accuracy_pct: f64, max: f64) -> i64 {
    let acc = if accuracy_pct.is_finite() {
        accuracy_pct.max(0.0).min(100.0)
    } else {
        0.0
    };
    js_round(acc / 100.0 * max) as i64
}

/// hitlist.scoreAnswer — song point + artist point + both bonus.
pub fn score_answer(song_guess: &str, artist_guess: &str, title: &str, artist: &str) -> ScoreResult {
    let song_ok = match_title(song_guess, title);
    let artist_ok = match_artist(artist_guess, artist);
    ScoreResult {
        song: song_ok,
        artist: artist_ok,
        points: if song_ok { 400 } else { 0 }
            + if artist_ok { 300 } else { 0 }
            + if song_ok && artist_ok { 300 } else { 0 },
    }
}

/// The points formula inside trivia.scoreTriviaAnswer:
/// `frac * (500 + 500 * leftFrac) + (correct ? min(200, (streak-1)*75) : 0)`
/// where `frac` is the partial-credit fraction (1 for a correct pick,
/// proximity for year guesses) and `streak` is the streak *after* this
/// answer was applied. A wrong year guess can have frac>0 yet still earn
/// no streak bonus — hence `correct` is passed separately.
pub fn trivia_points(frac: f64, left_frac: f64, correct: bool, streak: i64) -> i64 {
    if frac <= 0.0 {
        return 0;
    }
    js_round(frac * (500.0 + 500.0 * left_frac)) as i64
        + if correct { (200i64).min((streak - 1) * 75) } else { 0 }
}
