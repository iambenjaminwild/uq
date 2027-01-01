//! wasm-bindgen surface — thin serde-wasm-bindgen wrappers over the pure
//! functions. Enabled by `--features wasm`; the Vite side loads this behind
//! the `?core=wasm` flag (Rust 4).
use wasm_bindgen::prelude::*;

fn js<T: serde::Serialize>(v: &T) -> JsValue {
    serde_wasm_bindgen::to_value(v).unwrap_or(JsValue::NULL)
}

#[wasm_bindgen(js_name = parseUlt)]
pub fn parse_ult_js(txt: &str, duration_s: Option<f64>) -> JsValue {
    js(&crate::ultrastar::parse_ult(txt, duration_s))
}

#[wasm_bindgen(js_name = normText)]
pub fn norm_text_js(s: &str) -> String {
    crate::matching::norm_text(s)
}

#[wasm_bindgen(js_name = normGuess)]
pub fn norm_guess_js(s: &str) -> String {
    crate::matching::norm_guess(s)
}

#[wasm_bindgen(js_name = matchTitle)]
pub fn match_title_js(guess: &str, title: &str) -> bool {
    crate::matching::match_title(guess, title)
}

#[wasm_bindgen(js_name = matchArtist)]
pub fn match_artist_js(guess: &str, artist: &str) -> bool {
    crate::matching::match_artist(guess, artist)
}

#[wasm_bindgen(js_name = scoreAnswer)]
pub fn score_answer_js(song_guess: &str, artist_guess: &str, title: &str, artist: &str) -> JsValue {
    js(&crate::scoring::score_answer(song_guess, artist_guess, title, artist))
}

#[wasm_bindgen(js_name = buzzerPoints)]
pub fn buzzer_points_js(elapsed_ms: f64, clip_ms: f64, max: f64, floor: f64) -> i64 {
    crate::scoring::buzzer_points(elapsed_ms, clip_ms, max, floor)
}

#[wasm_bindgen(js_name = chartPoints)]
pub fn chart_points_js(elapsed_ms: f64) -> i64 {
    crate::scoring::chart_points(elapsed_ms)
}

#[wasm_bindgen(js_name = singPoints)]
pub fn sing_points_js(accuracy_pct: f64, max: f64) -> i64 {
    crate::scoring::sing_points(accuracy_pct, max)
}

#[wasm_bindgen(js_name = evalCollection)]
pub fn eval_collection_js(col: JsValue, ctx: JsValue) -> Result<JsValue, JsValue> {
    let col: crate::types::Collection =
        serde_wasm_bindgen::from_value(col).map_err(|e| JsValue::from_str(&e.to_string()))?;
    let ctx: crate::types::CollectionCtx =
        serde_wasm_bindgen::from_value(ctx).map_err(|e| JsValue::from_str(&e.to_string()))?;
    Ok(js(&crate::collections::eval_collection(&col, &ctx)))
}

#[wasm_bindgen(js_name = matchRule)]
pub fn match_rule_js(song: JsValue, ctx: JsValue, rule: JsValue) -> Result<bool, JsValue> {
    let s: crate::types::CollectionSong =
        serde_wasm_bindgen::from_value(song).map_err(|e| JsValue::from_str(&e.to_string()))?;
    let ctx: crate::types::CollectionCtx =
        serde_wasm_bindgen::from_value(ctx).map_err(|e| JsValue::from_str(&e.to_string()))?;
    let r: crate::types::CollectionRule =
        serde_wasm_bindgen::from_value(rule).map_err(|e| JsValue::from_str(&e.to_string()))?;
    Ok(crate::collections::match_rule(&s, &ctx, &r))
}

thread_local! {
    static LIB_INDEX: std::cell::RefCell<Option<crate::collections::LibraryIndex>> =
        const { std::cell::RefCell::new(None) };
}

#[wasm_bindgen(js_name = loadLibraryIndex)]
pub fn load_library_index_js(ctx: JsValue) -> Result<usize, JsValue> {
    let ctx: crate::types::CollectionCtx =
        serde_wasm_bindgen::from_value(ctx).map_err(|e| JsValue::from_str(&e.to_string()))?;
    let idx = crate::collections::LibraryIndex::new(ctx);
    let count = idx.len();
    LIB_INDEX.with(|cell| {
        *cell.borrow_mut() = Some(idx);
    });
    Ok(count)
}

#[wasm_bindgen(js_name = evalIndexed)]
pub fn eval_indexed_js(col: JsValue) -> Result<JsValue, JsValue> {
    let col: crate::types::Collection =
        serde_wasm_bindgen::from_value(col).map_err(|e| JsValue::from_str(&e.to_string()))?;
    LIB_INDEX.with(|cell| {
        let guard = cell.borrow();
        let idx = guard
            .as_ref()
            .ok_or_else(|| JsValue::from_str("LibraryIndex not loaded"))?;
        Ok(js(&idx.eval(&col)))
    })
}

#[wasm_bindgen(js_name = upsertLibrarySong)]
pub fn upsert_library_song_js(
    song: JsValue,
    plays: f64,
    last_sung_at: f64,
    best_score: f64,
    now: Option<f64>,
) -> Result<usize, JsValue> {
    let s: crate::types::CollectionSong =
        serde_wasm_bindgen::from_value(song).map_err(|e| JsValue::from_str(&e.to_string()))?;
    LIB_INDEX.with(|cell| {
        let mut guard = cell.borrow_mut();
        let idx = guard
            .as_mut()
            .ok_or_else(|| JsValue::from_str("LibraryIndex not loaded"))?;
        let ts = now.unwrap_or_else(|| idx.current_now());
        Ok(idx.upsert_song(&s, plays, last_sung_at, best_score, ts))
    })
}

#[wasm_bindgen(js_name = removeLibrarySong)]
pub fn remove_library_song_js(id: &str) -> Result<bool, JsValue> {
    LIB_INDEX.with(|cell| {
        let mut guard = cell.borrow_mut();
        let idx = guard
            .as_mut()
            .ok_or_else(|| JsValue::from_str("LibraryIndex not loaded"))?;
        Ok(idx.remove_song(id))
    })
}

#[wasm_bindgen(js_name = clearLibraryIndex)]
pub fn clear_library_index_js() {
    LIB_INDEX.with(|cell| {
        *cell.borrow_mut() = None;
    });
}
