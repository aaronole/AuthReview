// SB Auth Review - WellSky Billing page version
// Same logic as the SB Auth Review Excel macro:
//   Skip "Not Billable" carelogs, then
//   Missing Auth  = no authorization on the carelog
//   Outside Range = clock-in date (date only) before auth start or after auth end
//   RN Carelogs   = carelogs billed to an RN EVAL auth (rate name contains "EVAL" or "T1001")
//   Partial Units = VA and T1019 carelogs not billed in .25-hour increments,
//                   S9122 carelogs not billed in whole hours
(function () {
  'use strict';

  const WELLSKY = 'https://stonebridgesouth.clearcareonline.com';

  // ---------- Console helper (runs on the WellSky Billing page) ----------
  const HELPER = `(async () => {
  const cells = [...document.querySelectorAll('td.auth[data-ptip-url]')];
  const authId = c => c.getAttribute('data-ptip-url').split('/').filter(Boolean).slice(-2, -1)[0];
  const urls = new Map();
  cells.forEach(c => { const id = authId(c); if (!urls.has(id)) urls.set(id, c.getAttribute('data-ptip-url')); });
  const ids = [...urls.keys()], info = {};
  let i = 0, done = 0;
  const toText = t => {
    try { const j = JSON.parse(t); t = typeof j === 'string' ? j : Object.values(j).join(' | '); } catch (e) {}
    const d = document.createElement('div');
    d.innerHTML = String(t).replace(/<br\\s*\\/?>/gi, ' | ');
    return d.textContent.replace(/\\s+/g, ' ').trim();
  };
  const worker = async () => {
    while (i < ids.length) {
      const id = ids[i++];
      try { const r = await fetch(urls.get(id), { credentials: 'same-origin' }); info[id] = toText(await r.text()); }
      catch (e) { info[id] = 'ERROR'; }
      if (++done % 25 === 0) console.log('Auth details: ' + done + ' / ' + ids.length);
    }
  };
  console.log('Fetching details for ' + ids.length + ' auths...');
  await Promise.all(Array.from({ length: 6 }, worker));
  cells.forEach(c => c.setAttribute('data-auth-info', info[authId(c)] || ''));
  const html = document.documentElement.outerHTML;
  window.__authReviewHTML = html;
  const copiedMsg = () => console.log('Copied Billing HTML with auth details (' + ids.length + ' auths). Paste it into Auth Review.');
  try { if (document.hasFocus()) { await navigator.clipboard.writeText(html); copiedMsg(); return; } } catch (e) {}
  // Console has focus, so the page can't copy yet. Show a button on the page; clicking it gives focus and copies.
  document.getElementById('authReviewCopyBtn')?.remove();
  const b = document.createElement('button');
  b.id = 'authReviewCopyBtn';
  b.textContent = 'Copy HTML for Auth Review';
  b.style.cssText = 'position:fixed;top:20px;right:20px;z-index:2147483647;padding:14px 22px;font:600 16px system-ui,sans-serif;color:#fff;background:#1f5eff;border:0;border-radius:10px;box-shadow:0 6px 20px rgba(0,0,0,.3);cursor:pointer';
  b.onclick = async () => {
    try { await navigator.clipboard.writeText(window.__authReviewHTML); b.textContent = 'Copied! Paste into Auth Review'; b.style.background = "#12b76a"; copiedMsg(); setTimeout(() => b.remove(), 2500); }
    catch (e) { b.textContent = 'Copy failed - see console'; console.log('Copy failed. In the console, run: copy(window.__authReviewHTML)'); }
  };
  document.body.appendChild(b);
  console.log('Auth details loaded. Click the blue "Copy HTML for Auth Review" button at the top right of the page.');
})();`;

  const RN_RATE = /\bEVAL\b|\bT1001/i;
  const QUARTER_RATE = /^VA\b|T1019/i;  // VA payer or T1019: .25-hour increments
  const WHOLE_RATE = /S9122/i;          // S9122: whole hours only

  const $ = id => document.getElementById(id);
  const state = { data: null, tab: 'rn', rnFilter: new Set() };

  // ---------- Helpers ----------
  const clean = s => (s || '').replace(/\s+/g, ' ').trim();
  const flipName = n => { const p = n.split(','); return p.length > 1 ? clean(p.slice(1).join(',')) + ' ' + clean(p[0]) : n; };
  const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const num = s => { const n = parseFloat(String(s || '').replace(/[^0-9.\-]/g, '')); return isFinite(n) ? n : 0; };
  const isMultiple = (h, step) => Math.abs(h / step - Math.round(h / step)) < 1e-6;
  const fmt = d => d ? (d.getMonth() + 1) + '/' + d.getDate() + '/' + d.getFullYear() : '';
  function parseDate(s) {
    const m = /^(\d{1,2})\/(\d{1,2})\/(\d{2,4})$/.exec(s); if (!m) return null;
    let y = +m[3]; if (y < 100) y += 2000;
    return new Date(y, +m[1] - 1, +m[2]);
  }

  function parseBilling(html) {
    const doc = new DOMParser().parseFromString(html, 'text/html');
    // Year comes from the selected billing period (e.g. 12/16/2026---12/31/2026)
    const sel = doc.querySelector('select[name="period"] option[selected]');
    let startMonth = null, startYear = new Date().getFullYear();
    if (sel) { const m = /(\d{1,2})\/\d{1,2}\/(\d{4})/.exec(sel.value); if (m) { startMonth = +m[1]; startYear = +m[2]; } }

    const rows = [];
    doc.querySelectorAll('table.group').forEach(g => {
      const t = g.querySelector('span.group-title');
      const client = t ? flipName(clean(t.textContent)) : '';
      const clientLink = t && t.querySelector('a[href*="/clients/"]');
      const cidMatch = clientLink && /\/clients\/(\d+)/.exec(clientLink.getAttribute('href'));
      const clientId = cidMatch ? cidMatch[1] : '';
      g.querySelectorAll('tr.carelog').forEach(r => {
        const cls = r.className;
        const cell = c => { const el = r.querySelector('td.' + c); return el ? el.textContent : ''; };
        const cgA = r.querySelector('td.name a[href*="/profile/"]');
        const dateTxt = clean(cell('date'));
        const dm = /^(\d{1,2})\/(\d{1,2})\s*(.*)$/.exec(dateTxt);
        let date = null, time = '';
        if (dm) {
          const mo = +dm[1];
          const y = startMonth && mo < startMonth - 6 ? startYear + 1 : (startMonth && mo > startMonth + 6 ? startYear - 1 : startYear);
          date = new Date(y, mo - 1, +dm[2]); time = dm[3];
        }
        const authTd = r.querySelector('td.auth');
        const url = authTd && authTd.getAttribute('data-ptip-url');
        const info = authTd && authTd.getAttribute('data-auth-info');
        let aStart = null, aEnd = null, rateName = '';
        if (info) {
          const rm = /(\d{1,2}\/\d{1,2}\/\d{2,4})\s*-\s*(\d{1,2}\/\d{1,2}\/\d{2,4})/.exec(info);
          if (rm) { aStart = parseDate(rm[1]); aEnd = parseDate(rm[2]); }
          const rn = /at a rate of\s*(.+?)(?:\s*\||$)/i.exec(info); if (rn) rateName = clean(rn[1]);
        }
        const cm = /carelog_(\d+)/.exec(cls);
        rows.push({
          id: cm ? cm[1] : '', client, clientId, caregiver: cgA ? clean(cgA.textContent) : '',
          date, time, notBillable: /\bnot-billable\b/.test(cls),
          hasAuth: !!url, authId: url ? url.split('/').filter(Boolean).slice(-2, -1)[0] : '',
          hasInfo: !!info, aStart, aEnd, rateName,
          hours: num(cell('regular')) + num(cell('ot')) + num(cell('dot')),
          rate: clean(cell('rate'))
        });
      });
    });
    return rows;
  }

  function buildReport(rows) {
    const billable = rows.filter(r => !r.notBillable);
    const withAuth = billable.filter(r => r.hasAuth);
    const enriched = withAuth.filter(r => r.hasInfo).length;
    const byClient = (a, b) => a.client.localeCompare(b.client) || a.date - b.date;
    const missing = billable.filter(r => !r.hasAuth).sort(byClient);
    const outside = withAuth.filter(r => r.date && r.aStart && r.aEnd && (r.date < r.aStart || r.date > r.aEnd)).sort(byClient);
    const rn = withAuth.filter(r => RN_RATE.test(r.rateName))
      .sort((a, b) => a.caregiver.localeCompare(b.caregiver) || a.date - b.date);
    const partial = withAuth.filter(r => {
      if (QUARTER_RATE.test(r.rateName)) { r.rule = '.25-hour increments'; return !isMultiple(r.hours, 0.25); }
      if (WHOLE_RATE.test(r.rateName)) { r.rule = 'Whole hours'; return !isMultiple(r.hours, 1); }
      return false;
    }).sort(byClient);
    return { total: rows.length, billable: billable.length, withAuth: withAuth.length, enriched, missing, outside, rn, partial };
  }

  // Problem carelogs = Missing Auth + Outside Range + Partial Units + RN carelogs for the selected caregiver(s).
  // RN filter set to "All" means no RN carelogs need correcting.
  function problemClients() {
    const d = state.data;
    const rnProblems = state.rnFilter.size ? d.rn.filter(r => state.rnFilter.has(r.caregiver)) : [];
    const map = new Map();
    [...d.missing, ...d.outside, ...d.partial, ...rnProblems].forEach(r => { if (r.clientId && !map.has(r.clientId)) map.set(r.clientId, r.client); });
    return [...map.entries()].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name));
  }

  // ---------- Rendering ----------
  function ensureOpenBar() {
    if ($('openBar')) return;
    const bar = document.createElement('div');
    bar.id = 'openBar';
    bar.style.cssText = 'display:flex;flex-wrap:wrap;align-items:center;gap:12px;margin-bottom:14px';
    bar.innerHTML = '<button id="openProfilesBtn" class="btn primary" type="button"></button>' +
      '<span id="openHint" class="muted" aria-live="polite" style="margin-left:0"></span>';
    $('tabs').parentNode.insertBefore(bar, $('tabs'));
    $('openProfilesBtn').addEventListener('click', openProfiles);
  }

  function renderOpenBar() {
    ensureOpenBar();
    const list = problemClients();
    const btn = $('openProfilesBtn');
    btn.textContent = `Open client profiles (${list.length})`;
    btn.disabled = !list.length;
    btn.style.opacity = list.length ? '' : '.5';
    btn.style.cursor = list.length ? '' : 'not-allowed';
    $('openHint').textContent = state.rnFilter.size
      ? `Includes Missing Auth, Outside Range, Partial Units, and RN carelogs for ${state.rnFilter.size} selected caregiver${state.rnFilter.size > 1 ? 's' : ''}.`
      : 'Includes Missing Auth, Outside Range, and Partial Units. Select caregivers on the RN tab to include their RN carelogs.';
  }

  function openProfiles() {
    const list = problemClients();
    let blocked = 0;
    list.forEach(c => {
      const w = window.open(`${WELLSKY}/clients/${c.id}/`, '_blank');
      if (w) { try { w.opener = null; } catch (e) {} } else blocked++;
    });
    $('openHint').textContent = blocked
      ? `${blocked} of ${list.length} tabs were blocked. Allow pop-ups for this site in your browser, then click again.`
      : `Opened ${list.length} client profile${list.length > 1 ? 's' : ''}.`;
  }

  function renderSummary(d) {
    $('summary').innerHTML = [
      [d.total, 'Carelogs on page'], [d.billable, 'Billable carelogs'],
      [d.rn.length, 'RN auth carelogs'], [d.outside.length, 'Outside auth range'], [d.missing.length, 'Missing auth'], [d.partial.length, 'Partial units']
    ].map(([n, l]) => `<div class="stat"><b>${n}</b><span>${l}</span></div>`).join('');
    $('c-rn').textContent = d.rn.length; $('c-outside').textContent = d.outside.length;
    $('c-missing').textContent = d.missing.length; $('c-partial').textContent = d.partial.length;
    const w = $('warn');
    if (d.withAuth && d.enriched < d.withAuth) {
      w.classList.remove('hidden');
      w.innerHTML = d.enriched === 0
        ? '<strong>Auth details not included.</strong> RN Carelogs, Outside Range, and Partial Units need each auth\'s date range and rate, which the Billing page only loads on hover. Use the helper on the start screen to copy the HTML with auth details. Missing Auth is complete.'
        : `<strong>Auth details missing for ${d.withAuth - d.enriched} of ${d.withAuth} carelogs.</strong> Those carelogs couldn't be checked for RN, range, or partial unit issues.`;
    } else w.classList.add('hidden');
  }

  function renderFilters() {
    const wrap = $('filterWrap');
    if (state.tab !== 'rn' || !state.data.rn.length) { wrap.innerHTML = ''; return; }
    const counts = {};
    state.data.rn.forEach(r => { counts[r.caregiver] = (counts[r.caregiver] || 0) + 1; });
    const names = Object.keys(counts).sort();
    wrap.innerHTML = '<div class="label">Filter by caregiver (select one or more)</div>' +
      `<button type="button" class="chip ${state.rnFilter.size ? '' : 'on'}" data-name="">All <small>${state.data.rn.length}</small></button>` +
      names.map(n => `<button type="button" class="chip ${state.rnFilter.has(n) ? 'on' : ''}" data-name="${esc(n)}" aria-pressed="${state.rnFilter.has(n)}">${esc(n)} <small>${counts[n]}</small></button>`).join('');
  }

  function renderTable() {
    const d = state.data; let cols, list;
    if (state.tab === 'rn') {
      list = state.rnFilter.size ? d.rn.filter(r => state.rnFilter.has(r.caregiver)) : d.rn;
      cols = [['Clock In Date', r => fmt(r.date)], ['Client Name', r => r.client], ['Caregiver Name', r => r.caregiver], ['Auth Rate', r => r.rateName]];
    } else if (state.tab === 'outside') {
      list = d.outside;
      cols = [['Clock In Date', r => fmt(r.date)], ['Client Name', r => r.client], ['Caregiver Name', r => r.caregiver], ['Start Date', r => fmt(r.aStart)], ['End Date', r => fmt(r.aEnd)]];
    } else if (state.tab === 'partial') {
      list = d.partial;
      cols = [['Clock In', r => fmt(r.date) + ' ' + r.time], ['Client Name', r => r.client], ['Caregiver Name', r => r.caregiver], ['Auth Rate', r => r.rateName], ['Hours Billed', r => String(+r.hours.toFixed(3))], ['Required', r => r.rule]];
    } else {
      list = d.missing;
      cols = [['Client Name', r => r.client], ['Caregiver Name', r => r.caregiver], ['Clock In', r => fmt(r.date) + ' ' + r.time]];
    }
    const head = '<thead><tr>' + cols.map(c => `<th>${c[0]}</th>`).join('') + '</tr></thead>';
    const body = list.length
      ? list.map(r => '<tr>' + cols.map(c => `<td>${esc(c[1](r) || '')}</td>`).join('') + '</tr>').join('')
      : `<tr><td class="empty" colspan="${cols.length}">No carelogs in this section.</td></tr>`;
    $('table').innerHTML = head + '<tbody>' + body + '</tbody>';
  }

  function render() {
    document.querySelectorAll('#tabs button').forEach(b => b.classList.toggle('active', b.dataset.tab === state.tab));
    renderOpenBar(); renderFilters(); renderTable();
  }

  // ---------- Events ----------
  $('runBtn').addEventListener('click', () => {
    const html = $('htmlInput').value; const msg = $('inputMsg'); msg.textContent = '';
    if (!html.trim()) { msg.textContent = 'Paste the Billing page HTML first.'; return; }
    let rows;
    try { rows = parseBilling(html); } catch (e) { msg.textContent = 'Could not read that HTML.'; return; }
    if (!rows.length) { msg.textContent = 'No carelogs found. Make sure you copied the full Billing page HTML.'; return; }
    state.data = buildReport(rows); state.tab = 'rn'; state.rnFilter.clear();
    renderSummary(state.data); render();
    $('inputView').classList.add('hidden'); $('reportView').classList.remove('hidden'); $('resetBtn').classList.remove('hidden');
  });
  $('resetBtn').addEventListener('click', () => {
    $('htmlInput').value = ''; state.data = null;
    $('reportView').classList.add('hidden'); $('resetBtn').classList.add('hidden'); $('inputView').classList.remove('hidden');
  });
  $('tabs').addEventListener('click', e => { const b = e.target.closest('button'); if (b) { state.tab = b.dataset.tab; render(); } });
  $('filterWrap').addEventListener('click', e => {
    const b = e.target.closest('.chip'); if (!b) return;
    const n = b.dataset.name;
    if (!n) state.rnFilter.clear(); else if (state.rnFilter.has(n)) state.rnFilter.delete(n); else state.rnFilter.add(n);
    render();
  });
  $('copyHelper').addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(HELPER); $('helperMsg').textContent = 'Helper copied.'; }
    catch (e) { $('helperMsg').textContent = 'Copy failed. Your browser blocked clipboard access.'; }
  });
})();
