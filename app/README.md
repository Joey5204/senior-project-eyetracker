# Eye Communicator (web app)

Flask server + browser UI. The patient looks at large boxes; looking at a box long enough selects it,
and the word is spoken from a saved audio clip. Communication runs locally, so no internet is needed
once the audio clips exist. Only the video panel needs internet.

```
tracker (Orlosky) --> gaze_vector.txt --> server.py --SSE--> browser UI --> speaker
                  \-- or POST /api/gaze --/        \-- calibration: raw gaze angles -> screen position
```

## Run (Phase 1, laptop)

From the repo root, with the venv active:

```
pip install -r requirements.txt
python app/server.py
```

Open http://localhost:5000, click once (this lets the browser play audio), then use the mouse:
hover over a box until its ring fills (3 s for a category, 5 s for a word), or click it.

## The screen

```
[ sentence so far ............ ][ Speak ][ Clear ][ Emergency ]
[ Categories ]  [  video (YouTube)  ]  [ Words ]
[ 4 + More   ]  [ title            ]  [ 4 + More ]
[            ]  [ <<   play/pause  >> ] [         ]
```

- **Left:** the categories, 4 at a time. **More** shows the next 4 (and wraps around), so the boxes stay
  big. The chosen one is outlined. **Right:** its words, 4 at a time, with its own **More**. The category stays open after a word, so several words from
  the same category can be said in a row.
- **Top:** the sentence being built, **Speak** (says the whole sentence), **Clear**, and **Emergency**.
  Emergency shows a red full-screen alert, pauses the video and says "Emergency. Please come
  here." again every 9 seconds until it is cancelled (look at *Cancel* for 3 s, or press **Esc**).
- **Middle:** a 16:9 YouTube video with your own big buttons: previous video, play/pause, next video,
  and a second row with **Quieter**, **Mute** (it also shows the volume as a percentage and a bar) and **Louder**.
  Choose the videos with **V** (see Video panel). Speaking lowers the video volume until it has finished.

### How selecting works (dwell rules)

Each box has its **own** look timer. Looking away *pauses* it (a dim ring shows the progress is kept);
it is forgotten only after the box has not been looked at for **15 seconds**. Selecting anything
clears the progress of all the other boxes, and the pointer must leave the box before it can fire
again. Times are in `vocab.json` under `"dwell"` (milliseconds):

| Box | Time | Why |
|-----|------|-----|
| word | 5000 | a wrong word is costly |
| category | 3000 | |
| nav (More) | 1500 | a mistake costs nothing, just look again |
| speak / clear / help | 3000 | accidental use is annoying |
| video buttons, mute | 1500 | easy to undo |
| volume (Quieter / Louder) | 1500, then every 600 | **hold**: keep looking and it keeps stepping 10% (`volume_repeat_ms`) |
| `specific` | 2500 | an option of a submenu panel (see Submenus) |
| `submenu_ms` | 7000 | how long the specifics overlay stays after a word (0 = all submenus off) |
| `memory_ms` | 15000 | how long unfinished progress is kept |
| `words_per_page` | 4 | |
| `categories_per_page` | 4 | categories shown at once on the left, plus a **More** box. Use 0 to show them all |
| `side.columns` | 7 | zones in the side-to-side strip (4 to 8). The calibration may lower it for one person |
| `side.wake` | true | the strip sleeps until "Look here to choose" is looked at; the video pauses while it is awake |
| `side.sleep_s` | 25 | seconds without a selection or a change of zone before it sleeps again |
| `side.hysteresis` | 0.15 | how far into the next zone the gaze must go before the zone changes (fraction of a zone) |
| `side.settle_ms` | 300 | a newly entered zone counts only after this long |
| `side.memory_ms` | 4000 | forgetting time for partial progress in the side layout |

For quick tests, `?dwell=800` sets every box to 800 ms and `?memory=3000` sets the memory time, `?repeat=300` the volume repeat speed.

### Volume

The level is the app's own (0 to 100 in steps of 10), **50% the first time** (a video can be very loud; the person or a
caregiver goes up or down from there), remembered in the browser after that, and applied to the
video player. At 0% the player is muted. Louder also un-mutes. If the playback speed ever changes
(a YouTube shortcut), the app sets it back to normal. While the app is speaking, the video is lowered to at most 15%
and then returns to the chosen level.

