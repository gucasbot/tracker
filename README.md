# Tracker

The Polyend Tracker Community Edition firmware, running as an instrument in a browser tab.

Live: https://gucasbot.github.io/tracker/

![The Tracker instrument in a browser, with the demo pattern on screen](screenshot.png)

Click the screen to power on. A short demo pattern starts on its own. From there you can change steps, open the sample editor, and scroll any list with the trackpad.

## Controls

| What you want | How |
| --- | --- |
| Power on | Click the screen |
| Screen keys 1–8 | Number keys 1–8, or the labels along the bottom of the screen |
| Move a list or the pattern cursor | Scroll, drag the jog, or the arrow keys |
| Device arrows | Alt and the arrow keys |
| Play / record | Space / Enter |
| Delete, insert, copy | Backspace, Insert, Ctrl+C |
| Params, performance, file, config, master | F1–F5 |
| Sample load, play, edit, record | F6–F9 |
| Song, note, instrument | F10–F12 |
| Pattern, FX, FX2 | `` ` ``, Ctrl+=, Ctrl+- |
| Pads | Mouse, or the three letter rows from Q, A, and Z |
| Keyboard map | Hold `?`, or the Keys button on the panel |
| Add a sample | Drop a WAV onto the instrument |

On the sample editor, screen key 6 applies Crop, Reverse, Fade In, and Fade Out. For every other effect, key 6 opens the settings and key 8, labeled Apply, writes the effect.

## How it works

The sequencer and sampler are the original Tracker firmware, compiled with Emscripten. Nothing here reimplements the engine.

Audio runs in an AudioWorklet. Each callback is one 128-frame block, the same size the hardware interrupt used, at 44100 Hz. The page has to be cross-origin isolated so the audio thread can share memory with the firmware. On GitHub Pages a small service worker adds those headers and reloads the tab once.

The screen is not a bitmap the firmware draws into. The firmware builds FT812 display lists, and a software rasterizer paints those lists into an 800×480 canvas. The panel around that canvas is ordinary HTML.

The SD card is a RAM disk. It is saved in the browser between visits. The first visit writes four short CC0 samples and a pattern.

## Credits and license

The firmware is by Polyend, copyright 2020–2026 Polyend Sp. z o.o. and the Tracker Community Edition contributors. The source is MIT, with a limit on selling a hardware clone of the Tracker or selling the whole application as a paid port. Making music with it is fine. This site is an unofficial browser build of that firmware. The factory synthesizer plugins are not included. The demo samples are CC0.

More detail is on the [credits page](about.html).
