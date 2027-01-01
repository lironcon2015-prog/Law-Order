// xlsx.js — קורא XLSX מינימלי בדפדפן, ללא ספריות חיצוניות.
// ZIP מפוענח ידנית + DecompressionStream('deflate-raw') (נתמך בכל דפדפן מודרני).
// מחזיר גיליונות כמערך דו-ממדי של ערכים (מחרוזות/מספרים/תאריכי ISO).

import { castCell } from './model.js';

const SIG_EOCD = 0x06054b50;
const SIG_EOCD64_LOC = 0x07064b50;
const SIG_CEN = 0x02014b50;

/* ---------- ZIP ---------- */

function findEOCD(view, len) {
  const max = Math.min(len, 0xffff + 22);
  for (let i = 22; i <= max; i++) {
    const p = len - i;
    if (view.getUint32(p, true) === SIG_EOCD) return p;
  }
  return -1;
}

async function inflateRaw(bytes) {
  if (typeof DecompressionStream === 'undefined') {
    throw new Error('הדפדפן אינו תומך בפענוח קבצי Excel. השתמש ב-CSV.');
  }
  const ds = new DecompressionStream('deflate-raw');
  const stream = new Blob([bytes]).stream().pipeThrough(ds);
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** מפרק ZIP למפה: שם קובץ → Uint8Array */
export async function unzip(arrayBuffer) {
  const bytes = new Uint8Array(arrayBuffer);
  const view = new DataView(arrayBuffer);
  const eocd = findEOCD(view, bytes.length);
  if (eocd < 0) throw new Error('הקובץ אינו ZIP/XLSX תקין');

  let count = view.getUint16(eocd + 10, true);
  let cdOffset = view.getUint32(eocd + 16, true);

  // ZIP64 — כאשר יש יותר מ-65535 רשומות או קובץ >4GB
  if (cdOffset === 0xffffffff || count === 0xffff) {
    for (let p = eocd - 20; p >= 0; p--) {
      if (view.getUint32(p, true) === SIG_EOCD64_LOC) {
        const eocd64 = Number(view.getBigUint64(p + 8, true));
        count = Number(view.getBigUint64(eocd64 + 32, true));
        cdOffset = Number(view.getBigUint64(eocd64 + 48, true));
        break;
      }
    }
  }

  const decoder = new TextDecoder('utf-8');
  const files = new Map();
  let p = cdOffset;
  for (let i = 0; i < count; i++) {
    if (view.getUint32(p, true) !== SIG_CEN) break;
    const method = view.getUint16(p + 10, true);
    const compSize = view.getUint32(p + 20, true);
    const nameLen = view.getUint16(p + 28, true);
    const extraLen = view.getUint16(p + 30, true);
    const commentLen = view.getUint16(p + 32, true);
    const localOffset = view.getUint32(p + 42, true);
    const name = decoder.decode(bytes.subarray(p + 46, p + 46 + nameLen));
    files.set(name, { method, compSize, localOffset });
    p += 46 + nameLen + extraLen + commentLen;
  }

  const out = new Map();
  for (const [name, meta] of files) {
    const lo = meta.localOffset;
    const nameLen = view.getUint16(lo + 26, true);
    const extraLen = view.getUint16(lo + 28, true);
    const start = lo + 30 + nameLen + extraLen;
    const raw = bytes.subarray(start, start + meta.compSize);
    out.set(name, meta.method === 0 ? raw : await inflateRaw(raw));
  }
  return out;
}

/* ---------- XML ---------- */

const td = new TextDecoder('utf-8');
const parser = new DOMParser();

function parseXml(bytes) {
  return parser.parseFromString(td.decode(bytes), 'application/xml');
}

/** אלמנטים לפי שם, בלי קשר לקידומת: קבצים ממערכות ‎.NET כותבים ‎<x:row> במקום ‎<row> */
const tags = (node, name) => node.getElementsByTagNameNS('*', name);

/* ---------- תאריכים ---------- */

// תבניות מובנות: תאריך, ובנפרד שעה/משך (h:mm, [h]:mm:ss) — אלה שעות עבודה ולא תאריך
const BUILTIN_DATE_FMTS = new Set([14, 15, 16, 17, 22, 27, 30, 36, 50, 57]);
const BUILTIN_TIME_FMTS = new Set([18, 19, 20, 21, 45, 46, 47]);

/** הפרש לוח השנה 1904 (קבצים ממק ישן) מהלוח הרגיל */
const EPOCH_1904 = 1462;

function serialToISO(serial) {
  if (!Number.isFinite(serial) || serial <= 0) return null;
  const ms = Math.round((serial - 25569) * 86400000); // 25569 = ימים בין 1899-12-30 ל-1970-01-01
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return null;
  return d.toISOString().slice(0, 10);
}

/** באקסל שעה היא חלק מיממה: 0.0625 = שעה וחצי. מוחזר כמספר שעות עשרוני */
const dayFractionToHours = (n) => Math.round(n * 24 * 10000) / 10000;

/** סוג התבנית: 'date' / 'time' / '' (מספר רגיל) */
export function formatKind(code) {
  // המקטע הראשון (ערך חיובי), בלי טקסט קבוע: "…", תו אחרי \, וריפוד אחרי _ או *
  const s = String(code || '').split(';')[0].replace(/"[^"]*"/g, '').replace(/\\./g, '').replace(/[_*]./g, '');
  if (/\[(h+|m+|s+)\]/i.test(s)) return 'time';      // משך מצטבר: [h]:mm
  const bare = s.replace(/\[[^\]]*\]/g, '').replace(/am\/pm|a\/p/gi, '');
  if (/^\s*general\s*$/i.test(bare)) return '';
  if (/[dy]/i.test(bare)) return 'date';
  if (/[hs]/i.test(bare)) return 'time';
  return /m/i.test(bare) ? 'date' : '';               // mmm — שם חודש
}

