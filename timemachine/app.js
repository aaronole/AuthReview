/* TimeMachine app.js - the screen (a status bar, a thin line of progress text, then two buttons) and saving. */
TM.ui = {
  el: function (id) { return document.getElementById(id); },
  show: function (which) {
    TM.ui.el('tm-install').hidden = which !== 'install';
    TM.ui.el('tm-app').hidden = which !== 'app';
  },
  state: function (text, kind) {
    var s = TM.ui.el('tm-state'), f = TM.ui.el('tm-fill');
    s.textContent = text; s.className = 'tm-state' + (kind ? ' tm-' + kind : '');
    f.className = 'tm-fill' + (kind ? ' tm-' + kind : '');
  },
  progress: function (frac) { TM.ui.el('tm-fill').style.width = Math.max(0, Math.min(100, Math.round(frac * 1000) / 10)) + '%'; },
  line: function (text, kind) { var l = TM.ui.el('tm-line'); l.textContent = text; l.className = 'tm-line' + (kind ? ' tm-' + kind : ''); },
  problem: function (text) { var p = TM.ui.el('tm-problem'); p.hidden = !text; p.textContent = text || ''; },
  /* the small Cancel link shown while the capture is running */
  cancelLink: function (onClick) {
    var b = TM.ui.el('tm-cancel-link');
    b.hidden = !onClick; b.onclick = onClick || null;
  },
  /* defs: [{ label, kind: 'primary' | 'secondary', onClick }] */
  buttons: function (defs) {
    var box = TM.ui.el('tm-actions');
    box.innerHTML = '';
    (defs || []).forEach(function (d) {
      var b = document.createElement('button');
      b.type = 'button'; b.className = 'tm-btn tm-btn-' + (d.kind || 'secondary'); b.textContent = d.label; b.onclick = d.onClick;
      box.appendChild(b);
    });
  }
};

TM.XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

TM.download = function (bytes, name) {
  var blob = new Blob([bytes], { type: TM.XLSX_MIME }), a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = name;
  document.body.appendChild(a); a.click(); document.body.removeChild(a);
  setTimeout(function () { URL.revokeObjectURL(a.href); }, 15000);
};

/* Chrome / Edge: the bookmarklet rewrites the same file every time (after one "save as"). Safari: a normal download. */
TM.saveBackup = function (bytes, name) {
  var fallback = function () { TM.download(bytes, name); return { mode: 'downloaded' }; };
  if (!TM.link.fsAccess) { return Promise.resolve(fallback()); }
  return TM.link.call({ tm: 1, type: 'tm-save', name: name, bytes: bytes.buffer.slice(0) }, 180000).then(function (m) {
    if (m && (m.mode === 'overwritten' || m.mode === 'picked' || m.mode === 'cancelled')) { return { mode: m.mode }; }
    return fallback();
  });
};

/* counts of the last backup (numbers only, no names), used to warn about a capture that looks too small */
TM.lastCounts = function () {
  try { return JSON.parse(localStorage.getItem('tm-last-v1') || 'null'); } catch (e) { return null; }
};
TM.rememberCounts = function (counts) {
  try { localStorage.setItem('tm-last-v1', JSON.stringify({ shifts: counts.shifts, clients: counts.clients, caregivers: counts.caregivers, at: new Date().toISOString() })); } catch (e) { }
};
TM.looksTooSmall = function (res, last) {
  if (!last || res.quick) { return ''; }
  if (last.shifts > 50 && res.counts.shifts < last.shifts * 0.7) { return 'This capture has ' + TM.fmtNum(res.counts.shifts) + ' shifts, but the last backup had ' + TM.fmtNum(last.shifts) + '.'; }
  if (last.clients > 20 && res.counts.clients < last.clients * 0.8) { return 'This capture has ' + res.counts.clients + ' clients, but the last backup had ' + last.clients + '.'; }
  return '';
};

TM.appSelfTest = function () {
  var bad = [];
  var t = function (name, got, want) { if (JSON.stringify(got) !== JSON.stringify(want)) { bad.push('app.js ' + name + ': got ' + JSON.stringify(got) + ', wanted ' + JSON.stringify(want)); } };
  try {
    t('small capture warning', TM.looksTooSmall({ counts: { shifts: 100, clients: 250 } }, { shifts: 6000, clients: 251 }).indexOf('6,000') > 0, true);
    t('normal capture', TM.looksTooSmall({ counts: { shifts: 5900, clients: 251 } }, { shifts: 6000, clients: 251 }), '');
    t('no last backup', TM.looksTooSmall({ counts: { shifts: 1, clients: 1 } }, null), '');
    t('quick test never warns', TM.looksTooSmall({ quick: true, counts: { shifts: 1, clients: 1 } }, { shifts: 6000, clients: 251 }), '');
  } catch (e) { bad.push('app.js crashed in its self-check: ' + e); }
  return bad;
};
TM.SELF.push(TM.appSelfTest);
TM_LOADED.push('app.js');
