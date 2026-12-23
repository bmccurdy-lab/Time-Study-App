# Time Study Field App

**Version 1.0.0 · 2026-12-22 · v1.0 team release (multi-step undo, gap-free timeline edits, more settings)**

A free, offline phone app for time studies. One observer times up to five workers with one tap per task change, captures photos / video / voice on the spot, and exports an Excel file that pastes straight into a time study template.

* iPhone and Android (and laptop browsers). No app store, no accounts, no server.
* All study data — including photos — stays on the phone until you export, share or back it up.
* This repository holds **app code only**. Never commit study data, backups, study packs, exports, photos, addresses, names or company templates. The site is public.

## Two versions, side by side

| Link | What it is |
|---|---|
| `https://YOURNAME.github.io/time-study-app/` | **v1.0.0** — current app, the version to share with the team (upgrades v0.2 / v0.3 data in place) |
| `https://YOURNAME.github.io/time-study-app/v1/` | **v0.1.0** — the tested Phase 1 build, kept unchanged as an archive. Note: the `/v1/` folder name means "first build", not v1.0 — do not share this link with the team. |

v0.1 keeps separate data on the phone. The current app offers a one-tap **Copy into this app** the first time it opens; v0.1's own copy is never changed.

## Files

| File / folder | What it does |
|---|---|
| `index.html` | The page the phone opens |
| `styles.css` | Look and layout (big buttons, color = value, dark mode, big-button mode) |
| `app.js` | Screens, buttons, media capture, reminders, equipment cards, routine and auto-chain screens, undo history, settings |
| `core.js` | Timing, NEXT prediction, cycles, crew / pause logic, laps, routines, auto-chain rules, equipment summary, gap-free edit helpers, export check, export builder |
| `xlsx-lite.js` | Builds the Excel file and the media zip on the phone |
| `sw.js` | Saves the app on the phone so it opens with no signal |
| `manifest.webmanifest` + `icons/` | Home-screen icon and name |
| `v1/` | The v0.1.0 archive (do not edit) |

## Releasing an update

1. Change the version in `sw.js` (`VERSION`), `core.js` (`APP_VERSION`) and the file headers.
2. Upload the changed files (same names) and commit.
3. Phones show **"Update ready"** at the bottom of the home screen next time they open with signal.
4. Roll back any file from its **History** in GitHub.

## What is new in v1.0.0 (team release)

| Change | What it does |
|---|---|
| Multi-step Undo | Undo takes back the newest tap; tap again to keep going back (last 20 taps per job by default). Chained and "same for all crew" rows are undone with the tap that made them. |
| Undo bar lasts longer | 10 s by default (5 s before); adjustable from 5 s to "until I close it". After it hides, a small **Undo** button stays in the top bar. |
| ↩ Back runs auto-chain | Going back to 301 Dig now puts the excavator on Working, like any other tap. Not when Back only ends a Talk to IE. Can be turned off. |
| No-gap timeline edits | Delete row asks how to fill the hole (row before / row after / split / leave a gap). Changing a row's times keeps the rows around it joined. Adding a row inside a longer row splits that row around it. **Close gaps** per worker. Gaps, overlaps and paused time are marked in the timeline. |
| Phone-safe icons | Symbols some Android phones showed as a box with an X (Crew briefing, Backup, Routine, Lap, Export, and others) were swapped for standard emoji. |
| Settings | Undo time and depth, "started earlier" buttons, NEXT count, ↩ Back auto-chain, keep screen on, vibration, delete-row default, keep-rows-joined default, text size, theme, message time, snooze time, reset to defaults. Settings also open from ⋯ More on the job screen. |

**Data:** same phone storage as v0.2 / v0.3 (upgraded in place, nothing removed). An on-phone backup of the older data is saved first. Excel export columns are unchanged.

**Parked for later (not planned now):** Task_Stats, on-phone dashboards and the append-only importer macro. Metrics and dashboards are better handled in the time study template the export pastes into.

## What was new in v0.3.0

| Plan ID | Feature |
|---|---|
| A2 | ⟳ Lap timer for repeated steps — each lap is its own row; count, average, best and worst on the card; Lap # in Row_Extras |
| F2 | 🚜 Equipment lanes (up to 3) — Working / Idle / Travelling / Loading / Down on the card; Equipment_Log sheet; kept out of crew labor hours |
| S4 | Saved routines — copy the steps from a timed job; "step 4 of 9" on each worker; next step on the NEXT button |
| S7 | Auto-chain rules — "GLW starts 301 Dig → Excavator: Working"; suggested from your data, approved by you, undone with Undo, marked auto-chain |
| — | On-phone backup taken automatically before an update; deleting a study now also deletes its photos and voice notes |

**Data:** v0.3 uses the same phone storage as v0.2 and upgrades it in place (new fields only, nothing removed). An on-phone backup of the v0.2 data is saved first (Backup & restore → On-phone auto-backups). To roll back, restore the v0.2.0 files from GitHub History.

## What was new in v0.2.0

| Plan ID | Feature |
|---|---|
| M1, M2 | 📷 Photo, 🎤 Voice, 🎥 Video — linked to row + worker, named JOB##_Photo## |
| M4, §9 | Reminder rules per study: job-start checklist, task start/end photo, wait reason, no-tap check, 30-min auto-backup |
| J3, J4, F1 | Wrap-up: job outcome, issue tags, conditions chips |
| T6 | 👥 Same for all crew |
| T9 | ⏸ Pause all / resume |
| J1 (GPS) | 📍 GPS coordinates (no internet needed) |
| P3 | 🔒 Pocket lock |
| T10 | Big-button mode |
| P2 (part) | Reminder to clear exported jobs after 30 days |
| S1 (backups) | On-phone auto-backups (last 6) + restore |
| X2 | Media_Index sheet + `_media.zip` |

App PIN (P2) intentionally left out (see the Phase 2 guide). Phase 3 items are parked (see v1.0.0 above).

## Data safety in plain words

* Every tap is saved on the phone at once. Photos and voice notes are saved in the app's own storage, not the camera roll.
* Phone storage is **not** a backup. Save a backup file and the media zip at the end of each day.
* Backup files hold the data, not the photos — the media zip holds the photos.
* Install to the home screen. On iPhone, a normal Safari tab can lose its data after 7 days without use.
