'use strict';
/* F50 treadmill controller — Web Bluetooth + FTMS (Fitness Machine Service 0x1826).
   Layout of this file: helpers · programs · settings · link (BLE / demo) ·
   control-point queue · workout engine · rendering · diagnostics. */

const $ = id => document.getElementById(id);
const KMH = 1.609344;                      // km/h per mph
const M_PER_MI = 1609.344;
const params = new URLSearchParams(location.search);
const DEMO = params.has('demo');           // ?demo → simulated treadmill, no Bluetooth
const SPEEDUP = DEMO ? Math.max(1, parseFloat(params.get('x')) || 1) : 1; // ?demo&x=30 runs the clock 30× faster

const store = {
  get(k, d) { try { const v = localStorage.getItem('f50.' + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem('f50.' + k, JSON.stringify(v)); } catch { /* private mode */ } }
};
const sleep = ms => new Promise(r => setTimeout(r, ms));
const roundTo = (v, step) => Math.round(v / step) * step;
const fmtTime = s => { s = Math.max(0, Math.round(s)); const h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60), ss = String(s % 60).padStart(2, '0'); return h ? h + ':' + String(m).padStart(2, '0') + ':' + ss : m + ':' + ss; };
const hexBytes = a => Array.from(a).map(b => b.toString(16).padStart(2, '0').toUpperCase()).join(' ');
const hexDV = dv => hexBytes(new Uint8Array(dv.buffer, dv.byteOffset, dv.byteLength));
const le16 = v => [v & 255, (v >> 8) & 255];

/* ───────── Built-in programs (2026 F50 manual) ─────────
   24 steps each: 3 warm-up, 18 program, 3 cool-down.
   speed = % of the chosen max speed, incline = console level 0–12.
   All 24 rows checked value by value against the table on pages 19–20 of 2026_F50_OM.pdf (2026-12-20). */
const PROGRAM_CSV = `P1,speed,20,30,40,50,63,75,75,75,88,75,88,88,100,75,88,75,88,88,75,63,50,40,30,20
P1,incline,0,0,0,0,1,2,3,4,3,4,4,5,3,4,3,4,5,3,1,1,0,0,0,0
P2,speed,20,30,40,50,63,63,100,100,100,100,100,100,100,100,100,100,100,88,75,63,50,40,30,20
P2,incline,0,0,0,0,1,2,4,5,3,4,4,3,2,3,4,5,6,4,2,1,0,0,0,0
P3,speed,20,30,40,50,63,75,75,88,75,75,88,63,75,88,75,75,100,75,88,63,50,40,30,20
P3,incline,0,0,0,0,1,2,3,2,2,3,1,2,3,2,2,4,2,3,1,1,0,0,0,0
P4,speed,20,30,40,63,63,75,75,75,75,88,88,88,100,88,88,88,75,75,75,63,63,40,30,20
P4,incline,0,0,0,0,1,2,4,6,8,7,6,5,4,3,4,5,7,7,5,1,0,0,0,0
P5,speed,20,30,40,50,63,75,88,63,63,88,63,75,100,63,75,100,63,75,88,63,50,40,30,20
P5,incline,0,0,0,0,1,2,3,5,2,3,6,2,3,7,2,3,8,2,3,3,0,0,0,0
P6,speed,20,30,40,88,100,88,75,63,50,63,75,88,100,88,75,63,50,63,75,88,100,40,30,20
P6,incline,0,0,0,2,3,4,5,4,3,2,3,4,5,6,5,4,3,2,3,4,5,0,0,0
P7,speed,20,30,40,75,88,100,88,75,63,50,63,75,88,100,88,75,63,50,63,75,88,40,30,20
P7,incline,0,0,0,1,2,3,4,5,4,3,2,3,4,5,6,5,4,3,2,3,4,0,0,0
P8,speed,20,30,40,100,88,75,63,50,63,75,88,100,88,75,63,50,63,75,88,63,88,40,30,20
P8,incline,0,0,0,3,4,5,4,3,2,3,4,5,6,5,4,3,2,3,4,5,6,0,0,0
P9,speed,20,30,40,88,100,75,50,63,75,88,100,75,50,63,75,88,100,75,50,63,75,40,30,20
P9,incline,0,0,0,3,5,3,1,2,3,5,6,4,2,3,4,6,7,5,3,2,3,0,0,0
P10,speed,20,30,40,88,100,100,88,75,63,50,50,63,75,88,100,100,88,75,63,50,50,40,30,20
P10,incline,0,0,0,2,3,4,5,4,3,2,1,2,3,4,5,6,5,4,3,2,1,0,0,0
P11,speed,20,30,40,100,88,75,63,50,50,63,75,88,100,88,75,63,50,50,63,75,88,40,30,20
P11,incline,0,0,0,3,4,5,4,3,2,1,2,3,4,5,6,5,4,3,2,3,4,0,0,0
P12,speed,20,30,40,75,50,63,88,100,88,63,50,75,100,75,50,63,88,75,88,63,50,40,30,20
P12,incline,0,0,0,1,0,2,4,6,4,2,1,3,5,3,1,2,4,6,4,2,1,0,0,0`;
const NOTES = {
  P1: 'Builds gradually, moderate hills', P2: 'Holds near max speed most of the time', P3: 'Moderate, light hills',
  P4: 'Hill-focused, steep mid and late', P5: 'Alternating speed with sharp incline spikes', P6: 'Wave pattern',
  P7: 'Wave pattern', P8: 'Wave pattern', P9: 'Varied intervals, steep late peak',
  P10: 'Two max-speed peaks with incline waves', P11: 'Waves with a mid dip', P12: 'Alternating speed and incline peaks'
};
const PROGRAMS = {};
for (const line of PROGRAM_CSV.split('\n')) {
  const [id, kind, ...v] = line.split(',');
  (PROGRAMS[id] ||= {})[kind] = v.map(Number);
}

/* ───────── Settings ───────── */
const S = {
  cap: store.get('cap', 4),                 // hard speed limit, mph
  max: store.get('max', 4),                 // program max speed, mph
  minutes: store.get('minutes', 30),
  rounds: store.get('rounds', 1),           // times through the 18 working segments
  ppl: store.get('ppl', 1),                 // percent grade per console incline level
  pplUser: store.get('pplUser', false),     // true once the user typed their own scale
  units: store.get('units', 'mph'),          // unit the treadmill reads speed commands in (see speedRaw)
  program: store.get('program', 'P1'),
  custom: store.get('custom', [])           // [{name, text}]
};
const save = k => store.set(k, S[k]);

/* Treadmill limits; replaced by 2AD4 / 2AD5 once read. F50 spec: 0.5–10 mph. */
const range = { spStep: 1, spMin: 0.5, spMax: 10, incMin: 0, incMax: 15, incStep: 0.5, known: false };

const clampMph = mph => Math.round(Math.max(range.spMin, Math.min(mph, S.cap, range.spMax)) * 10) / 10;
const clampInc = pct => Math.max(range.incMin, Math.min(roundTo(pct, range.incStep || 0.5), range.incMax));
const levelToPct = lvl => clampInc(lvl * S.ppl);

/* Custom workout lines: minutes, speed, incline %. A speed written "80%" is a share of the max speed setting, so the
   workout scales the way the built-in programs do; a plain number is a fixed mph. Either way the cap applies. */
function parseCustom(text) {
  const segs = [];
  for (const line of text.split('\n')) {
    const t = line.trim().replace(/\s+%/g, '%').split(/[\s,;]+/).filter(Boolean);
    if (t.length < 2) continue;
    const pct = /%$/.test(t[1]), n = [t[0], t[1].replace(/%$/, ''), (t[2] || '0').replace(/%$/, '')].map(Number);
    if (n.some(isNaN) || !(n[0] > 0) || !(n[1] > 0)) continue;
    segs.push({ dur: n[0] * 60, mph: clampMph(pct ? S.max * n[1] / 100 : n[1]), inc: clampInc(n[2]), ...(pct ? { pct: n[1] } : {}) });
  }
  return segs;
}
const customOf = id => S.custom.find(c => 'C:' + c.name === id);
/* Built-in programs follow the console: the manual says each starts with a 3-minute warm-up, so the three
   warm-up steps are a minute each; the three cool-down steps are assumed to match. The 18 working segments
   share the rest of the time, and can be run through more than once for a longer session. */
const EDGE = 60, WORK = 18, MIN_WORK = 20;                       // seconds per warm-up/cool-down step · segments · shortest segment
const minMinutes = rounds => Math.ceil((6 * EDGE + WORK * rounds * MIN_WORK) / 60);
function buildSegments(id) {
  const p = PROGRAMS[id];
  if (p) {
    const step = i => ({ mph: clampMph(S.max * p.speed[i] / 100), inc: levelToPct(p.incline[i]) });
    const r = S.rounds, work = Math.max(MIN_WORK, (S.minutes * 60 - 6 * EDGE) / (WORK * r)), out = [];
    for (let i = 0; i < 3; i++) out.push({ dur: EDGE, ...step(i), tag: 'Warm-up ' + (i + 1) + ' of 3', warm: true });
    for (let k = 0; k < r; k++) for (let i = 0; i < WORK; i++) out.push({ dur: work, ...step(3 + i), tag: (r > 1 ? 'Round ' + (k + 1) + ' of ' + r + ' · s' : 'S') + 'egment ' + (i + 1) + ' of ' + WORK });
    for (let i = 0; i < 3; i++) out.push({ dur: EDGE, ...step(21 + i), tag: 'Cool-down ' + (i + 1) + ' of 3' });
    return out;
  }
  const c = customOf(id);
  return c ? parseCustom(c.text) : [];
}
const programName = id => PROGRAMS[id] ? id + (S.rounds > 1 ? ' ×' + S.rounds : '') + ' — ' + NOTES[id] : id.slice(2);

