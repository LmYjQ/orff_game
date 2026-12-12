# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project

奥尔夫节奏谱 (Orff rhythm score) — a single-page, client-side web app for classroom rhythm practice. It renders a multi-part drum/percussion score on a canvas synchronized to a **local audio recording** chosen by the teacher, with BPM/offset calibration and a "classroom projection" mode.

No dependencies, no build step, no tests, not a git repository. `dist/` is the source of truth, not a build artifact — edit files there directly.

## Running

Serve the folder (do not open via `file://` — the default recording is fetched over HTTP and its waveform uses Web Audio decoding):

```
python3 -m http.server 8000 --directory dist
```

Then open http://localhost:8000. Verification is manual in the browser: the default recording loads on open, press play, and confirm the canvas playhead tracks the audio.

## File layout

- `dist/index.html` — all markup; every element referenced by JS has an `id`, collected into the `ui` object at load.
- `dist/score.js` — OrffScript parser/compiler and timing math. Defines plain globals (`example`, `compile`, `updateField`, `tickAt`, `secondsAt`); **no modules**.
- `dist/app.js` — UI wiring, canvas rendering, audio playback, calibration. Depends on globals from `score.js`, so script order in `index.html` matters (`score.js` then `app.js`, both `defer`).
- `dist/style.css` — all styling, including the `body.project` projection mode.
- `dist/media/william-tell.ogg` — default classroom recording (中国交响乐团 - 威廉退尔序曲), referenced by `defaultMedia` in `app.js`.
- `docs/乐谱编辑约定.md` — Chinese author-facing reference for the OrffScript format (fields, sections, limits, errors).

## Architecture

**OrffScript text format** (see `example` in `score.js`) is the source of truth for the score. Sections: header fields (`标题`, `拍号`, `速度`, `伴奏`, `起始时间`), `[乐器]` instrument definitions (`id = label`), `[小节 name (继承 parent)]` per-bar patterns (a bar's beat count is the beat-group count of its rows, which must agree across rows; header `拍号` is reference only and does not constrain bars), `[乐段]` sections composed with `*N` repetition, `()` grouping, and `小节名/N` partial measures (keep the first 1/N of that bar; only inside `[乐段]`), `[曲式]` the overall form, and an optional `[速度]` block (`name = bpm`) overriding the default tempo per 乐段 or 小节 template (precedence: bar > section > header `速度`). `compile()` parses, resolves bar inheritance (with cycle/depth checks), expands sections/form recursively (capped at `MAX_ITEMS` = 4000), resolves per-occurrence tempo/length, and returns `{ parts, measures, measureTicks, measureStarts, segments, tempos, timing, beats, bpm, offset, endTick, ... }`; each segment also carries `barNames`, `barTicks`, `startMeasure`. Errors carry line numbers.

**Timing model**: 12 ticks per beat; a tick is `5 / bpm` seconds. Tempo changes only at occurrence boundaries, so `compile()` calls `rebuildTempo()` → `buildTiming()` to produce `score.timing = { breakpoints: [{ startTick, startSeconds, bpm }], endTick, endSeconds }` plus `score.measureStarts`; each occurrence's length is `measureTicks[i]` (a full bar is `bar.beats * 12`, where `bar.beats` is that bar's row beat count; a partial `小节名/N` is `bar.beats * 12 / N`). `起始时间` is still the only global offset, and each segment starts at the cumulative end of the previous one. `tickAt(seconds, timing)` and `secondsAt(tick, timing)` interpolate over the breakpoint map (binary search) and are the single conversion path — never reintroduce a linear `(value, bpm, offset)` overload. Do not derive a measure index from `floor(tick / (beats * 12))`; use `measureIndexAt(score, tick)` because measures can be partial. After any calibration that changes tempo or offset, call `rebuildTempo(score)` and bump `timingEpoch`.

**Text/state round-trip**: calibration controls mutate the in-memory `score` *and* rewrite the textarea, so the visible OrffScript text stays authoritative. BPM input and tap tempo apply to the entry effective at the playhead (`小节 > 乐段 > 全局`), resolved by `tempoTargetAt()`, and are written with `updateTempo()` (which creates/updates a `[速度]` line, preserving indentation, `#` comments and CRLF); before the first beat they fall back to the header `速度` via `updateField()`. Offset and media name still use `updateField()`. Calibration applies live without pausing playback. "应用乐谱" (`compile` button) re-parses the textarea. When adding a calibration action, follow this same pattern rather than mutating `score` alone.

**Rendering**: `draw(tick)` paints a horizontally scrolling timeline into `#tracks`; it is DPR-aware, clipped per row, and only draws visible occurrences using `measureStarts`/`measureTicks`. A partial measure draws only its kept beats, and notes at or beyond the cut are skipped; measure numbering still increments per occurrence. `refresh()` is the central update — position text, transport state, segment buttons, media status — and is called from audio events, calibration, and resize. `follow()` is the `requestAnimationFrame` loop active only while playing.

**Waveform view** (`#wave`): when a recording loads (picked file or fetched default URL), `loadWave()` decodes it with Web Audio `decodeAudioData` and reduces it to min/max peaks at 500 bins/sec (`computePeaks`). The static layer — waveform plus the grid computed from `score.timing` — is cached in an offscreen canvas keyed by `waveSignatureCache` (the key includes `timingEpoch`, bumped on score load and every tempo/offset change). Beat lines are drawn every 12 ticks and bar lines at `measureStarts` (so a partial measure shifts the following downbeat); because spacing varies by segment, density is evaluated per beat/measure (bars at ≥10 px spacing, beats at ≥6 px), so a full-song view stays legible. Playhead and offset markers are overlaid each frame. Click seeks, wheel/buttons zoom, drag pans, double-click sets the first beat (offset); while playing, the view auto-recenters on the playhead when zoomed. If decoding fails, playback still works but the waveform is replaced by a status message.

**Tap tempo**: `taps` holds `performance.now()` timestamps; the average of all intervals gives BPM (`tapBpm`), and a gap over 3.5 s starts a new session. Applying goes through `calibrate('速度', ...)`, which targets the active segment/bar and names it in the status text.

**Audio**: a hidden `<audio>` element plays. `useMedia(name, url)` is the single entry for both paths — the built-in `defaultMedia` (`dist/media/william-tell.ogg`, loaded at startup right after `loadScore(example)`) and a teacher-picked file (object URL). `useMedia` rewrites the score's `伴奏` field with the display name. Playback is not clamped at `endTick`: when the score ends first, audio keeps playing to the end of the recording (the score canvas freezes at its end). The score text itself never embeds audio.
