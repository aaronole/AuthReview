/* TimeMachine xlsx.js - a small .xlsx writer (no libraries). TM.xlsx.build(sheets) -> Uint8Array.
   sheets: [{ name, cols:[{key,title,type}], rows:[{key:value}], filter:true|false }]
   column types: text | date | datetime | money   (dates and times are Excel serial numbers) */
TM.xlsx = {};

TM.xlsx.crcTable = (function () {
  var t = [], n, c, k;
  for (n = 0; n < 256; n++) { c = n; for (k = 0; k < 8; k++) { c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1); } t[n] = c >>> 0; }
  return t;
})();
TM.xlsx.crc32 = function (bytes) {
  var c = 0xFFFFFFFF, i;
  for (i = 0; i < bytes.length; i++) { c = TM.xlsx.crcTable[(c ^ bytes[i]) & 0xFF] ^ (c >>> 8); }
  return (c ^ 0xFFFFFFFF) >>> 0;
};
TM.xlsx.utf8 = function (s) { return new TextEncoder().encode(s); };

/* files: [{ name, data: Uint8Array }] -> zip bytes (stored, not compressed) */
TM.xlsx.zip = function (files) {
  var now = new Date(), dosTime = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1);
  var dosDate = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
  var parts = [], central = [], offset = 0, total = 0, i, f, nm, crc, h, dv;
  for (i = 0; i < files.length; i++) {
    f = files[i]; nm = TM.xlsx.utf8(f.name); crc = TM.xlsx.crc32(f.data);
    h = new Uint8Array(30 + nm.length); dv = new DataView(h.buffer);
    dv.setUint32(0, 0x04034b50, true); dv.setUint16(4, 20, true); dv.setUint16(6, 0x0800, true); dv.setUint16(8, 0, true);
    dv.setUint16(10, dosTime, true); dv.setUint16(12, dosDate, true); dv.setUint32(14, crc, true);
    dv.setUint32(18, f.data.length, true); dv.setUint32(22, f.data.length, true); dv.setUint16(26, nm.length, true); dv.setUint16(28, 0, true);
    h.set(nm, 30);
    parts.push(h, f.data);
    var c = new Uint8Array(46 + nm.length), cv = new DataView(c.buffer);
    cv.setUint32(0, 0x02014b50, true); cv.setUint16(4, 20, true); cv.setUint16(6, 20, true); cv.setUint16(8, 0x0800, true); cv.setUint16(10, 0, true);
    cv.setUint16(12, dosTime, true); cv.setUint16(14, dosDate, true); cv.setUint32(16, crc, true);
    cv.setUint32(20, f.data.length, true); cv.setUint32(24, f.data.length, true); cv.setUint16(28, nm.length, true);
    cv.setUint32(42, offset, true); c.set(nm, 46);
    central.push(c);
    offset += h.length + f.data.length;
  }
  var cdSize = 0;
  central.forEach(function (c2) { cdSize += c2.length; });
  var end = new Uint8Array(22), ev = new DataView(end.buffer);
  ev.setUint32(0, 0x06054b50, true); ev.setUint16(8, files.length, true); ev.setUint16(10, files.length, true); ev.setUint32(12, cdSize, true); ev.setUint32(16, offset, true);
  parts = parts.concat(central, [end]);
  parts.forEach(function (p) { total += p.length; });
  var out = new Uint8Array(total), pos = 0;
  parts.forEach(function (p) { out.set(p, pos); pos += p.length; });
  return out;
};

TM.xlsx.colName = function (i) {
  var s = '', m;
  i = i + 1;
  while (i > 0) { m = (i - 1) % 26; s = String.fromCharCode(65 + m) + s; i = Math.floor((i - 1) / 26); }
  return s;
};
TM.xlsx.esc = function (s) {
  return String(s).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
};
TM.xlsx.STYLE = { header: 1, date: 2, datetime: 3, money: 4, bold: 5 };
TM.xlsx.WIDTH = { date: 12, datetime: 23, money: 11 };

TM.xlsx.sheetXml = function (sh, selected) {
  var X = TM.xlsx, cols = sh.cols, rows = sh.rows || [], widths = [], r, c, v, ref, out = [], rowXml, col, len;
  for (c = 0; c < cols.length; c++) { widths[c] = Math.max(8, String(cols[c].title).length + 2); }
  out.push('<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">');
  out.push('<sheetViews><sheetView workbookViewId="0"' + (selected ? ' tabSelected="1"' : '') + '><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/><selection pane="bottomLeft"/></sheetView></sheetViews>');
  out.push('<sheetFormatPr defaultRowHeight="15"/>');
  rowXml = ['<row r="1">'];
  for (c = 0; c < cols.length; c++) { rowXml.push('<c r="' + X.colName(c) + '1" s="' + X.STYLE.header + '" t="inlineStr"><is><t>' + X.esc(cols[c].title) + '</t></is></c>'); }
  rowXml.push('</row>');
  var body = [rowXml.join('')];
  for (r = 0; r < rows.length; r++) {
    rowXml = ['<row r="' + (r + 2) + '">'];
    for (c = 0; c < cols.length; c++) {
      col = cols[c]; v = rows[r][col.key]; ref = X.colName(c) + (r + 2);
      if (v === undefined || v === null || v === '') { continue; }
      if (col.type === 'text') {
        v = String(v); if (v.length > 32000) { v = v.slice(0, 32000) + ' ...[truncated]'; }
        rowXml.push('<c r="' + ref + '"' + (col.bold ? ' s="' + X.STYLE.bold + '"' : '') + ' t="inlineStr"><is><t xml:space="preserve">' + X.esc(v) + '</t></is></c>');
        len = Math.min(60, Math.max.apply(null, String(v).split('\n').map(function (x) { return x.length; })) + 2);
        if (len > widths[c]) { widths[c] = len; }
      } else if (typeof v === 'number' && !isNaN(v)) {
        rowXml.push('<c r="' + ref + '" s="' + X.STYLE[col.type] + '"><v>' + String(v) + '</v></c>');
        if (X.WIDTH[col.type] > widths[c]) { widths[c] = X.WIDTH[col.type]; }
      }
    }
    rowXml.push('</row>'); body.push(rowXml.join(''));
  }
  out.push('<cols>');
  for (c = 0; c < cols.length; c++) { out.push('<col min="' + (c + 1) + '" max="' + (c + 1) + '" width="' + widths[c] + '" customWidth="1"/>'); }
  out.push('</cols><sheetData>' + body.join('') + '</sheetData>');
  if (sh.filter !== false && cols.length) { out.push('<autoFilter ref="A1:' + X.colName(cols.length - 1) + (rows.length + 1) + '"/>'); }
  out.push('</worksheet>');
  return out.join('');
};

