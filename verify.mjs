#!/usr/bin/env node
// verify.mjs — headless verification for Tracker in a tab.
//
//   node verify.mjs                                             serve this folder locally and verify it
//   node verify.mjs --url https://gucasbot.github.io/tracker/   verify a deployed copy
//
// Options: --chrome <path>, --out <dir> (default verify-out/).
// Needs Node 22+ (built-in WebSocket) and Chrome/Chromium. No npm dependencies:
// the browser is driven directly over the Chrome DevTools Protocol.
// Exit code 0 only if every check passes.

import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const opt = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const liveUrl = opt("--url");
const OUT = path.resolve(ROOT, opt("--out") || "verify-out");
fs.mkdirSync(OUT, { recursive: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
function record(id, name, ok, detail, ms) {
  results.push({ id, name, ok, detail, ms });
  console.log((ok ? "PASS" : "FAIL") + "  " + id + "  " + name + "  (" + Math.round(ms) + " ms)\n      " + detail);
}

// ---------- local static server with cross-origin isolation ----------
const MIME = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8", ".wasm": "application/wasm", ".json": "application/json", ".png": "image/png",
  ".svg": "image/svg+xml", ".ico": "image/x-icon", ".data": "application/octet-stream",
};
function startServer() {
  const server = http.createServer((req, res) => {
    let p = decodeURIComponent(new URL(req.url, "http://x").pathname);
    if (p.endsWith("/")) p += "index.html";
    const file = path.normalize(path.join(ROOT, p));
    res.setHeader("Cross-Origin-Opener-Policy", "same-origin");
    res.setHeader("Cross-Origin-Embedder-Policy", "require-corp");
    res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
    res.setHeader("Cache-Control", "no-store");
    if (!file.startsWith(ROOT)) { res.writeHead(403).end(); return; }
    fs.readFile(file, (err, buf) => {
      if (err) { res.writeHead(404, { "Content-Type": "text/plain" }).end("not found"); return; }
      res.writeHead(200, { "Content-Type": MIME[path.extname(file)] || "application/octet-stream" });
      res.end(buf);
    });
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server)));
}

// ---------- Chrome + CDP ----------
function findChrome() {
  const cands = [opt("--chrome"), process.env.CHROME, "google-chrome", "google-chrome-stable", "chromium", "chromium-browser", "chrome",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"].filter(Boolean);
  for (const c of cands) {
    if (c.includes("/")) { if (fs.existsSync(c)) return c; continue; }
    const r = spawnSync("which", [c], { encoding: "utf8" });
    if (r.status === 0 && r.stdout.trim()) return r.stdout.trim();
  }
  throw new Error("no Chrome/Chromium found (set CHROME=/path/to/chrome)");
}

class Tab {
  constructor(browser, targetId, sessionId) { this.browser = browser; this.targetId = targetId; this.sessionId = sessionId; this.errors = []; this.console = []; }
  send(method, params = {}) { return this.browser.send(method, params, this.sessionId); }

  async eval(fn, ...fnArgs) {
    const expression = "(" + fn.toString() + ")(...JSON.parse(" + JSON.stringify(JSON.stringify(fnArgs)) + "))";
    const r = await this.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error("page eval failed: " + (r.exceptionDetails.exception?.description || r.exceptionDetails.text));
    return r.result.value;
  }

  async viewport(width, height, mobile = false) {
    await this.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile });
  }
  async goto(url) { await this.send("Page.navigate", { url }); }

  async screenshot(name) {
    const r = await this.send("Page.captureScreenshot", { format: "png" });
    fs.writeFileSync(path.join(OUT, name), Buffer.from(r.data, "base64"));
  }
  async saveCanvas(name) {
    const url = await this.eval(() => document.querySelector("#screen").toDataURL("image/png"));
    fs.writeFileSync(path.join(OUT, name), Buffer.from(url.split(",")[1], "base64"));
  }

  async rect(sel) {
    const r = await this.eval((s) => { const el = document.querySelector(s); if (!el) return null; const b = el.getBoundingClientRect(); return { x: b.x, y: b.y, w: b.width, h: b.height }; }, sel);
    if (!r) throw new Error("no element " + sel);
    return r;
  }

  async click(sel) {
    const r = await this.rect(sel);
    const x = r.x + r.w / 2, y = r.y + r.h / 2;
    await this.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
    await this.send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", buttons: 1, clickCount: 1 });
    await sleep(70);
    await this.send("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", buttons: 0, clickCount: 1 });
  }

  async key(key, code, vk) {
    await this.send("Input.dispatchKeyEvent", { type: "rawKeyDown", key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk });
    await sleep(50);
    await this.send("Input.dispatchKeyEvent", { type: "keyUp", key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk });
  }

  // RGBA pixels of the 800x480 firmware display, read straight from the canvas.
  async pixels() {
    const b64 = await this.eval(() => {
      const c = document.querySelector("#screen");
      const d = c.getContext("2d").getImageData(0, 0, c.width, c.height).data;
      let s = "";
      for (let i = 0; i < d.length; i += 8192) s += String.fromCharCode.apply(null, d.subarray(i, i + 8192));
      return btoa(s);
    });
    return Buffer.from(b64, "base64");
  }

  async waitFor(fn, timeoutMs, label) {
    const t0 = Date.now();
    while (Date.now() - t0 < timeoutMs) {
      try { const v = await this.eval(fn); if (v) return v; } catch {}
      await sleep(150);
    }
    throw new Error("timed out waiting for " + label);
  }
}

