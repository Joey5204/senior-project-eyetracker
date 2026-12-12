"""Caretaker customisation of the vocabulary (order, words, phrases, categories).

The default app/vocab.json is never modified. Every change a caretaker makes is stored in a
separate override file (app/user_vocab.json, git-ignored) and merged over the defaults each
time /api/vocab is served. Deleting the override file (the Reset button) restores the defaults,
and an updated vocab.json still shows through: only what the caretaker changed is overridden.

Override file layout (all parts optional):

    {"version": 1,
     "category_order": ["needs", "u_1a2b3c4d", ...],        # ids; unknown ids are ignored,
                                                            # categories not listed keep default order after them
     "categories": {
        "<category id>": {
           "label":  {"en": "...", "th": "..."},            # only the languages that differ from the default
           "hidden": true,
           "custom": true,                                  # a category the caretaker added (needs a full label)
           "word_order": ["water", "u_55aa66bb", ...],
           "words": {"<word id>": {"label": {...}, "hidden": true, "custom": true}}
        }}}

A word may also carry "sub", the caretaker's changes to its submenu (see sub_view below):

           "words": {"<word id>": {..., "sub": {
               "off": true,                                  # switch the built-in submenu off
               "type": "specifics" | "then",                 # create one / use the other kind (the built-in options are then not used)
               "order": ["left", "u_77aa88bb", ...],         # option ids
               "opts": {"<option id>": {"label": {...}, "phrase": {...}, "hidden": true, "custom": true}},
               "none": {"label": {...}, "phrase": {...}, "hidden": true, "custom": true}}}}   # the General option of a "then"

Deleting a *default* category or word hides it (so it can be shown again, and a later update of
vocab.json can not bring it back by surprise). Deleting a *custom* one removes it for good.

Everything read from the file is re-validated, so a corrupt or hand-edited file can never
break the app: unusable parts are ignored and /api/customize reports a warning.
"""
import copy
import hashlib
import json
import os
import re
import secrets
import threading
from pathlib import Path

from flask import Blueprint, jsonify, request, send_from_directory

LANGS = ("en", "th")
MAX_LABEL = 60          # characters per label (a phrase fits on a big button)
MAX_CATEGORIES = 40
MAX_WORDS = 200         # per category
MAX_BODY = 20_000       # bytes of one request
MAX_FILE = 1_000_000    # bytes read from the override file
MAX_SPECIFICS = 6       # same limits as sanitize_specifics in server.py (which is also run on the result, see SANITIZER)
MAX_THEN = 12
MAX_OPTS = 30           # options per word kept in the override file, hidden built-in ones included
NONE_ID = "u_none"      # id of a General option the caretaker created for a word whose built-in step has none
SUB_TYPES = ("specifics", "then")
ID_RE = re.compile(r"^[A-Za-z0-9_-]{1,40}$")
_CTRL = re.compile(r"[\x00-\x1f\x7f-\x9f  ]")

bp = Blueprint("customize", __name__)
_lock = threading.RLock()
PATHS = {"vocab": None, "user": None, "static": None}
SANITIZER = None  # set by server.py: its sanitize_specifics; every submenu edit must survive it unchanged


def init(app, vocab_path, user_path, static_dir):
    PATHS.update(vocab=Path(vocab_path), user=Path(user_path), static=Path(static_dir))
    app.register_blueprint(bp)


class BadRequest(Exception):
    pass


# --------------------------------------------------------------------------
# reading + validating
# --------------------------------------------------------------------------
def clean_text(value, what="text"):
    if not isinstance(value, str):
        raise BadRequest(f"{what} must be text")
    s = _CTRL.sub(" ", value)
    s = re.sub(r"\s+", " ", s).strip()
    if len(s) > MAX_LABEL:
        raise BadRequest(f"{what} is too long (at most {MAX_LABEL} characters)")
    return s


def clean_label(value, require_en, partial=False):
    """value: {"en": .., "th": ..}. Unknown languages are rejected. Returns a dict of the given languages."""
    if not isinstance(value, dict):
        raise BadRequest("label must be an object like {\"en\": \"Fan\", \"th\": \"\"}")
    extra = set(value) - set(LANGS)
    if extra:
        raise BadRequest("unknown language: " + ", ".join(sorted(map(str, extra))))
    out = {lang: clean_text(value[lang], f"label {lang}") for lang in LANGS if lang in value}
    if require_en and not out.get("en"):
        raise BadRequest("the English text is required")
    if not partial:
        for lang in LANGS:
            out.setdefault(lang, "")
    return out


