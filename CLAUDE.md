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

**OrffScript text format** (see `example` in `score.js`) is the source of truth for the score. Sections: header fields (`标题`, `拍号`, `速度`, `伴奏`, `起始时间`), `[乐器]` instrument definitions (`id = label`), `[小节 name (继承 parent)]` per-bar patterns, `[乐段]` sections composed with `*N` repetition and `()` grouping, and `[曲式]` the overall form. `compile()` parses, resolves bar inheritance (with cycle/depth checks), expands sections/form recursively (capped at `MAX_ITEMS` = 4000), and returns `{ parts, measures, segments, beats, bpm, offset, endTick, ... }`. Errors carry line numbers.

**Timing model**: 12 ticks per beat; a tick is `5 / bpm` seconds. Therefore `tickAt(seconds,bpm,offset) = (seconds-offset)*bpm/5` and `secondsAt` is its inverse. All bar/segment boundaries are in ticks (`beats * 12` per bar). Keep these two functions as the single conversion path.

**Text/state round-trip**: calibration controls mutate the in-memory `score` (`bpm`, `offset`, `audioName`) *and* rewrite the corresponding header line in the textarea via `updateField()`, so the visible OrffScript text stays authoritative. Calibration applies live without pausing playback. "应用乐谱" (`compile` button) re-parses the textarea. When adding a calibration action, follow this same pattern rather than mutating `score` alone.

**Rendering**: `draw(tick)` paints a horizontally scrolling timeline into `#tracks`; it is DPR-aware, clipped per row, and only draws visible measures. `refresh()` is the central update — position text, transport state, segment buttons, media status — and is called from audio events, calibration, and resize. `follow()` is the `requestAnimationFrame` loop active only while playing.

**Waveform view** (`#wave`): when a recording loads (picked file or fetched default URL), `loadWave()` decodes it with Web Audio `decodeAudioData` and reduces it to min/max peaks at 500 bins/sec (`computePeaks`). The static layer — waveform plus the beat/bar grid computed from the current `bpm`/`offset` — is cached in an offscreen canvas keyed by `waveSignatureCache`; grid density adapts to zoom (bars at ≥10 px spacing, beats at ≥6 px), so a full-song view stays legible; playhead and offset markers are overlaid each frame. Click seeks, wheel/buttons zoom, drag pans, double-click sets the first beat (offset); while playing, the view auto-recenters on the playhead when zoomed. If decoding fails, playback still works but the waveform is replaced by a status message.

**Tap tempo**: `taps` holds `performance.now()` timestamps; the average of all intervals gives BPM (`tapBpm`), and a gap over 3.5 s starts a new session. Applying goes through `calibrate('速度', ...)`.

**Audio**: a hidden `<audio>` element plays. `useMedia(name, url)` is the single entry for both paths — the built-in `defaultMedia` (`dist/media/william-tell.ogg`, loaded at startup right after `loadScore(example)`) and a teacher-picked file (object URL). `useMedia` rewrites the score's `伴奏` field with the display name. Playback is clamped at `endTick` (score end). The score text itself never embeds audio.