/** בונה מפה: styleIndex → 'date' / 'time' (רק לתאים שמעוצבים כך) */
function buildDateStyleMap(stylesDoc) {
  const dateStyles = new Map();
  if (!stylesDoc) return dateStyles;
  const custom = new Map();
  for (const nf of tags(stylesDoc, 'numFmt')) {
    custom.set(nf.getAttribute('numFmtId'), formatKind(nf.getAttribute('formatCode')));
  }
  const xfs = tags(stylesDoc, 'cellXfs')[0];
  if (!xfs) return dateStyles;
  const list = tags(xfs, 'xf');
  for (let i = 0; i < list.length; i++) {
    const id = list[i].getAttribute('numFmtId');
    if (id === null) continue;
    const kind = custom.has(id) ? custom.get(id)
      : BUILTIN_DATE_FMTS.has(Number(id)) ? 'date' : BUILTIN_TIME_FMTS.has(Number(id)) ? 'time' : '';
    if (kind) dateStyles.set(i, kind);
  }
  return dateStyles;
}

/* ---------- גיליונות ---------- */

function colToIndex(ref) {
  const m = /^([A-Z]+)/.exec(ref || '');
  if (!m) return 0;
  let n = 0;
  for (const ch of m[1]) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

function sheetToRows(doc, shared, dateStyles, dateShift = 0) {
  const rows = [];
  const rowEls = tags(doc, 'row');
  for (let i = 0; i < rowEls.length; i++) {
    const rowEl = rowEls[i];
    const rowIdx = Number(rowEl.getAttribute('r') || rows.length + 1) - 1;
    const cells = [];
    const cellEls = tags(rowEl, 'c');
    for (let j = 0; j < cellEls.length; j++) {
      const c = cellEls[j];
      // תא בלי כתובת יושב מיד אחרי התא שלפניו
      const ref = c.getAttribute('r');
      const idx = ref ? colToIndex(ref) : cells.length;
      const t = c.getAttribute('t');
      let value = null;

      if (t === 'inlineStr') {
        const ts = tags(c, 't');
        let s = '';
        for (let k = 0; k < ts.length; k++) s += ts[k].textContent;
        value = s;
      } else {
        const v = tags(c, 'v')[0];
        const raw = v ? v.textContent : null;
        if (raw === null || raw === '') value = null;
        else if (t === 's') value = shared[Number(raw)] ?? '';
        else if (t === 'b') value = raw === '1';
        else if (t === 'e') value = null;
        else if (t === 'str') value = raw;
        else {
          const n = Number(raw);
          const styleIdx = Number(c.getAttribute('s') || -1);
          const kind = dateStyles.get(styleIdx);
          if (!Number.isFinite(n)) value = raw;
          // ערך קטן מיממה בתא שעוצב כתאריך הוא שעה בלבד
          else if (kind === 'time' || (kind === 'date' && n > 0 && n < 1)) value = dayFractionToHours(n);
          else value = kind === 'date' ? (serialToISO(n + dateShift) ?? n) : n;
        }
      }
      cells[idx] = value;
    }
    for (let k = 0; k < cells.length; k++) if (cells[k] === undefined) cells[k] = null;
    rows[rowIdx] = cells;
  }
  for (let k = 0; k < rows.length; k++) if (!rows[k]) rows[k] = [];
  return rows;
}

/** טווחי תאים ממוזגים לאורך כמה שורות: [{ r1, r2, c }] (אינדקסים מ-0) */
function verticalMerges(doc) {
  const out = [];
  for (const m of tags(doc, 'mergeCell')) {
    const hit = /^([A-Z]+)(\d+):[A-Z]+(\d+)$/.exec(m.getAttribute('ref') || '');
    if (hit && hit[3] !== hit[2]) out.push({ r1: Number(hit[2]) - 1, r2: Number(hit[3]) - 1, c: colToIndex(hit[1]) });
  }
  return out;
}

/**
 * קורא קובץ XLSX ומחזיר [{ name, rows, merges }].
 * rows = מערך שורות, כל שורה מערך ערכים (null לתא ריק).
 */
export async function readWorkbook(file) {
  const buf = await file.arrayBuffer();
  const files = await unzip(buf);

  // מחרוזות משותפות
  const shared = [];
  const ssBytes = files.get('xl/sharedStrings.xml');
  if (ssBytes) {
    const doc = parseXml(ssBytes);
    const sis = tags(doc, 'si');
    for (let i = 0; i < sis.length; i++) {
      const ts = tags(sis[i], 't');
      let s = '';
      for (let k = 0; k < ts.length; k++) {
        // דילוג על rPh (פונטיקה יפנית) — לא רלוונטי אך מזיק אם נכלל
        if (ts[k].parentNode && ts[k].parentNode.localName === 'rPh') continue;
        s += ts[k].textContent;
      }
      shared.push(s);
    }
  }

  const dateStyles = buildDateStyleMap(files.get('xl/styles.xml') ? parseXml(files.get('xl/styles.xml')) : null);

  // מיפוי rId → target
  const relMap = new Map();
  const relBytes = files.get('xl/_rels/workbook.xml.rels');
  if (relBytes) {
    const doc = parseXml(relBytes);
    for (const rel of tags(doc, 'Relationship')) {
      relMap.set(rel.getAttribute('Id'), rel.getAttribute('Target'));
    }
  }

  const wbBytes = files.get('xl/workbook.xml');
  if (!wbBytes) throw new Error('לא נמצא גיליון בקובץ');
  const wbDoc = parseXml(wbBytes);

  const pr = tags(wbDoc, 'workbookPr')[0];
  const dateShift = ['1', 'true'].includes(pr?.getAttribute('date1904')) ? EPOCH_1904 : 0;

  const sheets = [];
  const sheetEls = tags(wbDoc, 'sheet');
  for (let i = 0; i < sheetEls.length; i++) {
    const el = sheetEls[i];
    const name = el.getAttribute('name') || `גיליון ${i + 1}`;
    const rid = el.getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships', 'id')
      || el.getAttribute('r:id');
    let target = relMap.get(rid) || `worksheets/sheet${i + 1}.xml`;
    if (target.startsWith('/')) target = target.slice(1);
    const path = target.startsWith('xl/') ? target : `xl/${target}`;
    const bytes = files.get(path);
    if (!bytes) continue;
    const doc = parseXml(bytes);
    sheets.push({ name, rows: sheetToRows(doc, shared, dateStyles, dateShift), merges: verticalMerges(doc) });
  }
  if (!sheets.length) throw new Error('לא נמצא גיליון קריא בקובץ');
  return sheets;
}

/* ---------- CSV ---------- */

/** מפרק CSV/TSV (כולל ציטוטים ושורות מרובות) */
export function parseCSV(text) {
  const clean = text.replace(/^﻿/, '');
  const delim = guessDelimiter(clean);
  const rows = [];
  let row = [], field = '', inQuotes = false;
  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    if (inQuotes) {
      if (ch === '"') {
        if (clean[i + 1] === '"') { field += '"'; i++; }
        else inQuotes = false;
      } else field += ch;
    }
    // גרשיים נחשבים פותחי-ציטוט רק בתחילת שדה. בעברית הם נפוצים בתוך מילים
    // (עו"ד, רו"ח, שכ"ט) בקבצים שלא עברו escape — שם יש להתייחס אליהם כתו רגיל.
    else if (ch === '"' && field === '') inQuotes = true;
    else if (ch === delim) { row.push(field); field = ''; }
    else if (ch === '\n') { row.push(field); rows.push(row); row = []; field = ''; }
    else if (ch === '\r') { /* מתעלמים */ }
    else field += ch;
  }
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  return rows.map((r) => r.map(castCell));
}

function guessDelimiter(text) {
  const head = text.slice(0, 4000);
  const counts = [[',', 0], [';', 0], ['\t', 0], ['|', 0]];
  for (const c of counts) c[1] = (head.split(c[0]).length - 1);
  counts.sort((a, b) => b[1] - a[1]);
  return counts[0][1] > 0 ? counts[0][0] : ',';
}

/** נקודת כניסה אחידה: מחזיר [{name, rows}] לכל סוג קובץ נתמך */
export async function readTabularFile(file) {
  const ext = (file.name.split('.').pop() || '').toLowerCase();
  if (ext === 'csv' || ext === 'tsv' || ext === 'txt') {
    return [{ name: file.name, rows: parseCSV(await file.text()) }];
  }
  if (ext === 'xlsx' || ext === 'xlsm' || ext === 'xltx') {
    return readWorkbook(file);
  }
  throw new Error('סוג קובץ לא נתמך. תומך ב-XLSX ו-CSV.');
}