def check_id(value, what="id"):
    if not isinstance(value, str) or not ID_RE.match(value):
        raise BadRequest(f"bad {what}")
    return value


def _safe_label(v, require_en=False):
    try:
        return clean_label(v, require_en, partial=True)
    except BadRequest:
        return None


def _sanitize_sub(raw):
    """The "sub" part of a word entry from the file. Never raises; returns {} when nothing usable is left."""
    if not isinstance(raw, dict):
        return {}
    out = {}
    if raw.get("off") is True:
        out["off"] = True
    elif raw.get("type") in SUB_TYPES:
        out["type"] = raw["type"]
    if isinstance(raw.get("order"), list):
        out["order"] = [x for x in raw["order"] if isinstance(x, str) and ID_RE.match(x)][:MAX_OPTS * 2]

    def entry(o):
        if not isinstance(o, dict):
            return None
        e = {}
        lab, ph = _safe_label(o.get("label")), _safe_label(o.get("phrase"))
        if lab:
            e["label"] = lab
        if ph:
            e["phrase"] = ph
        if o.get("hidden") is True:
            e["hidden"] = True
        if o.get("custom") is True:
            e["custom"] = True
            if not (lab and lab.get("en")):
                return None
        return e

    opts = {}
    if isinstance(raw.get("opts"), dict):
        for oid, o in list(raw["opts"].items())[:MAX_OPTS * 2]:
            if isinstance(oid, str) and ID_RE.match(oid):
                e = entry(o)
                if e is not None:
                    opts[oid] = e
    if opts:
        out["opts"] = opts
    none = entry(raw.get("none"))
    if none:
        out["none"] = none
    return out


def sanitize(raw):
    """Rebuild a clean override dict from whatever was in the file. Never raises."""
    out = {"version": 1, "category_order": [], "categories": {}}
    if not isinstance(raw, dict):
        return out
    order = raw.get("category_order")
    if isinstance(order, list):
        out["category_order"] = [x for x in order if isinstance(x, str) and ID_RE.match(x)][:MAX_CATEGORIES * 2]
    cats = raw.get("categories")
    if not isinstance(cats, dict):
        return out
    for cid, c in list(cats.items())[:MAX_CATEGORIES * 2]:
        if not (isinstance(cid, str) and ID_RE.match(cid) and isinstance(c, dict)):
            continue
        sc = {}
        lab = _safe_label(c.get("label"))
        if lab:
            sc["label"] = lab
        if c.get("hidden") is True:
            sc["hidden"] = True
        if c.get("custom") is True:
            sc["custom"] = True
            if not (lab and lab.get("en")):
                continue  # a custom category without a name is useless
        wo = c.get("word_order")
        if isinstance(wo, list):
            sc["word_order"] = [x for x in wo if isinstance(x, str) and ID_RE.match(x)][:MAX_WORDS * 2]
        words = {}
        if isinstance(c.get("words"), dict):
            for wid, w in list(c["words"].items())[:MAX_WORDS * 2]:
                if not (isinstance(wid, str) and ID_RE.match(wid) and isinstance(w, dict)):
                    continue
                sw = {}
                wl = _safe_label(w.get("label"))
                if wl:
                    sw["label"] = wl
                if w.get("hidden") is True:
                    sw["hidden"] = True
                if w.get("custom") is True:
                    sw["custom"] = True
                    if not (wl and wl.get("en")):
                        continue
                sub = _sanitize_sub(w.get("sub"))
                if sub:
                    sw["sub"] = sub
                words[wid] = sw
        sc["words"] = words
        out["categories"][cid] = sc
    return out


def load_user():
    """-> (clean override dict, status) with status "ok" | "missing" | "corrupt"."""
    p = PATHS["user"]
    try:
        if p.stat().st_size > MAX_FILE:
            return sanitize(None), "corrupt"
        raw = json.loads(p.read_text(encoding="utf-8"))
    except FileNotFoundError:
        return sanitize(None), "missing"
    except (OSError, ValueError):  # unreadable or not JSON (UnicodeDecodeError is a ValueError)
        return sanitize(None), "corrupt"
    if not isinstance(raw, dict):
        return sanitize(None), "corrupt"
    return sanitize(raw), "ok"