### Video panel

Uses YouTube's embedded player, so it works from `http://localhost:5000` but needs internet.
Without internet the panel says so and everything else keeps working.

**Choosing the videos (no file editing):** a caregiver presses **V** (or clicks *Videos (V)* at the
bottom), pastes a YouTube **playlist** link and presses Save. The video panel switches to that
playlist right away (the page does not reload). Adding or removing videos is then done on YouTube itself. Notes:
- The playlist must be **Unlisted or Public** (private ones cannot be embedded). YouTube Mixes
  (ids starting `RD`), Watch later and Liked videos do not work; the app says so.
- A single video link works too, and *Use the built-in video* goes back to the default.
- The choice is saved by the server in `app/settings.json` (created automatically, safe to delete,
  not for git), so it is the same on every screen that opens the app.
- **Previous / Next** go through the playlist (it loops). With a single video they restart it.
- The video's owner must allow embedding; a video that cannot play is skipped, and the panel shows
  YouTube's error number. If the panel only says "YouTube is not answering", the playlist link is
  usually wrong or private; press **V** and try another.
- Looking cannot click inside the video, which is why the controls are separate boxes. Ads that
  YouTube inserts cannot be skipped by gaze; a caregiver can click them with the mouse. After
  clicking inside the video, keyboard shortcuts (G, C, ...) stop working until you click the page.

## Test with the real tracker

Use two terminals, both at the repo root with the venv active (`.venv\Scripts\Activate.ps1`).

**Terminal 1: the tracker**

```
python third_party\EyeTracker\3DTracker\Orlosky3DEyeTracker.py
```

Pick the camera and click **Start Camera**. Look around for about 20 seconds so the eye model settles,
check that the yellow ellipse sits on the pupil, then press **F** in the tracker window to freeze the
eye model ("Eye sphere adjustment: affixed"). Do this before calibrating (see below).

The tracker writes `gaze_vector.txt` into the folder you launched it from. Launched from the repo root,
the file is `gaze_vector.txt` in the repo root.

**Terminal 2: the web server**

```
python app\server.py --gaze-file gaze_vector.txt
```

The path after `--gaze-file` must be the file the tracker is writing. If you launch the tracker from
another folder, use that folder's `gaze_vector.txt` instead.

Open http://localhost:5000, click once, and press **G** to switch to gaze mode.

| Badge (bottom left) | Meaning |
|---------------------|---------|
| Gaze: live | The tracker is writing new data and the dot follows your eye |
| Gaze: no signal | No new data: wrong file path, tracker closed, or pupil not detected |
| Calibrated (~x% error) / Not calibrated | Whether a calibration is loaded, and its estimated accuracy |

Before calibration the dot uses a fixed guess (`--gain`, `--flip-x`, `--flip-y`), so it will be off,
especially near the edges. Calibrate to fix that.

## Calibrate (so the edges work)

Calibration teaches the app how *your* eye angles map to *your* screen.

1. Make the browser fullscreen (**F**) on the screen you will use, sit as you will during use, and
   keep your head still.
2. Make sure the tracker is steady: yellow ellipse on the pupil, and the eye model frozen with **F** in
   the tracker window. If the model keeps adjusting itself, the calibration goes stale.
3. In the browser press **C** (or click *Calibrate*). It switches to gaze mode if needed.
4. Nothing is timed. For each of the 9 dots: look at the dot, take your time, then press **Space**
   (or click *Capture*). The app measures for about 1.3 seconds, then shows how steady your gaze was
   (green: under 1 degree, yellow: up to 2.5, red: more). Press **Space** to *Accept* if you were
   really looking at the dot, or **R** to *Redo* it. If the tracker lost your eye (too few samples),
   only Redo is offered. You never have to go in order or finish all 9 first: all 9 numbered circles
   are always on screen, and you can **click a circle or press 1-9** to jump to that dot (a captured one
   is replaced when you accept a new capture), press **B** to go one dot back, or **C** to **restart**
   from dot 1. After you accept a dot, the app moves on to the next dot that is still missing.
