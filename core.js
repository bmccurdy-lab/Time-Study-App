/*!
 * Time Study Field App — core.js
 * Version 0.2.0 · 2026-12-18 · Phase 2 build (field-ready)
 * The "brain" of the app with no screen code: data model, timing math,
 * NEXT prediction, cycle numbering, export check + auto-tidy, export builder.
 * Kept separate so it can be tested on a laptop without a phone.
 */
(function (root) {
  'use strict';

  const APP_VERSION = '0.2.0';
  const SCHEMA = 2;
  const VALUES = ['VA', 'NVAN', 'NVA'];
  const DAY_MS = 86400000;

  // ---------- small helpers ----------
  function uid(prefix) {
    return (prefix || '') + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  }
  const pad2 = (n) => String(n).padStart(2, '0');
  function normLabel(s) {
    return String(s || '').trim().replace(/\s+/g, ' ').toLowerCase();
  }
  function ymd(ts) {
    const d = ts instanceof Date ? ts : new Date(ts == null ? Date.now() : ts);
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
  }
  function secOf(ts) {
    return Math.round(ts / 1000);
  }
  function durSec(row, now) {
    const end = row.end == null ? now || Date.now() : row.end;
    return Math.max(0, secOf(end) - secOf(row.start));
  }
  function fmtDur(sec) {
    sec = Math.max(0, Math.round(sec));
    const h = Math.floor(sec / 3600);
    const m = Math.floor((sec % 3600) / 60);
    const s = sec % 60;
    return h ? h + ':' + pad2(m) + ':' + pad2(s) : m + ':' + pad2(s);
  }
  function fmtClock(ts) {
    if (ts == null) return '';
    const d = new Date(ts);
    return pad2(d.getHours()) + ':' + pad2(d.getMinutes()) + ':' + pad2(d.getSeconds());
  }
  function fmt12(ts) {
    const d = new Date(ts);
    let h = d.getHours();
    const ap = h >= 12 ? 'PM' : 'AM';
    h = h % 12 || 12;
    return h + ':' + pad2(d.getMinutes()) + ' ' + ap;
  }
  function excelDateFromYmd(s) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || ''));
    if (!m) return null;
    return (Date.UTC(+m[1], +m[2] - 1, +m[3]) - Date.UTC(1899, 11, 30)) / DAY_MS;
  }
  function excelTime(ts) {
    if (ts == null) return null;
    const d = new Date(secOf(ts) * 1000);
    return (d.getHours() * 3600 + d.getMinutes() * 60 + d.getSeconds()) / 86400;
  }
  function parseCode(name) {
    const m = /^\s*(\d+)\b/.exec(String(name || ''));
    return m ? m[1] : '';
  }
  function clone(o) {
    return JSON.parse(JSON.stringify(o));
  }

  // ---------- defaults ----------
  const DEFAULT_COLUMNS = [
    ['date', 'Date'],
    ['observer', 'Engineer'],
    ['location', 'Location'],
    ['value', 'Value'],
    ['category', 'Category'],
    ['taskCode', 'Task Code'],
    ['desc', 'Task Description'],
    ['start', 'Start Time'],
    ['end', 'End Time'],
    ['duration', 'Duration'],
    ['note', 'Notes'],
    ['worker', 'Tech (helper)'],
    ['excluded', 'Excluded'],
  ];

  function defaultProfile(name) {
    return {
      id: uid('p'),
      name: name || 'Template A–M (default)',
      sheetName: 'MTS_Paste',
      cols: DEFAULT_COLUMNS.map(([field, header]) => ({ field, header })),
    };
  }

  function newStudy(name) {
    const p = defaultProfile();
    return {
      id: uid('s'),
      name: name || 'New study',
      packVersion: 1,
      created: Date.now(),
      categories: [],
      tasks: [],
      observers: [],
      roles: ['Worker', 'Helper', 'Operator', 'Driver', 'Supervisor'],
      exclusions: ['Outside loop (talk to IE — study artifact)', 'Outside loop', 'Partial job', 'Reference only (not studied)'],
      talkReason: 'Outside loop (talk to IE — study artifact)',
      refReason: 'Reference only (not studied)',
      jobTypes: ['Standard'],
      profiles: [p],
      activeProfileId: p.id,
      cycleStart: 'auto',
      tidy: { tinySec: 3, gapFillSec: 120, longMin: 90 },
      nextJobNum: 1,
      waitReasons: DEFAULT_LISTS.waitReasons.slice(),
      outcomes: DEFAULT_LISTS.outcomes.slice(),
      issueTags: DEFAULT_LISTS.issueTags.slice(),
      conditions: DEFAULT_LISTS.conditions.slice(),
      reminders: defaultReminders(),
    };
  }

  // ---------- Phase 2 lists and reminder rules (per study, travel in the study pack) ----------
  const DEFAULT_LISTS = {
    waitReasons: ['Third party', 'Material missing', 'Supervisor', 'Equipment', 'Dump truck', 'Customer', 'Other crew / welder', 'Locates', 'Job already done', 'Other'],
    outcomes: ['Completed', 'Already done on arrival', "Couldn't complete", 'Partial', 'Pulled to emergency', 'Rescheduled'],
    issueTags: ['No site check', 'Waited on 3rd party', 'Material missing', 'Shared gas/electric stand', 'Equipment', 'Customer not home', 'Locates missing', 'Paperwork / system'],
    conditions: ['Rain', 'Snow', 'Heat', 'Cold', 'Frozen ground', 'Clay', 'Sand', 'Rock', 'Concrete / blacktop', 'Tight site'],
  };
  // when: jobStart | taskStart | taskEnd | waitOver | noTap | every
  // ask:  checklist | photo | waitReason | confirm | backup
  function defaultReminders() {
    return [
      { id: uid('m'), on: true, when: 'jobStart', ask: 'checklist', text: 'Job start: safety tailboard captured? Arrival photo? Crew roster right?' },
      { id: uid('m'), on: true, when: 'waitOver', minutes: 5, ask: 'waitReason', text: 'What are they waiting on?' },
      { id: uid('m'), on: true, when: 'noTap', minutes: 10, ask: 'confirm', text: 'No tap for a while. Still on the same task?' },
      { id: uid('m'), on: true, when: 'every', minutes: 30, ask: 'backup', text: 'Auto-backup saved on the phone. Battery check.' },
    ];
  }
  function upgradeStudy(st) {
    if (!st) return st;
    ['waitReasons', 'outcomes', 'issueTags', 'conditions'].forEach((k) => {
      if (!Array.isArray(st[k]) || !st[k].length) st[k] = DEFAULT_LISTS[k].slice();
    });
    if (!Array.isArray(st.reminders)) st.reminders = defaultReminders();
    if (!st.tidy) st.tidy = { tinySec: 3, gapFillSec: 120, longMin: 90 };
    return st;
  }
  function upgradeJob(job) {
    if (!job) return job;
    if (job.outcome == null) job.outcome = '';
    if (!Array.isArray(job.issues)) job.issues = [];
    if (!Array.isArray(job.conditions)) job.conditions = [];
    if (job.gps === undefined) job.gps = null;
    if (!Array.isArray(job.pauses)) job.pauses = [];
    if (job.paused === undefined) job.paused = null;
    if (job.wrapDone === undefined) job.wrapDone = job.status === 'ended';
    return job;
  }
  /** Bring data saved by an older version up to this version (never removes anything). */
  function upgradeState(state) {
    const base = emptyState();
    Object.keys(base).forEach((k) => {
      if (state[k] === undefined) state[k] = base[k];
    });
    state.settings = Object.assign({}, base.settings, state.settings || {});
    state.studies.forEach(upgradeStudy);
    state.jobs.forEach(upgradeJob);
    state.rows.forEach((r) => {
      if (!Array.isArray(r.reminders)) r.reminders = [];
      if (r.waitReason === undefined) r.waitReason = '';
    });
    if ((state.schema || 1) < SCHEMA) state.migratedFrom = state.migratedFrom || 'v' + (state.appVersion || '0.1.0');
    state.schema = SCHEMA;
    return state;
  }

  function emptyState() {
    return {
      schema: SCHEMA,
      appVersion: APP_VERSION,
      studies: [],
      activeStudyId: null,
      jobs: [],
      rows: [],
      notes: [],
      log: [],
      exportNames: {},
      last: {}, // smart defaults carried between jobs
      recentPhrases: [],
      lastBackupAt: null,
      media: [], // photo / video / voice records (the files themselves live in the phone database)
      settings: { bigButtons: false, sound: true, photoMaxPx: 1600, clearDays: 30, autoSnapMin: 30 },
      lastSnapshotAt: null,
    };
  }

  // ---------- lookups ----------
  function study(state, id) {
    return state.studies.find((s) => s.id === (id || state.activeStudyId)) || null;
  }
  function taskById(st, id) {
    return id ? st.tasks.find((t) => t.id === id) || null : null;
  }
  function catById(st, id) {
    return id ? st.categories.find((c) => c.id === id) || null : null;
  }
  function liveRows(state, jobId) {
    return state.rows.filter((r) => !r.deleted && (!jobId || r.jobId === jobId));
  }
  function laneRows(state, jobId, laneId) {
    return liveRows(state, jobId)
      .filter((r) => r.laneId === laneId)
      .sort((a, b) => a.start - b.start);
  }
  function openRow(state, jobId, laneId) {
    return state.rows.find((r) => !r.deleted && r.jobId === jobId && r.laneId === laneId && r.end == null) || null;
  }
  function rowValue(st, row) {
    if (row.value) return row.value;
    const t = taskById(st, row.taskId);
    return t ? t.value || '' : '';
  }
  function rowLabel(st, row) {
    const t = taskById(st, row.taskId);
    return t ? t.name : row.label || '(no label)';
  }
  function rowKey(row) {
    return row.taskId ? 'T:' + row.taskId : 'L:' + normLabel(row.label);
  }
  function keyLabel(st, key) {
    if (!key) return '';
    if (key.startsWith('T:')) {
      const t = taskById(st, key.slice(2));
      return t ? t.name : '(removed task)';
    }
    return key.slice(2);
  }

  // what kind of task is this? (used for metrics and lunch handling)
  function taskKind(st, row) {
    const t = taskById(st, row.taskId);
    const c = t ? catById(st, t.catId) : null;
    const text = ((t ? t.name : row.label) || '') + ' ' + (c ? c.name : '');
    const name = (t ? t.name : row.label) || '';
    if (/lunch/i.test(name) && !/travel|get lunch/i.test(name)) return 'lunch';
    if (/travel|drive/i.test(text)) return 'travel';
    if (/wait|idle/i.test(name)) return 'wait';
    return 'work';
  }

  // ---------- logging ----------
  function log(state, type, data) {
    const e = Object.assign({ t: Date.now(), type }, data || {});
    state.log.push(e);
    return e;
  }

  // ---------- jobs and timing ----------
  function createJob(state, fields) {
    const st = study(state, fields.studyId);
    // never reuse a job number, even after a restore or pack reload
    const maxNum = state.jobs.filter((j) => j.studyId === st.id).reduce((m, j) => Math.max(m, j.num || 0), 0);
    const num = Math.max(st.nextJobNum || 1, maxNum + 1);
    st.nextJobNum = num + 1;
    const job = {
      id: uid('j'),
      studyId: st.id,
      num,
      code: 'JOB' + pad2(num),
      date: fields.date || ymd(),
      observer: fields.observer || '',
      location: fields.location || '',
      area: fields.area || '',
      wo: fields.wo || '',
      op: fields.op || '',
      jobType: fields.jobType || '',
      lanes: (fields.lanes || []).map((l, i) => ({
        id: uid('w'),
        n: i + 1,
        role: l.role || 'Worker',
        name: l.name || '',
        ref: !!l.ref,
        stopped: false,
      })),
      status: 'active',
      created: Date.now(),
      endedAt: null,
      exportedAt: null,
      packVersion: st.packVersion,
      outcome: '',
      issues: [],
      conditions: [],
      gps: null,
      pauses: [],
      paused: null,
      wrapDone: false,
    };
    state.jobs.push(job);
    state.last = {
      studyId: st.id,
      observer: job.observer,
      jobType: job.jobType,
      area: job.area,
      lanes: job.lanes.map((l) => ({ role: l.role, name: l.name, ref: l.ref })),
    };
    log(state, 'job.start', { studyId: st.id, jobId: job.id, job: clone(job) });
    return job;
  }

  function addLane(state, job, role, name, ref) {
    if (job.lanes.length >= 5) return null;
    const lane = { id: uid('w'), n: job.lanes.length + 1, role: role || 'Worker', name: name || '', ref: !!ref, stopped: false };
    job.lanes.push(lane);
    log(state, 'lane.add', { studyId: job.studyId, jobId: job.id, laneId: lane.id, lane: clone(lane) });
    return lane;
  }

  /**
   * Start a task (or free-text step) for one worker. Ends the worker's
   * current task at the same instant (continuous timing).
   * spec: {taskId} or {label}; method: pad|next|alt|back|new|talk
   */
  function startTask(state, job, laneId, spec, method, opts) {
    opts = opts || {};
    const now = opts.at || Date.now();
    const st = study(state, job.studyId);
    const lane = job.lanes.find((l) => l.id === laneId);
    const prev = openRow(state, job.id, laneId);
    if (prev) {
      if (spec.taskId && prev.taskId === spec.taskId && !opts.allowSame) return { same: true, row: prev };
      if (!spec.taskId && spec.label && !prev.taskId && normLabel(prev.label) === normLabel(spec.label) && !opts.allowSame)
        return { same: true, row: prev };
      prev.end = now;
    }
    const t = taskById(st, spec.taskId);
    const row = {
      id: uid('r'),
      jobId: job.id,
      studyId: job.studyId,
      laneId,
      taskId: t ? t.id : null,
      label: t ? '' : String(spec.label || '').trim(),
      desc: opts.desc || '',
      note: '',
      value: null,
      start: now,
      end: null,
      excl: opts.excl != null ? opts.excl : lane && lane.ref ? st.refReason || 'Reference only (not studied)' : '',
      method: method || 'pad',
      edited: '',
      auto: [],
      deleted: null,
      waitReason: '',
      reminders: [],
    };
    state.rows.push(row);
    if (lane) lane.stopped = false;
    log(state, 'task.start', {
      studyId: job.studyId,
      jobId: job.id,
      laneId,
      rowId: row.id,
      prevRowId: prev ? prev.id : null,
      taskId: row.taskId,
      label: row.label || (t ? t.name : ''),
      method: row.method,
    });
    return { row, prev };
  }

  function undoStart(state, rowId) {
    const row = state.rows.find((r) => r.id === rowId);
    if (!row || row.deleted) return false;
    const prev = state.rows.find(
      (r) => !r.deleted && r.jobId === row.jobId && r.laneId === row.laneId && r.end != null && r.end === row.start
    );
    row.deleted = 'undo';
    row.end = row.end == null ? Date.now() : row.end;
    if (prev) prev.end = null;
    log(state, 'undo', { studyId: row.studyId, jobId: row.jobId, laneId: row.laneId, rowId: row.id, reopenedRowId: prev ? prev.id : null });
    return true;
  }

  function backdate(state, rowId, seconds) {
    const row = state.rows.find((r) => r.id === rowId);
    if (!row || row.deleted) return false;
    const prev = state.rows.find(
      (r) => !r.deleted && r.jobId === row.jobId && r.laneId === row.laneId && r.end != null && r.end === row.start
    );
    let ns = row.start - seconds * 1000;
    if (prev) ns = Math.max(ns, prev.start + 1000);
    const before = row.start;
    row.start = ns;
    if (prev) prev.end = ns;
    row.edited = row.edited ? row.edited : 'started earlier';
    log(state, 'backdate', { studyId: row.studyId, jobId: row.jobId, laneId: row.laneId, rowId: row.id, seconds, before, after: ns });
    return true;
  }

  function stopLane(state, job, laneId) {
    const r = openRow(state, job.id, laneId);
    const now = Date.now();
    if (r) r.end = now;
    const lane = job.lanes.find((l) => l.id === laneId);
    if (lane) lane.stopped = true;
    log(state, 'lane.stop', { studyId: job.studyId, jobId: job.id, laneId, rowId: r ? r.id : null });
  }

  /** T6: start the same task for every other active worker at the same moment. */
  function applyToCrew(state, job, rowId) {
    const src = state.rows.find((r) => r.id === rowId);
    if (!src || src.deleted) return [];
    const made = [];
    job.lanes.forEach((lane) => {
      if (lane.id === src.laneId || lane.stopped) return;
      if (job.paused) return;
      const cur = openRow(state, job.id, lane.id);
      if (cur && cur.taskId === src.taskId && normLabel(cur.label) === normLabel(src.label)) return; // already on it
      // not started yet → starts at the same moment as the tapped worker; otherwise just after their current task began
      const at = cur ? Math.max(src.start, cur.start + 1000) : src.start;
      const res = startTask(state, job, lane.id, src.taskId ? { taskId: src.taskId } : { label: src.label }, 'crew', { at, allowSame: true, desc: src.desc });
      if (res.row) made.push(res.row.id);
    });
    log(state, 'crew.apply', { studyId: job.studyId, jobId: job.id, laneId: src.laneId, rowId: src.id, rowIds: made });
    return made;
  }

  /** T9: pause all timing (lunch, observer break) without fake rows. */
  function pauseJob(state, job, reason) {
    if (job.paused) return false;
    const now = Date.now();
    const resume = {};
    job.lanes.forEach((lane) => {
      const r = openRow(state, job.id, lane.id);
      if (r) {
        r.end = now;
        resume[lane.id] = { taskId: r.taskId, label: r.label, desc: r.desc, excl: r.excl, waitReason: r.waitReason || '' };
      }
    });
    job.paused = { start: now, reason: reason || 'Paused', resume };
    log(state, 'job.pause', { studyId: job.studyId, jobId: job.id, reason: job.paused.reason });
    return true;
  }
  function resumeJob(state, job, restart) {
    if (!job.paused) return [];
    const now = Date.now();
    const p = job.paused;
    job.pauses.push({ start: p.start, end: now, reason: p.reason });
    job.paused = null;
    const made = [];
    if (restart !== false) {
      Object.entries(p.resume || {}).forEach(([laneId, spec]) => {
        const lane = job.lanes.find((l) => l.id === laneId);
        if (!lane || lane.stopped) return;
        const res = startTask(state, job, laneId, spec.taskId ? { taskId: spec.taskId } : { label: spec.label }, 'resume', { at: now, desc: spec.desc, excl: spec.excl });
        if (res.row) {
          res.row.waitReason = spec.waitReason || '';
          made.push(res.row.id);
        }
      });
    }
    log(state, 'job.resume', { studyId: job.studyId, jobId: job.id, pausedSec: Math.round((now - p.start) / 1000), rowIds: made });
    return made;
  }
  function inPause(job, a, b) {
    return (job.pauses || []).some((p) => a >= p.start - 1000 && b <= p.end + 1000);
  }

  // ---------- media (M1 / M2) ----------
  const MEDIA_WORD = { photo: 'Photo', video: 'Video', voice: 'Voice' };
  function mediaName(job, kind, n) {
    return job.code + '_' + (MEDIA_WORD[kind] || 'File') + pad2(n);
  }
  function nextMediaIndex(state, job, kind) {
    return state.media.filter((m) => m.jobId === job.id && m.kind === kind).reduce((mx, m) => Math.max(mx, m.n || 0), 0) + 1;
  }
  function liveMedia(state, jobId) {
    return (state.media || []).filter((m) => !m.deleted && (!jobId || m.jobId === jobId)).sort((a, b) => a.t - b.t);
  }

  function endJob(state, job) {
    if (job.paused) resumeJob(state, job, false);
    const now = Date.now();
    liveRows(state, job.id).forEach((r) => {
      if (r.end == null) r.end = now;
    });
    job.status = 'ended';
    job.endedAt = now;
    log(state, 'job.end', { studyId: job.studyId, jobId: job.id });
  }

  function editRow(state, row, changes, why) {
    const before = clone(row);
    Object.assign(row, changes);
    row.edited = why || 'edited';
    log(state, 'row.edit', { studyId: row.studyId, jobId: row.jobId, laneId: row.laneId, rowId: row.id, before, after: clone(row) });
  }

  function previousTask(state, job, laneId) {
    // the task before the current one (for "Back")
    const rows = laneRows(state, job.id, laneId);
    const cur = rows[rows.length - 1];
    for (let i = rows.length - 2; i >= 0; i--) {
      if (!cur || rowKey(rows[i]) !== rowKey(cur)) return rows[i];
    }
    return null;
  }

  // ---------- NEXT prediction (learned from this study's own taps) ----------
  function buildModel(state, st) {
    const model = { byRole: {}, all: {}, start: {} };
    const jobs = state.jobs.filter((j) => j.studyId === st.id);
    for (const job of jobs) {
      for (const lane of job.lanes) {
        const rows = laneRows(state, job.id, lane.id).filter((r) => !r.excl || r.excl === (st.refReason || ''));
        let prevKey = 'START';
        for (const r of rows) {
          const k = rowKey(r);
          if (k === prevKey) continue;
          const role = lane.role || 'Worker';
          model.byRole[role] = model.byRole[role] || {};
          const add = (bucket) => {
            bucket[prevKey] = bucket[prevKey] || {};
            bucket[prevKey][k] = (bucket[prevKey][k] || 0) + 1;
          };
          add(model.byRole[role]);
          add(model.all);
          prevKey = k;
        }
      }
    }
    return model;
  }

  function predictNext(st, model, role, currentKey, n) {
    n = n || 3;
    const from = currentKey || 'START';
    const out = [];
    const seen = new Set([currentKey]);
    const visible = (k) => {
      if (k.startsWith('T:')) {
        const t = taskById(st, k.slice(2));
        return t && !t.hidden;
      }
      // free-text labels only suggested while the study is still in open mode
      return st.tasks.length === 0;
    };
    const pushFrom = (bucket, src) => {
      const m = bucket && bucket[from];
      if (!m) return;
      const total = Object.values(m).reduce((a, b) => a + b, 0);
      Object.entries(m)
        .sort((a, b) => b[1] - a[1])
        .forEach(([k, c]) => {
          if (out.length >= n || seen.has(k) || !visible(k)) return;
          seen.add(k);
          out.push({ key: k, pct: Math.round((100 * c) / total), src });
        });
    };
    pushFrom(model.byRole[role], 'learned');
    pushFrom(model.all, 'learned (all roles)');
    // fall back to the task-list order (the "seed" sequence)
    const ordered = orderedTasks(st).filter((t) => !t.hidden);
    let idx = currentKey && currentKey.startsWith('T:') ? ordered.findIndex((t) => 'T:' + t.id === currentKey) : -1;
    for (let step = 1; out.length < n && step <= ordered.length; step++) {
      const t = ordered[(idx + step + ordered.length) % ordered.length];
      const k = 'T:' + t.id;
      if (seen.has(k)) continue;
      seen.add(k);
      out.push({ key: k, pct: null, src: 'list order' });
    }
    return out;
  }

  function orderedTasks(st) {
    const catOrder = new Map(st.categories.map((c, i) => [c.id, i]));
    return st.tasks
      .slice()
      .sort((a, b) => (catOrder.get(a.catId) ?? 999) - (catOrder.get(b.catId) ?? 999) || (a.order || 0) - (b.order || 0));
  }

  // ---------- cycle numbering ----------
  function cycleStartKey(state, st) {
    if (st.cycleStart && st.cycleStart !== 'auto') return st.cycleStart === 'none' ? null : st.cycleStart;
    const counts = {};
    state.jobs
      .filter((j) => j.studyId === st.id)
      .forEach((job) =>
        job.lanes
          .filter((l) => !l.ref)
          .forEach((lane) => {
            const rows = laneRows(state, job.id, lane.id);
            const first = rows.find((r) => taskKind(st, r) === 'work');
            if (first) counts[rowKey(first)] = (counts[rowKey(first)] || 0) + 1;
          })
      );
    const best = Object.entries(counts).sort((a, b) => b[1] - a[1])[0];
    return best ? best[0] : null;
  }

  /** returns Map rowId -> cycle number (1, 2, ...) for one lane's sorted rows */
  function assignCycles(rows, startKey) {
    const map = new Map();
    if (!startKey) return map;
    let cyc = 0;
    let prevKey = null;
    for (const r of rows) {
      const k = rowKey(r);
      if (k === startKey && prevKey !== startKey) cyc++;
      if (cyc > 0) map.set(r.id, cyc);
      prevKey = k;
    }
    return map;
  }

  function cycleMapForStudy(state, st) {
    const startKey = cycleStartKey(state, st);
    const all = new Map();
    const durations = [];
    state.jobs
      .filter((j) => j.studyId === st.id)
      .forEach((job) =>
        job.lanes.forEach((lane) => {
          const rows = laneRows(state, job.id, lane.id);
          const m = assignCycles(rows, startKey);
          m.forEach((v, k) => all.set(k, v));
          // completed cycle durations (start of cycle n to start of cycle n+1)
          const starts = [];
          rows.forEach((r) => {
            const c = m.get(r.id);
            if (c && !starts[c]) starts[c] = r.start;
          });
          for (let c = 1; c < starts.length - 1; c++) if (starts[c] && starts[c + 1]) durations.push((starts[c + 1] - starts[c]) / 1000);
          if (job.status === 'ended' && starts.length > 1) {
            const last = rows.filter((r) => m.get(r.id) === starts.length - 1).pop();
            if (last && last.end) durations.push((last.end - starts[starts.length - 1]) / 1000);
          }
        })
      );
    const avg = durations.length ? durations.reduce((a, b) => a + b, 0) / durations.length : null;
    return { startKey, map: all, avgSec: avg, n: durations.length };
  }

  // ---------- metrics ----------
  function jobMetrics(state, job) {
    const st = study(state, job.studyId);
    const studied = new Set(job.lanes.filter((l) => !l.ref).map((l) => l.id));
    const rows = liveRows(state, job.id);
    const srows = rows.filter((r) => studied.has(r.laneId));
    const now = Date.now();
    let first = Infinity;
    let last = -Infinity;
    let logged = 0;
    const byVal = { VA: 0, NVAN: 0, NVA: 0, '': 0 };
    let travel = 0;
    let wait = 0;
    let excl = 0;
    const waitBy = {};
    const lanesWithRows = new Set();
    srows.forEach((r) => {
      const d = durSec(r, now);
      first = Math.min(first, r.start);
      last = Math.max(last, r.end == null ? now : r.end);
      logged += d;
      lanesWithRows.add(r.laneId);
      if (r.excl) excl += d;
      else byVal[rowValue(st, r) || ''] += d;
      const k = taskKind(st, r);
      if (k === 'travel') travel += d;
      if (k === 'wait') {
        wait += d;
        const wr = r.waitReason || '(no reason)';
        waitBy[wr] = (waitBy[wr] || 0) + d;
      }
    });
    const media = liveMedia(state, job.id);
    const pauseSec = (job.pauses || []).reduce((a, p) => a + Math.max(0, Math.round((p.end - p.start) / 1000)), 0);
    const elapsed = isFinite(first) ? Math.max(0, secOf(last) - secOf(first)) : 0;
    const crew = lanesWithRows.size;
    const crewLabor = Math.max(logged, elapsed * crew);
    const valued = byVal.VA + byVal.NVAN + byVal.NVA + byVal[''];
    const pct = (v) => (valued ? Math.round((1000 * v) / valued) / 10 : 0);
    // data-quality: share of rows with every required field
    const req = rows.filter((r) => {
      const lane = job.lanes.find((l) => l.id === r.laneId);
      return job.date && job.observer && job.location && r.taskId && (rowValue(st, r) || r.excl) && lane && lane.role;
    }).length;
    return {
      first: isFinite(first) ? first : null,
      last: isFinite(last) ? last : null,
      elapsedSec: elapsed,
      loggedSec: logged,
      crew,
      crewLaborSec: crewLabor,
      unloggedSec: Math.max(0, elapsed * crew - logged),
      vaPct: pct(byVal.VA),
      nvanPct: pct(byVal.NVAN),
      nvaPct: pct(byVal.NVA),
      noValuePct: pct(byVal['']),
      travelSec: travel,
      travelCaptured: travel > 0,
      waitSec: wait,
      waitBy,
      exclSec: excl,
      photos: media.filter((m) => m.kind === 'photo').length,
      videos: media.filter((m) => m.kind === 'video').length,
      voices: media.filter((m) => m.kind === 'voice').length,
      pauseSec,
      rows: rows.length,
      edited: rows.filter((r) => r.edited).length,
      auto: rows.filter((r) => r.auto && r.auto.length).length,
      dqPct: rows.length ? Math.round((100 * req) / rows.length) : 0,
    };
  }

  // ---------- export check + auto-tidy (A5 / S11) ----------
  function checkJobs(state, st, jobIds) {
    const issues = [];
    const cfg = Object.assign({ tinySec: 3, gapFillSec: 120, longMin: 90 }, st.tidy || {});
    const jobs = state.jobs.filter((j) => jobIds.includes(j.id));
    let n = 0;
    const add = (o) => issues.push(Object.assign({ id: 'i' + n++ }, o));
    for (const job of jobs) {
      if (job.status === 'ended' && !job.outcome) {
        add({ jobId: job.id, laneId: null, rowIds: [], type: 'outcome', sev: 'warn', who: job.code,
          text: 'No job outcome picked yet (Completed, Already done on arrival, …). Open the job to set it.' });
      }
      // lunch windows from any worker in this job
      const lunches = liveRows(state, job.id).filter((r) => r.end != null && taskKind(st, r) === 'lunch');
      for (const lane of job.lanes) {
        const rows = laneRows(state, job.id, lane.id);
        const who = job.code + ' · ' + lane.role + (lane.name ? ' (' + lane.name + ')' : '');
        rows.forEach((r, i) => {
          const label = rowLabel(st, r);
          if (r.end == null) {
            add({ jobId: job.id, laneId: lane.id, rowIds: [r.id], type: 'running', sev: 'fix', who,
              text: `“${label}” is still running.`, fixText: 'End it now', fix: { kind: 'endNow', rowId: r.id } });
            return;
          }
          const d = durSec(r);
          if (d < cfg.tinySec) {
            // only merge into a neighbour with the same exclusion status, and never lose a note
            const ok = (x) => x && x.end != null && (x.excl || '') === (r.excl || '') && !r.note;
            const prev = ok(rows[i - 1]) ? rows[i - 1] : null;
            const next = ok(rows[i + 1]) ? rows[i + 1] : null;
            if (prev) {
              add({ jobId: job.id, laneId: lane.id, rowIds: [r.id, prev.id], type: 'tiny', sev: 'fix', who,
                text: `“${label}” lasted only ${d} s at ${fmtClock(r.start)} (likely a stray tap).`,
                fixText: `Merge into “${rowLabel(st, prev)}” before it`, fix: { kind: 'mergePrev', rowId: r.id, intoId: prev.id } });
            } else if (next) {
              add({ jobId: job.id, laneId: lane.id, rowIds: [r.id, next.id], type: 'tiny', sev: 'fix', who,
                text: `“${label}” lasted only ${d} s at ${fmtClock(r.start)} (likely a stray tap).`,
                fixText: `Merge into “${rowLabel(st, next)}” after it`, fix: { kind: 'mergeNext', rowId: r.id, intoId: next.id } });
            } else {
              add({ jobId: job.id, laneId: lane.id, rowIds: [r.id], type: 'tiny', sev: 'warn', who,
                text: `“${label}” lasted only ${d} s. Check it in Edit (no safe automatic merge).` });
            }
          }
          if (!r.taskId) {
            add({ jobId: job.id, laneId: lane.id, rowIds: [r.id], type: 'nocode', sev: 'warn', who,
              text: `“${label}” has no task code yet (open-mode step). Use Study setup → Labels & re-code.` });
          } else if (!rowValue(st, r) && !r.excl) {
            add({ jobId: job.id, laneId: lane.id, rowIds: [r.id], type: 'novalue', sev: 'warn', who,
              text: `“${label}” has no Value (VA / NVAN / NVA). Set it on the task list or the row.` });
          }
          if (d > cfg.longMin * 60) {
            add({ jobId: job.id, laneId: lane.id, rowIds: [r.id], type: 'long', sev: 'warn', who,
              text: `“${label}” ran ${fmtDur(d)} (over ${cfg.longMin} min). Check it was not left running.` });
          }
          const next = rows[i + 1];
          if (next && r.end != null && !inPause(job, r.end, next.start)) {
            const gap = secOf(next.start) - secOf(r.end);
            if (gap < 0) {
              if (r.end > (next.end == null ? Infinity : next.end)) {
                add({ jobId: job.id, laneId: lane.id, rowIds: [r.id, next.id], type: 'overlap', sev: 'warn', who,
                  text: `“${rowLabel(st, next)}” sits completely inside “${label}”. Fix in Edit.` });
              } else {
                add({ jobId: job.id, laneId: lane.id, rowIds: [r.id, next.id], type: 'overlap', sev: 'fix', who,
                  text: `“${label}” overlaps the next row by ${fmtDur(-gap)}.`,
                  fixText: `End “${label}” when the next row starts (${fmtClock(next.start)})`, fix: { kind: 'trim', rowId: r.id, to: next.start } });
              }
            } else if (gap >= 1 && gap <= cfg.gapFillSec) {
              add({ jobId: job.id, laneId: lane.id, rowIds: [r.id, next.id], type: 'gap', sev: 'fix', who,
                text: `${fmtDur(gap)} gap after “${label}” (${fmtClock(r.end)}–${fmtClock(next.start)}).`,
                fixText: `Stretch “${label}” to fill the gap`, fix: { kind: 'fill', rowId: r.id, to: next.start } });
            } else if (gap > cfg.gapFillSec) {
              add({ jobId: job.id, laneId: lane.id, rowIds: [r.id, next.id], type: 'biggap', sev: 'warn', who,
                text: `${fmtDur(gap)} untimed gap after “${label}” (${fmtClock(r.end)}–${fmtClock(next.start)}). Fine if timing was paused; otherwise add a row in Edit.` });
            }
          }
          // rows that cross another worker's lunch
          if (taskKind(st, r) !== 'lunch' && !r.excl) {
            const L = lunches.find((l) => l.laneId !== r.laneId && r.start < l.start && r.end > l.end);
            if (L && !rows.some((x) => taskKind(st, x) === 'lunch')) {
              add({ jobId: job.id, laneId: lane.id, rowIds: [r.id], type: 'lunch', sev: 'fix', who,
                text: `“${label}” runs through lunch (${fmtClock(L.start)}–${fmtClock(L.end)}, logged on another worker).`,
                fixText: 'Split it around lunch (only if this worker also took lunch)', optional: true,
                fix: { kind: 'splitLunch', rowId: r.id, lunchId: L.id } });
            }
          }
        });
      }
    }
    return issues;
  }

  function applyFix(state, issue) {
    const f = issue.fix;
    if (!f) return false;
    const st = study(state, state.rows.find((r) => r.id === f.rowId)?.studyId);
    const row = state.rows.find((r) => r.id === f.rowId);
    if (!row || row.deleted) return false;
    const before = [clone(row)];
    let after = [];
    switch (f.kind) {
      case 'endNow':
        row.end = Date.now();
        break;
      case 'mergePrev': {
        const into = state.rows.find((r) => r.id === f.intoId);
        if (!into || into.deleted) return false;
        before.push(clone(into));
        into.end = row.end;
        into.auto = (into.auto || []).concat('merged tiny row');
        row.deleted = 'tidy-merge';
        after.push(clone(into));
        break;
      }
      case 'mergeNext': {
        const into = state.rows.find((r) => r.id === f.intoId);
        if (!into || into.deleted) return false;
        before.push(clone(into));
        into.start = row.start;
        into.auto = (into.auto || []).concat('merged tiny row');
        row.deleted = 'tidy-merge';
        after.push(clone(into));
        break;
      }
      case 'trim':
        row.end = f.to;
        row.auto = (row.auto || []).concat('trimmed overlap');
        break;
      case 'fill':
        row.end = f.to;
        row.auto = (row.auto || []).concat('filled gap');
        break;
      case 'splitLunch': {
        const L = state.rows.find((r) => r.id === f.lunchId);
        if (!L) return false;
        const origEnd = row.end;
        row.end = L.start;
        row.auto = (row.auto || []).concat('split at lunch');
        const lunchRow = Object.assign(clone(row), {
          id: uid('r'), taskId: L.taskId, label: L.label, desc: '', note: '', value: null,
          start: L.start, end: L.end, method: 'auto-tidy', edited: '', auto: ['split at lunch'], deleted: null,
        });
        const tail = Object.assign(clone(row), {
          id: uid('r'), start: L.end, end: origEnd, method: 'auto-tidy', edited: '', auto: ['split at lunch'], deleted: null,
        });
        state.rows.push(lunchRow, tail);
        after.push(clone(lunchRow), clone(tail));
        break;
      }
      default:
        return false;
    }
    after.unshift(clone(row));
    log(state, 'tidy.' + f.kind, { studyId: row.studyId, jobId: row.jobId, laneId: row.laneId, rowId: row.id, text: issue.text, before, after });
    return true;
  }

  /** Accept every fixable (non-optional) suggestion, re-checking after each one. */
  function tidyAll(state, st, jobIds, includeOptional) {
    let applied = 0;
    for (let guard = 0; guard < 2000; guard++) {
      const issue = checkJobs(state, st, jobIds).find((i) => i.sev === 'fix' && i.fix.kind !== 'endNow' && (includeOptional || !i.optional));
      if (!issue || !applyFix(state, issue)) break;
      applied++;
    }
    return applied;
  }

  // ---------- re-code (W4) ----------
  function labelSummary(state, st) {
    const map = new Map();
    liveRows(state)
      .filter((r) => r.studyId === st.id && !r.taskId && r.label)
      .forEach((r) => {
        const k = normLabel(r.label);
        const e = map.get(k) || { key: k, label: r.label, n: 0, sec: 0 };
        e.n++;
        e.sec += durSec(r);
        map.set(k, e);
      });
    return Array.from(map.values()).sort((a, b) => b.sec - a.sec);
  }

  function recodeLabel(state, st, labelKey, taskId) {
    const ids = [];
    liveRows(state)
      .filter((r) => r.studyId === st.id && !r.taskId && normLabel(r.label) === labelKey)
      .forEach((r) => {
        r.taskId = taskId;
        ids.push(r.id);
      });
    log(state, 'recode.label', { studyId: st.id, label: labelKey, taskId, rowIds: ids });
    return ids.length;
  }

  function recodeTask(state, st, fromTaskId, toTaskId) {
    const from = taskById(st, fromTaskId);
    const ids = [];
    liveRows(state)
      .filter((r) => r.studyId === st.id && r.taskId === fromTaskId)
      .forEach((r) => {
        if (!r.label && from) r.label = from.name; // keep the original wording
        r.taskId = toTaskId;
        ids.push(r.id);
      });
    log(state, 'recode.task', { studyId: st.id, fromTaskId, toTaskId, rowIds: ids });
    return ids.length;
  }

  // ---------- WBS import (W3) ----------
  /**
   * Accepts either the WBS-tab grid (first row = categories, cells below = codes)
   * or a list with headers Category / Task (/ Value).
   */
  function parseWbs(text) {
    const lines = String(text || '')
      .replace(/\r/g, '')
      .split('\n')
      .filter((l) => l.trim() !== '');
    if (!lines.length) return { categories: [] };
    const grid = lines.map((l) => l.split('\t').map((c) => c.trim()));
    const head = grid[0].map((h) => h.toLowerCase());
    const ci = head.findIndex((h) => /^categ/.test(h));
    const ti = head.findIndex((h) => /^task|^code|^activity/.test(h));
    const out = [];
    const find = (name) => {
      let c = out.find((x) => x.name === name);
      if (!c) out.push((c = { name, tasks: [] }));
      return c;
    };
    if (ci >= 0 && ti >= 0) {
      const vi = head.findIndex((h) => /^value/.test(h));
      grid.slice(1).forEach((r) => {
        if (!r[ci] || !r[ti]) return;
        const v = vi >= 0 ? String(r[vi] || '').toUpperCase() : '';
        find(r[ci]).tasks.push({ name: r[ti], value: VALUES.includes(v) ? v : '' });
      });
    } else {
      grid[0].forEach((name, col) => {
        if (!name) return;
        const c = find(name);
        grid.slice(1).forEach((r) => {
          const cell = r[col];
          if (cell && !/^(task code|activity descriptions?)$/i.test(cell)) c.tasks.push({ name: cell, value: '' });
        });
      });
    }
    return { categories: out.filter((c) => c.name) };
  }

  function applyWbs(st, parsed, replace) {
    if (replace) {
      st.categories = [];
      st.tasks = st.tasks.map((t) => Object.assign(t, { hidden: true })); // never delete codes rows may use
    }
    parsed.categories.forEach((pc) => {
      let cat = st.categories.find((c) => c.name === pc.name);
      if (!cat) {
        cat = { id: uid('c'), name: pc.name };
        st.categories.push(cat);
      }
      pc.tasks.forEach((pt) => {
        let t = st.tasks.find((x) => x.name === pt.name);
        if (t) {
          t.catId = cat.id;
          t.hidden = false;
          if (pt.value) t.value = pt.value;
        } else {
          const order = st.tasks.filter((x) => x.catId === cat.id).length;
          st.tasks.push({ id: uid('t'), name: pt.name, code: parseCode(pt.name), catId: cat.id, value: pt.value || '', order, hidden: false });
        }
      });
    });
    // tidy order numbers
    st.categories.forEach((c) =>
      st.tasks
        .filter((t) => t.catId === c.id)
        .sort((a, b) => a.order - b.order)
        .forEach((t, i) => (t.order = i))
    );
  }

  // ---------- export builder (X4) ----------
  const FIELD_GROUPS = ['Template core', 'Job', 'Worker', 'Time detail', 'Traceability'];
  const FIELDS = [
    // key, label, group, type, getter(ctx)
    ['date', 'Date', 0, 'date', (c) => excelDateFromYmd(c.job.date)],
    ['observer', 'Engineer / Observer', 0, 'text', (c) => c.job.observer],
    ['location', 'Location', 0, 'text', (c) => c.job.location],
    ['value', 'Value', 0, 'text', (c) => rowValue(c.st, c.row)],
    ['category', 'Category', 0, 'text', (c) => (c.cat ? c.cat.name : '')],
    ['taskCode', 'Task Code', 0, 'text', (c) => (c.task ? c.task.name : '')],
    ['desc', 'Task Description', 0, 'text', (c) => c.row.desc || c.row.label || ''],
    ['start', 'Start Time', 0, 'time', (c) => excelTime(c.row.start)],
    ['end', 'End Time', 0, 'time', (c) => excelTime(c.row.end)],
    ['duration', 'Duration', 0, 'dur', (c) => (c.row.end == null ? null : durSec(c.row) / 86400)],
    ['note', 'Notes', 0, 'text', (c) => c.row.note],
    ['worker', 'Tech (helper) / Worker role', 0, 'text', (c) => (c.lane ? c.lane.role + (c.lane.name ? ' - ' + c.lane.name : '') : '')],
    ['excluded', 'Excluded', 0, 'text', (c) => c.row.excl],
    ['wo', 'WO #', 1, 'text', (c) => c.job.wo],
    ['op', 'Op', 1, 'text', (c) => c.job.op],
    ['jobId', 'Job ID', 1, 'text', (c) => c.job.date + '_' + c.job.code],
    ['jobType', 'Job type', 1, 'text', (c) => c.job.jobType],
    ['crewSize', 'Crew size', 1, 'num', (c) => c.metrics.crew],
    ['area', 'Service center / area', 1, 'text', (c) => c.job.area],
    ['jobOutcome', 'Job outcome', 1, 'text', (c) => c.job.outcome || ''],
    ['issueTags', 'Issue tags', 1, 'text', (c) => (c.job.issues || []).join('; ')],
    ['conditions', 'Conditions', 1, 'text', (c) => (c.job.conditions || []).join('; ')],
    ['gpsLat', 'GPS latitude', 1, 'num', (c) => (c.job.gps ? c.job.gps.lat : null)],
    ['gpsLon', 'GPS longitude', 1, 'num', (c) => (c.job.gps ? c.job.gps.lon : null)],
    ['laneId', 'Worker ID / lane', 2, 'text', (c) => (c.lane ? c.job.code + '-W' + c.lane.n : '')],
    ['role', 'Role', 2, 'text', (c) => (c.lane ? c.lane.role : '')],
    ['name', 'Name (optional)', 2, 'text', (c) => (c.lane ? c.lane.name : '')],
    ['refOnly', 'Reference-only flag', 2, 'text', (c) => (c.lane && c.lane.ref ? 'Yes' : '')],
    ['durMin', 'Duration (decimal minutes)', 3, 'num2', (c) => (c.row.end == null ? null : Math.round((durSec(c.row) / 60) * 100) / 100)],
    ['durSec', 'Duration (seconds)', 3, 'num', (c) => (c.row.end == null ? null : durSec(c.row))],
    ['sinceStart', 'Elapsed since job start', 3, 'dur', (c) => (c.metrics.first == null ? null : (secOf(c.row.start) - secOf(c.metrics.first)) / 86400)],
    ['cycle', 'Cycle #', 3, 'num', (c) => c.cycle || null],
    ['waitReason', 'Wait reason', 3, 'text', (c) => c.row.waitReason || ''],
    ['rowId', 'Row ID', 4, 'text', (c) => c.row.id],
    ['edited', 'Edited flag', 4, 'text', (c) => c.row.edited || ''],
    ['auto', 'Auto (assisted change)', 4, 'text', (c) => (c.row.auto || []).join('; ')],
    ['method', 'Entry method', 4, 'text', (c) => c.row.method],
    ['origLabel', 'Original free-text label', 4, 'text', (c) => c.row.label || ''],
    ['media', 'Media links', 4, 'text', (c) => mediaFor(c.state, c.row.id)],
    ['packVersion', 'Study pack version', 4, 'text', (c) => c.st.name + ' v' + (c.job.packVersion || c.st.packVersion)],
    ['appVersion', 'App version', 4, 'text', () => APP_VERSION],
  ].map(([key, label, g, type, get]) => ({ key, label, group: FIELD_GROUPS[g], type, get }));
  const FIELD_MAP = new Map(FIELDS.map((f) => [f.key, f]));

  const ALIASES = {
    date: ['date', 'job date'],
    observer: ['engineer', 'observer', 'engineer/observer', 'ie', 'studied by'],
    location: ['location', 'address', 'site'],
    value: ['value', 'value type', 'va/nva'],
    category: ['category', 'wbs category'],
    taskCode: ['task code', 'code', 'task'],
    desc: ['task description', 'description', 'activity', 'activity description'],
    start: ['start time', 'start'],
    end: ['end time', 'end', 'stop time'],
    duration: ['duration', 'time', 'elapsed'],
    note: ['notes', 'note', 'comments'],
    worker: ['tech (helper)', 'tech', 'helper', 'worker', 'role', 'crew member'],
    excluded: ['excluded', 'exclude', 'exclusion', 'excluded reason'],
    wo: ['wo #', 'wo', 'wo#', 'work order', 'work order #', 'order #'],
    op: ['op', 'operation', 'op #'],
    jobId: ['job id', 'job'],
    jobType: ['job type', 'type'],
    crewSize: ['crew size', 'crew'],
    area: ['service center', 'area', 'service center / area'],
    name: ['name', 'worker name'],
    durMin: ['duration (min)', 'minutes', 'duration min'],
    durSec: ['duration (sec)', 'seconds'],
    cycle: ['cycle', 'cycle #'],
    rowId: ['row id'],
    jobOutcome: ['job outcome', 'outcome'],
    issueTags: ['issue tags', 'issues'],
    conditions: ['conditions', 'weather'],
    gpsLat: ['gps lat', 'latitude', 'lat'],
    gpsLon: ['gps long', 'gps lon', 'longitude', 'long', 'lon'],
    waitReason: ['wait reason'],
    media: ['media', 'media links', 'photos'],
  };
  function mediaFor(state, rowId) {
    if (!state || !state.media) return '';
    return state.media.filter((m) => !m.deleted && m.rowId === rowId).sort((a, b) => a.t - b.t).map((m) => m.name).join('; ');
  }

  /** "Match my template": map a pasted header row onto app fields. */
  function matchHeaders(text) {
    const first = String(text || '').replace(/\r/g, '').split('\n').find((l) => l.trim()) || '';
    const cells = (first.includes('\t') ? first.split('\t') : first.split(/\s*[,|]\s*/)).map((s) => s.trim()).filter(Boolean);
    return cells.map((h) => {
      const n = h.toLowerCase().replace(/\s+/g, ' ');
      let field = null;
      for (const [k, list] of Object.entries(ALIASES)) if (list.includes(n)) { field = k; break; }
      return { field: field || 'blank', header: h };
    });
  }

  function exportRows(state, st, jobIds) {
    const out = [];
    const cyc = cycleMapForStudy(state, st);
    const jobs = state.jobs.filter((j) => jobIds.includes(j.id)).sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.num - b.num));
    jobs.forEach((job) => {
      const metrics = jobMetrics(state, job);
      job.lanes.forEach((lane) => {
        laneRows(state, job.id, lane.id).forEach((row) => {
          const task = taskById(st, row.taskId);
          out.push({ state, st, job, lane, row, task, cat: task ? catById(st, task.catId) : null, metrics, cycle: cyc.map.get(row.id) || null });
        });
      });
    });
    return out;
  }

  function buildProfileSheet(profile, ctxs) {
    const columns = profile.cols.map((c) => {
      const f = FIELD_MAP.get(c.field);
      return { header: c.header || (f ? f.label : ''), type: f ? f.type : 'text' };
    });
    const rows = ctxs.map((ctx) => profile.cols.map((c) => {
      const f = FIELD_MAP.get(c.field);
      return f ? f.get(ctx) : '';
    }));
    return { name: profile.sheetName || 'MTS_Paste', columns, rows };
  }

  function buildWorkbookSheets(state, st, jobIds, profile) {
    const ctxs = exportRows(state, st, jobIds);
    const sheets = [buildProfileSheet(profile, ctxs)];
    const jobs = state.jobs.filter((j) => jobIds.includes(j.id)).sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.num - b.num));
    const cyc = cycleMapForStudy(state, st);
    const H = (s) => s / 3600;

    // Jobs
    sheets.push({
      name: 'Jobs',
      columns: [
        ['Job ID', 'text'], ['Job #', 'text'], ['Date', 'date'], ['Observer', 'text'], ['Location', 'text'], ['WO #', 'text'], ['Op', 'text'],
        ['Job type', 'text'], ['Service center / area', 'text'], ['Crew size (studied)', 'num'], ['Roles', 'text'], ['Reference-only lanes', 'text'],
        ['First start', 'time'], ['Last end', 'time'], ['Elapsed (cycle) hrs', 'num2'], ['Logged labor hrs', 'num2'], ['Crew labor hrs', 'num2'],
        ['Unlogged gap hrs', 'num2'], ['VA % (non-excluded)', 'num'], ['NVAN %', 'num'], ['NVA %', 'num'], ['No value %', 'num'],
        ['Travel hrs', 'num2'], ['Travel captured?', 'text'], ['Wait hrs', 'num2'], ['Excluded hrs', 'num2'], ['Cycles (max per worker)', 'num'],
        ['Rows', 'num'], ['Edited rows', 'num'], ['Auto-tidied rows', 'num'], ['Data-quality %', 'num'], ['Status', 'text'], ['Study pack', 'text'],
        ['Job outcome', 'text'], ['Issue tags', 'text'], ['Conditions', 'text'], ['Wait hrs by reason', 'text'], ['Paused hrs', 'num2'],
        ['Photos', 'num'], ['Videos', 'num'], ['Voice notes', 'num'], ['GPS latitude', 'num'], ['GPS longitude', 'num'],
      ].map(([header, type]) => ({ header, type })),
      rows: jobs.map((job) => {
        const m = jobMetrics(state, job);
        let maxCyc = 0;
        liveRows(state, job.id).forEach((r) => (maxCyc = Math.max(maxCyc, cyc.map.get(r.id) || 0)));
        const r2 = (x) => Math.round(x * 100) / 100;
        return [
          job.date + '_' + job.code, job.code, excelDateFromYmd(job.date), job.observer, job.location, job.wo, job.op, job.jobType, job.area,
          m.crew, job.lanes.filter((l) => !l.ref).map((l) => l.role).join(', '), job.lanes.filter((l) => l.ref).map((l) => l.role).join(', '),
          excelTime(m.first), excelTime(m.last), r2(H(m.elapsedSec)), r2(H(m.loggedSec)), r2(H(m.crewLaborSec)), r2(H(m.unloggedSec)),
          m.vaPct, m.nvanPct, m.nvaPct, m.noValuePct, r2(H(m.travelSec)), m.travelCaptured ? 'Yes' : 'No — check', r2(H(m.waitSec)), r2(H(m.exclSec)),
          maxCyc || null, m.rows, m.edited, m.auto, m.dqPct, job.status, st.name + ' v' + (job.packVersion || st.packVersion),
          job.outcome || '', (job.issues || []).join('; '), (job.conditions || []).join('; '),
          Object.entries(m.waitBy).map(([k, v]) => k + ' ' + r2(H(v))).join('; '), r2(H(m.pauseSec)),
          m.photos, m.videos, m.voices, job.gps ? job.gps.lat : null, job.gps ? job.gps.lon : null,
        ];
      }),
    });

    // Row_Extras keyed to each profile-sheet row (same order)
    sheets.push({
      name: 'Row_Extras',
      columns: [
        ['Line # (same row in ' + (profile.sheetName || 'MTS_Paste') + ')', 'num'], ['Row ID', 'text'], ['Job ID', 'text'], ['Worker ID', 'text'],
        ['Role', 'text'], ['Name', 'text'], ['Reference only', 'text'], ['WO #', 'text'], ['Op', 'text'], ['Cycle #', 'num'], ['Entry method', 'text'],
        ['Edited', 'text'], ['Auto (assisted change)', 'text'], ['Original label', 'text'], ['Duration (s)', 'num'], ['Study pack version', 'text'], ['App version', 'text'],
        ['Wait reason', 'text'], ['Media links', 'text'], ['Reminder responses', 'text'],
      ].map(([header, type]) => ({ header, type })),
      rows: ctxs.map((c, i) => [
        i + 1, c.row.id, c.job.date + '_' + c.job.code, c.job.code + '-W' + c.lane.n, c.lane.role, c.lane.name, c.lane.ref ? 'Yes' : '',
        c.job.wo, c.job.op, c.cycle, c.row.method, c.row.edited, (c.row.auto || []).join('; '), c.row.label, c.row.end == null ? null : durSec(c.row),
        st.name + ' v' + (c.job.packVersion || st.packVersion), APP_VERSION,
        c.row.waitReason || '', mediaFor(state, c.row.id), (c.row.reminders || []).map((x) => x.text + ': ' + x.resp).join('; '),
      ]),
    });

    // Media_Index — one row per photo / video / voice note
    const jobSet0 = new Set(jobIds);
    sheets.push({
      name: 'Media_Index',
      columns: [['Index name', 'text'], ['File name', 'text'], ['Kind', 'text'], ['Job ID', 'text'], ['Date', 'date'], ['Time', 'time'],
        ['Worker', 'text'], ['Task', 'text'], ['Row ID', 'text'], ['Line # in ' + (profile.sheetName || 'MTS_Paste'), 'num'], ['Caption', 'text'], ['Size (KB)', 'num']].map(([header, type]) => ({ header, type })),
      rows: liveMedia(state)
        .filter((m) => jobSet0.has(m.jobId))
        .map((m) => {
          const job = state.jobs.find((j) => j.id === m.jobId);
          const lane = job && job.lanes.find((l) => l.id === m.laneId);
          const row = state.rows.find((r) => r.id === m.rowId);
          const line = ctxs.findIndex((c) => c.row.id === m.rowId);
          return [m.name, m.file, m.kind, job ? job.date + '_' + job.code : '', excelDateFromYmd(ymd(m.t)), excelTime(m.t),
            lane ? lane.role + (lane.name ? ' - ' + lane.name : '') : '', row ? rowLabel(st, row) : (m.purpose || ''), m.rowId || '', line >= 0 ? line + 1 : null,
            m.caption || '', Math.round((m.size || 0) / 1024)];
        }),
    });

    // Notes_Log
    const jobSet = new Set(jobIds);
    sheets.push({
      name: 'Notes_Log',
      columns: [['Job ID', 'text'], ['Date', 'date'], ['Time', 'time'], ['Worker', 'text'], ['Note', 'text']].map(([header, type]) => ({ header, type })),
      rows: state.notes
        .filter((n) => jobSet.has(n.jobId))
        .sort((a, b) => a.t - b.t)
        .map((n) => {
          const job = state.jobs.find((j) => j.id === n.jobId);
          const lane = job && job.lanes.find((l) => l.id === n.laneId);
          return [job ? job.date + '_' + job.code : '', excelDateFromYmd(ymd(n.t)), excelTime(n.t), lane ? lane.role : '', n.text];
        }),
    });

    // Raw_Event_Log — never altered, every tap/edit/undo
    sheets.push({
      name: 'Raw_Event_Log',
      columns: [['When (local)', 'text'], ['Event', 'text'], ['Job ID', 'text'], ['Worker', 'text'], ['Row ID', 'text'], ['Details', 'text']].map(([header, type]) => ({ header, type })),
      rows: state.log
        .filter((e) => jobSet.has(e.jobId) || (!e.jobId && e.studyId === st.id))
        .map((e) => {
          const job = state.jobs.find((j) => j.id === e.jobId);
          const lane = job && job.lanes.find((l) => l.id === e.laneId);
          const { t, type, jobId, laneId, rowId, studyId, ...rest } = e;
          let details = JSON.stringify(rest);
          if (details.length > 32000) details = details.slice(0, 32000) + '…';
          return [ymd(t) + ' ' + fmtClock(t), type, job ? job.date + '_' + job.code : '', lane ? lane.role + ' (W' + lane.n + ')' : '', rowId || '', details];
        }),
    });

    // Mobile_Text — legacy "Task - Time - Notes" lines for today's macro
    const mt = [];
    jobs.forEach((job) =>
      job.lanes.forEach((lane) => {
        const rows = laneRows(state, job.id, lane.id);
        rows.forEach((r, i) => {
          const line = [rowLabel(st, r).replace(/ - /g, ' – '), fmt12(r.start)].concat(r.note ? [r.note.replace(/ - /g, ' – ')] : []).join(' - ');
          mt.push([job.date + '_' + job.code, lane.role + (lane.name ? ' - ' + lane.name : ''), line, i === rows.length - 1 && r.end ? fmt12(r.end) : '']);
        });
      })
    );
    sheets.push({
      name: 'Mobile_Text',
      columns: [['Job ID', 'text'], ['Worker', 'text'], ['Line (Task - Time - Notes)', 'text', 60], ['Last end time (macro asks for this)', 'text']].map(
        ([header, type, width]) => ({ header, type, width })
      ),
      rows: mt,
    });

    // Export_Info — what this file is and how it was made
    const unmatched = profile.cols.filter((c) => !FIELD_MAP.has(c.field)).map((c) => c.header);
    sheets.push({
      name: 'Export_Info',
      columns: [{ header: 'Item', type: 'text', width: 30 }, { header: 'Value', type: 'text', width: 80 }],
      rows: [
        ['App', 'Time Study Field App v' + APP_VERSION],
        ['Exported', ymd() + ' ' + fmtClock(Date.now())],
        ['Study pack', st.name + ' v' + st.packVersion],
        ['Export profile', profile.name],
        ['Main sheet', (profile.sheetName || 'MTS_Paste') + ' — paste at the first empty row of the target sheet (headers in row 1 are for reference)'],
        ['Jobs included', jobs.map((j) => j.date + '_' + j.code).join(', ')],
        ['Columns with no matching app field (left blank)', unmatched.join(', ') || 'None'],
        ['Row_Extras', 'Line # matches the same row number in the main sheet'],
        ['Raw_Event_Log', 'Every tap, edit, undo and auto-tidy, untouched'],
        ['Media_Index', 'Photos / videos / voice notes. The files are in the matching _media.zip'],
      ],
    });
    return sheets;
  }

  /** Tab-separated block for "copy to clipboard" (paste straight into Excel). */
  function profileTsv(profile, ctxs, withHeader) {
    const sheet = buildProfileSheet(profile, ctxs);
    const fmt = (v, type) => {
      if (v == null || v === '') return '';
      if (type === 'date') {
        const d = new Date(Date.UTC(1899, 11, 30) + v * DAY_MS);
        return d.getUTCFullYear() + '-' + pad2(d.getUTCMonth() + 1) + '-' + pad2(d.getUTCDate());
      }
      if (type === 'time' || type === 'dur') {
        const s = Math.round(v * 86400);
        return Math.floor(s / 3600) + ':' + pad2(Math.floor((s % 3600) / 60)) + ':' + pad2(s % 60);
      }
      return String(v).replace(/[\t\r\n]+/g, ' ');
    };
    const lines = sheet.rows.map((r) => r.map((v, i) => fmt(v, sheet.columns[i].type)).join('\t'));
    if (withHeader) lines.unshift(sheet.columns.map((c) => c.header).join('\t'));
    return lines.join('\n');
  }

  function exportFileName(state, st, observer) {
    const clean = (s) => String(s || 'Unknown').trim().replace(/[^A-Za-z0-9-]+/g, '').slice(0, 30) || 'Unknown';
    const base = 'TS_' + clean(st.name) + '_' + clean(observer) + '_' + ymd();
    const n = (state.exportNames[base] || 0) + 1;
    return { base, n, name: base + (n > 1 ? '_v' + n : '') + '.xlsx' };
  }

  // ---------- study pack (W7) and backup (P4) ----------
  function studyPack(st) {
    const { id, name, packVersion, categories, tasks, observers, roles, exclusions, talkReason, refReason, jobTypes, profiles, activeProfileId, cycleStart, tidy,
      waitReasons, outcomes, issueTags, conditions, reminders } = st;
    return {
      kind: 'time-study-pack',
      packFormat: 2,
      appVersion: APP_VERSION,
      saved: ymd() + ' ' + fmtClock(Date.now()),
      study: clone({ id, name, packVersion, categories, tasks, observers, roles, exclusions, talkReason, refReason, jobTypes, profiles, activeProfileId, cycleStart, tidy,
        waitReasons, outcomes, issueTags, conditions, reminders }),
    };
  }

  function importPack(state, pack, mode) {
    if (!pack || pack.kind !== 'time-study-pack' || !pack.study) throw new Error('This file is not a study pack.');
    const incoming = pack.study;
    const existing = state.studies.find((s) => s.id === incoming.id);
    if (existing && mode !== 'copy') {
      // keep codes that rows still use (hide them instead of deleting)
      const keep = existing.tasks.filter((t) => !incoming.tasks.some((x) => x.id === t.id)).map((t) => Object.assign(t, { hidden: true }));
      Object.assign(existing, incoming, { tasks: incoming.tasks.concat(keep), nextJobNum: existing.nextJobNum });
      upgradeStudy(existing);
      log(state, 'pack.import', { studyId: existing.id, mode: 'update', packVersion: incoming.packVersion });
      return existing;
    }
    const st = Object.assign(newStudy(), clone(incoming));
    if (existing) {
      st.id = uid('s');
      st.name = incoming.name + ' (copy)';
    }
    st.nextJobNum = 1;
    upgradeStudy(st);
    state.studies.push(st);
    log(state, 'pack.import', { studyId: st.id, mode: existing ? 'copy' : 'new', packVersion: incoming.packVersion });
    return st;
  }

  function backupObject(state) {
    return { kind: 'time-study-backup', backupFormat: 1, appVersion: APP_VERSION, saved: ymd() + ' ' + fmtClock(Date.now()), state: clone(state) };
  }

  function restoreBackup(state, backup, mode) {
    if (!backup || backup.kind !== 'time-study-backup' || !backup.state) throw new Error('This file is not a Time Study backup.');
    const b = backup.state;
    if (mode === 'replace') return upgradeState(Object.assign(emptyState(), clone(b)));
    // merge: add anything this phone does not already have (by ID)
    const mergeArr = (key) => {
      const have = new Set(state[key].map((x) => x.id));
      b[key].forEach((x) => {
        if (!have.has(x.id)) state[key].push(clone(x));
      });
    };
    if (!b.media) b.media = [];
    ['studies', 'jobs', 'rows', 'notes', 'media'].forEach(mergeArr);
    const seen = new Set(state.log.map((e) => e.t + '|' + e.type + '|' + (e.rowId || '')));
    b.log.forEach((e) => {
      if (!seen.has(e.t + '|' + e.type + '|' + (e.rowId || ''))) state.log.push(clone(e));
    });
    state.log.sort((x, y) => x.t - y.t);
    return upgradeState(state);
  }

  const api = {
    APP_VERSION, VALUES, uid, pad2, normLabel, ymd, durSec, fmtDur, fmtClock, fmt12, excelDateFromYmd, excelTime, parseCode, clone,
    defaultProfile, newStudy, emptyState, study, taskById, catById, liveRows, laneRows, openRow, rowValue, rowLabel, rowKey, keyLabel, taskKind,
    log, createJob, addLane, startTask, undoStart, backdate, stopLane, endJob, editRow, previousTask,
    buildModel, predictNext, orderedTasks, cycleStartKey, assignCycles, cycleMapForStudy, jobMetrics,
    checkJobs, applyFix, tidyAll, labelSummary, recodeLabel, recodeTask, parseWbs, applyWbs,
    FIELDS, FIELD_GROUPS, FIELD_MAP, matchHeaders, exportRows, buildProfileSheet, buildWorkbookSheets, profileTsv, exportFileName,
    studyPack, importPack, backupObject, restoreBackup,
    DEFAULT_LISTS, defaultReminders, upgradeStudy, upgradeJob, upgradeState, applyToCrew, pauseJob, resumeJob, inPause,
    mediaName, nextMediaIndex, liveMedia, mediaFor,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.TSCore = api;
})(typeof self !== 'undefined' ? self : this);