def save_user(data):
    """Write atomically: a temp file in the same folder, then a rename."""
    p = PATHS["user"]
    tmp = p.with_name(p.name + f".{os.getpid()}.tmp")
    try:
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(data, f, ensure_ascii=False, indent=2)
            f.flush()
            os.fsync(f.fileno())
        os.replace(tmp, p)
    finally:
        try:
            tmp.unlink()
        except OSError:
            pass


def load_defaults():
    with open(PATHS["vocab"], encoding="utf-8") as f:
        return json.load(f)


# --------------------------------------------------------------------------
# merging
# --------------------------------------------------------------------------
def _ordered(items, order):
    """items: list of dicts with "id". Ids in `order` first (in that order), the rest keep their place after."""
    by_id = {i["id"]: i for i in items}
    seen, out = set(), []
    for x in order:
        if x in by_id and x not in seen:
            out.append(by_id[x]); seen.add(x)
    out += [i for i in items if i["id"] not in seen]
    return out


# --------------------------------------------------------------------------
# submenus (a word's `specifics` overlay or `then` step)
# --------------------------------------------------------------------------
def _default_sub(src):
    """-> (type, options, none) of a built-in word: "then" wins over "specifics" (as in sanitize_specifics)."""
    def opts(lst):
        return [o for o in lst if isinstance(o, dict) and isinstance(o.get("id"), str)] if isinstance(lst, list) else []
    if not isinstance(src, dict):
        return None, [], None
    t = src.get("then")
    if isinstance(t, dict) and (opts(t.get("options")) or isinstance(t.get("none"), dict)):
        none = t.get("none") if isinstance(t.get("none"), dict) and isinstance(t["none"].get("id"), str) else None
        return "then", opts(t.get("options")), none
    if opts(src.get("specifics")):
        return "specifics", opts(src["specifics"]), None
    return None, [], None


def _opt_view(base, uo, custom):
    """One option (or the General one): effective text plus what is needed to edit it."""
    base = base or {}
    dl = {"en": base.get("en", ""), "th": base.get("th", "")} if not custom else {}
    dp_raw = base.get("phrase") if isinstance(base.get("phrase"), dict) else {}
    dp = {l: dp_raw.get(l, "") for l in LANGS} if not custom else {}
    label = {"en": "", "th": "", **dl, **uo.get("label", {})}
    phrase = {"en": "", "th": "", **dp, **uo.get("phrase", {})}
    if custom:
        tts = list(LANGS)
    else:
        # the spoken text is the phrase when there is one, else built from the label; the saved clip fits only the original
        tts = [l for l in LANGS if phrase[l] != dp.get(l, "") or (not phrase[l] and label[l] != dl.get(l, ""))]
    return {"label": label, "phrase": phrase, "default_label": dl, "default_phrase": dp, "custom": custom,
            "hidden": bool(uo.get("hidden")), "tts_only": tts, "modified": bool(tts) or bool(uo.get("hidden")),
            "has_follow_up": bool(base.get("specifics")), "raw": base}


def sub_view(src, usub):
    """The submenu of a word as the caretaker sees it: hidden options included, in the caretaker's order."""
    usub = usub or {}
    dtype, dopts, dnone = _default_sub(src)
    etype = None if usub.get("off") else (usub.get("type") or dtype)
    base_opts, base_none = (dopts, dnone) if etype and etype == dtype else ([], None)
    uopts = usub.get("opts", {})
    items = []
    for o in base_opts:
        items.append({"id": o["id"], "custom": False, "base": o})
    for oid, uo in uopts.items():
        if uo.get("custom") and oid not in {o["id"] for o in base_opts}:
            items.append({"id": oid, "custom": True, "base": None})
    options = []
    for it in _ordered(items, usub.get("order", [])):
        v = _opt_view(it["base"], uopts.get(it["id"], {}), it["custom"])
        v["id"] = it["id"]
        options.append(v)
    none = None
    if etype == "then":
        un = usub.get("none", {})
        if base_none:
            none = _opt_view(base_none, un, False)
            none["id"] = base_none["id"]
        elif un.get("custom"):
            none = _opt_view(None, un, True)
            none["id"] = NONE_ID
    return {"type": etype, "default_type": dtype, "options": options, "none": none,
            "modified": bool(usub), "off": bool(usub.get("off"))}


