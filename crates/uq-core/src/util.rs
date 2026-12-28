// JavaScript-semantics helpers — the TS implementation leans on Math.round and
// parseFloat; these reproduce them exactly so Rust and TS stay conformant.

/// JS Math.round — rounds half towards +∞, unlike f64::round (half away from
/// zero): Math.round(-2.5) === -2.
pub fn js_round(x: f64) -> f64 {
    (x + 0.5).floor()
}

/// JS parseFloat — parses the longest valid numeric prefix; NaN when there is
/// no valid prefix at all.
pub fn parse_float(s: &str) -> f64 {
    static RE: once_cell::sync::Lazy<regex::Regex> = once_cell::sync::Lazy::new(|| {
        regex::Regex::new(r"^[\s]*[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?").unwrap()
    });
    match RE.find(s) {
        Some(m) => m.as_str().trim().parse::<f64>().unwrap_or(f64::NAN),
        None => f64::NAN,
    }
}
