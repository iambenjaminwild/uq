//! Differential-test driver: reads a JSON op from argv/stdin and prints the
//! JSON result, so scripts/uqcore-diff.mts can run identical cases through
//! the TS and Rust implementations.
use serde_json::{json, Value};
use std::collections::HashMap;
use uq_core::*;

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let input = if args.len() > 1 {
        std::fs::read_to_string(&args[1]).expect("read case file")
    } else {
        let mut s = String::new();
        use std::io::Read;
        std::io::stdin().read_to_string(&mut s).expect("read stdin");
        s
    };
    let op: Value = serde_json::from_str(&input).expect("parse op json");
    let out = match op["op"].as_str().unwrap_or("") {
        "parseUlt" => {
            let p = parse_ult(op["txt"].as_str().unwrap_or(""), op["durationS"].as_f64());
            json!({
                "bpm": p.bpm, "gapMs": p.gap_ms, "duet": p.duet,
                "duetP1": p.duet_p1, "duetP2": p.duet_p2,
                "phrases": p.phrases.iter().map(|ph| json!({
                    "part": ph.part.as_u8(),
                    "notes": ph.notes.iter().map(|n| json!({
                        "type": n.note_type.as_str(), "start": n.start,
                        "duration": n.duration, "pitch": n.pitch, "text": n.text
                    })).collect::<Vec<_>>()
                })).collect::<Vec<_>>()
            })
        }
        "serializeBody" => {
            let phrases: Vec<ChartPhrase> =
                serde_json::from_value(op["phrases"].clone()).expect("phrases");
            json!(serialize_phrase_body(&phrases, op["duet"].as_bool().unwrap_or(false)))
        }
        "serializeUlt" => {
            let phrases: Vec<ChartPhrase> =
                serde_json::from_value(op["phrases"].clone()).expect("phrases");
            let duet = op["duet"].as_object().map(|d| {
                (
                    d.get("p1").and_then(|v| v.as_str()).unwrap_or("").to_string(),
                    d.get("p2").and_then(|v| v.as_str()).unwrap_or("").to_string(),
                )
            });
            let g = |k: &str| op.get(k).and_then(|v| v.as_str());
            json!(serialize_ult(
                g("artist").unwrap_or(""), g("title").unwrap_or(""), g("album"),
                op["bpm"].as_f64().unwrap_or(0.0), op["gapMs"].as_f64().unwrap_or(0.0),
                g("mp3").unwrap_or(""), g("cover"), g("video"), g("year"), g("genre"),
                g("language"), g("edition"),
                duet.as_ref().map(|(a, b)| (a.as_str(), b.as_str())),
                g("creator"), g("comment"), g("tags"), &phrases,
            ))
        }
        "mergeEditableUlt" => {
            let phrases: Vec<ChartPhrase> =
                serde_json::from_value(op["phrases"].clone()).expect("phrases");
            let mut meta: HashMap<String, Option<String>> = HashMap::new();
            if let Some(m) = op["meta"].as_object() {
                for (k, v) in m {
                    meta.insert(k.clone(), v.as_str().map(|s| s.to_string()));
                }
            }
            json!(merge_editable_ult(
                op["txt"].as_str().unwrap_or(""), &meta,
                op["bpm"].as_f64().unwrap_or(0.0), op["gapMs"].as_f64().unwrap_or(0.0),
                op["duet"].as_bool().unwrap_or(false),
                op["duetP1"].as_str(), op["duetP2"].as_str(), &phrases,
            ))
        }
        "matchTitle" => json!(match_title(op["guess"].as_str().unwrap_or(""), op["title"].as_str().unwrap_or(""))),
        "matchArtist" => json!(match_artist(op["guess"].as_str().unwrap_or(""), op["artist"].as_str().unwrap_or(""))),
        "scoreAnswer" => {
            let r = score_answer(
                op["songGuess"].as_str().unwrap_or(""), op["artistGuess"].as_str().unwrap_or(""),
                op["title"].as_str().unwrap_or(""), op["artist"].as_str().unwrap_or(""),
            );
            json!({ "song": r.song, "artist": r.artist, "points": r.points })
        }
        "buzzerPoints" => json!(buzzer_points(
            op["elapsedMs"].as_f64().unwrap_or(0.0), op["clipMs"].as_f64().unwrap_or(1.0),
            op["max"].as_f64().unwrap_or(1200.0), op["floor"].as_f64().unwrap_or(400.0),
        )),
        "chartPoints" => json!(chart_points(op["elapsedMs"].as_f64().unwrap_or(0.0))),
        "singPoints" => json!(sing_points(
            op["accuracyPct"].as_f64().unwrap_or(0.0), op["max"].as_f64().unwrap_or(600.0),
        )),
        "buildTeams" => {
            let players: Vec<HitListPlayer> =
                serde_json::from_value(op["players"].clone()).expect("players");
            let mode = match op["mode"].as_str().unwrap_or("teams") {
                "solo" => HitListTeamMode::Solo,
                "pairs" => HitListTeamMode::Pairs,
                _ => HitListTeamMode::Teams,
            };
            let picks: HashMap<String, String> = op.get("picks")
                .and_then(|v| serde_json::from_value(v.clone()).ok()).unwrap_or_default();
            let names: HashMap<String, String> = op.get("names")
                .and_then(|v| serde_json::from_value(v.clone()).ok()).unwrap_or_default();
            json!(build_hit_list_teams(mode, &players, &picks, &names))
        }
        "planRounds" => {
            let ids: Vec<String> = serde_json::from_value(op["songIds"].clone()).expect("songIds");
            // Seeded LCG identical to the TS driver (Numerical Recipes).
            let mut state = op["seed"].as_u64().unwrap_or(1).max(1);
            let mut rng = move || {
                state = state.wrapping_mul(1664525).wrapping_add(1013904223) % 4294967296;
                state as f64 / 4294967296.0
            };
            let plan = plan_rounds(&ids, op["chart"].as_u64().map(|n| n as usize), &mut rng);
            json!(plan.iter().map(|r| json!({"kind": r.kind.as_str(), "songId": r.song_id})).collect::<Vec<_>>())
        }
        "clipSpec" => {
            let kind = match op["kind"].as_str().unwrap_or("five") {
                "buzzer" => HitListRoundKind::Buzzer,
                "intros" => HitListRoundKind::Intros,
                "chart" => HitListRoundKind::Chart,
                "sing" => HitListRoundKind::Sing,
                _ => HitListRoundKind::Five,
            };
            let (from, secs) = clip_spec(kind, op["lengthMs"].as_f64().unwrap_or(0.0));
            json!({ "fromSec": from, "secs": secs })
        }
        "evalCollection" => {
            let col: Collection = serde_json::from_value(op["collection"].clone()).expect("collection");
            let ctx: CollectionCtx = serde_json::from_value(op["ctx"].clone()).expect("ctx");
            let r = eval_collection(&col, &ctx);
            let mut ids = r.ids.clone();
            if col.kind != "pack" && col.kind != "manual" {
                ids.sort();
            }
            json!({ "ids": ids, "matched": r.matched })
        }
        "evalCollectionIndexed" => {
            let col: Collection = serde_json::from_value(op["collection"].clone()).expect("collection");
            let ctx: CollectionCtx = serde_json::from_value(op["ctx"].clone()).expect("ctx");
            let idx = uq_core::collections::LibraryIndex::new(ctx);
            let r = idx.eval(&col);
            let mut ids = r.ids.clone();
            if col.kind != "pack" && col.kind != "manual" {
                ids.sort();
            }
            json!({ "ids": ids, "matched": r.matched })
        }
        "benchCollections" => {
            let ctx: CollectionCtx = serde_json::from_value(op["ctx"].clone()).expect("ctx");
            let cols: Vec<Collection> = serde_json::from_value(op["collections"].clone()).expect("collections");
            let iters = op["iters"].as_u64().unwrap_or(10).max(1) as usize;
            let t_build = std::time::Instant::now();
            let idx = uq_core::collections::LibraryIndex::new(ctx);
            let build_ms = t_build.elapsed().as_secs_f64() * 1000.0;
            let mut results = Vec::with_capacity(cols.len());
            for c in &cols {
                // warmup
                let _ = idx.eval(c);
                let t0 = std::time::Instant::now();
                let mut last_count = 0usize;
                for _ in 0..iters {
                    last_count = idx.eval(c).ids.len();
                }
                let avg_ms = (t0.elapsed().as_secs_f64() * 1000.0) / iters as f64;
                results.push(json!({ "id": c.id, "avgMs": avg_ms, "count": last_count }));
            }
            json!({ "buildMs": build_ms, "iters": iters, "results": results })
        }
        "normText" => json!(norm_text(op["s"].as_str().unwrap_or(""))),
        "normArtist" => json!(norm_artist(op["s"].as_str().unwrap_or(""))),
        "normTitle" => json!(norm_title(op["s"].as_str().unwrap_or(""))),
        "normGuess" => json!(norm_guess(op["s"].as_str().unwrap_or(""))),
        "looseEq" => json!(loose_eq(op["guess"].as_str().unwrap_or(""), op["answer"].as_str().unwrap_or(""))),
        "artistGuessMatches" => json!(artist_guess_matches(op["guess"].as_str().unwrap_or(""), op["answer"].as_str().unwrap_or(""))),
        "songKey" => json!(song_key(op["artist"].as_str().unwrap_or(""), op["title"].as_str().unwrap_or(""))),
        other => {
            eprintln!("unknown op: {other}");
            std::process::exit(2);
        }
    };
    println!("{}", serde_json::to_string(&out).unwrap());
}