def _spoken(sub, v, wlabel, is_none=False):
    """What the patient screen speaks for an option (same rules as submenu.js phraseFor / thenPhrase)."""
    out = {}
    for l in LANGS:
        if v["phrase"][l]:
            out[l] = v["phrase"][l]
        elif is_none:
            out[l] = wlabel.get(l, "")
        elif wlabel.get(l) and v["label"][l]:
            w, o = wlabel[l], v["label"][l]
            out[l] = f"{o} {w.lower()}" if sub["type"] == "specifics" else f"{w} {o.lower()}"
        else:
            out[l] = ""
    return out


def _opt_out(v):
    """The option as vocab.json writes it (what the patient screen and sanitize_specifics get)."""
    o = copy.deepcopy(v["raw"]) if v["raw"] else {}
    o.update(id=v["id"], en=v["label"]["en"], th=v["label"]["th"])
    ph = {l: t for l, t in v["phrase"].items() if t}
    o.pop("phrase", None)
    if ph:
        o["phrase"] = ph
    o.pop("tts_only", None)
    if v["tts_only"]:
        o["tts_only"] = v["tts_only"]  # the saved clip <word>__<option>.mp3 belongs to the original text
    return o


def apply_sub(item, sub):
    """Replace the submenu of a merged word `item` by the caretaker's version."""
    item.pop("specifics", None)
    item.pop("then", None)
    opts = [_opt_out(v) for v in sub["options"] if not v["hidden"]]
    none = sub["none"] if sub["none"] and not sub["none"]["hidden"] else None
    if sub["type"] == "specifics" and opts:
        item["specifics"] = opts
    elif sub["type"] == "then" and (opts or none):
        item["then"] = {"options": opts}
        if none:
            item["then"]["none"] = _opt_out(none)


def full_view(defaults, user):
    """Every category and word (hidden ones included) with flags, in the caretaker's order."""
    cats = []
    for dc in defaults.get("categories", []):
        cats.append({"id": dc["id"], "default": True, "default_label": dc.get("label", {}), "src": dc})
    for cid, uc in user["categories"].items():
        if uc.get("custom") and cid not in {c["id"] for c in cats}:
            cats.append({"id": cid, "default": False, "default_label": {}, "src": None})
    out = []
    for c in _ordered(cats, user["category_order"]):
        uc = user["categories"].get(c["id"], {})
        label = {"en": "", "th": "", **c["default_label"], **uc.get("label", {})}
        words = []
        dwords = c["src"].get("words", []) if c["src"] else []
        for dw in dwords:
            words.append({"id": dw["id"], "default": True, "default_label": dw.get("label", {}), "src": dw})
        for wid, uw in uc.get("words", {}).items():
            if uw.get("custom") and wid not in {w["id"] for w in words}:
                words.append({"id": wid, "default": False, "default_label": {}, "src": None})
        wlist = []
        for w in _ordered(words, uc.get("word_order", [])):
            uw = uc.get("words", {}).get(w["id"], {})
            wl = {"en": "", "th": "", **w["default_label"], **uw.get("label", {})}
            changed = [l for l in LANGS if w["default"] and uw.get("label", {}).get(l, wl[l]) != w["default_label"].get(l, "")]
            wlist.append({"id": w["id"], "label": wl, "hidden": bool(uw.get("hidden")), "custom": not w["default"],
                          "modified": bool(changed) or bool(uw.get("hidden")) or bool(uw.get("sub")), "default_label": w["default_label"],
                          "tts_only": list(LANGS) if not w["default"] else changed, "src": w["src"],
                          "usub": uw.get("sub", {}), "sub": sub_view(w["src"], uw.get("sub"))})
        cchanged = c["default"] and any(uc.get("label", {}).get(l, label[l]) != c["default_label"].get(l, "") for l in LANGS)
        out.append({"id": c["id"], "label": label, "hidden": bool(uc.get("hidden")), "custom": not c["default"],
                    "modified": cchanged or bool(uc.get("hidden")) or "word_order" in uc or bool(uc.get("words")),
                    "default_label": c["default_label"], "words": wlist, "src": c["src"]})
    return out


