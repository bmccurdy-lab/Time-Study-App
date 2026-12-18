# Time Study Field App

**Version 0.1.0 · 2026-12-16 · Phase 0/1 build (Clock & Export MVP)**

A free, offline phone app for time studies. One observer times up to five workers, one tap per task change, and exports an Excel file that pastes straight into a time study template.

* Works on iPhone and Android (and laptop browsers), no app store, no accounts, no server.
* All study data stays on the phone until you export, share or back it up.
* This repository holds **app code only**.

> **Never commit** study data, backups, study packs, exported Excel files, addresses, photos, worker names or company templates to this repository. The site is public.

---

## Files

| File | What it does |
|---|---|
| `index.html` | The page the phone opens |
| `styles.css` | Look and layout (big buttons, color = value, dark mode) |
| `app.js` | Screens and buttons |
| `core.js` | Timing, NEXT prediction, cycles, export check / auto-tidy, export builder |
| `xlsx-lite.js` | Builds the Excel file on the phone (no internet needed) |
| `sw.js` | Saves the app on the phone so it opens with no signal |
| `manifest.webmanifest` + `icons/` | Home-screen icon and name |

Every file starts with a header showing its version and date.

---

## Phase 0 — put it online (about 15 minutes)

1. Sign in at github.com (a free account is fine).
2. Click **+** → **New repository**. Name it something generic, e.g. `time-study-app`. Choose **Public** (free Pages needs a public repository). Click **Create repository**.
3. On the new repository page, click **uploading an existing file**. Drag in **everything inside** the unzipped app folder (including the `icons` folder). Click **Commit changes**.
4. Go to **Settings** → **Pages**. Under *Build and deployment*, set **Source: Deploy from a branch**, **Branch: main**, folder **/(root)**. Click **Save**.
5. Wait 1–2 minutes and refresh. The page shows your link, like `https://YOURNAME.github.io/time-study-app/`.
6. **iPhone:** open the link in **Safari** → **Share** → **Add to Home Screen** → **Add**.
   **Android:** open the link in **Chrome** → menu **⋮** → **Install app** (or **Add to Home screen**).
7. Open the app from the new icon once while you have signal. After that it works in airplane mode.

**Phase 0 exit test:** the link installs on one iPhone and one Android phone, and opens in airplane mode.

---

## Releasing an update

1. Change the version number in **all** of these: `sw.js` (`VERSION`), `core.js` (`APP_VERSION`) and the header lines.
2. Upload the changed files to the repository (same names) and commit.
3. Next time a phone opens the app with signal, a **"Update ready"** button appears at the bottom of the home screen.
4. If a release has a bug, open the file's **History** in GitHub and restore the last good version.

The `sw.js` VERSION **must** change, or phones keep the old copy.

---

## What is in v0.1.0

| Plan ID | Feature |
|---|---|
| T1, T2 | Worker lanes (1–5) with live timers; a new task ends the last one at the same second |
| T3 | Task pad grouped by category, colored by default value |
| T5 | Undo (5 s), "started 15/30/60 s ago", edit any row later |
| T7 | Value override per row (tap the VA/NVAN/NVA badge) |
| T8 | Task description with recent phrases; keyboard dictation |
| A3 | ↩ Back to the previous task after an interruption |
| S1, S2 *(early, from Phase 2)* | NEXT button + 2 alternates, learned from this study's own taps, per role; falls back to task-list order |
| S3 *(early, from Phase 3)* | Cycle numbering (Cycle 1, 2 …), live cycle timer, typical cycle; Cycle # in export |
| S9 | Smart defaults: observer, crew roles, job type and area carry over |
| A5, S11 | Export check + auto-tidy: tiny rows, small gaps, overlaps, rows crossing lunch, no code, no value, very long tasks |
| J1, J5 | Job card (date, observer pick-list, address, WO #, Op, job type, area, crew); exclusions at capture; "Talk to IE" |
| M3 | Row notes (Notes column) and general notes (Notes_Log) |
| W1–W5, W7 | Open mode, task-list builder, paste a WBS, re-code, add a task in the field, study pack file |
| X1–X4 | Excel export with selectable / ordered / renamed columns, saved profiles, "match my template", copy-to-clipboard |
| S1 (safety), P4 | Autosave on every tap, "not exported" warnings, backup and restore (replace or merge) |
| P1, P5 | Crew briefing card; vibration (Android) + flash on every tap |
| Extra | Keep-screen-on button (☀) where the phone supports it |

**Export file** `TS_[Study]_[Observer]_YYYY-MM-DD.xlsx` (adds `_v2` if exported twice in one day) with sheets:
profile sheet (default **MTS_Paste**, columns A–M), **Jobs**, **Row_Extras**, **Notes_Log**, **Raw_Event_Log**, **Mobile_Text**, **Export_Info**.

**Not yet (later phases):** photos / video / voice, reminders, job outcome and issue chips, apply-to-crew, GPS, pause/lunch button, Task_Stats sheet, dashboards, template importer macro.

---

## Data safety in plain words

* Every tap is saved on the phone at once (browser database, plus a second copy for crash recovery).
* Phone storage is **not** a backup. Save a backup file at the end of each day (Backup & restore).
* Install the app to the home screen. On iPhone, a normal Safari tab can lose its data after 7 days without use.
