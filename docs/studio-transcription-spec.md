# UQ Studio — Optional Local Transcription & Forced Alignment (Spec)

**Status:** Draft specification (PR 5 of the Studio "New project" setup flow)
**Default:** Off (`labs.localTranscription = false`, per-project opt-in required)

## 1. Goals & Non-Goals

### Goals
- Offer optional **local** speech-to-text (STT) to draft lyrics from audio when no LRCLIB match exists.
- Offer optional **local forced alignment** to align known lyrics (from LRCLIB or user input) against the vocal/mix audio to generate word/phrase timestamps.
- Guarantee **no audio leaves the machine by default**.
- Run asynchronously as a background job so the Studio editor stays usable throughout.
- Never overwrite existing chart lyrics or timing without explicit user acceptance (preview + Accept / Undo).

### Non-Goals
- No cloud audio upload enabled by default.
- No mandatory large model download on install or server startup.
- No automatic replacement of hand-edited phrases or pitches.

## 2. Privacy & Disclosure Contract

1. **Local-only default:** Audio decoding, transcription, and forced alignment execute on the host machine (e.g., via local `whisper.cpp` CLI or local aligner binary). Zero audio bytes leave the machine.
2. **Explicit opt-in at two levels:**
   - Global Labs switch: `Settings → Labs → Local transcription & alignment` (off by default).
   - Per-project opt-in checkbox inside the New Project wizard or Studio Tools menu (unchecked by default for every project).
3. **Plain-language disclosure:** Every UI entry point displays:
   > "Runs locally on this computer using your installed speech model. No audio leaves your machine."
4. **Future cloud option (out of scope for v1):** If a user ever connects a third-party cloud STT provider in the future, it must remain a separate opt-in toggle with an explicit warning naming the destination host and data sent.

## 3. Architecture

### 3.1 Host Binary Detection
- Probe `PATH` and configurable env vars (`UQ_WHISPER_BIN`, `UQ_WHISPER_MODEL`) at runtime.
- Expose availability via `GET /api/studio/transcription/status`:
  ```json
  {
    "labsEnabled": false,
    "engine": "whisper.cpp",
    "available": false,
    "modelPresent": false,
    "modelName": "ggml-base.en.bin",
    "reason": "whisper-cli not found on PATH"
  }
  ```

### 3.2 Audio Input
- Prefer isolated vocal stem (`stems.vocals`) when Demucs stems already exist for the song.
- Otherwise convert the project/song audio (or extracted video audio) to 16 kHz mono WAV in the temporary intake staging directory via `ffmpeg`.

### 3.3 Job Lifecycle & API
Reuse the existing Studio background job model and RBAC middleware (`createStudioAuthMiddleware`, editor role required on `POST`):

- `POST /api/studio/projects/:id/transcribe` (returns `202 { ok: true, job }`)
  - Body: `{ mode: 'stt' | 'align', optInLocal: true, language?: string, referenceLyrics?: string }`
  - Rejects with `403` if `labs.localTranscription` is off or if `optInLocal !== true`.
  - Rejects with `503` if the local binary or model is unavailable.
- `GET /api/studio/transcription/jobs/:jobId` → `{ job }`
  - Status states: `queued → preparing → transcribing | aligning → done | cancelled | error`
  - Emits progress over Socket.IO (`studio:job`).
- `POST /api/studio/jobs/cancel` → kills the child process cleanly.

### 3.4 Output Format (Suggestion Payload)
Returned results are **suggestions**, never direct writes to `.uqs.json` or `.txt`:
```json
{
  "mode": "stt",
  "engine": "whisper.cpp",
  "model": "ggml-base.en.bin",
  "language": "en",
  "cached": false,
  "segments": [
    { "startS": 12.4, "endS": 16.1, "text": "Line text here", "confidence": 0.87 }
  ],
  "leavesMachine": "Nothing left your machine. Audio was processed locally."
}
```
Results are cached atomically (`writeJsonAtomic`) keyed by `sha256(audioHash + mode + model + lyricsHash)`.

## 4. Model Management
- Models live under `<UQ_DATA_DIR>/models/whisper/` (excluded from backups by default).
- Suggested defaults:
  - `ggml-tiny` (~75 MB): fastest draft timing on low-power hosts.
  - `ggml-base` (~145 MB): balanced accuracy/speed default.
  - `ggml-small` (~465 MB): optional higher-accuracy multilingual model.
- Download is strictly user-initiated from Settings → Labs, with checksum verification and a delete button to reclaim disk space.

## 5. UX Flow
1. If `labs.localTranscription` is off: the Studio wizard shows a greyed option with an **Enable in Labs** link (matching PR 3's AI toggle pattern).
2. If enabled in Labs but binary/model is missing: show setup instructions and status indicator.
3. When ready and user opts in for the project:
   - Queue background job and show progress banner with **Cancel** and **Continue in editor while running**.
   - On completion, display timestamped segment preview with **Accept into chart** (with one-click **Undo**) or **Discard**.

## 6. Testing Plan
- Unit tests with mocked runner covering:
  - `403` when Labs flag is off or `optInLocal` is missing.
  - `403` for read-only viewer Studio token.
  - `503` when local binary/model is missing.
  - Segment parsing from `whisper.cpp` JSON output.
  - Content-hash cache hit on repeat runs.
  - Clean cancellation killing the child process.

## 7. Phased Rollout
1. **Phase 1 (this PR):** Spec doc & contract review.
2. **Phase 2:** Add `labs.localTranscription` flag (default `false`) and `GET /api/studio/transcription/status`.
3. **Phase 3:** `whisper.cpp` runner + background job + unit tests with mocked runner.
4. **Phase 4:** Forced alignment mode for existing plain lyrics.
5. **Phase 5:** Wizard / Tools UI integration with preview, Accept, and Undo.
