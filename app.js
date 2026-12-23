/*!
 * Time Study Field App — app.js
 * Version 1.0.0 · 2026-12-22 · v1.0 team release
 * New in 1.0: multi-step Undo (header Undo button + longer, adjustable Undo bar), ↩ Back can set off auto-chain
 * rules, gap-free timeline edits (fill the hole when a row is deleted, keep touching rows joined, insert a row
 * inside a longer one, close gaps, gap/overlap markers), phone-safe icons, and a much bigger Settings screen
 * (undo time and depth, message time, vibration, started-earlier buttons, NEXT count, text size, theme,
 * keep screen on, snooze minutes, edit defaults).
 * New in 0.3: 🔁 lap timer (A2), equipment lanes (F2), saved routines (S4), auto-chain rules (S7),
 * pre-update on-phone backup, media clean-up when a study or job is deleted.
 * New in 0.2 (2026-12-18): photos / video / voice, reminders, job wrap-up (outcome, issues, conditions),
 * apply-to-crew, pause / resume, GPS, pocket lock, big-button mode, on-phone auto-backups,
 * media zip export, copy-from-v0.1. v0.1 data is never changed (separate storage).
 * Screens and buttons. All the timing/export logic lives in core.js.
 * Data never leaves the phone except when YOU export, share or back up.
 */