def merged_vocab(defaults=None, user=None):
    """What the patient screen gets: the defaults with the caretaker's changes applied, hidden items left out."""
    defaults = defaults if defaults is not None else load_defaults()
    if user is None:
        user, _ = load_user()
    out = {k: copy.deepcopy(v) for k, v in defaults.items() if k != "categories"}
    out["categories"] = []
    for c in full_view(defaults, user):
        if c["hidden"]:
            continue
        cat = copy.deepcopy(c["src"]) if c["src"] else {}   # keeps any extra fields the defaults carry
        cat.update(id=c["id"], label=c["label"])
        if c["custom"]:
            cat["custom"] = True
        words = []
        for w in c["words"]:
            if w["hidden"]:
                continue
            item = copy.deepcopy(w["src"]) if w["src"] else {}
            item.update(id=w["id"], label=w["label"])
            if w["custom"]:
                item["custom"] = True
            if w["usub"]:
                apply_sub(item, w["sub"])
            if w["tts_only"]:
                item["tts_only"] = w["tts_only"]  # no saved clip matches this text: the app must use browser speech
            words.append(item)
        cat["words"] = words
        out["categories"].append(cat)
    out["version"] = hashlib.sha1(json.dumps(out, sort_keys=True, ensure_ascii=False).encode()).hexdigest()[:12]
    return out


# --------------------------------------------------------------------------
# editing operations (each returns nothing and changes `user`)
# --------------------------------------------------------------------------
def _cat_entry(user, cid):
    return user["categories"].setdefault(cid, {"words": {}})


def _find_cat(view, cid):
    for c in view:
        if c["id"] == cid:
            return c
    raise BadRequest("no such category")


def _find_word(cat, wid):
    for w in cat["words"]:
        if w["id"] == wid:
            return w
    raise BadRequest("no such word")


def _swap(ids, item, direction):
    if direction not in ("up", "down"):
        raise BadRequest("direction must be up or down")
    i = ids.index(item)
    j = i - 1 if direction == "up" else i + 1
    if 0 <= j < len(ids):
        ids[i], ids[j] = ids[j], ids[i]
    return ids


def _diff(default_label, new_label):
    return {l: t for l, t in new_label.items() if t != default_label.get(l, "")}


def _new_id(prefix_ids):
    while True:
        i = "u_" + secrets.token_hex(4)
        if i not in prefix_ids:
            return i


def _allowed(body, fields):
    extra = set(body) - set(fields) - {"op"}
    if extra:
        raise BadRequest("unknown field: " + ", ".join(sorted(map(str, extra))))


def _visible(sub):
    return sum(1 for o in sub["options"] if not o["hidden"])


def _cap(sub):
    return MAX_SPECIFICS if sub["type"] == "specifics" else MAX_THEN


