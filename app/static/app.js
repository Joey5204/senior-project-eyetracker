// Eye Communicator front end.
// Pointer source: mouse (default) or gaze (server-sent events from the tracker).
// Selection: each target has its own accumulated look time (see the dwell section). Click also selects instantly.
// Layouts: "grid" (categories | video | words, needs x and y) and "side" (one strip of zones, needs only x).

(() => {
  "use strict";

  const $ = (s) => document.querySelector(s);

  const state = {
    vocab: null,
    lang: "en",
    catId: null, // chosen category (stays chosen after a word is picked)
    page: 0,     // page of words shown for that category
    catPage: 0,  // page of categories shown on the left
    layout: "grid", // or "side": one strip of zones along the bottom, chosen by the left-right gaze position alone
    sideCols: 6,    // number of zones in the strip (the calibration may lower it)
    // level: "sleep" (only Choose and Emergency react) | "home" | "words" | "tools" | "video"
    side: { level: "home", awake: true, resume: false, active: 0, pages: {}, col: -1, since: 0 },
    sleepS: 25,
    sideWake: true, // false: the strip is always awake (setting side.wake, or ?wake=0)
    sentence: [],
    mode: "mouse", // or "gaze"
    pointer: { x: -1, y: -1 },
    dwellCfg: {}, // ms to select, per kind of target (from vocab.json "dwell")
    blockedPos: null, // grid position that must be left before it can fire again
    lockUntil: 0,
    lastGazeAt: 0,
    started: false,
  };

  let es = null; // EventSource for gaze
  let speechChain = Promise.resolve();

  // Calibration state. phase: "idle" | "aim" | "capture" | "review" | "done" (result showing).
  // `run` is bumped whenever a calibration is cancelled, so a stale run stops by itself.
  const cal = {
    active: false, phase: "idle", collecting: false, buffer: [], run: 0,
    asker: null, pending: null, captured: [], recent: [], live: null, liveVec: null,
    cur: 0, reviewCls: "", resultCls: "",
    axis: "xy", // "xy" = the 3x3 grid, "x" = the three side-to-side readings
  };

  // ---------- small helpers ----------
  const store = {
    get(k) { try { return localStorage.getItem(k); } catch (e) { return null; } },
    set(k, v) { try { localStorage.setItem(k, v); } catch (e) { /* ignore */ } },
  };

  const label = (obj) => (obj && (obj[state.lang] || obj.en)) || "";
  const ui = (key) => label(state.vocab.ui[key]);

  function hasThai() {
    const v = state.vocab;
    const any = (o) => o && o.th && o.th.trim();
    return v.categories.some((c) => any(c.label) || c.words.some((w) => any(w.label)));
  }

  // ---------- rendering ----------
  function renderBar() {
    $("#btn-speak").textContent = ui("speak");
    $("#btn-clear").textContent = ui("clear");
    $("#btn-help").textContent = ui("help");
    $("#help-text").textContent = ui("help_banner");
    $("#help-cancel").textContent = ui("cancel");
    $("#start-text").textContent = ui("start");
    $("#v-prev").setAttribute("aria-label", ui("prev"));
    $("#v-play").setAttribute("aria-label", ui("play"));
    $("#v-next").setAttribute("aria-label", ui("next"));
    $("#v-vdown").textContent = "\u2212  " + ui("quieter");
    $("#v-vup").textContent = "+  " + ui("louder");
    renderVolume();

    const box = $("#sentence");
    box.textContent = "";
    if (!state.sentence.length) {
      const p = document.createElement("span");
      p.className = "placeholder";
      p.textContent = ui("placeholder");
      box.appendChild(p);
      return;
    }
    for (const w of state.sentence) {
      const c = document.createElement("span");
      c.className = "chip";
      c.textContent = label(w.label);
      box.appendChild(c);
    }
  }

  // kind decides how long it takes to select: "word", "category", "nav", "speak", "clear", "help", "video"
  function makeTile(key, text, cls, kind, act, hue) {
    const b = document.createElement("button");
    b.className = "target tile " + (cls || "");
    b.dataset.pos = key; // unique key: used for progress memory and the post-select lock
    b.dataset.kind = kind;
    b.textContent = text;
    if (hue !== undefined) b.style.setProperty("--hue", hue);
    b._act = act;
    b.addEventListener("click", () => fire(b)); // instant select by click
    return b;
  }

  const wordsPerPage = () => state.vocab.dwell.words_per_page || 4;

  // categories_per_page (in vocab.json) limits how many categories show at once so the boxes stay big;
  // a "More" box then flips to the next group. 0 or missing = show them all.
  const catsPerPage = () => state.vocab.dwell.categories_per_page || 0;

  function renderCats() {
    const box = $("#cats");
    box.textContent = "";
    const v = state.vocab;
    const per = catsPerPage();
    const paged = per > 0 && v.categories.length > per;
    const pages = paged ? Math.ceil(v.categories.length / per) : 1;
    const page = state.catPage % pages;
    const first = paged ? page * per : 0;
    const shown = paged ? v.categories.slice(first, first + per) : v.categories;
    shown.forEach((c, k) => {
      const hue = Math.round(((first + k) * 360) / v.categories.length); // a category keeps its colour on any page
      const b = makeTile("cat:" + c.id, label(c.label), "cat", "category", () => openCategory(c.id), hue);
      if (c.id === state.catId) b.classList.add("current");
      box.appendChild(b);
    });
    if (paged) {
      for (let i = shown.length; i < per; i++) {
        const d = document.createElement("div");
        d.className = "slot";
        box.appendChild(d);
      }
      box.appendChild(makeTile("catmore", `${ui("more")}  ${page + 1}/${pages}  \u25B6`, "more", "nav", nextCatPage));
    }
  }

  // Words: a fixed number of slots, so the layout never jumps. The last slot is
  // "More" when the category has more words than fit, otherwise it is left empty.
  function renderWords() {
    const box = $("#words");
    box.textContent = "";
    const slot = () => { const d = document.createElement("div"); d.className = "slot"; return d; };
    const per = wordsPerPage();
    const cat = state.vocab.categories.find((c) => c.id === state.catId);
    if (!cat) {
      const h = document.createElement("div");
      h.className = "hint-col";
      h.textContent = ui("pick_category");
      box.appendChild(h);
      return;
    }
    const pages = Math.max(1, Math.ceil(cat.words.length / per));
    const page = state.page % pages;
    const shown = cat.words.slice(page * per, page * per + per);
    for (const w of shown) box.appendChild(makeTile("word:" + w.id, label(w.label), "word", "word", () => pickWord(w)));
    for (let i = shown.length; i < per; i++) box.appendChild(slot());
    if (pages > 1) {
      box.appendChild(makeTile("more", `${ui("more")}  ${page + 1}/${pages}  \u25B6`, "more", "nav", nextPage));
    } else {
      box.appendChild(slot());
    }
  }

  function renderGrid() {
    if (state.layout === "belt" && window.Belt) { window.Belt.render(); return; }
    if (state.layout === "side") { renderStrip(); return; }
    renderCats();
    renderWords();
  }

  function renderAll() {
    if (window.EchoSubmenu) EchoSubmenu.close(); // labels may change language
    renderBar();
    renderGrid();
    const btn = $("#btn-lang");
    btn.hidden = !hasThai();
    btn.textContent = state.lang === "en" ? "\u0e44\u0e17\u0e22" : "English";
  }

  // ---------- side-to-side layout ----------
  // For people who can only look left and right. One strip of equal zones runs along the bottom and the
  // left-right gaze position alone says which zone is looked at. The strip shows one "level" at a time:
  //   home: categories | More | Tools      words: words | More | Back
  //   tools: Emergency, Speak, Clear, Video | Back      video: previous, play, next, quieter, louder | Back
  // Tiles that do not fit are paged with a More zone, so a strip with fewer zones just has more pages.
  const sideLevel = () => state.side.level;

  function goLevel(level) {
    state.side.level = level;
    state.side.pages[level] = 0;
    renderStrip();
  }

  const volText = (up) => `${up ? "+  " + ui("louder") : "−  " + ui("quieter")}\n${vid.muted ? ui("muted") : vid.level + "%"}`;

  function sideItems(level) {
    const v = state.vocab;
    const t = (key, text, cls, kind, act, extra) => Object.assign({ key, text, cls, kind, act }, extra);
    const sos = t("s:help", ui("help"), "sos", "help", callHelp); // Emergency: always the last zone, on every level
    if (level === "home") {
      return {
        items: v.categories.map((c, i) => t("cat:" + c.id, label(c.label), "cat", "category", () => openCategory(c.id),
          { hue: Math.round((i * 360) / v.categories.length), current: c.id === state.catId })),
        trailing: [t("s:tools", ui("tools"), "tools", "nav", () => goLevel("tools")), sos],
      };
    }
    const back = (to) => t("s:back", "◀  " + ui("back"), "back", "nav", () => goLevel(to));
    if (level === "words") {
      const cat = v.categories.find((c) => c.id === state.catId);
      return {
        items: (cat ? cat.words : []).map((w) => t("word:" + w.id, label(w.label), "word", "word", () => pickWord(w))),
        trailing: [back("home"), sos],
      };
    }
    if (level === "tools") {
      const items = [
        t("s:speak", ui("speak"), "", "speak", speakSentence),
        t("s:clear", ui("clear"), "", "clear", clearSentence),
        t("s:video", ui("video"), "", "nav", () => goLevel("video")),
      ];
      if (state.sideWake) items.push(t("s:rest", ui("rest"), "", "nav", goSleep)); // back to the video
      return { items, trailing: [back("home"), sos] };
    }
    return { // video
      items: [
        t("s:vprev", "◀◀", "", "video", () => stepVideo(-1)),
        t("s:vplay", "▶ ❚❚", "", "video", togglePlay),
        t("s:vnext", "▶▶", "", "video", () => stepVideo(1)),
        t("s:vdown", volText(false), "", "volume", () => stepVolume(-1), { repeat: true }),
        t("s:vup", volText(true), "", "volume", () => stepVolume(1), { repeat: true }),
      ],
      trailing: [back("tools"), sos],
    };
  }

  function renderStrip() {
    const box = $("#strip");
    box.textContent = "";
    box.classList.toggle("asleep", sideLevel() === "sleep");
    const C = state.sideCols;
    const level = sideLevel();
    if (level === "sleep") { // watching: only the far-left Choose zone and the far-right Emergency zone react
      const mk = (it) => { const b = makeTile(it.key, it.text, it.cls, it.kind, it.act); box.appendChild(b); };
      mk({ key: "s:wake", text: "\u25C0  " + ui("choose"), cls: "wake", kind: "nav", act: wake });
      for (let i = 2; i < C; i++) { const d = document.createElement("div"); d.className = "slot"; box.appendChild(d); }
      mk({ key: "s:help", text: ui("help"), cls: "sos", kind: "help", act: callHelp });
      return;
    }
    const { items, trailing } = sideItems(level);
    const room = C - trailing.length;              // zones left for items (and More, if needed)
    const paged = items.length > room;
    const per = paged ? Math.max(1, room - 1) : room;
    const pages = paged ? Math.ceil(items.length / per) : 1;
    const page = (state.side.pages[level] || 0) % pages;
    const shown = items.slice(page * per, page * per + per);
    const add = (it) => {
      const b = makeTile(it.key, it.text, it.cls, it.kind, it.act, it.hue);
      if (it.repeat) b.dataset.repeat = "1";
      if (it.current) b.classList.add("current");
      box.appendChild(b);
    };
    const slot = () => { const d = document.createElement("div"); d.className = "slot"; box.appendChild(d); };
    shown.forEach(add);
    for (let i = shown.length; i < per; i++) slot();
    if (paged) {
      add({ key: "s:more", text: `${ui("more")}  ${page + 1}/${pages}  ▶`, cls: "more", kind: "nav",
            act: () => { state.side.pages[level] = page + 1; renderStrip(); } });
    }
    trailing.forEach(add);
  }

  // Which zone is looked at. A zone is only left once the gaze is clearly (hysteresis) inside the next
  // one, so a gaze resting near a border does not flip back and forth. A newly entered zone counts only
  // after settle_ms, so the zones the eye merely passes on its way do not collect look time.
  function sideTarget() {
    const x = state.pointer.x;
    const strip = $("#strip");
    const n = strip.children.length;
    const sd = state.side;
    if (x < 0 || !n) { sd.col = -1; return null; }
    const r = strip.getBoundingClientRect();
    const zw = r.width / n;
    const raw = Math.min(n - 1, Math.max(0, Math.floor((x - r.left) / zw)));
    const hys = (state.vocab.side && state.vocab.side.hysteresis) || 0;
    let col = sd.col;
    if (col < 0 || col >= n) col = raw;
    else if (raw !== col) {
      const left = r.left + col * zw;
      if (x < left - hys * zw || x > left + zw + hys * zw) col = raw;
    }
    if (col !== sd.col) { sd.col = col; sd.since = performance.now(); sd.active = sd.since; }
    if (performance.now() - sd.since < ((state.vocab.side && state.vocab.side.settle_ms) || 0)) return null;
    // a submenu panel (submenu.js) covers zones 0..n-2: it gives the tile, null (dead zone) or undefined (not covered)
    const so = window.EchoSubmenu ? EchoSubmenu.sideOption(col) : undefined;
    const el = so !== undefined ? so : strip.children[col];
    return el && el.classList.contains("target") ? el : null;
  }

  // The one place that says what is being looked at, for either layout.
  const xOnly = () => state.layout === "side" || state.layout === "belt"; // layouts that only use the gaze x (three-reading calibration)

  function pointerTarget() {
    if (window.EchoSubmenu) { const t = EchoSubmenu.target(); if (t !== undefined) return t; } // submenu panel (grid, belt): x only
    if (state.layout === "belt" && window.Belt) return window.Belt.target(); // conveyor belt: see belt.js
    if (state.layout !== "side") return targetAt(state.pointer.x, state.pointer.y);
    // while the emergency alert is up there is no vertical aiming, so Cancel is a whole half of the screen
    // Cancel is the left half of the alert: Emergency is the far-right zone, so the glance that raised the
    // alert cannot cancel it by itself.
    if (help.on) {
      const c = $("#help-cancel");
      return state.pointer.x >= 0 && state.pointer.x <= c.getBoundingClientRect().right ? c : null;
    }
    return sideTarget();
  }

  // ---- wake / sleep: the strip only reacts while awake, so watching the video selects nothing ----
  function videoPlaying() {
    if (!vid.ready) return false;
    try { const st = vid.player.getPlayerState(); return st === 1 || st === 3; } catch (e) { return false; }
  }

  function wake() {
    const sd = state.side;
    sd.resume = videoPlaying();   // pause the video while the person chooses, and remember to carry on
    if (sd.resume) { try { vid.player.pauseVideo(); } catch (e) { /* ignore */ } }
    sd.awake = true;
    sd.level = "home";
    sd.pages = {};
    sd.active = performance.now();
    renderStrip();
  }

  // Go back to watching. If the video was playing when the strip woke up (and the person did not touch the
  // video buttons since), it carries on.
  function sleepNow() {
    const sd = state.side;
    if (sd.resume && !help.on) { try { vid.player.playVideo(); } catch (e) { /* ignore */ } }
    sd.resume = false;
    if (window.EchoSubmenu) EchoSubmenu.close();
    sd.awake = false;
    sd.level = "sleep";
    sd.pages = {};
  }

  function goSleep() {
    sleepNow();
    renderStrip();
    // the gaze may be resting on the new tile (Choose): it must leave that spot first
    const now = pointerTarget();
    state.blockedPos = now ? now.dataset.pos : state.blockedPos;
    state.lockUntil = performance.now() + 700;
    resetProgress();
  }

  // No selection and no change of zone for side.sleep_s: the person is just watching.
  function checkSleep(now) {
    const sd = state.side;
    if (state.layout !== "side" || !state.sideWake || !sd.awake || help.on) return;
    const idle = state.sleepS * 1000;
    if (now - sd.active > idle) goSleep();
  }

  function setLayout(layout) {
    if ((state.layout === "side" || state.layout === "belt") && state.side.awake && state.sideWake) sleepNow(); // let the video go on
    if (window.EchoSubmenu) EchoSubmenu.close();
    state.layout = layout === "side" || layout === "belt" ? layout : "grid";
    store.set("layout", state.layout);
    document.body.classList.toggle("side", state.layout === "side");
    if (window.Belt) window.Belt.refresh(); // conveyor belt layout: toggles body.belt
    $("#btn-layout").textContent = state.layout === "side" ? "Grid layout (S)" : "Side-to-side (S)";
    resetSide();
    state.side.col = -1;
    resetProgress();
    renderGrid();
    refreshCalibStatus();
  }

  function resetSide() {
    state.side.pages = {};
    state.side.awake = !state.sideWake;
    state.side.level = state.sideWake ? "sleep" : "home";
    state.side.resume = false;
    state.side.active = performance.now();
  }

  // ---------- actions ----------
  function openCategory(id) {
    state.catId = id;
    state.page = 0;
    if (state.layout === "side") { state.side.level = "words"; state.side.pages.words = 0; }
    renderGrid();
  }

  function nextPage() {
    state.page += 1; // wraps around in renderWords
    renderWords();
  }

  function nextCatPage() {
    state.catPage += 1; // wraps around in renderCats
    renderCats();
  }

  function pickWord(w) {
    if (w.then && window.EchoSubmenu && EchoSubmenu.offer(w) === true) return; // required next step (submenu.js): the word is added once chosen
    state.sentence.push(w);
    renderBar();
    speak([w]);
    if (window.EchoSubmenu) EchoSubmenu.offer(w); // optional specifics overlay (submenu.js); ignoring it changes nothing
    // the category stays open: people usually say several words from the same one
  }

  function clearSentence() {
    if (window.EchoSubmenu) EchoSubmenu.close();
    state.sentence = [];
    renderBar();
  }

  function speakSentence() {
    if (state.sentence.length) speak(state.sentence.slice());
  }

  // ---------- speech: local audio clip first, browser TTS as fallback ----------
  function speak(items) {
    for (const it of items) {
      const snapshot = { id: it.id, text: label(it.label), lang: state.lang,
                         tts: !!(it.tts_only && it.tts_only.includes(state.lang)) }; // caretaker text: no saved clip fits
      duckVideo(true); // lower the video's sound while we talk
      speechChain = speechChain.then(() => playItem(snapshot)).catch(() => {}).then(() => duckVideo(false));
    }
  }

  function playItem(it) {
    return new Promise((resolve) => {
      let finished = false;
      let fellBack = false;
      const finish = () => { if (!finished) { finished = true; resolve(); } };
      const fallback = () => {
        if (fellBack || finished) return;
        fellBack = true;
        speakTTS(it.text, it.lang).then(finish);
      };
      if (it.tts) { fallback(); setTimeout(finish, 15000); return; } // custom or edited text: browser voice only
      const a = new Audio(`/static/audio/${it.lang}/${it.id}.mp3`);
      a.onended = finish;
      a.onerror = fallback;
      const p = a.play();
      if (p && p.catch) p.catch(fallback);
      setTimeout(finish, 15000); // safety so the queue never hangs
    });
  }

  function speakTTS(text, lang) {
    return new Promise((resolve) => {
      if (!("speechSynthesis" in window) || !text) return resolve();
      const u = new SpeechSynthesisUtterance(text);
      u.lang = lang === "th" ? "th-TH" : "en-US";
      u.onend = resolve;
      u.onerror = resolve;
      window.speechSynthesis.speak(u);
      setTimeout(resolve, 8000);
    });
  }

  // ---------- dwell selection ----------
  // Every target keeps its own look time. Looking away pauses it (it is not lost); it is only
  // forgotten after `memory_ms` without being looked at. Selecting anything clears all progress,
  // so old glances cannot trigger a surprise selection later.
  const dw = { acc: new Map(), last: new Map(), prevT: 0 };

  // In the side layout every look from left to right sweeps across the zones in between, so look time is forgotten sooner.
  function memoryMs() {
    const sv = state.vocab.side;
    return state.layout === "side" && sv && sv.memory_ms ? sv.memory_ms : state.dwellCfg.memory_ms;
  }

  function needMs(el) {
    return state.dwellCfg[el.dataset.kind] || 3000;
  }

  function targetAt(x, y) {
    if (x < 0 || y < 0) return null;
    const el = document.elementFromPoint(x, y);
    return el ? el.closest(".target") : null;
  }

  function resetProgress() {
    dw.acc.clear();
    dw.last.clear();
    for (const el of document.querySelectorAll(".target")) {
      el.classList.remove("dwelling", "kept");
      el.style.setProperty("--p", 0);
    }
  }

  function fire(el) {
    if (!el._act) return;
    const pos = el.dataset.pos;
    state.side.active = performance.now();
    resetProgress();
    el.classList.add("picked");
    setTimeout(() => el.classList.remove("picked"), 250);
    el._act();
    // After the action (and any re-render), the pointer may sit on a new tile.
    // Require the pointer to leave that spot before anything can fire again.
    const now = pointerTarget();
    state.blockedPos = now ? now.dataset.pos : pos;
    state.lockUntil = performance.now() + 700;
  }

  // "Hold" buttons (volume): keep acting every volume_repeat_ms for as long as they are looked at.
  // Unlike fire(), this does not lock the pointer, so the next step comes without looking away.
  function repeatFire(el) {
    const pos = el.dataset.pos;
    for (const k of [...dw.acc.keys()]) {
      if (k !== pos) { dw.acc.delete(k); dw.last.delete(k); }
    }
    el._act();
    const again = state.dwellCfg.volume_repeat_ms || 600;
    dw.acc.set(pos, Math.max(0, needMs(el) - again));
  }

  // Show each target's progress: bright ring while looked at, dim ring while it is only remembered.
  function paintProgress(current) {
    for (const el of document.querySelectorAll(".target")) {
      const acc = dw.acc.get(el.dataset.pos) || 0;
      const p = Math.min(1, acc / needMs(el));
      el.style.setProperty("--p", p.toFixed(3));
      el.classList.toggle("dwelling", el === current);
      el.classList.toggle("kept", el !== current && p > 0);
    }
  }

  function loop(now) {
    const dt = dw.prevT ? Math.min(now - dw.prevT, 100) : 0; // a hidden tab must not add minutes at once
    dw.prevT = now;
    // In gaze mode, no fresh sample for 400 ms means the tracker lost the eye:
    // ignore the last position so a frozen dot can never select anything.
    const gazeStale = state.mode === "gaze" && now - state.lastGazeAt > 400;
    // While the calibration dots are showing, hide the cursor: it would only distract.
    const hideDot = gazeStale || (cal.active && cal.phase !== "done");
    if (cal.active) hudTick(now);
    $("#gaze-dot").style.visibility = hideDot ? "hidden" : "visible";
    const el = state.started && !gazeStale && !cal.active ? pointerTarget() : null;
    const pos = el ? el.dataset.pos : null;
    checkSleep(now);

    if (state.blockedPos !== null && pos !== state.blockedPos) state.blockedPos = null;

    let current = null;
    if (el && pos !== state.blockedPos && now >= state.lockUntil) {
      current = el;
      dw.acc.set(pos, (dw.acc.get(pos) || 0) + dt);
      dw.last.set(pos, now);
    }
    for (const [k, t] of dw.last) {
      if (now - t > memoryMs()) { dw.last.delete(k); dw.acc.delete(k); }
    }
    paintProgress(current);
    if (state.layout === "belt" && window.Belt) window.Belt.tick(now, dt, current);
    if (current && dw.acc.get(pos) >= needMs(current)) {
      if (current.dataset.repeat) repeatFire(current); else fire(current);
    }
    requestAnimationFrame(loop);
  }

  // ---------- pointer sources ----------
  window.addEventListener("mousemove", (e) => {
    if (state.mode !== "mouse") return;
    state.pointer.x = e.clientX;
    state.pointer.y = e.clientY;
  });

  function setMode(mode) {
    state.mode = mode;
    store.set("mode", mode);
    document.body.classList.toggle("gaze", mode === "gaze");
    $("#gaze-dot").hidden = mode !== "gaze";
    if (es) { es.close(); es = null; }
    if (mode === "gaze") {
      es = new EventSource("/api/stream");
      es.onmessage = (ev) => {
        let s;
        try { s = JSON.parse(ev.data); } catch (e) { return; }
        state.lastGazeAt = performance.now();
        if (cal.collecting && s.raw) cal.buffer.push(s.raw); // calibration reads the raw angles
        if (cal.active && s.raw) {
          cal.live = s.raw;
          cal.liveVec = s.vec || null;
          cal.recent.push([state.lastGazeAt, s.raw[0], s.raw[1]]);
          while (cal.recent.length && state.lastGazeAt - cal.recent[0][0] > 1500) cal.recent.shift();
        }
        if (xOnly()) {
          // only x counts: sx comes from the side-to-side calibration, otherwise fall back to the grid x
          const sx = typeof s.sx === "number" ? s.sx : s.x;
          if (typeof sx !== "number") { state.pointer.x = state.pointer.y = -1; return; }
          const r = $("#strip").getBoundingClientRect(); // (hidden in the belt layout: y is then the middle of the screen)
          state.pointer.x = sx * window.innerWidth;
          state.pointer.y = cal.active || state.layout === "belt" || !r.height ? window.innerHeight * 0.5 : r.top + r.height / 2;
          $("#gaze-dot").style.transform = `translate(${state.pointer.x}px, ${state.pointer.y}px)`;
          return;
        }
        if (typeof s.x !== "number" || typeof s.y !== "number") {
          state.pointer.x = state.pointer.y = -1; // raw-only sample and no calibration yet
          return;
        }
        state.pointer.x = s.x * window.innerWidth;
        state.pointer.y = s.y * window.innerHeight;
        const dot = $("#gaze-dot");
        dot.style.transform = `translate(${state.pointer.x}px, ${state.pointer.y}px)`;
      };
    } else {
      state.pointer.x = state.pointer.y = -1;
    }
    updateBadge();
  }

  function updateBadge() {
    const b = $("#mode-badge");
    b.className = "";
    if (state.mode === "mouse") {
      b.textContent = "Mouse mode";
    } else if (performance.now() - state.lastGazeAt < 1000) {
      b.textContent = "Gaze: live";
      b.className = "live";
    } else {
      b.textContent = "Gaze: no signal";
      b.className = "nosignal";
    }
  }

  // ---------- keyboard / start ----------
  function toggleLang() {
    if (!hasThai()) return;
    state.lang = state.lang === "en" ? "th" : "en";
    store.set("lang", state.lang);
    document.documentElement.lang = state.lang;
    renderAll();
  }

  function begin() {
    if (state.started) return;
    state.started = true;
    $("#start").classList.add("hidden");
    // Browsers only allow audio after a user gesture; this unlocks it.
    if ("speechSynthesis" in window) window.speechSynthesis.speak(new SpeechSynthesisUtterance(""));
  }

  window.addEventListener("keydown", (e) => {
    if (e.target && e.target.tagName === "INPUT") {   // typing in a text box: no shortcuts
      if (e.key === "Enter") saveVideoSource();
      else if (e.key === "Escape") closeVideoSetup();
      return;
    }
    if (!state.started) { begin(); return; }
    const k = e.key.toLowerCase();
    if (!$("#video-setup").hidden) { if (k === "escape") closeVideoSetup(); return; }
    if (help.on && k === "escape") { cancelHelp(); return; }
    if (cal.active) {
      if (["shift", "control", "alt", "meta", "tab"].includes(k)) return;
      e.preventDefault(); // Space must not scroll or click a focused button
      if (e.repeat) return;
      if (k === "escape") cancelCalibration();
      else if (cal.asker) cal.asker.key(k);
      return;
    }
    if (k === "g") setMode(state.mode === "mouse" ? "gaze" : "mouse");
    else if (k === "c") runCalibration();
    else if (k === "s") setLayout(state.layout === "side" ? "grid" : "side");
    else if (k === "b") setLayout(state.layout === "belt" ? "grid" : "belt");
    else if (k === "v") openVideoSetup();
    else if (k === "l") toggleLang();
    else if (k === "f") {
      if (document.fullscreenElement) document.exitFullscreen();
      else document.documentElement.requestFullscreen().catch(() => {});
    }
  });
  $("#start").addEventListener("click", begin);
  $("#btn-lang").addEventListener("click", toggleLang);
  $("#btn-layout").addEventListener("click", () => { if (state.started && !cal.active) setLayout(state.layout === "side" ? "grid" : "side"); });
  $("#btn-belt").addEventListener("click", () => { if (state.started && !cal.active) setLayout(state.layout === "belt" ? "grid" : "belt"); });
  $("#btn-video").addEventListener("click", () => { if (state.started && !cal.active) openVideoSetup(); });
  $("#video-save").addEventListener("click", saveVideoSource);
  $("#video-reset").addEventListener("click", resetVideoSource);
  $("#video-close").addEventListener("click", closeVideoSetup);
  $("#btn-calib").addEventListener("click", () => { if (state.started && !cal.active) runCalibration(); });

  // ---------- calibration ----------
  // 9 dots, visited in a snake path so the eye never has to jump far. Outer dots sit
  // 10% in from the edges: people cannot hold a gaze on the very edge, and the tiles
  // you actually select have their centres inside that area anyway.
  // Each dot is a small conversation: aim -> press Capture -> look at what was measured
  // -> Accept or Redo. Nothing is timed except the 1.3 s of measuring itself.
  const CAL_POINTS = [
    [0.10, 0.12], [0.50, 0.12], [0.90, 0.12],
    [0.90, 0.50], [0.50, 0.50], [0.10, 0.50],
    [0.10, 0.88], [0.50, 0.88], [0.90, 0.88],
  ];
  // Side-to-side layout: three readings on one line. "Left" and "right" are the furthest the person can
  // comfortably look, so a small eye movement can still cover the whole width (see sideSummary).
  const CAL_SIDE = [[0.05, 0.5], [0.5, 0.5], [0.95, 0.5]];
  const CAL_SIDE_HINT = ["as far LEFT as is comfortable (if the dot is too far, go as far as you can)",
                         "straight ahead, at the centre",
                         "as far RIGHT as is comfortable (if the dot is too far, go as far as you can)"];
  const calPts = () => (cal.axis === "x" ? CAL_SIDE : CAL_POINTS);
  const CAL_IGNORE_MS = 300;   // after pressing Capture: eye is still settling, samples ignored
  const CAL_COLLECT_MS = 1000; // samples kept
  const CAL_MIN_SAMPLES = 8;   // fewer than this = tracker lost the eye, only Redo is offered
  const RAD = 180 / Math.PI;

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  function median(a) {
    const s = a.slice().sort((p, q) => p - q);
    const m = s.length >> 1;
    return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
  }

  // Robust spread: median absolute deviation scaled to match a standard deviation.
  function mad(a) {
    const m = median(a);
    return 1.4826 * median(a.map((v) => Math.abs(v - m)));
  }

  // Spread of a list of [yaw, pitch] samples, in degrees.
  function spreadDeg(samples) {
    return Math.hypot(mad(samples.map((r) => r[0])), mad(samples.map((r) => r[1]))) * RAD;
  }

  // steadiness (degrees) -> colour class
  const steadyClass = (d) => (d <= 1 ? "ok" : d <= 2.5 ? "warn" : "bad");

  function calMsg(text, cls) {
    const m = $("#calib-msg");
    m.textContent = text;
    m.className = cls || "";
  }

  function calDot(p, cls) {
    const d = $("#calib-dot");
    if (p) { d.style.left = p[0] * 100 + "%"; d.style.top = p[1] * 100 + "%"; }
    d.className = "";
    void d.offsetWidth; // restart the CSS animation
    d.className = cls || "";
  }

  // Show buttons and wait for one of them (or its key). options: [{name, label, keys, primary}].
  // `extraKey(k)` may map other keys to a name. Resolves null if the calibration is cancelled.
  function ask(myRun, options, extraKey) {
    const box = $("#calib-actions");
    box.textContent = "";
    return new Promise((resolve) => {
      const done = (name) => {
        if (cal.asker !== entry) return;
        cal.asker = null;
        box.textContent = "";
        resolve(name);
      };
      const entry = {
        done,
        key(k) {
          for (const o of options) if (o.keys && o.keys.includes(k)) return done(o.name);
          const x = extraKey && extraKey(k);
          if (x) done(x);
        },
      };
      if (cal.run !== myRun) return resolve(null);
      cal.asker = entry;
      for (const o of options) {
        const b = document.createElement("button");
        b.tabIndex = -1;
        b.textContent = o.label;
        if (o.primary) b.className = "primary";
        else if (o.secondary) b.className = "secondary";
        b.addEventListener("click", () => { b.blur(); done(o.name); });
        box.appendChild(b);
      }
    });
  }

  // Measure one dot: ignore the first moments, then keep the median of the raw angles.
  // Median, not mean, so a blink or one wild sample cannot drag the result.
  async function measure(i, myRun) {
    cal.pending = i;
    calDot(null, "collect");
    cal.collecting = false;
    await sleep(CAL_IGNORE_MS);
    if (cal.run !== myRun) return null;
    cal.buffer = [];
    cal.collecting = true;
    await sleep(CAL_COLLECT_MS);
    cal.collecting = false;
    cal.pending = null;
    if (cal.run !== myRun) return null;
    const buf = cal.buffer;
    cal.buffer = [];
    if (!buf.length) return { raw: null, n: 0, spread: null };
    return {
      raw: [median(buf.map((r) => r[0])), median(buf.map((r) => r[1]))],
      n: buf.length,
      spread: spreadDeg(buf),
      spreadX: mad(buf.map((r) => r[0])) * RAD, // yaw only: what matters in the side-to-side layout
    };
  }

  // Keys 1-9 jump straight to that dot; B goes one dot back; C starts over. Available at every step.
  const jumpKey = (k) => (/^[1-9]$/.test(k) && Number(k) <= calPts().length ? "goto:" + (Number(k) - 1) : null);
  const navOptions = (i) => {
    const o = [];
    if (i > 0) o.push({ name: "back", label: "Back (B)", keys: ["b"], secondary: true });
    o.push({ name: "restart", label: "Restart (C)", keys: ["c"], secondary: true });
    return o;
  };

  // Turns a navigation answer into the object runCalibration understands.
  function navResult(a) {
    if (a === "back") return { back: true };
    if (a === "restart") return { restart: true };
    if (typeof a === "string" && a.startsWith("goto:")) return { goto: Number(a.slice(5)) };
    return null;
  }

  // The aim -> capture -> review loop for one dot.
  // Returns true (accepted), null (cancelled) or {back} / {restart} / {goto: n} when the user navigated away.
  async function captureDot(i, myRun) {
    const label = `Dot ${i + 1} of ${calPts().length}`;
    cal.cur = i;
    for (;;) {
      calDot(calPts()[i], "");
      calMsg(cal.axis === "x"
        ? `${label}: look ${CAL_SIDE_HINT[i]}. Hold still, then press Capture.`
        : `${label}: look at the dot, hold still, then press Capture. ` +
          "(Press 1-9 or click a circle to jump to another dot.)");
      drawMarks(false);
      setPhase("aim");
      let a = await ask(myRun, [{ name: "capture", label: "Capture (Space)", keys: [" ", "enter"], primary: true },
                                ...navOptions(i)], jumpKey);
      if (a === null) return null;
      if (a !== "capture") { const nav = navResult(a); if (nav.goto === i) continue; return nav; }

      setPhase("capture");
      calMsg(`${label}: measuring... keep looking at the dot.`);
      const m = await measure(i, myRun);
      if (!m || cal.run !== myRun) return null;

      setPhase("review");
      calDot(calPts()[i], "");
      const enough = m.n >= CAL_MIN_SAMPLES;
      const options = [];
      let cls;
      if (!enough) {
        cls = "bad";
        calMsg(`${label}: only ${m.n} samples. The tracker lost your eye. Check its yellow ellipse, then Redo.`, cls);
      } else {
        cls = steadyClass(m.spread);
        const how = cls === "ok" ? "Steady." : cls === "warn" ? "A bit shaky." : "Very shaky, Redo is recommended.";
        calMsg(`${label}: ${how} Gaze wobbled ${m.spread.toFixed(1)} degrees over ${m.n} samples. ` +
          "Accept it if you were looking at the dot.", cls);
        options.push({ name: "accept", label: "Accept (Space)", keys: [" ", "enter"], primary: cls !== "bad" });
      }
      cal.reviewCls = cls; // colours the frame around the whole page
      options.push({ name: "redo", label: "Redo (R)", keys: ["r"], primary: !enough });
      a = await ask(myRun, [...options, ...navOptions(i)], jumpKey);
      if (a === null) return null;
      if (a === "accept") {
        cal.captured[i] = { target: calPts()[i], raw: m.raw, n: m.n, spread: m.spread, spreadX: m.spreadX };
        return true;
      }
      if (a !== "redo") { const nav = navResult(a); if (nav.goto !== i) return nav; }
      // redo: loop and show the dot again
    }
  }

  function setPhase(p) {
    cal.phase = p;
    $("#calib").dataset.phase = p;
  }

  // Draw the numbered circles. Before the result they are the 9 dots (filled once captured) and can be
  // clicked to jump to that dot. With a result, they are coloured by how well each dot was predicted.
  function drawMarks(result) {
    const box = $("#calib-marks");
    box.textContent = "";
    calPts().forEach((p, i) => {
      const m = document.createElement("div");
      m.className = "calib-mark";
      m.dataset.dot = String(i);
      if (result) {
        if (cal.axis === "x") {
          const c = cal.captured[i];
          if (c) m.classList.add(steadyClass(c.spreadX));
        } else {
          const e = result.per_point_loo_pct && result.per_point_loo_pct[i];
          if (typeof e === "number") m.classList.add(e <= 5 ? "ok" : e <= 10 ? "warn" : "bad");
        }
        m.title = "Click to redo this dot";
      } else {
        if (cal.captured[i]) m.classList.add("taken");
        if (i === cal.cur) m.classList.add("current");
        m.title = cal.captured[i] ? "Captured. Click to redo this dot" : "Click to go to this dot";
      }
      m.addEventListener("click", () => cal.asker && cal.asker.done("goto:" + i));
      m.textContent = String(i + 1);
      m.style.left = p[0] * 100 + "%";
      m.style.top = p[1] * 100 + "%";
      box.appendChild(m);
    });
  }

  const nextMissing = (from) => {
    for (let k = 1; k <= calPts().length; k++) {
      const j = (from + k) % calPts().length;
      if (!cal.captured[j]) return j;
    }
    return -1;
  };

  async function runCalibration() {
    if (cal.active) return;
    const myRun = ++cal.run;
    cal.axis = xOnly() ? "x" : "xy"; // the side-to-side and the belt layouts share the three-reading, x-only calibration
    cal.active = true;
    cal.phase = "aim";
    cal.collecting = false;
    cal.pending = null;
    cal.captured = calPts().map(() => null);
    cal.cur = 0;
    cal.reviewCls = "";
    cal.resultCls = "";
    cal.recent = [];
    cal.live = null;
    cal.liveVec = null;
    if (state.mode !== "gaze") setMode("gaze"); // calibration needs the tracker's data
    resetProgress();
    $("#calib-marks").textContent = "";
    $("#calib-actions").textContent = "";
    $("#calib-dot").hidden = false;
    $("#calib").hidden = false;

    // One loop for everything: capture the current dot, then go where the user asked
    // (back, a chosen dot, start over) or to the next dot that is still missing.
    // When all 9 are captured it fits and shows the result, where any dot can be redone.
    let cur = 0;
    let editing = false; // true while one dot is redone from the result screen
    for (;;) {
      if (!editing && cal.captured.every(Boolean)) {
        const res = await fitNow(myRun);
        if (res === undefined) return; // cancelled
        const next = await showResult(res, myRun);
        if (next === null) return;
        if (next === "finish") return endCalibration();
        if (next === "all") { cal.captured = calPts().map(() => null); cur = 0; $("#calib-dot").hidden = false; continue; }
        if (typeof next === "number") { cur = next; editing = true; $("#calib-dot").hidden = false; }
        continue;
      }
      const r = await captureDot(cur, myRun);
      if (r === null) return;
      if (r === true) {
        editing = false;
        const n = nextMissing(cur);
        if (n >= 0) cur = n;       // otherwise everything is captured: the top of the loop fits it
      } else if (r.restart) {
        cal.captured = calPts().map(() => null);
        cur = 0;
        editing = false;
      } else if (r.back) {
        cur = Math.max(0, cur - 1);
      } else if (typeof r.goto === "number") {
        cur = r.goto;
      }
    }
  }

  // POST the points. Returns the result, {error} on a failed fit, or undefined if cancelled.
  async function fitNow(myRun) {
    $("#calib-dot").hidden = true;
    $("#calib-marks").textContent = "";
    calMsg("Calculating...");
    try {
      const r = await fetch("/api/calibration", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ points: cal.captured, axis: cal.axis === "x" ? "x" : undefined,
                               screen: { w: window.innerWidth, h: window.innerHeight } }),
      });
      const body = await r.json();
      if (cal.run !== myRun) return undefined;
      return r.ok ? body : { error: body.error || "Calibration failed." };
    } catch (e) {
      return cal.run !== myRun ? undefined : { error: "Could not reach the server." };
    }
  }

  // How many zones can this person's eyes tell apart? The strip covers the whole screen width while the
  // two extremes sit at 5% and 95%, so one zone is range / 0.9 / zones wide. A zone should be at least four
  // times the gaze wobble (one standard deviation) so the gaze rests inside it. Never fewer than 4 zones.
  function sideSummary(res) {
    const got = cal.captured.filter(Boolean);
    const yaws = got.map((p) => p.raw[0] * RAD);
    const range = typeof res.range_deg === "number" ? res.range_deg : Math.max(...yaws) - Math.min(...yaws);
    const wobble = Math.max(0.3, ...got.map((p) => p.spreadX || 0));
    const max = Math.max(4, Math.min(8, Number((state.vocab.side || {}).columns) || 7));
    const fit = Math.floor(range / 0.9 / (4 * wobble));
    return { range, wobble, max, cols: Math.max(4, Math.min(max, fit)) };
  }

  // Result screen. Returns "finish", "all", a dot index to redo, or null if cancelled.
  async function showResult(res, myRun) {
    setPhase("done"); // the blue gaze cursor comes back so the user can compare it to the circles
    cal.cur = -1;
    refreshCalibStatus();
    const keyDot = (k) => (/^[1-9]$/.test(k) && Number(k) <= calPts().length ? "dot:" + (Number(k) - 1) : null);
    let a;
    if (res.error) {
      cal.resultCls = "bad";
      calMsg(`${res.error} Press C to start over.`, "bad");
      drawMarks(false);
      a = await ask(myRun, [
        { name: "all", label: "Start over (C)", keys: ["c"], primary: true },
        { name: "finish", label: "Close", keys: ["enter"] },
      ], keyDot);
    } else if (cal.axis === "x") {
      const sm = sideSummary(res);
      state.sideCols = sm.cols;                 // use as many zones as this person's eyes can reliably tell apart
      store.set("sideCols", String(sm.cols));
      state.side.col = -1;
      const verdict = sm.cols >= sm.max ? ["Good", "ok"] : sm.cols >= 5 ? ["Usable", "warn"] : ["Tight", "bad"];
      cal.resultCls = verdict[1];
      calMsg(`${verdict[0]}. You can look across about ${sm.range.toFixed(0)} degrees and your gaze wobbles about ` +
        `${sm.wobble.toFixed(1)} degrees, so the strip will use ${sm.cols} zones` +
        `${sm.cols < sm.max ? " (fewer than the " + sm.max + " it was designed for)" : ""}. ` +
        "Click a circle (or press 1-3) to redo that dot. Blue cursor = where you look now.", verdict[1]);
      drawMarks(res);
      a = await ask(myRun, [
        { name: "finish", label: "Finish (Enter)", keys: ["enter", " "], primary: verdict[1] !== "bad" },
        { name: "all", label: "Redo all (C)", keys: ["c"] },
      ], keyDot);
    } else {
      const q = res.loo_mean_pct;
      const verdict = q <= 5 ? ["Good", "ok"] : q <= 10 ? ["Usable with large tiles", "warn"] : ["Poor", "bad"];
      const deg = typeof res.loo_mean_deg === "number" ? ` (about ${res.loo_mean_deg.toFixed(1)} degrees)` : "";
      cal.resultCls = verdict[1];
      calMsg(`${verdict[0]}. Estimated error ${q.toFixed(1)}% of the screen width${deg}. ` +
        "Click a circle (or press 1-9) to redo that dot. Blue cursor = where you look now.", verdict[1]);
      drawMarks(res);
      a = await ask(myRun, [
        { name: "finish", label: "Finish (Enter)", keys: ["enter", " "], primary: verdict[1] !== "bad" },
        { name: "all", label: "Redo all (C)", keys: ["c"] },
      ], keyDot);
    }
    const m = typeof a === "string" && a.match(/^(?:dot|goto):(\d)$/); // a key (1-9) or a click on a circle
    if (m) return Number(m[1]);
    return a;
  }

  function endCalibration() {
    cal.active = false;
    cal.phase = "idle";
    cal.collecting = false;
    cal.pending = null;
    if (cal.asker) cal.asker.done(null);
    cal.asker = null;
    $("#calib-actions").textContent = "";
    $("#calib").hidden = true;
    refreshCalibStatus();
    if (state.layout === "side") renderStrip(); // the calibration may have changed the number of zones
  }

  function cancelCalibration() {
    cal.run++; // stops the running calibration loop
    endCalibration();
  }

  // ---------- live gaze panel (readout + plot), drawn every frame while calibrating ----------
  function hudTick(now) {
    const live = cal.live;
    const fresh = live && now - state.lastGazeAt < 400;
    const rec = cal.recent.filter((r) => now - r[0] <= 1500);
    const hz = rec.filter((r) => now - r[0] <= 1000).length;
    const f = (v, w) => (typeof v === "number" ? v.toFixed(3).padStart(w) : "  --  ");
    const v = cal.liveVec;
    const steady = rec.length >= 5 ? spreadDeg(rec.map((r) => [r[1], r[2]])) : null;
    const got = cal.captured.filter(Boolean);
    let span = "--";
    if (got.length >= 2) {
      const ys = got.map((p) => p.raw[0] * RAD), ps = got.map((p) => p.raw[1] * RAD);
      span = `${(Math.max(...ys) - Math.min(...ys)).toFixed(0)}x${(Math.max(...ps) - Math.min(...ps)).toFixed(0)} deg`;
    }
    const lines = [
      "GAZE VECTOR   " + (fresh ? "(live)" : "(no signal)"),
      `x ${f(v && v[0], 7)}  y ${f(v && v[1], 7)}  z ${f(v && v[2], 7)}`,
      `yaw ${fresh ? (live[0] * RAD).toFixed(1).padStart(6) : "  --  "} deg   pitch ${fresh ? (live[1] * RAD).toFixed(1).padStart(6) : "  --  "} deg`,
      `samples/s ${String(hz).padStart(3)}   steadiness ${steady === null ? " --" : steady.toFixed(1).padStart(4)} deg`,
      `dots ${got.length}/${calPts().length}   span ${span}`,
    ];
    const ro = $("#calib-readout");
    ro.textContent = lines.join("\n");
    const liveCls = steady === null ? "" : steadyClass(steady);
    ro.dataset.steady = liveCls;
    // The border around the whole page: how steady the gaze is right now while aiming,
    // how steady the capture was while reviewing, and the overall quality on the result screen.
    const frameCls = cal.phase === "review" ? cal.reviewCls : cal.phase === "done" ? cal.resultCls : fresh ? liveCls : "";
    $("#calib").dataset.steady = frameCls;
    $("#calib-legend").textContent = cal.phase === "review" ? "Border: how steady that capture was"
      : cal.phase === "done" ? "Border: overall calibration quality"
      : "Border: how steady your gaze is right now (green = good moment to capture)";
    drawPlot(rec, fresh, got);
  }

  // Raw yaw (right) vs pitch (down) in degrees, same scale on both axes.
  function drawPlot(rec, fresh, got) {
    const cv = $("#calib-plot");
    const w = cv.clientWidth, h = cv.clientHeight;
    if (!w || !h) return;
    const dpr = window.devicePixelRatio || 1;
    if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) {
      cv.width = Math.round(w * dpr);
      cv.height = Math.round(h * dpr);
    }
    const c = cv.getContext("2d");
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    c.clearRect(0, 0, w, h);
    const pts = got.map((p) => [p.raw[0] * RAD, p.raw[1] * RAD]);
    if (fresh) pts.push([cal.live[0] * RAD, cal.live[1] * RAD]);
    let x0 = -3, x1 = 3, y0 = -3, y1 = 3;
    if (pts.length) {
      x0 = Math.min(...pts.map((p) => p[0])); x1 = Math.max(...pts.map((p) => p[0]));
      y0 = Math.min(...pts.map((p) => p[1])); y1 = Math.max(...pts.map((p) => p[1]));
    }
    const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
    const halfY = Math.max(3, (y1 - y0) / 2 + 1.5, ((x1 - x0) / 2 + 1.5) * h / w);
    const scale = 0.78 * h / 2 / halfY; // 22% margin; degrees -> pixels, same on both axes
    const px = (d) => w / 2 + (d - cx) * scale;
    const py = (d) => h / 2 + (d - cy) * scale;
    c.strokeStyle = "#2a3446"; c.lineWidth = 1;
    c.strokeRect(0.5, 0.5, w - 1, h - 1);
    c.fillStyle = "#7f8ba0"; c.font = "11px monospace";
    c.textAlign = "right"; c.fillText("raw yaw > pitch v", w - 6, 14); c.textAlign = "left";
    got.forEach((p) => {
      const i = calPts().findIndex((q) => q === p.target);
      c.fillStyle = "#35d0ff";
      c.beginPath(); c.arc(px(p.raw[0] * RAD), py(p.raw[1] * RAD), 5, 0, 7); c.fill();
      c.fillStyle = "#e6edf7";
      c.fillText(String(i + 1), px(p.raw[0] * RAD) + 7, py(p.raw[1] * RAD) - 5);
    });
    if (rec.length) {
      c.strokeStyle = "rgba(255,255,255,0.35)"; c.lineWidth = 1.5;
      c.beginPath();
      rec.forEach((r, k) => { const X = px(r[1] * RAD), Y = py(r[2] * RAD); k ? c.lineTo(X, Y) : c.moveTo(X, Y); });
      c.stroke();
    }
    if (fresh) {
      c.strokeStyle = cal.pending !== null ? "#4ade80" : "#fbbf24"; c.lineWidth = 2;
      c.beginPath(); c.arc(px(cal.live[0] * RAD), py(cal.live[1] * RAD), 6, 0, 7); c.stroke();
    }
  }

  async function refreshCalibStatus() {
    const b = $("#calib-badge");
    try {
      let s = await (await fetch("/api/calibration")).json();
      if (xOnly()) s = s.side || { calibrated: false };
      if (s.calibrated && xOnly()) {
        b.textContent = `Calibrated (left-right, ${s.range_deg.toFixed(0)}\u00b0 range)`;
        b.className = "live";
      } else if (s.calibrated) {
        b.textContent = `Calibrated (~${s.loo_mean_pct.toFixed(1)}% error)`;
        b.className = "live";
      } else {
        b.textContent = "Not calibrated";
        b.className = "nosignal";
      }
    } catch (e) {
      b.textContent = "";
    }
  }

  // ---------- video panel (YouTube, controlled by our own big buttons) ----------
  const vid = { src: null, player: null, ready: false, duck: 0, errors: 0,
                level: Math.min(100, Math.max(0, Number(store.get("volume") ?? 50))), muted: false }; // 50% until the person (or caregiver) changes it: a video may be very loud

  // ---- volume: our own level (0-100, steps of 10), kept in the browser so it survives a reload ----
  function renderVolume() {
    const m = $("#v-mute");
    m.classList.toggle("muted", vid.muted || vid.level === 0);
    $("#vol-label").textContent = vid.muted || vid.level === 0 ? ui("muted") : `${ui("volume")} ${vid.level}%`;
    $("#vol-bar i").style.width = (vid.muted ? 0 : vid.level) + "%";
    m.setAttribute("aria-label", $("#vol-label").textContent);
    const dn = document.querySelector('[data-pos="s:vdown"]'), up = document.querySelector('[data-pos="s:vup"]');
    if (dn) dn.textContent = volText(false);
    if (up) up.textContent = volText(true);
  }

  // At 0% or muted the player is MUTED and its volume is left alone: calling unMute() after
  // setVolume(0) lets YouTube bring the old volume back, which is why 0% used to stay audible.
  // The player is only told about a change (mute <-> unmute, new volume), not on every step.
  const silent = () => vid.muted || vid.level === 0;

  function applyVolume() {
    renderVolume();
    if (!vid.ready || vid.duck > 0) return; // while speaking, the lowered volume stays until speech ends
    try {
      if (silent()) {
        if (vid.pMuted !== true) { vid.player.mute(); vid.pMuted = true; }
      } else {
        if (vid.pMuted !== false) { vid.player.unMute(); vid.pMuted = false; } // first, then the volume
        vid.player.setVolume(vid.level);
      }
    } catch (e) { /* ignore */ }
  }

  function stepVolume(d) {
    vid.level = Math.min(100, Math.max(0, vid.level + d * 10));
    if (d > 0) vid.muted = false; // asking for louder means: I want to hear it
    store.set("volume", vid.level);
    applyVolume();
  }

  function toggleMute() {
    vid.muted = !vid.muted;
    applyVolume();
  }

  function videoMsg(text) {
    $("#video-msg").textContent = text || "";
    $("#video-msg").style.display = text ? "flex" : "none";
  }

  // Title comes from the player, so it follows the playlist by itself.
  function showVideoTitle() {
    let t = "";
    try { t = (vid.player && vid.player.getVideoData && vid.player.getVideoData().title) || ""; } catch (e) { /* ignore */ }
    if (!t && vid.src && !vid.src.configured) t = ui("video_hint");
    $("#video-title").textContent = t;
  }

  function loadYouTubeApi() {
    return new Promise((resolve, reject) => {
      if (window.YT && window.YT.Player) return resolve();
      window.onYouTubeIframeAPIReady = resolve;
      const sc = document.createElement("script");
      sc.src = "https://www.youtube.com/iframe_api";
      sc.onerror = () => reject(new Error("offline"));
      document.head.appendChild(sc);
      setTimeout(() => reject(new Error("timeout")), 8000);
    });
  }

  async function initVideo() {
    try { vid.src = await (await fetch("/api/video-source")).json(); } catch (e) { vid.src = null; }
    if (!vid.src) { videoMsg(ui("video_off")); return; }
    startPlayer();
  }

  // (Re)create the player for vid.src. Used at start-up and when a caregiver picks another playlist.
  async function startPlayer() {
    showVideoTitle();
    videoMsg(ui("loading"));
    try {
      await loadYouTubeApi();
    } catch (e) {
      videoMsg(ui("video_off")); // the rest of the app still works without internet
      return;
    }
    if (vid.player) { try { vid.player.destroy(); } catch (e) { /* ignore */ } }
    vid.player = null;
    vid.ready = false;
    vid.pMuted = undefined; // what the new player is doing with its sound is not known yet
    vid.errors = 0;
    if (!document.getElementById("yt")) {          // destroy() removes the placeholder
      const d = document.createElement("div");
      d.id = "yt";
      $("#video-box").prepend(d);
    }
    const vars = { controls: 0, rel: 0, modestbranding: 1, disablekb: 1, playsinline: 1,
                   iv_load_policy: 3, origin: location.origin };
    const cfg = { width: "100%", height: "100%", playerVars: vars, events: {
      onReady: () => {
        vid.ready = true; videoMsg("");
        applyVolume();
        if (vid.src.playlist) { try { vid.player.setLoop(true); } catch (e) { /* ignore */ } }
        showVideoTitle();
      },
      // Nothing in this app changes the playback speed, so if it ever changes (a YouTube shortcut,
      // press-and-hold on the video), put it back to normal.
      onPlaybackRateChange: () => {
        try { if (vid.player.getPlaybackRate() !== 1) vid.player.setPlaybackRate(1); } catch (e) { /* ignore */ }
      },
      onStateChange: (e) => { if (e.data === 1) { vid.errors = 0; videoMsg(""); } showVideoTitle(); },
      onError: (e) => {
        // YouTube's error numbers: 100 not found or private, 101/150 owner blocks embedding,
        // 153 the page was opened in a way YouTube does not accept, 2 bad playlist or video id
        videoMsg(`${ui("video_error")} (YouTube error ${e && e.data})`);
        let n = 1;
        try { n = (vid.player.getPlaylist() || []).length || 1; } catch (err) { /* ignore */ }
        if (vid.src.playlist && n > 1 && ++vid.errors < n) setTimeout(() => stepVideo(1), 2000);
      },
    } };
    // a playlist needs no videoId, and the key must not be present at all (not even undefined)
    if (vid.src.playlist) { vars.listType = "playlist"; vars.list = vid.src.playlist; }
    else cfg.videoId = vid.src.video;
    clearTimeout(vid.watch);
    vid.watch = setTimeout(() => { if (!vid.ready) videoMsg(ui("video_stuck")); },
                           Number(new URLSearchParams(location.search).get("videowait")) || 15000);
    vid.player = new window.YT.Player("yt", cfg);
  }

  function togglePlay() {
    if (!vid.ready) return;
    state.side.resume = false; // the person decides now, the strip will not override it when it sleeps
    const st = vid.player.getPlayerState();
    if (st === 1 || st === 3) vid.player.pauseVideo(); else vid.player.playVideo();
  }

  // Next / previous follow the YouTube playlist. A single video just starts over.
  function stepVideo(d) {
    if (!vid.ready) return;
    state.side.resume = false;
    videoMsg("");
    if (vid.src.playlist) {
      if (d > 0) vid.player.nextVideo(); else vid.player.previousVideo();
    } else {
      vid.player.seekTo(0, true);
      vid.player.playVideo();
    }
  }

  // ---------- caregiver: choose the videos ----------
  function openVideoSetup() {
    $("#video-setup").hidden = false;
    $("#video-setup-msg").textContent = "";
    $("#video-url").value = "";
    setTimeout(() => $("#video-url").focus(), 0);
  }

  function closeVideoSetup() {
    $("#video-setup").hidden = true;
    $("#video-url").blur();
  }

  async function saveVideoSource() {
    const msg = $("#video-setup-msg");
    msg.className = "";
    msg.textContent = "Saving...";
    try {
      const r = await fetch("/api/video-source", { method: "POST", headers: { "Content-Type": "application/json" },
                                                    body: JSON.stringify({ url: $("#video-url").value }) });
      const body = await r.json();
      if (!r.ok) { msg.className = "bad"; msg.textContent = body.error || "Could not save."; return; }
      vid.src = body;
      closeVideoSetup();      // no page reload: the sentence and the started state stay as they are
      startPlayer();
    } catch (e) {
      msg.className = "bad";
      msg.textContent = "Could not reach the server.";
    }
  }

  async function resetVideoSource() {
    try { vid.src = await (await fetch("/api/video-source", { method: "DELETE" })).json(); } catch (e) { return; }
    closeVideoSetup();
    startPlayer();
  }

  // Lower the video while the app speaks, restore it afterwards.
  function duckVideo(on) {
    vid.duck = Math.max(0, vid.duck + (on ? 1 : -1));
    if (!vid.ready) return;
    try {
      if (on && vid.duck === 1 && !silent()) vid.player.setVolume(Math.min(vid.level, 15));
      else if (!on && vid.duck === 0) applyVolume(); // back to the chosen level (or still silent)
    } catch (e) { /* ignore */ }
  }

  // ---------- "I need help": spoken alert that repeats until it is cancelled ----------
  const help = { on: false, timer: null };

  function sayHelp() {
    speak([{ id: "ui_help", label: state.vocab.ui.help_phrase }]);
  }

  function callHelp() {
    if (help.on) return;
    help.on = true;
    if (window.EchoSubmenu) EchoSubmenu.close("help"); // a required step stays and is there again after the alert
    $("#help-alert").hidden = false;
    if (vid.ready) { try { vid.player.pauseVideo(); } catch (e) { /* ignore */ } }
    sayHelp();
    help.timer = setInterval(sayHelp, 9000);
  }

  function cancelHelp() {
    help.on = false;
    clearInterval(help.timer);
    $("#help-alert").hidden = true;
  }

  // ---------- vocabulary changes from the caretaker page (/customize) ----------
  // /api/vocab/version changes whenever the caretaker saves; then the new vocabulary replaces the old one in place
  // (no page reload, so the sentence, the layout and the audio permission are kept).
  async function checkVocabVersion() {
    try {
      const r = await fetch("/api/vocab/version", { cache: "no-store" });
      const { version } = await r.json();
      if (!version || !state.vocab || version === state.vocab.version) return;
      const v = await (await fetch("/api/vocab", { cache: "no-store" })).json();
      applyVocab(v);
    } catch (e) { /* server busy: try again at the next check */ }
  }

  function applyVocab(v) {
    state.vocab = v;
    if (state.catId && !v.categories.some((c) => c.id === state.catId)) { state.catId = null; state.page = 0; }
    if (state.side.level === "words" && !state.catId) state.side.level = "home";
    if (!hasThai()) state.lang = "en";
    state.catPage = 0;
    state.side.pages = {};
    resetProgress();
    renderAll();
  }

  // ---------- boot ----------
  async function init() {
    const res = await fetch("/api/vocab");
    state.vocab = await res.json();

    const params = new URLSearchParams(location.search);
    state.dwellCfg = Object.assign({}, state.vocab.dwell);
    const over = Number(params.get("dwell")); // ?dwell=600 : every target selects after 600 ms (testing)
    if (over) for (const k of ["word", "category", "nav", "speak", "clear", "help", "video", "volume", "specific"]) state.dwellCfg[k] = over;
    if (Number(params.get("memory"))) state.dwellCfg.memory_ms = Number(params.get("memory"));
    if (Number(params.get("repeat"))) state.dwellCfg.volume_repeat_ms = Number(params.get("repeat"));
    state.lang = params.get("lang") || store.get("lang") || "en";
    if (!state.vocab.languages.includes(state.lang)) state.lang = "en";
    document.documentElement.lang = state.lang;

    if (window.EchoSubmenu) EchoSubmenu.attach({ state, label, ui, makeTile, speak, renderBar, callHelp });
    $("#btn-speak")._act = speakSentence;
    $("#btn-clear")._act = clearSentence;
    $("#btn-help")._act = callHelp;
    $("#help-cancel")._act = cancelHelp;
    $("#v-prev")._act = () => stepVideo(-1);
    $("#v-play")._act = togglePlay;
    $("#v-next")._act = () => stepVideo(1);
    $("#v-vdown")._act = () => stepVolume(-1);
    $("#v-vup")._act = () => stepVolume(1);
    $("#v-mute")._act = toggleMute;
    for (const id of ["#btn-speak", "#btn-clear", "#btn-help", "#help-cancel", "#v-prev", "#v-play", "#v-next",
                      "#v-vdown", "#v-vup", "#v-mute"]) {
      const b = $(id);
      b.addEventListener("click", () => fire(b));
    }

    const sv = state.vocab.side || {};
    state.sideCols = Math.max(4, Math.min(8, Number(params.get("cols")) || Number(store.get("sideCols")) || Number(sv.columns) || 7));
    state.sideWake = params.get("wake") === "0" ? false : sv.wake !== false;
    state.sleepS = Number(params.get("sleep")) || Number(sv.sleep_s) || 25; // ?sleep=3 : seconds (testing)
    resetSide();
    const wantLayout = params.get("layout") || store.get("layout");
    state.layout = wantLayout === "side" || (wantLayout === "belt" && window.Belt) ? wantLayout : "grid";
    document.body.classList.toggle("side", state.layout === "side");
    if (window.Belt) window.Belt.refresh(); // conveyor belt layout (belt.js)
    $("#btn-layout").textContent = state.layout === "side" ? "Grid layout (S)" : "Side-to-side (S)";
    renderAll();
    setMode(params.get("mode") || store.get("mode") || "mouse");
    if (params.get("nostart") === "1") begin();

    refreshCalibStatus();
    initVideo();
    setInterval(updateBadge, 500);
    setInterval(checkVocabVersion, 4000);
    document.addEventListener("visibilitychange", () => { if (!document.hidden) checkVocabVersion(); });
    requestAnimationFrame(loop);
  }

  // what belt.js (conveyor-belt layout) needs from this file
  if (window.Belt) {
    window.Echo = { state, store, dw, help, cal, ui, label, makeTile, fire, resetProgress, renderGrid,
                    openCategory, pickWord, speakSentence, clearSentence, callHelp,
                    vid, videoPlaying, sleepNow, togglePlay, stepVideo, stepVolume, toggleMute };
    window.Belt.attach(window.Echo);
  }

  init();
})();
