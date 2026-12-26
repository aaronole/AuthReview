/* TimeMachine bookmarklet. MUST STAY SELF-CONTAINED: main.js turns this one function into the javascript: link.
   It runs on the logged-in WellSky page, opens the tool as a small panel over WellSky, and answers the tool's requests.
   Read-only: it only GETs the paths on the list below. Nothing is ever sent to WellSky. */
function tmBookmarklet() {
  var TOOL_ORIGIN = 'https://aaronole.github.io';
  var BM_VERSION = 2;
  var ALLOW = [
    ['read', /^\/dashboard\/live\/weekly\/\?weeks=(?:-1|[0-4])&reloading=true$/],
    ['read', /^\/carelogs\/edit-carelog\/\d{1,12}\/\?_=\d{10,14}$/],
    ['read', /^\/scheduling\/edit-shift\/\d{1,12}\/\d{1,12}\/\?start=\d{12}&end=\d{12}&_=\d{10,14}$/],
    ['read', /^\/agency\/ajax-patient-daily-logs\/\d{1,12}\/\?date=\d{2}(?:%2F|\/)\d{2}(?:%2F|\/)\d{4}&_=\d{10,14}$/],
    ['read', /^\/scheduling\/fetch-iris-rates-policy\/\?_from=\d{2}(?:%2F|\/)\d{2}(?:%2F|\/)\d{4}&client_id=\d{1,12}(?:&caregiver_id=\d{1,12})?&_=\d{10,14}$/],
    ['read', /^\/(?:clients|caregivers)\/json\?[A-Za-z0-9_%.=&*+-]{20,6000}$/],
    ['x-page', /^\/(?:clients|caregivers)\/\d{1,12}\/$/],
    ['x-dob', /^\/clients\/\d{1,12}\/assessment\/$/]
  ];
  function kindOf(path) {
    var i;
    if (typeof path !== 'string' || path.length > 7000) { return ''; }
    for (i = 0; i < ALLOW.length; i++) { if (ALLOW[i][1].test(path)) { return ALLOW[i][0]; } }
    return '';
  }
  if (window.__tmBm) { return; }
  if (location.protocol !== 'https:' || !/(^|\.)clearcareonline\.com$/.test(location.hostname)) { alert('Open a WellSky page first, then click the TimeMachine bookmark.'); return; }

  /* ---- what we pull out of the three page types (nothing else is ever passed on) ---- */
  function clean(s) { return String(s || '').replace(/\s+/g, ' ').trim(); }
  function dom(t) { return new DOMParser().parseFromString(t, 'text/html'); }
  function exPage(t) {
    var left = dom(t).querySelector('.left-column'), ps, i, id, all = [], street = [], city = -1, email = '', a;
    if (!left) { return null; }
    ps = left.querySelectorAll('p');
    for (i = 0; i < ps.length; i++) {
      id = ps[i].getAttribute('id') || '';
      all.push({ id: id, text: clean(ps[i].textContent) });
      if (id === 'profile-city') { city = all.length - 1; }
    }
    if (city < 0) { for (i = 0; i < all.length; i++) { if (/^.+,\s*[A-Za-z]{2}\s+\d{5}(?:-\d{4})?$/.test(all[i].text)) { city = i; break; } } }
    for (i = 0; i < all.length; i++) { if (all[i].id.indexOf('profile-address') === 0 && all[i].text) { street.push(all[i].text); } }
    if (!street.length && city > 0) {
      for (i = 0; i < city; i++) { if (all[i].text && !/^(Location|Tags|Age|Last|Status)\b/i.test(all[i].text)) { street.push(all[i].text); } }
    }
    a = left.querySelectorAll('a.send-email');
    for (i = 0; i < a.length; i++) { if (/@/.test(a[i].textContent)) { email = clean(a[i].textContent); break; } }
    return { street: street, cityLine: city >= 0 ? all[city].text : '', email: email };
  }
  function exDob(t) {
    var el = dom(t).querySelector('input[name="date_of_birth"]'), v = el ? clean(el.getAttribute('value')) : '';
    return { dob: /^\d{1,2}\/\d{1,2}\/\d{4}$/.test(v) ? v : '' };
  }

  /* ---- reading WellSky ---- */
  function get(path, timeoutMs) {
    var ctl = new AbortController(), t0 = Date.now();
    var timer = setTimeout(function () { ctl.abort(); }, Math.min(Math.max(+timeoutMs || 90000, 5000), 300000));
    return fetch(path, { credentials: 'include', signal: ctl.signal, headers: { 'X-Requested-With': 'XMLHttpRequest', 'Accept': 'application/json, text/javascript, text/html, */*; q=0.01' } })
      .then(function (r) {
        return r.text().then(function (t) {
          clearTimeout(timer);
          return { status: (r.redirected && /\/(?:login|logout)\b/i.test(r.url)) ? 401 : r.status, text: t, ms: Date.now() - t0 };
        });
      })
      .catch(function (e) { clearTimeout(timer); return { status: 0, text: '', ms: Date.now() - t0, err: String((e && e.name) || e), timedOut: !!(e && e.name === 'AbortError') }; });
  }

  /* ---- saving into one folder (Chrome and Edge only; Safari has no way to do this, so the tool downloads instead) ---- */
  var FOLDER = null;
  function idb(mode, key, val) {
    return new Promise(function (res, rej) {
      var rq = indexedDB.open('wstools-tm', 1);
      rq.onupgradeneeded = function () { rq.result.createObjectStore('h'); };
      rq.onerror = function () { rej(rq.error); };
      rq.onsuccess = function () {
        var tx = rq.result.transaction('h', mode), st = tx.objectStore('h'), g;
        if (mode === 'readonly') { g = st.get(key); g.onsuccess = function () { res(g.result || null); }; g.onerror = function () { rej(g.error); }; }
        else { st.put(val, key); tx.oncomplete = function () { res(); }; tx.onerror = function () { rej(tx.error); }; }
      };
    });
  }
  function prepFolder() {
    if (typeof window.showDirectoryPicker !== 'function') { return Promise.resolve({ mode: 'unsupported' }); }
    function pick() {
      return window.showDirectoryPicker({ id: 'wstools-timemachine', mode: 'readwrite' }).then(function (d) {
        FOLDER = d;
        return idb('readwrite', 'folder', d).then(null, function () { }).then(function () { return { mode: 'folder', name: d.name }; });
      });
    }
    return idb('readonly', 'folder').then(null, function () { return null; }).then(function (h) {
      if (!h) { return pick(); }
      return h.queryPermission({ mode: 'readwrite' }).then(function (p) { return p === 'granted' ? p : h.requestPermission({ mode: 'readwrite' }); })
        .then(function (p) { if (p !== 'granted') { return pick(); } FOLDER = h; return { mode: 'folder', name: h.name }; }, function () { return pick(); });
    }).then(null, function (e) { FOLDER = null; return { mode: (e && e.name === 'AbortError') ? 'cancelled' : 'error', err: String((e && e.message) || e) }; });
  }
  function writeFile(m) {
    if (!FOLDER || !/^WS TimeMachine[A-Za-z0-9 ()-]{0,80}\.csv$/.test(String(m.name)) || typeof m.text !== 'string' || m.text.length > 60000000) { return Promise.resolve({ ok: false, err: 'not allowed' }); }
    return FOLDER.getFileHandle(m.name, { create: true }).then(function (h) { return h.createWritable(); })
      .then(function (w) { return w.write(m.text).then(function () { return w.close(); }); })
      .then(function () { return { ok: true }; }, function (e) { return { ok: false, err: String((e && e.message) || e) }; });
  }

  /* ---- the panel over WellSky and the conversation with the tool ---- */
  var back = document.createElement('div'), frame = document.createElement('iframe'), warn = document.createElement('div'), keep = null, timer = null, gotHello = false, closed = false;
  back.style.cssText = 'position:fixed;left:0;top:0;width:100%;height:100%;z-index:2147483647;background:rgba(15,46,57,.55);';
  frame.style.cssText = 'position:absolute;left:50%;top:28px;transform:translateX(-50%);width:640px;max-width:calc(100% - 24px);height:300px;max-height:calc(100% - 56px);border:0;border-radius:16px;box-shadow:0 18px 50px rgba(0,0,0,.35);background:#F0F6F8;';
  frame.src = TOOL_ORIGIN + '/WSTools/timemachine/?embed=1';
  warn.style.cssText = 'display:none;position:absolute;left:50%;top:28px;transform:translateX(-50%);width:600px;max-width:calc(100% - 48px);padding:14px;border-radius:12px;background:#FFF4D6;color:#5A3E00;font:14px -apple-system,Segoe UI,sans-serif;text-align:center;';
  warn.innerHTML = 'TimeMachine could not load. Check your internet connection. <a href="#" style="color:#1C5063;font-weight:600">Close</a>';
  back.appendChild(frame); back.appendChild(warn); document.body.appendChild(back);

  function post(msg) { try { frame.contentWindow.postMessage(msg, TOOL_ORIGIN); } catch (e) { } }
  function close() {
    if (closed) { return; }
    closed = true; clearInterval(keep); clearTimeout(timer); window.removeEventListener('message', onMsg);
    try { back.parentNode.removeChild(back); } catch (e) { }
    window.__tmBm = null;
  }
  function onMsg(ev) {
    var m = ev.data, kind, want, h;
    if (ev.source !== frame.contentWindow || ev.origin !== TOOL_ORIGIN) { return; }
    if (!m || m.tm !== 1 || typeof m.type !== 'string') { return; }
    if (m.type === 'tm-hello') { gotHello = true; warn.style.display = 'none'; post({ tm: 1, type: 'tm-ready', bmVersion: BM_VERSION }); return; }
    if (m.type === 'tm-close') { close(); return; }
    if (m.type === 'tm-resize') { h = Math.round(+m.height); if (h > 80 && h < 5000) { frame.style.height = h + 'px'; } return; }
    if (m.type === 'tm-log') { console.log('[TimeMachine] ' + String(m.text).slice(0, 400)); return; }
    if (m.type === 'tm-report') { if (Array.isArray(m.lines)) { m.lines.slice(0, 400).forEach(function (l) { console.log(String(l).slice(0, 600)); }); } return; }
    if (m.type === 'tm-folder') { prepFolder().then(function (r) { post({ tm: 1, type: 'tm-response', id: m.id, mode: r.mode, name: r.name || '', err: r.err || '' }); }); return; }
    if (m.type === 'tm-write') { writeFile(m).then(function (r) { post({ tm: 1, type: 'tm-response', id: m.id, ok: r.ok, err: r.err || '' }); }); return; }
    if (m.type === 'tm-request' || m.type === 'tm-extract') {
      kind = kindOf(m.path); want = m.type === 'tm-request' ? 'read' : 'x';
      if (!kind || kind.indexOf(want) !== 0) { post({ tm: 1, type: 'tm-response', id: m.id, status: -1, err: 'path not allowed' }); return; }
      get(m.path, m.timeoutMs).then(function (r) {
        var out = { tm: 1, type: 'tm-response', id: m.id, status: r.status, ms: r.ms, err: r.err || '', timedOut: !!r.timedOut };
        if (want === 'read') { out.text = r.text; }
        else if (r.status === 200) {
          try { out.data = kind === 'x-dob' ? exDob(r.text) : exPage(r.text); } catch (e) { out.data = null; out.err = 'could not read the page'; }
        }
        post(out);
      });
    }
  }
  window.addEventListener('message', onMsg);
  window.__tmBm = { close: close };
  warn.getElementsByTagName('a')[0].onclick = function (e) { e.preventDefault(); close(); };
  timer = setTimeout(function () { if (!gotHello) { warn.style.display = 'block'; } }, 12000);
  /* a harmless read-only request every 4 minutes, so WellSky does not time the page out during a long run */
  keep = setInterval(function () { fetch('/search/profiles?q=zzzz', { credentials: 'include', headers: { 'X-Requested-With': 'XMLHttpRequest' } }).then(function (r) { return r.text(); }, function () { }); }, 240000);
}

TM.BM_VERSION = 2;
TM.bookmarkletSelfTest = function () {
  var bad = [], src = '';
  try {
    src = String(tmBookmarklet);
    if (typeof tmBookmarklet !== 'function') { bad.push('bookmarklet.js: tmBookmarklet is missing'); }
    if (src.length < 3000 || src.length > 40000) { bad.push('bookmarklet.js: the bookmarklet is ' + src.length + ' characters (expected 3,000 to 40,000) - the file may be cut off'); }
    if (src.indexOf('ALLOW') < 0 || src.indexOf('prepFolder') < 0 || src.indexOf('exDob') < 0 || src.indexOf('tm-resize') < 0) { bad.push('bookmarklet.js: a part of the bookmarklet is missing'); }
    if (/<\/script/i.test(src)) { bad.push('bookmarklet.js: contains a closing script tag'); }
  } catch (e) { bad.push('bookmarklet.js crashed in its self-check: ' + e); }
  return bad;
};
TM.SELF.push(TM.bookmarkletSelfTest);
TM_LOADED.push('bookmarklet.js');
