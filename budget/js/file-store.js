// file-store.js — ארכיון הקבצים של LexBudget (דוחות שעות, חשבונות, מסמכים).
//
// שני מצבי אחסון:
//   'folder' — תיקיית העבודה (אותה תיקייה של קובץ הנתונים — חיבור אחד, הרשאה אחת).
//              המערכת פותחת בתוכה **תת-תיקייה לכל עסקה** אוטומטית.
//              ה-handle נשמר ב-IndexedDB (`localPrefs`) ומחזיק בין הפעלות;
//              ההרשאה מתחדשת רק מתוך לחיצת משתמש (requestPermission).
//   'db'     — נפילה כשאין תמיכה/תיקייה: הקובץ נשמר כ-Blob ב-`files`.
//
// `localPrefs` הוא **מקומי למכשיר** ואינו נכלל בגיבוי ה-JSON.

import * as db from './db.js';
import * as store from './store.js';
import { uid } from './model.js';

// חיבור תיקייה **אחד**: תיקיית העבודה (work-folder.js) היא גם תיקיית המסמכים.
// פעם היו שני חיבורים נפרדים (מסמכים / נתונים), כל אחד עם הרשאה משלו — והחיווי הראה רק אחד מהם,
// כך שהרשאה שפגה בשני שיתקה את ייבוא הדוחות בלי שום סימן. `docsDir` הישן נשמר רק לקריאת קבצים שנשמרו בו.
const LEGACY_DIR_KEY = 'docsDir';

export const supportsFolder = () => typeof window !== 'undefined' && 'showDirectoryPicker' in window;

/* ---------- תיקיית השורש = תיקיית העבודה ---------- */

async function storedHandle() {
  return (await workFolderRec())?.handle || null;
}

async function legacyHandle() {
  return (await db.get('localPrefs', LEGACY_DIR_KEY).catch(() => null))?.handle || null;
}

/**
 * מאתר קובץ שנשמר בתיקייה: קודם בתיקיית העבודה, ואז בתיקיית המסמכים הנפרדת של פעם.
 * כך מותר להעביר את תתי-התיקיות של העסקאות מהתיקייה הישנה לתיקיית העבודה — הקובץ נמצא בכל מקרה,
 * לפי שם תת-התיקייה ושם הקובץ (שם תיקיית השורש לא משנה).
 * @returns {{dir:FileSystemDirectoryHandle, fh:FileSystemFileHandle} | null}
 */
async function locate(rec) {
  const roots = [];
  for (const h of [await storedHandle(), await legacyHandle()]) {
    if (h && !(await Promise.all(roots.map((r) => r.isSameEntry(h).catch(() => false)))).some(Boolean)) roots.push(h);
  }
  if (!roots.length) throw new Error('לא מחוברת תיקיית עבודה — חבר אותה מהפס בראש המסך');
  let denied = false;
  for (const root of roots) {
    if (!(await ensurePermission(root))) { denied = true; continue; }
    try {
      const dir = rec.subdir ? await root.getDirectoryHandle(rec.subdir) : root;
      return { dir, fh: await dir.getFileHandle(rec.name) };
    } catch { /* לא כאן — התיקייה הבאה */ }
  }
  if (denied) throw new Error('אין הרשאת גישה לתיקייה');
  return null;
}

/** שם תיקיית המסמכים הנפרדת של פעם (אם הייתה ואינה תיקיית העבודה) — כדי שיהיה ברור מאיפה להעביר */
export async function legacyFolderName() {
  const legacy = await legacyHandle();
  const root = await storedHandle();
  if (!legacy) return '';
  if (root && (await root.isSameEntry(legacy).catch(() => false))) return '';
  return legacy.name;
}

async function hasPermission(handle) {
  try { return (await handle.queryPermission({ mode: 'readwrite' })) === 'granted'; } catch { return false; }
}

async function ensurePermission(handle) {
  if (!handle) return false;
  try {
    if ((await handle.queryPermission({ mode: 'readwrite' })) === 'granted') return true;
    return (await handle.requestPermission({ mode: 'readwrite' })) === 'granted';
  } catch { return false; }
}

