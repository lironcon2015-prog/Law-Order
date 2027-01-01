// importer.js — ייבוא מקבצים: (א) חשבונות/שעות לטבלת הביצוע, (ב) גיליון תקציב קיים.
// המיפוי מנוחש אוטומטית ומוצג למשתמש לאישור לפני הכתיבה.

import {
  num, uid, round2, normalizeSplits, allocateHours, todayISO, monthEndISO, stripBidi, normText as norm,
  personKey, personDisplay, isTotalsLabel, personCandidates, localISO,
} from './model.js';

/* ============================================================
   ייבוא רישומי ביצוע (חשבונות / שעות / הוצאות)
   ============================================================ */

/** שדות היעד + מילות מפתח לזיהוי עמודות (עברית + אנגלית). `words` — נתפסות רק ככותרת שלמה או כמילה שלמה */
export const TARGET_FIELDS = [
  { id: 'date',        label: 'תאריך ביצוע',  keys: ['תאריך ביצוע', 'תאריך עבודה', 'תאריך', 'date', 'יום'] },
  { id: 'billDate',    label: 'תאריך חיוב',   keys: ['תאריך חיוב', 'חודש חיוב', 'תקופת חיוב', 'תאריך חשבונית', 'billing date', 'bill date', 'invoice date', 'period'] },
  // דוח מצרפי של כמה עסקאות: העמודה שמזהה לאיזה תיק שייכת כל שורה (ראה splitByMatter)
  { id: 'matter',      label: 'תיק / עסקה',   keys: ['מספר תיק', 'מס תיק', 'שם תיק', 'שם התיק', 'תיק', 'matter', 'matter no', 'matter name', 'case', 'פרויקט', 'project', 'שם עסקה', 'עסקה', 'deal'] },
  { id: 'description', label: 'תיאור',        keys: ['תיאור', 'פירוט', 'נושא', 'description', 'details', 'עבודה', 'משימה', 'narrative'] },
  { id: 'teamName',    label: 'צוות',         keys: ['צוות', 'team', 'מחלקה', 'תחום', 'practice', 'department'] },
  { id: 'personName',  label: 'עורך דין / עובד', keys: ['שם עורך דין', 'עורך דין', 'עו"ד מטפל', 'עובד', 'שם עובד', 'מבצע', 'ביצע', 'איש צוות', 'timekeeper', 'lawyer', 'attorney', 'employee', 'user', 'שם'], words: ['עו"ד'], exact: ['name', 'full name'] },
  { id: 'roleName',    label: 'דרגה',         keys: ['דרגה', 'תפקיד', 'role', 'level', 'seniority', 'רמה'] },
  // "שעות לחיוב" קודמת ל"שעות עבודה": המדד של המערכת הוא מה שנכנס לחשבון
  { id: 'hours',       label: 'שעות',         keys: ['שעות לחיוב', 'שעות מחויבות', 'billable hours', 'שעות', 'hours', 'זמן', 'units', 'כמות שעות'], words: ['משך', 'duration', 'hrs'] },
  { id: 'workHours',   label: 'שעות עבודה (לידיעה)', keys: ['שעות עבודה', 'שעות שבוצעו', 'worked hours'] },
  { id: 'rate',        label: 'תעריף',        keys: ['תעריף', 'rate', 'מחיר לשעה', 'שכר שעתי'] },
  { id: 'amount',      label: 'סכום',         keys: ['סכום', 'סה"כ', 'סך הכל', 'עלות', 'amount', 'total', 'value', 'לתשלום', 'חיוב'] },
  { id: 'supplier',    label: 'ספק / גורם',   keys: ['ספק', 'גורם', 'משרד', 'supplier', 'vendor', 'שם ספק'] },
  { id: 'docNumber',   label: 'מס\' מסמך',    keys: ['מספר חשבונית', 'מס\' חשבונית', 'אסמכתא', 'invoice', 'invoice no', 'doc', 'מספר'] },
];

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * עד כמה כותרת מתאימה לשדה: זהות מלאה > מילה שלמה > הכלה (0 = אין התאמה).
 * הסדר חשוב — אחרת כותרת כמו "שעות עבודה" חוטפת את שדה ה"תיאור" (בגלל מילת המפתח "עבודה").
 */
function headerScore(v, field) {
  let best = 0;
  const check = (list, mode) => {
    for (const k of list || []) {
      const nk = norm(k);
      if (!nk) continue;
      if (v === nk) best = Math.max(best, 100 + nk.length);
      else if (mode !== 'exact' && new RegExp(`(^|[\\s(/])${escapeRe(nk)}([\\s)/:]|$)`).test(v)) best = Math.max(best, 60 + nk.length);
      else if (mode === 'any' && v.includes(nk)) best = Math.max(best, 30 + nk.length);
    }
  };
  check(field.keys, 'any');
  check(field.words, 'words');
  check(field.exact, 'exact');
  return best;
}

/** מאתר את שורת הכותרות: השורה עם הכי הרבה התאמות למילות מפתח */
export function detectHeaderRow(rows, limit = 12, fields = TARGET_FIELDS) {
  let best = { index: -1, score: 0 };
  // שער ארוך מעל הטבלה: ממשיכים לחפש רק כשבתחילת הקובץ לא נמצאה כותרת של ממש
  for (let i = 0; i < Math.min(rows.length, best.score >= 3 ? limit : Math.max(limit, 40)); i++) {
    let score = 0;
    for (const cell of rows[i] || []) {
      const v = norm(cell);
      if (v && fields.some((f) => headerScore(v, f) > 0)) score += 1;
    }
    if (score > best.score && (i < limit || score >= 4)) best = { index: i, score };
  }
  return best.score >= 2 ? best.index : (rows.length ? 0 : -1);
}

/* ============================================================
   ייבוא אנשי קשר לספריית אנשי הצוות
   ============================================================ */

export const CONTACT_FIELDS = [
  { id: 'name',  label: 'שם',      keys: ['שם מלא', 'שם', 'שם עורך דין', 'עורך דין', 'איש קשר', 'name', 'full name', 'contact'], words: ['עו"ד'], exact: ['עובד'] },
  { id: 'title', label: 'תפקיד',   keys: ['תפקיד', 'דרגה', 'רמה', 'title', 'role', 'position', 'seniority'] },
  { id: 'team',  label: 'צוות',    keys: ['צוות', 'מחלקה', 'תחום', 'team', 'department', 'practice', 'group'] },
  { id: 'email', label: 'דוא"ל',   keys: ['דוא"ל', 'דואל', 'אימייל', 'מייל', 'email', 'e-mail', 'mail'] },
  { id: 'phone', label: 'טלפון',   keys: ['טלפון', 'נייד', 'סלולרי', 'phone', 'mobile', 'tel', 'cell'] },
];

/** מיפוי עמודות לאנשי קשר — אותו ניקוד כמו guessMapping, על מילון אחר */
export const guessContactMapping = (headerCells) => guessByFields(headerCells, CONTACT_FIELDS);

/**
 * הגיליון ושורת הכותרות של רשימת אנשים: לפי מספר השדות שזוהו (שם הוא חובה) ואז מספר השמות.
 * pickBestSheet אינו מתאים כאן — הוא מחפש דוח שעות.
 * @returns {{index:number, headerRow:number, mapping:object}|null}
 */
export function pickContactSheet(sheets) {
  let best = null;
  (sheets || []).forEach((sheet, index) => {
    const rows = sheet.rows || [];
    const headerRow = detectHeaderRow(rows, 12, CONTACT_FIELDS);
    if (headerRow < 0) return;
    const mapping = guessContactMapping(rows[headerRow] || []);
    const names = mapping.name === undefined ? 0 : sheetBody(rows, headerRow).filter((r) => personKey(r[mapping.name])).length;
    const score = (names ? 1000 : 0) + Object.keys(mapping).length * 100 + Math.min(names, 99);
    if (!best || score > best.score) best = { index, headerRow, mapping, score };
  });
  return best;
}

/**
 * שורות הקובץ → רשומות אנשי קשר. השדה היחיד שחייב הוא שם;
 * שורה בלי שם מדולגת (ונספרת), כדי שכותרות ושורות ריקות לא ייכנסו לספרייה.
 */
export function rowsToContacts(rows, mapping) {
  const at = (row, field) => (mapping[field] === undefined ? '' : String(row[mapping[field]] ?? '').trim());
  const out = [];
  let skipped = 0;
  for (const row of rows || []) {
    const name = personDisplay(at(row, 'name'));
    if (!name) { skipped += 1; continue; }
    out.push({
      name,
      key: personKey(name),
      title: at(row, 'title'),
      defaultTeamName: at(row, 'team'),
      email: at(row, 'email'),
      phone: at(row, 'phone'),
    });
  }
  return { contacts: out, skipped };
}

/** מנחש מיפוי עמודה→שדה בדוח שעות. מחזיר { fieldId: columnIndex } */
export const guessMapping = (headerCells) => guessByFields(headerCells, TARGET_FIELDS);

