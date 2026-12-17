(function () {
  const path = location.pathname;
  if (!path.endsWith("/") && !path.split("/").pop().includes(".")) {
    location.replace(path + "/" + location.search + location.hash);
    return;
  }

  const statusEl = document.querySelector("#status");
  const startEl = document.querySelector("#start");
  const labelEl = document.querySelector(".power-label");
  const device = document.querySelector("#device");
  const screen = document.querySelector("#screen");
  const glass = document.querySelector("#glass");
  const rotor = document.querySelector("#jog-rotor");
  const jog = document.querySelector("#jog");
  const ctx = screen.getContext("2d", { alpha: false });
  const frame = ctx.createImageData(800, 480);
  let mod = null;
  let output = null;
  let savedEpoch = 0;
  let lastSeq = -1;
  let armed = false;
  let jogAngle = 0;
  const heldKeys = new Set();

  const screenKeys = document.querySelector("#screen-keys");
  const soft = document.querySelector("#soft");
  for (let i = 0; i < 8; i++) {
    const el = document.createElement("button");
    el.type = "button";
    el.className = "key";
    el.dataset.btn = String(i);
    el.dataset.hint = String(i + 1);
    el.setAttribute("aria-label", "screen " + (i + 1));
    el.tabIndex = -1;
    screenKeys.appendChild(el);
    const hit = document.createElement("button");
    hit.type = "button";
    hit.dataset.btn = String(i);
    hit.setAttribute("aria-label", "screen " + (i + 1) + " on display");
    hit.tabIndex = -1;
    soft.appendChild(hit);
  }

  const gate = document.querySelector("#gate");
  const gateText = document.querySelector("#gate-text");
  // Cold-boot guard. The firmware finishes booting on Pattern 1, but a moment
  // later (racing the "demo pattern is playing" message) its own startup code
  // can switch to the Sample Loader. A one-shot Pattern press could land before
  // that switch and get overridden. Instead, watch the presented frames and,
  // until the player touches a control, steer back to Pattern whenever the
  // Sample Loader title appears. The guard closes on first input or once
  // Pattern has been on screen, unchallenged, for BOOT_SETTLE_MS.
  const SAMPLE_LOADER_TITLE = "000f4c04";
  const BOOT_SETTLE_MS = 2500;
  const BOOT_GUARD_MAX_MS = 15000;
  let bootGuard = false;
  let bootGuardStart = 0;
  let bootPatternSince = 0;
  let bootLastSteer = 0;
  let bootSteers = 0;
  let handsOn = false;

  const padHints = [];
  const padCodes = {
    KeyQ: 12, KeyW: 13, KeyE: 14, KeyR: 15, KeyT: 16, KeyY: 17, KeyU: 18, KeyI: 19, KeyO: 20, KeyP: 21,
    KeyA: 24, KeyS: 25, KeyD: 26, KeyF: 27, KeyG: 28, KeyH: 29, KeyJ: 30, KeyK: 31, KeyL: 32,
    Semicolon: 33, Quote: 34, Backslash: 35,
    KeyZ: 36, KeyX: 37, KeyC: 38, KeyV: 39, KeyB: 40, KeyN: 41, KeyM: 42,
    Comma: 43, Period: 44, Slash: 45, Minus: 46, Equal: 47
  };
  const padNames = {
    KeyQ: "q", KeyW: "w", KeyE: "e", KeyR: "r", KeyT: "t", KeyY: "y", KeyU: "u", KeyI: "i", KeyO: "o", KeyP: "p",
    KeyA: "a", KeyS: "s", KeyD: "d", KeyF: "f", KeyG: "g", KeyH: "h", KeyJ: "j", KeyK: "k", KeyL: "l",
    Semicolon: ";", Quote: "'", Backslash: "\\",
    KeyZ: "z", KeyX: "x", KeyC: "c", KeyV: "v", KeyB: "b", KeyN: "n", KeyM: "m",
    Comma: ",", Period: ".", Slash: "/", Minus: "-", Equal: "="
  };
  Object.keys(padCodes).forEach(function (code) { padHints[padCodes[code]] = padNames[code]; });
  const pads = document.querySelector("#pads");
  const padEls = [];
  const padGlow = [];
  for (let i = 0; i < 48; i++) {
    const el = document.createElement("button");
    el.type = "button";
    el.className = "pad";
    el.dataset.pad = String(i);
    if (padHints[i]) {
      el.dataset.hint = padHints[i];
    }
    el.setAttribute("aria-label", "pad " + (i + 1));
    el.tabIndex = -1;
    pads.appendChild(el);
    padEls.push(el);
    padGlow.push(-1);
  }

  function say(text) {
    if (statusEl) {
      statusEl.textContent = text;
    }
  }

  function fitScreen() {
    const foot = document.querySelector(".foot");
    const footH = foot ? foot.offsetHeight : 22;
    const inset = 28;
    const availW = window.innerWidth - inset;
    const availH = window.innerHeight - footH - inset;
    let s = Math.min(availW / 1174, availH / 863);
    if (s >= 1) {
      s = Math.max(1, Math.min(3, Math.floor(s)));
    } else {
      let sw = Math.max(320, Math.floor(800 * s));
      sw -= sw % 5;
      s = sw / 800;
    }
    document.documentElement.style.setProperty("--s", String(s));
    document.documentElement.classList.toggle("too-small", s < 0.72);
    const sw = Math.round(800 * s);
    const sh = Math.round(480 * s);
    screen.style.width = sw + "px";
    screen.style.height = sh + "px";
    screen.style.imageRendering = Number.isInteger(s) ? "pixelated" : "auto";
    const blocked = document.body.classList.contains("unsupported");
    document.body.classList.toggle("too-small", s < 0.72);
    if (!blocked && s < 0.72) {
      gate.hidden = false;
      gateText.textContent = "This window is too small to use the instrument. Widen it to about 1000 pixels, or turn a tablet sideways. A phone can read the credits page.";
    } else if (!blocked) {
      gate.hidden = true;
    }
  }
  fitScreen();
  window.addEventListener("resize", fitScreen);

  const keysToggle = document.querySelector("#keys-toggle");
  keysToggle.addEventListener("click", function (event) {
    if (event.detail > 0) {
      keysToggle.blur();
    }
    const on = document.body.classList.toggle("show-hints");
    keysToggle.setAttribute("aria-pressed", on ? "true" : "false");
  });

  function showGate(text) {
    document.body.classList.add("unsupported");
    document.body.classList.remove("too-small");
    gate.hidden = false;
    gateText.textContent = text;
    startEl.disabled = true;
    say(text);
  }

  function beginFirmware() {
    if (!window.crossOriginIsolated || typeof SharedArrayBuffer !== "function") {
      const reloads = Number(sessionStorage.getItem("tracker-coi-reloads") || "0");
      if (reloads >= 2) {
        showGate("This page could not enable the shared memory the audio thread needs. Open it over http on a computer, and let the service worker reload the tab once. Chrome, Edge, and Firefox work. WebGPU is not used.");
      } else {
        labelEl.textContent = "Preparing the page…";
        startEl.disabled = true;
        say("preparing the page");
      }
      return;
    }
    if (typeof AudioWorkletNode !== "function") {
      showGate("This browser has no AudioWorklet, so the instrument cannot run. Use a current Chrome, Edge, or Firefox. WebGPU is not used.");
      return;
    }
    if (document.body.classList.contains("too-small")) {
      return;
    }
    labelEl.textContent = "Loading the firmware…";
    startEl.disabled = true;
    const script = document.createElement("script");
    script.src = "tracker.js";
    script.onload = function () { boot().catch(function (error) { fail(String(error)); }); };
    script.onerror = function () { fail("tracker.js did not load"); };
    document.body.appendChild(script);
  }
  beginFirmware();
  window.addEventListener("resize", function () {
    if (!mod && !document.body.classList.contains("unsupported") && !document.body.classList.contains("too-small") && !document.querySelector("script[src='tracker.js']")) {
      beginFirmware();
    }
  });

  function fail(text) {
    labelEl.textContent = text;
    startEl.disabled = true;
    startEl.classList.remove("gone");
    say(text);
  }

  function power() {
    if (!mod) {
      return;
    }
    armed = true;
    mod._tracker_start_audio();
    mod._tracker_resume_audio();
    startEl.classList.add("gone");
    startEl.disabled = true;
    wireMidi();
  }

  async function boot() {
    say("loading firmware");
    mod = await createTracker({
      locateFile: function (pathName) { return pathName; },
      print: function (text) {
        console.log(text);
        if (String(text).indexOf("demo pattern is playing") !== -1 && !handsOn) {
          bootGuard = true;
          bootGuardStart = performance.now();
        }
      },
      printErr: function (text) { console.error(text); },
      onRuntimeInitialized: function () { loadDisk(this); }
    });
    wireControls();
    wireKeys();
    wireDrop();
    wireJog();
    requestAnimationFrame(paint);
    setInterval(flushDisk, 3000);
    setInterval(drainMidi, 20);
    labelEl.textContent = "Click to power on";
    startEl.disabled = false;
    fitScreen();
    say("ready");
  }

  async function loadDisk(runtime) {
    const ptr = runtime._tracker_disk_ptr();
    const bytes = runtime._tracker_disk_bytes();
    try {
      const stored = await readImage();
      if (stored && stored.byteLength === bytes) {
        new Uint8Array(runtime.HEAPU8.buffer, ptr, bytes).set(new Uint8Array(stored));
        runtime._tracker_set_disk_flag(1);
        say("restored the sd card");
        return;
      }
    } catch (error) {
      console.warn(error);
    }
    runtime._tracker_set_disk_flag(2);
    say("formatting a new sd card");
  }

  async function readImage() {
    if (navigator.storage && navigator.storage.getDirectory) {
      const root = await navigator.storage.getDirectory();
      try {
        const handle = await root.getFileHandle("tracker-sd.bin");
        const file = await handle.getFile();
        return await file.arrayBuffer();
      } catch (error) {
        if (error && error.name !== "NotFoundError") {
          throw error;
        }
      }
    }
    const db = await openDb();
    return await new Promise(function (resolve, reject) {
      const tx = db.transaction("sd", "readonly");
      const req = tx.objectStore("sd").get("image");
      req.onsuccess = function () { resolve(req.result || null); };
      req.onerror = function () { reject(req.error); };
    });
  }

  async function writeImage(bytes) {
    if (navigator.storage && navigator.storage.getDirectory) {
      const root = await navigator.storage.getDirectory();
      const handle = await root.getFileHandle("tracker-sd.bin", { create: true });
      const writable = await handle.createWritable();
      await writable.write(bytes);
      await writable.close();
      return;
    }
    const db = await openDb();
    await new Promise(function (resolve, reject) {
      const tx = db.transaction("sd", "readwrite");
      tx.objectStore("sd").put(bytes, "image");
      tx.oncomplete = resolve;
      tx.onerror = function () { reject(tx.error); };
    });
  }

  function openDb() {
    return new Promise(function (resolve, reject) {
      const req = indexedDB.open("tracker-in-a-tab", 1);
      req.onupgradeneeded = function () { req.result.createObjectStore("sd"); };
      req.onsuccess = function () { resolve(req.result); };
      req.onerror = function () { reject(req.error); };
    });
  }

  async function flushDisk() {
    if (!mod || mod._tracker_boot_stage() < 4) {
      return;
    }
    const before = mod._tracker_disk_epoch();
    if (before === savedEpoch) {
      return;
    }
    const ptr = mod._tracker_disk_ptr();
    const bytes = mod._tracker_disk_bytes();
    const snap = mod.HEAPU8.slice(ptr, ptr + bytes);
    const after = mod._tracker_disk_epoch();
    try {
      await writeImage(snap);
      if (after === before) {
        savedEpoch = before;
      }
    } catch (error) {
      console.warn(error);
    }
  }

  function mark(selector, on) {
    document.querySelectorAll(selector).forEach(function (el) {
      el.classList.toggle("down", on);
    });
  }

  function setDown(id, on) {
    document.querySelectorAll("[data-btn='" + id + "']").forEach(function (el) {
      el.classList.toggle("down", on);
    });
  }

  // Hardware controls act on pointerdown and must never keep keyboard focus:
  // a focused <button> would turn Space/Enter into a click on itself instead
  // of Play/Rec. They are tabindex=-1, and any focus they get is dropped.
  document.querySelectorAll("[data-btn], [data-pad]").forEach(function (el) {
    el.tabIndex = -1;
  });
  document.addEventListener("focusin", function (event) {
    const t = event.target;
    if (t && t.closest && t.closest("[data-btn], [data-pad]")) {
      t.blur();
    }
  });

  function wireControls() {
    document.querySelectorAll("[data-btn]").forEach(function (el) {
      const id = Number(el.dataset.btn);
      let heldPointer = false;
      el.addEventListener("pointerdown", function (event) {
        if (!mod || heldPointer) {
          return;
        }
        event.preventDefault();
        heldPointer = true;
        if (armed) {
          mod._tracker_resume_audio();
        }
        mod._tracker_push_button(id, 1);
        noteButton(id);
        setDown(id, true);
        try { el.setPointerCapture(event.pointerId); } catch (err) {}
      });
      el.addEventListener("click", function (event) { event.preventDefault(); });
      const up = function () {
        if (!heldPointer) {
          return;
        }
        heldPointer = false;
        if (mod) {
          mod._tracker_push_button(id, 0);
        }
        setDown(id, false);
      };
      el.addEventListener("pointerup", up);
      el.addEventListener("pointercancel", up);
      el.addEventListener("lostpointercapture", up);
    });
    document.querySelectorAll("[data-pad]").forEach(function (el) {
      const id = Number(el.dataset.pad);
      el.addEventListener("pointerdown", function (event) {
        if (!mod) {
          return;
        }
        event.preventDefault();
        if (armed) {
          mod._tracker_resume_audio();
        }
        touched();
        mod._tracker_push_pad(id, 1);
        el.classList.add("down");
        try { el.setPointerCapture(event.pointerId); } catch (err) {}
      });
      const up = function () {
        if (!el.classList.contains("down")) {
          return;
        }
        if (mod) {
          mod._tracker_push_pad(id, 0);
        }
        el.classList.remove("down");
      };
      el.addEventListener("pointerup", up);
      el.addEventListener("pointercancel", up);
      el.addEventListener("lostpointercapture", up);
    });
    startEl.addEventListener("click", power);
  }

  let sampleMain = false;
  let preferList = false;
  let listArmed = false;

  function touched() {
    handsOn = true;
    if (bootGuard) {
      endBootGuard("input");
    }
  }

  function endBootGuard(reason) {
    bootGuard = false;
    document.documentElement.dataset.boot = reason + ":" + bootSteers;
  }

  // FNV-1a over the thresholded title text in the top-left of the display.
  function titleHash(px) {
    let h = 0x811c9dc5;
    for (let y = 2; y < 28; y++) {
      for (let x = 4; x < 200; x++) {
        const i = (y * 800 + x) * 4;
        h ^= (0.299 * px[i] + 0.587 * px[i + 1] + 0.114 * px[i + 2]) > 110 ? 1 : 0;
        h = Math.imul(h, 0x01000193) >>> 0;
      }
    }
    return h.toString(16).padStart(8, "0");
  }

  function guardBoot(px) {
    const now = performance.now();
    if (handsOn || now - bootGuardStart > BOOT_GUARD_MAX_MS) {
      endBootGuard(handsOn ? "input" : "timeout");
      return;
    }
    if (titleHash(px) === SAMPLE_LOADER_TITLE) {
      bootPatternSince = 0;
      if (now - bootLastSteer > 300) {
        bootLastSteer = now;
        bootSteers++;
        mod._tracker_push_button(22, 1);
        mod._tracker_push_button(22, 0);
      }
      return;
    }
    if (!bootPatternSince) {
      bootPatternSince = now;
    } else if (now - bootPatternSince > BOOT_SETTLE_MS) {
      endBootGuard("settled");
    }
  }

  function noteButton(id) {
    touched();
    if (id === 15) {
      sampleMain = true;
      preferList = true;
      listArmed = false;
      return;
    }
    if (id === 8 || id === 9 || id === 10 || id === 11 || id === 12 || id === 13 || id === 14 || id === 16 || id === 17 || id === 18 || id === 19 || id === 20 || id === 21 || id === 22) {
      sampleMain = false;
      return;
    }
    if (!sampleMain) {
      return;
    }
    if (id === 0 || id === 1 || id === 2) {
      preferList = false;
      listArmed = false;
    } else if (id === 6 || id === 7) {
      preferList = true;
      listArmed = true;
    } else if (id === 5) {
      sampleMain = false;
    }
  }

  function ensureListFocus() {
    if (!mod || !sampleMain || !preferList || listArmed) {
      return;
    }
    mod._tracker_push_button(7, 1);
    mod._tracker_push_button(7, 0);
    listArmed = true;
  }

  function spinJog(dir) {
    touched();
    ensureListFocus();
    jogAngle += dir * 16;
    rotor.style.transform = "rotate(" + jogAngle + "deg)";
    if (mod) {
      mod._tracker_push_encoder(dir);
    }
  }

  function wireJog() {
    let drag = null;
    let acc = 0;
    jog.addEventListener("pointerdown", function (event) {
      if (armed && mod) {
        mod._tracker_resume_audio();
      }
      event.preventDefault();
      touched();
      drag = { x: event.clientX, y: event.clientY, id: event.pointerId };
      acc = 0;
      try { jog.setPointerCapture(event.pointerId); } catch (err) {}
    });
    jog.addEventListener("pointermove", function (event) {
      if (!drag || event.pointerId !== drag.id) {
        return;
      }
      const dx = event.clientX - drag.x;
      const dy = event.clientY - drag.y;
      drag.x = event.clientX;
      drag.y = event.clientY;
      const delta = dx - dy;
      jogAngle += delta * 0.7;
      rotor.style.transform = "rotate(" + jogAngle + "deg)";
      acc += delta;
      const step = 16;
      while (acc >= step) {
        acc -= step;
        ensureListFocus();
        if (mod) {
          mod._tracker_push_encoder(1);
        }
      }
      while (acc <= -step) {
        acc += step;
        ensureListFocus();
        if (mod) {
          mod._tracker_push_encoder(-1);
        }
      }
    });
    const end = function (event) {
      if (drag && event.pointerId === drag.id) {
        drag = null;
      }
    };
    jog.addEventListener("pointerup", end);
    jog.addEventListener("pointercancel", end);
    let wheelAcc = 0;
    const wheelPx = 16;
    device.addEventListener("wheel", function (event) {
      if (!mod) {
        return;
      }
      event.preventDefault();
      let dy = event.deltaY;
      let dx = event.deltaX;
      if (event.deltaMode === 1) {
        dy *= 32;
        dx *= 32;
      } else if (event.deltaMode === 2) {
        dy *= 800;
        dx *= 800;
      }
      const primary = Math.abs(dy) >= Math.abs(dx) ? dy : dx;
      wheelAcc += primary;
      while (wheelAcc >= wheelPx) {
        wheelAcc -= wheelPx;
        spinJog(1);
      }
      while (wheelAcc <= -wheelPx) {
        wheelAcc += wheelPx;
        spinJog(-1);
      }
    }, { passive: false, capture: true });
  }

  const codeButtons = {
    Digit1: 0, Digit2: 1, Digit3: 2, Digit4: 3, Digit5: 4, Digit6: 5, Digit7: 6, Digit8: 7,
    F1: 8, F2: 9, F3: 10, F4: 11, F5: 12, F6: 13, F7: 14, F8: 15, F9: 16, F10: 17, F11: 18, F12: 19,
    Backquote: 22, Space: 23, Enter: 28, Backspace: 27, Delete: 27, Insert: 25,
    ShiftLeft: 29, ShiftRight: 29
  };

  function wireKeys() {
    window.addEventListener("keydown", function (event) {
      if (event.key === "?" || (event.code === "Slash" && event.shiftKey)) {
        document.body.classList.add("hint-hold");
        event.preventDefault();
        return;
      }
      if (mod && !armed && !startEl.disabled && (event.code === "Space" || event.code === "Enter")) {
        event.preventDefault();
        power();
        return;
      }
      if (!mod || !armed) {
        return;
      }
      if (event.repeat && !event.code.startsWith("Arrow") && event.code !== "BracketLeft" && event.code !== "BracketRight") {
        return;
      }
      if (armed) {
        mod._tracker_resume_audio();
      }
      if (event.code.startsWith("Arrow")) {
        event.preventDefault();
        if (event.altKey && (event.code === "ArrowUp" || event.code === "ArrowDown")) {
          spinJog(event.code === "ArrowDown" ? 1 : -1);
          return;
        }
        if (event.altKey || event.ctrlKey || event.metaKey) {
          return;
        }
        const arrows = { ArrowUp: 26, ArrowDown: 31, ArrowLeft: 30, ArrowRight: 32 };
        tap(arrows[event.code]);
        flash("[data-btn='" + arrows[event.code] + "']");
        return;
      }
      if (event.ctrlKey && event.code === "KeyC") {
        event.preventDefault();
        mod._tracker_push_button(24, 1);
        mod._tracker_push_button(24, 0);
        flash("[data-btn='24']");
        return;
      }
      if (event.ctrlKey && event.code === "Minus") {
        event.preventDefault();
        tap(20);
        flash("[data-btn='20']");
        return;
      }
      if (event.ctrlKey && event.code === "Equal") {
        event.preventDefault();
        tap(21);
        flash("[data-btn='21']");
        return;
      }
      if (event.ctrlKey || event.metaKey || event.altKey) {
        return;
      }
      if (event.code === "BracketLeft" || event.code === "BracketRight") {
        event.preventDefault();
        spinJog(event.code === "BracketRight" ? 1 : -1);
        return;
      }
      if (padCodes[event.code] != null) {
        event.preventDefault();
        if (!heldKeys.has(event.code)) {
          heldKeys.add(event.code);
          touched();
          mod._tracker_push_pad(padCodes[event.code], 1);
          mark("[data-pad='" + padCodes[event.code] + "']", true);
        }
        return;
      }
      if (codeButtons[event.code] != null) {
        event.preventDefault();
        if (!heldKeys.has(event.code)) {
          heldKeys.add(event.code);
          mod._tracker_push_button(codeButtons[event.code], 1);
          noteButton(codeButtons[event.code]);
          mark("[data-btn='" + codeButtons[event.code] + "']", true);
        }
      }
    });
    window.addEventListener("keyup", function (event) {
      if (event.key === "?" || event.code === "Slash") {
        document.body.classList.remove("hint-hold");
      }
      if (!mod || !heldKeys.has(event.code)) {
        return;
      }
      event.preventDefault();
      heldKeys.delete(event.code);
      if (padCodes[event.code] != null) {
        mod._tracker_push_pad(padCodes[event.code], 0);
        mark("[data-pad='" + padCodes[event.code] + "']", false);
      }
      if (codeButtons[event.code] != null) {
        mod._tracker_push_button(codeButtons[event.code], 0);
        mark("[data-btn='" + codeButtons[event.code] + "']", false);
      }
    });
  }

  window.addEventListener("blur", function () {
    document.body.classList.remove("hint-hold");
    if (!mod) {
      heldKeys.clear();
      return;
    }
    heldKeys.forEach(function (code) {
      if (padCodes[code] != null) {
        mod._tracker_push_pad(padCodes[code], 0);
        mark("[data-pad='" + padCodes[code] + "']", false);
      } else if (codeButtons[code] != null) {
        mod._tracker_push_button(codeButtons[code], 0);
        mark("[data-btn='" + codeButtons[code] + "']", false);
      }
    });
    heldKeys.clear();
  });

  function tap(id) {
    mod._tracker_push_button(id, 1);
    mod._tracker_push_button(id, 0);
    noteButton(id);
  }

  function flash(selector) {
    const nodes = document.querySelectorAll(selector);
    nodes.forEach(function (el) { el.classList.add("down"); });
    setTimeout(function () {
      nodes.forEach(function (el) { el.classList.remove("down"); });
    }, 90);
  }

  function wireDrop() {
    device.addEventListener("dragover", function (event) {
      event.preventDefault();
      device.classList.add("hot");
    });
    device.addEventListener("dragleave", function () { device.classList.remove("hot"); });
    device.addEventListener("drop", function (event) {
      event.preventDefault();
      device.classList.remove("hot");
      acceptFiles(event.dataTransfer.files);
    });
    document.querySelector("#wav-file").addEventListener("change", function (event) {
      acceptFiles(event.target.files);
      event.target.value = "";
    });
  }

  async function acceptFiles(list) {
    for (const file of list) {
      if (!/\.wav$/i.test(file.name) && !file.type.startsWith("audio/wav")) {
        say(file.name + " is not a wav");
        continue;
      }
      await importWav(file);
    }
  }

  async function importWav(file) {
    const deadline = performance.now() + 20000;
    while (mod._tracker_import_state() === 1 && performance.now() < deadline) {
      await delay(40);
    }
    const bytes = new Uint8Array(await file.arrayBuffer());
    const cap = mod._tracker_import_staging_bytes();
    const size = Math.min(bytes.length, cap);
    new Uint8Array(mod.HEAPU8.buffer, mod._tracker_import_staging(), size).set(bytes.subarray(0, size));
    mod.ccall("tracker_import_commit", null, ["string", "number"], [file.name, size]);
    while (mod._tracker_import_state() === 1 && performance.now() < deadline) {
      await delay(40);
    }
    say(mod._tracker_import_state() === 2 ? "saved " + file.name : "could not save " + file.name);
  }

  function delay(ms) {
    return new Promise(function (resolve) { setTimeout(resolve, ms); });
  }

  async function wireMidi() {
    if (!navigator.requestMIDIAccess) {
      return;
    }
    try {
      const access = await navigator.requestMIDIAccess({ sysex: false });
      const attach = function (input) {
        input.onmidimessage = function (event) {
          if (!mod) {
            return;
          }
          const status = event.data[0] || 0;
          const d1 = event.data[1] || 0;
          const d2 = event.data[2] || 0;
          if (status >= 0xF0) {
            mod._tracker_push_midi(0, status, 0, d1, d2);
          } else {
            mod._tracker_push_midi(0, status & 0xF0, (status & 0x0F) + 1, d1, d2);
          }
        };
      };
      access.inputs.forEach(attach);
      access.onstatechange = function () { access.inputs.forEach(attach); };
      output = access.outputs.values().next().value || null;
    } catch (error) {
      if (!error || error.name !== "InvalidStateError") {
        console.warn(error);
      }
    }
  }

  function drainMidi() {
    if (!mod || !output) {
      return;
    }
    const scratch = mod._tracker_midi_scratch();
    const view = new Int32Array(mod.HEAPU8.buffer, scratch, 5);
    while (mod._tracker_pop_midi(scratch, scratch + 4, scratch + 8, scratch + 12, scratch + 16)) {
      const type = view[1];
      const channel = (view[2] - 1) & 15;
      const status = type >= 0xF8 ? type : (type | channel);
      if (type >= 0xF8 || type === 0xC0 || type === 0xD0) {
        output.send(type >= 0xF8 ? [status] : [status, view[3] & 127]);
      } else {
        output.send([status, view[3] & 127, view[4] & 127]);
      }
    }
  }

  function paint() {
    if (mod) {
      const seqPtr = mod._tracker_frame_seq_ptr();
      const seqView = new Int32Array(mod.HEAPU8.buffer, seqPtr, 1);
      const s1 = Atomics.load(seqView, 0);
      if ((s1 & 1) === 0 && s1 !== lastSeq) {
        const pixels = new Uint8Array(mod.HEAPU8.buffer, mod._tracker_present_ptr(), mod._tracker_present_bytes());
        frame.data.set(pixels);
        if (Atomics.load(seqView, 0) === s1) {
          ctx.putImageData(frame, 0, 0);
          lastSeq = s1;
          if (bootGuard) {
            guardBoot(frame.data);
          }
        }
      }
      for (let i = 0; i < padEls.length; i++) {
        const el = padEls[i];
        const led = mod._tracker_led(i) / 255;
        const on = Math.max(led, el.classList.contains("down") ? 1 : 0);
        const q = Math.round(on * 20) / 20;
        if (q !== padGlow[i]) {
          padGlow[i] = q;
          el.style.setProperty("--glow", String(q));
          el.classList.toggle("lit", q > 0.08);
        }
      }
      const stats = new Uint32Array(mod.HEAPU8.buffer, mod._tracker_audio_stats(), 8);
      if (armed && mod._tracker_boot_stage() >= 4) {
        const avg = (stats[5] / 1000).toFixed(2);
        const peak = (stats[3] / 1000).toFixed(2);
        say("audio " + avg + " ms avg / " + peak + " ms peak / 2.90 ms · " + stats[0] + " callbacks · " + stats[1] + " underruns");
      }
      if (mod._tracker_reset_requested()) {
        window.location.reload();
        return;
      }
    }
    requestAnimationFrame(paint);
  }
})();
