/* TimeMachine run.js - the capture. Asks WellSky (through io), turns the answers into rows.
   io = { read(path, timeoutMs), extract(path, timeoutMs), progress(fraction, text), stopped() }
   read and extract always RESOLVE: { status, text | data, err? }.  status 0 = no answer. */

TM.delay = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };

/* runs worker(item) over items, n at a time; ctl = { stop(), tick(done), fail(error, item) } */
TM.pool = function (items, n, worker, ctl) {
  return new Promise(function (resolve) {
    var i = 0, active = 0, done = 0, total = items.length;
    function launch() {
      while (active < n && i < total && !ctl.stop()) {
        (function (item) {
          var p;
          active++;
          try { p = Promise.resolve(worker(item)); } catch (e) { p = Promise.reject(e); }
          p.then(null, function (e) { ctl.fail(e, item); }).then(function () { active--; done++; ctl.tick(done); launch(); });
        })(items[i++]);
      }
      if (active === 0 && (i >= total || ctl.stop())) { resolve(); }
    }
    launch();
  });
};

TM.listPath = function (base, cols, start, len) {
  var q = [['draw', '1'], ['sEcho', '1'], ['start', String(start)], ['length', String(len)], ['iDisplayStart', String(start)], ['iDisplayLength', String(len)],
    ['iColumns', String(cols.length)], ['sColumns', ''], ['search[value]', ''], ['search[regex]', 'false'], ['sSearch', '']], i;
  for (i = 0; i < cols.length; i++) {
    q.push(['mDataProp_' + i, cols[i]], ['columns[' + i + '][data]', cols[i]], ['columns[' + i + '][name]', ''], ['columns[' + i + '][searchable]', 'true'],
      ['columns[' + i + '][orderable]', 'true'], ['columns[' + i + '][search][value]', ''], ['columns[' + i + '][search][regex]', 'false']);
  }
  q.push(['status_filter', ''], ['tags_filter', ''], ['employment_screening_filter', ''], ['column_filters', '']);
  return base + '?' + q.map(function (p) { return encodeURIComponent(p[0]) + '=' + encodeURIComponent(p[1]); }).join('&');
};
TM.ymdhm = function (t) { return '' + t.y + TM.pad2(t.mo) + TM.pad2(t.d) + TM.pad2(t.hh) + TM.pad2(t.mi); };
TM.WORKED = { COMPLETED: 1, MISSED_CLOCK_OUT: 1, IN_PROGRESS: 1 };

