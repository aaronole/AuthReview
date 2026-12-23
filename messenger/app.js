/* WS Messenger - browser-only. Caregiver data and messages stay in the browser and WellSky; nothing is stored or sent anywhere else. */
(function () {
  'use strict';

  var DEFAULT_WELLSKY = 'https://stonebridgesouth.clearcareonline.com';
  var APP_URL = location.origin + location.pathname;
  var EMBEDDED = new URLSearchParams(location.search).get('embed') === '1';
  var POOL_SIZE = 6;
  var PAGE_SIZE = 100;
  var DEFAULT_DAYS = 7;

  /* WellSky tag IDs (Caregivers > Tags). */
  var AREAS = [
    { key: '386825', label: 'Utah County' },
    { key: '386826', label: 'Salt Lake County' },
    { key: '386827', label: 'Weber/Davis' },
    { key: '386828', label: 'Cache/Box Elder' }
  ];
  var NO_AREA = 'none';
  var RN_TAG = '386803';

  /* Scheduling team - always added to Reply To so replies are emailed to everyone. */
  var REPLY_TO = [
    { id: '35421257', name: 'Aaron Oleson' },
    { id: '35235568', name: 'Rebecca Oleson' },
    { id: '35776502', name: 'Cynthia Broadhead' },
    { id: '36441945', name: 'Paul Rodriguez' },
    { id: '39070594', name: 'Archie Manzo' },
    { id: '38313786', name: 'Lee Alo' },
    { id: '38152006', name: 'Alexzandra Cruz' }
  ];

  var LIST_COLS = ['caregiver', 'rating', 'email', 'mobile', 'location', 'home', 'city', 'work', 'job', 'clients',
    'eligible-to-rehire', 'deactivation-reason', 'care-manager', 'profile-id', 'careacademy-status'];

  var $ = function (id) { return document.getElementById(id); };

  var state = {
    parentOrigin: null,
    wellskyOrigin: DEFAULT_WELLSKY,
    connected: false,
    started: false,
    caregivers: [],
    byPid: {},
    byCg: {},
    threads: {},
    inboxLoaded: false,
    loadingInbox: false,
    activePid: null,
    inboxFilter: 'all',
    inboxSearch: '',
    areaSel: new Set(),
    includeRN: false,
    clientSel: [],
    nameSearch: '',
    manualOn: new Set(),
    manualOff: new Set(),
    sending: false
  };

  /* =====================================================================
     Bookmarklet - this function runs on the WellSky page, NOT in this app.
     It is converted to text with toString(), so it must be self-contained.
     ===================================================================== */
  function wsmBookmarklet(APP) {
    if (!/clearcareonline\.com$/i.test(location.hostname)) {
      alert('Open WellSky first, then click WS Messenger.');
      return;
    }
    if (window.__wsmCleanup) { window.__wsmCleanup(); }

    var appOrigin = new URL(APP).origin;
    var wrap = document.createElement('div');
    wrap.style.cssText = 'position:fixed;inset:0;z-index:2147483647;background:rgba(11,33,42,.6);display:flex;align-items:center;justify-content:center;padding:2vh 2vw;box-sizing:border-box;';
    var frame = document.createElement('iframe');
    frame.src = APP + (APP.indexOf('?') > -1 ? '&' : '?') + 'embed=1';
    frame.title = 'WS Messenger';
    frame.style.cssText = 'width:100%;height:100%;max-width:1400px;border:0;border-radius:16px;background:#F0F6F8;box-shadow:0 24px 70px rgba(0,0,0,.4);';
    wrap.appendChild(frame);
    document.body.appendChild(wrap);
    var prevOverflow = document.documentElement.style.overflow;
    document.documentElement.style.overflow = 'hidden';

    function post(msg) {
      if (frame.contentWindow) { frame.contentWindow.postMessage(msg, appOrigin); }
    }
    function hello() { post({ type: 'wsm-hello', origin: location.origin, version: 1 }); }
    function cleanup() {
      window.removeEventListener('message', onMsg);
      wrap.remove();
      document.documentElement.style.overflow = prevOverflow;
      window.__wsmCleanup = null;
    }
    function csrf() {
      var m = document.cookie.match(/(?:^|;\s*)csrftoken=([^;]+)/);
      if (m) { return decodeURIComponent(m[1]); }
      var i = document.querySelector('input[name=csrfmiddlewaretoken]');
      return i ? i.value : '';
    }
    window.__wsmCleanup = cleanup;
    frame.addEventListener('load', hello);

    async function onMsg(e) {
      if (e.origin !== appOrigin || e.source !== frame.contentWindow) { return; }
      var msg = e.data || {};
      if (msg.type === 'wsm-ready') { hello(); return; }
      if (msg.type === 'wsm-close') { cleanup(); return; }
      if (msg.type !== 'wsm-request') { return; }
      var out = { type: 'wsm-response', id: msg.id };
      try {
        var method = msg.method === 'POST' ? 'POST' : 'GET';
        var path = String(msg.path || '');
        var mode = '';
        if (method === 'GET' && /^\/caregivers\/json\?[A-Za-z0-9_%.\-=&,+*]*$/.test(path)) { mode = 'get'; }
        else if (method === 'POST' && /^\/activity\/activity-data\/\d+\/$/.test(path)) { mode = 'form'; }
        else if (method === 'POST' && path === '/activity/send-email/') { mode = 'multipart'; }
        if (!mode) { throw new Error('Blocked request: ' + method + ' ' + path); }
        var headers = { 'Accept': 'application/json, text/javascript, */*; q=0.01', 'X-Requested-With': 'XMLHttpRequest' };
        var init = { method: method, credentials: 'include', headers: headers };
        if (method === 'POST') {
          var token = csrf();
          if (!token) { throw new Error('Could not find the WellSky security token. Reload WellSky and try again.'); }
          headers['X-CSRFToken'] = token;
          if (mode === 'multipart') {
            var fd = new FormData();
            fd.append('csrfmiddlewaretoken', token);
            (msg.pairs || []).forEach(function (p) { fd.append(String(p[0]), String(p[1])); });
            init.body = fd;
          } else {
            headers['Content-Type'] = 'application/x-www-form-urlencoded; charset=UTF-8';
            init.body = String(msg.body || '') + '&csrfmiddlewaretoken=' + encodeURIComponent(token);
          }
        }
        var resp = await fetch(location.origin + path, init);
        out.status = resp.status;
        out.text = await resp.text();
      } catch (err) {
        out.error = String((err && err.message) || err);
      }
      post(out);
    }
    window.addEventListener('message', onMsg);
  }

  /* =====================================================================
     Helpers
     ===================================================================== */
  function clean(s) { return String(s == null ? '' : s).replace(/\s+/g, ' ').trim(); }
  function parseJSON(t) { try { return JSON.parse(t); } catch (e) { return null; } }
  function htmlRoot(s) {
    var doc = new DOMParser().parseFromString('<div id="r">' + (s == null ? '' : String(s)) + '</div>', 'text/html');
    return doc.getElementById('r');
  }
  function pad(n) { return (n < 10 ? '0' : '') + n; }
  function isoOf(d) { return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }
  function isoToMDY(iso) { var p = iso.split('-'); return p[1] + '/' + p[2] + '/' + p[0]; }
  function areaLabel(key) {
    for (var i = 0; i < AREAS.length; i++) { if (AREAS[i].key === key) { return AREAS[i].label; } }
    return 'No area tag';
  }
  function plural(n, one, many) { return n + ' ' + (n === 1 ? one : (many || one + 's')); }

  function el(tag, props, kids) {
    var n = document.createElement(tag);
    if (props) {
      Object.keys(props).forEach(function (k) {
        var v = props[k];
        if (v == null || v === false) { return; }
        if (k === 'class') { n.className = v; }
        else if (k === 'text') { n.textContent = v; }
        else if (k === 'checked' || k === 'disabled' || k === 'value') { n[k] = v; }
        else if (k.slice(0, 2) === 'on') { n.addEventListener(k.slice(2), v); }
        else { n.setAttribute(k, v === true ? '' : String(v)); }
      });
    }
    (kids || []).forEach(function (c) {
      if (c == null || c === false) { return; }
      n.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
    });
    return n;
  }
  function clear(node) { while (node.firstChild) { node.removeChild(node.firstChild); } }

  var MONTHS = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11 };
  function fmtTime(d) {
    if (!d) { return ''; }
    var now = new Date();
    var h = d.getHours();
    var t = (h % 12 || 12) + ':' + pad(d.getMinutes()) + (h < 12 ? 'a' : 'p');
    if (isoOf(d) === isoOf(now)) { return t; }
    return (d.getMonth() + 1) + '/' + d.getDate() + ' ' + t;
  }

  async function pool(items, size, fn) {
    var next = 0;
    var workers = [];
    for (var w = 0; w < Math.min(size, items.length); w++) {
      workers.push((async function () {
        while (next < items.length) { var k = next++; await fn(items[k], k); }
      })());
    }
    await Promise.all(workers);
  }

  async function copyText(text) {
    try { await navigator.clipboard.writeText(text); return true; } catch (e) {
      var ta = document.createElement('textarea');
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      var ok = false;
      try { ok = document.execCommand('copy'); } catch (e2) { ok = false; }
      ta.remove();
      return ok;
    }
  }

  /* =====================================================================
     WellSky requests (sent through the bookmarklet in the WellSky tab)
     ===================================================================== */
  var pendingReqs = {};
  var reqSeq = 0;

  function wsRequest(opts) {
    return new Promise(function (resolve, reject) {
      if (!state.parentOrigin) { reject(new Error('Not connected to WellSky.')); return; }
      var id = 'm' + (++reqSeq) + '_' + Date.now();
      var timer = setTimeout(function () {
        delete pendingReqs[id];
        reject(new Error('WellSky did not respond in time.'));
      }, 60000);
      pendingReqs[id] = function (msg) {
        clearTimeout(timer);
        delete pendingReqs[id];
        if (msg.error) { reject(new Error(msg.error)); } else { resolve(msg); }
      };
      window.parent.postMessage({
        type: 'wsm-request', id: id, method: opts.method, path: opts.path,
        body: opts.body || '', pairs: opts.pairs || null
      }, state.parentOrigin);
    });
  }

  /* ---------- Caregiver list ---------- */
  function listPath(tag) {
    var p = new URLSearchParams();
    p.append('sEcho', '1');
    p.append('iColumns', String(LIST_COLS.length));
    p.append('sColumns', '');
    p.append('iDisplayStart', '0');
    p.append('iDisplayLength', '-1');
    LIST_COLS.forEach(function (c, i) { p.append('mDataProp_' + i, c); });
    p.append('sSearch', '');
    p.append('bRegex', 'false');
    LIST_COLS.forEach(function (c, i) {
      p.append('sSearch_' + i, '');
      p.append('bRegex_' + i, 'false');
      p.append('bSearchable_' + i, 'true');
      p.append('bSortable_' + i, 'true');
    });
    p.append('iSortCol_0', '0');
    p.append('sSortDir_0', 'asc');
    p.append('iSortingCols', '1');
    p.append('status_filter', '');
    p.append('tags_filter', tag || '');
    p.append('employment_screening_filter', '');
    p.append('column_filters', '');
    p.append('_', String(Date.now()));
    return '/caregivers/json?' + p.toString();
  }

  async function fetchList(tag) {
    var r = await wsRequest({ method: 'GET', path: listPath(tag) });
    var j = parseJSON(r.text);
    if (r.status !== 200 || !j || !Array.isArray(j.aaData)) {
      throw new Error('WellSky did not return the caregiver list (HTTP ' + r.status + '). Are you still logged in?');
    }
    return j.aaData;
  }

  function parseCaregiver(row) {
    var cell = htmlRoot(row.caregiver);
    var a = cell.querySelector('a');
    var href = a ? (a.getAttribute('href') || '') : '';
    var cg = (href.match(/\/caregivers\/(\d+)/) || [])[1] || '';
    var pid = String(row['profile-id'] || (a && a.getAttribute('data-profile_id')) || '');
    var name = clean(a ? a.textContent : cell.textContent);
    var parts = name.split(',');
    var display = parts.length > 1 ? clean(parts.slice(1).join(',')) + ' ' + clean(parts[0]) : name;
    var mobileHtml = String(row.mobile || '');
    var clients = Array.prototype.map.call(htmlRoot(row.clients).querySelectorAll('a'), function (x) { return clean(x.textContent); })
      .filter(function (x) { return x; });
    return {
      pid: pid, cg: cg, name: name, display: display,
      location: clean(row.location), city: clean(row.city),
      mobile: clean(htmlRoot(mobileHtml).textContent),
      textable: /send-email/.test(mobileHtml),
      clients: clients, area: NO_AREA, rn: false
    };
  }

  async function loadCaregivers(progress) {
    progress('Loading caregivers...', 10);
    var rows = await fetchList('');
    var list = rows.map(parseCaregiver).filter(function (c) { return /^\d+$/.test(c.pid); });
    var byPid = {};
    var byCg = {};
    list.forEach(function (c) { byPid[c.pid] = c; if (c.cg) { byCg[c.cg] = c.pid; } });
    var tags = AREAS.map(function (a) { return a.key; }).concat([RN_TAG]);
    for (var i = 0; i < tags.length; i++) {
      progress('Loading tags (' + (i + 1) + ' of ' + tags.length + ')...', 25 + Math.round(70 * (i + 1) / tags.length));
      var tagRows = await fetchList(tags[i]);
      tagRows.forEach(function (row) {
        var c = byPid[String(row['profile-id'])];
        if (!c) { return; }
        if (tags[i] === RN_TAG) { c.rn = true; } else { c.area = tags[i]; }
      });
    }
    list.sort(function (x, y) { return x.name.localeCompare(y.name); });
    state.caregivers = list;
    state.byPid = byPid;
    state.byCg = byCg;
  }

  /* ---------- Activity (messages) ---------- */
  function activityBody(start, end, offset) {
    var p = new URLSearchParams();
    p.append('sEcho', '1');
    p.append('iColumns', '2');
    p.append('sColumns', '');
    p.append('iDisplayStart', String(offset));
    p.append('iDisplayLength', String(PAGE_SIZE));
    p.append('mDataProp_0', 'date');
    p.append('mDataProp_1', 'description');
    p.append('sSearch', '');
    p.append('bRegex', 'false');
    p.append('sSearch_0', '');
    p.append('bRegex_0', 'false');
    p.append('bSearchable_0', 'true');
    p.append('sSearch_1', '');
    p.append('bRegex_1', 'false');
    p.append('bSearchable_1', 'true');
    p.append('iSortCol_0', '0');
    p.append('sSortDir_0', 'desc');
    p.append('iSortingCols', '1');
    p.append('bSortable_0', 'true');
    p.append('bSortable_1', 'false');
    p.append('profiles', '');
    p.append('tags', '8,11');
    p.append('startDate', start);
    p.append('endDate', end);
    return p.toString();
  }

  function parseActivity(row) {
    var dateCell = htmlRoot(row.date);
    var a = dateCell.querySelector('a');
    var href = a ? (a.getAttribute('href') || '') : '';
    var id = (href.match(/view-email\/(\d+)/) || [])[1];
    if (!id) { return null; }
    var subject = clean(a.getAttribute('title'));
    var dateText = clean(a.textContent);

    var root = htmlRoot(row.description);
    var tagEl = root.querySelector('.tag');
    var tagText = tagEl ? clean(tagEl.textContent) : '';
    var dir = /message in/i.test(tagText) ? 'in' : (/message out/i.test(tagText) ? 'out' : '');
    if (!dir) { return null; }

    var status = '';
    var statusOk = false;
    var stateEl = root.querySelector('.tag-state');
    if (stateEl) {
      statusOk = /delivered/i.test(stateEl.className);
      Array.prototype.forEach.call(stateEl.querySelectorAll('.tiptext'), function (t) { t.remove(); });
      status = clean(stateEl.textContent);
      if (/delivered/i.test(status)) { statusOk = true; }
    }

    var relatedCount = 0;
    var createdBy = '';
    var at = null;
    Array.prototype.forEach.call(root.querySelectorAll('.smaller'), function (s) {
      var t = clean(s.textContent);
      if (/^related to:/i.test(t)) {
        relatedCount += s.querySelectorAll('a').length;
        var o = t.match(/and (\d+) others?/i);
        if (o) { relatedCount += Number(o[1]); }
      } else {
        var c = t.match(/created by (.+?) on ([a-z]{3})[a-z]* (\d{1,2}), (\d{4}) (\d{1,2}):(\d{2}) ?(am|pm)/i);
        if (c) {
          createdBy = c[1];
          var h = Number(c[5]) % 12 + (/pm/i.test(c[7]) ? 12 : 0);
          var mo = MONTHS[c[2].toLowerCase()];
          if (mo != null) { at = new Date(Number(c[4]), mo, Number(c[3]), h, Number(c[6])); }
        }
      }
    });
    if (!at) {
      var dm = dateText.match(/(\d{1,2})\/(\d{1,2})\/(\d{4})/);
      if (dm) { at = new Date(Number(dm[3]), Number(dm[1]) - 1, Number(dm[2]), 12, 0); }
    }

    Array.prototype.forEach.call(root.querySelectorAll('.tag, .tag-state, .smaller, a.more'), function (x) { x.remove(); });
    Array.prototype.forEach.call(root.querySelectorAll('br'), function (b) { b.replaceWith('\n'); });
    var body = String(root.textContent || '').replace(/\r\n?/g, '\n').replace(/[ \t]{2,}/g, ' ').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
    if (subject && body.indexOf(subject + ':') === 0) { body = body.slice(subject.length + 1).trim(); }

    return {
      id: id, subject: subject, body: body, dir: dir, at: at,
      createdBy: createdBy, status: status, statusOk: statusOk, relatedCount: relatedCount
    };
  }

  async function fetchActivity(pid, startMDY, endMDY) {
    var msgs = [];
    var offset = 0;
    for (var page = 0; page < 20; page++) {
      var r = await wsRequest({ method: 'POST', path: '/activity/activity-data/' + pid + '/', body: activityBody(startMDY, endMDY, offset) });
      var j = parseJSON(r.text);
      if (r.status !== 200 || !j || !Array.isArray(j.aaData)) {
        throw new Error('Activity request failed (HTTP ' + r.status + ').');
      }
      j.aaData.forEach(function (row) { var m = parseActivity(row); if (m) { msgs.push(m); } });
      var total = Number(j.iTotalDisplayRecords || 0);
      offset += j.aaData.length;
      if (!j.aaData.length || offset >= total) { break; }
    }
    var seen = {};
    msgs = msgs.filter(function (m) { if (seen[m.id]) { return false; } seen[m.id] = 1; return true; });
    msgs.sort(function (x, y) { return (x.at ? x.at.getTime() : 0) - (y.at ? y.at.getTime() : 0) || Number(x.id) - Number(y.id); });
    return msgs;
  }

  /* ---------- Sending ---------- */
  async function sendText(pids, subject, message) {
    var pairs = [['preferred_method', '2']];
    pids.forEach(function (p) { pairs.push(['recipient_profiles', p]); });
    pids.forEach(function (p) { pairs.push(['msg_modes', p + '|off|on']); });
    pairs.push(['to', '']);
    REPLY_TO.forEach(function (r) { pairs.push(['reply_to', r.id]); });
    pairs.push(['subject', subject]);
    pairs.push(['message', message]);
    pairs.push(['shift_id', '']);
    var r = await wsRequest({ method: 'POST', path: '/activity/send-email/', pairs: pairs });
    var t = clean(r.text).replace(/^"|"$/g, '');
    if (r.status === 200 && /^ok$/i.test(t)) { return; }
    var err = new Error('WellSky did not confirm the send (HTTP ' + r.status + '): ' + (t.slice(0, 200) || 'empty response') +
      '. Check the caregiver activity in WellSky before sending again.');
    err.uncertain = true;
    throw err;
  }

  /* =====================================================================
     Inbox
     ===================================================================== */
  function readInboxRange() {
    var f = $('inboxFrom').value;
    var t = $('inboxTo').value;
    if (!f || !t) { return { error: 'Pick both dates.' }; }
    if (f > t) { return { error: 'The From date is after the To date.' }; }
    return { from: isoToMDY(f), to: isoToMDY(t) };
  }

  function setInboxProgress(text, pct) {
    $('inboxProgress').classList.remove('hidden');
    $('inboxProgressText').textContent = text;
    $('inboxBar').style.width = Math.max(0, Math.min(100, pct || 0)) + '%';
  }

  async function loadInbox() {
    if (state.loadingInbox) { return; }
    var range = readInboxRange();
    if (range.error) { $('inboxStatus').textContent = range.error; return; }
    state.loadingInbox = true;
    $('checkBtn').disabled = true;
    $('checkBtn').textContent = 'Checking...';
    $('inboxStatus').textContent = '';
    var pids = state.caregivers.map(function (c) { return c.pid; });
    var threads = {};
    var done = 0;
    var failed = 0;
    setInboxProgress('Checking messages: 0 of ' + pids.length + ' caregivers', 1);
    await pool(pids, POOL_SIZE, async function (pid) {
      try {
        threads[pid] = await fetchActivity(pid, range.from, range.to);
      } catch (e) {
        failed++;
      }
      done++;
      setInboxProgress('Checking messages: ' + done + ' of ' + pids.length + ' caregivers', Math.round(100 * done / pids.length));
    });
    state.threads = threads;
    state.inboxLoaded = true;
    state.loadingInbox = false;
    $('checkBtn').disabled = false;
    $('checkBtn').textContent = 'Check messages';
    $('inboxProgress').classList.add('hidden');
    var now = new Date();
    $('inboxStatus').textContent = 'Checked ' + range.from + ' to ' + range.to + ' at ' + fmtTime(now) + '.' +
      (failed ? ' ' + plural(failed, 'caregiver') + ' could not be checked; click Check messages to try again.' : '');
    renderInbox();
    if (state.activePid) { renderThread(); }
  }

  function lastMsg(pid) {
    var t = state.threads[pid];
    return t && t.length ? t[t.length - 1] : null;
  }
  function needsReply(pid) { var m = lastMsg(pid); return !!(m && m.dir === 'in'); }

  function renderInbox() {
    var list = $('convoList');
    clear(list);
    var q = state.inboxSearch.toLowerCase();
    var match = function (c) { return !q || c.name.toLowerCase().indexOf(q) > -1 || c.display.toLowerCase().indexOf(q) > -1; };

    var withMsgs = state.caregivers.filter(function (c) { return lastMsg(c.pid); });
    var needs = withMsgs.filter(function (c) { return needsReply(c.pid); });
    $('needsN').textContent = needs.length;
    $('count-inbox').textContent = needs.length;

    var shown = (state.inboxFilter === 'reply' ? needs : withMsgs).filter(match);
    shown.sort(function (x, y) {
      var a = lastMsg(x.pid).at, b = lastMsg(y.pid).at;
      return (b ? b.getTime() : 0) - (a ? a.getTime() : 0);
    });

    if (!state.inboxLoaded) {
      list.appendChild(el('p', { class: 'empty', text: state.loadingInbox ? 'Checking messages...' : 'Click Check messages to load conversations.' }));
    } else if (!shown.length && !q) {
      list.appendChild(el('p', { class: 'empty', text: state.inboxFilter === 'reply' ? 'Nothing needs a reply.' : 'No messages in this date range.' }));
    }

    shown.forEach(function (c) { list.appendChild(convoItem(c)); });

    if (q) {
      var others = state.caregivers.filter(function (c) { return match(c) && shown.indexOf(c) < 0; });
      if (others.length) {
        list.appendChild(el('p', { class: 'list-label', text: 'Start a conversation' }));
        others.forEach(function (c) { list.appendChild(convoItem(c)); });
      } else if (!shown.length) {
        list.appendChild(el('p', { class: 'empty', text: 'No caregivers match.' }));
      }
    }
  }

  function convoItem(c) {
    var m = lastMsg(c.pid);
    var reply = needsReply(c.pid);
    var snippet = m ? (m.dir === 'out' ? 'You: ' : '') + (m.body || m.subject) : (c.textable ? 'No messages in range' : 'No text link in WellSky');
    return el('button', {
      type: 'button',
      class: 'convo-item' + (state.activePid === c.pid ? ' active' : '') + (reply ? ' needs' : ''),
      onclick: function () { openThread(c.pid); }
    }, [
      el('span', { class: 'convo-top' }, [
        el('span', { class: 'convo-name', text: c.display }),
        el('span', { class: 'convo-time', text: m ? fmtTime(m.at) : '' })
      ]),
      el('span', { class: 'convo-snippet', text: snippet }),
      el('span', { class: 'convo-tags' }, [
        reply ? el('span', { class: 'pill pill-warn', text: 'Needs reply' }) : null,
        el('span', { class: 'pill pill-muted', text: areaLabel(c.area) }),
        c.rn ? el('span', { class: 'pill pill-muted', text: 'RN' }) : null
      ])
    ]);
  }

  async function openThread(pid) {
    state.activePid = pid;
    $('replyStatus').textContent = '';
    renderInbox();
    renderThread();
    if (!state.threads[pid]) { await refreshThread(); }
  }

  async function refreshThread() {
    var pid = state.activePid;
    if (!pid) { return; }
    var range = readInboxRange();
    if (range.error) { $('replyStatus').textContent = range.error; return; }
    $('threadRefresh').disabled = true;
    $('threadRefresh').textContent = 'Refreshing...';
    try {
      state.threads[pid] = await fetchActivity(pid, range.from, range.to);
    } catch (e) {
      $('replyStatus').textContent = 'Could not load messages: ' + e.message;
    }
    $('threadRefresh').disabled = false;
    $('threadRefresh').textContent = 'Refresh';
    if (state.activePid === pid) { renderThread(); }
    renderInbox();
  }

  function renderThread() {
    var c = state.byPid[state.activePid];
    $('threadEmpty').classList.toggle('hidden', !!c);
    $('threadView').classList.toggle('hidden', !c);
    if (!c) { return; }
    $('threadName').textContent = c.display;
    var sub = [areaLabel(c.area)];
    if (c.rn) { sub.push('RN'); }
    if (c.city) { sub.push(c.city); }
    if (c.mobile) { sub.push(c.mobile); }
    $('threadSub').textContent = sub.join(' \u00B7 ');
    $('threadOpen').setAttribute('href', state.wellskyOrigin + '/caregivers/' + c.cg + '/');
    $('threadOpen').classList.toggle('hidden', !c.cg);

    var box = $('threadMsgs');
    clear(box);
    if (!c.textable) {
      box.appendChild(el('p', { class: 'notice', text: 'WellSky shows this mobile number as plain text instead of a text link, so this caregiver may not be able to receive texts.' }));
    }
    var msgs = state.threads[c.pid];
    if (!msgs) {
      box.appendChild(el('p', { class: 'empty', text: 'Loading messages...' }));
    } else if (!msgs.length) {
      box.appendChild(el('p', { class: 'empty', text: 'No messages in this date range.' }));
    } else {
      msgs.forEach(function (m) {
        var meta = [fmtTime(m.at)];
        if (m.dir === 'out' && m.createdBy) { meta.push(m.createdBy); }
        box.appendChild(el('div', { class: 'bubble ' + m.dir }, [
          m.relatedCount > 1 ? el('span', { class: 'bubble-group', text: 'Group message \u00B7 ' + plural(m.relatedCount, 'recipient') }) : null,
          m.subject ? el('span', { class: 'bubble-subject', text: m.subject }) : null,
          el('span', { class: 'bubble-body', text: m.body || '(no text)' }),
          el('span', { class: 'bubble-meta' }, [
            meta.join(' \u00B7 '),
            m.dir === 'out' && m.status ? el('span', { class: 'pill ' + (m.statusOk ? 'pill-ok' : 'pill-bad'), text: m.status }) : null
          ])
        ]));
      });
    }
    box.scrollTop = box.scrollHeight;

    if (!$('replySubject').value || $('replySubject').getAttribute('data-for') !== c.pid) {
      var lastOut = (msgs || []).filter(function (m) { return m.dir === 'out' && m.subject; }).pop();
      $('replySubject').value = lastOut ? lastOut.subject : 'Stonebridge Home Care';
      $('replySubject').setAttribute('data-for', c.pid);
      $('replyText').value = '';
    }
    updateReplyUI();
  }

  function charLine(subject, text) {
    var n = (subject ? subject.length + 2 : 0) + text.length;
    return n + ' characters (texts show as \u201CSubject: message\u201D)';
  }

  function updateReplyUI() {
    var s = $('replySubject').value.trim();
    var t = $('replyText').value.trim();
    $('replyCount').textContent = charLine(s, t);
    $('replySend').disabled = state.sending || !s || !t || !state.activePid;
  }

  async function sendReply() {
    var pid = state.activePid;
    var c = state.byPid[pid];
    var s = $('replySubject').value.trim();
    var t = $('replyText').value.trim();
    if (!c || !s || !t || state.sending) { return; }
    state.sending = true;
    $('replySend').textContent = 'Sending...';
    updateReplyUI();
    $('replyStatus').textContent = '';
    try {
      await sendText([pid], s, t);
      $('replyText').value = '';
      $('replyStatus').textContent = 'Sent to ' + c.display + '.';
      setTimeout(function () { if (state.activePid === pid) { refreshThread(); } }, 1500);
    } catch (e) {
      $('replyStatus').textContent = 'Not confirmed: ' + e.message;
    }
    state.sending = false;
    $('replySend').textContent = 'Send text';
    updateReplyUI();
  }

  /* =====================================================================
     New Message (mass / group)
     ===================================================================== */
  function filtered() {
    var q = state.nameSearch.toLowerCase();
    return state.caregivers.filter(function (c) {
      if (state.areaSel.size && !state.areaSel.has(c.area)) { return false; }
      if (!state.includeRN && c.rn) { return false; }
      if (state.clientSel.length && !c.clients.some(function (x) { return state.clientSel.indexOf(x) > -1; })) { return false; }
      if (q && c.name.toLowerCase().indexOf(q) < 0 && c.display.toLowerCase().indexOf(q) < 0) { return false; }
      return true;
    });
  }
  function isSelected(c) {
    if (state.manualOn.has(c.pid)) { return true; }
    if (state.manualOff.has(c.pid)) { return false; }
    return c.textable;
  }
  function recipients() { return filtered().filter(isSelected); }

  function renderCompose() {
    var base = state.caregivers.filter(function (c) { return state.includeRN || !c.rn; });
    var areaChips = $('areaChips');
    clear(areaChips);
    areaChips.appendChild(el('button', {
      type: 'button', class: 'chip' + (state.areaSel.size ? '' : ' active'),
      onclick: function () { state.areaSel.clear(); renderCompose(); }
    }, ['All', el('span', { class: 'n', text: String(base.length) })]));
    AREAS.map(function (a) { return a.key; }).concat([NO_AREA]).forEach(function (key) {
      var n = base.filter(function (c) { return c.area === key; }).length;
      if (key === NO_AREA && !n) { return; }
      areaChips.appendChild(el('button', {
        type: 'button', class: 'chip' + (state.areaSel.has(key) ? ' active' : ''),
        'aria-pressed': state.areaSel.has(key) ? 'true' : 'false',
        onclick: function () {
          if (state.areaSel.has(key)) { state.areaSel.delete(key); } else { state.areaSel.add(key); }
          renderCompose();
        }
      }, [areaLabel(key), el('span', { class: 'n', text: String(n) })]));
    });

    var optChips = $('optChips');
    clear(optChips);
    var rnCount = state.caregivers.filter(function (c) { return c.rn; }).length;
    optChips.appendChild(el('button', {
      type: 'button', class: 'chip' + (state.includeRN ? ' active' : ''),
      'aria-pressed': state.includeRN ? 'true' : 'false',
      onclick: function () { state.includeRN = !state.includeRN; renderCompose(); }
    }, [(state.includeRN ? '\u2713 ' : '') + 'Include RNs', el('span', { class: 'n', text: String(rnCount) })]));

    var clientChips = $('clientChips');
    clear(clientChips);
    state.clientSel.forEach(function (name) {
      clientChips.appendChild(el('button', {
        type: 'button', class: 'chip active', title: 'Remove',
        onclick: function () { state.clientSel = state.clientSel.filter(function (x) { return x !== name; }); renderCompose(); }
      }, ['Sees ' + name + ' \u2715']));
    });

    var rows = filtered();
    var sel = rows.filter(isSelected);
    $('recipSummary').textContent = sel.length + ' of ' + rows.length + ' shown selected';
    $('count-compose').textContent = sel.length;

    var wrap = $('recipTable');
    clear(wrap);
    if (!rows.length) {
      wrap.appendChild(el('p', { class: 'empty', text: 'No caregivers match these filters.' }));
    } else {
      var tbody = el('tbody');
      rows.forEach(function (c) {
        var checked = isSelected(c);
        tbody.appendChild(el('tr', null, [
          el('td', { class: 'col-check' }, [el('input', {
            type: 'checkbox', class: 'fix-check', checked: checked, 'aria-label': 'Select ' + c.display,
            onchange: function (e) {
              if (e.target.checked) { state.manualOff.delete(c.pid); if (!c.textable) { state.manualOn.add(c.pid); } }
              else { state.manualOn.delete(c.pid); if (c.textable) { state.manualOff.add(c.pid); } }
              renderCompose();
            }
          })]),
          el('td', { class: 'nowrap', text: c.display }),
          el('td', { class: 'nowrap', text: areaLabel(c.area) }),
          el('td', { text: c.city }),
          el('td', { text: c.clients.join(', ') }),
          el('td', null, [
            c.rn ? el('span', { class: 'pill pill-muted', text: 'RN' }) : null,
            !c.textable ? el('span', { class: 'pill pill-warn', title: 'WellSky shows this mobile number as plain text instead of a text link. Not selected by default.', text: 'No text link' }) : null
          ])
        ]));
      });
      wrap.appendChild(el('table', { class: 'report fix-table' }, [
        el('thead', null, [el('tr', null, ['', 'Caregiver', 'Area', 'City', 'Clients', 'Notes'].map(function (h) { return el('th', { text: h }); }))]),
        tbody
      ]));
    }
    updateMassUI();
  }

  function updateMassUI() {
    var n = recipients().length;
    var s = $('massSubject').value.trim();
    var t = $('massText').value.trim();
    $('massCount').textContent = charLine(s, t);
    $('massSend').textContent = 'Send to ' + plural(n, 'caregiver');
    $('massSend').disabled = state.sending || !n || !s || !t;
    if (!n || !s || !t) { $('massConfirm').classList.add('hidden'); }
  }

  async function sendMass() {
    var list = recipients();
    var s = $('massSubject').value.trim();
    var t = $('massText').value.trim();
    if (!list.length || !s || !t || state.sending) { return; }
    $('massConfirm').classList.add('hidden');
    state.sending = true;
    $('massSend').textContent = 'Sending...';
    $('massSend').disabled = true;
    $('massStatus').textContent = '';
    try {
      await sendText(list.map(function (c) { return c.pid; }), s, t);
      $('massStatus').textContent = 'Sent to ' + plural(list.length, 'caregiver') + ' at ' + fmtTime(new Date()) + '.';
      $('massText').value = '';
      $('massSubject').value = '';
    } catch (e) {
      $('massStatus').textContent = 'Not confirmed: ' + e.message;
    }
    state.sending = false;
    updateMassUI();
  }

  function addClient() {
    var v = clean($('clientInput').value);
    if (!v) { return; }
    var all = clientNames();
    var hit = all.filter(function (x) { return x.toLowerCase() === v.toLowerCase(); })[0];
    if (!hit) { $('clientHint').textContent = 'No client named \u201C' + v + '\u201D on the caregiver list.'; return; }
    $('clientHint').textContent = '';
    if (state.clientSel.indexOf(hit) < 0) { state.clientSel.push(hit); }
    $('clientInput').value = '';
    renderCompose();
  }
  function clientNames() {
    var set = {};
    state.caregivers.forEach(function (c) { c.clients.forEach(function (x) { set[x] = 1; }); });
    return Object.keys(set).sort();
  }

  /* =====================================================================
     Wiring
     ===================================================================== */
  function showTab(name) {
    Array.prototype.forEach.call(document.querySelectorAll('.tab'), function (t) {
      var on = t.getAttribute('data-tab') === name;
      t.classList.toggle('active', on);
      t.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    $('panel-inbox').classList.toggle('hidden', name !== 'inbox');
    $('panel-compose').classList.toggle('hidden', name !== 'compose');
  }

  function bookmarkletCode() {
    return 'javascript:' + encodeURIComponent('(' + wsmBookmarklet.toString() + ')(' + JSON.stringify(APP_URL) + ');void 0;');
  }

  function wireStandalone() {
    var bm = $('bookmarklet');
    bm.setAttribute('href', bookmarkletCode());
    bm.addEventListener('click', function (e) {
      e.preventDefault();
      $('copyStatus').textContent = 'Drag this button to your bookmarks bar, then click it while you are on a WellSky page.';
    });
    $('copyBookmarklet').addEventListener('click', async function () {
      var ok = await copyText(bookmarkletCode());
      $('copyStatus').textContent = ok ? 'Bookmarklet code copied.' : 'Could not copy automatically. Right-click the button above and copy the link instead.';
    });
  }

  async function start() {
    if (state.started) { return; }
    state.started = true;
    $('connectProgress').classList.remove('hidden');
    try {
      await loadCaregivers(function (text, pct) {
        $('connectStatus').textContent = text;
        $('connectBar').style.width = pct + '%';
      });
    } catch (e) {
      state.started = false;
      $('connectProgress').classList.add('hidden');
      $('connectStatus').textContent = 'Error: ' + e.message;
      return;
    }
    $('connectView').classList.add('hidden');
    $('appView').classList.remove('hidden');
    var dl = $('clientList');
    clientNames().forEach(function (n) { dl.appendChild(el('option', { value: n })); });
    renderCompose();
    renderInbox();
    loadInbox();
  }

  function wireEmbedded() {
    document.body.classList.add('embedded');
    $('setupView').classList.add('hidden');
    $('connectView').classList.remove('hidden');
    $('closeBtn').classList.remove('hidden');

    var today = new Date();
    $('inboxTo').value = isoOf(today);
    $('inboxFrom').value = isoOf(new Date(today.getFullYear(), today.getMonth(), today.getDate() - (DEFAULT_DAYS - 1)));
    $('teamNote').textContent = 'Replies are emailed to the scheduling team: ' + REPLY_TO.map(function (r) { return r.name; }).join(', ') + '.';
    $('replyTeam').textContent = 'Replies are emailed to the scheduling team (' + REPLY_TO.length + ').';

    Array.prototype.forEach.call(document.querySelectorAll('.tab'), function (t) {
      t.addEventListener('click', function () { showTab(t.getAttribute('data-tab')); });
    });
    Array.prototype.forEach.call(document.querySelectorAll('#inboxChips .chip'), function (ch) {
      ch.addEventListener('click', function () {
        state.inboxFilter = ch.getAttribute('data-filter');
        Array.prototype.forEach.call(document.querySelectorAll('#inboxChips .chip'), function (x) { x.classList.toggle('active', x === ch); });
        renderInbox();
      });
    });
    $('checkBtn').addEventListener('click', loadInbox);
    $('convoSearch').addEventListener('input', function () { state.inboxSearch = $('convoSearch').value.trim(); renderInbox(); });
    $('threadRefresh').addEventListener('click', refreshThread);
    $('replySubject').addEventListener('input', updateReplyUI);
    $('replyText').addEventListener('input', updateReplyUI);
    $('replySend').addEventListener('click', sendReply);

    $('nameSearch').addEventListener('input', function () { state.nameSearch = $('nameSearch').value.trim(); renderCompose(); });
    $('clientInput').addEventListener('change', addClient);
    $('clientInput').addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); addClient(); } });
    $('selAll').addEventListener('click', function () {
      filtered().forEach(function (c) { state.manualOff.delete(c.pid); });
      renderCompose();
    });
    $('selNone').addEventListener('click', function () {
      filtered().forEach(function (c) { state.manualOn.delete(c.pid); state.manualOff.add(c.pid); });
      renderCompose();
    });
    $('massSubject').addEventListener('input', updateMassUI);
    $('massText').addEventListener('input', updateMassUI);
    $('massSend').addEventListener('click', function () {
      var n = recipients().length;
      if (!n) { return; }
      $('massConfirmText').textContent = 'Text ' + plural(n, 'caregiver') + '? This sends right away through WellSky. Replies will be emailed to the scheduling team.';
      $('massConfirm').classList.remove('hidden');
    });
    $('massNo').addEventListener('click', function () { $('massConfirm').classList.add('hidden'); });
    $('massYes').addEventListener('click', sendMass);

    $('closeBtn').addEventListener('click', function () {
      if (state.sending) { return; }
      var draft = $('replyText').value.trim() || $('massText').value.trim();
      if (draft && !confirm('Close WS Messenger? Your unsent message will be lost.')) { return; }
      if (state.parentOrigin) { window.parent.postMessage({ type: 'wsm-close' }, state.parentOrigin); }
    });

    window.addEventListener('message', function (e) {
      if (e.source !== window.parent) { return; }
      var msg = e.data || {};
      if (msg.type === 'wsm-hello') {
        if (!/^https:\/\/[a-z0-9-]+\.clearcareonline\.com$/i.test(e.origin)) { return; }
        state.parentOrigin = e.origin;
        state.wellskyOrigin = e.origin;
        state.connected = true;
        start();
        return;
      }
      if (e.origin !== state.parentOrigin) { return; }
      if (msg.type === 'wsm-response') {
        var handler = pendingReqs[msg.id];
        if (handler) { handler(msg); }
      }
    });

    window.parent.postMessage({ type: 'wsm-ready' }, '*');
    setTimeout(function () {
      if (!state.connected) {
        $('connectStatus').textContent = 'Could not connect to WellSky. Close this window and click the WS Messenger bookmark again from a WellSky page.';
      }
    }, 6000);
  }

  if (EMBEDDED) { wireEmbedded(); } else { wireStandalone(); }
})();
