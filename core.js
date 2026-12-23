/* 審計部決算審核報告解析核心：瀏覽器（<script src>）與 Node（test.mjs）共用，不碰 DOM。
   座標一律換成「左上角為原點、y 向下」。 */
(function (root) {
'use strict';

/* ── 文字工具 ── */
const RAD = { '⺠': '民', '⻑': '長', '⻄': '西', '⻘': '青', '⻝': '食', '⻩': '黃', '⻆': '角', '⻭': '齒', '⻯': '龍', '⻜': '飛', '⺟': '母', '⻤': '鬼', '⻣': '骨', '詴': '試', '帄': '平' }; // 後兩個是部分年度 PDF 字型對照表的錯碼
// 只正規化部首／相容漢字與全形數字，保留全形標點與「－」
const fix = s => s.replace(/[詴帄⺀-⻿⼀-⿟豈-﫿０-９Ａ-Ｚａ-ｚ．，]/g, c => c === '，' ? c : RAD[c] || c.normalize('NFKC')).replace(/﹣/g, '-').replace(/﹢/g, '+').replace(/[\u0000-\u001f\ue000-\uf8ff]/g, '');
const CJK = '\\u2e80-\\u9fff\\uf900-\\ufaff\\u3000-\\u303f\\uff00-\\uffef％‰○●';
const RE_SP1 = new RegExp(`([${CJK}])\\s+(?=[${CJK}])`, 'g');
const RE_SP2 = new RegExp(`([${CJK}])\\s+(?=[\\w(\\[.,+-])|([\\w)\\].,%+-])\\s+(?=[${CJK}])`, 'g');
const tight = s => s.replace(/\s+/g, ' ').replace(RE_SP1, '$1').replace(RE_SP2, '$1$2').trim();
const NUM = /^[-－–−+＋]?\s*(\d{1,3}(,\d{3})+|\d+)(\.\d+)?$/;
const NIL = /^[-－–−—─]+$/;
const isNum = s => NUM.test(s) || NIL.test(s);
function toNumber(s) {
  if (!NUM.test(s)) return null;
  const n = Number(s.replace(/[,\s]/g, '').replace(/^[-－–−]/, '-').replace(/^[+＋]/, ''));
  return Number.isSafeInteger(Math.trunc(n)) ? n : null;
}
const CN = '〇一二三四五六七八九';
function cnNum(s) {
  if (/^\d+$/.test(s)) return +s;
  if (/^[一二三四五六七八九〇○]{2,}$/.test(s)) return +[...s].map(c => c === '○' ? 0 : CN.indexOf(c)).join('');
  let t = 0, d = 0;
  for (const c of s) { if (c === '百') { t += (d || 1) * 100; d = 0; } else if (c === '十') { t += (d || 1) * 10; d = 0; } else d = CN.indexOf(c); }
  return t + d;
}

/* ── 讀頁：文字＋框線 ── */
const mul = (m, n) => [m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1], m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3], m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5]];
const ap = (m, x, y) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];

const charW = c => c.charCodeAt(0) > 0x2e7f ? 2 : 1;
/* 粗體疊印：同一字在幾乎同一位置重複畫（也可能「中／中華／華民」交錯重疊），逐字比對只留一個 */
function dedupe(o, seen, items) {
  const cs = [...o.s], half = cs.filter(c => /[,.\s]/.test(c)).length, full = cs.reduce((a, c) => a + charW(c), 0);
  const cw = half && o.w < full * o.h * 0.5 * 0.97 ? c => /[,.\s]/.test(c) ? 0.5 : charW(c) : charW; // 比例字型的逗點、空白只有半個數字寬
  const tot = cs.reduce((a, c) => a + cw(c), 0), tol = Math.max(0.8, o.h * 0.2), row = Math.round(o.y / 2);
  let acc = 0, cur = null;
  for (const c of cs) {
    const x = o.x + o.w * acc / tot, w = o.w * cw(c) / tot; acc += cw(c);
    if (c !== ' ') {
      const dup = [row - 1, row, row + 1].some(r => (seen.get(c + r) || []).some(q => Math.abs(q[0] - x) < tol && Math.abs(q[1] - o.y) < 1.5));
      if (dup) { cur = null; continue; }
      const k = c + row; seen.has(k) ? seen.get(k).push([x, o.y]) : seen.set(k, [[x, o.y]]);
    }
    if (!cur) items.push(cur = { ...o, x, w: 0, s: '' });
    cur.s += c; cur.w = x + w - cur.x;
  }
}

async function readPage(pdfjs, page) {
  const vp = page.getViewport({ scale: 1 }), VT = vp.transform, O = pdfjs.OPS;
  const tc = await page.getTextContent(), items = [], seen = new Map();
  for (const it of tc.items) {
    if (!it.str || !it.str.trim()) continue;
    const m = mul(VT, it.transform);
    if (Math.abs(m[1]) > Math.abs(m[0])) continue; // 直排旋轉字（側邊浮水印）不處理
    const h = Math.hypot(m[2], m[3]) || it.height, s = fix(it.str);
    if (!s.trim()) continue;
    dedupe({ x: m[4], y: m[5], w: it.width, h, s }, seen, items);
  }
  const ol = await page.getOperatorList(), H = [], V = [], st = [], clips = [], imgs = [];
  let ctm = VT;
  const seg = (a, b) => {
    const dx = Math.abs(a[0] - b[0]), dy = Math.abs(a[1] - b[1]);
    if (dy < 1.6 && dx > 4) H.push({ y: (a[1] + b[1]) / 2, a: Math.min(a[0], b[0]), b: Math.max(a[0], b[0]) });
    else if (dx < 1.6 && dy > 4) V.push({ x: (a[0] + b[0]) / 2, a: Math.min(a[1], b[1]), b: Math.max(a[1], b[1]) });
  };
  for (let i = 0; i < ol.fnArray.length; i++) {
    const f = ol.fnArray[i], A = ol.argsArray[i];
    if (f === O.save) st.push(ctm);
    else if (f === O.restore) ctm = st.pop() || VT;
    else if (f === O.transform) ctm = mul(ctm, A);
    else if (f === O.paintFormXObjectBegin) { st.push(ctm); if (A && A[0]) ctm = mul(ctm, A[0]); }
    else if (f === O.paintFormXObjectEnd) ctm = st.pop() || VT;
    else if (f === O.constructPath) {
      const stroke = A[0] === O.stroke || A[0] === O.closeStroke || A[0] === O.fillStroke || A[0] === O.eoFillStroke || A[0] === O.closeFillStroke || A[0] === O.closeEOFillStroke;
      const fill = A[0] === O.fill || A[0] === O.eoFill;
      const d = A[1] && A[1][0];
      if (A[0] === O.endPath && A[2]) { const p = ap(ctm, A[2][0], A[2][1]), q = ap(ctm, A[2][2], A[2][3]); clips.push([Math.min(p[0], q[0]), Math.min(p[1], q[1]), Math.max(p[0], q[0]), Math.max(p[1], q[1])]); }
      if ((!stroke && !fill) || !d) continue;
      let cur = null, start = null, box = null;
      const flush = () => { // 填色細長矩形＝畫線
        if (fill && box) { const [x0, y0, x1, y1] = box; if (y1 - y0 < 2.2) seg([x0, (y0 + y1) / 2], [x1, (y0 + y1) / 2]); else if (x1 - x0 < 2.2) seg([(x0 + x1) / 2, y0], [(x0 + x1) / 2, y1]); }
        box = null;
      };
      const to = p => { if (stroke && cur) seg(cur, p); if (!box) box = [p[0], p[1], p[0], p[1]]; box = [Math.min(box[0], p[0]), Math.min(box[1], p[1]), Math.max(box[2], p[0]), Math.max(box[3], p[1])]; cur = p; };
      for (let k = 0; k < d.length;) {
        const op = d[k++];
        if (op === 0) { flush(); cur = null; const p = ap(ctm, d[k], d[k + 1]); k += 2; to(p); start = p; }
        else if (op === 1) { to(ap(ctm, d[k], d[k + 1])); k += 2; }
        else if (op === 2) { cur = ap(ctm, d[k + 4], d[k + 5]); box = null; k += 6; }
        else if (op === 3) { if (start) to(start); }
        else break;
      }
      flush();
    }
    else if (f === O.paintImageXObject) { const p = ap(ctm, 0, 0), q = ap(ctm, 1, 1); imgs.push([Math.min(p[0], q[0]), Math.min(p[1], q[1]), Math.max(p[0], q[0]), Math.max(p[1], q[1])]); }
  }
  // 框線畫在圖片裡的表：每格文字都帶儲存格裁切框，用裁切框的邊還原格線
  for (const g of imgs) {
    const c = clips.filter(b => b[0] > g[0] - 8 && b[2] < g[2] + 14 && b[1] > g[1] - 3 && b[3] < g[3] + 3 && b[2] - b[0] > 8 && b[3] - b[1] > 6 && (b[2] - b[0]) * (b[3] - b[1]) < (g[2] - g[0]) * (g[3] - g[1]) * 0.5);
    if (new Set(c.map(b => b.map(Math.round).join())).size < 6) continue;
    for (const [x0, y0, x1, y1] of c) { seg([x0, y0], [x1, y0]); seg([x0, y1], [x1, y1]); seg([x0, y0], [x0, y1]); seg([x1, y0], [x1, y1]); }
  }
  return { img: ol.fnArray.filter(f => f === O.paintImageXObject || f === O.paintImageMaskXObject || f === O.paintInlineImageXObject).length, n: page.pageNumber, w: vp.width, h: vp.height, items, H: mergeH(H), V: mergeV(V) };
}
const joinSegs = (L, k) => { // 同軸且相接的線段併成一條
  const out = [];
  L.sort((p, q) => p[k] - q[k] || p.a - q.a);
  for (const s of L) {
    const t = out.find(o => Math.abs(o[k] - s[k]) < 1.6 && s.a <= o.b + 3 && s.b >= o.a - 3);
    if (t) { t.a = Math.min(t.a, s.a); t.b = Math.max(t.b, s.b); } else out.push({ ...s });
  }
  return out;
};
const mergeH = L => joinSegs(joinSegs(L, 'y'), 'y'), mergeV = L => joinSegs(joinSegs(L, 'x'), 'x');