function guessByFields(headerCells, fields) {
  const cands = [];
  (headerCells || []).forEach((cell, idx) => {
    const v = norm(cell);
    if (!v) return;
    for (const f of fields) {
      const score = headerScore(v, f);
      if (score) cands.push({ field: f.id, idx, score });
    }
  });
  cands.sort((a, b) => b.score - a.score);
  const mapping = {};
  const used = new Set();
  for (const c of cands) {
    if (mapping[c.field] !== undefined || used.has(c.idx)) continue;
    mapping[c.field] = c.idx;
    used.add(c.idx);
  }
  return mapping;
}

/**
 * בוחר את הגיליון/טבלה שהכי נראית כמו דוח שעות — ולא את הגדולה ביותר.
 * בקובץ אמיתי יש גם שער חשבון וגם נספח הוצאות; מספר השורות אינו מעיד מי מהם
 * הטבלה הרלוונטית, אבל צירוף העמודות (שעות + שם + תאריך) כן.
 * @returns {number} אינדקס הגיליון
 */
export function pickBestSheet(sheets, { need = ['hours', 'personName'] } = {}) {
  let bestIdx = 0, bestScore = -Infinity;
  (sheets || []).forEach((sheet, i) => {
    const rows = sheet.rows || [];
    const hr = detectHeaderRow(rows);
    const map = guessMapping(rows[hr < 0 ? 0 : hr] || []);
    const weight = { hours: 5, personName: 4, date: 2, rate: 1, amount: 1, roleName: 1, billDate: 1 };
    let score = 0;
    for (const [field, w] of Object.entries(weight)) if (map[field] !== undefined) score += w;
    for (const field of need) if (map[field] === undefined) score -= 4;
    // שורות עם ערך מספרי בעמודת השעות — טבלה עם המון שורות ובלי שעות אינה דוח שעות
    if (map.hours !== undefined) {
      const withHours = sheetBody(rows, hr < 0 ? 0 : hr, map).filter((r) => num(r[map.hours]) > 0).length;
      score += Math.min(withHours, 100) / 100 * 3;
    }
    if (score > bestScore) { bestScore = score; bestIdx = i; }
  });
  return bestIdx;
}

const HEADER_WORDS = new Set(TARGET_FIELDS.flatMap((f) => [f.label, ...f.keys, ...(f.words || []), ...(f.exact || [])].map(norm)));

/**
 * מסנן ערכים שאינם שם של אדם: כותרת שחזרה בעמוד הבא, שורת "סה"כ", מספר או תאריך.
 * בלי זה כל עמוד נוסף בדוח מייצר "אדם" מדומה בשם "שם עורך דין".
 */
export function looksLikePerson(name) {
  const s = norm(name);
  if (!s || s.length < 2) return false;
  if (HEADER_WORDS.has(s) || isTotalsLabel(s)) return false;
  if (/^(סיכום|עמוד|page|המשך)(\s|$)/.test(s)) return false;
  if (/^[\d\s./,+-]+$/.test(s)) return false;
  return true;
}

/* ============================================================
   דוח מצרפי — פיצול לפי תיק
   ============================================================ */

const MATTER_WORD = '(?:תיק|לקוח|matter|client|case|project|פרויקט|עסקה)';
const MATTER_RE = new RegExp(`(^|[\\s:(])${MATTER_WORD}([\\s:#\\-–—.)]|$)`, 'i');
const MATTER_PREFIX_RE = new RegExp(`^\\s*(?:מספר|מס['׳.]?|שם)?\\s*ה?${MATTER_WORD}\\s*(?:מספר|מס['׳.]?|שם|no\\.?|number|name)?\\s*[:#\\-–—.]*\\s*`, 'i');

