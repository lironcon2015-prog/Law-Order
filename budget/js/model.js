// model.js — הדומיין של LexBudget. לוגיקה טהורה בלבד (ללא DOM, ללא IndexedDB).
// המתודולוגיה נגזרת מגיליון התקציב של המשתמש:
//   שעות תקציב = ROUNDUP(שעות מוערכות × (1 + מקדם חריגה))
//   עלות שורה  = שעות תקציב × תעריף לפי דרגה
//   תקציב צוות = סכום השורות | תקציב עסקה = סכום הצוותים
//   תעריף בלנדד = (תקציב − עלות דרגות ג'וניור) / (שעות תקציב שאינן ג'וניור)

/* ============================================================
   קבועים
   ============================================================ */

/** דרגות ברירת מחדל — כמו בגיליון (מתמחה/עו"ד/שותף). `junior` יוצא מחישוב הבלנדד. */
/**
 * יכולות שאפשר לכבות בבנייה — גרסה מופחתת להעברה (`node budget/build-offline.mjs --lite`)
 * מגדירה `window.LB_FEATURES = { profit: false }` לפני טעינת המודולים. בלי הגדרה — הכל פעיל.
 */
export const FEATURES = { profit: globalThis.LB_FEATURES?.profit !== false };

export const DEFAULT_ROLES = [
  { id: 'intern',  name: 'מתמחה', rate: 250, junior: true },
  { id: 'lawyer',  name: 'עו"ד',  rate: 650, junior: false },
  { id: 'partner', name: 'שותף',  rate: 900, junior: false },
];

/** צוותים מוצעים בעת יצירת עסקה — כל אחד מקבל את אותה מתודולוגיה (אותן דרגות). */
export const DEFAULT_TEAM_NAMES = ['צוות עסקה', 'בדיקת נאותות', 'קורפורייט', 'דיני עבודה', 'אחרים'];

/** צבע לכל צוות — נבחר מחזורית, ברוח ה-Pipeline של ה-CRM. */
export const TEAM_COLORS = ['#f2ca50', '#38bdf8', '#a78bfa', '#34d399', '#fb923c', '#f472b6', '#22d3ee', '#facc15'];

export const DEAL_STATUSES = [
  { id: 'active',   label: 'פעילה',   tone: 'gold' },
  { id: 'onhold',   label: 'בהמתנה',  tone: 'muted' },
  { id: 'closed',   label: 'נסגרה',   tone: 'positive' },
  { id: 'archived', label: 'ארכיון',  tone: 'muted' },
];

/** סטטוסים שנחשבים "עסקה פתוחה" — מה שמוצג בסקירה כברירת מחדל */
export const OPEN_STATUSES = ['active', 'onhold'];
export const isOpenDeal = (deal) => OPEN_STATUSES.includes(deal?.status || 'active');

export const FEE_MODELS = [
  // amount — מה הסכום שמוזן אומר בכל מודל (תווית השדה); total — שם השכ"ט הכולל שנגזר ממנו.
  // במודל שעתי אין סכום מוסכם, והשדה מוסתר
  { id: 'hourly', label: 'שעתי', amount: '', hint: 'חיוב לפי שעות בפועל. התקציב הוא תחזית ובקרה.' },
  { id: 'capped', label: 'שעתי עם תקרה', amount: 'תקרת שכ"ט (₪)', total: 'תקרת שכ"ט', hint: 'חיוב לפי שעות עד תקרה מוסכמת. מה שמעל התקרה לא נגבה.' },
  { id: 'fixed', label: 'פיקס (Fixed Fee)', amount: 'שכ"ט קבוע (₪)', total: 'שכ"ט קבוע', hint: 'הלקוח משלם את הסכום המלא, גם אם העבודה הייתה קצרה או ארוכה מהצפוי.' },
  { id: 'retainer', label: 'ריטיינר', amount: 'סכום חודשי (₪)', total: 'סך הריטיינר', hint: 'הסכום שמוזן הוא חודשי — מוכפל במספר חודשי העסקה, מתאריך הפתיחה עד תאריך היעד.' },
];

/** סוגי רישום בחשבונות (נתונים ישנים — טאב החשבונות בוטל; נשמר לנרמול בלבד) */
const ENTRY_KINDS = [
  { id: 'hours',       label: 'שעות',      hint: 'שעות עבודה × תעריף' },
  { id: 'invoice',     label: 'חשבון',     hint: 'חשבון/חשבונית שהתקבלה' },
  { id: 'disbursement', label: 'הוצאה',    hint: 'אגרות, מומחים, נסיעות' },
];

const ENTRY_STATUSES = [
  { id: 'draft',    label: 'טיוטה',  tone: 'muted' },
  { id: 'approved', label: 'מאושר',  tone: 'gold' },
  { id: 'billed',   label: 'חויב',   tone: 'info' },
  { id: 'paid',     label: 'שולם',   tone: 'positive' },
];

/** ספי בקרה (אחוז ניצול) */
export const THRESHOLDS = { watch: 0.75, risk: 0.9 };

/* ============================================================
   עזרי חישוב בסיסיים
   ============================================================ */