/* ───────── Log / alerts ───────── */
/* The log is written to the browser's storage on every line, so it is still there after a reload,
   a crash or a frozen page: that is when it matters most. */
const LOG_MAX = 1500;
let logLines = store.get('log', []), logLast = '', logRep = 1;
if (!Array.isArray(logLines)) logLines = [];
function logPut(line, replace) {
  if (replace) logLines[logLines.length - 1] = line; else logLines.push(line);
  if (logLines.length > LOG_MAX) logLines.splice(0, logLines.length - LOG_MAX);
  store.set('log', logLines);
  const el = $('log'); el.textContent = logLines.join('\n'); el.scrollTop = el.scrollHeight;
}
function log(s) {
  const t = new Date(), stamp = '[' + t.toLocaleTimeString([], { hour12: false }) + '.' + String(t.getMilliseconds()).padStart(3, '0') + '] ';
  // A message repeating back to back (an error on every tick, say) is counted on one line, not allowed to push the history out.
  if (s === logLast && logLines.length) { logRep++; logPut(stamp + s + '  (×' + logRep + ')', true); return; }
  logLast = s; logRep = 1; logPut(stamp + s);
}
const clock = ms => new Date(ms).toLocaleTimeString([], { hour12: false });
addEventListener('error', e => log('JS error: ' + (e.message || 'unknown') + (e.filename ? ' @ ' + e.filename.split('/').pop() + ':' + e.lineno : '')));
addEventListener('unhandledrejection', e => log('JS error (promise): ' + errText(e.reason)));
function alertMsg(text, loud = false) {
  $('alertText').textContent = text;
  $('alert').classList.toggle('loud', loud);
  $('alert').hidden = false;
  if (loud && navigator.vibrate) navigator.vibrate([300, 150, 300, 150, 600]);
}
const clearAlert = () => { $('alert').hidden = true; };
const setState = s => { $('state').textContent = s; };

/* ───────── Link: real treadmill over Web Bluetooth, or the demo simulator ───────── */
const FTMS = 0x1826;
const CHARS = { feat: 0x2ACC, data: 0x2ACD, train: 0x2AD3, srange: 0x2AD4, irange: 0x2AD5, cp: 0x2AD9, status: 0x2ADA };
const NAMES = { 0x2ACC: '2ACC feature', 0x2ACD: '2ACD treadmill data', 0x2AD3: '2AD3 training status', 0x2AD4: '2AD4 speed range', 0x2AD5: '2AD5 incline range', 0x2AD9: '2AD9 control point', 0x2ADA: '2ADA machine status' };
const OPS = { 0: 'Request control', 1: 'Reset', 2: 'Set target speed', 3: 'Set target incline', 7: 'Start/resume', 8: 'Stop/pause' };
const RES = { 1: 'success', 2: 'op code not supported', 3: 'invalid parameter', 4: 'operation failed', 5: 'control not permitted' };
const ST = { 1: 'reset', 2: 'stopped/paused by user', 3: 'stopped by safety key', 4: 'started/resumed by user', 5: 'target speed changed', 6: 'target incline changed', 0xFF: 'control permission lost' };
const FF = ['avg speed', 'cadence', 'total distance', 'inclination', 'elevation gain', 'pace', 'step count', 'resistance', 'stride count', 'expended energy', 'heart rate', 'METs', 'elapsed time', 'remaining time', 'power', 'force on belt', 'user data retention'];
const TF = ['SPEED target', 'INCLINE target', 'resistance target', 'power target', 'heart rate target', 'energy target', 'step target', 'stride target', 'distance target', 'training time target', '2 HR zones', '3 HR zones', '5 HR zones', 'bike sim', 'wheel circumference', 'spin down', 'cadence target'];
const bits = (v, names) => names.filter((n, i) => v & (1 << i));

const link = { dev: null, ch: {}, connected: false, write: null };
/* Bluefy sometimes rejects with a bare string or an object without .message. */
const errText = e => (e && (e.message || e.name)) || (typeof e === 'string' ? e : (() => { try { return JSON.stringify(e); } catch { return String(e); } })()) || 'unknown error';
let step = '';
const at = s => { step = s; log('· ' + s); };
const live = { spd: null, inc: null, dist: null, time: null, con: null }; // km/h, %, metres, s — latest 2ACD values; con = last console state heard
const consoleText = () => 'belt ' + (live.spd == null ? '?' : (live.spd / KMH).toFixed(2)) + ' mph, console clock ' + (live.time == null ? '?' : fmtTime(live.time)) + ', distance ' + (live.dist == null ? '?' : live.dist) + ' m, last status ' + (live.con || 'none');

/* 2ACD Treadmill Data → {spd km/h, inc %, dist m}. Fields appear in flag-bit order. */
function decodeData(dv) {
  let o = 0; const f = dv.getUint16(o, true); o += 2; const out = {};
  if (!(f & 1)) { out.spd = dv.getUint16(o, true) / 100; o += 2; }
  if (f & 2) o += 2;                                                             // average speed
  if (f & 4) { out.dist = dv.getUint16(o, true) + (dv.getUint8(o + 2) << 16); o += 3; }
  if (f & 8) { out.inc = dv.getInt16(o, true) / 10; o += 4; }                    // inclination + ramp angle
  if (f & 16) o += 4;                                                            // elevation gain
  if (f & 32) o += 1;                                                            // pace
  if (f & 64) o += 1;                                                            // average pace
  if (f & 128) o += 5;                                                           // energy
  if (f & 256) o += 1;                                                           // heart rate
  if (f & 512) o += 1;                                                           // MET
  if (f & 1024 && o + 2 <= dv.byteLength) out.time = dv.getUint16(o, true);      // the console's own workout clock, seconds
  return out;
}

/* Is the phone's Bluetooth switched on? true / false, or null when the browser cannot say. */
const BT_OFF = 'Bluetooth is off on this device. Turn it on in Control Centre or Settings, then try again.';
async function btOn() {
  try {
    if (!navigator.bluetooth.getAvailability) return null;
    return await Promise.race([navigator.bluetooth.getAvailability(), sleep(1500).then(() => null)]);
  } catch { return null; }
}
try { navigator.bluetooth?.addEventListener?.('availabilitychanged', e => { log('Bluetooth switched ' + (e.value ? 'on' : 'off')); if (e.value && G.msg === BT_OFF) { G.msg = ''; clearAlert(); if (!link.connected) setState('Not connected'); renderGuide(); } }); } catch { /* not supported */ }

async function connect() {
  if (link.connected) return;
  if (DEMO) { startDemo(); return; }
  if (!navigator.bluetooth) { alertMsg('This browser has no Web Bluetooth. On iPhone, open this page in the Bluefy browser. On a Mac or PC, use Chrome or Edge.'); return; }
  link.fail = '';
  const on = await btOn(); log('Bluetooth switched on: ' + (on == null ? 'the browser cannot say' : on ? 'yes' : 'NO'));
  if (on === false) { link.fail = 'bt'; setState('Bluetooth is off'); if (G.step !== 1) alertMsg(BT_OFF); return; }
  try {
    if (await rejoin()) { clearAlert(); linked(); return; }
    setState('Choosing device…');
    const dev = await chooseDevice();
    if (dev !== link.dev) { link.dev = dev; dev.addEventListener('gattserverdisconnected', onDisconnect); }
    setState('Connecting…'); log('Connecting to ' + (link.dev.name || 'device'));
    await setupGatt();
    clearAlert(); linked();
  } catch (e) {
    const name = e && e.name, msg = errText(e);
    setState('Not connected'); log('Error while ' + step + ': ' + (name ? name + ': ' : '') + msg);
    if (name === 'SecurityError') alertMsg('Bluetooth is blocked inside this frame. Open the page on its own in Bluefy (iPhone) or Chrome/Edge (Mac or PC).');
    else if (await btOn() === false) { link.fail = 'bt'; setState('Bluetooth is off'); if (G.step !== 1) alertMsg(BT_OFF); }
    else if (name !== 'NotFoundError' && !/cancel/i.test(msg) && G.step !== 1) alertMsg('Could not connect (failed while ' + step + '): ' + msg + '. Check that Bluetooth is on and the console is awake; if both are, SOLE+ may be holding the treadmill, so swipe it closed. The Diagnostics log has the details.');
  }
}

/* A treadmill that another app (SOLE+) is already connected to stops advertising, so the
   picker cannot find it. A device this page already knows can be opened without scanning,
   and iOS lets two apps on one phone share the link. Try that first, with a time limit
   because the attempt never ends on its own when the treadmill is out of reach. */
async function rejoin() {
  let devs = link.dev ? [link.dev] : [];
  if (!devs.length && navigator.bluetooth.getDevices) {
    try { devs = (await navigator.bluetooth.getDevices()).filter(d => /^F50/i.test(d.name || '')); log('Browser remembers ' + devs.length + ' treadmill(s)'); }
    catch (e) { log('Could not list remembered devices: ' + errText(e)); }
  }
  for (const dev of devs) {
    setState('Rejoining…'); log('Trying ' + (dev.name || 'remembered device') + ' without scanning');
    const had = link.dev; link.dev = dev;
    try {
      await Promise.race([setupGatt(), sleep(8000).then(() => { throw new Error('no answer in 8 s'); })]);
      if (dev !== had) dev.addEventListener('gattserverdisconnected', onDisconnect);
      log('Joined without scanning'); return true;
    } catch (e) {
      log('  could not rejoin while ' + step + ': ' + errText(e));
      try { dev.gatt.disconnect(); } catch { /* not connected */ }
      link.connected = false; $('connect').hidden = false; link.dev = had;
    }
  }
  return false;
}
function release() {
  if (!link.connected || DEMO) return;
  if (active()) { alertMsg('Stop the workout before disconnecting.'); return; }
  log('Disconnecting on request (the page still remembers the treadmill)'); link.dev.gatt.disconnect();
}

