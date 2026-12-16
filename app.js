(function () {
  const statusEl = document.querySelector("#status");
  const startEl = document.querySelector("#start");
  const device = document.querySelector("#device");
  const screen = document.querySelector("#screen");
  const ctx = screen.getContext("2d", { alpha: false });
  const frame = ctx.createImageData(800, 480);

  const screenKeys = document.querySelector("#screen-keys");
  for (let i = 0; i < 8; i++) {
    screenKeys.appendChild(button(String(i + 1), { "data-btn": String(i) }));
  }

  const keyNames = [
    [8, "params"], [9, "perf"], [10, "file"], [11, "config"],
    [12, "master"], [17, "song"], [18, "note"], [19, "instr"],
    [20, "vol"], [21, "fx"], [22, "pattern"], [23, "play"],
    [13, "load"], [14, "sample"], [15, "edit"], [16, "smp rec"],
    [24, "copy"], [25, "insert"], [27, "delete"], [28, "rec"],
    [29, "shift"]
  ];
  const keys = document.querySelector("#keys");
  for (const [id, label] of keyNames) {
    keys.appendChild(button(label, { "data-btn": String(id) }));
  }

  const padLabels = [
    "", "", "", "", "", "", "", "", "", "", "", "",
    "q", "w", "e", "r", "t", "y", "u", "i", "o", "p", "[", "]",
    "a", "s", "d", "f", "g", "h", "j", "k", "l", ";", "'", "\\",
    "z", "x", "c", "v", "b", "n", "m", ",", ".", "/", "-", "="
  ];
  const pads = document.querySelector("#pads");
  for (let i = 0; i < 48; i++) {
    pads.appendChild(button(padLabels[i], { "data-pad": String(i) }));
  }

  function button(label, attrs) {
    const el = document.createElement("button");
    el.type = "button";
    el.textContent = label;
    for (const [key, value] of Object.entries(attrs)) {
      el.setAttribute(key, value);
    }
    return el;
  }

  function say(text) {
    statusEl.textContent = text;
  }

  if (!window.crossOriginIsolated || !window.SharedArrayBuffer) {
    say("this page needs cross-origin isolation. reload once the service worker is active.");
    startEl.hidden = true;
    return;
  }

  const script = document.createElement("script");
  script.src = "tracker.js";
  script.onload = function () { boot().catch(function (error) { say(String(error)); }); };
  script.onerror = function () { say("tracker.js did not load"); };
  document.body.appendChild(script);

  let mod = null;
  let output = null;
  let savedEpoch = 0;
  let lastSeq = -1;
  const heldKeys = new Set();

  async function boot() {
    say("loading firmware");
    mod = await createTracker({
      locateFile: function (path) { return path; },
      print: function (text) { console.log(text); },
      printErr: function (text) { console.error(text); },
      onRuntimeInitialized: function () { loadDisk(this); }
    });
    wireControls();
    wireKeys();
    wireDrop();
    wireMidi();
    mod._tracker_start_audio();
    requestAnimationFrame(paint);
    setInterval(flushDisk, 3000);
    setInterval(drainMidi, 20);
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

  function wireControls() {
    document.querySelectorAll("[data-btn]").forEach(function (el) {
      const id = Number(el.dataset.btn);
      el.addEventListener("pointerdown", function (event) {
        event.preventDefault();
        mod._tracker_push_button(id, 1);
        el.classList.add("down");
        try { el.setPointerCapture(event.pointerId); } catch (err) {}
      });
      const up = function () {
        mod._tracker_push_button(id, 0);
        el.classList.remove("down");
      };
      el.addEventListener("pointerup", up);
      el.addEventListener("pointercancel", up);
    });
    document.querySelectorAll("[data-pad]").forEach(function (el) {
      const id = Number(el.dataset.pad);
      el.addEventListener("pointerdown", function (event) {
        event.preventDefault();
        mod._tracker_push_pad(id, 1);
        try { el.setPointerCapture(event.pointerId); } catch (err) {}
      });
      const up = function () { mod._tracker_push_pad(id, 0); };
      el.addEventListener("pointerup", up);
      el.addEventListener("pointercancel", up);
    });
    document.querySelectorAll("[data-jog]").forEach(function (el) {
      el.addEventListener("pointerdown", function (event) {
        event.preventDefault();
        mod._tracker_push_encoder(Number(el.dataset.jog));
      });
    });
    window.addEventListener("wheel", function (event) {
      if (!mod) {
        return;
      }
      event.preventDefault();
      const delta = Math.sign(event.deltaY || event.deltaX);
      if (delta) {
        mod._tracker_push_encoder(delta > 0 ? -1 : 1);
      }
    }, { passive: false });
    startEl.addEventListener("click", resume);
    window.addEventListener("keydown", resume, { once: false });
  }

  function resume() {
    if (!mod) {
      return;
    }
    mod._tracker_resume_audio();
    if (mod._tracker_audio_state() === 1) {
      startEl.hidden = true;
    }
  }

  const codeButtons = {
    Digit1: 0, Digit2: 1, Digit3: 2, Digit4: 3, Digit5: 4, Digit6: 5, Digit7: 6, Digit8: 7,
    F1: 8, F2: 9, F3: 10, F4: 11, F5: 12, F6: 13, F7: 14, F8: 15, F9: 16, F10: 17, F11: 18, F12: 19,
    Backquote: 22, Space: 23, Enter: 28, Backspace: 27, Delete: 27, Insert: 25,
    ShiftLeft: 29, ShiftRight: 29
  };
  const padCodes = {
    KeyQ: 12, KeyW: 13, KeyE: 14, KeyR: 15, KeyT: 16, KeyY: 17, KeyU: 18, KeyI: 19, KeyO: 20, KeyP: 21,
    BracketLeft: 22, BracketRight: 23,
    KeyA: 24, KeyS: 25, KeyD: 26, KeyF: 27, KeyG: 28, KeyH: 29, KeyJ: 30, KeyK: 31, KeyL: 32,
    Semicolon: 33, Quote: 34, Backslash: 35,
    KeyZ: 36, KeyX: 37, KeyC: 38, KeyV: 39, KeyB: 40, KeyN: 41, KeyM: 42,
    Comma: 43, Period: 44, Slash: 45, Minus: 46, Equal: 47
  };

  function wireKeys() {
    window.addEventListener("keydown", function (event) {
      if (!mod) {
        return;
      }
      if (event.repeat && !event.code.startsWith("Arrow")) {
        return;
      }
      if (event.code.startsWith("Arrow")) {
        event.preventDefault();
        if (event.altKey) {
          const arrows = { ArrowUp: 26, ArrowDown: 31, ArrowLeft: 30, ArrowRight: 32 };
          if (!heldKeys.has(event.code)) {
            heldKeys.add(event.code);
            mod._tracker_push_button(arrows[event.code], 1);
          }
        } else if (!event.repeat || true) {
          const dir = (event.code === "ArrowUp" || event.code === "ArrowRight") ? 1 : -1;
          mod._tracker_push_encoder(dir);
        }
        return;
      }
      if (event.ctrlKey && event.code === "KeyC") {
        event.preventDefault();
        mod._tracker_push_button(24, 1);
        mod._tracker_push_button(24, 0);
        return;
      }
      if (event.ctrlKey && event.code === "Minus") {
        event.preventDefault();
        tap(20);
        return;
      }
      if (event.ctrlKey && event.code === "Equal") {
        event.preventDefault();
        tap(21);
        return;
      }
      if (event.ctrlKey || event.metaKey || event.altKey) {
        return;
      }
      if (padCodes[event.code] != null) {
        event.preventDefault();
        if (!heldKeys.has(event.code)) {
          heldKeys.add(event.code);
          mod._tracker_push_pad(padCodes[event.code], 1);
        }
        return;
      }
      if (codeButtons[event.code] != null) {
        event.preventDefault();
        if (!heldKeys.has(event.code)) {
          heldKeys.add(event.code);
          mod._tracker_push_button(codeButtons[event.code], 1);
        }
      }
    });
    window.addEventListener("keyup", function (event) {
      if (!mod || !heldKeys.has(event.code)) {
        return;
      }
      heldKeys.delete(event.code);
      if (event.code.startsWith("Arrow") && event.altKey) {
        const arrows = { ArrowUp: 26, ArrowDown: 31, ArrowLeft: 30, ArrowRight: 32 };
        mod._tracker_push_button(arrows[event.code], 0);
        return;
      }
      if (padCodes[event.code] != null) {
        mod._tracker_push_pad(padCodes[event.code], 0);
      }
      if (codeButtons[event.code] != null) {
        mod._tracker_push_button(codeButtons[event.code], 0);
      }
    });
  }

  function tap(id) {
    mod._tracker_push_button(id, 1);
    mod._tracker_push_button(id, 0);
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
      console.warn(error);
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
      const status = type >= 0xF0 ? type : (type | channel);
      if (type >= 0xF8 || type === 0xC0 || type === 0xD0) {
        output.send(type >= 0xF8 ? [status] : [status, view[3] & 127]);
      } else {
        output.send([status, view[3] & 127, view[4] & 127]);
      }
    }
  }

  const stages = ["starting", "waiting for storage", "mounting the sd card", "booting the firmware", "running"];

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
        }
      }
      document.querySelectorAll("[data-pad]").forEach(function (el) {
        el.style.setProperty("--glow", String(mod._tracker_led(Number(el.dataset.pad)) / 255));
      });
      const stats = new Uint32Array(mod.HEAPU8.buffer, mod._tracker_audio_stats(), 8);
      const stage = mod._tracker_boot_stage();
      if (stage < 4) {
        say(stages[stage] || "booting");
      } else {
        const avg = (stats[5] / 1000).toFixed(2);
        const peak = (stats[3] / 1000).toFixed(2);
        say("audio " + avg + " ms avg / " + peak + " ms peak / 2.90 ms · " + stats[0] + " callbacks · " + stats[1] + " underruns");
      }
      if (mod._tracker_audio_state() === 1) {
        startEl.hidden = true;
      }
      if (mod._tracker_reset_requested()) {
        window.location.reload();
        return;
      }
    }
    requestAnimationFrame(paint);
  }
})();
