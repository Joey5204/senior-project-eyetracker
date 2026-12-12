// Conveyor-belt layout ("belt"): two VERTICAL belts that follow the grid layout. Items drop from the top to the bottom.
//
//   LEFT column    the category belt (categories, Speak, Clear, Slower, Faster)
//   MIDDLE column  the video = the REST area. Looking here never selects anything.
//   RIGHT column   by default a belt of the video controls + Emergency + "Stop belt".
//                  After a category is picked: that category's words as a belt (Back first, Emergency last).
//                  A word with a required follow-up (`then`) replaces the words with its options (Back, Emergency too).
//
// EYE CONTROL IS X-ONLY (like the side-to-side layout): no vertical aiming at all. Each belt has a FIXED selection spot at
// mid-height that is only highlighted (the person need not look at it). While the gaze is anywhere in the LEFT column, the
// left belt STOPS (snaps onto the nearest item) and the dwell ring fills on the item at its spot; the same for the right
// column and the right belt. When the ring is full the item is selected. The middle never selects.
// Rules: the dwell counts only while the belt stands still on an item and `settle_ms` has passed since the gaze entered the
// column; the ring belongs to ONE item (if the item at the spot changes the look time starts again); after a selection the
// gaze must leave that column once (and app.js adds its short post-selection lock), so there are no chain selections.
//
// REST: the default state. BOTH belts stand still (dimmed) and the video plays; the right belt is parked on Emergency, so a
// long look to the right still raises the alert. A glance at either side for `wake_ms` starts the belts; they then keep
// moving until the "Stop belt" item is selected (it puts the layout back to rest). `rest_ms` > 0 adds an automatic rest after
// looking at the middle that long (default 0 = off). After Stop belt the gaze must leave the belt once before it can wake again.
//
// This file only adds the layout; dwell, speech, vocabulary and gaze mapping all come from app.js (window.Echo).
(() => {
  "use strict";
  let E = null; // window.Echo, set by app.js just before it starts
  const $ = (s) => document.querySelector(s);
  const mod = (a, n) => ((a % n) + n) % n;

  const B = {
    right: "default",   // what the right column shows: "default" (video controls) | "words" | "then"
    thenId: null,       // the word whose follow-up options are showing
    L: null, R: null,   // the two belts
    speed: 1, speedSet: false, // belt speed as a multiplier: 1 = normal, steps of speed_step (ms per item = base_ms / speed)
    side: "none",       // where the gaze is: "left" | "mid" | "right" | "none"
    sideSince: 0,
    lastTargetAt: 0,
    built: false,
  };

  const DEFAULTS = { base_ms: 2500, visible: 5, pick_ms: 2000, zone: 0.5,
                     resume_ms: 500, snap_ms: 150, speed: 1, speed_step: 0.25, min_speed: 0.25, max_speed: 3,
                     wake_ms: 800, rest_ms: 0 };
  const cfg = () => Object.assign({}, DEFAULTS, (E.state.vocab && E.state.vocab.belt) || {});
  const sideCfg = () => (E.state.vocab && E.state.vocab.side) || {};
  const settleMs = () => { const c = cfg(); return c.settle_ms !== undefined ? c.settle_ms : (sideCfg().settle_ms || 0); };
  const hysteresis = () => { const c = cfg(); return c.hysteresis !== undefined ? c.hysteresis : (sideCfg().hysteresis || 0); };
  const params = () => new URLSearchParams(location.search);
  const wakeEnabled = () => E.state.sideWake && cfg().wake !== false; // false: always awake (?wake=0 or belt.wake=false)
  const awake = () => !wakeEnabled() || E.state.side.awake;

  const TEXT = { slower: { en: "Slower" }, faster: { en: "Faster" }, speed: { en: "Belt speed" },
                 play: { en: "Play / Pause" }, next: { en: "Next video" }, prev: { en: "Previous video" },
                 mute: { en: "Mute" }, stopbelt: { en: "Stop belt" }, startbelt: { en: "Start belt" },
                 wake: { en: "Look here to start" }, general: { en: "General" } };
  function say(key) { // optional translations live in vocab.json belt.labels; falls back to ui() then English
    const l = ((E.state.vocab.belt || {}).labels || {})[key] || TEXT[key];
    const s = l && (l[E.state.lang] || l.en);
    return s || ((E.state.vocab.ui || {})[key] ? E.ui(key) : key);
  }
  const tx = (o) => (o && (o[E.state.lang] || o.en)) || ""; // {en, th} -> text

  // ---------- speed ----------
  const baseMs = () => { const c = cfg(); return Number(c.base_ms) || Number(c.ms_per_item) || 2500; }; // ms_per_item: old name
  const stepOf = () => Math.max(0.05, Number(cfg().speed_step) || 0.25);
  const msPerItem = () => baseMs() / B.speed;
  function snapSpeed(v) { // a number -> nearest valid step inside the limits, or null
    v = Number(v);
    if (!isFinite(v) || v <= 0) return null;
    const c = cfg(), st = stepOf();
    return Math.min(Number(c.max_speed) || 3, Math.max(Number(c.min_speed) || st, Math.round(v / st) * st));
  }
  function validSpeed(v) { // a stored value is trusted only if it is already a valid step (old/odd values -> default)
    const n = snapSpeed(v);
    return n !== null && v !== null && v !== "" && Math.abs(Number(v) - n) < 1e-6 ? n : null;
  }
  const fmtSpeed = (m) => Number(m.toFixed(2)) + "x"; // 1 -> "1x", 1.25 -> "1.25x"

  // ---------- items ----------
  const act = (t, fn) => () => { t.needLeave = true; fn(); };
  const txt = (it) => (typeof it.text === "function" ? it.text() : it.text);

  function emergencyItem(t) {
    return { key: "b:sos", text: E.ui("help"), cls: "sos", kind: "help", dk: "help", act: act(t, E.callHelp) }; // 3 s dwell like elsewhere
  }

  function catItems() {
    const v = E.state.vocab, t = B.L;
    const it = (key, text, cls, kind, fn, extra) => Object.assign({ key, text, cls, kind, act: act(t, fn) }, extra);
    const cats = v.categories.map((c, i) => it("cat:" + c.id, E.label(c.label), "cat", "category",
      () => { E.openCategory(c.id); setRight("words"); },
      { hue: Math.round((i * 360) / v.categories.length), current: c.id === E.state.catId && B.right !== "default" }));
    return cats.concat([
      it("b:speak", E.ui("speak"), "speak", "speak", E.speakSentence),
      it("b:clear", E.ui("clear"), "clear", "clear", E.clearSentence),
      it("b:slower", "◀ " + say("slower"), "speed", "nav", () => changeSpeed(-1)),
      it("b:faster", say("faster") + " ▶", "speed", "nav", () => changeSpeed(1)),
    ]); // Emergency lives on the right side only (right belt in every state)
  }

  const findWord = (id) => { for (const c of E.state.vocab.categories) for (const w of c.words) if (w.id === id) return w; return null; };

  function videoItems(it) {
    const v = (key, text, fn, cls) => it(key, text, "video " + (cls || ""), fn, { dk: "video" });
    return [
      v("v:play", () => "▶ ❚❚  " + say("play"), E.togglePlay),
      v("v:next", () => "▶▶  " + say("next"), () => E.stepVideo(1)),
      v("v:prev", () => "◀◀  " + say("prev"), () => E.stepVideo(-1)),
      v("v:quieter", () => "−  " + E.ui("quieter"), () => E.stepVolume(-1)),
      v("v:louder", () => "+  " + E.ui("louder"), () => E.stepVolume(1)),
      v("v:mute", () => (E.vid.muted || E.vid.level === 0 ? E.ui("muted") : `${E.ui("volume")} ${E.vid.level}%`) + "\n" + say("mute"), E.toggleMute),
    ];
  }

  function rightItems() {
    const t = B.R;
    const it = (key, text, cls, fn, extra) => Object.assign({ key, text, cls, kind: "belt", act: act(t, fn) }, extra);
    if (B.right === "then") {
      const w = findWord(B.thenId), th = w && w.then;
      if (th && Array.isArray(th.options)) {
        const opts = th.options.map((o) => it("then:" + o.id, tx(o), "word", () => pickThen(w, o)));
        if (th.none) opts.push(it("then:" + th.none.id, tx(th.none) || say("general"), "word general", () => pickThen(w, th.none)));
        return opts.concat([it("b:back", "◀◀ " + E.ui("back"), "back", () => setRight("words")), emergencyItem(t)]);
      }
      B.right = "words";
    }
    if (B.right === "words") {
      const cat = E.state.vocab.categories.find((c) => c.id === E.state.catId);
      if (cat) {
        return [it("b:back", "◀◀ " + E.ui("back"), "back", () => setRight("default"))]
          .concat(cat.words.map((w) => it("word:" + w.id, E.label(w.label), "word", () => pickBeltWord(w))))
          .concat([emergencyItem(t)]);
      }
      B.right = "default";
    }
    // default: the video controls, Emergency, and the switch that stops this belt
    return videoItems(it).concat([
      emergencyItem(t),
      it("b:stop", () => say("stopbelt"), "stop", () => restNow()), // both belts stand still, like rest in the side-to-side layout
    ]);
  }

  // A picked word. A word with a REQUIRED follow-up (`then`) is not spoken yet: its options come next.
  // Otherwise the usual path (app.js pickWord: sentence, speech, and the optional `specifics` overlay if present).
  function pickBeltWord(w) {
    const th = w && w.then;
    if (th && Array.isArray(th.options) && th.options.length) { B.thenId = w.id; setRight("then"); return; }
    E.pickWord(w);
  }

  function pickThen(w, o) {
    const phrase = o && o.phrase && (o.phrase.en || o.phrase.th) ? o.phrase : null;
    if (phrase) { // one sentence part: the complete phrase, spoken with the browser voice (no recorded clip fits)
      E.pickWord({ id: w.id + "__" + o.id, label: phrase, tts_only: ["en", "th"], specifics: w.specifics });
    } else if (o === (w.then || {}).none) {
      E.pickWord(w);
    } else {
      E.pickWord(w);
      E.pickWord({ id: o.id, label: { en: o.en, th: o.th } });
    }
    setRight("words");
  }

  function setRight(level) {
    B.right = level;
    if (level !== "then") B.thenId = null;
    
    if (B.R) { B.R.pos = 0; B.R.pickKey = null; B.R.needLeave = true; }
    E.resetProgress();
    rebuild();
  }

  function rebuild() {
    if (!B.built) return;
    B.L.items = catItems();
    B.R.items = rightItems();
    B.ctlHost.dataset.level = B.right;
    for (const t of [B.L, B.R]) {
      t.pool.forEach((d) => { d.dataset.k = "x"; });
      t.pickKey = null;
    }
    B.caption.textContent = B.right === "then" ? tx((findWord(B.thenId) || {}).label) : "";
    layoutAll();
  }

  // ---------- DOM ----------
  function mkTrack(side, el) {
    const t = { side, el, items: [], pool: [], pos: 0, pickKey: null,
                needLeave: false, engaged: false, holdUntil: 0 };
    t.zone = document.createElement("div");
    t.zone.className = "belt-zone";
    el.appendChild(t.zone);
    // the pick target: a frame over the zone. Its identity (data-pos) follows the item inside it, so look time
    // belongs to one item and cannot be carried over to the next one.
    t.pick = E.makeTile("belt:" + side, "", "beltpick", "belt", () => { const it = pickItem(t); if (it) it.act(); });
    t.pick.classList.add("belt-pick");
    el.appendChild(t.pick);
    return t;
  }

  function build() {
    if (B.built) return;
    B.built = true;
    const stage = $("#stage");
    const left = document.createElement("div");
    left.id = "belt-left";
    left.className = "belt-col";
    left.innerHTML = '<div class="belt-track" id="bt-left"></div><div class="belt-wake"></div>';
    const right = document.createElement("div");
    right.id = "belt-right";
    right.className = "belt-col";
    right.dataset.level = "default";
    right.innerHTML = '<div class="belt-track" id="bt-right"><div class="belt-caption"></div></div>';
    stage.appendChild(left);
    stage.appendChild(right);
    B.leftEl = left; B.ctlHost = right;
    B.wakeEl = left.querySelector(".belt-wake");
    B.caption = right.querySelector(".belt-caption");
    B.L = mkTrack("L", $("#bt-left"));
    B.R = mkTrack("R", $("#bt-right"));
    B.speedEl = document.createElement("div");
    B.speedEl.id = "belt-speed";
    stage.appendChild(B.speedEl);
  }

  const itemAt = (t, k) => t.items[mod(k, t.items.length)];
  const pickItem = (t) => (t.items.length ? itemAt(t, Math.round(t.pos)) : null);
  
  function syncPick(t) { // make the pick target stand for the item in the zone
    const it = pickItem(t);
    if (!it) return null;
    if (t.pickKey !== it.key) { // look time never carries over to another item (only this belt's ring is cleared)
      for (const k of [...E.dw.acc.keys()]) if (k.startsWith("belt:" + t.side + ":")) { E.dw.acc.delete(k); E.dw.last.delete(k); }
      t.pickKey = it.key;
    }
    t.pick.dataset.pos = "belt:" + t.side + ":" + it.key;
    t.pick.dataset.kind = it.dk || "belt"; // Emergency keeps its 3 s, video controls their own time
    t.pick.setAttribute("aria-label", txt(it));
    return it;
  }

  function render() { // called by app.js whenever the vocabulary, language or layout changes
    if (!E || !E.state.vocab) return;
    build();
    const c = cfg();
    E.state.dwellCfg.belt = Number(params().get("dwell")) || c.pick_ms;
    if (!B.speedSet) { // ?speed=1.5 (multiplier) | ?ms=2000 (ms per item, old style) | stored | belt.speed (default 1)
      const p = params();
      const q = p.get("speed") !== null ? snapSpeed(p.get("speed")) : p.get("ms") !== null && Number(p.get("ms")) > 0 ? snapSpeed(baseMs() / Number(p.get("ms"))) : null;
      B.speed = q || validSpeed(E.store.get("beltSpeed")) || snapSpeed(c.speed) || 1;
      try { localStorage.removeItem("beltMs"); } catch (e) { /* ignore */ } // old setting (ms per item): not meaningful any more
      B.speedSet = true;
    }
    const n = Math.max(3, Math.round(c.visible)) + 3;
    for (const t of [B.L, B.R]) {
      while (t.pool.length < n) {
        const d = document.createElement("div");
        d.className = "belt-item";
        d.addEventListener("click", () => {
          const it = t.items.length ? itemAt(t, Number(d.dataset.k)) : null;
          if (it && E.state.layout === "belt") E.fire(Object.assign(document.createElement("b"), { _act: it.act, dataset: { pos: "belt:click" } }));
        });
        t.el.insertBefore(d, t.zone);
        t.pool.push(d);
      }
    }
    if (B.right === "words" && !E.state.vocab.categories.some((x) => x.id === E.state.catId)) B.right = "default";
    E.resetProgress();
    rebuild();
  }

  function changeSpeed(dir) { // dir 1: faster, -1: slower (one step = speed_step, limits min_speed..max_speed)
    B.speed = snapSpeed(Math.max(stepOf(), B.speed + dir * stepOf())) || 1; // never 0 or below
    E.store.set("beltSpeed", String(B.speed));
    layoutAll();
  }

  function layout(t) {
    const c = cfg();
    const H = t.el.clientHeight, W = t.el.clientWidth;
    const ih = H / c.visible;
    const cy = H * c.zone;
    t.zone.style.height = t.pick.style.height = ih + "px";
    t.zone.style.top = t.pick.style.top = cy - ih / 2 + "px";
    if (!t.items.length) { t.pool.forEach((d) => { d.style.display = "none"; }); return; }
    const per = t.pool.length;
    const first = Math.floor(t.pos - (1 - c.zone) * c.visible) - 1;
    for (let i = 0; i < per; i++) {
      const k = first + i;
      const d = t.pool[mod(k, per)];
      d.style.display = "";
      const it = itemAt(t, k);
      const label = txt(it);
      if (d.textContent !== label) d.textContent = label; // labels such as the volume or Stop/Start belt change
      if (d.dataset.k !== String(k) || d._ver !== t.items) {
        d.dataset.k = k;
        d._ver = t.items;
        d.className = "belt-item " + (it.cls || "") + (it.current ? " current" : "");
        if (it.hue !== undefined) d.style.setProperty("--hue", it.hue); else d.style.removeProperty("--hue");
      }
      // item k arrives after item k-1: larger k is higher up, and the belt moves DOWN as pos grows
      const y = cy + (t.pos - k) * ih - ih / 2;
      d.style.height = ih + "px";
      d.style.transform = `translateY(${y.toFixed(1)}px)`;
      d.style.opacity = Math.abs(k - t.pos) < 0.5 ? "1" : "0.8";
      d.classList.toggle("inzone", Math.round(t.pos) === k);
    }
    t.zone.style.width = t.pick.style.width = W + "px";
  }

  function layoutAll() {
    if (!B.built) return;
    layout(B.L); layout(B.R);
    B.speedEl.textContent = `${say("speed")}: ${fmtSpeed(B.speed)}`;
    const a = awake();
    document.body.classList.toggle("belt-awake", a);
    B.wakeEl.textContent = say("wake");
  }

  // ---------- wake / rest ----------
  function wakeNow(side) {
    const sd = E.state.side;
    // a glance at the categories pauses the video while the person chooses; a glance at the right (video controls) leaves it playing
    sd.resume = side === "left" && E.videoPlaying();
    if (sd.resume) { try { E.vid.player.pauseVideo(); } catch (e) { /* ignore */ } }
    sd.awake = true;
    sd.active = performance.now();
    B.sideSince = performance.now(); // the settle time starts again
    E.resetProgress();
    layoutAll();
  }

  function restNow() { // back to watching: belts stand still, the right column shows the video controls again
    if (!wakeEnabled() || !awake()) return;
    E.sleepNow();                  // video carries on if it was playing; closes any submenu
    B.right = "default"; B.thenId = null; // back to the video belt
    B.L.needLeave = B.R.needLeave = false;
    B.restLeave = true;            // the gaze is probably still on the belt that was just stopped: it must leave once before a glance can start the belts again
    E.resetProgress();
    rebuild();
    parkOnEmergency();
  }

  // At rest both belts stand still. The right belt is parked on Emergency, so a long look to the right still raises the alert.
  function parkOnEmergency() {
    if (!B.R || B.right !== "default") return;
    const i = B.R.items.findIndex((x) => x.key === "b:sos");
    if (i >= 0) { B.R.pos = i; B.R.pickKey = null; layoutAll(); }
  }

  // ---------- which target is looked at (called by app.js pointerTarget): x ONLY ----------
  function target() {
    const s = E.state;
    const now = performance.now();
    B.lastTargetAt = now;
    B.L.engaged = B.R.engaged = false;
    if (E.help.on) { // like the side layout: Cancel is the left half of the screen, Emergency sits at the right
      B.L.needLeave = B.R.needLeave = true; // after Cancel the gaze must leave a column before it can select again
      const c = $("#help-cancel");
      return s.pointer.x >= 0 && s.pointer.x <= c.getBoundingClientRect().right ? c : null;
    }
    const x = s.pointer.x;
    if (x < 0) { B.side = "none"; B.restLeave = false; B.L.needLeave = B.R.needLeave = false; return null; }
    // which column: left / middle (rest) / right. The edges of the middle column need a clear step to cross (hysteresis).
    const lr = B.leftEl.getBoundingClientRect(), rr = B.ctlHost.getBoundingClientRect();
    const h = hysteresis() * lr.width;
    const side = x <= lr.right + (B.side === "left" ? h : 0) ? "left"
      : x >= rr.left - (B.side === "right" ? h : 0) ? "right" : "mid";
    if (side !== B.side) { B.side = side; B.sideSince = now; }
    if (side !== "left") B.L.needLeave = false;
    if (side !== "right") B.R.needLeave = false;
    if (side === "mid") { B.restLeave = false; return null; } // the rest area never selects

    if (!awake()) { // at rest the belts stand still: a glance at either side starts them (nothing is selectable yet)
      if (B.restLeave) return null;
      if (now - B.sideSince >= cfg().wake_ms) wakeNow(side);
      return null;
    }
    const t = side === "left" ? B.L : B.R;
    t.engaged = true;
    return trackTarget(t, now);
  }

  // The belt of the side looked at stands still; the item at its fixed spot is the target.
  function trackTarget(t, now) {
    if (t.needLeave || !t.items.length) return null;          // just selected: look away once first
    if (now - B.sideSince < settleMs()) return null;          // just arrived: the eye may only be passing
    if (Math.abs(t.pos - Math.round(t.pos)) > 0.05) return null; // still sliding onto an item
    return syncPick(t) ? t.pick : null;
  }

  // ---------- frame update (called by app.js after the dwell step) ----------
  function tick(now, dt, current) {
    if (!B.built) return;
    const frozen = E.help.on || E.cal.active || !E.state.started;
    const fresh = now - B.lastTargetAt < 300;
    for (const t of [B.L, B.R]) {
      if (!t.items.length) continue;
      if (!fresh) { t.needLeave = false; t.engaged = false; }
      syncPick(t);
      const dwelling = current === t.pick && (E.dw.acc.get(t.pick.dataset.pos) || 0) > 0;
      if (t.engaged || dwelling) t.holdUntil = now + cfg().resume_ms;
      t.zone.classList.toggle("engaged", t.engaged && !t.needLeave);
      if (frozen) continue;
      const still = now < t.holdUntil || !awake(); // at rest both belts stand still; once started they run until "Stop belt"
      if (still) { // the gaze is on this side (or the belt is stopped): stand still, centre the item at the spot
        const k = Math.round(t.pos);
        t.pos += (k - t.pos) * Math.min(1, dt / Math.max(1, cfg().snap_ms));
        if (Math.abs(t.pos - k) < 0.004) t.pos = k;
      } else {
        t.pos += (dt / msPerItem());
        if (t.pos > 1e6) t.pos = mod(t.pos, t.items.length);
      }
    }
    // the middle (rest area) looked at for rest_ms: back to rest
    const rest = Number(params().get("rest")) * 1000 || cfg().rest_ms;
    if (wakeEnabled() && awake() && !E.help.on && rest > 0 && fresh && B.side === "mid" && now - B.sideSince > rest) restNow();
    layoutAll();
  }

  function refresh() { // layout switched on or off
    const on = E.state.layout === "belt";
    document.body.classList.toggle("belt", on);
    if (!B.built && on && E.state.vocab) build();
    if (on) {
      B.right = "default"; B.thenId = null; B.side = "none";
      for (const t of [B.L, B.R]) if (t) { t.pos = 0; t.needLeave = false; t.engaged = false; t.holdUntil = 0; t.pickKey = null; }
      render();
      parkOnEmergency();
    } else {
      document.body.classList.remove("belt-awake");
    }
  }

  window.addEventListener("keydown", (e) => {
    if (!E || E.state.layout !== "belt" || (e.target && e.target.tagName === "INPUT")) return;
    if (e.key === "+" || e.key === "=") changeSpeed(1);
    else if (e.key === "-" || e.key === "_") changeSpeed(-1);
  });

  window.Belt = { render, target, tick, refresh,
    attach(echo) { E = echo; },
    debug: () => ({ awake: E && awake(), right: B.right, side: B.side, speed: B.speed, ms: B.L && msPerItem(),
      L: B.L && { pos: B.L.pos, item: pickItem(B.L) && pickItem(B.L).key, engaged: B.L.engaged, n: B.L.items.length, keys: B.L.items.map((i) => i.key) },
      R: B.R && { pos: B.R.pos, item: pickItem(B.R) && pickItem(B.R).key, engaged: B.R.engaged, n: B.R.items.length, keys: B.R.items.map((i) => i.key) } }) };
})();
