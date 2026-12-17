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
const TITLE = { pattern1: "cff01eed", master: "2dc75b8e", trackMixer: "a41bb281" };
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

// Make sure the firmware is sitting on Pattern 1 with playback stopped and the
// green cursor visible, and stays that way, before the input checks run.
async function settlePatternStopped(tab) {
  const log = [];
  for (let attempt = 0; attempt < 6; attempt++) {
    let buf = await tab.pixels();
    if (titleHash(buf) !== TITLE.pattern1) {
      log.push("on " + nameOf(titleHash(buf)) + ", pressing Pattern");
      await tab.click("[data-btn='22']");
      await sleep(800);
      buf = await tab.pixels();
      if (titleHash(buf) !== TITLE.pattern1) continue;
    }
    if (!isStopped(buf)) {
      await tab.eval(() => { if (document.activeElement && document.activeElement.blur) document.activeElement.blur(); });
      await tab.click("[data-btn='23']");
      await sleep(700);
    }
    let stable = true;
    for (let i = 0; i < 5; i++) {
      buf = await tab.pixels();
      if (titleHash(buf) !== TITLE.pattern1 || !isStopped(buf) || !cursor(buf)) { stable = false; break; }
      await sleep(200);
    }
    if (stable) { log.push("Pattern 1 stopped, cursor visible, stable 1 s"); return { ok: true, log }; }
    log.push("not settled (screen " + nameOf(titleHash(buf)) + ", stopped=" + isStopped(buf) + ", cursor=" + !!cursor(buf) + ")");
  }
  return { ok: false, log };
}

