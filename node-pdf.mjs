// 讓瀏覽器版 vendor/pdfjs.js 能在 Node 跑（只取文字與框線，不需要畫布）
import fs from 'fs'; import os from 'os'; import path from 'path'; import { pathToFileURL } from 'url';
import './vendor/pdfjs.js'; import './core.js';
globalThis.DOMMatrix ??= class { constructor() { Object.assign(this, { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }); } };
globalThis.Path2D ??= class { addPath() {} };
globalThis.ImageData ??= class {};
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pdfjs-'));
process.on('exit', () => fs.rmSync(dir, { recursive: true, force: true }));
const put = (n, s) => { const p = path.join(dir, n); fs.writeFileSync(p, Buffer.from(s, 'base64')); return pathToFileURL(p).href; };
const warn = console.log; console.log = () => {}; // 略過 pdf.js「請用 legacy build」提示
const pdfjs = await import(put('pdf.mjs', PDFJS_B64.code)); console.log = warn;
pdfjs.GlobalWorkerOptions.workerSrc = put('worker.mjs', PDFJS_B64.worker);
export const C = globalThis.AuditCore;
export async function readPdf(file) {
  const doc = await pdfjs.getDocument({ data: new Uint8Array(fs.readFileSync(file)), ...PDF_OPTS }).promise, pages = [];
  for (let p = 1; p <= doc.numPages; p++) { const pg = await doc.getPage(p); pages.push(await C.readPage(pdfjs, pg)); pg.cleanup(); }
  await doc.destroy();
  return pages;
}