/** מפתח השוואה לשם תיק: בלי גרשיים, פיסוק ורווחים כפולים */
export const matterKey = (s) => norm(s).replace(/[.,;:#()\[\]{}\/\\|–—-]+/g, ' ').replace(/\s+/g, ' ').trim();

const cellText = (c) => (c === null || c === undefined ? '' : String(c).trim());
const hasPositiveHours = (row, mapping) => mapping.hours !== undefined && num(row[mapping.hours]) > 0;

/**
 * שורת כותרת-ביניים של תיק ("תיק: 1234 — רכישת אלפא") בתוך דוח מצרפי: מעט תאים, בלי שעות ובלי תאריך.
 * @returns {{label:string, strong:boolean}|null}  strong = מופיעה בה מילה כמו "תיק"/"לקוח"
 */
function groupHeaderOf(row, mapping) {
  if (!row || isTotalsRow(row)) return null;
  const filled = [];
  row.forEach((c, i) => { if (cellText(c)) filled.push(i); });
  if (!filled.length || filled.length > 3) return null;
  if (hasPositiveHours(row, mapping)) return null;
  if (mapping.date !== undefined && toISODate(row[mapping.date])) return null;
  const texts = filled.map((i) => cellText(row[i]));
  if (!texts.some((t) => /[A-Za-z֐-׿0-9]{2,}/.test(t))) return null;
  if (texts.some((t) => isTotalsLabel(t) || /^סיכום(\s|:|$)/.test(norm(t)))) return null;
  const strong = texts.some((t) => MATTER_RE.test(t.replace(/["'׳״]/g, '')));
  // טקסט בודד בעמודת התיאור הוא המשך תיאור ולא כותרת תיק — אלא אם הוא נפתח ב"תיק"
  if (filled.length === 1 && filled[0] === mapping.description && !(strong && MATTER_PREFIX_RE.test(texts[0]))) return null;
  let label = texts.join(' ').replace(/\s+/g, ' ').trim();
  const stripped = label.replace(MATTER_PREFIX_RE, '').trim();
  if (stripped.length >= 2) label = stripped;
  return { label, strong };
}

const CLIENT_HEAD_RE = /^(מספר |מס\.? ?|שם |קוד )?ה?לקוח( מספר| מס| שם)?$|^client( ?(name|no\.?|number|id|code))?$/;
const MATTER_NO_RE = /^(מספר|מס|קוד)\.? |( no\.?| number| id| code)$/;

/** העמודות שמשלימות את עמודת התיק: הלקוח, ומספר/שם התיק כשהם בעמודות נפרדות */
function matterColumns(header, mapping) {
  const heads = (header || []).map((c) => norm(c));
  const field = TARGET_FIELDS.find((f) => f.id === 'matter');
  const taken = new Set(Object.values(mapping));
  const other = heads.findIndex((h, i) => h && !taken.has(i) && headerScore(h, field) >= 60 && !CLIENT_HEAD_RE.test(h));
  return {
    client: heads.findIndex((h, i) => i !== mapping.matter && CLIENT_HEAD_RE.test(h)),
    other,
    otherIsNumber: other >= 0 && MATTER_NO_RE.test(heads[other]) && !MATTER_NO_RE.test(heads[mapping.matter] || ''),
  };
}

/**
 * קיבוץ לפי עמודת תיק. מספר תיק שרץ מחדש אצל כל לקוח ("1" אצל שני לקוחות), או שם תיק כללי עם כמה
 * מספרים ("שוטף"), הם תיקים שונים — בלי ההפרדה השעות של לקוח אחד נכנסות לעסקה של אחר.
 */
function groupByColumn(body, header, mapping, hoursOf) {
  const cols = matterColumns(header, mapping);
  const at = (r, c) => (c >= 0 ? cellText(r[c]) : '');
  const splitter = (r) => [at(r, cols.client), cols.otherIsNumber ? at(r, cols.other) : ''].map(matterKey);
  const variants = new Map();   // מפתח תיק → הלקוחות/המספרים שהופיעו איתו
  for (const r of body) {
    const key = matterKey(cellText(r[mapping.matter]));
    const s = splitter(r).join('|');
    if (key && s.replace('|', '')) (variants.get(key) || variants.set(key, new Set()).get(key)).add(s);
  }
  const groups = new Map();
  for (const r of body) {
    const raw = cellText(r[mapping.matter]);
    const base = matterKey(raw);
    if (!base) continue;
    const clash = (variants.get(base)?.size || 0) > 1;
    const key = clash ? [...splitter(r), base].filter(Boolean).join(' ') : base;
    let g = groups.get(key);
    if (!g) {
      const client = at(r, cols.client), other = at(r, cols.other);
      const named = other && matterKey(other) !== base ? (cols.otherIsNumber ? `${other} — ${raw}` : `${raw} — ${other}`) : raw;
      g = {
        key, raw, clash, client, title: named, name: cols.otherIsNumber ? raw : other, label: clash && client ? `${client} · ${named}` : named, rows: [], hours: 0,
        // הזיכרון כולל את הלקוח כשהוא ידוע, כדי שתיק "1" של לקוח אחד לא ייזכר כתיק "1" של אחר
        memKey: client && !clash ? `${matterKey(client)} ${base}` : key,
      };
      groups.set(key, g);
    }
    g.rows.push(r);
    g.hours = round2(g.hours + hoursOf(r));
  }
  return groups;
}

/**
 * העסקה של קבוצה מהדוח: שיוך קודם (עם הלקוח ואז בלעדיו) → לפי ערך עמודת התיק → לפי מספר ושם יחד.
 * @returns {{dealId:string, how:string}|null}
 */
export function matchGroupToDeal(g, deals, memory = {}) {
  const has = (id) => id && deals.some((d) => d.id === id);
  if (has(memory[g.memKey])) return { dealId: memory[g.memKey], how: 'memory' };
  if (g.clash) return g.name ? matchMatterToDeal(g.name, deals, {}) : null;
  // מספר קצר חוזר אצל לקוחות שונים: לא מספיק לבדו כשהלקוח שבדוח אינו הלקוח של העסקה
  const fits = (hit) => {
    if (!hit || !g.client || matterKey(g.raw).length > 3) return hit;
    const [mine, theirs] = [matterKey(g.client), matterKey(deals.find((d) => d.id === hit.dealId)?.client)];
    return !theirs || mine.includes(theirs) || theirs.includes(mine) ? hit : null;
  };
  return fits(matchMatterToDeal(g.raw || g.label, deals, memory)) || fits(matchMatterToDeal(g.label, deals, {}));
}

/** תא שמוזג לאורך כמה שורות (תיק, שם, תאריך) שייך לכולן; אקסל שומר את הערך רק בראשונה. מספרים לא מוכפלים */
export function fillMergedCells(sheets) {
  for (const sheet of sheets || []) {
    for (const { r1, r2, c } of sheet.merges || []) {
      const v = sheet.rows[r1]?.[c];
      if (typeof v !== 'string' || !v.trim()) continue;
      for (let r = r1 + 1; r <= r2 && r < sheet.rows.length; r++) {
        const row = sheet.rows[r];
        // שורה ריקה לגמרי נשארת ריקה
        if (row?.some((x) => x !== null && x !== '') && (row[c] === null || row[c] === undefined)) row[c] = v;
      }
    }
  }
  return sheets;
}

/** הגיליונות שנראים כמו דוח שעות: יש בהם עמודת שעות, עמודת שם ושורות עם שעות */
export function hourSheets(sheets) {
  return (sheets || []).map((sheet, index) => {
    const headerRow = Math.max(0, detectHeaderRow(sheet.rows));
    const mapping = guessMapping(sheet.rows[headerRow] || []);
    if (mapping.hours === undefined || mapping.personName === undefined) return null;
    const body = sheetBody(sheet.rows, headerRow, mapping);
    return body.some((r) => num(r[mapping.hours])) ? { index, sheet, headerRow, mapping, body } : null;
  }).filter(Boolean);
}

/**
 * גיליון מאוחד מכל הגיליונות שבנויים כמו `index` (גיליון לכל תיק, או לכל חודש). כשאין בהם ציון תיק,
 * שם הגיליון (או הכותרת "תיק: …" שמעל הטבלה) הוא התיק. גיליון שכל שורותיו מופיעות באחרים (ריכוז) לא נספר שוב.
 * @returns {{name, rows, combined:true}|null}
 */
export function combineSheets(sheets, index) {
  const all = hourSheets(sheets);
  const main = all.find((s) => s.index === index);
  if (!main) return null;
  const sig = (r) => (r || []).map((c) => norm(c)).join('|').replace(/\|+$/, '');
  const head = main.sheet.rows[main.headerRow] || [];
  let list = all.filter((s) => sig(s.sheet.rows[s.headerRow]) === sig(head));
  for (const s of [...list].reverse()) {
    const rest = new Set(list.filter((x) => x !== s).flatMap((x) => x.body.map(sig)));
    if (s.body.length > 1 && s.body.every((r) => rest.has(sig(r)))) list = list.filter((x) => x !== s);
  }
  if (list.length < 2) return null;
  const inner = main.mapping.matter !== undefined
    || list.some((s) => s.body.some((r) => groupHeaderOf(r, s.mapping)?.strong));
  const width = Math.max(...list.flatMap((s) => s.body.map((r) => r.length)), head.length);
  const pad = (r, last) => [...Array.from({ length: width }, (_, i) => r[i] ?? null), last];
  const title = (s) => s.sheet.rows.slice(0, s.headerRow).map((r) => groupHeaderOf(r, s.mapping)).filter((h) => h?.strong).pop()?.label || s.sheet.name;
  return {
    name: `כל הגיליונות יחד (${list.length})`, combined: true, members: list.map((s) => s.index),
    rows: [pad(head, inner ? 'גיליון' : 'גיליון / תיק'), ...list.flatMap((s) => s.body.map((r) => (
      // כותרת-ביניים נשארת שורה קצרה, כדי שתזוהה ככזו
      inner && groupHeaderOf(r, s.mapping) ? pad(r, null) : pad(r, inner ? s.sheet.name : title(s)))))],
  };
}

/**
 * מפצל דוח מצרפי לקבוצות לפי תיק. שתי שיטות, לפי מה שנמצא בקובץ:
 *  - 'column' — עמודת תיק בכל שורה (mapping.matter)
 *  - 'header' — כותרת-ביניים מעל כל בלוק שורות (גם מעל שורת הכותרות, לבלוק הראשון)
 * שורות חיוב שאינן משויכות לתיק **אינן נכללות באף קבוצה** — הן נספרות ב-`unassigned` בלבד.
 * @param mode 'auto' | 'column' | 'header'
 * @returns {{mode:'column'|'header'|'none', groups:Array<{key,label,rows,hours}>, unassigned:{rows:number,hours:number}}}
 */
export function splitByMatter(rows, headerRow, mapping, mode = 'auto') {
  const groups = new Map();
  const unassigned = { rows: 0, hours: 0 };
  const hoursOf = (r) => (mapping.hours === undefined ? 0 : num(r[mapping.hours]));
  const push = (label, row) => {
    const key = matterKey(label);
    if (!key) { if (hoursOf(row)) { unassigned.rows += 1; unassigned.hours = round2(unassigned.hours + hoursOf(row)); } return; }
    const g = groups.get(key) || { key, memKey: key, label: String(label).trim(), raw: '', client: '', name: '', clash: false, rows: [], hours: 0 };
    g.rows.push(row);
    g.hours = round2(g.hours + hoursOf(row));
    groups.set(key, g);
  };
  const done = (m) => ({ mode: groups.size ? m : 'none', groups: [...groups.values()].filter((g) => g.rows.length), unassigned });

  const body = sheetBody(rows, headerRow, mapping);
  const hasColumn = mapping.matter !== undefined && body.some((r) => cellText(r[mapping.matter]));
  if (mode === 'column' || (mode === 'auto' && hasColumn)) {
    if (mapping.matter === undefined) return done('none');
    for (const r of body) if (!matterKey(cellText(r[mapping.matter]))) push('', r);
    for (const [k, g] of groupByColumn(body, rows[headerRow], mapping, hoursOf)) groups.set(k, g);
    return done('column');
  }

  // כותרות-ביניים: אם יש בגוף הדוח כותרות "חזקות" (עם המילה תיק/לקוח) — רק הן נחשבות
  const cands = body.map((r) => groupHeaderOf(r, mapping));
  const anyStrong = cands.some((c) => c?.strong);
  let current = '';
  // הבלוק הראשון: הכותרת שלו יושבת בדרך כלל מעל שורת הכותרות
  for (const r of (rows || []).slice(0, headerRow)) {
    const h = groupHeaderOf(r, mapping);
    if (h?.strong) current = h.label;
  }
  body.forEach((r, i) => {
    const h = cands[i];
    if (h && (h.strong || !anyStrong)) { current = h.label; return; }
    if (hoursOf(r) || (mapping.personName !== undefined && cellText(r[mapping.personName]))) push(current, r);
  });
  for (const [k, g] of groups) if (!g.rows.some((r) => hoursOf(r))) groups.delete(k);
  return done('header');
}

/** האם רצף המילים `part` מופיע ברציפות בתוך `whole` */
const hasSequence = (whole, part) => part.length > 0
  && whole.some((_, i) => part.every((t, j) => whole[i + j] === t));

/**
 * מתאים שם תיק מהדוח לעסקה במערכת: זיכרון (שיוך ידני קודם) → מספר תיק → שם העסקה.
 * מספר תיק מושווה כמספר **שלם**: "10" אינו מתאים ל-"2010-55". קוד קצר (עד 3 תווים) רק כשהוא כל קוד התיק בדוח.
 * התאמה דו-משמעית (שתי עסקאות מתאימות באותה רמה) אינה מוחזרת — המשתמש יבחר.
 * @returns {{dealId:string, how:'memory'|'code'|'name'}|null}
 */
export function matchMatterToDeal(label, deals, memory = {}) {
  const key = matterKey(label);
  if (!key) return null;
  const remembered = memory[key];
  if (remembered && deals.some((d) => d.id === remembered)) return { dealId: remembered, how: 'memory' };
  const tight = (v) => matterKey(v).replace(/\s+/g, '');
  const pick = (list, how) => (list.length === 1 ? { dealId: list[0].id, how } : null);
  const bare = String(label).replace(MATTER_PREFIX_RE, '').trim() || String(label);
  // "12-3" ו-"1-23" הם תיקים שונים: בלי המפרידים משווים רק כשקבוצות הספרות זהות, או כשבאחד מהם אין מפרידים
  const digits = (v) => (matterKey(v).match(/\d+/g) || []);
  const sameCode = (a, b) => {
    if (!tight(a) || tight(a) !== tight(b)) return false;
    const [x, y] = [digits(a), digits(b)];
    return x.length < 2 || y.length < 2 || x.join('|') === y.join('|');
  };
  const whole = pick(deals.filter((d) => sameCode(d.code, parseMatterLabel(bare).code) || sameCode(d.code, bare)), 'code');
  if (whole) return whole;
  // הקוד מופיע בתוך טקסט ארוך יותר — כרצף מילים שלם; כמה קודים כאלה → הארוך ביותר הוא המדויק
  const words = key.split(' ');
  const byCode = deals.filter((d) => tight(d.code).length >= 4 && hasSequence(words, matterKey(d.code).split(' ')));
  const max = Math.max(0, ...byCode.map((d) => tight(d.code).length));
  const code = pick(byCode.filter((d) => tight(d.code).length === max), 'code');
  if (code) return code;
  const exact = pick(deals.filter((d) => matterKey(d.name) === key), 'name');
  if (exact) return exact;
  // גם לפי חלק השם בלבד ("1001 - רכישת אלפא" מול עסקה בשם "רכישת אלפא טכנולוגיות")
  const namePart = matterKey(parseMatterLabel(label).name);
  return pick(deals.filter((d) => {
    const n = matterKey(d.name);
    if (n.length < 3) return false;
    // מילים שלמות: עסקה בשם "רון" אינה תיק "אהרון"
    const within = (whole, part) => hasSequence(whole.split(' '), part.split(' '));
    return within(key, n) || (key.length >= 4 && within(n, key)) || (namePart.length >= 4 && (within(n, namePart) || within(namePart, n)));
  }), 'name');
}

/** מפרק שם תיק מהדוח למספר תיק ושם — להצעת עסקה חדשה ("1234 - רכישת אלפא" → {code:'1234', name:'רכישת אלפא'}) */
export function parseMatterLabel(label) {
  const text = String(label || '').trim();
  const m = /^([A-Za-z&]{0,6}[-/]?\d[\w&/-]*)\s*[-–—:|,]?\s*(.*)$/.exec(text) || /^(.*?)\s*[-–—:|,(]\s*([A-Za-z&]{0,6}[-/]?\d[\w&/-]*)\)?$/.exec(text);
  if (!m) return { code: '', name: text };
  const [a, b] = /^\S*\d/.test(m[1]) ? [m[1], m[2]] : [m[2], m[1]];
  return { code: a.trim(), name: (b || '').trim() || text };
}

/**
 * מוציא את רשימת האנשים (עורכי דין / עובדים) שמופיעים בקובץ, עם היקף העבודה שלהם.
 * שמות שנכתבו בווריאציות שונות מתאחדים לרשומה אחת.
 * @returns {Array<{name, key, variants, rows, hours, amount, teamHint, roleHint}>}
 */
export function collectPeople(rows, mapping) {
  if (mapping.personName === undefined) return [];
  const map = new Map();
  for (const row of rows || []) {
    const raw = row?.[mapping.personName];
    const name = String(raw ?? '').trim();
    if (!name || !looksLikePerson(name)) continue;
    const key = personKey(name);
    if (!key) continue;
    const display = personDisplay(name);
    const cur = map.get(key) || { name: display, key, variants: [], rows: 0, hours: 0, amount: 0, teamHint: '', roleHint: '', rates: new Map() };
    if (display.length > cur.name.length) cur.name = display;
    if (!cur.variants.includes(name)) cur.variants.push(name);
    cur.rows += 1;
    const rowHours = num(mapping.hours === undefined ? 0 : row[mapping.hours]);
    const rowAmount = num(mapping.amount === undefined ? 0 : row[mapping.amount]);
    cur.hours += rowHours;
    cur.amount += rowAmount;
    // התעריף שבדוח מזהה את הדרגה גם כשאין עמודת "דרגה" — נשמר הנפוץ ביותר
    const rowRate = mapping.rate !== undefined ? num(row[mapping.rate]) : (rowHours ? rowAmount / rowHours : 0);
    if (rowRate > 0) cur.rates.set(Math.round(rowRate), (cur.rates.get(Math.round(rowRate)) || 0) + 1);
    if (!cur.teamHint && mapping.teamName !== undefined) cur.teamHint = String(row[mapping.teamName] ?? '').trim();
    if (!cur.roleHint && mapping.roleName !== undefined) cur.roleHint = String(row[mapping.roleName] ?? '').trim();
    map.set(key, cur);
  }
  return [...map.values()]
    .map(({ rates, ...p }) => {
      let rateHint = 0, best = 0;
      for (const [r, n] of rates) if (n > best) { best = n; rateHint = r; }
      return { ...p, hours: round2(p.hours), amount: round2(p.amount), rateHint };
    })
    .sort((a, b) => b.hours - a.hours || b.rows - a.rows);
}

/**
 * גוף הגיליון: כל מה שאחרי שורת הכותרות, בלי שורות ריקות ובלי **כותרות שחוזרות**
 * בראש כל עמוד (בדוח PDF רב-עמודי הן חוזרות כשורת נתונים). עם `mapping` מסוננת גם שורה
 * שבעמודת השם שלה כתוב "סה"כ…" — היא סיכום של עובד או של תיק, גם כשיש בה טקסט נוסף.
 */
export function sheetBody(rows, headerRow, mapping = null) {
  const header = rows[headerRow] || [];
  const sig = (r) => (r || []).map((c) => norm(c)).join('|');
  const headerSig = sig(header);
  return (rows || []).slice(headerRow + 1).filter((r) => {
    if (!r || !r.some((c) => c !== null && c !== undefined && c !== '')) return false;
    if (sig(r) === headerSig) return false;
    if (mapping?.personName !== undefined && isTotalsLabel(r[mapping.personName])) return false;
    return !isTotalsRow(r);
  });
}

/**
 * שורת סיכום ("סה"כ 115.86", "סך הכל שעות") — המספרים בה זהים לסכום השורות, ולכן קליטה שלה
 * מכפילה את הדוח. מזוהה לפי כך שכל הטקסט בשורה הוא תווית סיכום (סכומים, מטבע ותאריך אינם טקסט).
 */
export function isTotalsRow(row) {
  const texts = (row || []).filter((c) => typeof c === 'string' && /[a-zא-ת]/i.test(c.replace(/ש["״']?ח|nis|ils/gi, '')));
  if (!texts.length || texts.length > 3) return false;
  // "סיכום תיק 1234" הוא סיכום רק בשורה בלי תאריך; עם תאריך זה תיאור של עבודה
  const dated = row.some((c) => typeof c === 'string' && toISODate(c));
  return texts.every((c) => isTotalsLabel(c) || (!dated && /^סיכום(\s|:|$)/.test(norm(c))));
}

/* ============================================================
   תאריכים ותקופות — מחזירים '' כשהערך אינו חד-משמעי, ולא מנחשים
   ============================================================ */

const pad2 = (n) => String(n).padStart(2, '0');
/** תאריך ISO רק אם הוא קיים בלוח השנה (31/02 → '') */
function isoOf(y, m, d) {
  const t = new Date(Date.UTC(y, m - 1, d));
  const real = y >= 1950 && y <= 2150 && t.getUTCMonth() === m - 1 && t.getUTCDate() === d;
  return real ? `${y}-${pad2(m)}-${pad2(d)}` : '';
}
/** שנה בשתי ספרות נחשבת רק כשהיא סבירה לדוח שעות (עשר שנים אחורה עד שנתיים קדימה) */
function yearOf(text) {
  if (text.length === 4) return Number(text);
  const y = 2000 + Number(text);
  const now = new Date().getFullYear();
  return y >= now - 10 && y <= now + 2 ? y : 0;
}

const MONTH_NAMES = [
  ['ינואר', 'ינו', 'january', 'jan'], ['פברואר', 'פבר', 'february', 'feb'], ['מרץ', 'מרס', 'march', 'mar'],
  ['אפריל', 'אפר', 'april', 'apr'], ['מאי', 'may'], ['יוני', 'יונ', 'june', 'jun'], ['יולי', 'יול', 'july', 'jul'],
  ['אוגוסט', 'אוג', 'august', 'aug'], ['ספטמבר', 'ספט', 'september', 'sept', 'sep'], ['אוקטובר', 'אוק', 'october', 'oct'],
  ['נובמבר', 'נוב', 'november', 'nov'], ['דצמבר', 'דצמ', 'december', 'dec'],
];
const MONTH_BY_NAME = new Map(MONTH_NAMES.flatMap((names, i) => names.map((n) => [n, i + 1])));
/** החודשים ששמם מופיע בטקסט (גם עם אות יחס: "במאי", "לחודש מרץ") */
function monthsNamedIn(s) {
  const found = new Set();
  for (const w of s.split(/[^a-zא-ת]+/).filter(Boolean)) {
    const m = MONTH_BY_NAME.get(w) || MONTH_BY_NAME.get(w.replace(/^[בלהמ]/, ''));
    if (m) found.add(m);
  }
  return [...found];
}
const dropClock = (s) => s.replace(/\d{1,2}:\d{2}(:\d{2})?(\.\d+)?\s*(am|pm)?/g, ' ');

const YMD_RE = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?!\d)/;
const DMY_RE = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4}|\d{2})(?!\d)/;

/**
 * סדר היום והחודש בעמודת תאריכים: ברירת המחדל יום/חודש; 'mdy' רק כשיש תאריכים שאפשריים רק
 * בסדר אמריקאי (05/13/2026) ואין אף אחד שאפשרי רק בסדר הישראלי.
 */
export function detectDateOrder(values) {
  let dmy = 0, mdy = 0;
  for (const v of values || []) {
    const m = typeof v === 'string' ? DMY_RE.exec(stripBidi(v).trim()) : null;
    if (!m) continue;
    if (Number(m[1]) > 12) dmy += 1;
    else if (Number(m[2]) > 12) mdy += 1;
  }
  return mdy && !dmy ? 'mdy' : 'dmy';
}

/**
 * ממיר ערך תא לתאריך ISO (yyyy-mm-dd): dd/mm/yyyy (או mm/dd לפי `order`), yyyy-mm-dd, תאריך עם שם חודש
 * בעברית או באנגלית, ומספר סידורי של אקסל — גם כשיש אחריו שעה. ערך שאינו תאריך קיים מחזיר ''.
 */
export function toISODate(v, order = 'dmy') {
  if (v === null || v === undefined || v === '') return '';
  if (typeof v === 'number') {
    if (v >= 20000 && v <= 80000) return new Date((Math.floor(v) - 25569) * 86400000).toISOString().slice(0, 10);
    const s = String(v);
    return /^\d{8}$/.test(s) ? isoOf(Number(s.slice(0, 4)), Number(s.slice(4, 6)), Number(s.slice(6))) : '';
  }
  const s = norm(v);
  const ymd = YMD_RE.exec(s);
  if (ymd) return isoOf(Number(ymd[1]), Number(ymd[2]), Number(ymd[3]));
  const dmy = DMY_RE.exec(s);
  if (dmy) {
    const y = yearOf(dmy[3]);
    const [a, b] = [Number(dmy[1]), Number(dmy[2])];
    // תאריך שאפשרי רק בסדר אחד נקרא בו, גם אם העמודה כתובה בסדר האחר
    return order === 'mdy' ? isoOf(y, a, b) || isoOf(y, b, a) : isoOf(y, b, a) || isoOf(y, a, b);
  }
  const months = monthsNamedIn(s);
  // "יום שלישי 12 במאי 2026" כן, משפט שמוזכר בו חודש — לא
  if (months.length !== 1 || s.split(/[^a-zא-ת]+/).filter(Boolean).length > 3) return '';
  const nums = dropClock(s).split(/\D+/).filter(Boolean);
  const year = nums.find((n) => n.length === 4) || (nums.length > 1 ? nums[1] : '');
  const day = nums.find((n) => n.length <= 2);
  return year && day ? isoOf(yearOf(year), months[0], Number(day)) : '';
}

/* ============================================================
   מה כבר דווח — השוואה ברמת החיוב הבודד
   ============================================================ */

const sameHours = (a, b) => Math.abs(a - b) < 0.011;
const totalOf = (list) => round2(list.reduce((sum, x) => sum + x.hours, 0));

/**
 * זהות אחת לכל הכתיבים של אותו אדם: לפי ספריית האנשים, ואם אינו שם — לפי התאמה יחידה
 * בין השמות המוכרים ("ד. כהן" ↔ "דנה כהן"). בלי זה כתיב אחר בדוח הבא נספר כאדם נוסף.
 */
export function identityAmong(names, who = personKey) {
  const keys = [...new Set((names || []).map(personKey).filter(Boolean))].sort((a, b) => b.length - a.length);
  const ids = new Map();
  for (const k of keys) {
    const own = who(k);
    const near = own === k ? [...new Set(personCandidates(k, keys.filter((x) => x !== k)).map((c) => ids.get(c) || who(c)))] : [];
    ids.set(k, near.length === 1 ? near[0] : own);
  }
  return (name) => ids.get(personKey(name)) || who(name);
}

/** הדיווחים הקיימים כחיובים: חלוקה בין צוותים (allocGroupId) היא חיוב אחד */
function reportedCharges(existing, idOf) {
  const map = new Map();
  for (const p of existing) {
    const gid = p.allocGroupId || p.id;
    const c = map.get(gid) || {
      ids: [], hours: 0, person: idOf(p.person), date: p.date || '', billPeriod: p.billPeriod || '', cumulative: !!p.cumulative,
      // רשומה ישנה שלא נשמר בה אם היה תאריך: הראשון בחודש החיוב הוא השלמה
      noDate: p.noDate ?? (!!p.billPeriod && p.date === `${p.billPeriod}-01`),
      // …ובלי חודש חיוב, יום הקליטה הוא השלמה אפשרית (נבדק רק מול שורה שגם בה אין תאריך)
      maybeNoDate: p.noDate ?? (!p.billPeriod && !!p.createdAt && p.date === localISO(new Date(p.createdAt))),
    };
    c.ids.push(p.id);
    c.hours = round2(c.hours + num(p.hours));
    map.set(gid, c);
  }
  return [...map.values()];
}

/**
 * מסווג כל חיוב בדוח מול מה שכבר דווח: 'new' · 'same' (כבר קיים) · 'changed' (קיים, בשעות אחרות).
 * כל חיוב קיים "מכסה" חיוב אחד בלבד בדוח, ולכן חיוב נוסף לאותו אדם באותו יום הוא חדש ולא כפילות,
 * גם כשהשעות זהות. שורת התקציב אינה חלק מהזהות: מי שעבר צוות לא נספר שוב.
 * מה שאי אפשר להכריע בו (חלק מהשעות של אותו יום השתנו) מסומן 'changed' ולא נקלט בלי החלטה.
 * @returns {Array} החיובים הקיימים שלא נמצאו בדוח
 */
function classifyCharges(items, charges) {
  const byPerson = new Map();
  const bucket = (id) => byPerson.get(id) || byPerson.set(id, { news: [], olds: [] }).get(id);
  for (const n of items) { n.status = ''; n.match = []; bucket(n.id).news.push(n); }
  for (const c of charges) bucket(c.person).olds.push(c);
  const left = [];

  for (const { news, olds } of byPerson.values()) {
    if (!news.length || !olds.length) { left.push(...olds); continue; }
    const open = new Set(olds);
    const todo = () => news.filter((n) => !n.status);
    const settle = (ns, os) => {
      const status = sameHours(totalOf(ns), totalOf(os)) ? 'same' : 'changed';
      const ids = os.flatMap((c) => c.ids);
      for (const n of ns) { n.status = status; n.match = ids; n.was = totalOf(os); }
      for (const c of os) open.delete(c);
    };
    // חיוב מחויב פעם אחת: שתי תקופות חיוב ידועות ושונות = שני חיובים
    const periodsFit = (n, c) => !n.billPeriod || !c.billPeriod || n.billPeriod === c.billPeriod;

    // דוח מצטבר קודם כיסה את כל מה שעד התאריך שלו
    const covered = olds.filter((c) => c.cumulative);
    const until = covered.reduce((m, c) => (c.date > m ? c.date : m), '');
    for (const c of covered) open.delete(c);
    if (until) for (const n of news) if (n.date <= until) { n.status = 'same'; n.match = covered.flatMap((c) => c.ids); n.was = totalOf(covered); }

    // 1) אותו יום ואותן שעות, אחד מול אחד. קודם מי שגם תקופת החיוב שלו זהה
    for (const strict of [true, false]) {
      for (const n of todo()) {
        const hit = [...open].find((c) => sameHours(n.hours, c.hours) && (strict ? n.billPeriod === c.billPeriod : periodsFit(n, c))
          && (n.noDate ? (n.billPeriod ? c.billPeriod === n.billPeriod : !c.billPeriod && (c.noDate || c.maybeNoDate)) : !c.noDate && c.date === n.date));
        if (hit) settle([n], [hit]);
      }
    }
    // 2) אותו יום, שעות אחרות: שורה שתוקנה, או שורות שאוחדו/פוצלו (הסך זהה)
    for (const date of new Set(todo().filter((n) => !n.noDate).map((n) => n.date))) {
      const os = [...open].filter((c) => !c.noDate && c.date === date);
      const ns = todo().filter((n) => !n.noDate && n.date === date && os.some((c) => periodsFit(n, c)));
      const mine = os.filter((c) => ns.some((n) => periodsFit(n, c)));
      if (ns.length && mine.length) settle(ns, mine);
    }
    // 3) אחד הדוחות מסכם חודש בשורה אחת והשני מפורט לימים
    const monthOf = (x) => x.billPeriod || (x.noDate ? '' : x.date.slice(0, 7));
    for (const month of new Set(todo().map(monthOf))) {
      const ns = todo().filter((n) => monthOf(n) === month);
      const os = [...open].filter((c) => monthOf(c) === month);
      const summary = os.filter((c) => c.noDate);
      if (summary.length) settle(ns, summary);
      else if (os.length && ns.some((n) => n.noDate)) settle(ns, os);
    }
    // 4) דוח קודם בלי תאריך ובלי תקופה: אי אפשר לדעת מה הוא מכסה
    const vague = [...open].filter((c) => c.noDate && !c.billPeriod);
    if (vague.length && todo().length) settle(todo(), vague);
    left.push(...open);
  }
  for (const n of items) n.status ||= 'new';
  return left;
}

/**
 * ממיר שורות דוח שעות לעדכוני ביצוע (מעקב ידני).
 * `resolve` מחזיר **אלוקציה**: מערך יעדים עם אחוזים ([{teamId,lineId,roleId,pct}]),
 * כי אותו אדם יכול להשתייך לכמה צוותים. שעות השורה מתחלקות ביניהם לפי האחוזים,
 * וכל הרשומות שנוצרו מאותה שורה נושאות allocGroupId משותף כדי שאפשר יהיה
 * לשנות את האלוקציה בדיעבד.
 * @param opts { dealId, resolve(person, roleName) → [{teamId,lineId,roleId,pct}] | {teamId,lineId,roleId} | null,
 *               cumulative: boolean, fileName, batchId, defaultDate, existing, source,
 *               siblings: שורות של כל התיקים בקובץ שנקלטים לאותה עסקה (כולל אלה) — מושוות יחד, כדי שחיוב קיים אחד לא יכסה שניים,
 *               currentFor(lineId, person) → מה שכבר נספר מקבצים · manualFor(lineId, person) → הזנות ידניות שהדוח יחליף,
 *               elsewhere(lineIds, person) → מה שכבר נספר לאדם מקבצים בשורות אחרות,
 *               who(name) → זהות האדם (identityAmong) }
 * @returns {{records, skipped, unmatched, billPeriods, duplicates, dateRange,
 *            charges:{same,changed,fresh,lost,nameless,total — כל אחד {rows,hours}; changed.was}, absent:{rows,hours},
 *            dateOrder:'dmy'|'mdy', badDates:{count,sample,date}, badPeriods:{count,sample}, longDays:Array<{person,date,hours}>}}
 */
export function rowsToProgress(rows, mapping, opts) {
  const {
    dealId, resolve, cumulative = false, currentFor = () => 0, manualFor = () => 0, elsewhere = () => 0, who = personKey,
    fileName = '', batchId = '', defaultDate = '', existing = [], source = 'import', orderRows = rows, siblings = null,
  } = opts;
  const pick = (row, field) => (mapping[field] === undefined ? null : row[mapping[field]]);
  const orderOf = (field) => (mapping[field] === undefined ? 'dmy' : detectDateOrder((orderRows || []).map((r) => r?.[mapping[field]])));
  const dateOrder = orderOf('date');
  const billOrder = orderOf('billDate');
  const fallbackDate = defaultDate || todayISO();
  const badDates = { count: 0, sample: '', date: fallbackDate };
  const badPeriods = { count: 0, sample: '' };
  const byDay = new Map();    // אדם+יום → שעות, לאיתור יום של יותר מ-24 שעות
  const out = [];
  const unmatched = new Set();
  const totals = new Map();   // זהות האדם → סך שעות בקובץ (למצב מצטבר)
  let skipped = 0;

  /** שורה בדוח → חיוב, או null כשאין בה שעות או שהיא שורת סיכום */
  const readRow = (row) => {
    const hours = row?.length ? num(pick(row, 'hours')) : 0;
    const person = String(row?.length ? pick(row, 'personName') ?? '' : '').trim();
    // "סך הכל שעות" בעמודת השם — סיכום, לא עובד. קליטה שלו מכפילה את הדוח
    if (!hours || isTotalsLabel(person)) return null;
    const billCell = pick(row, 'billDate');
    const billPeriod = billPeriodOf(billCell, billOrder);
    const dateCell = pick(row, 'date');
    const workDate = toISODate(dateCell, dateOrder);
    return {
      row, person, id: who(person), hours: round2(hours), billCell, billPeriod, dateCell, workDate, noDate: !workDate,
      date: workDate || (billPeriod ? `${billPeriod}-01` : '') || fallbackDate,
    };
  };

  const items = [];
  const own = new Map();
  for (const row of rows || []) {
    if (!row || !row.length) continue;
    const item = readRow(row);
    if (!item) { skipped++; continue; }
    items.push(item);
    own.set(row, item);
  }
  let absentCharges = [];
  if (!cumulative) {
    const all = siblings ? siblings.map((r) => own.get(r) || readRow(r)).filter(Boolean) : items;
    const left = classifyCharges(all, reportedCharges(existing, who));
    // דיווחים קודמים של אותם אנשים, בתוך טווח הימים של הקובץ, שאינם מופיעים בו
    const dated = all.filter((n) => !n.noDate).map((n) => n.date).sort();
    const people = new Set(items.map((n) => n.id));
    const periods = new Set(all.map((n) => n.billPeriod).filter(Boolean));
    absentCharges = left.filter((c) => people.has(c.person) && !c.noDate && dated.length && c.date >= dated[0] && c.date <= dated[dated.length - 1]
      && (!c.billPeriod || !periods.size || periods.has(c.billPeriod)));
  }
  const tally = () => ({ rows: 0, hours: 0 });
  const charges = { total: tally(), fresh: tally(), same: tally(), changed: { ...tally(), was: 0 }, lost: tally(), nameless: tally() };
  const count = (slot, hours) => { charges[slot].rows += 1; charges[slot].hours = round2(charges[slot].hours + hours); };
  const clusters = new Set();

  for (const item of items) {
    const { row, person, hours, date, workDate, billPeriod, billCell, dateCell } = item;
    const roleName = String(pick(row, 'roleName') ?? '').trim();
    const targets = asSplits(resolve ? resolve(person, roleName) : null);
    if (!targets.length) unmatched.add(person || roleName || '(ללא שם)');
    if (!billPeriod && String(billCell ?? '').trim()) { badPeriods.count += 1; badPeriods.sample ||= String(billCell).trim(); }
    if (!workDate && String(dateCell ?? '').trim()) { badDates.count += 1; if (!badDates.sample) { badDates.sample = String(dateCell).trim(); badDates.date = date; } }
    if (workDate) {
      const k = `${item.id}|${workDate}`;
      const day = byDay.get(k) || { person, date: workDate, hours: 0 };
      day.hours = round2(day.hours + hours);
      byDay.set(k, day);
    }
    count('total', hours);
    if (!looksLikePerson(person)) count('nameless', hours);

    if (cumulative) {
      if (!targets.length) count('lost', hours);
      const key = item.id || `~${person}`;
      const cur = totals.get(key) || { hours: 0, date, targets, person };
      cur.hours += hours;
      if (targets.length) cur.targets = targets;
      if (date > cur.date) cur.date = date;
      totals.set(key, cur);
      continue;
    }

    // כל שורה נספרת בדיוק באחת הקבוצות, ולכן הן מסתכמות לסך הדוח
    count(item.status === 'same' ? 'same' : !targets.length ? 'lost' : item.status === 'changed' ? 'changed' : 'fresh', hours);
    if (item.status === 'changed' && targets.length && !clusters.has(item.match.join())) {
      clusters.add(item.match.join());
      charges.changed.was = round2(charges.changed.was + item.was);
      charges.changed.sample ||= { person, date, hours, was: item.was };
    }

    const base = {
      dealId, person, date, source, fileName, batchId, billPeriod, noDate: item.noDate,
      // תקופת החיוב היא גם התקופה שהרשומה "מכסה" — כך דיווח ידני באותו חודש מוחלף
      periodFrom: billPeriod ? `${billPeriod}-01` : date,
      periodTo: billPeriod ? monthEndISO(billPeriod) : date,
      sourceHours: hours,
      duplicate: item.status === 'same', changed: item.status === 'changed', existingHours: item.was || 0, matchIds: item.match || [],
    };
    if (!targets.length) {
      out.push({
        ...base, teamId: '', lineId: '', roleId: '', hours, allocGroupId: '', allocPct: 100,
        note: roleName ? `דרגה בדוח: ${roleName}` : '',
      });
      continue;
    }
    const groupId = uid('alc');
    const parts = allocateHours(hours, targets.map((t) => t.pct));
    targets.forEach((t, i) => {
      if (!parts[i]) return;
      out.push({
        ...base, teamId: t.teamId || '', lineId: t.lineId || '', roleId: t.roleId || '',
        hours: parts[i], allocGroupId: groupId, allocPct: t.pct,
        note: targets.length > 1 ? `אלוקציה ${t.pct}% מתוך ${hours} שעות` : '',
      });
    });
  }

  // דוח מצטבר: רושמים רק את ההפרש מול מה שכבר דווח, לכל יעד באלוקציה
  if (cumulative) {
    for (const rec of totals.values()) {
      const targets = rec.targets || [];
      if (!targets.length) { skipped++; continue; }
      const groupId = uid('alc');
      // שעות שכבר נספרו לאדם בשורה אחרת (עבר צוות) הן חלק מהסך המצטבר שלו
      const elsewhereHours = num(elsewhere(targets.map((t) => t.lineId), rec.person));
      const parts = allocateHours(round2(rec.hours - elsewhereHours), targets.map((t) => t.pct));
      targets.forEach((t, i) => {
        // מה שכבר דווח **לאותו אדם** באותה שורה — שורת דרגה יכולה להכיל כמה אנשים
        const already = num(currentFor(t.lineId, rec.person));
        const delta = round2(parts[i] - already);
        // הפרש אפס נרשם רק כשיש הזנה ידנית שהדוח מחליף — הרשומה היא מה שאומר למערכת שהתקופה כוסתה
        if (!delta && !num(manualFor(t.lineId, rec.person))) { skipped++; return; }
        out.push({
          dealId, teamId: t.teamId || '', lineId: t.lineId || '', roleId: t.roleId || '',
          person: rec.person, date: rec.date, hours: delta, source, fileName, batchId, cumulative: true,
          allocGroupId: groupId, allocPct: t.pct, sourceHours: delta,
          note: `דוח מצטבר: ${round2(parts[i])} שעות${targets.length > 1 ? ` (${t.pct}%)` : ''} · דווח קודם ${already}`,
        });
      });
    }
  }
  // יום של יותר מ-24 שעות — רק בדוח יומי (כמה תאריכים); בדוח מסכם שורה אחת היא חודש שלם
  const daily = new Set([...byDay.values()].map((d) => d.date)).size >= 3;
  const periods = [...new Set(out.map((r) => r.billPeriod).filter(Boolean))].sort();
  return {
    records: out, skipped, unmatched: [...unmatched], billPeriods: periods,
    duplicates: charges.same.rows, charges, absent: { rows: absentCharges.length, hours: totalOf(absentCharges) },
    dateOrder, badDates, badPeriods,
    longDays: daily ? [...byDay.values()].filter((d) => d.hours > 24) : [],
    dateRange: out.length
      ? { from: out.reduce((m, r) => (r.date < m ? r.date : m), out[0].date), to: out.reduce((m, r) => (r.date > m ? r.date : m), out[0].date) }
      : null,
  };
}

/** מקבל אלוקציה בכל צורה (מערך / יעד יחיד / null) ומחזיר מערך מנורמל */
export function asSplits(target) {
  if (!target) return [];
  const list = Array.isArray(target) ? target : [{ ...target, pct: 100 }];
  return normalizeSplits(list);
}

/**
 * תקופת חיוב → חודש (YYYY-MM), כי חיוב הוא חודשי: תאריך מלא, 03/2026, "מרץ 2026", "Mar-26".
 * טווח בתוך חודש אחד נקרא כאותו חודש; טווח של כמה חודשים, רבעון או חודש בלי שנה → '' (לא מנחשים).
 */
export function billPeriodOf(v, order = 'dmy') {
  if (v === null || v === undefined || v === '') return '';
  const month = (y, m) => (y >= 2000 && y <= 2150 && m >= 1 && m <= 12 ? `${y}-${pad2(m)}` : '');
  if (typeof v === 'number') return v >= 200001 && v <= 215012 ? month(Math.floor(v / 100), v % 100) : toISODate(v).slice(0, 7);
  const s = dropClock(norm(v)).trim();
  if (/^\d{6}$/.test(s)) return billPeriodOf(Number(s));
  const dates = s.match(/\d{1,4}[-/.]\d{1,2}[-/.]\d{1,4}/g) || [];
  if (dates.length) {
    const found = new Set(dates.map((d) => toISODate(d, order).slice(0, 7)));
    return found.size === 1 ? [...found][0] : '';
  }
  const nums = s.split(/\D+/).filter(Boolean);
  const names = monthsNamedIn(s);
  if (names.length) {
    const y4 = nums.filter((n) => n.length === 4);
    // שתי ספרות הן שנה רק אחרי שם החודש ("מרץ 26"); לפניו הן יום ("26 מרץ")
    const y2 = nums.length === 1 ? /[a-zא-ת][\s\-/.,]*(\d{2})$/.exec(s) : null;
    const year = y4.length === 1 ? Number(y4[0]) : y2 ? yearOf(y2[1]) : 0;
    return names.length === 1 ? month(year, names[0]) : '';
  }
  if (/רבעון|חציון|quarter|(^|\W)q\d/.test(s)) return '';
  const pair = /(?:^|\D)(\d{1,2})(?:\s*[-/.]\s*|\s+)(\d{4}|\d{2})(?!\d)/.exec(s);
  if (nums.length === 2 && pair) return month(yearOf(pair[2]), Number(pair[1]));
  const reversed = /(?:^|\D)(\d{4})(?:\s*[-/.]\s*|\s+)(\d{1,2})(?!\d)/.exec(s);
  return nums.length === 2 && reversed ? month(Number(reversed[1]), Number(reversed[2])) : '';
}

/* ============================================================
   ייבוא גיליון תקציב (במבנה של הגיליון המקורי)
   ============================================================ */

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);

/**
 * מזהה מבנה תקציב בגיליון: טבלת תעריפים, מקדם חריגה, וצוותים עם שורות לפי דרגה.
 * המזהה מסתמך על שמות הדרגות — שורה עם שם דרגה ומספר יחיד = תעריף,
 * שורה עם שם דרגה ושני מספרים ומעלה = שורת תקציב.
 * @returns { roles, overrunFactor, teams:[{name, lines:[{roleName, estHours, budgetHours, cost}]}], notes }
 */
export function parseBudgetSheet(rows, knownRoleNames = []) {
  const notes = [];
  const roleNames = new Set(knownRoleNames.map(norm));
  const rates = new Map();       // roleName(norm) → rate
  const rowRoles = [];           // {rowIdx, roleName, numbers:[{col,value}]}
  const textCells = [];          // {rowIdx, col, text}

  // מעבר ראשון — איסוף
  rows.forEach((row, r) => {
    (row || []).forEach((cell, c) => {
      if (typeof cell === 'string' && cell.trim()) textCells.push({ r, c, text: cell.trim() });
    });
  });

  // מקדם חריגה: תא טקסט שמכיל "מקדם" → המספר הקרוב ביותר באותה שורה/מתחת
  let overrunFactor = null;
  for (const t of textCells) {
    if (/מקדם|חריג|buffer|contingency/i.test(t.text)) {
      const cand = findNearbyNumber(rows, t.r, t.c);
      if (cand !== null && cand > 0 && cand < 2) { overrunFactor = cand; break; }
    }
  }

  // זיהוי שמות דרגות: אם לא סופקו, נגזרים משמות שחוזרים בעמודה אחת לפחות 2 פעמים
  if (!roleNames.size) {
    const freq = new Map();
    for (const t of textCells) {
      const k = norm(t.text);
      if (k.length > 12) continue;
      freq.set(k, (freq.get(k) || 0) + 1);
    }
    for (const [k, n] of freq) if (n >= 2) roleNames.add(k);
  }

  // איתור כל תאי הדרגות, מקובצים לפי עמודה.
  // העמודה עם הכי הרבה מופעים = עמודת שורות התקציב; שאר העמודות = טבלת תעריפים.
  const roleCells = [];
  rows.forEach((row, r) => {
    (row || []).forEach((cell, c) => {
      if (typeof cell === 'string' && roleNames.has(norm(cell))) roleCells.push({ r, c, name: cell.trim() });
    });
  });
  if (!roleCells.length) {
    return { roles: [], overrunFactor, teams: [], notes: ['לא זוהו שמות דרגה בגיליון (מתמחה / עו"ד / שותף).'] };
  }
  const perCol = new Map();
  for (const rc of roleCells) perCol.set(rc.c, (perCol.get(rc.c) || 0) + 1);
  const budgetCol = [...perCol.entries()].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0][0];

  // תעריפים — מהעמודות שאינן עמודת התקציב (המספר הצמוד לשם הדרגה)
  const rateCols = new Set();
  for (const rc of roleCells) {
    if (rc.c === budgetCol) continue;
    rateCols.add(rc.c);
    const v = findNearbyNumber(rows, rc.r, rc.c);
    if (v !== null && !rates.has(norm(rc.name))) rates.set(norm(rc.name), v);
  }
  // גבול ימני לעמודות המספרים של התקציב — כדי לא לשאוב מספרים מטבלת התעריפים
  const numberLimit = rateCols.size ? Math.min(...rateCols) : Infinity;

  const candByRow = new Map();
  for (const rc of roleCells) {
    if (rc.c !== budgetCol) continue;
    const numbers = [];
    (rows[rc.r] || []).forEach((cell, c) => {
      if (isNum(cell) && c !== rc.c && c < numberLimit) numbers.push({ col: c, value: cell });
    });
    if (numbers.length) candByRow.set(rc.r, { r: rc.r, labelCol: rc.c, roleName: rc.name, numbers });
  }

  // צוותים: כותרת = תא טקסט בעמודת התקציב (או משמאלה) שאינו כותרת עמודה ואינו שם דרגה
  const headerNoise = /מספר שעות|סך הכל|סה"כ|תקציב|שעות|תעריפ|מקדם|בלנדד|hours|total|rate/i;
  const ratesHeader = /תעריפ|מחירון|rate card|rates/i;
  const teams = [];
  let current = null;
  let inRatesBlock = false;

  /*
   * דרגה שאינה בתעריפון: שם לא מוכר בעמודת הדרגות, עם מספרים באותן עמודות כמו שורת הדרגה הצמודה.
   * בלי זה היא נקראה כשם של צוות, ולקחה אליה את השורות שאחריה. שם של צוות עם הסיכום שלו אינו דרגה:
   * המספר הגדול בשורה (העלות) שווה לסכום השורות הצמודות.
   */
  const numbersIn = (r) => (rows[r] || []).flatMap((cell, c) => (isNum(cell) && c !== budgetCol && c < numberLimit ? [{ col: c, value: cell }] : []));
  const isTotalRow = (r, top) => [1, -1].some((step) => {
    let sum = 0;
    for (let i = r + step; Math.abs(i - r) <= 40; i += step) {
      const hit = numbersIn(i).find((n) => n.col === top.col);
      if (!hit) return false;
      sum += hit.value;
      if (Math.abs(sum - top.value) < 1) return true;
    }
    return false;
  });
  const unknownRole = (r) => {
    const name = rows[r]?.[budgetCol];
    if (typeof name !== 'string' || !name.trim() || name.trim().length > 40 || headerNoise.test(name)) return null;
    const numbers = numbersIn(r);
    if (numbers.length < 2) return null;
    const cols = (list) => list.map((n) => n.col).join();
    if (![r - 1, r + 1].some((i) => candByRow.has(i) && cols(candByRow.get(i).numbers) === cols(numbers))) return null;
    if (isTotalRow(r, numbers.reduce((a, b) => (b.value > a.value ? b : a)))) return null;
    return { r, labelCol: budgetCol, roleName: name.trim(), numbers };
  };

  rows.forEach((row, r) => {
    const cand = candByRow.get(r) || (current ? unknownRole(r) : null);
    if (cand) {
      // טבלת תעריפים שיושבת באותה עמודה כמו שורות התקציב: מזוהה לפי כותרת "תעריפים",
      // או לפי שורת דרגה עם מספר יחיד שמופיעה לפני שהוגדר צוות כלשהו.
      const isRateRow = cand.numbers.length === 1 && (inRatesBlock || !current);
      if (isRateRow) {
        if (!rates.has(norm(cand.roleName))) rates.set(norm(cand.roleName), cand.numbers[0].value);
        return;
      }
      if (!current) { current = { name: 'צוות 1', lines: [] }; teams.push(current); }
      current.lines.push(buildLine(cand, rates));
      return;
    }
    const label = (row || []).find((c, ci) => typeof c === 'string' && c.trim()
      && ci <= budgetCol && !roleNames.has(norm(c)));
    if (!label) return;
    if (ratesHeader.test(label)) { inRatesBlock = true; return; }
    if (headerNoise.test(label)) return;
    const name = String(label).trim();
    if (name.length <= 40) { current = { name, lines: [] }; teams.push(current); inRatesBlock = false; }
  });

  // צוות שהוגדר בגיליון אך לא מולא נשמר רק אם הוא בתוך גוש התקציב (לפני הצוות המלא האחרון)
  let lastFilled = -1;
  teams.forEach((t, i) => { if (t.lines.length) lastFilled = i; });
  const clean = teams.filter((t, i) => t.lines.length || i < lastFilled);
  if (!clean.length) notes.push('לא זוהו שורות תקציב לפי דרגות. ודא שהגיליון מכיל שמות דרגה (מתמחה / עו"ד / שותף) ומספרים.');
  if (overrunFactor === null) notes.push('לא זוהה מקדם חריגה — ייעשה שימוש בערך של העסקה.');

  return {
    roles: [...rates.entries()].map(([k, rate]) => ({ name: originalName(textCells, k), rate })),
    overrunFactor,
    teams: clean,
    notes,
  };
}

function originalName(textCells, normalized) {
  const hit = textCells.find((t) => norm(t.text) === normalized);
  return hit ? hit.text : normalized;
}

/**
 * מתאים את הצוותים שבגיליון לצוותים שכבר יש בעסקה (לפי שם), ואת השורות לפי דרגה — כדי שייבוא חוזר
 * יעדכן אותם ולא ייצור אותם שוב. כשבצוות הקיים כמה שורות לאותה דרגה (למשל אחרי פריסה לאנשים)
 * לא ברור איזו מהן לעדכן, ולכן הצוות מהגיליון נוצר בנפרד (`split`).
 * @returns {Array<{name, team, split, pairs:[{line, existing}], kept}>} team — הצוות שיעודכן, או null כשהצוות חדש
 */
export function matchBudgetTeams(parsedTeams, dealTeams) {
  const free = [...(dealTeams || [])];
  const byRole = (lines) => {
    const map = new Map();
    for (const l of lines) map.set(norm(l.roleName), [...(map.get(norm(l.roleName)) || []), l]);
    return map;
  };
  return (parsedTeams || []).map((t) => {
    const at = free.findIndex((x) => norm(x.name) === norm(t.name));
    const team = at >= 0 ? free.splice(at, 1)[0] : null;
    const have = byRole(team?.lines || []);
    const split = [...byRole(t.lines)].some(([role, lines]) => (have.get(role) || []).length > 1 && have.get(role).length !== lines.length);
    if (!team || split) return { name: t.name, team: null, split, pairs: t.lines.map((line) => ({ line, existing: null })), kept: [] };
    const pairs = t.lines.map((line) => ({ line, existing: have.get(norm(line.roleName))?.shift() || null }));
    // שורות עם שעות שאינן בגיליון נשארות בצוות, והתצוגה המקדימה אומרת את זה
    return { name: t.name, team, split: false, pairs, kept: [...have.values()].flat().filter((l) => num(l.estHours) || num(l.hoursOverride)) };
  });
}

/** מזהה מבין המספרים בשורה: עלות (=שעות×תעריף), שעות תקציב, ושעות מוערכות */
function buildLine(rr, rates) {
  const rate = rates.get(norm(rr.roleName)) || 0;
  const nums = rr.numbers.slice().sort((a, b) => a.col - b.col);
  let cost = null, budgetHours = null, estHours = null;

  if (rate > 0) {
    for (const a of nums) {
      for (const b of nums) {
        if (a === b) continue;
        if (Math.abs(a.value - b.value * rate) < 1) { cost = a.value; budgetHours = b.value; break; }
      }
      if (cost !== null) break;
    }
  }
  if (cost === null) {
    // ללא תעריף מזוהה: הגדול ביותר = עלות, הקטן ביותר = שעות
    const sorted = nums.slice().sort((a, b) => b.value - a.value);
    if (sorted.length >= 2 && sorted[0].value > sorted[1].value * 5) { cost = sorted[0].value; budgetHours = sorted[1].value; }
    else budgetHours = nums[0].value;
  }
  const rest = nums.filter((n) => n.value !== cost && n.value !== budgetHours);
  if (rest.length) estHours = rest[rest.length - 1].value;

  return {
    roleName: rr.roleName,
    estHours: estHours ?? budgetHours ?? 0,
    budgetHours: budgetHours ?? 0,
    cost: cost ?? 0,
    rate,
  };
}

function findNearbyNumber(rows, r, c) {
  const probes = [[r, c + 1], [r, c - 1], [r + 1, c], [r, c + 2], [r + 1, c + 1]];
  for (const [pr, pc] of probes) {
    const v = rows[pr]?.[pc];
    if (isNum(v)) return v;
  }
  return null;
}

/* ============================================================
   רשימת כתובות דוא"ל מודבקת → אנשי צוות
   ============================================================ */

const EMAIL_RE = /[A-Za-z0-9._%+'-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;

/** "dana.cohen" / "dana_cohen" / "dcohen" → "Dana Cohen" / "Dcohen" — ניחוש בלבד, ניתן לעריכה */
export function nameFromEmail(email) {
  const local = String(email || '').split('@')[0].replace(/\+.*$/, '').replace(/\d+/g, ' ');
  return local.split(/[._\-\s]+/).filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase()).join(' ');
}

/**
 * טקסט חופשי (שורת "אל:" מ-Outlook, רשימה מופרדת בפסיק/נקודה-פסיק/שורות, טבלה מאקסל)
 * → [{ email, name, guessed }]. שם מפורש (`Dana Cohen <dana@x>`, `dana@x (Dana Cohen)`) גובר על ניחוש.
 * כפילויות לפי כתובת (ללא רגישות לרישיות) מוסרות.
 */
export function parseEmailList(text) {
  const src = String(text || '');
  const out = [];
  const seen = new Set();
  const re = new RegExp(EMAIL_RE.source, 'g');
  let m;
  let prevEnd = 0;
  while ((m = re.exec(src))) {
    const email = m[0].replace(/^[.'-]+|[.'-]+$/g, '');
    const lower = email.toLowerCase();
    const start = m.index;
    const end = start + m[0].length;
    // שם לפני הכתובת: מה שבין המפריד הקודם לבין "<" (פורמט Outlook)
    let name = '';
    const before = src.slice(prevEnd, start);
    if (/<\s*$/.test(before)) {
      const seg = before.replace(/<\s*$/, '').split(/[;\n\r\t]|,(?![^"]*"\s*<)/);
      name = seg[seg.length - 1] || '';
      // "Cohen, Dana" <x> — פסיק בתוך שם מצוטט
      const quoted = before.match(/"([^"]+)"\s*<\s*$/);
      if (quoted) name = quoted[1];
    }
    // שם אחרי הכתובת בסוגריים: dana@x (Dana Cohen)
    let tailEnd = end;
    const after = src.slice(end).match(/^\s*>?\s*\(([^)]+)\)/);
    if (!name && after) { name = after[1]; tailEnd = end + after[0].length; }
    const close = src.slice(tailEnd).match(/^\s*>/);
    prevEnd = close ? tailEnd + close[0].length : tailEnd;
    name = personDisplay(name.replace(/["'<>]/g, '').replace(/^[\s,;:]+|[\s,;:]+$/g, ''));
    if (name.includes('@')) name = '';
    if (seen.has(lower)) continue;
    seen.add(lower);
    out.push({ email, name: name || nameFromEmail(email), guessed: !name });
  }
  return out;
}
