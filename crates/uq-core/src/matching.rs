// Answer/title/artist normalisation + matching — faithful port of
// server/collections.ts (normText, normArtist, normTitle, songKey, looseEq),
// server/hitlist.ts (normGuess, matchTitle, matchArtist) and
// server/stage/util.ts (normArtist, artistGuessMatches).
use once_cell::sync::Lazy;
use regex::Regex;
use unicode_normalization::UnicodeNormalization;

// ---------- shared normalisation ----------

/// collections.normText — NFD, strip combining marks, lowercase, collapse
/// whitespace, trim.
pub fn norm_text(s: &str) -> String {
    let stripped: String = s
        .nfd()
        .filter(|c| !('\u{0300}'..='\u{036f}').contains(c))
        .collect();
    static WS: Lazy<Regex> = Lazy::new(|| Regex::new(r"\s+").unwrap());
    WS.replace_all(&stripped.to_lowercase(), " ").trim().to_string()
}

static FEAT_SPLIT: Lazy<Regex> =
    Lazy::new(|| Regex::new(r"(?i)\s+(?:feat\.?|featuring|ft\.?|with|duet with)\s+").unwrap());
static BRACKET_TAIL: Lazy<Regex> =
    Lazy::new(|| Regex::new(r"\s*[\[({][^\])}]*[\])}]\s*$").unwrap());
static DUET_TAG: Lazy<Regex> =
    Lazy::new(|| Regex::new(r"(?i)\s*[\[(-]\s*duet\s*[\])-]?\s*$").unwrap());
static AMP: Lazy<Regex> = Lazy::new(|| Regex::new(r"\s*&\s*").unwrap());
static THE: Lazy<Regex> = Lazy::new(|| Regex::new(r"^the\s+").unwrap());

/// collections.normArtist — loose artist key: case/accents/feat-credits/
/// brackets/'The' folded away.
pub fn norm_artist(s: &str) -> String {
    let n = norm_text(s);
    let a = FEAT_SPLIT.split(&n).next().unwrap_or(n.as_str());
    let a = AMP.replace_all(a, " and ");
    THE.replace(&a, "").to_string()
}

/// collections.normTitle — drops "(live)", "[duet]", "feat …" tails.
pub fn norm_title(s: &str) -> String {
    let mut t = DUET_TAG.replace(&norm_text(s), "").to_string();
    t = FEAT_SPLIT.split(&t).next().unwrap_or(t.as_str()).to_string();
    loop {
        let next = BRACKET_TAIL.replace(&t, "").trim().to_string();
        if next == t { return t; }
        t = next;
    }
}

/// "Artist : Title" match key for pack entries + cross-version dedupe.
pub fn song_key(artist: &str, title: &str) -> String {
    format!("{}::{}", norm_artist(artist), norm_title(title))
}

/// collections.looseEq — ignores case, accents, punctuation, leading "the".
pub fn loose_eq(guess: &str, answer: &str) -> bool {
    static STRIP: Lazy<Regex> = Lazy::new(|| Regex::new(r"[^a-z0-9 ]").unwrap());
    let key = |s: &str| THE.replace(&STRIP.replace_all(&norm_text(s), ""), "").to_string();
    key(guess) == key(answer)
}

// ---------- Hit List guessing ----------

static BRACKET_GROUPS: Lazy<Regex> =
    Lazy::new(|| Regex::new(r"\s*[\(\[][^\)\]]*[\)\]]").unwrap());
static FEAT_TAIL: Lazy<Regex> =
    Lazy::new(|| Regex::new(r"\s+(?:feat\.?|ft\.?|featuring)\s+.+$").unwrap());
static NON_WORD: Lazy<Regex> = Lazy::new(|| Regex::new(r"[^a-z0-9 ]").unwrap());
static WS: Lazy<Regex> = Lazy::new(|| Regex::new(r"\s+").unwrap());

/// hitlist.normGuess — case, accents, punctuation, leading "the", feat.
/// credits and bracketed suffixes all collapse away.
pub fn norm_guess(s: &str) -> String {
    let s = norm_text(s);
    let s = BRACKET_GROUPS.replace_all(&s, " ");
    let s = FEAT_TAIL.replace(&s, " ");
    let s = NON_WORD.replace_all(&s, "");
    let s = THE.replace(&s, "");
    WS.replace_all(&s, " ").trim().to_string()
}