/* 同一水平列的文字 → 一行；相鄰 item 依間距決定是否補空白 */
function toLines(items, tol = 3) {
  const ls = [];
  for (const i of [...items].sort((a, b) => a.y - b.y || a.x - b.x)) {
    const l = ls.length && ls.slice(-4).find(l => Math.abs(l.y - i.y) <= Math.min(tol, i.h * 0.4));
    if (l) { l.its.push(i); if (i.w > l.mw) { l.y = i.y; l.mw = i.w; } } else ls.push({ y: i.y, mw: i.w, its: [i] });
  }
  for (const l of ls) {
    l.its.sort((a, b) => a.x - b.x);
    l.x = l.its[0].x; l.r = Math.max(...l.its.map(i => i.x + i.w)); l.h = mainH(l.its);
    l.s = joinItems(l.its);
  }
  return ls.sort((a, b) => a.y - b.y);
}
function mainH(its) { // 該行字數最多的字級
  const c = new Map(); let best = its[0].h;
  for (const i of its) c.set(i.h, (c.get(i.h) || 0) + i.s.trim().length);
  for (const [h, n] of c) if (n > c.get(best)) best = h;
  return best;
}
function joinItems(its) {
  let s = '', e = null;
  for (const i of its) { s += (e !== null && i.x - e > i.h * 0.18 ? ' ' : '') + i.s; e = i.x + i.w; }
  s = tight(s);
  // 「926,557,92 6.00」：一個金額被字距拆開（各段單獨看不成數字，合起來才是）
  const j = s.replace(/\s/g, ''), ps = s.replace(/^[-－–−+＋]\s*/, '').split(' ');
  return ps.length > 1 && /,\d{3}/.test(j) && NUM.test(j) && (ps.some(q => !NUM.test(q)) || /\.\d \d$|^[-－–−+＋]\s*\d{1,2} \d/.test(s)) ? s.replace(/(?<=[\d,.]) (?=[\d,.])/g, '') : s;
}

/* ── 表格：由框線連通塊定出範圍與欄，列依橫線或文字行 ── */
function regions(pg) {
  const S = [...pg.H.map(s => ({ ...s, t: 'h' })), ...pg.V.map(s => ({ ...s, t: 'v' }))], id = S.map((_, i) => i);
  const find = i => id[i] === i ? i : (id[i] = find(id[i]));
  for (let i = 0; i < S.length; i++) for (let j = i + 1; j < S.length; j++) {
    const [h, v] = S[i].t === 'h' ? [S[i], S[j]] : [S[j], S[i]];
    if (S[i].t === S[j].t) continue;
    if (v.x >= h.a - 4 && v.x <= h.b + 4 && h.y >= v.a - 6 && h.y <= v.b + 6) id[find(i)] = find(j);
  }
  const g = new Map();
  S.forEach((s, i) => { const k = find(i); if (!g.has(k)) g.set(k, { H: [], V: [] }); g.get(k)[s.t.toUpperCase()].push(s); });
  const out = [];
  for (const { H, V } of g.values()) {
    if (H.length < 2 || !V.length) continue;
    const x0 = Math.min(...H.map(h => h.a), ...V.map(v => v.x)), x1 = Math.max(...H.map(h => h.b), ...V.map(v => v.x));
    const y0 = Math.min(...H.map(h => h.y)), yh = Math.max(...H.map(h => h.y)), low = V.filter(v => v.b > yh + 6).map(v => v.b);
    const y1 = low.length > 2 ? Math.max(...low) : yh; // 底線漏畫的表：以直線下緣為底
    if (x1 - x0 < 80 || y1 - y0 < 24) continue;
    const xs = [x0]; // 欄界
    for (const x of [...V.filter(v => v.b - v.a > 7).map(v => v.x), x1].sort((a, b) => a - b)) if (x - xs[xs.length - 1] > 5) xs.push(x);
    if (xs.length < 3) continue;
    out.push({ x0, x1, y0, y1, xs, H, V });
  }
  // 巢狀小框（圖例等）併入外框
  return out.filter(r => !out.some(o => o !== r && o.x0 <= r.x0 + 2 && o.x1 >= r.x1 - 2 && o.y0 <= r.y0 + 2 && o.y1 >= r.y1 - 2)).sort((a, b) => a.y0 - b.y0 || a.x0 - b.x0);
}

const inBox = (i, r, p = 2) => { const cx = i.x + i.w / 2, cy = i.y - i.h * 0.35; return cx > r.x0 - p && cx < r.x1 + p && cy > r.y0 - p && cy < r.y1 + p; };

