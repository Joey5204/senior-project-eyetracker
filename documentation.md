# Eye-Tracking Communication Glasses: Project Documentation

A running record of the project from the beginning: what was built, what was tried, what did not work,
and why each decision was made. 

**Status labels:** **Worked**, **Partly**, **Did not work**, **Removed**, **Not tried yet**, **Dropped**,
**Open**.

---

## Project overview

**Goal:** a senior project that builds eye-tracking glasses so a patient who cannot speak can communicate
by looking at words on a screen.


## Glasses and camera mount (3D modelling)

- **Tools:** Shapr3D & FreeCAD & MakerWorld.
1. Glasses model outsourced
2. Designed Camera Mount using Shapr3D then transitioned to FreeCad
3. Tested multiple methods to adjust position of camera mount
    - ~~Clamp~~
    - Ball joint socket 

---

## Getting the tracker running

How the Orlosky 3D tracker works:

1. Convert the frame to grayscale, find the darkest area (assumed to be the pupil).
2. Threshold at three levels (darkest +5, +15, +25) and keep the biggest dark blob at each.
3. Fit an ellipse to each blob and keep the one with the best "goodness" score.
4. The % on screen is the share of the outline pixels lying close to the fitted ellipse. At 85% or more,
   the ellipse is stored as a "ray"; where rays cross is the estimated eye centre. From the eye centre and
   the pupil the 3D gaze vector is computed and written to `gaze_vector.txt` every frame.

### numpy 2.x broke pupil detection (earlier)
- **Symptom:** a huge blue circle and a chaotic yellow ellipse.
- **Cause:** `get_darkest_area` adds `uint8` pixel values, which overflow differently in numpy 2.
- **Fix (Worked):** pin `numpy==1.26.4` and `opencv-python==4.11.0.86` in `requirements.txt`.

### "Gaze: no signal" in the app although the tracker ran (earlier)
- **Cause:** the tracker was started from the repo root, so `gaze_vector.txt` was written there while the
  app was watching a different folder.
- **Fix (Worked):** run the app with `--gaze-file gaze_vector.txt` (documented in `app/README.md`).

### Frozen or stale gaze signal (earlier)
- **Cause:** the bridge between the file and the app only republished when the value changed, so a steady
  eye looked like a dead signal.
- **Fix (Worked):** it now compares the file's modified time as well as its text, so a steady eye (same
  values, new write) still counts as live. If the tracker stops writing, nothing is published and the page
  shows "no signal".

### "area was 0" printed in the tracker window (earlier)
- Means the ellipse check found nothing for that frame (pupil hidden, blink). Normal when occasional; only
  a problem if constant.

---

## Web App Decisions

### 1. First version
- Flask server with a live stream to the browser (`/api/stream`), a vocabulary file (`vocab.json`) with
  categories and words, and gaze-driven selection by dwelling on a box.
- Words are spoken from pre-generated audio (`tools/make_audio.py`), with the browser's speech synthesis as
  the fallback.
- Input can be gaze (from the tracker) or the mouse (for testing without the glasses).
- `tools/simulate_gaze.py` fakes a gaze signal for testing.

### 2. Calibration, version 1: timed (first iteration)
- Nine dots, each shown for a fixed time (settle 0.8 s, collect 1 s). A least-squares fit maps the
  tracker's raw angles (yaw, pitch) to screen position; an affine or a quadratic fit is chosen by
  leave-one-out error. Error is reported as a percentage of screen width.
- **Verdicts:** up to 5% good, up to 10% usable, above 10% poor.
- **Result (Did not work well):** too quick for the eye to settle; it often reported "poor".

### 3. Calibration, version 2: step by step, with a live gaze panel (second iteration)
- Each dot waits for the person, shows how steady the capture was, and offers Accept or Redo. A live panel
  shows the gaze vector, angles, steadiness, and a plot of the raw angles.
- **Result (Partly):** easier to follow. The remaining "poor" results looked like tracker-input problems
  (see Hardware finding: IR LED reflections), not calibration problems.

### 4. Dwell (selection) rules
- **Problem:** a fixed 1 s dwell was too fast and reset whenever the eye drifted.
- **Rules now:** every box has its own timer. Looking away pauses it and the progress is remembered;
  progress is forgotten after 15 s; selecting anything resets all progress. After a selection a 700 ms lock
  stops accidental re-firing.
- **Times (set in `vocab.json`):** word 5 s, category 3 s, More 1.5 s, Speak/Clear/Help 3 s, video buttons
  1.5 s, volume buttons 1.5 s (hold-to-repeat every 0.6 s).
- **Paging:** up/down arrows are tiring and impossible for someone who can only move their eyes sideways.
  All categories stay on screen; four words per page with a **More** box. A horizontal-row layout is
  planned.
- **Layout:** categories left, video panel centre, words right, a bar on top (sentence, Speak, Clear,
  Help).