TM.xlsx.STYLES = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
  '<numFmts count="3"><numFmt numFmtId="164" formatCode="m/d/yyyy"/><numFmt numFmtId="165" formatCode="m/d/yyyy h:mm:ss AM/PM"/><numFmt numFmtId="166" formatCode="$#,##0.00"/></numFmts>' +
  '<fonts count="3"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts>' +
  '<fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF1C5063"/><bgColor indexed="64"/></patternFill></fill></fills>' +
  '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>' +
  '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
  '<cellXfs count="6"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>' +
  '<xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/>' +
  '<xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>' +
  '<xf numFmtId="165" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>' +
  '<xf numFmtId="166" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>' +
  '<xf numFmtId="0" fontId="2" fillId="0" borderId="0" xfId="0" applyFont="1"/></cellXfs>' +
  '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>';

TM.xlsx.safeName = function (n, used) {
  var s = String(n).replace(/[\[\]:*?\/\\]/g, ' ').trim().slice(0, 31) || 'Sheet', base = s, k = 2;
  while (used[s.toLowerCase()]) { s = base.slice(0, 28) + ' ' + k; k++; }
  used[s.toLowerCase()] = 1;
  return s;
};

TM.xlsx.build = function (sheets) {
  var X = TM.xlsx, files = [], used = {}, names = [], i, ct = [], wb = [], rels = [];
  ct.push('<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>');
  ct.push('<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>');
  wb.push('<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><bookViews><workbookView activeTab="0"/></bookViews><sheets>');
  rels.push('<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">');
  for (i = 0; i < sheets.length; i++) {
    names.push(X.safeName(sheets[i].name, used));
    files.push({ name: 'xl/worksheets/sheet' + (i + 1) + '.xml', data: X.utf8(X.sheetXml(sheets[i], i === 0)) });
    ct.push('<Override PartName="/xl/worksheets/sheet' + (i + 1) + '.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>');
    wb.push('<sheet name="' + X.esc(names[i]).replace(/"/g, '&quot;') + '" sheetId="' + (i + 1) + '" r:id="rId' + (i + 1) + '"/>');
    rels.push('<Relationship Id="rId' + (i + 1) + '" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet' + (i + 1) + '.xml"/>');
  }
  rels.push('<Relationship Id="rId' + (sheets.length + 1) + '" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>');
  wb.push('</sheets></workbook>'); ct.push('</Types>');
  files.unshift({ name: '[Content_Types].xml', data: X.utf8(ct.join('')) },
    { name: '_rels/.rels', data: X.utf8('<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>') },
    { name: 'xl/workbook.xml', data: X.utf8(wb.join('')) },
    { name: 'xl/_rels/workbook.xml.rels', data: X.utf8(rels.join('')) },
    { name: 'xl/styles.xml', data: X.utf8(X.STYLES) });
  return X.zip(files);
};

TM.xlsxSelfTest = function () {
  var bad = [];
  var t = function (name, got, want) { if (JSON.stringify(got) !== JSON.stringify(want)) { bad.push('xlsx.js ' + name + ': got ' + JSON.stringify(got) + ', wanted ' + JSON.stringify(want)); } };
  try {
    t('crc32 of 123456789', TM.xlsx.crc32(new TextEncoder().encode('123456789')), 0xCBF43926);
    t('column names', [TM.xlsx.colName(0), TM.xlsx.colName(25), TM.xlsx.colName(26), TM.xlsx.colName(701)], ['A', 'Z', 'AA', 'ZZ']);
    t('escape', TM.xlsx.esc('a<b>&c' + String.fromCharCode(1)), 'a&lt;b&gt;&amp;c');
    var bytes = TM.xlsx.build([{ name: 'One', cols: [{ key: 'a', title: 'A', type: 'text' }, { key: 'b', title: 'B', type: 'date' }], rows: [{ a: 'x', b: 46370 }] }]);
    t('zip starts with PK', [bytes[0], bytes[1]], [80, 75]);
    t('zip ends with an end record', [bytes[bytes.length - 22], bytes[bytes.length - 21]], [80, 75]);
    t('sheet names', [TM.xlsx.safeName('A/B:C', {}), TM.xlsx.safeName('x', { x: 1 })], ['A B C', 'x 2']);
  } catch (e) { bad.push('xlsx.js crashed in its self-check: ' + e); }
  return bad;
};
TM.SELF.push(TM.xlsxSelfTest);
TM_LOADED.push('xlsx.js');
