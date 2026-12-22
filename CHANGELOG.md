# Changelog — Time Study Field App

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
