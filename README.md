# F50 treadmill controller

A free web app that runs speed-and-incline programs on a **Sole F50 treadmill (2026 model)** from your phone or tablet, over Bluetooth. Pick a program, tap Start, and the app changes speed and incline for you, segment by segment. It can run at the same time as Sole's own SOLE+ app, so SOLE+ still records the workout.

**Open the app:** https://alexalspach.github.io/f50-ble/

This is an unofficial hobby project. It is not made, endorsed or supported by Sole. It moves a treadmill belt by remote control, so use it at your own risk: keep the safety key clipped on, and remember the STOP key on the console always works.

## What you need

| | |
|---|---|
| **Treadmill** | Sole F50, 2026 model. This is the only treadmill it has been tested on. Other treadmills that speak the standard Bluetooth fitness protocol (FTMS) may connect, but nothing about them is confirmed. |
| **iPhone or iPad** | The **[Bluefy](https://apps.apple.com/app/bluefy-web-ble-browser/id1492822055)** browser (free, App Store). Safari and Chrome on iOS cannot use Bluetooth from a web page, so the app will not work in them. Tested with Bluefy 3.9.3 on iOS and iPadOS 18. |
| **Android, Mac or PC** | Chrome or Edge, which support Web Bluetooth. Not tested with the treadmill. |
| **No treadmill handy** | Add `?demo` to the address for a simulated treadmill: https://alexalspach.github.io/f50-ble/?demo |

There is nothing to install besides the browser, no account and no subscription. Settings and workout history are kept in the browser on your device.

## Quick start (this app only)

1. Wake the treadmill console and clip on the safety key.
2. Open the app link in Bluefy and turn Bluetooth on.
3. Tap **Connect** and choose **F50** in the list. The app connects and then lets go again (that is on purpose, see below). Tap **Reconnect**.
4. Pick a program, set your max speed and total time, and tap **Start workout**.

If F50 is not in the list, something else is already connected to the treadmill, usually SOLE+. Swipe SOLE+ closed and tap Connect again.

## Using it together with SOLE+

The treadmill only shows up for connecting while nothing is connected to it, so the order matters. Both apps need to be on the same phone or tablet.

1. Make sure SOLE+ is not connected yet (swipe it closed if it is).
2. In Bluefy, tap **Connect** and choose **F50**. The app connects, then disconnects by itself to make room for SOLE+.
3. Open **SOLE+** and let it connect to the treadmill.
4. Switch back to **Bluefy**. It reconnects by itself within a few seconds; tap **Reconnect** if it does not.

Things to know:

- Do not reload the page between steps 2 and 4. Bluefy forgets the treadmill on a reload, and you would have to close SOLE+ and start again.
- Keep Bluefy on screen during the workout. iOS pauses a browser that is in the background, so no speed or incline changes are sent while you are in another app. The belt holds its last setting until you come back.
- A web page cannot open or close another app, so switching between the two stays manual.

## Running a workout

- **Programs P1–P12** are the F50's own profiles from the owner's manual. Every speed in a program is a percentage of the **max speed** you set, so lowering max speed makes the whole program gentler. Incline follows the program's console levels.
- **Total time** stretches or shortens the program. A long session can also run the working segments more than once.
- **Custom workouts**: one line per segment, written as `minutes speed incline%`. Write the speed as a percentage, like `2 80% 1`, and it scales with max speed the same way; a plain number, like `2 3.5 1`, is a fixed 3.5 mph.
- **The red button** is always on screen. During a program it reads PAUSE and the program can be resumed; otherwise it reads STOP. **Skip** leaves the current segment early.
- **Safety cap** (default 4 mph): the app never sends a speed above it, whatever the program says. Raise it under "Safety cap and incline scale" once you trust the setup.
- If the console is still showing an earlier workout, the app clears it before starting. If it cannot, it starts nothing and asks you to press STOP on the console.
- If Bluetooth drops, the treadmill keeps its last speed. The app shows a loud alert and pauses the program; use the console STOP if you need to stop.

## If something goes wrong

| What you see | What to do |
|---|---|
| F50 is not in the list | SOLE+ (or another app) is holding the treadmill. Swipe it closed, tap Connect again. Also check the console is awake. |
| "Bluetooth is off" | Turn Bluetooth on in Control Centre or Settings. |
| "Nothing was started" | The console is holding an old workout. Press STOP on the console until its display clears, then tap Start workout. |
| The belt does not start | Tap Resume to try again, or press START on the console; the program takes over once the belt moves. |
| Anything else | Open the **Diagnostics** tab and tap **Copy log**. The log survives a reload, and it is the first thing to look at or attach to a bug report. |

## Your own copy

The app is three static files (`index.html`, `style.css`, `app.js`) with no build step. Fork the repository and turn on GitHub Pages for the main branch to host your own. Web Bluetooth needs `https` or `localhost`.

## Technical notes

### How it talks to the treadmill

Standard Bluetooth Fitness Machine Service (FTMS, `0x1826`):

| Characteristic | Use |
|---|---|
| `2ACC` Feature | bytes 4–7 bit 0/1 = speed / incline target supported |
| `2ACD` Treadmill Data | live speed (0.01 km/h), distance (m), incline (0.1 %) |
| `2AD4` / `2AD5` | supported speed / incline range |
| `2AD9` Control Point | `00` request control · `02 LL HH` speed · `03 LL HH` incline · `07` start · `08 01` stop · `08 02` pause; reply `80 <op> <result>` |
| `2ADA` Machine Status | stop / pause / safety key / start / control lost |

Files: `index.html` (markup), `style.css`, `app.js` (everything else).

### Program timing

The P1–P12 values were checked against the table on pages 19–20 of the 2026 F50 owner's manual. As on the console, a program starts with a 3-minute warm-up (three 1-minute steps); the app assumes the three cool-down steps are also a minute each. The 18 working segments share the rest of the chosen time and can be run through up to four times for a longer session.

### Status and findings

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
