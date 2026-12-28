//! Property-based round-trip fuzz — port of server/fuzz.test.ts with the
//! same seeded LCG and generators, so identical charts exercise the Rust
//! parse/serialize pair. Contract notes carried over from the TS test:
//!  - USDX #BPM is clamped to ≤300 real BPM on serialize
//!  - #BPM is ambiguous below 241: we serialize real×4 but the parser's
//!    >240 heuristic reads ≤240 as already-real — guarantee covers >60
//!  - #GAP is clamped ≥0 ms on serialize
//!  - empty phrases are dropped on emit
use uq_core::*;

const SEED: u32 = 0x9e3779b9;
const CASES: usize = 300;

struct Lcg(u32);
impl Lcg {
    fn next(&mut self) -> f64 {
        self.0 = self.0.wrapping_mul(1664525).wrapping_add(1013904223);
        self.0 as f64 / 4294967296.0
    }
}

const SYLLABLES: [&str; 12] = [
    "la", "lo", "yeah", "a", "I", "don't", "B*******", "Ångström",
    "tilde~mid", "e", "na-na", "x",
];

fn floor(r: f64) -> f64 {
    r.floor()
}

fn gen_chart(rnd: &mut Lcg) -> Vec<ChartPhrase> {
    let mut phrases = Vec::new();
    let n_phrases = 1 + floor(rnd.next() * 6.0) as usize;
    let mut beat = floor(rnd.next() * 8.0);
    for p in 0..n_phrases {
        let n_notes = floor(rnd.next() * 12.0) as usize;
        let mut notes = Vec::new();
        for _i in 0..n_notes {
            beat += floor(rnd.next() * 6.0);
            let roll = rnd.next();
            let note_type =
                if roll < 0.7 { NoteType::Normal } else if roll < 0.9 { NoteType::Golden } else { NoteType::Freestyle };
            let mut text = SYLLABLES[floor(rnd.next() * SYLLABLES.len() as f64) as usize].to_string();
            if rnd.next() < 0.2 {
                text = format!("~{text}");
            }
            notes.push(ChartNote {
                start: beat,
                duration: 1.0 + floor(rnd.next() * 8.0),
                pitch: -12.0 + floor(rnd.next() * 60.0),
                note_type,
                text,
                confidence: None,
                id: None,
            });
            beat += notes.last().unwrap().duration;
        }
        let part_roll = rnd.next();
        let part = if part_roll < 0.6 { ChartPart::Both } else if part_roll < 0.8 { ChartPart::P1 } else { ChartPart::P2 };
        phrases.push(ChartPhrase { id: format!("p{p}"), part, notes });
        beat += 1.0 + floor(rnd.next() * 8.0);
    }
    phrases
}

/// sig drops `part` (normalised by parse) and empty phrases (dropped on emit).
fn sig(phrases: &[ChartPhrase]) -> Vec<Vec<String>> {
    phrases
        .iter()
        .filter(|p| !p.notes.is_empty())
        .map(|p| {
            p.notes
                .iter()
                .map(|n| format!("{}@{}+{}p{}={}", n.note_type.as_str(), n.start, n.duration, n.pitch, n.text))
                .collect()
        })
        .collect()
}

struct Case {
    phrases: Vec<ChartPhrase>,
    bpm: f64,
    gap_ms: f64,
    duet: bool,
}

fn case_chart(rnd: &mut Lcg) -> Case {
    Case {
        phrases: gen_chart(rnd),
        bpm: 61.0 + rnd.next() * 239.0,
        gap_ms: floor(rnd.next() * 60000.0),
        duet: rnd.next() < 0.3,
    }
}

fn dump(phrases: &[ChartPhrase], bpm: f64, gap_ms: f64, duet: bool) -> String {
    serialize_ult(
        "Fuzz", "Case", None, bpm, gap_ms, "song.mp3", None, None, None,
        None, None, None,
        if duet { Some(("P1", "P2")) } else { None },
        None, None, None, phrases,
    )
}

#[test]
fn server_pair_round_trip() {
    let mut rnd = Lcg(SEED);
    for c in 0..CASES {
        let case = case_chart(&mut rnd);
        let txt = dump(&case.phrases, case.bpm, case.gap_ms, case.duet);
        let parsed = parse_ult(&txt, None);
        assert_eq!(sig(&parsed.phrases), sig(&case.phrases), "seed {SEED} case {c}");
        assert!((parsed.bpm - case.bpm).abs() < 0.1, "bpm case {c}: {} vs {}", parsed.bpm, case.bpm);
        assert!((parsed.gap_ms - case.gap_ms).abs() < 0.5, "gap case {c}");
    }
}

#[test]
fn serialize_fixed_point() {
    let mut rnd = Lcg(SEED ^ 0xdead);
    for c in 0..100 {
        let case = case_chart(&mut rnd);
        let once = parse_ult(&dump(&case.phrases, case.bpm, case.gap_ms, case.duet), None);
        let twice = parse_ult(&dump(&once.phrases, case.bpm, case.gap_ms, case.duet), None);
        assert_eq!(sig(&twice.phrases), sig(&once.phrases), "case {c}");
    }
}
