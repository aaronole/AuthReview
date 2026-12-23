// SB Auth Review - WellSky Billing page version
// Same logic as the SB Auth Review Excel macro:
//   Skip "Not Billable" carelogs, then
//   Missing Auth  = no authorization on the carelog
//   Outside Range = clock-in date (date only) before auth start or after auth end
//   RN Carelogs   = carelogs billed to an RN EVAL auth (rate name contains "EVAL" or "T1001")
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

  const $ = id => document.getElementById(id);
  const state = { data: null, tab: 'rn', rnFilter: new Set() };

  // ---------- Helpers ----------
  const clean = s => (s || '').replace(/\s+/g, ' ').trim();
  const flipName = n => { const p = n.split(','); return p.length > 1 ? clean(p.slice(1).join(',')) + ' ' + clean(p[0]) : n; };
  const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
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
      const client = t ? flipName(
