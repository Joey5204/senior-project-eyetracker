// Choices that follow a picked word. Everything here is aimed with LEFT and RIGHT gaze only (x axis);
// the centre of the screen is a dead zone that never selects anything.
//
// Two kinds, both drawn as one big panel of columns:
//
//  1. OVERLAY  (word.specifics)  optional refinement, e.g. Ears -> Left / Right, Water -> Cold / Warm / Hot / With a straw.
//     The word is picked, spoken and added to the sentence as usual, then the overlay appears for dwell.submenu_ms.
//     Looking at the middle or ignoring it keeps the plain word ("Ears" = both ears). Dwelling on an option replaces
//     the word by the refined phrase ("Left ear"), speaks it and closes. It fades away on its own.
//     BACK (left-most column) takes the just-added word out of the sentence again (not spoken) and closes.
//
//  2. STEP     (word.then)       a REQUIRED continuation, e.g. Pain -> which body part? (or General).
//     The word is not added yet. The panel stays until something is chosen (the sentence gets "Pain in my head",
//     or plain "Pain" for the `none` option) or it is cancelled with Back, Clear or Esc (nothing is added).
//     A chosen option may itself carry specifics (Arm -> Left / Right): then that overlay follows.
//
// Layouts (the same data, three placements):
//   grid and conveyor belt: a panel over the whole stage (below the sentence bar). Screen columns by x only:
//        [Back] [left options] [dead centre] [right options] [Emergency]. The bar's own Emergency/Clear
//        buttons stay usable too. y is ignored, so any height inside the panel works.
//   side-to-side: the panel sits exactly over strip zones 0 .. n-2 (zone n-1 stays the real Emergency zone) and is
//        aimed through app.js sideTarget(), so zone hysteresis and settle_ms apply (see sideOption()).
//
// Loaded before app.js. app.js calls attach() once, then offer()/close() and, from pointerTarget() / sideTarget(),
// target() / sideOption(). Public API for other layouts: EchoSubmenu.offer(word), EchoSubmenu.close().
// Data (vocab.json): see app/README.md.
(() => {
  "use strict";

  let A = null; // the little API app.js hands over (state, makeTile, speak, ...)
  // kind: "overlay" | "step". cols: [{role, units, el?}] left to right. total = sum of units.
  const S = { kind: null, root: null, cols: [], total: 0, spec: null, page: 0, raf: 0, deadline: 0, dur: 0, side: false, even: false };

  const cfg = () => (A && A.state.vocab && A.state.vocab.dwell) || {};
  // ?submenu=3000 overrides the overlay time, ?submenu=0 turns all of it off (testing; a word with `then` is then plain)
  function showMs() {
    const q = new URLSearchParams(location.search).get("submenu");
    return q !== null && q !== "" && isFinite(Number(q)) ? Number(q) : (cfg().submenu_ms === undefined ? 8000 : Number(cfg().submenu_ms) || 0);
  }

  // ---------- phrases ----------
  const lower = (s) => (s || "").toLowerCase();

  // Text of a refined word. An option may carry its own phrase (per language); otherwise it is
  // "<option> <word>" ("Cold" + "Water" -> "Cold water"). Must match app/tools/make_audio.py.
  function phraseFor(word, sp, lang) {
    if (sp.phrase && sp.phrase[lang]) return sp.phrase[lang];
    const bw = word.label[lang], ss = sp[lang];
    if (bw && ss) return `${ss} ${lower(bw)}`;
    return "";
  }

  // A `then` option without a phrase: "<word> <option>" ("Pain head"); data should give phrases.
  function thenPhrase(word, op, lang) {
    if (op.phrase && op.phrase[lang]) return op.phrase[lang];
    const bw = word.label[lang], oo = op[lang];
    return bw && oo ? `${bw} ${lower(oo)}` : "";
  }

  // The sentence entry for `base` + option. The id doubles as the audio clip name: audio/<lang>/<base id>__<option id>.mp3
  // (missing clip -> browser speech). base = {id, label, tts_only?}. Chained options give <word>__<option>__<option>.
  function refined(base, op, phraseFn) {
    const label = {}, tts = [];
    for (const lang of A.state.vocab.languages) {
      label[lang] = phraseFn(base, op, lang);
      if ((base.tts_only && base.tts_only.includes(lang) && !(op.phrase && op.phrase[lang])) || (op.tts_only && op.tts_only.includes(lang))) tts.push(lang); // text built from a caretaker's label: no clip fits
    }
    if (!label.en) label.en = `${base.label.en} ${lower(op.en)}`;
    const e = { id: `${base.id}__${op.id}`, label, base: base.id, specific: op.id };
    if (tts.length) e.tts_only = tts;
    return e;
  }

  // ---------- state ----------
  function active() { return !!S.root; }
  function stepActive() { return !!S.root && S.kind === "step"; }

  function close(reason) {
    // Emergency during a step: the alert comes on top, the step is still there when it is cancelled
    if (reason === "help" && S.kind === "step") return;
    cancelAnimationFrame(S.raf);
    const root = S.root;
    S.kind = null; S.root = null; S.cols = []; S.spec = null; S.page = 0; S.total = 0;
    if (!root) return;
    root.classList.remove("show");
    root.classList.add("closing"); // pointer-events: none, so it can no longer be hit while it fades
    setTimeout(() => root.remove(), 300);
  }

  // ---------- choosing ----------
  // overlay option: the host entry of the sentence becomes the refined phrase
  function chooseSpecific(spec, sp) {
    const st = A.state;
    const entry = refined(spec.base, sp, phraseFor);
    const i = st.sentence.lastIndexOf(spec.host);
    if (i >= 0) st.sentence[i] = entry; else st.sentence.push(entry);
    A.renderBar();
    A.speak([entry]);
    close();
  }

  // step option (or the `none` one): the word is added now, in its refined form
  function chooseThen(word, op, isNone) {
    const st = A.state;
    const plain = isNone && !(op.phrase && (op.phrase.en || op.phrase[st.lang]));
    const entry = plain ? word : refined(word, op, thenPhrase);
    st.sentence.push(entry);
    A.renderBar();
    A.speak([entry]);
    close();
    if (!plain && !isNone && Array.isArray(op.specifics) && op.specifics.length && showMs() > 0) {
      // e.g. Pain -> Arm -> Left / Right ; ignoring that keeps "Pain in my arm"
      openOverlay({ title: A.label(entry.label), host: entry, base: { id: entry.id, label: entry.label, tts_only: entry.tts_only }, options: op.specifics, parent: word });
    }
  }

  // BACK (left-most column, a normal dwell target). Overlay: take the just-added word out of the sentence (nothing is
  // spoken) so another can be picked; if the overlay followed a step option (Pain -> Arm -> Left/Right) go back to the
  // step's list instead. Step: cancel, nothing was added. Esc / Clear only close (the plain word of an overlay stays).
  function goBack() {
    const spec = S.spec;
    if (!spec) return;
    if (spec.kind === "overlay") {
      const st = A.state, i = st.sentence.lastIndexOf(spec.host);
      if (i >= 0) { st.sentence.splice(i, 1); A.renderBar(); }
      if (spec.parent) { openStep(spec.parent); return; }
    }
    close();
  }

  // ---------- plan: which column holds what ----------
  function geometry() {
    if (A.state.layout !== "side") return { side: false, perSide: 4, total: 100, even: false };
    const n = Math.max(4, document.querySelector("#strip").children.length || A.state.sideCols);
    const zc = n - 2; // zones between the first (Back) and the last (Emergency)
    return { side: true, n, perSide: Math.floor(zc / 2), total: n - 1, even: zc % 2 === 0 };
  }

  // Split into a left and a right group. An option may say side: "left" | "right"; the others fill up the left
  // group first (data order), so the first half is on the left and the second half on the right.
  function split(list) {
    const L = [], R = [], half = Math.ceil(list.length / 2);
    for (const it of list) {
      if (it.side === "left") L.push(it);
      else if (it.side === "right") R.push(it);
      else if (L.length < half) L.push(it);
      else R.push(it);
    }
    return [L, R];
  }

  function groupCols(list, units, g, role) {
    if (!list.length) return [{ role: "dead", units }];
    const out = [];
    const base = g.side ? Math.floor(units / list.length) : units / list.length;
    let rem = g.side ? units - base * list.length : 0;
    for (const it of list) {
      const u = base + (rem > 0 ? 1 : 0);
      if (rem > 0) rem--;
      out.push({ role, units: u, item: it });
    }
    return out;
  }

  // the items of this page, with a More item when a step has more than fit
  function pageItems(spec, g) {
    const cap = 2 * g.perSide;
    const all = spec.items;
    if (spec.kind === "overlay" || all.length <= cap) return all.slice(0, cap);
    const per = cap - 1;
    const pages = Math.ceil(all.length / per);
    const page = S.page % pages;
    const more = { key: "sub:more", text: `${A.ui("more")}  ${page + 1}/${pages}  ▶`, cls: "more", kind: "nav",
                   act: () => { S.page = page + 1; build(true); } };
    return all.slice(page * per, page * per + per).concat([more]);
  }

  function plan(spec, g) {
    const items = pageItems(spec, g);
    const [L, R] = split(items);
    const step = spec.kind === "step";
    const cols = [];
    let groupU;
    if (g.side) groupU = g.perSide;
    else groupU = (78 - (step ? 8 : 20)) / 2;
    cols.push({ role: "back", units: g.side ? 1 : 11 }); // BACK is always the left-most column (Emergency is the right-most)
    cols.push(...groupCols(L, groupU, g, "opt"));
    if (!g.side) cols.push({ role: "dead", units: step ? 8 : 20, centre: true });
    else if (!g.even) cols.push({ role: "dead", units: 1, centre: true });
    cols.push(...groupCols(R, groupU, g, "opt"));
    if (!g.side) cols.push({ role: "sos", units: 11 }); // in the side layout the strip's own last zone is Emergency
    return cols;
  }

  // ---------- DOM ----------
  function tileFor(spec, it) {
    const el = A.makeTile(it.key, it.text, "sub " + (it.cls || ""), it.kind || "specific", it.act);
    el.setAttribute("aria-label", it.text);
    return el;
  }

  function build(keepShown) {
    const spec = S.spec, g = geometry();
    const old = S.root;
    S.side = g.side; S.even = g.even;
    S.cols = plan(spec, g);
    S.total = S.cols.reduce((a, c) => a + c.units, 0);
    const root = document.createElement("div");
    root.id = "submenu";
    root.className = `${spec.kind} ${g.side ? "side" : "screen"}`;
    const title = document.createElement("div");
    title.className = "sm-title";
    title.textContent = spec.title;
    const row = document.createElement("div");
    row.className = "sm-row";
    row.style.gridTemplateColumns = S.cols.map((c) => c.units + "fr").join(" ");
    for (const c of S.cols) {
      const cell = document.createElement("div");
      cell.className = "sm-col " + c.role + (c.centre ? " centre" : "");
      if (c.role === "opt") c.el = tileFor(spec, c.item);
      else if (c.role === "back") c.el = A.makeTile("sub:back", "\u25C0  " + A.ui("back"), "sub back", "specific", () => goBack());
      else if (c.role === "sos") c.el = A.makeTile("sub:sos", A.ui("help"), "sub sos", "help", () => A.callHelp());
      if (c.el) cell.appendChild(c.el);
      else {
        const d = document.createElement("div");
        d.className = "sm-dead";
        if (c.centre && spec.kind === "overlay") d.textContent = spec.title; // looking here keeps the plain word
        cell.appendChild(d);
      }
      row.appendChild(cell);
    }
    const hasCentre = S.cols.some((c) => c.centre);
    if (!(spec.kind === "overlay" && hasCentre)) root.appendChild(title); // an overlay names the word in its dead centre
    root.appendChild(row);
    if (spec.kind === "overlay") {
      const bar = document.createElement("div");
      bar.className = "sm-timer";
      root.appendChild(bar);
    }
    document.body.appendChild(root);
    S.root = root;
    place();
    if (old) old.remove();
    void root.offsetWidth;
    root.classList.add("show");
    if (keepShown) root.classList.add("instant");
  }

  // Grid / belt: over the whole stage, below the sentence bar. Side: exactly over strip zones 0 .. n-2.
  function place() {
    const root = S.root;
    if (!root) return;
    if (S.side) {
      const r = document.querySelector("#strip").getBoundingClientRect();
      const n = document.querySelector("#strip").children.length || 1;
      const zw = r.width / n;
      Object.assign(root.style, { left: r.left + "px", width: zw * S.total + "px", top: r.top + "px", height: r.height + "px", right: "auto", bottom: "auto" });
    } else {
      const b = document.querySelector("#bar").getBoundingClientRect();
      const top = Math.max(0, b.bottom + 10);
      Object.assign(root.style, { left: "10px", right: "10px", top: top + "px", bottom: "10px", width: "auto", height: "auto" });
    }
  }

  function openOverlay(o) {
    if (showMs() <= 0 || !o.options.length) return;
    const items = o.options.map((sp) => ({
      key: "sub:" + o.host.id + ":" + sp.id, text: sp[A.state.lang] || sp.en, side: sp.side, kind: "specific",
      act: () => chooseSpecific(S.spec, sp),
    }));
    close();
    S.kind = "overlay";
    S.spec = { kind: "overlay", title: o.title, host: o.host, base: o.base, items, parent: o.parent };
    build();
    S.dur = showMs();
    S.deadline = performance.now() + S.dur;
    S.raf = requestAnimationFrame(tick);
  }

  function openStep(word) {
    const st = A.state;
    const items = word.then.options.map((op) => ({
      key: "sub:" + word.id + ":" + op.id, text: op[st.lang] || op.en, kind: "specific", act: () => chooseThen(word, op, false),
    }));
    const none = word.then.none;
    if (none) items.unshift({ key: "sub:" + word.id + ":" + none.id, text: none[st.lang] || none.en, cls: "none", kind: "specific", act: () => chooseThen(word, none, true) });
    close();
    S.kind = "step";
    S.spec = { kind: "step", title: A.label(word.label), host: word, base: word, items };
    build();
    S.raf = requestAnimationFrame(tick);
  }

  function tick(now) {
    if (!active()) return;
    if (A.state.layout === "side") A.state.side.active = now; // the strip must not fall asleep under a panel
    if (S.kind === "overlay") {
      // while an option is being looked at the overlay must not vanish under the person's gaze
      if (S.cols.some((c) => c.el && (c.role === "opt" || c.role === "back") && c.el.classList.contains("dwelling"))) S.deadline = Math.max(S.deadline, now + 1500);
      const left = S.deadline - now;
      if (left <= 0) { close(); return; }
      S.root.style.setProperty("--left", Math.min(1, left / S.dur).toFixed(3));
    }
    S.raf = requestAnimationFrame(tick);
  }

  // ---------- public entry ----------
  // A word was just picked (app.js pickWord, belt). Returns true when a required step took over: the word was
  // NOT added to the sentence (if the caller already did, that entry is taken back; its speech cannot be).
  function offer(word) {
    close();
    if (showMs() <= 0 || !word) return false;
    if (word.then && ((word.then.options && word.then.options.length) || word.then.none)) {
      const i = A.state.sentence.lastIndexOf(word);
      if (i >= 0) { A.state.sentence.splice(i, 1); A.renderBar(); }
      openStep(word);
      return true;
    }
    if (Array.isArray(word.specifics) && word.specifics.length) {
      openOverlay({ title: A.label(word.label), host: word, base: word, options: word.specifics });
    }
    return false;
  }

  // ---------- which target is looked at ----------
  const cellAt = (u) => {
    let a = 0;
    for (const c of S.cols) { if (u < a + c.units) return c; a += c.units; }
    return S.cols[S.cols.length - 1];
  };

  // Grid / belt (called first by app.js pointerTarget): undefined = not mine, otherwise the target or null (nothing).
  // x alone decides; only the bar's own Emergency / Clear buttons are honoured by position.
  function target() {
    if (!active() || S.side || A.state.layout === "side") return undefined;
    if (!document.getElementById("help-alert").hidden) return undefined; // the alert is on top
    const { x, y } = A.state.pointer;
    if (x < 0) return null;
    if (y >= 0) {
      const e = document.elementFromPoint(x, y);
      const keep = e && e.closest("#btn-help, #btn-clear");
      if (keep) return keep;
    }
    const r = S.root.getBoundingClientRect();
    if (x < r.left || x >= r.right) return null;
    const c = cellAt(((x - r.left) / r.width) * S.total);
    return c && c.el ? c.el : null; // dead columns select nothing
  }

  // Side layout (called by app.js sideTarget with the zone that survived hysteresis/settle): the tile over zone
  // `col`, null for a dead zone, undefined when the panel does not cover that zone (use the strip's own zone).
  function sideOption(col) {
    if (!active() || !S.side || A.state.layout !== "side" || col < 0 || col >= S.total) return undefined;
    if (S.even) { // an even number of centre zones: the boundary between the two middle ones is dead
      const r = document.querySelector("#strip").getBoundingClientRect(), x = A.state.pointer.x;
      if (Math.abs(x - (r.left + r.width / 2)) < r.width * 0.04) return null;
    }
    const c = cellAt(col + 0.5);
    return c && c.el ? c.el : null;
  }

  // Esc cancels (Back and Clear do the same); not while the Emergency alert or a dialog owns Esc
  window.addEventListener("keydown", (e) => {
    if (e.key !== "Escape" || !active()) return;
    const hidden = (id) => { const n = document.getElementById(id); return !n || n.hidden; };
    if (hidden("help-alert") && hidden("video-setup") && hidden("calib")) close();
  });
  window.addEventListener("resize", () => { if (active()) { build(true); } });

  window.EchoSubmenu = { attach(api) { A = api; }, offer, close, active, stepActive, target, sideOption, phraseFor };
})();
