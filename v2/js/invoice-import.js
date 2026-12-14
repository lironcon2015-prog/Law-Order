// invoice-import.js — ייבוא חשבוניות מקובץ PDF / Excel / CSV: פענוח, זיהוי וסיווג.
// שחזור פיצ'ר ה-import של Lawfee במערכת המאוחדת, עם ספריות vendor מקומיות
// (v2/vendor/) שנטענות lazy ונשמרות ב-SW → עובד גם offline.
// הפענוח מפיק "מועמדים" (candidates) שהמשתמש מאשר/מתקן במסך סיווג לפני שמירה.

/* ============================================================ טעינת vendor (lazy, מקומי) ============================================================ */
// בקובץ האופליין (LexLedger-Offline.html) אין תיקיית vendor — build-offline.mjs מטמיע את
// הספריות כ-base64 וחושף blob URLs דרך window.__OFFLINE_VENDOR__. אחרת: נתיב יחסי רגיל.
const vendorUrl = (file) => (window.__OFFLINE_VENDOR__ && window.__OFFLINE_VENDOR__[file]) || `./vendor/${file}`;
const VENDOR_XLSX = () => vendorUrl('xlsx.full.min.js');
const VENDOR_PDF = () => vendorUrl('pdf.min.js');
const VENDOR_PDF_WORKER = () => vendorUrl('pdf.worker.min.js');

function loadScript(src) {
  return new Promise((resolve, reject) => {
    const existing = document.querySelector(`script[src="${src}"]`);
    if (existing) {
      if (existing.dataset.loaded) return resolve();
      existing.addEventListener('load', resolve);
      existing.addEventListener('error', () => reject(new Error(`טעינת ${src} נכשלה`)));
      return;
    }
    const s = document.createElement('script');
    s.src = src;
    s.onload = () => { s.dataset.loaded = '1'; resolve(); };
    s.onerror = () => reject(new Error(`טעינת ${src} נכשלה`));
    document.head.append(s);
  });
}

/* ============================================================ עזרי פענוח (טהורים — ניתנים לבדיקה ב-node) ============================================================ */
export const HEB_MONTHS = {
  'ינואר': 1, 'פברואר': 2, 'מרץ': 3, 'מרס': 3, 'אפריל': 4, 'מאי': 5, 'יוני': 6,
  'יולי': 7, 'אוגוסט': 8, 'ספטמבר': 9, 'אוקטובר': 10, 'נובמבר': 11, 'דצמבר': 12,
};