/* ───────── Connecting alongside SOLE+ ─────────
   The Connect button always runs the order proven on iOS: this page connects once (so Bluefy holds the
   device) and lets go, SOLE+ connects, then this page reopens the same device without scanning.
   step: 0 not started · 1 connecting · 2 let go, SOLE+'s turn · 3 connected again */
const G = { step: 0, msg: '', busy: false };
function linked() { if (G.step === 2) { G.step = 3; G.msg = ''; store.set('guide', 0); } renderGuide(); }
/* During a workout, in the simulator and without Bluetooth the button is a plain connect. */
const connectTap = () => (DEMO || !navigator.bluetooth || active()) ? connect() : guideNext();
async function guideNext() {
  if (G.busy || G.step === 1) return;
  G.msg = '';
  if (G.step >= 2) return guideJoin();
  G.step = 1; renderGuide();
  await connect();
  if (!link.connected) { G.step = 0; G.msg = link.fail === 'bt' ? BT_OFF : 'No treadmill connected. Check that Bluetooth is on and the console is awake. If F50 was still not in the list, SOLE+ is probably holding it: swipe SOLE+ closed, then tap Connect again.'; renderGuide(); return; }
  if (active()) return;
  G.step = 2; store.set('guide', Date.now());
  release(); clearAlert(); renderGuide();
}
async function guideJoin() {
  if (!link.dev) { G.step = 0; G.msg = 'This page no longer holds the treadmill. Close SOLE+ and tap Connect.'; renderGuide(); return; }
  G.busy = true; renderGuide();
  if (!link.connected && await btOn() === false) { G.busy = false; G.msg = BT_OFF; setState('Bluetooth is off'); log('Bluetooth is switched off'); renderGuide(); return; }
  const ok = link.connected || await rejoin();
  G.busy = false;
  if (ok) {
    G.step = 3; store.set('guide', 0); clearAlert();
    // Guess, from timing: joining a link SOLE+ already holds is near-instant, a fresh link takes over a second.
    G.msg = link.openMs > 400 ? 'Reconnected, but it took ' + Math.round(link.openMs) + ' ms, which looks like a fresh connection. If SOLE+ does not show the treadmill as connected, tap Start over.' : '';
  } else G.msg = 'Could not reconnect. Check that SOLE+ shows the treadmill as connected, then tap Reconnect.';
  renderGuide();
}
function renderGuide() {
  const b = $('connect');
  b.disabled = G.busy || G.step === 1;
  b.textContent = G.step === 1 ? 'Connecting…' : G.step >= 2 ? (G.busy ? 'Reconnecting…' : 'Reconnect') : 'Connect';
  $('go').textContent = link.connected ? 'Start workout' : G.step >= 2 ? 'Reconnect first' : 'Connect first';
  const el = $('guide'); el.hidden = DEMO || W.state !== 'idle' || !navigator.bluetooth;
  if (el.hidden) return;
  const cur = G.step === 2 ? 1 : 0;
  [...$('gSteps').children].forEach((li, i) => { li.className = i < cur ? 'done' : i === cur ? 'cur' : ''; });
  $('gReset').hidden = G.step < 2;
  $('gDone').hidden = G.step !== 3 || !!G.msg;
  $('gSteps').hidden = G.step === 3;
  $('gMsg').textContent = G.msg; $('gMsg').hidden = !G.msg;
}

/* Coming back to this page from SOLE+ is the cue to rejoin, so the Join tap is only a fallback.
   A glance away of a second or two is ignored (the round trip to SOLE+ takes about 4 s): joining before SOLE+ has connected would take the
   treadmill away from it. */
let hiddenAt = 0;
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') { hiddenAt = Date.now(); log('Page hidden (' + stateText() + ')'); return; }
  const away = hiddenAt ? (Date.now() - hiddenAt) / 1000 : 0;
  if (hiddenAt) log('Page visible again after ' + away.toFixed(1) + ' s (' + stateText() + ')');
  if (G.step === 2 && !G.busy && !link.connected && away > 2.5) { log('Back on this page after ' + Math.round(away) + ' s away — joining without a tap'); guideJoin(); }
});

/* Browsers differ in which request shapes they accept (Bluefy rejects some outright),
   so try progressively simpler ones. A cancelled picker ends the chain. */
const uuid16 = n => '0000' + n.toString(16).padStart(4, '0') + '-0000-1000-8000-00805f9b34fb';
async function chooseDevice() {
  const svc = uuid16(FTMS);
  const tries = [
    ['by fitness service', { filters: [{ services: [svc] }], optionalServices: [svc] }],
    ['by name F50', { filters: [{ namePrefix: 'F50' }], optionalServices: [svc] }],
    ['any device', { acceptAllDevices: true, optionalServices: [svc] }]
  ];
  let last;
  for (const [what, opts] of tries) {
    at('choosing device (' + what + ')');
    try { return await navigator.bluetooth.requestDevice(opts); }
    catch (e) {
      last = e; log('  request failed: ' + (e && e.name ? e.name + ': ' : '') + errText(e));
      if ((e && (e.name === 'NotFoundError' || e.name === 'SecurityError')) || /cancel/i.test(errText(e))) throw e;
    }
  }
  throw last;
}

async function setupGatt() {
  at('opening the Bluetooth link');
  const t0 = performance.now();
  const srv = await link.dev.gatt.connect();
  link.openMs = performance.now() - t0;
  at('finding the fitness machine service (1826)');
  const svc = await srv.getPrimaryService(uuid16(FTMS));
  at('finding characteristics');
  link.ch = {};
  for (const [k, u] of Object.entries(CHARS)) { try { link.ch[k] = await svc.getCharacteristic(uuid16(u)); } catch { log('missing ' + NAMES[u]); } }
  if (!link.ch.cp) throw new Error('control point 2AD9 not found');
  const sel = $('rch'); sel.innerHTML = '';
  for (const [k, u] of Object.entries(CHARS)) { if (!link.ch[k]) continue; const o = document.createElement('option'); o.value = k; o.textContent = NAMES[u]; sel.appendChild(o); }
  sel.value = 'cp';
  // A failed subscription is logged, not fatal: the app can still send commands without replies.
  const sub = async (c, fn, what) => {
    if (!c) return;
    at('subscribing to ' + what);
    try { await c.startNotifications(); c.addEventListener('characteristicvaluechanged', fn); log('Listening to ' + what); }
    catch (e) { log('Could not subscribe to ' + what + ': ' + errText(e)); }
  };
  await sub(link.ch.cp, e => {
    const dv = e.target.value; log('← 2AD9 reply ' + hexDV(dv));
    if (dv.byteLength >= 3 && dv.getUint8(0) === 0x80) handleCP(dv.getUint8(1), dv.getUint8(2));
  }, '2AD9 control point');
  await sub(link.ch.status, e => {
    const dv = e.target.value; log('← 2ADA status ' + hexDV(dv));
    handleStatus(dv.getUint8(0), dv.byteLength > 1 ? dv.getUint8(1) : null, dv);
  }, '2ADA machine status');
  let dataSeen = '';
  await sub(link.ch.data, e => {
    const dv = e.target.value, shape = dv.byteLength + ':' + (dv.byteLength >= 2 ? dv.getUint16(0, true) : 0);
    if (shape !== dataSeen) { dataSeen = shape; log('← 2ACD data ' + hexDV(dv) + '  (logged once per packet shape)'); }
    try { handleData(decodeData(dv)); } catch { /* short packet */ }
  }, '2ACD treadmill data');
  link.write = u => link.ch.cp.writeValueWithResponse(u);
  link.connected = true;
  setState('Connected to ' + (link.dev.name || 'treadmill')); log('Connected');
  $('connect').hidden = true;
  at('reading supported features');
  await readInfo();
}

async function readInfo() {
  const lines = [];
  try {
    const v = await link.ch.feat.readValue(); log('2ACC read ' + hexDV(v));
    const fm = v.getUint32(0, true), tg = v.byteLength >= 8 ? v.getUint32(4, true) : 0;
    lines.push('Features: ' + (bits(fm, FF).join(', ') || 'none'));
    lines.push('Target settings: ' + (bits(tg, TF).join(', ') || 'none'));
    lines.push((tg & 1 ? '✓' : '✗') + ' accepts speed commands   ' + (tg & 2 ? '✓' : '✗') + ' accepts incline commands');
    if (!(tg & 1)) alertMsg('The treadmill does not advertise remote speed control. Programs may not work — check the Diagnostics tab.');
  } catch (e) { lines.push('2ACC read failed: ' + errText(e)); }
  try {
    const v = await link.ch.srange.readValue(); log('2AD4 read ' + hexDV(v));
    const a = v.getUint16(0, true) / 100, b = v.getUint16(2, true) / 100, c = v.getUint16(4, true) / 100;
    lines.push('Speed range: ' + a.toFixed(2) + '–' + b.toFixed(2) + ' km/h (' + (a / KMH).toFixed(1) + '–' + (b / KMH).toFixed(1) + ' mph), step ' + c.toFixed(2));
    if (b > a) { range.spMin = Math.ceil(a / KMH * 10 - 1e-6) / 10; range.spMax = Math.floor(b / KMH * 10 + 1e-6) / 10; range.spStep = Math.round(c * 100) || 1; }
  } catch (e) { lines.push('2AD4 read failed: ' + errText(e)); }
  try {
    const v = await link.ch.irange.readValue(); log('2AD5 read ' + hexDV(v));
    const a = v.getInt16(0, true) / 10, b = v.getInt16(2, true) / 10, c = v.getUint16(4, true) / 10;
    lines.push('Incline range: ' + a.toFixed(1) + '–' + b.toFixed(1) + '%, step ' + c.toFixed(1));
    if (b > a) { range.incMin = a; range.incMax = b; range.incStep = c || 0.5; range.known = true; if (!S.pplUser) S.ppl = Math.round(b / 12 * 100) / 100; }
  } catch (e) { lines.push('2AD5 read failed: ' + errText(e)); }
  $('feat').textContent = lines.join('\n');
  renderSetup();
}

