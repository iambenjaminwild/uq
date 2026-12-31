//! Conformance tests — expectations mirror the TypeScript behaviour in
//! server/collections.ts, server/hitlist.ts, server/stage/util.ts and
//! server/importer.ts so Rust 3 can diff both implementations on the same
//! cases.
use uq_core::*;

fn note(t: &str, start: f64, dur: f64, pitch: f64, text: &str) -> ChartNote {
    ChartNote {
        note_type: match t { "*" => NoteType::Golden, "F" => NoteType::Freestyle, _ => NoteType::Normal },
        start, duration: dur, pitch, text: text.into(), confidence: None, id: None,
    }
}

// ---------- normalisation ----------

#[test]
fn norm_text_folds_case_accents_ws() {
    assert_eq!(norm_text("  Héllo   WÖRLD  "), "hello world");
    assert_eq!(norm_text("Beyoncé"), "beyonce");
}

#[test]
fn norm_artist_folds_feat_and_the() {
    assert_eq!(norm_artist("The Beatles"), "beatles");
    assert_eq!(norm_artist("Coldplay feat. Rihanna"), "coldplay");
    assert_eq!(norm_artist("Earth, Wind & Fire"), "earth, wind and fire");
}

#[test]
fn norm_title_drops_qualifier_tails() {
    assert_eq!(norm_title("Song (Live)"), "song");
    assert_eq!(norm_title("Song (Live) [Remastered]"), "song");
    assert_eq!(norm_title("Anthem (Duet)"), "anthem");
    assert_eq!(norm_title("Waterloo Sunset"), "waterloo sunset");
}

#[test]
fn song_key_matches_cross_version() {
    assert_eq!(
        song_key("The Queen", "Bohemian Rhapsody (Remastered)"),
        song_key("Queen", "Bohemian Rhapsody")
    );
}

#[test]
fn loose_eq_ignores_punct_and_the() {
    assert!(loose_eq("the beatles", "Beatles"));
    assert!(loose_eq("AC/DC", "acdc"));
    assert!(!loose_eq("nirvana", "pearl jam"));
}

// ---------- Hit List matching ----------

#[test]
fn norm_guess_strips_brackets_feat_the() {
    assert_eq!(norm_guess("Song Title (feat. Someone)"), "song title");
    assert_eq!(norm_guess("The Answer [Live]"), "answer");
}

#[test]
fn match_title_cases() {
    assert!(match_title("Bohemian Rhapsody", "Bohemian Rhapsody"));
    assert!(match_title("bohemian", "Bohemian Rhapsody"));       // leading phrase
    assert!(match_title("bohemian rhaps", "Bohemian Rhapsody"));
    assert!(match_title("Waterloo - Remastered", "Waterloo"));  // qualifier tail
    assert!(!match_title("Waterloo Sunset", "Waterloo"));       // different song
    assert!(!match_title("love", "Love Yourself"));             // generic word
    assert!(!match_title("", "Anything"));
}

#[test]
fn match_artist_cases() {
    assert!(match_artist("queen", "Queen"));
    assert!(match_artist("Elvis Presley", "Elvis Presley vs JXL"));
    assert!(match_artist("방탄소년단", "BTS (방탄소년단)"));
    assert!(!match_artist("abba", "Queen"));
}

#[test]
fn score_answer_points() {
    let both = score_answer("Song", "Artist", "Song", "Artist");
    assert!(both.song && both.artist && both.points == 1000);
    let song_only = score_answer("Song", "Wrong", "Song", "Artist");
    assert!(song_only.song && !song_only.artist && song_only.points == 400);
    let none = score_answer("X", "Y", "Song", "Artist");
    assert_eq!(none.points, 0);
}

// ---------- scoring maths ----------

#[test]
fn buzzer_decay() {
    assert_eq!(buzzer_points(0.0, 10_000.0, 1200.0, 400.0), 1200);
    assert_eq!(buzzer_points(10_000.0, 10_000.0, 1200.0, 400.0), 400);
    assert_eq!(buzzer_points(5_000.0, 10_000.0, 1200.0, 400.0), 800);
    assert_eq!(buzzer_points(99_000.0, 10_000.0, 1200.0, 400.0), 400); // clamped
}