function freePort() {
  return new Promise((resolve, reject) => {
    const s = http.createServer();
    s.on("error", reject);
    s.listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => resolve(p)); });
  });
}

class Browser {
  static async launch() {
    const chrome = findChrome();
    const port = await freePort();
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tracker-verify-"));
    const proc = spawn(chrome, [
      "--headless=new", "--no-sandbox", "--disable-gpu-sandbox", "--no-first-run", "--no-default-browser-check",
      "--disable-dev-shm-usage", "--autoplay-policy=no-user-gesture-required", "--window-size=1280,800",
      "--remote-debugging-port=" + port, "--user-data-dir=" + dir, "about:blank",
    ], { stdio: "ignore" });
    let version;
    for (let i = 0; i < 100 && !version; i++) {
      try { version = await (await fetch("http://127.0.0.1:" + port + "/json/version")).json(); } catch { await sleep(100); }
    }
    if (!version) { proc.kill(); throw new Error("Chrome did not expose DevTools"); }
    const b = new Browser();
    b.proc = proc; b.dir = dir; b.version = version.Browser; b.nextId = 0; b.pending = new Map(); b.tabs = new Map();
    b.ws = new WebSocket(version.webSocketDebuggerUrl);
    await new Promise((res, rej) => { b.ws.onopen = res; b.ws.onerror = rej; });
    b.ws.onmessage = (m) => b.onMessage(JSON.parse(m.data));
    return b;
  }

  send(method, params = {}, sessionId) {
    return new Promise((resolve, reject) => {
      const id = ++this.nextId;
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
    });
  }

  onMessage(d) {
    if (d.id && this.pending.has(d.id)) {
      const p = this.pending.get(d.id); this.pending.delete(d.id);
      if (d.error) p.reject(new Error(d.error.message)); else p.resolve(d.result);
      return;
    }
    const tab = d.sessionId && this.tabs.get(d.sessionId);
    if (!tab) return;
    if (d.method === "Runtime.exceptionThrown") {
      const e = d.params.exceptionDetails;
      tab.errors.push(e.exception?.description || e.text);
    } else if (d.method === "Runtime.consoleAPICalled") {
      const text = d.params.args.map((a) => a.value ?? a.description ?? "").join(" ");
      tab.console.push(d.params.type + ": " + text);
      if (d.params.type === "error") tab.errors.push("console.error: " + text);
    } else if (d.method === "Log.entryAdded" && d.params.entry.level === "error" && d.params.entry.source !== "network") {
      tab.errors.push("log: " + d.params.entry.text);
    }
  }

  async newTab(width, height, mobile = false) {
    const { targetId } = await this.send("Target.createTarget", { url: "about:blank" });
    const { sessionId } = await this.send("Target.attachToTarget", { targetId, flatten: true });
    const tab = new Tab(this, targetId, sessionId);
    this.tabs.set(sessionId, tab);
    await tab.send("Runtime.enable");
    await tab.send("Page.enable");
    await tab.send("Log.enable");
    await tab.viewport(width, height, mobile);
    return tab;
  }

  async closeTab(tab) { try { await this.send("Target.closeTarget", { targetId: tab.targetId }); } catch {} }

  close() {
    try { this.ws.close(); } catch {}
    this.proc.kill();
    try { fs.rmSync(this.dir, { recursive: true, force: true }); } catch {}
  }
}

// ---------- screen analysis ----------
const W = 800;
function px(buf, x, y) { const i = (y * W + x) * 4; return [buf[i], buf[i + 1], buf[i + 2]]; }

// FNV-1a over the thresholded title text in the top-left corner of the firmware screen.
function titleHash(buf) {
  let h = 0x811c9dc5;
  for (let y = 2; y < 28; y++) for (let x = 4; x < 200; x++) {
    const [r, g, b] = px(buf, x, y);
    h ^= (0.299 * r + 0.587 * g + 0.114 * b) > 110 ? 1 : 0;
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, "0");
}
const TITLE = {
  pattern1: "cff01eed", master: "2dc75b8e", trackMixer: "a41bb281", sampleLoader: "000f4c04",
  instrumentParameters: "ed1625b7", perform: "f03b556a", file: "51e60106", config: "5837185a",
  samplePlayback: "d673448f", sampleEditor: "919ffbe2", sampleRecorder: "1c508c0c", song: "8ceb55aa",
};
const TITLE_NAME = Object.fromEntries(Object.entries(TITLE).map(([k, v]) => [v, k]));
const nameOf = (h) => TITLE_NAME[h] || "other(" + h + ")";