function onDisconnect() {
  link.connected = false; setState(G.step === 2 ? 'Waiting for SOLE+' : 'Disconnected'); log('Disconnected'); $('connect').hidden = false;
  if (G.step === 3 && !active()) { G.step = 2; G.msg = 'The connection dropped. Tap Reconnect to get it back.'; }
  if (active()) {
    W.state = 'paused'; W.note = 'Bluetooth lost';
    alertMsg('BLUETOOTH LOST — the belt keeps its last speed. Use STOP on the treadmill console if you need to stop. Trying to reconnect…', true);
    reconnect();
  }
  render();
}
async function reconnect() {
  for (let i = 0; i < 8 && !link.connected && active(); i++) {
    await sleep(2500);
    try { await setupGatt(); alertMsg('Reconnected. Tap Resume to continue the program.'); render(); return; } catch (e) { log('Reconnect failed while ' + step + ': ' + errText(e)); }
  }
}

/* Demo treadmill: answers control-point commands and reports speed/incline like the real one. */
function startDemo() {
  // Modelled on the F50 log of 2026-12-23. mode: idle → run ⇄ pause → ended → idle.
  //  · Start: fresh at 0.5 mph from idle, resumes the old speed from pause, is acknowledged and does nothing when ended.
  //  · Stop: ends a running or paused workout (the numbers stay); a second Stop clears them. Ignored while the belt is still slowing after a pause.
  //  · Pause: acknowledged at once; the "paused" status only comes when the belt has stopped.
  //  · Speed and incline: ignored between Start and the belt moving; "code 0" when ended. Reset: "operation failed" when paused, else no answer.
  const d = { mode: 'idle', spd: 0, tgt: 0, inc: 0, tinc: 0, dist: 0, time: 0, pauseDue: false };
  link.write = async u => {
    const op = u[0]; let code = 1;
    const deaf = d.mode === 'run' && d.spd === 0;
    if (op === 1) { if (d.mode !== 'pause') return; code = 4; }
    if (op === 2) { if (d.mode === 'ended') code = 0; else if (deaf || d.mode !== 'run') return; else d.tgt = rawToMph(u[1] | u[2] << 8) * KMH; }
    if (op === 3) { if (deaf) return; d.tinc = ((u[1] | u[2] << 8) << 16 >> 16) / 10; }
    if (op === 7) {
      if (d.mode === 'idle') { d.mode = 'run'; d.tgt = 0.5 * KMH; setTimeout(() => handleStatus(4, null), 40); }
      else if (d.mode === 'pause') { d.mode = 'run'; d.pauseDue = false; setTimeout(() => handleStatus(4, null), 40); }
    }
    if (op === 8 && u[1] === 2 && d.mode === 'run') { d.mode = 'pause'; d.pauseDue = true; }
    else if (op === 8 && u[1] === 1) {
      if (d.mode === 'pause' && d.spd > 0) return;
      if (d.mode === 'ended') Object.assign(d, { mode: 'idle', dist: 0, time: 0, tgt: 0 });
      else if (d.mode !== 'idle') d.mode = d.time > 0 || d.dist > 0 ? 'ended' : 'idle';
      setTimeout(() => handleStatus(2, 1), 40);
    }
    setTimeout(() => { log('← demo reply 80 ' + hexBytes([op, code])); handleCP(op, code); }, 20);
  };
  setInterval(() => {
    const goal = d.mode === 'run' ? d.tgt : 0, step = (a, b, m) => a + Math.sign(b - a) * Math.min(Math.abs(b - a), m);
    d.spd = step(d.spd, goal, 0.8); d.inc = step(d.inc, d.tinc, 0.5);
    d.dist += d.spd / 3.6 * 0.5 * SPEEDUP; if (d.mode === 'run') d.time += 0.5 * SPEEDUP;
    if (d.pauseDue && d.spd === 0) { d.pauseDue = false; handleStatus(2, 2); }
    handleData({ spd: d.spd, inc: d.inc, dist: Math.round(d.dist), time: Math.round(d.time) });
  }, 500);
  Object.assign(range, { spMin: 0.5, spMax: 10, incMin: 0, incMax: 12, incStep: 0.5, known: true });
  link.connected = true; $('connect').hidden = true;
  setState('Demo treadmill' + (SPEEDUP > 1 ? ' · ' + SPEEDUP + '× clock' : '')); log('Demo treadmill connected');
  $('feat').textContent = 'Demo mode — simulated treadmill, no Bluetooth.';
  renderSetup();
}

/* ───────── Control point queue ─────────
   GATT allows one operation at a time, so commands are sent strictly one by one,
   each waiting for its `80 <op> <result>` indication. STOP jumps the queue. */
let cpQueue = [], cpBusy = false, cpWaiter = null, cpCurrent = null;
const cpSent = {};                               // op code → when this page last wrote it
/* The F50 sometimes swallows a command without answering (seen on Request control, Stop,
   Pause and Start), so a silent command is sent again, up to `tries` times. */
function cp(bytes, label, urgent = false, tries = 3) {
  return new Promise(resolve => {
    const job = { bytes, label, resolve, urgent, tries };
    if (urgent) {
      cpQueue.forEach(j => j.resolve({ ok: false, code: 0, dropped: true }));
      cpQueue = [job];
      if (cpCurrent) cpCurrent.cancelled = true;   // stop retrying whatever was in flight
      if (cpWaiter) cpWaiter.res(null);
    } else cpQueue.push(job);
    pump();
  });
}
async function pump() {
  if (cpBusy) return; cpBusy = true;
  while (cpQueue.length) { const job = cpQueue.shift(); cpCurrent = job; job.resolve(await sendCP(job)); }
  cpCurrent = null; cpBusy = false;
}
async function sendCP(job) {
  let r = { ok: false, code: 0 };
  for (let n = 1; n <= job.tries && !job.cancelled; n++) {
    r = await sendOnce(job, n);
    if (r.ok || r.code || r.fatal) return r;       // answered (yes or no), or no link at all
    if (r.error && !job.urgent) return r;          // a failed write is only retried for STOP
  }
  return r;
}
async function sendOnce(job, n) {
  if (!link.connected) { log('✗ not connected: ' + job.label); return { ok: false, code: 0, error: 'not connected', fatal: true }; }
  log('→ ' + job.label + (n > 1 ? ' (try ' + n + ')' : '') + '  ' + hexBytes(job.bytes));
  cpSent[job.bytes[0]] = performance.now();
  const reply = new Promise(res => { cpWaiter = { op: job.bytes[0], p: job.bytes[1], res }; setTimeout(() => res(null), 1500); });
  try { await link.write(new Uint8Array(job.bytes)); }
  catch (e) { log('Write error: ' + errText(e)); cpWaiter = null; return { ok: false, code: 0, error: errText(e) }; }
  const code = await reply; cpWaiter = null;
  if (code == null) { log('  (no reply to ' + job.label + ')'); return { ok: false, code: 0 }; }
  return { ok: code === 1, code };
}
/* Apps on one phone or tablet share a single Bluetooth link to the treadmill, so replies to SOLE+'s commands arrive here too.
   A reply to something this page did not send is marked, which shows what the other app is doing. */
function handleCP(op, code) {
  const mine = cpWaiter && cpWaiter.op === op, late = !mine && performance.now() - (cpSent[op] ?? -1e9) < 4000;
  log('  ' + (OPS[op] || 'op 0x' + op.toString(16)) + ': ' + (RES[code] || 'code ' + code) + (mine ? '' : late ? '  (late reply)' : '  (NOT sent by this page — something else is commanding the treadmill)'));
  if (mine) cpWaiter.res(code);
}
const why = r => r.error || RES[r.code] || 'no reply';

/* FTMS says target speed is in 0.01 km/h, and the F50 *reports* speed that way — but with its console
   in miles it reads the target as 0.01 mph (measured: raw 190 gave a 1.9 mph belt, raw 260 gave 2.6 mph).
   So by default the raw value is mph × 100; the setting switches to spec km/h for a console set to km. */
const speedRaw = mph => S.units === 'mph' ? Math.round(mph * 10) * 10 : Math.round(mph * KMH * 100 / range.spStep) * range.spStep;
const rawToMph = raw => S.units === 'mph' ? raw / 100 : raw / 100 / KMH;

/* Every speed command goes through here, so the safety cap cannot be bypassed. */
function sendSpeed(mph) {
  if (!(mph > 0)) return null;
  if (mph > S.cap + 1e-9) { log('Blocked: ' + mph + ' mph is above the safety cap of ' + S.cap + ' mph'); return null; }
  // Whole steps of the treadmill's own km/h increment. Sent once: the F50 often acts on a command
  // without answering, and every accepted command beeps, so blind retries just make noise.
  const v = speedRaw(mph);
  return regain(() => cp([0x02, ...le16(v)], 'Set speed ' + mph.toFixed(1) + ' mph (raw ' + v + ', read as ' + S.units + ')', false, 1));
}
function sendIncline(pct) {
  return regain(() => cp([0x03, ...le16(Math.round(pct * 10) & 0xFFFF)], 'Set incline ' + pct.toFixed(1) + '%', false, 1));
}
/* "Control not permitted" means something else took control (SOLE+ starting its own session, or a console reset):
   ask for it back and send the command once more. */
async function regain(send) {
  const r = await send();
  if (r.code !== 5 || !link.connected) return r;
  log('Control was taken away — asking for it back');
  const rc = await cp([0x00], 'Request control', false, 1);
  return rc.ok || !rc.code ? send() : r;
}
const fullStop = label => cp([0x08, 0x01], label, true).then(r => { if (r.ok) live.con = 'stop'; return r; });