#[test]
fn chart_decay() {
    assert_eq!(chart_points(0.0), 800);
    assert_eq!(chart_points(5_000.0), 800);   // grace window
    assert_eq!(chart_points(7_000.0), 700);   // −50/s after grace
    assert_eq!(chart_points(99_000_000.0), 100); // floor
}

#[test]
fn buzz_winner_earliest() {
    let buzzes = vec![
        HitListBuzz { player_id: "a".into(), team_id: "t1".into(), at: 200.0 },
        HitListBuzz { player_id: "b".into(), team_id: "t2".into(), at: 100.0 },
    ];
    assert_eq!(buzz_winner(&buzzes).unwrap().player_id, "b");
    assert!(buzz_winner(&[]).is_none());
}

#[test]
fn buzz_at_clamps_latency() {
    assert_eq!(buzz_at(1000.0, Some(50.0)), 950.0);
    assert_eq!(buzz_at(1000.0, Some(5000.0)), 700.0); // clamped to 300
    assert_eq!(buzz_at(1000.0, None), 1000.0);
}

// ---------- UltraStar parse / serialise ----------

const FIXTURE: &str = "#ARTIST:Round Trip\n#TITLE:Semantics Song\n#MP3:Round Trip - Semantics Song.mp3\n#COVER:cover.jpg\n#VIDEO:clip.mp4\n#VIDEOGAP:1.50\n#BPM:300.00\n#GAP:33920\n#YEAR:2020\n#GENRE:Pop\n#LANGUAGE:English\n#EDITION:Test\n#TAGS:fixture\n: 0 4 60 Hel\n: 4 4 62 ~lo\n* 8 8 64 world\nF 16 4 58 yeah\n- 20\n: 24 6 63 second\n: 30 2 65 ~line\n- 32\nP1\n: 40 4 60 duet one\n- 44\nP2\n: 40 4 67 duet two\nE\n";

#[test]
fn parse_fixture_structure() {
    let p = parse_ult(FIXTURE, None);
    assert_eq!(p.bpm, 75.0); // 300/4
    assert_eq!(p.gap_ms, 33920.0);
    assert!(p.duet);
    assert_eq!(p.phrases.len(), 4);
    // ~ continuation text stays verbatim inside the note text
    assert_eq!(p.phrases[0].notes[1].text, "~lo");
    assert_eq!(p.phrases[0].notes[2].note_type, NoteType::Golden);
    assert_eq!(p.phrases[0].notes[3].note_type, NoteType::Freestyle);
}

#[test]
fn parse_duet_both_merge() {
    // P1+P2 phrases at the same start with the same lyric merge to 'both'
    let txt = "#ARTIST:A\n#TITLE:T\n#MP3:x.mp3\n#BPM:480\n: 0 4 60 solo\n- 4\nP1\n: 8 4 60 together\n- 12\nP2\n: 8 4 67 together\n- 12\nP1\n: 16 4 60 mine\n- 20\nP2\n: 24 4 67 yours\nE\n";
    let p = parse_ult(txt, None);
    assert_eq!(p.phrases[1].part, ChartPart::Both);
    assert_eq!(p.phrases[2].part, ChartPart::P1);
    assert_eq!(p.phrases[3].part, ChartPart::P2);
}

#[test]
fn parse_ambiguous_bpm_uses_duration() {
    // Real BPM stored raw (not x4): with duration hint the parser picks the
    // interpretation closest to the real end.
    let txt = "#ARTIST:A\n#TITLE:T\n#MP3:x.mp3\n#BPM:120\n: 0 4 60 a\n- 4\n: 8 4000 62 end\nE\n";
    let no_hint = parse_ult(txt, None);
    assert_eq!(no_hint.bpm, 120.0);
    // 4004 beats at real-120 => 4004*60/(120*16) = 125.1s
    let hinted = parse_ult(txt, Some(125.0));
    assert_eq!(hinted.bpm, 120.0);
    // If it were x4-encoded (30 real), end would be 500.5s — a 125s duration
    // pushes the parser to the raw interpretation.
    let raw_hinted = parse_ult(txt, Some(500.0));
    assert_eq!(raw_hinted.bpm, 30.0);
}