// Centroid of the bright green pattern cursor (colour 48,203,63).
function cursor(buf) {
  let n = 0, sx = 0, sy = 0;
  for (let y = 0; y < 480; y++) for (let x = 0; x < W; x++) {
    const [r, g, b] = px(buf, x, y);
    if (r === 48 && g === 203 && b === 63) { n++; sx += x; sy += y; }
  }
  return n ? { n, x: sx / n, y: sy / n } : null;
}

function diffPixels(a, b, region) {
  const { x0 = 0, y0 = 0, x1 = W, y1 = 480 } = region || {};
  let n = 0;
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
    const i = (y * W + x) * 4;
    if (Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]) > 30) n++;
  }
  return n;
}

// Top row of the white selection outline in the Sample Editor effect list (right-hand side).
function listSelectionTop(buf) {
  for (let y = 34; y < 440; y++) {
    let n = 0;
    for (let x = 600; x < 798; x++) { const [r, g, b] = px(buf, x, y); if (r > 200 && g > 200 && b > 200) n++; }
    if (n > 120) return y;
  }
  return null;
}


// Transport icon in the firmware header: the "playing" loop arrow spans ~16 px,
// the "stopped" pause bars span ~8 px (x 370..389, y 4..23).
function transportSpan(buf) {
  let min = 999, max = -1;
  for (let y = 4; y < 24; y++) for (let x = 370; x < 390; x++) {
    const [r, g, b] = px(buf, x, y);
    if ((r + g + b) / 3 > 100) { if (x < min) min = x; if (x > max) max = x; }
  }
  return max < 0 ? 0 : max - min + 1;
}
const isStopped = (buf) => { const s = transportSpan(buf); return s > 0 && s <= 10; };

const statusText = (tab) => tab.eval(() => document.querySelector("#status")?.textContent || "");
const parseAudio = (s) => { const m = /audio ([\d.]+) ms avg \/ ([\d.]+) ms peak \/ ([\d.]+) ms · (\d+) callbacks · (\d+) underruns/.exec(s); return m ? { avg: +m[1], peak: +m[2], budget: +m[3], callbacks: +m[4], underruns: +m[5] } : null; };

// Geometry the harness checks at every desktop size: no overflow, jog in view,
// and each of the 8 screen keys centred under its 100 px column of the LCD.
async function geometry(tab) {
  return tab.eval(() => {
    const cv = document.querySelector("#screen").getBoundingClientRect();
    const keys = [...document.querySelectorAll("#screen-keys button")].map((k) => k.getBoundingClientRect());
    const hits = [...document.querySelectorAll("#soft button")].map((k) => k.getBoundingClientRect());
    const col = cv.width / 8;
    const keyErr = Math.max(...keys.map((r, i) => Math.abs(r.x + r.width / 2 - (cv.x + col * (i + 0.5)))));
    const hitErr = Math.max(...hits.map((r, i) => Math.abs(r.x + r.width / 2 - (cv.x + col * (i + 0.5)))));
    const jr = document.querySelector("#jog").getBoundingClientRect();
    const dr = document.querySelector("#device").getBoundingClientRect();
    return {
      vw: innerWidth, vh: innerHeight, scale: getComputedStyle(document.documentElement).getPropertyValue("--s").trim(),
      device: { w: Math.round(dr.width), h: Math.round(dr.height) }, inView: dr.left >= 0 && dr.right <= innerWidth && dr.top >= 0 && dr.bottom <= innerHeight,
      jogInView: jr.left >= 0 && jr.right <= innerWidth && jr.top >= 0 && jr.bottom <= innerHeight,
      overflow: document.documentElement.scrollWidth > innerWidth || document.documentElement.scrollHeight > innerHeight,
      keyErr: +keyErr.toFixed(2), hitErr: +hitErr.toFixed(2), keysBelow: keys.every((r) => r.top >= cv.bottom),
    };
  });
}
const geoOk = (g) => g.inView && g.jogInView && !g.overflow && g.keyErr <= 1 && g.hitErr <= 1 && g.keysBelow;
const geoText = (g) => g.vw + "x" + g.vh + " scale=" + g.scale + " device=" + g.device.w + "x" + g.device.h + " inView=" + g.inView + " jogInView=" + g.jogInView
  + " overflow=" + g.overflow + " screen-key centre error=" + g.keyErr + " px, on-LCD hit error=" + g.hitErr + " px";