/* Start or resume the belt. What Start does depends on what the console is holding (F50 log, 2026-12-23, 11 starts):
   · cleared console (clock 0:00)     → a fresh start at 0.5 mph (3 of 3);
   · a workout ended by Stop          → Start is acknowledged, or not answered, and nothing happens (4 of 4);
   · a workout paused moments ago     → Start resumes it at its old speed and incline (3 of 3; once that was 2.8 mph and 3%
                                        from the console's own workout when the program wanted 1.0 and 0);
   · a pause left for 2.5 minutes     → no answer to Start.
   Stop works like the console's STOP key: the first one ends a paused workout, the next one clears the display (seen twice).
   Reset is no use: "operation failed" while paused, no answer otherwise.
   So a held workout this app did not just pause is ended and cleared with Stop, belt at a standstill, before Start; and unless
   the console's clock and distance then read zero, Start is NOT sent, so a resume can never bypass the speed cap. */
let clearAt = -1e9;                                  // when a clearing Stop last went out: its status reports are not a user stop
const leftover = () => live.spd === 0 && (live.time > 0 || live.dist > 0);
async function clearConsole() {
  log('The console is holding a workout — sending Stop until it clears (the first ends it, the next clears it)');
  if (W.state === 'arming') { W.note = 'Clearing the last workout off the console…'; render(); }
  for (let n = 1; n <= 3 && leftover(); n++) {
    clearAt = performance.now();
    await cp([0x08, 0x01], 'Stop (clearing the console, ' + n + ')', false, 2);
    clearAt = performance.now();
    for (let i = 0; i < 12 && leftover(); i++) await sleep(250);
  }
  const ok = !leftover();
  log(ok ? 'Console cleared' : 'The console did not clear (' + consoleText() + ')');
  if (ok) live.con = null;
  return ok;
}
async function startBelt(label, fresh) {
  log('Console before ' + label + ': ' + consoleText());
  const clearFirst = async () => {
    if (!(await clearConsole())) return false;
    await cp([0x00], 'Request control', false, 1);
    if (!fresh) W.noOdo = true;                      // the console's distance restarts from zero
    return true;
  };
  const own = !fresh && live.con !== 'stop';         // a pause this app made, still resumable
  if (leftover() && !own && !(await clearFirst())) return { ok: false, code: 0, held: true };
  let r = await cp([0x07], label);
  if (r.code === 5) { await cp([0x00], 'Request control', false, 1); r = await cp([0x07], label); }
  if (!r.ok && !r.code && !r.error && own && leftover() && W.state === 'paused') {
    log('No answer to ' + label + ' — the pause has probably run out');
    if (!(await clearFirst())) return { ok: false, code: 0, held: true };
    r = await cp([0x07], label);
  }
  return r;
}

/* ───────── Workout engine ─────────
   states: idle → arming → (waiting) → running ⇄ paused → done → idle */
const W = { state: 'idle', segs: [], name: '', idx: -1, elapsed: 0, last: 0, total: 0, planned: 0, skips: 0, dist0: null, distInt: 0, sent: {}, startedAt: null, note: '', summary: '', chk: 0, chkSpd: null, chkInc: null, resends: 0, tr: [], trAt: -1, chartKey: '' };
const active = () => ['arming', 'waiting', 'running', 'paused'].includes(W.state);
let wake = null;
async function wakeOn() { try { wake = await navigator.wakeLock?.request('screen'); } catch { /* unsupported */ } }
function wakeOff() { try { wake?.release(); } catch { /* already released */ } wake = null; }
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && active()) wakeOn(); });

function segIndex(sec) {
  let t = 0;
  for (let i = 0; i < W.segs.length; i++) { t += W.segs[i].dur; if (sec < t) return i; }
  return W.segs.length - 1;
}
const segEnd = i => W.segs.slice(0, i + 1).reduce((a, s) => a + s.dur, 0);
const segStart = i => i > 0 ? segEnd(i - 1) : 0;

async function startWorkout() {
  if (active()) return;
  if (!link.connected) { alertMsg('Connect to the treadmill first.'); return; }
  const segs = buildSegments(S.program);
  if (!segs.length) { alertMsg('This workout has no segments yet.'); return; }
  Object.assign(W, { state: 'arming', segs, name: programName(S.program), idx: -1, elapsed: 0, total: segs.reduce((a, s) => a + s.dur, 0), skips: 0, dist0: null, distInt: 0, noOdo: false, go: null, sent: {}, fastWarned: false, tr: [], trAt: -1, chartKey: '', startedAt: new Date(), note: 'Asking the treadmill for control…' });
  W.planned = W.total;
  clearAlert(); render();
  const rc = await cp([0x00], 'Request control', false, 1);
  if (W.state !== 'arming') return;
  // Only an explicit refusal or a failed write stops here; a missing reply is not proof the command was ignored.
  if (!rc.ok && (rc.code || rc.error)) { W.state = 'idle'; alertMsg('The treadmill refused remote control (' + why(rc) + '). See the Diagnostics tab.'); render(); return; }
  if (!rc.ok) log('No reply to Request control — carrying on anyway');
  const st = await startBelt('Start', true);
  if (W.state !== 'arming') return;
  if (st.ok) begin();
  else if (st.held) {
    W.state = 'idle';
    alertMsg('Nothing was started. The console is still holding a workout (' + fmtTime(live.time || 0) + ' on its clock), and Start would carry that one on at its old speed. Press STOP on the treadmill console until its display clears, then tap Start workout.');
    render();
  }
  else { W.state = 'waiting'; W.note = 'Press START on the treadmill console — the program takes over once the belt moves.'; render(); }
}
/* The F50 ignores speed and incline sent between Start and the belt actually moving (3 of 3 on 2026-12-23: no reply or
   "code 0", and the belt sat at the wrong speed until the 12 s safety net sent them again). So the first targets wait for
   the belt, and go out the moment it moves (see health). */
function begin() {
  W.state = 'running'; W.note = ''; W.last = performance.now();
  wakeOn();
  W.idx = Math.max(W.idx, 0);
  if (live.spd > 0) { W.go = null; applySegment(W.idx, true); }
  else { W.go = { t: W.last, elapsed: W.elapsed }; W.chk = W.last; log('Start accepted — waiting for the belt to move before sending speed and incline'); }
  render();
}
const measured = () => (live.spd == null ? '?' : (live.spd / KMH).toFixed(2)) + ' mph, ' + (live.inc == null ? '?' : live.inc.toFixed(1)) + '%';
function applySegment(i, force = false) {
  W.idx = i; const s = W.segs[i];
  W.chk = performance.now(); W.chkSpd = W.chkInc = null; W.resends = 0;
  log('Segment ' + (i + 1) + (s.tag ? ' (' + s.tag + ')' : '') + ': target ' + s.mph.toFixed(1) + ' mph, ' + s.inc.toFixed(1) + '% (now ' + measured() + ')');
  // Skip a target the treadmill is already sitting at (it rejects a no-change incline and beeps for the rest).
  const spdThere = live.spd != null && Math.abs(live.spd / KMH - s.mph) < 0.06;
  const incThere = live.inc != null && Math.abs(live.inc - s.inc) < 0.05;
  if ((force || W.sent.mph !== s.mph) && !spdThere) sendSpeed(s.mph);
  if ((force || W.sent.inc !== s.inc) && !incThere) sendIncline(s.inc);
  W.sent.mph = s.mph; W.sent.inc = s.inc;
}
function setPaused(note) { W.state = 'paused'; W.note = note || 'Paused'; render(); }

/* The big red button. It always stops the belt. While a program is running it pauses, so the program can
   be resumed: Pause first, then a full Stop if the treadmill does not confirm it, or if the belt has not
   slowed 4 s after the press. In every other state it sends Stop straight away. */
let haltN = 0;
async function halt() {
  const n = ++haltN, stop = () => fullStop('STOP');
  const fresh = W.state === 'arming' || (W.state === 'waiting' && !W.elapsed);   // nothing done yet: cancel the start
  if (!link.connected) {
    alertMsg('Not connected — use STOP on the treadmill console.', true);
    if (fresh) finish('Stopped', false);
    return;
  }
  if (W.state !== 'running') {
    stop();
    if (fresh) finish('Stopped', false); else if (W.state === 'waiting') setPaused('Paused');
    return;
  }
  const s0 = live.spd;
  setPaused('Paused');
  setTimeout(() => {
    if (n !== haltN || W.state !== 'paused' || !link.connected || s0 == null || !(live.spd > 0.5 && live.spd > s0 - 0.5)) return;
    haltN++;                                         // this Stop replaces the "not confirmed" one below
    log('Belt still at ' + (live.spd / KMH).toFixed(2) + ' mph 4 s after Pause — sending Stop'); stop();
    alertMsg('The belt has not slowed. Use STOP on the treadmill console or pull the safety key.', true);
  }, 4000);
  const r = await cp([0x08, 0x02], 'Pause', true);
  if (r.ok && live.con === 'run') live.con = 'pause';          // acknowledged without a status message
  if (n === haltN && !r.ok) { log('Pause not confirmed (' + why(r) + ') — sending Stop'); stop(); }
}
async function resume() {
  if (W.state !== 'paused') return;
  if (!link.connected) { alertMsg('Not connected. Tap Connect first.'); return; }
  haltN++;                                           // a late Stop from the pause before this must not fire now
  const r = await startBelt('Resume', false);
  if (W.state !== 'paused') return;
  if (r.ok) { clearAlert(); begin(); }
  else if (r.held) {
    W.state = 'waiting'; W.note = 'Press STOP on the treadmill console until it clears, then START — the program takes over once the belt moves.';
    alertMsg('The console is still holding the stopped workout and did not clear. Press STOP on the console until its display clears, then press its START. The program carries on from where it paused.');
    render();
  }
  else { W.state = 'waiting'; W.note = 'Press START on the treadmill console to continue.'; render(); }
}

