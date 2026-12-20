# f50-ble

A phone-first web app that drives a Sole F50 treadmill over Bluetooth: pick a program, and the app sets speed and incline segment by segment. No build step, no server, no subscription.

**Open it:** https://alexalspach.github.io/f50-ble/

- **iPhone:** open the link in the [Bluefy](https://apps.apple.com/app/bluefy-web-ble-browser/id1492822055) browser (Safari and Chrome on iOS have no Web Bluetooth).
- **Mac / PC / Android:** Chrome or Edge.
- **No treadmill handy:** add `?demo` for a simulated treadmill (`?demo&x=30` runs the clock 30× faster).

Close the SOLE+ app first — the treadmill accepts one Bluetooth connection at a time.

## What it does

- Runs the F50's own P1–P12 profiles (speed as % of your max speed, incline by console level) over a total time you choose, plus custom workouts written as `minutes mph incline%` lines.
- Live speed, incline, time, distance; countdown to the next change; pause/resume; workout summary and history (stored in the browser).
- **Diagnostics** tab: what the treadmill reports it supports, manual control-point commands, raw read/write, and a copyable log.

## Safety

- STOP is always on screen and jumps the command queue.
- A safety cap (default 4 mph) limits every speed command the app can send, including raw writes.
- Keep the safety key clipped on. The console's own STOP always works.
- If Bluetooth drops, the treadmill keeps its last speed — the app shows a loud alert and pauses the program.

## How it talks to the treadmill

Standard Bluetooth Fitness Machine Service (FTMS, `0x1826`):

| Characteristic | Use |
|---|---|
| `2ACC` Feature | bytes 4–7 bit 0/1 = speed / incline target supported |
| `2ACD` Treadmill Data | live speed (0.01 km/h), distance (m), incline (0.1 %) |
| `2AD4` / `2AD5` | supported speed / incline range |
| `2AD9` Control Point | `00` request control · `02 LL HH` speed · `03 LL HH` incline · `07` start · `08 01` stop · `08 02` pause; reply `80 <op> <result>` |
| `2ADA` Machine Status | stop / pause / safety key / start / control lost |

Files: `index.html` (markup), `style.css`, `app.js` (everything else).

## Status

Verified against the built-in simulator only. Not yet confirmed on a real F50 — whether its firmware accepts FTMS control commands is the first thing to test (Diagnostics tab → Request control → Start → Set speed).

Program tables were transcribed from the 2026 F50 owner's manual; spot-check before relying on exact values.
