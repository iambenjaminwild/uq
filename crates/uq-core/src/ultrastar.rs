// UltraStar .txt/.ult parse + serialise — faithful port of
// server/importer.ts parseUltToStructured / serializeStructuredToUlt:
// '~' continuations stay inside note text, golden '*' / freestyle 'F' /
// legacy G R types, duet P1/P2 parts with same-time 'both' merging, and the
// ambiguous #BPM <= 240 heuristic (optionally resolved by audio duration).
use crate::types::{ChartNote, ChartPart, ChartPhrase, NoteType, ParsedUlt};
use crate::util::{js_round, parse_float};
use once_cell::sync::Lazy;
use regex::Regex;
use std::collections::HashMap;

struct RawPhrase {
    part: ChartPart,
    notes: Vec<ChartNote>,
}

static NOTE_RE: Lazy<Regex> =
    Lazy::new(|| Regex::new(r"^([:*FRG])\s+(-?\d+)\s+(\d+)\s+(-?\d+)\s(.*)$").unwrap());
static P1_RE: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?i)^P\s*1:?$").unwrap());
static P2_RE: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?i)^P\s*2:?$").unwrap());
static NORM_PH: Lazy<Regex> = Lazy::new(|| Regex::new(r"[^a-z0-9]+").unwrap());

fn norm_phrase(notes: &[ChartNote]) -> String {
    let joined: String = notes.iter().map(|n| n.text.as_str()).collect();
    NORM_PH.replace_all(&joined.to_lowercase(), " ").trim().to_string()
}

