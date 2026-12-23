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
      var pendingCarelogs = [];
      var pendingItems = [];
      var done = 0;
      await pool(batches, 4, async function (batch) {
        var attempt = 0, j = null, lastErr = null;
        while (attempt < 4) {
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
        if (j) {
          (j.pending_carelogs_ids || []).forEach(function (x) { pendingCarelogs.push(String(x)); });
          (j.pending_items_ids || []).forEach(function (x) { pendingItems.push(String(x)); });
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
      return {
        groups: htmls, auths: auths, failedAuths: failed,
        pendingCarelogs: pendingCarelogs, pendingItems: pendingItems,
        from: from, to: to, origin: origin
      };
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
    var f = $(fromId).value, t = $(toId).value;
    var fd = fromISO(f), td = fromISO(t);
    if (!fd || !td) { return { error: 'Pick both a From and a To date.' }; }
    if (fd > td) { return { error: 'The From date must be on or before the To date.' }; }
    return { from: fd, to: td, fromIso: f, toIso: t };
  }

  // Carelog dates have no year (e.g. "12/14"), so infer it from the report range.
  function carelogDate(month, day, range) {
    var years = [range.from.getFullYear(), range.to.getFullYear()];
    var best = null, bestDist = Infinity;
    years.forEach(function (y) {
      var d = new Date(y, month - 1, day);
      var dist = d < range.from ? range.from - d : (d > range.to ? d - range.to : 0);
      if (dist < bestDist) { best = d; bestDist = dist; }
    });
    return best;
  }

  /* =====================================================================
     Parsing
     ===================================================================== */
  function clean(s) { return (s || '').replace(/\s+/g, ' ').trim(); }
  function num(s) { var n = parseFloat(clean(s).replace(/[^0-9.\-]/g, '')); return isFinite(n) ? n : 0; }

  function parseAuth(raw) {
    if (!raw || !raw.trim()) { return null; }
    var doc = new DOMParser().parseFromString('<div>' + raw.replace(/<br\s*\/?>/gi, '\n') + '</div>', 'text/html');
    var lines = (doc.body.textContent || '').split('\n').map(clean).filter(Boolean);
    var text = lines.join('\n');
    var info = { number: '', from: null, to: null, payer: '', rate: '' };
    var m;
    if ((m = /Auth\s*#\s*(\S+)/i.exec(text))) { info.number = m[1]; }
    if ((m = /from\s+(\d{1,2}\/\d{1,2}\/\d{2,4})\s*-\s*(\d{1,2}\/\d{1,2}\/\d{2,4})/i.exec(text))) {
      info.from = parseMDY(m[1]);
      info.to = parseMDY(m[2]);
    }
    lines.forEach(function (l) {
      var x;
      if ((x = /^Paid by\s+(.+)$/i.exec(l))) { info.payer = x[1]; }
      if ((x = /^At a rate of\s+(.+)$/i.exec(l))) { info.rate = x[1]; }
    });
    if (!info.number && !info.from && !info.rate) { return null; }
    return info;
  }

  function parseTables(tables, authLookup, range) {
    var rows = [];
    var stats = { authMissingDetails: 0, notBillable: 0 };
    Array.prototype.forEach.call(tables, function (table) {
      var titleEl = table.querySelector('.group-title');
      var clientName = titleEl ? clean(titleEl.textContent) : '';
      var link = table.querySelector('tr.title a[href*="/clients/"]') || table.querySelector('a[href*="/clients/"]');
      var cm = link ? /\/clients\/(\d+)/.exec(link.getAttribute('href')) : null;
      var clientId = cm ? cm[1] : '';

      Array.prototype.forEach.call(table.querySelectorAll('tr.carelog'), function (tr) {
        var idm = /carelog_(\d+)/.exec(tr.className);
        var notBillable = tr.classList.contains('not-billable');
        if (notBillable) { stats.notBillable++; }
        var cgLink = tr.querySelector('td.name a[href*="/profile/"]');
        var dateText = clean((tr.querySelector('td.date') || {}).textContent);
        var dm = /^(\d{1,2})\/(\d{1,2})\s*(.*)$/.exec(dateText);
        var reg = num((tr.querySelector('td.regular') || {}).textContent);
        var ot = num((tr.querySelector('td.ot') || {}).textContent);
        var dot = num((tr.querySelector('td.dot') || {}).textContent);
        var authTd = tr.querySelector('td.auth');
        var authUrl = authTd ? authTd.getAttribute('data-ptip-url') : null;
        var auth = authUrl ? parseAuth(authLookup(authTd, authUrl)) : null;
        if (authUrl && !auth) { stats.authMissingDetails++; }

        rows.push({
          clientName: clientName,
          clientId: clientId,
          caregiver: cgLink ? clean(cgLink.textContent) : '(no caregiver)',
          carelogId: idm ? idm[1] : '',
          notBillable: notBillable,
          date: dm ? carelogDate(+dm[1], +dm[2], range) : null,
          time: dm ? dm[3] : dateText,
          hours: Math.round((reg + ot + dot) * 10000) / 10000,
          hasAuth: !!authUrl,
          auth: auth,
          authShort: authTd ? clean(authTd.textContent) : '',
          rateCell: clean((tr.querySelector('td.rate') || {}).textContent)
        });
      });
    });
    return { rows: rows, stats: stats };
  }

  /* =====================================================================
     Checks
     ===================================================================== */
  function isRN(r) { return !!(r.auth && /EVAL|T1001/i.test(r.auth.rate)); }

  function isOutside(r) {
    if (!r.auth || !r.auth.from || !r.auth.to || !r.date) { return false; }
    return r.date < r.auth.from || r.date > r.auth.to;
  }

  function isMissing(r) { return !r.hasAuth && !r.notBillable; }

  function partialIssue(r) {
    if (!r.auth) { return null; }
    var svc = r.auth.rate + ' ' + r.auth.payer;
    var h = r.hours;
    if (/S9122/i.test(svc)) {
      return Math.abs(h - Math.round(h)) > 1e-6 ? 'Must be whole hours' : null;
    }
    if (/T1019/i.test(svc) || /\bVA\b/i.test(svc)) {
      return Math.abs(h * 4 - Math.round(h * 4)) > 1e-6 ? 'Must be in 0.25-hour units' : null;
    }
    return null;
  }

  function byClientDate(a, b) {
    return a.clientName.localeCompare(b.clientName) || ((a.date || 0) - (b.date || 0)) || a.caregiver.localeCompare(b.caregiver);
  }

  function buildReport(parsed, meta) {
    var rows = parsed.rows;
    var rn = rows.filter(isRN).sort(byClientDate);
    var outside = rows.filter(isOutside).sort(byClientDate);
    var missing = rows.filter(isMissing).sort(byClientDate);
    var partial = rows.filter(function (r) { return partialIssue(r); }).sort(byClientDate);
    partial.forEach(function (r) { r.issue = partialIssue(r); });
    return { rows: rows, rn: rn, outside: outside, missing: missing, partial: partial, stats: parsed.stats, meta: meta };
  }

  /* =====================================================================
     Rendering
     ===================================================================== */
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function hrs(h) { return (Math.round(h * 100) / 100).toString(); }
  function authCell(r) { return r.auth ? (r.auth.number ? '#' + r.auth.number : r.authShort) : r.authShort; }
  function authRange(r) { return r.auth && r.auth.from ? fmt(r.auth.from) + ' &ndash; ' + fmt(r.auth.to) : ''; }

  function table(rows, kind) {
    if (!rows.length) { return '<div class="empty">No carelogs found for this check. &#x1F389;</div>'; }
    var head = ['Client', 'Caregiver', 'Date', 'Time', 'Hours'];
    if (kind === 'missing') { head.push('Rate'); }
    else { head.push('Auth', 'Auth Dates', 'Rate / Service'); }
    if (kind === 'partial') { head.push('Issue'); }

    var body = rows.map(function (r) {
      var cells = [
        esc(r.clientName),
        esc(r.caregiver),
        '<span class="' + (kind === 'outside' ? 'flag' : '') + '">' + esc(fmt(r.date)) + '</span>',
        esc(r.time),
        '<span class="' + (kind === 'partial' ? 'flag' : '') + '">' + esc(hrs(r.hours)) + '</span>'
      ];
      if (kind === 'missing') {
        cells.push(esc(r.rateCell));
      } else {
        cells.push(esc(authCell(r)), authRange(r), esc(r.auth ? r.auth.rate : r.rateCell));
      }
      if (kind === 'partial') { cells.push('<span class="pill">' + esc(r.issue) + '</span>'); }
      return '<tr>' + cells.map(function (c, i) { return '<td' + (i === 2 || i === 4 || i === 6 ? ' class="nowrap"' : '') + '>' + c + '</td>'; }).join('') + '</tr>';
    }).join('');

    return '<table class="report"><thead><tr>' + head.map(function (h) { return '<th>' + h + '</th>'; }).join('') +
      '</tr></thead><tbody>' + body + '</tbody></table>';
  }

  function rnFiltered() {
    var rep = state.report;
    if (!state.selectedRN.size) { return rep.rn; }
    return rep.rn.filter(function (r) { return state.selectedRN.has(r.caregiver); });
  }

  function renderRN() {
    var rep = state.report;
    var counts = {};
    rep.rn.forEach(function (r) { counts[r.caregiver] = (counts[r.caregiver] || 0) + 1; });
    var names = Object.keys(counts).sort();
    var html = '<button type="button" class="chip' + (state.selectedRN.size ? '' : ' active') + '" data-cg="" aria-pressed="' + !state.selectedRN.size + '">All<span class="n">' + rep.rn.length + '</span></button>';
    html += names.map(function (n) {
      var on = state.selectedRN.has(n);
      return '<button type="button" class="chip' + (on ? ' active' : '') + '" data-cg="' + esc(n) + '" aria-pressed="' + on + '">' + esc(n) + '<span class="n">' + counts[n] + '</span></button>';
    }).join('');
    $('rnChips').innerHTML = names.length ? html : '';
    $('table-rn').innerHTML = table(rnFiltered(), 'rn');
    updateOpenButton();
  }

  function problemClients() {
    var rep = state.report;
    var list = rep.missing.concat(rep.outside, rep.partial, state.selectedRN.size ? rnFiltered() : []);
    var seen = {}, ids = [];
    list.forEach(function (r) { if (r.clientId && !seen[r.clientId]) { seen[r.clientId] = 1; ids.push(r.clientId); } });
    return ids;
  }

  function updateOpenButton() {
    var n = problemClients().length;
    $('openClients').textContent = 'Open client profiles (' + n + ')';
    $('openClients').disabled = n === 0;
  }

  function showTab(name) {
    Array.prototype.forEach.call(document.querySelectorAll('.tab'), function (t) {
      var on = t.getAttribute('data-tab') === name;
      t.classList.toggle('active', on);
      t.setAttribute('aria-selected', on);
    });
    ['rn', 'outside', 'missing', 'partial'].forEach(function (k) { $('panel-' + k).classList.toggle('hidden', k !== name); });
  }

  function pendingWarning(rep) {
    var ids = rep.meta.pendingCarelogs || [];
    var items = rep.meta.pendingItems || [];
    var out = [];
    if (ids.length) {
      var byId = {};
      rep.rows.forEach(function (r) { byId[r.carelogId] = r; });
      var links = ids.map(function (id) {
        var r = byId[id];
        var label = r ? r.clientName + ' \u2013 ' + r.caregiver + ' \u2013 ' + fmt(r.date) : 'Carelog ' + id;
        return '<a href="' + esc(state.wellskyOrigin + '/carelogs/edit-carelog/' + id + '/') + '" target="_blank" rel="noopener">' + esc(label) + '</a>';
      });
      out.push('WellSky still lists ' + ids.length + ' carelog(s) as pending after several retries. They are usually carelogs WellSky can\u2019t finish calculating (for example a rate or pay setup problem), so re-running won\u2019t clear them. Open and check: ' + links.join(', '));
    }
    if (items.length) {
      out.push('WellSky still lists ' + items.length + ' expense/mileage item(s) as pending. These aren\u2019t carelogs and don\u2019t affect this report.');
    }
    return out;
  }

  function renderReport(rep) {
    state.report = rep;
    state.selectedRN = new Set();
    $('reportView').classList.remove('hidden');
    $('reportTitle').textContent = 'Report: ' + fmt(rep.meta.from) + ' \u2013 ' + fmt(rep.meta.to);
    $('reportSummary').textContent = rep.rows.length + ' carelogs reviewed' +
      (rep.stats.notBillable ? ' (' + rep.stats.notBillable + ' non-billable skipped for Missing Auth)' : '');
    $('openStatus').textContent = '';

    $('count-rn').textContent = rep.rn.length;
    $('count-outside').textContent = rep.outside.length;
    $('count-missing').textContent = rep.missing.length;
    $('count-partial').textContent = rep.partial.length;

    $('table-outside').innerHTML = table(rep.outside, 'outside');
    $('table-missing').innerHTML = table(rep.missing, 'missing');
    $('table-partial').innerHTML = table(rep.partial, 'partial');
    renderRN();

    var warnHtml = pendingWarning(rep);
    var warn = [];
    if (rep.meta.failedAuths) { warn.push(rep.meta.failedAuths + ' auth detail request(s) failed.'); }
    if (rep.stats.authMissingDetails) { warn.push(rep.stats.authMissingDetails + ' carelog(s) have an auth but no readable auth details, so they could not be checked for RN, Outside Range, or Partial Units.'); }
    if (!rep.rows.length) { warn.push('No carelogs were found for this date range.'); }
    var all = warnHtml.concat(warn.map(esc));
    $('warnings').innerHTML = all.map(function (w) { return '<p>&#9888;&#xFE0F; ' + w + '</p>'; }).join('');
    $('warnings').classList.toggle('hidden', !all.length);

    showTab('rn');
    $('reportView').scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  /* =====================================================================
     Clipboard
     ===================================================================== */
  async function copyText(text) {
    try { await navigator.clipboard.writeText(text); return true; }
    catch (e) {
      var ta = document.createElement('textarea');
      ta.value = text;
      ta.style.cssText = 'position:fixed;left:-9999px;top:0;';
      document.body.appendChild(ta);
      ta.select();
      var ok = false;
      try { ok = document.execCommand('copy'); } catch (e2) { ok = false; }
      ta.remove();
      return ok;
    }
  }

  function bookmarkletCode() {
    return 'javascript:' + encodeURIComponent('(' + sbarBookmarklet.toString() + ')(' + JSON.stringify(APP_URL) + ');void 0;');
  }

  /* =====================================================================
     Wiring
     ===================================================================== */
  function wireCommon() {
    Array.prototype.forEach.call(document.querySelectorAll('.tab'), function (t) {
      t.addEventListener('click', function () { showTab(t.getAttribute('data-tab')); });
    });

    $('rnChips').addEventListener('click', function (e) {
      var chip = e.target.closest('.chip');
      if (!chip) { return; }
      var cg = chip.getAttribute('data-cg');
      if (!cg) { state.selectedRN.clear(); }
      else if (state.selectedRN.has(cg)) { state.selectedRN.delete(cg); }
      else { state.selectedRN.add(cg); }
      renderRN();
    });

    $('openClients').addEventListener('click', function () {
      var ids = problemClients();
      var blocked = 0;
      ids.forEach(function (id) {
        var w = window.open(state.wellskyOrigin + '/clients/' + id + '/', '_blank');
        if (!w) { blocked++; }
      });
      $('openStatus').textContent = blocked
        ? blocked + ' of ' + ids.length + ' tabs were blocked. Allow pop-ups for this site and try again.'
        : 'Opened ' + ids.length + ' client profile' + (ids.length === 1 ? '' : 's') + '.';
    });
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
    $('copyHelper').addEventListener('click', async function () {
      var ok = await copyText('(' + sbarCopyHelper.toString() + ')();');
      $('helperStatus').textContent = ok ? 'Copy helper copied. Paste it into the console on the Billing page and press Enter.' : 'Could not copy the helper.';
    });

    setDefaultDates('manualFrom', 'manualTo');

    $('manualRun').addEventListener('click', function () {
      var range = readRange('manualFrom', 'manualTo');
      if (range.error) { $('manualStatus').textContent = range.error; return; }
      var raw = $('htmlInput').value;
      if (!raw.trim()) { $('manualStatus').textContent = 'Paste the Billing HTML first.'; return; }
      var doc = new DOMParser().parseFromString(raw, 'text/html');
      var tables = doc.querySelectorAll('table.group');
      if (!tables.length) { $('manualStatus').textContent = 'No Billing tables were found in that HTML.'; return; }
      var parsed = parseTables(tables, function (td) { return td.getAttribute('data-sbar-auth') || ''; }, range);
      $('manualStatus').textContent = '';
      state.wellskyOrigin = DEFAULT_WELLSKY;
      renderReport(buildReport(parsed, { from: range.from, to: range.to, pendingCarelogs: [], pendingItems: [], failedAuths: 0 }));
    });
  }

  function wireEmbedded() {
    document.body.classList.add('embedded');
    $('setupView').classList.add('hidden');
    $('manualView').classList.add('hidden');
    $('runView').classList.remove('hidden');
    $('closeBtn').classList.remove('hidden');
    setDefaultDates('fromDate', 'toDate');

    function send(msg) {
      if (state.parentOrigin) { window.parent.postMessage(msg, state.parentOrigin); }
    }
    function setProgress(text, pct) {
      $('progressWrap').classList.remove('hidden');
      $('progressText').textContent = text;
      $('progressBar').style.width = Math.max(0, Math.min(100, pct || 0)) + '%';
    }
    function running(on) {
      $('runBtn').disabled = on || !state.connected;
      $('fromDate').disabled = on;
      $('toDate').disabled = on;
      $('runBtn').textContent = on ? 'Running...' : 'Run Report';
    }

    var currentRange = null;

    window.addEventListener('message', function (e) {
      if (e.source !== window.parent) { return; }
      var msg = e.data || {};
      if (msg.type === 'sbar-hello') {
        if (!/^https:\/\/[a-z0-9-]+\.clearcareonline\.com$/i.test(e.origin)) { return; }
        state.parentOrigin = e.origin;
        state.wellskyOrigin = e.origin;
        state.connected = true;
        $('runStatus').textContent = '';
        running(false);
        return;
      }
      if (e.origin !== state.parentOrigin) { return; }
      if (msg.type === 'sbar-progress') {
        setProgress(msg.text, msg.pct);
      } else if (msg.type === 'sbar-error') {
        running(false);
        $('progressWrap').classList.add('hidden');
        $('runStatus').textContent = 'Error: ' + msg.message;
      } else if (msg.type === 'sbar-data') {
        var auths = msg.auths || {};
        var doc = new DOMParser().parseFromString('<div>' + (msg.groups || []).join('\n') + '</div>', 'text/html');
        var parsed = parseTables(doc.querySelectorAll('table.group'), function (td, url) { return auths[url] || ''; }, currentRange);
        running(false);
        $('progressWrap').classList.add('hidden');
        $('runStatus').textContent = '';
        renderReport(buildReport(parsed, {
          from: currentRange.from, to: currentRange.to,
          pendingCarelogs: msg.pendingCarelogs || [], pendingItems: msg.pendingItems || [],
          failedAuths: msg.failedAuths || 0
        }));
      }
    });

    $('runBtn').addEventListener('click', function () {
      var range = readRange('fromDate', 'toDate');
      if (range.error) { $('runStatus').textContent = range.error; return; }
      currentRange = range;
      $('runStatus').textContent = '';
      $('reportView').classList.add('hidden');
      running(true);
      setProgress('Starting...', 1);
      send({ type: 'sbar-run', from: isoToWellSky(range.fromIso), to: isoToWellSky(range.toIso) });
    });

    $('closeBtn').addEventListener('click', function () { send({ type: 'sbar-close' }); });

    window.parent.postMessage({ type: 'sbar-ready' }, '*');
    setTimeout(function () {
      if (!state.connected) {
        $('runStatus').textContent = 'Could not connect to WellSky. Close this window and click the SB Auth Review bookmark again from a WellSky page.';
      }
    }, 6000);
  }

  wireCommon();
  if (EMBEDDED) { wireEmbedded(); } else { wireStandalone(); }

})();