/** מפרש ערך סכום: "₪12,345.60", "12,345", "(500)" (שלילי), מספר. מחזיר number או null */
export function parseAmount(v) {
  if (v == null || v === '') return null;
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  let s = String(v).trim().replace(/[₪$€]|ש["״׳']?ח/g, '').replace(/\s/g, '');
  if (!s) return null;
  let neg = false;
  if (/^\(.*\)$/.test(s)) { neg = true; s = s.slice(1, -1); }
  if (s.startsWith('-')) { neg = true; s = s.slice(1); }
  if (!/^\d{1,3}(,\d{3})*(\.\d+)?$|^\d+(\.\d+)?$/.test(s)) return null;
  const n = parseFloat(s.replace(/,/g, ''));
  return Number.isFinite(n) ? (neg ? -n : n) : null;
}

/** מפרש תאריך לכל פורמט נפוץ. מחזיר {month, year} או null */
export function parseDateCell(v, defaultYear) {
  if (v == null || v === '') return null;
  if (v instanceof Date && !isNaN(v)) return { month: v.getMonth() + 1, year: v.getFullYear() };
  if (typeof v === 'number') {
    // מספר סריאלי של Excel (ימים מ-1900); טווח סביר 2000–2100
    if (v > 36526 && v < 73415) {
      const d = new Date(Math.round((v - 25569) * 86400 * 1000));
      if (!isNaN(d)) return { month: d.getUTCMonth() + 1, year: d.getUTCFullYear() };
    }
    return null;
  }
  const s = String(v).trim();
  // dd/mm/yyyy · dd.mm.yy · dd-mm-yyyy
  let m = s.match(/^([0-3]?\d)[./\-]([01]?\d)[./\-](\d{2,4})$/);
  if (m) {
    const month = parseInt(m[2], 10);
    let year = parseInt(m[3], 10);
    if (year < 100) year += 2000;
    if (month >= 1 && month <= 12) return { month, year };
  }
  // yyyy-mm-dd (ISO)
  m = s.match(/^(\d{4})-([01]?\d)-([0-3]?\d)/);
  if (m) {
    const month = parseInt(m[2], 10);
    if (month >= 1 && month <= 12) return { month, year: parseInt(m[1], 10) };
  }
  // mm/yyyy
  m = s.match(/^([01]?\d)[./\-](\d{4})$/);
  if (m) {
    const month = parseInt(m[1], 10);
    if (month >= 1 && month <= 12) return { month, year: parseInt(m[2], 10) };
  }
  // "ינואר 2026" / "ינואר"
  for (const [name, month] of Object.entries(HEB_MONTHS)) {
    if (s.includes(name)) {
      const y = s.match(/\d{4}/);
      return { month, year: y ? parseInt(y[0], 10) : (defaultYear || new Date().getFullYear()) };
    }
  }
  return null;
}

/**
 * פרסר CSV משלנו (RFC4180 + זיהוי מפריד). למה לא SheetJS? הוא "מנחש" תאריכים
 * בטקסט: "12/03/2026" הופך ל-12 בדצמבר (m/d/y אמריקאי) ו-"4471/1" (מספר תיק!)
 * הופך ל-1 בינואר 4471. כאן כל תא נשאר מחרוזת, ו-parseDateCell מפרש dd/mm כמקובל בארץ.
 */
export function parseCsv(text) {
  const src = String(text || '').replace(/^\ufeff/, '').replace(/\r\n?/g, '\n');
  const firstLine = src.slice(0, src.indexOf('\n') === -1 ? src.length : src.indexOf('\n'));
  const counts = { ',': 0, ';': 0, '\t': 0 };
  for (const ch of firstLine) if (ch in counts) counts[ch]++;
  const delim = Object.keys(counts).reduce((a, b) => (counts[b] > counts[a] ? b : a), ',');

  const rows = [];
  let row = [], field = '', quoted = false;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (quoted) {
      if (ch === '"') {
        if (src[i + 1] === '"') { field += '"'; i++; }
        else quoted = false;
      } else field += ch;
      continue;
    }
    if (ch === '"') { quoted = true; continue; }
    if (ch === delim) { row.push(field.trim()); field = ''; continue; }
    if (ch === '\n') { row.push(field.trim()); rows.push(row); row = []; field = ''; continue; }
    field += ch;
  }
  if (field || row.length) { row.push(field.trim()); rows.push(row); }
  return rows.filter((r) => r.some((c) => c !== ''));
}

/** ערך תא כטקסט — Date שהגיע מ-Excel מוצג dd/mm/yyyy ולא כ-toString של JS */
function cellStr(v) {
  if (v == null) return '';
  if (v instanceof Date && !isNaN(v)) {
    const p = (n) => String(n).padStart(2, '0');
    return `${p(v.getDate())}/${p(v.getMonth() + 1)}/${v.getFullYear()}`;
  }
  return String(v).trim();
}

/** נרמול שם לצורך התאמה: מסיר בע"מ/גרשיים/פיסוק/רווחים כפולים */
export function normalizeName(s) {
  return String(s || '')
    .replace(/["״׳'`.,()\-–]/g, ' ')
    // \b לא עובד עם אותיות עבריות — גבולות לפי רווח/קצה
    .replace(/(^|\s)(בע\s*מ|ltd|inc|llc)(?=\s|$)/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

/** התאמת שם לקוח מול רשימת לקוחות. מחזיר {client, score} או null */
export function matchClient(text, clients) {
  const t = normalizeName(text);
  if (!t || t.length < 2) return null;
  let best = null;
  for (const c of clients) {
    const n = normalizeName(c.name);
    if (!n) continue;
    let score = 0;
    if (n === t) score = 3;
    else if (t.includes(n) || n.includes(t)) score = 2;
    if (score && (!best || score > best.score)) best = { client: c, score };
  }
  return best;
}

/* ---------- זיהוי תפקידי עמודות לפי כותרות ---------- */
const HEADER_ROLES = [
  ['caseNum', /מס(פר)?\.?['׳]?\s*תיק|תיק|case/i],
  // חייב לקדום ל-'client', אחרת "מספר לקוח" ייתפס כעמודת שם הלקוח
  ['clientNum', /מס(פר)?\.?['׳]?\s*לקוח|קוד\s*לקוח|מזהה\s*לקוח|client\s*(no\.?|id)/i],
  ['invoiceNo', /מס(פר)?\.?['׳]?\s*חשבונית|חשבונית|invoice|אסמכתא/i],
  ['commission', /עמלה(?!\s*%)/i],
  ['rate', /%|אחוז|rate/i],
  ['amount', /סכום|סה["״׳']?כ|amount|total|לחיוב|מחיר/i],
  ['date', /תאריך|date/i],
  ['month', /חודש|month/i],
  ['year', /שנה|year/i],
  ['client', /לקוח|client|customer|חברה|שם/i],
  ['notes', /הער|תיאור|פירוט|desc|note/i],
];

function detectHeaderRow(rows) {
  for (let i = 0; i < Math.min(rows.length, 8); i++) {
    const roles = {};
    let hits = 0;
    (rows[i] || []).forEach((cell, col) => {
      if (typeof cell !== 'string' || !cell.trim()) return;
      for (const [role, re] of HEADER_ROLES) {
        if (roles[role] == null && re.test(cell)) { roles[role] = col; hits++; return; }
      }
    });
    if (hits >= 2 && (roles.amount != null || roles.commission != null)) return { index: i, roles };
  }
  return null;
}

/** ניחוש עמודות כשאין שורת כותרת: תאריך ראשון, סכום = העמודה המספרית עם הסכום הגדול, טקסט → לקוח */
function guessColumns(rows) {
  const stats = {};
  for (const row of rows) {
    (row || []).forEach((cell, col) => {
      if (cell == null || cell === '') return;
      const st = (stats[col] = stats[col] || { nums: 0, dates: 0, texts: 0, sum: 0 });
      if (parseDateCell(cell)) st.dates++;
      else if (parseAmount(cell) != null) { st.nums++; st.sum += Math.abs(parseAmount(cell)); }
      else if (typeof cell === 'string') st.texts++;
    });
  }
  const roles = {};
  let bestAmount = null;
  for (const [col, st] of Object.entries(stats)) {
    const c = parseInt(col, 10);
    if (st.dates > st.nums && st.dates > st.texts && roles.date == null) roles.date = c;
    else if (st.nums > 0 && (!bestAmount || st.sum > bestAmount.sum)) bestAmount = { col: c, sum: st.sum };
  }
  if (bestAmount) roles.amount = bestAmount.col;
  for (const [col, st] of Object.entries(stats)) {
    const c = parseInt(col, 10);
    if (st.texts > 0 && c !== roles.date && c !== roles.amount && roles.client == null) roles.client = c;
  }
  return roles;
}

/**
 * מסווג טבלת שורות (array-of-arrays מגיליון/CSV) למועמדי חשבונית.
 * ctx = { clients, cases, defaultYear }
 */
export function classifyTable(rows, ctx) {
  const { clients = [], cases = [], defaultYear = new Date().getFullYear() } = ctx || {};
  const header = detectHeaderRow(rows);
  const roles = header ? header.roles : guessColumns(rows.slice(0, 40));
  const dataRows = rows.slice(header ? header.index + 1 : 0);
  const caseByNum = new Map(cases.map((c) => [String(c.caseNumber || '').trim().toLowerCase(), c]).filter(([k]) => k));
  const casesByClient = new Map();
  cases.forEach((c) => {
    if (!casesByClient.has(c.clientId)) casesByClient.set(c.clientId, []);
    casesByClient.get(c.clientId).push(c);
  });

  const out = [];
  for (const row of dataRows) {
    if (!row || !row.length) continue;
    const cell = (role) => (roles[role] != null ? row[roles[role]] : null);
    const clientText = cellStr(cell('client'));
    // דילוג על שורות סיכום
    if (/סה["״׳']?כ|total/i.test(clientText)) continue;

    const amount = parseAmount(cell('amount'));
    if (amount == null || amount <= 0) continue;

    // תאריך: עמודת תאריך / חודש+שנה נפרדים
    let date = parseDateCell(cell('date'), defaultYear);
    if (!date) {
      const mRaw = cell('month');
      const monthNum = HEB_MONTHS[String(mRaw || '').trim()] || parseInt(mRaw, 10);
      const yearNum = parseInt(cell('year'), 10);
      if (monthNum >= 1 && monthNum <= 12) date = { month: monthNum, year: yearNum || defaultYear };
    }

    // שיוך תיק: מספר תיק → ישיר; אחרת לקוח עם תיק יחיד
    let matchedCase = null;
    let clientMatch = null;
    const caseNumText = cellStr(cell('caseNum')).toLowerCase();
    if (caseNumText && caseByNum.has(caseNumText)) matchedCase = caseByNum.get(caseNumText);
    if (!matchedCase && clientText) {
      clientMatch = matchClient(clientText, clients);
      if (clientMatch) {
        const cc = casesByClient.get(clientMatch.client.id) || [];
        if (cc.length === 1) matchedCase = cc[0];
        else if (cc.length > 1) matchedCase = matchCaseByName(cc, cellStr(cell('notes')), null);
      }
    }

    const rate = parseFloat(cell('rate'));
    const invoiceNo = cellStr(cell('invoiceNo'));
    const notesText = cellStr(cell('notes'));
    const notesParts = [notesText, invoiceNo && `חשבונית ${invoiceNo}`].filter(Boolean);

    out.push({
      include: true,
      caseId: matchedCase ? matchedCase.id : null,
      caseNumber: cellStr(cell('caseNum')),
      externalClientId: cellStr(cell('clientNum')) || null,
      caseName: notesText,
      clientGuess: clientMatch ? clientMatch.client.name : clientText,
      clientExists: !!clientMatch,
      clientId: clientMatch ? clientMatch.client.id : null,
      month: date ? date.month : null,
      year: date ? date.year : defaultYear,
      amount,
      rate: Number.isFinite(rate) ? rate : (matchedCase ? matchedCase.commissionRate : 0),
      caseType: 'שוטף',
      notes: notesParts.join(' · '),
      confidence: matchedCase && date ? 'high' : (matchedCase || date ? 'medium' : 'low'),
    });
  }
  return out;
}

/* ============================================================ פענוח PDF — חילוץ שדות לפי תוויות ============================================================ */
const AMOUNT_RE = /(?:₪\s*)?-?\d{1,3}(?:,\d{3})+(?:\.\d{1,2})?|(?:₪\s*)-?\d+(?:\.\d{1,2})?|-?\d+\.\d{2}\b/g;
const DATE_RE = /\b([0-3]?\d)[./\-]([01]?\d)[./\-](\d{2,4})\b/;
// עוגן חשבונית: "חשבון עסקה 10000001" · "חשבונית מס' 30112" · "invoice #123" · "נספח לחשבון עסקה מספר N"
const INVOICE_ANCHOR_RE = /(?:חשבון\s*עסקה|חשבונית(?:\s*מס['׳.]?)?|invoice)\s*(?:מספר\s*)?[:#]?\s*(\d{3,})/i;

// pdf.js מפיק לעיתים גרשיים "מסולסלים" (”“) — מנרמלים לגרש ישר כדי שתוויות עבריות יזוהו
function normQuotes(s) { return String(s).replace(/[”“״]/g, '"').replace(/[’‘׳]/g, "'"); }

// בשורת תווית ("סה"כ לפני מע"מ 10000") גם מספר שלם בלי פסיק נחשב סכום — שם אין מספרים אחרים
const LOOSE_AMOUNT_RE = new RegExp(`${AMOUNT_RE.source}|(?<![\\d.,/])\\d{3,9}(?![\\d,/]|\\.\\d)`, 'g');

/**
 * סכומים בשורה. pdf.js מפרק לעיתים מספר לכמה פריטי טקסט, והחיבור ברווח יוצר "10, 000.00" —
 * מאחים לפני הזיהוי. תאריכים ואחוזים מוסרים כדי שלא ייקראו כסכום.
 */
function amountsInLine(line, loose = false) {
  const out = [];
  const text = normQuotes(line)
    .replace(/(\d)\s*,\s+(?=\d{3}\b)/g, '$1,')
    .replace(/(\d)\s+\.(?=\d{2}\b)/g, '$1.')
    .replace(new RegExp(DATE_RE.source, 'g'), ' ')
    .replace(/\d+(?:\.\d+)?\s*%/g, ' ');
  for (const m of text.matchAll(loose ? LOOSE_AMOUNT_RE : AMOUNT_RE)) {
    const n = parseAmount(m[0].replace('₪', '').trim());
    if (n != null && n > 0 && n < 100000000) out.push(n);
  }
  return out;
}

/**
 * הסכום (הגדול) בשורה הראשונה שמכילה את התווית. כשהסכום יושב בטבלה בגובה מעט שונה מהתווית,
 * pdf.js מוציא אותו בשורה נפרדת — לכן נבדקות גם שתי השורות הבאות, אם יש בהן רק מספרים.
 */
function labeledAmount(lines, labelRe) {
  for (let i = 0; i < lines.length; i++) {
    if (!labelRe.test(normQuotes(lines[i]))) continue;
    const nums = amountsInLine(lines[i], true);
    if (nums.length) return Math.max(...nums);
    for (const next of lines.slice(i + 1, i + 3)) {
      if (/[א-תA-Za-z]{2,}/.test(next.replace(/ש["״׳']?ח/g, ''))) break;
      const n2 = amountsInLine(next, true);
      if (n2.length) return Math.max(...n2);
    }
  }
  return null;
}

/**
 * הסכום לפני מע"מ בשורת שכ"ט. שורה מלאה = [לפני, מע"מ, כולל]: זה שיש לו בשורה "בן זוג" גדול
 * ממנו ביחס 1.17/1.18 (מע"מ). בלי יחס כזה (שכ"ט פטור, או שעות × תעריף = סכום) — הגדול.
 */
function feeBeforeVat(nums) {
  const near = (a, b) => Math.abs(a - b) <= Math.max(1, b * 0.002);
  const pairs = nums.filter((x) => nums.some((y) => y > x && (near(y, x * 1.18) || near(y, x * 1.17))));
  if (pairs.length) return Math.max(...pairs);
  // התא "לפני מע"מ" נפל לשורה אחרת — נשארו מע"מ וכולל: לפני = כולל − מע"מ
  for (const t of [...nums].sort((a, b) => b - a)) {
    const v = nums.find((x) => x < t && (near(x, (t * 18) / 118) || near(x, (t * 17) / 117)));
    if (v != null) return Math.round((t - v) * 100) / 100;
  }
  return Math.max(...nums);
}

/**
 * שכר הטרחה בלבד, לפני מע"מ — מתוך שורות הטבלה מסוג "שכ"ט"/"שכר טרחה".
 * בחשבונית יש לעיתים גם שורות הוצאות (חייבות במע"מ, ובטבלה נפרדת — פטורות), וה"סה"כ חייב במע"מ"
 * כולל אותן. שורת שכ"ט נראית כך: [כולל מע"מ] [מע"מ] [לפני מע"מ] שכ"ט — ולכן "לפני מע"מ" הוא
 * הסכום השני בגודלו (הגדול = כולל מע"מ). כמה שורות שכ"ט (כמה תיקים) — נסכמות.
 * מחזיר null כשאין שורת שכ"ט מזוהה (ואז נופלים לסה"כ לפני מע"מ).
 */
export function feeAmountFromRows(lines) {
  let sum = 0, found = false;
  for (const raw of lines) {
    const line = normQuotes(raw);
    // אחרי שורות הסיכום מתחיל הנספח (פירוט שעות): כל שורה בו מסומנת "שכ"ט" אבל היא רישום שעות
    if (/סה"כ\s*(?:לתשלום|החשבון)/.test(line)) break;
    if (!/שכ"ט|שכר\s*טרחה/.test(line)) continue;
    if (DATE_RE.test(line)) continue;
    if (/סה"כ|הוצאות|להלן/.test(line)) continue;
    const nums = amountsInLine(line);
    if (!nums.length) continue;
    sum += feeBeforeVat(nums);
    found = true;
  }
  return found ? Math.round(sum * 100) / 100 : null;
}

/** הערך בשורת תווית, עם התווית מוסרת (לשדות טקסט: "שם לקוח:", "תאריך:") */
function labeledText(lines, labelRe) {
  for (const line of lines) {
    const n = normQuotes(line);
    if (labelRe.test(n)) return n.replace(labelRe, ' ').replace(/\s+/g, ' ').trim();
  }
  return null;
}

/**
 * חילוץ כל שדות החשבונית מקבוצת שורות (חשבונית אחת, יכולה להשתרע על כמה עמודים).
 * ctx = { clients, cases, defaultYear }. מחזיר אובייקט שדות מובנה.
 */
export function extractInvoiceFields(allLines, ctx) {
  const { clients = [], cases = [], defaultYear = new Date().getFullYear() } = ctx || {};
  // שורות-סימון מקריאת טבלת הסיכום לפי עמודות (parsePdf) — לא טקסט של החשבונית
  const marks = allLines.filter((l) => String(l).startsWith(TABLE_MARK));
  const lines = allLines.filter((l) => !String(l).startsWith(TABLE_MARK));

  // מספר חשבונית
  let invoiceNo = null;
  for (const line of lines) {
    const m = normQuotes(line).match(INVOICE_ANCHOR_RE);
    if (m) { invoiceNo = m[1]; break; }
  }

  // תאריך — עדיפות לשורת "תאריך:", נפילה לתאריך הראשון במסמך
  const dateLine = labeledText(lines, /תאריך\s*:?/);
  const dm = (dateLine || normQuotes(lines.join('\n'))).match(DATE_RE);
  let date = null;
  if (dm) {
    const month = parseInt(dm[2], 10);
    let year = parseInt(dm[3], 10);
    if (year < 100) year += 2000;
    if (month >= 1 && month <= 12) date = { month, year, raw: dm[0] };
  }

  // לקוח: "שם לקוח:" → נפילה ל"לכבוד:". ניקוי שדות שנגררו לאותה שורה (RTL)
  let clientName = labeledText(lines, /שם\s*לקוח\s*:?/) || labeledText(lines, /לכבוד\s*:?/) || '';
  clientName = clientName.replace(DATE_RE, '').replace(/ח\.?פ\/?ע?\.?מ?\s*לקוח\s*:?/, '').replace(/\d{5,}/g, '').replace(/\s+/g, ' ').trim();
  const externalClientId = labeledText(lines, /מזהה\s*לקוח\s*:?/)?.match(/\d+/)?.[0] || null;

  // מספר תיק — "12345/0" (לקוח/תיק). ב-RTL של pdf.js מופיע כ-"12345\0" או "0\12345";
  // מנרמלים לפי מזהה הלקוח (הוא הצד שקבוע). לקוח יכול להחזיק N תיקים → סיווג למספר התיק.
  const caseNumber = extractCaseNumber(lines, externalClientId);

  // שם התיק — הטקסט אחרי מספר התיק ("N - שוטף"), אחרת ערך עמודת "סוג תיק"/תא עצמאי
  let caseName = null;
  for (const raw of lines) {
    const line = normQuotes(raw).trim();
    if (INVOICE_ANCHOR_RE.test(line)) continue;
    const nm = line.match(/\d{1,7}\s*[/\\]\s*\d{1,7}\s*[-–]\s*(\S.*)$/);
    if (nm) { caseName = nm[1].trim(); break; }
  }
  if (!caseName) {
    for (const raw of lines) {
      const line = normQuotes(raw).trim();
      if (INVOICE_ANCHOR_RE.test(line)) continue;
      for (const t of ['ליטיגציה', 'עסקה', 'שוטף']) {
        if (line === t || new RegExp(`סוג\\s*תיק\\s*:?\\s*${t}`).test(line)) { caseName = t; break; }
      }
      if (caseName) break;
    }
  }
  // סוג תיק (enum) — אם שם התיק הוא ערך מוכר; אחרת ברירת מחדל תיקבע ביצירה
  const caseType = ['שוטף', 'ליטיגציה', 'עסקה'].includes(caseName) ? caseName : null;

  // סכומים — תווית-מונחה. ברירת המחדל לחיוב = שכר הטרחה בלבד, לפני מע"מ (בסיס העמלה):
  // שורות הוצאות (חייבות במע"מ או פטורות, גם בטבלה נפרדת) אינן שכ"ט ולכן אינן נספרות.
  const amountBeforeVat = labeledAmount(lines, /סה"כ\s*חייב\s*במע"מ|סכום\s*לפני\s*מע"מ|לפני\s*מע"מ/);
  const vat = labeledAmount(lines, /סה"כ\s*מע"מ|מע"מ\s*\)?\s*1[78]\s*%/);
  const amountTotal = labeledAmount(lines, /סה"כ\s*לתשלום|סה"כ\s*החשבון/);
  const exempt = labeledAmount(lines, /סה"כ\s*פטור\s*ממע"מ/);
  const tableFee = marks.reduce((acc, l) => {
    const m = /fee=(-?[\d.]+)/.exec(l);
    return m ? (acc ?? 0) + parseFloat(m[1]) : acc;
  }, null);
  const feeAmount = tableFee != null ? Math.round(tableFee * 100) / 100 : feeAmountFromRows(lines);
  // הוצאות שהוחרגו = כל מה שלפני מע"מ (חייב + פטור) פחות שכר הטרחה
  const expenses = feeAmount != null && amountBeforeVat != null
    ? Math.max(0, Math.round(((amountBeforeVat + (exempt || 0)) - feeAmount) * 100) / 100) : null;
  let amount = feeAmount != null ? feeAmount : (amountBeforeVat != null ? amountBeforeVat : amountTotal);
  if (amount == null) {
    let max = 0;
    for (const line of lines) for (const n of amountsInLine(line)) if (n > max) max = n;
    amount = max > 0 ? max : null;
  }

  // התאמת לקוח/תיק קיימים
  let clientMatch = clientName ? matchClient(clientName, clients) : null;
  if (!clientMatch) {
    for (const line of lines) {
      const m = matchClient(line, clients);
      if (m && normalizeName(line).includes(normalizeName(m.client.name))) { clientMatch = m; break; }
    }
  }
  // שיוך תיק: (1) מספר תיק מדויק  (2) תיק יחיד ללקוח  (3) התאמת שם התיק —
  // חשוב ללקוח שנפתח ממייל: יש לו כמה תיקים בלי מספרים, והחשבונית היא שמביאה אותם.
  let matchedCase = null;
  if (caseNumber) matchedCase = cases.find((c) => normCaseNo(c.caseNumber) === normCaseNo(caseNumber)) || null;
  if (!matchedCase && clientMatch) {
    const cc = cases.filter((c) => c.clientId === clientMatch.client.id);
    if (cc.length === 1) matchedCase = cc[0];
    else if (cc.length > 1) matchedCase = matchCaseByName(cc, caseName, caseType);
  }

  return {
    invoiceNo, date, clientName, externalClientId, caseNumber, caseName, caseType,
    amountBeforeVat, vat, amountTotal, feeAmount, expenses, amount, clientMatch, matchedCase,
    _defaultYear: defaultYear,
  };
}

/** התאמת תיק לפי שם/סוג כשאין מספר. מחזיר תיק רק אם ההתאמה חד-משמעית. */
export function matchCaseByName(candidates, caseName, caseType) {
  const numberless = candidates.filter((c) => !String(c.caseNumber || '').trim());
  const pool = numberless.length ? numberless : candidates;
  const n = normalizeName(caseName);
  if (n && n.length >= 2) {
    const hits = pool.filter((c) => {
      const d = normalizeName(c.description);
      return d && (d === n || d.includes(n) || n.includes(d));
    });
    if (hits.length === 1) return hits[0];
  }
  if (caseType) {
    const hits = pool.filter((c) => c.caseType === caseType);
    if (hits.length === 1) return hits[0];
  }
  return null;
}

/** נרמול מספר תיק להשוואה: אחיד סלאש, בלי רווחים */
const normCaseNo = (s) => String(s || '').replace(/\\/g, '/').replace(/\s/g, '').trim();

/** מספר תיק "12345/0" מתוך שורות ה-PDF. clientId (אם ידוע) קובע איזה צד הוא הלקוח */
export function extractCaseNumber(lines, clientId) {
  const re = /(\d{1,7})\s*[/\\]\s*(\d{1,7})/;
  for (const raw of lines) {
    const line = normQuotes(raw);
    if (DATE_RE.test(line)) continue;             // שורות תאריך אינן מספר תיק
    if (INVOICE_ANCHOR_RE.test(line)) continue;   // "חשבון עסקה N" אינו מספר תיק
    const m = line.match(re);
    if (!m) continue;
    const a = m[1], b = m[2];
    if (clientId) {
      if (a === String(clientId)) return `${a}/${b}`;
      if (b === String(clientId)) return `${b}/${a}`;
      continue;                                    // יש מזהה לקוח שלא תואם — כנראה לא מספר התיק
    }
    return Number(a) >= Number(b) ? `${a}/${b}` : `${b}/${a}`;  // בלי מזהה: הגדול = לקוח
  }
  return null;
}

/** שדות מחולצים → מועמד לסיווג (schema אחיד עם classifyTable) */
function fieldsToCandidate(f) {
  const notes = [];
  if (f.invoiceNo) notes.push(`חשבון ${f.invoiceNo}`);
  if (f.expenses) notes.push(`שכ"ט בלבד — הוחרגו הוצאות ₪${f.expenses.toLocaleString('he-IL')}`);
  if (f.amountTotal != null && f.amountTotal !== f.amount) notes.push(`כולל מע"מ ₪${Math.round(f.amountTotal).toLocaleString('he-IL')}`);
  const hasClient = !!(f.clientMatch || (f.clientName && f.clientName.length > 1));
  return {
    include: f.amount != null,
    caseId: f.matchedCase ? f.matchedCase.id : null,
    caseNumber: f.caseNumber || '',
    caseName: f.caseName || '',
    clientGuess: f.clientMatch ? f.clientMatch.client.name : (f.clientName || ''),
    clientExists: !!f.clientMatch,
    clientId: f.clientMatch ? f.clientMatch.client.id : null,
    month: f.date ? f.date.month : null,
    year: f.date ? f.date.year : f._defaultYear,
    amount: f.amount,
    rate: f.matchedCase ? f.matchedCase.commissionRate : 0,
    caseType: f.caseType || 'שוטף',
    notes: notes.join(' · '),
    invoiceNo: f.invoiceNo, externalClientId: f.externalClientId,
    amountBeforeVat: f.amountBeforeVat, vat: f.vat, amountTotal: f.amountTotal, feeAmount: f.feeAmount, expenses: f.expenses,
    confidence: f.matchedCase && f.date ? 'high' : (hasClient && f.date && f.amount != null ? 'medium' : 'low'),
  };
}

/**
 * מסמך PDF (מערך עמודים, כל עמוד = שורות) → מועמדי חשבונית.
 * מקבץ לפי מספר חשבונית → חשבונית שמשתרעת על כמה עמודים (חשבון+נספח) = מועמד אחד.
 */
export function classifyPdfDocument(pages, ctx) {
  const allLines = pages.flat();
  const groups = new Map();  // invoiceNo → lines[]
  const order = [];
  let current = null, sawAnchor = false;
  for (const line of allLines) {
    const m = normQuotes(line).match(INVOICE_ANCHOR_RE);
    if (m) { sawAnchor = true; current = m[1]; if (!groups.has(current)) { groups.set(current, []); order.push(current); } }
    if (current == null) { current = '__pre__'; if (!groups.has(current)) { groups.set(current, []); order.push(current); } }
    groups.get(current).push(line);
  }
  let segments;
  if (!sawAnchor) {
    segments = [allLines];  // מסמך יחיד בלי מספר מזוהה
  } else {
    const realKeys = order.filter((k) => k !== '__pre__');
    if (groups.has('__pre__') && realKeys.length) groups.get(realKeys[0]).unshift(...groups.get('__pre__'));  // כותרות → לחשבונית הראשונה
    segments = realKeys.map((k) => groups.get(k));
  }
  const candidates = [];
  for (const seg of segments) {
    const f = extractInvoiceFields(seg, ctx);
    if (f.amount != null) candidates.push(fieldsToCandidate(f));
  }
  return candidates;
}

/* ============================================================ טבלת הסיכום לפי עמודות ============================================================ */
export const TABLE_MARK = '\u0000TBL ';

/**
 * קורא את טבלת הסיכום של חשבונית לפי מיקום על הדף: עמודת "סכום לפני מע"מ" מזוהה לפי הכותרת,
 * וכל סכום שמתחתיה הוא שורה. סיווג השורה לפי כל הטקסט שבגובה שלה — כולל תאים שנשברו לכמה
 * שורות ("שכר" מעל הסכומים, "טרחה" מתחתם), שבקריאה שורה-שורה מאבדים את התווית.
 * "הוצאות" → הוצאה · "סה"כ" → שורת סיכום (סוגרת את הטבלה) · אחרת → שכר טרחה.
 * @param items [{x, y, w, str}] של עמוד אחד
 * @returns [{y, fee, expenses}] — טבלה לכל כותרת שנמצאה
 */
export function readSummaryTables(items) {
  const cx = (it) => it.x + (it.w || 0) / 2;
  const isAmount = (it) => /^-?₪?\s*-?\d[\d,]*(?:\.\d+)?$/.test(it.str.trim().replace(/\s+/g, ''));
  const headers = items.filter((it) => /סכום\s*לפני\s*מע["”״]מ/.test(it.str));
  const out = [];
  for (const head of headers) {
    // כל כותרות העמודות באותה שורה — כדי לשייך סכום לעמודה הקרובה אליו
    const cols = items.filter((it) => Math.abs(it.y - head.y) < 2 && !isAmount(it));
    const below = items.filter((it) => it.y < head.y - 1);
    const nextHead = headers.filter((h) => h.y < head.y - 1).sort((a, b) => b.y - a.y)[0];
    const floor = nextHead ? nextHead.y : -Infinity;
    const vals = below.filter((it) => it.y > floor && isAmount(it)
      && cols.reduce((best, c) => (Math.abs(cx(c) - cx(it)) < Math.abs(cx(best) - cx(it)) ? c : best), cols[0]) === head)
      .sort((a, b) => b.y - a.y);
    if (!vals.length) continue;
    let fee = 0, expenses = 0, found = false;
    for (let i = 0; i < vals.length; i++) {
      const top = i === 0 ? head.y - 1 : (vals[i - 1].y + vals[i].y) / 2;
      const bottom = i === vals.length - 1 ? Math.max(floor, vals[i].y - 14) : (vals[i].y + vals[i + 1].y) / 2;
      const text = normQuotes(below.filter((it) => it.y <= top && it.y > bottom && !isAmount(it)).map((it) => it.str).join(' '));
      if (/סה"כ/.test(text)) break;
      const n = parseAmount(vals[i].str.replace(/₪/g, '').trim());
      if (n == null) continue;
      if (/הוצאות|הוצאה/.test(text)) expenses += n; else { fee += n; found = true; }
    }
    out.push({ y: head.y, fee: found ? Math.round(fee * 100) / 100 : null, expenses: Math.round(expenses * 100) / 100 });
  }
  return out;
}

/* ============================================================ קריאת קבצים (דפדפן) ============================================================ */
export function detectKind(file) {
  const name = (file.name || '').toLowerCase();
  if (name.endsWith('.pdf') || file.type === 'application/pdf') return 'pdf';
  if (/\.(csv|txt)$/.test(name) || /csv/.test(file.type)) return 'csv';
  if (/\.(xlsx|xls|ods)$/.test(name) || /spreadsheet|ms-excel/.test(file.type)) return 'excel';
  return null;
}

async function parseCsvFile(file, ctx) {
  return classifyTable(parseCsv(await file.text()), ctx);
}

/** ספריית XLSX המקומית (lazy) — גם לייצוא לאקסל מהאנליזה */
export async function loadXlsx() {
  await loadScript(VENDOR_XLSX());
  return window.XLSX;
}

async function parseExcel(file, ctx) {
  await loadScript(VENDOR_XLSX());
  const XLSX = window.XLSX;
  // dateNF — פורמט התאריך המקובל בארץ, כדי ש-12/03 יהיה 12 במרץ ולא 3 בדצמבר
  const wb = XLSX.read(await file.arrayBuffer(), { type: 'array', cellDates: true, dateNF: 'dd/mm/yyyy' });
  const candidates = [];
  for (const sheetName of wb.SheetNames) {
    const rows = XLSX.utils.sheet_to_json(wb.Sheets[sheetName], { header: 1, raw: true, defval: null });
    candidates.push(...classifyTable(rows, ctx));
  }
  return candidates;
}

async function parsePdf(file, ctx) {
  await loadScript(VENDOR_PDF());
  const pdfjsLib = window.pdfjsLib;
  pdfjsLib.GlobalWorkerOptions.workerSrc = VENDOR_PDF_WORKER();
  const doc = await pdfjsLib.getDocument({ data: await file.arrayBuffer() }).promise;
  const pages = [];
  for (let p = 1; p <= doc.numPages; p++) {
    const page = await doc.getPage(p);
    const content = await page.getTextContent();
    // קיבוץ פריטי טקסט לשורות לפי Y — בסבולת של חצי גובה שורה: תא סכום בטבלה יושב לעיתים מעט
    // מעל/מתחת לתווית שלו, ובקיבוץ מדויק הם נפרדים לשתי שורות. מיון פנימי לפי X
    const items = content.items.filter((it) => it.str && it.str.trim())
      .map((it) => ({ x: it.transform[4], y: it.transform[5], w: it.width || 0, h: Math.abs(it.height || it.transform[3]) || 10, str: it.str }))
      .sort((a, b) => b.y - a.y);
    const rows = [];
    for (const it of items) {
      const row = rows[rows.length - 1];
      if (row && Math.abs(row.y - it.y) <= Math.max(3, Math.min(row.h, it.h) * 0.55)) row.items.push(it);
      else rows.push({ y: it.y, h: it.h, items: [it] });
    }
    const lines = [];
    const tables = readSummaryTables(items);
    for (const r of rows) {
      // סימון הטבלה נכנס במקום הכותרת שלה — כך הוא נשאר בתוך החשבונית הנכונה בקובץ עם כמה חשבוניות
      for (const t of tables) if (t.fee != null && Math.abs(t.y - r.y) < 2) lines.push(`${TABLE_MARK}fee=${t.fee} exp=${t.expenses}`);
      lines.push(r.items.sort((a, b) => a.x - b.x).map((i) => i.str).join(' ').trim());
    }
    pages.push(lines);
  }
  return classifyPdfDocument(pages, ctx);
}

/**
 * נקודת הכניסה: קובץ → מועמדי חשבונית לסיווג.
 * ctx = { clients, cases, defaultYear }. זורק Error עם הודעה בעברית אם הפענוח נכשל.
 */
export async function parseFile(file, ctx) {
  const kind = detectKind(file);
  if (!kind) throw new Error('סוג הקובץ לא נתמך — יש להעלות PDF, Excel או CSV');
  const candidates = kind === 'pdf' ? await parsePdf(file, ctx)
    : kind === 'csv' ? await parseCsvFile(file, ctx)
    : await parseExcel(file, ctx);
  return { kind, candidates };
}