#[test]
fn round_trip_preserves_semantics() {
    let a = parse_ult(FIXTURE, None);
    let out = serialize_ult(
        "Round Trip", "Semantics Song", None,
        a.bpm, a.gap_ms, "Round Trip - Semantics Song.mp3",
        Some("cover.jpg"), Some("clip.mp4"),
        Some("2020"), Some("Pop"), Some("English"), Some("Test"),
        Some(("P1", "P2")), None, None, Some("fixture"),
        &a.phrases,
    );
    let b = parse_ult(&out, None);
    assert_eq!(a.bpm, b.bpm);
    assert_eq!(a.gap_ms, b.gap_ms);
    assert_eq!(a.duet, b.duet);
    let sig = |ph: &[ChartPhrase]| ph
        .iter()
        .map(|p| (p.part, p.notes.iter().map(|n| (n.note_type, n.start, n.duration, n.pitch, n.text.clone())).collect::<Vec<_>>()))
        .collect::<Vec<_>>();
    assert_eq!(sig(&a.phrases), sig(&b.phrases));
}

#[test]
fn serialise_duet_emits_both_parts() {
    let mut p = ChartPhrase { id: "p-0".into(), part: ChartPart::Both, notes: vec![note(":", 0.0, 4.0, 60.0, "both")] };
    let p1 = ChartPhrase { id: "p-1".into(), part: ChartPart::P1, notes: vec![note(":", 8.0, 4.0, 60.0, "one")] };
    let phrases = vec![p.clone(), p1];
    let out = serialize_ult(
        "A", "T", None, 120.0, 0.0, "x.mp3", None, None, None, None, None, None,
        Some(("Alice", "Bob")), None, None, None, &phrases,
    );
    assert!(out.contains("#DUETSINGERP1:Alice"));
    assert!(out.contains("P1\n: 0 4 60 both"));
    assert!(out.contains("P2\n: 0 4 60 both"));
    p.part = ChartPart::P2;
}

// ---------- collections ----------

fn song(id: &str, artist: &str, title: &str, year: &str, genre: &str) -> CollectionSong {
    CollectionSong {
        id: id.into(), artist: artist.into(), title: title.into(), year: year.into(),
        genre: genre.into(), ..Default::default()
    }
}

fn ctx(songs: Vec<CollectionSong>) -> CollectionCtx {
    CollectionCtx { songs, ..Default::default() }
}

#[test]
fn eval_pack_collection() {
    let songs = vec![
        song("1", "Queen", "Bohemian Rhapsody", "1975", "Rock"),
        song("2", "ABBA", "Waterloo", "1974", "Pop"),
    ];
    let col = Collection {
        kind: "pack".into(),
        entries: Some(vec!["Queen : Bohemian Rhapsody (Remastered)".into(), "Missing : Song".into()]),
        ..Default::default()
    };
    let r = eval_collection(&col, &ctx(songs));
    assert_eq!(r.ids, vec!["1"]);
    assert_eq!(r.matched, Some(1.0));
}

#[test]
fn eval_manual_filters_unknown() {
    let songs = vec![song("1", "A", "T", "2000", "Pop")];
    let col = Collection {
        kind: "manual".into(),
        song_ids: Some(vec!["1".into(), "ghost".into()]),
        ..Default::default()
    };
    assert_eq!(eval_collection(&col, &ctx(songs)).ids, vec!["1"]);
}

#[test]
fn library_index_matches_eval_collection() {
    let songs = vec![
        song("1", "Queen", "Bohemian Rhapsody", "1975", "Rock"),
        song("2", "ABBA", "Waterloo", "1974", "Pop"),
        song("3", "Daft Punk", "Get Lucky", "2013", "Hip Hop / Rap; R and B/Soul"),
    ];
    let c = ctx(songs);
    let idx = uq_core::collections::LibraryIndex::new(c.clone());
    assert_eq!(idx.len(), 3);
    assert!(!idx.is_empty());

    let pack = Collection {
        kind: "pack".into(),
        entries: Some(vec!["Daft Punk : Get Lucky".into(), "ABBA : Waterloo".into(), "Queen : Bohemian Rhapsody".into()]),
        ..Default::default()
    };
    assert_eq!(idx.eval(&pack), eval_collection(&pack, &c));
    assert_eq!(idx.eval(&pack).ids, vec!["3", "2", "1"]);

    let manual = Collection {
        kind: "manual".into(),
        song_ids: Some(vec!["2".into(), "missing".into(), "1".into()]),
        ..Default::default()
    };
    assert_eq!(idx.eval(&manual), eval_collection(&manual, &c));

    let genre = Collection {
        kind: "auto".into(),
        rules: Some(vec![CollectionRule {
            field: RuleField::Genre,
            op: RuleOp::Eq,
            value: serde_json::json!("r&b & soul"),
        }]),
        ..Default::default()
    };
    assert_eq!(idx.eval(&genre), eval_collection(&genre, &c));
    assert_eq!(idx.eval(&genre).ids, vec!["3"]);
}