/** סימני כיווניות סמויים שאקסל ודוחות בעברית שותלים סביב מספרים ותאריכים */
const BIDI_RE = /[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;
export const stripBidi = (s) => String(s ?? '').replace(BIDI_RE, '');

/** מפרידי אלפים ונקודה עשרונית: 1,234.5 · 1.234,5 · 1,5 */
function plainDecimal(token) {
  const t = token.replace(/[.,]+$/, '');
  const dots = t.split('.').length - 1;
  const commas = t.split(',').length - 1;
  // כששניהם מופיעים, המפריד האחרון הוא העשרוני
  if (dots && commas) return t.lastIndexOf('.') > t.lastIndexOf(',') ? t.replace(/,/g, '') : t.replace(/\./g, '').replace(/,/g, '.');
  // פסיק יחיד עם ספרה או שתיים אחריו (או אחרי 0) הוא עשרוני; שלוש ספרות — אלפים
  if (commas === 1 && (/,\d{1,2}$/.test(t) || /^0?,/.test(t))) return t.replace(',', '.');
  if (commas) return t.replace(/,/g, '');
  if (dots > 1 && /^\d{1,3}(\.\d{3})+$/.test(t)) return t.replace(/\./g, '');
  return t;
}

/**
 * קריאת מספר בכל צורה שמופיעה בדוחות, או null כשאין מספר: ‎₪1,234.5 · 1,5 · 7:30 (שעות:דקות) ·
 * שלילי בכל כתיב: ‎-5 · −5 · 5- · (5).
 */
export function parseNumber(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  const s = stripBidi(v).replace(/[−–—]/g, '-').trim();
  if (!/\d/.test(s)) return null;
  if (/^[-+]?(\d+\.?\d*|\.\d+)(e[-+]?\d+)?$/i.test(s)) return Number(s);
  const clock = /^(-)?(\d{1,5}):([0-5]\d)(?::([0-5]\d))?(-)?$/.exec(s);
  if (clock) {
    const h = Number(clock[2]) + Number(clock[3]) / 60 + Number(clock[4] || 0) / 3600;
    return clock[1] || clock[5] ? -h : h;
  }
  // רווח בתור מפריד אלפים (1 234)
  const joined = s.replace(/(\d)[\s\u00a0\u202f'](?=\d{3}(?!\d))/g, '$1');
  const m = /[.,]?\d[\d.,]*/.exec(joined);
  const n = parseFloat(plainDecimal(m[0]));
  if (!Number.isFinite(n)) return null;
  const bare = (t) => t.replace(/ש["״']?ח|nis|ils|[₪$€£%\s]/gi, '');
  const before = bare(joined.slice(0, m.index));
  const after = bare(joined.slice(m.index + m[0].length));
  const negative = before === '-' || after === '-' || (before === '(' && after === ')');
  return negative ? -n : n;
}

export const num = (v) => parseNumber(v) ?? 0;

/**
 * תא טקסט (CSV / PDF) → מספר, רק כשכל התא הוא מספר. מזהה שמתחיל ב-0 (טלפון, קוד תיק) נשאר טקסט,
 * וכך גם שעות:דקות ומספר בסוגריים — `num` קורא אותם כשהם בעמודת מספרים.
 */
export function castCell(v) {
  const s = stripBidi(v).trim();
  if (!s) return null;
  if (/^0\d+$/.test(s) || !/\d/.test(s) || !/^[-+−]?[\s₪]*[-+−]?[\d.,\s]+[\s₪]*$/.test(s)) return s;
  // כמה נקודות שאינן אלפים = תאריך (1.5.2026) או מספר סעיף, לא מספר
  const tight = s.replace(/[\s₪+−-]/g, '');
  if (tight.split('.').length > 2 && !/^\d{1,3}(\.\d{3})+(,\d+)?$/.test(tight)) return s;
  return parseNumber(s) ?? s;
}

/**
 * תאריך מקומי (YYYY-MM-DD). `toISOString` מחזיר תאריך ב-UTC, ובשעון ישראל זה יום אחורה
 * בין חצות ל-03:00 — וגם הזיז את תחילת השבוע בסיכום השבועי לשבת.
 */
export function localISO(d = new Date()) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
export const todayISO = () => localISO();

export const round2 = (n) => Math.round((n + Number.EPSILON) * 100) / 100;

/** ROUNDUP — כמו בגיליון: מעגלים כלפי מעלה לשעה שלמה */
export const roundUpHours = (n) => Math.ceil(round2(n) - 1e-9);

export function fmtMoney(n, { currency = '₪', decimals = 0 } = {}) {
  const v = num(n);
  const s = Math.abs(v).toLocaleString('en-US', { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
  return `${v < 0 ? '−' : ''}${currency}${s}`;
}

export function fmtHours(n) {
  const v = round2(num(n));
  return `${v.toLocaleString('en-US', { maximumFractionDigits: 1 })}`;
}

export function fmtPct(ratio, decimals = 0) {
  if (!Number.isFinite(ratio)) return '—';
  return `${(ratio * 100).toFixed(decimals)}%`;
}

export function statusOf(util) {
  if (!Number.isFinite(util)) return 'none';   // שעות בלי תקציב — אין מול מה למדוד, וזה לא "תקין"
  if (util > 1) return 'over';
  if (util >= THRESHOLDS.risk) return 'risk';
  if (util >= THRESHOLDS.watch) return 'watch';
  return 'ok';
}

export const STATUS_LABEL = { ok: 'תקין', watch: 'לתשומת לב', risk: 'סיכון', over: 'חריגה', none: 'אין תקציב' };

/** ניצול כיחס: בפועל ÷ תקציב. ביצוע בלי תקציב = Infinity, שמוצג כ"אין תקציב" (statusOf) */
export const ratioOf = (actual, budget) => (budget > 0 ? actual / budget : (actual > 0 ? Infinity : 0));

/* ============================================================
   נרמול רשומות
   ============================================================ */

export function uid(prefix = 'id') {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

export function normalizeRole(r, i = 0) {
  return {
    id: r?.id || uid('role'),
    name: String(r?.name ?? `דרגה ${i + 1}`),
    rate: num(r?.rate),
    junior: !!r?.junior,
  };
}

export function normalizeRateCard(c) {
  const roles = Array.isArray(c?.roles) && c.roles.length ? c.roles : DEFAULT_ROLES;
  return {
    id: c?.id || uid('rc'),
    name: String(c?.name ?? 'תעריפון ראשי'),
    isDefault: !!c?.isDefault,
    roles: roles.map(normalizeRole),
    updatedAt: c?.updatedAt || new Date().toISOString(),
  };
}

export function normalizeLine(l) {
  return {
    id: l?.id || uid('ln'),
    roleId: l?.roleId || '',
    // שם הדרגה כפי שהיה בעת ההזנה — מאפשר התאמה מחדש לתעריפון אחר (שבו ל-id אחר)
    roleName: String(l?.roleName ?? ''),
    estHours: num(l?.estHours),
    // דריסה ידנית של שעות התקציב (אם המשתמש רוצה מספר "עגול" משלו)
    hoursOverride: l?.hoursOverride === null || l?.hoursOverride === undefined || l?.hoursOverride === ''
      ? null : num(l.hoursOverride),
    rateOverride: l?.rateOverride === null || l?.rateOverride === undefined || l?.rateOverride === ''
      ? null : num(l.rateOverride),
    // חבר הצוות שהשורה מתייחסת אליו — הפניה לספריית האנשים (מקור אמת יחיד).
    // `person` נשאר רק כשריד למיגרציה: אחרי ההמרה הוא ריק, והשם נקרא מהספרייה.
    personId: String(l?.personId ?? ''),
    person: String(l?.person ?? ''),
    // מעקב שוטף: שעות שהוזנו ידנית מדוח פנימי. נפרד לחלוטין מרישומי החשבונות.
    manualHours: l?.manualHours === null || l?.manualHours === undefined || l?.manualHours === ''
      ? null : num(l.manualHours),
    manualUpdatedAt: l?.manualUpdatedAt || '',
    note: String(l?.note ?? ''),
  };
}

/* ---------- תגית צוות (באנגלית) ----------
 * תגית קצרה באותיות לטיניות שמזהה את הצוות בטבלאות (DD, M&A, CORP…). המשתמש כותב אותה בגיליון
 * הצוות; כשהשדה ריק — ברירת מחדל לפי שם הצוות (ולכן שינוי שם מעדכן גם את ברירת המחדל).
 */
const TEAM_TAG_RULES = [
  [/נאותות|due/i, 'DD'], [/עסקה|עסקאות|m&a|מיזוג|רכישה/i, 'M&A'], [/קורפורייט|תאגיד|חברות|corp/i, 'CORP'],
  [/עבודה|labou?r|employ/i, 'LAB'], [/מיסוי|מיסים|מסים|tax/i, 'TAX'], [/הגבלים|תחרות|antitrust|competition/i, 'ANTI'],
  [/קניין|ip\b|פטנט/i, 'IP'], [/נדל|real ?estate/i, 'RE'], [/מימון|בנקאות|finance|bank/i, 'FIN'],
  [/ליטיגציה|ליטיג|litig|בורר/i, 'LIT'], [/רגולציה|regul/i, 'REG'], [/פרטיות|privacy|סייבר|data/i, 'PRIV'],
  [/הון סיכון|venture|vc/i, 'VC'], [/ניירות ערך|שוק ההון|securities|capital/i, 'SEC'],
];
/**
 * מקדם החריגה מוצג ונקלט **באחוזים** (20 = תוספת של 20%) ונשמר כשבר (0.2).
 * ערך שנראה כמו השבר (0.2) נדחה עם הסבר ולא מנוחש — הוא היה מוחק את המקדם כמעט לגמרי.
 * @returns {{value:number|null, error:string}} value=null ובלי error = שדה ריק
 */
export const MAX_FACTOR_PCT = 200;
export const factorPct = (factor) => String(round2(num(factor) * 100));
export function readFactorPct(text) {
  const raw = String(text ?? '').trim();
  if (!raw) return { value: null, error: '' };
  const pct = parseNumber(raw);
  if (pct === null || pct < 0 || pct > MAX_FACTOR_PCT) return { value: null, error: `מקדם החריגה הוא באחוזים, בין 0 ל-${MAX_FACTOR_PCT}` };
  if (pct > 0 && pct < 1) return { value: null, error: `מקדם החריגה הוא באחוזים — לתוספת של ${round2(pct * 100)}% יש להקליד ${round2(pct * 100)}` };
  return { value: pct / 100, error: '' };
}

/** מנקה תגית: אותיות לטיניות גדולות, ספרות ו-&, עד 5 תווים */
export const cleanTag = (s) => String(s ?? '').toUpperCase().replace(/[^A-Z0-9&]/g, '').slice(0, 5);
export function defaultTeamTag(name) {
  const hit = TEAM_TAG_RULES.find(([re]) => re.test(String(name || '')));
  return hit ? hit[1] : 'TEAM';
}
export const teamTag = (team) => team?.tag || defaultTeamTag(team?.name);

/* ---------- סוג עסקה ----------
 * כשלא הוזן — נגזר מתחילית מספר התיק (M&A-2026-07 → M&A).
 */
const DEAL_TYPE_BY_PREFIX = { 'M&A': 'M&A', VC: 'גיוס הון', SHA: 'הסכם בעלי מניות', IPO: 'הנפקה', JV: 'מיזם משותף', FIN: 'מימון' };
export const DEAL_TYPES = ['M&A', 'גיוס הון', 'הסכם בעלי מניות', 'הנפקה', 'מיזם משותף', 'מימון', 'ארגון מחדש'];
export function dealTypeOf(deal) {
  if (deal?.dealType) return deal.dealType;
  const prefix = String(deal?.code || '').split(/[-\s/]/)[0].toUpperCase();
  return DEAL_TYPE_BY_PREFIX[prefix] || '';
}

export function normalizeTeam(t, i = 0) {
  return {
    id: t?.id || uid('team'),
    dealId: t?.dealId || '',
    name: String(t?.name ?? `צוות ${i + 1}`),
    lead: String(t?.lead ?? ''),
    color: t?.color || TEAM_COLORS[i % TEAM_COLORS.length],
    tag: cleanTag(t?.tag),               // ריק = ברירת מחדל לפי השם (teamTag)
    order: Number.isFinite(t?.order) ? t.order : i,
    // סיווג הצוות — 'dd' = בדיקת נאותות. שדה קבוע, לא התאמה לפי שם הצוות.
    kind: t?.kind === 'dd' ? 'dd' : 'regular',
    // מקדם חריגה ברמת הצוות — null = יורש מהעסקה
    overrunFactor: t?.overrunFactor === null || t?.overrunFactor === undefined || t?.overrunFactor === ''
      ? null : num(t.overrunFactor),
    lines: Array.isArray(t?.lines) ? t.lines.map(normalizeLine) : [],
    createdAt: t?.createdAt || new Date().toISOString(),
    updatedAt: t?.updatedAt || new Date().toISOString(),
  };
}

/** רשומת איש צוות בספרייה — מקור האמת היחיד לשם, לתפקיד ולפרטי הקשר */
export function normalizePerson(p) {
  const name = String(p?.name ?? '').trim();
  return {
    id: p?.id || uid('per'),
    // מפתח זהות (personKey) — נגזר תמיד מהשם, כדי ששיפור בכללי הזיהוי יחול גם על רשומות קיימות
    key: personKey(name) || String(p?.key ?? '').trim(),
    name,
    title: String(p?.title ?? ''),
    defaultTeamName: String(p?.defaultTeamName ?? ''),
    email: String(p?.email ?? '').trim(),
    phone: String(p?.phone ?? '').trim(),
    // כתיבים נוספים שנמצאו בדוחות — נתוני זיהוי על אותה רשומה, לא מקור נוסף
    aliases: Array.isArray(p?.aliases) ? [...new Set(p.aliases.filter(Boolean).map(String))] : [],
    active: p?.active === false ? false : true,
    notes: String(p?.notes ?? ''),
    // עלות פנימית אישית לשעה (עלות מלאה) — null = לפי הדרגה. גוברת על עלות הדרגה בכל העסקאות
    cost: p?.cost === null || p?.cost === undefined || p?.cost === '' || !(num(p.cost) > 0) ? null : num(p.cost),
    createdAt: p?.createdAt || new Date().toISOString(),
    updatedAt: p?.updatedAt || new Date().toISOString(),
  };
}

export function normalizeDeal(d, i = 0) {
  return {
    id: d?.id || uid('deal'),
    name: String(d?.name ?? 'עסקה חדשה'),
    client: String(d?.client ?? ''),
    code: String(d?.code ?? ''),
    dealType: String(d?.dealType ?? '').trim(),   // ריק = לפי תחילית מספר התיק (dealTypeOf)
    status: DEAL_STATUSES.some((s) => s.id === d?.status) ? d.status : 'active',
    currency: d?.currency || '₪',
    feeModel: FEE_MODELS.some((f) => f.id === d?.feeModel) ? d.feeModel : 'hourly',
    agreedFee: num(d?.agreedFee),        // שכ"ט מוסכם / תקרה
    overrunFactor: d?.overrunFactor === undefined || d?.overrunFactor === null ? 0.2 : num(d.overrunFactor),
    rateCardId: d?.rateCardId || '',
    startDate: d?.startDate || '',
    targetDate: d?.targetDate || '',
    progressPct: Math.max(0, Math.min(100, num(d?.progressPct))),
    notes: String(d?.notes ?? ''),
    baseline: d?.baseline || null,       // תמונת מצב מאושרת של התקציב
    // יעד שיעור רווחיות לעסקה — null = ברירת המחדל של המשרד (settings.costs.defaultTarget)
    targetMargin: d?.targetMargin === null || d?.targetMargin === undefined || d?.targetMargin === '' ? null : Math.max(0, Math.min(0.95, num(d.targetMargin))),
    profitScenarios: Array.isArray(d?.profitScenarios) ? d.profitScenarios.map(normalizeScenario) : [],
    // שם תת-התיקייה של העסקה, כפי שנקבע בשמירת הקובץ הראשון — שינוי שם העסקה לא פותח תיקייה שנייה
    folderName: String(d?.folderName ?? ''),
    order: Number.isFinite(d?.order) ? d.order : i,
    createdAt: d?.createdAt || new Date().toISOString(),
    updatedAt: d?.updatedAt || new Date().toISOString(),
  };
}

export function normalizeEntry(e) {
  const hours = num(e?.hours);
  const rate = num(e?.rate);
  // סכום: אם הוזן במפורש — מכובד; אחרת נגזר משעות × תעריף
  const amount = e?.amount === undefined || e?.amount === null || e?.amount === ''
    ? round2(hours * rate) : num(e.amount);
  return {
    id: e?.id || uid('ent'),
    dealId: e?.dealId || '',
    teamId: e?.teamId || '',
    roleId: e?.roleId || '',
    // עורך הדין / העובד שביצע — מגיע מפירוט השעות ומשמש לשיוך אוטומטי לצוות
    person: String(e?.person ?? '').trim(),
    kind: ENTRY_KINDS.some((k) => k.id === e?.kind) ? e.kind : 'hours',
    date: e?.date || todayISO(),
    description: String(e?.description ?? ''),
    supplier: String(e?.supplier ?? ''),
    docNumber: String(e?.docNumber ?? ''),
    hours,
    rate,
    amount,
    vatIncluded: !!e?.vatIncluded,
    status: ENTRY_STATUSES.some((s) => s.id === e?.status) ? e.status : 'approved',
    fileId: e?.fileId || '',
    fileName: String(e?.fileName ?? ''),
    lineId: e?.lineId || '',
    billPeriod: e?.billPeriod || '',
    periodFrom: e?.periodFrom || '',
    periodTo: e?.periodTo || '',
    source: e?.source === 'import' ? 'import' : 'manual',
    createdAt: e?.createdAt || new Date().toISOString(),
  };
}

/**
 * עדכון ביצוע במעקב הידני: שעות שדווחו לתאריך מסוים.
 * `hours` הוא **תוספת לתקופה** (אפשר גם שלילי לתיקון); הסך המצטבר = סכום הרשומות.
 */
export function normalizeProgress(p) {
  const manual = p?.source !== 'import' && p?.source !== 'invoice';
  // סך שהוקלד לפני שנשמר typedTotal: ההזנה הראשונה בשורה היא עצמה הסך
  const legacyTotal = manual && !p?.onTop && (p?.note === 'הזנה ידנית' || p?.note === 'הועבר מהמעקב הקודם') ? num(p?.hours) : null;
  return {
    id: p?.id || uid('prg'),
    dealId: p?.dealId || '',
    teamId: p?.teamId || '',
    lineId: p?.lineId || '',
    roleId: p?.roleId || '',
    person: String(p?.person ?? ''),
    date: p?.date || todayISO(),
    // תקופת החיוב שאליה הדוח מתייחס (YYYY-MM) — זהות הדיווח כשהיא קיימת
    billPeriod: p?.billPeriod || '',
    periodFrom: p?.periodFrom || '',
    periodTo: p?.periodTo || '',
    hours: num(p?.hours),
    note: String(p?.note ?? ''),
    // מקור: הזנה ידנית / דוח שעות / חשבון — לפי דירוג הוודאות (EXEC_SOURCES)
    source: p?.source === 'import' || p?.source === 'invoice' ? p.source : 'manual',
    fileName: String(p?.fileName ?? ''),
    // הקובץ שממנו הגיע הדיווח (נשמר ב-files/בתיקיית העסקה) — לפתיחה ממסך המקורות
    fileId: p?.fileId || '',
    batchId: p?.batchId || '',
    // אלוקציה: אדם אחד יכול להשתייך לכמה צוותים, והשעות שלו מתחלקות ביניהם.
    // allocGroupId מקשר את כל הרשומות שנוצרו מאותו דיווח מקורי, sourceHours שומר
    // את הסכום לפני החלוקה — ולכן אפשר לשנות את האלוקציה בדיעבד בלי לאבד מידע.
    allocGroupId: p?.allocGroupId || '',
    allocPct: p?.allocPct === null || p?.allocPct === undefined || p?.allocPct === '' ? 100 : num(p.allocPct),
    sourceHours: p?.sourceHours === null || p?.sourceHours === undefined || p?.sourceHours === ''
      ? num(p?.hours) : num(p.sourceHours),
    // כללי ההחלפה (ראה reconcileExecution):
    // onTop — הזנה ידנית שנרשמה כשהמשתמש כבר ראה את הדוחות, ולכן נספרת בנוסף אליהם
    onTop: manual && !!p?.onTop,
    // typedTotal — הסך המצטבר שהוקלד בגיליון; hours הוא ההפרש ממה שנספר באותו רגע
    typedTotal: p?.typedTotal === null || p?.typedTotal === undefined || p?.typedTotal === '' ? legacyTotal : num(p.typedTotal),
    // cumulative — רשומה מדוח מצטבר: מכסה את כל מה שהיה בשורה עד התאריך שלה
    cumulative: !!p?.cumulative,
    // noDate — בשורת הדוח לא היה תאריך ביצוע, ו-date הוא השלמה. null = רשומה ישנה, לא ידוע
    noDate: typeof p?.noDate === 'boolean' ? p.noDate : null,
    createdAt: p?.createdAt || new Date().toISOString(),
  };
}

/* ============================================================
   אלוקציית שעות בין צוותים
   ============================================================ */

/**
 * נרמול אלוקציה: יעדים תקפים בלבד (שורת תקציב + אחוז חיובי), איחוד כפילויות
 * וסכום שמנורמל ל-100%. אלוקציה ריקה = אין שיוך.
 * @param {Array<{teamId,lineId,pct}>} splits
 */
export function normalizeSplits(splits) {
  const out = [];
  for (const s of splits || []) {
    const lineId = String(s?.lineId || '').trim();
    const pct = num(s?.pct);
    if (!lineId || pct <= 0) continue;
    const hit = out.find((x) => x.lineId === lineId);
    if (hit) { hit.pct = round2(hit.pct + pct); continue; }
    out.push({ teamId: String(s?.teamId || '').trim(), lineId, roleId: String(s?.roleId || ''), pct: round2(pct) });
  }
  return out;
}

export const splitsTotal = (splits) => round2((splits || []).reduce((s, x) => s + num(x?.pct), 0));

/** חלוקה מלאה: 100%, עם סטייה של עיגול (33.33% × 3 = 99.99%). החלוקה עצמה תמיד על כל השעות (allocateHours) */
export const isFullSplit = (splits) => Math.abs(splitsTotal(splits) - 100) <= 0.05;

/**
 * מחלק שעות לפי אחוזים בלי לאבד או להמציא שעות: החלוקה מעוגלת לאגורות
 * ושארית העיגול מתחלקת לפי השאריות הגדולות. הסכום המוחזר שווה בדיוק לקלט.
 * @returns {number[]} שעות לכל יעד, באותו סדר
 */
export function allocateHours(total, pcts) {
  const list = (pcts || []).map((p) => Math.max(0, num(p)));
  const sum = list.reduce((a, b) => a + b, 0);
  if (!list.length || sum <= 0) return list.map(() => 0);
  const sign = num(total) < 0 ? -1 : 1;
  const units = Math.round(Math.abs(num(total)) * 100);
  const raw = list.map((p) => (units * p) / sum);
  const floored = raw.map((v) => Math.floor(v));
  let rest = units - floored.reduce((a, b) => a + b, 0);
  const order = raw.map((v, i) => ({ i, frac: v - Math.floor(v) })).sort((a, b) => b.frac - a.frac);
  for (let k = 0; rest > 0 && order.length; k++, rest--) floored[order[k % order.length].i] += 1;
  return floored.map((c) => round2((sign * c) / 100));
}

/* ============================================================
   ביצוע: מדד אחד — שעות. הכסף תמיד = שעות × תעריף התכנון.
   מקורות הנתונים משלימים זה את זה, לא נסכמים:
   הזנה ידנית = הערכה שוטפת → דוח שעות = מדויק → חשבון = השעות שחויבו בסוף.
   מקור ודאי יותר **מחליף** את הפחות ודאי לאותה שורה, אותו אדם ואותה תקופה.
   ============================================================ */

export const EXEC_SOURCES = {
  manual:  { rank: 1, label: 'הזנה ידנית' },
  import:  { rank: 2, label: 'דוח שעות' },
  invoice: { rank: 3, label: 'חשבון' },
};
export const sourceRank = (s) => EXEC_SOURCES[s]?.rank || 1;
export const sourceLabel = (s) => EXEC_SOURCES[s]?.label || 'הזנה ידנית';

/**
 * מאחד את כל דיווחי הביצוע (מעקב + חשבונות) לרשימה אחת, ומסמן מה הוחלף. הכללים, לכל שורת תקציב:
 *  1. חשבון מחליף דוח שעות של אותו אדם לאותה תקופה.
 *  2. הזנה ידנית היא הערכה עד שמגיע קובץ: דוח או חשבון לאותו **חודש** מחליף אותה — גם כשאחד מהם בלי שם אדם.
 *     דוח מצטבר מכסה את כל החודשים עד התאריך שלו.
 *  3. הזנה שנרשמה כשהקובץ כבר היה במערכת (`onTop`) נספרת בנוסף אליו, עד שמגיע קובץ חדש יותר לאותו חודש.
 *  4. סך שהוקלד בגיליון (`typedTotal`) הוא אמירה על המצטבר: קובץ מאוחר של חודשים קודמים נבלע בו ולא נוסף עליו.
 * @returns {Array} הרשומות עם superseded/supersededBy. `hours` = כמה נספר, `enteredHours` = כמה נרשם.
 */
export function reconcileExecution(records, people = []) {
  const identity = personIdentity(people);
  const list = (records || []).map((r) => ({
    ...r,
    hours: num(r.hours),
    enteredHours: num(r.hours),
    periodFrom: r.periodFrom || r.date,
    periodTo: r.periodTo || r.date,
    superseded: false,
    supersededBy: '',
  }));
  const lines = new Map();
  for (const r of list) {
    const key = r.lineId || `~team:${r.teamId || ''}`;
    if (!lines.has(key)) lines.set(key, []);
    lines.get(key).push(r);
  }
  for (const group of lines.values()) reconcileLine(group, identity);
  return list;
}

const monthOf = (date) => String(date || '').slice(0, 7);
const madeAt = (r) => String(r.createdAt || '');
const sumHours = (list) => list.reduce((s, r) => s + r.hours, 0);

function reconcileLine(group, identity) {
  const ids = lineIdentities(group, identity);
  const who = new Map(group.map((r) => [r, ids.get(personKey(r.person)) || '']));
  const idOf = (r) => who.get(r);
  const replace = (low, high) => { low.superseded = true; low.supersededBy = sourceLabel(high.source); };

  // כלל 1 — בין קבצים: לפי תקופת החיוב כשהיא ידועה בשניהם, אחרת לפי תאריך הביצוע
  const files = group.filter((r) => sourceRank(r.source) > 1);
  const samePeriod = (low, high) => (low.billPeriod && high.billPeriod
    ? low.billPeriod === high.billPeriod
    : low.date >= high.periodFrom && low.date <= high.periodTo);
  for (const high of [...files].sort((a, b) => sourceRank(b.source) - sourceRank(a.source))) {
    if (high.superseded) continue;
    for (const low of files) {
      if (low === high || low.superseded || sourceRank(low.source) >= sourceRank(high.source)) continue;
      if (idOf(low) === idOf(high) && samePeriod(low, high)) replace(low, high);
    }
  }

  // כללים 2–4 — הזנות ידניות, לפי סדר הזמן
  const live = files.filter((r) => !r.superseded);
  const coversMonth = (file, date) => {
    const month = monthOf(date);
    if (file.cumulative) return month <= monthOf(file.date);
    if (file.billPeriod) return file.billPeriod === month;
    return monthOf(file.periodFrom) <= month && month <= monthOf(file.periodTo);
  };
  // בשורת תקציב הזנה בלי שם היא של השורה כולה; בלי שורה אין לפי מה לשייך — נדרשת זהות מלאה
  const samePerson = (m, file) => idOf(m) === idOf(file) || (!!m.lineId && (!idOf(m) || !idOf(file)));
  const covers = (file, m) => {
    if (!samePerson(m, file)) return false;
    if (madeAt(m) <= madeAt(file)) return coversMonth(file, m.date);
    if (m.onTop) return false;
    // רישום ישן שנוסף אחרי הקובץ, לפני שנשמר onTop: הכלל שחל עליו אז, כדי שסכום קיים לא ישתנה
    return idOf(m) === idOf(file) && m.date >= file.periodFrom && m.date <= file.periodTo;
  };
  const counted = [];
  const manual = group.filter((r) => sourceRank(r.source) === 1)
    .sort((a, b) => a.date.localeCompare(b.date) || madeAt(a).localeCompare(madeAt(b)));
  for (const m of manual) {
    const hit = live.find((file) => covers(file, m));
    if (hit) { replace(m, hit); continue; }
    if (m.typedTotal !== null && m.typedTotal !== undefined && m.hours > 0) {
      const earlier = live.filter((f) => f.date <= m.date);
      const known = sumHours(earlier) + sumHours(counted.filter((c) => madeAt(c) <= madeAt(m)));
      const left = round2(Math.max(0, Math.min(m.hours, num(m.typedTotal) - known)));
      if (left < m.hours && earlier.length) {
        if (left) m.hours = left; else replace(m, earlier[earlier.length - 1]);
      }
    }
    if (!m.superseded) counted.push(m);
  }
}

/** מאחד כתיבים של אותו אדם בתוך שורה אחת: לפי ספריית האנשים, ואם אינו שם — לפי התאמה יחידה בין השמות שבשורה */
function lineIdentities(group, identity) {
  const keys = [...new Set(group.map((r) => personKey(r.person)).filter(Boolean))].sort((a, b) => b.length - a.length);
  const ids = new Map();
  for (const k of keys) {
    const own = identity.ofKey(k);
    const near = own === k ? fuzzyPersonMatch(k, keys.filter((x) => x !== k)) : null;
    ids.set(k, near && ids.has(near.key) ? ids.get(near.key) : own);
  }
  return ids;
}

/* ============================================================
   זהות של אדם — פונקציה אחת לייבוא, לחישוב ולספרייה
   ============================================================ */

/** נרמול טקסט להשוואה: אותיות קטנות, בלי גרשיים ובלי רווחים כפולים */
export const normText = (s) => stripBidi(s).trim().toLowerCase().replace(/["'׳״]/g, '').replace(/\s+/g, ' ');

const TITLES = 'עוד|עוהד|עורך דין|עורכת דין|דר|פרופ|מר|גב|adv|advocate|mr|mrs|ms|dr|prof';
const TITLE_RE = new RegExp(`^(${TITLES})\\.?\\s+`);
const TITLE_ONLY_RE = new RegExp(`^(${TITLES}|esq)\\.?$`);
const TITLE_END_RE = /\s+(עוד|עוהד|adv|esq)\.?$/;
const dropTitles = (s) => { let t = s; for (let i = 0; i < 2 && TITLE_RE.test(t); i++) t = t.replace(TITLE_RE, ''); return t; };

/**
 * מפתח זהות של אדם — כדי ש"עו"ד דנה כהן", "דנה כהן", "כהן, דנה" ו-"דנה כהן, עו"ד" יהיו אותו אדם.
 */
export function personKey(name) {
  const raw = String(name ?? '');
  let key = keyMemo.get(raw);
  if (key === undefined) {
    if (keyMemo.size > 5000) keyMemo.clear();
    key = buildPersonKey(raw);
    keyMemo.set(raw, key);
  }
  return key;
}
const keyMemo = new Map();   // אותם שמות חוזרים באלפי דיווחים, בכל חישוב
function buildPersonKey(name) {
  let s = dropTitles(normText(name));
  if (!s) return '';
  if (s.includes(',')) {
    // "משפחה, פרטי" → "פרטי משפחה"; תואר אחרי פסיק אינו חלק מהשם
    s = s.split(',').map((t) => t.trim()).filter((t) => t && !TITLE_ONLY_RE.test(t)).reverse().join(' ');
    s = dropTitles(s);
  }
  return s.replace(TITLE_END_RE, '').replace(/[.,;:|]/g, ' ').replace(/\s+/g, ' ').trim();
}

/** שם לתצוגה — בלי תואר ובלי היפוך "משפחה, פרטי" */
export function personDisplay(name) {
  let s = stripBidi(name).trim().replace(/\s+/g, ' ');
  const withQuotes = (src) => src.replace('עוד', 'עו["\'׳״]?ד').replace('עוהד', 'עוה["\'׳״]?ד').replace('|גב|', '|גב[\'׳]?|').replace('|דר|', '|ד["\'׳״]?ר|').replace('|פרופ|', '|פרופ[\'׳]?|');
  const start = new RegExp(withQuotes(TITLE_RE.source), 'i');
  const only = new RegExp(withQuotes(TITLE_ONLY_RE.source), 'i');
  const end = new RegExp(withQuotes(TITLE_END_RE.source), 'i');
  const drop = (t) => { let x = t; for (let i = 0; i < 2 && start.test(x); i++) x = x.replace(start, ''); return x; };
  s = drop(s);
  if (s.includes(',')) s = drop(s.split(',').map((x) => x.trim()).filter((x) => x && !only.test(x)).reverse().join(' '));
  return s.replace(end, '').trim();
}

/*
 * תווית של שורת סיכום: סה"כ, סך הכל, סיכום ביניים, Total, Sub-total… גם כשיש אחריה טקסט ("סך הכל שעות").
 * "סיכום" לבדו או עם מילת היקף בלבד — "סיכום פגישה" הוא תיאור של עבודה.
 */
const TOTALS_RE = /^(סהכ|סה כ|סך|סכום כולל|sub[ -]?totals?|grand totals?|totals?)([\s:.,()\-–—]|$)/;
const SUMMARY_RE = /^סיכום(\s+(ביניים|כולל|כללי|חודשי|שעות|דוח))?\s*:?$/;
export const isTotalsLabel = (text) => { const s = normText(text); return TOTALS_RE.test(s) || SUMMARY_RE.test(s); };

const nameTokens = (key) => key.split(' ').filter(Boolean);

/**
 * כל המועמדים שמתאימים לשם, מהרמה הטובה ביותר שנמצאה: זהות מלאה, אותן מילים בסדר אחר,
 * או ראשי תיבות ("מ. אברהמי" ↔ "משה אברהמי").
 */
export function personCandidates(key, candidateKeys) {
  if (!key) return [];
  const list = [...new Set(candidateKeys || [])].filter(Boolean);
  if (list.includes(key)) return [key];
  const a = nameTokens(key);
  const sorted = (x) => [...x].sort().join(' ');
  const same = list.filter((c) => sorted(nameTokens(c)) === sorted(a));
  if (same.length) return same;
  const initials = (x, y) => x.length === y.length
    && x.every((t, i) => t === y[i] || ((t.length === 1 || y[i].length === 1) && t[0] === y[i][0]));
  return list.filter((c) => { const b = nameTokens(c); return initials(a, b) || initials([...a].reverse(), b); });
}

/**
 * התאמה מקורבת בין שם בדוח לשם מוכר — רק כשיש **מועמד יחיד**. "ד. כהן" מול דנה כהן ודוד כהן
 * אינו מותאם לאף אחת מהן: המשתמש בוחר (ראה personCandidates).
 * @returns {{key:string, exact:boolean}|null}
 */
export function fuzzyPersonMatch(key, candidateKeys) {
  const hits = personCandidates(key, candidateKeys);
  return hits.length === 1 ? { key: hits[0], exact: hits[0] === key } : null;
}

/**
 * זהות לפי ספריית האנשים: כתיב שמוכר בה (השם או כתיב נוסף) → מזהה האדם; אחרת — מפתח השם.
 * @returns {{of:(name)=>string, ofKey:(key)=>string}}
 */
export function personIdentity(people) {
  const byKey = new Map();
  const put = (key, id) => { if (key && !byKey.has(key)) byKey.set(key, id); };
  for (const p of people || []) put(personKey(p.name) || p.key, p.id);
  for (const p of people || []) for (const a of p.aliases || []) put(personKey(a), p.id);
  const ofKey = (key) => byKey.get(key) || key || '';
  return { ofKey, of: (name) => ofKey(personKey(name)) };
}

/* ============================================================
   מנוע החישוב
   ============================================================ */

/** מפת דרגות מתוך תעריפון */
export function roleMap(rateCard) {
  const m = new Map();
  for (const r of rateCard?.roles || []) m.set(r.id, r);
  return m;
}

/** נרמול שם דרגה להשוואה בין תעריפונים (רווחים כפולים, סוגי גרשיים) */
export function normRoleName(name) {
  return String(name || '')
    .replace(/["'״׳`]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

/** מפת דרגות לפי שם מנורמל */
export function roleNameMap(rateCard) {
  const m = new Map();
  for (const r of rateCard?.roles || []) {
    const k = normRoleName(r.name);
    if (k && !m.has(k)) m.set(k, r);
  }
  return m;
}

/**
 * מאתר את הדרגה של שורה בתעריפון הנוכחי: לפי id, ואם ה-id כבר לא קיים
 * (התעריפון הוחלף או נמחק) — לפי שם הדרגה שנשמר בשורה.
 */
export function resolveLineRole(line, byId, byName) {
  return byId.get(line.roleId) || (line.roleName ? byName.get(normRoleName(line.roleName)) : undefined);
}

/** שעות התקציב לשורה — ROUNDUP(מוערך × (1+מקדם)), אלא אם יש דריסה ידנית */
export function lineBudgetHours(line, factor) {
  if (line.hoursOverride !== null && line.hoursOverride !== undefined) return num(line.hoursOverride);
  return roundUpHours(num(line.estHours) * (1 + num(factor)));
}

export function lineRate(line, role) {
  if (line.rateOverride !== null && line.rateOverride !== undefined) return num(line.rateOverride);
  return num(role?.rate);
}

/**
 * מחשב תמונת מצב מלאה של עסקה: תקציב, ביצוע, סטיות, תחזית.
 * @returns {object} snapshot
 */
export function computeDeal({ deal, teams, entries, rateCard, progress: progressLog, people }) {
  // שם חבר הצוות נקרא מהספרייה בכל רינדור — אין עותק שני של השם על השורה
  const peopleById = new Map((people || []).map((p) => [p.id, p]));
  const roles = roleMap(rateCard);
  const rolesByName = roleNameMap(rateCard);
  const dealEntries = (entries || []).filter((e) => e.dealId === deal.id);

  const identity = personIdentity(people);

  // שיוך רשומה לשורת תקציב כשהיא הגיעה בלי lineId (חשבונות ישנים, ייבוא לפי דרגה):
  // קודם לפי שם האדם בתוך הצוות, אחרת לפי הדרגה.
  const dealTeams = (teams || []).filter((t) => t.dealId === deal.id);
  const liveTeamIds = new Set(dealTeams.map((t) => t.id));
  const liveLineIds = new Set(dealTeams.flatMap((t) => t.lines.map((l) => l.id)));
  /*
   * דיווח שהשורה או הצוות שלו נמחקו לא נעלם: הוא נספר כ"ללא שיוך" (בצוות, אם הצוות קיים)
   * ומופיע בהתראה. ביטול המחיקה מחזיר את השורה, והדיווח מתחבר אליה שוב מעצמו.
   */
  const orphanOf = (rec) => {
    if (rec.teamId && !liveTeamIds.has(rec.teamId)) return { ...rec, teamId: '', lineId: '', orphan: true };
    if (rec.lineId && !liveLineIds.has(rec.lineId)) return { ...rec, lineId: '', orphan: true };
    return rec;
  };
  const resolveLineId = (rec) => {
    if (rec.lineId || rec.orphan) return rec.lineId;
    const team = dealTeams.find((t) => t.id === rec.teamId);
    if (!team) return '';
    const who = rec.person ? identity.of(rec.person) : '';
    const byPerson = who ? team.lines.find((l) => l.personId && l.personId === who) : null;
    const byRole = rec.roleId ? team.lines.find((l) => l.roleId === rec.roleId) : null;
    return (byPerson || byRole)?.id || '';
  };

  // כל מקורות הביצוע לרשימה אחת: מעקב שוטף + חשבונות. חשבון תורם **שעות** בלבד.
  const dealProgress = (progressLog || []).filter((p) => p.dealId === deal.id);
  const execution = reconcileExecution([
    ...dealProgress,
    ...dealEntries.filter((e) => num(e.hours) > 0).map((e) => ({
      id: e.id, dealId: e.dealId, teamId: e.teamId, lineId: e.lineId || '', roleId: e.roleId,
      person: e.person, date: e.date, hours: num(e.hours), source: 'invoice',
      billPeriod: e.billPeriod || '',
      periodFrom: e.periodFrom || (e.billPeriod ? `${e.billPeriod}-01` : e.date),
      periodTo: e.periodTo || (e.billPeriod ? monthEndISO(e.billPeriod) : e.date),
      note: e.description, fileName: e.fileName, fileId: e.fileId, entryId: e.id, createdAt: e.createdAt,
    })),
  ].map(orphanOf).map((r) => ({ ...r, lineId: resolveLineId(r) })), people);
  const live = execution.filter((r) => !r.superseded);

  const hoursByLine = new Map();
  const hoursByTeamOnly = new Map();
  const hoursBySource = { manual: 0, import: 0, invoice: 0 };
  const lastReport = new Map();     // שורה/צוות → תאריך הדיווח האחרון
  let unassignedHours = 0;

  for (const r of live) {
    hoursBySource[r.source] = round2((hoursBySource[r.source] || 0) + r.hours);
    if (r.lineId) hoursByLine.set(r.lineId, (hoursByLine.get(r.lineId) || 0) + r.hours);
    else if (r.teamId) hoursByTeamOnly.set(r.teamId, (hoursByTeamOnly.get(r.teamId) || 0) + r.hours);
    else unassignedHours += r.hours;
    const key = r.lineId || r.teamId;
    if (key && r.date > (lastReport.get(key) || '')) lastReport.set(key, r.date);
  }

  // דיווח לפי דרגה (לגרף "לפי דרגה") — נגזר מהשורות עצמן בהמשך
  const byRole = new Map();

  const teamRows = (teams || [])
    .filter((t) => t.dealId === deal.id)
    .sort((a, b) => a.order - b.order)
    .map((team) => {
      const factor = team.overrunFactor === null || team.overrunFactor === undefined
        ? deal.overrunFactor : team.overrunFactor;
      const lines = team.lines.map((line) => {
        const role = resolveLineRole(line, roles, rolesByName);
        // ה-id האפקטיבי: של הדרגה שנמצאה בתעריפון הנוכחי (גם אם ההתאמה הייתה לפי שם)
        const effRoleId = role?.id || line.roleId;
        const bh = lineBudgetHours(line, factor);
        const rate = lineRate(line, role);
        const cost = round2(bh * rate);
        // ביצוע = שעות שדווחו (מכל מקור, אחרי איחוד) × תעריף התכנון
        const ah = round2(hoursByLine.get(line.id) || 0);
        const aCost = round2(ah * rate);
        const util = bh > 0 ? ah / bh : (ah > 0 ? Infinity : 0);
        if (effRoleId) {
          const cur = byRole.get(effRoleId) || { hours: 0, cost: 0 };
          cur.hours += ah; cur.cost += aCost;
          byRole.set(effRoleId, cur);
        }
        return {
          ...line,
          roleId: effRoleId,
          roleName: role?.name || line.roleName || '—',
          personName: peopleById.get(line.personId)?.name || '',
          // הדרגה כבר לא קיימת בתעריפון (גם לא לפי שם) — מוצג למשתמש כדי שלא ייעלם בשקט
          orphanRole: !role,
          junior: !!role?.junior,
          factor,
          budgetHours: bh,
          rate,
          budgetCost: cost,
          actualHours: ah,
          actualCost: aCost,
          lastReportAt: lastReport.get(line.id) || '',
          remainingHours: round2(bh - ah),
          remainingCost: round2(cost - aCost),
          util,
          status: statusOf(util),
          // ניצול לפי עלות — לתצוגת ₪ (בשורה הוא זהה לשעות כשיש תעריף)
          costUtil: ratioOf(aCost, cost),
          costStatus: statusOf(ratioOf(aCost, cost)),
        };
      });
      const budgetCost = round2(lines.reduce((s, l) => s + l.budgetCost, 0));
      const budgetHours = round2(lines.reduce((s, l) => s + l.budgetHours, 0));
      const estHours = round2(lines.reduce((s, l) => s + num(l.estHours), 0));
      const actualHours = round2(lines.reduce((s, l) => s + l.actualHours, 0));
      const actualCost = round2(lines.reduce((s, l) => s + l.actualCost, 0));
      const util = budgetHours > 0 ? actualHours / budgetHours : (actualHours > 0 ? Infinity : 0);
      const lastReportAt = lines.reduce((max, l) => (l.lastReportAt > max ? l.lastReportAt : max), '');
      // שעות שדווחו לצוות בלי שיוך לשורה — אין להן תעריף ולכן אינן מתומחרות
      const unassignedTeamHours = round2(hoursByTeamOnly.get(team.id) || 0);
      return {
        ...team,
        factor,
        lines,
        estHours,
        budgetHours,
        budgetCost,
        actualHours,
        actualCost,
        remainingCost: round2(budgetCost - actualCost),
        remainingHours: round2(budgetHours - actualHours),
        util,
        status: statusOf(util),
        // בצוות ניצול העלות יכול להיות שונה מניצול השעות — תמהיל דרגות יקר או זול מהמתוכנן
        costUtil: ratioOf(actualCost, budgetCost),
        costStatus: statusOf(ratioOf(actualCost, budgetCost)),
        estCost: round2(lines.reduce((s, l) => s + num(l.estHours) * l.rate, 0)),
        lastReportAt,
        unassignedTeamHours,
      };
    });

  const budgetCost = round2(teamRows.reduce((s, t) => s + t.budgetCost, 0));
  const budgetHours = round2(teamRows.reduce((s, t) => s + t.budgetHours, 0));
  const estHours = round2(teamRows.reduce((s, t) => s + t.estHours, 0));
  // שווי ההערכה המקורית (לפני מקדם החריגה) — נקודת הייחוס הראשונה בתצוגת ₪
  const estCost = round2(teamRows.reduce((s, t) => s + t.estCost, 0));

  // תעריף בלנדד (כמו בגיליון): עלות הדרגות שאינן ג'וניור חלקי שעות אותן דרגות.
  // הג'וניורים יוצאים משני צדי השבר.
  let juniorCost = 0, juniorHours = 0, seniorHours = 0, seniorCost = 0;
  for (const t of teamRows) for (const l of t.lines) {
    if (l.junior) { juniorCost += l.budgetCost; juniorHours += l.budgetHours; }
    else { seniorHours += l.budgetHours; seniorCost += l.budgetCost; }
  }
  const blendedAll = budgetHours > 0 ? round2(budgetCost / budgetHours) : 0;
  const blendedRate = seniorHours > 0 ? round2(seniorCost / seniorHours) : blendedAll;

  const actualHours = round2(teamRows.reduce((s, t) => s + t.actualHours, 0));
  const actualCost = round2(teamRows.reduce((s, t) => s + t.actualCost, 0));
  const effectiveRate = actualHours > 0 ? round2(actualCost / actualHours) : 0;
  const lastReportAt = live.reduce((max, r) => (r.date > max ? r.date : max), '');
  const unassignedTeamHours = round2(teamRows.reduce((s, t) => s + t.unassignedTeamHours, 0));
  unassignedHours = round2(unassignedHours + unassignedTeamHours);
  // שעות בפועל של דרגות שאינן ג'וניור — לבלנדד שהושג בפועל
  let actualSeniorHours = 0, actualSeniorCost = 0;
  for (const t of teamRows) for (const l of t.lines) {
    if (!l.junior) { actualSeniorHours += l.actualHours; actualSeniorCost += l.actualCost; }
  }
  const actualJuniorCost = round2(actualCost - actualSeniorCost);
  const blendedActual = actualSeniorHours > 0 ? round2(actualSeniorCost / actualSeniorHours) : effectiveRate;

  // המדד הוא שעות — כמו בצוותים, בשורות ובסקירה (קודם העסקה נמדדה בכסף והראתה מספר אחר)
  const util = budgetHours > 0 ? actualHours / budgetHours : (actualHours > 0 ? Infinity : 0);
  const costUtil = ratioOf(actualCost, budgetCost);
  const progress = deal.progressPct / 100;

  /*
   * תחזית לסיום (EAC): לפי התקדמות אם דווחה, אחרת לפי קצב הזמן. התחזית לעולם לא נמוכה ממה שכבר בוצע:
   * עסקה פתוחה שתאריך היעד שלה עבר — הביצוע עצמו (והתראה), ועסקה שהסתיימה — הביצוע הוא הסוף.
   */
  const open = isOpenDeal(deal);
  const timePace = paceRatio(deal);
  const overdue = open && !!deal.targetDate && deal.targetDate < todayISO();
  let eac = null, eacBasis = '';
  let eacHours = null;
  const forecast = (share, basis) => {
    eac = round2(actualCost / share); eacHours = round2(actualHours / share); eacBasis = basis;
  };
  if (actualHours > 0) {
    if (!open) forecast(1, 'העסקה הסתיימה — הביצוע בפועל');
    else if (progress > 0.02) forecast(progress, 'לפי התקדמות שדווחה');
    else if (overdue) forecast(1, 'תאריך היעד עבר — הביצוע עד היום');
    else if (timePace && timePace > 0.02) forecast(Math.min(1, timePace), 'לפי קצב לוח הזמנים');
  }
  const eacVariance = eac === null ? null : round2(budgetCost - eac);
  const eacHoursVariance = eacHours === null ? null : round2(budgetHours - eacHours);

  // רווחיות מול שכ"ט מוסכם
  const agreed = agreedTotal(deal);
  const hasFee = agreed > 0 && deal.feeModel !== 'hourly';
  const margin = hasFee ? round2(agreed - actualCost) : null;
  const marginPct = hasFee && agreed > 0 ? margin / agreed : null;
  const feeUtil = hasFee && agreed > 0 ? actualCost / agreed : null;

  /**
   * תקרת שכ"ט: מה שנגבה בפועל מוגבל לתקרה, ולכן כל שעה "מקבלת" פחות.
   * המקדם = תקרה ÷ עלות. דוגמה: תקרה 100,000 מול עלות 120,000 → מקדם 0.833,
   * כלומר הנחה אפקטיבית של 20,000/120,000 = 16.7% על כל תעריף.
   */
  const capFactorFor = (cost) => (hasFee && agreed > 0 && cost > agreed ? agreed / cost : 1);
  const capBudget = buildCap(agreed, budgetCost, capFactorFor(budgetCost), hasFee);
  const capActual = buildCap(agreed, actualCost, capFactorFor(actualCost), hasFee);


  // תעריפים אפקטיביים אחרי החלת מקדם התקרה (על התכנון)
  const capF = capBudget.factor;
  /*
   * הבלנדד ללא ג'וניור אחרי תקרה — הג'וניורים יוצאים משני צדי השבר, כמו בבלנדד המתוכנן:
   * עלות הג'וניורים יורדת ממה שנגבה, ושעותיהם אינן במכנה. `blendedRate * capF` היה שגוי
   * כי הוא מותיר את עלות הג'וניורים בתוך המקדם (תקרה ÷ תקציב *כולל* ג'וניורים) ולכן
   * "מגלגל" עליהם חלק מההנחה. כשאין תקרה collected = התקציב והנוסחה חוזרת בדיוק לבלנדד המתוכנן.
   */
  const seniorCollected = round2(capBudget.collected - juniorCost);
  const effectiveRates = {
    factor: capF,
    blended: seniorHours > 0 ? round2(seniorCollected / seniorHours) : round2(blendedAll * capF),
    blendedAll: round2(blendedAll * capF),
    roles: (rateCard?.roles || []).map((r) => ({
      roleId: r.id, name: r.name, junior: r.junior,
      rate: num(r.rate), effective: round2(num(r.rate) * capF),
    })),
  };
  /**
   * **הבלנדד שהתקבל בפועל** — מה שייגבה על העסקה חלקי השעות שבוצעו בפועל.
   * בעסקה בתקרה/פיקס הסכום שנגבה קבוע, ולכן כל שעה נוספת מדללת אותו:
   * תקרה 50,000 מול 100 שעות = 500 ₪ לשעה בפועל, גם אם התעריף בתעריפון 900.
   * שתי גרסאות, כמו בבלנדד המתוכנן: על כל השעות, ועל שעות הדרגות שאינן ג'וניור
   * (כלומר עבודת הג'וניורים "נכללת במחיר").
   */
  const collected = hasFee
    // בפיקס/ריטיינר גובים את הסכום המלא גם אם העבודה הייתה קצרה; בתקרה — עד התקרה
    ? (deal.feeModel === 'capped' ? Math.min(actualCost, agreed) : agreed)
    : actualCost;
  const realized = {
    applies: hasFee && actualHours > 0,
    collected: round2(collected),
    hours: actualHours,
    seniorHours: round2(actualSeniorHours),
    juniorHours: round2(actualHours - actualSeniorHours),
    blendedAll: actualHours > 0 ? round2(collected / actualHours) : 0,
    /*
     * גם כאן הג'וניורים יוצאים משני הצדדים: עלותם בפועל יורדת מהשכ"ט שנגבה,
     * ושעותיהם אינן במכנה. בלי זה התקבל מספר גבוה מכל תעריף בתעריפון (השכ"ט
     * *כולו* חולק בשעות הבכירים בלבד), וזה לא תעריף של דרגה אלא של העסקה.
     */
    blendedSenior: actualSeniorHours > 0 ? round2((collected - actualJuniorCost) / actualSeniorHours) : 0,
    // כמה אחוז מהתעריף המתוכנן נשאר בידינו בפועל
    vsPlanned: blendedRate > 0 && actualSeniorHours > 0
      ? round2((collected - actualJuniorCost) / actualSeniorHours) / blendedRate - 1 : null,
  };
  // התעריף שהתקבל בפועל לשעה, אחרי התקרה
  const realizedRate = actualHours > 0 ? round2(actualCost * capActual.factor / actualHours) : 0;


  const byRoleRows = (rateCard?.roles || []).map((r) => {
    let bHours = 0, bCost = 0;
    for (const t of teamRows) for (const l of t.lines) if (l.roleId === r.id) {
      bHours += l.budgetHours; bCost += l.budgetCost;
    }
    const act = byRole.get(r.id) || { hours: 0, cost: 0 };
    return {
      roleId: r.id, name: r.name, rate: r.rate, junior: r.junior,
      budgetHours: round2(bHours), budgetCost: round2(bCost),
      actualHours: round2(act.hours), actualCost: round2(act.cost),
      util: bHours > 0 ? act.hours / bHours : (act.hours > 0 ? Infinity : 0),
    };
  }).filter((r) => r.budgetCost > 0 || r.actualCost > 0);

  return {
    deal, teams: teamRows, entries: dealEntries, rateCard,
    estHours, estCost, budgetHours, budgetCost,
    actualHours: round2(actualHours), actualCost: round2(actualCost),
    unassignedHours: round2(unassignedHours), unassignedTeamHours,
    remainingCost: round2(budgetCost - actualCost),
    remainingHours: round2(budgetHours - actualHours),
    util, status: statusOf(util),
    costUtil, costStatus: statusOf(costUtil),
    blendedRate, blendedAll, effectiveRate, blendedActual,
    juniorCost: round2(juniorCost), juniorHours: round2(juniorHours),
    seniorHours: round2(seniorHours), seniorCost: round2(seniorCost),
    // כל דיווחי הביצוע (כולל מוחלפים) + פילוח לפי מקור
    execution, progressLog: dealProgress, hoursBySource, lastReportAt,
    // תקרת שכ"ט ותעריפים אפקטיביים
    capBudget, capActual, effectiveRates, realizedRate, realized,
    actualSeniorHours: round2(actualSeniorHours), actualSeniorCost: round2(actualSeniorCost),
    eac, eacHours, eacBasis, eacVariance, eacHoursVariance,
    timePace, progress, overdue,
    agreedFee: agreed, hasFee, margin, marginPct, feeUtil,
    byRole: byRoleRows,
    // התראות לפי יחידה — כל התראה מנוסחת ונמדדת ביחידה שעל המסך (שעות או ₪), בלי לערבב
    alerts: buildAlerts({
      teamRows, progress, feeUtil, capBudget, unassignedHours, open, overdue, targetDate: deal.targetDate,
      hours: { util, actual: actualHours, budget: budgetHours, eac: eacHours },
      money: { util: costUtil, actual: actualCost, budget: budgetCost, eac },
    }),
    baselineDelta: baselineDelta(deal, budgetCost),
  };
}

/** תיאור החריגה מהתקרה: כמה "ירד" מהעלות והמקדם שיש להחיל על התעריפים */
function buildCap(agreedFee, cost, factor, hasFee) {
  const over = hasFee && agreedFee > 0 && cost > agreedFee;
  return {
    applies: over,
    factor,                                       // 1 = אין חריגה
    cost: round2(cost),
    collected: round2(over ? agreedFee : cost),   // מה שייגבה בפועל
    discount: round2(over ? cost - agreedFee : 0),
    discountPct: over ? 1 - factor : 0,
  };
}

/** היום האחרון בחודש YYYY-MM */
export function monthEndISO(ym) {
  const [y, m] = String(ym).split('-').map(Number);
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
}

/** מספר החודשים (כולל) בין תאריך התחלה לסיום — לריטיינר */
export function monthsBetween(from, to) {
  if (!from || !to) return 0;
  const [y1, m1] = from.split('-').map(Number);
  const [y2, m2] = to.split('-').map(Number);
  const n = (y2 - y1) * 12 + (m2 - m1) + 1;
  return Number.isFinite(n) && n > 0 ? n : 0;
}

/**
 * השכ"ט הכולל של העסקה. בריטיינר הסכום שהוזן הוא **חודשי**, ולכן הוא מוכפל במספר
 * חודשי העסקה (בלי תאריכים — חודש אחד). בשאר המודלים — הסכום כפי שהוזן.
 */
export function agreedTotal(deal) {
  const fee = num(deal?.agreedFee);
  if (deal?.feeModel !== 'retainer') return fee;
  return round2(fee * Math.max(1, monthsBetween(deal.startDate, deal.targetDate)));
}

/** שם השכ"ט הכולל לפי מודל העסקה: תקרה, סכום קבוע או סך הריטיינר */
export const feeLabelOf = (deal) => FEE_MODELS.find((f) => f.id === deal?.feeModel)?.total || 'שכ"ט מוסכם';

/** מה הסכום שהוזן אומר במודל שנבחר. אותו מספר הוא תקרה, סכום מלא או סכום חודשי — ומוצג מתחת לשדה */
export function feeNoteOf(deal) {
  const fee = num(deal?.agreedFee);
  if (!deal || deal.feeModel === 'hourly') return '';
  if (!(fee > 0)) return 'עוד לא הוזן סכום, ולכן הרווחיות מחושבת לפי שווי השעות.';
  if (deal.feeModel !== 'retainer') return '';
  const months = monthsBetween(deal.startDate, deal.targetDate);
  if (!months) return `${fmtMoney(fee)} לחודש. מספר החודשים נקבע לפי תאריך הפתיחה ותאריך היעד, ועד שיוזנו שניהם נספר חודש אחד.`;
  return `${fmtMoney(fee)} לחודש × ${months === 1 ? 'חודש אחד' : `${months} חודשים`} = ${fmtMoney(agreedTotal(deal))}`;
}

/** יחס התקדמות בזמן (0..1) לפי תאריכי העסקה */
export function paceRatio(deal, today = new Date()) {
  if (!deal.startDate || !deal.targetDate) return null;
  const s = new Date(deal.startDate).getTime();
  const e = new Date(deal.targetDate).getTime();
  if (!Number.isFinite(s) || !Number.isFinite(e) || e <= s) return null;
  return Math.max(0, Math.min(1.5, (today.getTime() - s) / (e - s)));
}

function baselineDelta(deal, budgetCost) {
  if (!deal.baseline || !Number.isFinite(deal.baseline.budgetCost)) return null;
  const base = deal.baseline.budgetCost;
  return { base, delta: round2(budgetCost - base), pct: base > 0 ? (budgetCost - base) / base : null, capturedAt: deal.baseline.capturedAt };
}

/**
 * התראות העסקה — רשימה נפרדת לכל יחידה. בשעות נמדד ניצול השעות, ב-₪ ניצול העלות, וכל
 * התראה מנוסחת ביחידה של המסך: בלי "18 שעות (₪5,690)" באותו משפט.
 * כל פריט: { level, kind, teamId?, text }. `teamId` מאפשר לקפוץ מההתראה לצוות.
 */
function buildAlerts({ teamRows, progress, feeUtil, capBudget, unassignedHours, open, overdue, targetDate, hours, money }) {
  const H = (n) => `${fmtHours(n)} שעות`;
  const units = {
    hours: { m: hours, fmt: H, util: (x) => x.util, act: (x) => x.actualHours, bud: (x) => x.budgetHours, of: 'משעות התקציב' },
    money: { m: money, fmt: (n) => fmtMoney(n), util: (x) => x.costUtil, act: (x) => x.actualCost, bud: (x) => x.budgetCost, of: 'מתקציב העלות' },
  };
  const out = {};
  for (const [unit, u] of Object.entries(units)) {
    const list = [];
    if (capBudget?.applies) {
      list.push({ level: 'watch', kind: 'cap', text: unit === 'money'
        ? `התקציב (${fmtMoney(capBudget.cost)}) גבוה מהתקרה (${fmtMoney(capBudget.collected)}) — הנחה אפקטיבית של ${fmtPct(capBudget.discountPct, 1)} על כל התעריפים.`
        : `התקציב עובר את תקרת שכר הטרחה — הנחה אפקטיבית של ${fmtPct(capBudget.discountPct, 1)} על כל התעריפים.` });
    }
    const { m } = u;
    if (m.budget > 0 && m.util > 1) {
      list.push({ level: 'over', kind: 'deal', text: `העסקה חרגה ב-${u.fmt(m.actual - m.budget)} מעל התקציב.` });
    } else if (m.budget > 0 && m.util >= THRESHOLDS.risk) {
      list.push({ level: 'risk', kind: 'deal', text: `נוצלו ${fmtPct(m.util)} ${u.of} — נותרו ${u.fmt(m.budget - m.actual)}.` });
    } else if (!(m.budget > 0) && m.actual > 0) {
      list.push({ level: 'watch', kind: 'nobudget', text: `דווחו ${u.fmt(m.actual)}, ולא הוגדר תקציב לעסקה.` });
    }
    for (const t of teamRows) {
      const tu = u.util(t);
      // שעות בלי תקציב אינן "חריגה" — אין מול מה למדוד. כשלכל העסקה אין תקציב, ההתראה שלמעלה מספיקה
      if (!Number.isFinite(tu)) {
        if (m.budget > 0) list.push({ level: 'watch', kind: 'nobudget', teamId: t.id, text: `לצוות "${t.name}" דווחו ${u.fmt(u.act(t))}, ולא הוגדר לו תקציב.` });
      } else if (tu > 1) list.push({ level: 'over', kind: 'team', teamId: t.id, text: `הצוות "${t.name}" חרג ב-${u.fmt(u.act(t) - u.bud(t))}.` });
      else if (tu >= THRESHOLDS.risk) list.push({ level: 'risk', kind: 'team', teamId: t.id, text: `הצוות "${t.name}" ניצל ${fmtPct(tu)} ${u.of}.` });
      for (const l of t.lines) {
        if (u.bud(l) > 0 && u.act(l) > u.bud(l)) {
          const who = l.personName ? `${l.roleName} (${l.personName})` : l.roleName;
          list.push({ level: 'watch', kind: 'line', teamId: t.id, lineId: l.id, text: `"${t.name}" · ${who}: ${u.fmt(u.act(l))} בפועל מול ${u.fmt(u.bud(l))} בתקציב.` });
        }
      }
    }
    if (overdue) {
      list.push({ level: 'watch', kind: 'overdue', text: `תאריך היעד (${targetDate.split('-').reverse().join('/')}) עבר והעסקה פתוחה — עדכן תאריך יעד או סגור אותה.${progress > 0.02 ? '' : ' עד אז התחזית היא הביצוע עצמו.'}` });
    }
    if (open && m.eac !== null && m.eac !== undefined && m.budget > 0 && m.eac > m.budget * 1.05) {
      list.push({ level: 'risk', kind: 'eac', text: `התחזית לסיום ${u.fmt(m.eac)} — ${u.fmt(m.eac - m.budget)} מעל התקציב.` });
    }
    if (feeUtil !== null && feeUtil > 1) {
      list.push({ level: 'over', kind: 'fee', text: `הביצוע עבר את שכר הטרחה המוסכם (${fmtPct(feeUtil)}).` });
    }
    if (open && progress > 0 && m.budget > 0 && m.util > progress + 0.15) {
      list.push({ level: 'watch', kind: 'pace', text: `קצב השריפה מקדים את ההתקדמות: ${fmtPct(m.util)} ${u.of} מול ${fmtPct(progress)} התקדמות.` });
    }
    if (unassignedHours > 0) {
      list.push({ level: 'watch', kind: 'unassigned', text: unit === 'hours'
        ? `${H(unassignedHours)} דווחו בלי שיוך לשורת תקציב — אין להן תעריף ולכן אינן נספרות בעלות.`
        : 'יש דיווחים בלי שיוך לשורת תקציב — אין להם תעריף ולכן אינם נספרים בעלות.' });
    }
    if (!teamRows.length) list.push({ level: 'info', kind: 'empty', text: 'לא הוגדרו צוותים לעסקה — הוסף צוות כדי לבנות תקציב.' });
    out[unit] = list;
  }
  return out;
}

/* ============================================================
   תחקיר עסקה — תכנון מול ביצוע, ומה זה אומר לתמחור הבא
   ============================================================ */

/** המקדם שהיה נדרש כדי שהתקציב יכסה בדיוק את הביצוע: בפועל ÷ מוערך − 1 */
export function requiredFactor(estHours, actualHours) {
  const est = num(estHours);
  if (est <= 0) return null;
  return round2(num(actualHours) / est - 1);
}

/**
 * תחקיר מלא של עסקה. הכל נגזר מהסנאפשוט — פונקציה טהורה, בלי DOM/DB.
 * המתודולוגיה:
 *  - שלוש נקודות ייחוס לכל רמה: **הערכה** (estHours) → **תקציב** (est×(1+מקדם), מעוגל) → **בפועל**.
 *  - פירוק החריגה בכסף לשני גורמים: *כמות* (עוד שעות) ו*תמהיל* (שעות יקרות יותר).
 *  - "המקדם שהיה נדרש" = בפועל ÷ מוערך − 1, ברמת העסקה, הצוות והשורה.
 */
export function dealReview(snapshot) {
  const d = snapshot.deal;
  const estHours = snapshot.estHours;
  const budgetHours = snapshot.budgetHours;
  const actualHours = snapshot.actualHours;

  // עלות ההערכה המקורית (לפני מקדם החריגה) — "כמה היה צריך להיות אילו נצמדנו להערכה"
  let estCost = 0;
  for (const t of snapshot.teams) for (const l of t.lines) estCost += num(l.estHours) * l.rate;
  estCost = round2(estCost);

  // פירוק החריגה בכסף מול התקציב: כמות מול תמהיל
  const plannedAvgRate = budgetHours > 0 ? snapshot.budgetCost / budgetHours : 0;
  const volumeEffect = round2((actualHours - budgetHours) * plannedAvgRate);
  const mixEffect = round2((snapshot.actualCost - snapshot.budgetCost) - volumeEffect);

  // שורות: כל שורת תקציב עם הסטייה שלה
  const lines = [];
  for (const t of snapshot.teams) {
    for (const l of t.lines) {
      if (!num(l.estHours) && !l.actualHours) continue;
      lines.push({
        teamId: t.id, teamName: t.name, teamColor: t.color, lineId: l.id,
        roleId: l.roleId, roleName: l.roleName, person: l.personName || '', junior: l.junior, rate: l.rate,
        estHours: round2(num(l.estHours)), budgetHours: l.budgetHours, actualHours: l.actualHours,
        budgetCost: l.budgetCost, actualCost: l.actualCost,
        deltaHours: round2(l.actualHours - l.budgetHours),
        deltaCost: round2(l.actualCost - l.budgetCost),
        vsEstimate: requiredFactor(l.estHours, l.actualHours),
        util: l.util,
        // שיעור השעות של השורה מכלל שעות הצוות — לתכנון ולביצוע
        shareOfTeamBudget: t.budgetHours > 0 ? l.budgetHours / t.budgetHours : 0,
        shareOfTeam: t.actualHours > 0 ? l.actualHours / t.actualHours : 0,
      });
    }
  }
  const hotspots = [...lines].sort((a, b) => Math.abs(b.deltaCost) - Math.abs(a.deltaCost));

  // צוותים
  const teams = snapshot.teams.map((t) => ({
    id: t.id, name: t.name, color: t.color, factor: t.factor,
    estHours: t.estHours, budgetHours: t.budgetHours, actualHours: t.actualHours,
    budgetCost: t.budgetCost, actualCost: t.actualCost,
    deltaHours: round2(t.actualHours - t.budgetHours),
    deltaCost: round2(t.actualCost - t.budgetCost),
    requiredFactor: requiredFactor(t.estHours, t.actualHours),
    share: snapshot.actualCost > 0 ? t.actualCost / snapshot.actualCost : 0,
    util: t.util,
  })).sort((a, b) => b.deltaCost - a.deltaCost);

  // תמהיל לפי דרגה: אחוז השעות המתוכנן מול בפועל
  const byRole = snapshot.byRole.map((r) => ({
    ...r,
    plannedShare: budgetHours > 0 ? r.budgetHours / budgetHours : 0,
    actualShare: actualHours > 0 ? r.actualHours / actualHours : 0,
    deltaHours: round2(r.actualHours - r.budgetHours),
    deltaCost: round2(r.actualCost - r.budgetCost),
  }));

  // לפי אדם (חוצה צוותים) — רק כשיש שמות על השורות
  const teamHours = new Map(snapshot.teams.map((t) => [t.id, { actual: t.actualHours, budget: t.budgetHours, name: t.name }]));
  const peopleMap = new Map();
  for (const l of lines) {
    const name = String(l.person || '').trim();
    if (!name) continue;
    const cur = peopleMap.get(name)
      || { name, budgetHours: 0, actualHours: 0, budgetCost: 0, actualCost: 0, teams: new Set(), perTeam: new Map() };
    cur.budgetHours += l.budgetHours; cur.actualHours += l.actualHours;
    cur.budgetCost += l.budgetCost; cur.actualCost += l.actualCost;
    cur.teams.add(l.teamName);
    // צבירה לפי צוות — "שיעור מהצוות" מוגדר מול הצוות שאליו האדם משויך
    const inTeam = cur.perTeam.get(l.teamId) || { teamId: l.teamId, team: l.teamName, actualHours: 0, budgetHours: 0 };
    inTeam.actualHours += l.actualHours; inTeam.budgetHours += l.budgetHours;
    cur.perTeam.set(l.teamId, inTeam);
    peopleMap.set(name, cur);
  }
  const people = [...peopleMap.values()].map((p) => {
    const teamShares = [...p.perTeam.values()].map((x) => {
      const tot = teamHours.get(x.teamId) || { actual: 0, budget: 0 };
      return {
        team: x.team,
        actualHours: round2(x.actualHours), budgetHours: round2(x.budgetHours),
        share: tot.actual > 0 ? x.actualHours / tot.actual : 0,
        shareBudget: tot.budget > 0 ? x.budgetHours / tot.budget : 0,
      };
    }).sort((a, b) => b.share - a.share);
    return {
      name: p.name, teams: [...p.teams], teamShares,
      budgetHours: round2(p.budgetHours), actualHours: round2(p.actualHours),
      budgetCost: round2(p.budgetCost), actualCost: round2(p.actualCost),
      deltaHours: round2(p.actualHours - p.budgetHours),
      deltaCost: round2(p.actualCost - p.budgetCost),
      util: p.budgetHours > 0 ? p.actualHours / p.budgetHours : (p.actualHours > 0 ? Infinity : 0),
    };
  }).sort((a, b) => b.actualHours - a.actualHours);

  /*
   * עסקה שעדיין פתוחה: השעות שבוצעו עד היום אינן הסוף, ולכן המסקנות לתמחור נגזרות
   * מהתחזית לסיום (EAC) כשיש כזו. בלי תחזית — אין מסקנה, ולא מוצג "מקדם מוצע 0%".
   */
  const inProgress = isOpenDeal(d) && num(d.progressPct) < 100;
  const basisHours = inProgress ? snapshot.eacHours : actualHours;
  const needed = basisHours === null || basisHours === undefined ? null : requiredFactor(estHours, basisHours);
  // המלצה למקדם הבא — עיגול כלפי מעלה ל-5%, לא פחות מאפס
  const suggestedFactor = needed === null ? null : Math.max(0, Math.ceil(needed * 20) / 20);

  return {
    deal: d,
    estHours, budgetHours, actualHours,
    estCost, budgetCost: snapshot.budgetCost, actualCost: snapshot.actualCost,
    deltaHours: round2(actualHours - budgetHours),
    deltaCost: round2(snapshot.actualCost - snapshot.budgetCost),
    deltaVsEstimateHours: round2(actualHours - estHours),
    deltaVsEstimateCost: round2(snapshot.actualCost - estCost),
    util: snapshot.util,
    volumeEffect, mixEffect,
    usedFactor: d.overrunFactor, requiredFactor: needed, suggestedFactor,
    inProgress, basisHours, progressPct: num(d.progressPct), eacBasis: snapshot.eacBasis,
    blendedPlanned: snapshot.blendedRate, blendedActual: snapshot.blendedActual,
    effectiveRate: snapshot.effectiveRate,
    hasFee: snapshot.hasFee, agreedFee: snapshot.agreedFee,
    capActual: snapshot.capActual, realizedRate: snapshot.realizedRate,
    // כמה שכ"ט היה נדרש כדי לכסות את מה שבוצע בפועל
    feeGap: snapshot.hasFee
      ? round2((inProgress && snapshot.eac !== null ? snapshot.eac : snapshot.actualCost) - snapshot.agreedFee) : null,
    teams, hotspots, byRole, people,
    hoursBySource: snapshot.hoursBySource,
    lastReportAt: snapshot.lastReportAt,
  };
}

/**
 * חישוב מצרפי לקבוצת צוותים מסומנים בתוך עסקה.
 * אותה מתודולוגיה כמו סיכום העסקה, רק על תת-קבוצה.
 */
export function aggregateTeams(snapshot, teamIds) {
  const ids = new Set(teamIds || []);
  const teams = snapshot.teams.filter((t) => ids.has(t.id));
  const t = {
    count: teams.length, names: teams.map((x) => x.name),
    budgetCost: 0, budgetHours: 0, estHours: 0, estCost: 0, actualCost: 0, actualHours: 0,
    juniorCost: 0, juniorHours: 0, seniorHours: 0, seniorCost: 0,
  };
  for (const team of teams) {
    t.budgetCost += team.budgetCost; t.budgetHours += team.budgetHours; t.estHours += team.estHours; t.estCost += team.estCost || 0;
    t.actualCost += team.actualCost; t.actualHours += team.actualHours;
    for (const l of team.lines) {
      if (l.junior) { t.juniorCost += l.budgetCost; t.juniorHours += l.budgetHours; }
      else { t.seniorHours += l.budgetHours; t.seniorCost += l.budgetCost; }
    }
  }
  for (const k of ['budgetCost', 'budgetHours', 'estHours', 'estCost', 'actualCost', 'actualHours', 'juniorCost', 'juniorHours', 'seniorHours', 'seniorCost']) {
    t[k] = round2(t[k]);
  }
  t.remainingCost = round2(t.budgetCost - t.actualCost);
  t.remainingHours = round2(t.budgetHours - t.actualHours);
  t.util = t.budgetHours > 0 ? t.actualHours / t.budgetHours : (t.actualHours > 0 ? Infinity : 0);
  t.status = statusOf(t.util);
  t.costUtil = ratioOf(t.actualCost, t.budgetCost);
  t.costStatus = statusOf(t.costUtil);
  t.blendedAll = t.budgetHours > 0 ? round2(t.budgetCost / t.budgetHours) : 0;
  t.blendedRate = t.seniorHours > 0 ? round2(t.seniorCost / t.seniorHours) : t.blendedAll;
  t.effectiveRate = t.actualHours > 0 ? round2(t.actualCost / t.actualHours) : 0;
  t.shareOfDeal = snapshot.budgetCost > 0 ? t.budgetCost / snapshot.budgetCost : 0;
  return t;
}

/**
 * פילוח קבוצת צוותים לפי דרג (מתמחה / עו"ד / שותף…), בסדר הדרגות בתעריפון.
 * שורה שהדרגה שלה כבר לא קיימת בתעריפון נאספת ל"ללא דרג" — כך סכום השורות שווה תמיד לסיכום הקבוצה.
 * שעות שדווחו לצוות בלי שיוך לשורה אינן מתומחרות ואינן בסיכום; הן מוחזרות בנפרד (teamOnlyHours) להערה.
 */
export const NO_ROLE = '__none';
export function aggregateByRole(snapshot, teamIds) {
  const ids = new Set(teamIds || []);
  const teams = snapshot.teams.filter((t) => ids.has(t.id));
  const order = (snapshot.rateCard?.roles || []).map((r) => r.id);
  const rows = new Map();
  const row = (id, name) => {
    if (!rows.has(id)) rows.set(id, { roleId: id, name, estHours: 0, estCost: 0, budgetHours: 0, budgetCost: 0, actualHours: 0, actualCost: 0 });
    return rows.get(id);
  };
  let teamOnlyHours = 0;
  for (const team of teams) {
    teamOnlyHours += team.unassignedTeamHours || 0;
    for (const l of team.lines) {
      const r = l.orphanRole || !l.roleId ? row(NO_ROLE, 'ללא דרג') : row(l.roleId, l.roleName);
      r.estHours += num(l.estHours); r.estCost += num(l.estHours) * l.rate;
      r.budgetHours += l.budgetHours; r.budgetCost += l.budgetCost;
      r.actualHours += l.actualHours; r.actualCost += l.actualCost;
    }
  }
  const rank = (id) => (id === NO_ROLE ? Infinity : (order.indexOf(id) + 1 || order.length + 1));
  const out = [...rows.values()]
    .filter((r) => r.budgetHours > 0 || r.actualHours > 0 || r.budgetCost > 0 || r.actualCost > 0)
    .sort((a, b) => rank(a.roleId) - rank(b.roleId))
    .map((r) => {
      for (const k of ['estHours', 'estCost', 'budgetHours', 'budgetCost', 'actualHours', 'actualCost']) r[k] = round2(r[k]);
      r.remainingHours = round2(r.budgetHours - r.actualHours);
      r.remainingCost = round2(r.budgetCost - r.actualCost);
      r.util = r.budgetHours > 0 ? r.actualHours / r.budgetHours : (r.actualHours > 0 ? Infinity : 0);
      r.status = statusOf(r.util);
      r.costUtil = ratioOf(r.actualCost, r.budgetCost);
      r.costStatus = statusOf(r.costUtil);
      return r;
    });
  return { rows: out, teamOnlyHours: round2(teamOnlyHours) };
}

/**
 * פילוח בדיקת נאותות מול יתר הצוותים.
 * הסיווג הוא שדה על הצוות (`kind`), ולא התאמה לפי שם — "בדיקת נאותות" הוא שם
 * צוות אפשרי בכל עסקה, ושם אינו סיווג.
 */
export function aggregateByKind(snapshot) {
  const dd = snapshot.teams.filter((t) => t.kind === 'dd');
  const rest = snapshot.teams.filter((t) => t.kind !== 'dd');
  return {
    hasDD: dd.length > 0,
    dd: aggregateTeams(snapshot, dd.map((t) => t.id)),
    regular: aggregateTeams(snapshot, rest.map((t) => t.id)),
    ddIds: dd.map((t) => t.id),
    regularIds: rest.map((t) => t.id),
  };
}

/** סיכום תיק העסקאות (לתצוגת הסקירה). הספירה של חריגה/סיכון — לכל יחידה בנפרד */
export function computePortfolio(snapshots) {
  const t = {
    budgetCost: 0, actualCost: 0, actualHours: 0, budgetHours: 0,
    // שכ"ט מוסכם — רק של עסקאות שיש להן כזה, ומולו הביצוע של אותן עסקאות בלבד
    agreedFee: 0, feeCost: 0, feeDeals: 0,
    // ביצוע של עסקאות בלי תקציב: אין מול מה למדוד אותו, ולכן הוא לא נספר בניצול של האחרות
    looseHours: 0, looseCost: 0,
    deals: snapshots.length, over: 0, risk: 0,
    byUnit: { hours: { over: 0, risk: 0 }, money: { over: 0, risk: 0 } },
  };
  for (const s of snapshots) {
    t.budgetCost += s.budgetCost; t.actualCost += s.actualCost;
    t.actualHours += s.actualHours; t.budgetHours += s.budgetHours;
    if (s.hasFee) { t.agreedFee += s.agreedFee; t.feeCost += s.actualCost; t.feeDeals += 1; }
    if (!(s.budgetHours > 0)) t.looseHours += s.actualHours;
    if (!(s.budgetCost > 0)) t.looseCost += s.actualCost;
    for (const [unit, st] of [['hours', s.status], ['money', s.costStatus]]) {
      if (st === 'over') t.byUnit[unit].over += 1;
      else if (st === 'risk') t.byUnit[unit].risk += 1;
    }
  }
  t.over = t.byUnit.hours.over; t.risk = t.byUnit.hours.risk;
  t.util = ratioOf(t.actualHours - t.looseHours, t.budgetHours);
  t.costUtil = ratioOf(t.actualCost - t.looseCost, t.budgetCost);
  t.remainingCost = round2(t.budgetCost - (t.actualCost - t.looseCost));
  t.remainingHours = round2(t.budgetHours - (t.actualHours - t.looseHours));
  return t;
}

/** בונה צוות חדש עם אותה מתודולוגיה: שורה לכל דרגה בתעריפון */
export function buildTeamFromTemplate({ dealId, name, roles, index = 0, estHours = {} }) {
  return normalizeTeam({
    dealId,
    name,
    order: index,
    color: TEAM_COLORS[index % TEAM_COLORS.length],
    lines: (roles || []).map((r) => ({ roleId: r.id, roleName: r.name, estHours: num(estHours[r.id]) })),
  }, index);
}

/**
 * סיכום עדכוני הביצוע לפי תקופה (יום / שבוע / חודש) — לדוח התקופתי ולגרף.
 * מחזיר גם שעות וגם עלות (לפי התעריף של השורה שאליה שויכו).
 */
export function progressByPeriod(snapshot, period = 'week') {
  const rateByLine = new Map();
  for (const t of snapshot.teams) for (const l of t.lines) rateByLine.set(l.id, l.rate);

  const keyOf = (date) => {
    if (period === 'day') return date;
    if (period === 'month') return date.slice(0, 7);
    // שבוע: תאריך יום ראשון שבו מתחיל השבוע (ISO date arithmetic)
    const d = new Date(`${date}T00:00:00`);
    if (Number.isNaN(d.getTime())) return date;
    d.setDate(d.getDate() - d.getDay());
    return localISO(d);
  };

  const map = new Map();
  for (const p of (snapshot.execution || []).filter((r) => !r.superseded)) {
    const k = keyOf(p.date);
    const cur = map.get(k) || { key: k, hours: 0, cost: 0, count: 0 };
    cur.hours += num(p.hours);
    cur.cost += num(p.hours) * num(rateByLine.get(p.lineId) || 0);
    cur.count += 1;
    map.set(k, cur);
  }
  const rows = [...map.values()].sort((a, b) => a.key.localeCompare(b.key));
  let acc = 0, accCost = 0;
  return rows.map((r) => {
    acc += r.hours; accCost += r.cost;
    return { ...r, hours: round2(r.hours), cost: round2(r.cost), cumulativeHours: round2(acc), cumulativeCost: round2(accCost) };
  });
}

/* ============================================================
 * רווחיות — הכנסה מול עלות פנימית
 * ------------------------------------------------------------
 * עלות פנימית לשעה (עלות מלאה, כולל תקורה): לפי הדרגה, אלא אם לאיש הצוות יש עלות אישית בספרייה.
 * הכנסה = **מה שהלקוח משלם**, לפי מודל שכר הטרחה (revenueRule):
 *   שעתי — שווי השעות (שעות × תעריף) · שעתי עם תקרה — שווי השעות, עד התקרה ·
 *   פיקס — מלוא השכ"ט, בלי קשר למספר השעות · ריטיינר — הסכום החודשי × חודשי העסקה (ו"עד היום" — החודשים שחלפו).
 * שעות "ללא שיוך" אינן מתומחרות (אין להן דרגה) — לא נכנסות לא להכנסה ולא לעלות, כמו בשאר המערכת.
 * ============================================================ */

/** הגדרות העלות — נשמרות ב-settings('costs'). byRole לפי שם דרגה מנורמל: עלות של המשרד, לא של תעריפון */
export function normalizeCosts(c) {
  const byRole = {};
  for (const [k, v] of Object.entries(c?.byRole || {})) {
    const n = num(v);
    if (n > 0) byRole[normRoleName(k)] = n;
  }
  const t = c?.defaultTarget === undefined || c?.defaultTarget === null ? 0.4 : num(c.defaultTarget);
  const w = c?.warnPts === undefined || c?.warnPts === null ? 0.07 : num(c.warnPts);
  return { byRole, defaultTarget: Math.max(0, Math.min(0.95, t)), warnPts: Math.max(0, Math.min(0.5, w)) };
}

/** יעד הרווחיות של העסקה — דריסה בעסקה, אחרת ברירת המחדל של המשרד */
export const dealTarget = (deal, costs) => (deal?.targetMargin === null || deal?.targetMargin === undefined ? costs.defaultTarget : deal.targetMargin);

/** מצב מול היעד: ok / risk (עד warnPts מתחת) / over */
export const marginTone = (m, target, warnPts = 0.07) => (m === null || m === undefined ? '' : m >= target ? 'ok' : m >= target - warnPts ? 'risk' : 'over');

/** עלות לשעה של שורה: עלות אישית גוברת על עלות הדרגה */
export function lineCostRate(line, costs, peopleById) {
  const p = line.personId ? peopleById.get(line.personId) : null;
  if (p && p.cost !== null && p.cost !== undefined && p.cost > 0) return { rate: p.cost, source: 'person' };
  const r = costs.byRole[normRoleName(line.roleName)];
  return r ? { rate: r, source: 'role' } : { rate: null, source: 'none' };
}

/** הדרגות מהבכירה לזוטרה (לפי תעריף) — בסיס לתרחישי מינוף, בלי להניח שמות */
export function roleLadder(rateCard) {
  return [...(rateCard?.roles || [])].sort((a, b) => num(b.rate) - num(a.rate) || Number(a.junior) - Number(b.junior));
}

/** שורות הרווחיות: לכל שורת תקציב — שעות בשלושת הבסיסים, תעריף ועלות לשעה */
export function profitLines(snap, { costs, people }) {
  const peopleById = new Map((people || []).map((p) => [p.id, p]));
  const k = snap.eacHours !== null && snap.eacHours !== undefined && snap.actualHours > 0 ? snap.eacHours / snap.actualHours : null;
  return snap.teams.flatMap((t) => t.lines.map((l) => {
    const c = lineCostRate(l, costs, peopleById);
    return {
      lineId: l.id, teamId: t.id, teamName: t.name, color: t.color, kind: t.kind,
      roleId: l.roleId, roleName: l.roleName, junior: l.junior, personId: l.personId, personName: l.personName,
      rate: l.rate, costRate: c.rate, costSource: c.source,
      plan: l.budgetHours, actual: l.actualHours, eac: k === null ? null : round2(l.actualHours * k),
    };
  }));
}

/** חודשי הריטיינר שכבר חלפו (כולל החודש הנוכחי), עד סוף העסקה. עסקה שהסתיימה — כולם */
export function retainerMonthsSoFar(deal, today = todayISO()) {
  const total = Math.max(1, monthsBetween(deal.startDate, deal.targetDate));
  if (!isOpenDeal(deal) || !deal.startDate) return total;
  if (deal.startDate > today) return 0;
  return Math.min(total, Math.max(1, monthsBetween(deal.startDate, today)));
}

/**
 * כלל ההכנסה של העסקה בבסיס נתון:
 *  value — שווי השעות · cap — שווי השעות עד `fee` · flat — `fee` קבוע, בלי קשר לשעות.
 */
export function revenueRule(deal, key = 'plan') {
  const fee = agreedTotal(deal);
  if (deal.feeModel === 'hourly' || !(fee > 0)) return { mode: 'value', fee: 0 };
  if (deal.feeModel === 'capped') return { mode: 'cap', fee };
  if (deal.feeModel === 'retainer' && key === 'actual') return { mode: 'flat', fee: round2(num(deal.agreedFee) * retainerMonthsSoFar(deal)) };
  return { mode: 'flat', fee };
}

/** סיכום בסיס אחד (plan / actual / eac / sim) */
export function profitTotals(lines, key, { mode = 'value', fee = 0, writeOff = 0, target = 0.4 } = {}) {
  let hours = 0, value = 0, cost = 0;
  for (const l of lines) {
    const h = num(l[key]);
    hours += h; value += h * l.rate; cost += h * (l.costRate || 0);
  }
  const gross = mode === 'flat' ? fee : mode === 'cap' ? Math.min(value, fee) : value;
  const revenue = gross * (1 - writeOff);
  const profit = revenue - cost;
  return {
    hours: round2(hours), value: round2(value), cost: round2(cost), revenue: round2(revenue), profit: round2(profit),
    margin: revenue > 0 ? profit / revenue : null,
    // שווי השעות עבר את מה שהלקוח משלם — מכאן כל שעה נוספת היא עלות בלי הכנסה
    capped: mode !== 'value' && value > fee,
    // ההכנסה הנדרשת כדי שהרווחיות תעמוד ביעד (לפני הנחה/מחיקה — מתוקן אליה)
    required: target < 1 ? round2(cost / (1 - target) / (1 - writeOff || 1)) : null,
    avgCost: hours > 0 ? cost / hours : 0,
    avgRate: hours > 0 ? revenue / hours : 0,
  };
}

/**
 * תרחיש: משנה רק את **השעות שנותרו** (מהבסיס — תחזית לסיום, ואם אין — התקציב); הביצוע עד היום קבוע.
 * sc = { remainingFactor, shifts: [{ from, to, pct }], fee, writeOff }. הזזה בין דרגות (מזהה דרגה):
 * השעות שהועברו מתחלקות בין שורות דרגת היעד לפי משקל השעות שנותרו להן (ואם אין — שווה בשווה).
 */
export function applyScenario(lines, sc = {}, baseKey = 'eac') {
  const f = sc.remainingFactor === undefined || sc.remainingFactor === null ? 1 : Math.max(0, num(sc.remainingFactor));
  const out = lines.map((l) => {
    const base = num(l[baseKey] ?? l.plan);
    const rem = Math.max(0, base - l.actual) * f;
    return { ...l, rem };
  });
  for (const s of sc.shifts || []) {
    const pct = Math.max(0, Math.min(1, num(s.pct)));
    if (!pct || !s.from || !s.to || s.from === s.to) continue;
    const to = out.filter((l) => l.roleId === s.to);
    if (!to.length) continue;
    let moved = 0;
    for (const l of out) if (l.roleId === s.from) { const m = l.rem * pct; l.rem -= m; moved += m; }
    const w = to.reduce((a, l) => a + l.rem, 0);
    for (const l of to) l.rem += moved * (w > 0 ? l.rem / w : 1 / to.length);
  }
  return out.map(({ rem, ...l }) => ({ ...l, sim: round2(l.actual + rem) }));
}

/** פילוח לפי צוות / דרגה / אדם. ההכנסה מתחלקת לפי שווי השעות של הקבוצה מתוך השווי הכולל */
export function profitBreakdown(lines, key, by, total) {
  const keyOf = { team: (l) => l.teamId, role: (l) => normRoleName(l.roleName), person: (l) => l.personId || `${l.teamId}|${l.lineId}` }[by];
  const map = new Map();
  for (const l of lines) {
    const id = keyOf(l);
    const g = map.get(id) || {
      id, name: by === 'team' ? l.teamName : by === 'role' ? l.roleName : (l.personName || `${l.roleName} · ${l.teamName}`),
      color: l.color, sub: by === 'person' ? l.roleName : '', hours: 0, value: 0, cost: 0, missing: false, costRates: new Set(),
    };
    const h = num(l[key]);
    g.hours += h; g.value += h * l.rate; g.cost += h * (l.costRate || 0);
    if (l.costRate === null && h > 0) g.missing = true;
    if (l.costRate) g.costRates.add(l.costRate);
    map.set(id, g);
  }
  const share = total.value > 0 ? total.revenue / total.value : 0;
  return [...map.values()].filter((g) => g.hours > 0).map((g) => {
    const revenue = g.value * share;
    const profit = revenue - g.cost;
    return {
      ...g, costRates: [...g.costRates],
      hours: round2(g.hours), value: round2(g.value), cost: round2(g.cost), revenue: round2(revenue), profit: round2(profit),
      margin: revenue > 0 ? profit / revenue : null,
      profitShare: total.profit ? profit / total.profit : null,
    };
  }).sort((a, b) => b.revenue - a.revenue);
}

/** הכל לטאב הרווחיות */
export function computeProfit(snap, { costs: rawCosts, people, target: targetOverride = null, scenarios = [] } = {}) {
  const costs = normalizeCosts(rawCosts);
  const deal = snap.deal;
  const target = targetOverride ?? dealTarget(deal, costs);
  const { mode, fee } = revenueRule(deal, 'eac');
  const hasFee = mode !== 'value';
  const lines = profitLines(snap, { costs, people });
  const totalsOf = (key) => profitTotals(lines, key, { ...revenueRule(deal, key), target });

  const relevant = lines.filter((l) => l.plan > 0 || l.actual > 0);
  const missing = relevant.filter((l) => l.costRate === null);
  const configured = relevant.length > 0 && missing.length < relevant.length;

  const bases = {
    plan: totalsOf('plan'),
    actual: totalsOf('actual'),
    eac: lines.some((l) => l.eac !== null) ? totalsOf('eac') : null,
  };
  const mainKey = bases.eac ? 'eac' : 'plan';
  const main = bases[mainKey];

  // תרחישים מוכנים — לפי סולם הדרגות של התעריפון (בכירה → אמצעית → זוטרה)
  const ladder = roleLadder(snap.rateCard).filter((r) => lines.some((l) => l.roleId === r.id));
  const top = ladder[0], mid = ladder.length > 2 ? ladder[1] : ladder[ladder.length - 1], low = ladder[ladder.length - 1];
  const presets = [{ id: 'base', name: mainKey === 'eac' ? 'תחזית לסיום' : 'התקציב', desc: 'המגמה הנוכחית', sc: {} },
    { id: 'over10', name: 'חריגה נוספת 10%', desc: 'השעות שנותרו × 1.1', sc: { remainingFactor: 1.1 } }];
  if (top && mid && top.id !== mid.id) presets.push({ id: 'lev1', name: `מינוף — 40% משעות ${top.name} ל${mid.name}`, desc: 'בשעות שנותרו', sc: { shifts: [{ from: top.id, to: mid.id, pct: 0.4 }] } });
  if (ladder.length > 2 && mid.id !== low.id) presets.push({ id: 'lev2', name: `מינוף — 30% משעות ${mid.name} ל${low.name}`, desc: 'בשעות שנותרו', sc: { shifts: [{ from: mid.id, to: low.id, pct: 0.3 }] } });
  const months = deal.feeModel === 'retainer' ? Math.max(1, monthsBetween(deal.startDate, deal.targetDate)) : 0;
  if (hasFee && main.required && main.required > fee) {
    presets.push(mode === 'cap'
      ? { id: 'fee', name: `הגדלת התקרה ל-${fmtMoney(main.required)}`, desc: main.required > main.value ? 'לבדה — ההכנסה נעצרת בשווי השעות' : 'התקרה הנדרשת ליעד', sc: { fee: main.required } }
      : { id: 'fee', name: `שכ"ט של ${fmtMoney(main.required)}`, desc: months ? `${fmtMoney(main.required / months)} לחודש — הנדרש ליעד` : 'השכ"ט הנדרש ליעד', sc: { fee: main.required } });
  }

  const runScenario = (sc) => {
    const simLines = applyScenario(lines, sc, mainKey);
    // סכום לבדיקה: בעסקה עם תקרה הוא תקרה אחרת; בכל מודל אחר — שכ"ט קבוע
    const rule = num(sc.fee) > 0 ? { mode: mode === 'cap' ? 'cap' : 'flat', fee: num(sc.fee) } : { mode, fee };
    return { lines: simLines, totals: profitTotals(simLines, 'sim', { ...rule, writeOff: num(sc.writeOff), target }) };
  };
  const scenarioRows = [...presets.map((p) => ({ ...p, preset: true })), ...(scenarios || []).map((s) => ({ id: s.id, name: s.name, desc: describeScenario(s, snap.rateCard), sc: s, preset: false }))]
    .map((s) => ({ ...s, ...runScenario(s.sc), fee: s.sc.fee ? num(s.sc.fee) : fee }));

  // מנופים — מהבסיס הראשי (תחזית לסיום, ואם אין — תקציב)
  const lev = scenarioRows.find((s) => s.id === 'lev1');
  const levers = {
    fee: { required: main.required, delta: main.required === null ? null : round2(main.required - main.revenue) },
    rate: main.hours > 0 && main.required ? { current: main.revenue / main.hours, required: main.required / main.hours } : null,
    hoursCap: hasFee && main.avgCost > 0 ? (() => {
      const maxHours = (fee * (1 - target)) / main.avgCost;
      return { maxHours: round2(maxHours), remainingAllowed: round2(maxHours - bases.actual.hours), remainingPlanned: round2(main.hours - bases.actual.hours) };
    })() : null,
    leverage: lev ? { name: lev.name, margin: lev.totals.margin, delta: lev.totals.margin === null || main.margin === null ? null : lev.totals.margin - main.margin } : null,
    breakEven: hasFee && main.avgCost > 0 ? { hours: round2(fee / main.avgCost), cushion: round2(fee / main.avgCost - main.hours) } : null,
  };

  return {
    deal, costs, target, warnPts: costs.warnPts, feeModel: deal.feeModel,
    // mode: value / cap / flat (revenueRule) · fee: מה שהלקוח משלם על כל העסקה · months: חודשי הריטיינר
    mode, fee, hasFee, months, monthsSoFar: months ? retainerMonthsSoFar(deal) : 0,
    feeMissing: deal.feeModel !== 'hourly' && !hasFee,
    configured, missing, lines, bases, mainKey, main, ladder, scenarios: scenarioRows, levers, runScenario,
    breakdown: (k, by) => profitBreakdown(lines, k, by, bases[k] || main),
    unassignedHours: snap.unassignedHours || 0,
  };
}

/** תיאור קצר של תרחיש שמור */
export function describeScenario(s, rateCard) {
  const name = (id) => (rateCard?.roles || []).find((r) => r.id === id)?.name || '—';
  const parts = [];
  if (s.remainingFactor !== undefined && s.remainingFactor !== null && num(s.remainingFactor) !== 1) {
    const d = num(s.remainingFactor) - 1;
    parts.push(`שעות שנותרו ${d > 0 ? '+' : '−'}${Math.round(Math.abs(d) * 100)}%`);
  }
  for (const sh of s.shifts || []) if (num(sh.pct) > 0) parts.push(`${Math.round(num(sh.pct) * 100)}% ${name(sh.from)} → ${name(sh.to)}`);
  if (s.fee) parts.push(`שכ"ט ${fmtMoney(s.fee)}`);
  if (num(s.writeOff) > 0) parts.push(`מחיקה ${Math.round(num(s.writeOff) * 100)}%`);
  return parts.join(' · ') || 'ללא שינוי';
}

/** תרחיש שמור על העסקה */
export function normalizeScenario(s) {
  return {
    id: s?.id || uid('sc'),
    name: String(s?.name ?? 'תרחיש'),
    remainingFactor: s?.remainingFactor === undefined || s?.remainingFactor === null ? 1 : num(s.remainingFactor),
    shifts: Array.isArray(s?.shifts) ? s.shifts.filter((x) => x && x.from && x.to).map((x) => ({ from: String(x.from), to: String(x.to), pct: num(x.pct) })) : [],
    fee: s?.fee ? num(s.fee) : null,
    writeOff: num(s?.writeOff),
  };
}