/// parseUltToStructured — headers + phrases; `duration_s` resolves the
/// ambiguous-BPM case the same way the TS parser does.
pub fn parse_ult(txt: &str, duration_s: Option<f64>) -> ParsedUlt {
    let mut headers: HashMap<String, String> = HashMap::new();
    let mut raw_phrases: Vec<RawPhrase> = Vec::new();
    let mut cur_part = ChartPart::P1;
    let mut cur: Vec<ChartNote> = Vec::new();
    let mut duet = false;

    macro_rules! flush {
        () => {
            if !cur.is_empty() {
                raw_phrases.push(RawPhrase { part: cur_part, notes: std::mem::take(&mut cur) });
            }
        };
    }

    for raw_line in txt.split('\n') {
        let raw_line = raw_line.strip_suffix('\r').unwrap_or(raw_line);
        let line = raw_line.strip_prefix('\u{FEFF}').unwrap_or(raw_line);
        if let Some(hdr) = line.strip_prefix('#') {
            if let Some(c) = hdr.find(':') {
                if c > 0 {
                    headers.insert(hdr[..c].trim().to_uppercase(), hdr[c + 1..].trim().to_string());
                }
            }
            continue;
        }
        let tr = line.trim();
        if tr.is_empty() {
            continue;
        }
        if P1_RE.is_match(tr) {
            flush!();
            cur_part = ChartPart::P1;
            duet = true;
            continue;
        }
        if P2_RE.is_match(tr) {
            flush!();
            cur_part = ChartPart::P2;
            duet = true;
            continue;
        }
        if tr.starts_with('-') {
            flush!();
            continue;
        }
        if tr == "E" || tr.starts_with("E ") {
            flush!();
            break;
        }
        if let Some(m) = NOTE_RE.captures(line) {
            let note_type = match &m[1] {
                "*" => NoteType::Golden,
                "F" => NoteType::Freestyle,
                _ => NoteType::Normal,
            };
            let duration = m[3].parse::<f64>().unwrap_or(1.0).max(1.0);
            cur.push(ChartNote {
                note_type,
                start: m[2].parse::<f64>().unwrap_or(0.0),
                duration,
                pitch: m[4].parse::<f64>().unwrap_or(0.0),
                text: m[5].to_string(),
                confidence: None,
                id: None,
            });
        }
    }
    flush!();

    // Sort chronologically and merge simultaneous identical P1+P2 phrases
    // into part='both'.
    let mut phrases: Vec<ChartPhrase> = Vec::new();
    if duet {
        raw_phrases.sort_by(|a, b| {
            (a.notes.first().map(|n| n.start).unwrap_or(0.0))
                .partial_cmp(&b.notes.first().map(|n| n.start).unwrap_or(0.0))
                .unwrap_or(std::cmp::Ordering::Equal)
                .then_with(|| {
                    let pa = match a.part { ChartPart::P1 => 1, _ => 2 };
                    let pb = match b.part { ChartPart::P1 => 1, _ => 2 };
                    pa.cmp(&pb)
                })
        });
        for rp in raw_phrases {
            let prev = phrases.last_mut();
            if let Some(p) = prev {
                let merge = p.part != ChartPart::Both
                    && p.part != rp.part
                    && !p.notes.is_empty()
                    && !rp.notes.is_empty()
                    && (p.notes[0].start - rp.notes[0].start).abs() <= 2.0
                    && norm_phrase(&p.notes) == norm_phrase(&rp.notes);
                if merge {
                    p.part = ChartPart::Both;
                    continue;
                }
            }
            phrases.push(ChartPhrase {
                id: format!("p-{}", phrases.len()),
                part: rp.part,
                notes: rp.notes,
            });
        }
    } else {
        for (idx, rp) in raw_phrases.into_iter().enumerate() {
            phrases.push(ChartPhrase { id: format!("p-{}", idx), part: rp.part, notes: rp.notes });
        }
    }

    let raw_bpm = parse_float(&headers.get("BPM").cloned().unwrap_or_else(|| "480".into()).replace(',', "."));
    let gap_ms = parse_float(&headers.get("GAP").cloned().unwrap_or_else(|| "0".into()).replace(',', "."));
    let gap_ms = if gap_ms.is_nan() { 0.0 } else { gap_ms };
    // #BPM <= 240 is ambiguous: x4-encoded or real. With a known audio
    // duration, pick whichever lands the chart's end closest; otherwise the
    // >240 heuristic decides.
    let mut real_bpm = if raw_bpm.is_finite() {
        if raw_bpm > 240.0 { raw_bpm / 4.0 } else { raw_bpm }
    } else {
        120.0
    };
    if let Some(dur_s) = duration_s {
        if dur_s > 10.0 && raw_bpm.is_finite() && raw_bpm > 0.0 && raw_bpm <= 240.0 {
            let mut last_end_beat = 0.0f64;
            for p in &phrases {
                for n in &p.notes {
                    last_end_beat = last_end_beat.max(n.start + n.duration);
                }
            }
            if last_end_beat > 0.0 {
                let end_for = |bpm: f64| gap_ms / 1000.0 + (last_end_beat * 60.0) / (bpm * 16.0);
                let err_real = (end_for(raw_bpm) - dur_s).abs();
                let err_raw = (end_for(raw_bpm / 4.0) - dur_s).abs();
                if err_raw + 0.5 < err_real {
                    real_bpm = raw_bpm / 4.0;
                } else if err_real + 0.5 < err_raw {
                    real_bpm = raw_bpm;
                }
            }
        }
    }

    ParsedUlt {
        bpm: js_round(real_bpm * 100.0) / 100.0,
        gap_ms: js_round(gap_ms),
        duet: duet || headers.contains_key("DUETSINGERP1") || headers.contains_key("DUETSINGERP2"),
        duet_p1: headers.get("DUETSINGERP1").cloned().unwrap_or_else(|| "P1".into()),
        duet_p2: headers.get("DUETSINGERP2").cloned().unwrap_or_else(|| "P2".into()),
        headers,
        phrases,
    }
}

// ---------- serialise ----------