// 文字 item 跨越欄線時依空白拆開（「100.00 755,206,797」）
function splitAcross(items, r) {
  return items.flatMap(i => {
    const cuts = r.V.filter(v => v.x > i.x + 3 && v.x < i.x + i.w - 3 && v.a < i.y - i.h * 0.3 && v.b > i.y - i.h * 0.3);
    if (!cuts.length) return [i];
    if (!/\S\s+\S/.test(i.s) || (/^[-－]\s+\S+$/.test(i.s) && !NUM.test(i.s))) { // 兩個數字黏在一起（「1,11022,206.10」）：在欄線附近找兩邊都合法的切點
      const s = i.s, ok = [];
      for (let k = 1; k < s.length; k++) if (/\d,\d/.test(s) && NUM.test(s.slice(0, k)) && NUM.test(s.slice(k)) && !/^0\d/.test(s.slice(k))) ok.push(k);
      if (!ok.length) return [i];
      const at = k => Math.abs(i.x + i.w * k / s.length - cuts[0].x), k = ok.sort((a, b) => at(a) - at(b))[0], w = i.w * k / s.length;
      return [{ ...i, s: s.slice(0, k), w: Math.min(w, cuts[0].x - i.x - 1) }, { ...i, s: s.slice(k), x: Math.max(i.x + w, cuts[0].x + 1), w: i.w - w }];
    }
    const cw = [...i.s].map(charW), tot = cw.reduce((a, b) => a + b, 0), parts = [];
    let acc = 0, cur = null;
    [...i.s].forEach((c, k) => {
      const x = i.x + i.w * acc / tot, w = i.w * cw[k] / tot; acc += cw[k];
      if (/\s/.test(c)) { cur = null; return; }
      if (!cur) parts.push(cur = { ...i, x, w: 0, s: '' });
      cur.s += c; cur.w = x + w - cur.x;
    });
    return parts;
  });
}

function buildTable(pg, r) {
  const its = splitAcross(pg.items.filter(i => inBox(i, r)), r), n = r.xs.length - 1;
  const full = r.H.filter(h => h.b - h.a > (r.x1 - r.x0) * 0.93).map(h => h.y).sort((a, b) => a - b).filter((y, i, a) => !i || y - a[i - 1] > 3);
  // 欄位範圍：該高度實際存在的直線之間（合併儲存格會跨數個底層欄）
  const cell = i => {
    const cy = i.y - i.h * 0.35, cx = i.x + i.w / 2;
    const vs = r.V.filter(v => v.a <= cy && v.b >= cy).map(v => v.x);
    const L = Math.max(r.x0, ...vs.filter(x => x <= cx)), R = Math.min(r.x1, ...vs.filter(x => x > cx));
    let a = 0, b = n - 1;
    r.xs.forEach((x, k) => { if (Math.abs(x - L) <= 5) a = Math.min(k, n - 1); if (Math.abs(x - R) <= 5) b = Math.max(k - 1, 0); });
    return [a, Math.max(a, b)];
  };
  for (const i of its) i.c = cell(i);
  const bands = [];
  const edges = [r.y0, ...full.filter(y => y > r.y0 + 3 && y < r.y1 - 3), r.y1];
  for (let k = 0; k + 1 < edges.length; k++) {
    const b = its.filter(i => { const cy = i.y - i.h * 0.35; return cy > edges[k] && cy <= edges[k + 1]; });
    if (b.length) bands.push(b);
  }
  if (!bands.length) return null;
  const wide = b => b.every(i => i.c[0] === 0 && i.c[1] >= n - 1), txt = b => toLines(b).map(l => l.s), inner = {};
  if (bands.length > 2 && wide(bands[0])) inner.top = toLines(bands.shift());
  if (bands.length > 1 && wide(bands[bands.length - 1]) && /^(附?註|資料來源|說明)/.test(txt(bands[bands.length - 1])[0])) inner.notes = txt(bands.pop());
  // 表頭：第一條全寬橫線以上（內含數字列代表沒有表頭線，改以第一個數字列為界）
  let headIts = bands.length > 1 ? bands.shift() : [];
  if (!headIts.length) {
    const ls = toLines(bands[0]), k = ls.findIndex(l => l.its.filter(i => i.c[0] > 0 && isNum(i.s.trim())).length >= Math.min(2, n - 1));
    if (k > 0) { headIts = ls.slice(0, k).flatMap(l => l.its); bands[0] = ls.slice(k).flatMap(l => l.its); }
  }
  // 第一層是合併表頭、下一帶全是文字欄名 → 第二層表頭
  const h2 = bands[0];
  if (bands.length > 1 && headIts.some(i => i.c[0] !== i.c[1]) && h2.every(i => !/\d|^\s*[-－—]+\s*$/.test(i.s)) && new Set(h2.map(i => i.c[0])).size >= Math.max(3, n * 0.7)) headIts = headIts.concat(bands.shift());
  const head = [...Array(n)].map((_, c) => {
    const parts = []; // [span, text]
    for (const l of toLines(headIts.filter(i => i.c[0] <= c && i.c[1] >= c))) {
      const sp = l.its[0].c.join(), s = joinItems(l.its).replace(/\s+/g, '');
      const p = parts[parts.length - 1];
      if (p && p[0] === sp) p[1] += s; else parts.push([sp, s]);
    }
    return parts.map(p => p[1]).join('／');
  });
  const rows = bands.flatMap(b => bandRows(b, n)).map(({ x, v }) => ({ x, v }));
  const keep = head.map((h, c) => h || rows.some(r => r.v[c])); // 外框重線造成的空欄
  if (keep.includes(false)) { rows.forEach(r => r.v = r.v.filter((_, c) => keep[c])); return { head: head.filter((_, c) => keep[c]), rows, inner }; }
  return { head, rows, inner };
}

