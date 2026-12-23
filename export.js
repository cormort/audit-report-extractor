/* Excel／Word 匯出：直接組 OOXML，沒有外部相依。瀏覽器與 Node 共用。 */
(function (root) {
'use strict';
const enc = new TextEncoder();
const X = s => String(s ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const CRC = Uint32Array.from({ length: 256 }, (_, n) => { for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1; return n >>> 0; });
const crc32 = b => { let c = ~0; for (let i = 0; i < b.length; i++) c = CRC[(c ^ b[i]) & 255] ^ (c >>> 8); return ~c >>> 0; };
const deflate = async b => new Uint8Array(await new Response(new Blob([b]).stream().pipeThrough(new CompressionStream('deflate-raw'))).arrayBuffer());

async function zip(files) {
  const parts = [], dir = []; let pos = 0;
  for (const [name, text] of files) {
    const n = enc.encode(name), raw = enc.encode(text), z = await deflate(raw), h = new DataView(new ArrayBuffer(30)), c = new DataView(new ArrayBuffer(46)), crc = crc32(raw);
    h.setUint32(0, 0x04034b50, true); c.setUint32(0, 0x02014b50, true); c.setUint16(4, 20, true);
    for (const [d, o] of [[h, 4], [c, 6]]) { d.setUint16(o, 20, true); d.setUint16(o + 2, 0x0800, true); d.setUint16(o + 4, 8, true); d.setUint16(o + 8, 0x21, true); d.setUint32(o + 10, crc, true); d.setUint32(o + 14, z.length, true); d.setUint32(o + 18, raw.length, true); d.setUint16(o + 22, n.length, true); }
    c.setUint32(42, pos, true);
    parts.push(new Uint8Array(h.buffer), n, z); dir.push(new Uint8Array(c.buffer), n); pos += 30 + n.length + z.length;
  }
  const e = new DataView(new ArrayBuffer(22)), size = dir.reduce((a, b) => a + b.length, 0);
  e.setUint32(0, 0x06054b50, true); e.setUint16(8, files.length, true); e.setUint16(10, files.length, true); e.setUint32(12, size, true); e.setUint32(16, pos, true);
  return new Blob([...parts, ...dir, new Uint8Array(e.buffer)]);
}

/* ── xlsx ── sheets: [{name, widths, rows:[[cell]], freeze, filter}]；cell = 值 或 {v, s}；s 為下列樣式序號 */
const S = { text: 1, head: 2, num: 3, title: 4, bad: 5, badText: 6, note: 7, link: 8, num2: 9 };
const STYLES = `<?xml version="1.0" encoding="UTF-8"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="4"><font><sz val="11"/><name val="Microsoft JhengHei"/></font><font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Microsoft JhengHei"/></font><font><b/><sz val="14"/><name val="Microsoft JhengHei"/></font><font><u/><sz val="11"/><color rgb="FF1C4770"/><name val="Microsoft JhengHei"/></font></fonts><fills count="4"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF1C4770"/></patternFill></fill><fill><patternFill patternType="solid"><fgColor rgb="FFF8D0D0"/></patternFill></fill></fills><borders count="2"><border/><border><left style="thin"><color rgb="FFCBC5B8"/></left><right style="thin"><color rgb="FFCBC5B8"/></right><top style="thin"><color rgb="FFCBC5B8"/></top><bottom style="thin"><color rgb="FFCBC5B8"/></bottom></border></borders><cellStyleXfs count="1"><xf/></cellStyleXfs><cellXfs count="10"><xf xfId="0"/>${[[0, 0, 0, 1, 'vertical="top" wrapText="1"'], [0, 1, 2, 1, 'horizontal="center" vertical="center" wrapText="1"'], [3, 0, 0, 1, 'vertical="top"'], [0, 2, 0, 0, 'vertical="center"'], [4, 0, 3, 1, 'vertical="top"'], [0, 0, 3, 1, 'vertical="top" wrapText="1"'], [0, 0, 0, 0, 'vertical="top"'], [0, 3, 0, 1, 'vertical="top"'], [4, 0, 0, 1, 'vertical="top"']].map(([n, f, l, b, a]) => `<xf numFmtId="${n}" fontId="${f}" fillId="${l}" borderId="${b}" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment ${a}/></xf>`).join('')}</cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`;
const colName = c => { let s = ''; for (c++; c; c = (c - 1) / 26 | 0) s = String.fromCharCode(65 + (c - 1) % 26) + s; return s; };
const LIMIT = 32767; // Excel 單格字元上限

function sheetXml(sh) {
  const links = [], body = sh.rows.map((r, i) => `<row r="${i + 1}">${r.map((c, j) => {
    const o = c !== null && typeof c === 'object' ? c : { v: c }, ref = colName(j) + (i + 1);
    if (o.link) links.push(`<hyperlink ref="${ref}" location="${X(o.link)}"/>`);
    if (typeof o.v === 'number') return `<c r="${ref}" s="${o.s ?? S.num}"><v>${o.v}</v></c>`;
    const t = String(o.v ?? '');
    return `<c r="${ref}" s="${o.s ?? S.text}" t="inlineStr"><is><t xml:space="preserve">${X(t.length > LIMIT ? t.slice(0, LIMIT - 20) + '…（超過單格上限）' : t)}</t></is></c>`;
  }).join('')}</row>`).join('');
  const f = sh.freeze || 0;
  return `<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetViews><sheetView workbookViewId="0">${f ? `<pane ySplit="${f}" topLeftCell="A${f + 1}" activePane="bottomLeft" state="frozen"/>` : ''}</sheetView></sheetViews><cols>${sh.widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('')}</cols><sheetData>${body}</sheetData>${sh.filter && sh.rows.length > 1 ? `<autoFilter ref="A${f}:${colName(sh.widths.length - 1)}${sh.rows.length}"/>` : ''}${links.length ? `<hyperlinks>${links.join('')}</hyperlinks>` : ''}</worksheet>`;
}
function sheetName(s, used) {
  const base = s.replace(/[\\/?*[\]:']/g, '').slice(0, 26) || '表'; let n = base, k = 2;
  while (used.has(n.toLowerCase())) n = base + '-' + k++;
  used.add(n.toLowerCase()); return n;
}
async function xlsx(sheets) {
  const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships', P = 'http://schemas.openxmlformats.org/package/2006/relationships', M = 'application/vnd.openxmlformats-officedocument.spreadsheetml';
  return zip([
    ['[Content_Types].xml', `<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="${M}.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="${M}.styles+xml"/>${sheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="${M}.worksheet+xml"/>`).join('')}</Types>`],
    ['_rels/.rels', `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="${P}"><Relationship Id="rId1" Type="${R}/officeDocument" Target="xl/workbook.xml"/></Relationships>`],
    ['xl/workbook.xml', `<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="${R}"><sheets>${sheets.map((s, i) => `<sheet name="${X(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets></workbook>`],
    ['xl/_rels/workbook.xml.rels', `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="${P}">${sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="${R}/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}<Relationship Id="rId${sheets.length + 1}" Type="${R}/styles" Target="styles.xml"/></Relationships>`],
    ['xl/styles.xml', STYLES],
    ...sheets.map((s, i) => [`xl/worksheets/sheet${i + 1}.xml`, sheetXml(s)]),
  ]);
}

const H = a => a.map(v => ({ v, s: S.head }));
/* 審核意見清冊 */
const opinionSheet = rs => ({ name: '審核意見', freeze: 1, filter: true, widths: [7, 14, 14, 18, 24, 18, 6, 44, 90, 60, 20, 10, 8, 26], rows: [H(['年度', '種類', '類別', '主管', '基金／事業／單位', '節次', '項次', '標題', '全文', '機關回復（據復）', '函請機關', '報告頁碼', 'PDF 頁', '來源檔案']),
  ...rs.map(r => [{ v: r.year, s: S.text }, r.kind, r.cat, r.dept, r.unit, r.section, r.no, r.title, r.text, r.reply, r.asked, r.label, { v: r.page, s: S.text }, r.file])] });
/* 檢誤說明 */
const issueText = q => q.expect === null ? q.rule : `${q.rule}不符，應為 ${q.expect.toLocaleString('en-US')}`;
/* 每表一張工作表＋目錄＋檢誤結果；金額轉為數值，檢誤不符的格標紅 */
function tableSheets(ts, toNumber) {
  const used = new Set(['目錄', '檢誤結果']), names = ts.map((t, i) => sheetName(`${i + 1}.${t.title}`, used));
  const toc = { name: '目錄', freeze: 1, filter: true, widths: [6, 7, 52, 18, 26, 10, 8, 14, 12, 26], rows: [H(['序', '年度', '表名', '主管', '基金／事業／單位', '報告頁碼', 'PDF 頁', '單位', '檢誤不符', '來源檔案']),
    ...ts.map((t, i) => [{ v: i + 1, s: S.text }, { v: t.year, s: S.text }, { v: t.title, s: S.link, link: `'${names[i]}'!A1` }, t.dept, t.unit, t.label, { v: t.page, s: S.text }, t.unitText, { v: `${t.issues.length}／${Object.values(t.tested).reduce((a, b) => a + b, 0)}`, s: t.issues.length ? S.badText : S.text }, t.file])] };
  const bad = ts.flatMap((t, i) => t.issues.map(q => [q.rule, { v: t.year, s: S.text }, { v: t.title, s: S.link, link: `'${names[i]}'!A1` }, t.rows[q.row].v[0], t.head[q.col], q.got === null ? '' : { v: q.got, s: S.bad }, q.expect === null ? '' : { v: q.expect, s: Number.isInteger(q.expect) ? S.num : S.num2 }, q.ref || '', { v: t.page, s: S.text }, t.file]));
  const log = { name: '檢誤結果', freeze: 1, filter: true, widths: [20, 7, 48, 34, 28, 22, 22, 40, 8, 26], rows: [H(['檢誤', '年度', '表名', '項目', '欄位', '報告列數', '應為', '對照表', 'PDF 頁', '來源檔案']), ...(bad.length ? bad : [['所選表格檢誤全數相符']])] };
  return [toc, log, ...ts.map((t, i) => ({
    name: names[i], freeze: 4, widths: t.head.map((_, c) => c ? 20 : 40),
    rows: [[{ v: t.title, s: S.title }], [{ v: [t.date, t.unitText && '單位：' + t.unitText].filter(Boolean).join('　'), s: S.note }], [{ v: `來源：${t.file} 第 ${t.page} 頁${t.label ? `（${t.label}）` : ''}`, s: S.note }], H(t.head),
      ...t.rows.map((r, n) => { const q = t.issues.filter(q => q.row === n); return r.v.map((v, c) => { const x = c ? toNumber(v) : null, b = q.some(q => q.col === c); return { v: x ?? v, s: x === null ? (b ? S.badText : S.text) : b ? S.bad : /\./.test(v) ? S.num2 : S.num }; }).concat(q.length ? [{ v: [...new Set(q.map(q => `${t.head[q.col]}：${issueText(q)}`))].join('；'), s: S.badText }] : []); }),
      ...(t.notes ? t.notes.split('\n').map(n => [{ v: n, s: S.note }]) : [])],
  }))];
}

/* ── docx：審核意見，依主管／單位分標題 ── */
async function docx(rs, title) {
  const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main', P = 'http://schemas.openxmlformats.org/package/2006/relationships', M = 'application/vnd.openxmlformats-officedocument.wordprocessingml';
  const p = (t, st, run = '') => `<w:p><w:pPr>${st ? `<w:pStyle w:val="${st}"/>` : '<w:ind w:firstLine="480"/><w:jc w:val="both"/>'}</w:pPr><w:r>${run}<w:t xml:space="preserve">${X(t)}</w:t></w:r></w:p>`;
  let last = '';
  const body = rs.map(r => {
    const g = [`${r.year} 年度`, r.dept, r.unit].filter(Boolean).join('　'), h = g === last ? '' : p(last = g, 'Heading1');
    return h + p(`${r.no ? `（${r.no}）` : ''}${r.title}`, 'Heading2') + r.text.split('\n').map(t => p(t)).join('') + p(`（${r.kind}，${r.file} ${r.label || '第 ' + r.page + ' 頁'}）`, 'Src');
  }).join('');
  const style = (id, name, sz, x = '', pp = '') => `<w:style w:type="paragraph" w:styleId="${id}"><w:name w:val="${name}"/><w:basedOn w:val="Normal"/><w:pPr>${pp}</w:pPr><w:rPr>${x}<w:sz w:val="${sz}"/></w:rPr></w:style>`;
  return zip([
    ['[Content_Types].xml', `<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="${M}.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="${M}.styles+xml"/></Types>`],
    ['_rels/.rels', `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="${P}"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`],
    ['word/_rels/document.xml.rels', `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="${P}"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`],
    ['word/styles.xml', `<?xml version="1.0" encoding="UTF-8"?><w:styles xmlns:w="${W}"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman" w:eastAsia="標楷體"/><w:sz w:val="24"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:line="360" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>${style('Title', 'Title', 36, '<w:b/>', '<w:jc w:val="center"/>')}${style('Heading1', 'heading 1', 32, '<w:b/>', '<w:keepNext/><w:spacing w:before="360"/><w:outlineLvl w:val="0"/>')}${style('Heading2', 'heading 2', 28, '<w:b/>', '<w:keepNext/><w:spacing w:before="200"/><w:outlineLvl w:val="1"/>')}${style('Src', 'Source', 20, '<w:color w:val="556577"/>', '<w:jc w:val="right"/>')}</w:styles>`],
    ['word/document.xml', `<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="${W}"><w:body>${p(title, 'Title')}${body}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1304" w:bottom="1440" w:left="1304" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr></w:body></w:document>`],
  ]);
}
root.AuditExport = { issueText, xlsx, docx, opinionSheet, tableSheets };
})(typeof window !== 'undefined' ? window : globalThis);
