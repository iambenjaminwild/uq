// Hit List team building + round planning — port of server/hitlist.ts's
// makeTeamShells / soloTeams / pairTeams / buildHitListTeams / planRounds /
// clipSpec.
use crate::scoring::HITLIST_MIN_SONGS;
use crate::types::{
    HitListPlayer, HitListRoundKind, HitListRoundPlan, HitListTeamMode, HitListTeamSeed,
};
use crate::util::js_round;
use std::collections::{HashMap, HashSet};

pub const HITLIST_TEAM_COLORS: [&str; 4] = ["#ec4899", "#f59e0b", "#22d3ee", "#a3e635"];

/// Fixed team shells players join in the lobby (2–4 teams by headcount).
pub fn make_team_shells(count: f64) -> Vec<HitListTeamSeed> {
    const NAMES: [&str; 4] = ["The Trebles", "Golden Ears", "Chart Toppers", "One-Hit Wonders"];
    let n = js_round(count).max(2.0).min(4.0) as usize;
    NAMES[..n]
        .iter()
        .enumerate()
        .map(|(i, name)| HitListTeamSeed {
            id: format!("team-{}", i + 1),
            name: name.to_string(),
            color: HITLIST_TEAM_COLORS[i].to_string(),
            player_ids: Vec::new(),
        })
        .collect()
}

/// Solo mode — every playing seat is its own team.
pub fn solo_teams(players: &[HitListPlayer]) -> Vec<HitListTeamSeed> {
    players
        .iter()
        .enumerate()
        .map(|(i, p)| HitListTeamSeed {
            id: format!("solo-{}", p.id),
            name: p.name.clone(),
            color: p.color.clone().unwrap_or_else(|| HITLIST_TEAM_COLORS[i % 4].to_string()),
            player_ids: vec![p.id.clone()],
        })
        .collect()
}

/// Pairs mode — pair players in join order (one phone = one pair).
pub fn pair_teams(players: &[HitListPlayer]) -> Vec<HitListTeamSeed> {
    let mut out = Vec::new();
    for (ci, chunk) in players.chunks(2).enumerate() {
        out.push(HitListTeamSeed {
            id: format!("pair-{}", ci + 1),
            name: chunk.iter().map(|p| p.name.as_str()).collect::<Vec<_>>().join(" & "),
            color: HITLIST_TEAM_COLORS[ci % 4].to_string(),
            player_ids: chunk.iter().map(|p| p.id.clone()).collect(),
        });
    }
    out
}

/// Build the team roster for a game: solo/pairs are automatic; 'teams' mode
/// uses lobby picks, balancing unpicked players onto the smallest side.
pub fn build_hit_list_teams(
    mode: HitListTeamMode,
    players: &[HitListPlayer],
    picks: &HashMap<String, String>,
    names: &HashMap<String, String>,
) -> Vec<HitListTeamSeed> {
    match mode {
        HitListTeamMode::Solo => return solo_teams(players),
        HitListTeamMode::Pairs => return pair_teams(players),
        HitListTeamMode::Teams => {}
    }
    // Without explicit picks, pair players up — 4 players should make 2v2.
    let shell_n = ((players.len() as f64 / 2.0).ceil()).max(1.0).min(4.0);
    let mut shells = make_team_shells(shell_n);
    for p in players {
        let idx = match picks.get(&p.id) {
            Some(pid) => shells.iter().position(|s| &s.id == pid).unwrap_or_else(|| {
                smallest(&shells)
            }),
            None => smallest(&shells),
        };
        shells[idx].player_ids.push(p.id.clone());
    }
    let mut teams: Vec<HitListTeamSeed> =
        shells.into_iter().filter(|s| !s.player_ids.is_empty()).collect();
    // Default to member names ("Ben & Sam") — custom lobby names win.
    for t in &mut teams {
        let custom = names.get(&t.id).map(|s| s.trim().to_string()).filter(|s| !s.is_empty());
        t.name = custom.unwrap_or_else(|| {
            let joined = t
                .player_ids
                .iter()
                .filter_map(|id| players.iter().find(|p| &p.id == id).map(|p| p.name.as_str()))
                .collect::<Vec<_>>()
                .join(" & ");
            if joined.is_empty() { t.name.clone() } else { joined }
        });
    }
    teams
}

fn smallest(shells: &[HitListTeamSeed]) -> usize {
    let mut best = 0;
    for (i, s) in shells.iter().enumerate() {
        // JS reduce keeps the FIRST minimum on ties (<=)
        if s.player_ids.len() < shells[best].player_ids.len() {
            best = i;
        }
    }
    best
}

fn shuffled(arr: &[String], rng: &mut dyn FnMut() -> f64) -> Vec<String> {
    let mut a = arr.to_vec();
    for i in (1..a.len()).rev() {
        let j = (rng() * (i as f64 + 1.0)).floor() as usize;
        a.swap(i, j.min(i));
    }
    a
}

/// Build the show order: 2× five-second, 2× buzzer, 1× intros, 1× sing-it-back,
/// then a Chart Rundown block over whatever's left (≤ chart, default 8).
pub fn plan_rounds(
    song_ids: &[String],
    chart: Option<usize>,
    rng: &mut dyn FnMut() -> f64,
) -> Vec<HitListRoundPlan> {
    // [...new Set(songIds)] — first-occurrence dedup preserving order
    let mut seen = HashSet::new();
    let unique: Vec<String> = song_ids.iter().filter(|id| seen.insert((*id).clone())).cloned().collect();
    let mut pool = shuffled(&unique, rng);
    if pool.len() < HITLIST_MIN_SONGS as usize {
        return Vec::new();
    }
    let mut plan = Vec::new();
    let take = |kind: HitListRoundKind, n: usize, pool: &mut Vec<String>, plan: &mut Vec<HitListRoundPlan>| {
        for _ in 0..n {
            if pool.is_empty() {
                break;
            }
            plan.push(HitListRoundPlan { kind, song_id: pool.remove(0) });
        }
    };
    take(HitListRoundKind::Five, 2, &mut pool, &mut plan);
    take(HitListRoundKind::Buzzer, 2, &mut pool, &mut plan);
    take(HitListRoundKind::Intros, 1, &mut pool, &mut plan);
    take(HitListRoundKind::Sing, 1, &mut pool, &mut plan);
    let n = chart.unwrap_or(8).min(pool.len());
    take(HitListRoundKind::Chart, n, &mut pool, &mut plan);
    plan
}

/// Clip parameters per round kind — the TV reads these straight off the round.
pub fn clip_spec(kind: HitListRoundKind, length_ms: f64) -> (f64, f64) {
    let len = if length_ms > 0.0 { length_ms / 1000.0 } else { 180.0 };
    let from = (len * 0.28).min(50.0);
    match kind {
        HitListRoundKind::Five => (from, 5.0),
        HitListRoundKind::Buzzer => (from, 18.0),
        HitListRoundKind::Intros => (0.0, 15.0),
        HitListRoundKind::Chart => (from, 8.0),
        // Sing It Back: the section doubles as listen clip AND sing-along
        // replay — 12s, further in than the hook clip so the lyric is rolling.
        HitListRoundKind::Sing => ((len * 0.35).min(60.0), 12.0),
    }
}
