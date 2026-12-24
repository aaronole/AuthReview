/* MockUp - browser-only. Schedule data stays in the browser and WellSky; nothing is stored or sent anywhere else. */
(function () {
  'use strict';

  var DEFAULT_WELLSKY = 'https://stonebridgesouth.clearcareonline.com';
  var APP_URL = location.origin + location.pathname;
  var EMBEDDED = new URLSearchParams(location.search).get('embed') === '1';
  var POOL_SIZE = 6;
  var HOURS_LIMIT = 38;           /* the hours pill turns red at this many hours or more */
  var MIN_HOURS = 1;              /* every shift counts as at least this many paid hours */
  var GAP_UTAH_ONLY = 15;         /* minutes kept between shifts when the client's only area is Utah County */
  var GAP_OTHER = 30;             /* ...and for every other client */
  var EDIT_FIRST = 4 * 60;        /* time pickers run 4:00 AM ... */
  var EDIT_LAST = 23 * 60 + 45;   /* ... to 11:45 PM in 15-minute steps */
  var REGIONS = ['Utah County', 'Salt Lake County', 'Weber/Davis/Logan'];
  var WEEK_PATH = '/dashboard/live/weekly/?weeks=1&reloading=true';   /* weeks=1 = next week */
  var HIDDEN_FROM_LIST = ['Arya Caregiver'];   /* not a real person (compliance bot) */
  var LIST_COLS = ['caregiver', 'rating', 'email', 'mobile', 'location', 'home', 'city', 'work', 'job', 'clients',
    'eligible-to-rehire', 'deactivation-reason', 'care-manager', 'profile-id', 'careacademy-status'];
  var DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  var MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  var STEPS = ['select', 'build', 'review', 'send'];
  var STEP_LABELS = { select: 'Select', build: 'Build', review: 'Review', send: 'Send' };

  var $ = function (id) { return document.getElementById(id); };

  var state = {
    parentOrigin: null,
    wellskyOrigin: DEFAULT_WELLSKY,
    bmVersion: 0,
    connected: false,
    started: false,
    loadError: '',
    caregivers: [],       /* { id, name, display } */
    cgById: {},
    week: null,           /* { dates: [7 ISO dates] } */
    existingByCg: {},     /* caregiver id -> [shift] (scheduled, not cancelled) */
    shiftById: {},        /* 'e123' (existing) / 'o456' (open) -> shift */
    opens: [],
    clients: {},          /* client id -> { id, name, short } */
    info: {},             /* client id -> { regions, city, failed } */
    infoBusy: {},
    infoDone: 0,
    infoTotal: 0,
    dataReady: false,
    step: 'select',
    picked: [],           /* caregiver ids, in the order they were picked */
    plan: {},             /* caregiver id -> 7 arrays of shift ids (existing + added), in order */
    edits: {},            /* caregiver id -> shift id -> { time: {start,end}|null, hp: bool } */
    area: REGIONS[0],
    multi: false,
    activeCg: null,
    editing: null,        /* Review: { cg, id, start, end } */
    flash: '',
    scroll: {}
  };
  var ui = {};
  var dragging = null;
  var dropState = null;   /* while dragging over a day: { list, idx, ghost } */
  var refreshPending = false;   /* a background load finished during a drag; redraw once the drag ends */

  /* =====================================================================
     Bookmarklet - this function runs on the WellSky page, NOT in this app.
     It is converted to text with toString(), so it must be self-contained.
     It only reads: caregiver list, next week's schedule page, and (as small extracts) client pages.
     ===================================================================== */
  function mkBookmarklet(APP) {
    if (!/clearcareonline\.com$/i.test(location.hostname)) {
      alert('Open WellSky first, then click MockUp.');
      return;
    }
    if (window.__mkCleanup) { window.__mkCleanup(); }

    var appOrigin = new URL(APP).origin;
    var wrap = document.createElement('div');
    wrap.style.cssText = 'position:fixed;inset:0;z-index:2147483647;background:rgba(11,33,42,.6);display:flex;align-items:center;justify-content:center;padding:2vh 2vw;box-sizing:border-box;';
    var frame = document.createElement('iframe');
    frame.src = APP + (APP.indexOf('?') > -1 ? '&' : '?') + 'embed=1';
    frame.title = 'MockUp';
    frame.style.cssText = 'width:100%;height:100%;max-width:1500px;border:0;border-radius:16px;background:#F0F6F8;box-shadow:0 24px 70px rgba(0,0,0,.4);';
    wrap.appendChild(frame);
    document.body.appendChild(wrap);
    var prevOverflow = document.documentElement.style.overflow;
    document.documentElement.style.overflow = 'hidden';

    function post(msg) {
      if (frame.contentWindow) { frame.contentWindow.postMessage(msg, appOrigin); }
    }
    function hello() { post({ type: 'mk-hello', origin: location.origin, version: 1 }); }
    function cleanup() {
      window.removeEventListener('message', onMsg);
      document.removeEventListener('keydown', onKey);
      wrap.remove();
      document.documentElement.style.overflow = prevOverflow;
      window.__mkCleanup = null;
    }
    function onKey(e) { if (e.key === 'Escape') { cleanup(); } }
    window.__mkCleanup = cleanup;
    frame.addEventListener('load', hello);
    document.addEventListener('keydown', onKey);

    /* Only these read-only paths are allowed. */
    var ALLOWED = [
      /^\/caregivers\/json\?[A-Za-z0-9_%.\-=&,+*]*$/,
      /^\/dashboard\/live\/weekly\/\?weeks=1&reloading=true$/
    ];
    var CITY = /^([A-Za-z][A-Za-z .'\-]{1,40}),\s*[A-Z]{2}\s+\d{5}(-\d{4})?$/;

    /* A client page is big, so only the tags and the city are pulled out and sent to the tool. */
    async function clientInfo(id) {
      var r = await fetch(location.origin + '/clients/' + id + '/', {
        credentials: 'include',
        headers: { 'Accept': 'text/html, */*; q=0.01', 'X-Requested-With': 'XMLHttpRequest' }
      });
      var out = { status: r.status, tags: [], hasTags: false, city: '' };
      if (!r.ok) { return out; }
      var doc = new DOMParser().parseFromString(await r.text(), 'text/html');
      var ps = doc.querySelectorAll('p');
      for (var i = 0; i < ps.length; i++) {
        var t = (ps[i].textContent || '').replace(/\s+/g, ' ').trim();
        var m = t.match(/^Tags:\s*(.*)$/i);
        if (m) {
          out.hasTags = true;
          out.tags = m[1].split(',').map(function (x) { return x.trim(); }).filter(Boolean);
          break;
        }
      }
      function findCity(root) {
        var w = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT);
        var n;
        while ((n = w.nextNode())) {
          var tag = n.parentElement ? n.parentElement.tagName : '';
          if (tag === 'SCRIPT' || tag === 'STYLE') { continue; }
          var mm = n.nodeValue.replace(/\s+/g, ' ').trim().match(CITY);
          if (mm) { return mm[1].trim(); }
        }
        return '';
      }
      var left = doc.querySelector('.left-column');
      out.city = (left && findCity(left)) || (doc.body ? findCity(doc.body) : '');
      return out;
    }

    async function onMsg(e) {
      if (e.origin !== appOrigin || e.source !== frame.contentWindow) { return; }
      var msg = e.data || {};
      if (msg.type === 'mk-ready') { hello(); return; }
      if (msg.type === 'mk-close') { cleanup(); return; }
      if (msg.type !== 'mk-request' && msg.type !== 'mk-client') { return; }
      var out = { type: 'mk-response', id: msg.id };
      try {
        if (msg.type === 'mk-client') {
          if (!/^\d+$/.test(String(msg.client))) { throw new Error('Blocked request.'); }
          out.data = await clientInfo(String(msg.client));
        } else {
          var path = String(msg.path || '');
          if (!ALLOWED.some(function (re) { return re.test(path); })) { throw new Error('Blocked request: ' + path); }
          var resp = await fetch(location.origin + path, {
            method: 'GET',
            credentials: 'include',
            headers: { 'Accept': 'application/json, text/javascript, text/html, */*; q=0.01', 'X-Requested-With': 'XMLHttpRequest' }
          });
          out.status = resp.status;
          out.text = await resp.text();
        }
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
  function plural(n, one, many) { return n + ' ' + (n === 1 ? one : (many || one + 's')); }
  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
  function el(tag, props, kids) {
    var n = document.createElement(tag);
    if (props) {
      Object.keys(props).forEach(function (k) {
        var v = props[k];
        if (v == null || v === false) { return; }
        if (k === 'class') { n.className = v; }
        else if (k === 'text') { n.textContent = v; }
        else if (k === 'checked' || k === 'disabled' || k === 'value' || k === 'selected') { n[k] = v; }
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
  function nameKey(s) {
    return String(s || '').toLowerCase().replace(/[^a-z0-9 ]/g, ' ').split(/\s+/).filter(Boolean).sort().join(' ');
  }
  var HIDDEN_KEYS = HIDDEN_FROM_LIST.map(nameKey);

  /* ----- dates and times ----- */
  function isoParts(iso) { var p = String(iso).split('-'); return { y: +p[0], m: +p[1], d: +p[2] }; }
  function dayDiff(a, b) {
    var x = isoParts(a), y = isoParts(b);
    return Math.round((Date.UTC(y.y, y.m - 1, y.d) - Date.UTC(x.y, x.m - 1, x.d)) / 86400000);
  }
  function mdyToIso(s) {
    var m = String(s || '').match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/);
    return m ? m[3] + '-' + pad(+m[1]) + '-' + pad(+m[2]) : '';
  }
  function monthDay(iso) { var p = isoParts(iso); return MONTHS[p.m - 1] + ' ' + p.d; }
  function weekLabel(upper) {
    if (!state.week) { return ''; }
    var d = state.week.dates;
    var s = monthDay(d[0]) + ' \u2013 ' + monthDay(d[6]);
    return upper ? s.toUpperCase() : s;
  }
  function fmt12(min) {
    var m = ((min % 1440) + 1440) % 1440;
    var h = Math.floor(m / 60);
    return (h % 12 || 12) + ':' + pad(m % 60) + ' ' + (h < 12 ? 'AM' : 'PM');
  }
  function fmtShort(min) {
    var m = ((min % 1440) + 1440) % 1440;
    var h = Math.floor(m / 60);
    return (h % 12 || 12) + (m % 60 ? ':' + pad(m % 60) : '') + (h < 12 ? 'a' : 'p');
  }
  function rangeText(t) { return t ? fmt12(t.start) + ' \u2013 ' + fmt12(t.end) : 'Time TBD'; }
  function hoursOf(s, e) {
    if (s == null || e == null || !(e > s)) { return 0; }
    return Math.max(MIN_HOURS, (e - s) / 60);
  }
  function fmtHrs(h) { return String(Math.round(h * 100) / 100); }
  function durText(min) {
    var h = Math.floor(min / 60), m = min % 60;
    var out = [];
    if (h) { out.push(h + ' hr'); }
    if (m) { out.push(m + ' min'); }
    return out.join(' ') || '0 min';
  }

  /* =====================================================================
     Messages to and from the bookmarklet in the WellSky tab
     ===================================================================== */
  var pendingReqs = {};
  var reqSeq = 0;
  function bridge(payload, timeoutMs) {
    return new Promise(function (resolve, reject) {
      if (!state.parentOrigin) { reject(new Error('Not connected to WellSky.')); return; }
      var id = 'm' + (++reqSeq) + '_' + Date.now();
      var timer = setTimeout(function () {
        delete pendingReqs[id];
        reject(new Error('WellSky did not respond in time.'));
      }, timeoutMs || 90000);
      pendingReqs[id] = function (msg) {
        clearTimeout(timer);
        delete pendingReqs[id];
        if (msg.error) { reject(new Error(msg.error)); } else { resolve(msg); }
      };
      var out = { id: id };
      Object.keys(payload).forEach(function (k) { out[k] = payload[k]; });
      window.parent.postMessage(out, state.parentOrigin);
    });
  }
  function wsGet(path) { return bridge({ type: 'mk-request', path: path }); }

  /* =====================================================================
     Data: caregivers, next week's schedule, client area + city
     ===================================================================== */
  function listPath() {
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
    p.append('tags_filter', '');
    p.append('employment_screening_filter', '');
    p.append('column_filters', '');
    p.append('_', String(Date.now()));
    return '/caregivers/json?' + p.toString();
  }
  function parseCaregiver(row) {
    var cell = htmlRoot(row.caregiver);
    var a = cell.querySelector('a');
    var href = a ? (a.getAttribute('href') || '') : '';
    var id = (href.match(/\/caregivers\/(\d+)/) || [])[1] || '';
    var name = clean(a ? a.textContent : cell.textContent);
    var parts = name.split(',');
    var display = parts.length > 1 ? clean(parts.slice(1).join(',')) + ' ' + clean(parts[0]) : name;
    return { id: id, name: name, display: display };
  }
  async function loadCaregivers() {
    var r = await wsGet(listPath());
    var j = parseJSON(r.text);
    if (r.status !== 200 || !j || !Array.isArray(j.aaData)) {
      throw new Error('WellSky did not return the caregiver list (HTTP ' + r.status + '). Are you still logged in?');
    }
    var list = j.aaData.map(parseCaregiver).filter(function (c) {
      return /^\d+$/.test(c.id) && HIDDEN_KEYS.indexOf(nameKey(c.name)) < 0;
    });
    list.sort(function (x, y) { return x.name.localeCompare(y.name); });
    var by = {};
    list.forEach(function (c) { by[c.id] = c; });
    return { list: list, by: by };
  }

  /* "Last, First" -> { name: "First Last", short: "First L." } */
  function personNames(raw) {
    var parts = clean(raw).split(',');
    var last = clean(parts[0]);
    var first = clean(parts.slice(1).join(','));
    return {
      name: first ? first + ' ' + last : last,
      short: first ? first + (last ? ' ' + last.charAt(0).toUpperCase() + '.' : '') : last
    };
  }
  /* WellSky times look like "2026-12-28 10:15:00-0700" (the agency's local clock). */
  function parseEvt(s) {
    var m = String(s || '').match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})/);
    return m ? { iso: m[1] + '-' + m[2] + '-' + m[3], min: Number(m[4]) * 60 + Number(m[5]) } : null;
  }
  function evtTimes(sAttr, eAttr) {
    var s = parseEvt(sAttr), e = parseEvt(eAttr);
    if (!s || !e) { return { start: null, end: null }; }
    var end = e.min + 1440 * dayDiff(s.iso, e.iso);
    if (!(end > s.min)) { return { start: null, end: null }; }
    return { start: s.min, end: end };
  }
  function byStart(a, b) {
    return (a.start == null ? 1e9 : a.start) - (b.start == null ? 1e9 : b.start);
  }

  function parseWeek(html) {
    var doc = new DOMParser().parseFromString(html, 'text/html');
    var rows = doc.querySelectorAll('tr.sched_row');
    if (!rows.length) { throw new Error('No clients were found on the schedule page. Make sure you are logged in to WellSky.'); }
    var dates = Array.prototype.map.call(rows[0].querySelectorAll('td.day-data'), function (td) { return mdyToIso(td.getAttribute('data-start')); });
    if (dates.length !== 7 || dates.some(function (d) { return !d; })) {
      throw new Error('The schedule page did not show a full Sunday-Saturday week.');
    }
    var out = { dates: dates, existing: {}, byId: {}, opens: [], clients: {} };
    Array.prototype.forEach.call(rows, function (row) {
      var cid = row.getAttribute('data-client-id') || '';
      var a = row.querySelector('.person-name a');
      var nm = personNames(a ? a.textContent : '');
      out.clients[cid] = { id: cid, name: nm.name, short: nm.short };
      Array.prototype.forEach.call(row.querySelectorAll('td.day-data'), function (td, di) {
        if (di > 6) { return; }
        Array.prototype.forEach.call(td.querySelectorAll('._event'), function (ev) {
          var cl = ' ' + ev.className + ' ';
          if (/ CANCELLED/.test(cl)) { return; }        /* cancelled shifts are never shown (even if they read "Open Shift") */
          var eid = ev.getAttribute('data-event-id') || '';
          if (!eid) { return; }
          var t = evtTimes(ev.getAttribute('data-start'), ev.getAttribute('data-end'));
          var cgLink = ev.querySelector('a.name[href*="/caregivers/"]');
          var cg = cgLink ? ((cgLink.getAttribute('href') || '').match(/\/caregivers\/(\d+)/) || [])[1] : '';
          var isOpen = cl.indexOf(' OPEN_SHIFT ') > -1;
          if (isOpen) {
            var oid = 'o' + eid;
            if (out.byId[oid]) { return; }
            var o = { id: oid, kind: 'open', date: dates[di], di: di, start: t.start, end: t.end, clientId: cid, visit: 1, visits: 1 };
            out.byId[oid] = o;
            out.opens.push(o);
          } else if (cg) {
            var sid = 'e' + eid;
            if (out.byId[sid]) { return; }
            var s = { id: sid, kind: 'existing', cg: cg, date: dates[di], di: di, start: t.start, end: t.end, clientId: cid };
            out.byId[sid] = s;
            (out.existing[cg] = out.existing[cg] || []).push(s);
          }
        });
      });
    });
    var groups = {};
    out.opens.forEach(function (o) { var k = o.clientId + '|' + o.date; (groups[k] = groups[k] || []).push(o); });
    Object.keys(groups).forEach(function (k) {
      var g = groups[k].slice().sort(byStart);
      g.forEach(function (o, i) { o.visit = i + 1; o.visits = g.length; });
    });
    return out;
  }
  async function loadWeek() {
    var r = await wsGet(WEEK_PATH);
    if (r.status !== 200 || String(r.text).indexOf('sched_row') < 0) {
      throw new Error('WellSky did not return next week\u2019s schedule (HTTP ' + r.status + '). Are you still logged in?');
    }
    return parseWeek(r.text);
  }

  function regionsFromTags(tags) {
    var out = [];
    (tags || []).forEach(function (t) {
      var r = null;
      if (/utah county/i.test(t)) { r = REGIONS[0]; }
      else if (/salt lake/i.test(t)) { r = REGIONS[1]; }
      else if (/weber|davis|cache|box elder|logan/i.test(t)) { r = REGIONS[2]; }
      if (r && out.indexOf(r) < 0) { out.push(r); }
    });
    return out;
  }
  function infoOf(cid) { return state.info[cid] || { regions: [], city: '', pending: true }; }
  async function fetchInfo(cid) {
    for (var attempt = 0; attempt < 2; attempt++) {
      try {
        var r = await bridge({ type: 'mk-client', client: cid }, 45000);
        var d = r.data || {};
        if (d.status === 200) {
          return { regions: regionsFromTags(d.tags), city: clean(d.city), tags: d.tags || [], failed: false };
        }
      } catch (e) { /* try again */ }
      await sleep(600);
    }
    return { regions: [], city: '', failed: true };
  }
  /* Loads area + city for any clients not loaded yet. Runs in the background. */
  async function ensureInfo(ids, onProgress) {
    var todo = ids.filter(function (id) { return id && !state.info[id] && !state.infoBusy[id]; });
    todo = todo.filter(function (id, i) { return todo.indexOf(id) === i; });
    if (!todo.length) { return; }
    todo.forEach(function (id) { state.infoBusy[id] = true; });
    await pool(todo, POOL_SIZE, async function (id) {
      state.info[id] = await fetchInfo(id);
      delete state.infoBusy[id];
      if (onProgress) { onProgress(); }
    });
  }
  function openClientIds() {
    var seen = {};
    state.opens.forEach(function (o) { seen[o.clientId] = 1; });
    return Object.keys(seen);
  }
  function pickedExistingClientIds() {
    var seen = {};
    state.picked.forEach(function (cg) {
      (state.existingByCg[cg] || []).forEach(function (s) { seen[s.clientId] = 1; });
    });
    return Object.keys(seen);
  }

  async function loadAll() {
    state.dataReady = false;
    state.loadError = '';
    var res = await Promise.all([loadCaregivers(), loadWeek()]);
    state.caregivers = res[0].list;
    state.cgById = res[0].by;
    var wk = res[1];
    state.week = { dates: wk.dates };
    state.existingByCg = wk.existing;
    state.shiftById = wk.byId;
    state.opens = wk.opens;
    state.clients = wk.clients;
    state.picked = state.picked.filter(function (id) { return state.cgById[id]; });
    state.plan = {};
    state.edits = {};
    state.info = {};
    state.infoBusy = {};
    state.infoDone = 0;
    state.infoTotal = openClientIds().length;
  }
  async function loadOpenInfo() {
    var ids = openClientIds();
    state.infoDone = 0;
    state.infoTotal = ids.length;
    await ensureInfo(ids, function () { state.infoDone++; if (state.step === 'select') { refreshSelect(); } });
    state.dataReady = true;
  }

  /* =====================================================================
     Plan, fitting, hours
     ===================================================================== */
  function shiftOf(id) { return state.shiftById[id]; }
  function cgName(id) { var c = state.cgById[id]; return c ? c.display : 'caregiver'; }
  function clientShort(cid) { var c = state.clients[cid]; return c ? c.short : ''; }
  function ensurePlan(cg) {
    if (state.plan[cg]) { return; }
    var days = [[], [], [], [], [], [], []];
    (state.existingByCg[cg] || []).slice().sort(byStart).forEach(function (s) { days[s.di].push(s.id); });
    state.plan[cg] = days;
  }
  function planHas(cg, id) {
    ensurePlan(cg);
    return state.plan[cg].some(function (d) { return d.indexOf(id) > -1; });
  }
  function findInPlan(cg, id) {
    ensurePlan(cg);
    for (var d = 0; d < 7; d++) {
      var i = state.plan[cg][d].indexOf(id);
      if (i > -1) { return { di: d, idx: i }; }
    }
    return null;
  }
  function addCount(id) {
    var n = 0;
    state.picked.forEach(function (cg) { if (planHas(cg, id)) { n++; } });
    return n;
  }
  function addedCount(cg) {
    ensurePlan(cg);
    var n = 0;
    state.plan[cg].forEach(function (d) { d.forEach(function (id) { if (shiftOf(id).kind === 'open') { n++; } }); });
    return n;
  }
  function flash(msg) {
    state.flash = msg;
    if (state.step === 'build') { renderOpenFoot(); }
    setTimeout(function () {
      if (state.flash === msg) { state.flash = ''; if (state.step === 'build') { renderOpenFoot(); } }
    }, 3500);
  }
  function addShift(cg, id, di, idx) {
    ensurePlan(cg);
    if (planHas(cg, id)) { flash('Already on ' + cgName(cg) + '\u2019s schedule.'); return false; }
    var list = state.plan[cg][di];
    if (idx == null || idx > list.length) { idx = list.length; }
    list.splice(idx, 0, id);
    return true;
  }
  function removeShift(cg, id) {
    var f = findInPlan(cg, id);
    if (f) { state.plan[cg][f.di].splice(f.idx, 1); }
  }
  function moveShift(cg, id, di, idx) {
    var f = findInPlan(cg, id);
    if (!f) { return; }
    state.plan[cg][f.di].splice(f.idx, 1);
    if (f.di === di && f.idx < idx) { idx--; }
    state.plan[cg][di].splice(Math.max(0, Math.min(idx, state.plan[cg][di].length)), 0, id);
  }
  function cgHours(cg) {
    ensurePlan(cg);
    var sched = 0, added = 0;
    state.plan[cg].forEach(function (d) {
      d.forEach(function (id) {
        var s = shiftOf(id);
        var h = hoursOf(s.start, s.end);
        if (s.kind === 'existing') { sched += h; } else { added += h; }
      });
    });
    return { sched: sched, added: added, total: sched + added };
  }

  /* ----- automatic time fitting (Build -> Review) ----- */
  function gapFor(regions) {
    return (regions.length === 1 && regions[0] === REGIONS[0]) ? GAP_UTAH_ONLY : GAP_OTHER;
  }
  /* run: consecutive added shifts [{ os, oe, g }] (original start/end, gap).
     lo = end of the previous fixed shift (or null), hi = start of the next fixed shift (or null).
     Returns [{start,end}] or null when it does not fit. */
  function fitRun(run, lo, hi) {
    var n = run.length;
    var lens = run.map(function (r) { return r.oe - r.os; });
    function between(i) { return Math.max(run[i].g, run[i + 1].g); }
    var total = 0, i;
    for (i = 0; i < n; i++) { total += lens[i]; }
    for (i = 0; i < n - 1; i++) { total += between(i); }
    function lay(start) {
      var out = [], cur = start;
      for (var k = 0; k < n; k++) {
        out.push({ start: cur, end: cur + lens[k] });
        if (k < n - 1) { cur = cur + lens[k] + between(k); }
      }
      return out;
    }
    var out2, k2, s, e;
    if (lo != null && hi != null) {
      var early = lo + run[0].g;
      var lateEnd = hi - run[n - 1].g;
      if (total > lateEnd - early) { return null; }
      var dl = Math.abs(run[0].os - lo);
      var dr = Math.abs(hi - run[n - 1].os);
      return lay(dl <= dr ? early : lateEnd - total);
    }
    if (hi != null) {                               /* only a next neighbor: slide earlier only if needed */
      out2 = new Array(n);
      var limit = hi - run[n - 1].g;
      for (k2 = n - 1; k2 >= 0; k2--) {
        e = Math.min(run[k2].oe, limit);
        s = e - lens[k2];
        out2[k2] = { start: s, end: e };
        if (k2 > 0) { limit = s - between(k2 - 1); }
      }
      return out2[0].start < 0 ? null : out2;
    }
    out2 = [];                                      /* only a previous neighbor, or none: slide later only if needed */
    var cur2 = lo != null ? Math.max(run[0].os, lo + run[0].g) : run[0].os;
    for (k2 = 0; k2 < n; k2++) {
      s = k2 === 0 ? cur2 : Math.max(run[k2].os, out2[k2 - 1].end + between(k2 - 1));
      out2.push({ start: s, end: s + lens[k2] });
    }
    return out2[n - 1].end > 1440 ? null : out2;
  }
  /* items: in plan order, [{ id, anchor: {start,end}|null, os, oe, g }]. Anchored items never move. */
  function fitDay(items) {
    var res = {};
    var seq = [];
    items.forEach(function (it) {
      if (it.anchor) { res[it.id] = it.anchor; seq.push({ fixed: it }); }
      else if (it.os == null || it.oe == null || !(it.oe > it.os)) { res[it.id] = null; }
      else { seq.push({ auto: it }); }
    });
    var i = 0, lo = null;
    while (i < seq.length) {
      if (seq[i].fixed) { lo = seq[i].fixed.anchor.end; i++; continue; }
      var run = [];
      while (i < seq.length && seq[i].auto) { run.push(seq[i].auto); i++; }
      var hi = i < seq.length ? seq[i].fixed.anchor.start : null;
      var out = fitRun(run, lo, hi);
      run.forEach(function (it, k) { res[it.id] = out ? out[k] : null; });
    }
    return res;
  }
  function getEdit(cg, id) { return state.edits[cg] && state.edits[cg][id] ? state.edits[cg][id] : null; }
  function setEdit(cg, id) {
    state.edits[cg] = state.edits[cg] || {};
    state.edits[cg][id] = state.edits[cg][id] || { time: null, hp: false };
    return state.edits[cg][id];
  }
  function tidyEdit(cg, id) {
    var e = getEdit(cg, id);
    if (e && !e.time && !e.hp) { delete state.edits[cg][id]; }
  }
  /* The caregiver's whole week with times: 7 arrays of rows sorted by start time. */
  function derive(cg) {
    ensurePlan(cg);
    var days = [];
    for (var di = 0; di < 7; di++) {
      var ids = state.plan[cg][di];
      var fitItems = ids.map(function (id) {
        var s = shiftOf(id);
        var ed = getEdit(cg, id);
        var anchor = null;
        if (ed && ed.time) { anchor = ed.time; }
        else if (s.kind === 'existing' && s.start != null) { anchor = { start: s.start, end: s.end }; }
        return { id: id, anchor: anchor, os: s.start, oe: s.end, g: gapFor(infoOf(s.clientId).regions) };
      });
      var times = fitDay(fitItems);
      var rows = ids.map(function (id, pos) {
        var s = shiftOf(id);
        var ed = getEdit(cg, id);
        return {
          id: id, shift: s, pos: pos, time: times[id] || null,
          edited: !!(ed && ed.time), hp: !!(ed && ed.hp && s.kind === 'open')
        };
      });
      var timed = rows.filter(function (r) { return r.time; }).sort(function (a, b) { return (a.time.start - b.time.start) || (a.pos - b.pos); });
      rows.filter(function (r) { return !r.time; }).forEach(function (r) { timed.splice(Math.min(r.pos, timed.length), 0, r); });
      days.push(timed);
    }
    return days;
  }
  function missingTimes(cg) {
    var n = 0;
    derive(cg).forEach(function (d) { d.forEach(function (r) { if (r.shift.kind === 'open' && !r.time) { n++; } }); });
    return n;
  }

  /* =====================================================================
     Header, steps, navigation
     ===================================================================== */
  function updateHeader() {
    var idx = STEPS.indexOf(state.step);
    var ol = $('steps');
    clear(ol);
    STEPS.forEach(function (s, i) {
      ol.appendChild(el('li', {
        class: 'mk-step ' + (i === idx ? 'current' : (i < idx ? 'done' : 'todo')),
        'aria-current': i === idx ? 'step' : null
      }, [el('span', { class: 'mk-step-n', text: String(i + 1) }), ' ' + STEP_LABELS[s]]));
    });
    $('backBtn').disabled = idx === 0;
    var next = $('nextBtn');
    if (state.step === 'send') {
      next.textContent = 'START OVER';
      next.disabled = false;
    } else {
      next.textContent = 'Next';
      next.disabled = state.step === 'select' ? !(state.picked.length && state.dataReady) : false;
    }
  }
  function saveScroll() {
    if (state.step === 'build' && ui.openBody && ui.cgBody) {
      state.scroll.build = {
        open: [ui.openBody.scrollTop, ui.openBody.scrollLeft],
        cg: [ui.cgBody.scrollTop, ui.cgBody.scrollLeft]
      };
    }
  }
  function go(step) {
    saveScroll();
    clearDrop();
    state.step = step;
    state.editing = null;
    var root = $('stepRoot');
    clear(root);
    ui = {};
    $('main').classList.toggle('mk-fit', step === 'build');
    $('main').scrollTop = 0;
    if (step === 'select') { viewSelect(root); }
    else if (step === 'build') { viewBuild(root); }
    else if (step === 'review') { viewReview(root); }
    else { viewSend(root); }
    updateHeader();
  }
  function next() {
    var i = STEPS.indexOf(state.step);
    if (state.step === 'send') { startOver(); return; }
    if (state.step === 'select' && !(state.picked.length && state.dataReady)) { return; }
    go(STEPS[i + 1]);
  }
  function back() {
    var i = STEPS.indexOf(state.step);
    if (i > 0) { go(STEPS[i - 1]); }
  }
  function startOver() {
    if (!confirm('Start over? This clears the caregivers you picked and every mock schedule.')) { return; }
    state.picked = [];
    state.plan = {};
    state.edits = {};
    state.area = REGIONS[0];
    state.multi = false;
    state.activeCg = null;
    state.editing = null;
    state.scroll = {};
    go('select');
  }
  /* Re-draws the current step in place (used when background loading finishes). */
  function refreshView() {
    if (dragging) { refreshPending = true; return; }     /* never rebuild the page in the middle of a drag */
    if (state.step === 'build') { renderOpen(); renderCg(); }
    else if (state.step === 'review') { if (!state.editing) { renderReview(); } }
    else if (state.step === 'send') { renderSend(); }
    else { refreshSelect(); }
  }
  function loadClientsForPicked() {
    ensureInfo(pickedExistingClientIds(), debounce(refreshView, 250));
  }
  function debounce(fn, ms) {
    var t = null;
    return function () { clearTimeout(t); t = setTimeout(fn, ms); };
  }

  /* =====================================================================
     Step 1 - Select
     ===================================================================== */
  function viewSelect(root) {
    var chips = el('div', { class: 'mk-chips', id: 'selChips' });
    var input = el('input', {
      type: 'text', class: 'mk-input', id: 'selInput', placeholder: 'Search for a caregiver\u2026',
      autocomplete: 'off', 'aria-label': 'Search for a caregiver'
    });
    var list = el('ul', { class: 'mk-combo-list hidden', id: 'selList', role: 'listbox' });
    var box = el('div', { class: 'mk-combo' }, [el('div', { class: 'mk-combo-box' }, [chips, input]), list]);
    var caption = el('p', { class: 'mk-caption', id: 'selCaption' });
    var status = el('p', { class: 'hint status-line', id: 'selStatus', 'aria-live': 'polite' });
    var reload = el('button', { type: 'button', class: 'link-btn mk-reload', id: 'selReload', text: 'Reload caregivers' });
    root.appendChild(el('section', { class: 'card mk-select' }, [
      el('p', { class: 'mk-label', text: 'Caregivers' }),
      box, caption, status,
      el('div', { class: 'mk-reload-row' }, [reload])
    ]));
    input.addEventListener('input', renderSelList);
    input.addEventListener('focus', renderSelList);
    input.addEventListener('blur', function () { setTimeout(function () { list.classList.add('hidden'); }, 150); });
    input.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') {
        e.preventDefault();
        var first = list.querySelector('li[data-id]');
        if (first) { pickCg(first.getAttribute('data-id')); }
      } else if (e.key === 'Backspace' && !input.value && state.picked.length) {
        unpickCg(state.picked[state.picked.length - 1]);
      } else if (e.key === 'Escape') {
        list.classList.add('hidden');
      }
    });
    reload.addEventListener('click', reloadAll);
    renderSelChips();
    refreshSelect();
  }
  function renderSelChips() {
    var chips = $('selChips');
    if (!chips) { return; }
    clear(chips);
    state.picked.forEach(function (id) {
      chips.appendChild(el('span', { class: 'mk-chip' }, [
        cgName(id),
        el('button', { type: 'button', class: 'mk-chip-x', 'aria-label': 'Remove ' + cgName(id), text: '\u2715', onclick: function () { unpickCg(id); } })
      ]));
    });
  }
  function renderSelList() {
    var list = $('selList');
    var input = $('selInput');
    if (!list || !input) { return; }
    var q = input.value.trim().toLowerCase();
    var matches = state.caregivers.filter(function (c) {
      return state.picked.indexOf(c.id) < 0 && (!q || c.display.toLowerCase().indexOf(q) > -1 || c.name.toLowerCase().indexOf(q) > -1);
    });
    clear(list);
    matches.slice(0, 60).forEach(function (c) {
      list.appendChild(el('li', {
        'data-id': c.id, role: 'option', class: 'mk-opt', text: c.display,
        onmousedown: function (e) { e.preventDefault(); pickCg(c.id); }
      }));
    });
    if (!matches.length) { list.appendChild(el('li', { class: 'mk-opt mk-opt-empty', text: state.caregivers.length ? 'No caregivers match.' : 'No caregivers loaded yet.' })); }
    else if (matches.length > 60) { list.appendChild(el('li', { class: 'mk-opt mk-opt-empty', text: 'Keep typing to narrow the list (' + matches.length + ' match).' })); }
    list.classList.remove('hidden');
  }
  function pickCg(id) {
    if (state.picked.indexOf(id) < 0) { state.picked.push(id); }
    var input = $('selInput');
    if (input) { input.value = ''; input.focus(); }
    renderSelChips();
    renderSelList();
    updateHeader();
  }
  function unpickCg(id) {
    state.picked = state.picked.filter(function (x) { return x !== id; });
    if (state.activeCg === id) { state.activeCg = state.picked[0] || null; }
    renderSelChips();
    if (!$('selList').classList.contains('hidden')) { renderSelList(); }
    updateHeader();
  }
  function refreshSelect() {
    var cap = $('selCaption');
    var st = $('selStatus');
    if (!cap || !st) { return; }
    cap.textContent = '';
    cap.appendChild(document.createTextNode(plural(state.caregivers.length, 'caregiver') + ' for the week of '));
    cap.appendChild(el('strong', { text: weekLabel(true) }));
    if (state.loadError) { st.textContent = 'Could not load: ' + state.loadError; }
    else if (!state.dataReady) {
      st.textContent = 'Loading open shifts\u2026' + (state.infoTotal ? ' (' + state.infoDone + ' of ' + state.infoTotal + ' clients)' : '');
    } else { st.textContent = 'Open shifts are ready.'; }
    updateHeader();
  }
  async function reloadAll() {
    var st = $('selStatus');
    if (st) { st.textContent = 'Reloading\u2026'; }
    state.dataReady = false;
    updateHeader();
    try {
      await loadAll();
      renderSelChips();
      refreshSelect();
      await loadOpenInfo();
    } catch (e) {
      state.loadError = e.message;
    }
    refreshSelect();
  }

  /* =====================================================================
     Step 2 - Build
     ===================================================================== */
  function viewBuild(root) {
    state.picked.forEach(ensurePlan);
    if (state.picked.indexOf(state.activeCg) < 0) { state.activeCg = state.picked[0]; }
    ui.openHead = el('div', { class: 'mk-panel-head' });
    ui.openBody = el('div', { class: 'mk-panel-body' });
    ui.openFoot = el('div', { class: 'mk-panel-foot' });
    ui.cgHead = el('div', { class: 'mk-panel-head mk-cg-head' });
    ui.cgBody = el('div', { class: 'mk-panel-body' });
    root.appendChild(el('section', { class: 'mk-panel mk-open', 'aria-label': 'Open shifts' }, [ui.openHead, ui.openBody, ui.openFoot]));
    root.appendChild(el('section', { class: 'mk-panel mk-cgpanel', 'aria-label': 'Caregiver week' }, [ui.cgHead, ui.cgBody]));
    renderOpen();
    renderCg();
    var sc = state.scroll.build;
    if (sc) {
      ui.openBody.scrollTop = sc.open[0]; ui.openBody.scrollLeft = sc.open[1];
      ui.cgBody.scrollTop = sc.cg[0]; ui.cgBody.scrollLeft = sc.cg[1];
    }
    loadClientsForPicked();
  }
  function visibleOpens() {
    return state.opens.filter(function (o) {
      return infoOf(o.clientId).regions.indexOf(state.area) > -1 && (state.multi || addCount(o.id) === 0);
    });
  }
  function missingAreaClients() {
    if (!state.dataReady) { return []; }
    var seen = {};
    var out = [];
    state.opens.forEach(function (o) {
      if (seen[o.clientId]) { return; }
      seen[o.clientId] = 1;
      var info = infoOf(o.clientId);
      if (!info.regions.length) { out.push(clientShort(o.clientId) + (info.failed ? ' (page did not load)' : '')); }
    });
    return out.sort();
  }
  function dayHead(di) {
    return el('div', { class: 'mk-dayhead' }, [
      el('strong', { text: DOW[di].toUpperCase() }), ' ' + monthDay(state.week.dates[di])
    ]);
  }
  function visitBadge(s, withTimes) {
    if (s.visits < 2) { return null; }
    var t = withTimes && s.start != null && s.end != null ? ' \u00B7 ' + fmtShort(s.start) + '\u2013' + fmtShort(s.end) : '';
    return el('span', { class: 'mk-visit', text: 'Visit ' + s.visit + ' of ' + s.visits + t });
  }
  function renderOpen() {
    if (!ui.openBody) { return; }
    var sT = ui.openBody.scrollTop, sL = ui.openBody.scrollLeft;
    /* header */
    clear(ui.openHead);
    ui.openHead.appendChild(el('h2', { class: 'mk-panel-title', text: 'Open shifts' }));
    var right = el('div', { class: 'mk-head-right' });
    var missing = missingAreaClients();
    if (missing.length) {
      right.appendChild(el('details', { class: 'mk-warn' }, [
        el('summary', { text: '\u26A0 ' + plural(missing.length, 'client') + ' missing an area tag' }),
        el('div', { class: 'mk-warn-body' }, [
          el('p', { text: missing.join(', ') }),
          el('p', { class: 'hint', text: 'Their open shifts are hidden from the lists.' })
        ])
      ]));
    }
    /* Area: the same chip style as the other tools, but only one can be on at a time. */
    var areas = el('div', { class: 'chips mk-area-chips', role: 'group', 'aria-label': 'Area' });
    REGIONS.forEach(function (r) {
      areas.appendChild(el('button', {
        type: 'button', class: 'chip' + (state.area === r ? ' active' : ''),
        'aria-pressed': state.area === r ? 'true' : 'false', text: r,
        onclick: function () { state.area = r; renderOpen(); }
      }));
    });
    right.appendChild(areas);
    ui.openHead.appendChild(right);
    /* body */
    var vis = visibleOpens();
    var byDay = [[], [], [], [], [], [], []];
    vis.forEach(function (o) { byDay[o.di].push(o); });
    var grid = el('div', { class: 'mk-grid' });
    byDay.forEach(function (list, di) {
      list.sort(function (a, b) { return byStart(a, b) || clientShort(a.clientId).localeCompare(clientShort(b.clientId)); });
      var col = el('div', { class: 'mk-daycol' }, [dayHead(di)]);
      var wrap = el('div', { class: 'mk-daylist' });
      if (!list.length) { wrap.appendChild(el('div', { class: 'mk-none', text: '\u2014' })); }
      list.forEach(function (o) { wrap.appendChild(openTile(o)); });
      col.appendChild(wrap);
      grid.appendChild(col);
    });
    clear(ui.openBody);
    ui.openBody.appendChild(grid);
    ui.openBody.scrollTop = sT; ui.openBody.scrollLeft = sL;
    ui.shownCount = vis.length;
    renderOpenFoot();
  }
  function openTile(o) {
    var cnt = addCount(o.id);
    var info = infoOf(o.clientId);
    var tile = el('div', {
      class: 'mk-tile mk-otile' + (cnt ? ' used' : ''), draggable: 'true', tabindex: '0', role: 'button',
      title: 'Click to add to ' + cgName(state.activeCg) + ', or drag onto a day below'
    }, [
      el('div', { class: 'mk-client', text: clientShort(o.clientId) }),
      el('div', { class: 'mk-city', text: info.city }),
      visitBadge(o, true),
      cnt ? el('span', { class: 'mk-count', text: String(cnt), title: 'On ' + plural(cnt, 'mock schedule') }) : null
    ]);
    function add() {
      if (!state.activeCg) { return; }
      if (addShift(state.activeCg, o.id, o.di, null)) { renderOpen(); renderCg(); }
    }
    tile.addEventListener('click', add);
    tile.addEventListener('keydown', function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); add(); } });
    tile.addEventListener('dragstart', function (e) {
      dragging = { kind: 'open', id: o.id };
      e.dataTransfer.effectAllowed = 'copyMove';
      try { e.dataTransfer.setData('text/plain', o.id); } catch (x) { /* ignore */ }
      tile.classList.add('dragging');
    });
    tile.addEventListener('dragend', function () { dragging = null; tile.classList.remove('dragging'); clearDrop(); });
    return tile;
  }
  function renderOpenFoot() {
    if (!ui.openFoot) { return; }
    clear(ui.openFoot);
    var cb = el('input', {
      type: 'checkbox', id: 'multiCb', checked: state.multi,
      onchange: function (e) { state.multi = e.target.checked; renderOpen(); }
    });
    ui.openFoot.appendChild(el('label', { class: 'mk-toggle', for: 'multiCb' }, [cb, ' Add Shifts to Multiple Schedules']));
    ui.openFoot.appendChild(el('span', { class: 'mk-key' }, [
      el('i', { class: 'mk-sw open' }), ' Open  ',
      el('i', { class: 'mk-sw used' }), ' Already on a mock schedule (number = how many)'
    ]));
    if (state.flash) { ui.openFoot.appendChild(el('span', { class: 'mk-flash', role: 'alert', text: state.flash })); }
    ui.openFoot.appendChild(el('span', { class: 'mk-foot-right', text: (ui.shownCount || 0) + ' shown \u00B7 click a shift to add it, or drag it onto a day below' }));
  }
  function hoursBadge(cg) {
    var h = cgHours(cg);
    var over = h.total >= HOURS_LIMIT;
    return el('span', {
      class: 'mk-hours' + (over ? ' over' : ''),
      title: 'Scheduled ' + fmtHrs(h.sched) + ' + Added ' + fmtHrs(h.added),
      text: (over ? '\u26A0 ' : '') + fmtHrs(h.total) + ' hrs'
    });
  }
  function cgSwitcher(extraPill) {
    var many = state.picked.length > 1;
    function step(dir) {
      var i = state.picked.indexOf(state.activeCg);
      state.activeCg = state.picked[(i + dir + state.picked.length) % state.picked.length];
      refreshView();
    }
    return el('div', { class: 'mk-switch' }, [
      el('button', { type: 'button', class: 'mk-arrow', 'aria-label': 'Previous caregiver', disabled: !many, text: '\u2039', onclick: function () { step(-1); } }),
      el('h2', { class: 'mk-cgname', text: cgName(state.activeCg) }),
      el('button', { type: 'button', class: 'mk-arrow', 'aria-label': 'Next caregiver', disabled: !many, text: '\u203A', onclick: function () { step(1); } }),
      extraPill
    ]);
  }
  function pillsRow(badgeFn) {
    var row = el('div', { class: 'mk-pills' });
    state.picked.forEach(function (id) {
      var b = badgeFn(id);
      row.appendChild(el('button', {
        type: 'button', class: 'mk-pill' + (id === state.activeCg ? ' on' : ''),
        'aria-pressed': id === state.activeCg ? 'true' : 'false',
        onclick: function () { state.activeCg = id; refreshView(); }
      }, [cgName(id), b]));
    });
    return row;
  }
  function renderCg() {
    if (!ui.cgBody || !state.activeCg) { return; }
    var cg = state.activeCg;
    var sT = ui.cgBody.scrollTop, sL = ui.cgBody.scrollLeft;
    clearDrop();
    clear(ui.cgHead);
    ui.cgHead.appendChild(cgSwitcher(hoursBadge(cg)));
    ui.cgHead.appendChild(pillsRow(function (id) {
      var n = addedCount(id);
      return n ? el('span', { class: 'mk-plus', text: '+' + n }) : null;
    }));
    var grid = el('div', { class: 'mk-grid' });
    for (var di = 0; di < 7; di++) { grid.appendChild(cgDay(cg, di)); }
    clear(ui.cgBody);
    ui.cgBody.appendChild(grid);
    ui.cgBody.scrollTop = sT; ui.cgBody.scrollLeft = sL;
  }

  /* ----- drag preview: a line + a ghost of the shift opens a gap where it will land ----- */
  function dropTiles(list) {
    return Array.prototype.filter.call(list.children, function (c) { return c.classList.contains('mk-tile'); });
  }
  /* Which position (0 = top) the pointer is over. Uses layout positions, so the gap animation never changes the answer. */
  function dropIndex(list, clientY) {
    var y = clientY - (list.getBoundingClientRect().top + list.clientTop);
    var idx = 0;
    dropTiles(list).forEach(function (t) { if (y > t.offsetTop + t.offsetHeight / 2) { idx++; } });
    return idx;
  }
  function makeGhost(d) {
    var s = shiftOf(d.id);
    var info = infoOf(s.clientId);
    return el('div', { class: 'mk-ghost', 'aria-hidden': 'true' }, [
      el('div', { class: 'mk-client', text: clientShort(s.clientId) }),
      info.city ? el('div', { class: 'mk-city', text: info.city }) : null,
      visitBadge(s, false)
    ]);
  }
  function showDrop(list, idx, d) {
    if (dropState && dropState.list !== list) { clearDrop(); }
    if (dropState && dropState.idx === idx) { return; }
    var tiles = dropTiles(list);
    var ghost = dropState ? dropState.ghost : makeGhost(d);
    if (!dropState) {
      list.appendChild(ghost);
      list.classList.add('over');
    }
    var gap = 6;
    var h = ghost.offsetHeight;
    var top = 6;
    if (idx < tiles.length) { top = tiles[idx].offsetTop; }
    else if (tiles.length) { top = tiles[tiles.length - 1].offsetTop + tiles[tiles.length - 1].offsetHeight + gap; }
    ghost.style.top = top + 'px';
    tiles.forEach(function (t, i) { t.style.transform = i >= idx ? 'translateY(' + (h + gap) + 'px)' : ''; });
    list.style.paddingBottom = (6 + h + gap) + 'px';
    dropState = { list: list, idx: idx, ghost: ghost };
  }
  function clearDrop() {
    if (!dropState) { return; }
    var list = dropState.list;
    Array.prototype.forEach.call(list.querySelectorAll('.mk-tile'), function (t) { t.style.transform = ''; });
    if (dropState.ghost.parentNode) { dropState.ghost.parentNode.removeChild(dropState.ghost); }
    list.style.paddingBottom = '';
    list.classList.remove('over');
    dropState = null;
  }

  function cgDay(cg, di) {
    var list = el('div', { class: 'mk-daylist mk-drop', 'data-di': String(di) });
    state.plan[cg][di].forEach(function (id) {
      var s = shiftOf(id);
      var info = infoOf(s.clientId);
      var line = clientShort(s.clientId) + (info.city ? ' \u00B7 ' + info.city : '');
      if (s.kind === 'existing') {
        list.appendChild(el('div', { class: 'mk-tile mk-sched' }, [
          el('div', { class: 'mk-time', text: s.start != null ? fmt12(s.start) + ' \u2013 ' + fmt12(s.end) : 'Time TBD' }),
          el('div', { class: 'mk-sub', text: line })
        ]));
      } else {
        var tile = el('div', { class: 'mk-tile mk-added', draggable: 'true' }, [
          el('div', { class: 'mk-client', text: clientShort(s.clientId) }),
          el('div', { class: 'mk-city', text: info.city }),
          visitBadge(s, false),
          s.di !== di ? el('div', { class: 'mk-moved', text: 'moved from ' + DOW[s.di] }) : null,
          el('button', {
            type: 'button', class: 'mk-x', 'aria-label': 'Remove ' + clientShort(s.clientId), text: '\u00D7',
            onclick: function (e) { e.stopPropagation(); removeShift(cg, id); renderOpen(); renderCg(); }
          })
        ]);
        tile.addEventListener('dragstart', function (e) {
          dragging = { kind: 'move', id: id };
          e.dataTransfer.effectAllowed = 'copyMove';
          try { e.dataTransfer.setData('text/plain', id); } catch (x) { /* ignore */ }
          tile.classList.add('dragging');
        });
        tile.addEventListener('dragend', function () { dragging = null; tile.classList.remove('dragging'); clearDrop(); });
        list.appendChild(tile);
      }
    });
    list.addEventListener('dragenter', function (e) { if (dragging) { e.preventDefault(); } });
    list.addEventListener('dragover', function (e) {
      if (!dragging) { return; }
      e.preventDefault();
      e.dataTransfer.dropEffect = dragging.kind === 'move' ? 'move' : 'copy';
      showDrop(list, dropIndex(list, e.clientY), dragging);
    });
    list.addEventListener('drop', function (e) {
      e.preventDefault();
      if (!dragging) { return; }
      var idx = dropIndex(list, e.clientY);
      var d = dragging;
      dragging = null;
      clearDrop();
      if (d.kind === 'move') { moveShift(cg, d.id, di, idx); renderCg(); }
      else if (addShift(cg, d.id, di, idx)) { renderOpen(); renderCg(); }
    });
    return el('div', { class: 'mk-daycol' }, [dayHead(di), list]);
  }

  /* =====================================================================
     Step 3 - Review
     ===================================================================== */
  function viewReview(root) {
    state.picked.forEach(ensurePlan);
    if (state.picked.indexOf(state.activeCg) < 0) { state.activeCg = state.picked[0]; }
    ui.rvHead = el('div', { class: 'mk-panel-head mk-cg-head' });
    ui.rvBody = el('div', { class: 'mk-review-body' });
    var foot = el('div', { class: 'mk-panel-foot mk-legend' }, [
      el('span', {}, [el('i', { class: 'mk-sw sched' }), ' Scheduled']),
      el('span', {}, [el('i', { class: 'mk-sw added' }), ' Added']),
      el('span', {}, [el('i', { class: 'mk-sw hp' }), ' High Priority']),
      el('span', {}, [el('i', { class: 'mk-dot' }), ' No time yet']),
      el('span', { class: 'mk-foot-right', text: 'Click any time to change it.' })
    ]);
    root.appendChild(el('section', { class: 'mk-panel mk-review' }, [ui.rvHead, ui.rvBody, foot]));
    renderReview();
    loadClientsForPicked();
  }
  function renderReview() {
    if (!ui.rvBody || !state.activeCg) { return; }
    var cg = state.activeCg;
    clear(ui.rvHead);
    ui.rvHead.appendChild(cgSwitcher(null));
    ui.rvHead.appendChild(pillsRow(function (id) {
      var n = missingTimes(id);
      return n ? el('span', { class: 'mk-miss', title: plural(n, 'added shift') + ' without a time', text: '\u25CF ' + n }) : null;
    }));
    var days = derive(cg);
    var grid = el('div', { class: 'mk-grid' });
    days.forEach(function (rows, di) {
      var list = el('div', { class: 'mk-daylist' });
      if (!rows.length) { list.appendChild(el('div', { class: 'mk-none', text: '\u2014' })); }
      rows.forEach(function (r) { list.appendChild(reviewTile(cg, r)); });
      grid.appendChild(el('div', { class: 'mk-daycol' }, [dayHead(di), list]));
    });
    clear(ui.rvBody);
    ui.rvBody.appendChild(grid);
  }
  function timeSelect(value, onchange, label) {
    var vals = [];
    for (var t = EDIT_FIRST; t <= EDIT_LAST; t += 15) { vals.push(t); }
    if (vals.indexOf(value) < 0) { vals.push(value); vals.sort(function (a, b) { return a - b; }); }
    var sel = el('select', { class: 'mk-select-time', 'aria-label': label });
    vals.forEach(function (v) { sel.appendChild(el('option', { value: String(v), selected: v === value, text: fmt12(v) })); });
    sel.addEventListener('change', function () { onchange(Number(sel.value)); });
    return sel;
  }
  function openEditor(cg, row) {
    var s = row.shift;
    var start = row.time ? row.time.start : (s.start != null ? s.start : 9 * 60);
    var end = row.time ? row.time.end : (s.end != null ? s.end : start + 60);
    state.editing = { cg: cg, id: row.id, start: start, end: end };
    renderReview();
  }
  function editorBox(cg, row) {
    var ed = state.editing;
    var dur = el('p', { class: 'mk-dur' });
    var err = el('p', { class: 'mk-err' });
    var save = el('button', { type: 'button', class: 'btn btn-primary btn-sm', text: 'Save' });
    var selS, selE;
    function sync() {
      selS.value = String(ed.start);
      selE.value = String(ed.end);
      var ok = ed.end > ed.start;
      dur.textContent = ok ? durText(ed.end - ed.start) + ' long' : '';
      err.textContent = ok ? '' : 'End must be after start';
      save.disabled = !ok;
    }
    selS = timeSelect(ed.start, function (v) {
      var len = ed.end > ed.start ? ed.end - ed.start : 60;
      ed.start = v;
      ed.end = Math.min(v + len, EDIT_LAST);
      if (!Array.prototype.some.call(selE.options, function (o) { return Number(o.value) === ed.end; })) {
        selE.appendChild(el('option', { value: String(ed.end), text: fmt12(ed.end) }));
      }
      sync();
    }, 'Start time');
    selE = timeSelect(ed.end, function (v) { ed.end = v; sync(); }, 'End time');
    save.addEventListener('click', function () { saveEdit(); });
    sync();
    return el('div', { class: 'mk-editor' }, [
      el('label', { class: 'mk-ed-field' }, ['Start', selS]),
      el('label', { class: 'mk-ed-field' }, ['End', selE]),
      dur, err,
      el('div', { class: 'mk-ed-actions' }, [
        save,
        el('button', { type: 'button', class: 'btn btn-ghost btn-sm', text: 'Cancel', onclick: function () { state.editing = null; renderReview(); } })
      ])
    ]);
  }
  function saveEdit() {
    var ed = state.editing;
    if (!ed || !(ed.end > ed.start)) { return; }
    var rec = setEdit(ed.cg, ed.id);
    rec.time = null;                                     /* what would the automatic time be without this edit? */
    var auto = null;
    derive(ed.cg).forEach(function (d) { d.forEach(function (r) { if (r.id === ed.id) { auto = r.time; } }); });
    var same = auto && auto.start === ed.start && auto.end === ed.end;
    rec.time = same ? null : { start: ed.start, end: ed.end };
    tidyEdit(ed.cg, ed.id);
    state.editing = null;
    renderReview();
  }
  function reviewTile(cg, r) {
    var s = r.shift;
    var info = infoOf(s.clientId);
    var isAdded = s.kind === 'open';
    var cls = 'mk-rtile ' + (isAdded ? (r.hp ? 'hp' : 'added') : 'sched');
    var editing = state.editing && state.editing.cg === cg && state.editing.id === r.id;
    var kids = [];
    if (r.edited && !isAdded && s.start != null) {
      kids.push(el('div', { class: 'mk-orig', text: fmt12(s.start) + ' \u2013 ' + fmt12(s.end) }));
    }
    if (editing) {
      kids.push(editorBox(cg, r));
    } else {
      kids.push(el('button', {
        type: 'button', class: 'mk-timebtn' + (r.time ? '' : ' tbd'), title: 'Change the time',
        onclick: function () { openEditor(cg, r); }
      }, [r.time ? null : el('i', { class: 'mk-dot' }), r.time ? rangeText(r.time) : 'Time TBD']));
    }
    kids.push(el('div', { class: 'mk-client', text: clientShort(s.clientId) }));
    if (info.city) { kids.push(el('div', { class: 'mk-city', text: info.city })); }
    if (isAdded && s.visits > 1) { kids.push(el('div', { class: 'mk-visit', text: 'Visit ' + s.visit + ' of ' + s.visits })); }
    if (isAdded) {
      kids.push(el('label', { class: 'mk-hp' }, [
        el('input', {
          type: 'checkbox', checked: r.hp,
          onchange: function (e) {
            var rec = setEdit(cg, r.id);
            rec.hp = e.target.checked;
            tidyEdit(cg, r.id);
            renderReview();
          }
        }),
        ' High Priority'
      ]));
    }
    return el('div', { class: cls }, kids);
  }

  /* =====================================================================
     Step 4 - Send (preview + PDF)
     ===================================================================== */
  /* One model feeds both the on-screen preview and the PDF. */
  function scheduleModel(cg) {
    var days = derive(cg);
    var orig = 0, add = 0;
    var model = { name: cgName(cg), week: weekLabel(false), days: [], missing: 0 };
    days.forEach(function (rows, di) {
      var items = rows.map(function (r) {
        var s = r.shift;
        var isAdded = s.kind === 'open';
        var h = hoursOf(r.time ? r.time.start : null, r.time ? r.time.end : null);
        if (isAdded) { add += h; } else { orig += hoursOf(s.start, s.end); }
        if (isAdded && !r.time) { model.missing++; }
        return {
          time: rangeText(r.time),
          orig: (!isAdded && r.edited && s.start != null) ? fmt12(s.start) + ' \u2013 ' + fmt12(s.end) : '',
          client: clientShort(s.clientId),
          city: infoOf(s.clientId).city,
          visit: isAdded && s.visits > 1 ? 'Visit ' + s.visit + ' of ' + s.visits : '',
          cls: isAdded ? (r.hp ? 'hp' : 'added') : 'sched'
        };
      });
      model.days.push({ label: DOW[di] + ' ' + monthDay(state.week.dates[di]), items: items });
    });
    model.orig = orig;
    model.add = add;
    model.total = orig + add;
    model.totalText = 'Total: ' + fmtHrs(orig + add) + ' hrs (Original ' + fmtHrs(orig) + ' + Additional ' + fmtHrs(add) + ')';
    return model;
  }
  function viewSend(root) {
    state.picked.forEach(ensurePlan);
    ui.sendRoot = el('div', { class: 'mk-send' });
    root.appendChild(ui.sendRoot);
    renderSend();
    loadClientsForPicked();
  }
  function renderSend() {
    if (!ui.sendRoot) { return; }
    clear(ui.sendRoot);
    var models = state.picked.map(scheduleModel);
    var tbd = models.reduce(function (n, m) { return n + m.missing; }, 0);
    if (tbd) {
      ui.sendRoot.appendChild(el('p', { class: 'notice', text: plural(tbd, 'added shift') + ' still ' + (tbd === 1 ? 'has' : 'have') + ' no time and will print as \u201CTime TBD\u201D. Go Back to Review to set ' + (tbd === 1 ? 'it' : 'them') + '.' }));
    }
    if (models.length > 1) {
      ui.sendRoot.appendChild(el('div', { class: 'mk-send-top' }, [
        el('button', { type: 'button', class: 'btn btn-primary', text: 'Save all (.pdf)', onclick: function () { savePdf(models, 'Schedules.pdf'); } })
      ]));
    }
    models.forEach(function (m) {
      ui.sendRoot.appendChild(el('section', { class: 'card mk-sendcard' }, [
        el('div', { class: 'mk-send-top' }, [
          el('button', { type: 'button', class: 'btn btn-primary', text: 'Save as PDF', onclick: function () { savePdf([m], m.name + ' schedule.pdf'); } })
        ]),
        previewEl(m)
      ]));
    });
  }
  function previewEl(m) {
    var grid = el('div', { class: 'mk-pv-grid' });
    m.days.forEach(function (d) {
      var col = el('div', { class: 'mk-pv-col' }, [el('div', { class: 'mk-pv-head', text: d.label })]);
      d.items.forEach(function (it) {
        col.appendChild(el('div', { class: 'mk-pv-tile ' + it.cls }, [
          it.orig ? el('div', { class: 'mk-pv-orig', text: it.orig }) : null,
          el('div', { class: 'mk-pv-time', text: it.time }),
          el('div', { text: it.client }),
          it.city ? el('div', { class: 'mk-pv-city', text: it.city }) : null,
          it.visit ? el('div', { class: 'mk-pv-city', text: it.visit }) : null
        ]));
      });
      grid.appendChild(col);
    });
    return el('div', { class: 'mk-pv' }, [
      el('div', { class: 'mk-pv-top' }, [
        el('div', {}, [el('div', { class: 'mk-pv-name', text: m.name }), el('div', { class: 'mk-pv-week', text: 'Week of ' + m.week })]),
        el('div', { class: 'mk-pv-brand' }, [el('div', { text: 'STONEBRIDGE HOME CARE' }), el('div', { class: 'mk-pv-total', text: m.totalText })])
      ]),
      grid,
      el('div', { class: 'mk-pv-legend' }, [
        el('span', {}, [el('i', { class: 'mk-sw sched' }), ' Scheduled shifts']),
        el('span', {}, [el('i', { class: 'mk-sw added' }), ' Added shifts']),
        el('span', {}, [el('i', { class: 'mk-sw hp' }), ' High Priority']),
        el('em', { text: 'Hours count a 1-hour minimum for each shift.' })
      ])
    ]);
  }

  /* ----- PDF writer (no libraries): single page, landscape US Letter, per caregiver ----- */
  var PDF_W = 792, PDF_H = 612, PDF_M = 30;
  var W_REG = [278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278,
    556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556, 1015,
    667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611,
    278, 278, 278, 469, 556, 333,
    556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556, 556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500,
    334, 260, 334, 584];
  var W_BOLD = [278, 333, 474, 556, 556, 889, 722, 238, 333, 333, 389, 584, 278, 333, 278, 278,
    556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 333, 333, 584, 584, 584, 611, 975,
    722, 722, 722, 722, 667, 611, 778, 722, 278, 556, 722, 611, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611,
    333, 278, 333, 584, 556, 333,
    556, 611, 556, 611, 556, 333, 611, 611, 278, 278, 556, 278, 889, 611, 611, 611, 611, 389, 556, 333, 611, 556, 778, 556, 556, 500,
    389, 280, 389, 584];
  var WIN_ANSI = { 0x2013: 150, 0x2014: 151, 0x2018: 145, 0x2019: 146, 0x201C: 147, 0x201D: 148, 0x2022: 149, 0x2026: 133 };
  function pdfChar(ch) {
    var c = ch.charCodeAt(0);
    if (WIN_ANSI[c]) { return String.fromCharCode(WIN_ANSI[c]); }
    return c < 256 ? ch : '?';
  }
  function pdfStr(s) { return String(s).split('').map(pdfChar).join(''); }
  function textW(s, size, bold) {
    var t = bold ? W_BOLD : W_REG, w = 0;
    pdfStr(s).split('').forEach(function (ch) {
      var c = ch.charCodeAt(0);
      w += (c >= 32 && c <= 126) ? t[c - 32] : (c === 183 ? 278 : 556);
    });
    return w * size / 1000;
  }
  function pdfEsc(s) { return pdfStr(s).replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)'); }
  function rgbOf(hex) {
    var n = parseInt(hex.replace('#', ''), 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255].map(function (v) { return (v / 255).toFixed(3); }).join(' ');
  }
  function num(n) { return (Math.round(n * 100) / 100).toString(); }
  function pRect(x, y, w, h, fill, stroke, lw) {
    var s = 'q ';
    if (fill) { s += rgbOf(fill) + ' rg '; }
    if (stroke) { s += rgbOf(stroke) + ' RG ' + (lw || 0.5) + ' w '; }
    s += num(x) + ' ' + num(PDF_H - y - h) + ' ' + num(w) + ' ' + num(h) + ' re ' + (fill && stroke ? 'B' : (fill ? 'f' : 'S')) + ' Q\n';
    return s;
  }
  function pLine(x1, y1, x2, y2, color, lw) {
    return 'q ' + rgbOf(color) + ' RG ' + (lw || 0.5) + ' w ' + num(x1) + ' ' + num(PDF_H - y1) + ' m ' + num(x2) + ' ' + num(PDF_H - y2) + ' l S Q\n';
  }
  /* y = text baseline measured from the top of the page */
  function pText(str, x, y, size, color, bold, italic) {
    var f = bold ? '/F2' : (italic ? '/F3' : '/F1');
    return 'BT ' + f + ' ' + num(size) + ' Tf ' + rgbOf(color) + ' rg ' + num(x) + ' ' + num(PDF_H - y) + ' Td (' + pdfEsc(str) + ') Tj ET\n';
  }
  function wrapText(str, size, bold, maxW) {
    var words = String(str).split(/\s+/).filter(Boolean);
    var lines = [], cur = '';
    words.forEach(function (w) {
      var test = cur ? cur + ' ' + w : w;
      if (textW(test, size, bold) <= maxW) { cur = test; return; }
      if (cur) { lines.push(cur); cur = ''; }
      while (textW(w, size, bold) > maxW && w.length > 1) {
        var k = w.length - 1;
        while (k > 1 && textW(w.slice(0, k), size, bold) > maxW) { k--; }
        lines.push(w.slice(0, k));
        w = w.slice(k);
      }
      cur = w;
    });
    if (cur) { lines.push(cur); }
    return lines.length ? lines : [''];
  }
  var PDF_COLORS = {
    sched: { bg: '#E3E6E8', fg: '#26323A', mute: '#5B6870' },
    added: { bg: '#1C5063', fg: '#FFFFFF', mute: '#D5E5EB' },
    hp: { bg: '#9B1C1C', fg: '#FFFFFF', mute: '#F3D3D3' }
  };
  /* Lays out every tile for font size f and returns the tallest column. */
  function pdfLayout(model, f, colW) {
    var pad = 3.2, tw = colW - 4 - pad * 2;
    var cols = model.days.map(function (d) {
      var h = 0;
      var tiles = d.items.map(function (it) {
        var lines = [];
        if (it.orig) { lines.push({ t: it.orig, size: f - 1.5, kind: 'orig' }); }
        lines.push({ t: it.time, size: f, bold: true, kind: 'main' });
        wrapText(it.client, f, false, tw).forEach(function (t) { lines.push({ t: t, size: f, kind: 'main' }); });
        if (it.city) { wrapText(it.city, f - 1, false, tw).forEach(function (t) { lines.push({ t: t, size: f - 1, kind: 'mute' }); }); }
        if (it.visit) { lines.push({ t: it.visit, size: f - 1.5, kind: 'mute', italic: true }); }
        var th = pad * 2 + lines.reduce(function (a, l) { return a + l.size * 1.22; }, 0);
        h += th + 2.5;
        return { it: it, lines: lines, h: th };
      });
      return { tiles: tiles, h: h };
    });
    return { cols: cols, maxH: cols.reduce(function (m, c) { return Math.max(m, c.h); }, 0), pad: pad };
  }
  function pdfPageOps(model) {
    var ops = '';
    var BLUE = '#1C5063';
    var nameSize = 20;
    while (nameSize > 12 && textW(model.name, nameSize, true) > 440) { nameSize -= 1; }
    ops += pText(model.name, PDF_M, PDF_M + 18, nameSize, BLUE, true);
    ops += pText('Week of ' + model.week, PDF_M, PDF_M + 33, 10.5, '#557079', false);
    var brand = 'STONEBRIDGE HOME CARE';
    ops += pText(brand, PDF_W - PDF_M - textW(brand, 10, true), PDF_M + 14, 10, BLUE, true);
    ops += pText(model.totalText, PDF_W - PDF_M - textW(model.totalText, 9, false), PDF_M + 28, 9, '#26323A', false);
    ops += pLine(PDF_M, PDF_M + 42, PDF_W - PDF_M, PDF_M + 42, BLUE, 1.5);
    var y0 = PDF_M + 52, y1 = PDF_H - PDF_M - 20;
    var colW = (PDF_W - PDF_M * 2) / 7;
    var headH = 17;
    var avail = y1 - y0 - headH - 3;
    /* Biggest type size where the longest time fits its tile and the busiest day fits on the page. */
    var tileW = colW - 4 - 3.2 * 2;
    var widest = 0;
    model.days.forEach(function (d) { d.items.forEach(function (it) { widest = Math.max(widest, textW(it.time, 1, true)); }); });
    var f = 11;
    while (f > 4.5 && widest * f > tileW) { f -= 0.5; }
    var lay = pdfLayout(model, f, colW);
    while (f > 4.5 && lay.maxH > avail) { f -= 0.5; lay = pdfLayout(model, f, colW); }
    model.days.forEach(function (d, i) {
      var x = PDF_M + i * colW;
      ops += pRect(x + 1, y0, colW - 2, y1 - y0, null, '#D3E2E8', 0.5);
      ops += pRect(x + 1, y0, colW - 2, headH, BLUE, null);
      var lw = textW(d.label, 9, true);
      ops += pText(d.label, x + (colW - lw) / 2, y0 + 11.5, 9, '#FFFFFF', true);
      var y = y0 + headH + 3;
      lay.cols[i].tiles.forEach(function (t) {
        var c = PDF_COLORS[t.it.cls];
        ops += pRect(x + 2, y, colW - 4, t.h, c.bg, null);
        var ty = y + lay.pad;
        t.lines.forEach(function (l) {
          ty += l.size * 1.22;
          var color = l.kind === 'main' ? c.fg : c.mute;
          if (l.kind === 'orig') { color = c.mute; }
          var tx = x + 2 + lay.pad;
          ops += pText(l.t, tx, ty - l.size * 0.25, l.size, color, !!l.bold, !!l.italic);
          if (l.kind === 'orig') {
            var yy = ty - l.size * 0.25 - l.size * 0.3;
            ops += pLine(tx, yy, tx + textW(l.t, l.size, false), yy, color, 0.6);
          }
        });
        y += t.h + 2.5;
      });
    });
    var ly = PDF_H - PDF_M - 6;
    var lx = PDF_M;
    [['sched', 'Scheduled shifts'], ['added', 'Added shifts'], ['hp', 'High Priority']].forEach(function (k) {
      ops += pRect(lx, ly - 8, 9, 9, PDF_COLORS[k[0]].bg, null);
      ops += pText(k[1], lx + 13, ly, 8, '#26323A', false);
      lx += 13 + textW(k[1], 8, false) + 16;
    });
    var note = 'Hours count a 1-hour minimum for each shift.';
    ops += pText(note, PDF_W - PDF_M - textW(note, 8, false), ly, 8, '#557079', false, true);
    return ops;
  }
  function buildPdf(models) {
    var objs = [];
    var n = models.length;
    var kids = [];
    var i;
    for (i = 0; i < n; i++) { kids.push((6 + i * 2) + ' 0 R'); }
    objs[1] = '<< /Type /Catalog /Pages 2 0 R >>';
    objs[2] = '<< /Type /Pages /Kids [' + kids.join(' ') + '] /Count ' + n + ' >>';
    objs[3] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>';
    objs[4] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>';
    objs[5] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Oblique /Encoding /WinAnsiEncoding >>';
    for (i = 0; i < n; i++) {
      var content = pdfPageOps(models[i]);
      objs[6 + i * 2] = '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ' + PDF_W + ' ' + PDF_H + '] /Resources << /Font << /F1 3 0 R /F2 4 0 R /F3 5 0 R >> >> /Contents ' + (7 + i * 2) + ' 0 R >>';
      objs[7 + i * 2] = '<< /Length ' + content.length + ' >>\nstream\n' + content + 'endstream';
    }
    var out = '%PDF-1.4\n%\u00E2\u00E3\u00CF\u00D3\n';
    var offs = [];
    for (i = 1; i < objs.length; i++) {
      offs[i] = out.length;
      out += i + ' 0 obj\n' + objs[i] + '\nendobj\n';
    }
    var xref = out.length;
    out += 'xref\n0 ' + objs.length + '\n0000000000 65535 f \n';
    for (i = 1; i < objs.length; i++) { out += ('0000000000' + offs[i]).slice(-10) + ' 00000 n \n'; }
    out += 'trailer\n<< /Size ' + objs.length + ' /Root 1 0 R >>\nstartxref\n' + xref + '\n%%EOF';
    var bytes = new Uint8Array(out.length);
    for (i = 0; i < out.length; i++) { bytes[i] = out.charCodeAt(i) & 255; }
    return bytes;
  }
  function savePdf(models, filename) {
    var bytes = buildPdf(models);
    var blob = new Blob([bytes], { type: 'application/pdf' });
    var url = URL.createObjectURL(blob);
    var a = el('a', { href: url, download: filename });
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 60000);
  }

  /* =====================================================================
     Wiring
     ===================================================================== */
  function bookmarkletCode() {
    return 'javascript:' + encodeURIComponent('(' + mkBookmarklet.toString() + ')(' + JSON.stringify(APP_URL) + ');void 0;');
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
      $('connectStatus').textContent = 'Loading caregivers and next week\u2019s schedule\u2026';
      $('connectBar').style.width = '30%';
      await loadAll();
      $('connectBar').style.width = '100%';
    } catch (e) {
      state.started = false;
      $('connectProgress').classList.add('hidden');
      $('connectStatus').textContent = 'Error: ' + e.message + ' ';
      $('connectStatus').appendChild(el('button', { type: 'button', class: 'link-btn', text: 'Try again', onclick: start }));
      return;
    }
    $('connectView').classList.add('hidden');
    $('stepRoot').classList.remove('hidden');
    $('steps').classList.remove('hidden');
    $('actions').classList.remove('hidden');
    go('select');
    loadOpenInfo().then(refreshSelect).catch(function (e) { state.loadError = e.message; refreshSelect(); });
  }
  function wireEmbedded() {
    document.body.classList.add('embedded');
    $('setupView').classList.add('hidden');
    $('connectView').classList.remove('hidden');
    $('closeBtn').classList.remove('hidden');
    $('backBtn').addEventListener('click', back);
    $('nextBtn').addEventListener('click', next);
    $('closeBtn').addEventListener('click', function () {
      if (state.picked.length && state.step !== 'select' && !confirm('Close MockUp? Your mock schedules will be lost.')) { return; }
      if (state.parentOrigin) { window.parent.postMessage({ type: 'mk-close' }, state.parentOrigin); }
    });
    window.addEventListener('message', function (e) {
      if (e.source !== window.parent) { return; }
      var msg = e.data || {};
      if (msg.type === 'mk-hello') {
        if (!/^https:\/\/[a-z0-9-]+\.clearcareonline\.com$/i.test(e.origin)) { return; }
        state.parentOrigin = e.origin;
        state.wellskyOrigin = e.origin;
        state.bmVersion = Number(msg.version) || 1;
        state.connected = true;
        start();
        return;
      }
      if (e.origin !== state.parentOrigin) { return; }
      if (msg.type === 'mk-response') {
        var handler = pendingReqs[msg.id];
        if (handler) { handler(msg); }
      }
    });
    window.parent.postMessage({ type: 'mk-ready' }, '*');
    setTimeout(function () {
      if (!state.connected) {
        $('connectStatus').textContent = 'Could not connect to WellSky. Close this window and click the MockUp bookmark again from a WellSky page.';
      }
    }, 6000);
  }
  /* The drag preview goes away as soon as the pointer is over anything that is not the day it is showing in
     (and when the drag ends). This does not depend on dragleave coordinates, which browsers report differently. */
  document.addEventListener('dragover', function (e) {
    if (dropState && !dropState.list.contains(e.target)) { clearDrop(); }
  });
  function afterDrag() {
    clearDrop();
    if (refreshPending && !dragging) { refreshPending = false; refreshView(); }
  }
  document.addEventListener('pointerdown', function () { if (dragging) { dragging = null; afterDrag(); } });   /* safety: a drag can't still be going */
  document.addEventListener('dragend', function () { setTimeout(afterDrag, 0); });
  document.addEventListener('drop', function () { setTimeout(afterDrag, 0); });
  if (EMBEDDED) { wireEmbedded(); } else { wireStandalone(); }
})();