/* ---------- תת-תיקייה לעסקה ---------- */

/** שם תיקייה חוקי מתוך שם העסקה: "M&A-2026-01 — רכישת אלפא" */
function folderNameFrom(deal) {
  const raw = [deal?.code, deal?.name].filter(Boolean).join(' — ') || 'עסקה ללא שם';
  return raw
    .replace(/[\\/:*?"<>|]/g, '-')   // תווים אסורים בשמות קבצים
    .replace(/\s+/g, ' ')
    .slice(0, 100)
    .replace(/[. ]+$/, '')            // נקודה או רווח בסוף אסורים ב-Windows
    .trim();
}

/**
 * תת-התיקייה של העסקה. נקבעת פעם אחת ונשמרת על העסקה (`folderName`), ולכן שינוי שם או קוד תיק
 * לא פותח תיקייה שנייה. עסקה שקבציה נשמרו לפני כן — התיקייה של הקובץ האחרון שלה.
 */
export const dealFolderName = async (deal) => (await savedFolderOf(deal)) || folderNameFrom(deal);

/** תת-התיקייה שכבר נוצרה לעסקה, או '' כשעוד לא נשמר לה קובץ בתיקייה */
export async function savedFolderOf(deal) {
  if (deal?.folderName) return deal.folderName;
  const saved = (await db.getAll('files')).filter((f) => f.dealId && f.dealId === deal?.id && f.subdir)
    .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))[0];
  return saved?.subdir || '';
}

/** מחזיר (ויוצר במידת הצורך) את תת-התיקייה של העסקה, ורושם את שמה על העסקה */
async function dealDirectory(root, deal) {
  const name = await dealFolderName(deal);
  const dir = await root.getDirectoryHandle(name, { create: true });
  if (deal?.id && !deal.folderName && store.getDeal(deal.id)) await store.saveDeal({ id: deal.id, folderName: name });
  return { dir, name };
}

/** בדיקת כתיבה אמיתית: יוצר קובץ זמני בתת-התיקייה של העסקה ומוחק אותו */
export async function testWrite(deal) {
  const root = await storedHandle();
  if (!root) return { ok: false, error: 'לא מחוברת תיקיית עבודה' };
  if (!(await ensurePermission(root))) return { ok: false, error: 'לא ניתן אישור גישה לתיקיית העבודה' };
  try {
    const { dir, name: folder } = await dealDirectory(root, deal);
    const name = `.lexbudget-test-${Date.now()}.txt`;
    const fh = await dir.getFileHandle(name, { create: true });
    const w = await fh.createWritable();
    await w.write('LexBudget write test');
    await w.close();
    await dir.removeEntry(name).catch(() => {});
    return { ok: true, name: `${root.name}/${folder}` };
  } catch (err) {
    return { ok: false, error: err?.message || 'הכתיבה נכשלה' };
  }
}

/** שם פנוי בתיקייה: "דוח.xlsx" → "דוח (2).xlsx" אם תפוס */
async function freeName(dir, name) {
  const dot = name.lastIndexOf('.');
  const base = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : '';
  for (let i = 1; i < 100; i++) {
    const candidate = i === 1 ? name : `${base} (${i})${ext}`;
    try { await dir.getFileHandle(candidate); }   // קיים → הבא
    catch { return candidate; }                    // NotFoundError → פנוי
  }
  return `${base} (${Date.now()})${ext}`;
}

/* ---------- שמירה ---------- */

/**
 * שומר עותק של הקובץ — בתת-התיקייה של העסקה אם יש תיקייה מחוברת, אחרת בתוך המערכת.
 * לא זורק: כישלון כתיבה נופל חזרה לאחסון ב-IndexedDB.
 * @returns {{id, name, storage:'folder'|'db', dir?:string, subdir?:string}}
 */