### 5. Help button
- A Help box that shows a banner and speaks a help phrase; can be cancelled. Audio for it is generated by
  `make_audio.py` (`ui_help.mp3`).

### 6. Video panel
- **Problem:** the app only ever showed the default video.
- **Solution:** play a **playlist** chosen by a caregiver.
- **Config file rejected:** editing `videos.json` is not friendly (not everyone can edit JSON). Replaced by a
  dialog opened with the **V** key (or the "Videos (V)" footer button) where a caregiver pastes a YouTube
  link; it is saved in `settings.json`.
- **Bug (Worked, fixed):** after saving a playlist the video sat on "Loading video..." and the page reset.
  Causes: the page reloaded on save, and the player config passed `videoId: undefined` for playlists. Fix:
  no reload, no `videoId` key for playlists, a watchdog message, and the YouTube error numbers shown.
- **Needs internet:** the YouTube embed does; the rest of the app works offline.
- The video is a fixed 16:9 box so it no longer shows black bars.

### 7. Volume controls
- Quieter / Mute / Louder with hold-to-repeat and a volume display, next to the three playback buttons.
- **Bug (Worked, fixed): 0% was still audible.** Calling `unMute()` after `setVolume(0)` restored the old
  volume. Now 0% mutes the player.
- **Bug (Open): playback speeds up when clicking Quieter in mouse mode.** Could not be reproduced. A guard
  that resets the speed was added; the details are still needed if it returns.

### 8. Calibration, version 3: jump, back, restart, colour border (2026-11-23)
- **Problems:** the 9-dot run could not be restarted halfway, a single dot could only be redone after all 9
  were captured, and the green/orange/red status border was only on the gaze-vector panel.
- **Change:** all 9 circles are always shown and can be clicked (or keys 1-9); **B** goes back, **C**
  restarts; the next dot after an accept is the next one still missing; the status colour now frames the
  whole page.
- **Status (Worked in tests with a simulated eye; not yet judged on the real tracker).**

### 9. Submenus: optional specifics for a word, and a required next step
- **Problem:** many words need one more detail (water: cold or warm? ears: which one? pain: where?). A second
  mandatory level for every word would slow down everything.
- **Redesign (2026-12-11):** the first version was a small bar near the bottom of the video. It is now a big,
  high-contrast panel that is aimed with **left and right gaze only**; the centre of the screen is a dead zone
  that never selects anything.
  - **Overlay (`specifics`, optional):** after a word is chosen as usual it appears for `dwell.submenu_ms`
    (7 s). Ears -> a big **Left** on the left and a big **Right** on the right. **Ignoring it, or looking at
    the middle, keeps the plain word ("Ears" = both).** Looking at an option (2.5 s) replaces the word by the
    phrase ("Left ear") and speaks it. More than two options are placed in columns (half left, half right, an
    option may say `"side": "left"|"right"`).
  - **Required step (`then`):** for words that take a detail, like **Pain** and **Itch**. The word is not added
    yet; the panel stays until a body part or **General** is looked at ("Pain in my head" / "Pain"), or it is
    cancelled with Cancel, Clear or Esc (then nothing is added). Emergency stays reachable. A part can chain into
    a Left/Right overlay (Arm -> "Pain in my arm", then Left -> "Pain in my left arm").
- **Layouts:** grid and conveyor belt: a panel over the stage with columns by x only (Cancel | options | dead
  centre | options | Emergency); the bar's own Emergency/Clear stay usable. Side-to-side: the panel sits over
  strip zones 0 .. n-2 and goes through `sideTarget()` (zone hysteresis and settle apply); the last zone stays
  the real Emergency zone; a step has Cancel in zone 0 and pages with More when the options do not fit.
- **Data decisions:** ears, eyes, arm, hand, leg, foot, shoulder, hip: Left / Right. Uncomfortable lost
  "too hot" and "too cold" (they are words of their own). Pain left the overlay (it is a required step now).
  Itch got the same step. Other words keep their options (water, food, medicine, pillow, fan, throat, toilet,
  turn me).
- **Audio:** no clips were generated (no internet in the build environment). Refined phrases ask for
  `audio/<lang>/<word>__<option>.mp3` (chained: `<word>__<option>__<option>.mp3`); a missing file triggers the
  existing fall-back to the browser's speech. `make_audio.py` creates them, also for `then`.
- **Status (Worked in headless-Chrome tests with a simulated pointer and simulated gaze, grid, side and belt;
  not tried on the real tracker).**

---

## Hardware finding: IR LED reflections

(2026-11-23) The camera has two IR LEDs next to the lens. With the camera right in front of the eye, the
eye reflects them back (the "glint"), which disturbs the tracker.

