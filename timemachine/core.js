/* TimeMachine core.js - settings, column lists and pure helpers (no DOM, no network).
   Loads first. No modules: files share the one global TM (and TM_LOADED). */
var TM_LOADED = [];
var TM = {};
TM.SELF = [];

TM.VERSION = '0.3.0';
TM.REQUIRED_FILES = ['core.js', 'bookmarklet.js', 'parse.js', 'xlsx.js', 'run.js', 'app.js', 'main.js'];
TM.MIN_BM_VERSION = 1;

TM.SETTINGS = {
  weeksBack: 1,          /* previous week */
  weeksAhead: 4,         /* next four weeks */
  parallel: 4,           /* requests at a time */
  weeklyTimeoutMs: 240000,
  timeoutMs: 90000,
  retries: 2,
  maxFailsInARow: 30,
  fileName: 'WS TimeMachine.xlsx',            /* one backup file, updated on every run */
  quickFileName: 'WS TimeMachine QUICK TEST.xlsx'
};
TM.UI = { title: 'WS TimeMachine', updateLabel: 'Update TimeMachine Backup', cancelLabel: 'Cancel' };

/* ---------- small helpers ---------- */
TM.pad2 = function (n) { return (n < 10 ? '0' : '') + n; };
TM.isoOf = function (d) { return d.getFullYear() + '-' + TM.pad2(d.getMonth() + 1) + '-' + TM.pad2(d.getDate()); };
TM.mdyOf = function (d) { return TM.pad2(d.getMonth() + 1) + '/' + TM.pad2(d.getDate()) + '/' + d.getFullYear(); };
TM.mdyOfIso = function (iso) { return iso.slice(5, 7) + '/' + iso.slice(8, 10) + '/' + iso.slice(0, 4); };
TM.norm = function (s) { return String(s == null ? '' : s).toLowerCase().replace(/\s+/g, ' ').trim(); };
TM.stripHtml = function (s) { return String(s == null ? '' : s).replace(/<[^>]*>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim(); };
TM.uniq = function (a) { var seen = {}, out = []; a.forEach(function (x) { var k = String(x); if (!seen[k]) { seen[k] = 1; out.push(x); } }); return out; };
TM.fmtNum = function (n) { return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ','); };
TM.formatDuration = function (ms) { var s = Math.round(ms / 1000), m = Math.floor(s / 60); return m < 1 ? s + ' s' : m + ' min ' + (s % 60) + ' s'; };
TM.DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
TM.branchOf = function (loc) { var l = String(loc || '').trim(); if (!l) { return ''; } return /^utah county$/i.test(l) ? 'Stonebridge South' : 'Stonebridge North'; };

/* ---------- the 6-week window: previous week, this week, next four (Sunday-Saturday) ---------- */
TM.weekRange = function (runDate) {
  var s = TM.SETTINGS;
  var sunThis = new Date(runDate.getFullYear(), runDate.getMonth(), runDate.getDate() - runDate.getDay());
  var start = new Date(sunThis.getFullYear(), sunThis.getMonth(), sunThis.getDate() - 7 * s.weeksBack);
  var totalWeeks = s.weeksBack + 1 + s.weeksAhead;
  var end = new Date(start.getFullYear(), start.getMonth(), start.getDate() + 7 * totalWeeks - 1);
  var weeks = [], days = [], i;
  for (i = -s.weeksBack; i <= s.weeksAhead; i++) { weeks.push(i); }
  for (i = 0; i < 7 * totalWeeks; i++) { days.push(TM.isoOf(new Date(start.getFullYear(), start.getMonth(), start.getDate() + i))); }
  return { start: start, end: end, startIso: TM.isoOf(start), endIso: TM.isoOf(end), startMdy: TM.mdyOf(start), endMdy: TM.mdyOf(end), weeks: weeks, days: days };
};

/* "2026-12-14 08:30:00-0700". WellSky tile clocks are the agency's local time, so the offset is
   ignored for "has it started yet" (wallMs); ms (offset applied) is kept for reference only. */
