/* TimeMachine main.js - start-up, the choose screen, the link to the bookmarklet, and the run. */
TM.params = new URLSearchParams(location.search);
TM.embedded = TM.params.get('embed') === '1' && window.parent !== window;
TM.running = false;
TM.stopFlag = false;
TM.startedAt = 0;
TM.lastLine = '';

/* ---------- the conversation with the bookmarklet (postMessage) ---------- */
TM.link = {
  pending: {}, nextId: 1, ready: false, bmVersion: 0, parentOrigin: '',
  send: function (msg) { try { window.parent.postMessage(msg, TM.link.parentOrigin || '*'); } catch (e) { } },
  /* sends msg and resolves with the answer (or { status: 0 } if none comes in time). Never rejects. */
  call: function (msg, timeoutMs) {
    return new Promise(function (resolve) {
      var id = TM.link.nextId++, timer;
      msg.id = id;
      timer = setTimeout(function () { delete TM.link.pending[id]; resolve({ status: 0, mode: 'error', ok: false, err: 'no answer', timedOut: true }); }, timeoutMs || 120000);
      TM.link.pending[id] = function (m) { clearTimeout(timer); delete TM.link.pending[id]; resolve(m); };
      TM.link.send(msg);
    });
  },
  hello: function () {
    return new Promise(function (resolve, reject) {
      var tries = 0, iv = setInterval(function () {
        if (TM.link.ready) { clearInterval(iv); resolve(); return; }
        if (++tries > 40) { clearInterval(iv); reject(new Error('The WellSky page did not answer. Close this window, open WellSky, and click the TimeMachine bookmark again.')); return; }
        TM.link.send({ tm: 1, type: 'tm-hello' });
      }, 600);
      TM.link.send({ tm: 1, type: 'tm-hello' });
    });
  },
  close: function () { TM.link.send({ tm: 1, type: 'tm-close' }); },
  onMessage: function (ev) {
    var m = ev.data, waiting;
    if (ev.source !== window.parent || !/^https:\/\/([a-z0-9-]+\.)*clearcareonline\.com$/.test(ev.origin)) { return; }
    if (!m || m.tm !== 1 || typeof m.type !== 'string') { return; }
    if (m.type === 'tm-ready') { TM.link.parentOrigin = ev.origin; TM.link.ready = true; TM.link.bmVersion = +m.bmVersion || 0; return; }
    waiting = TM.link.pending[m.id];
    if (m.type === 'tm-response' && waiting) { waiting(m); }
  }
};
window.addEventListener('message', TM.link.onMessage);

/* what run.js uses to talk to WellSky and to the screen */
TM.io = {
  read: function (path, timeoutMs) {
    return TM.link.call({ tm: 1, type: 'tm-request', path: path, timeoutMs: timeoutMs }, (timeoutMs || 90000) + 20000).then(function (m) {
      return { status: m.status, text: m.text || '', ms: m.ms, err: m.err, timedOut: m.timedOut };
    });
  },
  extract: function (path, timeoutMs) {
    return TM.link.call({ tm: 1, type: 'tm-extract', path: path, timeoutMs: timeoutMs }, (timeoutMs || 90000) + 20000).then(function (m) {
      return { status: m.status, data: m.data || null, err: m.err };
    });
  },
  progress: function (frac, text) {
    TM.lastLine = text + '   \u00b7   ' + TM.formatDuration(Date.now() - TM.startedAt);
    TM.ui.progress(frac); TM.ui.line(TM.lastLine);
  },
  dataset: function (label, i, n) { TM.ui.state((TM.isMini ? 'Quick test: ' : '') + label + ' (' + i + ' of ' + n + ')'); },
  log: function (text) { TM.link.send({ tm: 1, type: 'tm-log', text: text }); },
  stopped: function () { return TM.stopFlag; }
};

/* ---------- the install button (home page copies it from here) ---------- */
TM.bookmarkletHref = function () { return 'javascript:' + encodeURIComponent('(' + String(tmBookmarklet).replace(/\n\s+/g, '\n') + ')();'); };
TM.fillInstall = function () { var a = document.getElementById('bookmarklet'); if (a) { a.href = TM.bookmarkletHref(); } };

