/* SB Auth Review - browser-only. No patient or employee data is stored or sent anywhere. */
(function () {
  'use strict';

  var DEFAULT_WELLSKY = 'https://stonebridgesouth.clearcareonline.com';
  var APP_URL = location.origin + location.pathname;
  var EMBEDDED = new URLSearchParams(location.search).get('embed') === '1';

  var $ = function (id) { return document.getElementById(id); };

  var state = {
    report: null,
    selectedRN: new Set(),
    wellskyOrigin: DEFAULT_WELLSKY,
    parentOrigin: null,
    connected: false
  };

  /* =====================================================================
     Bookmarklet - this function runs on the WellSky page, NOT in this app.
     It is converted to text with toString(), so it must be self-contained.
     ===================================================================== */
  function sbarBookmarklet(APP) {
    if (!/clearcareonline\.com$/i.test(location.hostname)) {
      alert('Open WellSky first, then click SB Auth Review.');
      return;
    }
    if (window.__sbarCleanup) { window.__sbarCleanup(); }

    var appOrigin = new URL(APP).origin;
    var wrap = document.createElement('div');
    wrap.style.cssText = 'position:fixed;inset:0;z-index:2147483647;background:rgba(11,33,42,.6);display:flex;align-items:center;justify-content:center;padding:2vh 2vw;box-sizing:border-box;';
    var frame = document.createElement('iframe');
    frame.src = APP + (APP.indexOf('?') > -1 ? '&' : '?') + 'embed=1';
    frame.title = 'SB Auth Review';
    frame.style.cssText = 'width:100%;height:100%;max-width:1400px;border:0;border-radius:16px;background:#F0F6F8;box-shadow:0 24px 70px rgba(0,0,0,.4);';
    wrap.appendChild(frame);
    document.body.appendChild(wrap);
    var prevOverflow = document.documentElement.style.overflow;
    document.documentElement.style.overflow = 'hidden';

    function post(msg) {
      if (frame.contentWindow) { frame.contentWindow.postMessage(msg, appOrigin); }
    }
    function hello() { post({ type: 'sbar-hello', origin: location.origin }); }
    function cleanup() {
      window.removeEventListener('message', onMsg);
      document.removeEventListener('keydown', onKey);
      wrap.remove();
      document.documentElement.style.overflow = prevOverflow;
      window.__sbarCleanup = null;
    }
    function onKey(e) { if (e.key === 'Escape') { cleanup(); } }
    window.__sbarCleanup = cleanup;
    frame.addEventListener('load', hello);
    document.addEventListener('keydown', onKey);

    function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
    function progress(text, pct) { post({ type: 'sbar-progress', text: text, pct: pct }); }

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

    async function collect(from, to) {
      var origin = location.origin;
      progress('Loading the client list from Billing...', 2);
      var page = await fetch(origin + '/accounting/billing/', { credentials: 'include' });
      if (!page.ok) { throw new Error('The Billing page returned HTTP ' + page.status + '.'); }
      var pageHtml = await page.text();
      var ids = [];
      var re = /new PatientGroup\('(\d+)'/g, m;
      while ((m = re.exec(pageHtml))) { if (ids.indexOf(m[1]) < 0) { ids.push(m[1]); } }
      if (!ids.length) { throw new Error('No clients were found on the Billing page. Make sure you are logged in to WellSky.'); }

      var batches = [];
      for (var i = 0; i < ids.length; i += 12) { batches.push(ids.slice(i, i + 12)); }

      async function getBatch(batch) {
        var p = new URLSearchParams();
        p.append('from_date', from);
        p.append('to_date', to);
        p.append('billing_type', '');
        batch.forEach(function (id) { p.append('ids[]', id); });
        p.append('filter_by_clients', 'false');
        p.append('_', String(Date.now()));
        var r = await fetch(origin + '/accounting/billing/patient/?' + p.toString(), {
          credentials: 'include',
          headers: { 'Accept': 'application/json, text/javascript, */*; q=0.01', 'X-Requested-With': 'XMLHttpRequest' }
        });
        if (!r.ok) { throw new Error('HTTP ' + r.status); }
        var ct = r.headers.get('content-type') || '';
        if (ct.indexOf('json') < 0) { throw new Error('WellSky did not return report data. Are you still logged in?'); }
        var j = await r.json();
        if (j.success === false) { throw new Error((j.errors || []).join('; ') || 'WellSky reported an error.'); }
        return j;
      }

      var groups = {};
      var pendingLeft = 0;
      var done = 0;
      await pool(batches, 4, async function (batch) {
        var attempt = 0, j = null, lastErr = null;
        while (attempt < 6) {
          attempt++;
          try {
            j = await getBatch(batch);
            lastErr = null;
            (j.groups || []).forEach(function (g) { groups[g.id] = g.table_html || ''; });
            if (!(j.pending_carelogs_ids || []).length && !(j.pending_items_ids || []).length) { break; }
          } catch (err) {
            lastErr = err;
          }
          await sleep(1500 * attempt);
        }
        if (lastErr) { throw lastErr; }
        if (j && ((j.pending_carelogs_ids || []).length || (j.pending_items_ids || []).length)) {
          pendingLeft += (j.pending_carelogs_ids || []).length + (j.pending_items_ids || []).length;
        }
        done++;
        progress('Loading carelogs: ' + done + ' of ' + batches.length + ' client batches', 5 + Math.round(55 * done / batches.length));
      });

      var htmls = Object.keys(groups).map(function (k) { return groups[k]; }).filter(function (h) { return h.indexOf('carelog_') > -1; });

      var urls = [];
      var ure = /data-ptip-url="([^"]+)"/g;
      htmls.forEach(function (h) {
        var mm;
        while ((mm = ure.exec(h))) { if (urls.indexOf(mm[1]) < 0) { urls.push(mm[1]); } }
      });

      var auths = {};
      var failed = 0;
      var adone = 0;
      await pool(urls, 6, async function (u) {
        var text = '';
        for (var a = 0; a < 3 && !text; a++) {
          try {
            var r = await fetch(origin + u + (u.indexOf('?') > -1 ? '&' : '?') + '_=' + Date.now(), {
              credentials: 'include',
              headers: { 'Accept': 'text/html, */*; q=0.01', 'X-Requested-With': 'XMLHttpRequest' }
            });
            if (r.ok) {
              var t = await r.text();
              if (!/<html|<form|<body/i.test(t)) { text = t; }
            }
          } catch (e) { }
          if (!text) { await sleep(800); }
        }
        if (text) { auths[u] = text; } else { failed++; }
        adone++;
        if (adone % 10 === 0 || adone === urls.length) {
          progress('Loading auth details: ' + adone + ' of ' + urls.length, 60 + Math.round(38 * adone / urls.length));
        }
      });

      progress('Building report...', 100);
      return { groups: htmls, auths: auths, failedAuths: failed, pending: pendingLeft, from: from, to: to, origin: origin };
    }

    async function onMsg(e) {
      if (e.origin !== appOrigin || e.source !== frame.contentWindow) { return; }
      var msg = e.data || {};
      if (msg.type === 'sbar-ready') { hello(); }
      else if (msg.type === 'sbar-close') { cleanup(); }
      else if (msg.type === 'sbar-run') {
        try {
          var data = await collect(msg.from, msg.to);
          data.type = 'sbar-data';
          post(data);
        } catch (err) {
          post({ type: 'sbar-error', message: String((err && err.message) || err) });
        }
      }
    }
    window.addEventListener('message', onMsg);
  }

  /* =====================================================================
     Manual-fallback copy helper (paste into the console on the Billing page)
     ===================================================================== */
  function sbarCopyHelper() {
    (async function () {
      var cells = Array.prototype.slice.call(document.querySelectorAll('td.auth[data-ptip-url]'));
      var urls = [];
      cells.forEach(function (c) { var u = c.getAttribute('data-ptip-url'); if (urls.indexOf(u) < 0) { urls.push(u); } });
      var map = {}, next = 0, done = 0;
      console.log('Fetching details for ' + urls.length + ' auths...');
      async function worker() {
        while (next < urls.length) {
          var u = urls[next++];
          try {
            var r = await fetch(u, { credentials: 'include', headers: { 'X-Requested-With': 'XMLHttpRequest' } });
            map[u] = r.ok ? await r.text() : '';
          } catch (e) { map[u] = ''; }
          done++;
          if (done % 25 === 0) { console.log('Auth details: ' + done + ' / ' + urls.length); }
        }
      }
      await Promise.all([worker(), worker(), worker(), worker(), worker(), worker()]);
      cells.forEach(function (c) { c.setAttribute('data-sbar-auth', map[c.getAttribute('data-ptip-url')] || ''); });
      var html = Array.prototype.map.call(document.querySelectorAll('table.group'), function (t) { return t.outerHTML; }).join('\n');
      var b = document.createElement('button');
      b.textContent = 'Copy report HTML';
      b.style.cssText = 'position:fixed;top:16px;right:16px;z-index:2147483647;padding:14px 20px;background:#1C5063;color:#fff;border:0;border-radius:10px;font:600 15px system-ui,sans-serif;cursor:pointer;box-shadow:0 6px 20px rgba(0,0,0,.3);';
      b.onclick = async function () {
        try { await navigator.clipboard.writeText(html); b.textContent = 'Copied! Paste it into SB Auth Review'; }
        catch (e) { b.textContent = 'Copy failed - click again'; return; }
        setTimeout(function () { b.remove(); }, 2500);
      };
      document.body.appendChild(b);
      console.log('Done - click the blue button at the top right of the page.');
    })();
  }

  /* =====================================================================
     Dates
     ===================================================================== */
  function pad(n) { return (n < 10 ? '0' : '') + n; }
  function toISO(d) { return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }
  function fromISO(s) {
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s || '');
    return m ? new Date(+m[1], +m[2] - 1, +m[3]) : null;
  }
  function isoToWellSky(s) { var d = fromISO(s); return d ? pad(d.getMonth() + 1) + '/' + pad(d.getDate()) + '/' + d.getFullYear() : ''; }
  function fmt(d) { return d ? pad(d.getMonth() + 1) + '/' + pad(d.getDate()) + '/' + d.getFullYear() : ''; }
  function parseMDY(s) {
    var m = /^(\d{1,2})\/(\d{1,2})\/(\d{2,4})$/.exec((s || '').trim());
    if (!m) { return null; }
    var y = +m[3]; if (y < 100) { y += 2000; }
    return new Date(y, +m[1] - 1, +m[2]);
  }

  // Previous full Sunday-Saturday week.
  function previousWeek() {
    var today = new Date();
    today.setHours(0, 0, 0, 0);
    var start = new Date(today);
    start.setDate(today.getDate() - today.getDay() - 7);
    var end = new Date(start);
    end.setDate(start.getDate() + 6);
    return { from: toISO(start), to: toISO(end) };
  }

  function setDefaultDates(fromId, toId) {
    var w = previousWeek();
    $(fromId).value = w.from;
    $(toId).value = w.to;
  }

  function readRange(fromId, toId) {
    var f = $(fromId