#[test]
fn library_index_full_rule_parity() {
    let mut s1 = song("1", "The Beatles", "Hey Jude", "1968", "Rock, Pop");
    s1.language = "en".into();
    s1.tags = vec!["Classic".into(), "Anthem".into()];
    s1.album = "Past Masters".into();
    s1.bpm = Some(296.0);
    s1.note_count = 360;
    s1.length_ms = Some(431_000.0);

    let mut s2 = song("2", "BTS", "Dynamite", "2020", "Pop; Hip Hop / Rap");
    s2.languages = vec!["ko".into(), "en".into()];
    s2.duet = true;
    s2.bpm = Some(114.0);
    s2.note_count = 240;
    s2.est_length_ms = Some(199_000.0);

    let mut s3 = song("3", "Mystery", "No Year", "nope", "");
    s3.tags = vec!["party".into()];

    let mut s4 = song("4", "Daft Punk", "One More Time", "2000", "R and B/Soul");
    s4.language = "French".into();
    s4.bpm = Some(123.0);
    s4.note_count = 600;
    s4.length_ms = Some(320_000.0);

    let mut c = ctx(vec![s1, s2, s3, s4]);
    c.now = 2_000_000_000_000.0;
    c.plays.insert("1".into(), 4.0);
    c.plays.insert("4".into(), 1.0);
    c.last_sung_at.insert("1".into(), c.now - 3_600_000.0);
    c.best.insert(song_key("The Beatles", "Hey Jude"), BestScore { score: 9400.0, player: "Ben".into(), date: 1.0 });

    let idx = uq_core::collections::LibraryIndex::new(c.clone());
    let cases = vec![
        // Indexed Eq/In all-mode intersection with numeric rule
        Collection {
            kind: "auto".into(),
            match_mode: Some("all".into()),
            rules: Some(vec![
                CollectionRule { field: RuleField::Genre, op: RuleOp::Eq, value: serde_json::json!("pop") },
                CollectionRule { field: RuleField::Bpm, op: RuleOp::Gte, value: serde_json::json!(100) },
            ]),
            ..Default::default()
        },
        // Indexed In on language ISO mapping
        Collection {
            kind: "auto".into(),
            rules: Some(vec![
                CollectionRule { field: RuleField::Language, op: RuleOp::In, value: serde_json::json!(["korean", "fr"]) },
            ]),
            ..Default::default()
        },
        // All-indexed match:any union
        Collection {
            kind: "auto".into(),
            match_mode: Some("any".into()),
            rules: Some(vec![
                CollectionRule { field: RuleField::Decade, op: RuleOp::Eq, value: serde_json::json!("1960s") },
                CollectionRule { field: RuleField::Duet, op: RuleOp::Eq, value: serde_json::json!(true) },
                CollectionRule { field: RuleField::Tag, op: RuleOp::Eq, value: serde_json::json!("party") },
            ]),
            ..Default::default()
        },
        // Mixed indexed + non-indexed match:any fallback
        Collection {
            kind: "auto".into(),
            match_mode: Some("any".into()),
            rules: Some(vec![
                CollectionRule { field: RuleField::Artist, op: RuleOp::Eq, value: serde_json::json!("daft punk") },
                CollectionRule { field: RuleField::BestScore, op: RuleOp::Gte, value: serde_json::json!(9000) },
            ]),
            ..Default::default()
        },
        // Boolean In ([true, false]) and empty-value Ne
        Collection {
            kind: "auto".into(),
            match_mode: Some("all".into()),
            rules: Some(vec![
                CollectionRule { field: RuleField::NeverSung, op: RuleOp::In, value: serde_json::json!([true, false]) },
                CollectionRule { field: RuleField::Decade, op: RuleOp::Ne, value: serde_json::json!("2000s") },
            ]),
            ..Default::default()
        },
        // Range on year, difficulty, length, plays
        Collection {
            kind: "auto".into(),
            match_mode: Some("all".into()),
            rules: Some(vec![
                CollectionRule { field: RuleField::Year, op: RuleOp::Range, value: serde_json::json!([1960, 2020]) },
                CollectionRule { field: RuleField::Difficulty, op: RuleOp::Gte, value: serde_json::json!(2) },
                CollectionRule { field: RuleField::Length, op: RuleOp::Lte, value: serde_json::json!(450) },
            ]),
            ..Default::default()
        },
        // Contains on album + sungTonight true
        Collection {
            kind: "auto".into(),
            match_mode: Some("all".into()),
            rules: Some(vec![
                CollectionRule { field: RuleField::Album, op: RuleOp::Contains, value: serde_json::json!("masters") },
                CollectionRule { field: RuleField::SungTonight, op: RuleOp::Eq, value: serde_json::json!(true) },
            ]),
            ..Default::default()
        },
        // Non-matching indexed rule short-circuits cleanly
        Collection {
            kind: "auto".into(),
            match_mode: Some("all".into()),
            rules: Some(vec![
                CollectionRule { field: RuleField::Decade, op: RuleOp::Eq, value: serde_json::json!("1950s") },
            ]),
            ..Default::default()
        },
        // Empty rules -> empty
        Collection { kind: "auto".into(), rules: Some(vec![]), ..Default::default() },
    ];
    for (i, col) in cases.iter().enumerate() {
        assert_eq!(idx.eval(col), eval_collection(col, &c), "mismatch on case {i}");
    }
}