fn emit_part(body: &mut Vec<String>, part_phrases: &[ChartPhrase]) {
    let mut ordered: Vec<&ChartPhrase> =
        part_phrases.iter().filter(|ph| !ph.notes.is_empty()).collect();
    ordered.sort_by(|a, b| {
        (a.notes.first().map(|n| n.start).unwrap_or(0.0))
            .partial_cmp(&b.notes.first().map(|n| n.start).unwrap_or(0.0))
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    for (idx, ph) in ordered.iter().enumerate() {
        let mut sorted: Vec<&ChartNote> = ph.notes.iter().collect();
        sorted.sort_by(|a, b| a.start.partial_cmp(&b.start).unwrap_or(std::cmp::Ordering::Equal));
        for n in &sorted {
            let t = match n.note_type {
                NoteType::Normal => ":",
                NoteType::Golden => "*",
                NoteType::Freestyle => "F",
            };
            body.push(format!(
                "{} {} {} {} {}",
                t,
                js_round(n.start),
                js_round(n.duration).max(1.0),
                js_round(n.pitch),
                n.text
            ));
        }
        if idx < ordered.len() - 1 && !sorted.is_empty() {
            let last = sorted[sorted.len() - 1];
            let break_beat = match ordered[idx + 1].notes.first() {
                Some(next_first) => ((last.start + last.duration + next_first.start) / 2.0)
                    .floor()
                    .max(last.start + last.duration),
                None => last.start + last.duration + 1.0,
            };
            body.push(format!("- {}", break_beat));
        }
    }
}

/// serializePhraseBody — phrase lines + optional P1/P2 markers + 'E'.
/// 'both' phrases emit under both duet parts. Shared by serialize_ult and
/// merge_editable_ult.
pub fn serialize_phrase_body(phrases: &[ChartPhrase], duet: bool) -> Vec<String> {
    let mut body: Vec<String> = Vec::new();
    if duet {
        let p1: Vec<ChartPhrase> = phrases
            .iter()
            .filter(|p| p.part == ChartPart::P1 || p.part == ChartPart::Both)
            .cloned()
            .collect();
        let p2: Vec<ChartPhrase> = phrases
            .iter()
            .filter(|p| p.part == ChartPart::P2 || p.part == ChartPart::Both)
            .cloned()
            .collect();
        if !p1.is_empty() {
            body.push("P1".into());
            emit_part(&mut body, &p1);
        }
        if !p2.is_empty() {
            body.push("P2".into());
            emit_part(&mut body, &p2);
        }
    } else {
        emit_part(&mut body, phrases);
    }
    body.push("E".into());
    body
}

/// serializeStructuredToUlt — `phrases` carries the structured chart; duet
/// 'both' phrases emit under both P1 and P2.
#[allow(clippy::too_many_arguments)]
pub fn serialize_ult(
    artist: &str,
    title: &str,
    album: Option<&str>,
    bpm: f64,
    gap_ms: f64,
    mp3: &str,
    cover: Option<&str>,
    video: Option<&str>,
    year: Option<&str>,
    genre: Option<&str>,
    language: Option<&str>,
    edition: Option<&str>,
    duet: Option<(&str, &str)>,
    creator: Option<&str>,
    comment: Option<&str>,
    tags: Option<&str>,
    phrases: &[ChartPhrase],
) -> String {
    let real_bpm = if bpm.is_nan() || bpm == 0.0 { 120.0 } else { bpm }.clamp(50.0, 300.0);
    let ult_bpm = js_round(real_bpm * 4.0 * 100.0) / 100.0;
    let mut header_lines: Vec<String> = vec![
        format!("#ARTIST:{artist}"),
        format!("#TITLE:{title}"),
    ];
    if let Some(a) = album.filter(|a| !a.is_empty()) {
        header_lines.push(format!("#ALBUM:{a}"));
    }
    header_lines.push(format!("#MP3:{mp3}"));
    if let Some(c) = cover.filter(|c| !c.is_empty()) {
        header_lines.push(format!("#COVER:{c}"));
    }
    if let Some(v) = video.filter(|v| !v.is_empty()) {
        header_lines.push(format!("#VIDEO:{v}"));
    }
    header_lines.push(format!("#BPM:{ult_bpm}"));
    header_lines.push(format!("#GAP:{}", js_round(gap_ms.max(0.0))));
    if let Some(y) = year.filter(|y| !y.is_empty()) {
        header_lines.push(format!("#YEAR:{y}"));
    }
    if let Some(g) = genre.filter(|g| !g.is_empty()) {
        header_lines.push(format!("#GENRE:{g}"));
    }
    if let Some(l) = language.filter(|l| !l.is_empty()) {
        header_lines.push(format!("#LANGUAGE:{l}"));
    }
    if let Some(e) = edition.filter(|e| !e.is_empty()) {
        header_lines.push(format!("#EDITION:{e}"));
    }
    if let Some((p1, p2)) = duet {
        header_lines.push(format!("#DUETSINGERP1:{p1}"));
        header_lines.push(format!("#DUETSINGERP2:{p2}"));
    }
    if let Some(t) = tags.filter(|t| !t.is_empty()) {
        header_lines.push(format!("#TAGS:{t}"));
    }
    header_lines.push(format!("#CREATOR:{}", creator.unwrap_or("UltraQueue Importer")));
    if let Some(c) = comment.filter(|c| !c.is_empty()) {
        header_lines.push(format!("#COMMENT:{c}"));
    }

    let body = serialize_phrase_body(phrases, duet.is_some());
    format!("{}\n{}\n", header_lines.join("\n"), body.join("\n"))
}

/// mergeEditableUlt — rewrite an existing .txt/.ult with updated metadata and
/// phrases while preserving untouched headers (#MP3, #AUDIO, #VIDEOGAP, ...).
/// `meta` keys: artist/title/album/year/genre/language/edition/tags/creator/
/// comment — a present key overrides (empty clears), absent leaves alone.
#[allow(clippy::too_many_arguments)]
pub fn merge_editable_ult(
    original_txt: &str,
    meta: &HashMap<String, Option<String>>,
    bpm: f64,
    gap_ms: f64,
    duet: bool,
    duet_p1: Option<&str>,
    duet_p2: Option<&str>,
    phrases: &[ChartPhrase],
) -> String {
    let mut existing: Vec<(String, String)> = Vec::new();
    let mut seen: std::collections::HashSet<String> = std::collections::HashSet::new();
    for raw in original_txt.split('\n') {
        let raw = raw.strip_suffix('\r').unwrap_or(raw);
        let line = raw.strip_prefix('\u{FEFF}').unwrap_or(raw);
        if let Some(hdr) = line.strip_prefix('#') {
            if let Some(c) = hdr.find(':') {
                if c > 0 {
                    let key = hdr[..c].trim().to_uppercase();
                    if seen.insert(key.clone()) {
                        existing.push((key, hdr[c + 1..].trim().to_string()));
                    }
                }
            }
        }
    }

    let real_bpm = if bpm.is_nan() || bpm == 0.0 { 120.0 } else { bpm }.clamp(50.0, 300.0);
    let ult_bpm = js_round(real_bpm * 4.0 * 100.0) / 100.0;
    // Insertion order matters — JS Map preserves it, so build overrides in
    // the same order (BPM, GAP, DUETSINGERP1/2, then the meta field order).
    let mut overrides: Vec<(String, Option<String>)> = vec![
        ("BPM".into(), Some(ult_bpm.to_string())),
        ("GAP".into(), Some(js_round(gap_ms.max(0.0)).to_string())),
        ("DUETSINGERP1".into(), if duet { Some(duet_p1.unwrap_or("").trim().to_string()).filter(|s| !s.is_empty()).or(Some("P1".into())) } else { None }),
        ("DUETSINGERP2".into(), if duet { Some(duet_p2.unwrap_or("").trim().to_string()).filter(|s| !s.is_empty()).or(Some("P2".into())) } else { None }),
    ];
    for tag in ["ARTIST", "TITLE", "ALBUM", "YEAR", "GENRE", "LANGUAGE", "EDITION", "TAGS", "CREATOR", "COMMENT"] {
        let k = tag.to_lowercase();
        if let Some(v) = meta.get(&k) {
            let v = v.as_deref().unwrap_or("").trim().to_string();
            overrides.push((tag.to_string(), if v.is_empty() { None } else { Some(v) }));
        }
    }

    let mut header_lines: Vec<String> = Vec::new();
    let mut written: std::collections::HashSet<String> = std::collections::HashSet::new();
    for (key, val) in &existing {
        match overrides.iter().find(|(k, _)| k == key) {
            Some((_, next)) => {
                written.insert(key.clone());
                if let Some(v) = next {
                    if !v.is_empty() {
                        header_lines.push(format!("#{key}:{v}"));
                    }
                }
            }
            None => header_lines.push(format!("#{key}:{val}")),
        }
    }
    for (key, val) in &overrides {
        if !written.contains(key) {
            if let Some(v) = val {
                if !v.is_empty() {
                    header_lines.push(format!("#{key}:{v}"));
                }
            }
        }
    }
    let body = serialize_phrase_body(phrases, duet);
    format!("{}\n{}\n", header_lines.join("\n"), body.join("\n"))
}