async function powerOn(tab, url) {
  await tab.goto(url);
  // Live hosts use coi-serviceworker, which reloads the page once on the first visit.
  await tab.waitFor(() => document.querySelector(".power-label")?.textContent === "Click to power on", 60000, "'Click to power on'");
  await tab.click("#start");
  await tab.waitFor(() => /^audio /.test(document.querySelector("#status")?.textContent || ""), 30000, "audio to start");
}

// ---------- main ----------
let server, browser;
const tStart = Date.now();
try {
  let url = liveUrl;
  if (!url) {
    server = await startServer();
    url = "http://127.0.0.1:" + server.address().port + "/";
  }
  browser = await Browser.launch();
  console.log("Tracker verify — " + (liveUrl ? "live" : "local") + " " + url + "\n" + browser.version + ", Node " + process.version + "\n");

  const tab = await browser.newTab(1280, 800);
  let t = Date.now();
  await tab.goto(url);
  await tab.waitFor(() => document.querySelector(".power-label")?.textContent === "Click to power on", 60000, "'Click to power on'");
  const loadMs = Date.now() - t;

  // a1. title + isolation
  t = Date.now();
  const title = await tab.eval(() => document.title);
  const isolated = await tab.eval(() => crossOriginIsolated);
  record("a1", "page title contains \"Tracker\" and page is cross-origin isolated", title.includes("Tracker") && isolated,
    "title=\"" + title + "\", crossOriginIsolated=" + isolated + ", ready in " + loadMs + " ms", Date.now() - t);
  await tab.screenshot("01-ready.png");

  // b. cold boot lands on Pattern 1 and stays there with no help from the harness
  t = Date.now();
  await tab.click("#start");
  const tPower = Date.now();
  await tab.waitFor(() => /^audio /.test(document.querySelector("#status")?.textContent || ""), 30000, "audio to start");
  const timeline = [];
  let firstPattern = -1;
  while (Date.now() - tPower < 9000) {
    const h = titleHash(await tab.pixels());
    const at = Date.now() - tPower;
    if (!timeline.length || timeline[timeline.length - 1].h !== h) timeline.push({ h, at });
    if (h === TITLE.pattern1 && firstPattern < 0) firstPattern = at;
    await sleep(100);
  }
  const tail = timeline.filter((e) => e.at >= 6000 - 1);
  const lastChange = timeline[timeline.length - 1];
  const stays = lastChange.h === TITLE.pattern1 && lastChange.at <= 6000;
  const guard = await tab.eval(() => document.documentElement.dataset.boot || "open");
  await tab.screenshot("02-powered-on.png");
  const popup = await tab.eval(() => {
    const vis = (el) => { const s = getComputedStyle(el); const r = el.getBoundingClientRect(); return s.display !== "none" && s.visibility !== "hidden" && Number(s.opacity) !== 0 && r.width > 0 && r.height > 0; };
    const sel = "[role=dialog], dialog[open], .tip, .popup, .toast, .overlay, .onboarding, .coach, [class*=tip i], [id*=tip i], [class*=popup i], [id*=popup i], [class*=toast i], [class*=hint-card i]";
    const found = [...document.querySelectorAll(sel)].filter((el) => el.id !== "gate" && vis(el)).map((el) => el.tagName.toLowerCase() + (el.id ? "#" + el.id : "") + "." + [...el.classList].join("."));
    const gate = document.querySelector("#gate");
    if (gate && !gate.hidden && vis(gate)) found.push("#gate visible");
    return { found, startGone: !vis(document.querySelector("#start")) };
  });
  record("b", "cold boot: no popup, lands on Pattern 1 and stays (no harness clicks)", popup.found.length === 0 && popup.startGone && firstPattern >= 0 && stays && /^settled/.test(guard),
    "screens after power-on: " + timeline.map((e) => nameOf(e.h) + "@" + e.at + "ms").join(" > ") + "; last change at " + lastChange.at + " ms, steady on " + nameOf(lastChange.h)
    + " through 9 s; boot guard=" + guard + "; popups=" + (popup.found.length ? popup.found.join(", ") : "none"), Date.now() - t);

  // c. 1:1 hardware layout + screen keys centred under the LCD columns
  t = Date.now();
  const layout = await tab.eval(() => {
    const vis = (el) => { const s = getComputedStyle(el); const r = el.getBoundingClientRect(); return s.display !== "none" && s.visibility !== "hidden" && r.width > 0 && r.height > 0; };
    const grids = [...document.querySelectorAll(".panel .matrix")].map((m) => {
      const cs = getComputedStyle(m);
      return { keys: m.querySelectorAll("button.key").length, cols: cs.gridTemplateColumns.split(" ").filter(Boolean).length, rows: cs.gridTemplateRows.split(" ").filter(Boolean).length };
    });
    const screenKeys = [...document.querySelectorAll("#screen-keys button")];
    const after = (k) => getComputedStyle(k, "::after").content;
    const labelled = screenKeys.filter((k) => (k.textContent || "").trim() !== "" || !["none", "normal", ""].includes(after(k)));
    const pads = [...document.querySelectorAll("#pads .pad")];
    const focusable = [...document.querySelectorAll("[data-btn], [data-pad]")].filter((el) => el.tabIndex >= 0).length;
    return { grids, rightKeys: document.querySelectorAll(".panel button.key").length, screenKeys: screenKeys.length, screenKeysVisible: screenKeys.filter(vis).length,
      labelled: labelled.length, hintsOn: document.body.classList.contains("show-hints") || document.body.classList.contains("hint-hold"),
      pads: pads.length, padsVisible: pads.filter(vis).length, focusable };
  });
  const geo1280 = await geometry(tab);
  const g = layout.grids;
  const gridOk = g.length === 2 && g[0].keys === 15 && g[0].cols === 5 && g[0].rows === 3 && g[1].keys === 10 && g[1].cols === 5 && g[1].rows === 2;
  record("c", "1280x800 layout: 3x5 + 2x5 keys, 8 blank screen keys centred under LCD columns, 48 pads, jog in view, no focusable hardware",
    layout.rightKeys === 25 && gridOk && layout.screenKeys === 8 && layout.screenKeysVisible === 8 && layout.labelled === 0 && !layout.hintsOn
      && layout.pads === 48 && layout.padsVisible === 48 && layout.focusable === 0 && geoOk(geo1280),
    "right keys=" + layout.rightKeys + " grids=" + g.map((x) => x.keys + " (" + x.rows + "x" + x.cols + ")").join(" + ") + "; screen keys=" + layout.screenKeys
      + " labelled=" + layout.labelled + "; pads=" + layout.padsVisible + "/" + layout.pads + "; tab-focusable hardware=" + layout.focusable + "; " + geoText(geo1280), Date.now() - t);

  // Stop the demo with the keyboard (Space = Play/Stop) so the pattern screen is static.
  t = Date.now();
  await tab.key(" ", "Space", 32);
  await sleep(600);
  const pStopped = await tab.pixels();
  record("s", "Space stops the boot demo; still on Pattern 1", titleHash(pStopped) === TITLE.pattern1 && isStopped(pStopped) && !!cursor(pStopped),
    "screen=" + nameOf(titleHash(pStopped)) + " stopped=" + isStopped(pStopped) + " cursor=" + !!cursor(pStopped), Date.now() - t);

  // d. ArrowRight moves the cursor
  t = Date.now();
  const before = await tab.pixels();
  const cBefore = cursor(before);
  await tab.key("ArrowRight", "ArrowRight", 39);
  await sleep(600);
  const after = await tab.pixels();
  const cAfter = cursor(after);
  await tab.saveCanvas("03-after-arrow-right.png");
  record("d", "bare ArrowRight moves the cursor on screen", diffPixels(before, after) > 0 && !!cBefore && !!cAfter && Math.abs(cAfter.x - cBefore.x) > 20,
    "changed pixels=" + diffPixels(before, after) + "; cursor x " + (cBefore ? cBefore.x.toFixed(1) : "none") + " -> " + (cAfter ? cAfter.x.toFixed(1) : "none"), Date.now() - t);

  // i. clicking hardware buttons never steals Space: Space after a click toggles transport exactly once
  t = Date.now();
  await tab.click("[data-btn='12']");
  await sleep(500);
  await tab.click("[data-btn='22']");
  await sleep(600);
  const focus1 = await tab.eval(() => document.activeElement === document.body);
  await tab.key(" ", "Space", 32);
  await sleep(500);
  const play1 = await tab.pixels();
  await tab.key(" ", "Space", 32);
  await sleep(500);
  const stop1 = await tab.pixels();
  await tab.eval(() => document.querySelector("#keys-toggle").focus());
  await tab.key(" ", "Space", 32);
  await sleep(500);
  const play2 = await tab.pixels();
  const hintsAfterSpace = await tab.eval(() => document.body.classList.contains("show-hints"));
  await tab.key(" ", "Space", 32);
  await sleep(500);
  const stop2 = await tab.pixels();
  record("i", "after clicking Master + Pattern (and with KEYS ? focused) Space = Play/Stop, once per press",
    focus1 && !isStopped(play1) && isStopped(stop1) && !isStopped(play2) && isStopped(stop2) && !hintsAfterSpace && titleHash(stop2) === TITLE.pattern1,
    "focus on body after clicks=" + focus1 + "; Space→playing=" + !isStopped(play1) + ", Space→stopped=" + isStopped(stop1)
      + "; KEYS ? focused: Space→playing=" + !isStopped(play2) + ", hints toggled=" + hintsAfterSpace + ", Space→stopped=" + isStopped(stop2), Date.now() - t);

  // e. Master click / second click
  t = Date.now();
  await tab.click("[data-btn='12']");
  await sleep(700);
  const m1 = titleHash(await tab.pixels());
  await tab.saveCanvas("04-master-1.png");
  await sleep(500);
  const m1b = titleHash(await tab.pixels());
  await tab.click("[data-btn='12']");
  await sleep(700);
  const m2 = titleHash(await tab.pixels());
  await tab.saveCanvas("05-master-2.png");
  record("e", "Master click stays on Master; second click goes to Track Mixer", m1 === TITLE.master && m1b === TITLE.master && m2 === TITLE.trackMixer,
    "after 1st click +700 ms: " + nameOf(m1) + ", +1200 ms: " + nameOf(m1b) + "; after 2nd click: " + nameOf(m2), Date.now() - t);

  // j. feature map: every screen key opens its own screen and stays; Pattern always returns
  t = Date.now();
  const map = [[8, "instrumentParameters"], [9, "perform"], [10, "file"], [11, "config"], [12, "master"], [13, "sampleLoader"],
    [14, "samplePlayback"], [15, "sampleEditor"], [16, "sampleRecorder"], [17, "song"]];
  const mapOut = [];
  let mapOk = true;
  for (const [id, name] of map) {
    await tab.click("[data-btn='22']");
    await sleep(500);
    const back = titleHash(await tab.pixels());
    await tab.click("[data-btn='" + id + "']");
    await sleep(700);
    const h1 = titleHash(await tab.pixels());
    await sleep(500);
    const h2 = titleHash(await tab.pixels());
    // Master reopens whichever Master page (Master or Track Mixer) was used last, as on hardware.
    const want = name === "master" ? [TITLE.master, TITLE.trackMixer] : [TITLE[name]];
    const ok = back === TITLE.pattern1 && want.includes(h1) && h2 === h1;
    if (!ok) mapOk = false;
    mapOut.push(name + (ok ? " ok" : " FAIL(" + nameOf(back) + "→" + nameOf(h1) + "/" + nameOf(h2) + ")"));
  }
  await tab.click("[data-btn='22']");
  await sleep(500);
  const mapEnd = titleHash(await tab.pixels());
  record("j", "feature map: 10 screen keys each open their own screen and stay; Pattern returns every time", mapOk && mapEnd === TITLE.pattern1,
    mapOut.join(", ") + "; final Pattern press → " + nameOf(mapEnd), Date.now() - t);

  // k. screen soft keys (physical key under the LCD and the tap target on the LCD) select bottom-bar parameters
  t = Date.now();
  await tab.click("[data-btn='14']");
  await sleep(800);
  const k0 = await tab.pixels();
  await tab.click("#screen-keys [data-btn='1']");
  await sleep(500);
  const k1 = await tab.pixels();
  await tab.click("#soft [data-btn='4']");
  await sleep(500);
  const k2 = await tab.pixels();
  await tab.saveCanvas("09-soft-keys.png");
  const bar = { x0: 0, y0: 420, x1: 800, y1: 480 };
  const kd1 = diffPixels(k0, k1, bar), kd2 = diffPixels(k1, k2, bar);
  record("k", "Sample Playback: screen key 2 (below LCD) and on-LCD column 5 each move the parameter selection", titleHash(k0) === TITLE.samplePlayback && kd1 > 0 && kd2 > 0,
    "screen=" + nameOf(titleHash(k0)) + "; bottom-bar pixels changed by screen key 2=" + kd1 + ", by on-LCD column 5=" + kd2, Date.now() - t);

  // l. pads: in Rec (edit) mode a pad click writes a note at the cursor
  t = Date.now();
  await tab.click("[data-btn='22']");
  await sleep(600);
  await tab.click("[data-btn='28']");
  await sleep(400);
  const l0 = await tab.pixels();
  const padLit = await (async () => {
    const r = await tab.rect("[data-pad='12']");
    const x = r.x + r.w / 2, y = r.y + r.h / 2;
    await tab.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
    await tab.send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", buttons: 1, clickCount: 1 });
    await sleep(120);
    const lit = await tab.eval(() => document.querySelector("[data-pad='12']").classList.contains("lit"));
    await tab.send("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", buttons: 0, clickCount: 1 });
    return lit;
  })();
  await sleep(500);
  const l1 = await tab.pixels();
  await tab.saveCanvas("10-pad-note.png");
  const padDiff = diffPixels(l0, l1, { x0: 0, y0: 30, x1: 800, y1: 420 });
  await tab.key("Backspace", "Backspace", 8);
  await sleep(300);
  await tab.click("[data-btn='28']");
  await sleep(400);
  const padReleased = await tab.eval(() => !document.querySelector("[data-pad='12'].down"));
  record("l", "pad click (Rec on) writes a note into the pattern; pad lights while held and releases", padDiff > 0 && padLit && padReleased,
    "pattern-grid pixels changed=" + padDiff + "; lit while held=" + padLit + "; released=" + padReleased, Date.now() - t);

  // m. jog wheel drag
  t = Date.now();
  await tab.click("[data-btn='22']");
  await sleep(500);
  const j0 = await tab.pixels();
  const jr = await tab.rect("#jog");
  const jx = jr.x + jr.w / 2, jy = jr.y + jr.h / 2;
  const angle0 = await tab.eval(() => getComputedStyle(document.querySelector("#jog-rotor")).transform);
  await tab.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: jx, y: jy });
  await tab.send("Input.dispatchMouseEvent", { type: "mousePressed", x: jx, y: jy, button: "left", buttons: 1, clickCount: 1 });
  for (let i = 1; i <= 10; i++) { await tab.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: jx + i * 6, y: jy, buttons: 1 }); await sleep(20); }
  await tab.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: jx + 60, y: jy, button: "left", buttons: 0, clickCount: 1 });
  await sleep(500);
  const j1 = await tab.pixels();
  const angle1 = await tab.eval(() => getComputedStyle(document.querySelector("#jog-rotor")).transform);
  record("m", "jog drag (60 px) turns the knob and changes the pattern screen", diffPixels(j0, j1) > 0 && angle0 !== angle1,
    "screen pixels changed=" + diffPixels(j0, j1) + "; rotor transform changed=" + (angle0 !== angle1), Date.now() - t);
  await tab.key("ArrowUp", "ArrowUp", 38);

  // f. Sample Editor + Mac-trackpad-like small wheel deltas
  t = Date.now();
  await tab.click("[data-btn='15']");
  await sleep(1200);
  let s0 = await tab.pixels();
  for (let i = 0; i < 10 && listSelectionTop(s0) === null; i++) { await sleep(300); s0 = await tab.pixels(); }
  await tab.saveCanvas("06-sample-editor.png");
  const dev = await tab.rect("#device");
  const wx = dev.x + dev.w * 0.3, wy = dev.y + dev.h * 0.3;
  await tab.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: wx, y: wy });
  const sel0 = listSelectionTop(s0);
  const wheelLog = [];
  let s1 = s0, sel1 = sel0;
  // 16 px of wheel = one detent; each burst is 32 px, so 2 detents, alternating direction.
  for (const dy of [1, -2, 4]) {
    for (let i = 0; i < 32 / Math.abs(dy); i++) { await tab.send("Input.dispatchMouseEvent", { type: "mouseWheel", x: wx, y: wy, deltaX: 0, deltaY: dy }); await sleep(25); }
    await sleep(500);
    const nb = await tab.pixels();
    const ns = listSelectionTop(nb);
    wheelLog.push("deltaY " + dy + " x" + 32 / Math.abs(dy) + ": " + sel1 + "→" + ns);
    if (ns === null || ns === sel1) { s1 = nb; sel1 = null; break; }
    s1 = nb; sel1 = ns;
  }
  await tab.saveCanvas("07-sample-editor-scrolled.png");
  record("f", "Sample Editor: trackpad wheel deltaY 1, -2 and 4 each move the effect list (both directions)", titleHash(s0) === TITLE.sampleEditor && sel0 !== null && sel1 !== null && wheelLog.length === 3,
    "screen=" + nameOf(titleHash(s0)) + "; selection top " + wheelLog.join(", "), Date.now() - t);
  await tab.click("[data-btn='22']");

  // o. hints: hold ? to peek, KEYS ? to pin
  t = Date.now();
  await tab.send("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "?", code: "Slash", modifiers: 8, windowsVirtualKeyCode: 191 });
  await sleep(150);
  const holdOn = await tab.eval(() => document.body.classList.contains("hint-hold") && getComputedStyle(document.querySelector("[data-btn='23']"), "::after").content.includes("space"));
  await tab.send("Input.dispatchKeyEvent", { type: "keyUp", key: "?", code: "Slash", modifiers: 8, windowsVirtualKeyCode: 191 });
  await sleep(100);
  const holdOff = await tab.eval(() => !document.body.classList.contains("hint-hold"));
  await tab.click("#keys-toggle");
  await sleep(150);
  const pinned = await tab.eval(() => document.body.classList.contains("show-hints") && document.activeElement !== document.querySelector("#keys-toggle"));
  await tab.screenshot("11-hints.png");
  await tab.click("#keys-toggle");
  await sleep(150);
  const unpinned = await tab.eval(() => !document.body.classList.contains("show-hints"));
  record("o", "keyboard hints: hold ? shows labels, release hides; KEYS ? pins/unpins without keeping focus", holdOn && holdOff && pinned && unpinned,
    "hold=" + holdOn + " release=" + holdOff + " pin=" + pinned + " unpin=" + unpinned, Date.now() - t);

  // g. real-speed audio: steady-state underruns and callback budget
  t = Date.now();
  await tab.key(" ", "Space", 32);
  await sleep(1500);
  const st0 = await statusText(tab);
  await sleep(3000);
  const st1 = await statusText(tab);
  await tab.key(" ", "Space", 32);
  const a0 = parseAudio(st0), a1 = parseAudio(st1);
  const newUnder = a0 && a1 ? a1.underruns - a0.underruns : null;
  const cbRate = a0 && a1 ? (a1.callbacks - a0.callbacks) / 3 : 0;
  const gOk = !!a0 && !!a1 && newUnder === 0 && cbRate > 300 && a1.avg < a1.budget * 0.5;
  record("g", "audio while playing: 0 new underruns over 3 s, ~344 callbacks/s, avg callback < 50% of the 2.90 ms budget", gOk,
    a1 ? Math.round(cbRate) + " callbacks/s, " + newUnder + " new underruns in 3 s (" + a1.underruns + " since boot), " + a1.avg + " ms avg / " + a1.peak + " ms peak per " + a1.budget + " ms quantum (" + Math.round(100 * a1.avg / a1.budget) + "% avg load)" : "status=\"" + st1 + "\"", Date.now() - t);

  const desktopErrors = [...tab.errors];
  await browser.closeTab(tab);

  // n. 1920x1080 wide screen: same geometry guarantees, clean powered-on render
  t = Date.now();
  const wide = await browser.newTab(1920, 1080);
  await powerOn(wide, url);
  await sleep(4000);
  await wide.key(" ", "Space", 32);
  await sleep(800);
  const geoWide = await geometry(wide);
  const wideTitle = titleHash(await wide.pixels());
  await wide.screenshot("12-desktop-1920x1080.png");
  record("n", "1920x1080: integer-scaled device centred, screen keys aligned, jog in view, Pattern 1", geoOk(geoWide) && wideTitle === TITLE.pattern1,
    geoText(geoWide) + "; screen=" + nameOf(wideTitle), Date.now() - t);
  const wideErrors = [...wide.errors];
  await browser.closeTab(wide);

  // h. phone viewport fallback
  t = Date.now();
  const mob = await browser.newTab(390, 844, false);
  await mob.goto(url);
  await mob.waitFor(() => { const gt = document.querySelector("#gate"); return gt && !gt.hidden && document.querySelector("#gate-text").textContent.length > 0; }, 30000, "small-screen fallback").catch(() => {});
  await sleep(500);
  const m = await mob.eval(() => {
    const vis = (el) => { if (!el) return false; const s = getComputedStyle(el); const r = el.getBoundingClientRect(); return s.display !== "none" && s.visibility !== "hidden" && Number(s.opacity) !== 0 && r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < innerHeight; };
    const gate = document.querySelector("#gate");
    const stage = document.querySelector(".stage");
    const stageHidden = !stage || getComputedStyle(stage).visibility === "hidden" || getComputedStyle(stage).display === "none";
    return { gateVisible: !!gate && !gate.hidden && vis(gate), text: document.querySelector("#gate-text")?.textContent || "",
      stageVisibility: stage ? getComputedStyle(stage).visibility : "missing", stageHidden, vw: innerWidth, vh: innerHeight };
  });
  await mob.screenshot("08-phone-390x844.png");
  record("h", "390x844: small-screen fallback visible, instrument hidden", m.gateVisible && /too small/i.test(m.text) && m.stageHidden,
    "viewport " + m.vw + "x" + m.vh + "; fallback visible=" + m.gateVisible + " \"" + m.text.slice(0, 50) + "...\"; stage visibility=" + m.stageVisibility, Date.now() - t);
  const mobileErrors = [...mob.errors];
  await browser.closeTab(mob);

  const errs = [...desktopErrors, ...wideErrors, ...mobileErrors];
  record("a2", "zero uncaught page errors / console errors", errs.length === 0, errs.length ? errs.join(" | ") : "0 errors", 0);
} catch (err) {
  record("!", "verification run aborted", false, String((err && err.stack) || err), 0);
} finally {
  browser?.close();
  server?.close();
}

// ---------- summary table ----------
const pad = (s, n) => String(s).padEnd(n);
console.log("\n" + pad("RESULT", 7) + pad("ID", 4) + pad("CHECK", 86) + "TIME");
console.log("-".repeat(105));
for (const r of results) console.log(pad(r.ok ? "PASS" : "FAIL", 7) + pad(r.id, 4) + pad(r.name.length > 84 ? r.name.slice(0, 83) + "…" : r.name, 86) + Math.round(r.ms) + " ms");
const failed = results.filter((r) => !r.ok).length;
console.log("-".repeat(105));
console.log((results.length - failed) + "/" + results.length + " passed, " + failed + " failed, total " + ((Date.now() - tStart) / 1000).toFixed(1) + " s. Screenshots: " + (path.relative(process.cwd(), OUT) || ".") + "/");
process.exit(failed === 0 && results.length >= 17 ? 0 : 1);