/* Skip: leave the current segment now. The rest of the warm-up goes in one tap. The plan is cut rather than
   the clock jumped, so time, distance and the chart stay true to what was actually done. */
function skip() {
  if (W.state !== 'running' && W.state !== 'paused') return;
  let i = Math.max(W.idx, 0), end = i + 1;
  const cur = W.segs[i], done = W.elapsed / 1000 - segStart(i);
  if (cur.warm) while (W.segs[end]?.warm) end++;
  log('Skip: leaving ' + (cur.tag || 'segment ' + (i + 1)) + ' after ' + fmtTime(done) + ' of ' + fmtTime(cur.dur));
  if (done >= 1) { cur.dur = done; W.segs.splice(i + 1, end - i - 1); i++; }
  else W.segs.splice(i, end - i);
  W.total = segEnd(W.segs.length - 1); W.skips++; W.chartKey = '';
  if (i >= W.segs.length) { finish('Finished early', true); return; }
  if (W.state === 'running') applySegment(i); else W.idx = i;   // while paused the new targets go out on Resume
  render();
}
const distance = () => (!W.noOdo && live.dist != null && W.dist0 != null && live.dist >= W.dist0) ? live.dist - W.dist0 : W.distInt;

function finish(reason, sendStop) {
  if (!active()) return;
  const wasMoving = W.elapsed > 0;
  W.state = 'done';
  if (sendStop) fullStop('Stop');
  wakeOff();
  const sec = W.elapsed / 1000, mi = distance() / M_PER_MI, avg = sec > 0 ? mi / (sec / 3600) : 0;
  const d = W.startedAt;
  W.summary = [
    'F50 workout — ' + W.name,
    d.toLocaleDateString() + ' ' + d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
    'Result:    ' + reason + (reason === 'Completed' ? '' : ' at ' + fmtTime(sec) + ' of ' + fmtTime(W.planned)) + (W.skips ? ' · skipped ahead ' + W.skips + '×' : ''),
    'Duration:  ' + fmtTime(sec),
    'Distance:  ' + mi.toFixed(2) + ' mi',
    'Avg speed: ' + avg.toFixed(1) + ' mph'
  ].join('\n');
  if (wasMoving) {
    const h = store.get('history', []);
    h.unshift({ t: d.getTime(), name: W.name, sec: Math.round(sec), mi: +mi.toFixed(2), reason });
    store.set('history', h.slice(0, 50));
  }
  render();
}

function handleData(d) {
  link.rx = performance.now();
  if (stall) {
    const s = Math.round((link.rx - stall.from) / 1000); stall = null;
    log('Treadmill data is back after ' + s + ' s of silence');
    if (W.state === 'running') alertMsg('Treadmill data is back after ' + s + ' s.');
  }
  Object.assign(live, d);
  if (active() && W.dist0 == null && d.dist != null && W.state !== 'arming') W.dist0 = d.dist;
  if (W.state === 'waiting' && d.spd > 0) { clearAlert(); begin(); }
  if (d.spd != null) $('spd').textContent = (d.spd / KMH).toFixed(1);
  if (d.inc != null) $('inc').textContent = d.inc.toFixed(1);
}
function handleStatus(op, param, dv) {
  let s = '  ' + (ST[op] || 'status 0x' + op.toString(16));
  if (op === 2) s += param === 1 ? ' (stop)' : ' (pause)';
  if (op === 5 && dv?.byteLength >= 3) s += ' to ' + (dv.getUint16(1, true) / 100).toFixed(2) + ' km/h';
  if (op === 6 && dv?.byteLength >= 3) s += ' to ' + (dv.getInt16(1, true) / 10).toFixed(1) + '%';
  log(s);
  // The F50 often sends the status change but not the control-point reply (seen on Start and Stop).
  // The status proves the command worked, so it settles the wait and saves the repeat sends. A "paused" report does not
  // settle a full Stop: it can be the late report of the pause before it (it comes when the belt has stopped, about 2 s on).
  if (cpWaiter && ((op === 4 && cpWaiter.op === 7) || (op === 2 && cpWaiter.op === 8 && (cpWaiter.p !== 1 || param === 1)))) { log('  (status counts as the reply)'); cpWaiter.res(1); }
  // The F50 reports a full stop (02 01) even when asked to pause, so the two cannot be told apart: a stop
  // from any source (this app, SOLE+, the console) pauses a program that is under way. End workout ends it.
  if (op === 1) live.con = 'reset'; else if (op === 2) live.con = param === 1 ? 'stop' : 'pause'; else if (op === 3) live.con = 'stop'; else if (op === 4) live.con = 'run';
  if (op === 2) {
    // A stop reported while this app is clearing the console, before the belt has moved, is that clearing and not someone stopping.
    if (active() && performance.now() - clearAt < 6000 && !(live.spd > 0)) log('  (from clearing the console — not treated as a stop)');
    else if (W.state === 'running' || (W.state === 'waiting' && W.elapsed)) setPaused('Paused');
    else if (W.state !== 'paused') finish('Stopped', false);
  }
  else if (op === 3) { if (active()) alertMsg('Safety key pulled — workout ended.', true); finish('Safety key pulled', false); }
  else if (op === 4) {
    if (W.state === 'waiting' || W.state === 'paused') { clearAlert(); begin(); }
  } else if (op === 0xFF && active() && performance.now() - clearAt > 3000) {
    alertMsg('The treadmill took back control. Trying to regain it — the belt keeps its current speed.', true);
    cp([0x00], 'Request control').then(r => { if (r.ok && W.state === 'running') { clearAlert(); applySegment(W.idx, true); } });
  }
}

/* Safety net for a command the treadmill really did lose: if the belt or ramp is clearly off target
   and has not moved for 6 s, send the target again — at most 3 times per segment. */
function watchdog(now) {
  W.chk = now; const s = W.segs[W.idx];
  if (live.spd != null) {
    const m = live.spd / KMH;
    if (Math.abs(m - s.mph) > 0.25 && W.chkSpd != null && Math.abs(m - W.chkSpd) < 0.05 && W.resends < 3) { W.resends++; log('Belt is at ' + m.toFixed(2) + ' mph, not moving toward ' + s.mph.toFixed(1) + ' — sending speed again (' + W.resends + '/3)'); sendSpeed(s.mph); }
    else if (m > s.mph + 0.4 && W.chkSpd != null && Math.abs(m - W.chkSpd) < 0.05 && W.resends >= 3 && !W.fastWarned) {
      W.fastWarned = true;
      alertMsg('The belt is running at ' + m.toFixed(1) + ' mph but the program asked for ' + s.mph.toFixed(1) + '. Slow it on the console, then check the speed-unit setting.', true);
    }
    W.chkSpd = m;
  }
  if (live.inc != null) {
    if (Math.abs(live.inc - s.inc) > 0.6 && W.chkInc != null && Math.abs(live.inc - W.chkInc) < 0.2 && W.resends < 3) { W.resends++; log('Incline is at ' + live.inc.toFixed(1) + '%, not moving toward ' + s.inc.toFixed(1) + '% — sending incline again (' + W.resends + '/3)'); sendIncline(s.inc); }
    W.chkInc = live.inc;
  }
}

/* Health check, 4 times a second. It leaves three kinds of evidence in the saved log:
   · a gap in the timer itself → the page was frozen or suspended;
   · a heartbeat in storage → after a reload, when the previous page was last alive and in what state;
   · silence from the treadmill while the belt runs → a Bluetooth link that died without telling the browser.
   Silence is also shown loudly, and after 20 s the link is dropped and reopened, which is what a reload did by hand. */
const stateText = () => 'workout ' + W.state + ', ' + (link.connected ? 'connected' : 'not connected');
let tickAt = performance.now(), beatAt = 0, watchFrom = 0, stall = null;
function health(now) {
  const gap = now - tickAt; tickAt = now;
  if (gap > 3000) {
    log('Page did not run for ' + (gap / 1000).toFixed(1) + ' s (frozen or suspended; ' + stateText() + ')'); watchFrom = now;
    if (W.go) W.go.t = now;
    if (gap > 10000 && W.state === 'running') alertMsg('This page was off screen for ' + fmtTime(gap / 1000) + '. The program cannot change speed or incline while Bluefy is in the background, so the belt held its last setting. The program has now moved on to where it should be.');
  }
  // A Start the treadmill acknowledged is not proof the belt started. No movement within 12 s:
  // say so and go back to paused. Resume clears the console and tries again; the app never sends Start again by itself.
  if (W.go) {
    if (W.state !== 'running') W.go = null;
    else if (live.spd > 0) { W.go = null; live.con = 'run'; log('Belt is moving — sending speed and incline'); applySegment(W.idx, true); }
    else if (now - W.go.t > 12000) {
      log('Start was acknowledged ' + Math.round((now - W.go.t) / 1000) + ' s ago but the belt has not moved (' + consoleText() + ')');
      W.elapsed = W.go.elapsed; W.tr = W.tr.filter(p => p[0] <= W.elapsed / 1000); W.trAt = Math.floor(W.elapsed / 1000) - 1; W.chartKey = ''; W.go = null;
      live.con = 'stop';                             // a Start that does nothing means the console is holding an ended workout
      setPaused('Belt did not start');
      alertMsg('The treadmill accepted Start but the belt has not moved. Tap Resume to clear the console and try again, or press START on the console.', true);
      render();
    }
  }
  if (now - beatAt > 2000) {
    beatAt = now;
    store.set('beat', { t: Date.now(), st: W.state, conn: link.connected, rx: link.rx ? Math.round((now - link.rx) / 1000) : null });
  }
  if (!link.connected || W.state !== 'running' || document.visibilityState === 'hidden') { watchFrom = now; stall = null; return; }
  const from = Math.max(link.rx || 0, watchFrom), quiet = now - from, g = link.dev && link.dev.gatt;
  if (quiet > 6000 && !stall) {
    stall = { from, kicked: false };
    log('No data from the treadmill for ' + Math.round(quiet / 1000) + ' s — the browser says the link is ' + (!g || g.connected ? 'still connected' : 'DISCONNECTED'));
    if (g && !g.connected) { onDisconnect(); return; }            // the browser knew, but never sent the event
    alertMsg('No data from the treadmill for ' + Math.round(quiet / 1000) + ' s. The Bluetooth link may have dropped silently. The belt keeps its last speed — use STOP on the treadmill console if you need to stop.', true);
  } else if (stall && !stall.kicked && quiet > 20000 && g) {
    stall.kicked = true;
    log('Still no data after ' + Math.round(quiet / 1000) + ' s — dropping the link and reconnecting');
    try { g.disconnect(); } catch (e) { log('  disconnect failed: ' + errText(e)); }
    setTimeout(() => { if (link.connected) { log('  no disconnect event from the browser — treating the link as lost'); onDisconnect(); } }, 800);
  }
}