TM.capture = function (io, opts) {
  opts = opts || {};
  var S = TM.SETTINGS, quick = !!opts.quick, t0 = Date.now(), runDate = opts.runDate || new Date(), nowWall = TM.nowWallMs(runDate);
  var range = TM.weekRange(runDate), weeks = quick ? [0] : range.weeks;
  var log = [], flagCounts = {}, flagOrder = [], fatal = '', consec = 0, requests = 0, failures = 0, midnightFixes = 0, phaseBase = 0, weeksOk = 0;
  var D = { clients: [], caregivers: [], tiles: [], carelog: {}, shiftForm: {}, tasks: {}, taskDays: {}, clientExtra: {}, cgExtra: {},
    refBill: {}, clientBill: {}, clientSpecific: {}, unverified: {}, pay: {}, quickClients: null, quickCgs: null };
  var WEIGHT = { lists: 2, weekly: 8, contacts: 14, carelog: 20, daily: 12, shifts: 38, ratesA: 1, ratesB: 2, ratesC: 2, ratesD: 1 };

  function note(level, msg) { if (log.length < 3000) { log.push({ time: Date.now() - t0, level: level, msg: msg }); } }
  function flagText(text, id) {
    if (!flagCounts[text]) { flagCounts[text] = { n: 0, ex: [] }; flagOrder.push(text); }
    flagCounts[text].n++;
    if (id && flagCounts[text].ex.length < 5) { flagCounts[text].ex.push(id); }
  }
  function stopped() { return !!fatal || io.stopped(); }

  function request(kind, path, timeoutMs) {
    var tries = 0, e, ask = kind === 'extract' ? io.extract : io.read;
    function attempt() {
      if (stopped()) { return Promise.reject({ stopped: true }); }
      tries++; requests++;
      return ask.call(io, path, timeoutMs || S.timeoutMs).then(function (r) {
        if (r.status === 401 || r.status === 403) { e = new Error('WellSky refused a request (HTTP ' + r.status + '). You may have been logged out.'); e.fatal = true; throw e; }
        if (r.status === -1) { e = new Error('the bookmarklet refused a path that TimeMachine asked for (' + (r.err || 'not allowed') + ')'); e.fatal = true; throw e; }
        if (r.status === 0 || r.status >= 500) {
          if (tries <= S.retries) { return TM.delay(opts.retryDelayMs === undefined ? 1500 * tries : opts.retryDelayMs).then(attempt); }
          throw new Error('HTTP ' + r.status + (r.err ? ' (' + r.err + ')' : ''));
        }
        if (r.status >= 400) { throw new Error('HTTP ' + r.status); }
        consec = 0;
        return r;
      });
    }
    return attempt();
  }

  function runPhase(key, label, items, worker, par) {
    var w = WEIGHT[key], base = phaseBase, total = items.length;
    phaseBase += w;
    if (!total || stopped()) { return Promise.resolve(); }
    io.progress(base / 100, label + ': 0 of ' + TM.fmtNum(total));
    return TM.pool(items, par || S.parallel, worker, {
      stop: stopped,
      tick: function (done) { io.progress((base + w * done / total) / 100, label + ': ' + TM.fmtNum(done) + ' of ' + TM.fmtNum(total)); },
      fail: function (e, item) {
        if (e && e.stopped) { return; }
        failures++; consec++;
        var msg = (e && e.message) ? e.message : String(e);
        if (e && e.fatal) { fatal = msg; }
        else if (consec >= S.maxFailsInARow) { fatal = 'Too many requests failed in a row (last: ' + msg + ')'; }
        else { flagText(label + ' failed: ' + msg, ''); }
      }
    });
  }

  /* ---------- 1. the two lists ---------- */
  function loadList(kind) {
    var cols = kind === 'clients' ? TM.CLIENT_LIST_COLS : TM.CAREGIVER_LIST_COLS, rows = [], pages = 0;
    function next() {
      return request('read', TM.listPath('/' + kind + '/json', cols, rows.length, 100)).then(function (r) {
        var p = TM.parseList(r.text, cols);
        if (!p.ok) { throw new Error('the ' + kind + ' list was not understood'); }
        rows = rows.concat(p.rows); pages++;
        if (!p.rows.length || (p.total !== null && rows.length >= p.total) || pages > 20) { return rows; }
        return next();
      });
    }
    return next();
  }
  function phaseLists() {
    return runPhase('lists', 'Reading the client and caregiver lists', ['clients', 'caregivers'], function (kind) {
      return loadList(kind).then(function (rows) {
        var seen = {};
        if (kind === 'clients') { D.clients = rows.map(TM.clientFromRow).filter(function (c) { if (!c.clientId || seen[c.clientId]) { return false; } seen[c.clientId] = 1; return true; }); }
        else { D.caregivers = rows.map(TM.caregiverFromRow).filter(function (c) { if (!c.caregiverId || seen[c.caregiverId]) { return false; } seen[c.caregiverId] = 1; return true; }); }
        note('info', 'Read ' + (kind === 'clients' ? D.clients.length : D.caregivers.length) + ' active ' + kind + '.');
      });
    }, 2).then(function () {
      if (!stopped() && !D.clients.length && !D.caregivers.length) { fatal = 'The client and caregiver lists could not be read.'; }
    });
  }

  /* ---------- 2. the weekly schedule ---------- */
  function phaseWeekly() {
    return runPhase('weekly', 'Reading the weekly schedule', weeks, function (w) {
      return request('read', '/dashboard/live/weekly/?weeks=' + w + '&reloading=true', S.weeklyTimeoutMs).then(function (r) {
        var p = TM.parseWeekly(r.text, w);
        if (!p.rows) { throw new Error('week ' + w + ' had no client rows (page not understood)'); }
        D.tiles = D.tiles.concat(p.tiles); weeksOk++;
      });
    }, 1).then(function () {
      var seen = {}, before = D.tiles.length, ids = [];
      if (stopped()) { return; }
      D.tiles = D.tiles.filter(function (t) {
        var k = t.type + '|' + t.id + '|' + (t.start ? t.start.iso + t.start.hh + t.start.mi : '');
        if (seen[k]) { return false; }
        seen[k] = 1; return true;
      });
      if (before !== D.tiles.length) { note('info', 'Dropped ' + (before - D.tiles.length) + ' duplicate tiles.'); }
      if (weeksOk < weeks.length) { note('warn', 'Only ' + weeksOk + ' of ' + weeks.length + ' weeks could be read.'); }
      if (!D.tiles.length) { fatal = 'The weekly schedule could not be read.'; return; }
      if (quick) {
        D.tiles.forEach(function (t) { if (ids.indexOf(t.clientId) < 0 && ids.length < 5) { ids.push(t.clientId); } });
        D.tiles = D.tiles.filter(function (t) { return ids.indexOf(t.clientId) >= 0; });
        D.quickClients = {}; D.quickCgs = {}; ids.forEach(function (c) { D.quickClients[c] = 1; });
        D.tiles.forEach(function (t) { if (t.cgId) { D.quickCgs[t.cgId] = 1; } });
        note('info', 'QUICK TEST: current week only, ' + ids.length + ' clients.');
      }
      note('info', 'Read ' + D.tiles.length + ' schedule tiles.');
    });
  }

  /* ---------- 3. contacts: address, email, date of birth ---------- */
  function phaseContacts() {
    var items = [];
    D.clients.forEach(function (c) { if (!D.quickClients || D.quickClients[c.clientId]) { items.push({ k: 'page', id: c.clientId }, { k: 'dob', id: c.clientId }); } });
    D.caregivers.forEach(function (g) { if (!D.quickCgs || D.quickCgs[g.caregiverId]) { items.push({ k: 'cg', id: g.caregiverId }); } });
    return runPhase('contacts', 'Reading client and caregiver details', items, function (it) {
      var path = it.k === 'cg' ? '/caregivers/' + it.id + '/' : (it.k === 'dob' ? '/clients/' + it.id + '/assessment/' : '/clients/' + it.id + '/');
      return request('extract', path).then(function (r) {
        if (!r.data) { throw new Error('details page ' + it.k + ' was not understood'); }
        if (it.k === 'cg') { D.cgExtra[it.id] = r.data; }
        else { D.clientExtra[it.id] = D.clientExtra[it.id] || {}; if (it.k === 'dob') { D.clientExtra[it.id].dob = r.data.dob || ''; } else { D.clientExtra[it.id].page = r.data; } }
      });
    });
  }

  /* ---------- 4. past visits: the carelog form ---------- */
  function phaseCarelogs() {
    var seen = {}, items = [];
    D.tiles.forEach(function (t) { if (t.type === 'care_log' && t.carelogId && !seen[t.carelogId]) { seen[t.carelogId] = 1; items.push(t.carelogId); } });
    return runPhase('carelog', 'Reading visit details', items, function (id) {
      return request('read', '/carelogs/edit-carelog/' + id + '/?_=' + Date.now()).then(function (r) {
        var p = TM.parseCarelog(r.text);
        if (!p) { throw new Error('visit form was not understood'); }
        D.carelog[id] = p;
      });
    });
  }

  /* ---------- 5. past visits: tasks from the daily care log (one request per client and day) ---------- */
  function phaseDaily() {
    var groups = {}, items = [];
    D.tiles.forEach(function (t) {
      if (t.type !== 'care_log' || !TM.WORKED[t.rawClass] || !t.start) { return; }
      var k = t.clientId + '|' + t.start.iso;
      if (!groups[k]) { groups[k] = { client: t.clientId, iso: t.start.iso, tiles: [] }; items.push(groups[k]); }
      groups[k].tiles.push(t);
    });
    return runPhase('daily', 'Reading task logs', items, function (g) {
      return request('read', '/agency/ajax-patient-daily-logs/' + g.client + '/?date=' + encodeURIComponent(TM.mdyOfIso(g.iso)) + '&_=' + Date.now()).then(function (r) {
        var blocks = TM.parseDailyLog(r.text);
        g.tiles.forEach(function (t) {
          var hit = null, i;
          for (i = 0; i < blocks.length; i++) { if (blocks[i].ids[t.carelogId]) { hit = blocks[i]; break; } }
          if (!hit && g.tiles.length === 1 && blocks.length === 1) { hit = blocks[0]; flagText('task block matched by position (no visit id in it)', t.carelogId); }
          D.tasks[t.carelogId] = hit ? hit.tasks : null;
        });
        D.taskDays[g.client + '|' + g.iso] = true;
      });
    });
  }

  /* ---------- 6. every shift's form (once per shift id): rates, recurrence, planned tasks ---------- */
  function phaseShifts() {
    var seen = {}, items = [];
    D.tiles.forEach(function (t) {
      var id = t.type === 'shift' ? t.id : t.shiftId;
      if (!id || seen[id]) { return; }
      seen[id] = 1;
      if (!t.start || !t.end) { flagText('shift details skipped: tile has no start or end time', id); return; }
      items.push({ id: id, client: t.clientId, start: t.start, end: t.end });
    });
    return runPhase('shifts', 'Reading shift details', items, function (it) {
      return request('read', '/scheduling/edit-shift/' + it.client + '/' + it.id + '/?start=' + TM.ymdhm(it.start) + '&end=' + TM.ymdhm(it.end) + '&_=' + Date.now()).then(function (r) {
        var p = TM.parseShiftForm(r.text);
        if (!p) { throw new Error('shift form was not understood'); }
        D.shiftForm[it.id] = p;
      });
    });
  }

  /* ---------- 7. rate amounts for shifts that have no carelog (the rate-policy lookup) ---------- */
  function plan(t, f, kind) {
    var type = kind === 'bill' ? f.billType : f.payType, custom = TM.customAmount(kind === 'bill' ? f.billCustom : f.payCustom), name = kind === 'bill' ? f.billRateName : f.payRateName;
    if (kind === 'pay' && !t.cgId) { return { mode: 'open' }; }
    if (custom) { return { mode: 'custom', amount: custom }; }
    if (type === '4') { return { mode: 'none' }; }
    if (!type) { return { mode: 'unknown' }; }
    if (!name) { return { mode: 'noname' }; }
    return { mode: 'lookup', name: name };
  }
  function lookup(client, iso, cg) {
    return request('read', '/scheduling/fetch-iris-rates-policy/?_from=' + encodeURIComponent(TM.mdyOfIso(iso)) + '&client_id=' + client + (cg ? '&caregiver_id=' + cg : '') + '&_=' + Date.now()).then(function (r) {
      var p = TM.parsePolicies(r.text);
      if (!p) { throw new Error('rate lookup was not understood'); }
      return p;
    });
  }
  function phaseRates() {
    var needBill = [], needPay = [], byClient = {}, payBy = {}, refClient = '', refDates = [];
    D.tiles.forEach(function (t) {
      var f = t.type === 'shift' && t.start ? D.shiftForm[t.id] : null;
      if (!f) { return; }
      if (plan(t, f, 'bill').mode === 'lookup') { needBill.push(t); }
      if (plan(t, f, 'pay').mode === 'lookup') { needPay.push(t); }
    });
    if (needBill.length) { refClient = needBill[0].clientId; }
    refDates = TM.uniq(needBill.map(function (t) { return t.start.iso; })).sort();
    needBill.forEach(function (t) { (byClient[t.clientId] = byClient[t.clientId] || []).push(t.start.iso); });
    needPay.forEach(function (t) { (payBy[t.cgId] = payBy[t.cgId] || []).push({ date: t.start.iso, client: t.clientId }); });

    return runPhase('ratesA', 'Looking up bill rates', refDates, function (date) {
      return lookup(refClient, date, '').then(function (p) { D.refBill[date] = p.client; });
    }).then(function () {
      var vItems = Object.keys(byClient).filter(function (c) { return c !== refClient; }).map(function (c) { return { c: c, date: byClient[c].slice().sort()[0] }; });
      return runPhase('ratesB', 'Checking each client\'s rate list', vItems, function (v) {
        return lookup(v.c, v.date, '').then(function (p) {
          var ref = D.refBill[v.date];
          if (!ref) { D.unverified[v.c] = true; }
          else if (TM.policySignature(ref) !== TM.policySignature(p.client)) { D.clientSpecific[v.c] = true; D.clientBill[v.c] = {}; D.clientBill[v.c][v.date] = p.client; }
        }, function (e) { D.unverified[v.c] = true; throw e; });
      });
    }).then(function () {
      var items = [];
      Object.keys(D.clientSpecific).forEach(function (c) {
        TM.uniq(byClient[c]).forEach(function (date) { if (!D.clientBill[c][date]) { items.push({ kind: 'bill', c: c, date: date }); } });
      });
      Object.keys(payBy).forEach(function (g) {
        var a = payBy[g].slice().sort(function (x, y) { return x.date < y.date ? -1 : (x.date > y.date ? 1 : 0); }), first = a[0], last = a[a.length - 1];
        D.pay[g] = { dates: {}, constant: null, items: a };
        items.push({ kind: 'pay', g: g, c: first.client, date: first.date });
        if (last.date !== first.date) { items.push({ kind: 'pay', g: g, c: last.client, date: last.date }); }
      });
      return runPhase('ratesC', 'Looking up pay and client-specific rates', items, function (it) {
        return lookup(it.c, it.date, it.kind === 'pay' ? it.g : '').then(function (p) {
          if (it.kind === 'bill') { D.clientBill[it.c][it.date] = p.client; } else { D.pay[it.g].dates[it.date] = p.caregiver; }
        });
      });
    }).then(function () {
      var items = [];
      Object.keys(D.pay).forEach(function (g) {
        var P = D.pay[g], a = P.items, first = a[0].date, last = a[a.length - 1].date, f = P.dates[first], l = P.dates[last];
        if (f && l && TM.policySignature(f) === TM.policySignature(l)) { P.constant = f; return; }
        if (!f || !l) { return; }
        TM.uniq(a.map(function (x) { return x.date; })).forEach(function (d) {
          if (!P.dates[d]) { items.push({ g: g, c: a.filter(function (x) { return x.date === d; })[0].client, date: d }); }
        });
      });
      return runPhase('ratesD', 'Looking up changing pay rates', items, function (it) {
        return lookup(it.c, it.date, it.g).then(function (p) { D.pay[it.g].dates[it.date] = p.caregiver; });
      });
    }).then(function () {
      var nSpec = Object.keys(D.clientSpecific).length;
      if (nSpec) { note('info', nSpec + ' client(s) have their own rate list; those were looked up date by date.'); }
    });
  }

  /* ---------- rows ---------- */
  function weekSerial(w) {
    var s = range.start;
    return TM.excelSerial(s.getFullYear(), s.getMonth() + 1, s.getDate() + 7 * (w + 1), 0, 0, 0);
  }
  function build(reason) {
    var cById = {}, gById = {}, clientRows, cgRows, shiftRows, info = [], counts, flagRows = 0, k;
    D.clients.forEach(function (c) { cById[c.clientId] = c; });
    D.caregivers.forEach(function (g) { gById[g.caregiverId] = g; });

    shiftRows = D.tiles.map(function (t) {
      var flags = [], row, st, startS, endS, fx, cl, sf, pl, list, pa, iso, src = [], tasks, c, g, i, ts = { Completed: [], 'Not Completed': [], 'Not Marked': [] };
      function fl(text) { flags.push(text); flagText(text, t.shiftId || t.id); }
      c = cById[t.clientId]; g = t.cgId ? gById[t.cgId] : null;
      if (!c && !D.quickClients) { fl('client is not on the active client list'); }
      startS = TM.serialOfTile(t.start); endS = TM.serialOfTile(t.end);
      fx = TM.fixEndSerial(startS, endS); if (fx.fixed) { midnightFixes++; }
      st = t.start ? TM.statusOf(t.rawClass, t.start.wallMs, nowWall) : { status: 'Unknown', flag: 'tile has no start time' };
      if (st.flag) { fl(st.flag); }
      row = { week: weekSerial(t.week), client: c ? c.name : t.rowName, clientId: t.clientId, caregiver: g ? g.name : t.cgName, caregiverId: t.cgId,
        start: startS, end: fx.serial, status: st.status, rawStatus: t.rawClass, carelogId: t.carelogId, shiftId: t.shiftId };
      if (t.cgId && !g && !D.quickCgs) { fl('caregiver is not on the active caregiver list'); }
      sf = t.shiftId ? D.shiftForm[t.shiftId] : null; iso = t.start ? t.start.iso : '';

      if (t.type === 'care_log') {
        cl = D.carelog[t.carelogId];
        if (!cl) { fl('visit details could not be read'); }
        else {
          if (TM.WORKED[t.rawClass] && cl.dateStart && cl.timeStart) {
            row.clockIn = TM.serialOfMdy(cl.dateStart, cl.timeStart);
            if (cl.dateEnd && cl.timeEnd) { var co = TM.fixEndSerial(row.clockIn, TM.serialOfMdy(cl.dateEnd, cl.timeEnd)); row.clockOut = co.serial; if (co.fixed) { midnightFixes++; } }
          }
          row.billMethod = TM.methodName(cl.billMethod, 'bill'); row.billRate = TM.customAmount(cl.billAmount);
          row.payMethod = TM.methodName(cl.payMethod, 'pay'); row.payRate = TM.customAmount(cl.payAmount); src.push('Bill and pay: carelog');
        }
        if (sf) { row.billRateName = sf.billRateName; row.payRateName = sf.payRateName; }
        if (TM.WORKED[t.rawClass]) {
          tasks = D.tasks[t.carelogId];
          if (tasks) { tasks.forEach(function (x) { if (x.flag) { fl(x.flag); } (ts[x.state] || (ts[x.state] = [])).push(x.title); }); }
          else if (D.taskDays[t.clientId + '|' + iso]) { fl('no task block for this visit in the daily care log'); }
          else { fl('tasks could not be read'); }
          row.tasksDone = ts.Completed.join('; '); row.tasksNot = ts['Not Completed'].join('; '); row.tasksNotMarked = ts['Not Marked'].join('; ');
        }
      } else {
        if (!sf) { fl('shift details could not be read'); }
        else {
          row.tasksToDo = sf.tasks.join('; ');
          row.billMethod = TM.methodName(sf.billType, 'bill'); row.payMethod = TM.methodName(sf.payType, 'pay'); row.billRateName = sf.billRateName; row.payRateName = sf.payRateName;
          pl = plan(t, sf, 'bill');
          if (pl.mode === 'custom') { row.billRate = pl.amount; src.push('Bill: custom amount on the shift'); }
          else if (pl.mode === 'none') { src.push('Bill: not billable'); }
          else if (pl.mode === 'lookup') {
            list = D.clientSpecific[t.clientId] ? (D.clientBill[t.clientId] || {})[iso] : D.refBill[iso];
            if (!list) { fl('bill rate lookup unavailable for this date'); }
            else { pa = TM.policyAmount(list, pl.name); row.billRate = pa.amount; if (pa.note) { fl('bill rate: ' + pa.note); } else { src.push('Bill: rate lookup'); } if (D.unverified[t.clientId]) { fl('client rate list was not verified'); } }
          } else if (pl.mode === 'noname') { fl('bill rate name not found on the shift form'); }
          pl = plan(t, sf, 'pay');
          if (pl.mode === 'custom') { row.payRate = pl.amount; src.push('Pay: custom amount on the shift'); }
          else if (pl.mode === 'none') { src.push('Pay: not payable'); }
          else if (pl.mode === 'lookup') {
            list = D.pay[t.cgId] ? (D.pay[t.cgId].dates[iso] || D.pay[t.cgId].constant) : null;
            if (!list) { fl('pay rate lookup unavailable for this date'); }
            else { pa = TM.policyAmount(list, pl.name); row.payRate = pa.amount; if (pa.note) { fl('pay rate: ' + pa.note); } else { src.push('Pay: rate lookup'); } }
          } else if (pl.mode === 'noname') { fl('pay rate name not found on the shift form'); }
        }
      }
      row.rateSource = src.join('; ');
      if (!t.shiftId) { row.recurrence = 'N/A (no linked shift)'; if (t.type === 'care_log') { fl('visit has no linked shift'); } }
      else if (sf) { row.recurrence = TM.recurrenceText({ frequency: sf.frequency, interval: sf.interval, until: sf.until, repeatBy: sf.repeatBy, dateMdy: t.start ? TM.mdyOfIso(t.start.iso) : sf.dateMdy }); }
      else if (t.type === 'care_log') { fl('recurrence unknown (shift details could not be read)'); }
      row.flags = flags.join('; ');
      if (flags.length) { flagRows++; }
      return row;
    });
    shiftRows.sort(function (a, b) { return (a.start - b.start) || (a.client < b.client ? -1 : (a.client > b.client ? 1 : 0)) || (a.caregiver < b.caregiver ? -1 : 1); });

    clientRows = D.clients.filter(function (c) { return !D.quickClients || D.quickClients[c.clientId]; }).map(function (c) {
      var x = D.clientExtra[c.clientId] || {}, p = x.page || {}, a = TM.addressParts(p.street || [], p.cityLine || '');
      return { name: c.name, clientId: c.clientId, profileId: c.profileId, street: a.street, street2: a.street2, city: a.city || c.city, state: a.state, zip: a.zip,
        home: c.home, mobile: c.mobile, work: c.work, email: p.email || '', dob: x.dob ? TM.serialOfMdy(x.dob) : '', location: c.location, branch: TM.branchOf(c.location) };
    });
    cgRows = D.caregivers.filter(function (g) { return !D.quickCgs || D.quickCgs[g.caregiverId]; }).map(function (g) {
      var p = D.cgExtra[g.caregiverId] || {}, a = TM.addressParts(p.street || [], p.cityLine || '');
      return { name: g.name, caregiverId: g.caregiverId, profileId: g.profileId, street: a.street, street2: a.street2, city: a.city || g.city, state: a.state, zip: a.zip,
        mobile: g.mobile, home: g.home, work: g.work, email: g.email || p.email || '', location: g.location, branch: TM.branchOf(g.location) };
    });
    counts = { shifts: shiftRows.length, clients: clientRows.length, caregivers: cgRows.length };
    var noDob = clientRows.filter(function (c) { return c.dob === ''; }).length, noAddr = clientRows.filter(function (c) { return !c.street; }).length;
    if (!D.quickClients) { note('info', 'Clients without a date of birth: ' + noDob + '. Clients without a street address: ' + noAddr + '. Caregivers without a street address: ' + cgRows.filter(function (g) { return !g.street; }).length + '.'); }
    if (midnightFixes) { note('info', 'Midnight rule applied to ' + midnightFixes + ' end time(s): 12:00 AM the next day shown as 11:59:59 PM.'); }
    flagOrder.forEach(function (text) { var f = flagCounts[text]; note(/failed/.test(text) ? 'error' : 'warn', text + ' (' + f.n + ')' + (f.ex.length ? ' - for example id ' + f.ex.join(', ') : '')); });
    if (reason) { note('error', reason); }

    var fin = new Date(), status = reason ? 'PARTIAL - ' + reason : (quick ? 'Complete (QUICK TEST - not a full backup)' : 'Complete');
    info = [
      { k: 'Tool', v: 'WS TimeMachine ' + TM.VERSION }, { k: 'Status', v: status },
      { k: 'Run started', v: TM.isoOf(runDate) + ' ' + TM.pad2(runDate.getHours()) + ':' + TM.pad2(runDate.getMinutes()) },
      { k: 'Run finished', v: TM.isoOf(fin) + ' ' + TM.pad2(fin.getHours()) + ':' + TM.pad2(fin.getMinutes()) },
      { k: 'Duration', v: TM.formatDuration(Date.now() - t0) },
      { k: 'Schedule range', v: range.startMdy + ' - ' + range.endMdy + (quick ? ' (quick test: current week only)' : ' (previous week, this week, next 4 weeks)') },
      { k: 'Shifts (rows)', v: String(counts.shifts) }, { k: 'Clients', v: String(counts.clients) }, { k: 'Caregivers', v: String(counts.caregivers) },
      { k: 'Shifts with a flag', v: String(flagRows) + ' (see the Flags column and the Run Log)' },
      { k: 'Requests to WellSky', v: requests + ' (' + failures + ' failed)' },
      { k: 'Task icons', v: 'check = Completed, X = Not Completed, dash = Not Marked' },
      { k: 'Status rule', v: 'A shift whose start time has passed is a past visit; a start in the future is a future shift.' },
      { k: 'Midnight rule', v: 'A visit ending at exactly 12:00 AM the next day is shown ending 11:59:59 PM; a visit starting at midnight is left as it is.' },
      { k: 'PRIVACY', v: 'This file contains client and caregiver information (PHI). Keep it on this computer. Never email it, upload it, or commit it to GitHub.' }
    ];
    var runLog = log.map(function (e) { return { time: TM.formatDuration(e.time), level: e.level, msg: e.msg }; });
    return { ok: !reason, partial: !!reason, reason: reason || '', quick: quick, counts: counts, info: info, shifts: shiftRows, clients: clientRows, caregivers: cgRows, log: runLog, runDate: runDate, flagRows: flagRows };
  }

  /* contacts first (small, and the most useful if WellSky is down), then visits, then the big shift pass */
  return phaseLists().then(phaseWeekly).then(phaseContacts).then(phaseCarelogs).then(phaseDaily).then(phaseShifts).then(phaseRates).then(function () {
    if (io.stopped() && !fatal) { return { cancelled: true }; }
    io.progress(1, 'Putting the backup together');
    return build(fatal);
  }, function (e) {
    note('error', 'Unexpected problem: ' + (e && e.message ? e.message : e));
    if (io.stopped()) { return { cancelled: true }; }
    return build(fatal || ('Unexpected problem: ' + (e && e.message ? e.message : e)));
  });
};