Physics, for later reference: LEDs on the camera axis cause the bright-pupil effect and glints; the glint
moves onto the pupil as the eye turns toward the LED; offsetting the LED vertically makes the glint miss
the pupil.

- **Tried:** black tape over one LED, camera on the left side of the left eye.
- **Result (Partly):** the pupil is dark with one glint. Looking away from the light, confidence reaches
  100%. At the centre or toward the light it drops a lot and the ellipse shakes even when the eye is still.

---

## Fixing the pupil outline (2026-11-23 to 2026-11-24)

### Attempt A: glint removal and convex-hull fill (Removed)
- Idea: paint over small bright spots near the pupil before thresholding, and fill notches in the outline
  with its convex hull.
- On a synthetic eye, edge-glint confidence rose from 87-90% to 96%. On the repo test video it was about
  the same. A looser hull limit (0.80) raised the % but made the shake worse (1.11 px to 1.49 px); the
  default was tightened to 0.97.
- On the real camera the glint was painted over (confirmed in a debug window) but the ellipse still
  wandered, so the glint was not the main cause. Removed.

### Attempt B: smoothing the pupil centre (Removed)
- A median of the last 5 centres plus blending. It only changes the gaze centre, not the yellow ellipse
  that was wandering, so there was no visible effect. Removed.

### Attempt C: hold the last good pupil while confidence is under 60% (Removed)
- On the test video shake dropped (1.10 px to 0.74 px), but on the real camera the ellipse looked choppy
  because it froze for up to 15 frames. A frozen ellipse is worse in use than a noisy one. Removed.
- Bugs on the way: a missing `global` line gave `UnboundLocalError` in `process_frames`. Rule: any
  variable assigned inside a function needs a `global` line there, including in `reset_tracking_state`.

### Debug view and the real cause
- Showing the three threshold images in separate windows revealed the actual problem: a **tall, soft bright
  reflection covers the right third of the pupil** at some angles. Only the dark left crescent passed the
  threshold, so the fitted ellipse was too narrow and sat left of the real pupil (confidence about 46%).
  Raising the thresholds did not help; the outline leaked into the iris.

### Attempt D: edge fallback (Worked, usable, not perfect, kept)
- When the normal confidence is under 75%, fit the ellipse only to outline points that lie on a sharp
  dark-to-light edge and are not next to a bright spot, ignoring the outline that runs through the
  reflection's haze.
- On a frame rebuilt from a screenshot the ellipse moved from the left crescent (x about 278, 51 x 95 px)
  to the real pupil (x about 300, 103 x 119 px). Test video: mean confidence 80% to 86%, shake 1.11 px to
  1.19 px (slightly worse), about +1 ms per frame. On the real camera: "works better, not perfect, but
  usable".
- Settings at the top of the file: `EDGE_FALLBACK_ENABLED`, `EDGE_FALLBACK_BELOW`, `EDGE_MIN_GRADIENT`,
  `EDGE_BRIGHT`, `EDGE_MIN_POINTS`.
- **Limits:** if the reflection covers most of the visible pupil edge there are too few edge points and the
  old (wrong) ellipse is kept. During fallback frames the on-screen % is the share of the outline matching
  the edge-fitted ellipse, not the original measure.


---

## Camera names in the tracker's camera list (2026-11-28)

- **Problem:** the tracker's camera picker showed only numbers (0, 1). The glasses' camera can have a
  different number depending on the device, so it was easy to pick the wrong one.
- **Cause:** OpenCV cannot report camera names.
- **Solution:** the tracker now asks the operating system for the names. On Windows it uses the
  optional package `pygrabber` (listed in `requirements.txt`, installed only on Windows); on Linux and
  Raspberry Pi it reads `/sys/class/video4linux/`. The list shows `number: name`, for example
  `1: USB Camera`. If names are not available it falls back to plain numbers.
- **Note:** the names come from DirectShow numbering on Windows while the tracker opens the camera with
  MSMF. They matched on our laptop. If they ever disagree, change `CAMERA_BACKEND` at the top of
  `Orlosky3DEyeTracker.py` to `cv2.CAP_DSHOW`.
- **Not tested on a Raspberry Pi yet.**

---

---

## Conveyor-belt layout (2026-12-11, redesigned; 2026-12-12 x-only gaze, right side as a belt)

- **Problem:** the grid needs aiming at one of many boxes and the side strip needs a reliable left-right sweep. A
  person with very coarse gaze or very low dexterity may manage neither. The first belt version still needed the gaze
  y to stay inside a mid-height frame.
- **Solution:** the choices move and the target stays still, and only the gaze x matters (like the side layout). Two
  vertical belts follow the grid: categories on the left, the video (rest area) in the middle, on the right a belt of the
  video controls + Emergency + Stop belt, replaced by the words of the picked category (a second belt, Back first and
  Emergency last). Looking anywhere in the left or right column stops that belt and fills the dwell ring on the item at
  the fixed, highlighted selection spot. The ring belongs to one item (an item change restarts it), and after a selection
  the gaze must leave the column once. Rest/wake as in the side layout. Words with a required follow-up (`then`) show
  their options as the next step.