function tick() {
  health(performance.now());
  if (W.state === 'running') {
    const now = performance.now(), dt = (now - W.last) * SPEEDUP; W.last = now;
    W.elapsed += dt;
    if (live.spd != null) W.distInt += live.spd / 3.6 * dt / 1000;
    if (W.elapsed >= W.total * 1000) { W.elapsed = W.total * 1000; finish('Completed', true); return; }
    sample();
    const i = Math.max(segIndex(W.elapsed / 1000), W.idx);      // never back: a skip can leave the clock on a boundary
    if (i !== W.idx) applySegment(i);
    else if (!W.go && now - W.chk > 6000) watchdog(now);
  }
  renderRun();
}
setInterval(tick, 250);

/* ───────── Rendering ───────── */
/* Chart geometry, shared by the program bars and the live trace so both use one scale. */
const CH = 100;
function chartScale(segs) {
  const total = segs.reduce((a, s) => a + s.dur, 0) || 1;
  const maxS = Math.max(...segs.map(s => s.mph), 1), maxI = Math.max(...segs.map(s => s.inc), 4);
  return { total, x: sec => sec / total * 1000, ySp: mph => Math.max(1, CH - mph / maxS * (CH - 6)), yIn: inc => Math.max(1, CH - inc / maxI * (CH - 10) - 2), hSp: mph => Math.max(4, mph / maxS * (CH - 6)) };
}
/* One point of measured speed and incline per second of workout time. Raw values, because a skip
   shortens the plan and so changes the chart's time scale. */
function sample() {
  const sec = W.elapsed / 1000, n = Math.floor(sec);
  if (n <= W.trAt || live.spd == null) return;
  W.trAt = n; W.tr.push([sec, live.spd / KMH, live.inc]);
}
function chartSVG(segs, cur = -1, posSec = null, trace = null) {
  const c = chartScale(segs), H = CH;
  let x = 0, bars = '', pts = '';
  segs.forEach((s, i) => {
    const w = s.dur / c.total * 1000, h = c.hSp(s.mph), y = c.yIn(s.inc);
    bars += `<rect class="bar${i < cur ? ' done' : i === cur ? ' cur' : ''}" x="${(x + 1).toFixed(1)}" y="${(H - h).toFixed(1)}" width="${Math.max(1, w - 2).toFixed(1)}" height="${h.toFixed(1)}" rx="2"/>`;
    pts += `${x.toFixed(1)},${y.toFixed(1)} ${(x + w).toFixed(1)},${y.toFixed(1)} `;
    x += w;
  });
  const pos = posSec == null ? '' : `<line class="pos" x1="${c.x(posSec).toFixed(1)}" x2="${c.x(posSec).toFixed(1)}" y1="0" y2="${H}"/>`;
  let trS = '', trI = '';
  for (const [t, mph, inc] of trace || []) {
    const px = c.x(t).toFixed(1);
    trS += px + ',' + c.ySp(mph).toFixed(1) + ' ';
    if (inc != null) trI += px + ',' + c.yIn(inc).toFixed(1) + ' ';
  }
  const tr = trace ? `<polyline class="tr in" points="${trI}"/><polyline class="tr sp" points="${trS}"/>` : '';
  return `<svg viewBox="0 0 1000 ${H}" preserveAspectRatio="none" role="img" aria-label="Speed and incline profile">${bars}<polyline class="incl${trace ? ' plan' : ''}" points="${pts}"/>${tr}${pos}</svg>`;
}

function renderSetup() {
  const chips = $('chips'); chips.innerHTML = '';
  const ids = [...Object.keys(PROGRAMS), ...S.custom.map(c => 'C:' + c.name)];
  if (!ids.includes(S.program)) S.program = 'P1';
  for (const id of ids) {
    const b = document.createElement('button');
    b.textContent = PROGRAMS[id] ? id : id.slice(2);
    if (!PROGRAMS[id]) b.className = 'custom';
    b.setAttribute('aria-pressed', id === S.program);
    b.onclick = () => { S.program = id; save('program'); const c = customOf(id); if (c) { $('cName').value = c.name; $('cText').value = c.text; } renderSetup(); };
    chips.appendChild(b);
  }
  const builtin = !!PROGRAMS[S.program];
  S.max = Math.min(S.max, S.cap);
  if (builtin) S.minutes = Math.max(S.minutes, minMinutes(S.rounds));
  $('max').value = S.max; $('max').max = S.cap; $('minutes').value = S.minutes; $('minutes').min = minMinutes(S.rounds); $('rounds').value = S.rounds; $('cap').value = S.cap; $('ppl').value = S.ppl; $('units').value = S.units;
  const segs = buildSegments(S.program), scaled = segs.filter(g => g.pct != null).length;
  $('minutes').disabled = $('rounds').disabled = !builtin;
  $('max').disabled = !builtin && !scaled;                      // max speed matters to a custom workout only if it has % speeds
  $('progNote').textContent = builtin ? NOTES[S.program] : 'Custom workout' + (!segs.length ? '' : scaled === segs.length ? ' · speeds scale with max speed' : scaled ? ' · ' + scaled + ' of ' + segs.length + ' speeds scale with max speed' : ' · fixed speeds');
  $('chartSetup').innerHTML = segs.length ? chartSVG(segs) : '';
  const total = segs.reduce((a, s) => a + s.dur, 0);
  $('progStats').textContent = segs.length
    ? fmtTime(total) + ' · ' + (builtin ? '3:00 warm-up, ' + (S.rounds > 1 ? S.rounds + ' × ' : '') + WORK + ' segments of ' + fmtTime(segs[3].dur) + ', 3:00 cool-down' : segs.length + ' segments') + ' · ' + Math.min(...segs.map(s => s.mph)).toFixed(1) + '–' + Math.max(...segs.map(s => s.mph)).toFixed(1) + ' mph · incline to ' + Math.max(...segs.map(s => s.inc)).toFixed(1) + '%'
    : 'No valid segments.';
  const h = store.get('history', []);
  $('histBox').hidden = !h.length;
  $('hist').innerHTML = '';
  for (const r of h.slice(0, 10)) {
    const div = document.createElement('div');
    div.textContent = new Date(r.t).toLocaleDateString() + '  ' + fmtTime(r.sec) + '  ' + r.mi.toFixed(2) + ' mi  ' + r.name.split(' — ')[0] + (r.reason === 'Completed' ? '' : '  (' + r.reason.toLowerCase() + ')');
    $('hist').appendChild(div);
  }
}

const tgt = s => s ? s.mph.toFixed(1) + ' mph · ' + s.inc.toFixed(1) + '%' : 'Finish';
function renderRun() {
  if (!active()) return;
  const sec = W.elapsed / 1000, i = Math.max(W.idx, 0);
  $('time').textContent = fmtTime(sec);
  $('timeSub').textContent = fmtTime(W.total - sec) + ' left';
  $('dist').textContent = (distance() / M_PER_MI).toFixed(2);
  $('segNo').textContent = W.segs[i].tag || 'Segment ' + (i + 1) + ' of ' + W.segs.length;
  $('countdown').textContent = fmtTime(segEnd(i) - sec);
  $('nowT').textContent = tgt(W.segs[i]); $('nextT').textContent = tgt(W.segs[i + 1]);
  const key = Math.floor(sec) + ':' + i;                 // redraw once a second, not on every tick
  if (key !== W.chartKey) { W.chartKey = key; $('chartRun').innerHTML = chartSVG(W.segs, i, sec, W.tr); }
  const sk = W.segs[i].warm ? 'Skip warm-up' : i >= W.segs.length - 1 ? 'Finish now' : 'Skip segment';
  if ($('skip').textContent !== sk) $('skip').textContent = sk;
}
function render() {
  $('setup').hidden = W.state !== 'idle';
  $('run').hidden = !active();
  $('summary').hidden = W.state !== 'done';
  $('histBox').hidden = W.state !== 'idle' || !store.get('history', []).length;
  if (W.state === 'idle') renderSetup();
  if (active()) {
    $('runName').textContent = W.name; $('runNote').textContent = W.note; $('runNote').hidden = !W.note;
    const paused = W.state === 'paused';
    $('resume').hidden = $('end').hidden = !paused;
    $('skip').disabled = !paused && W.state !== 'running';
    renderRun();
  }
  // The red button pauses a running program and is a plain Stop at every other time.
  const pz = W.state === 'running';
  $('stop').textContent = pz ? 'PAUSE' : 'STOP'; $('stop').setAttribute('aria-label', pz ? 'Pause the workout and stop the belt' : 'Stop the belt');
  if (W.state === 'done') { $('sumText').textContent = W.summary; $('chartSum').innerHTML = W.segs.length ? chartSVG(W.segs, W.elapsed >= W.total * 1000 ? W.segs.length : W.idx, W.elapsed / 1000, W.tr) : ''; }
  renderGuide();
}