5. The **border around the whole page** tells you how things are going: while aiming it shows how
   steady your gaze is right now (green: a good moment to press Capture, yellow: so-so, red: shaky,
   grey: no signal); after a capture it shows how steady that capture was; on the result screen it shows
   the overall quality. While you do this, a panel at the bottom shows the live gaze vector (x, y, z), the yaw and pitch in
   degrees, samples per second and steadiness, plus a plot of the raw angles: numbered blue points are
   the dots you accepted, the ring is where your eye is now. Dots that are far apart on screen should
   be far apart in the plot; if they bunch together, the tracker is not following your eye well.
6. After the 9th dot the result screen shows the estimated error and the 9 circles coloured by how well
   each dot fits (green good, yellow so-so, red poor). Click a circle, or press its number **1-9**, to
   redo just that dot. The blue cursor shows where the app thinks you are looking. **Enter** finishes,
   **C** redoes everything, **Esc** cancels at any time. (The same keys work during the 9 dots.) A red circle is not always the culprit: one bad
   dot also drags the fit of its neighbours, so redo the one that looked shaky or that you doubt first.

| Estimated error | Meaning |
|-----------------|---------|
| 5% or less | Good |
| 5% to 10% | Usable with large tiles; consider redoing |
| Over 10% | Poor: redo, check head position, camera and eye-model freeze |

The estimate is a leave-one-out error: each dot is left out in turn, the mapping is fitted to the other
eight, and the miss for the left-out dot is measured. It is a more honest number than the error on the
dots themselves, and a little pessimistic for the corner dots.

The mapping is saved to `app/calibration.json` and reloaded when the server restarts. **Recalibrate
whenever the glasses slip, the camera moves, or a different person uses it.** Do not commit
`calibration.json` (add it to `.gitignore`); it belongs to one person and one setup.

To report accuracy in degrees (useful for the project report), tell the server your screen width and
viewing distance:

```
python app\server.py --gaze-file gaze_vector.txt --screen-width-cm 34 --distance-cm 60
```

### How it works

- The tracker's gaze vector is turned into two angles (yaw, pitch) and sent to the page as `raw`.
- At each dot the page keeps the median of the raw angles (after 0.8 s for the eye to settle), so a
  blink or a stray sample cannot spoil a point.
- The server fits two models by least squares: *affine* (flat mapping) and *quadratic* (allows some
  curve). It keeps the one with the smaller leave-one-out error, and applies it to every later sample.
  The fit also corrects flipped axes, so `--flip-x`/`--flip-y` are not needed after calibration.
- Positions are clamped to the screen, and a calibration made while the tracker was frozen or lost
  (the raw values do not change between dots) is rejected.

## Troubleshooting

- **"Gaze: no signal" while the tracker runs:** the server is probably watching a different
  `gaze_vector.txt`. Run `Get-Content gaze_vector.txt` twice a few seconds apart; the numbers should
  change. If they do not, check the path given to `--gaze-file`.
- **"area was 0" in the tracker terminal:** the pupil was not found on that frame (blink, partly hidden
  pupil). A few are normal. A constant stream means detection is failing, so check the yellow ellipse.
- **`MSMF ... can't be used to capture by index` warnings:** harmless. The tracker is probing camera
  numbers that do not exist.
- **Calibration says "only N samples":** the tracker produced almost no new data while capturing.
  Check that it is running and detecting the pupil, then press **R** to redo the dot.
- **Calibration says the gaze values barely changed:** the tracker was not following your eye
  (frozen or detecting something else).
- **Error stays high after a few tries:** check that the eye model is frozen, the glasses are not
  moving, and the yellow ellipse is stable on every dot. Use the live panel: shaky readings
  (steadiness over about 2.5 degrees) mean detection is unstable; raise `CAL_COLLECT_MS` at the top of
  the calibration section in `static/app.js` for a longer measurement.
- Do not run `simulate_gaze.py` and `--gaze-file` together; they overwrite each other.

## Side-to-side layout (only left-right eye movement)

