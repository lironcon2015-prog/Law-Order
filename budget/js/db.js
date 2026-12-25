// db.js — עטיפת IndexedDB ל-LexBudget. מסד נפרד לחלוטין מה-CRM (maCrmDB).

// התצוגה המקדימה (budget/preview/) מגדירה מסד נפרד, כדי שנתוני הדמו שם לא ייגעו בנתונים האמיתיים
const DB_NAME = globalThis.LB_DB_NAME || 'lexBudgetDB';
// v4: יישור מול סכימה שכבר קיימת אצל משתמשים (store בשם `people`). אסור להוריד גרסה:
// דפדפן שכבר יצר מסד v4 זורק VersionError אם פותחים אותו ב-3 — ראו openDB.
const DB_VERSION = 4;

export const STORES = ['deals', 'teams', 'entries', 'files', 'rateCards', 'settings', 'progress', 'localPrefs', 'people'];

let dbPromise = null;

function promisifyRequest(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function promisifyTx(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error || new Error('transaction aborted'));
    tx.onerror = () => reject(tx.error);
  });
}

/** יצירת ה-stores החסרים. רץ בכל upgradeneeded, ולכן בטוח לכל קפיצת גרסה. */
function upgrade(db) {
  if (!db.objectStoreNames.contains('deals')) {
    const s = db.createObjectStore('deals', { keyPath: 'id' });
    s.createIndex('status', 'status', { unique: false });
  }
  if (!db.objectStoreNames.contains('teams')) {
    const s = db.createObjectStore('teams', { keyPath: 'id' });
    s.createIndex('dealId', 'dealId', { unique: false });
  }
  if (!db.objectStoreNames.contains('entries')) {
    const s = db.createObjectStore('entries', { keyPath: 'id' });
    s.createIndex('dealId', 'dealId', { unique: false });
    s.createIndex('teamId', 'teamId', { unique: false });
    s.createIndex('date', 'date', { unique: false });
  }
  // קבצי חשבונות מצורפים (Blob) — נשמרים מקומית כדי לעבוד אופליין
  if (!db.objectStoreNames.contains('files')) {
    db.createObjectStore('files', { keyPath: 'id' });
  }
  if (!db.objectStoreNames.contains('rateCards')) {
    db.createObjectStore('rateCards', { keyPath: 'id' });
  }
  if (!db.objectStoreNames.contains('settings')) {
    db.createObjectStore('settings', { keyPath: 'key' });
  }
  // העדפות מקומיות למכשיר (handle של תיקיית המסמכים) — לא נכלל בגיבוי
  if (!db.objectStoreNames.contains('localPrefs')) {
    db.createObjectStore('localPrefs', { keyPath: 'key' });
  }
  // עדכוני ביצוע (מעקב ידני): כל רשומה = שעות שדווחו לתאריך מסוים, ידנית או מדוח שיובא
  if (!db.objectStoreNames.contains('progress')) {
    const s = db.createObjectStore('progress', { keyPath: 'id' });
    s.createIndex('dealId', 'dealId', { unique: false });
    s.createIndex('lineId', 'lineId', { unique: false });
    s.createIndex('batchId', 'batchId', { unique: false });
    s.createIndex('date', 'date', { unique: false });
  }
  // ספריית אנשי הצוות — נוצר כדי לשמור סכימה זהה בין גרסאות הקוד
  if (!db.objectStoreNames.contains('people')) {
    const s = db.createObjectStore('people', { keyPath: 'id' });
    s.createIndex('key', 'key', { unique: false });
  }
}

/** פתיחה בגרסה מבוקשת; `version` ריק = בגרסה הקיימת במכשיר, כמו שהיא */
function openAt(version) {
  return new Promise((resolve, reject) => {
    const req = version ? indexedDB.open(DB_NAME, version) : indexedDB.open(DB_NAME);
    req.onupgradeneeded = () => upgrade(req.result);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
    req.onblocked = () => reject(new Error('פתיחת מסד הנתונים חסומה ע"י חיבור פתוח אחר'));
  });
}

/**
 * פתיחת המסד. אם במכשיר כבר קיים מסד **חדש יותר** (נוצר בגרסת קוד מאוחרת, למשל
 * קובץ אופליין עדכני יותר) — IndexedDB זורק `VersionError` ואינו מרשה הורדת גרסה.
 * במקרה כזה נפתחים בגרסה הקיימת ולא מוחקים כלום; אם חסר store שהאפליקציה צריכה,
 * מעלים גרסה בשלב אחד ויוצרים אותו. כך גרסה ישנה יותר של הקוד לא נועלת את הנתונים.
 */
export function openDB() {
  if (dbPromise) return dbPromise;
  if (!('indexedDB' in window)) return Promise.reject(new Error('IndexedDB אינו נתמך בדפדפן זה'));

  dbPromise = openAt(DB_VERSION).catch(async (err) => {
    if (err?.name !== 'VersionError') throw err;
    const db = await openAt(null);
    if (STORES.every((name) => db.objectStoreNames.contains(name))) return db;
    const next = db.version + 1;
    db.close();
    return openAt(next);
  });
  // כישלון לא ישאיר promise דחוי תקוע — ניסיון הבא ייפתח מחדש
  dbPromise.catch(() => { dbPromise = null; });

  return dbPromise;
}