#[test]
fn eval_rules_decade() {
    let songs = vec![
        song("a", "X", "T1", "1983", "Pop"),
        song("b", "X", "T2", "1995", "Pop"),
        song("c", "X", "T3", "nope", "Pop"),
    ];
    let col = Collection {
        kind: "auto".into(),
        rules: Some(vec![CollectionRule {
            field: RuleField::Decade, op: RuleOp::Eq,
            value: serde_json::json!("1980s"),
        }]),
        ..Default::default()
    };
    assert_eq!(eval_collection(&col, &ctx(songs)).ids, vec!["a"]);
}

#[test]
fn eval_rules_range_and_ne() {
    let songs = vec![
        song("a", "X", "T1", "1980", "Pop"),
        song("b", "X", "T2", "1999", "Pop"),
    ];
    let col = Collection {
        kind: "auto".into(),
        rules: Some(vec![
            CollectionRule { field: RuleField::Year, op: RuleOp::Range, value: serde_json::json!(["1970", "1990"]) },
            CollectionRule { field: RuleField::Genre, op: RuleOp::Ne, value: serde_json::json!("rock") },
        ]),
        ..Default::default()
    };
    assert_eq!(eval_collection(&col, &ctx(songs)).ids, vec!["a"]);
}

#[test]
fn eval_rules_any() {
    let songs = vec![
        song("a", "Queen", "T1", "1980", "Rock"),
        song("b", "ABBA", "T2", "1974", "Pop"),
    ];
    let col = Collection {
        kind: "auto".into(),
        match_mode: Some("any".into()),
        rules: Some(vec![
            CollectionRule { field: RuleField::Artist, op: RuleOp::Eq, value: serde_json::json!("abba") },
            CollectionRule { field: RuleField::Decade, op: RuleOp::Eq, value: serde_json::json!("1970s") },
        ]),
        ..Default::default()
    };
    assert_eq!(eval_collection(&col, &ctx(songs)).ids, vec!["b"]);
}

// ---------- hit list teams + planning ----------

fn pl(id: &str, name: &str) -> HitListPlayer {
    HitListPlayer { id: id.into(), name: name.into(), color: None }
}

#[test]
fn teams_mode_balances_unpicked() {
    use std::collections::HashMap;
    let players = vec![pl("a", "Ben"), pl("b", "Sam"), pl("c", "Jo"), pl("d", "Kit")];
    let picks = HashMap::new(); // no lobby picks → ceil(4/2)=2 shells, alternating balance
    let teams = build_hit_list_teams(HitListTeamMode::Teams, &players, &picks, &HashMap::new());
    assert_eq!(teams.len(), 2);
    assert_eq!(teams[0].player_ids.len(), 2);
    assert_eq!(teams[0].name, "Ben & Jo"); // first two land in shell 1
}