For people who can move their eyes left and right but not reliably up and down. Press **S** (or start with
`python start.py --side`). The grid is replaced by one **strip of wide zones** along the bottom, and only the
left-right gaze position decides which zone is looked at. Pitch is ignored, so it does not matter where up and
down the gaze is.

### Watching or choosing

With only one axis, watching the video and looking at a button are the same thing, so the strip **sleeps**
until the person asks for it:

- **Asleep (the default).** Only two zones react: **"Look here to choose"** at the far left, and **Emergency** at
  the far right. Looking at the video, wherever it is, selects nothing.
- **Awake.** Looking at "Look here to choose" for 1.5 s wakes the strip. **The video is paused while the strip is
  awake**, and carries on by itself when the strip goes back to sleep.
- **Back to sleep** after `side.sleep_s` (25 s) with no selection and no change of zone, or at once with
  **Tools > Rest**. If the person pressed Play or Next on the Video level while awake, the video is left as they
  set it.
- Set `"wake": false` in `vocab.json` (or use `?wake=0`) to keep the strip always awake, for example for testing.

### The strip

It shows one level at a time. **Emergency is always the last zone, on every level.**

| Level | Zones |
|-------|-------|
| Asleep | Look here to choose, (empty), Emergency |
| Home | categories, **More** (next group), **Tools**, **Emergency** |
| Words | the category's words, **More**, **Back**, **Emergency** |
| Tools | Speak, Clear, Video, Rest, **Back**, **Emergency** |
| Video | previous, play/pause, next, quieter, louder, **Back**, **Emergency** |

Looking at a zone for its dwell time selects it, exactly as in the grid. Differences:

- **Zones are only left on purpose.** A zone is not left until the gaze is clearly inside the next one
  (`side.hysteresis`, 0.15 = 15% of a zone), so a gaze resting on a border does not flip back and forth.
- **Zones the eye merely passes do not count.** A newly entered zone starts counting only after `side.settle_ms`
  (300 ms), and look time is forgotten after `side.memory_ms` (4 s instead of 15 s), because every look from left
  to right sweeps across the zones in between.
- **Emergency.** While the alert shows, **Cancel is the whole left half of the screen**. Emergency is at the far
  right, so the glance that raised the alert cannot cancel it by itself. Escape and a click also cancel.
- The sentence is spoken word by word as before.

### Calibrating it

Press **C** while in this layout. It needs only three readings: look **as far left as is comfortable**, then
**straight ahead**, then **as far right as is comfortable** (Space captures, Space accepts, as in the grid
calibration). The two extremes are mapped to the left and right ends of the screen, so a small eye movement
still covers the whole strip. It is saved separately in `calibration_side.json`, so the 9-dot grid calibration is
not lost.

The result screen reports how far the eyes can move and how steady the gaze is, and chooses the **number of
zones**: a zone must be at least four times the gaze wobble wide. Wide eye movement gives the designed
`side.columns` (7). A narrow range gives fewer zones, down to 4, which means more pages of **More**. The chosen
number is remembered in the browser. `?cols=5` overrides it for a test.

If the three readings are out of order (the centre is not between left and right), the fit is rejected with a
message instead of producing a nonsense mapping.

## Submenus (choices that follow a word)

Two kinds, both big, high-contrast panels that are aimed with **left and right gaze only** (x axis). The **middle of
the screen is a dead zone**: looking there never selects anything.

**1. Overlay, optional (`specifics`).** Picking the word works as before (added to the sentence, spoken). Then a
panel appears for `dwell.submenu_ms` (7 s):

- **Ears** shows a big **Left** on the left side and a big **Right** on the right side. **Ignore it (or look at the
  middle) and the plain word stands: "Ears" means both ears.** Looking at an option for 2.5 s replaces the word by
  the phrase ("Left ear"), speaks it and closes. While an option is being looked at the panel stays open.
- With more options (Water: Cold / Warm / Hot / With a straw) the first half sits in columns on the left, the
  second half on the right, the dead centre in between. An option may carry `"side": "left"` or `"right"` to pick
  its side (Turn me: to the left / to the right). At most 8 options fit (4 per side; the side layout has fewer).
- **Back** (far left, always there) undoes the word: it is taken out of the sentence again (nothing is spoken,
  a clip already played cannot be taken back) and the panel closes, so another word can be picked. Picking another
  word, Clear, Esc, or going to sleep just closes the panel and the plain word stays.