(function () {
  'use strict';
  const C = window.TSCore;
  const VERSION = C.APP_VERSION;
  const LS_KEY = 'tsfa2.state';
  const DB_NAME = 'time-study-field-app-v2';
  const V1_LS_KEY = 'tsfa.state.v1';
  const V1_DB_NAME = 'time-study-field-app';
  const $app = document.getElementById('app');
  const $modal = document.getElementById('modal');
  const $toast = document.getElementById('toast');

  let S = C.emptyState();
  let view = { name: 'home' };
  const ui = {
    selLane: {}, padCat: 'all', undoStack: [], undoUntil: 0, wakeWanted: false, wakeLock: null,
    exportJobIds: null, installEvt: null, profileId: null, lastIssues: [], swWaiting: null,
    reminderQueue: [], snoozed: [], fired: {}, legacy: null, locked: false, mediaZip: null, audio: null, rec: null,
    draftEquip: null, chainSug: [], upgradedFrom: null,
  };
  // taps that may set off an auto-chain rule (never Talk, Lap, crew, resume or another chain).
  // v1.0: ↩ Back also counts (Settings → chainOnBack), except when it only ends a Talk to IE.
  const CHAIN_METHODS = new Set(['pad', 'next', 'next-alt', 'new', 'state']);
  const EQ_KIND = { working: 'Counts as working', idle: 'Idle / waiting', travel: 'Travelling', down: 'Down / broken' };
  let modelCache = null;

  const esc = (v) =>
    String(v == null ? '' : v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const isStandalone = () => window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;
  const isIOS = () => /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const isPhone = () => /android|iphone|ipad|ipod/i.test(navigator.userAgent) || isIOS();
  const clean = (s) => String(s || '').trim().replace(/[^A-Za-z0-9-]+/g, '').slice(0, 30) || 'Study';

  // =====================================================================
  // Storage: IndexedDB (main) + localStorage mirror (crash fallback)
  // =====================================================================
  const Store = {
    db: null, pending: null, busy: false,
    async init() {
      try {
        this.db = await new Promise((res, rej) => {
          const r = indexedDB.open(DB_NAME, 1);
          r.onupgradeneeded = () => {
            r.result.createObjectStore('kv');
            r.result.createObjectStore('blobs');
            r.result.createObjectStore('snaps');
          };
          r.onsuccess = () => res(r.result);
          r.onerror = () => rej(r.error);
        });
      } catch (e) {
        this.db = null;
      }
    },
    async read() {
      let a = null;
      let b = null;
      try {
        const raw = localStorage.getItem(LS_KEY);
        if (raw) a = JSON.parse(raw);
      } catch (e) { /* ignore */ }
      if (this.db) {
        try {
          const raw = await new Promise((res, rej) => {
            const q = this.db.transaction('kv', 'readonly').objectStore('kv').get('state');
            q.onsuccess = () => res(q.result);
            q.onerror = () => rej(q.error);
          });
          if (raw) b = JSON.parse(raw);
        } catch (e) { /* ignore */ }
      }
      if (a && b) return (a.seq || 0) >= (b.seq || 0) ? a : b;
      return a || b;
    },
    write(json) {
      this.pending = json;
      if (!this.busy) this.flush();
    },
    async flush() {
      this.busy = true;
      while (this.pending) {
        const json = this.pending;
        this.pending = null;
        try {
          await new Promise((res, rej) => {
            const tx = this.db.transaction('kv', 'readwrite');
            tx.objectStore('kv').put(json, 'state');
            tx.oncomplete = res;
            tx.onerror = () => rej(tx.error);
            tx.onabort = () => rej(tx.error);
          });
        } catch (e) {
          saveFailed(e);
        }
      }
      this.busy = false;
      setSaveState('saved');
    },
    // generic helpers for the media and snapshot stores
    tx(store, mode, fn) {
      return new Promise((res, rej) => {
        if (!this.db) return rej(new Error('Phone database not available'));
        const t = this.db.transaction(store, mode);
        const os = t.objectStore(store);
        let out;
        const q = fn(os);
        if (q) q.onsuccess = () => (out = q.result);
        t.oncomplete = () => res(out);
        t.onerror = () => rej(t.error);
        t.onabort = () => rej(t.error || new Error('aborted'));
      });
    },
    putBlob(id, blob) { return this.tx('blobs', 'readwrite', (os) => os.put(blob, id)); },
    getBlob(id) { return this.tx('blobs', 'readonly', (os) => os.get(id)); },
    delBlob(id) { return this.tx('blobs', 'readwrite', (os) => os.delete(id)); },
    clearBlobs() { return this.tx('blobs', 'readwrite', (os) => os.clear()); },
    putSnap(key, json) { return this.tx('snaps', 'readwrite', (os) => os.put(json, key)); },
    getSnap(key) { return this.tx('snaps', 'readonly', (os) => os.get(key)); },
    snapKeys() { return this.tx('snaps', 'readonly', (os) => os.getAllKeys()); },
    delSnap(key) { return this.tx('snaps', 'readwrite', (os) => os.delete(key)); },
  };

  /** Read (never change) data saved by v0.1 on this phone. */
  async function readLegacy() {
    let a = null;
    let b = null;
    try {
      const raw = localStorage.getItem(V1_LS_KEY);
      if (raw) a = JSON.parse(raw);
    } catch (e) { /* ignore */ }
    try {
      b = await new Promise((res) => {
        let created = false;
        const r = indexedDB.open(V1_DB_NAME);
        r.onupgradeneeded = (e) => {
          created = true; // did not exist: cancel so we never create an empty v0.1 database
          try { e.target.transaction.abort(); } catch (x) { /* ignore */ }
        };
        r.onerror = () => res(null);
        r.onsuccess = () => {
          const db = r.result;
          if (created || !db.objectStoreNames.contains('kv')) { db.close(); return res(null); }
          const q = db.transaction('kv', 'readonly').objectStore('kv').get('state');
          q.onsuccess = () => { db.close(); try { res(q.result ? JSON.parse(q.result) : null); } catch (x) { res(null); } };
          q.onerror = () => { db.close(); res(null); };
        };
      });
    } catch (e) { b = null; }
    const pick = a && b ? ((a.seq || 0) >= (b.seq || 0) ? a : b) : a || b;
    return pick && pick.studies && pick.studies.length ? pick : null;
  }

  /** On-phone auto-backup (keeps the last 6). Protects against mistakes, not a lost phone. */
  async function snapshot(why) {
    if (!Store.db) return;
    try {
      const key = C.ymd() + ' ' + C.fmtClock(Date.now()) + ' · ' + (why || 'auto');
      await Store.putSnap(key, JSON.stringify(S));
      const keys = (await Store.snapKeys()).sort();
      while (keys.length > 6) await Store.delSnap(keys.shift());
      S.lastSnapshotAt = Date.now();
      save();
    } catch (e) { /* ignore */ }
  }

  function save() {
    S.seq = (S.seq || 0) + 1;
    S.savedAt = Date.now();
    S.appVersion = VERSION;
    modelCache = null;
    let json;
    try {
      json = JSON.stringify(S);
    } catch (e) {
      saveFailed(e);
      return;
    }
    let mirrored = false;
    if (json.length < 2500000) {
      try {
        localStorage.setItem(LS_KEY, json);
        mirrored = true;
      } catch (e) { /* full */ }
    }
    if (!mirrored) {
      try { localStorage.removeItem(LS_KEY); } catch (e) { /* ignore */ }
    }
    if (!Store.db && !mirrored) {
      saveFailed();
      return;
    }
    if (Store.db) {
      setSaveState('saving');
      Store.write(json);
    } else setSaveState('saved');
  }

  let saveFailShown = 0;
  function saveFailed() {
    setSaveState('error');
    if (Date.now() - saveFailShown > 30000) {
      saveFailShown = Date.now();
      alert('Could not save to the phone. Storage may be full.\n\nExport your jobs and save a backup now, then clear old exported jobs.');
    }
  }
  function setSaveState(s) {
    const el = document.getElementById('saveDot');
    if (!el) return;
    el.className = 'save ' + s;
    el.textContent = s === 'saved' ? 'Saved ✓' : s === 'saving' ? 'Saving…' : 'Not saved!';
  }

  // =====================================================================
  // Small UI helpers
  // =====================================================================
  let toastTimer = null;
  function toast(msg, ms) {
    $toast.textContent = msg;
    $toast.className = 'show';
    clearTimeout(toastTimer);
    const f = Math.min(4, Math.max(0.5, Number(S.settings && S.settings.msgTime) || 1));
    toastTimer = setTimeout(() => ($toast.className = ''), (ms || 2600) * (ms && ms >= 15000 ? 1 : f));
  }
  function openModal(html) {
    $modal.innerHTML = `<div class="overlay" data-act="modalBg"><div class="sheet" role="dialog" aria-modal="true">${html}</div></div>`;
    const f = $modal.querySelector('[autofocus]');
    if (f) setTimeout(() => f.focus(), 50);
  }
  function closeModal() {
    $modal.innerHTML = '';
  }
  function go(name, params) {
    view = Object.assign({ name }, params || {});
    closeModal();
    render();
    window.scrollTo(0, 0);
  }
  function feedback(laneId) {
    try { if (navigator.vibrate && S.settings.vibrate !== false) navigator.vibrate(30); } catch (e) { /* ignore */ }
    requestAnimationFrame(() => {
      const el = document.querySelector(`[data-lane-card="${laneId}"]`);
      if (el) {
        el.classList.remove('flash');
        void el.offsetWidth;
        el.classList.add('flash');
      }
    });
  }
  function getJob(id) {
    return S.jobs.find((j) => j.id === id) || null;
  }
  function getModel(st) {
    if (!modelCache || modelCache.studyId !== st.id) {
      modelCache = { studyId: st.id, model: C.buildModel(S, st), cycles: C.cycleMapForStudy(S, st) };
    }
    return modelCache;
  }
  function valClass(v) {
    return v === 'VA' ? 'v-va' : v === 'NVAN' ? 'v-nvan' : v === 'NVA' ? 'v-nva' : 'v-none';
  }
  function markPackDirty(st) {
    st.packDirty = true;
  }
  function bytesText(n) {
    return n > 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB';
  }
  function pickFile(accept, cb) {
    const inp = document.createElement('input');
    inp.type = 'file';
    inp.accept = accept;
    inp.onchange = () => {
      const f = inp.files && inp.files[0];
      if (!f) return;
      const r = new FileReader();
      r.onload = () => cb(String(r.result), f.name);
      r.readAsText(f);
    };
    inp.click();
  }
  /** Share sheet on phones (OneDrive / Outlook / Teams); download elsewhere. Must be called from a tap. */
  function saveBlob(blob, name) {
    let file = null;
    try { file = new File([blob], name, { type: blob.type }); } catch (e) { /* old browser */ }
    if (file && isPhone() && navigator.canShare && navigator.canShare({ files: [file] })) {
      return navigator
        .share({ files: [file], title: name })
        .then(() => 'shared')
        .catch((e) => (e && e.name === 'AbortError' ? 'cancelled' : download()));
    }
    return Promise.resolve(download());
    function download() {
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = name;
      document.body.appendChild(a);
      a.click();
      setTimeout(() => {
        URL.revokeObjectURL(url);
        a.remove();
      }, 5000);
      return 'downloaded';
    }
  }
  function parseClock(str, baseTs) {
    const m = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(String(str || '').trim());
    if (!m) return null;
    const d = new Date(baseTs);
    d.setHours(+m[1], +m[2], +(m[3] || 0), 0);
    return d.getTime();
  }
  function baseTsForJob(job) {
    const [y, mo, d] = job.date.split('-').map(Number);
    return new Date(y, mo - 1, d, 12, 0, 0).getTime();
  }

  // =====================================================================
  // Phase 2 helpers: media, reminders, sound, chips
  // =====================================================================
  function laneName(job, laneId) {
    const l = job && job.lanes.find((x) => x.id === laneId);
    return l ? l.role + (l.name ? ' · ' + l.name : '') : '';
  }
  function currentRowFor(job, laneId) {
    return C.openRow(S, job.id, laneId) || C.laneRows(S, job.id, laneId).slice(-1)[0] || null;
  }
  function extOf(name, mime, def) {
    const m = /\.([A-Za-z0-9]{2,5})$/.exec(String(name || ''));
    if (m) return m[1].toLowerCase();
    if (/jpeg|jpg/.test(mime)) return 'jpg';
    if (/png/.test(mime)) return 'png';
    if (/quicktime/.test(mime)) return 'mov';
    if (/mp4/.test(mime)) return 'mp4';
    if (/webm/.test(mime)) return 'webm';
    return def;
  }
  function shrinkPhoto(file, maxPx) {
    return new Promise((res, rej) => {
      if (!maxPx) return res(file);
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => {
        const w = img.naturalWidth;
        const h = img.naturalHeight;
        const k = Math.min(1, maxPx / Math.max(w, h));
        const c = document.createElement('canvas');
        c.width = Math.max(1, Math.round(w * k));
        c.height = Math.max(1, Math.round(h * k));
        c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
        URL.revokeObjectURL(url);
        c.toBlob((b) => (b ? res(b) : rej(new Error('could not shrink'))), 'image/jpeg', 0.82);
      };
      img.onerror = () => {
        URL.revokeObjectURL(url);
        rej(new Error('could not read image'));
      };
      img.src = url;
    });
  }
  /** Photo / video from the camera (must be called straight from a tap). */
  function captureFile(kind, ctx, fromGallery) {
    const inp = document.createElement('input');
    inp.type = 'file';
    inp.accept = kind === 'photo' ? 'image/*' : 'video/*';
    if (!fromGallery) inp.setAttribute('capture', 'environment');
    inp.style.display = 'none';
    document.body.appendChild(inp);
    inp.onchange = async () => {
      const f = inp.files && inp.files[0];
      inp.remove();
      if (!f) return;
      let blob = f;
      let ext = extOf(f.name, f.type, kind === 'photo' ? 'jpg' : 'mp4');
      if (kind === 'photo') {
        try {
          blob = await shrinkPhoto(f, Number(S.settings.photoMaxPx) || 0);
          if (blob !== f) ext = 'jpg';
        } catch (e) {
          blob = f;
        }
      }
      await addMedia(kind, blob, ext, ctx);
    };
    inp.click();
  }
  async function addMedia(kind, blob, ext, ctx) {
    const job = getJob(ctx.jobId);
    if (!job) return;
    const st = C.study(S, job.studyId);
    const row = ctx.rowId ? S.rows.find((r) => r.id === ctx.rowId) : ctx.laneId ? currentRowFor(job, ctx.laneId) : null;
    const n = C.nextMediaIndex(S, job, kind);
    const name = C.mediaName(job, kind, n);
    const m = {
      id: C.uid('f'), jobId: job.id, studyId: job.studyId, laneId: row ? row.laneId : ctx.laneId || null, rowId: row ? row.id : null,
      kind, n, name, file: name + '.' + ext, mime: blob.type || '', size: blob.size, t: Date.now(), caption: ctx.caption || '', purpose: ctx.purpose || '', deleted: null,
    };
    try {
      await Store.putBlob(m.id, blob);
    } catch (e) {
      return alert('Could not save the ' + kind + ' on the phone. Storage may be full — export and clear old jobs.');
    }
    S.media.push(m);
    C.log(S, 'media.add', { studyId: job.studyId, jobId: job.id, laneId: m.laneId, rowId: m.rowId, name: m.name, kind, size: m.size, purpose: m.purpose });
    if (ctx.reminder) answerReminder(ctx.reminder, kind + ' ' + m.name);
    save();
    render();
    toast('Saved ' + m.name + (row ? ' → ' + laneName(job, row.laneId) + ' · ' + C.rowLabel(st, row) : ''), 3500);
    if (kind === 'video' && blob.size > 60 * 1048576) setTimeout(() => toast('That video is large (' + bytesText(blob.size) + '). Short clips keep the phone fast.', 4500), 3600);
  }
  /** Voice note with the phone microphone (MediaRecorder). */
  async function startVoice(ctx) {
    if (ui.rec) return;
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia || !window.MediaRecorder) {
      return alert('Voice recording is not supported here. Tip: use Note and the 🎤 on your keyboard to dictate instead.');
    }
    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch (e) {
      return alert('The app was not allowed to use the microphone. Allow it in the phone settings, or dictate a Note instead.');
    }
    const types = ['audio/mp4', 'audio/webm;codecs=opus', 'audio/webm', 'audio/aac'];
    const mime = types.find((t) => MediaRecorder.isTypeSupported && MediaRecorder.isTypeSupported(t)) || '';
    let rec;
    try {
      rec = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
    } catch (e) {
      stream.getTracks().forEach((t) => t.stop());
      return alert('Could not start recording on this phone.');
    }
    const chunks = [];
    rec.ondataavailable = (e) => e.data && e.data.size && chunks.push(e.data);
    rec.onstop = async () => {
      stream.getTracks().forEach((t) => t.stop());
      const type = rec.mimeType || mime || 'audio/webm';
      const blob = new Blob(chunks, { type });
      const cancelled = ui.rec && ui.rec.cancel;
      ui.rec = null;
      closeModal();
      if (cancelled) return toast('Recording discarded.');
      if (!blob.size) return toast('Nothing was recorded.');
      await addMedia('voice', blob, /mp4|aac/.test(type) ? 'm4a' : 'webm', ctx);
    };
    rec.start(1000);
    const max = ctx.max || 120;
    ui.rec = { rec, start: Date.now(), max, cancel: false };
    C.log(S, 'voice.start', { jobId: ctx.jobId, laneId: ctx.laneId || null, purpose: ctx.purpose || '' });
    openModal(`<h2>🎤 Recording <span class="rec-dot"></span> <span data-since="${ui.rec.start}">0:00</span></h2>
      <p class="muted">${esc(ctx.purpose || 'Voice note')} · stops by itself after ${max} s. Timing keeps running.</p>
      <div class="row"><button class="btn primary big" data-act="voiceStop">■ Stop and save</button><button class="btn" data-act="voiceCancel">Discard</button></div>`);
  }

  // ----- sound + vibration for reminders -----
  function unlockAudio() {
    if (ui.audio || !S.settings.sound) return;
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (AC) ui.audio = new AC();
    } catch (e) { /* ignore */ }
  }
  function alertBeep() {
    if (S.settings.sound && ui.audio) {
      try {
        const ctx = ui.audio;
        if (ctx.state === 'suspended') ctx.resume();
        [0, 0.22].forEach((d) => {
          const o = ctx.createOscillator();
          const g = ctx.createGain();
          o.frequency.value = 880;
          g.gain.setValueAtTime(0.0001, ctx.currentTime + d);
          g.gain.exponentialRampToValueAtTime(0.35, ctx.currentTime + d + 0.02);
          g.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + d + 0.18);
          o.connect(g);
          g.connect(ctx.destination);
          o.start(ctx.currentTime + d);
          o.stop(ctx.currentTime + d + 0.2);
        });
      } catch (e) { /* ignore */ }
    }
    try { if (navigator.vibrate && S.settings.vibrate !== false) navigator.vibrate([150, 80, 150]); } catch (e) { /* ignore */ }
  }

  // ----- reminders (Section 9) -----
  const WHEN = { jobStart: 'Job starts', taskStart: 'A task starts', taskEnd: 'A task ends', waitOver: 'A wait runs past', noTap: 'No tap on a worker for', every: 'Every' };
  const ASK = { checklist: 'Checklist + photo', photo: 'Ask for a photo', waitReason: 'Ask the wait reason', confirm: 'Still on the same task?', backup: 'Auto-backup + battery check' };
  function ruleById(st, id) {
    return (st.reminders || []).find((r) => r.id === id) || null;
  }
  function queueReminder(rule, job, laneId, rowId, key) {
    const k = key || rule.id + '|' + (rowId || job.id);
    if (ui.fired[k]) return;
    ui.fired[k] = Date.now();
    const row = rowId ? S.rows.find((r) => r.id === rowId) : null;
    if (row && (row.reminders || []).some((x) => x.rule === rule.id) && rule.when !== 'noTap') return; // answered before a reload
    ui.reminderQueue.push({ key: k, ruleId: rule.id, jobId: job.id, laneId, rowId, at: Date.now() });
    C.log(S, 'reminder.show', { studyId: job.studyId, jobId: job.id, laneId, rowId, text: rule.text });
    alertBeep();
    if (!ui.locked && view.name === 'live') render();
  }
  function rulesFor(st, when) {
    return (st.reminders || []).filter((r) => r.on && r.when === when);
  }
  function onTaskStarted(job, row, prev) {
    const st = C.study(S, job.studyId);
    // one prompt per rule per job within 2 minutes, so a whole crew changing task together asks only once
    const once = (r) => {
      const k = r.id + '|' + job.id;
      ui.ruleLast = ui.ruleLast || {};
      if (ui.ruleLast[k] && Date.now() - ui.ruleLast[k] < 120000) return false;
      ui.ruleLast[k] = Date.now();
      return true;
    };
    rulesFor(st, 'taskStart').forEach((r) => r.taskId && r.taskId === row.taskId && once(r) && queueReminder(r, job, row.laneId, row.id));
    if (prev) rulesFor(st, 'taskEnd').forEach((r) => r.taskId && r.taskId === prev.taskId && once(r) && queueReminder(r, job, row.laneId, row.id, r.id + '|' + prev.id));
  }
  let lastEvery = Date.now();
  function checkReminders() {
    const now = Date.now();
    // snoozed items come back
    ui.snoozed = ui.snoozed.filter((s) => {
      if (s.until > now) return true;
      ui.reminderQueue.push(s.item);
      alertBeep();
      if (!ui.locked && view.name === 'live') render();
      return false;
    });
    const active = S.jobs.filter((j) => j.status === 'active' && !j.paused);
    if (!active.length) return;
    active.forEach((job) => {
      const st = C.study(S, job.studyId);
      if (!st) return;
      job.lanes.forEach((lane) => {
        const r = C.openRow(S, job.id, lane.id);
        if (!r) return;
        const sec = (now - r.start) / 1000;
        rulesFor(st, 'waitOver').forEach((rule) => {
          const match = rule.taskId ? r.taskId === rule.taskId : C.taskKind(st, r) === 'wait';
          if (match && !r.waitReason && sec >= (rule.minutes || 5) * 60) queueReminder(rule, job, lane.id, r.id);
        });
        rulesFor(st, 'noTap').forEach((rule) => {
            if (lane.kind === 'equip') return; // machines can sit on one state for a long time
          const step = (rule.minutes || 10) * 60;
          if (sec >= step && !lane.ref) queueReminder(rule, job, lane.id, r.id, rule.id + '|' + r.id + '|' + Math.floor(sec / step));
        });
      });
    });
    const every = rulesFor(C.study(S, active[0].studyId) || {}, 'every')[0];
    if (every && now - lastEvery >= (every.minutes || 30) * 60000) {
      lastEvery = now;
      snapshot('every ' + (every.minutes || 30) + ' min').then(() => toast('Auto-backup saved on this phone.'));
      if (navigator.getBattery) {
        navigator.getBattery().then((b) => {
          if (b && b.level <= 0.2 && !b.charging) {
            alertBeep();
            toast('Battery at ' + Math.round(b.level * 100) + '%. Save a backup file and plug in if you can.', 6000);
          }
        }).catch(() => {});
      }
    }
  }
  function answerReminder(item, resp) {
    ui.reminderQueue = ui.reminderQueue.filter((q) => q !== item && q.key !== item.key);
    const job = getJob(item.jobId);
    const st = job && C.study(S, job.studyId);
    const rule = st && ruleById(st, item.ruleId);
    const row = item.rowId ? S.rows.find((r) => r.id === item.rowId) : null;
    if (row) row.reminders = (row.reminders || []).concat({ t: Date.now(), rule: item.ruleId, text: rule ? rule.text : '', resp });
    C.log(S, 'reminder.answer', { studyId: job && job.studyId, jobId: item.jobId, laneId: item.laneId, rowId: item.rowId, text: rule ? rule.text : '', resp });
    save();
  }
  function reminderBanner(job, st) {
    const item = ui.reminderQueue.find((q) => q.jobId === job.id);
    if (!item) return '';
    const rule = ruleById(st, item.ruleId);
    if (!rule) {
      ui.reminderQueue = ui.reminderQueue.filter((q) => q !== item);
      return '';
    }
    const row = item.rowId ? S.rows.find((r) => r.id === item.rowId) : null;
    const more = ui.reminderQueue.filter((q) => q.jobId === job.id).length - 1;
    const ctxText = row ? laneName(job, row.laneId) + ' · ' + C.rowLabel(st, row) : job.code;
    let actions = '';
    if (rule.ask === 'photo' || rule.ask === 'checklist') actions += `<button class="btn primary" data-act="remPhoto">📷 Take photo</button>`;
    if (rule.ask === 'checklist') actions += `<button class="btn" data-act="remAnswer" data-resp="done">✓ Done</button>`;
    if (rule.ask === 'waitReason') actions += `<div class="chipset">${st.waitReasons.map((w) => `<button class="chip" data-act="remWait" data-v="${esc(w)}">${esc(w)}</button>`).join('')}</div>`;
    if (rule.ask === 'confirm') actions += `<button class="btn primary" data-act="remAnswer" data-resp="yes, same task">Yes, same task</button><button class="btn" data-act="remChange">Change task</button>`;
    actions += `<button class="btn small ghost" data-act="remSnooze">Snooze ${esc(snoozeMin())} min</button>`;
    if (rule.ask !== 'confirm') actions += `<button class="btn small ghost" data-act="remAnswer" data-resp="skipped">Skip</button>`;
    actions += `<button class="btn small ghost" data-act="remOff">Turn off</button>`;
    return `<div class="reminder" role="alert"><div class="rem-head">🔔 <b>${esc(rule.text)}</b>${more > 0 ? ` <span class="tag">+${more} more</span>` : ''}</div>
      <div class="muted rem-ctx">${esc(ctxText)}</div><div class="row small-gap">${actions}</div></div>`;
  }
  function chipsHtml(list, selected, act, jobId) {
    const sel = Array.isArray(selected) ? selected : [selected];
    return `<div class="chipset">${list
      .map((v) => `<button class="chip ${sel.includes(v) ? 'on' : ''}" data-act="${act}" data-v="${esc(v)}" data-job="${jobId || ''}">${esc(v)}</button>`)
      .join('')}</div>`;
  }
  function gpsText(g) {
    if (!g) return '';
    return `📍 ${g.lat.toFixed(5)}, ${g.lon.toFixed(5)} (±${g.acc} m) · <a href="https://www.google.com/maps/search/?api=1&query=${g.lat},${g.lon}" target="_blank" rel="noopener">Open in Maps</a>`;
  }
  function getGps() {
    return new Promise((res, rej) => {
      if (!navigator.geolocation) return rej(new Error('Location is not available on this phone.'));
      navigator.geolocation.getCurrentPosition(
        (p) => res({ lat: Math.round(p.coords.latitude * 1e6) / 1e6, lon: Math.round(p.coords.longitude * 1e6) / 1e6, acc: Math.round(p.coords.accuracy || 0), t: Date.now() }),
        (e) => rej(new Error(e && e.code === 1 ? 'Location permission was not given.' : 'Could not get a GPS fix. Try again outside.')),
        { enableHighAccuracy: true, timeout: 20000, maximumAge: 60000 }
      );
    });
  }
  async function deleteJobMedia(jobIds) {
    const ids = new Set(jobIds);
    const gone = S.media.filter((m) => ids.has(m.jobId));
    for (const m of gone) {
      try { await Store.delBlob(m.id); } catch (e) { /* ignore */ }
    }
    S.media = S.media.filter((m) => !ids.has(m.jobId));
  }
  // object URLs for thumbnails (freed on every render)
  let mediaUrls = [];
  async function hydrateMedia() {
    const els = document.querySelectorAll('[data-thumb]');
    for (const el of els) {
      try {
        const b = await Store.getBlob(el.dataset.thumb);
        if (!b) continue;
        const u = URL.createObjectURL(b);
        mediaUrls.push(u);
        el.src = u;
      } catch (e) { /* ignore */ }
    }
  }

  // =====================================================================
  // Shared pieces
  // =====================================================================
  function header(title, sub, back) {
    return `<header class="bar">
      ${back ? `<button class="icon" data-act="go" data-to="${esc(back)}" aria-label="Back">‹</button>` : '<span class="logo">⏱</span>'}
      <div class="grow"><div class="title">${esc(title)}</div>${sub ? `<div class="sub">${esc(sub)}</div>` : ''}</div>
      <span id="saveDot" class="save saved">Saved ✓</span>
    </header>`;
  }
  function footer() {
    return `<footer class="foot">Time Study Field App v${VERSION} · data stays on this phone until you export
      ${ui.swWaiting ? '<br><button class="btn small primary" data-act="applyUpdate">Update ready — tap to load the new version</button>' : ''}</footer>`;
  }
  function installBanner() {
    if (isStandalone()) return '';
    if (isIOS()) {
      return `<section class="card warn"><b>Install this app first (iPhone)</b>
        <ol class="tight"><li>Tap the <b>Share</b> button in Safari.</li><li>Tap <b>Add to Home Screen</b>, then <b>Add</b>.</li><li>Open it from the new icon.</li></ol>
        <p class="muted">Why: in a normal Safari tab, the phone can delete this website's data after 7 days without use. The installed app keeps its own storage.</p></section>`;
    }
    return `<section class="card warn"><b>Install this app for offline use</b>
      ${ui.installEvt ? '<p><button class="btn primary" data-act="install">Install app</button></p>' : '<p>Chrome menu <b>⋮</b> → <b>Install app</b> (or <b>Add to Home screen</b>).</p>'}
      <p class="muted">Running in a browser tab works, but the installed app is safer for your data and opens without signal.</p></section>`;
  }
  function crewBriefingHtml() {
    return `<div class="briefing">
      <h2>Quick note for the crew</h2>
      <p><b>What I'm doing:</b> timing the steps of today's job.</p>
      <p><b>What we study:</b> the process, not the person. We're looking for waiting, extra trips, missing material and paperwork that slow the job down.</p>
      <p><b>What gets written down:</b> each step, its start and end time, and your role (for example "GLW"). Names are optional.</p>
      <p><b>How it's used:</b> combined with other jobs into a study summary to find fixes.</p>
      <p><b>What I need from you:</b> just work the way you normally would. If you talk to me, I'll mark that time so it doesn't count against the job.</p>
      <p>Questions at any time — just ask.</p>
    </div>`;
  }

  // =====================================================================
  // HOME
  // =====================================================================
  function scrHome() {
    const st = C.study(S);
    let h = header('Time Study', 'Field app · v' + VERSION);
    h += installBanner();
    if (ui.legacy && !S.legacyImported) {
      const L = ui.legacy;
      h += `<section class="card hi"><b>Data from v0.1 found on this phone</b>
        <p>${L.studies.length} stud${L.studies.length === 1 ? 'y' : 'ies'} and ${(L.jobs || []).length} job${(L.jobs || []).length === 1 ? '' : 's'}. Copy them into this version? The v0.1 app keeps its own copy, untouched.</p>
        <div class="row"><button class="btn primary" data-act="legacyCopy">Copy into this app</button><button class="btn" data-act="legacyLater">Not now</button></div></section>`;
    }
    if (!S.studies.length) {
      h += `<section class="card"><h2>Welcome</h2>
        <p>Start by creating a <b>study</b>. A study holds its own task list, settings and export columns. You can start timing right away in <b>open mode</b> and build the task list after a day or two.</p>
        <label>Study name<input id="newStudyName" placeholder="e.g., Riser change study 2027" autocomplete="off"></label>
        <div class="row"><button class="btn primary" data-act="createStudy">Create study</button><button class="btn" data-act="loadPack">Load a study pack file</button></div>
        <p class="muted">Moving from another phone? <button class="link" data-act="go" data-to="backup">Restore a backup</button></p></section>`;
      return h + `<section class="card"><button class="btn block" data-act="go" data-to="help">How to use this app (5 min)</button></section>` + footer();
    }
    const activeTasks = st.tasks.filter((t) => !t.hidden).length;
    h += `<section class="card"><label>Current study<select data-chg="pickStudy">${S.studies
      .map((s) => `<option value="${s.id}" ${s.id === st.id ? 'selected' : ''}>${esc(s.name)} · pack v${s.packVersion}</option>`)
      .join('')}</select></label>
      <p class="muted">${activeTasks ? `${activeTasks} task codes in ${st.categories.length} categories.` : '<b>Open mode</b> — no task codes yet. Name steps as you go, then build the task list in Study setup.'}</p></section>`;

    const active = S.jobs.filter((j) => j.status === 'active');
    active.forEach((j) => {
      h += `<section class="card hi"><div class="row between"><div><b>Job in progress: ${esc(j.code)}</b><div class="muted">${esc(j.location || 'No address')} · ${esc(j.date)}</div></div>
        <button class="btn primary" data-act="openJob" data-job="${j.id}">Resume</button></div></section>`;
    });

    const wrapPending = S.jobs.filter((j) => j.status === 'ended' && !j.outcome && !j.exportedAt);
    if (wrapPending.length) {
      h += `<section class="card"><b>${wrapPending.length} job${wrapPending.length > 1 ? 's need' : ' needs'} a wrap-up</b> (outcome, issues).
        <div class="row">${wrapPending.slice(0, 4).map((j) => `<button class="btn small" data-act="go" data-to="wrapup" data-job="${j.id}">${esc(j.code)}</button>`).join('')}</div></section>`;
    }
    const old = oldExportedJobs();
    if (old.length) {
      h += `<section class="card"><b>${old.length} exported job${old.length > 1 ? 's are' : ' is'} older than ${S.settings.clearDays} days.</b>
        <p class="muted">Clearing them keeps addresses and photos off the phone. They are already in your Excel exports.</p>
        <button class="btn small" data-act="clearOld">Clear old exported jobs</button></section>`;
    }
    const unexported = S.jobs.filter((j) => j.status === 'ended' && !j.exportedAt);
    if (unexported.length) {
      h += `<section class="card warn"><b>${unexported.length} finished job${unexported.length > 1 ? 's' : ''} not exported yet.</b>
        <p class="muted">Export to Excel and save to OneDrive or Teams so the data is safe off the phone.</p>
        <button class="btn primary" data-act="go" data-to="export">Export now</button></section>`;
    }
    const lastB = S.lastBackupAt ? C.ymd(S.lastBackupAt) + ' ' + C.fmtClock(S.lastBackupAt).slice(0, 5) : 'never';
    h += `<nav class="grid">
      <button class="tile primary" data-act="go" data-to="newjob"><span>▶️</span>Start a new job</button>
      <button class="tile" data-act="go" data-to="export"><span>📤</span>Export to Excel</button>
      <button class="tile" data-act="go" data-to="study"><span>📝</span>Study setup<small>task list · lists · pack</small></button>
      <button class="tile" data-act="go" data-to="jobs"><span>🗂️</span>Jobs<small>${S.jobs.filter((j) => j.studyId === st.id).length} in this study</small></button>
      <button class="tile" data-act="go" data-to="backup"><span>💾</span>Backup &amp; restore<small>last: ${esc(lastB)}</small></button>
      <button class="tile" data-act="go" data-to="help"><span>❓</span>How to use</button>
      <button class="tile" data-act="go" data-to="settings"><span>⚙️</span>Settings<small>undo · text size · sound · photos</small></button>
    </nav>`;
    const size = (localStorage.getItem(LS_KEY) || JSON.stringify(S)).length;
    h += `<p class="muted center">Using about ${bytesText(size)} on this phone.</p>`;
    return h + footer();
  }

  // =====================================================================
  // NEW JOB (job card) — smart defaults carry over from the last job
  // =====================================================================
  function scrNewJob() {
    const st = C.study(S);
    if (!st) return go('home'), null;
    const last = S.last && S.last.studyId === st.id ? S.last : S.last || {};
    const lanes = ui.draftLanes || (last.lanes && last.lanes.length ? C.clone(last.lanes) : [{ role: st.roles[0] || 'Worker', name: '', ref: false }]);
    ui.draftLanes = lanes;
    const equip = ui.draftEquip || (ui.draftEquip = last.equip && last.equip.length ? C.clone(last.equip) : []);
    const roleOpts = (sel) =>
      Array.from(new Set(st.roles.concat(sel ? [sel] : [])))
        .map((r) => `<option ${r === sel ? 'selected' : ''}>${esc(r)}</option>`)
        .join('');
    const dj = ui.draftJob || (ui.draftJob = { date: C.ymd(), observer: last.observer || '', location: '', wo: '', op: '', jobType: last.jobType || st.jobTypes[0] || '', area: last.area || '', routineId: last.routineId && C.routineById(st, last.routineId) ? last.routineId : '' });
    const fld = (f, extra) => `data-chg="draftField" data-f="${f}" value="${esc(dj[f])}" ${extra || ''}`;
    let h = header('New job', st.name, 'home');
    h += `<section class="card">
      <div class="two"><label>Date<input type="date" id="j_date" ${fld('date')}></label>
      <label>Observer<input id="j_obs" list="obsList" ${fld('observer', 'placeholder="Your name" autocomplete="off"')}></label></div>
      <datalist id="obsList">${st.observers.map((o) => `<option value="${esc(o)}">`).join('')}</datalist>
      <label>Location / address<input id="j_loc" ${fld('location', 'placeholder="e.g., 123 Main St, City" autocomplete="off"')}></label>
      <div class="two"><label>WO #<input id="j_wo" ${fld('wo', 'inputmode="numeric" autocomplete="off"')}></label><label>Op<input id="j_op" ${fld('op', 'autocomplete="off"')}></label></div>
      <div class="two"><label>Job type<select id="j_type" data-chg="draftField" data-f="jobType">${st.jobTypes.map((t) => `<option ${t === dj.jobType ? 'selected' : ''}>${esc(t)}</option>`).join('')}</select></label>
      <label>Service center / area<input id="j_area" ${fld('area', 'autocomplete="off"')}></label></div>
      <div class="row"><button class="btn small" data-act="draftGps">📍 ${dj.gps ? 'Update GPS' : 'Capture GPS'}</button><span class="muted">${dj.gps ? gpsText(dj.gps) : 'Optional · saves map coordinates (no internet needed)'}</span></div>
      <label>Conditions (tap any)</label>${chipsHtml(st.conditions, dj.conditions || [], 'draftCond')}
    </section>
    <section class="card"><h3>Crew (up to 5 lanes)</h3>
      <p class="muted">Roles drive the analysis. Names are optional. Tick “reference only” for people you are not studying (rows export with the exclusion reason).</p>
      ${lanes
        .map(
          (l, i) => `<div class="lane-edit">
        <span class="lane-n">${i + 1}</span>
        <select data-chg="draftRole" data-i="${i}">${roleOpts(l.role)}</select>
        <input data-chg="draftName" data-i="${i}" value="${esc(l.name)}" placeholder="Name (optional)" autocomplete="off">
        <label class="check"><input type="checkbox" data-chg="draftRef" data-i="${i}" ${l.ref ? 'checked' : ''}>ref only</label>
        ${lanes.length > 1 ? `<button class="icon small" data-act="draftDel" data-i="${i}" aria-label="Remove">✕</button>` : ''}
      </div>`
        )
        .join('')}
      ${lanes.length < 5 ? '<button class="btn small" data-act="draftAdd">+ Add worker</button>' : ''}
    </section>
    <section class="card"><h3>Equipment (optional, up to 3)</h3>
      <p class="muted">Time an excavator, vac truck or dump truck like a worker: one tap on Working, Idle or Travelling. Kept out of crew labor hours; exported to its own Equipment_Log sheet.</p>
      ${equip
        .map(
          (e, i) => `<div class="lane-edit"><span class="lane-n eq">E${i + 1}</span>
        <select data-chg="draftEqType" data-i="${i}">${Array.from(new Set(st.equipTypes.concat(e.type ? [e.type] : []))).map((t) => `<option ${t === e.type ? 'selected' : ''}>${esc(t)}</option>`).join('')}</select>
        <input data-chg="draftEqName" data-i="${i}" value="${esc(e.name)}" placeholder="Unit # (optional)" autocomplete="off">
        <button class="icon small" data-act="draftEqDel" data-i="${i}" aria-label="Remove">✕</button></div>`
        )
        .join('')}
      ${equip.length < 3 ? '<button class="btn small" data-act="draftEqAdd">+ Add equipment</button>' : ''}
    </section>
    ${st.routines.length ? `<section class="card"><h3>Routine (optional)</h3>
      <label>Follow a saved routine<select id="j_routine" data-chg="draftField" data-f="routineId"><option value="">None</option>${st.routines
        .map((r) => `<option value="${r.id}" ${r.id === dj.routineId ? 'selected' : ''}>${esc(r.name)} · ${r.steps.length} steps${r.role ? ' · ' + esc(r.role) : ''}</option>`)
        .join('')}</select></label>
      <p class="muted">Each worker shows “step 4 of 9” and the next step becomes the NEXT button. It never starts a task by itself.</p></section>` : ''}
    <section class="card"><button class="btn block" data-act="briefing">Show crew briefing card</button>
      <button class="btn block primary big" data-act="startJob">Start job</button>
      <p class="muted">The clock for each worker starts on the first task you tap.</p></section>`;
    return h + footer();
  }

  // =====================================================================
  // LIVE JOB — lanes, NEXT buttons, task pad
  // =====================================================================
  function backTarget(job, lane) {
    const rows = C.laneRows(S, job.id, lane.id);
    const cur = rows[rows.length - 1];
    if (!cur) return null;
    if (cur.method === 'talk' && rows.length > 1) return rows[rows.length - 2];
    return C.previousTask(S, job, lane.id);
  }

  function scrLive() {
    const job = getJob(view.jobId);
    if (!job) return go('home'), null;
    if (job.status !== 'active') return go('edit', { jobId: job.id }), null;
    const st = C.study(S, job.studyId);
    if (!ui.selLane[job.id] || !job.lanes.some((l) => l.id === ui.selLane[job.id])) ui.selLane[job.id] = job.lanes[0].id;
    const selId = ui.selLane[job.id];
    const sel = job.lanes.find((l) => l.id === selId);
    const mc = getModel(st);
    const m = C.jobMetrics(S, job);

    let h = `<div class="topstick"><header class="bar live">
      <button class="icon" data-act="go" data-to="home" aria-label="Home">⌂</button>
      <div class="grow"><div class="title">${esc(job.location || job.code)}</div>
      <div class="sub">${esc(job.code)}${job.wo ? ' · WO ' + esc(job.wo) : ''} · ${m.first ? `elapsed <span data-since="${m.first}">0:00</span>` : 'not started'}</div></div>
      <span id="saveDot" class="save saved">Saved ✓</span>
      ${undoList(job.id).length && !undoBarOn(job.id) ? `<button class="icon txt" data-act="undo" aria-label="Undo last tap" title="Undo last tap">Undo<sup>${undoList(job.id).length}</sup></button>` : ''}
      <button class="icon ${ui.wakeWanted ? 'on' : ''}" data-act="wake" aria-label="Keep screen on" title="Keep screen on">☀️</button>
    </header>`;

    const top = undoBarOn(job.id) ? undoTop(job.id) : null;
    if (top) {
      const r = S.rows.find((x) => x.id === top.rowId);
      if (r && !r.deleted) {
        const n = undoList(job.id).length;
        const timed = isFinite(ui.undoUntil);
        h += `<div id="undoBar" class="undo"><div class="undo-top"><span class="what">${r.method === 'lap' ? 'New lap' : 'Started'} <b>${esc(laneName(job, r.laneId))} → ${esc(C.rowLabel(st, r))}</b>${top.chainIds && top.chainIds.length ? ` <span class="tag hi">+${top.chainIds.length} auto-chain</span>` : ''}${top.crewIds && top.crewIds.length ? ` <span class="tag hi">+${top.crewIds.length} crew</span>` : ''}</span>
          <button class="btn small ghost undo-x" data-act="undoHide" aria-label="Hide the undo bar" title="Hide (Undo stays in the top bar)">✕</button></div>
          <button class="btn small undo-btn" data-act="undo">Undo${n > 1 ? ` <small>(${n})</small>` : ''}</button>
          <span class="muted">Started earlier:</span>
          ${backdateList().map((x) => `<button class="btn small" data-act="backdate" data-s="${x}">${x < 60 || x % 60 ? x + 's' : x / 60 + 'm'}</button>`).join('')}
          ${C.workerLanes(job).length > 1 && !r.equip && !(top.crewIds && top.crewIds.length) ? '<button class="btn small crew" data-act="crew">👥 Same for all crew</button>' : ''}
          ${timed ? '<span class="undo-left" aria-hidden="true"><span id="undoLeft"></span></span>' : ''}</div>`;
      }
    }

    if (job.paused) {
      h += `<div class="pausebar">⏸ <b>Paused</b> (${esc(job.paused.reason)}) · <span data-since="${job.paused.start}">0:00</span>
        <button class="btn small primary" data-act="resume">▶ Resume all</button></div>`;
    }
    h += reminderBanner(job, st);
    h += '</div><section class="lanes">';
    job.lanes.forEach((lane) => {
      if (lane.kind === 'equip') {
        h += equipLaneHtml(job, st, lane, selId);
        return;
      }
      const cur = C.openRow(S, job.id, lane.id);
      const rows = C.laneRows(S, job.id, lane.id);
      const last = rows[rows.length - 1];
      const curKey = cur ? C.rowKey(cur) : last ? C.rowKey(last) : null;
      const val = cur ? C.rowValue(st, cur) : '';
      const nNext = Math.min(3, Math.max(1, Number(S.settings.nextCount) || 3));
      let preds = C.predictNext(st, mc.model, lane.role, curKey, nNext);
      const rp = C.routineProgress(S, st, job, lane.id);
      if (rp && rp.next && rp.next !== curKey) {
        preds = [{ key: rp.next, pct: null, src: 'routine', step: rp.done + 1, n: rp.n }].concat(preds.filter((p) => p.key !== rp.next)).slice(0, nNext);
      }
      const lapInfo = cur ? C.currentLap(S, st, job, lane.id) : null;
      const curTask = cur ? C.taskById(st, cur.taskId) : null;
      const showLap = !!(cur && cur.method !== 'talk' && !job.paused && (st.lapAll || (curTask && curTask.lap) || lapInfo));
      const back = backTarget(job, lane);
      const cyc = cur ? mc.cycles.map.get(cur.id) : null;
      let cycStart = null;
      if (cyc) {
        const first = rows.find((r) => mc.cycles.map.get(r.id) === cyc);
        cycStart = first ? first.start : null;
      }
      h += `<article class="lane ${lane.id === selId ? 'sel' : ''} ${valClass(val)}" data-lane-card="${lane.id}" data-act="selLane" data-lane="${lane.id}">
        <div class="lane-top">
          <span class="role">${esc(lane.role)}${lane.name ? ' · ' + esc(lane.name) : ''}${lane.ref ? ' <em class="tag">ref only</em>' : ''}</span>
          <button class="icon small" data-act="laneMenu" data-lane="${lane.id}" aria-label="Worker options">⋯</button>
        </div>
        <div class="lane-mid">
          <div class="cur">${cur ? esc(C.rowLabel(st, cur)) : `<span class="muted">${job.paused ? 'Paused' : lane.stopped ? 'Stopped — tap a task to restart' : 'Tap a task to start'}</span>`}
            ${cur && cur.excl ? `<div class="tag warn">${esc(cur.excl)}</div>` : ''}${cur && cur.waitReason ? `<div class="tag">Waiting on: ${esc(cur.waitReason)}</div>` : ''}${mediaTag(cur)}</div>
          ${cur ? `<button class="vbadge ${valClass(val)}" data-act="cycleValue" data-row="${cur.id}" title="Tap to change Value">${esc(val || 'Value?')}${cur.value ? '*' : ''}</button>` : ''}
          <div class="timer">${cur ? `<span data-since="${cur.start}">0:00</span>` : ''}</div>
        </div>
        ${cyc ? `<div class="cycle">Cycle ${cyc} · <span data-since="${cycStart}">0:00</span>${mc.cycles.avgSec ? ' · typical ' + C.fmtDur(mc.cycles.avgSec) : ''}</div>` : ''}
        ${routineHtml(st, rp)}${lapHtml(lapInfo)}
        <div class="next-row">
          ${preds
            .map(
              (p, i) => `<button class="${i === 0 ? 'next' : 'alt'} ${valClass(p.key.startsWith('T:') ? (C.taskById(st, p.key.slice(2)) || {}).value : '')}" data-act="next" data-lane="${lane.id}" data-key="${esc(p.key)}" data-i="${i}">
              ${i === 0 ? '<small>NEXT' + (p.src === 'routine' ? ' · step ' + p.step + ' of ' + p.n : '') + '</small>' : ''}${esc(C.keyLabel(st, p.key))}${p.pct != null ? ` <small>${p.pct}%</small>` : ''}</button>`
            )
            .join('')}
          ${showLap ? `<button class="lapbtn" data-act="lap" data-lane="${lane.id}">🔁 Lap <small>start lap ${lapInfo ? lapInfo.lap + 1 : 2}</small></button>` : ''}
          ${back ? `<button class="back" data-act="back" data-lane="${lane.id}" title="Back to previous task">↩ ${esc(C.rowLabel(st, back))}</button>` : ''}
        </div>
      </article>`;
    });
    h += '</section>';

    // Task pad for the selected worker (or a state pad for equipment)
    const tasks = C.orderedTasks(st).filter((t) => !t.hidden);
    if (sel.kind === 'equip') {
      h += `<section class="pad"><div class="pad-head">States for <b>🚜 ${esc(sel.role)}${sel.name ? ' · ' + esc(sel.name) : ''}</b> <span class="muted">(tap a worker card to switch)</span></div>
        <div class="taskgrid">${st.equipStates.map((x) => `<button class="task ${valClass(x.value)}" data-act="equipState" data-lane="${sel.id}" data-v="${esc(x.name)}">${esc(x.name)}</button>`).join('')}</div></section>`;
    } else {
    h += `<section class="pad"><div class="pad-head">Task pad for <b>${esc(sel.role)}${sel.name ? ' · ' + esc(sel.name) : ''}</b> <span class="muted">(tap a worker card to switch)</span></div>`;
    if (tasks.length) {
      const cats = st.categories.filter((c) => tasks.some((t) => t.catId === c.id));
      h += `<div class="chips">${['all']
        .concat(cats.map((c) => c.id))
        .map((id) => `<button class="chip ${ui.padCat === id ? 'on' : ''}" data-act="padCat" data-cat="${id}">${id === 'all' ? 'All' : esc(C.catById(st, id).name)}</button>`)
        .join('')}</div>`;
      const shown = ui.padCat === 'all' ? tasks : tasks.filter((t) => t.catId === ui.padCat);
      h += `<div class="taskgrid">${shown
        .map((t) => `<button class="task ${valClass(t.value)}" data-act="pad" data-task="${t.id}">${esc(t.name)}</button>`)
        .join('')}<button class="task add" data-act="newStep">+ New task</button></div>`;
    } else {
      const labels = C.labelSummary(S, st).slice(0, 16);
      h += `<p class="muted">Open mode: tap <b>+ New step</b> and type or dictate a short name (e.g., “dig”). Steps you’ve used appear here for one-tap reuse.</p>
        <div class="taskgrid">${labels.map((l) => `<button class="task v-none" data-act="padLabel" data-label="${esc(l.label)}">${esc(l.label)}</button>`).join('')}
        <button class="task add" data-act="newStep">+ New step</button></div>`;
    }
    h += '</section>';
    }

    h += `<nav class="actionbar">
      <button data-act="photo"><span>📷</span>Photo</button>
      <button data-act="voice"><span>🎤</span>Voice</button>
      <button data-act="talk"><span>💬</span>Talk to IE</button>
      <button data-act="note"><span>🗒</span>Note</button>
      <button data-act="more"><span>⋯</span>More</button>
      <button data-act="endJob" class="danger"><span>■</span>End job</button>
    </nav>`;
    if (ui.locked) {
      h += `<div class="lock"><div class="lockbox"><div class="lock-ico">🔒</div><b>Pocket lock is on</b><p>The clock keeps running. Taps do nothing until you unlock.</p>
        <input type="range" min="0" max="100" value="0" data-lock aria-label="Slide to unlock"><small>Slide all the way right to unlock</small></div></div>`;
    }
    return h;
  }

  // ----- v0.3 live-screen pieces -----
  function equipLaneHtml(job, st, lane, selId) {
    const cur = C.openRow(S, job.id, lane.id);
    const val = cur ? C.rowValue(st, cur) : '';
    return `<article class="lane equip ${lane.id === selId ? 'sel' : ''} ${valClass(val)}" data-lane-card="${lane.id}" data-act="selLane" data-lane="${lane.id}">
      <div class="lane-top"><span class="role">🚜 ${esc(lane.role)}${lane.name ? ' · ' + esc(lane.name) : ''} <em class="tag">equipment</em></span>
      <button class="icon small" data-act="laneMenu" data-lane="${lane.id}" aria-label="Equipment options">⋯</button></div>
      <div class="lane-mid"><div class="cur">${cur ? esc(cur.label) : `<span class="muted">${job.paused ? 'Paused' : lane.stopped ? 'Stopped — tap a state to restart' : 'Tap a state to start'}</span>`}
        ${cur && cur.waitReason ? `<div class="tag">Waiting on: ${esc(cur.waitReason)}</div>` : ''}${mediaTag(cur)}</div>
      <div class="timer">${cur ? `<span data-since="${cur.start}">0:00</span>` : ''}</div></div>
      <div class="eq-row">${st.equipStates
        .map((x) => `<button class="eqs ${valClass(x.value)} ${cur && C.normLabel(cur.label) === C.normLabel(x.name) ? 'on' : ''}" data-act="equipState" data-lane="${lane.id}" data-v="${esc(x.name)}">${esc(x.name)}</button>`)
        .join('')}</div>
    </article>`;
  }
  function routineHtml(st, rp) {
    if (!rp) return '';
    const pct = Math.round((100 * rp.done) / rp.n);
    return `<div class="routine"><div class="rbar"><span style="width:${pct}%"></span></div>
      <small>${esc(rp.routine.name)} · step ${rp.done} of ${rp.n}${rp.next ? ' · next: ' + esc(C.keyLabel(st, rp.next)) : ' · all steps done ✓'}${rp.skipped.length ? ' · skipped ' + rp.skipped.length : ''}</small></div>`;
  }
  function lapHtml(li) {
    if (!li) return '';
    return `<div class="lapinfo">🔁 Lap ${li.lap}${li.n ? ` · ${li.n} done · avg ${C.fmtDur(li.avg)} · best ${C.fmtDur(li.min)} · worst ${C.fmtDur(li.max)}` : ''}</div>`;
  }
  function mediaTag(row) {
    const n = row ? S.media.filter((x) => !x.deleted && x.rowId === row.id).length : 0;
    return n ? `<div class="tag ok">📎 ${n}</div>` : '';
  }
  function doStart(job, laneId, spec, method, opts) {
    if (job.paused) {
      C.resumeJob(S, job, false);
      toast('Pause ended. Other workers start again on your next tap.');
    }
    const res = C.startTask(S, job, laneId, spec, method, opts);
    if (res.same) {
      toast('Already timing that for this worker.');
      return;
    }
    if (method !== 'state') ui.selLane[job.id] = laneId; // equipment taps keep the worker's task pad on screen
    const entry = { rowId: res.row.id, jobId: job.id, crewIds: [], chainIds: [] };
    if (method !== 'talk') onTaskStarted(job, res.row, res.prev);
    const chainOk = CHAIN_METHODS.has(method) || (method === 'back' && S.settings.chainOnBack !== false && !(opts && opts.fromTalk));
    if (chainOk) entry.chainIds = C.runChains(S, job, res.row, res.prev);
    pushUndo(entry);
    save();
    render();
    feedback(laneId);
    if (entry.chainIds.length) {
      const st = C.study(S, job.studyId);
      toast('Auto-chain: ' + entry.chainIds.map((id) => {
        const r = S.rows.find((x) => x.id === id);
        return laneName(job, r.laneId) + ' → ' + C.rowLabel(st, r);
      }).join(' · '), 3500);
    }
  }

  // ----- v1.0 multi-step undo -----
  // Every timing tap (task, NEXT, Back, lap, equipment state) is one entry, newest last, per job.
  // Undo always takes back the newest one first, so the timeline stays consistent. Entries are
  // dropped when the timeline is changed another way (Edit, Pause, Stop, End job).
  function undoList(jobId) {
    return ui.undoStack.filter((u) => u.jobId === jobId);
  }
  function undoTop(jobId) {
    const l = undoList(jobId);
    return l[l.length - 1] || null;
  }
  function undoBarOn(jobId) {
    return !!undoTop(jobId) && Date.now() < ui.undoUntil;
  }
  function showUndoBar() {
    const sec = Number(S.settings.undoSec);
    ui.undoUntil = sec > 0 ? Date.now() + sec * 1000 : Infinity;
  }
  function pushUndo(entry) {
    ui.undoStack.push(Object.assign({ crewIds: [], chainIds: [], t: Date.now() }, entry));
    const depth = Math.max(1, Math.min(100, Number(S.settings.undoDepth) || 20));
    const mine = undoList(entry.jobId);
    if (mine.length > depth) {
      const drop = new Set(mine.slice(0, mine.length - depth));
      ui.undoStack = ui.undoStack.filter((u) => !drop.has(u));
    }
    showUndoBar();
  }
  function clearUndo(jobId) {
    ui.undoStack = jobId ? ui.undoStack.filter((u) => u.jobId !== jobId) : [];
    if (!jobId) ui.undoUntil = 0;
  }
  /** An entry can be undone only if each of its rows is still the running row of its worker
   *  (newer taps are undone first, which sets these rows running again). */
  function undoValid(u) {
    return [u.rowId].concat(u.crewIds || [], u.chainIds || []).every((id) => {
      const r = S.rows.find((x) => x.id === id);
      return !!(r && !r.deleted && r.end == null && C.openRow(S, r.jobId, r.laneId) === r);
    });
  }
  function backdateList() {
    const v = String(S.settings.backdateSecs || '15,30,60')
      .split(/[,\s]+/)
      .map(Number)
      .filter((x) => isFinite(x) && x >= 1 && x <= 900)
      .map(Math.round);
    const out = Array.from(new Set(v)).slice(0, 4);
    return out.length ? out : [15, 30, 60];
  }
  function snoozeMin() {
    return Math.max(1, Math.min(60, Math.round(Number(S.settings.snoozeMin) || 5)));
  }
  function applyLook() {
    const set = S.settings || {};
    const pct = Math.max(80, Math.min(150, Number(set.textSize) || 100));
    document.documentElement.style.fontSize = (16 * pct) / 100 + 'px';
    document.documentElement.classList.toggle('light', set.theme === 'light');
    document.documentElement.classList.toggle('dark', set.theme === 'dark');
    document.body.classList.toggle('big', !!set.bigButtons);
  }
  function autoWake() {
    if (S.settings.autoWake && 'wakeLock' in navigator && !ui.wakeLock) {
      ui.wakeWanted = true;
      requestWake();
    }
  }

  // =====================================================================
  // EDIT (timeline / row list) for a job
  // =====================================================================
  function scrEdit() {
    const job = getJob(view.jobId);
    if (!job) return go('jobs'), null;
    const st = C.study(S, job.studyId);
    const m = C.jobMetrics(S, job);
    let h = header('Edit ' + job.code, job.location || '', job.status === 'active' ? null : 'jobs');
    if (job.status === 'active') h = h.replace('<span class="logo">⏱</span>', `<button class="icon" data-act="openJob" data-job="${job.id}" aria-label="Back">‹</button>`);
    h += `<section class="card"><h3>Job card</h3>
      <div class="two"><label>Date<input type="date" data-chg="jobField" data-f="date" value="${esc(job.date)}"></label>
      <label>Observer<input data-chg="jobField" data-f="observer" value="${esc(job.observer)}" list="obsList2"></label></div>
      <datalist id="obsList2">${st.observers.map((o) => `<option value="${esc(o)}">`).join('')}</datalist>
      <label>Location<input data-chg="jobField" data-f="location" value="${esc(job.location)}"></label>
      <div class="two"><label>WO #<input data-chg="jobField" data-f="wo" value="${esc(job.wo)}"></label><label>Op<input data-chg="jobField" data-f="op" value="${esc(job.op)}"></label></div>
      <div class="two"><label>Job type<select data-chg="jobField" data-f="jobType">${Array.from(new Set(st.jobTypes.concat(job.jobType ? [job.jobType] : [])))
        .map((t) => `<option ${t === job.jobType ? 'selected' : ''}>${esc(t)}</option>`)
        .join('')}</select></label>
      <label>Area<input data-chg="jobField" data-f="area" value="${esc(job.area)}"></label></div>
      <p class="muted">Elapsed ${C.fmtDur(m.elapsedSec)} · logged ${C.fmtDur(m.loggedSec)} · crew ${m.crew} · VA ${m.vaPct}% · NVAN ${m.nvanPct}% · NVA ${m.nvaPct}% · data quality ${m.dqPct}%</p>
      <div class="row"><button class="btn small" data-act="gps" data-job="${job.id}">📍 ${job.gps ? 'Update GPS' : 'Capture GPS'}</button><span class="muted">${job.gps ? gpsText(job.gps) : 'No GPS saved'}</span></div>
      ${(job.pauses || []).length ? `<p class="muted">Pauses: ${job.pauses.map((p) => esc(p.reason) + ' ' + C.fmtClock(p.start).slice(0, 5) + '–' + C.fmtClock(p.end).slice(0, 5)).join(' · ')}</p>` : ''}
    </section>
    <section class="card"><h3>Wrap-up</h3>${wrapChips(job, st)}</section>`;
    job.lanes.forEach((lane) => {
      const rows = C.laneRows(S, job.id, lane.id);
      const gaps = C.laneGaps(S, job, lane.id);
      const gapAfter = new Map(gaps.map((g) => [g.prevId, g]));
      const openGaps = gaps.filter((g) => g.kind === 'gap');
      h += `<section class="card"><div class="row between"><h3>${lane.kind === 'equip' ? '🚜 ' : ''}${esc(lane.role)}${lane.name ? ' · ' + esc(lane.name) : ''}${lane.ref ? ' <em class="tag">ref only</em>' : ''}</h3>
        <div class="row small-gap nowrap">${openGaps.length ? `<button class="btn small" data-act="closeGaps" data-lane="${lane.id}" title="Stretch each row to meet the next one">Close ${openGaps.length} gap${openGaps.length > 1 ? 's' : ''}</button>` : ''}<button class="btn small" data-act="addRow" data-lane="${lane.id}">+ Add row</button></div></div>
        ${rows.length ? '' : '<p class="muted">No rows yet.</p>'}
        ${rows
          .map((r) => {
            const v = C.rowValue(st, r);
            const g = gapAfter.get(r.id);
            const mark = g ? `<div class="gapline ${g.kind}">${g.kind === 'gap' ? '⚠️ ' + C.fmtDur(g.sec) + ' gap (not logged)' : g.kind === 'overlap' ? '⚠️ ' + C.fmtDur(g.sec) + ' overlap' : '⏸️ ' + C.fmtDur(g.sec) + ' paused'}</div>` : '';
            return `<button class="rowline ${valClass(v)}" data-act="editRow" data-row="${r.id}">
            <span class="t">${C.fmtClock(r.start)}–${r.end ? C.fmtClock(r.end) : '<b>running</b>'}</span>
            <span class="l">${esc(C.rowLabel(st, r))}${r.desc ? ` <small>· ${esc(r.desc)}</small>` : ''}</span>
            <span class="d">${C.fmtDur(C.durSec(r))}</span>
            <span class="f">${esc(v || '—')}${r.excl ? ' · excl' : ''}${r.edited ? ' · edited' : ''}${r.auto && r.auto.length ? ' · auto' : ''}${r.note ? ' · note' : ''}</span>
          </button>${mark}`;
          })
          .join('')}
      </section>`;
    });
    const media = C.liveMedia(S, job.id);
    h += `<section class="card"><h3>Photos, video &amp; voice (${media.length})</h3>${media.length ? '' : '<p class="muted">None yet. Use 📷 / 🎤 on the job screen.</p>'}
      <div class="mediagrid">${media.map((x) => mediaTile(x, job, st)).join('')}</div></section>`;
    const notes = S.notes.filter((n) => n.jobId === job.id);
    if (notes.length) {
      h += `<section class="card"><h3>General notes (Notes_Log)</h3>${notes.map((n) => `<p><b>${C.fmtClock(n.t).slice(0, 5)}</b> ${esc(n.text)}</p>`).join('')}</section>`;
    }
    h += `<section class="card"><button class="btn block" data-act="go" data-to="export">Go to export</button></section>`;
    return h + footer();
  }

  function wrapExtras(job, st) {
    const parts = [];
    const rt = C.routineText(S, st, job);
    if (rt) parts.push(`<p><b>Routine</b> (${esc((C.routineById(st, job.routineId) || {}).name || '')}): ${esc(rt)}</p>`);
    const laps = C.lapRuns(S, st, job).filter((x) => x.stats.n);
    if (laps.length) {
      parts.push(`<p><b>Laps</b></p><ul class="tight">${laps
        .map((x) => `<li>${esc(x.lane.role)} · ${esc(x.label)}: ${x.stats.n} laps · avg ${C.fmtDur(x.stats.avg)} · best ${C.fmtDur(x.stats.min)} · worst ${C.fmtDur(x.stats.max)}</li>`)
        .join('')}</ul>`);
    }
    const eq = C.equipSummary(S, st, job).filter((e) => e.total);
    if (eq.length) {
      parts.push(`<p><b>Equipment</b></p><ul class="tight">${eq
        .map((e) => `<li>${esc(e.lane.role)}${e.lane.name ? ' ' + esc(e.lane.name) : ''}: ${C.fmtDur(e.total)} logged · <b>${e.usePct}% working</b> · idle ${C.fmtDur(e.idle)}${e.down ? ' · down ' + C.fmtDur(e.down) : ''}</li>`)
        .join('')}</ul>`);
    }
    const m = C.jobMetrics(S, job);
    if (m.chained) parts.push(`<p class="muted">${m.chained} row${m.chained > 1 ? 's were' : ' was'} started by auto-chain rules (marked “auto-chain”).</p>`);
    return parts.length ? `<section class="card">${parts.join('')}</section>` : '';
  }
  function wrapChips(job, st) {
    return `<label>How did this job end?</label>${chipsHtml(st.outcomes, job.outcome || '', 'setOutcome', job.id)}
      <label>Issues seen (tap any)</label>${chipsHtml(st.issueTags, job.issues || [], 'toggleIssue', job.id)}
      <label>Conditions (tap any)</label>${chipsHtml(st.conditions, job.conditions || [], 'toggleCond', job.id)}`;
  }
  function mediaTile(x, job, st) {
    const row = S.rows.find((r) => r.id === x.rowId);
    const icon = x.kind === 'photo' ? `<img data-thumb="${x.id}" alt="">` : `<span class="micon">${x.kind === 'video' ? '🎥' : '🎤'}</span>`;
    return `<button class="mtile" data-act="mediaView" data-id="${x.id}">${icon}<b>${esc(x.name)}</b><small>${C.fmtClock(x.t).slice(0, 5)} · ${esc(row ? laneName(job, row.laneId) + ' · ' + C.rowLabel(st, row) : x.purpose || 'job')}</small>${x.caption ? `<small>“${esc(x.caption)}”</small>` : ''}</button>`;
  }

  // =====================================================================
  // WRAP-UP (job end) — J3 outcome, J4 issues, F1 conditions, after photo, voice takeaway
  // =====================================================================
  function scrWrapup() {
    const job = getJob(view.jobId);
    if (!job) return go('home'), null;
    const st = C.study(S, job.studyId);
    const m = C.jobMetrics(S, job);
    let h = header(job.code + ' wrap-up', job.location || '', 'home');
    h += `<section class="card"><div class="stats"><div><b>${C.fmtDur(m.elapsedSec)}</b><small>elapsed (cycle) time</small></div><div><b>${(m.crewLaborSec / 3600).toFixed(2)} h</b><small>crew labor hrs</small></div>
      <div><b>${(m.loggedSec / 3600).toFixed(2)} h</b><small>logged labor hrs</small></div><div><b>${m.dqPct}%</b><small>data quality</small></div></div>
      <div class="vbar"><span class="v-va" style="width:${m.vaPct}%"></span><span class="v-nvan" style="width:${m.nvanPct}%"></span><span class="v-nva" style="width:${m.nvaPct}%"></span><span class="v-none" style="width:${m.noValuePct}%"></span></div>
      <p class="muted">VA ${m.vaPct}% · NVAN ${m.nvanPct}% · NVA ${m.nvaPct}%${m.noValuePct ? ' · no value ' + m.noValuePct + '%' : ''} · travel ${m.travelCaptured ? 'captured' : '<b>not captured</b>'}${m.waitSec ? ' · waits ' + C.fmtDur(m.waitSec) : ''} · 📷 ${m.photos} · 🎥 ${m.videos} · 🎤 ${m.voices}</p></section>
      ${wrapExtras(job, st)}
      <section class="card">${wrapChips(job, st)}
      <div class="row"><button class="btn" data-act="wrapPhoto" data-job="${job.id}">📷 After photo</button><button class="btn" data-act="wrapVoice" data-job="${job.id}">🎤 Voice takeaway (~20 s)</button></div></section>
      <section class="card"><p><b>Recommended:</b> save a backup file so nothing is lost if the phone has a problem.</p>
      <div class="row"><button class="btn primary" data-act="saveBackup">Save backup</button><button class="btn" data-act="wrapDone" data-job="${job.id}" data-to="export">Done → Export</button><button class="btn" data-act="wrapDone" data-job="${job.id}">Done</button></div></section>`;
    return h + footer();
  }

  // =====================================================================
  // SETTINGS (this phone)
  // =====================================================================
  function scrSettings() {
    const st = S.settings;
    let h = header('Settings', 'This phone only', 'home');
    if (view.jobId && getJob(view.jobId) && getJob(view.jobId).status === 'active') {
      h = h.replace('<button class="icon" data-act="go" data-to="home" aria-label="Back">‹</button>', `<button class="icon" data-act="openJob" data-job="${view.jobId}" aria-label="Back to the job">‹</button>`);
    }
    const sel = (f, opts) =>
      `<select data-chg="setting" data-f="${f}">${opts.map(([v, l]) => `<option value="${esc(v)}" ${String(st[f]) === String(v) ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>`;
    const chk = (f, label) => `<label class="check line opt"><input type="checkbox" data-chg="setting" data-f="${f}" ${st[f] ? 'checked' : ''}><span>${label}</span></label>`;
    h += `<section class="card"><h3>⏱️ Timing &amp; undo</h3>
      <label>Undo bar stays up for${sel('undoSec', [[5, '5 seconds'], [10, '10 seconds (default)'], [15, '15 seconds'], [30, '30 seconds'], [60, '1 minute'], [0, 'Until I close it or tap again']])}</label>
      <label>Undo can step back through${sel('undoDepth', [[5, 'the last 5 taps'], [10, 'the last 10 taps'], [20, 'the last 20 taps (default)'], [50, 'the last 50 taps']])}</label>
      <p class="muted">After the bar hides, a small <b>Undo</b> button stays in the top bar of the job screen. Undo always takes back the newest tap first.</p>
      <label>“Started earlier” buttons (seconds, comma between)<input data-chg="setting" data-f="backdateSecs" value="${esc(st.backdateSecs)}" inputmode="numeric" autocomplete="off"></label>
      <label>NEXT suggestions per worker${sel('nextCount', [[1, '1 (just the big NEXT button)'], [2, '2'], [3, '3 (default)']])}</label>
      ${chk('chainOnBack', '↩ Back can set off auto-chain rules <small class="muted">(e.g., back to 301 Dig → Excavator: Working)</small>')}
      ${chk('autoWake', 'Keep the screen on automatically while a job is open')}
      ${chk('vibrate', 'Vibrate on each tap and on reminders')}</section>
    <section class="card"><h3>✏️ Edit timeline</h3>
      <label>When I delete a row, fill the hole by${sel('gapFill', [['prev', 'stretching the row before (default)'], ['next', 'starting the row after earlier'], ['split', 'splitting it between both'], ['none', 'leaving a gap']])}</label>
      ${chk('joinEdits', 'When I change a row’s times, keep the rows around it joined')}
      <p class="muted">Both are only defaults — you can change the choice each time. Paused time is never filled.</p></section>
    <section class="card"><h3>👀 Look &amp; feel</h3>
      ${chk('bigButtons', 'Big-button mode (gloves, sunlight)')}
      <label>Text size${sel('textSize', [[90, 'Smaller'], [100, 'Normal (default)'], [115, 'Large'], [130, 'Extra large']])}</label>
      <label>Theme${sel('theme', [['auto', 'Follow the phone (default)'], ['light', 'Always light'], ['dark', 'Always dark']])}</label>
      <label>Pop-up messages stay for${sel('msgTime', [[1, 'Normal (default)'], [1.6, 'Longer'], [2.5, 'Longest']])}</label></section>
    <section class="card"><h3>🔔 Reminders &amp; sound</h3>
      ${chk('sound', 'Sound for reminders')}
      <label>Snooze a reminder for${sel('snoozeMin', [[2, '2 minutes'], [5, '5 minutes (default)'], [10, '10 minutes'], [15, '15 minutes']])}</label>
      <p class="muted">Which reminders run is set per study: Study setup → Reminders.</p></section>
    <section class="card"><h3>📷 Photos &amp; storage</h3>
      <label>Photo size saved${sel('photoMaxPx', [[1024, 'Small (1024 px) — saves space'], [1600, 'Standard (1600 px)'], [2048, 'Large (2048 px)'], [0, 'Original (largest files)']])}</label>
      <label>Remind me to clear exported jobs after (days)<input type="number" min="1" max="365" data-chg="setting" data-f="clearDays" value="${esc(st.clearDays)}"></label>
      <p id="storeInfo" class="muted">Checking…</p></section>
    <section class="card"><button class="btn small" data-act="settingsReset">Reset all settings to default</button>
      <p class="muted">Settings belong to this phone. Study settings (task list, reminders, auto-chain rules) are in Study setup and travel in the study pack.</p></section>`;
    return h + footer();
  }
  async function fillStorageInfo() {
    const el = document.getElementById('storeInfo');
    if (!el) return;
    let t = '';
    try {
      if (navigator.storage && navigator.storage.estimate) {
        const e = await navigator.storage.estimate();
        t += `Using ${bytesText(e.usage || 0)} of about ${bytesText(e.quota || 0)} available to this app. `;
      }
      if (navigator.storage && navigator.storage.persisted) t += (await navigator.storage.persisted()) ? 'Storage is protected from automatic clean-up. ' : 'Storage is not yet protected (install the app to the home screen). ';
    } catch (e) { /* ignore */ }
    const n = C.liveMedia(S).length;
    el.textContent = t + n + ' media file' + (n === 1 ? '' : 's') + ' on this phone.';
  }

  function rowEditorHtml(st, job, row, laneId, isNew) {
    const groups = st.categories
      .map((c) => {
        const ts = C.orderedTasks(st).filter((t) => t.catId === c.id && (!t.hidden || (row && row.taskId === t.id)));
        return ts.length ? `<optgroup label="${esc(c.name)}">${ts.map((t) => `<option value="${t.id}" ${row && row.taskId === t.id ? 'selected' : ''}>${esc(t.name)}</option>`).join('')}</optgroup>` : '';
      })
      .join('');
    const r = row || {};
    const lane = job.lanes.find((l) => l.id === (r.laneId || laneId));
    return `<h2>${isNew ? 'Add a row' : 'Edit row'} · ${esc(lane ? lane.role : '')}</h2>
      ${lane && lane.kind === 'equip'
        ? `<label>State<select id="f_state">${Array.from(new Set(st.equipStates.map((x) => x.name).concat(r.label ? [r.label] : []))).map((n) => `<option ${n === r.label ? 'selected' : ''}>${esc(n)}</option>`).join('')}</select></label>`
        : `<label>Task<select id="f_task"><option value="">(free-text step — no code)</option>${groups}</select></label>
      <label>Free-text label / original label<input id="f_label" value="${esc(r.label || '')}" autocomplete="off"></label>`}
      <div class="two"><label>Start (hh:mm:ss)<input id="f_start" type="time" step="1" value="${r.start ? C.fmtClock(r.start) : ''}"></label>
      <label>End (hh:mm:ss)<input id="f_end" type="time" step="1" value="${r.end ? C.fmtClock(r.end) : ''}"></label></div>
      <label class="check opt"><input type="checkbox" id="f_join" ${S.settings.joinEdits !== false ? 'checked' : ''}><span>Keep the rows around it joined (no gaps or overlaps)</span></label>
      <p class="muted tight-p">${isNew ? 'Adding a row inside a longer row splits that row around it — handy for a missed task.' : 'If you change the times, the row before ends and the row after starts exactly at this row’s times.'}</p>
      <label>Task description<input id="f_desc" value="${esc(r.desc || '')}" list="phraseList" autocomplete="off"></label>
      <label>Row note (Notes column)<textarea id="f_note" rows="2">${esc(r.note || '')}</textarea></label>
      <div class="two"><label>Value<select id="f_value">${['', 'VA', 'NVAN', 'NVA'].map((v) => `<option value="${v}" ${(r.value || '') === v ? 'selected' : ''}>${v || 'Task default'}</option>`).join('')}</select></label>
      <label>Excluded<select id="f_excl"><option value="">Not excluded</option>${Array.from(new Set(st.exclusions.concat(r.excl ? [r.excl] : [])))
        .map((x) => `<option ${x === r.excl ? 'selected' : ''}>${esc(x)}</option>`)
        .join('')}</select></label></div>
      <label>Wait reason<select id="f_wait"><option value="">—</option>${Array.from(new Set(st.waitReasons.concat(r.waitReason ? [r.waitReason] : []))).map((x) => `<option ${x === r.waitReason ? 'selected' : ''}>${esc(x)}</option>`).join('')}</select></label>
      <datalist id="phraseList">${(S.recentPhrases || []).map((p) => `<option value="${esc(p)}">`).join('')}</datalist>
      <div class="row"><button class="btn primary" data-act="saveRow" data-row="${r.id || ''}" data-lane="${esc(laneId || '')}">Save</button>
      <button class="btn" data-act="closeModal">Cancel</button>
      ${!isNew ? `<button class="btn danger" data-act="deleteRow" data-row="${r.id}">Delete row</button>` : ''}</div>
      <p class="muted">Changes are flagged “edited” and the original is kept in the raw event log.</p>`;
  }

  // =====================================================================
  // JOBS list
  // =====================================================================
  function scrJobs() {
    const st = C.study(S);
    if (!st) return go('home'), null;
    const jobs = S.jobs.filter((j) => j.studyId === st.id).sort((a, b) => b.num - a.num);
    let h = header('Jobs', st.name, 'home');
    if (!jobs.length) h += '<section class="card"><p>No jobs yet.</p></section>';
    jobs.forEach((j) => {
      const m = C.jobMetrics(S, j);
      h += `<section class="card"><div class="row between"><div><b>${esc(j.code)}</b> · ${esc(j.date)}<div class="muted">${esc(j.location || 'No address')} · ${m.rows} rows · ${C.fmtDur(m.elapsedSec)}</div>
        <div>${j.status === 'active' ? '<em class="tag hi">in progress</em>' : j.exportedAt ? '<em class="tag ok">exported</em>' : '<em class="tag warn">not exported</em>'}</div></div>
        <div class="col"><button class="btn small" data-act="openJob" data-job="${j.id}">${j.status === 'active' ? 'Resume' : 'Open'}</button>
        ${j.status !== 'active' ? `<button class="btn small" data-act="reopenJob" data-job="${j.id}">Re-open</button>` : ''}
        <button class="btn small danger" data-act="deleteJob" data-job="${j.id}">Delete</button></div></div></section>`;
    });
    return h + footer();
  }

  // =====================================================================
  // STUDY SETUP — task list builder, labels & re-code, lists, study pack
  // =====================================================================
  function scrStudy() {
    const st = C.study(S);
    if (!st) return go('home'), null;
    const tab = view.tab || 'tasks';
    let h = header('Study setup', st.name + ' · pack v' + st.packVersion + (st.packDirty ? ' (changed)' : ''), 'home');
    h += `<div class="tabs">${[
      ['tasks', 'Task list'],
      ['labels', 'Labels & re-code'],
      ['lists', 'Lists & settings'],
      ['field', 'Field lists'],
      ['reminders', 'Reminders'],
      ['equip', 'Equipment'],
      ['routines', 'Routines'],
      ['chains', 'Auto-chain'],
      ['pack', 'Study pack'],
    ]
      .map(([k, l]) => `<button class="${tab === k ? 'on' : ''}" data-act="studyTab" data-tab="${k}">${l}</button>`)
      .join('')}</div>`;
    if (tab === 'tasks') h += studyTasks(st);
    if (tab === 'labels') h += studyLabels(st);
    if (tab === 'lists') h += studyLists(st);
    if (tab === 'pack') h += studyPackTab(st);
    if (tab === 'field') h += studyField(st);
    if (tab === 'reminders') h += studyReminders(st);
    if (tab === 'equip') h += studyEquip(st);
    if (tab === 'routines') h += studyRoutines(st);
    if (tab === 'chains') h += studyChains(st);
    return h + footer();
  }

  function studyTasks(st) {
    let h = `<section class="card"><p class="muted">Each category is a group of buttons. The <b>order</b> here is also the first guess for the NEXT button until the app has learned from your taps. Button color = default Value (green VA, amber NVAN, red NVA, grey not set).</p>
      <div class="row"><button class="btn" data-act="addCat">+ Category</button><button class="btn" data-act="wbsPaste">Paste a WBS</button></div></section>`;
    const usage = new Map();
    C.liveRows(S).forEach((r) => r.taskId && usage.set(r.taskId, (usage.get(r.taskId) || 0) + 1));
    st.categories.forEach((c, ci) => {
      const ts = C.orderedTasks(st).filter((t) => t.catId === c.id);
      h += `<section class="card"><div class="cat-head">
        <input class="catname" data-chg="catName" data-id="${c.id}" value="${esc(c.name)}" aria-label="Category name">
        <button class="icon small" data-act="catMove" data-id="${c.id}" data-d="-1" ${ci === 0 ? 'disabled' : ''} aria-label="Move up">↑</button>
        <button class="icon small" data-act="catMove" data-id="${c.id}" data-d="1" ${ci === st.categories.length - 1 ? 'disabled' : ''} aria-label="Move down">↓</button>
        <button class="icon small" data-act="catDel" data-id="${c.id}" aria-label="Delete category">✕</button></div>
        <div class="row small-gap"><span class="muted">Set all to:</span>${C.VALUES.map((v) => `<button class="btn tiny ${valClass(v)}" data-act="catValue" data-id="${c.id}" data-v="${v}">${v}</button>`).join('')}</div>
        ${ts
          .map(
            (t, ti) => `<div class="task-edit ${t.hidden ? 'hidden-task' : ''}">
          <span class="swatch ${valClass(t.value)}"></span>
          <input data-chg="taskName" data-id="${t.id}" value="${esc(t.name)}" aria-label="Task name">
          <select data-chg="taskValue" data-id="${t.id}" aria-label="Default value">${['', 'VA', 'NVAN', 'NVA'].map((v) => `<option value="${v}" ${t.value === v ? 'selected' : ''}>${v || '—'}</option>`).join('')}</select>
          <button class="icon small" data-act="taskMove" data-id="${t.id}" data-d="-1" ${ti === 0 ? 'disabled' : ''} aria-label="Up">↑</button>
          <button class="icon small" data-act="taskMove" data-id="${t.id}" data-d="1" ${ti === ts.length - 1 ? 'disabled' : ''} aria-label="Down">↓</button>
          <button class="btn tiny ${t.lap ? 'lap-on' : ''}" data-act="taskLap" data-id="${t.id}" title="Show the Lap button for this task">🔁 ${t.lap ? 'Lap on' : 'Lap'}</button>
          <button class="btn tiny" data-act="taskHide" data-id="${t.id}">${t.hidden ? 'Show' : 'Hide'}</button>
          ${usage.get(t.id) ? `<small class="muted">${usage.get(t.id)} rows</small>` : `<button class="icon small" data-act="taskDel" data-id="${t.id}" aria-label="Delete">✕</button>`}
        </div>`
          )
          .join('')}
        <div class="row"><input id="newTask_${c.id}" placeholder="New task, e.g., 301 Trench / Dig" autocomplete="off"><button class="btn small" data-act="addTask" data-id="${c.id}">Add</button></div>
      </section>`;
    });
    if (!st.categories.length) h += '<section class="card"><p>No task list yet — the study is in <b>open mode</b>. Time a day or two with free-text steps, then build the list here (or paste a WBS from a past study).</p></section>';
    return h;
  }

  function studyLabels(st) {
    const labels = C.labelSummary(S, st);
    const opts = (sel) =>
      st.categories
        .map((c) => {
          const ts = C.orderedTasks(st).filter((t) => t.catId === c.id && !t.hidden);
          return ts.length ? `<optgroup label="${esc(c.name)}">${ts.map((t) => `<option value="${t.id}" ${t.id === sel ? 'selected' : ''}>${esc(t.name)}</option>`).join('')}</optgroup>` : '';
        })
        .join('');
    let h = `<section class="card"><h3>Free-text steps (open mode)</h3><p class="muted">Steps you named in the field, grouped. Pick the task code each one belongs to and tap <b>Re-code</b>. The original words stay in Task Description and the raw log is untouched.</p>`;
    if (!labels.length) h += '<p>No free-text steps waiting to be coded.</p>';
    labels.forEach((l, i) => {
      h += `<div class="label-line"><div><b>${esc(l.label)}</b><div class="muted">${l.n}× · total ${C.fmtDur(l.sec)} · avg ${C.fmtDur(l.sec / l.n)}</div></div>
        <div class="row"><select id="rc_${i}"><option value="">Choose task…</option>${opts()}</select>
        <button class="btn small primary" data-act="recode" data-i="${i}" data-key="${esc(l.key)}">Re-code</button>
        <button class="btn small" data-act="labelToTask" data-key="${esc(l.key)}" data-label="${esc(l.label)}">Make new task</button></div></div>`;
    });
    h += '</section>';
    const used = st.tasks.filter((t) => C.liveRows(S).some((r) => r.taskId === t.id));
    h += `<section class="card"><h3>Move rows from one code to another</h3><p class="muted">Use when two codes should be one, or a code was renamed into a new one. The old code’s wording is kept as the original label.</p>
      <label>From<select id="rc_from"><option value="">Choose…</option>${used.map((t) => `<option value="${t.id}">${esc(t.name)}</option>`).join('')}</select></label>
      <label>To<select id="rc_to"><option value="">Choose…</option>${opts()}</select></label>
      <button class="btn" data-act="recodeTask">Move rows</button></section>`;
    return h;
  }

  function studyLists(st) {
    const list = (f, label, hint) =>
      `<label>${label}<textarea rows="4" data-chg="studyList" data-f="${f}">${esc((st[f] || []).join('\n'))}</textarea></label>${hint ? `<p class="muted">${hint}</p>` : ''}`;
    const excl = (sel) => st.exclusions.map((x) => `<option ${x === sel ? 'selected' : ''}>${esc(x)}</option>`).join('');
    const cycOpts = ['auto', 'none'].concat(C.orderedTasks(st).filter((t) => !t.hidden).map((t) => 'T:' + t.id));
    const cs = C.cycleStartKey(S, st);
    return `<section class="card"><label>Study name<input data-chg="studyField" data-f="name" value="${esc(st.name)}"></label>
      ${list('observers', 'Observers (one per line)', 'Pick-list on the job card so names are spelled the same every time.')}
      ${list('roles', 'Worker roles (one per line)', 'e.g., GLW, TMO, Operator, Dump truck.')}
      ${list('jobTypes', 'Job types (one per line)')}
      ${list('exclusions', 'Exclusion reasons (one per line)', 'Use the exact wording your template expects in the Excluded column.')}
      <label>Reason used by “Talk to IE”<select data-chg="studyField" data-f="talkReason">${excl(st.talkReason)}</select></label>
      <label>Reason used for “reference only” workers<select data-chg="studyField" data-f="refReason">${excl(st.refReason)}</select></label></section>
      <section class="card"><h3>Lap timer</h3>
      <label class="check"><input type="checkbox" data-chg="studyBool" data-f="lapAll" ${st.lapAll ? 'checked' : ''}>Show 🔁 Lap on every task</label>
      <p class="muted">Off = only on tasks marked 🔁 Lap in the Task list. Each lap is its own row of the same task, numbered in Row_Extras → Lap #.</p></section>
      <section class="card"><h3>Cycles</h3><p class="muted">A new cycle starts each time a worker begins this task. “Auto” uses the most common first work step of each job${cs ? ` (now: <b>${esc(C.keyLabel(st, cs))}</b>)` : ''}.</p>
      <label>Cycle starts at<select data-chg="studyField" data-f="cycleStart">${cycOpts
        .map((k) => `<option value="${esc(k)}" ${st.cycleStart === k ? 'selected' : ''}>${k === 'auto' ? 'Auto' : k === 'none' ? 'Do not number cycles' : esc(C.keyLabel(st, k))}</option>`)
        .join('')}</select></label></section>
      <section class="card"><h3>Export check (auto-tidy)</h3>
      <div class="three"><label>Tiny row (sec)<input type="number" min="0" max="30" data-chg="tidy" data-f="tinySec" value="${st.tidy.tinySec}"></label>
      <label>Fill gaps up to (sec)<input type="number" min="0" max="900" data-chg="tidy" data-f="gapFillSec" value="${st.tidy.gapFillSec}"></label>
      <label>Long task (min)<input type="number" min="5" max="600" data-chg="tidy" data-f="longMin" value="${st.tidy.longMin}"></label></div></section>`;
  }

  function studyField(st) {
    const list = (f, label, hint) =>
      `<label>${label}<textarea rows="5" data-chg="studyList" data-f="${f}">${esc((st[f] || []).join('\n'))}</textarea></label>${hint ? `<p class="muted">${hint}</p>` : ''}`;
    return `<section class="card"><p class="muted">One per line. These become one-tap chips in the field and travel with the study pack.</p>
      ${list('waitReasons', 'Wait reasons', 'Asked when a wait runs long; saved on the row (Wait reason).')}
      ${list('outcomes', 'Job outcomes', 'Picked once at job end, e.g. “Already done on arrival”.')}
      ${list('issueTags', 'Issue tags', 'Tap any that applied to the job.')}
      ${list('conditions', 'Conditions', 'Weather, ground and site chips on the job card.')}</section>`;
  }
  function studyReminders(st) {
    const taskOpts = (sel) => `<option value="">(any wait / idle task)</option>` + C.orderedTasks(st).filter((t) => !t.hidden || t.id === sel)
      .map((t) => `<option value="${t.id}" ${t.id === sel ? 'selected' : ''}>${esc(t.name)}</option>`).join('');
    let h = `<section class="card"><p class="muted">Reminders pop up as a banner with a beep and vibration <b>while the app is open</b>. Each one can be snoozed, skipped or turned off. Answers are saved on the row (Row_Extras → Reminder responses).</p>
      <div class="row"><button class="btn small" data-act="remAdd" data-kind="taskStart">+ Photo when a task starts</button><button class="btn small" data-act="remAdd" data-kind="taskEnd">+ Photo when a task ends</button>
      <button class="btn small" data-act="remAdd" data-kind="waitOver">+ Wait reason</button>${st.reminders.length ? '' : '<button class="btn small" data-act="remDefaults">Add standard set</button>'}</div></section>`;
    st.reminders.forEach((r) => {
      const needsTask = r.when === 'taskStart' || r.when === 'taskEnd';
      const hasMin = r.when === 'waitOver' || r.when === 'noTap' || r.when === 'every';
      h += `<section class="card rem-edit ${r.on ? '' : 'off'}">
        <div class="row between"><label class="check"><input type="checkbox" data-chg="remField" data-id="${r.id}" data-f="on" ${r.on ? 'checked' : ''}><b>${esc(WHEN[r.when] || r.when)}${hasMin ? ' ' + esc(r.minutes) + ' min' : ''}</b></label>
        <button class="icon small" data-act="remDel" data-id="${r.id}" aria-label="Delete">✕</button></div>
        <label>Message<input data-chg="remField" data-id="${r.id}" data-f="text" value="${esc(r.text)}"></label>
        <div class="two"><label>When<select data-chg="remField" data-id="${r.id}" data-f="when">${Object.entries(WHEN).map(([k, l]) => `<option value="${k}" ${k === r.when ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
        <label>Ask for<select data-chg="remField" data-id="${r.id}" data-f="ask">${Object.entries(ASK).map(([k, l]) => `<option value="${k}" ${k === r.ask ? 'selected' : ''}>${l}</option>`).join('')}</select></label></div>
        ${needsTask || r.when === 'waitOver' ? `<label>Task<select data-chg="remField" data-id="${r.id}" data-f="taskId">${needsTask ? taskOpts(r.taskId).replace('(any wait / idle task)', '(choose a task)') : taskOpts(r.taskId)}</select></label>` : ''}
        ${hasMin ? `<label>Minutes<input type="number" min="1" max="240" data-chg="remField" data-id="${r.id}" data-f="minutes" value="${esc(r.minutes)}"></label>` : ''}
        ${needsTask && !r.taskId ? '<p class="muted">Pick a task, or this reminder never fires.</p>' : ''}
      </section>`;
    });
    h += `<section class="card"><p class="muted">Always on: the wrap-up screen at job end (outcome, issues, after photo, voice takeaway) and the “not exported yet” warning.</p></section>`;
    return h;
  }

  // ----- v0.3 study setup tabs -----
  function keyOptions(st, sel) {
    const all = C.orderedTasks(st)
      .filter((t) => !t.hidden || 'T:' + t.id === sel)
      .map((t) => ['T:' + t.id, t.name])
      .concat(C.labelSummary(S, st).map((l) => ['L:' + l.key, l.label + ' (free text)']));
    if (sel && !all.some(([k]) => k === sel)) all.push([sel, C.keyLabel(st, sel)]);
    return all.map(([k, l]) => `<option value="${esc(k)}" ${k === sel ? 'selected' : ''}>${esc(l)}</option>`).join('');
  }
  function studyEquip(st) {
    return `<section class="card"><p class="muted">Equipment lanes time a machine like a worker: one tap on a state. Add them on the New job card (or ⋯ More → Add equipment). They export to the <b>Equipment_Log</b> sheet — never to the main labor sheet.</p>
      <label>Equipment types (one per line)<textarea rows="4" data-chg="studyList" data-f="equipTypes">${esc(st.equipTypes.join('\n'))}</textarea></label></section>
      <section class="card"><h3>States (buttons on each equipment card)</h3>
      <p class="muted">“Counts as working” drives the utilization figure (working ÷ all logged time). Renaming a state does not change rows already recorded.</p>
      ${st.equipStates
        .map(
          (x, i) => `<div class="eq-edit"><span class="swatch ${valClass(x.value)}"></span>
        <input data-chg="eqState" data-i="${i}" data-f="name" value="${esc(x.name)}" aria-label="State name">
        <select data-chg="eqState" data-i="${i}" data-f="value" aria-label="Value">${['', 'VA', 'NVAN', 'NVA'].map((v) => `<option value="${v}" ${x.value === v ? 'selected' : ''}>${v || '—'}</option>`).join('')}</select>
        <select data-chg="eqState" data-i="${i}" data-f="kind" aria-label="Counts as">${Object.entries(EQ_KIND).map(([k, l]) => `<option value="${k}" ${x.kind === k ? 'selected' : ''}>${l}</option>`).join('')}</select>
        <button class="icon small" data-act="eqStateDel" data-i="${i}" aria-label="Delete" ${st.equipStates.length < 2 ? 'disabled' : ''}>✕</button></div>`
        )
        .join('')}
      <button class="btn small" data-act="eqStateAdd">+ State</button></section>`;
  }
  function studyRoutines(st) {
    const srcOpts = [];
    S.jobs
      .filter((j) => j.studyId === st.id)
      .sort((a, b) => b.num - a.num)
      .forEach((j) =>
        C.workerLanes(j).forEach((l) => {
          const n = C.collapseKeys(C.laneRows(S, j.id, l.id)).length;
          if (n >= 2) srcOpts.push(`<option value="${j.id}|${l.id}">${esc(j.code)} ${esc(j.date)} · ${esc(l.role)}${l.name ? ' ' + esc(l.name) : ''} (${n} steps)</option>`);
        })
      );
    let h = `<section class="card"><p class="muted">A routine is a known order of steps (e.g., “Standard riser change”). Pick it on the New job card: each worker shows “step 4 of 9” and the next step becomes the NEXT button. It never starts a task by itself.</p>
      <label>Routine name<input id="rt_name" placeholder="e.g., Standard riser change" autocomplete="off"></label>
      ${srcOpts.length
        ? `<label>Copy the steps from a timed worker<select id="rt_src">${srcOpts.join('')}</select></label>
      <div class="row"><button class="btn primary small" data-act="routineFromJob">Save from this job</button><button class="btn small" data-act="routineNew">Start an empty routine</button></div>`
        : `<div class="row"><button class="btn small primary" data-act="routineNew">Start an empty routine</button></div><p class="muted">Tip: after timing one good job, come back here to copy its steps in one tap.</p>`}</section>`;
    st.routines.forEach((r) => {
      h += `<section class="card"><div class="cat-head"><input class="catname" data-chg="routineName" data-id="${r.id}" value="${esc(r.name)}" aria-label="Routine name">
        <button class="icon small" data-act="routineDel" data-id="${r.id}" aria-label="Delete routine">✕</button></div>
        <label>Who follows it<select data-chg="routineRole" data-id="${r.id}"><option value="">Every worker</option>${Array.from(new Set(st.roles.concat(r.role ? [r.role] : [])))
          .map((x) => `<option ${x === r.role ? 'selected' : ''}>${esc(x)}</option>`)
          .join('')}</select></label>
        ${r.steps.length ? `<ol class="steps">${r.steps
          .map(
            (k, i) => `<li><span>${esc(C.keyLabel(st, k))}</span>
          <button class="icon small" data-act="routineStepMove" data-id="${r.id}" data-i="${i}" data-d="-1" ${i === 0 ? 'disabled' : ''} aria-label="Up">↑</button>
          <button class="icon small" data-act="routineStepMove" data-id="${r.id}" data-i="${i}" data-d="1" ${i === r.steps.length - 1 ? 'disabled' : ''} aria-label="Down">↓</button>
          <button class="icon small" data-act="routineStepDel" data-id="${r.id}" data-i="${i}" aria-label="Remove">✕</button></li>`
          )
          .join('')}</ol>` : '<p class="muted">No steps yet.</p>'}
        <div class="row"><select id="rs_${r.id}">${keyOptions(st, '')}</select><button class="btn small" data-act="routineStepAdd" data-id="${r.id}">Add step</button></div></section>`;
    });
    return h;
  }
  function studyChains(st) {
    const sug = C.suggestChains(S, st);
    ui.chainSug = sug;
    const isEqType = (t) => t !== '*crew' && st.equipTypes.includes(t) && !st.roles.includes(t);
    const targets = [['*crew', 'All other crew']]
      .concat(st.roles.map((r) => [r, r]))
      .concat(st.equipTypes.filter((e) => !st.roles.includes(e)).map((e) => [e, '🚜 ' + e]));
    let h = `<section class="card"><p class="muted">An auto-chain rule starts a task on <b>other</b> workers or equipment the moment you tap a trigger task — e.g., “GLW starts 301 Trench / Dig → Excavator: Working”. Only rules you approve run. Chained rows are marked <b>auto-chain</b>, and Undo removes them together with the tap that caused them.</p>
      <button class="btn small" data-act="chainAdd">+ Add a rule</button></section>`;
    if (sug.length) {
      h += `<section class="card hi"><h3>Suggested from your jobs</h3><p class="muted">Seen at least 3 times and 70% of the time, within 20 seconds.</p>
        ${sug
          .map(
            (x) => `<div class="label-line"><div><b>${esc(C.chainText(st, x))}</b><div class="muted">${x.n} of ${x.of} times</div></div>
          <div class="row"><button class="btn small primary" data-act="chainApprove" data-sig="${esc(x.sig)}">Approve</button><button class="btn small" data-act="chainDismiss" data-sig="${esc(x.sig)}">Dismiss</button></div></div>`
          )
          .join('')}</section>`;
    }
    st.chains.forEach((r) => {
      const eqT = isEqType(r.targetRole);
      const doOpts = eqT
        ? st.equipStates
            .map((x) => ['E:' + x.name, x.name])
            .concat(r.doKey && r.doKey.startsWith('E:') && !st.equipStates.some((x) => 'E:' + x.name === r.doKey) ? [[r.doKey, r.doKey.slice(2)]] : [])
            .map(([k, l]) => `<option value="${esc(k)}" ${k === r.doKey ? 'selected' : ''}>${esc(l)}</option>`)
            .join('')
        : keyOptions(st, r.doKey);
      h += `<section class="card rem-edit ${r.on ? '' : 'off'}"><div class="row between"><label class="check"><input type="checkbox" data-chg="chainField" data-id="${r.id}" data-f="on" ${r.on ? 'checked' : ''}><b>${esc(C.chainText(st, r))}</b></label>
        <button class="icon small" data-act="chainDel" data-id="${r.id}" aria-label="Delete">✕</button></div>
        <div class="two"><label>When<select data-chg="chainField" data-id="${r.id}" data-f="role"><option value="">Any worker</option>${Array.from(new Set(st.roles.concat(r.role ? [r.role] : [])))
          .map((x) => `<option ${x === r.role ? 'selected' : ''}>${esc(x)}</option>`)
          .join('')}</select></label>
        <label>…<select data-chg="chainField" data-id="${r.id}" data-f="when"><option value="starts" ${r.when !== 'ends' ? 'selected' : ''}>starts</option><option value="ends" ${r.when === 'ends' ? 'selected' : ''}>finishes</option></select></label></div>
        <label>Task<select data-chg="chainField" data-id="${r.id}" data-f="key"><option value="">Choose…</option>${keyOptions(st, r.key)}</select></label>
        <div class="two"><label>Then<select data-chg="chainField" data-id="${r.id}" data-f="targetRole">${targets.map(([k, l]) => `<option value="${esc(k)}" ${k === r.targetRole ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select></label>
        <label>starts<select data-chg="chainField" data-id="${r.id}" data-f="doKey"><option value="">Choose…</option>${doOpts}</select></label></div>
        ${!r.key || !r.doKey ? '<p class="muted">Pick both tasks, or this rule never runs.</p>' : ''}</section>`;
    });
    return h;
  }
  function studyPackTab(st) {
    return `<section class="card"><h3>Study pack file</h3>
      <p>One small file with this study’s task list, lists, settings and export profiles. Share it through OneDrive or Teams so every observer uses the same codes. <b>Job data is not included.</b></p>
      <p class="muted">Current: ${esc(st.name)} v${st.packVersion}${st.packDirty ? ' — changed since last save; saving will make v' + (st.packVersion + 1) : ''}.</p>
      <div class="row"><button class="btn primary" data-act="savePack">Save study pack</button><button class="btn" data-act="loadPack">Load a study pack</button></div></section>
      <section class="card"><h3>Other studies</h3><div class="row"><input id="newStudyName" placeholder="New study name" autocomplete="off"><button class="btn" data-act="createStudy">Create</button></div>
      <button class="btn danger small" data-act="deleteStudy">Delete this study</button></section>`;
  }

  // =====================================================================
  // EXPORT — pick jobs, profile, check & tidy, create Excel
  // =====================================================================
  function scrExport() {
    const st = C.study(S);
    if (!st) return go('home'), null;
    const jobs = S.jobs.filter((j) => j.studyId === st.id).sort((a, b) => b.num - a.num);
    if (!ui.exportJobIds) ui.exportJobIds = jobs.filter((j) => j.status === 'ended' && !j.exportedAt).map((j) => j.id);
    ui.exportJobIds = ui.exportJobIds.filter((id) => jobs.some((j) => j.id === id));
    const sel = ui.exportJobIds;
    const profile = st.profiles.find((p) => p.id === st.activeProfileId) || st.profiles[0];
    let h = header('Export to Excel', st.name, 'home');
    h += `<section class="card"><h3>1 · Jobs to include</h3>${jobs.length ? '' : '<p>No jobs yet.</p>'}
      ${jobs
        .map(
          (j) => `<label class="check line"><input type="checkbox" data-chg="expJob" data-job="${j.id}" ${sel.includes(j.id) ? 'checked' : ''}>
        <b>${esc(j.code)}</b> ${esc(j.date)} · ${esc(j.location || '')} ${j.status === 'active' ? '<em class="tag hi">in progress</em>' : j.exportedAt ? '<em class="tag ok">exported</em>' : '<em class="tag warn">new</em>'}</label>`
        )
        .join('')}</section>`;
    h += `<section class="card"><h3>2 · Columns (export profile)</h3>
      <div class="row"><select data-chg="pickProfile">${st.profiles.map((p) => `<option value="${p.id}" ${p.id === profile.id ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select>
      <button class="btn small" data-act="go" data-to="profile">Choose columns…</button></div>
      <p class="muted">Main sheet <b>${esc(profile.sheetName)}</b>: ${profile.cols.map((c) => esc(c.header)).join(' | ')}</p>
      <p class="muted">Always included too: Jobs, Row_Extras, Equipment_Log, Media_Index, Notes_Log, Raw_Event_Log, Mobile_Text, Export_Info.</p></section>`;

    const issues = sel.length ? C.checkJobs(S, st, sel) : [];
    ui.lastIssues = issues;
    const fixes = issues.filter((i) => i.sev === 'fix' && !i.optional && i.fix.kind !== 'endNow');
    const optional = issues.filter((i) => i.sev === 'fix' && (i.optional || i.fix.kind === 'endNow'));
    const warns = issues.filter((i) => i.sev === 'warn');
    h += `<section class="card"><h3>3 · Check before saving</h3>`;
    if (!sel.length) h += '<p class="muted">Tick at least one job.</p>';
    else if (!issues.length) h += '<p class="ok-text">✓ No problems found.</p>';
    if (fixes.length) {
      h += `<p><b>${fixes.length} suggested fix${fixes.length > 1 ? 'es' : ''}</b> (tiny rows, small gaps, overlaps). Originals stay in the raw log; fixed rows are marked “auto”.</p>
        <button class="btn primary" data-act="tidyAll">Accept all suggested fixes</button>
        ${fixes.map(issueHtml).join('')}`;
    }
    if (optional.length) h += `<p><b>Needs your call</b></p>${optional.map(issueHtml).join('')}`;
    if (warns.length) h += `<p><b>Please check</b> (no automatic fix)</p>${warns.map(issueHtml).join('')}`;
    h += '</section>';

    const running = issues.some((i) => i.type === 'running');
    h += `<section class="card"><h3>4 · Save</h3>
      <button class="btn primary block big" data-act="doExport" ${sel.length ? '' : 'disabled'}>Create Excel file</button>
      ${running ? '<p class="muted">Some tasks are still running — they will export with a blank End Time unless you end them first.</p>' : ''}
      <div class="row"><button class="btn" data-act="copyRows" data-hdr="0" ${sel.length ? '' : 'disabled'}>Copy rows (no header)</button>
      <button class="btn" data-act="copyRows" data-hdr="1" ${sel.length ? '' : 'disabled'}>Copy with header</button></div>
      <p class="muted">Copy = fastest path when the workbook is already open: click the first empty row of the target sheet and paste.</p></section>`;
    const ids = new Set(sel);
    const med = C.liveMedia(S).filter((x) => ids.has(x.jobId));
    const key = Array.from(ids).sort().join(',');
    if (ui.mediaZip && ui.mediaZip.key && ui.mediaZip.key !== key) ui.mediaZip = null;
    const total = med.reduce((a, x) => a + (x.size || 0), 0);
    h += `<section class="card"><h3>5 · Photos, video &amp; voice</h3>`;
    if (!med.length) h += '<p class="muted">No media in the selected jobs.</p>';
    else {
      h += `<p>${med.length} file${med.length > 1 ? 's' : ''} · about ${bytesText(total)}. They go in a separate <b>_media.zip</b> with a media_index.csv. The Excel file’s Media_Index sheet lists them.</p>`;
      if (total > 150 * 1048576) h += '<p class="muted">That is large for a phone. If saving fails, export fewer jobs at a time.</p>';
      if (ui.mediaZip && ui.mediaZip.busy) h += '<p>Preparing… keep the app open.</p>';
      else if (ui.mediaZip && ui.mediaZip.blob) {
        h += `<button class="btn primary block" data-act="saveZip">Save ${esc(ui.mediaZip.name)} (${bytesText(ui.mediaZip.blob.size)})</button>`;
        if (ui.mediaZip.missing) h += `<p class="muted">${ui.mediaZip.missing} file(s) were not on this phone and were skipped.</p>`;
      } else h += '<button class="btn block" data-act="prepZip">Prepare media zip</button><p class="muted">Two steps so the phone’s share sheet opens reliably.</p>';
    }
    h += '</section>';
    return h + footer();
  }

  function issueHtml(i) {
    return `<div class="issue ${i.sev}"><div><small class="muted">${esc(i.who)}</small><br>${esc(i.text)}</div>
      ${i.fix ? `<button class="btn small" data-act="fixOne" data-id="${i.id}">${esc(i.fixText)}</button>` : ''}
      <button class="btn small ghost" data-act="go" data-to="edit" data-job="${i.jobId}">Open</button></div>`;
  }

  // =====================================================================
  // EXPORT PROFILE builder — tick, order, rename, match my template
  // =====================================================================
  const CORE_HEADERS = new Map([
    ['date', 'Date'], ['observer', 'Engineer'], ['location', 'Location'], ['value', 'Value'], ['category', 'Category'], ['taskCode', 'Task Code'],
    ['desc', 'Task Description'], ['start', 'Start Time'], ['end', 'End Time'], ['duration', 'Duration'], ['note', 'Notes'], ['worker', 'Tech (helper)'], ['excluded', 'Excluded'],
  ]);
  function scrProfile() {
    const st = C.study(S);
    if (!st) return go('home'), null;
    const p = st.profiles.find((x) => x.id === (ui.profileId || st.activeProfileId)) || st.profiles[0];
    ui.profileId = p.id;
    let h = header('Export columns', st.name, 'export');
    h += `<section class="card"><div class="row"><select data-chg="editProfile">${st.profiles.map((x) => `<option value="${x.id}" ${x.id === p.id ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}</select></div>
      <div class="two"><label>Profile name<input data-chg="profField" data-f="name" value="${esc(p.name)}"></label>
      <label>Main sheet name<input data-chg="profField" data-f="sheetName" value="${esc(p.sheetName)}" maxlength="31"></label></div>
      <div class="row"><button class="btn small" data-act="profNew">New (A–M)</button><button class="btn small" data-act="profDup">Duplicate</button>
      ${st.profiles.length > 1 ? '<button class="btn small danger" data-act="profDel">Delete</button>' : ''}
      <button class="btn small primary" data-act="profUse">Use for export</button></div>
      ${p.id === st.activeProfileId ? '<p class="ok-text">✓ This profile is used for export.</p>' : ''}</section>`;
    h += `<section class="card"><h3>Column order (left → right)</h3><p class="muted">Rename a header to match your template exactly. Report macros find columns by header name.</p>
      ${p.cols
        .map((c, i) => {
          const f = C.FIELD_MAP.get(c.field);
          return `<div class="col-edit"><span class="lane-n">${String.fromCharCode(65 + (i % 26))}${i >= 26 ? Math.floor(i / 26) : ''}</span>
          <input data-chg="colHeader" data-i="${i}" value="${esc(c.header)}" aria-label="Header">
          <small class="muted">${f ? esc(f.label) : '(blank — no app field)'}</small>
          <button class="icon small" data-act="colMove" data-i="${i}" data-d="-1" ${i === 0 ? 'disabled' : ''}>↑</button>
          <button class="icon small" data-act="colMove" data-i="${i}" data-d="1" ${i === p.cols.length - 1 ? 'disabled' : ''}>↓</button>
          <button class="icon small" data-act="colDel" data-i="${i}">✕</button></div>`;
        })
        .join('')}
      <button class="btn small" data-act="colBlank">+ Blank column</button></section>`;
    h += `<section class="card"><h3>Tick the fields you want</h3>${C.FIELD_GROUPS.map(
      (g) => `<h4>${esc(g)}</h4><div class="fieldgrid">${C.FIELDS.filter((f) => f.group === g)
        .map((f) => `<label class="check"><input type="checkbox" data-chg="fieldTick" data-f="${f.key}" ${p.cols.some((c) => c.field === f.key) ? 'checked' : ''}>${esc(f.label)}</label>`)
        .join('')}</div>`
    ).join('')}</section>`;
    h += `<section class="card"><h3>Match my template</h3><p class="muted">Copy the header row from the target sheet in Excel and paste it here. The app maps the columns it recognizes and leaves the rest blank so everything still lines up.</p>
      <textarea id="matchText" rows="3" placeholder="Date	Engineer	Location	…"></textarea>
      <button class="btn" data-act="matchTemplate">Build a profile from these headers</button></section>`;
    return h + footer();
  }

  // =====================================================================
  // BACKUP / RESTORE
  // =====================================================================
  function scrBackup() {
    let h = header('Backup & restore', '', 'home');
    const size = JSON.stringify(S).length;
    h += `<section class="card"><h3>Save a backup file</h3><p>One file with everything on this phone: studies, jobs, rows, notes and the raw event log. Save it to OneDrive or send it to yourself.</p>
      <button class="btn primary block" data-act="saveBackup">Save backup now</button>
      <p class="muted">Last backup: ${S.lastBackupAt ? esc(C.ymd(S.lastBackupAt) + ' ' + C.fmtClock(S.lastBackupAt)) : 'never'} · data size about ${bytesText(size)}</p></section>
      <section class="card"><h3>Restore</h3><p>Use after a lost, broken or new phone, or to combine two phones.</p>
      <button class="btn block" data-act="restore" data-mode="merge">Add a backup to this phone (keeps what is here)</button>
      <button class="btn block danger" data-act="restore" data-mode="replace">Replace everything with a backup</button></section>
      <section class="card"><h3>On-phone auto-backups</h3><p class="muted">Saved inside the app every 30 min during a job, at each job end, and before any restore (last 6 kept). They undo mistakes — they do <b>not</b> protect against a lost phone. Photos are not in backup files; save them with the media zip on the Export screen.</p>
      <div id="snapList"><p class="muted">Loading…</p></div><button class="btn small" data-act="snapNow">Save one now</button></section>
      <section class="card"><h3>Clear this phone</h3><p class="muted">Removes all studies and jobs from this phone. Export and back up first.</p>
      <button class="btn danger small" data-act="wipe">Delete all data on this phone</button></section>`;
    return h + footer();
  }

  async function fillSnaps() {
    const el = document.getElementById('snapList');
    if (!el) return;
    let keys = [];
    try { keys = (await Store.snapKeys()).sort().reverse(); } catch (e) { /* ignore */ }
    el.innerHTML = keys.length
      ? keys.map((k) => `<div class="row between snap"><span>${esc(k)}</span><button class="btn small" data-act="snapRestore" data-key="${esc(k)}">Restore</button></div>`).join('')
      : '<p class="muted">None yet.</p>';
  }

  // =====================================================================
  // HELP
  // =====================================================================
  function scrHelp() {
    let h = header('How to use', '5-minute quick start', 'home');
    h += `<section class="card"><h3>Quick start</h3><ol>
      <li><b>Install it</b> (Share → Add to Home Screen on iPhone; Chrome ⋮ → Install app on Android). Open it once with signal; after that it works offline.</li>
      <li><b>Create a study.</b> No task codes yet? That’s fine — use <b>open mode</b> and name steps as you go.</li>
      <li><b>Start a job:</b> date, observer, address, WO #, and one lane per worker (role first, name optional).</li>
      <li><b>Time it:</b> tap a worker card, then tap the task. One tap ends the last task and starts the new one. Big <b>NEXT</b> buttons show the most likely next task — tap it when it’s right.</li>
      <li><b>Fix mistakes:</b> <b>Undo</b> (tap again to go back further) or <b>started earlier</b> right after a tap; <b>↩ Back</b> returns to the task before an interruption; <b>Edit timeline</b> changes any row later without leaving gaps.</li>
      <li><b>Value</b> comes from the task list. Tap the VA/NVAN/NVA badge to change it for this one row.</li>
      <li><b>Talk to IE</b> marks time the crew spends talking to you so it’s excluded. Tap ↩ Back when they’re done.</li>
      <li><b>End job</b>, then <b>Export</b>. The check step suggests fixes for tiny rows, small gaps and overlaps. Save the Excel file to OneDrive or Teams.</li>
      <li>After a day or two in open mode, build the task list in <b>Study setup</b> and <b>Re-code</b> the early steps in one tap each.</li></ol></section>
      <section class="card"><h3>New in v1.0</h3><ul>
      <li><b>Undo more than once.</b> Each Undo takes back the newest tap; tap again to go back further. The Undo bar stays up longer (adjustable), and a small <b>Undo</b> button stays in the top bar after it hides.</li>
      <li><b>↩ Back sets off auto-chain rules</b> too (e.g., back to 301 Dig → Excavator: Working). Coming back from Talk to IE does not.</li>
      <li><b>No-gap edits.</b> Deleting a row asks how to fill the time it leaves. Changing a row’s times keeps the rows around it joined. Adding a row inside a longer row splits it around the new one. <b>Close gaps</b> fixes a whole worker in one tap, and gaps / overlaps are marked in the timeline.</li>
      <li><b>More settings</b> (⚙️ on the home screen or ⋯ More): undo time and depth, “started earlier” buttons, NEXT count, text size, theme, message time, vibration, keep screen on, snooze time and edit defaults.</li></ul></section>
      <section class="card"><h3>New in v0.3</h3><ul>
      <li><b>🔁 Lap</b> for repeated steps (one fitting, one sheet). Turn it on per task in Study setup → Task list (or for every task in Lists &amp; settings). Each lap is its own row; the card shows count, average, best and worst.</li>
      <li><b>🚜 Equipment lanes</b>: add an excavator, vac truck or dump truck on the New job card. Tap Working / Idle / Travelling on its card. Exported to Equipment_Log, not the labor sheet.</li>
      <li><b>Routines</b>: save a known order of steps (Study setup → Routines, or copy it from a timed job). Pick it on the New job card to see “step 4 of 9” and get the next step on NEXT.</li>
      <li><b>Auto-chain</b>: approve a rule such as “GLW starts 301 Dig → Excavator: Working” (Study setup → Auto-chain). The app suggests rules it sees in your jobs. Undo removes chained rows too.</li></ul></section>
      <section class="card"><h3>New in v0.2</h3><ul>
      <li><b>📷 Photo / 🎤 Voice</b> on the job screen (🎥 Video in ⋯ More). Each file is named like JOB03_Photo04 and linked to the worker and task running at that moment.</li>
      <li><b>Reminders</b> pop up while the app is open: job-start checklist, “what are they waiting on?”, “still on the same task?”, and photo prompts you set per task (Study setup → Reminders).</li>
      <li><b>👥 Same for all crew</b> appears right after a tap — one more tap starts that task for everyone.</li>
      <li><b>⏸ Pause all</b> (⋯ More) for lunch or an observer break. No fake rows, no gap warnings.</li>
      <li><b>🔒 Pocket lock</b> (⋯ More) keeps the clock running while stray taps do nothing. Slide to unlock.</li>
      <li><b>Wrap-up</b> at job end: outcome, issue and condition chips, after photo, voice takeaway.</li>
      <li><b>📍 GPS</b> saves coordinates (works without signal). The address field is still typed.</li>
      <li><b>Export</b> adds Media_Index and a separate _media.zip with every photo, video and voice note.</li></ul></section>
      <section class="card"><h3>Tips</h3><ul>
      <li>Tap ☀ on the job screen to keep the screen on. If your phone doesn’t support it, set Auto-Lock to a longer time during studies.</li>
      <li>Reminders and timers only run while the app is open on screen. Turn on <b>Big-button mode</b> in Settings for gloves.</li>
      <li>Save a backup at the end of each day. Phone storage is not a backup.</li>
      <li>One person can follow about 2–3 active workers accurately.</li></ul></section>
      <section class="card"><h3>Pasting into the template</h3><p>Open the export file, copy the rows from <b>${'MTS_Paste'}</b> (without the header row), and paste at the first empty row of the Master Time Study sheet in a <b>copy</b> of the workbook. Row_Extras holds extra fields; its Line # matches the same row.</p></section>
      <section class="card"><button class="btn block" data-act="briefing">Show crew briefing card</button></section>`;
    return h + footer();
  }

  const SCREENS = { home: scrHome, newjob: scrNewJob, live: scrLive, edit: scrEdit, jobs: scrJobs, study: scrStudy, export: scrExport, profile: scrProfile, backup: scrBackup, help: scrHelp, wrapup: scrWrapup, settings: scrSettings };

  function render() {
    const fn = SCREENS[view.name] || scrHome;
    const html = fn();
    if (html == null) return;
    mediaUrls.forEach((u) => URL.revokeObjectURL(u));
    mediaUrls = [];
    $app.innerHTML = html;
    $app.className = 'scr-' + view.name;
    applyLook();
    setSaveState(Store.busy ? 'saving' : 'saved');
    tick();
    if (view.name === 'edit') hydrateMedia();
    if (view.name === 'backup') fillSnaps();
    if (view.name === 'settings') fillStorageInfo();
  }

  function tick() {
    const now = Date.now();
    document.querySelectorAll('[data-since]').forEach((el) => {
      const s = Number(el.dataset.since);
      if (s) el.textContent = C.fmtDur((now - s) / 1000);
    });
    if (ui.undoUntil && now >= ui.undoUntil) {
      ui.undoUntil = 0;
      const bar = document.getElementById('undoBar');
      if (bar) {
        bar.remove();
        // show the small Undo button in the top bar (keeps typing in a pop-up safe: only the screen redraws)
        if (view.name === 'live') render();
      }
    }
    const left = document.getElementById('undoLeft');
    if (left && isFinite(ui.undoUntil) && ui.undoUntil > now) {
      const tot = Math.max(1, Number(S.settings.undoSec) || 10) * 1000;
      left.style.width = Math.max(0, Math.min(100, ((ui.undoUntil - now) / tot) * 100)) + '%';
    }
    if (ui.rec && now - ui.rec.start >= ui.rec.max * 1000 && ui.rec.rec.state === 'recording') ui.rec.rec.stop();
    tickN = (tickN + 1) % 5;
    if (tickN === 0) checkReminders();
  }
  let tickN = 0;

  // =====================================================================
  // Actions (buttons)
  // =====================================================================
  const A = {
    go: (el) => {
      go(el.dataset.to, el.dataset.job ? { jobId: el.dataset.job } : {});
    },
    modalBg: () => {},
    closeModal: () => closeModal(),
    install: () => {
      if (ui.installEvt) {
        ui.installEvt.prompt();
        ui.installEvt = null;
        render();
      }
    },
    applyUpdate: () => {
      if (ui.swWaiting) ui.swWaiting.postMessage('skipWaiting');
    },
    createStudy: () => {
      const inp = document.getElementById('newStudyName');
      const name = (inp && inp.value.trim()) || 'New study';
      const st = C.newStudy(name);
      S.studies.push(st);
      S.activeStudyId = st.id;
      C.log(S, 'study.create', { studyId: st.id, name });
      save();
      go('home');
      toast('Study created. You can start timing in open mode right away.');
    },
    loadPack: () =>
      pickFile('.json,application/json', (text) => {
        let pack;
        try {
          pack = JSON.parse(text);
        } catch (e) {
          return alert('That file could not be read as a study pack.');
        }
        const exists = pack && pack.study && S.studies.some((s) => s.id === pack.study.id);
        const finish = (mode) => {
          try {
            const st = C.importPack(S, pack, mode);
            S.activeStudyId = st.id;
            save();
            closeModal();
            go('home');
            toast('Loaded ' + st.name + ' v' + st.packVersion);
          } catch (e) {
            alert(e.message);
          }
        };
        if (exists) {
          ui.pendingPack = finish;
          openModal(`<h2>This study is already on the phone</h2><p>Update it with the task list and settings from the file (jobs are kept), or load the file as a separate copy?</p>
            <div class="row"><button class="btn primary" data-act="packMode" data-mode="update">Update this study</button><button class="btn" data-act="packMode" data-mode="copy">Load as a copy</button><button class="btn" data-act="closeModal">Cancel</button></div>`);
        } else finish('new');
      }),
    packMode: (el) => ui.pendingPack && ui.pendingPack(el.dataset.mode),
    openJob: (el) => {
      const j = getJob(el.dataset.job);
      if (!j) return;
      if (j.status === 'active') autoWake();
      go(j.status === 'active' ? 'live' : 'edit', { jobId: j.id });
    },
    reopenJob: (el) => {
      const j = getJob(el.dataset.job);
      if (!j || !confirm('Re-open ' + j.code + ' to keep timing? Workers start again on your next tap.')) return;
      j.status = 'active';
      j.lanes.forEach((l) => (l.stopped = true));
      C.log(S, 'job.reopen', { studyId: j.studyId, jobId: j.id });
      save();
      go('live', { jobId: j.id });
    },
    deleteJob: async (el) => {
      const j = getJob(el.dataset.job);
      if (!j) return;
      const warn = j.exportedAt ? '' : '\n\nThis job has NOT been exported.';
      if (!confirm('Delete ' + j.code + ' and all its rows from this phone?' + warn)) return;
      if (!j.exportedAt && !confirm('Are you sure? This cannot be undone (unless you have a backup).')) return;
      await deleteJobMedia([j.id]);
      S.rows = S.rows.filter((r) => r.jobId !== j.id);
      S.notes = S.notes.filter((n) => n.jobId !== j.id);
      S.jobs = S.jobs.filter((x) => x.id !== j.id);
      C.log(S, 'job.delete', { studyId: j.studyId, code: j.code, date: j.date });
      save();
      render();
    },
    // ----- new job
    draftAdd: () => {
      if (ui.draftLanes.length < 5) ui.draftLanes.push({ role: C.study(S).roles[0] || 'Worker', name: '', ref: false });
      render();
    },
    draftDel: (el) => {
      ui.draftLanes.splice(+el.dataset.i, 1);
      render();
    },
    briefing: () => openModal(crewBriefingHtml() + '<button class="btn block primary" data-act="closeModal">Done</button>'),
    startJob: () => {
      const st = C.study(S);
      const v = (id) => (document.getElementById(id) || {}).value || '';
      const observer = v('j_obs').trim();
      if (!observer) return alert('Please enter the observer name.');
      if (observer && !st.observers.includes(observer)) {
        st.observers.push(observer);
        markPackDirty(st);
      }
      const job = C.createJob(S, {
        studyId: st.id, date: v('j_date') || C.ymd(), observer, location: v('j_loc').trim(), wo: v('j_wo').trim(), op: v('j_op').trim(),
        jobType: v('j_type'), area: v('j_area').trim(), lanes: ui.draftLanes, equip: ui.draftEquip || [],
        routineId: (ui.draftJob && ui.draftJob.routineId) || null,
      });
      if (ui.draftJob && ui.draftJob.gps) job.gps = ui.draftJob.gps;
      if (ui.draftJob && ui.draftJob.conditions) job.conditions = ui.draftJob.conditions.slice();
      rulesFor(st, 'jobStart').forEach((r) => queueReminder(r, job, null, null));
      ui.draftLanes = null;
      ui.draftEquip = null;
      ui.draftJob = null;
      ui.selLane[job.id] = job.lanes[0].id;
      save();
      try { if (navigator.storage && navigator.storage.persist) navigator.storage.persist(); } catch (e) { /* ignore */ }
      autoWake();
      go('live', { jobId: job.id });
    },
    // ----- live
    selLane: (el) => {
      const job = getJob(view.jobId);
      ui.selLane[job.id] = el.dataset.lane;
      render();
    },
    pad: (el) => {
      const job = getJob(view.jobId);
      doStart(job, ui.selLane[job.id], { taskId: el.dataset.task }, 'pad');
    },
    padLabel: (el) => {
      const job = getJob(view.jobId);
      doStart(job, ui.selLane[job.id], { label: el.dataset.label }, 'pad');
    },
    padCat: (el) => {
      ui.padCat = el.dataset.cat;
      render();
    },
    next: (el) => {
      const job = getJob(view.jobId);
      const k = el.dataset.key;
      const spec = k.startsWith('T:') ? { taskId: k.slice(2) } : { label: k.slice(2) };
      doStart(job, el.dataset.lane, spec, el.dataset.i === '0' ? 'next' : 'next-alt');
    },
    back: (el) => {
      const job = getJob(view.jobId);
      const lane = job.lanes.find((l) => l.id === el.dataset.lane);
      const t = backTarget(job, lane);
      if (!t) return;
      const rows = C.laneRows(S, job.id, lane.id);
      const fromTalk = !!(rows.length && rows[rows.length - 1].method === 'talk');
      const spec = t.taskId ? { taskId: t.taskId } : { label: t.label };
      doStart(job, lane.id, spec, 'back', { allowSame: true, desc: t.desc, excl: t.excl && t.method !== 'talk' ? t.excl : undefined, fromTalk });
    },
    undo: () => {
      const job = getJob(view.jobId);
      if (!job) return;
      const u = undoTop(job.id);
      if (!u) return toast('Nothing left to undo.');
      if (!undoValid(u)) {
        clearUndo(job.id);
        render();
        return alert('That tap can’t be undone any more — the timeline was changed after it (an edit, stop or pause).\n\nUse ⋯ More → Edit timeline instead.');
      }
      const st = C.study(S, job.studyId);
      const r = S.rows.find((x) => x.id === u.rowId);
      const what = laneName(job, r.laneId) + ' → ' + C.rowLabel(st, r);
      (u.crewIds || []).concat(u.chainIds || []).reverse().forEach((id) => C.undoStart(S, id));
      C.undoStart(S, u.rowId);
      ui.undoStack = ui.undoStack.filter((x) => x !== u);
      const left = undoList(job.id).length;
      if (left) showUndoBar();
      else ui.undoUntil = 0;
      save();
      render();
      feedback(r.laneId);
      toast('Undid ' + what + '.' + (left ? ` Tap Undo again to go back one more (${left} left).` : ' The task before it is running again.'), 3500);
    },
    undoHide: () => {
      ui.undoUntil = 0;
      render();
    },
    backdate: (el) => {
      const job = getJob(view.jobId);
      const u = job && undoTop(job.id);
      if (!u) return;
      C.backdate(S, u.rowId, +el.dataset.s);
      showUndoBar();
      save();
      render();
      toast('Start moved ' + el.dataset.s + ' s earlier.');
    },
    cycleValue: (el) => {
      const row = S.rows.find((r) => r.id === el.dataset.row);
      if (!row) return;
      const order = [null, 'VA', 'NVAN', 'NVA'];
      const before = row.value;
      row.value = order[(order.indexOf(row.value) + 1) % order.length];
      C.log(S, 'value.override', { studyId: row.studyId, jobId: row.jobId, laneId: row.laneId, rowId: row.id, before, after: row.value });
      save();
      render();
      feedback(row.laneId);
    },
    newStep: () => {
      const st = C.study(S, getJob(view.jobId).studyId);
      const recent = C.labelSummary(S, st).map((l) => l.label);
      const coded = st.categories.length > 0;
      openModal(`<h2>${coded ? 'New task' : 'New step'}</h2>
        <label>Short name<input id="ns_label" list="nsList" placeholder="e.g., dig, walk to truck" autocomplete="off" autofocus></label>
        <datalist id="nsList">${recent.map((r) => `<option value="${esc(r)}">`).join('')}</datalist>
        <p class="muted">Tip: tap the 🎤 on your keyboard to dictate.</p>
        ${coded ? `<label class="check"><input type="checkbox" id="ns_save" checked>Add it to the task list</label>
        <div class="two"><label>Category<select id="ns_cat">${st.categories.map((c) => `<option value="${c.id}" ${ui.padCat === c.id ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select></label>
        <label>Default value<select id="ns_val"><option value="">—</option>${C.VALUES.map((v) => `<option>${v}</option>`).join('')}</select></label></div>` : ''}
        <div class="row"><button class="btn primary" data-act="newStepGo">Start it</button><button class="btn" data-act="closeModal">Cancel</button></div>`);
    },
    newStepGo: () => {
      const job = getJob(view.jobId);
      const st = C.study(S, job.studyId);
      const label = document.getElementById('ns_label').value.trim();
      if (!label) return;
      const saveIt = document.getElementById('ns_save');
      closeModal();
      if (saveIt && saveIt.checked) {
        const catId = document.getElementById('ns_cat').value;
        let t = st.tasks.find((x) => C.normLabel(x.name) === C.normLabel(label));
        if (!t) {
          t = { id: C.uid('t'), name: label, code: C.parseCode(label), catId, value: document.getElementById('ns_val').value, order: st.tasks.filter((x) => x.catId === catId).length, hidden: false };
          st.tasks.push(t);
          markPackDirty(st);
          C.log(S, 'task.add', { studyId: st.id, task: C.clone(t), where: 'field' });
        }
        doStart(job, ui.selLane[job.id], { taskId: t.id }, 'new');
      } else doStart(job, ui.selLane[job.id], { label }, 'new');
    },
    details: () => {
      const job = getJob(view.jobId);
      const st = C.study(S, job.studyId);
      const row = C.openRow(S, job.id, ui.selLane[job.id]);
      if (!row) return toast('This worker has no running task. Use Edit for past rows.');
      openModal(`<h2>Details · ${esc(C.rowLabel(st, row))}</h2>
        <label>Task description<input id="d_desc" value="${esc(row.desc)}" list="phraseList" placeholder="What exactly is happening (optional)" autocomplete="off"></label>
        <datalist id="phraseList">${(S.recentPhrases || []).map((p) => `<option value="${esc(p)}">`).join('')}</datalist>
        <label>Row note (goes to the Notes column)<textarea id="d_note" rows="2">${esc(row.note)}</textarea></label>
        <div class="two"><label>Value for this row<select id="d_value">${['', 'VA', 'NVAN', 'NVA'].map((v) => `<option value="${v}" ${(row.value || '') === v ? 'selected' : ''}>${v || 'Task default (' + ((C.taskById(st, row.taskId) || {}).value || '—') + ')'}</option>`).join('')}</select></label>
        <label>Excluded<select id="d_excl"><option value="">Not excluded</option>${st.exclusions.map((x) => `<option ${x === row.excl ? 'selected' : ''}>${esc(x)}</option>`).join('')}</select></label></div>
        <label>Wait reason (for waits / idle)<select id="d_wait"><option value="">—</option>${Array.from(new Set(st.waitReasons.concat(row.waitReason ? [row.waitReason] : []))).map((x) => `<option ${x === row.waitReason ? 'selected' : ''}>${esc(x)}</option>`).join('')}</select></label>
        <p class="muted">Tip: tap the 🎤 on your keyboard to dictate.</p>
        <div class="row"><button class="btn primary" data-act="detailsSave" data-row="${row.id}">Save</button><button class="btn" data-act="closeModal">Cancel</button></div>`);
    },
    detailsSave: (el) => {
      const row = S.rows.find((r) => r.id === el.dataset.row);
      if (!row) return closeModal();
      const before = C.clone(row);
      row.desc = document.getElementById('d_desc').value.trim();
      row.note = document.getElementById('d_note').value.trim();
      row.value = document.getElementById('d_value').value || null;
      row.excl = document.getElementById('d_excl').value;
      row.waitReason = document.getElementById('d_wait').value;
      rememberPhrase(row.desc);
      C.log(S, 'row.details', { studyId: row.studyId, jobId: row.jobId, laneId: row.laneId, rowId: row.id, before, after: C.clone(row) });
      save();
      closeModal();
      render();
    },
    talk: () => {
      const job = getJob(view.jobId);
      const st = C.study(S, job.studyId);
      const laneId = ui.selLane[job.id];
      if ((job.lanes.find((l) => l.id === laneId) || {}).kind === 'equip') return toast('Talk to IE is for workers. Tap a worker card first.');
      const cur = C.openRow(S, job.id, laneId);
      const spec = cur ? (cur.taskId ? { taskId: cur.taskId } : { label: cur.label }) : { label: 'Talking to IE' };
      doStart(job, laneId, spec, 'talk', { allowSame: true, excl: st.talkReason, desc: 'Talking to IE' });
      toast('Marked as talking to IE (excluded). Tap ↩ Back when they’re done.', 3500);
    },
    note: () => {
      openModal(`<h2>General note</h2><p class="muted">Observations, crew quotes, ideas. Goes to the Notes_Log sheet with the time.</p>
        <textarea id="n_text" rows="4" autofocus></textarea>
        <div class="row"><button class="btn primary" data-act="noteSave">Save note</button><button class="btn" data-act="closeModal">Cancel</button></div>`);
    },
    noteSave: () => {
      const job = getJob(view.jobId);
      const text = document.getElementById('n_text').value.trim();
      if (!text) return closeModal();
      const n = { id: C.uid('n'), jobId: job.id, studyId: job.studyId, laneId: ui.selLane[job.id] || null, t: Date.now(), text };
      S.notes.push(n);
      C.log(S, 'note.add', { studyId: job.studyId, jobId: job.id, laneId: n.laneId, noteId: n.id, text });
      save();
      closeModal();
      toast('Note saved.');
    },
    addWorker: () => {
      const job = getJob(view.jobId);
      const st = C.study(S, job.studyId);
      if (C.workerLanes(job).length >= 5) return;
      openModal(`<h2>Add a worker</h2><label>Role<select id="w_role">${st.roles.map((r) => `<option>${esc(r)}</option>`).join('')}</select></label>
        <label>Name (optional)<input id="w_name" autocomplete="off"></label><label class="check"><input type="checkbox" id="w_ref">Reference only (not studied)</label>
        <div class="row"><button class="btn primary" data-act="addWorkerGo">Add</button><button class="btn" data-act="closeModal">Cancel</button></div>`);
    },
    addWorkerGo: () => {
      const job = getJob(view.jobId);
      const lane = C.addLane(S, job, document.getElementById('w_role').value, document.getElementById('w_name').value.trim(), document.getElementById('w_ref').checked);
      if (lane) ui.selLane[job.id] = lane.id;
      save();
      closeModal();
      render();
    },
    laneMenu: (el, ev) => {
      ev.stopPropagation();
      const job = getJob(view.jobId);
      const st = C.study(S, job.studyId);
      const lane = job.lanes.find((l) => l.id === el.dataset.lane);
      openModal(`<h2>${esc(lane.role)}${lane.name ? ' · ' + esc(lane.name) : ''}</h2>
        <div class="two"><label>${lane.kind === 'equip' ? 'Type' : 'Role'}<select id="lm_role">${Array.from(new Set((lane.kind === 'equip' ? st.equipTypes : st.roles).concat([lane.role]))).map((r) => `<option ${r === lane.role ? 'selected' : ''}>${esc(r)}</option>`).join('')}</select></label>
        <label>Name (optional)<input id="lm_name" value="${esc(lane.name)}" autocomplete="off"></label></div>
        ${lane.kind === 'equip' ? '<input type="checkbox" id="lm_ref" hidden>' : `<label class="check"><input type="checkbox" id="lm_ref" ${lane.ref ? 'checked' : ''}>Reference only (not studied)</label>`}
        <div class="row"><button class="btn primary" data-act="laneSave" data-lane="${lane.id}">Save</button>
        <button class="btn" data-act="laneStop" data-lane="${lane.id}">Stop timing this worker</button><button class="btn" data-act="closeModal">Cancel</button></div>
        <p class="muted">Stop = the worker left the job. Tap any task later to start them again.</p>`);
    },
    laneSave: (el) => {
      const job = getJob(view.jobId);
      const lane = job.lanes.find((l) => l.id === el.dataset.lane);
      const before = C.clone(lane);
      lane.role = document.getElementById('lm_role').value;
      lane.name = document.getElementById('lm_name').value.trim();
      lane.ref = document.getElementById('lm_ref').checked;
      C.log(S, 'lane.edit', { studyId: job.studyId, jobId: job.id, laneId: lane.id, before, after: C.clone(lane) });
      save();
      closeModal();
      render();
    },
    laneStop: (el) => {
      const job = getJob(view.jobId);
      C.stopLane(S, job, el.dataset.lane);
      clearUndo(job.id);
      save();
      closeModal();
      render();
    },
    wake: async () => {
      if (ui.wakeLock) {
        ui.wakeWanted = false;
        try { await ui.wakeLock.release(); } catch (e) { /* ignore */ }
        ui.wakeLock = null;
        render();
        return toast('Screen can sleep normally again.');
      }
      if (!('wakeLock' in navigator)) {
        return toast('Keep-screen-on is not supported here. Set Auto-Lock to a longer time in Settings during studies.', 4500);
      }
      ui.wakeWanted = true;
      await requestWake();
      render();
    },
    endJob: () => {
      const job = getJob(view.jobId);
      if (!confirm('End ' + job.code + '? All running tasks stop now.')) return;
      C.endJob(S, job);
      clearUndo(job.id);
      ui.exportJobIds = null;
      ui.reminderQueue = ui.reminderQueue.filter((q) => q.jobId !== job.id);
      save();
      snapshot('job end ' + job.code);
      go('wrapup', { jobId: job.id });
    },
    // ----- edit rows
    editRow: (el) => {
      const row = S.rows.find((r) => r.id === el.dataset.row);
      const job = getJob(row.jobId);
      openModal(rowEditorHtml(C.study(S, job.studyId), job, row, row.laneId, false));
    },
    addRow: (el) => {
      const job = getJob(view.jobId);
      const st = C.study(S, job.studyId);
      const rows = C.laneRows(S, job.id, el.dataset.lane);
      const last = rows[rows.length - 1];
      const start = last && last.end ? last.end : baseTsForJob(job);
      openModal(rowEditorHtml(st, job, { laneId: el.dataset.lane, start, end: start + 60000, label: '', desc: '', note: '', value: null, excl: '' }, el.dataset.lane, true));
    },
    saveRow: (el) => {
      const job = getJob(view.jobId);
      const v = (id) => document.getElementById(id).value;
      const isNew = !el.dataset.row;
      const row = isNew ? null : S.rows.find((r) => r.id === el.dataset.row);
      const base = row ? row.start : baseTsForJob(job);
      const start = parseClock(v('f_start'), base);
      let end = v('f_end') ? parseClock(v('f_end'), base) : null;
      if (start == null) return alert('Please enter a start time (hh:mm or hh:mm:ss).');
      if (end != null && end < start) end += 86400000; // crossed midnight
      if (end != null && end - start > 86400000) return alert('End must be after start.');
      if (end == null && (isNew || job.status !== 'active')) return alert('Please enter an end time.');
      const stateEl = document.getElementById('f_state');
      const taskId = stateEl ? null : v('f_task') || null;
      const label = stateEl ? stateEl.value : v('f_label').trim();
      if (!taskId && !label) return alert('Choose a task or type a label.');
      const changes = { taskId, label, start, end, desc: v('f_desc').trim(), note: v('f_note').trim(), value: v('f_value') || null, excl: v('f_excl'), waitReason: v('f_wait') };
      const joinEl = document.getElementById('f_join');
      const timesChanged = isNew || row.start !== start || row.end !== end;
      const join = !!(joinEl && joinEl.checked && timesChanged);
      if (join) {
        const err = C.joinCheck(S, { id: row ? row.id : null, jobId: job.id, laneId: row ? row.laneId : el.dataset.lane, start, end });
        if (err) return alert(err + '\n\nOr untick “Keep the rows around it joined” to save the times exactly as typed.');
      }
      rememberPhrase(changes.desc);
      clearUndo(job.id);
      let target = row;
      if (isNew) {
        const nr = Object.assign(
          { id: C.uid('r'), jobId: job.id, studyId: job.studyId, laneId: el.dataset.lane, method: 'added in edit', edited: 'added later', auto: [], deleted: null, reminders: [], equip: !!stateEl },
          changes
        );
        S.rows.push(nr);
        C.log(S, 'row.add', { studyId: job.studyId, jobId: job.id, laneId: nr.laneId, rowId: nr.id, after: C.clone(nr) });
        target = nr;
      } else {
        C.editRow(S, row, changes, row.start !== start || row.end !== end ? 'time edited' : 'edited');
      }
      const moved = join ? C.joinRow(S, target) : [];
      if (end == null) {
        const lane = job.lanes.find((l) => l.id === target.laneId);
        if (lane) lane.stopped = false;
      }
      save();
      closeModal();
      render();
      if (moved.length) toast(`Saved. ${moved.length} row${moved.length > 1 ? 's' : ''} around it moved so there’s no gap or overlap.`, 3500);
    },
    deleteRow: (el) => {
      const row = S.rows.find((r) => r.id === el.dataset.row);
      if (!row) return;
      const job = getJob(row.jobId);
      const st = C.study(S, job.studyId);
      const { prev, next } = C.laneNeighbors(S, row);
      const def = S.settings.gapFill || 'prev';
      const opts = [];
      if (prev) opts.push(['prev', `Stretch the row before — “${esc(C.rowLabel(st, prev))}” runs until ${next ? C.fmtClock(next.start) : row.end ? C.fmtClock(row.end) : 'now (keeps running)'}`]);
      if (next) opts.push(['next', `Start the row after earlier — “${esc(C.rowLabel(st, next))}” starts at ${prev && prev.end != null ? C.fmtClock(Math.min(prev.end, row.start)) : C.fmtClock(row.start)}`]);
      if (prev && next) opts.push(['split', 'Split the time between both rows (meet in the middle)']);
      opts.push(['none', 'Leave a gap (time not logged)']);
      const pick = opts.some((o) => o[0] === def) ? def : opts[0][0];
      openModal(`<h2>Delete this row?</h2>
        <p><b>${esc(laneName(job, row.laneId))} · ${esc(C.rowLabel(st, row))}</b><br><span class="muted">${C.fmtClock(row.start)}–${row.end ? C.fmtClock(row.end) : 'running'} · ${C.fmtDur(C.durSec(row))}</span></p>
        <p><b>Fill the time it leaves behind</b> so the worker’s timeline has no hole:</p>
        <div class="col">${opts.map(([k, l]) => `<label class="check line opt"><input type="radio" name="gf" value="${k}" ${k === pick ? 'checked' : ''}><span>${l}</span></label>`).join('')}</div>
        <p class="muted">Default choice: Settings → Edit timeline. The deleted row stays in the raw event log; moved rows are flagged “edited”.</p>
        <div class="row"><button class="btn danger" data-act="deleteRowGo" data-row="${row.id}">Delete row</button><button class="btn" data-act="closeModal">Cancel</button></div>`);
    },
    deleteRowGo: (el) => {
      const row = S.rows.find((r) => r.id === el.dataset.row);
      if (!row) return closeModal();
      const picked = document.querySelector('input[name="gf"]:checked');
      const res = C.deleteRowFill(S, row, picked ? picked.value : 'none');
      clearUndo(row.jobId);
      save();
      closeModal();
      render();
      toast(res.fill === 'none' ? 'Row deleted (gap left).' : 'Row deleted and the gap filled.');
    },
    closeGaps: (el) => {
      const job = getJob(view.jobId);
      const gaps = C.laneGaps(S, job, el.dataset.lane).filter((g) => g.kind === 'gap');
      if (!gaps.length) return toast('No gaps to close.');
      const tot = gaps.reduce((a, g) => a + g.sec, 0);
      if (!confirm(`Close ${gaps.length} gap${gaps.length > 1 ? 's' : ''} (${C.fmtDur(tot)} in total) for ${laneName(job, el.dataset.lane)}?\n\nEach row before a gap runs until the next row starts. Paused time is never filled.`)) return;
      const n = C.closeGaps(S, job, el.dataset.lane);
      clearUndo(job.id);
      save();
      render();
      toast(`Closed ${n} gap${n === 1 ? '' : 's'}.`);
    },
    settingsReset: () => {
      if (!confirm('Put every setting on this phone back to the default? (Your studies and jobs are not touched.)')) return;
      const before = C.clone(S.settings);
      S.settings = C.defaultSettings();
      C.log(S, 'settings.reset', { before });
      save();
      render();
      toast('Settings back to defaults.');
    },
    // ----- study setup
    studyTab: (el) => go('study', { tab: el.dataset.tab }),
    addCat: () => {
      const st = C.study(S);
      const name = prompt('Category name (e.g., 300 Premise)');
      if (!name) return;
      st.categories.push({ id: C.uid('c'), name: name.trim() });
      markPackDirty(st);
      save();
      render();
    },
    catMove: (el) => {
      const st = C.study(S);
      const i = st.categories.findIndex((c) => c.id === el.dataset.id);
      const j = i + +el.dataset.d;
      if (j < 0 || j >= st.categories.length) return;
      [st.categories[i], st.categories[j]] = [st.categories[j], st.categories[i]];
      markPackDirty(st);
      save();
      render();
    },
    catDel: (el) => {
      const st = C.study(S);
      const used = st.tasks.filter((t) => t.catId === el.dataset.id);
      if (used.length) return alert('Move or delete the tasks in this category first.');
      st.categories = st.categories.filter((c) => c.id !== el.dataset.id);
      markPackDirty(st);
      save();
      render();
    },
    catValue: (el) => {
      const st = C.study(S);
      st.tasks.filter((t) => t.catId === el.dataset.id).forEach((t) => (t.value = el.dataset.v));
      markPackDirty(st);
      save();
      render();
    },
    addTask: (el) => {
      const st = C.study(S);
      const inp = document.getElementById('newTask_' + el.dataset.id);
      const name = inp.value.trim();
      if (!name) return;
      if (st.tasks.some((t) => C.normLabel(t.name) === C.normLabel(name) && !t.hidden)) return alert('That task already exists.');
      const t = { id: C.uid('t'), name, code: C.parseCode(name), catId: el.dataset.id, value: '', order: st.tasks.filter((x) => x.catId === el.dataset.id).length, hidden: false };
      st.tasks.push(t);
      markPackDirty(st);
      C.log(S, 'task.add', { studyId: st.id, task: C.clone(t), where: 'builder' });
      save();
      render();
    },
    taskMove: (el) => {
      const st = C.study(S);
      const t = C.taskById(st, el.dataset.id);
      const list = C.orderedTasks(st).filter((x) => x.catId === t.catId);
      const i = list.indexOf(t);
      const j = i + +el.dataset.d;
      if (j < 0 || j >= list.length) return;
      [list[i], list[j]] = [list[j], list[i]];
      list.forEach((x, k) => (x.order = k));
      markPackDirty(st);
      save();
      render();
    },
    taskHide: (el) => {
      const st = C.study(S);
      const t = C.taskById(st, el.dataset.id);
      t.hidden = !t.hidden;
      markPackDirty(st);
      save();
      render();
    },
    taskDel: (el) => {
      const st = C.study(S);
      if (C.liveRows(S).some((r) => r.taskId === el.dataset.id)) return alert('Rows use this task. Hide it instead, or move its rows in Labels & re-code.');
      st.tasks = st.tasks.filter((t) => t.id !== el.dataset.id);
      markPackDirty(st);
      save();
      render();
    },
    wbsPaste: () =>
      openModal(`<h2>Paste a WBS</h2>
        <p>In Excel, select the WBS block — the category names across the top and the task codes below each one — copy, and paste here. A list with <b>Category</b>, <b>Task</b> and optional <b>Value</b> columns also works.</p>
        <textarea id="wbsText" rows="8" placeholder="100 SOD	200 Premise Prep	…&#10;101 Morning Meeting	201 Make Initial Contact	…"></textarea>
        <label class="check"><input type="checkbox" id="wbsReplace">Replace the current list (old codes are hidden, never deleted)</label>
        <div class="row"><button class="btn primary" data-act="wbsGo">Import</button><button class="btn" data-act="closeModal">Cancel</button></div>`),
    wbsGo: () => {
      const st = C.study(S);
      const parsed = C.parseWbs(document.getElementById('wbsText').value);
      const n = parsed.categories.reduce((a, c) => a + c.tasks.length, 0);
      if (!n) return alert('No tasks found. Copy the category row and the codes under it.');
      C.applyWbs(st, parsed, document.getElementById('wbsReplace').checked);
      markPackDirty(st);
      C.log(S, 'wbs.import', { studyId: st.id, categories: parsed.categories.length, tasks: n });
      save();
      closeModal();
      render();
      toast(`Imported ${n} tasks in ${parsed.categories.length} categories. Set default Values next.`, 4000);
    },
    recode: (el) => {
      const st = C.study(S);
      const taskId = document.getElementById('rc_' + el.dataset.i).value;
      if (!taskId) return alert('Choose a task first.');
      const n = C.recodeLabel(S, st, el.dataset.key, taskId);
      save();
      render();
      toast(`Re-coded ${n} rows.`);
    },
    labelToTask: (el) => {
      const st = C.study(S);
      if (!st.categories.length) {
        st.categories.push({ id: C.uid('c'), name: 'General' });
      }
      openModal(`<h2>New task from “${esc(el.dataset.label)}”</h2>
        <label>Task name<input id="lt_name" value="${esc(el.dataset.label)}" autocomplete="off"></label>
        <div class="two"><label>Category<select id="lt_cat">${st.categories.map((c) => `<option value="${c.id}">${esc(c.name)}</option>`).join('')}</select></label>
        <label>Default value<select id="lt_val"><option value="">—</option>${C.VALUES.map((v) => `<option>${v}</option>`).join('')}</select></label></div>
        <div class="row"><button class="btn primary" data-act="labelToTaskGo" data-key="${esc(el.dataset.key)}">Create and re-code</button><button class="btn" data-act="closeModal">Cancel</button></div>`);
    },
    labelToTaskGo: (el) => {
      const st = C.study(S);
      const name = document.getElementById('lt_name').value.trim();
      if (!name) return;
      const catId = document.getElementById('lt_cat').value;
      const t = { id: C.uid('t'), name, code: C.parseCode(name), catId, value: document.getElementById('lt_val').value, order: st.tasks.filter((x) => x.catId === catId).length, hidden: false };
      st.tasks.push(t);
      C.log(S, 'task.add', { studyId: st.id, task: C.clone(t), where: 'from label' });
      const n = C.recodeLabel(S, st, el.dataset.key, t.id);
      markPackDirty(st);
      save();
      closeModal();
      render();
      toast(`Created “${name}” and re-coded ${n} rows.`);
    },
    recodeTask: () => {
      const st = C.study(S);
      const from = document.getElementById('rc_from').value;
      const to = document.getElementById('rc_to').value;
      if (!from || !to || from === to) return alert('Choose two different tasks.');
      if (!confirm('Move every row from “' + C.taskById(st, from).name + '” to “' + C.taskById(st, to).name + '”?')) return;
      const n = C.recodeTask(S, st, from, to);
      save();
      render();
      toast(`Moved ${n} rows.`);
    },
    savePack: () => {
      const st = C.study(S);
      if (st.packDirty) {
        st.packVersion++;
        st.packDirty = false;
      }
      const pack = C.studyPack(st);
      const name = `StudyPack_${clean(st.name)}_v${st.packVersion}_${C.ymd()}.json`;
      C.log(S, 'pack.save', { studyId: st.id, packVersion: st.packVersion, file: name });
      save();
      saveBlob(new Blob([JSON.stringify(pack, null, 1)], { type: 'application/json' }), name).then((r) => {
        if (r !== 'cancelled') toast('Study pack saved: ' + name, 3500);
        render();
      });
    },
    deleteStudy: async () => {
      const st = C.study(S);
      const jobs = S.jobs.filter((j) => j.studyId === st.id);
      if (!confirm(`Delete study “${st.name}”${jobs.length ? ' and its ' + jobs.length + ' jobs' : ''} from this phone?`)) return;
      if (jobs.some((j) => !j.exportedAt) && !confirm('Some jobs are not exported. Delete anyway?')) return;
      const ids = new Set(jobs.map((j) => j.id));
      await deleteJobMedia(Array.from(ids));
      S.rows = S.rows.filter((r) => !ids.has(r.jobId));
      S.notes = S.notes.filter((n) => !ids.has(n.jobId));
      S.jobs = S.jobs.filter((j) => !ids.has(j.id));
      S.studies = S.studies.filter((s) => s.id !== st.id);
      S.activeStudyId = S.studies[0] ? S.studies[0].id : null;
      C.log(S, 'study.delete', { name: st.name });
      save();
      go('home');
    },
    // ----- export
    tidyAll: () => {
      const st = C.study(S);
      const n = C.tidyAll(S, st, ui.exportJobIds, false);
      clearUndo();
      save();
      render();
      toast(`Applied ${n} fix${n === 1 ? '' : 'es'}.`);
    },
    fixOne: (el) => {
      const issue = ui.lastIssues.find((i) => i.id === el.dataset.id);
      if (!issue) return;
      if (C.applyFix(S, issue)) {
        clearUndo();
        save();
        render();
        toast('Fixed.');
      }
    },
    doExport: () => {
      const st = C.study(S);
      const sel = ui.exportJobIds;
      if (!sel.length) return;
      const profile = st.profiles.find((p) => p.id === st.activeProfileId) || st.profiles[0];
      const jobs = sel.map(getJob).filter(Boolean);
      const counts = {};
      jobs.forEach((j) => (counts[j.observer] = (counts[j.observer] || 0) + 1));
      const observer = Object.entries(counts).sort((a, b) => b[1] - a[1])[0][0];
      const fn = C.exportFileName(S, st, observer);
      let bytes;
      try {
        bytes = window.XLSXLite.build(C.buildWorkbookSheets(S, st, sel, profile));
      } catch (e) {
        return alert('Export failed: ' + e.message);
      }
      const blob = new Blob([bytes], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
      saveBlob(blob, fn.name).then((res) => {
        if (res === 'cancelled') return toast('Not saved.');
        S.exportNames[fn.base] = fn.n;
        jobs.forEach((j) => {
          if (j.status === 'ended') j.exportedAt = Date.now();
        });
        C.log(S, 'export', { studyId: st.id, file: fn.name, jobIds: sel, profile: profile.name, how: res });
        save();
        ui.exportJobIds = null;
        render();
        toast('Saved ' + fn.name, 4000);
      });
    },
    copyRows: (el) => {
      const st = C.study(S);
      const profile = st.profiles.find((p) => p.id === st.activeProfileId) || st.profiles[0];
      const text = C.profileTsv(profile, C.exportRows(S, st, ui.exportJobIds), el.dataset.hdr === '1');
      const fallback = () =>
        openModal(`<h2>Copy these rows</h2><p class="muted">Select all and copy, then paste into Excel.</p><textarea rows="10" readonly>${esc(text)}</textarea><button class="btn" data-act="closeModal">Done</button>`);
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(() => toast('Copied. Paste at the first empty row in Excel.'), fallback);
      } else fallback();
      C.log(S, 'copy', { studyId: st.id, jobIds: ui.exportJobIds, profile: profile.name });
      save();
    },
    // ----- profile builder
    profNew: () => {
      const st = C.study(S);
      const p = C.defaultProfile('New profile');
      st.profiles.push(p);
      ui.profileId = p.id;
      markPackDirty(st);
      save();
      render();
    },
    profDup: () => {
      const st = C.study(S);
      const src = st.profiles.find((x) => x.id === ui.profileId);
      const p = Object.assign(C.clone(src), { id: C.uid('p'), name: src.name + ' (copy)' });
      st.profiles.push(p);
      ui.profileId = p.id;
      markPackDirty(st);
      save();
      render();
    },
    profDel: () => {
      const st = C.study(S);
      if (st.profiles.length < 2 || !confirm('Delete this profile?')) return;
      st.profiles = st.profiles.filter((x) => x.id !== ui.profileId);
      if (!st.profiles.some((x) => x.id === st.activeProfileId)) st.activeProfileId = st.profiles[0].id;
      ui.profileId = st.activeProfileId;
      markPackDirty(st);
      save();
      render();
    },
    profUse: () => {
      const st = C.study(S);
      st.activeProfileId = ui.profileId;
      markPackDirty(st);
      save();
      render();
      toast('Export will use this profile.');
    },
    colMove: (el) => {
      const p = curProfile();
      const i = +el.dataset.i;
      const j = i + +el.dataset.d;
      if (j < 0 || j >= p.cols.length) return;
      [p.cols[i], p.cols[j]] = [p.cols[j], p.cols[i]];
      markPackDirty(C.study(S));
      save();
      render();
    },
    colDel: (el) => {
      const p = curProfile();
      p.cols.splice(+el.dataset.i, 1);
      markPackDirty(C.study(S));
      save();
      render();
    },
    colBlank: () => {
      const p = curProfile();
      p.cols.push({ field: 'blank', header: 'Blank' });
      markPackDirty(C.study(S));
      save();
      render();
    },
    matchTemplate: () => {
      const st = C.study(S);
      const cols = C.matchHeaders(document.getElementById('matchText').value);
      if (!cols.length) return alert('Paste a header row first.');
      const p = { id: C.uid('p'), name: 'Matched ' + C.ymd(), sheetName: 'MTS_Paste', cols };
      st.profiles.push(p);
      ui.profileId = p.id;
      markPackDirty(st);
      save();
      render();
      const miss = cols.filter((c) => c.field === 'blank').map((c) => c.header);
      alert(`Built a profile with ${cols.length} columns.` + (miss.length ? `\n\nThe app can’t fill these, so they’ll be blank: ${miss.join(', ')}` : '\n\nEvery column was recognized.'));
    },
    // ----- backup
    saveBackup: () => {
      const name = `TS_Backup_${C.ymd()}_${C.fmtClock(Date.now()).slice(0, 5).replace(':', '')}.json`;
      const prev = S.lastBackupAt;
      S.lastBackupAt = Date.now();
      const blob = new Blob([JSON.stringify(C.backupObject(S))], { type: 'application/json' });
      saveBlob(blob, name).then((r) => {
        if (r === 'cancelled') {
          S.lastBackupAt = prev;
          return toast('Backup not saved.');
        }
        C.log(S, 'backup.save', { file: name });
        save();
        closeModal();
        render();
        toast('Backup saved: ' + name, 3500);
      });
    },
    restore: (el) => {
      const mode = el.dataset.mode;
      pickFile('.json,application/json', (text) => {
        let b;
        try {
          b = JSON.parse(text);
        } catch (e) {
          return alert('That file could not be read.');
        }
        if (mode === 'replace' && !confirm('Replace EVERYTHING on this phone with this backup?')) return;
        try {
          S = C.restoreBackup(S, b, mode);
          C.log(S, 'backup.restore', { mode, saved: b.saved });
          if (!S.activeStudyId && S.studies[0]) S.activeStudyId = S.studies[0].id;
          save();
          go('home');
          toast('Backup restored (' + mode + ').');
        } catch (e) {
          alert(e.message);
        }
      });
    },
    wipe: () => {
      if (!confirm('Delete ALL data on this phone?')) return;
      if (!confirm('Last check: have you exported and backed up? This cannot be undone.')) return;
      S = C.emptyState();
      Store.clearBlobs().catch(() => {});
      save();
      go('home');
    },
    // ===== v0.3 actions =====
    lap: (el) => {
      const job = getJob(view.jobId);
      const res = C.lapTask(S, job, el.dataset.lane);
      if (!res || !res.row) return;
      ui.selLane[job.id] = el.dataset.lane;
      pushUndo({ rowId: res.row.id, jobId: job.id });
      save();
      render();
      feedback(el.dataset.lane);
    },
    equipState: (el) => {
      const job = getJob(view.jobId);
      doStart(job, el.dataset.lane, { label: el.dataset.v }, 'state');
    },
    addEquip: () => {
      const job = getJob(view.jobId);
      const st = C.study(S, job.studyId);
      openModal(`<h2>Add equipment</h2><label>Type<select id="e_type">${st.equipTypes.map((t) => `<option>${esc(t)}</option>`).join('')}</select></label>
        <label>Unit # / name (optional)<input id="e_name" autocomplete="off"></label>
        <div class="row"><button class="btn primary" data-act="addEquipGo">Add</button><button class="btn" data-act="closeModal">Cancel</button></div>`);
    },
    addEquipGo: () => {
      const job = getJob(view.jobId);
      const lane = C.addLane(S, job, document.getElementById('e_type').value, document.getElementById('e_name').value.trim(), false, 'equip');
      if (lane) ui.selLane[job.id] = lane.id;
      save();
      closeModal();
      render();
    },
    routinePick: () => {
      const job = getJob(view.jobId);
      const st = C.study(S, job.studyId);
      openModal(`<h2>Routine for ${esc(job.code)}</h2>${st.routines.length ? '' : '<p class="muted">No routines yet. Build one in Study setup → Routines.</p>'}
        <div class="col">${[{ id: '', name: 'None', steps: null }].concat(st.routines)
          .map((r) => `<button class="btn block ${r.id === (job.routineId || '') ? 'primary' : ''}" data-act="routineSet" data-id="${r.id}">${esc(r.name)}${r.steps ? ' · ' + r.steps.length + ' steps' : ''}</button>`)
          .join('')}</div><button class="btn block" data-act="closeModal">Close</button>`);
    },
    routineSet: (el) => {
      const job = getJob(view.jobId);
      const before = job.routineId;
      job.routineId = el.dataset.id || null;
      C.log(S, 'job.routine', { studyId: job.studyId, jobId: job.id, before, after: job.routineId });
      save();
      closeModal();
      render();
    },
    draftEqAdd: () => {
      if (ui.draftEquip.length < 3) ui.draftEquip.push({ type: C.study(S).equipTypes[0] || 'Equipment', name: '' });
      render();
    },
    draftEqDel: (el) => {
      ui.draftEquip.splice(+el.dataset.i, 1);
      render();
    },
    taskLap: (el) => {
      const st = C.study(S);
      const t = C.taskById(st, el.dataset.id);
      t.lap = !t.lap;
      markPackDirty(st);
      save();
      render();
    },
    eqStateAdd: () => {
      const st = C.study(S);
      st.equipStates.push({ name: 'New state', value: '', kind: 'working' });
      markPackDirty(st);
      save();
      render();
    },
    eqStateDel: (el) => {
      const st = C.study(S);
      if (st.equipStates.length < 2) return;
      st.equipStates.splice(+el.dataset.i, 1);
      markPackDirty(st);
      save();
      render();
    },
    routineNew: () => {
      const st = C.study(S);
      const name = (document.getElementById('rt_name') || {}).value || '';
      const r = { id: C.uid('rt'), name: name.trim() || 'New routine', role: '', steps: [] };
      st.routines.push(r);
      markPackDirty(st);
      C.log(S, 'routine.create', { studyId: st.id, routine: C.clone(r), from: 'empty' });
      save();
      render();
    },
    routineFromJob: () => {
      const st = C.study(S);
      const [jobId, laneId] = String(document.getElementById('rt_src').value).split('|');
      const job = getJob(jobId);
      if (!job) return;
      const name = document.getElementById('rt_name').value.trim();
      const r = C.routineFromLane(S, st, job, laneId, name);
      markPackDirty(st);
      save();
      render();
      toast(`Saved “${r.name}” with ${r.steps.length} steps. Remove any one-off steps below.`, 4000);
    },
    routineDel: (el) => {
      const st = C.study(S);
      const r = C.routineById(st, el.dataset.id);
      if (!r || !confirm('Delete the routine “' + r.name + '”? Timed rows are not changed.')) return;
      st.routines = st.routines.filter((x) => x.id !== r.id);
      C.log(S, 'routine.delete', { studyId: st.id, routine: C.clone(r) });
      markPackDirty(st);
      save();
      render();
    },
    routineStepAdd: (el) => {
      const st = C.study(S);
      const r = C.routineById(st, el.dataset.id);
      const k = (document.getElementById('rs_' + r.id) || {}).value;
      if (!k) return;
      r.steps.push(k);
      markPackDirty(st);
      save();
      render();
    },
    routineStepMove: (el) => {
      const st = C.study(S);
      const r = C.routineById(st, el.dataset.id);
      const i = +el.dataset.i;
      const j = i + +el.dataset.d;
      if (j < 0 || j >= r.steps.length) return;
      [r.steps[i], r.steps[j]] = [r.steps[j], r.steps[i]];
      markPackDirty(st);
      save();
      render();
    },
    routineStepDel: (el) => {
      const st = C.study(S);
      const r = C.routineById(st, el.dataset.id);
      r.steps.splice(+el.dataset.i, 1);
      markPackDirty(st);
      save();
      render();
    },
    chainAdd: () => {
      const st = C.study(S);
      st.chains.push({ id: C.uid('ch'), on: true, role: st.roles[0] || '', when: 'starts', key: '', targetRole: '*crew', doKey: '' });
      markPackDirty(st);
      save();
      render();
    },
    chainDel: (el) => {
      const st = C.study(S);
      const r = st.chains.find((x) => x.id === el.dataset.id);
      if (!r || !confirm('Delete this auto-chain rule?')) return;
      st.chains = st.chains.filter((x) => x.id !== r.id);
      C.log(S, 'chain.delete', { studyId: st.id, rule: C.clone(r), text: C.chainText(st, r) });
      markPackDirty(st);
      save();
      render();
    },
    chainApprove: (el) => {
      const st = C.study(S);
      const x = (ui.chainSug || []).find((y) => y.sig === el.dataset.sig);
      if (!x) return;
      const r = { id: C.uid('ch'), on: true, role: x.role, when: x.when, key: x.key, targetRole: x.targetRole, doKey: x.doKey };
      st.chains.push(r);
      C.log(S, 'chain.approve', { studyId: st.id, rule: C.clone(r), text: C.chainText(st, r), seen: x.n + ' of ' + x.of });
      markPackDirty(st);
      save();
      render();
      toast('Rule approved. It runs from the next tap.');
    },
    chainDismiss: (el) => {
      const st = C.study(S);
      st.chainDismissed.push(el.dataset.sig);
      markPackDirty(st);
      save();
      render();
    },
    // ===== Phase 2 actions =====
    photo: () => {
      const job = getJob(view.jobId);
      captureFile('photo', { jobId: job.id, laneId: ui.selLane[job.id] });
    },
    video: () => {
      const job = getJob(view.jobId);
      closeModal();
      captureFile('video', { jobId: job.id, laneId: ui.selLane[job.id] });
    },
    galleryPhoto: () => {
      const job = getJob(view.jobId);
      closeModal();
      captureFile('photo', { jobId: job.id, laneId: ui.selLane[job.id] }, true);
    },
    voice: () => {
      const job = getJob(view.jobId);
      startVoice({ jobId: job.id, laneId: ui.selLane[job.id], purpose: 'Voice note' });
    },
    voiceStop: () => {
      if (ui.rec && ui.rec.rec.state !== 'inactive') ui.rec.rec.stop();
    },
    voiceCancel: () => {
      if (!ui.rec) return closeModal();
      ui.rec.cancel = true;
      if (ui.rec.rec.state !== 'inactive') ui.rec.rec.stop();
    },
    more: () => {
      const job = getJob(view.jobId);
      openModal(`<h2>More</h2><div class="moregrid">
        <button class="tile" data-act="video"><span>🎥</span>Video</button>
        <button class="tile" data-act="galleryPhoto"><span>🖼</span>Photo from gallery</button>
        <button class="tile" data-act="details"><span>✏️</span>Details<small>description · value · wait reason</small></button>
        <button class="tile" data-act="${job.paused ? 'resume' : 'pause'}"><span>${job.paused ? '▶' : '⏸'}</span>${job.paused ? 'Resume all' : 'Pause all'}<small>lunch · observer break</small></button>
        <button class="tile" data-act="lock"><span>🔒</span>Pocket lock</button>
        <button class="tile" data-act="addWorker" ${C.workerLanes(job).length >= 5 ? 'disabled' : ''}><span>➕</span>Add worker</button>
          <button class="tile" data-act="addEquip" ${job.lanes.filter((l) => l.kind === 'equip').length >= 3 ? 'disabled' : ''}><span>🚜</span>Add equipment</button>
          <button class="tile" data-act="routinePick"><span>📋</span>Routine<small>${esc((C.routineById(C.study(S, job.studyId), job.routineId) || {}).name || 'none')}</small></button>
        <button class="tile" data-act="go" data-to="edit" data-job="${job.id}"><span>🕒</span>Edit timeline</button>
        <button class="tile" data-act="gps" data-job="${job.id}"><span>📍</span>${job.gps ? 'Update GPS' : 'Capture GPS'}</button>
        <button class="tile" data-act="briefing"><span>ℹ️</span>Crew briefing</button>
        <button class="tile" data-act="go" data-to="settings" data-job="${job.id}"><span>⚙️</span>Settings<small>undo · text · sound</small></button>
      </div><button class="btn block" data-act="closeModal">Close</button>`);
    },
    crew: () => {
      const job = getJob(view.jobId);
      const u = job && undoTop(job.id);
      if (!u) return;
      const made = C.applyToCrew(S, job, u.rowId);
      u.crewIds = made;
      showUndoBar();
      save();
      render();
      toast(made.length ? `Started the same task for ${made.length} more worker${made.length > 1 ? 's' : ''}.` : 'Everyone is already on that task (or not started yet).');
    },
    pause: () => {
      openModal(`<h2>Pause all timing</h2><p class="muted">Every running task stops now. Time while paused is not logged and is not flagged as a gap. Tap “Resume all” to restart each worker’s task.</p>
        <div class="chipset">${['Lunch', 'Observer break', 'Weather', 'Other'].map((r) => `<button class="chip" data-act="pauseGo" data-v="${r}">${r}</button>`).join('')}</div>
        <button class="btn block" data-act="closeModal">Cancel</button>`);
    },
    pauseGo: (el) => {
      const job = getJob(view.jobId);
      C.pauseJob(S, job, el.dataset.v);
      clearUndo(job.id);
      save();
      closeModal();
      render();
    },
    resume: () => {
      const job = getJob(view.jobId);
      const made = C.resumeJob(S, job, true);
      clearUndo(job.id);
      save();
      closeModal();
      render();
      toast(`Resumed ${made.length} worker${made.length === 1 ? '' : 's'}.`);
    },
    lock: () => {
      ui.locked = true;
      closeModal();
      render();
    },
    gps: (el) => {
      const job = getJob(el.dataset.job || view.jobId);
      toast('Getting GPS…', 20000);
      getGps().then(
        (g) => {
          const before = job.gps;
          job.gps = g;
          C.log(S, 'job.gps', { studyId: job.studyId, jobId: job.id, before, after: g });
          save();
          closeModal();
          render();
          toast(`GPS saved (±${g.acc} m).`);
        },
        (e) => toast(e.message, 4500)
      );
    },
    draftGps: () => {
      toast('Getting GPS…', 20000);
      getGps().then(
        (g) => {
          ui.draftJob.gps = g;
          render();
          toast(`GPS saved (±${g.acc} m).`);
        },
        (e) => toast(e.message, 4500)
      );
    },
    draftCond: (el) => {
      const d = ui.draftJob;
      d.conditions = d.conditions || [];
      d.conditions = d.conditions.includes(el.dataset.v) ? d.conditions.filter((x) => x !== el.dataset.v) : d.conditions.concat(el.dataset.v);
      render();
    },
    // ----- reminders
    remPhoto: () => {
      const job = getJob(view.jobId);
      const item = ui.reminderQueue.find((q) => q.jobId === job.id);
      if (!item) return;
      captureFile('photo', { jobId: job.id, laneId: item.laneId, rowId: item.rowId, reminder: item, purpose: 'reminder' });
    },
    remAnswer: (el) => {
      const job = getJob(view.jobId);
      const item = ui.reminderQueue.find((q) => q.jobId === job.id);
      if (!item) return;
      answerReminder(item, el.dataset.resp);
      render();
    },
    remWait: (el) => {
      const job = getJob(view.jobId);
      const item = ui.reminderQueue.find((q) => q.jobId === job.id);
      if (!item) return;
      const row = S.rows.find((r) => r.id === item.rowId);
      if (row) {
        const before = row.waitReason;
        row.waitReason = el.dataset.v;
        C.log(S, 'row.waitReason', { studyId: row.studyId, jobId: row.jobId, laneId: row.laneId, rowId: row.id, before, after: row.waitReason });
      }
      answerReminder(item, 'wait reason: ' + el.dataset.v);
      render();
    },
    remChange: () => {
      const job = getJob(view.jobId);
      const item = ui.reminderQueue.find((q) => q.jobId === job.id);
      if (!item) return;
      answerReminder(item, 'changed task');
      if (item.laneId) ui.selLane[job.id] = item.laneId;
      render();
      const pad = document.querySelector('.pad');
      if (pad) pad.scrollIntoView({ behavior: 'smooth' });
      toast('Pick the new task on the pad.');
    },
    remSnooze: () => {
      const job = getJob(view.jobId);
      const item = ui.reminderQueue.find((q) => q.jobId === job.id);
      if (!item) return;
      ui.reminderQueue = ui.reminderQueue.filter((q) => q !== item);
      ui.snoozed.push({ item, until: Date.now() + snoozeMin() * 60000 });
      C.log(S, 'reminder.snooze', { jobId: job.id, rowId: item.rowId, laneId: item.laneId });
      save();
      render();
    },
    remOff: () => {
      const job = getJob(view.jobId);
      const st = C.study(S, job.studyId);
      const item = ui.reminderQueue.find((q) => q.jobId === job.id);
      if (!item) return;
      const rule = ruleById(st, item.ruleId);
      if (rule && confirm('Turn off this reminder for the whole study?\n\n“' + rule.text + '”\n\n(Turn it back on in Study setup → Reminders.)')) {
        rule.on = false;
        markPackDirty(st);
        ui.reminderQueue = ui.reminderQueue.filter((q) => q.ruleId !== rule.id);
        C.log(S, 'reminder.off', { studyId: st.id, text: rule.text });
        save();
        render();
      }
    },
    // ----- wrap-up
    setOutcome: (el) => {
      const job = getJob(el.dataset.job);
      const before = job.outcome;
      job.outcome = job.outcome === el.dataset.v ? '' : el.dataset.v;
      C.log(S, 'job.outcome', { studyId: job.studyId, jobId: job.id, before, after: job.outcome });
      save();
      render();
    },
    toggleIssue: (el) => toggleJobList(el, 'issues'),
    toggleCond: (el) => toggleJobList(el, 'conditions'),
    wrapPhoto: (el) => captureFile('photo', { jobId: el.dataset.job, purpose: 'job end (after photo)' }),
    wrapVoice: (el) => startVoice({ jobId: el.dataset.job, purpose: 'Job takeaway (about 20 s)', max: 60 }),
    wrapDone: (el) => {
      const job = getJob(el.dataset.job);
      job.wrapDone = true;
      C.log(S, 'job.wrapup', { studyId: job.studyId, jobId: job.id, outcome: job.outcome, issues: job.issues, conditions: job.conditions });
      save();
      go(el.dataset.to || 'home');
    },
    // ----- media in Edit
    mediaView: async (el) => {
      const m = S.media.find((x) => x.id === el.dataset.id);
      if (!m) return;
      let b;
      try { b = await Store.getBlob(m.id); } catch (e) { b = null; }
      if (!b) return alert('The file for ' + m.name + ' is not on this phone (it may have been restored from a backup without media).');
      const u = URL.createObjectURL(b);
      mediaUrls.push(u);
      const body = m.kind === 'photo' ? `<img class="viewer" src="${u}" alt="${esc(m.name)}">` : m.kind === 'video' ? `<video class="viewer" src="${u}" controls playsinline></video>` : `<audio src="${u}" controls></audio>`;
      openModal(`<h2>${esc(m.name)}</h2>${body}<p class="muted">${esc(C.fmtClock(m.t))} · ${bytesText(m.size || 0)}${m.caption ? ' · ' + esc(m.caption) : ''}</p>
        <div class="row"><button class="btn" data-act="mediaCaption" data-id="${m.id}">Caption</button><button class="btn danger" data-act="mediaDelete" data-id="${m.id}">Delete</button><button class="btn" data-act="closeModal">Close</button></div>`);
    },
    mediaCaption: (el) => {
      const m = S.media.find((x) => x.id === el.dataset.id);
      const c = prompt('Caption for ' + m.name, m.caption || '');
      if (c == null) return;
      const before = m.caption;
      m.caption = c.trim();
      C.log(S, 'media.caption', { jobId: m.jobId, rowId: m.rowId, name: m.name, before, after: m.caption });
      save();
      closeModal();
      render();
    },
    mediaDelete: async (el) => {
      const m = S.media.find((x) => x.id === el.dataset.id);
      if (!m || !confirm('Delete ' + m.name + ' from this phone? (The number is not reused.)')) return;
      m.deleted = 'user';
      try { await Store.delBlob(m.id); } catch (e) { /* ignore */ }
      C.log(S, 'media.delete', { jobId: m.jobId, rowId: m.rowId, name: m.name });
      save();
      closeModal();
      render();
    },
    // ----- media zip
    prepZip: async () => {
      const st = C.study(S);
      const ids = new Set(ui.exportJobIds || []);
      const list = C.liveMedia(S).filter((m) => ids.has(m.jobId));
      if (!list.length) return;
      ui.mediaZip = { busy: true };
      render();
      try {
        const files = [];
        let missing = 0;
        for (const m of list) {
          const b = await Store.getBlob(m.id);
          if (!b) { missing++; continue; }
          files.push({ name: m.file, data: new Uint8Array(await b.arrayBuffer()) });
        }
        const csv = ['Index name,File,Kind,Job,Time,Worker,Task,Caption'].concat(list.map((m) => {
          const job = getJob(m.jobId);
          const row = S.rows.find((r) => r.id === m.rowId);
          const q = (x) => '"' + String(x == null ? '' : x).replace(/"/g, '""') + '"';
          return [m.name, m.file, m.kind, job ? job.date + '_' + job.code : '', C.ymd(m.t) + ' ' + C.fmtClock(m.t), laneName(job, m.laneId), row ? C.rowLabel(st, row) : m.purpose, m.caption].map(q).join(',');
        }));
        files.push({ name: 'media_index.csv', data: new TextEncoder().encode('\ufeff' + csv.join('\r\n')) });
        const bytes = window.XLSXLite.zipStore(files);
        const jobs = list.map((m) => getJob(m.jobId)).filter(Boolean);
        const counts = {};
        jobs.forEach((j) => (counts[j.observer] = (counts[j.observer] || 0) + 1));
        const observer = Object.entries(counts).sort((a, b) => b[1] - a[1])[0][0];
        const fn = C.exportFileName(S, st, observer);
        const n = Math.max(1, S.exportNames[fn.base] || 1);
        ui.mediaZip = { blob: new Blob([bytes], { type: 'application/zip' }), name: fn.base + (n > 1 ? '_v' + n : '') + '_media.zip', count: files.length - 1, missing, key: Array.from(ids).sort().join(',') };
      } catch (e) {
        ui.mediaZip = null;
        alert('Could not build the media zip: ' + e.message + '\n\nTry fewer jobs at a time.');
      }
      render();
    },
    saveZip: () => {
      const z = ui.mediaZip;
      if (!z || !z.blob) return;
      saveBlob(z.blob, z.name).then((r) => {
        if (r === 'cancelled') return toast('Not saved.');
        C.log(S, 'export.media', { file: z.name, files: z.count });
        save();
        toast('Saved ' + z.name, 4000);
      });
    },
    // ----- snapshots, v0.1 copy, clean-up
    snapNow: () => snapshot('manual').then(() => { render(); toast('Saved an on-phone backup.'); }),
    snapRestore: async (el) => {
      const key = el.dataset.key;
      if (!confirm('Go back to the on-phone backup from ' + key + '?\n\nA backup of how things are right now is saved first, so you can undo this.')) return;
      await snapshot('before restore');
      const raw = await Store.getSnap(key);
      if (!raw) return alert('That backup could not be read.');
      S = C.upgradeState(Object.assign(C.emptyState(), JSON.parse(raw)));
      C.log(S, 'snapshot.restore', { key });
      save();
      go('home');
      toast('Restored the on-phone backup.');
    },
    legacyCopy: () => {
      const L = ui.legacy;
      if (!L) return;
      const before = S.studies.length;
      if (!S.studies.length && !S.jobs.length) {
        const keep = S.settings;
        S = C.upgradeState(Object.assign(C.emptyState(), C.clone(L)));
        S.settings = keep;
      } else {
        S = C.restoreBackup(S, { kind: 'time-study-backup', state: C.clone(L) }, 'merge');
      }
      if (!S.activeStudyId && S.studies[0]) S.activeStudyId = S.studies[0].id;
      S.legacyImported = Date.now();
      C.log(S, 'legacy.copy', { from: 'v0.1', studies: L.studies.length, jobs: (L.jobs || []).length, hadStudies: before });
      ui.legacy = null;
      save();
      snapshot('after copying v0.1 data');
      go('home');
      toast('Copied your v0.1 data. The v0.1 app still has its own copy.', 4500);
    },
    legacyLater: () => {
      S.legacyImported = 'skipped';
      ui.legacy = null;
      save();
      render();
    },
    clearOld: async () => {
      const old = oldExportedJobs();
      if (!old.length || !confirm(`Remove ${old.length} exported job${old.length > 1 ? 's' : ''} older than ${S.settings.clearDays} days (rows, notes, photos) from this phone?\n\nThey are already in your exported Excel files.`)) return;
      const ids = old.map((j) => j.id);
      await deleteJobMedia(ids);
      const set = new Set(ids);
      S.rows = S.rows.filter((r) => !set.has(r.jobId));
      S.notes = S.notes.filter((n) => !set.has(n.jobId));
      S.jobs = S.jobs.filter((j) => !set.has(j.id));
      C.log(S, 'jobs.clearOld', { count: ids.length, codes: old.map((j) => j.date + '_' + j.code) });
      save();
      render();
      toast('Cleared ' + ids.length + ' old jobs.');
    },
    // ----- study reminders editor
    remAdd: (el) => {
      const st = C.study(S);
      const kind = el.dataset.kind;
      const first = C.orderedTasks(st).find((t) => !t.hidden);
      const r = kind === 'taskStart' || kind === 'taskEnd'
        ? { id: C.uid('m'), on: true, when: kind, taskId: first ? first.id : '', ask: 'photo', text: kind === 'taskStart' ? 'Photo before this step starts' : 'Photo now that this step is done' }
        : { id: C.uid('m'), on: true, when: 'waitOver', minutes: 5, ask: 'waitReason', text: 'What are they waiting on?' };
      st.reminders.push(r);
      markPackDirty(st);
      save();
      render();
    },
    remDel: (el) => {
      const st = C.study(S);
      if (!confirm('Delete this reminder?')) return;
      st.reminders = st.reminders.filter((r) => r.id !== el.dataset.id);
      markPackDirty(st);
      save();
      render();
    },
    remDefaults: () => {
      const st = C.study(S);
      if (!confirm('Add the standard reminders (job start checklist, wait reason, no-tap check, 30-min auto-backup)?')) return;
      st.reminders = st.reminders.concat(C.defaultReminders());
      markPackDirty(st);
      save();
      render();
    },
  };

  function toggleJobList(el, key) {
    const job = getJob(el.dataset.job);
    const v = el.dataset.v;
    const before = (job[key] || []).slice();
    job[key] = before.includes(v) ? before.filter((x) => x !== v) : before.concat(v);
    C.log(S, 'job.' + key, { studyId: job.studyId, jobId: job.id, before, after: job[key] });
    save();
    render();
  }
  function oldExportedJobs() {
    const cut = Date.now() - (Number(S.settings.clearDays) || 30) * 86400000;
    return S.jobs.filter((j) => j.status === 'ended' && j.exportedAt && j.exportedAt < cut);
  }

  function curProfile() {
    const st = C.study(S);
    return st.profiles.find((x) => x.id === ui.profileId) || st.profiles[0];
  }
  function rememberPhrase(p) {
    if (!p) return;
    S.recentPhrases = [p].concat((S.recentPhrases || []).filter((x) => x !== p)).slice(0, 30);
  }

  async function requestWake() {
    try {
      ui.wakeLock = await navigator.wakeLock.request('screen');
      ui.wakeLock.addEventListener('release', () => {
        ui.wakeLock = null;
      });
      toast('Screen will stay on while the app is open.');
    } catch (e) {
      ui.wakeLock = null;
      toast('Could not keep the screen on. Set Auto-Lock to a longer time during studies.', 4500);
    }
  }

  // ----- change events (inputs, selects, checkboxes)
  const CHG = {
    pickStudy: (el) => {
      S.activeStudyId = el.value;
      ui.exportJobIds = null;
      ui.profileId = null;
      save();
      render();
    },
    draftField: (el) => (ui.draftJob[el.dataset.f] = el.value),
    draftRole: (el) => (ui.draftLanes[+el.dataset.i].role = el.value),
    draftName: (el) => (ui.draftLanes[+el.dataset.i].name = el.value),
    draftRef: (el) => (ui.draftLanes[+el.dataset.i].ref = el.checked),
    draftEqType: (el) => (ui.draftEquip[+el.dataset.i].type = el.value),
    draftEqName: (el) => (ui.draftEquip[+el.dataset.i].name = el.value),
    studyBool: (el) => {
      const st = C.study(S);
      st[el.dataset.f] = el.checked;
      markPackDirty(st);
      save();
    },
    eqState: (el) => {
      const st = C.study(S);
      const x = st.equipStates[+el.dataset.i];
      if (!x) return;
      const f = el.dataset.f;
      const v = el.value.trim();
      if (f === 'name' && !v) return render();
      if (f === 'name' && st.equipStates.some((y, k) => k !== +el.dataset.i && C.normLabel(y.name) === C.normLabel(v))) {
        alert('That state already exists.');
        return render();
      }
      x[f] = v;
      markPackDirty(st);
      save();
      if (f !== 'name') render();
    },
    routineName: (el) => {
      const st = C.study(S);
      const r = C.routineById(st, el.dataset.id);
      if (r && el.value.trim()) r.name = el.value.trim();
      markPackDirty(st);
      save();
    },
    routineRole: (el) => {
      const st = C.study(S);
      const r = C.routineById(st, el.dataset.id);
      if (r) r.role = el.value;
      markPackDirty(st);
      save();
    },
    chainField: (el) => {
      const st = C.study(S);
      const r = st.chains.find((x) => x.id === el.dataset.id);
      if (!r) return;
      const f = el.dataset.f;
      const isEqT = (t) => t !== '*crew' && st.equipTypes.includes(t) && !st.roles.includes(t);
      if (f === 'on') r.on = el.checked;
      else if (f === 'targetRole') {
        if (isEqT(el.value) !== isEqT(r.targetRole)) r.doKey = '';
        r.targetRole = el.value;
      } else r[f] = el.value;
      C.log(S, 'chain.edit', { studyId: st.id, ruleId: r.id, field: f, after: f === 'on' ? r.on : el.value });
      markPackDirty(st);
      save();
      render();
    },
    jobField: (el) => {
      const job = getJob(view.jobId);
      const before = job[el.dataset.f];
      job[el.dataset.f] = el.value.trim();
      C.log(S, 'job.edit', { studyId: job.studyId, jobId: job.id, field: el.dataset.f, before, after: job[el.dataset.f] });
      save();
    },
    catName: (el) => {
      const st = C.study(S);
      const c = C.catById(st, el.dataset.id);
      c.name = el.value.trim() || c.name;
      markPackDirty(st);
      save();
    },
    taskName: (el) => {
      const st = C.study(S);
      const t = C.taskById(st, el.dataset.id);
      const v = el.value.trim();
      if (!v) return render();
      C.log(S, 'task.rename', { studyId: st.id, taskId: t.id, before: t.name, after: v });
      t.name = v;
      t.code = C.parseCode(v);
      markPackDirty(st);
      save();
    },
    taskValue: (el) => {
      const st = C.study(S);
      C.taskById(st, el.dataset.id).value = el.value;
      markPackDirty(st);
      save();
      render();
    },
    studyField: (el) => {
      const st = C.study(S);
      st[el.dataset.f] = el.value.trim();
      markPackDirty(st);
      save();
      if (el.dataset.f === 'cycleStart') render();
    },
    studyList: (el) => {
      const st = C.study(S);
      st[el.dataset.f] = Array.from(new Set(el.value.split('\n').map((s) => s.trim()).filter(Boolean)));
      if (el.dataset.f === 'roles' && !st.roles.length) st.roles = ['Worker'];
      if (el.dataset.f === 'jobTypes' && !st.jobTypes.length) st.jobTypes = ['Standard'];
      if (el.dataset.f === 'equipTypes' && !st.equipTypes.length) st.equipTypes = ['Equipment'];
      markPackDirty(st);
      save();
    },
    tidy: (el) => {
      const st = C.study(S);
      const n = Number(el.value);
      if (isFinite(n) && n >= 0) st.tidy[el.dataset.f] = n;
      markPackDirty(st);
      save();
    },
    expJob: (el) => {
      const id = el.dataset.job;
      ui.exportJobIds = el.checked ? Array.from(new Set(ui.exportJobIds.concat(id))) : ui.exportJobIds.filter((x) => x !== id);
      render();
    },
    pickProfile: (el) => {
      const st = C.study(S);
      st.activeProfileId = el.value;
      save();
      render();
    },
    editProfile: (el) => {
      ui.profileId = el.value;
      render();
    },
    profField: (el) => {
      const p = curProfile();
      p[el.dataset.f] = el.value.trim() || p[el.dataset.f];
      markPackDirty(C.study(S));
      save();
    },
    colHeader: (el) => {
      const p = curProfile();
      p.cols[+el.dataset.i].header = el.value;
      markPackDirty(C.study(S));
      save();
    },
    setting: (el) => {
      const f = el.dataset.f;
      const before = S.settings[f];
      const NUM = ['photoMaxPx', 'clearDays', 'undoSec', 'undoDepth', 'msgTime', 'nextCount', 'textSize', 'snoozeMin'];
      S.settings[f] = el.type === 'checkbox' ? el.checked : NUM.includes(f) ? Math.max(0, Number(el.value) || 0) : el.value;
      if (f === 'clearDays' && !S.settings.clearDays) S.settings.clearDays = 30;
      if (f === 'backdateSecs') S.settings.backdateSecs = backdateList().join(',');
      if (f === 'undoSec' && ui.undoUntil) showUndoBar();
      if (f === 'autoWake' && !S.settings.autoWake && ui.wakeLock) {
        ui.wakeWanted = false;
        try { ui.wakeLock.release(); } catch (e) { /* ignore */ }
      }
      C.log(S, 'setting', { field: f, before, after: S.settings[f] });
      if (f === 'sound' && S.settings.sound) unlockAudio();
      save();
      render();
    },
    remField: (el) => {
      const st = C.study(S);
      const r = ruleById(st, el.dataset.id);
      if (!r) return;
      const f = el.dataset.f;
      if (f === 'on') r.on = el.checked;
      else if (f === 'minutes') r.minutes = Math.max(1, Number(el.value) || 1);
      else r[f] = el.value;
      if (f === 'when' && (r.when === 'waitOver' || r.when === 'noTap' || r.when === 'every') && !r.minutes) r.minutes = r.when === 'every' ? 30 : r.when === 'noTap' ? 10 : 5;
      markPackDirty(st);
      save();
      if (f !== 'text') render();
    },
    fieldTick: (el) => {
      const p = curProfile();
      const k = el.dataset.f;
      if (el.checked) p.cols.push({ field: k, header: CORE_HEADERS.get(k) || C.FIELD_MAP.get(k).label });
      else p.cols = p.cols.filter((c) => c.field !== k);
      markPackDirty(C.study(S));
      save();
      render();
    },
  };

  // =====================================================================
  // Wiring
  // =====================================================================
  document.addEventListener('click', (ev) => {
    unlockAudio();
    if (ui.locked && !ev.target.closest('.lock')) {
      ev.preventDefault();
      ev.stopPropagation();
      return;
    }
    const el = ev.target.closest('[data-act]');
    if (!el || el.disabled) return;
    const fn = A[el.dataset.act];
    if (!fn) return;
    // the dark area around a pop-up: only a tap on the area itself closes it
    if (el.dataset.act === 'modalBg') {
      if (ev.target === el && !ui.rec) closeModal();
      return;
    }
    // a tap on a text box or list inside a worker card should not switch workers
    if (el.dataset.act === 'selLane' && ev.target.closest('input,select,textarea,label')) return;
    ev.preventDefault();
    fn(el, ev);
  });
  document.addEventListener('change', (ev) => {
    const el = ev.target.closest('[data-chg]');
    if (el && CHG[el.dataset.chg]) CHG[el.dataset.chg](el, ev);
  });
  document.addEventListener('input', (ev) => {
    const el = ev.target.closest('[data-chg="draftField"]');
    if (el && ui.draftJob) ui.draftJob[el.dataset.f] = el.value;
    if (ev.target.matches('[data-lock]') && Number(ev.target.value) >= 95) {
      ui.locked = false;
      render();
      toast('Unlocked.');
    }
  });
  document.addEventListener('change', (ev) => {
    if (ev.target.matches('[data-lock]') && Number(ev.target.value) < 95) ev.target.value = 0; // snap back
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      if (ui.wakeWanted && !ui.wakeLock && 'wakeLock' in navigator) requestWake();
      checkReminders();
      if (view.name === 'live') render();
    }
  });
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    ui.installEvt = e;
    if (view.name === 'home') render();
  });
  setInterval(tick, 1000);

  function registerSW() {
    if (!('serviceWorker' in navigator)) return;
    navigator.serviceWorker
      .register('sw.js')
      .then((reg) => {
        const watch = (w) => {
          if (!w) return;
          w.addEventListener('statechange', () => {
            if (w.state === 'installed' && navigator.serviceWorker.controller) {
              ui.swWaiting = w;
              render();
            }
          });
        };
        if (reg.waiting && navigator.serviceWorker.controller) {
          ui.swWaiting = reg.waiting;
          render();
        }
        reg.addEventListener('updatefound', () => watch(reg.installing));
      })
      .catch(() => { /* offline first load or file:// */ });
    let reloaded = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (reloaded) return;
      reloaded = true;
      window.location.reload();
    });
  }

  async function init() {
    await Store.init();
    const loaded = await Store.read();
    if (loaded) S = Object.assign(C.emptyState(), loaded);
    if (loaded && loaded.appVersion && loaded.appVersion !== VERSION && Store.db) {
      // one on-phone backup of the data exactly as the older version left it (Backup & restore → On-phone auto-backups)
      try {
        await Store.putSnap(C.ymd() + ' ' + C.fmtClock(Date.now()) + ' · before v' + VERSION + ' update (from v' + loaded.appVersion + ')', JSON.stringify(loaded));
      } catch (e) { /* ignore */ }
      ui.upgradedFrom = loaded.appVersion;
    }
    C.upgradeState(S);
    if (ui.upgradedFrom) {
      C.log(S, 'app.update', { from: ui.upgradedFrom, to: VERSION });
      save();
    }
    if (!S.legacyImported) {
      try { ui.legacy = await readLegacy(); } catch (e) { ui.legacy = null; }
    }
    if (S.studies.length && !C.study(S)) S.activeStudyId = S.studies[0].id;
    const active = S.jobs.find((j) => j.status === 'active');
    view = active ? { name: 'live', jobId: active.id } : { name: 'home' };
    if (active && S.settings.autoWake) ui.wakeWanted = true;
    render();
    if (active) autoWake();
    const unexp = S.jobs.filter((j) => j.status === 'ended' && !j.exportedAt).length;
    if (ui.upgradedFrom) toast(`Updated to v${VERSION}. Your v${ui.upgradedFrom} data was backed up on the phone first.`, 5000);
    else if (unexp) toast(`${unexp} finished job${unexp > 1 ? 's' : ''} not exported yet.`, 3500);
    registerSW();
  }
  init();
})();