export async function saveDocument(file, deal, { kind = 'doc', id = '', ask = true } = {}) {
  const base = {
    id: id || uid('file'), name: file.name, type: file.type || '', size: file.size,
    dealId: deal?.id || '', kind, createdAt: new Date().toISOString(),
  };
  const root = await storedHandle();
  let fallbackReason = '';

  // ask=false: לא מבקשים הרשאה (בקשה שלא נענית משאירה את ה-promise תלוי לנצח) — רק הרשאה שכבר בתוקף
  const allowed = root && (ask ? await ensurePermission(root) : await hasPermission(root));
  if (allowed) {
    try {
      const { dir, name: subdir } = await dealDirectory(root, deal);
      const name = await freeName(dir, file.name);
      const fh = await dir.getFileHandle(name, { create: true });
      const w = await fh.createWritable();
      await w.write(file);
      await w.close();
      const rec = { ...base, name, storage: 'folder', dir: root.name, subdir };
      await db.put('files', rec);
      return rec;
    } catch (err) {
      console.warn('כתיבה לתיקייה נכשלה — הקובץ נשמר בתוך המערכת', err);
      fallbackReason = err?.message || 'כתיבה לתיקייה נכשלה';
    }
  } else if (root) {
    fallbackReason = 'נשמר בתוך המערכת — תיקיית העבודה ממתינה לאישור גישה (הפס בראש המסך)';
  }

  const rec = { ...base, storage: 'db', blob: file };
  await db.put('files', rec);
  return { ...rec, fallbackReason };
}

/* ---------- קריאה / פתיחה ---------- */

/** מחזיר Blob של הקובץ. זורק Error עם הודעה בעברית אם אינו זמין. */
export async function readDocument(id) {
  const rec = await db.get('files', id);
  if (!rec) throw new Error('רשומת הקובץ לא נמצאה');
  if (rec.storage !== 'folder') {
    if (!rec.blob) throw new Error('הקובץ אינו זמין במכשיר זה');
    return rec.blob;
  }
  const hit = await locate(rec);
  if (!hit) throw new Error(`"${rec.name}" לא נמצא בתת-התיקייה "${rec.subdir || ''}" בתיקיית העבודה — ייתכן שהוזז או נמחק`);
  return hit.fh.getFile();
}

/**
 * מוחק את רשומת הקובץ, ואם הוא נשמר בתיקייה — גם את הקובץ עצמו מהדיסק.
 * לא זורק: מחיקה שנכשלת (תיקייה מנותקת, קובץ הוזז) מוחקת לפחות את הרשומה.
 * @returns {{removedFile:boolean, reason?:string}}
 */
export async function deleteDocument(id) {
  const rec = await db.get('files', id).catch(() => null);
  if (!rec) return { removedFile: false, reason: 'הרשומה לא נמצאה' };
  let removedFile = false, reason = '';
  if (rec.storage === 'folder') {
    try {
      const hit = await locate(rec);
      if (!hit) throw new Error('הקובץ לא נמצא בתיקייה');
      await hit.dir.removeEntry(rec.name);
      removedFile = true;
    } catch (err) { reason = err?.message || 'מחיקת הקובץ מהתיקייה נכשלה'; }
  }
  await db.remove('files', id);
  return { removedFile, reason };
}

/** פותח את הקובץ בלשונית חדשה (חייב להיקרא מתוך לחיצת משתמש) */
export async function openDocument(id) {
  const blob = await readDocument(id);
  const url = URL.createObjectURL(blob);
  window.open(url, '_blank', 'noopener');
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}


/* ============================================================
   תיקיית העבודה — קובץ הנתונים
   ============================================================
   שכבת הקבצים בלבד (קריאה/כתיבה/גיבויים). מדיניות הסנכרון — מי גובר, מתי טוענים — ב-work-folder.js.
   ה-handle וחתימת הגרסה האחרונה שנראתה נשמרים ב-`localPrefs` (מקומי למכשיר). */

const WORK_KEY = 'dataDir';
export const DATA_FILE = 'lexbudget-data.json';
export const BACKUP_DIR = 'גיבויים';
const BACKUP_RE = /^lexbudget-\d{4}-\d{2}-\d{2}\.json$/;
const BACKUP_KEEP = 30;