- **Decisions:** Emergency is an item of the right belts (video, words, then) instead of a fixed button; at rest the right
  belt is parked on Emergency. Rest is the default: both belts stand still until a glance at either side; they then run
  until **Stop belt**, which puts both belts back to rest like the side layout (the gaze must leave once before it can
  wake again). Speed is a multiplier (1x default, 0.25 steps,
  0.25x to 3x), time per item = `base_ms` / speed; the old stored `beltMs` is ignored.
- **How to open:** `?layout=belt`, the **B** key, or `python start.py --belt`. Settings are in `vocab.json` under `"belt"`
  (see `app/README.md`). Code: `app/static/belt.js` and `belt.css`, with small hooks in `app.js` (Echo exports, sleep on leaving).
- **Tested:** headless Chromium with simulated gaze (`POST /api/gaze`): rest, wake, x-only selection at the top and the
  bottom of the left and the right column, belt stops under the gaze, middle selects nothing, Stop belt = rest, words
  belt without fixed Back/Emergency, Emergency in rest/video/words belt, `then` step (stub data), speed labels, limits and
  migration of old stored values. **Not tested:** real tracker, real patient, the YouTube video (no internet here: the video
  items were only checked to run without errors), the `specifics` overlay. **Limits:** looking at the right column
  for the dwell time selects whatever item is at the spot (including in rest, e.g. while watching the video from the
  right side); a long category takes a full cycle (about 40 s at 1x); Thai labels fall back to English where empty.

## Vocabulary customization (caretaker page)

- **Why:** customization (and localization) was the most requested feature. A caretaker must be able to
  reorder, add, edit, hide and delete words, phrases and categories in English and Thai without editing JSON.
- **Decision: override file, not editing `vocab.json`.** Changes are stored in `app/user_vocab.json`
  (git-ignored) and merged over the defaults in `/api/vocab`. The defaults keep their structure, "Reset" is
  deleting one file, and an updated `vocab.json` still shows through. Deleting a built-in item hides it.
- **Safety:** the server (`app/customize.py`) accepts JSON only, whitelists fields, limits text to 60
  characters, checks ids against `[A-Za-z0-9_-]`, never uses user text in a path, writes atomically (temp file +
  rename) and ignores unusable parts of a damaged file, so the patient screen always works.
- **Audio:** saved clips exist only for built-in words. Custom or edited text is flagged `tts_only` and spoken by
  the browser voice (`en-US` / `th-TH`). `make_audio.py` could not be extended for this, since the clips are
  built from `vocab.json` and need internet (not run here). Thai browser voices vary by device.
- **Refresh:** `/api/vocab` has a `version` hash; the patient page polls `/api/vocab/version` every 4 s and
  updates in place (no reload, so the audio permission and the sentence survive).
- **Tested:** curl (valid and invalid input, corrupt/missing file, reset) and a headless Chromium run of
  `/customize` plus the main page. Not tested: real Thai speech output, gaze mode with a changed vocabulary,
  the side-to-side layout after a change (code path shared, `renderAll` is used).

### Customizing submenus (caretaker page)
- **What:** each word on `/customize` has an expandable **Submenu** section. The caretaker can see the word's
  options (`specifics` overlay or `then` step), edit the text (en/th) and the spoken phrase of each, add, delete
  (built-in: hide, can be shown again), reorder, edit or hide the General (`none`) option of a step, switch a
  submenu off, create one for a word that has none (kind: optional choice or required step) or restore the built-in one.
- **Storage:** `"sub"` inside the word entry of `user_vocab.json` (`off`, `type`, `order`, `opts`, `none`; built-in
  options only store what differs, so a changed `vocab.json` still shows through). Changing the kind drops the
  built-in options. Ops: `set_submenu`, `add_option`, `edit_option`, `delete_option`, `move_option`, `edit_none`.
- **Safety:** same rules as words (JSON only, field whitelist, ids, 60 characters, control characters stripped).
  Visible options are capped at 6 (specifics) / 12 (step), 30 stored per word; after every edit the merged
  vocabulary is run through `sanitize_specifics` and the request is refused if it would change anything.
- **Audio:** an edited or new option carries `tts_only: ["en","th"]` (languages whose text differs from the saved
  clip). `sanitize_specifics` keeps that field. `submenu.js` must read it in `refined()` (one condition, see the
  report of this change); until then the patient screen asks for `<word>__<option>.mp3` first and falls back to speech
  only when the clip is missing.
- **Limits:** the Left/Right follow-up of a step option (Arm -> Left/Right) is kept as built but not editable; an
  option's `side` is kept for built-in ones and not settable for new ones.