const statusText = (tab) => tab.eval(() => document.querySelector("#status")?.textContent || "");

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
  // Live hosts use coi-serviceworker, which reloads the page once on the first visit.
  await tab.waitFor(() => document.querySelector(".power-label")?.textContent === "Click to power on", 60000, "'Click to power on'");
  const loadMs = Date.now() - t;

  // a. title (page errors are checked at the end, across the whole run)
  t = Date.now();
  const title = await tab.eval(() => document.title);
  const isolated = await tab.eval(() => crossOriginIsolated);
  record("a1", "page title contains \"Tracker\"", title.includes("Tracker") && isolated,
    "title=\"" + title + "\", crossOriginIsolated=" + isolated + ", ready in " + loadMs + " ms", Date.now() - t);
  await tab.screenshot("01-ready.png");

  // b. power on, no boot tip popup, Pattern 1
  t = Date.now();
  await tab.click("#start");
  await tab.waitFor(() => /^audio /.test(document.querySelector("#status")?.textContent || ""), 30000, "audio to start");
  await sleep(1500);
  await tab.screenshot("02-powered-on.png");
  const popup = await tab.eval(() => {
    const vis = (el) => { const s = getComputedStyle(el); const r = el.getBoundingClientRect(); return s.display !== "none" && s.visibility !== "hidden" && Number(s.opacity) !== 0 && r.width > 0 && r.height > 0; };
    const sel = "[role=dialog], dialog[open], .tip, .popup, .toast, .overlay, .onboarding, .coach, [class*=tip i], [id*=tip i], [class*=popup i], [id*=popup i], [class*=toast i], [class*=hint-card i]";
    const found = [...document.querySelectorAll(sel)].filter((el) => el.id !== "gate" && vis(el)).map((el) => el.tagName.toLowerCase() + (el.id ? "#" + el.id : "") + "." + [...el.classList].join("."));
    const gate = document.querySelector("#gate");
    if (gate && !gate.hidden && vis(gate)) found.push("#gate visible");
    const start = document.querySelector("#start");
    return { found, startGone: !vis(start) };
  });
  let p1 = await tab.pixels();
  let h = titleHash(p1);
  for (let i = 0; i < 20 && h !== TITLE.pattern1; i++) { await sleep(250); p1 = await tab.pixels(); h = titleHash(p1); }
  record("b", "power on: no boot tip popup, Pattern 1 loaded", popup.found.length === 0 && h === TITLE.pattern1,
    "popups=" + (popup.found.length ? popup.found.join(", ") : "none") + ", power button hidden=" + popup.startGone + ", screen title=" + nameOf(h), Date.now() - t);

  // c. 1:1 hardware layout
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
    const jog = document.querySelector("#jog");
    const jr = jog?.getBoundingClientRect();
    return {
      grids, rightKeys: document.querySelectorAll(".panel button.key").length,
      screenKeys: screenKeys.length, screenKeysVisible: screenKeys.filter(vis).length,
      labelled: labelled.map((k) => (k.textContent || "").trim() || after(k)),
      hintsOn: document.body.classList.contains("show-hints") || document.body.classList.contains("hint-hold"),
      pads: pads.length, padsVisible: pads.filter(vis).length,
      jog: !!jog && vis(jog), jogRect: jr ? { x: Math.round(jr.x), y: Math.round(jr.y), w: Math.round(jr.width), h: Math.round(jr.height) } : null,
      jogInView: !!jr && jr.left >= 0 && jr.right <= innerWidth && jr.top >= 0 && jr.bottom <= innerHeight,
      scrollW: document.documentElement.scrollWidth, bodyScrollW: document.body.scrollWidth, innerW: innerWidth,
    };
  });
  const g = layout.grids;
  const gridOk = g.length === 2 && g[0].keys === 15 && g[0].cols === 5 && g[0].rows === 3 && g[1].keys === 10 && g[1].cols === 5 && g[1].rows === 2;
  const overflow = layout.scrollW > layout.innerW || layout.bodyScrollW > layout.innerW;
  const cOk = layout.rightKeys === 25 && gridOk && layout.screenKeys === 8 && layout.screenKeysVisible === 8 && layout.labelled.length === 0 && !layout.hintsOn
    && layout.pads === 48 && layout.padsVisible === 48 && layout.jog && layout.jogInView && !overflow;
  record("c", "1:1 layout: 25 right keys (3x5 + 2x5), 8 blank screen keys, 48 pads, jog visible, no overflow", cOk,
    "right keys=" + layout.rightKeys + " grids=" + g.map((x) => x.keys + " (" + x.rows + "x" + x.cols + ")").join(" + ")
    + "; screen keys=" + layout.screenKeys + " visible=" + layout.screenKeysVisible + " labelled=" + layout.labelled.length
    + "; pads=" + layout.pads + " visible=" + layout.padsVisible
    + "; jog=" + (layout.jog ? JSON.stringify(layout.jogRect) : "missing") + " in view=" + layout.jogInView
    + "; scrollWidth=" + layout.scrollW + "/" + layout.innerW, Date.now() - t);

  // Settle on Pattern 1 with playback stopped so the pattern screen is static for the input checks.
  t = Date.now();
  const settled = await settlePatternStopped(tab);
  console.log("settle: " + (settled.ok ? "ok" : "FAILED") + " (" + settled.log.join("; ") + ", " + (Date.now() - t) + " ms)");

  // d. bare ArrowRight moves the cursor
  t = Date.now();
  const before = await tab.pixels();
  const cBefore = cursor(before);
  await tab.key("ArrowRight", "ArrowRight", 39);
  await sleep(600);
  const after = await tab.pixels();
  const cAfter = cursor(after);
  await tab.saveCanvas("03-after-arrow-right.png");
  const changed = diffPixels(before, after);
  const moved = !!cBefore && !!cAfter && Math.abs(cAfter.x - cBefore.x) > 20;
  record("d", "bare ArrowRight moves the cursor on screen", changed > 0 && moved,
    "changed pixels=" + changed + "; cursor x " + (cBefore ? cBefore.x.toFixed(1) : "none") + " -> " + (cAfter ? cAfter.x.toFixed(1) : "none"), Date.now() - t);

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
  let bursts = 0, s1 = s0;
  const sel0 = listSelectionTop(s0);
  let sel1 = sel0, listDiff = 0;
  while (bursts < 4) {
    bursts++;
    for (let i = 0; i < 12; i++) { await tab.send("Input.dispatchMouseEvent", { type: "mouseWheel", x: wx, y: wy, deltaX: 0, deltaY: 2 }); await sleep(25); }
    await sleep(800);
    s1 = await tab.pixels();
    sel1 = listSelectionTop(s1);
    listDiff = diffPixels(s0, s1, { x0: 560, y0: 30, x1: 800, y1: 440 });
    if (listDiff > 0 && sel0 !== null && sel1 !== null && sel1 !== sel0) break;
  }
  await tab.saveCanvas("07-sample-editor-scrolled.png");
  const sampleTitle = titleHash(s0);
  const onSample = ![TITLE.pattern1, TITLE.master, TITLE.trackMixer].includes(sampleTitle);
  record("f", "Sample Editor: small trackpad wheel deltas (deltaY 2) move the effect list", onSample && listDiff > 0 && sel0 !== null && sel1 !== null && sel1 !== sel0,
    "screen=" + nameOf(sampleTitle) + "; bursts=" + bursts + " x 12 wheel events; list-region changed pixels=" + listDiff + "; selection outline top y " + sel0 + " -> " + sel1, Date.now() - t);

  // g. audio status
  t = Date.now();
  const st0 = await statusText(tab);
  await sleep(2000);
  const st1 = await statusText(tab);
  const parse = (s) => { const m = /audio ([\d.]+) ms avg \/ ([\d.]+) ms peak \/ ([\d.]+) ms · (\d+) callbacks · (\d+) underruns/.exec(s); return m ? { avg: +m[1], peak: +m[2], budget: +m[3], callbacks: +m[4], underruns: +m[5] } : null; };
  const a0 = parse(st0), a1 = parse(st1);
  const delta = a0 && a1 ? a1.underruns - a0.underruns : null;
  const gOk = !!a0 && !!a1 && delta === 0 && a1.callbacks - a0.callbacks > 500;
  record("g", "audio running with 0 new underruns over 2 s steady state", gOk,
    a1 ? a1.callbacks + " callbacks (+" + (a1.callbacks - a0.callbacks) + " in 2 s), " + delta + " new underruns in 2 s (" + a1.underruns + " total since boot), " + a1.avg + " ms avg / " + a1.peak + " ms peak per " + a1.budget + " ms quantum" : "status=\"" + st1 + "\"", Date.now() - t);

  const desktopErrors = [...tab.errors];
  await browser.closeTab(tab);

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
      stageVisibility: stage ? getComputedStyle(stage).visibility : "missing", stageHidden, deviceVisible: vis(document.querySelector("#device")) && !stageHidden, vw: innerWidth, vh: innerHeight };
  });
  await mob.screenshot("08-phone-390x844.png");
  record("h", "390x844: small-screen fallback visible, instrument hidden", m.gateVisible && /too small/i.test(m.text) && m.stageHidden && !m.deviceVisible,
    "viewport " + m.vw + "x" + m.vh + "; fallback visible=" + m.gateVisible + " \"" + m.text.slice(0, 50) + "...\"; stage visibility=" + m.stageVisibility, Date.now() - t);
  const mobileErrors = [...mob.errors];
  await browser.closeTab(mob);

  const errs = [...desktopErrors, ...mobileErrors];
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
process.exit(failed === 0 && results.length >= 9 ? 0 : 1);
