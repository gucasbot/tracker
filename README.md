# Tracker

The Polyend Tracker Community Edition firmware, running as an instrument in a browser tab.

Live: https://gucasbot.github.io/tracker/

![The Tracker instrument in a browser, with the demo pattern on screen](screenshot.png)

Click the screen, or press Space or Enter, to power on. The firmware boots straight to Pattern 1 and a short demo pattern starts on its own; Space stops it. Arrow keys move through the pattern. Scroll or drag the jog to turn the encoder.

## Controls

| What you want | How |
| --- | --- |
| Power on | Click the screen, or Space / Enter |
| Screen keys 1–8 | Number keys 1–8, the eight keys under the screen, or the labels along the bottom of the screen |
| Pattern cursor, tracks, menus | Arrow keys |
| Jog wheel | Scroll anywhere on the instrument (trackpad-friendly: 16 px per detent), drag the knob, Alt+Up/Down, or `[` and `]` |
| Play / record | Space / Enter |
| Delete, insert, copy | Backspace, Insert, Ctrl+C |
| Params, performance, file, config, master | F1–F5 |
| Sample load, play, edit, record | F6–F9 |
| Song, note, instrument | F10–F12 |
| Pattern, FX, FX2 | `` ` ``, Ctrl+=, Ctrl+- |
| Pads | Mouse, or the three letter rows from Q, A, and Z |
| Keyboard map | Hold `?` to peek, or click KEYS ? to pin the labels |
| Add a sample | Drop a WAV onto the instrument |

On the sample editor, screen key 6 applies Crop, Reverse, Fade In, and Fade Out. For every other effect, key 6 opens the settings and key 8, labeled Apply, writes the effect.

Clicking a panel key never takes keyboard focus, so Space is always Play/Stop and Enter is always Rec, whatever you clicked last.

## Verify

`node verify.mjs` serves this folder with cross-origin isolation headers, drives headless Chrome over the DevTools protocol (no npm dependencies), and exits 0 only if every check passes. `node verify.mjs --url https://gucasbot.github.io/tracker/` checks the live site. It covers 17 checks: cold boot landing and staying on Pattern 1 with no help, layout and screen-key alignment at 1280×800 and 1920×1080, the phone fallback at 390×844, Space after clicking panel keys, the ten screen keys of the feature map, screen keys and on-LCD tap targets, pads, jog drag, trackpad wheel deltas of 1, 2 and 4 px, the keyboard map, and real-speed audio.

Last local run in headless Chrome 157: 17/17, about 345 audio callbacks per second, 0 new underruns over 3 s of playback, about 0.01 ms average and 1 ms peak per 2.90 ms callback.

## How it works

The sequencer and sampler are the original Tracker firmware, compiled with Emscripten. Nothing here reimplements the engine.

Audio runs in an AudioWorklet. Each callback is one 128-frame block, the same size the hardware interrupt used, at 44100 Hz. The page has to be cross-origin isolated so the audio thread can share memory with the firmware. On GitHub Pages a small service worker adds those headers and reloads the tab once.

The screen is not a bitmap the firmware draws into. The firmware builds FT812 display lists, and a software rasterizer paints those lists into an 800×480 canvas. The panel around that canvas is ordinary HTML.

The SD card is a RAM disk. It is saved in the browser between visits. The first visit writes four short CC0 samples and a pattern.

## Credits and license

The firmware is by Polyend, copyright 2020–2026 Polyend Sp. z o.o. and the Tracker Community Edition contributors. The source is MIT, with a limit on selling a hardware clone of the Tracker or selling the whole application as a paid port. Making music with it is fine. This site is an unofficial browser build of that firmware. The factory synthesizer plugins are not included. The demo samples are CC0.

More detail is on the [credits page](about.html).