TM.parseTileTime = function (str) {
  var m = /^(\d{4})-(\d{2})-(\d{2})(?: |T)(\d{2}):(\d{2})(?::(\d{2}))?\s*([+-]\d{4})?$/.exec(String(str || '').trim());
  if (!m) { return null; }
  var y = +m[1], mo = +m[2], d = +m[3], hh = +m[4], mi = +m[5], ss = m[6] ? +m[6] : 0, ms;
  if (m[7]) {
    var sign = m[7].charAt(0) === '-' ? -1 : 1;
    ms = Date.UTC(y, mo - 1, d, hh, mi, ss) - sign * (+m[7].slice(1, 3) * 60 + +m[7].slice(3, 5)) * 60000;
  } else { ms = new Date(y, mo - 1, d, hh, mi, ss).getTime(); }
  return { y: y, mo: mo, d: d, hh: hh, mi: mi, ss: ss, iso: m[1] + '-' + m[2] + '-' + m[3], ms: ms, wallMs: Date.UTC(y, mo - 1, d, hh, mi, ss) };
};
TM.nowWallMs = function (d) { return Date.UTC(d.getFullYear(), d.getMonth(), d.getDate(), d.getHours(), d.getMinutes(), d.getSeconds()); };

/* Excel serial for a wall-clock date and time (no time zone, so no daylight-saving surprises) */
TM.excelSerial = function (y, mo, d, hh, mi, ss) {
  var days = Math.round((Date.UTC(y, mo - 1, d) - Date.UTC(1899, 11, 30)) / 86400000);
  return days + (((hh || 0) * 60 + (mi || 0)) * 60 + (ss || 0)) / 86400;
};
TM.serialOfTile = function (t) { return t ? TM.excelSerial(t.y, t.mo, t.d, t.hh, t.mi, t.ss) : ''; };
TM.serialOfMdy = function (mdy, time12) {
  var m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(String(mdy || '').trim());
  if (!m) { return ''; }
  var hh = 0, mi = 0, ss = 0;
  if (time12) {
    var t = /^(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([AaPp])\.?[Mm]\.?$/.exec(String(time12).trim());
    if (t) { hh = +t[1] % 12 + (/[Pp]/.test(t[4]) ? 12 : 0); mi = +t[2]; ss = t[3] ? +t[3] : 0; }
  }
  return TM.excelSerial(+m[3], +m[1], +m[2], hh, mi, ss);
};

/* Midnight rule (Aaron): a visit that starts on day X and ends at exactly 12:00 AM on day X+1 really
   ends at 11:59:59 PM on day X. A visit that STARTS at midnight is the second half of a split shift
   and is left alone. */
TM.fixEndSerial = function (startSerial, endSerial) {
  if (startSerial === '' || endSerial === '' || isNaN(startSerial) || isNaN(endSerial)) { return { serial: endSerial, fixed: false }; }
  var eps = 1e-7, startDay = Math.floor(startSerial + eps);
  if (Math.abs(endSerial - Math.round(endSerial)) < eps && Math.round(endSerial) === startDay + 1) { return { serial: startDay + 86399 / 86400, fixed: true }; }
  return { serial: endSerial, fixed: false };
};

/* ---------- status (Aaron's rules: past = start time has passed) ---------- */
TM.STATUS_OF_CLASS = {
  COMPLETED: 'Completed', MISSED_CLOCK_IN: 'Incomplete', MISSED_CLOCK_OUT: 'In Progress', IN_PROGRESS: 'In Progress',
  SCHEDULED: 'Scheduled', OPEN_SHIFT: 'Open', CANCELLED_BY_CLIENT: 'Cancelled by Client',
  CANCELLED_BY_CAREGIVER: 'Cancelled by Caregiver', CANCELLED_BY_OFFICE: 'Cancelled by Office'
};
TM.tileClass = function (classList) {
  var names = String(classList || '').split(/\s+/), i;
  for (i = 0; i < names.length; i++) { if (TM.STATUS_OF_CLASS.hasOwnProperty(names[i])) { return names[i]; } }
  return '';
};
/* startWallMs / nowWallMs are both wall-clock (see parseTileTime and nowWallMs) */
TM.statusOf = function (rawClass, startWallMs, nowWallMs) {
  var past = startWallMs <= nowWallMs, st = TM.STATUS_OF_CLASS[rawClass];
  if (!st) { return { status: 'Unknown', flag: 'unknown WellSky status "' + rawClass + '"' }; }
  if (rawClass === 'SCHEDULED' && past) { return { status: 'Incomplete', flag: 'still SCHEDULED after its start time (no clock in)' }; }
  if (rawClass === 'OPEN_SHIFT' && past) { return { status: 'Open', flag: 'open shift whose start has passed' }; }
  if ((rawClass === 'COMPLETED' || rawClass === 'MISSED_CLOCK_IN' || rawClass === 'MISSED_CLOCK_OUT' || rawClass === 'IN_PROGRESS') && !past) {
    return { status: st, flag: 'visit status on a shift that has not started yet' };
  }
  return { status: st, flag: '' };
};

/* ---------- rates ---------- */
TM.BILL_METHOD = { '1': 'Hourly', '2': 'Per Visit', '3': 'Live In', '4': 'Not Billable' };
TM.PAY_METHOD = { '1': 'Hourly', '2': 'Per Visit', '3': 'Live In', '4': 'Not Payable' };
TM.methodName = function (code, kind) {
  var c = String(code == null ? '' : code), map = kind === 'pay' ? TM.PAY_METHOD : TM.BILL_METHOD;
  return map.hasOwnProperty(c) ? map[c] : (c ? 'Unknown (' + c + ')' : '');
};
TM.rateName = function (formText, label) {
  var m = new RegExp(label + ':\\s*([^$]{1,90}?)\\s*(?:Bill\\b|Pay\\b|\\$)', 'i').exec(String(formText || ''));
  return m ? m[1].trim() : '';
};
TM.policyAmount = function (list, name) {
  var n = TM.norm(name);
  if (!n) { return { amount: '', note: 'no rate name on the form' }; }
  var hits = (list || []).filter(function (p) { return TM.norm(p.name) === n; });
  if (hits.length !== 1) { return { amount: '', note: hits.length ? hits.length + ' policies share the rate name' : 'no policy with that rate name' }; }
  var a = parseFloat(hits[0].base_amount);
  return isNaN(a) ? { amount: '', note: 'policy amount is not a number' } : { amount: a, note: '' };
};
TM.customAmount = function (v) {
  var t = String(v == null ? '' : v).trim();
  if (!/^-?\d{1,6}(\.\d{1,4})?$/.test(t)) { return ''; }
  var a = parseFloat(t);
  return a > 0 ? a : '';
};

/* ---------- recurrence text (from the shift form) ---------- */
TM.recurrenceText = function (f) {
  var freq = String(f.frequency == null ? '' : f.frequency), n = parseInt(f.interval, 10) || 1;
  var until = f.until ? ' until ' + f.until : '';
  var dt = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(String(f.dateMdy || '')), dow = '', dom = 0, nth = 0;
  if (dt) { var dd = new Date(+dt[3], +dt[1] - 1, +dt[2]); dow = TM.DOW[dd.getDay()]; dom = dd.getDate(); nth = Math.ceil(dom / 7); }
  var ord = ['', '1st', '2nd', '3rd', '4th', '5th'];
  if (freq === '10') { return 'N/A (single instance)'; }
  if (freq === '3') { return 'Daily, every ' + (n === 1 ? 'day' : n + ' days') + until; }
  if (freq === '2') { return 'Weekly' + (dow ? ' on ' + dow : '') + ', every ' + (n === 1 ? 'week' : n + ' weeks') + until; }
  if (freq === '1') {
    var by = String(f.repeatBy) === '1' && dow ? 'the ' + ord[nth] + ' ' + dow : (dom ? 'day ' + dom : 'the same day');
    return 'Monthly on ' + by + ', every ' + (n === 1 ? 'month' : n + ' months') + until;
  }
  return freq ? 'Unknown repeat code ' + freq : 'N/A (no repeat information)';
};

/* ---------- tasks (daily care log: the icon in the last cell of each task row) ---------- */
TM.taskState = function (iconSrc) {
  var m = /([A-Za-z0-9_-]+)\.(?:png|gif|svg|jpe?g)(?:\?|$)/i.exec(String(iconSrc || '')), base = m ? m[1].toLowerCase() : '';
  if (base === 'check') { return { state: 'Completed', flag: '' }; }
  if (base === 'no_check') { return { state: 'Not Completed', flag: '' }; }
  if (base === 'no_change') { return { state: 'Not Marked', flag: '' }; }   /* the dash icon */
  return { state: 'Unknown', flag: 'unknown task icon "' + base + '"' };
};

/* ---------- contact details ---------- */
TM.phone = function (raw) {
  var t = TM.stripHtml(raw);
  if (!t) { return ''; }
  var d = t.replace(/\D/g, ''), hasExt = /(^|[^a-z])(x|ext)\.?\s*\d/i.test(t);
  if (d.length === 11 && d.charAt(0) === '1') { d = d.slice(1); }
  if (d.length === 10 && !hasExt) { return d.slice(0, 3) + '-' + d.slice(3, 6) + '-' + d.slice(6); }
  return t;
};
TM.parseCityLine = function (line) {
  var m = /^(.+?),\s*([A-Za-z]{2})\s+(\d{5})(?:-(\d{4}))?$/.exec(String(line || '').replace(/\s+/g, ' ').trim());
  return m ? { city: m[1], state: m[2].toUpperCase(), zip: m[3] + (m[4] ? '-' + m[4] : '') } : { city: '', state: '', zip: '' };
};
TM.addressParts = function (streetLines, cityLine) {
  var lines = (streetLines || []).map(function (s) { return String(s).replace(/\s+/g, ' ').trim(); }).filter(function (s) { return s; });
  var c = TM.parseCityLine(cityLine);
  return { street: lines[0] || '', street2: lines.slice(1).join(' '), city: c.city, state: c.state, zip: c.zip };
};

/* ---------- list columns (same names the WellSky pages send) ---------- */
TM.CLIENT_LIST_COLS = ['name', 'home', 'mobile', 'work', 'location', 'caregivers', 'city', 'primary-manager', 'secondary-manager', 'marketer', 'last-visited', 'family-login', 'community', 'deactivation-reason', 'profile-id'];
TM.CAREGIVER_LIST_COLS = ['caregiver', 'rating', 'email', 'mobile', 'location', 'home', 'city', 'work', 'job', 'clients', 'eligible-to-rehire', 'deactivation-reason', 'care-manager', 'profile-id', 'careacademy-status'];

/* ---------- workbook layout: one place for sheet names, column order and types ---------- */
TM.SHEETS = ['Snapshot Info', 'Shifts', 'Clients', 'Caregivers', 'Run Log'];
TM.SHIFT_COLS = [
  { key: 'week', title: 'Week Of', type: 'date' }, { key: 'client', title: 'Client', type: 'text' },
  { key: 'clientId', title: 'Client ID', type: 'text' }, { key: 'caregiver', title: 'Caregiver', type: 'text' },
  { key: 'caregiverId', title: 'Caregiver ID', type: 'text' }, { key: 'start', title: 'Start', type: 'datetime' },
  { key: 'end', title: 'End', type: 'datetime' }, { key: 'clockIn', title: 'Clock In', type: 'datetime' },
  { key: 'clockOut', title: 'Clock Out', type: 'datetime' }, { key: 'status', title: 'Status', type: 'text' },
  { key: 'rawStatus', title: 'WellSky Status', type: 'text' }, { key: 'billMethod', title: 'Bill Method', type: 'text' },
  { key: 'billRate', title: 'Bill Rate', type: 'money' }, { key: 'billRateName', title: 'Bill Rate Name', type: 'text' },
  { key: 'payMethod', title: 'Pay Method', type: 'text' }, { key: 'payRate', title: 'Pay Rate', type: 'money' },
  { key: 'payRateName', title: 'Pay Rate Name', type: 'text' }, { key: 'rateSource', title: 'Rate Source', type: 'text' },
  { key: 'tasksDone', title: 'Tasks Completed', type: 'text' }, { key: 'tasksNot', title: 'Tasks Not Completed', type: 'text' },
  { key: 'tasksNotMarked', title: 'Tasks Not Marked', type: 'text' }, { key: 'tasksToDo', title: 'Tasks To Complete', type: 'text' },
  { key: 'recurrence', title: 'Recurrence', type: 'text' }, { key: 'carelogId', title: 'Carelog ID', type: 'text' },
  { key: 'shiftId', title: 'Shift ID', type: 'text' }, { key: 'flags', title: 'Flags', type: 'text' }
];
TM.CLIENT_COLS = [
  { key: 'name', title: 'Client', type: 'text' }, { key: 'clientId', title: 'Client ID', type: 'text' },
  { key: 'profileId', title: 'Profile ID', type: 'text' }, { key: 'street', title: 'Street', type: 'text' },
  { key: 'street2', title: 'Street 2', type: 'text' }, { key: 'city', title: 'City', type: 'text' },
  { key: 'state', title: 'State', type: 'text' }, { key: 'zip', title: 'ZIP', type: 'text' },
  { key: 'home', title: 'Home Phone', type: 'text' }, { key: 'mobile', title: 'Mobile Phone', type: 'text' },
  { key: 'work', title: 'Work Phone', type: 'text' }, { key: 'email', title: 'Email', type: 'text' },
  { key: 'dob', title: 'Date of Birth', type: 'date' }, { key: 'location', title: 'Location', type: 'text' },
  { key: 'branch', title: 'Branch', type: 'text' }
];
TM.CAREGIVER_COLS = [
  { key: 'name', title: 'Caregiver', type: 'text' }, { key: 'caregiverId', title: 'Caregiver ID', type: 'text' },
  { key: 'profileId', title: 'Profile ID', type: 'text' }, { key: 'street', title: 'Street', type: 'text' },
  { key: 'street2', title: 'Street 2', type: 'text' }, { key: 'city', title: 'City', type: 'text' },
  { key: 'state', title: 'State', type: 'text' }, { key: 'zip', title: 'ZIP', type: 'text' },
  { key: 'mobile', title: 'Mobile Phone', type: 'text' }, { key: 'home', title: 'Home Phone', type: 'text' },
  { key: 'work', title: 'Work Phone', type: 'text' }, { key: 'email', title: 'Email', type: 'text' },
  { key: 'location', title: 'Location', type: 'text' }, { key: 'branch', title: 'Branch', type: 'text' }
];
TM.LOG_COLS = [{ key: 'time', title: 'Time', type: 'text' }, { key: 'level', title: 'Level', type: 'text' }, { key: 'msg', title: 'Message', type: 'text' }];
TM.INFO_COLS = [{ key: 'k', title: 'Item', type: 'text' }, { key: 'v', title: 'Value', type: 'text' }];

/* ---------- self-check (main.js runs every function in TM.SELF at start-up and names anything wrong) ---------- */
TM.selfTest = function () {
  var bad = [];
  var t = function (name, got, want) { if (JSON.stringify(got) !== JSON.stringify(want)) { bad.push('core.js ' + name + ': got ' + JSON.stringify(got) + ', wanted ' + JSON.stringify(want)); } };
  try {
    var r = TM.weekRange(new Date(2026, 11, 24, 12, 0));
    t('range start', r.startIso, '2026-12-13'); t('range end', r.endIso, '2027-01-23'); t('range days', r.days.length, 42);
    t('range weeks', r.weeks, [-1, 0, 1, 2, 3, 4]);
    t('range on a Sunday', TM.weekRange(new Date(2026, 11, 20, 9, 0)).startIso, '2026-12-13');
    t('range on a Saturday', TM.weekRange(new Date(2026, 11, 26, 23, 0)).endIso, '2027-01-23');
    var p = TM.parseTileTime('2026-12-14 08:30:00-0700');
    t('tile time iso', p.iso, '2026-12-14'); t('tile time ms', p.ms, Date.UTC(2026, 11, 14, 15, 30, 0));
    t('tile wall ms', p.wallMs, Date.UTC(2026, 11, 14, 8, 30, 0));
    t('tile wall ms ignores a wrong offset', TM.parseTileTime('2026-07-14 08:30:00-0700').wallMs, Date.UTC(2026, 6, 14, 8, 30, 0));
    t('now wall', TM.nowWallMs(new Date(2026, 11, 24, 17, 5, 9)), Date.UTC(2026, 11, 24, 17, 5, 9));
    t('serial', TM.serialOfTile(p), 46370 + 8.5 / 24);
    t('serial with seconds', TM.excelSerial(2026, 12, 14, 23, 59, 59), 46370 + 86399 / 86400);
    t('serial mdy', TM.serialOfMdy('04/08/1969'), 25301);
    t('serial mdy with time', TM.serialOfMdy('12/14/2026', '08:33 PM'), 46370 + (20 * 60 + 33) / 1440);
    t('serial mdy midnight', TM.serialOfMdy('12/22/2026', '12:00:00 AM'), 46378);
    t('serial mdy noon', TM.serialOfMdy('12/22/2026', '12:00:00 PM'), 46378.5);
    var s1 = 46370 + 8.5 / 24;
    t('midnight end fixed', TM.fixEndSerial(s1, 46371), { serial: 46370 + 86399 / 86400, fixed: true });
    t('midnight end fixed, late start', TM.fixEndSerial(46370 + 23.5 / 24, 46371).fixed, true);
    t('midnight both ends (24-hour)', TM.fixEndSerial(46370, 46371), { serial: 46370 + 86399 / 86400, fixed: true });
    t('part B left alone', TM.fixEndSerial(46371, 46371 + 1 / 24), { serial: 46371 + 1 / 24, fixed: false });
    t('same-day end left alone', TM.fixEndSerial(s1, 46370 + 10 / 24).fixed, false);
    t('end at 12:01 AM left alone', TM.fixEndSerial(s1, 46371 + 1 / 1440).fixed, false);
    t('two days later left alone', TM.fixEndSerial(s1, 46372).fixed, false);
    t('blank end left alone', TM.fixEndSerial(s1, ''), { serial: '', fixed: false });
    t('midnight end from carelog text', TM.fixEndSerial(TM.serialOfMdy('12/21/2026', '11:35 PM'), TM.serialOfMdy('12/22/2026', '12:00:00 AM')), { serial: 46377 + 86399 / 86400, fixed: true });
    var now = Date.UTC(2026, 11, 24, 17, 0, 0);
    t('status completed', TM.statusOf('COMPLETED', now - 3600000, now).status, 'Completed');
    t('status missed in', TM.statusOf('MISSED_CLOCK_IN', now - 3600000, now).status, 'Incomplete');
    t('status missed out', TM.statusOf('MISSED_CLOCK_OUT', now - 3600000, now).status, 'In Progress');
    t('status scheduled future', TM.statusOf('SCHEDULED', now + 3600000, now), { status: 'Scheduled', flag: '' });
    t('status scheduled past', TM.statusOf('SCHEDULED', now - 3600000, now).status, 'Incomplete');
    t('status open', TM.statusOf('OPEN_SHIFT', now + 3600000, now).status, 'Open');
    t('status cancelled', TM.statusOf('CANCELLED_BY_OFFICE', now - 3600000, now).status, 'Cancelled by Office');
    t('status unknown', TM.statusOf('WHATEVER', now, now).status, 'Unknown');
    t('tile class', TM.tileClass('_event SCHEDULED extra'), 'SCHEDULED');
    t('method', [TM.methodName('2', 'bill'), TM.methodName('4', 'bill'), TM.methodName('4', 'pay')], ['Per Visit', 'Not Billable', 'Not Payable']);
    t('rate name bill', TM.rateName('Bill Method: Per Visit Bill Rate: MCAID - T1021 HHA Bill Amount: $0.00 Pay Method: Hourly Pay Rate: Caregiver Hourly Pay Amount: $0.00', 'Bill Rate'), 'MCAID - T1021 HHA');
    t('rate name pay', TM.rateName('Bill Rate: MCAID - T1021 HHA Bill Amount: $0.00 Pay Method: Hourly Pay Rate: Caregiver Hourly Pay Amount: $0.00', 'Pay Rate'), 'Caregiver Hourly');
    var pol = [{ name: 'MCAID - T1021 HHA', base_amount: '79.96' }, { name: 'Dup', base_amount: '1' }, { name: 'dup', base_amount: '2' }];
    t('policy one', TM.policyAmount(pol, 'mcaid - t1021  hha'), { amount: 79.96, note: '' });
    t('policy none', TM.policyAmount(pol, 'Nope').amount, ''); t('policy two', TM.policyAmount(pol, 'DUP').amount, '');
    t('custom amount', [TM.customAmount(''), TM.customAmount('0.00'), TM.customAmount('21.50')], ['', '', 21.5]);
    t('recur single', TM.recurrenceText({ frequency: '10' }), 'N/A (single instance)');
    t('recur weekly', TM.recurrenceText({ frequency: '2', interval: '1', until: '02/02/2027', dateMdy: '12/28/2026' }), 'Weekly on Mon, every week until 02/02/2027');
    t('recur biweekly', TM.recurrenceText({ frequency: '2', interval: '2', dateMdy: '12/30/2026' }), 'Weekly on Wed, every 2 weeks');
    t('recur daily', TM.recurrenceText({ frequency: '3', interval: '1' }), 'Daily, every day');
    t('recur monthly dow', TM.recurrenceText({ frequency: '1', interval: '1', repeatBy: '1', dateMdy: '12/14/2026' }), 'Monthly on the 2nd Mon, every month');
    t('recur monthly dom', TM.recurrenceText({ frequency: '1', interval: '1', repeatBy: '0', dateMdy: '12/14/2026' }), 'Monthly on day 14, every month');
    t('task icons', [TM.taskState('/static/img/check.png').state, TM.taskState('x/no_check.gif?v=2').state, TM.taskState('no_change.png').state, TM.taskState('what.png').state], ['Completed', 'Not Completed', 'Not Marked', 'Unknown']);
    t('phone', [TM.phone('8015551234'), TM.phone('(801) 555-1234'), TM.phone('<a href="#">1-801-555-1234</a>'), TM.phone('801-555-1234 x5'), TM.phone('')], ['801-555-1234', '801-555-1234', '801-555-1234', '801-555-1234 x5', '']);
    t('city line', TM.parseCityLine('Orem, UT 84057'), { city: 'Orem', state: 'UT', zip: '84057' });
    t('city line zip4', TM.parseCityLine('Salt Lake City, ut 84101-1234').zip, '84101-1234');
    t('address', TM.addressParts(['123 N Main St', 'Apt 4'], 'Orem, UT 84057'), { street: '123 N Main St', street2: 'Apt 4', city: 'Orem', state: 'UT', zip: '84057' });
    t('branch', [TM.branchOf('Utah County'), TM.branchOf('Salt Lake County'), TM.branchOf('')], ['Stonebridge South', 'Stonebridge North', '']);
    t('mdy of iso', TM.mdyOfIso('2027-01-05'), '01/05/2027'); t('number format', TM.fmtNum(6329), '6,329');
    t('file name', TM.SETTINGS.fileName, 'WS TimeMachine.xlsx');
    t('button words', [TM.UI.updateLabel, TM.UI.cancelLabel], ['Update TimeMachine Backup', 'Cancel']);
    var keys = {};
    TM.SHIFT_COLS.concat(TM.CLIENT_COLS, TM.CAREGIVER_COLS, TM.LOG_COLS, TM.INFO_COLS).forEach(function (c) { if (!c.key || !c.title || !c.type) { bad.push('core.js column without key/title/type'); } });
    TM.SHIFT_COLS.forEach(function (c) { if (keys[c.key]) { bad.push('core.js duplicate shift column ' + c.key); } keys[c.key] = 1; });
  } catch (e) { bad.push('core.js crashed in its self-check: ' + e); }
  return bad;
};
TM.SELF.push(TM.selfTest);
TM_LOADED.push('core.js');
