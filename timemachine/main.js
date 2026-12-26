/* TimeMachine main.js - start-up: self-check, install button, the link to the bookmarklet, and the run. */
TM.params = new URLSearchParams(location.search);
TM.embedded = TM.params.get('embed') === '1' && window.parent !== window;
TM.quick = TM.params.get('quick') === '1';

/* ---------- the conversation with the bookmarklet (postMessage) ---------- */
TM.link = {
  pending: {}, nextId: 1, ready: false, bmVersion: 0, fsAccess: false, parentOrigin: '',
  send: function (msg) { try { window.parent.postMessage(msg, TM.link.parentOrigin || '*'); } catch (e) { } },
  /* sends msg and resolves with the answer (or { status: 0 } if none comes in time). Never rejects. */
  call: function (msg, timeoutMs) {
    return new Promise(function (resolve) {
      var id = TM.link.nextId++, timer;
      msg.id = id;
      timer = setTimeout(function () { delete TM.link.pending[id]; resolve({ status: 0, mode: 'error', err: 'no answer', timedOut: true }); }, timeoutMs || 120000);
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
    var m = ev.data;
    if (ev.source !== window.parent || !/^https:\/\/([a-z0-9-]+\.)*clearcareonline\.com$/.test(ev.origin)) { return; }
    if (!m || m.tm !== 1 || typeof m.type !== 'string') { return; }
    if (m.type === 'tm-ready') { TM.link.parentOrigin = ev.origin; TM.link.ready = true; TM.link.bmVersion = +m.bmVersion || 0; TM.link.fsAccess = !!m.fsAccess; return; }
    var waiting = TM.link.pending[m.id];
    if ((m.type === 'tm-response' || m.type === 'tm-saved') && waiting) { waiting(m); }
  }
};
window.addEventListener('message', TM.link.onMessage);

/* what run.js uses to talk to WellSky; elapsed time is shown next to the progress text */
TM.stopFlag = false;
TM.startedAt = 0;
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
  progress: function (frac, text) { TM.ui.progress(frac); TM.ui.line(text + '   \u00b7   ' + TM.formatDuration(Date.now() - TM.startedAt)); },
  stopped: function () { return TM.stopFlag; }
};

/* ---------- the install button (home page copies it from here) ---------- */
TM.bookmarkletHref = function () {
  return 'javascript:' + encodeURIComponent('(' + String(tmBookmarklet).replace(/\n\s+/g, '\n') + ')();');
};
TM.fillInstall = function () {
  var a = document.getElementById('bookmarklet');
  if (a) { a.href = TM.bookmarkletHref(); }
};

/* ---------- start-up self-check: names any file that is missing or wrong ---------- */
TM.selfCheck = function () {
  var bad = [], missing = TM.REQUIRED_FILES.filter(function (f) { return TM_LOADED.indexOf(f) < 0 && f !== 'main.js'; });
  if (missing.length) { return ['Missing or broken file(s): ' + missing.join(', ')]; }
  TM.SELF.forEach(function (fn) { try { bad = bad.concat(fn()); } catch (e) { bad.push('a self-check crashed: ' + e); } });
  return bad;
};

/* ---------- the run ---------- */
TM.finish = function (res) {
  var u = TM.UI, c = res.counts;
  TM.ui.cancelLink(null); TM.ui.progress(1);
  TM.ui.state(res.partial ? 'Capture stopped early' : 'Capture complete', res.partial ? 'bad' : 'ok');
  TM.ui.line((res.partial ? res.reason + '   \u00b7   ' : '') + TM.fmtNum(c.shifts) + ' shifts   \u00b7   ' + TM.fmtNum(c.clients) + ' clients   \u00b7   ' + TM.fmtNum(c.caregivers) + ' caregivers   \u00b7   ' +
    TM.formatDuration(Date.now() - TM.startedAt) + (res.flagRows ? '   \u00b7   ' + TM.fmtNum(res.flagRows) + ' flagged rows' : ''), res.partial ? 'bad' : '');
  function update() {
    var warn = res.partial ? 'This capture is PARTIAL (' + res.reason + '). Replace the backup with it anyway?' : TM.looksTooSmall(res, TM.lastCounts());
    if (warn && !window.confirm(warn + (res.partial ? '' : '\n\nReplace the backup with this smaller capture anyway?'))) { return; }
    TM.ui.buttons([]); TM.ui.state('Saving the backup\u2026'); TM.ui.line('');
    var name = res.quick ? TM.SETTINGS.quickFileName : TM.SETTINGS.fileName;
    Promise.resolve().then(function () { return TM.saveBackup(TM.buildWorkbook(res), name); }).then(function (r) {
      if (r.mode === 'cancelled') { TM.ui.state('Save cancelled', 'bad'); TM.ui.line('Nothing was saved.'); TM.ui.buttons([{ label: u.updateLabel, kind: 'primary', onClick: update }, { label: u.cancelLabel, onClick: TM.link.close }]); return; }
      if (!res.partial && !res.quick) { TM.rememberCounts(c); }
      TM.ui.state('Backup updated', 'ok');
      TM.ui.line(r.mode === 'overwritten' ? name + ' was rewritten with this capture.' : (r.mode === 'picked' ? name + ' was saved. Next time it will be updated in place.' : name + ' was saved to your Downloads folder.'));
      TM.ui.buttons([{ label: 'Close', kind: 'primary', onClick: TM.link.close }]);
    }).then(null, function (e) {
      TM.ui.state('The backup could not be saved', 'bad'); TM.ui.line(String((e && e.message) || e));
      TM.ui.buttons([{ label: u.updateLabel, kind: 'primary', onClick: update }, { label: u.cancelLabel, onClick: TM.link.close }]);
    });
  }
  TM.ui.buttons([{ label: res.partial ? 'Save Partial Backup' : u.updateLabel, kind: 'primary', onClick: update }, { label: u.cancelLabel, onClick: TM.link.close }]);
};

TM.start = function () {
  TM.ui.show('app'); TM.ui.state('Connecting to WellSky\u2026'); TM.ui.progress(0); TM.ui.line(''); TM.ui.buttons([]);
  TM.startedAt = Date.now();
  TM.link.hello().then(function () {
    if (TM.link.bmVersion < TM.MIN_BM_VERSION) {
      throw new Error('Your TimeMachine bookmark is out of date. Delete it, then drag the new one from the WSTools home page.');
    }
    TM.startedAt = Date.now();
    TM.ui.state(TM.quick ? 'Quick test: capturing WellSky data\u2026' : 'Capturing WellSky data\u2026');
    TM.ui.cancelLink(function () { TM.stopFlag = true; TM.ui.line('Stopping\u2026'); });
    return TM.capture(TM.io, { quick: TM.quick });
  }).then(function (res) {
    if (res.cancelled) { TM.link.close(); return; }
    TM.finish(res);
  }).then(null, function (e) {
    TM.ui.cancelLink(null); TM.ui.state('TimeMachine could not start', 'bad'); TM.ui.line(String((e && e.message) || e), 'bad');
    TM.ui.buttons([{ label: 'Close', kind: 'primary', onClick: TM.link.close }]);
  });
};

TM.init = function () {
  var bad;
  TM.fillInstall();
  bad = TM.selfCheck();
  if (bad.length) {
    TM.ui.problem('TimeMachine found a problem with its own files: ' + bad.join(' | ') + '. Re-paste the file(s) named above on GitHub, wait a minute, and reload.');
    TM.ui.show(TM.embedded ? 'app' : 'install');
    if (TM.embedded) { TM.ui.state('TimeMachine could not start', 'bad'); TM.ui.buttons([{ label: 'Close', kind: 'primary', onClick: TM.link.close }]); }
    return;
  }
  if (TM.embedded) { TM.start(); } else { TM.ui.show('install'); }
};

TM_LOADED.push('main.js');
if (document.readyState === 'loading') { document.addEventListener('DOMContentLoaded', TM.init); } else { TM.init(); }