def _sub_op(op, body, view, user):
    base_fields = {"set_submenu": ("category", "id", "type"),
                   "add_option": ("category", "id", "label", "phrase"),
                   "edit_option": ("category", "id", "option", "label", "phrase", "hidden"),
                   "delete_option": ("category", "id", "option"),
                   "move_option": ("category", "id", "option", "direction"),
                   "edit_none": ("category", "id", "label", "phrase", "hidden")}[op]
    _allowed(body, base_fields)
    cat = _find_cat(view, check_id(body.get("category"), "category"))
    w = _find_word(cat, check_id(body.get("id")))
    we = _cat_entry(user, cat["id"])["words"].setdefault(w["id"], {})
    sub = w["sub"]
    dtype = sub["default_type"]

    if op == "set_submenu":
        t = body.get("type")
        if t not in ("default", "none") + SUB_TYPES:
            raise BadRequest("type must be default, none, specifics or then")
        if t == "default" or (t == "none" and dtype is None) or t == dtype:
            we.pop("sub", None)
        elif t == "none":
            we["sub"] = {"off": True}
        else:
            we["sub"] = {"type": t}
        return

    if not sub["type"]:
        raise BadRequest("this word has no submenu; choose its type first")
    e = we.setdefault("sub", {})
    if op == "edit_none":
        if sub["type"] != "then":
            raise BadRequest("only a required step has a General option")
        n = e.setdefault("none", {})
        cur = sub["none"]
        if "label" in body:
            label = clean_label(body["label"], require_en=True)
            n["label"] = label if (cur is None or cur["custom"]) else _diff(cur["default_label"], label)
        elif cur is None:
            raise BadRequest("the English text is required")
        if "phrase" in body:
            ph = clean_label(body["phrase"], require_en=False)
            n["phrase"] = ph if (cur is None or cur["custom"]) else _diff(cur["default_phrase"], ph)
        if cur is None:
            n["custom"] = True
        for k in ("label", "phrase"):
            if k in n and not n[k] and not n.get("custom"):
                n.pop(k)
        if "hidden" in body:
            if not isinstance(body["hidden"], bool):
                raise BadRequest("hidden must be true or false")
            n.pop("hidden", None)
            if body["hidden"]:
                if cur is None or cur["custom"]:
                    e.pop("none", None)  # a General option the caretaker made: hiding it just removes it
                else:
                    n["hidden"] = True
        return

    ids = [o["id"] for o in sub["options"]]
    if op == "add_option":
        if len(ids) >= MAX_OPTS:
            raise BadRequest("too many options for this word")
        if _visible(sub) >= _cap(sub):
            raise BadRequest(f"at most {_cap(sub)} options can be shown for this word")
        label = clean_label(body.get("label"), require_en=True)
        ph = clean_label(body.get("phrase", {}), require_en=False)
        oid = _new_id(set(ids) | {NONE_ID} | set(e.get("opts", {})))
        e.setdefault("opts", {})[oid] = {"custom": True, "label": label, "phrase": ph}
        e["order"] = ids + [oid]
        return

    oid = check_id(body.get("option"), "option")
    if oid not in ids:
        raise BadRequest("no such option")
    ov = sub["options"][ids.index(oid)]
    if op == "move_option":
        e["order"] = _swap(ids, oid, body.get("direction"))
    elif op == "delete_option":
        if ov["custom"]:
            e.get("opts", {}).pop(oid, None)
            e["order"] = [x for x in e.get("order", ids) if x != oid]
        else:
            e.setdefault("opts", {}).setdefault(oid, {})["hidden"] = True
    else:  # edit_option
        o = e.setdefault("opts", {}).setdefault(oid, {})
        if "label" in body:
            label = clean_label(body["label"], require_en=True)
            o["label"] = label if ov["custom"] else _diff(ov["default_label"], label)
            if not o["label"]:
                o.pop("label")
        if "phrase" in body:
            ph = clean_label(body["phrase"], require_en=False)
            o["phrase"] = ph if ov["custom"] else _diff(ov["default_phrase"], ph)
            if not o["phrase"]:
                o.pop("phrase")
        if "hidden" in body:
            if not isinstance(body["hidden"], bool):
                raise BadRequest("hidden must be true or false")
            o.pop("hidden", None)
            if body["hidden"]:
                o["hidden"] = True
            elif ov["hidden"] and _visible(sub) >= _cap(sub):
                raise BadRequest(f"at most {_cap(sub)} options can be shown for this word")


SUB_OPS = ("set_submenu", "add_option", "edit_option", "delete_option", "move_option", "edit_none")