/* ---------- start-up self-check: names any file that is missing or wrong ---------- */
TM.selfCheck = function () {
  var bad = [], missing = TM.REQUIRED_FILES.filter(function (f) { return TM_LOADED.indexOf(f) < 0 && f !== 'main.js'; });
  if (missing.length) { return ['Missing or broken file(s): ' + missing.join(', ')]; }
  TM.SELF.forEach(function (fn) { try { bad = bad.concat(fn()); } catch (e) { bad.push('a self-check crashed: ' + e); } });
  return bad;
};

/* ---------- the choose screen ---------- */
TM.choice = {
  ids: ['clients', 'caregivers', 'future', 'past'],
  load: function () {
    try { var v = JSON.parse(localStorage.getItem('tm-choice-v1') || 'null'); if (Array.isArray(v)) { return v; } } catch (e) { }
    return TM.choice.ids.slice();
  },
  store: function (ids) { try { localStorage.setItem('tm-choice-v1', JSON.stringify(ids)); } catch (e) { } },
  read: function () { return TM.choice.ids.filter(function (id) { return TM.ui.el('tm-ds-' + id).checked; }); },
  sync: function () {
    var n = TM.choice.read().length, all = TM.ui.el('tm-all');
    all.checked = n === TM.choice.ids.length; all.indeterminate = n > 0 && n < TM.choice.ids.length;
    TM.ui.buttons('tm-choose-actions', [
      { label: TM.UI.updateLabel, kind: 'primary', disabled: n === 0, onClick: TM.begin },
      { label: TM.UI.cancelLabel, onClick: TM.link.close }
    ]);
  },
  show: function () {
    var saved = TM.choice.load();
    TM.choice.ids.forEach(function (id) { var c = TM.ui.el('tm-ds-' + id); c.checked = saved.indexOf(id) >= 0; c.onchange = TM.choice.sync; });
    TM.ui.el('tm-mini').checked = false;
    TM.ui.el('tm-all').onchange = function () { var on = TM.ui.el('tm-all').checked; TM.choice.ids.forEach(function (id) { TM.ui.el('tm-ds-' + id).checked = on; }); TM.choice.sync(); };
    TM.ui.show('choose'); TM.choice.sync();
  }
};

/* ---------- the run ---------- */
TM.begin = function () {
  var ids = TM.choice.read();
  if (!ids.length || TM.running) { return; }
  TM.choice.store(ids); TM.isMini = !!TM.ui.el('tm-mini').checked; TM.running = true;
  TM.ui.buttons('tm-choose-actions', []);
  /* the folder question (Chrome and Edge) has to be asked right now, while the click is fresh */
  TM.link.call({ tm: 1, type: 'tm-folder' }, 90000).then(function (m) {
    TM.folder.on = !!(m && m.mode === 'folder'); TM.folder.name = (m && m.name) || '';
    TM.run(ids);
  });
};

TM.run = function (ids) {
  TM.saved = []; TM.unsaved = []; TM.files = []; TM.stopFlag = false; TM.startedAt = Date.now(); TM.lastLine = 'starting';
  TM.ui.show('run'); TM.ui.state(TM.isMini ? 'Quick test: starting\u2026' : 'Starting\u2026'); TM.ui.progress(0); TM.ui.line(''); TM.ui.saved(''); TM.ui.buttons('tm-actions', []);
  TM.ui.cancelLink(function () { TM.stopFlag = true; TM.ui.line('Stopping\u2026'); });
  TM.link.send({ tm: 1, type: 'tm-log', text: 'run started: ' + ids.join(', ') + (TM.isMini ? ' (quick test)' : '') + (TM.folder.on ? ', saving into a folder' : ', saving by download') });
  TM.beat = setInterval(function () { TM.link.send({ tm: 1, type: 'tm-log', text: 'still running: ' + TM.lastLine }); }, 60000);
  TM.capture(TM.io, { datasets: ids, mini: TM.isMini, save: TM.saveDataset }).then(TM.finish, function (e) {
    TM.finish({ crashed: String((e && e.message) || e), datasets: [], stats: {}, requests: 0, failures: 0, elapsedMs: Date.now() - TM.startedAt });
  });
};