function bandRows(b, n) {
  const col = i => i.c[0];
  const lines = toLines(b).map(l => {
    const cells = [...Array(n)].map((_, c) => l.its.filter(i => col(i) === c));
    return { y: l.y, h: l.h, x: cells[0].length ? cells[0][0].x : null, v: cells.map(joinItems) };
  });
  const numCnt = [...Array(n)].map((_, c) => c ? lines.filter(l => isNum(l.v[c])).length : 0);
  const merge = (a, z) => { a.v = a.v.map((s, c) => tight(s && z.v[c] ? s + (/[A-Za-z]$/.test(s) && /^[A-Za-z]/.test(z.v[c]) ? ' ' : '') + z.v[c] : s || z.v[c])); return a; };
  if (Math.max(...numCnt) < 2 && lines.length > 1 && lines.filter(l => l.v[0]).length <= 3) return [lines.reduce(merge)]; // 一格多行＝同一列
  const only0 = l => l && l.v[0] && l.v.slice(1).every(s => !s), no0 = l => l && !l.v[0], hasNum = l => l.v.slice(1).some(s => isNum(s.replace(/^[﹡＊*]\s*/, '')));
  // 名稱與數字字級不同、基線差不到半個字：是同一列
  const fits = (a, b) => a && b && b.v[0] && a.v.every((s, c) => !s || !b.v[c]);
  for (let i = 0; i + 1 < lines.length; i++) { const [a, b] = [lines[i], lines[i + 1]], [m, d] = no0(a) ? [b, a] : [a, b]; if (no0(d) && hasNum(d) && only0(m) && b.y - a.y < m.h * 0.4) lines.splice(i, 2, merge(m, d)); }
  // 某一欄的數字印得高低不齊而自成一行：併回相鄰、該欄正好空白的那列
  for (let i = 0; i < lines.length; i++) if (no0(lines[i]) && hasNum(lines[i])) {
    const k = [i + 1, i - 1].find(k => fits(lines[i], lines[k]) && hasNum(lines[k]) && Math.abs(lines[k].y - lines[i].y) < lines[i].h * 2.2);
    if (k >= 0) { merge(lines[k], lines[i]); lines.splice(i--, 1); }
  }
  // 名稱折成多行、數字只對齊其中一行或置中：先併「名稱｜數字｜名稱」，再併行距明顯較緊的相鄰行
  for (let i = 1; i + 1 < lines.length; i++) if (no0(lines[i]) && hasNum(lines[i]) && only0(lines[i - 1]) && !lines[i - 1].done && only0(lines[i + 1])) {
    const [a, b, c] = lines.splice(i - 1, 3); lines.splice(i - 1, 0, Object.assign(merge(merge(a, b), c), { end: c.y, done: true }));
  }
  const gap = lines.map((l, i) => i ? l.y - (lines[i - 1].end || lines[i - 1].y) : Infinity), mid = gap.slice(1).sort((x, y) => x - y)[(lines.length - 1) >> 1];
  for (let i = 0; i + 1 < lines.length; i++) {
    let j = i; while (j + 1 < lines.length && lines[j + 1].v[0] && gap[j + 1] < Math.min(mid * 0.7, lines[i].h * 1.5)) j++;
    const g = lines.slice(i, j + 1);
    if (j > i && lines[i].v[0] && g.filter(l => !only0(l)).length === 1) { g.reduce(merge).done = true; lines.splice(i + 1, j - i); gap.splice(i + 1, j - i); }
  }
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i], p = out[out.length - 1];
    if (p && l.v.some(Boolean) && l.v.every((s, c) => !s || (c && /^\d$/.test(s) && /,\d{3}\.\d$/.test(p.v[c])))) { merge(p, l); continue; } // 欄寬不足，末位小數折到下一行
    if (no0(l) && !hasNum(l) && p) { merge(p, l); continue; } // 說明欄續行
    if (p && !hasNum(l) && l.v[0] && l.v.slice(1).some(Boolean) && lastTextOpen(p, l)) { merge(p, l); continue; } // 名稱與說明欄同時續行
    out.push(l);
  }
  return out;
}

// 說明欄前一列沒有以句號收尾、且續行只出現在前一列已有文字的欄 → 視為同一列
const lastTextOpen = (p, l) => l.v.every((s, c) => !c || !s || (p.v[c] && !isNum(p.v[c]) && !/[。；]$/.test(p.v[c])));

const T_END = /(表|圖|概況|簡表|一覽)(\s*[（(]?\s*續.{0,3}[）)]?)?$/, CONT = /\s*[（(]\s*續[^）)]*[）)]?\s*$|續$/;
function titleOf(pg, r, prevBottom, inner) {
  const mid = (r.x0 + r.x1) / 2;
  const cand = (inner || toLines(pg.items.filter(i => i.y < r.y0 + 2 && i.y > Math.max(prevBottom, r.y0 - 110) && i.x + i.w / 2 > r.x0 - 12 && i.x + i.w / 2 < r.x1 + 12))).slice().reverse(), its = [];
  let unit = '', date = '', title = '', parts = [], pits = [], frag = '';
  for (const l of cand.slice(0, 7)) {
    const s = l.s, sq = s.replace(/\s/g, '');
    const u = sq.match(/單位[:：](.+)$/); if (u && !unit) unit = u[1];
    const d = sq.match(/(中華民國.*?(年度|日|月底?|年底?))/); if (d && !date && !/表/.test(sq)) date = d[1];
    if (u || (d && !/表/.test(sq))) { its.push(...l.its); continue; }
    if (/^表\d+/.test(sq) || T_END.test(sq)) { its.push(...l.its, ...pits); title = sq + (parts.length ? parts.reverse().join('') : ''); break; }
    if (!frag && l.h >= 13.5 && sq.length > 3 && !/[。，；：]/.test(sq) && r.y0 - l.y < 90) frag = sq;
    if (Math.abs((l.x + l.r) / 2 - mid) > (r.x1 - r.x0) * 0.35 || /[。；，]$/.test(sq)) break;
    parts.push(sq); pits.push(...l.its);
  }
  if (!title && !unit) its.length = 0;
  return { title, unit, date, its, frag };
}
function notesOf(pg, r, nextTop) {
  const out = [], ls = toLines(pg.items.filter(i => i.y > r.y1 + 2 && i.y < nextTop && i.x + i.w > r.x0 - 12 && i.x < r.x1 + 12));
  let y = r.y1, h = 0;
  for (const l of ls) {
    if (!out.length && !/^(附?註|資料來源|說明)/.test(l.s.replace(/\s/g, ''))) break;
    if (l.y - y > 34 || (h && Math.abs(l.h - h) > 1)) break;
    out.push(l); y = l.y; h = h || l.h;
  }
  return out;
}

const pageLabel = pg => {
  const f = toLines(pg.items.filter(i => i.y > pg.h * 0.9 || i.y < pg.h * 0.07)).map(l => l.s.replace(/\s/g, ''));
  return (f.find(s => /^[甲乙丙丁戊己]?[-－—–]?\d+([-－]\d+)?$/.test(s)) || '').replace(/[－—–]/g, '-');
};

/* 整頁：表格＋扣掉表格後的內文行 */
function pageParts(pg) {
  const rs = regions(pg), tables = [], used = new Set(), label = pageLabel(pg);
  let prev = 0, last = null;
  rs.forEach((r, k) => {
    const t = buildTable(pg, r);
    pg.items.forEach(i => inBox(i, r) && used.add(i));
    const cells = t ? t.rows.flatMap(r => r.v) : [];
    // 統計圖的座標格線：沒有中文表頭、大半是空格
    if (!t || !t.rows.length || (t.head.filter(h => /[\u3400-\u9fff]{2}/.test(h)).length < 2 && (cells.filter(Boolean).length < cells.length * 0.6 || !t.head.some(Boolean)))) return;
    const nx = rs.slice(k + 1).find(q => q.y0 > r.y1 && q.x0 < r.x1 && q.x1 > r.x0);
    const nt = notesOf(pg, r, nx ? nx.y0 : pg.h * 0.95);
    // 左右並列的兩框（資產｜負債）共用一個橫跨兩框的表名
    const pair = q => q !== r && Math.abs(q.y0 - r.y0) < 3 && Math.abs(q.y1 - r.y1) < 3, sib = rs.find(pair);
    const m = last && pair(last.r) ? last.m : titleOf(pg, sib ? { ...r, x0: Math.min(r.x0, sib.x0), x1: Math.max(r.x1, sib.x1) } : r, prev, t.inner.top);
    last = { r, m };
    nt.forEach(l => l.its.forEach(i => used.add(i))); m.its.forEach(i => used.add(i));
    prev = r.y1;
    tables.push({ frag: m.frag, title: m.title, unitText: m.unit, date: m.date, head: t.head, rows: t.rows, notes: [...(t.inner.notes || []), ...nt.map(l => l.s)].join('\n'), page: pg.n, label, box: [r.x0, r.y0, r.x1, r.y1] });
  });
  return { tables, rest: pg.items.filter(i => !used.has(i)), label };
}

