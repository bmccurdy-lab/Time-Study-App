/*!
 * Time Study Field App — core.js
 * Version 1.0.0 · 2026-12-22 · v1.0 team release (multi-step undo, gap-free timeline edits, more settings)
 * Built on 0.3.0 · 2026-12-22 (lap timer, equipment lanes, saved routines, auto-chain).
 * Built on 0.2.0 · 2026-12-18 (Phase 2, field-ready). Data from 0.2 upgrades in place; nothing is removed.
 * The "brain" of the app with no screen code: data model, timing math,
 * NEXT prediction, cycle numbering, export check + auto-tidy, export builder.
 * Kept separate so it can be tested on a laptop without a phone.
 */
(function (root) {
  'use strict';

  const APP_VERSION = '1.0.0';
  const SCHEMA = 3;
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
      // v0.3
      equipTypes: DEFAULT_LISTS.equipTypes.slice(),
      equipStates: clone(DEFAULT_EQUIP_STATES),
      routines: [],
      chains: [],
      chainDismissed: [],
      lapAll: false,
    };
  }

  // ---------- Phase 2 lists and reminder rules (per study, travel in the study pack) ----------
  const DEFAULT_LISTS = {
    waitReasons: ['Third party', 'Material missing', 'Supervisor', 'Equipment', 'Dump truck', 'Customer', 'Other crew / welder', 'Locates', 'Job already done', 'Other'],
    outcomes: ['Completed', 'Already done on arrival', "Couldn't complete", 'Partial', 'Pulled to emergency', 'Rescheduled'],
    issueTags: ['No site check', 'Waited on 3rd party', 'Material missing', 'Shared gas/electric stand', 'Equipment', 'Customer not home', 'Locates missing', 'Paperwork / system'],
    conditions: ['Rain', 'Snow', 'Heat', 'Cold', 'Frozen ground', 'Clay', 'Sand', 'Rock', 'Concrete / blacktop', 'Tight site'],
    equipTypes: ['Excavator', 'Vac truck', 'Dump truck', 'Other equipment'],
  };
  // v0.3 equipment lanes (F2). kind: working = counts as "in use" · idle · travel · down
  const DEFAULT_EQUIP_STATES = [
    { name: 'Working', value: 'VA', kind: 'working' },
    { name: 'Idle / waiting', value: 'NVA', kind: 'idle' },
    { name: 'Travelling', value: 'NVAN', kind: 'travel' },
    { name: 'Loading / unloading', value: 'NVAN', kind: 'working' },
    { name: 'Down / repair', value: 'NVA', kind: 'down' },
  ];
  const EQUIP_KINDS = ['working', 'idle', 'travel', 'down'];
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
    if (!Array.isArray(st.equipTypes) || !st.equipTypes.length) st.equipTypes = DEFAULT_LISTS.equipTypes.slice();
    if (!Array.isArray(st.equipStates) || !st.equipStates.length) st.equipStates = clone(DEFAULT_EQUIP_STATES);
    st.equipStates.forEach((x) => {
      if (!EQUIP_KINDS.includes(x.kind)) x.kind = 'working';
      if (x.value == null) x.value = '';
    });
    if (!Array.isArray(st.routines)) st.routines = [];
    st.routines.forEach((r) => {
      if (!Array.isArray(r.steps)) r.steps = [];
      if (r.role == null) r.role = '';
    });
    if (!Array.isArray(st.chains)) st.chains = [];
    if (!Array.isArray(st.chainDismissed)) st.chainDismissed = [];
    if (st.lapAll == null) st.lapAll = false;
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
    if (job.routineId === undefined) job.routineId = null;
    (job.lanes || []).forEach((l) => {
      if (!l.kind) l.kind = 'worker';
    });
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
      if (r.equip === undefined) {
        const job = state.jobs.find((j) => j.id === r.jobId);
        const lane = job && job.lanes.find((l) => l.id === r.laneId);
        r.equip = !!(lane && lane.kind === 'equip');
      }
    });
    if ((state.schema || 1) < SCHEMA) state.migratedFrom = state.migratedFrom || 'v' + (state.appVersion || '0.1.0');
    state.schema = SCHEMA;
    return state;
  }

  /** Phone settings (this phone only, not in the study pack). v1.0 adds everything after autoSnapMin. */
  function defaultSettings() {
    return {
      bigButtons: false, sound: true, photoMaxPx: 1600, clearDays: 30, autoSnapMin: 30,
      undoSec: 10, // how long the Undo bar stays up (0 = until I close it)
      undoDepth: 20, // how many taps Undo can step back through, per job
      chainOnBack: true, // ↩ Back can set off auto-chain rules (not when coming back from Talk to IE)
      gapFill: 'prev', // Edit → Delete row: prev | next | split | none
      joinEdits: true, // Edit → changing a row's times also moves the rows touching it
      msgTime: 1, // pop-up message time multiplier (1 normal, 1.6 longer, 2.5 longest)
      vibrate: true, // short buzz on each tap and on reminders
      backdateSecs: '15,30,60', // the "started earlier" buttons
      nextCount: 3, // NEXT suggestion buttons per worker (1-3)
      autoWake: false, // keep the screen on automatically while a job is open
      textSize: 100, // % of normal
      theme: 'auto', // auto | light | dark
      snoozeMin: 5, // reminder snooze minutes
    };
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
      settings: defaultSettings(),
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
    if (t) return t.value || '';
    if (row.equip) {
      const s = equipState(st, row.label);
      return s ? s.value || '' : '';
    }
    return '';
  }
  function equipState(st, name) {
    return (st.equipStates || []).find((x) => normLabel(x.name) === normLabel(name)) || null;
  }
  const isEquip = (lane) => !!(lane && lane.kind === 'equip');
  function laneTag(lane) {
    return lane ? (isEquip(lane) ? 'E' : 'W') + lane.n : '';
  }
  function workerLanes(job) {
    return job.lanes.filter((l) => !isEquip(l));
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
    return key.slice(2);  // 'L:' free-text label or 'E:' equipment state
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
      lanes: (fields.lanes || [])
        .map((l, i) => ({ id: uid('w'), n: i + 1, kind: 'worker', role: l.role || 'Worker', name: l.name || '', ref: !!l.ref, stopped: false }))
        .concat((fields.equip || []).slice(0, 3).map((e, i) => ({ id: uid('w'), n: i + 1, kind: 'equip', role: e.type || 'Equipment', name: e.name || '', ref: false, stopped: false }))),
      routineId: fields.routineId || null,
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
      lanes: workerLanes(job).map((l) => ({ role: l.role, name: l.name, ref: l.ref })),
      equip: job.lanes.filter(isEquip).map((l) => ({ type: l.role, name: l.name })),
      routineId: job.routineId,
    };
    log(state, 'job.start', { studyId: st.id, jobId: job.id, job: clone(job) });
    return job;
  }

  function addLane(state, job, role, name, ref, kind) {
    kind = kind === 'equip' ? 'equip' : 'worker';
    const same = job.lanes.filter((l) => (l.kind || 'worker') === kind);
    if (same.length >= (kind === 'equip' ? 3 : 5)) return null;
    const lane = { id: uid('w'), n: same.reduce((m, l) => Math.max(m, l.n || 0), 0) + 1, kind, role: role || (kind === 'equip' ? 'Equipment' : 'Worker'), name: name || '', ref: kind === 'equip' ? false : !!ref, stopped: false };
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
      equip: isEquip(lane),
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
    if (!src || src.deleted || src.equip) return [];
    const made = [];
    job.lanes.forEach((lane) => {
      if (lane.id === src.laneId || lane.stopped || isEquip(lane)) return;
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
        if (isEquip(lane)) continue;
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
          .filter((l) => !l.ref && !isEquip(l))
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
        workerLanes(job).forEach((lane) => {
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
    const studied = new Set(job.lanes.filter((l) => !l.ref && !isEquip(l)).map((l) => l.id));
    const equipIds = new Set(job.lanes.filter(isEquip).map((l) => l.id));
    const rows = liveRows(state, job.id).filter((r) => !equipIds.has(r.laneId));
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
      chained: liveRows(state, job.id).filter((r) => r.method === 'auto-chain').length,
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
          if (isEquip(lane)) {
            // equipment rows carry a state, not a task code
          } else if (!r.taskId) {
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
          if (!isEquip(lane) && taskKind(st, r) !== 'lunch' && !r.excl) {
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
      .filter((r) => r.studyId === st.id && !r.taskId && r.label && !r.equip)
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
      .filter((r) => r.studyId === st.id && !r.taskId && !r.equip && normLabel(r.label) === labelKey)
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

  // =====================================================================
  // v0.3 · A2 lap timer
  // A lap is a new row of the same task, started with the Lap button, that
  // begins the instant the previous one ends. Lap numbers are worked out from
  // the rows (never stored), so Undo, edits and tidy fixes stay correct.
  // =====================================================================
  function lapNumbers(rows) {
    const m = new Map();
    for (let i = 1; i < rows.length; i++) {
      const r = rows[i];
      const p = rows[i - 1];
      if (r.method === 'lap' && rowKey(r) === rowKey(p) && p.end != null && Math.abs(p.end - r.start) <= 1000) {
        if (!m.has(p.id)) m.set(p.id, 1);
        m.set(r.id, m.get(p.id) + 1);
      }
    }
    return m;
  }
  function lapStats(rows) {
    const d = rows.filter((r) => r.end != null).map((r) => durSec(r));
    if (!d.length) return { n: 0, avg: null, min: null, max: null, total: 0 };
    const total = d.reduce((a, b) => a + b, 0);
    return { n: d.length, avg: total / d.length, min: Math.min.apply(null, d), max: Math.max.apply(null, d), total };
  }
  /** All lap runs in a job: [{ lane, key, label, rows, stats }] */
  function lapRuns(state, st, job) {
    const out = [];
    workerLanes(job).forEach((lane) => {
      const rows = laneRows(state, job.id, lane.id);
      const m = lapNumbers(rows);
      let run = null;
      rows.forEach((r) => {
        const k = m.get(r.id);
        if (k === 1) {
          run = { lane, key: rowKey(r), label: rowLabel(st, r), rows: [r] };
          out.push(run);
        } else if (k > 1 && run) run.rows.push(r);
        else run = null;
      });
    });
    out.forEach((x) => (x.stats = lapStats(x.rows)));
    return out;
  }
  /** Lap info for the running task of one worker, or null. */
  function currentLap(state, st, job, laneId) {
    const cur = openRow(state, job.id, laneId);
    if (!cur) return null;
    const rows = laneRows(state, job.id, laneId);
    const m = lapNumbers(rows);
    if (!m.has(cur.id)) return null;
    const i = rows.indexOf(cur);
    const run = [];
    for (let j = i; j >= 0 && m.has(rows[j].id); j--) {
      run.unshift(rows[j]);
      if (m.get(rows[j].id) === 1) break;
    }
    return Object.assign({ lap: m.get(cur.id) }, lapStats(run));
  }
  function lapTask(state, job, laneId) {
    const cur = openRow(state, job.id, laneId);
    const lane = job.lanes.find((l) => l.id === laneId);
    if (!cur || isEquip(lane) || job.paused) return null;
    return startTask(state, job, laneId, cur.taskId ? { taskId: cur.taskId } : { label: cur.label }, 'lap', { allowSame: true, desc: cur.desc, excl: cur.excl });
  }
  function lapText(runs) {
    return runs
      .filter((x) => x.stats.n)
      .map((x) => `${x.lane.role} · ${x.label}: ${x.stats.n} laps, avg ${fmtDur(x.stats.avg)}, best ${fmtDur(x.stats.min)}, worst ${fmtDur(x.stats.max)}`)
      .join('; ');
  }

  // =====================================================================
  // v0.3 · S4 saved routines
  // A routine is an ordered list of task keys. Each worker lane that follows
  // it shows "step X of N" and the next step becomes the first NEXT button.
  // =====================================================================
  function collapseKeys(rows) {
    const out = [];
    rows.forEach((r) => {
      if (r.method === 'talk') return;
      const k = rowKey(r);
      if (out[out.length - 1] !== k) out.push(k);
    });
    return out;
  }
  function routineById(st, id) {
    return (st.routines || []).find((r) => r.id === id) || null;
  }
  function routineFor(st, job, lane) {
    if (!job.routineId || !lane || isEquip(lane) || lane.ref) return null;
    const r = routineById(st, job.routineId);
    if (!r || !r.steps.length) return null;
    if (r.role && r.role !== lane.role) return null;
    return r;
  }
  /** { routine, done, n, next, skipped[] } — done = steps reached so far (the running one counts). */
  function routineProgress(state, st, job, laneId) {
    const lane = job.lanes.find((l) => l.id === laneId);
    const r = routineFor(st, job, lane);
    if (!r) return null;
    const keys = collapseKeys(laneRows(state, job.id, laneId));
    const steps = r.steps;
    let p = 0;
    const skipped = [];
    keys.forEach((k) => {
      if (p < steps.length && k === steps[p]) {
        p++;
        return;
      }
      // a step done a little out of order: look up to 3 steps ahead and count the jumped ones as skipped
      for (let j = p + 1; j < Math.min(steps.length, p + 4); j++) {
        if (steps[j] === k) {
          for (let x = p; x < j; x++) skipped.push(steps[x]);
          p = j + 1;
          return;
        }
      }
    });
    return { routine: r, done: p, n: steps.length, next: p < steps.length ? steps[p] : null, skipped };
  }
  function routineFromLane(state, st, job, laneId, name) {
    const lane = job.lanes.find((l) => l.id === laneId);
    const rows = laneRows(state, job.id, laneId).filter((r) => !r.excl || r.excl === (st.refReason || ''));
    const steps = collapseKeys(rows).slice(0, 40);
    const r = { id: uid('rt'), name: name || 'Routine from ' + job.code, role: lane ? lane.role : '', steps };
    st.routines.push(r);
    log(state, 'routine.create', { studyId: st.id, jobId: job.id, laneId, routine: clone(r), from: 'job' });
    return r;
  }
  function routineText(state, st, job) {
    return workerLanes(job)
      .map((lane) => {
        const p = routineProgress(state, st, job, lane.id);
        if (!p) return '';
        return `${lane.role}${lane.name ? ' ' + lane.name : ''} ${p.done}/${p.n}` + (p.skipped.length ? ` (skipped ${p.skipped.map((k) => keyLabel(st, k)).join(', ')})` : '');
      })
      .filter(Boolean)
      .join('; ');
  }

  // =====================================================================
  // v0.3 · S7 auto-chain rules
  // rule = { id, on, role ('' = any worker), when: 'starts'|'ends', key,
  //          targetRole ('*crew' = all other workers, a role, or an equipment type),
  //          doKey ('T:task' / 'L:label' for workers, 'E:state' for equipment) }
  // Only approved rules run. A chain only changes OTHER lanes, never the one tapped,
  // runs one level deep (no chains of chains) and every row it makes is marked auto.
  // =====================================================================
  function chainText(st, r) {
    const tgt = r.targetRole === '*crew' ? 'all other crew' : r.targetRole || '?';
    return `${r.role || 'Any worker'} ${r.when === 'ends' ? 'finishes' : 'starts'} ${keyLabel(st, r.key) || '?'} → ${tgt}: ${keyLabel(st, r.doKey) || '?'}`;
  }
  function chainSig(r) {
    return [r.role || '', r.when || 'starts', r.key, r.targetRole, r.doKey].join('\u0001');
  }
  function runChains(state, job, row, prev) {
    const st = study(state, job.studyId);
    const src = job.lanes.find((l) => l.id === row.laneId);
    const made = [];
    const rules = [];
    if (!st || !src || isEquip(src) || job.paused) return made;
    (st.chains || []).forEach((rule) => {
      if (!rule.on || !rule.key || !rule.doKey || !rule.targetRole) return;
      if (rule.role && rule.role !== src.role) return;
      const hit = rule.when === 'ends' ? prev && rowKey(prev) === rule.key : rowKey(row) === rule.key;
      if (!hit) return;
      job.lanes.forEach((lane) => {
        if (lane.id === src.id || lane.stopped) return;
        const eq = isEquip(lane);
        if (rule.targetRole === '*crew' ? eq : lane.role !== rule.targetRole) return;
        if (rule.doKey.startsWith('E:') !== eq) return;
        if (made.some((id) => (state.rows.find((x) => x.id === id) || {}).laneId === lane.id)) return; // one change per lane per tap
        const spec = rule.doKey.startsWith('T:') ? { taskId: rule.doKey.slice(2) } : { label: rule.doKey.slice(2) };
        if (spec.taskId && !taskById(st, spec.taskId)) return;
        const cur = openRow(state, job.id, lane.id);
        if (cur && (spec.taskId ? cur.taskId === spec.taskId : !cur.taskId && normLabel(cur.label) === normLabel(spec.label))) return;
        const at = cur ? Math.max(row.start, cur.start + 1000) : row.start;
        const res = startTask(state, job, lane.id, spec, 'auto-chain', { at, allowSame: true });
        if (res.row) {
          res.row.auto = ['auto-chain'];
          res.row.chainRule = rule.id;
          made.push(res.row.id);
          rules.push(rule.id);
        }
      });
    });
    if (made.length) log(state, 'chain.apply', { studyId: job.studyId, jobId: job.id, laneId: src.id, rowId: row.id, rowIds: made, rules });
    return made;
  }
  /** Rules the data suggests: worker A starts X and, within 20 s, lane B starts Y — at least 3 times and 70% of the time. */
  function suggestChains(state, st) {
    const SRC = new Set(['pad', 'next', 'next-alt', 'new']);
    const TGT = new Set(['pad', 'next', 'next-alt', 'new', 'state', 'crew']);
    const trig = {};
    const pair = {};
    const meta = {};
    const SEP = '\u0002';
    state.jobs
      .filter((j) => j.studyId === st.id)
      .forEach((job) => {
        const rows = liveRows(state, job.id);
        workerLanes(job).forEach((a) => {
          const others = job.lanes.filter((l) => l.id !== a.id);
          if (!others.length) return;
          rows
            .filter((r) => r.laneId === a.id && SRC.has(r.method) && !r.excl)
            .forEach((r) => {
              const tk = a.role + SEP + rowKey(r);
              trig[tk] = (trig[tk] || 0) + 1;
              const seen = new Set();
              others.forEach((b) => {
                if (seen.has(b.role)) return;
                const s = rows
                  .filter((x) => x.laneId === b.id && TGT.has(x.method) && !x.excl && x.start >= r.start - 2000 && x.start <= r.start + 20000)
                  .sort((x, y) => x.start - y.start)[0];
                if (!s) return;
                seen.add(b.role);
                const doKey = isEquip(b) ? 'E:' + s.label : rowKey(s);
                const pk = tk + SEP + b.role + SEP + doKey;
                pair[pk] = (pair[pk] || 0) + 1;
                meta[pk] = { role: a.role, when: 'starts', key: rowKey(r), targetRole: b.role, doKey, trig: tk };
              });
            });
        });
      });
    const have = new Set((st.chains || []).map(chainSig));
    const dismissed = new Set(st.chainDismissed || []);
    return Object.keys(pair)
      .map((pk) => Object.assign({}, meta[pk], { n: pair[pk], of: trig[meta[pk].trig] }))
      .filter((x) => x.n >= 3 && x.n / x.of >= 0.7)
      .map((x) => Object.assign(x, { sig: chainSig(x) }))
      .filter((x) => !have.has(x.sig) && !dismissed.has(x.sig))
      .sort((a, b) => b.n - a.n)
      .slice(0, 6);
  }

  // =====================================================================
  // v0.3 · F2 equipment lanes
  // =====================================================================
  function equipSummary(state, st, job, now) {
    return job.lanes.filter(isEquip).map((lane) => {
      let total = 0;
      let working = 0;
      let idle = 0;
      let down = 0;
      let travel = 0;
      const by = {};
      const waitBy = {};
      laneRows(state, job.id, lane.id).forEach((r) => {
        const d = durSec(r, now);
        const s = equipState(st, r.label);
        const kind = s ? s.kind : /idle|wait/i.test(r.label) ? 'idle' : 'working';
        total += d;
        by[r.label] = (by[r.label] || 0) + d;
        if (kind === 'working') working += d;
        else if (kind === 'idle') {
          idle += d;
          const w = r.waitReason || '(no reason)';
          waitBy[w] = (waitBy[w] || 0) + d;
        } else if (kind === 'down') down += d;
        else travel += d;
      });
      return { lane, total, working, idle, down, travel, by, waitBy, usePct: total ? Math.round((1000 * working) / total) / 10 : 0 };
    });
  }
  function equipText(list) {
    const h = (s) => (Math.round((s / 3600) * 100) / 100).toFixed(2);
    return list
      .filter((e) => e.total)
      .map((e) => {
        const waits = Object.entries(e.waitBy).map(([k, v]) => k + ' ' + h(v) + ' h').join(', ');
        return `${e.lane.role}${e.lane.name ? ' ' + e.lane.name : ''}: ${h(e.total)} h logged, ${e.usePct}% working, idle ${h(e.idle)} h${waits ? ' (' + waits + ')' : ''}${e.down ? ', down ' + h(e.down) + ' h' : ''}`;
      })
      .join('; ');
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
    ['laneId', 'Worker ID / lane', 2, 'text', (c) => (c.lane ? c.job.code + '-' + laneTag(c.lane) : '')],
    ['role', 'Role', 2, 'text', (c) => (c.lane ? c.lane.role : '')],
    ['name', 'Name (optional)', 2, 'text', (c) => (c.lane ? c.lane.name : '')],
    ['refOnly', 'Reference-only flag', 2, 'text', (c) => (c.lane && c.lane.ref ? 'Yes' : '')],
    ['durMin', 'Duration (decimal minutes)', 3, 'num2', (c) => (c.row.end == null ? null : Math.round((durSec(c.row) / 60) * 100) / 100)],
    ['durSec', 'Duration (seconds)', 3, 'num', (c) => (c.row.end == null ? null : durSec(c.row))],
    ['sinceStart', 'Elapsed since job start', 3, 'dur', (c) => (c.metrics.first == null ? null : (secOf(c.row.start) - secOf(c.metrics.first)) / 86400)],
    ['cycle', 'Cycle #', 3, 'num', (c) => c.cycle || null],
    ['waitReason', 'Wait reason', 3, 'text', (c) => c.row.waitReason || ''],
    ['lap', 'Lap #', 3, 'num', (c) => c.lap || null],
    ['routine', 'Routine', 1, 'text', (c) => (c.routine ? c.routine.name : '')],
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
    lap: ['lap', 'lap #', 'lap number'],
    routine: ['routine'],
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
      workerLanes(job).forEach((lane) => {
        const rows = laneRows(state, job.id, lane.id);
        const laps = lapNumbers(rows);
        const routine = routineFor(st, job, lane);
        rows.forEach((row) => {
          const task = taskById(st, row.taskId);
          out.push({ state, st, job, lane, row, task, cat: task ? catById(st, task.catId) : null, metrics, cycle: cyc.map.get(row.id) || null, lap: laps.get(row.id) || null, routine });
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
        ['Routine', 'text'], ['Routine progress', 'text'], ['Laps', 'text'], ['Auto-chained rows', 'num'],
        ['Equipment', 'text'], ['Equipment logged hrs', 'num2'], ['Equipment working hrs', 'num2'], ['Equipment idle + down hrs', 'num2'],
      ].map(([header, type]) => ({ header, type })),
      rows: jobs.map((job) => {
        const m = jobMetrics(state, job);
        const eq = equipSummary(state, st, job);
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
          (routineById(st, job.routineId) || {}).name || '', routineText(state, st, job), lapText(lapRuns(state, st, job)), m.chained,
          equipText(eq), eq.length ? r2(H(eq.reduce((a, e) => a + e.total, 0))) : null, eq.length ? r2(H(eq.reduce((a, e) => a + e.working, 0))) : null,
          eq.length ? r2(H(eq.reduce((a, e) => a + e.idle + e.down, 0))) : null,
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
        ['Lap #', 'num'], ['Routine', 'text'], ['Auto-chain rule', 'text'],
      ].map(([header, type]) => ({ header, type })),
      rows: ctxs.map((c, i) => [
        i + 1, c.row.id, c.job.date + '_' + c.job.code, c.job.code + '-' + laneTag(c.lane), c.lane.role, c.lane.name, c.lane.ref ? 'Yes' : '',
        c.job.wo, c.job.op, c.cycle, c.row.method, c.row.edited, (c.row.auto || []).join('; '), c.row.label, c.row.end == null ? null : durSec(c.row),
        st.name + ' v' + (c.job.packVersion || st.packVersion), APP_VERSION,
        c.row.waitReason || '', mediaFor(state, c.row.id), (c.row.reminders || []).map((x) => x.text + ': ' + x.resp).join('; '),
        c.lap, c.routine ? c.routine.name : '', c.row.chainRule ? chainText(st, (st.chains || []).find((r) => r.id === c.row.chainRule) || { key: '', doKey: '' }) : '',
      ]),
    });
    // Equipment_Log — equipment lanes (kept out of the labor sheet so crew labor hours stay correct)
    const eqRows = [];
    jobs.forEach((job) =>
      job.lanes.filter(isEquip).forEach((lane) =>
        laneRows(state, job.id, lane.id).forEach((r) => {
          const s = equipState(st, r.label);
          eqRows.push([job.date + '_' + job.code, excelDateFromYmd(job.date), lane.role, lane.name, job.code + '-' + laneTag(lane), r.label, rowValue(st, r), s ? s.kind : '',
            excelTime(r.start), excelTime(r.end), r.end == null ? null : durSec(r) / 86400, r.end == null ? null : Math.round((durSec(r) / 60) * 100) / 100,
            r.waitReason || '', r.desc || '', r.note || '', r.method, (r.auto || []).join('; '), r.edited || '', mediaFor(state, r.id), r.id]);
        })
      )
    );
    sheets.push({
      name: 'Equipment_Log',
      columns: [['Job ID', 'text'], ['Date', 'date'], ['Equipment', 'text'], ['Unit / name', 'text'], ['Equipment ID', 'text'], ['State', 'text'], ['Value', 'text'], ['State type', 'text'],
        ['Start Time', 'time'], ['End Time', 'time'], ['Duration', 'dur'], ['Duration (min)', 'num2'], ['Wait reason', 'text'], ['Description', 'text'], ['Notes', 'text'],
        ['Entry method', 'text'], ['Auto', 'text'], ['Edited', 'text'], ['Media links', 'text'], ['Row ID', 'text']].map(([header, type]) => ({ header, type })),
      rows: eqRows,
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
          return [ymd(t) + ' ' + fmtClock(t), type, job ? job.date + '_' + job.code : '', lane ? lane.role + ' (' + laneTag(lane) + ')' : '', rowId || '', details];
        }),
    });

    // Mobile_Text — legacy "Task - Time - Notes" lines for today's macro
    const mt = [];
    jobs.forEach((job) =>
      workerLanes(job).forEach((lane) => {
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
        ['Equipment_Log', 'Equipment lanes (working / idle / travelling…). Not in the main sheet, so crew labor hours are unchanged'],
        ['Lap #, Routine, Auto-chain', 'Row_Extras columns. Rows started by an auto-chain rule are marked "auto-chain" in Auto'],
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
      waitReasons, outcomes, issueTags, conditions, reminders, equipTypes, equipStates, routines, chains, chainDismissed, lapAll } = st;
    return {
      kind: 'time-study-pack',
      packFormat: 3,
      appVersion: APP_VERSION,
      saved: ymd() + ' ' + fmtClock(Date.now()),
      study: clone({ id, name, packVersion, categories, tasks, observers, roles, exclusions, talkReason, refReason, jobTypes, profiles, activeProfileId, cycleStart, tidy,
        waitReasons, outcomes, issueTags, conditions, reminders, equipTypes, equipStates, routines, chains, chainDismissed, lapAll }),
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

  // =====================================================================
  // v1.0 · gap-free timeline edits
  // Every change goes through editRow (flagged "edited", before/after in the raw log).
  // Time inside a Pause all window is never filled.
  // =====================================================================
  function pausesBetween(job, a, b) {
    if (a == null || b == null || b <= a) return [];
    return (job && job.pauses ? job.pauses : []).filter((p) => p.start < b && p.end > a);
  }
  function laneNeighbors(state, row) {
    const rows = laneRows(state, row.jobId, row.laneId).filter((r) => r.id !== row.id);
    const prev = rows.filter((r) => r.start < row.start || (r.start === row.start && r.id < row.id)).pop() || null;
    const next = rows.find((r) => r.start > row.start || (r.start === row.start && r.id > row.id)) || null;
    return { prev, next };
  }
  /** Gaps and overlaps between rows of one lane: [{a, b, sec, kind: 'gap'|'overlap'|'paused', prevId, nextId}] */
  function laneGaps(state, job, laneId) {
    const rows = laneRows(state, job.id, laneId);
    const out = [];
    for (let i = 0; i < rows.length - 1; i++) {
      const r = rows[i];
      const n = rows[i + 1];
      if (r.end == null) continue;
      const sec = secOf(n.start) - secOf(r.end);
      if (sec >= 1) out.push({ a: r.end, b: n.start, sec, kind: pausesBetween(job, r.end, n.start).length ? 'paused' : 'gap', prevId: r.id, nextId: n.id });
      else if (sec <= -1) out.push({ a: n.start, b: r.end, sec: -sec, kind: 'overlap', prevId: r.id, nextId: n.id });
    }
    return out;
  }
  /**
   * Delete a row and (optionally) fill the time it leaves behind.
   * fill: 'prev' (row before runs longer) | 'next' (row after starts earlier) | 'split' (meet in the middle) | 'none'
   * Returns { fill: what was actually done, changed: [rowIds] }.
   */
  function deleteRowFill(state, row, fill) {
    const job = state.jobs.find((j) => j.id === row.jobId);
    const { prev, next } = laneNeighbors(state, row);
    const before = clone(row);
    const wasOpen = row.end == null;
    const gs = prev && prev.end != null ? Math.min(prev.end, row.start) : row.start; // where the hole starts
    const ge = next ? next.start : row.end; // where it ends (null = row was still running)
    row.deleted = 'user';
    if (row.end == null) row.end = Date.now();
    log(state, 'row.delete', { studyId: row.studyId, jobId: row.jobId, laneId: row.laneId, rowId: row.id, before, fill });
    let mode = fill || 'none';
    if (mode === 'prev' && !prev) mode = next ? 'next' : 'none';
    if (mode === 'next' && !next) mode = prev ? 'prev' : 'none';
    if (mode === 'split' && !(prev && next)) mode = prev ? 'prev' : next ? 'next' : 'none';
    const changed = [];
    const pz = ge == null ? [] : pausesBetween(job, gs, ge);
    const setEnd = (r, v, why) => {
      if (r.end === v) return;
      editRow(state, r, { end: v }, why);
      r.auto = (r.auto || []).concat('filled gap (row deleted)');
      changed.push(r.id);
    };
    const setStart = (r, v, why) => {
      if (r.start === v) return;
      editRow(state, r, { start: v }, why);
      r.auto = (r.auto || []).concat('filled gap (row deleted)');
      changed.push(r.id);
    };
    if (mode === 'prev') {
      if (wasOpen && !next && job && job.status === 'active') {
        // the running row was deleted: the row before keeps running
        setEnd(prev, null, 'running again (row after deleted)');
        const lane = job.lanes.find((l) => l.id === prev.laneId);
        if (lane) lane.stopped = false;
      } else {
        const to = pz.length ? Math.max(prev.end, Math.min.apply(null, pz.map((p) => p.start))) : ge;
        if (to != null && to > prev.start) setEnd(prev, to, 'time edited (gap filled)');
      }
    } else if (mode === 'next') {
      const from = pz.length ? Math.min(next.start, Math.max.apply(null, pz.map((p) => p.end))) : gs;
      if (next.end == null || from < next.end) setStart(next, from, 'time edited (gap filled)');
    } else if (mode === 'split') {
      if (pz.length) {
        setEnd(prev, Math.max(prev.end, Math.min.apply(null, pz.map((p) => p.start))), 'time edited (gap filled)');
        setStart(next, Math.min(next.start, Math.max.apply(null, pz.map((p) => p.end))), 'time edited (gap filled)');
      } else {
        const m = Math.round((gs + ge) / 2000) * 1000;
        setEnd(prev, Math.max(m, prev.start + 1000), 'time edited (gap split)');
        setStart(next, Math.max(m, prev.start + 1000), 'time edited (gap split)');
      }
    }
    if (wasOpen && job && job.status === 'active' && !(mode === 'prev' && changed.length && prev && prev.end == null)) {
      const lane = job.lanes.find((l) => l.id === row.laneId);
      if (lane && !openRow(state, job.id, lane.id)) lane.stopped = true;
    }
    return { fill: mode, changed };
  }
  /** Can this row (new or edited times) be joined to its neighbours? Returns an error message or ''. */
  function joinCheck(state, cand) {
    const rows = laneRows(state, cand.jobId, cand.laneId).filter((r) => r.id !== cand.id);
    const prev = rows.filter((r) => r.start < cand.start).pop() || null;
    const next = rows.find((r) => r.start >= cand.start) || null;
    if (cand.end == null) {
      if (next) return 'A running row must be the last row for this worker.';
      if (prev && prev.end == null) return 'This worker already has a running row.';
      return '';
    }
    const container = prev && (prev.end == null || prev.end > cand.end) ? prev : null;
    if (container && next && next.start < cand.end) return 'This row would overlap two rows. Make it shorter or delete a row first.';
    if (next && next.end != null && cand.end >= next.end - 999) return 'This row would cover the whole next row. Delete that row first, or make this one shorter.';
    if (prev && !container && cand.start <= prev.start + 999) return 'This row would cover the whole row before it. Delete that row first, or start this one later.';
    return '';
  }
  /**
   * Make the rows around this one meet it exactly (no gap, no overlap). If the row sits inside
   * a longer row, that row is split around it (an inserted row). Pauses are never filled.
   * Call joinCheck first. Returns [changed or new rowIds].
   */
  function joinRow(state, row) {
    const job = state.jobs.find((j) => j.id === row.jobId);
    const rows = laneRows(state, row.jobId, row.laneId).filter((r) => r.id !== row.id);
    const prev = rows.filter((r) => r.start < row.start).pop() || null;
    const next = rows.find((r) => r.start >= row.start) || null;
    const changed = [];
    if (prev && row.end != null && (prev.end == null || prev.end > row.end)) {
      // inserted inside a longer row: split that row around this one
      const tail = Object.assign(clone(prev), {
        id: uid('r'), start: row.end, end: prev.end, method: 'split (row inserted)', edited: 'split around inserted row',
        auto: ['split around inserted row'], deleted: null, reminders: [], chainRule: undefined,
      });
      editRow(state, prev, { end: row.start }, 'split around inserted row');
      state.rows.push(tail);
      log(state, 'row.add', { studyId: tail.studyId, jobId: tail.jobId, laneId: tail.laneId, rowId: tail.id, after: clone(tail), why: 'split around inserted row' });
      changed.push(prev.id, tail.id);
      return changed;
    }
    if (prev && prev.end != null && prev.end !== row.start) {
      const overlap = prev.end > row.start;
      if (overlap || !pausesBetween(job, prev.end, row.start).length) {
        editRow(state, prev, { end: row.start }, 'time edited (joined)');
        changed.push(prev.id);
      }
    }
    if (next && row.end != null && next.start !== row.end) {
      const overlap = next.start < row.end;
      if (overlap || !pausesBetween(job, row.end, next.start).length) {
        editRow(state, next, { start: row.end }, 'time edited (joined)');
        changed.push(next.id);
      }
    }
    return changed;
  }
  /** Close every gap in one lane by stretching the row before it (skips pauses). Returns the number closed. */
  function closeGaps(state, job, laneId) {
    let n = 0;
    laneGaps(state, job, laneId).forEach((g) => {
      if (g.kind !== 'gap') return;
      const r = state.rows.find((x) => x.id === g.prevId);
      if (!r || r.deleted) return;
      editRow(state, r, { end: g.b }, 'time edited (gap closed)');
      r.auto = (r.auto || []).concat('filled gap');
      n++;
    });
    if (n) log(state, 'lane.closeGaps', { studyId: job.studyId, jobId: job.id, laneId, count: n });
    return n;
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
    // v0.3
    DEFAULT_EQUIP_STATES, EQUIP_KINDS, equipState, isEquip, laneTag, workerLanes,
    lapNumbers, lapStats, lapRuns, currentLap, lapTask, lapText,
    collapseKeys, routineById, routineFor, routineProgress, routineFromLane, routineText,
    chainText, chainSig, runChains, suggestChains, equipSummary, equipText,
    // v1.0
    defaultSettings, pausesBetween, laneNeighbors, laneGaps, deleteRowFill, joinCheck, joinRow, closeGaps,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.TSCore = api;
})(typeof self !== 'undefined' ? self : this);
