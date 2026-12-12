// Caretaker page: edit the vocabulary through /api/customize. No libraries.
(() => {
  "use strict";
  const $ = (s) => document.querySelector(s);
  const st = { data: null, lang: "en", catId: null, subOpen: null }; // subOpen: id of the word whose submenu is expanded

  function msg(text, err) {
    const m = $("#msg");
    m.textContent = text || "";
    m.className = "msg" + (err ? " err" : "");
  }

  async function call(method, body) {
    try {
      const r = await fetch("/api/customize", {
        method,
        headers: body ? { "Content-Type": "application/json" } : {},
        body: body ? JSON.stringify(body) : undefined,
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) { msg(j.error || "Something went wrong (" + r.status + ")", true); return null; }
      st.data = j;
      render();
      return j;
    } catch (e) {
      msg("Cannot reach the server. Is it running?", true);
      return null;
    }
  }

  const op = async (body, done) => { const j = await call("POST", body); if (j && done) msg(done); return j; };
  const text = (l) => (l[st.lang] || l.en || "");

  function el(tag, props, ...kids) {
    const e = document.createElement(tag);
    Object.assign(e, props || {});
    for (const k of kids) e.append(k);
    return e;
  }

  function iconBtn(label, aria, fn, disabled) {
    const b = el("button", { className: "ic", type: "button", textContent: label, disabled: !!disabled });
    b.setAttribute("aria-label", aria);
    b.title = aria;
    b.onclick = fn;
    return b;
  }

  function row(it, o) {
    const li = el("li", { className: "item" + (it.hidden ? " hid" : "") + (o.selected ? " sel" : "") });
    const name = el("button", { className: "name", type: "button" }, it.label[st.lang] || it.label.en);
    if (o.sub) name.append(el("small", { textContent: o.sub }));
    if (o.onPick) name.onclick = o.onPick; else name.disabled = true;
    li.append(name);
    if (it.hidden) li.append(el("span", { className: "tag", textContent: "hidden" }));
    else if (it.custom) li.append(el("span", { className: "tag", textContent: "yours" }));
    const nm = it.label.en || it.label.th;
    li.append(
      iconBtn("▲", `Move ${nm} up`, o.move("up"), o.first),
      iconBtn("▼", `Move ${nm} down`, o.move("down"), o.last),
      iconBtn("Edit", `Edit ${nm}`, o.edit),
      iconBtn(it.hidden ? "Show" : "Hide", `${it.hidden ? "Show" : "Hide"} ${nm}`, o.toggle),
      iconBtn("Delete", `${it.custom ? "Delete" : "Remove"} ${nm}`, o.del),
    );
    if (o.speak) li.append(iconBtn("Hear", `Hear ${nm}`, o.speak));
    if (o.extra) li.append(o.extra);
    return li;
  }

  function speakText(l) {
    if (!("speechSynthesis" in window)) { msg("This browser has no speech voice.", true); return; }
    const th = st.lang === "th" && l.th; // Thai text missing: the English text is spoken, as on the patient screen
    const u = new SpeechSynthesisUtterance(th ? l.th : l.en);
    u.lang = th ? "th-TH" : "en-US";
    window.speechSynthesis.cancel();
    window.speechSynthesis.speak(u);
  }

  function render() {
    const d = st.data;
    const n = $("#notice");
    n.hidden = !d.notice;
    n.textContent = d.notice || "";
    if (!d.categories.some((c) => c.id === st.catId)) st.catId = d.categories.length ? d.categories[0].id : null;

    const cats = $("#cats");
    cats.textContent = "";
    d.categories.forEach((c, i) => {
      cats.append(row(c, {
        selected: c.id === st.catId,
        sub: c.words.length + " words",
        first: i === 0, last: i === d.categories.length - 1,
        onPick: () => { st.catId = c.id; render(); },
        move: (dir) => () => op({ op: "move_category", id: c.id, direction: dir }),
        edit: () => editDialog("Edit category", c, (label) => op({ op: "edit_category", id: c.id, label }, "Category saved.")),
        toggle: () => op({ op: "edit_category", id: c.id, hidden: !c.hidden }, c.hidden ? "Category shown." : "Category hidden."),
        del: () => confirmDialog(
          c.custom ? `Delete the category "${c.label.en}" and all its words? This cannot be undone.`
                   : `Remove the built-in category "${c.label.en}" from the patient screen? You can bring it back with Show.`,
          () => op({ op: "delete_category", id: c.id }, c.custom ? "Category deleted." : "Category removed (hidden).")),
      }));
    });

    const cat = d.categories.find((c) => c.id === st.catId);
    const words = $("#words");
    words.textContent = "";
    $("#words-for").textContent = cat ? "In category: " + text(cat.label) : "";
    $("#form-word").hidden = !cat;
    if (cat) {
      if (!cat.words.length) words.append(el("li", { className: "empty", textContent: "No words yet." }));
      cat.words.forEach((w, i) => {
        words.append(row(w, {
          first: i === 0, last: i === cat.words.length - 1,
          sub: st.lang === "th" && !w.label.th ? "no Thai yet (English is used)" : "",
          move: (dir) => () => op({ op: "move_word", category: cat.id, id: w.id, direction: dir }),
          edit: () => editDialog("Edit word or phrase", w, (label) => op({ op: "edit_word", category: cat.id, id: w.id, label }, "Saved.")),
          toggle: () => op({ op: "edit_word", category: cat.id, id: w.id, hidden: !w.hidden }, w.hidden ? "Shown." : "Hidden."),
          del: () => confirmDialog(
            w.custom ? `Delete "${w.label.en}"? This cannot be undone.` : `Remove the built-in word "${w.label.en}" from the patient screen? You can bring it back with Show.`,
            () => op({ op: "delete_word", category: cat.id, id: w.id }, w.custom ? "Deleted." : "Removed (hidden).")),
          speak: () => speakText(w.label),
          extra: submenuSection(cat, w),
        }));
      });
    }
    renderPreview(d, cat);
  }

  // ---- submenu of a word (expandable) ----
  const TYPE_NAME = { specifics: "Optional choice", then: "Required step" };
  const TYPE_HELP = {
    specifics: "After the word is chosen, these options appear for a few seconds (like Left / Right for Ears). Ignoring them keeps the plain word. At most %n options.",
    then: "The word is not added until one option is looked at (like Pain: which part?). The General option is the plain word. At most %n options.",
  };

  function subSummary(w) {
    const s = w.submenu;
    if (!s.type) return s.default_type ? "submenu off" : "";
    const n = s.options.filter((o) => !o.hidden).length;
    return `${TYPE_NAME[s.type].toLowerCase()}, ${n} option${n === 1 ? "" : "s"}`;
  }

  function submenuSection(cat, w) {
    const open = st.subOpen === w.id;
    const s = w.submenu;
    const box = el("div", { className: "subbox" });
    const head = el("button", { className: "btn subtoggle", type: "button" });
    head.append("Submenu" + (open ? " ▲" : " ▼"));
    const sum = subSummary(w);
    if (sum) head.append(el("small", { textContent: sum }));
    head.setAttribute("aria-expanded", String(open));
    head.onclick = () => { st.subOpen = open ? null : w.id; render(); };
    box.append(head);
    if (!open) return box;

    const base = { category: cat.id, id: w.id };
    const panel = el("div", { className: "subpanel" });
    panel.append(el("h4", { textContent: `Submenu of "${text(w.label)}"` }));

    // type
    const types = el("div", { className: "row types", role: "group" });
    types.setAttribute("aria-label", "Kind of submenu");
    const kinds = [["none", "No submenu"], ["specifics", "Optional choice"], ["then", "Required step"]];
    const cur = s.type || "none";
    for (const [k, name] of kinds) {
      const b = el("button", { className: "btn" + (cur === k ? " on" : ""), type: "button", textContent: name });
      b.setAttribute("aria-pressed", String(cur === k));
      b.onclick = () => {
        if (cur === k) return;
        const go = () => op({ op: "set_submenu", ...base, type: k }, "Submenu changed.");
        const lose = s.options.some((o) => o.custom || o.modified) || (s.none && (s.none.custom || s.none.modified));
        if (lose) confirmDialog("Changing the kind of submenu discards the options you made or changed for this word. Continue?", go); else go();
      };
      types.append(b);
    }
    if (s.modified) {
      const r = el("button", { className: "btn", type: "button", textContent: s.default_type ? "Restore built-in submenu" : "Remove my submenu" });
      r.onclick = () => confirmDialog(s.default_type ? "Restore this word's built-in submenu and drop your changes to it?" : "Remove the submenu you made for this word?",
        () => op({ op: "set_submenu", ...base, type: "default" }, "Submenu restored."));
      types.append(r);
    }
    panel.append(types);
    if (!s.type) {
      panel.append(el("p", { className: "sub", textContent: s.default_type ? "The built-in submenu of this word is switched off." : "This word has no submenu. Choose a kind above to create one." }));
      box.append(panel);
      return box;
    }
    panel.append(el("p", { className: "sub", textContent: TYPE_HELP[s.type].replace("%n", s.cap) }));
    if (s.default_type && s.default_type !== s.type) panel.append(el("p", { className: "sub", textContent: "The built-in options are not used with this kind." }));

    const list = el("ul", { className: "list sublist" });
    const all = s.options;
    all.forEach((o, i) => {
      list.append(optRow(o, {
        first: i === 0, last: i === all.length - 1,
        move: (dir) => () => op({ op: "move_option", ...base, option: o.id, direction: dir }),
        edit: () => optDialog("Edit option", o, w, (label, phrase) => op({ op: "edit_option", ...base, option: o.id, label, phrase }, "Option saved.")),
        toggle: () => op({ op: "edit_option", ...base, option: o.id, hidden: !o.hidden }, o.hidden ? "Option shown." : "Option hidden."),
        del: () => confirmDialog(o.custom ? `Delete the option "${o.label.en}"? This cannot be undone.` : `Remove the built-in option "${o.label.en}"? You can bring it back with Show.`,
          () => op({ op: "delete_option", ...base, option: o.id }, o.custom ? "Option deleted." : "Option removed (hidden).")),
      }));
    });
    if (!all.length) list.append(el("li", { className: "empty", textContent: "No options yet." }));
    panel.append(list);

    if (s.type === "then") {
      panel.append(el("h4", { textContent: "General option (the plain word)" }));
      const nl = el("ul", { className: "list sublist" });
      if (s.none) {
        nl.append(optRow(s.none, {
          first: true, last: true, none: true,
          move: () => () => {},
          edit: () => optDialog("Edit the General option", s.none, w, (label, phrase) => op({ op: "edit_none", ...base, label, phrase }, "Saved.")),
          toggle: () => op({ op: "edit_none", ...base, hidden: !s.none.hidden }, s.none.hidden ? "Shown." : "Hidden."),
          del: () => op({ op: "edit_none", ...base, hidden: true }, "Removed."),
        }));
      } else {
        nl.append(el("li", { className: "empty", textContent: "There is no General option: the patient must pick one of the options or cancel." }));
      }
      panel.append(nl);
      if (s.can_add_none) {
        const b = el("button", { className: "btn", type: "button", textContent: "Add a General option" });
        b.onclick = () => optDialog("Add a General option", { label: { en: "General", th: "" }, phrase: {}, custom: true, default_label: {}, default_phrase: {} }, w,
          (label, phrase) => op({ op: "edit_none", ...base, label, phrase }, "General option added."));
        panel.append(b);
      }
    }

    // add form
    const full = s.visible >= s.cap;
    const f = el("form", { className: "add subadd", autocomplete: "off" });
    f.append(el("h4", { textContent: "Add an option" }));
    const mk = (nm, lab, ph, lang) => { const i = el("input", { name: nm, maxLength: st.data.limits.label, placeholder: ph || "" }); if (lang) i.lang = lang; const l = el("label", {}, lab, i); return l; };
    f.append(mk("en", "English", "e.g. Cold"), mk("th", "Thai", "", "th"),
      mk("pen", "Spoken phrase, English (optional)", s.type === "specifics" ? "e.g. Cold water" : "e.g. Pain in my knee"), mk("pth", "Spoken phrase, Thai (optional)", "", "th"));
    f.en.required = true;
    const ab = el("button", { className: "btn primary", type: "submit", textContent: full ? `Full (${s.cap} options)` : "Add option", disabled: full });
    f.append(ab);
    f.addEventListener("submit", async (e) => {
      e.preventDefault();
      await op({ op: "add_option", ...base, label: { en: f.en.value, th: f.th.value }, phrase: { en: f.pen.value, th: f.pth.value } }, "Option added. It is spoken with the browser voice.");
    });
    panel.append(f);
    panel.append(el("p", { className: "sub", textContent: "Without a spoken phrase the patient screen says the option and the word together. Edited or new options are spoken with the browser voice (saved audio clips belong to the original text). Hide only affects the patient screen; Restore brings built-in options back." }));
    box.append(panel);
    return box;
  }

  function optRow(o, x) {
    const li = el("li", { className: "item" + (o.hidden ? " hid" : "") });
    const name = el("div", { className: "name" }, o.label[st.lang] || o.label.en);
    const line = o.spoken ? (o.spoken[st.lang] || o.spoken.en) : "";
    if (line) name.append(el("small", { textContent: "Says: " + line }));
    if (o.has_follow_up) name.append(el("small", { textContent: "Has a Left / Right follow-up (kept as it is)" }));
    li.append(name);
    if (o.hidden) li.append(el("span", { className: "tag", textContent: "hidden" }));
    else if (o.custom) li.append(el("span", { className: "tag", textContent: "yours" }));
    else if (o.modified) li.append(el("span", { className: "tag", textContent: "edited" }));
    const nm = o.label.en || o.label.th;
    if (!x.none) li.append(iconBtn("▲", `Move ${nm} up`, x.move("up"), x.first), iconBtn("▼", `Move ${nm} down`, x.move("down"), x.last));
    li.append(iconBtn("Edit", `Edit ${nm}`, x.edit), iconBtn(o.hidden ? "Show" : "Hide", `${o.hidden ? "Show" : "Hide"} ${nm}`, x.toggle));
    if (!x.none || o.custom) li.append(iconBtn(o.custom || x.none ? "Delete" : "Remove", `${o.custom ? "Delete" : "Remove"} ${nm}`, x.del));
    if (o.spoken) li.append(iconBtn("Hear", `Hear ${nm}`, () => speakText(o.spoken)));
    return li;
  }

  function renderPreview(d, cat) {
    const p = $("#preview");
    p.textContent = "";
    const shown = d.categories.filter((c) => !c.hidden);
    const cw = el("div", { className: "pv-cats" });
    shown.forEach((c) => cw.append(el("div", { className: "pv" + (cat && c.id === cat.id ? " sel" : ""), textContent: text(c.label) })));
    p.append(el("h3", { textContent: "Categories" }), shown.length ? cw : el("p", { className: "empty", textContent: "None visible." }));
    if (cat && !cat.hidden) {
      const ww = el("div", { className: "pv-words" });
      const vis = cat.words.filter((w) => !w.hidden);
      vis.forEach((w) => {
        const pv = el("div", { className: "pv", textContent: text(w.label) });
        const sm = w.submenu;
        if (sm && sm.type) {
          const opts = sm.options.filter((o) => !o.hidden).map((o) => text(o.label));
          if (sm.type === "then" && sm.none && !sm.none.hidden) opts.unshift(text(sm.none.label) + " (plain)");
          pv.append(el("small", { textContent: (sm.type === "then" ? "Step: " : "Then: ") + (opts.join(", ") || "no options") }));
        }
        ww.append(pv);
      });
      p.append(el("h3", { textContent: "Words in " + text(cat.label) }), vis.length ? ww : el("p", { className: "empty", textContent: "None visible." }));
    }
  }

  // ---- dialogs ----
  function editDialog(title, item, onSave) {
    const dlg = $("#dlg-edit"), f = $("#form-edit");
    $("#dlg-edit-title").textContent = title;
    f.en.value = item.label.en || "";
    f.th.value = item.label.th || "";
    const dl = item.default_label || {};
    $("#edit-default").textContent = item.custom ? "" : `Built-in text: "${dl.en || ""}"${dl.th ? ' / "' + dl.th + '"' : ""}. Putting it back restores the original.`;
    dlg.returnValue = "";
    dlg.onclose = () => { if (dlg.returnValue === "save") onSave({ en: f.en.value, th: f.th.value }); };
    dlg.showModal();
    f.en.focus();
  }

  function optDialog(title, o, w, onSave) {
    const dlg = $("#dlg-opt"), f = $("#form-opt");
    $("#dlg-opt-title").textContent = title;
    f.en.value = o.label.en || "";
    f.th.value = o.label.th || "";
    f.pen.value = o.phrase.en || "";
    f.pth.value = o.phrase.th || "";
    const dl = o.default_label || {}, dp = o.default_phrase || {};
    $("#opt-default").textContent = o.custom ? "" :
      `Built-in: "${dl.en || ""}"${dl.th ? ' / "' + dl.th + '"' : ""}` + (dp.en ? `, says "${dp.en}"` : "") + ". Putting the text back restores the original.";
    dlg.returnValue = "";
    dlg.onclose = () => { if (dlg.returnValue === "save") onSave({ en: f.en.value, th: f.th.value }, { en: f.pen.value, th: f.pth.value }); };
    dlg.showModal();
    f.en.focus();
  }

  function confirmDialog(question, onYes) {
    const dlg = $("#dlg-confirm");
    $("#confirm-text").textContent = question;
    dlg.returnValue = "";
    dlg.onclose = () => { if (dlg.returnValue === "yes") onYes(); };
    dlg.showModal();
  }

  // ---- wiring ----
  function setLang(l) {
    st.lang = l;
    $("#lang-en").classList.toggle("on", l === "en");
    $("#lang-th").classList.toggle("on", l === "th");
    $("#lang-en").setAttribute("aria-pressed", String(l === "en"));
    $("#lang-th").setAttribute("aria-pressed", String(l === "th"));
    if (st.data) render();
  }
  $("#lang-en").onclick = () => setLang("en");
  $("#lang-th").onclick = () => setLang("th");

  $("#form-cat").addEventListener("submit", async (e) => {
    e.preventDefault();
    const f = e.target;
    const j = await op({ op: "add_category", label: { en: f.en.value, th: f.th.value } }, "Category added.");
    if (j) { f.reset(); st.catId = j.categories[j.categories.length - 1].id; render(); }
  });
  $("#form-word").addEventListener("submit", async (e) => {
    e.preventDefault();
    const f = e.target;
    if (!st.catId) return;
    const j = await op({ op: "add_word", category: st.catId, label: { en: f.en.value, th: f.th.value } }, "Added. It is spoken with the browser voice.");
    if (j) { f.reset(); f.en.focus(); }
  });
  $("#btn-reset").onclick = () => confirmDialog(
    "Reset everything to the built-in vocabulary? All your added words, phrases and categories, your hidden items and your order are lost.",
    async () => { if (await call("DELETE")) msg("Reset. The default vocabulary is back."); });

  call("GET");
})();