**2. Required step (`then`).** For words that need a detail, like **Pain** ("where?") and **Itch**. Picking the word
does **not** add it yet: the panel shows the body parts and **General**. It stays until something is chosen, there
is no timeout:

- a body part gives "Pain in my head"; **General** (the `none` option) gives plain "Pain";
- **Back** (far left), **Clear** or **Esc** cancel: nothing is added. **Emergency** stays reachable (the red
  column at the far right, and the bar's own button); after the alert is cancelled the step is still there;
- a part may chain into a Left/Right overlay (Arm -> "Pain in my arm", then Left -> "Pain in my left arm"; ignoring
  keeps "Pain in my arm"). **Back** in that Left/Right overlay goes one level back: "Pain in my arm" is taken out
  and the body-part list is shown again; Back there cancels.

**Placement.**

- **Grid and conveyor belt:** one panel over the stage, below the sentence bar. Columns are chosen by x alone (the
  height does not matter): `[Back] [left options] [dead centre] [right options] [Emergency]`. The
  bar's Emergency and Clear buttons keep working by position.
- **Side-to-side:** the panel sits exactly over strip zones 0 .. n-2, so it goes through the strip's own
  `sideTarget()` and the zone hysteresis and `settle_ms` apply. Zone 0 is Back, the centre
  zone (or the boundary between the two centre zones) is dead, the last zone stays the real Emergency zone. A step
  that does not fit pages with **More** (with 7 zones: General, Head, Neck, More, ...).

Settings in `vocab.json` under `"dwell"`: `submenu_ms` (how long an overlay stays, 7000; `0` turns all submenus
off, a word with `then` is then just the plain word) and `specific` (look time for an option, 2500). URL:
`?submenu=3000` (ms; `0` = off), `?dwell=` also sets `specific`.

Data (optional per word; `/api/vocab` drops malformed entries and says so in the server console):

```
{"id": "ears", "label": {...}, "specifics": [                                     # overlay, at most 6
  {"id": "left",  "en": "Left",  "th": "", "side": "left",  "phrase": {"en": "Left ear",  "th": ""}},
  {"id": "right", "en": "Right", "th": "", "side": "right", "phrase": {"en": "Right ear", "th": ""}}]}

{"id": "pain", "label": {...}, "then": {                                          # required step, at most 12 options
  "options": [
    {"id": "head", "en": "Head", "th": "", "phrase": {"en": "Pain in my head", "th": ""}},
    {"id": "arm",  "en": "Arm",  "th": "", "phrase": {"en": "Pain in my arm", "th": ""},
     "specifics": [{"id": "left", "en": "Left", "th": "", "phrase": {"en": "Pain in my left arm", "th": ""}}, ...]}],
  "none": {"id": "general", "en": "General", "th": ""}}}                           # no phrase = the plain word
```

`en`/`th` is the text on the option. Ids are letters, digits and `_`. The refined phrase is `phrase[lang]`; without one
an overlay option gives "<option> <word in lower case>" ("Cold water") and a `then` option gives "<word> <option>".
Thai stays `""` like everywhere else (the English text is shown). A word with both `then` and `specifics` uses
only `then`. User-added words (caretaker page) simply have none of these; renaming a default word keeps its data
(the phrases are data and do not follow the new label).

Audio: the refined phrase uses the clip `static/audio/<lang>/<word id>__<option id>.mp3` (`water__cold.mp3`,
`pain__head.mp3`; a chained one `pain__arm__left.mp3`). `tools/make_audio.py` makes these, also for `then`. No clips
are shipped: until they are generated the existing fallback plays, the browser's built-in speech says the phrase.
Code: `static/submenu.js` and `static/submenu.css`. `app.js` calls it from a few places: `pickWord`,
`pointerTarget` (grid, belt), `sideTarget`, `callHelp`. Other layouts only need `EchoSubmenu.offer(word)`
(returns `true` when a required step took over, so the word must not be added) and `EchoSubmenu.close()`.

## Conveyor-belt layout (very low dexterity or very coarse gaze)

Two **vertical belts** that follow the grid: items drop from the top to the bottom and the person only looks **left or
right**. There is **no vertical aiming**, exactly like the side-to-side layout: only the gaze **x** matters.
Open it with **B** (or the *Conveyor belt* button), `http://localhost:5000/?layout=belt`, or `python start.py --belt`.
**B** again goes back to the grid. It uses the same three-reading, left-right calibration as the side-to-side layout (**C**: far left, centre, far right; saved in `calibration_side.json`, so calibrating one layout calibrates the other); only x is used.

- **Left = categories.** A belt of all categories, then **Speak**, **Clear**, **Slower**, **Faster**. Both belts always move at the same speed (also at rest, dimmed).
- **Middle = rest.** The video. Looking at the middle never selects anything.
- **Right = the video belt** by default: Play/Pause, Next, Previous, Quieter, Louder, Mute (shows the volume),
  **Emergency** and **Stop belt**. When a category is picked on the left, the right belt is **replaced by that
  category's words**: *Back* (first item), the words, **Emergency** (last item). There is no fixed Back tile and no
  fixed Emergency button any more. Picking another category on the left swaps the words; *Back* returns to the video belt.
- **Selecting (x only).** Each belt has a **fixed selection spot** at mid-height (the highlighted frame; the person
  does not look at it). While the gaze is anywhere in the **left column** the left belt **stops** (it slides onto the nearest
  item) and the dwell ring fills on the item at its spot; when the ring is full it is selected. The same for the **right
  column** and the right belt. Rules: the ring counts only when the belt stands still on an item and `settle_ms` has
  passed since the gaze entered the column; the ring belongs to **one item** (if the item at the spot changes, the look
  time starts again); after a selection the gaze must **leave that column once** before the next selection (plus the
  short post-selection lock of the app); after the Emergency alert is cancelled the same applies. The belt carries on
  `resume_ms` after the gaze left. Column edges use `hysteresis`.
- **Stop belt = rest.** The last item of the video belt puts the layout to rest, like rest in the side-to-side layout:
  **both belts stand still** (dimmed) and the video carries on. They stay put until the person glances at either side
  (`wake_ms`); after Stop belt the gaze must first leave the belt once. Once started, the belts keep moving (stopping
  under the gaze while it is on them) until Stop belt is selected again; they never go to rest by themselves unless
  `rest_ms` is set.
- **Emergency**: an item of the default right belt (at rest this belt is parked on Emergency, so a long look to the right still raises the alert), of the
  words belt and of the follow-up step belt. The alert is as before (3 s dwell, spoken every 9 s); **Cancel is the left
  half of the screen**, or Esc.
- **Rest and wake.** The default state is rest: both belts stand still (dimmed) and the video plays. Looking at the
  left side for `wake_ms` wakes the layout (the video pauses while choosing). Looking at the middle for `rest_ms` puts it
  back to rest (the video carries on if it was playing; the right side shows the video belt, running). The right video belt
  also works in rest (like the old fixed video controls and Emergency). `?wake=0` = always awake; `?rest=3` = seconds, for testing.
- **Follow-up steps (`then`).** A word with `then: {options: [...], none: {...}}` is not spoken at once: the right belt
  shows its options, the `none` option ("General"), Back and Emergency. The chosen option is spoken as its `phrase`
  (or "word option"). Other words use the normal path (`EchoSubmenu.offer`, the optional specifics overlay), whose
  panel keeps priority over the belt in `pointerTarget` (`EchoSubmenu.target()` is asked first).
- **Speed** is a multiplier: **1x** is the default, steps of **0.25** (0.25x ... 3x). **Slower** / **Faster** items or the
  **-** / **+** keys; the corner shows `Belt speed: 1x`, `1.25x`, ... Time per item = `base_ms` / speed (1x = 2500 ms).
  Remembered in the browser (`beltSpeed`; an old `beltMs` value or any invalid value is ignored and gives 1x). `?speed=1.5`
  sets it for one session; the old `?ms=2000` still works (converted to the nearest step, 1250 ms = 2x).

Settings (`vocab.json`, section `"belt"`):

| Setting | Default | Meaning |
|---------|---------|---------|
| `base_ms` | 2500 | time for a belt to move one item at 1x (old name `ms_per_item` still read) |
| `speed`, `speed_step`, `min_speed`, `max_speed` | 1, 0.25, 0.25, 3 | start speed, step and limits of the multiplier |
| `visible` | 5 | items visible in a belt column |
| `pick_ms` | 2000 | look time that selects an item (`?dwell=` overrides it); Emergency keeps its 3 s (`dwell.help`), video items `dwell.video` |
| `zone` | 0.5 | height of the fixed selection spot in the column (0 top, 1 bottom) |
| `settle_ms`, `hysteresis` | 300, 0.15 | as in `side` (settle time after the gaze enters a column; extra margin before a column is left) |
| `resume_ms` | 500 | a belt stays stopped this long after the gaze left its column or a dwell was filling |
| `wake_ms` | 800 | look at the left side this long to wake from rest |
| `rest_ms` | 0 | look at the middle this long to go back to rest (0 = never: only Stop belt rests) |
| `wake` | true | `false`: always awake (also `side.wake` / `?wake=0`) |
| `labels` | | optional `{slower, faster, speed, wake, general, play, next, prev, mute, stopbelt}` texts per language |

(`margin`, `min_ms`, `max_ms` of the older version are gone: there is no vertical band and speed is a multiplier.)

## Keys

| Key | Action |
|-----|--------|
| G | switch mouse / gaze input |
| C | calibrate (9 dots in the grid layout, 3 readings in the side-to-side layout) |
| S | switch between the grid and the side-to-side layout |
| B | switch between the grid and the conveyor-belt layout (**-** / **+** change its speed) |
| V | choose the videos (caregiver) |
| Space / R | during calibration: capture or accept / redo the dot |
| 1-9 | on the result screen: redo that dot |
| Esc | cancel calibration |
| L | switch language (shown only once Thai labels exist) |
| F | fullscreen |

URL options: `?mode=gaze`, `?layout=side`, `?cols=5` (zones in the side layout), `?wake=0` (strip always awake), `?sleep=10` (seconds), `?dwell=1500` (ms, all boxes), `?memory=3000` (ms), `?submenu=3000` (ms the specifics overlay stays, 0 = off), `?lang=th`, `?nostart=1`.

## Files

| Path | Purpose |
|------|---------|
| `server.py` | Flask server: `/api/gaze` (POST from tracker), `/api/stream` (SSE to browser), `/api/calibration` (GET/POST/DELETE; `"axis": "x"` / `?axis=x` for the side-to-side one), `/api/vocab`, `/api/video-source` |
| `customize.py` | Caretaker customisation: merge, validation, `/api/customize` |
| `static/customize.html`, `.js`, `.css` | The caretaker page (`/customize`) |
| `user_vocab.json` | The caretaker's changes (created by the app, do not commit) |
| `vocab.json` | Categories, words, UI text, dwell times. Edit this to change the vocabulary |
| `settings.json` | Chosen video playlist (created by the app, do not commit) |
| `static/` | `index.html`, `style.css`, `app.js`, `submenu.js` + `submenu.css` (optional word specifics, Back / Emergency columns) (no external libraries, works offline) |
| `static/audio/<lang>/<id>.mp3` | One clip per word |
| `calibration.json` | Saved grid calibration (created by the app, do not commit) |
| `calibration_side.json` | Saved side-to-side calibration (created by the app, do not commit) |
| `tools/make_audio.py` | Generates the clips (needs internet once) |
| `tools/simulate_gaze.py` | Fake tracker for testing |

### Sending data from your own tracker code

`POST /api/gaze` accepts either a screen position or raw gaze angles in radians:

```
{"x": 0.4, "y": 0.7}            # already a screen position (0..1)
{"raw": [yaw, pitch]}           # mapped to the screen if a calibration exists
```

Posting `raw` straight from the tracker (instead of going through `gaze_vector.txt`) is the planned
Phase 2 design.

## Customizing the vocabulary (caretaker page)

A caretaker (mouse and keyboard, not eyes) can change the vocabulary at **http://localhost:5000/customize**
(also reachable from another device if the server runs with `--host 0.0.0.0`; the page has no password,
so only do that on a trusted network). On that page you can:

- move categories and words up or down (the order the patient sees),
- add a word or a whole phrase (for example "Please turn on the fan") in English and Thai,
- edit the text of any word or category, hide or show it, or delete it,
- add a category, switch the lists between English and Thai, see a preview, and **Reset to defaults** (asks first).

Deleting a built-in word or category only hides it (use **Show** to bring it back). Deleting something you
added removes it for good. Thai may be left empty: the English text is then shown and spoken, as everywhere else in the app.

**Where it is stored.** `vocab.json` is never changed. Your changes go into `app/user_vocab.json` (git-ignored,
written atomically) and are merged over the defaults every time `/api/vocab` is served, so a later update of
`vocab.json` still shows through and **Reset** simply deletes the override file. If the file is missing, damaged
or edited by hand into something invalid, the app ignores the bad parts and keeps working (the page shows a notice).
Use `--user-vocab-file PATH` to keep it somewhere else.

**The patient screen updates itself.** `/api/vocab` carries a `version`; the page checks `/api/vocab/version`
every 4 seconds and swaps in the new vocabulary without reloading (the sentence, layout and audio permission stay).

**Audio.** The saved clips (`static/audio/<lang>/<id>.mp3`) belong to the built-in words. A word or phrase you
add, or whose text you edit, has no matching clip, so the server marks it `"tts_only"` and the page speaks it
with the browser voice (`speechSynthesis`, language `en-US` or `th-TH`) and does not request a clip at all.
This needs a browser voice for the language (Thai voices are not installed everywhere; test with the **Hear**
button on the page). Running `tools/make_audio.py` does not cover custom text, because it reads only `vocab.json`.

Limits: 60 characters per text, 40 categories, 200 words per category.

| Endpoint | |
|----------|-|
| `GET /api/vocab` | merged vocabulary (hidden items left out) with `version` |
| `GET /api/vocab/version` | `{"version": "..."}` |
| `GET /api/customize` | everything including hidden items, flags, limits, `status` (`ok`, `missing`, `corrupt`) |
| `POST /api/customize` | JSON only, one change per call: `{"op": "move_category", "id", "direction": "up"\|"down"}`, `move_word` (+`category`), `add_category` (`label`), `edit_category` (`id`, `label` and/or `hidden`), `delete_category`, `add_word` (`category`, `label`), `edit_word`, `delete_word`. `label` is `{"en": "...", "th": "..."}` |
| `DELETE /api/customize` | reset to the defaults |

Errors are `{"error": "..."}` with 400 (invalid), 413 (too big), 415 (not JSON).

## Audio

If a clip is missing, the page falls back to the browser's built-in voice, so the demo works before
you generate anything. For the real device, generate and commit the clips:

```
pip install gTTS
python app/tools/make_audio.py
```

The Help phrase is saved as `ui_help.mp3` by the same script.

You can replace any clip with a recording of a family member's voice (same file name).

## Adding Thai

Fill in the `"th": ""` fields in `vocab.json` (words, categories and `ui`), run `make_audio.py`
again, and a language button appears. Have a native speaker check the translations. The calibration
screen text is English only, since it is used by the person setting the device up.

## Raspberry Pi notes (Phase 2)

- Run `python app/server.py` at boot (a systemd service) and open the page in Chromium kiosk mode:
  `chromium-browser --kiosk --autoplay-policy=no-user-gesture-required http://localhost:5000/?mode=gaze&nostart=1`
  The autoplay flag matters: the patient cannot click, and otherwise the browser blocks audio.
- To show the page on a TV's own browser instead, run `python app/server.py --host 0.0.0.0` and open
  `http://<pi address>:5000` on the TV. Only do this on a trusted network.
- Calibration is started by a caregiver with the keyboard (**C**), or by opening the page on another
  device with a keyboard. A tile that starts calibration by gaze is not built yet.

## Next steps

1. Send real tracker output straight to `/api/gaze` instead of going through `gaze_vector.txt`.
2. Benchmark the tracker on a Raspberry Pi.
3. Drift handling: a quick one-dot recheck instead of redoing all 9 dots when the glasses slip.