TM.buildWorkbook = function (res) {
  return TM.xlsx.build([
    { name: 'Snapshot Info', filter: false, cols: [{ key: 'k', title: 'Item', type: 'text', bold: true }, TM.INFO_COLS[1]], rows: res.info },
    { name: 'Shifts', cols: TM.SHIFT_COLS, rows: res.shifts },
    { name: 'Clients', cols: TM.CLIENT_COLS, rows: res.clients },
    { name: 'Caregivers', cols: TM.CAREGIVER_COLS, rows: res.caregivers },
    { name: 'Run Log', cols: TM.LOG_COLS, rows: res.log }
  ]);
};

TM.runSelfTest = function () {
  var bad = [];
  var t = function (name, got, want) { if (JSON.stringify(got) !== JSON.stringify(want)) { bad.push('run.js ' + name + ': got ' + JSON.stringify(got) + ', wanted ' + JSON.stringify(want)); } };
  try {
    var p = TM.listPath('/clients/json', ['a', 'b'], 100, 100);
    t('list path start', /[?&]start=100&length=100&/.test(p), true);
    t('list path columns', /mDataProp_1=b&columns%5B1%5D%5Bdata%5D=b/.test(p), true);
    t('ymdhm', TM.ymdhm({ y: 2026, mo: 12, d: 4, hh: 8, mi: 5 }), '202612040805');
    var order = [], ctl = { stop: function () { return false; }, tick: function () { }, fail: function () { } };
    TM.pool([1, 2, 3], 2, function (x) { order.push(x); return Promise.resolve(); }, ctl);
    t('pool starts work at once', order.length, 2);
  } catch (e) { bad.push('run.js crashed in its self-check: ' + e); }
  return bad;
};
TM.SELF.push(TM.runSelfTest);
TM_LOADED.push('run.js');