def apply_op(body, defaults, user):
    op = body.get("op")
    view = full_view(defaults, user)
    if op in SUB_OPS:
        _sub_op(op, body, view, user)
    elif op == "move_category":
        _allowed(body, ("id", "direction"))
        cid = check_id(body.get("id")); _find_cat(view, cid)
        user["category_order"] = _swap([c["id"] for c in view], cid, body.get("direction"))
    elif op == "move_word":
        _allowed(body, ("category", "id", "direction"))
        cat = _find_cat(view, check_id(body.get("category", ""), "category"))
        wid = check_id(body.get("id")); _find_word(cat, wid)
        _cat_entry(user, cat["id"])["word_order"] = _swap([w["id"] for w in cat["words"]], wid, body.get("direction"))
    elif op == "add_category":
        _allowed(body, ("label",))
        if len(view) >= MAX_CATEGORIES:
            raise BadRequest("too many categories")
        label = clean_label(body.get("label"), require_en=True)
        cid = _new_id({c["id"] for c in view} | set(user["categories"]))
        user["categories"][cid] = {"custom": True, "label": label, "words": {}}
        user["category_order"] = [c["id"] for c in view] + [cid]
    elif op == "edit_category":
        _allowed(body, ("id", "label", "hidden"))
        cat = _find_cat(view, check_id(body.get("id")))
        e = _cat_entry(user, cat["id"])
        if "label" in body:
            label = clean_label(body["label"], require_en=True)
            e["label"] = label if cat["custom"] else _diff(cat["default_label"], label)
            if not e["label"]:
                e.pop("label")
        if "hidden" in body:
            if not isinstance(body["hidden"], bool):
                raise BadRequest("hidden must be true or false")
            e["hidden"] = body["hidden"] or None
            if not body["hidden"]:
                e.pop("hidden")
    elif op == "delete_category":
        _allowed(body, ("id",))
        cat = _find_cat(view, check_id(body.get("id")))
        if cat["custom"]:
            user["categories"].pop(cat["id"], None)
            user["category_order"] = [x for x in user["category_order"] if x != cat["id"]]
        else:
            _cat_entry(user, cat["id"])["hidden"] = True
    elif op == "add_word":
        _allowed(body, ("category", "label"))
        cat = _find_cat(view, check_id(body.get("category"), "category"))
        if len(cat["words"]) >= MAX_WORDS:
            raise BadRequest("too many words in this category")
        label = clean_label(body.get("label"), require_en=True)
        wid = _new_id({w["id"] for c in view for w in c["words"]} | {k for c in user["categories"].values() for k in c["words"]})
        e = _cat_entry(user, cat["id"])
        e["words"][wid] = {"custom": True, "label": label}
        e["word_order"] = [w["id"] for w in cat["words"]] + [wid]
    elif op == "edit_word":
        _allowed(body, ("category", "id", "label", "hidden"))
        cat = _find_cat(view, check_id(body.get("category"), "category"))
        w = _find_word(cat, check_id(body.get("id")))
        e = _cat_entry(user, cat["id"])["words"].setdefault(w["id"], {})
        if "label" in body:
            label = clean_label(body["label"], require_en=True)
            e["label"] = label if w["custom"] else _diff(w["default_label"], label)
            if not e["label"]:
                e.pop("label")
        if "hidden" in body:
            if not isinstance(body["hidden"], bool):
                raise BadRequest("hidden must be true or false")
            e.pop("hidden", None)
            if body["hidden"]:
                e["hidden"] = True
    elif op == "delete_word":
        _allowed(body, ("category", "id"))
        cat = _find_cat(view, check_id(body.get("category"), "category"))
        w = _find_word(cat, check_id(body.get("id")))
        e = _cat_entry(user, cat["id"])
        if w["custom"]:
            e["words"].pop(w["id"], None)
            if "word_order" in e:
                e["word_order"] = [x for x in e["word_order"] if x != w["id"]]
        else:
            e["words"].setdefault(w["id"], {})["hidden"] = True
    else:
        raise BadRequest("unknown op")


def _check_sanitized(defaults, user):
    """The submenus the caretaker made must survive server.sanitize_specifics unchanged (nothing silently dropped)."""
    if SANITIZER is None:
        return
    merged = merged_vocab(defaults, user)
    edited = {(cid, wid) for cid, c in user["categories"].items() for wid, w in c.get("words", {}).items() if w.get("sub")}
    clean = SANITIZER(copy.deepcopy(merged))
    for mc, cc in zip(merged["categories"], clean["categories"]):
        for mw, cw in zip(mc["words"], cc["words"]):
            if (mc["id"], mw["id"]) in edited:
                for k in ("specifics", "then"):
                    if mw.get(k) != cw.get(k):
                        raise BadRequest(f"the submenu of \"{mw['label'].get('en', '')}\" is not valid (too many options or a bad entry)")


