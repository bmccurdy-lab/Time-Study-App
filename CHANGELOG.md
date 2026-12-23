# Changelog — Time Study Field App

## 1.0.0 — 2026-12-22 (v1.0: team release)
- Undo more than once: each Undo takes back the newest tap (task, NEXT, ↩ Back, lap, equipment state, Talk to IE), including rows it chained or copied to the crew. Keeps the last 20 taps per job (setting). History is cleared by Pause all, Stop worker, End job and timeline edits, so Undo never fights an edit.
- Undo bar stays up 10 s (was 5 s), shows the worker and a countdown line, has ✕ to hide it; a small Undo button stays in the top bar. Time is a setting (5 s to "until I close it").
- ↩ Back now sets off auto-chain rules (e.g., back to 301 Dig → Excavator: Working). Not when Back only ends a Talk to IE. Setting: on by default.
- Edit timeline: Delete row asks how to fill the time it leaves (stretch row before / start row after earlier / split / leave a gap; default is a setting). Changing a row's start or end keeps the rows around it joined (no gaps or overlaps); adding a row inside a longer row splits that row around it. New Close gaps button per worker. Gap, overlap and paused markers between rows. Paused time is never filled. Every moved row is flagged edited and logged.
- Phone-safe icons: replaced symbols that some phones draw as a box with an X (Crew briefing, Backup & restore, Routine, Lap, Export, Study setup, Jobs, Details, Add worker, Edit timeline) with standard emoji.
- Settings screen grouped (Timing & undo, Edit timeline, Look & feel, Reminders & sound, Photos & storage) with new options: undo time and depth, started-earlier buttons, NEXT count (1–3), ↩ Back auto-chain, keep screen on automatically, vibration, text size, theme (follow phone / light / dark), pop-up message time, snooze minutes, reset to defaults. Opens from ⋯ More on the job screen too.
- No change to the Excel export columns or the study pack format. Upgrades v0.2 / v0.3 data in place (new settings only); on-phone backup taken first.
- Parked (not planned now): Task_Stats, on-phone dashboards, append-only importer macro.

## 0.3.0 — 2026-12-22 (v0.3: lap timer, equipment, routines, auto-chain)
- ⟳ Lap timer (A2): mark a task "⟳ Lap" in Study setup → Task list (or turn on "Lap on every task"). Each tap logs a new row of the same task; the card shows lap number, count, average, best and worst. Row_Extras gets Lap #; Jobs gets a Laps summary.
- Equipment lanes (F2): up to 3 per job (New job card or ⋯ More). State buttons on the card (Working, Idle / waiting, Travelling, Loading / unloading, Down / repair — editable per study). Idle asks "what are they waiting on?" like crew waits. New Equipment_Log sheet; equipment never goes to the main labor sheet. Jobs gets equipment hours and % working.
- Saved routines (S4): build from a timed worker in one tap or step by step. Pick one on the New job card (or ⋯ More → Routine). Workers show "step X of N"; the next step becomes the first NEXT button. Jobs gets Routine and Routine progress (with skipped steps).
- Auto-chain rules (S7): when a worker starts or finishes a task, start a task on other workers or equipment at the same moment. Suggested from your own jobs (3+ times, 70%+, within 20 s); only approved rules run; one level deep; Undo removes chained rows; rows marked "auto-chain"; Row_Extras names the rule.
- Study pack format 3 carries equipment types and states, routines and rules.
- Safety: an on-phone backup of the old data is saved automatically before an update. Deleting a study now also deletes its photos / voice notes; deleting a job waits for its media to be removed.
- Upgrades v0.2 data in place (schema 3; new fields only). Tapping an equipment state keeps the worker's task pad on screen.

## 0.2.0 — 2026-12-18 (Phase 2: field-ready)
- Photos, video and voice notes on the job screen, linked to the worker and task running at that moment (JOB##_Photo## names). Photo size setting.
- Reminders engine (study pack): job-start checklist, task-start / task-end photo prompts, "what are they waiting on?", "still on the same task?", 30-min on-phone auto-backup + battery check. Snooze / skip / turn off; answers saved on the row.
- Job wrap-up at job end: outcome, issue tags, conditions, after photo, voice takeaway.
- "Same for all crew" one tap after any task change (undo covers it too).
- Pause all / resume (lunch, observer break) — no fake rows, no gap warnings.
- GPS coordinates on the job card (no internet needed). Conditions chips on the new-job card.
- Pocket lock, big-button mode, Settings screen, storage info.
- Export: Media_Index sheet, separate _media.zip, new fields (outcome, issues, conditions, GPS, wait reason, media links, reminder responses); Jobs sheet adds wait hrs by reason, paused hrs, media counts.
- On-phone auto-backups (last 6) with one-tap restore; reminder to clear exported jobs after 30 days.
- Own storage and cache: v0.1 data is never changed; one-tap "copy into v0.2". The v0.1 build is kept, unchanged, in /v1/.

## 0.1.0 — 2026-12-16 (Phase 0/1: Clock & Export MVP)
- First release. Built from "Time Study App Master Plan 2026-12-16" (v4).
- Live multi-worker clock (1–5 lanes), task pad, NEXT prediction, Back, Undo, started-earlier, value override.
- Open mode, task-list builder, WBS paste, re-code, study pack file.
- Export check + auto-tidy; Excel export with selectable columns and saved profiles; copy-to-clipboard.
- Autosave on every tap, backup and restore, install guide, crew briefing card.
