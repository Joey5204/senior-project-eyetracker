"""Generate one audio clip per vocabulary word, so the device never needs internet to speak.

Run this once on your machine (it needs internet while generating), then commit the
resulting files in app/static/audio/. The Pi only plays the saved files.

    pip install gTTS
    python app/tools/make_audio.py              # english + any thai labels you filled in
    python app/tools/make_audio.py --force      # regenerate everything

Files are written to app/static/audio/<lang>/<word id>.mp3
A family member's voice can replace any clip: just save a recording with the same name.
"""
import argparse
import json
from pathlib import Path

APP_DIR = Path(__file__).resolve().parent.parent
VOCAB = APP_DIR / "vocab.json"
OUT = APP_DIR / "static" / "audio"


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--force", action="store_true", help="overwrite existing clips")
    args = ap.parse_args()

    try:
        from gtts import gTTS
    except ImportError:
        raise SystemExit("Install it first:  pip install gTTS")

    vocab = json.loads(VOCAB.read_text(encoding="utf-8"))
    made = skipped = 0
    for cat in vocab["categories"]:
        for word in cat["words"]:
            for lang in vocab["languages"]:
                text = (word["label"].get(lang) or "").strip()
                if not text:
                    continue  # no translation yet
                path = OUT / lang / f"{word['id']}.mp3"
                if path.exists() and not args.force:
                    skipped += 1
                    continue
                path.parent.mkdir(parents=True, exist_ok=True)
                gTTS(text=text, lang=lang).save(str(path))
                print("wrote", path.relative_to(APP_DIR))
                made += 1
    # Choices after a word are saved as <word id>__<option id>.mp3 (a chained one as <word>__<option>__<option>.mp3):
    #   word["specifics"]            overlay options: phrase, or "<option> <word>" (same rule as static/submenu.js)
    #   word["then"]["options"/"none"]  required next step: phrase, or "<word> <option>"; a `none` without a phrase
    #                                   is just the plain word (already made above)
    #   then option["specifics"]     Left/Right after a step option: phrase, or "<option> <entry text>"
    # A missing clip is not a problem: the app then uses the browser's speech.
    def clip(stem, texts):
        nonlocal made, skipped
        for lang in vocab["languages"]:
            text = (texts.get(lang) or "").strip()
            path = OUT / lang / f"{stem}.mp3"
            if not text:
                continue
            if path.exists() and not args.force:
                skipped += 1
                continue
            path.parent.mkdir(parents=True, exist_ok=True)
            gTTS(text=text, lang=lang).save(str(path))
            print("wrote", path.relative_to(APP_DIR))
            made += 1

    def specifics_texts(base_label, sp):  # overlay rule: "<option> <word in lower case>"
        out = {}
        for lang in vocab["languages"]:
            t = ((sp.get("phrase") or {}).get(lang) or "").strip()
            if not t and (sp.get(lang) or "").strip() and (base_label.get(lang) or "").strip():
                t = f"{sp[lang].strip()} {base_label[lang].strip().lower()}"
            out[lang] = t
        return out

    def then_texts(base_label, op):  # step rule: "<word> <option in lower case>"
        out = {}
        for lang in vocab["languages"]:
            t = ((op.get("phrase") or {}).get(lang) or "").strip()
            if not t and (op.get(lang) or "").strip() and (base_label.get(lang) or "").strip():
                t = f"{base_label[lang].strip()} {op[lang].strip().lower()}"
            out[lang] = t
        return out

    for cat in vocab["categories"]:
        for word in cat["words"]:
            for sp in word.get("specifics", []):
                clip(f"{word['id']}__{sp['id']}", specifics_texts(word["label"], sp))
            then = word.get("then") or {}
            for op in then.get("options", []):
                texts = then_texts(word["label"], op)
                clip(f"{word['id']}__{op['id']}", texts)
                for sp in op.get("specifics", []):
                    clip(f"{word['id']}__{op['id']}__{sp['id']}", specifics_texts(texts, sp))
            none = then.get("none")
            if none and ((none.get("phrase") or {}).get("en") or (none.get("phrase") or {}).get("th")):
                clip(f"{word['id']}__{none['id']}", then_texts(word["label"], none))
    # Phrases of the app itself (the Help button) are saved as ui_<name>.mp3
    for key in ("help_phrase",):
        for lang in vocab["languages"]:
            text = (vocab["ui"].get(key, {}).get(lang) or "").strip()
            path = OUT / lang / f"ui_{key.replace('_phrase', '')}.mp3"
            if text and (args.force or not path.exists()):
                path.parent.mkdir(parents=True, exist_ok=True)
                gTTS(text=text, lang=lang).save(str(path))
                print("wrote", path.relative_to(APP_DIR))
                made += 1
    print(f"done: {made} written, {skipped} already existed")


if __name__ == "__main__":
    main()
