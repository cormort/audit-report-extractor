// node test.mjs                 → 規則自我檢查
// node test.mjs 報告.pdf ...    → 另對實際報告逐份對帳：意見索引、頁碼、主管、表格勾稽
import assert from 'assert'; import { C, readPdf } from './node-pdf.mjs';
const T = (s, x, y, w, h = 12) => ({ s, x, y, w, h });

assert.equal(C.toNumber('- 21,914,554,234.00'), -21914554234); assert.equal(C.toNumber('－'), null); assert.equal(C.toNumber('＋1,140,188.96'), 1140188.96); assert.equal(C.toNumber(C.fix('﹣7,881')), -7881); assert.equal(C.cnNum('八十八'), 88);
assert.equal(C.fix('公務人員考詴'), '公務人員考試'); assert.equal(C.tight('業 務 收 入 104 年度'), '業務收入104年度');

for (const [t, k] of [['行政院國家發展基金收支餘絀審定表', '收支餘絀表'], ['離島建設基金來源、用途及餘絀審定表', '基金來源用途餘絀表'], ['中央銀行盈虧撥補審定表', '餘絀撥補表'], ['中央銀行盈虧審定後資產負債表', '平衡表'], ['交通作業基金餘絀審定後現金流量表', '現金流量表'],
  ['國立大學校院校務基金餘絀審定後彙總平衡表', '平衡表'], ['四、餘絀審定後平衡綜計表（科目別）', '綜計表／簡表'], ['表2畜產改良作業基金收支餘絀審定情形表', ''], ['交通作業基金所屬分預算收支餘絀概況表', '']]) assert.equal(C.mainOf(t), k, t);

// 一張帶框線、合併表頭的小表：欄位歸屬、列、勾稽不符都要對
const H = [100, 124, 140, 230].map(y => ({ y, a: y === 124 ? 300 : 50, b: 500 })), V = [150, 220, 300].map(x => ({ x, a: 100, b: 230 })).concat({ x: 400, a: 124, b: 230 });
const row = (n, a, b, c, d, y) => [T(n, 55, y, 60), T(a, 160, y, 50), T(b, 230, y, 60), T(c, 310, y, 80), T(d, 410, y, 40)];
const page = { n: 1, w: 595, h: 842, img: 0, H, V, items: [T('某某基金收支餘絀審定表', 200, 80, 180, 16), T('單位：新臺幣元', 420, 95, 80),
  T('科目', 60, 120, 40), T('預算數', 160, 120, 40), T('決算審定數', 225, 120, 60), T('比較增減', 340, 114, 60), T('金額', 330, 136, 30), T('％', 420, 136, 12),
  ...row('收入', '1,000', '1,200', '200', '20.00', 155), ...row('支出', '800', '700', '- 100', '12.50', 175), ...row('賸餘', '200', '500', '310', '150.00', 195), ...row('其他', '10', '20', '10', '100.00', 215)] };
const [t] = C.extract([page]).tables;
assert.equal(t.title, '某某基金收支餘絀審定表'); assert.equal(t.unitText, '新臺幣元');
assert.deepEqual(t.head, ['科目', '預算數', '決算審定數', '比較增減／金額', '比較增減／％']);
assert.deepEqual(t.rows[1].v, ['支出', '800', '700', '- 100', '12.50']);
assert.equal(t.check.bad, 1); assert.equal(t.rows[2].bad.expect, 300);

// 被字距拆開的金額要接回；兩個獨立數字不可黏在一起
const ln = (...a) => C.toLines(a.map(([s, x, w]) => T(s, x, 50, w)))[0].s;
assert.equal(ln(['+', 10, 5], ['926,557,92', 20, 50], ['6.00', 74, 20]), '+ 926,557,926.00'); assert.equal(ln(['5.00', 10, 20], ['1,234', 40, 30]), '5.00 1,234');

// 科目名稱折成三行（數字對齊中間行）、兩行（數字置中）都要併成一列
const V3 = [150, 300].map(x => ({ x, a: 100, b: 420 })), nm = (s, y) => T(s, 55, y, 80), nu = (s, y) => T(s, 200, y, 60);
const w3 = C.extract([{ n: 1, w: 595, h: 842, img: 0, H: [100, 124, 420].map(y => ({ y, a: 50, b: 400 })), V: V3, items: [T('離島基金來源用途及餘絀審定表', 150, 80, 200, 16), nm('項目', 118), nu('預算數', 118), T('決算數', 330, 118, 40),
  nm('基金用途', 150), nu('902,520,000', 150), nm('離島地區永續', 190), nu('902,100,000', 196.5), nm('相關計畫', 203), nm('辦理離島地區', 235), nm('建設貸款計畫', 249), nu('8,000', 249), nm('（業務經費）', 263), nm('一般行政', 303), nu('412,000', 303), nm('本期餘絀', 343), nu('5,000', 343), nm('期末餘額', 383), nu('6,000', 383)] }]).tables[0];
assert.deepEqual(w3.rows.map(r => r.v.slice(0, 2)), [['基金用途', '902,520,000'], ['離島地區永續相關計畫', '902,100,000'], ['辦理離島地區建設貸款計畫（業務經費）', '8,000'], ['一般行政', '412,000'], ['本期餘絀', '5,000'], ['期末餘額', '6,000']]);

// 意見：主管 → 重要審核意見 → （一）標題跨行＋內文＋據復，遇下一節停止
const L = (s, y, h = 12, x = 43) => T(s, x, y, s.length * h, h), body = '本年度執行情形經查核有下列尚待改善情事經函請交通部檢討改善。';
const r = C.extract([{ n: 1, w: 595, h: 842, img: 0, H: [], V: [], items: [L('壹、交通部主管', 60, 18), L('四、重要審核意見', 90, 16), L('（一）道安改進方案執行未臻周妥，', 120, 14, 71), L('亟待研謀改善。', 140, 14),
  L(body, 165, 12, 67), L('據復：將持續推動。', 185, 12, 67), L('五、上年度重要審核意見追蹤查核情形', 220, 16), L('上年度計二十項均已改善並持續追蹤辦理情形中。', 245, 12, 67)] }]).records;
assert.equal(r[0].kind, '重要審核意見'); assert.equal(r[0].dept, '交通部主管'); assert.equal(r[0].title, '道安改進方案執行未臻周妥，亟待研謀改善。'); assert.equal(r[0].no, '一');
assert.match(r[0].text, /改善。\n據復：將持續推動。$/); assert.equal(r[0].reply, '據復：將持續推動。'); assert.match(r[0].asked, /交通部/); assert.equal(r[1].kind, '上年度意見追蹤');
console.log('規則檢查通過');

for (const f of process.argv.slice(2)) {
  const R = C.extract(await readPdf(f), f), op = R.records.filter(x => x.kind === '重要審核意見'), ck = R.tables.filter(x => x.check), sum = k => ck.reduce((a, x) => a + x.check[k], 0);
  console.log(`${f}\n  ${R.year} 年度｜意見 ${op.length}（索引 ${R.index.length}，缺 ${R.index.filter(x => !x.found).length}，主管不符 ${R.index.filter(x => x.found && !x.deptOk).length}，頁碼不符 ${R.index.filter(x => x.found && op[x.hit].label !== x.label).length}）｜表 ${R.tables.length}，勾稽 ${sum('n')} 列、不符 ${sum('bad')}｜無文字層 ${R.noText.length} 頁`);
}