// הרשומה נשמרת בזיכרון; `fresh` קורא אותה מחדש — חלון אחר יכול היה לכתוב לקובץ או להחליף תיקייה
let workRec;
export async function workFolderRec({ fresh = false } = {}) {
  if (fresh || workRec === undefined) workRec = (await db.get('localPrefs', WORK_KEY)) || null;
  return workRec;
}

async function saveRec(patch) {
  workRec = { ...((await workFolderRec()) || {}), ...patch, key: WORK_KEY };
  await db.put('localPrefs', workRec);
}
export const setWorkSig = (sig, savedAt) => saveRec({ sig, savedAt });

/** 'granted' | 'prompt' | '' (אין תיקייה) — בלי לבקש הרשאה */
export async function workFolderPermission() {
  const rec = await workFolderRec();
  if (!rec?.handle) return '';
  try { return (await rec.handle.queryPermission({ mode: 'readwrite' })) === 'granted' ? 'granted' : 'prompt'; }
  catch { return 'prompt'; }
}

/** חיבור תיקיית העבודה (מתוך לחיצת משתמש). תיקיית המסמכים, אם לא נבחרה אחרת, היא אותה תיקייה */
export async function connectWorkFolder() {
  if (!supportsFolder()) throw new Error('הדפדפן אינו תומך בגישה לתיקיות (נתמך בכרום/אדג\' במחשב)');
  const handle = await window.showDirectoryPicker({ id: 'lexbudget-data', mode: 'readwrite', startIn: 'documents' });
  if (!(await ensurePermission(handle))) throw new Error('לא ניתנה הרשאת כתיבה לתיקייה');
  workRec = { key: WORK_KEY, handle, sig: '', savedAt: '' };
  await db.put('localPrefs', workRec);
  return handle.name;
}

/** חידוש ההרשאה אחרי הפעלה מחדש של הדפדפן (מתוך לחיצת משתמש) */
export async function grantWorkFolder() {
  const rec = await workFolderRec();
  return rec?.handle ? ensurePermission(rec.handle) : false;
}

export async function forgetWorkFolder() {
  workRec = null;
  await db.remove('localPrefs', WORK_KEY);
}

/** @returns {{exists:boolean, text:string}} */
export async function readWorkFile() {
  const rec = await workFolderRec();
  let fh;
  try { fh = await rec.handle.getFileHandle(DATA_FILE); }
  catch (err) { if (err?.name === 'NotFoundError') return { exists: false, text: '' }; throw err; }
  return { exists: true, text: await (await fh.getFile()).text() };
}

async function writeText(dir, name, text) {
  const fh = await dir.getFileHandle(name, { create: true });
  const w = await fh.createWritable();
  await w.write(text);
  await w.close();
}

/** עותק בתת-התיקייה "גיבויים". שומרים רק את 30 הגיבויים היומיים האחרונים; עותקי התנגשות לא נמחקים */
export async function writeBackupCopy(name, text) {
  const rec = await workFolderRec();
  const dir = await rec.handle.getDirectoryHandle(BACKUP_DIR, { create: true });
  await writeText(dir, name, text);
  const daily = [];
  for await (const [entry] of dir.entries()) if (BACKUP_RE.test(entry)) daily.push(entry);
  daily.sort();
  for (const old of daily.slice(0, Math.max(0, daily.length - BACKUP_KEEP))) await dir.removeEntry(old).catch(() => {});
}

/** האם כבר קיים גיבוי יומי בשם הזה */
export async function hasBackup(name) {
  const rec = await workFolderRec();
  try {
    const dir = await rec.handle.getDirectoryHandle(BACKUP_DIR);
    await dir.getFileHandle(name);
    return true;
  } catch { return false; }
}

export async function writeWorkFile(text, { sig, savedAt }) {
  const rec = await workFolderRec();
  await writeText(rec.handle, DATA_FILE, text);
  await saveRec({ sig, savedAt });
}