#[test]
fn solo_and_pairs() {
    let players = vec![pl("a", "Ben"), pl("b", "Sam"), pl("c", "Jo")];
    let solo = build_hit_list_teams(HitListTeamMode::Solo, &players, &Default::default(), &Default::default());
    assert_eq!(solo.len(), 3);
    assert_eq!(solo[0].id, "solo-a");
    let pairs = build_hit_list_teams(HitListTeamMode::Pairs, &players, &Default::default(), &Default::default());
    assert_eq!(pairs.len(), 2);
    assert_eq!(pairs[0].name, "Ben & Sam");
    assert_eq!(pairs[1].player_ids, vec!["c"]);
}

#[test]
fn plan_rounds_shape() {
    let ids: Vec<String> = (0..15).map(|i| format!("s{i}")).collect();
    let mut rng = || 0.42f64; // fixed rng → deterministic shuffle
    let plan = plan_rounds(&ids, None, &mut rng);
    assert_eq!(plan.iter().filter(|r| r.kind == HitListRoundKind::Five).count(), 2);
    assert_eq!(plan.iter().filter(|r| r.kind == HitListRoundKind::Buzzer).count(), 2);
    assert_eq!(plan.iter().filter(|r| r.kind == HitListRoundKind::Intros).count(), 1);
    assert_eq!(plan.iter().filter(|r| r.kind == HitListRoundKind::Sing).count(), 1);
    assert_eq!(plan.iter().filter(|r| r.kind == HitListRoundKind::Chart).count(), 8);
    // too few songs → empty
    let short: Vec<String> = (0..5).map(|i| format!("s{i}")).collect();
    assert!(plan_rounds(&short, None, &mut rng).is_empty());
}

#[test]
fn clip_spec_lengths() {
    assert_eq!(clip_spec(HitListRoundKind::Five, 200_000.0), (50.0, 5.0));
    assert_eq!(clip_spec(HitListRoundKind::Buzzer, 120_000.0), (33.6, 18.0));
    assert_eq!(clip_spec(HitListRoundKind::Intros, 0.0), (0.0, 15.0));
    // 100*0.28 = 28.000000000000004 in both JS and Rust floats
    let (from, secs) = clip_spec(HitListRoundKind::Chart, 100_000.0);
    assert!((from - 28.0).abs() < 1e-9 && secs == 8.0);
    let (from, secs) = clip_spec(HitListRoundKind::Sing, 200_000.0);
    assert!((from - 60.0).abs() < 1e-9 && secs == 12.0); // capped at 60
}

#[test]
fn sing_points_scale() {
    assert_eq!(sing_points(82.4, 600.0), 494);
    assert_eq!(sing_points(140.0, 600.0), 600); // clamped
    assert_eq!(sing_points(f64::NAN, 600.0), 0);
}

// ---------- merge editable ----------

#[test]
fn merge_preserves_untouched_headers() {
    let orig = "#ARTIST:Old Artist\n#TITLE:Old\n#MP3:keep.mp3\n#VIDEOGAP:1.50\n#BPM:999\n#GAP:1\n: 0 4 60 x\nE\n";
    let mut meta = std::collections::HashMap::new();
    meta.insert("artist".to_string(), Some("New Artist".to_string()));
    let phrases = vec![ChartPhrase {
        id: "p-0".into(), part: ChartPart::P1,
        notes: vec![note(":", 0.0, 4.0, 60.0, "x")],
    }];
    let out = merge_editable_ult(orig, &meta, 120.0, 33920.0, false, None, None, &phrases);
    assert!(out.contains("#ARTIST:New Artist"));
    assert!(out.contains("#TITLE:Old"));
    assert!(out.contains("#MP3:keep.mp3"));
    assert!(out.contains("#VIDEOGAP:1.50"));
    assert!(out.contains("#BPM:480"));      // 120*4
    assert!(out.contains("#GAP:33920"));
    assert!(out.ends_with("E\n"));
}

#[test]
fn merge_clearing_meta_drops_header() {
    let orig = "#ARTIST:A\n#TITLE:T\n#GENRE:Pop\n#MP3:m.mp3\n: 0 4 60 x\nE\n";
    let mut meta = std::collections::HashMap::new();
    meta.insert("genre".to_string(), Some("".to_string())); // cleared
    let phrases = vec![ChartPhrase { id: "p-0".into(), part: ChartPart::P1, notes: vec![note(":", 0.0, 4.0, 60.0, "x")] }];
    let out = merge_editable_ult(orig, &meta, 120.0, 0.0, false, None, None, &phrases);
    assert!(!out.contains("#GENRE"));
}