/* ── 內文：依標題階層切段 ── */
const LV = [/^([甲乙丙丁戊己])、\s*/, /^([壹貳參叁参肆伍陸柒捌玖拾]+)、\s*/, /^([一二三四五六七八九十]+)、\s*/, /^[（(]([一二三四五六七八九十]+)[)）]\s*/, /^(\d{1,2})[.．、](?!\d)\s*/, /^[（(](\d{1,2})[)）]\s*/, /^([A-Z])[.．]\s*/];
const levelOf = s => LV.findIndex(r => r.test(s));
const bare = s => s.replace(LV[levelOf(s)] || /^/, '');
const FOOT = /^(前言|索引|目錄|附|[甲乙丙丁戊己])?[-－—–]*\d+([-－]\d+)?$/;
const SECT = /(之?查核|之?審核|之?審定|之?考核|概況|分析|審核意見|(查核|辦理|執行)情形|概述|其他事項)$/;
const bigram = (a, b) => /[A-Za-z0-9]$/.test(a) && /^[A-Za-z]/.test(b) ? ' ' : '';

function bodySize(pages) { // 內文字級＝字數最多者
  const c = {};
  pages.forEach(p => p.items.forEach(i => { const k = Math.round(i.h); c[k] = (c[k] || 0) + i.s.length; }));
  return +(Object.entries(c).filter(([k]) => k >= 11).sort((a, b) => b[1] - a[1])[0] || [12])[0];
}

/* 圖說（「圖1 …」及其續行）排在內文旁或圖的上方，不屬內文 */
function dropCaptions(items) {
  const drop = new Set(), rows = toLines(items).map(l => {
    const cl = [];
    for (const i of l.its) { const c = cl[cl.length - 1]; if (c && i.x - c.r < i.h * 0.8) { c.its.push(i); c.r = i.x + i.w; } else cl.push({ x: i.x, r: i.x + i.w, y: l.y, h: i.h, its: [i] }); }
    return cl;
  });
  rows.forEach((cl, k) => cl.forEach((c, j) => {
    const s = joinItems(c.its);
    if (!/^[圖表]\s?\d{1,3}(?![\d，、。）)及至])/.test(s) || /[。，；]/.test(s)) return;
    c.its.forEach(i => drop.add(i));
    const more = cl.slice(j + 1); if (more.length === 1 && s.length < 6) { more[0].its.forEach(i => drop.add(i)); c.r = more[0].r; c.x2 = more[0].x; } // 「圖1」與圖名間有空格
    for (let n = 1, y = c.y; n < 3 && rows[k + n]; n++) {
      const q = rows[k + n].find(q => q.r - q.x < (c.r - c.x) * 1.02 && (Math.abs(q.x - c.x) < 6 || Math.abs(q.x - c.x2) < 6 || Math.abs((q.x + q.r) / 2 - (c.x + c.r) / 2) < 10));
      if (!q || q.y - y > c.h * 2 || Math.abs(q.h - c.h) > 1) break;
      if (rows[k + n].length === 1 && Math.abs(q.x - c.x) < 6 && q.x < 120) break; // 靠左單欄＝內文
      q.its.forEach(i => drop.add(i)); y = q.y;
    }
  }));
  return items.filter(i => !drop.has(i));
}

function sections(parts, B) {
  const out = [], st = []; // st[level] = 標題
  let cur = null, head = null, prev = null;
  const start = (lv, s, big, l, pt) => {
    for (let k = Math.floor(lv); k < 9; k++) if (k >= lv) st[k] = undefined;
    if (lv % 1) st[Math.ceil(lv)] = undefined;
    cur = { y: l.y, lv, no: levelOf(s) >= 0 ? s.match(LV[levelOf(s)])[1] : '', title: s, size: l.h, page: pt.page, label: pt.label, paras: [], up: null };
    st[Math.ceil(lv)] = cur; cur.up = st.slice(0, Math.ceil(lv)).filter(Boolean);
    out.push(cur); head = { l, page: pt.page, big };
  };
  for (const pt of parts) {
    const ls = toLines(dropCaptions(pt.rest.filter(i => i.h > B * 0.88))).filter(l => !(FOOT.test(l.s.replace(/\s/g, '')) && (l.y > pt.h * 0.88 || l.y < pt.h * 0.08)));
    const left = Math.min(...ls.map(l => l.x));
    for (const l of ls) {
      if (/[.·…‥]{4,}/.test(l.s)) { cur = head = null; continue; } // 目錄、索引
      const big = l.h >= B + 1.2 && /[\u3400-\u9fff]{2}/.test(l.s), lv = levelOf(l.s), sq = l.s.replace(/\s/g, '');
      if (big) {
        const near = head && head.big && prev === head.l && (head.page !== pt.page || l.y - head.l.y < l.h * 2.4);
        const sameSize = near && Math.abs(head.l.h - l.h) < 0.6;
        if (lv >= 0 && !(sameSize && cur && !SECT.test(cur.title) && /[，、]$/.test(cur.title))) start(lv, l.s, true, l, pt);
        else if (sameSize && cur && !cur.paras.length && !(cur.title.length < 24 && /(主管|基金|（.{2,6}）|\(.{2,6}\))$/.test(cur.title) && !/[，、；]/.test(bare(cur.title))) && !(SECT.test(cur.title) && cur.title.length < 24)) { cur.title += bigram(cur.title, l.s) + l.s; head.l = l; head.page = pt.page; }
        else { // 無編號標題（主管下僅一基金、或僅一項意見）
          const up = st.filter(Boolean).pop(), half = up && up.lv % 1;
          // 接在編號標題之下為其下半層；接在另一個無編號標題之後則同層取代，但「主管」之後的基金要再下一層
          start(!up ? 0.5 : half ? up.lv + (isDept(up.title) && !isDept(l.s) ? 1 : 0) : up.lv + 0.5, l.s, true, l, pt);
        }
      } else if (lv >= 2 && lv <= 4 && sq.length < 34 && SECT.test(sq) && !/[，。；：]/.test(sq) && l.r < pt.w * 0.8) start(lv, l.s, false, l, pt);
      else if (cur) {
        const P = cur.paras, last = P[P.length - 1];
        if (!last || (l.x > left + B && /[。：:；]$/.test(last.s)) || (lv >= 3 && l.x > left + B && /[。：:；]$/.test(last.s))) P.push({ s: l.s, page: pt.page });
        else last.s += bigram(last.s, l.s) + l.s;
      }
      prev = l;
    }
  }
  return out;
}