/* כל כתיבה לנתוני העבודה מדווחת למאזין אחד — כך קובץ הנתונים שבתיקיית העבודה מתעדכן
   אחרי **כל** שינוי, בלי להסתמך על כך שכל פונקציה ב-store תזכור להודיע.
   `localPrefs` מקומי למכשיר ואינו חלק מקובץ הנתונים (מ-`files` נכנסת אליו רשימת הקבצים, בלי התוכן). */
const LOCAL_ONLY = new Set(['localPrefs']);
let writeListener = null;
export function onDataWrite(fn) { writeListener = fn; }

/* חלונות פתוחים במקביל: כל חלון מחזיק עותק בזיכרון ושומר רשומות שלמות, ולכן חייב לדעת מיד
   שחלון אחר כתב. אירוע `storage` מגיע רק לחלונות **האחרים**, ועובד גם מ-file://. */
const PING_KEY = 'lb_dbWrite';
let pingStores = new Set();
let pingTimer = null;

/* כתיבות של החלון הזה: כמה התחילו, וכמה עוד לא נסגרו — כדי שרענון הזיכרון לא ידרוס שינוי שבדרך למסד */
let started = 0;
let pending = 0;
export const writeState = () => ({ started, pending });
async function tracked(fn) {
  started += 1; pending += 1;
  try { return await fn(); } finally { pending -= 1; }
}

function announce(storeName) {
  if (writeListener && !LOCAL_ONLY.has(storeName)) writeListener(storeName);
  pingStores.add(storeName);
  pingTimer ??= setTimeout(() => {
    pingTimer = null;
    const names = [...pingStores].join(',');
    pingStores = new Set();
    try { localStorage.setItem(PING_KEY, `${DB_NAME}|${names}|${Date.now()}.${Math.random().toString(36).slice(2, 7)}`); } catch { /* מצב פרטי */ }
  }, 30);
}

/** נקרא כשחלון אחר כתב למסד. fn מקבל את שמות הטבלאות */
export function onRemoteWrite(fn) {
  window.addEventListener('storage', (e) => {
    if (e.key !== PING_KEY || !e.newValue) return;
    const [name, stores] = e.newValue.split('|');
    if (name === DB_NAME) fn(new Set(stores.split(',')));
  });
}

const withStore = (storeName, mode, fn) => (mode === 'readwrite'
  ? tracked(() => runStore(storeName, mode, fn)) : runStore(storeName, mode, fn));

async function runStore(storeName, mode, fn) {
  const db = await openDB();
  const tx = db.transaction(storeName, mode);
  const store = tx.objectStore(storeName);
  const result = await fn(store);
  await promisifyTx(tx);
  if (mode === 'readwrite') announce(storeName);
  return result;
}

export async function getAll(storeName) {
  return withStore(storeName, 'readonly', (s) => promisifyRequest(s.getAll()));
}

/** כמה טבלאות בטרנזקציה אחת — תמונה עקבית גם כשחלון אחר כותב באותו רגע */
export async function readStores(names) {
  const db = await openDB();
  const tx = db.transaction(names, 'readonly');
  const all = await Promise.all(names.map((n) => promisifyRequest(tx.objectStore(n).getAll())));
  return Object.fromEntries(names.map((n, i) => [n, all[i] || []]));
}

export async function get(storeName, id) {
  return withStore(storeName, 'readonly', (s) => promisifyRequest(s.get(id)));
}

export async function put(storeName, obj) {
  return withStore(storeName, 'readwrite', (s) => promisifyRequest(s.put(obj)));
}

/** שומר מספר רשומות בטרנזקציה אחת */
export async function putMany(storeName, objs) {
  return withStore(storeName, 'readwrite', (s) => { for (const o of objs || []) s.put(o); });
}

export async function remove(storeName, id) {
  return withStore(storeName, 'readwrite', (s) => promisifyRequest(s.delete(id)));
}

export async function removeMany(storeName, ids) {
  return withStore(storeName, 'readwrite', (s) => { for (const id of ids || []) s.delete(id); });
}

export async function replaceAll(storeName, records) {
  return withStore(storeName, 'readwrite', (s) => {
    s.clear();
    for (const r of records || []) s.put(r);
  });
}

/**
 * שחזור: כל הטבלאות מוחלפות ב**טרנזקציה אחת** — או שהכול נכנס, או ששום דבר לא משתנה.
 * @param replace { [store]: records } — תוכן חדש במקום הקיים
 * @param merge   { [store]: { put: records, remove: ids } } — שינוי נקודתי, בלי לרוקן
 */
export const replaceStores = (replace, merge = {}) => tracked(() => runReplace(replace, merge));

async function runReplace(replace, merge) {
  const db = await openDB();
  const names = [...new Set([...Object.keys(replace), ...Object.keys(merge)])];
  const tx = db.transaction(names, 'readwrite');
  const done = promisifyTx(tx);
  try {
    for (const [name, records] of Object.entries(replace)) {
      const s = tx.objectStore(name);
      s.clear();
      for (const r of records || []) s.put(r);
    }
    for (const [name, change] of Object.entries(merge)) {
      const s = tx.objectStore(name);
      for (const r of change.put || []) s.put(r);
      for (const id of change.remove || []) s.delete(id);
    }
  } catch (err) {
    // רשומה פגומה זורקת מיד; בלי ביטול מפורש הטרנזקציה הייתה נשמרת עם מה שכבר נכתב
    done.catch(() => {});
    try { tx.abort(); } catch { /* כבר בוטלה */ }
    throw err;
  }
  await done;
  for (const name of names) announce(name);
}
