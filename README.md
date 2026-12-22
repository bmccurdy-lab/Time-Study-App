# Time Study Field App

**Version 0.2.0 · 2026-12-18 · Phase 2 build (field-ready)**

A free, offline phone app for time studies. One observer times up to five workers with one tap per task change, captures photos / video / voice on the spot, and exports an Excel file that pastes straight into a time study template.

* iPhone and Android (and laptop browsers). No app store, no accounts, no server.
* All study data — including photos — stays on the phone until you export, share or back it up.
* This repository holds **app code only**. Never commit study data, backups, study packs, exports, photos, addresses, names or company templates. The site is public.

## Two versions, side by side

| Link | What it is |
|---|---|
| `https://YOURNAME.github.io/time-study-app/` | **v0.2.0** — current app |
| `https://YOURNAME.github.io/time-study-app/v1/` | **v0.1.0** — the tested Phase 1 build, kept unchanged as an archive |

They keep separate data on the phone. v0.2 offers a one-tap **Copy into v0.2** the first time it opens; v0.1's own copy is never changed.

## Files

| File / folder | What it does |
|---|---|
| `index.html` | The page the phone opens |
| `styles.css` | Look and layout (big buttons, color = value, dark mode, big-button mode) |
| `app.js` | Screens, buttons, media capture, reminders |
| `core.js` | Timing, NEXT prediction, cycles, crew / pause logic, export check, export builder |
| `xlsx-lite.js` | Builds the Excel file and the media zip on the phone |
| `sw.js` | Saves the app on the phone so it opens with no signal |
| `manifest.webmanifest` + `icons/` | Home-screen icon and name |
| `v1/` | The v0.1.0 archive (do not edit) |

## Releasing an update

1. Change the version in `sw.js` (`VERSION`), `core.js` (`APP_VERSION`) and the file headers.
2. Upload the changed files (same names) and commit.
3. Phones show **"Update ready"** at the bottom of the home screen next time they open with signal.
4. Roll back any file from its **History** in GitHub.

## What is new in v0.2.0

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

**Still to come:** lap timer (A2), equipment lanes (F2), saved routines (S4), auto-chain rules (S7), app PIN (P2), Task_Stats and dashboards (Phase 3).

## Data safety in plain words

* Every tap is saved on the phone at once. Photos and voice notes are saved in the app's own storage, not the camera roll.
* Phone storage is **not** a backup. Save a backup file and the media zip at the end of each day.
* Backup files hold the data, not the photos — the media zip holds the photos.
* Install to the home screen. On iPhone, a normal Safari tab can lose its data after 7 days without use.