static QUALIFIER_TAIL: Lazy<Regex> = Lazy::new(|| {
    Regex::new(r"(?i)^(?:remaster(?:ed)?|remix|version|edit|live|deluxe|mono|stereo|acoustic|instrumental|karaoke|single|radio|extended|vip|mix|mixdown|dub|\d{2,4})[\w\s()\-]*$").unwrap()
});

/// hitlist.matchTitle — full title, a distinctive leading phrase, or the
/// title plus a qualifier suffix ("…- Remastered").
pub fn match_title(guess: &str, title: &str) -> bool {
    let g = norm_guess(guess);
    let want = norm_guess(title);
    if g.is_empty() || want.is_empty() {
        return false;
    }
    if g == want {
        return true;
    }
    // ≥40% leading-substring ("bohemian rhaps") — not a single generic word.
    // JS .length counts UTF-16 units — match that, not code points.
    let g_len = g.encode_utf16().count();
    let want_len = want.encode_utf16().count();
    if want.starts_with(&g) && g_len >= std::cmp::max(5, (want_len as f64 * 0.4).floor() as usize) {
        return true;
    }
    if g.starts_with(&want) && want_len >= 4 {
        let tail = g[want.len()..].trim();
        if QUALIFIER_TAIL.is_match(tail) {
            return true;
        }
    }
    loose_eq(guess, title)
}

// ---------- artist matching (stage/util.ts) ----------

static NON_LMN: Lazy<Regex> = Lazy::new(|| Regex::new(r"[^\p{L}\p{M}\p{N}]").unwrap());
static PRIMARY_SPLIT: Lazy<Regex> = Lazy::new(|| {
    Regex::new(r"(?i)\s*[\(\[]\s*(?:feat\.?|ft\.?|featuring)\s+|\s+(?:feat\.?|ft\.?|featuring|vs\.?|x|with)\s+").unwrap()
});
static ALIAS_RE: Lazy<Regex> =
    Lazy::new(|| Regex::new(r"^(.+?)\s*[\(\[]([^()\[\]]+)[\)\]]$").unwrap());
static NON_LATIN_LETTER: Lazy<Regex> =
    Lazy::new(|| Regex::new(r"[^\p{Latin}\P{L}]").unwrap());

/// stage/util.normArtist — folds accents/case/'The'/'&' and removes all
/// non-letter/mark/number characters (spaces included).
pub fn norm_artist_strict(s: &str) -> String {
    let stripped: String = s
        .nfd()
        .filter(|c| !('\u{0300}'..='\u{036f}').contains(c))
        .collect();
    let s = stripped.to_lowercase().replace('&', "and");
    let s = THE.replace(&s, "");
    NON_LMN.replace_all(&s, "").to_string()
}

/// stage/util.artistGuessMatches — a typed artist matches the full credit or
/// the primary artist ("Elvis Presley" for "Elvis Presley vs JXL").
pub fn artist_guess_matches(guess: &str, answer: &str) -> bool {
    let g = norm_artist_strict(guess);
    if g.is_empty() {
        return false;
    }
    let primary = PRIMARY_SPLIT.split(answer).next().unwrap_or(answer).trim().to_string();
    let mut named = vec![answer.to_string(), primary.clone()];
    // "BTS (방탄소년단)": the name before a trailing bracket counts, and so does
    // the bracketed alias when it's in another script (not a qualifier)
    if let Some(caps) = ALIAS_RE.captures(&primary) {
        named.push(caps[1].to_string());
        if NON_LATIN_LETTER.is_match(&caps[2]) {
            named.push(caps[2].to_string());
        }
    }
    named.iter().any(|n| norm_artist_strict(n) == g)
}

/// hitlist.matchArtist.
pub fn match_artist(guess: &str, artist: &str) -> bool {
    artist_guess_matches(guess, artist) || norm_guess(guess) == norm_guess(artist)
}