const key = s => bare(tight(s)).replace(/[^\u3400-\u9fff0-9A-Za-z]/g, '');
const isDept = s => /主管$/.test(s.replace(/\s/g, ''));
function whereOf(s) {
  const up = s.up, d = up.concat(s).filter(u => isDept(u.title)).pop(), di = d ? up.indexOf(d) : -1;
  const op = up.filter(u => /^重要審核意見$/.test(bare(u.title))).pop();
  const unit = d === s ? '' : (up.slice(di + 1).filter(u => u !== op && !SECT.test(u.title)).map(u => bare(u.title)).pop() || (!op && !SECT.test(s.title) && s.title.length < 40 ? bare(s.title) : ''));
  const cat = up.slice(0, di < 0 ? up.length : di).map(u => bare(u.title)).filter(t => /(基金|部分|決算)$/.test(t)).pop() || '';
  return { dept: d ? bare(d.title) : '', unit, cat, op };
}
function toRecords(secs) {
  const recs = [];
  for (const s of secs) {
    const up = s.up, { dept, unit, cat, op } = whereOf(s);
    const isTop = bare(s.title) === '重要審核意見';
    const kind = op && s.size > 0 ? '重要審核意見' : /年度重要審核意見追蹤/.test(s.title) || up.some(u => /年度重要審核意見追蹤/.test(u.title)) ? '上年度意見追蹤' : '查核說明';
    if (isTop && !s.paras.length) continue;
    const text = s.paras.map(p => p.s).join('\n');
    if (!text) continue;
    const reply = s.paras.map(p => { const k = p.s.search(/據[^，。；]{0,14}復[：:稱，]/); return k < 0 ? '' : ((p.s.match(/^([（(]?[\dA-Z]+[)）.])/) || [''])[0] + p.s.slice(k)); }).filter(Boolean).join('\n');
    const asked = [...text.replace(/\n/g, '').matchAll(/[^。；]*?(?:函請|函囑|通知)([^，。；]{2,40}?)(督促|切實|積極|確實|賡續|研謀|檢討|改善|注意|查明|妥|加強|研議|查處)/g)].map(m => m[1]);
    recs.push({ kind, cat, dept, unit, section: isTop ? '' : op ? bare(op.title) : bare(s.title), no: s.no, title: bare(s.title), text, reply, asked: [...new Set(asked)].join('、'), page: s.page, label: s.label });
  }
  return recs;
}