/* ───────── Wiring ───────── */
$('connect').onclick = connectTap;
$('release').onclick = release;
// Start over: if this page holds the link, let go again and wait for SOLE+; otherwise back to step 1.
$('gReset').onclick = () => {
  if (active()) return;
  G.msg = ''; G.busy = false;
  if (link.connected) { G.step = 2; store.set('guide', Date.now()); release(); } else { G.step = 0; store.set('guide', 0); }
  renderGuide();
};
$('stop').onclick = halt;
$('alertClose').onclick = clearAlert;
$('go').onclick = async () => { if (!link.connected) { await connectTap(); if (!DEMO) return; } if (link.connected) startWorkout(); };
$('resume').onclick = resume;
$('skip').onclick = skip;
$('end').onclick = () => finish('Ended early', link.connected);
$('sumCopy').onclick = async () => { try { await navigator.clipboard.writeText(W.summary); $('sumCopy').textContent = 'Copied'; } catch { $('sumCopy').textContent = 'Select the text to copy'; } };
$('sumDone').onclick = () => { W.state = 'idle'; $('sumCopy').textContent = 'Copy'; $('time').textContent = '0:00'; $('timeSub').textContent = 'elapsed'; $('dist').textContent = '0.00'; render(); };

const num = (id, lo, hi, fallback) => { const v = parseFloat($(id).value); return isNaN(v) ? fallback : Math.max(lo, Math.min(hi, v)); };
$('max').onchange = () => { S.max = num('max', 0.5, S.cap, S.max); save('max'); renderSetup(); };
$('minutes').onchange = () => { S.minutes = Math.round(num('minutes', minMinutes(S.rounds), 240, S.minutes)); save('minutes'); renderSetup(); };
$('rounds').onchange = () => { S.rounds = Math.max(1, Math.min(4, parseInt($('rounds').value) || 1)); save('rounds'); renderSetup(); save('minutes'); };
$('cap').onchange = () => { S.cap = num('cap', 1, 10, S.cap); save('cap'); S.max = Math.min(S.max, S.cap); save('max'); renderSetup(); };
$('units').onchange = () => { S.units = $('units').value === 'kmh' ? 'kmh' : 'mph'; save('units'); };
$('ppl').onchange = () => { S.ppl = num('ppl', 0.1, 3, S.ppl); S.pplUser = true; save('ppl'); save('pplUser'); renderSetup(); };

$('cSave').onclick = () => {
  const name = $('cName').value.trim(), text = $('cText').value;
  if (!name) { alertMsg('Give the workout a name.'); return; }
  if (!parseCustom(text).length) { alertMsg('No valid lines. Use: minutes, speed, incline % — for example "2 80% 1" (80% of max speed) or "2 3.5 1" (3.5 mph).'); return; }
  S.custom = S.custom.filter(c => c.name !== name).concat({ name, text }); save('custom');
  S.program = 'C:' + name; save('program'); clearAlert(); renderSetup();
};
$('cDel').onclick = () => { const name = $('cName').value.trim(); S.custom = S.custom.filter(c => c.name !== name); save('custom'); renderSetup(); };

const tab = d => { $('viewW').hidden = d; $('viewD').hidden = !d; $('tabW').setAttribute('aria-selected', !d); $('tabD').setAttribute('aria-selected', d); };
$('tabW').onclick = () => tab(false); $('tabD').onclick = () => tab(true);

/* Diagnostics */
$('req').onclick = () => cp([0x00], 'Request control');
$('start').onclick = () => cp([0x07], 'Start/resume');
$('mpause').onclick = () => cp([0x08, 0x02], 'Pause');
$('reset').onclick = () => cp([0x01], 'Reset');
$('setsp').onclick = () => { const mph = parseFloat($('sp').value); if (!(mph > 0)) { log('Enter a speed first'); return; } sendSpeed(mph); };
$('setip').onclick = () => { const p = parseFloat($('ip').value); if (isNaN(p)) { log('Enter an incline first'); return; } sendIncline(p); };
$('rsend').onclick = async () => {
  const c = link.ch[$('rch').value]; if (!c) { log('Not connected'); return; }
  const parts = $('rhex').value.trim().split(/[\s,]+/).filter(Boolean);
  if (!parts.length || parts.some(p => !/^[0-9a-fA-F]{1,2}$/.test(p))) { log('Enter hex bytes like: 02 C8 00'); return; }
  const u = new Uint8Array(parts.map(p => parseInt(p, 16)));
  // Raw speed writes to the control point obey the safety cap too.
  if ($('rch').value === 'cp' && u[0] === 2 && u.length >= 3 && rawToMph(u[1] | u[2] << 8) > S.cap + 0.05) { log('Blocked: raw speed is above the safety cap of ' + S.cap + ' mph'); return; }
  log('→ raw ' + $('rch').selectedOptions[0].textContent + '  ' + hexBytes(u));
  try { await c.writeValueWithResponse(u); } catch { try { await c.writeValueWithoutResponse(u); log('(sent without response)'); } catch (e2) { log('Write error: ' + errText(e2)); } }
};
$('rread').onclick = async () => {
  const c = link.ch[$('rch').value]; if (!c) { log('Not connected'); return; }
  try { const v = await c.readValue(); log('read ' + $('rch').selectedOptions[0].textContent + '  ' + hexDV(v)); } catch (e) { log('Read error: ' + errText(e)); }
};
/* Copy log says on the page whether it worked. Both copy routes are started inside the tap (a browser may refuse either once the tap
   is over); if neither works the log text is left selected, and Share is the other way out where the browser has it. */
const LOG_NOTE = $('logNote').textContent;
let noteT = 0;
function logNote(btn, word, text, bad) {
  const b = $(btn), was = b.dataset.label || (b.dataset.label = b.textContent);
  b.textContent = word; $('logNote').textContent = text; $('logNote').classList.toggle('bad', !!bad);
  clearTimeout(noteT);
  noteT = setTimeout(() => { $('copy').textContent = $('copy').dataset.label || 'Copy log'; $('share').textContent = $('share').dataset.label || 'Share'; $('logNote').textContent = LOG_NOTE; $('logNote').classList.remove('bad'); }, bad ? 12000 : 5000);
  return was;
}
function copyOld(text) {
  const ta = document.createElement('textarea');
  ta.value = text; ta.readOnly = true; ta.style.cssText = 'position:fixed;top:0;left:0;width:1px;height:1px;opacity:0;font-size:16px';
  document.body.appendChild(ta);
  let ok = false;
  try { ta.focus(); ta.select(); ta.setSelectionRange(0, text.length); ok = document.execCommand('copy'); } catch { /* not allowed */ }
  ta.remove(); return ok;
}
$('copy').onclick = async () => {
  const n = logLines.length, text = logLines.join('\n');
  let api = 'not available', p = null;
  try { p = navigator.clipboard && navigator.clipboard.writeText(text); } catch (e) { api = 'refused: ' + errText(e); }
  const old = copyOld(text);
  if (p) { try { await p; api = 'ok'; } catch (e) { api = 'refused: ' + errText(e); } }
  if (api === 'ok' || old) {
    logNote('copy', 'Copied ✓', 'Copied ' + n + ' lines to the clipboard at ' + clock(Date.now()) + '.');
    log('Log copied: ' + n + ' lines (clipboard: ' + api + '; fallback copy: ' + (old ? 'ok' : 'refused') + ')');
    return;
  }
  log('Copy did not work (clipboard: ' + api + '; fallback copy: refused)');
  try { const r = document.createRange(); r.selectNodeContents($('log')); const sel = getSelection(); sel.removeAllRanges(); sel.addRange(r); } catch { /* selection not available */ }
  logNote('copy', 'Not copied', 'This browser blocked the copy. The log text is now selected: tap it and choose Copy' + (navigator.share ? ', or use Share.' : '.'), true);
};
$('share').hidden = !navigator.share;
$('share').onclick = async () => {
  try { await navigator.share({ title: 'F50 treadmill log', text: logLines.join('\n') }); log('Log shared'); logNote('share', 'Shared ✓', 'Log handed to the share sheet.'); }
  catch (e) { if (e && e.name === 'AbortError') return; log('Share did not work: ' + errText(e)); logNote('share', 'Not shared', 'This browser would not open the share sheet: ' + errText(e), true); }
};
$('clear').onclick = () => { logLines = []; logLast = ''; store.set('log', []); $('log').textContent = ''; };

/* Mark where this page load starts in the saved log, and what the previous page was doing when it was last alive. */
addEventListener('pagehide', () => log('Page closing or reloading (' + stateText() + ')'));
logLast = ''; logPut('──────── Page opened ' + new Date().toLocaleString() + ' ────────');
const beat = store.get('beat', null);
if (beat && beat.t) log('Previous page was last alive at ' + clock(beat.t) + ' on ' + new Date(beat.t).toLocaleDateString() + ': workout ' + beat.st + ', ' + (beat.conn ? 'connected' : 'not connected') + (beat.rx == null ? '' : ', last treadmill data ' + beat.rx + ' s earlier'));
log('Browser: ' + navigator.userAgent);
// A reload in the middle of the SOLE+ set-up loses the treadmill; say so instead of leaving the user guessing.
if (Date.now() - store.get('guide', 0) < 15 * 60e3) G.msg = 'The page reloaded while SOLE+ was connecting, so it lost the treadmill. Close SOLE+ and tap Connect.';
store.set('guide', 0);
if (!DEMO && !('bluetooth' in navigator)) alertMsg('This browser has no Web Bluetooth. On iPhone, open this page in the Bluefy browser. On a Mac or PC, use Chrome or Edge. Add ?demo to the address to try the app with a simulated treadmill.');
render();
