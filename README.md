# f50-ble

A phone-first web app that drives a Sole F50 treadmill over Bluetooth: pick a program, and the app sets speed and incline segment by segment. No build step, no server, no subscription.

**Open it:** https://alexalspach.github.io/f50-ble/

- **iPhone:** open the link in the [Bluefy](https://apps.apple.com/app/bluefy-web-ble-browser/id1492822055) browser (Safari and Chrome on iOS have no Web Bluetooth).
- **Mac / PC / Android:** Chrome or Edge.
- **No treadmill handy:** add `?demo` for a simulated treadmill (`?demo&x=30` runs the clock 30× faster).

The Connect button always uses the order that lets SOLE+ record alongside: tap Connect and choose F50 (the app connects, then lets go by itself), open SOLE+ and let it connect, then switch back to Bluefy. The page reopens the same link without scanning as soon as you are back (after 2.5 s or more away; Reconnect is the manual fallback). The treadmill stops advertising once anything is connected, so the order matters and the page must not be reloaded in between. A web page cannot open or close another iOS app, so switching apps stays manual. Without SOLE+, tap Connect and then Reconnect.

## What it does

- Runs the F50's own P1–P12 profiles (speed as % of your max speed, incline by console level) over a total time you choose, plus custom workouts written as `minutes mph incline%` lines.
- Live speed, incline, time, distance; countdown to the next change; pause/resume; workout summary and history (stored in the browser).
- Skip: leave the current segment early (the whole warm-up in one tap). The plan is shortened rather than the clock jumped, so time, distance and the chart stay true.
- **Diagnostics** tab: what the treadmill reports it supports, manual control-point commands, raw read/write, and a copyable log (Copy log confirms on the page how many lines it copied, or says it could not and selects the text; Share appears where the browser has a share sheet). The log is saved in the browser (last 1,500 lines), so it survives a reload or a frozen page; each page load is marked, with a note of when the previous page was last alive and in what state.

## Safety

- The red button is always on screen and jumps the command queue. While a program is running it reads PAUSE: it stops the belt with Pause (`08 02`) and keeps the program resumable, and falls back to Stop (`08 01`) if the treadmill does not confirm the pause or the belt has not slowed after 4 s. At every other time it reads STOP and sends `08 01`. End workout appears once paused.
- A stop reported by the treadmill (console, SOLE+ or this app) also pauses a running program rather than ending it; the F50 reports pause and stop the same way.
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

## Program timing

The P1–P12 values were checked against the table on pages 19–20 of the 2026 F50 owner's manual. As on the console, a program starts with a 3-minute warm-up (three 1-minute steps); the app assumes the three cool-down steps are also a minute each. The 18 working segments share the rest of the chosen time and can be run through up to four times for a longer session.

## Status

Confirmed on a real Sole F50 (2026) from Bluefy 3.9.3 on iOS 18: connect, Start, Stop, speed targets and sharing the link with SOLE+ all work. Incline targets above 0 % are not yet confirmed on the treadmill.

Findings from the real treadmill:

- With the console in miles, the F50 reads the FTMS target speed as 0.01 mph, not the 0.01 km/h the spec says, while still reporting speed in km/h. The app sends mph by default; a setting switches to km/h.
- While a program runs, 6 s without data from the treadmill is treated as a link that died silently: it is logged and shown loudly, and after 20 s the app drops the link and reconnects. Timer gaps (a frozen or suspended page), page hidden/visible, and JavaScript errors are logged too.
- What Start does depends on what the console is holding (F50 log, 2026-12-23): from a cleared console it starts fresh at 0.5 mph; after a Stop it is acknowledged and nothing happens; from a pause it resumes that workout at its old speed and incline. Stop behaves like the console's STOP key: the first ends a paused workout, the next clears the display. Reset is refused ("operation failed") or ignored.
- So before Start, with the belt at a standstill, the app sends Stop until the console's clock and distance read zero. If they do not, Start is not sent at all, so a resume of someone else's workout can never bypass the speed cap. Resume after this app's own pause goes straight to Start; if the pause has run out, or the workout was fully stopped, the console is cleared first and the program carries on from where it paused.
- Speed and incline sent between Start and the belt moving are ignored by the F50, so the first targets go out the moment the belt moves. If it has not moved 12 s after Start, the app says so and goes back to paused. It never sends Start again by itself.
- "Control not permitted" on a speed or incline command makes the app request control and send once more. Control-point replies to commands this page did not send are marked in the log (apps on one device share the Bluetooth link, so SOLE+'s replies show up here).
- The program only runs while the page is on screen: iOS suspends Bluefy in the background, so no speed or incline changes go out until you come back.
- Before connecting, the app asks the browser whether Bluetooth is switched on (`getAvailability`) and says so plainly if it is off. Whether Bluefy answers that question is not yet confirmed; the log line "Bluetooth switched on: …" shows what it said.
- The F50 often carries out a command without sending the control-point reply. The machine-status notification is treated as the reply for Start and Stop.
- Bluefy rejects a remembered device after a page reload (error `2`), so rejoining only works for a device opened earlier on the same page.