/* 「決算審核結果重要審核意見彙總索引」→ 應有意見清單，供核對是否漏抓 */
function readIndex(pages) {
  const out = []; let on = false, dept = '', buf = '';
  for (const pg of pages) {
    const ls = toLines(pg.items), all = ls.slice(0, 4).map(l => l.s.replace(/\s/g, '')).join('');
    if (/重要審核意見彙總索引/.test(all) && !/目錄/.test(all)) on = true;
    if (!on) continue;
    const lead = ls.filter(l => /([.·…‥．]{2,}|[^\d年度第])\s*[甲乙丙]\s*[-－—–]\s*\d+$/.test(l.s));
    if (!lead.length) { if (out.length) break; continue; }
    for (const l of ls) {
      const sq = l.s.replace(/\s/g, '');
      if (/彙總索引/.test(sq) || (FOOT.test(sq) && !/[.·…‥．]{2}$/.test(buf))) continue; // 點線後單獨一行的頁碼不是頁尾
      const m = sq.match(/^(.*?)[.·…‥．]*([甲乙丙])[-－—–](\d+)$/);
      if (m) { out.push({ dept, title: (buf + m[1]).replace(/[.·…‥．]+$/, ''), label: m[2] + '-' + m[3] }); buf = ''; }
      else if (!buf && (isDept(sq.replace(/[（(].*?[)）]$/, '')) || l.h > 14.8 || /^(省市|各)?地方政府$/.test(bare(sq)))) { dept = isDept(sq.replace(/[（(].*?[)）]$/, '')) ? bare(sq).replace(/[（(]公開.*$/, '') : /^(省市|各)?地方政府$/.test(bare(sq)) ? '' : dept; }
      else buf += sq;
    }
  }
  return out;
}

/* ── 整份報告 ── */
function yearOf(pages, name) {
  const t = pages.slice(0, 12).map(p => p.items.map(i => i.s).join('')).join('').replace(/\s/g, '');
  const m = t.match(/中華民國([\d〇○一二三四五六七八九十百]{2,4})年度/) || t.match(/(\d{2,3})年度/) || name.match(/(\d{2,3})/);
  return m ? cnNum(m[1]) : null;
}
function extract(pages, name = '') {
  const B = bodySize(pages), parts = pages.map(p => ({ ...pageParts(p), page: p.n, w: p.w, h: p.h }));
  const secs = sections(parts, B), records = toRecords(secs), index = readIndex(pages);
  const tables = mergeTables(joinSpreads(parts.flatMap(p => p.tables))).filter(t => !/^圖\d/.test(t.title || t.frag)); // 統計圖下附的刻度框不算表
  for (const t of tables) { // 表格所屬主管／基金：取其上方最近的標題
    const s = secs.filter(s => s.page < t.page || (s.page === t.page && s.y < t.box[1])).pop(), w = s ? whereOf(s) : { dept: '', unit: '', cat: '' };
    Object.assign(t, { dept: w.dept, unit: w.unit, cat: w.cat });
    if (!t.title) { t.auto = true; t.title = t.frag || [w.unit || w.dept, s && SECT.test(s.title) ? bare(s.title) : ''].filter(Boolean).join('－') || '（無標題）'; }
    checkTable(t);
  }
  const ks = records.filter(r => r.kind === '重要審核意見').map(r => key(r.title));
  // 索引與內文用字常有小出入（第二期／第2期），以相鄰兩字的重疊率比對
  const grams = k => new Set([...k].map((c, i) => c + (k[i + 1] || '')));
  const gs = ks.map(grams);
  index.forEach(x => { const g = grams(key(x.title)); let best = 0; gs.forEach((q, i) => { let n = 0; for (const t of g) if (q.has(t)) n++; const r = n / Math.min(g.size, q.size); if (n > 5 && r >= 0.7 && r > best) { best = r; x.hit = i; } }); x.found = best > 0; });
  const ops = records.filter(r => r.kind === '重要審核意見'), nz = s => s.replace(/\s|（.*?）|\(.*?\)/g, '');
  index.forEach(x => { if (x.found) x.deptOk = !x.dept || nz(ops[x.hit].dept) === nz(x.dept); });
  tables.forEach(t => { t.main = mainOf(t.title); audit(t); }); crossAudit(tables);
  return { noText: pages.filter(p => p.img && p.items.reduce((a, i) => a + i.s.length, 0) < 15).map(p => p.n), name, year: yearOf(pages, name), pages: pages.length, chars: pages.reduce((a, p) => a + p.items.reduce((b, i) => b + i.s.length, 0), 0), records, index, tables };
}
/* 對開表：標題與欄位分印在左右兩頁，列數相同時左右接合 */
function joinSpreads(ts) {
  const out = [];
  for (let i = 0; i < ts.length; i++) {
    const a = ts[i], b = ts[i + 1];
    if (b && b.page === a.page + 1 && !a.title && a.frag && (b.title || b.frag) && a.rows.length === b.rows.length && a.rows.length > 2 && Math.abs(a.box[1] - b.box[1]) < 12
      && b.rows.filter(r => !r.v[0] || isNum(r.v[0])).length > b.rows.length * 0.7) {
      out.push({ ...a, title: a.frag + (b.title || b.frag), unitText: b.unitText || a.unitText, date: a.date + b.date, head: a.head.concat(b.head), rows: a.rows.map((r, k) => ({ x: r.x, v: r.v.concat(b.rows[k].v) })), notes: [a.notes, b.notes].filter(Boolean).join('\n'), spread: true }); i++;
    } else out.push(a);
  }
  return out;
}
/* 勾稽：比較增減金額＝前一欄（審定／決算）－預算。被減數欄由資料決定，七成以上相符才採信，其餘列標為不符 */
function checkTable(t) {
  const val = s => { s = (s || '').trim(); return NIL.test(s) ? 0 : toNumber(s); };
  const c = t.head.findIndex((h, i) => i > 1 && /比較/.test(h) && /(金額|增減數|增減)$/.test(h));
  if (c < 2) return;
  const pc = h => /[％%]$|百分比$/.test(h);
  let best = null, b = c - 1;
  while (b > 1 && pc(t.head[b])) b--; // 跳過占比欄
  for (let a = 1; a < b; a++) {
    if (pc(t.head[a])) continue;
    const rs = t.rows.map((r, k) => [k, val(r.v[a]), val(r.v[b]), val(r.v[c])]).filter(q => q.every(x => x !== null) && (q[1] || q[2] || q[3]));
    const bad = rs.filter(q => ![Math.abs(q[2] - q[1]), Math.abs(Math.abs(q[2]) - Math.abs(q[1]))].some(d => Math.abs(d - Math.abs(q[3])) <= 1.01));
    if (rs.length >= 3 && bad.length <= rs.length * 0.3 && (!best || bad.length < best.bad.length)) best = { a, n: rs.length, bad };
  }
  if (!best) return;
  t.check = { n: best.n, bad: best.bad.length, desc: `${t.head[b]}－${t.head[best.a]}＝${t.head[c]}` };
  best.bad.forEach(q => { t.rows[q[0]].bad = { col: c, expect: Math.round((q[2] - q[1]) * 100) / 100 }; });
}
/* 「（續）」表接回前表 */
function mergeTables(ts) {
  const out = [];
  for (const t of ts) {
    const base = t.title.replace(CONT, ''), p = out.slice(-3).reverse().find(q => q.base && q.base === base && q.head.length === t.head.length);
    if (p && t.page - p.last <= 2 && (CONT.test(t.title) || t.head.join() === p.head.join())) { p.rows.push(...t.rows); p.last = t.page; if (t.notes && !p.notes.includes(t.notes)) p.notes += (p.notes ? '\n' : '') + t.notes; continue; }
    out.push({ ...t, title: base, base, last: t.page });
  }
  return out;
}

/* 主要表：各基金的審定決算表（表名固定）；審核意見裡的「表N」與概況表不算。政事型基金為「基金來源、用途及餘絀」，沒有撥補表 */
function mainOf(title) {
  const s = title.replace(/\s/g, '').replace(/[（(].*?[）)]/g, '');
  if (/^表\d|概況|明細|總決算/.test(s) || !/審定.*表$/.test(s)) return '';
  const k = /撥補/.test(s) ? '餘絀撥補表' : /現金流量|資金運用/.test(s) ? '現金流量表' : /平衡表|平衡綜計表|資產負債/.test(s) ? '平衡表' : /來源.*用途/.test(s) ? '基金來源用途餘絀表' : /收支|損益/.test(s) ? '收支餘絀表' : '';
  return k && /綜計|簡表|簡明/.test(s) ? '綜計表／簡表' : k;
}

/* 檢誤：四張主要表的細項加總、表內公式與跨表勾稽。結果放 t.issues＝[{rule,row,col,got,expect}]、t.tested＝{規則:比對次數}；公式經 88～114 年度報告試算才收錄 */
const amt = s => { s = (s || '').trim(); return !s ? null : NIL.test(s) ? 0 : toNumber(s.replace(/^[＋+]\s*/, '')); };
const PL = '(賸餘|餘絀|短絀)', FUND_BAL = '(基金餘額|累積)', CASH_NET = /^(本期)?現金及約當現金之?(淨增|淨減|增加|減少)/, EQUITY = '淨值|權益|業主權益|基金餘額|淨資產|基金餘額及餘絀';
const FORMULA = { // [科目, [來源科目, 正負號, 可省略]…]；同名科目取第一個
  收支餘絀表: [
    [`^(業務|作業)${PL}`, ['^(業務|作業)收入$', 1], ['^(業務成本與費用|作業成本與費用|作業支出)$', -1]],
    [`^(業務|作業)外${PL}`, ['^(業務|作業)外收入$', 1], ['^(業務|作業)外(費用|支出)$', -1]],
    [`^本(期|年度)${PL}`, [`^(業務|作業)${PL}`, 1], [`^(業務|作業)外${PL}`, 1], ['^非常(賸餘|餘絀|短絀|損益)', 1, 1], ['^會計原則', 1, 1]],
    ['^營業毛利', ['^營業收入$', 1], ['^營業成本$', -1]],
    ['^營業(利益|淨利|損失)', ['^營業毛利', 1], ['^營業費用$', -1]],
    ['^營業外(利益|損失)', ['^營業外收入$', 1], ['^營業外費用$', -1]],
    ['^稅前(淨利|純益|盈餘)', ['^營業(利益|淨利|損失)', 1], ['^營業外(利益|損失)', 1]],
    ['^本期(淨利|純益)', ['^稅前(淨利|純益)', 1], ['^所得稅', -1]]],
  基金來源用途餘絀表: [[`^本期${PL}`, ['^基金來源$', 1], ['^基金用途$', -1]]],
  平衡表: [['^(合計|總計|資產合計|資產總計)$', ['^資產(總額)?$', 1]], ['^資產(總額)?$', ['^負債(總額)?$', 1], [`^(${EQUITY})(總額)?$`, 1]]],
  現金流量表: [['^期末現金', ['^期初現金', 1], [CASH_NET.source, 1]]],
};
const TOPS = { 收支餘絀表: /^(業務|作業|營業)外?(總)?(收入|成本|支出|費用|毛利|利益|損失|賸餘|餘絀|短絀)|^(本期|本年度|稅前|所得稅|非常|會計原則|繼續|停業)/, 基金來源用途餘絀表: /^(基金來源|基金用途|本期|本年度|期初|期末|解繳(國|公)庫$)/, 餘絀撥補表: /之部$|^未分配|^待填補/ };
function audit(t) {
  t.issues = t.rows.flatMap((r, row) => r.bad ? [{ rule: '比較增減', row, col: r.bad.col, got: amt(r.v[r.bad.col]), expect: r.bad.expect }] : []); t.tested = t.check ? { 比較增減: t.check.n } : {};
  if (!t.main || t.main === '綜計表／簡表') return;
  const R = t.rows, nm = R.map(r => (r.v[0] || '').replace(/\s/g, '').replace(/^([（(]?[一二三四五六七八九十\d]+[）)、.．])+/, '')), bs = t.main === '平衡表';
  const cols = t.head.map((h, c) => c).filter(c => c && !/[％%]|修正|增減/.test(t.head[c]) && R.some(r => amt(r.v[c]))), at = re => nm.findIndex(s => new RegExp(re).test(s)), near = (a, b) => Math.abs(a - b) <= 3.5;
  // 每個金額欄各驗一次；terms＝[[列, ±1]]
  const eq = (rule, row, terms) => cols.flatMap(col => {
    const got = amt(R[row].v[col]), ns = terms.map(([k]) => amt(R[k].v[col])); if (got === null || ns.some((n, i) => n === null && R[terms[i][0]].v[col])) return [];
    const sum = ns.reduce((a, n, i) => a + (rule === '細項加總' && /^減[：:]|^累積短絀$/.test(nm[terms[i][0]]) ? -Math.abs(n) : terms[i][1] * n), 0);
    if (!got && !sum) return [];
    const ok = d => Math.abs(d) <= 1.01 + terms.length * 0.5;
    return [{ rule, row, col, got, expect: Math.round(sum * 100) / 100, ok: ok(got - sum) || (/^累積餘絀/.test(nm[row]) && ok(Math.abs(got) - Math.abs(sum))) }];
  });
  const add = os => os.forEach(({ ok, ...o }) => { t.tested[o.rule] = (t.tested[o.rule] || 0) + 1; if (!ok) t.issues.push(o); });
  const formula = (z, ...ts) => { const i = at(z), u = ts.map(([re, g, opt]) => [at(re), g, opt]); if (i >= 0 && u.every(([k, , opt]) => k >= 0 || opt)) add(eq('表內公式', i, u.filter(([k]) => k >= 0))); };
  // 細項加總：依縮排找細項；換頁後縮排會整塊位移，故幾種取法取不符最少者
  const mid = t.main === '餘絀撥補表' && nm.some(s => /者$/.test(s)), x0 = Math.min(...R.map(r => r.x ?? 1e9)), TOP = mid ? /之部$/ : TOPS[t.main], top = i => TOP.test(nm[i]) && (t.main !== '收支餘絀表' || R[i].x <= x0 + 3);
  const big = new RegExp(`^(資產|負債|${EQUITY})$`), end = /合計|總計|總額$/, sums = []; t.skip = false;
  if (t.main !== '現金流量表') R.forEach((r, i) => {
    if (r.x == null || end.test(nm[i]) || (TOP && !(top(i) && /收入|成本|支出|費用|之部|來源|用途/.test(nm[i])))) return;
    let j = i + 1; while (j < R.length && (TOP ? !top(j) : !end.test(nm[j]) && !big.test(nm[j]) && (big.test(nm[i]) || R[j].x > r.x + 3.5))) j++;
    const b = R.slice(i + 1, j).map((q, k) => [i + 1 + k, 1]), x = k => R[k].x ?? 1e9; if (!b.length) return;
    if (bs && big.test(nm[i]) && b.reduce((a, [k]) => a.some(v => near(v, x(k))) ? a : [...a, x(k)], []).length > 3) t.skip = true; // 縮排雜亂（88 年度），無法判讀上下層
    const lo = Math.min(...b.map(([k]) => x(k))), x1 = x(i + 1), who = mid ? b.filter(([k]) => /者$/.test(nm[k])) : [];
    sums.push((who.length ? [who] : [b.filter(([k]) => near(x(k), x1)), b.filter(([k]) => near(x(k), lo)), b.filter(([k]) => x(k) <= x1 + 3.5), b]).map(k => eq('細項加總', i, k)).reduce((a, o) => o.filter(q => !q.ok).length < a.filter(q => !q.ok).length ? o : a));
  });
  if (!t.skip) sums.forEach(add);
  (FORMULA[t.main] || []).forEach(q => formula(...q));
  if (t.main === '基金來源用途餘絀表' && nm.slice(at('^期初' + FUND_BAL) + 1, Math.max(0, at('^期末' + FUND_BAL))).every(s => /^解繳(國|公)庫$/.test(s))) formula('^期末' + FUND_BAL, [`^本期${PL}`, 1], ['^期初' + FUND_BAL, 1], ['^解繳(國|公)庫$', -1, 1]);
  if (t.main === '餘絀撥補表' && !mid) { formula('^未分配(賸餘|盈餘)$', ['^(賸餘|盈餘)之部$', 1], ['^分配之部$', -1]); formula('^待填補之?(短絀|虧損)$', ['^(短絀|虧損)之部$', 1], ['^填補之部$', -1]); }
  if (t.main === '現金流量表') {
    const net = nm.map((s, i) => /活動之(淨現金|現金淨)流/.test(s) ? i : -1).filter(i => i >= 0), z = at(CASH_NET), fx = at('^匯率');
    if (z > 0 && net.length === 3) add(eq('表內公式', z, [...net, fx].filter(k => k >= 0).map(k => [k, 1])));
    net.forEach((i, k) => { // 業務活動先有「未計利息股利之現金流入」小計，從該列起加
      let s = []; for (let j = i - 1; j >= 0 && !/活動之(現金流量|淨現金|現金淨)/.test(nm[j]); j--) { s.push([j, 1]); if (!k && /^未計利息股利之現金/.test(nm[j])) break; }
      if (s.length) add(eq('細項加總', i, s));
    });
  }
  R.forEach((r, row) => { const col = r.v[0] ? -1 : r.v.findIndex((v, c) => c && /\d{3}/.test(v)); if (col > 0) t.issues.push({ rule: '科目名稱空白', row, col, got: amt(r.v[col]), expect: null }); });
}
/* 跨表：同一基金的收支表餘絀＝撥補表餘絀；非營業基金的期初、期末現金＝平衡表現金（國營事業約當現金範圍不同，不比） */
function crossAudit(ts) {
  const U = new Map(), clean = s => (s || '').replace(/\s/g, '');
  for (const t of ts) if (t.main && t.main !== '綜計表／簡表' && !/彙總/.test(t.title)) { // 校務基金彙總表的約當現金與沖銷口徑不同
     const u = clean(t.title).replace(/(收支餘絀|基金來源|來源、?用途|餘絀撥補|盈虧撥補|損益計算|餘絀審定後|盈虧審定後|收支|損益|審定後).*$/, ''); U.has(u) || U.set(u, {}); U.get(u)[t.main] ??= t; }
  const cell = (t, re, c) => { const row = t.rows.findIndex(r => re.test(clean(r.v[0]))); return row < 0 || c < 1 ? null : { row, col: c, n: amt(t.rows[row].v[c]) }; };
  const rec = (rule, t, a, b, other) => { if (!a || a.n === null || b === null) return; t.tested[rule] = (t.tested[rule] || 0) + 1; if (Math.abs(a.n - b) > 1.51) t.issues.push({ rule, row: a.row, col: a.col, got: a.n, expect: b, ref: other.title }); };
  for (const m of U.values()) {
    const i = m.收支餘絀表, a = m.餘絀撥補表, s = m.現金流量表, b = m.平衡表, fin = t => t.head.findIndex((h, c) => c && /審定數(／金額)?$/.test(h));
    if (i && a) {
      const x = cell(i, /^母公司業主/, fin(i)) || cell(i, /^本(期|年度)(賸餘|餘絀|淨利|短絀|淨損)/, fin(i)), // 合併報表：撥補以歸屬母公司業主數為準
        [p, q] = [/^本(期|年度)(賸餘|淨利)$/, /^本(期|年度)(短絀|淨損)$/].map(re => cell(a, re, fin(a))), n = v => v ? Math.abs(v.n || 0) : 0;
      if (x && (p || q)) rec('收支表＝撥補表', a, { ...(p && p.n ? p : q || p), n: n(p) - n(q) }, x.n, i);
    }
    if (s && b && !/盈虧/.test(s.title)) {
      const c = s.head.findIndex((h, k) => k && /決算|審定/.test(h) && !/增減|[％%]/.test(h)), [now, old] = b.head.map((h, k) => k).filter(k => k && !/增減|[％%]/.test(b.head[k])), B = k => k ? cell(b, /^(現金|銀行存款)$/, k)?.n ?? null : null;
      rec('現金流量表＝平衡表', s, cell(s, /^期末現金/, c), B(now), b); rec('現金流量表＝平衡表', s, cell(s, /^期初現金/, c), B(old), b);
    }
  }
}

root.AuditCore = { mainOf, extract, readIndex, sections, bodySize, key, readPage, pageParts, toLines, tight, fix, isNum, toNumber, cnNum, regions, CONT };
})(typeof window !== 'undefined' ? window : globalThis);
