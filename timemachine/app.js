/* TimeMachine app.js - the screens (choose, run) and saving each data set as its own CSV file. */
TM.folder = { on: false, name: '' };
TM.saved = [];
TM.unsaved = [];
TM.files = [];
TM.isMini = false;
TM.lastDownloadAt = 0;
TM.downloadQueue = Promise.resolve();

TM.ui = {
  el: function (id) { return document.getElementById(id); },
  show: function (which) {
    ['install', 'choose', 'run'].forEach(function (k) { TM.ui.el('tm-' + k).hidden = k !== which; });
    TM.ui.fit();
  },
  state: function (text, kind) {
    var s = TM.ui.el('tm-state'), f = TM.ui.el('tm-fill');
    s.textContent = text; s.className = 'tm-state' + (kind ? ' tm-' + kind : '');
    f.className = 'tm-fill' + (kind ? ' tm-' + kind : '');
  },
  progress: function (frac) { TM.ui.el('tm-fill').style.width = Math.max(0, Math.min(100, Math.round(frac * 1000) / 10)) + '%'; },
  line: function (text, kind) { var l = TM.ui.el('tm-line'); l.textContent = text; l.className = 'tm-line' + (kind ? ' tm-' + kind : ''); },
  saved: function (text) { var l = TM.ui.el('tm-saved'); l.textContent = text; l.hidden = !text; TM.ui.fit(); },
  problem: function (text) { var p = TM.ui.el('tm-problem'); p.hidden = !text; p.textContent = text || ''; TM.ui.fit(); },
  cancelLink: function (onClick) { var b = TM.ui.el('tm-cancel-link'); b.hidden = !onClick; b.onclick = onClick || null; },
  /* defs: [{ label, kind: 'primary' | 'secondary', onClick, disabled }] */
  buttons: function (containerId, defs) {
    var box = TM.ui.el(containerId);
    box.innerHTML = '';
    (defs || []).forEach(function (d) {
      var b = document.createElement('button');
      b.type = 'button'; b.className = 'tm-btn tm-btn-' + (d.kind || 'secondary'); b.textContent = d.label; b.onclick = d.onClick;
      if (d.disabled) { b.disabled = true; }
      box.appendChild(b);
    });
    TM.ui.fit();
  },
  /* tells the bookmarklet how tall the panel should be, so it is only as big as what is on screen */
  fit: function () {
    if (!TM.embedded) { return; }
    setTimeout(function () {
      var s = TM.ui.el('tm-shell'), h = s ? s.offsetHeight : 0;
      if (h) { TM.link.send({ tm: 1, type: 'tm-resize', height: h }); }
    }, 40);
  }
};

/* ---------- saving ---------- */
/* one download, right now (used by the Save buttons at the end) */
TM.download = function (text, name) {
  var blob = new Blob([text], { type: 'text/csv;charset=utf-8' }), a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = name;
  document.body.appendChild(a); a.click(); document.body.removeChild(a);
  setTimeout(function () { URL.revokeObjectURL(a.href); }, 120000);
};
/* downloads during a run go one at a time with a gap between them: Safari can drop a download that
   starts right after another one, and the last data set and the Run Log used to be saved back to back */
TM.downloadSpaced = function (text, name) {
  var go = function () {
    var wait = Math.max(0, TM.lastDownloadAt + TM.SETTINGS.downloadGapMs - Date.now());
    return TM.delay(wait).then(function () {
      TM.lastDownloadAt = Date.now();
      TM.download(text, name);
      if (TM.io && TM.io.log) { TM.io.log('download started: ' + name + ' (' + Math.max(1, Math.round(text.length / 1024)) + ' KB)'); }
    });
  }, p = TM.downloadQueue.then(go, go);
  TM.downloadQueue = p.then(null, function () { });
  return p;
};
TM.saveFile = function (name, text) {
  if (TM.folder.on) {
    return TM.link.call({ tm: 1, type: 'tm-write', name: name, text: text }, 120000).then(function (m) {
      return m && m.ok ? { ok: true, mode: 'folder', name: name } : { ok: false, name: name, err: (m && m.err) || 'the file could not be written' };
    });
  }
  return TM.downloadSpaced(text, name).then(function () { return { ok: true, mode: 'download', name: name }; },
    function (e) { return { ok: false, name: name, err: String((e && e.message) || e) }; });
};

/* row counts of the last good backup of each data set (numbers only), so a much smaller capture never replaces a good file */
TM.lastCounts = function () {
  try { return JSON.parse(localStorage.getItem('tm-last-v2') || '{}') || {}; } catch (e) { return {}; }
};
TM.rememberCount = function (id, n) {
  var c = TM.lastCounts();
  c[id] = n;
  try { localStorage.setItem('tm-last-v2', JSON.stringify(c)); } catch (e) { }
};
TM.looksTooSmall = function (id, n, last) { return !!(last && last[id] > 20 && n < last[id] * 0.7); };

/* called by run.js as soon as one data set is finished: builds its CSV and writes it, then the next data set starts */
TM.saveDataset = function (ds) {
  var isLog = ds.id === 'runlog', check = !isLog && !ds.partial && !TM.isMini && TM.looksTooSmall(ds.id, ds.rows.length, TM.lastCounts());
  var base = isLog ? TM.RUNLOG : ds, name = TM.fileFor(base, { mini: TM.isMini, partial: ds.partial, check: check }), text = TM.csv.build(ds.cols, ds.rows);
  TM.files.push({ label: ds.label, name: name, text: text });
  return TM.saveFile(name, text).then(function (r) {
    if (r.ok) {
      TM.saved.push({ label: ds.label, name: name });
      if (!isLog && !ds.partial && !check && !TM.isMini) { TM.rememberCount(ds.id, ds.rows.length); }
      TM.ui.saved('Saved so far: ' + TM.saved.map(function (s) { return s.label; }).join(', '));
    } else {
      TM.unsaved.push({ label: ds.label, name: name, text: text });
      TM.ui.saved('Could not save ' + ds.label + ' automatically; a Save button will appear at the end.');
    }
    r.check = check; r.bytes = text.length;
    return r;
  });
};

TM.appSelfTest = function () {
  var bad = [];
  var t = function (name, got, want) { if (JSON.stringify(got) !== JSON.stringify(want)) { bad.push('app.js ' + name + ': got ' + JSON.stringify(got) + ', wanted ' + JSON.stringify(want)); } };
  try {
    t('much smaller than last time', TM.looksTooSmall('past', 100, { past: 6000 }), true);
    t('normal size', TM.looksTooSmall('past', 5900, { past: 6000 }), false);
    t('no history', TM.looksTooSmall('past', 1, {}), false);
    t('tiny history is ignored', TM.looksTooSmall('past', 1, { past: 5 }), false);
    t('download helpers exist', [typeof TM.downloadSpaced, typeof TM.download, typeof TM.delay], ['function', 'function', 'function']);
  } catch (e) { bad.push('app.js crashed in its self-check: ' + e); }
  return bad;
};
TM.SELF.push(TM.appSelfTest);
TM_LOADED.push('app.js');