TM.finish = function (res) {
  var n = TM.saved.length, where = TM.folder.on ? 'the folder \u201c' + TM.folder.name + '\u201d' : 'your Downloads folder', defs = [], partial = (res.datasets || []).some(function (d) { return d.partial; });
  clearInterval(TM.beat); TM.running = false; TM.ui.cancelLink(null);
  try { TM.link.send({ tm: 1, type: 'tm-report', lines: TM.report(res) }); } catch (e) { }
  if (res.crashed) { TM.ui.state('TimeMachine hit a problem', 'bad'); TM.ui.line(res.crashed, 'bad'); }
  else if (res.cancelled) { TM.ui.state('Stopped'); TM.ui.line(n + ' file' + (n === 1 ? '' : 's') + ' saved before you stopped, in ' + where + '.'); }
  else if (res.fatal) { TM.ui.state('Backup stopped early', 'bad'); TM.ui.line(res.fatal + '   \u00b7   ' + n + ' file' + (n === 1 ? '' : 's') + ' saved in ' + where + '.', 'bad'); }
  else if (partial) { TM.ui.state('Backup finished, with a problem', 'bad'); TM.ui.line('Part of the data could not be read; those files are marked (PARTIAL). ' + n + ' files in ' + where + '.', 'bad'); TM.ui.progress(1); }
  else {
    TM.ui.state(TM.isMini ? 'Quick test complete' : 'Backup complete', 'ok'); TM.ui.progress(1);
    TM.ui.line(n + ' file' + (n === 1 ? '' : 's') + ' saved in ' + where + '   \u00b7   ' + TM.formatDuration(res.elapsedMs) + (TM.isMini ? '   \u00b7   the test report is in the browser console' : ''));
  }
  TM.ui.saved(TM.saved.length ? TM.saved.map(function (s) { return s.name; }).join('  \u00b7  ') : '');
  TM.unsaved.forEach(function (u) { defs.push({ label: 'Save ' + u.label, onClick: function () { TM.download(u.text, u.name); } }); });
  /* in a browser that downloads (Safari), every file stays available here in case the browser dropped one */
  if (!TM.folder.on && TM.files.length) {
    defs.push({ label: 'Missing a file?', onClick: function () {
      var again = TM.files.map(function (f) { return { label: 'Save ' + f.label, onClick: function () { TM.download(f.text, f.name); } }; });
      again.push({ label: 'Close', kind: 'primary', onClick: TM.link.close });
      TM.ui.buttons('tm-actions', again);
    } });
  }
  defs.push({ label: 'Close', kind: 'primary', onClick: TM.link.close });
  TM.ui.buttons('tm-actions', defs);
};

TM.closeClick = function () {
  if (TM.running && !window.confirm('Stop the backup and close? Files that are already saved will stay where they are.')) { return; }
  TM.stopFlag = true; TM.link.close();
};

TM.init = function () {
  var bad;
  TM.fillInstall();
  bad = TM.selfCheck();
  TM.ui.el('tm-close').hidden = !TM.embedded; TM.ui.el('tm-close').onclick = TM.closeClick;
  if (bad.length) {
    TM.ui.problem('TimeMachine found a problem with its own files: ' + bad.join(' | ') + '. Re-paste the file(s) named above on GitHub, wait a minute, and reload.');
    TM.ui.show('install');
    return;
  }
  if (!TM.embedded) { TM.ui.show('install'); return; }
  TM.link.hello().then(function () {
    if (TM.link.bmVersion < TM.MIN_BM_VERSION) { throw new Error('Your TimeMachine bookmark is out of date. Delete it, then drag the new one from this page onto your bookmarks bar.'); }
    TM.choice.show();
  }).then(null, function (e) {
    TM.ui.problem(String((e && e.message) || e)); TM.ui.show('install');
  });
};

TM_LOADED.push('main.js');
if (document.readyState === 'loading') { document.addEventListener('DOMContentLoaded', TM.init); } else { TM.init(); }
