/* TimeMachine csv.js - turns rows into CSV text (opens cleanly in Excel: UTF-8 with a byte-order mark, quoted where needed).
   Column types: text | date | datetime | money   (dates and times arrive as Excel-style serial numbers) */
TM.csv = {};

TM.csv.quote = function (s) { return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };

TM.csv.cell = function (v, type) {
  var s;
  if (v === undefined || v === null || v === '') { return ''; }
  if (type === 'date' && typeof v === 'number') { s = TM.fmtDate(v); }
  else if (type === 'datetime' && typeof v === 'number') { s = TM.fmtDateTime(v); }
  else if (type === 'money' && typeof v === 'number') { s = v.toFixed(2); }
  else {
    s = String(v);
    if (/^[=@\t\r]/.test(s)) { s = "'" + s; }   /* never let a name or note turn into a spreadsheet formula */
  }
  return TM.csv.quote(s.replace(/\u0000/g, ''));
};

TM.csv.build = function (cols, rows) {
  var out = [cols.map(function (c) { return TM.csv.quote(c.title); }).join(',')];
  rows.forEach(function (r) { out.push(cols.map(function (c) { return TM.csv.cell(r[c.key], c.type); }).join(',')); });
  return '\uFEFF' + out.join('\r\n') + '\r\n';
};

TM.csvSelfTest = function () {
  var bad = [];
  var t = function (name, got, want) { if (JSON.stringify(got) !== JSON.stringify(want)) { bad.push('csv.js ' + name + ': got ' + JSON.stringify(got) + ', wanted ' + JSON.stringify(want)); } };
  try {
    var cols = [{ key: 'a', title: 'A, B', type: 'text' }, { key: 'd', title: 'D', type: 'datetime' }, { key: 'm', title: 'M', type: 'money' }, { key: 'w', title: 'W', type: 'date' }];
    t('build', TM.csv.build(cols, [{ a: 'x"y\nz', d: 46370.5, m: 79.9, w: 46370 }]), '\uFEFF"A, B",D,M,W\r\n"x""y\nz",12/14/2026 12:00:00 PM,79.90,12/14/2026\r\n');
    t('blank cells', TM.csv.build(cols, [{}]), '\uFEFF"A, B",D,M,W\r\n,,,\r\n');
    t('formula guard', [TM.csv.cell('=1+1', 'text'), TM.csv.cell('@x', 'text'), TM.csv.cell('+1 801', 'text')], ["'=1+1", "'@x", '+1 801']);
    t('zero money is kept', TM.csv.cell(0, 'money'), '0.00');
  } catch (e) { bad.push('csv.js crashed in its self-check: ' + e); }
  return bad;
};
TM.SELF.push(TM.csvSelfTest);
TM_LOADED.push('csv.js');