def _prune(user):
    """Drop empty entries so the file only holds real changes."""
    for cid in list(user["categories"]):
        c = user["categories"][cid]
        for k in [k for k, v in c.items() if v is None]:
            c.pop(k)
        for wid in list(c.get("words", {})):
            sub = c["words"][wid].get("sub")
            if sub is not None:
                for oid in list(sub.get("opts", {})):
                    if not sub["opts"][oid]:
                        sub["opts"].pop(oid)
                for k in [k for k, v in sub.items() if not v]:
                    sub.pop(k)
                if not sub:
                    c["words"][wid].pop("sub")
            if not c["words"][wid]:
                c["words"].pop(wid)
        if not c.get("words"):
            c.pop("words", None)
        c.setdefault("words", {})
        if not c["words"] and not (set(c) - {"words"}):
            user["categories"].pop(cid)
    return user


# --------------------------------------------------------------------------
# HTTP
# --------------------------------------------------------------------------
def _public_sub(w):
    sub = w["sub"]
    def pub(v):
        d = {k: v[k] for k in ("id", "label", "phrase", "default_label", "default_phrase", "custom", "hidden", "modified", "has_follow_up")}
        d["spoken"] = _spoken(sub, v, w["label"], is_none=v is sub["none"])
        return d
    return {"type": sub["type"], "default_type": sub["default_type"], "modified": sub["modified"],
            "options": [pub(v) for v in sub["options"]], "none": pub(sub["none"]) if sub["none"] else None,
            "can_add_none": sub["type"] == "then" and sub["none"] is None,
            "visible": _visible(sub), "cap": _cap(sub) if sub["type"] else 0}


def _public_view(status):
    defaults = load_defaults()
    user, _ = load_user()
    view = full_view(defaults, user)
    cats = []
    for c in view:
        cats.append({"id": c["id"], "label": c["label"], "hidden": c["hidden"], "custom": c["custom"],
                     "modified": c["modified"], "default_label": c["default_label"],
                     "words": [dict({k: w[k] for k in ("id", "label", "hidden", "custom", "modified", "default_label")},
                                    submenu=_public_sub(w)) for w in c["words"]]})
    notice = None
    if status == "corrupt":
        notice = "The saved customisation file could not be read, so the default vocabulary is shown. Any change you make now replaces it."
    return {"version": merged_vocab(defaults, user)["version"], "status": status, "notice": notice,
            "categories": cats,
            "limits": {"label": MAX_LABEL, "categories": MAX_CATEGORIES, "words": MAX_WORDS,
                       "specifics": MAX_SPECIFICS, "then": MAX_THEN, "options": MAX_OPTS},
            "languages": list(LANGS)}


def vocab_response():
    try:
        return jsonify(merged_vocab())
    except (OSError, ValueError, KeyError, TypeError):
        # The override can never take the app down; if the merge itself fails, serve the plain defaults.
        return jsonify(load_defaults())


@bp.get("/api/vocab/version")
def api_vocab_version():
    return jsonify(version=merged_vocab()["version"])


@bp.get("/api/customize")
def api_customize_get():
    with _lock:
        _, status = load_user()
        return jsonify(_public_view(status))


@bp.post("/api/customize")
def api_customize_post():
    if request.content_length is not None and request.content_length > MAX_BODY:
        return jsonify(error="request too large"), 413
    if not request.is_json:
        return jsonify(error="send JSON (Content-Type: application/json)"), 415
    body = request.get_json(silent=True)
    if not isinstance(body, dict):
        return jsonify(error="body must be a JSON object"), 400
    with _lock:
        try:
            defaults = load_defaults()
            user, status = load_user()
            apply_op(body, defaults, user)
            _check_sanitized(defaults, _prune(user))
            if len(json.dumps(user, ensure_ascii=False)) > MAX_FILE:
                raise BadRequest("too much customisation")
            save_user(_prune(user))
        except BadRequest as e:
            return jsonify(error=str(e)), 400
        except OSError as e:
            return jsonify(error=f"could not save: {e.strerror or e}"), 500
        return jsonify(_public_view("ok"))


@bp.delete("/api/customize")
def api_customize_reset():
    """Reset to the default vocabulary: removes the override file."""
    with _lock:
        try:
            PATHS["user"].unlink()
        except FileNotFoundError:
            pass
        except OSError as e:
            return jsonify(error=f"could not reset: {e.strerror or e}"), 500
        return jsonify(_public_view("missing"))


@bp.get("/customize")
def customize_page():
    return send_from_directory(PATHS["static"], "customize.html")
