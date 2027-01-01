// app.js — bootstrap, state יחיד, ניתוב תצוגות ו-event delegation.
// כל המוטציות עוברות דרך store.js; render() הוא מקור האמת לתצוגה.

import * as store from './store.js';
import * as db from './db.js';
import {
  dealReview, aggregateByKind, uid, num, round2, fmtPct, fmtHours, roundUpHours, sourceLabel,
  DEFAULT_TEAM_NAMES, DEAL_STATUSES, FEE_MODELS, feeLabelOf, feeNoteOf,
  FEATURES, computeProfit, normalizeCosts, normalizeScenario, describeScenario, normRoleName, fmtMoney,
  normalizeSplits, splitsTotal, isFullSplit, isOpenDeal, todayISO, monthEndISO, cleanTag, teamTag, defaultTeamTag,
  personKey, fuzzyPersonMatch, personCandidates, readFactorPct,
} from './model.js';
import * as ui from './ui.js';
import * as fileStore from './file-store.js';
import * as workFolder from './work-folder.js';
import { readTabularFile } from './xlsx.js';
import { downloadWorkbook, buildWorkbook } from './xlsx-write.js';
import { pdfToSheets, isPdf } from './pdf-table.js';
import {
  detectHeaderRow, guessMapping, parseBudgetSheet, collectPeople,
  rowsToProgress, sheetBody, pickBestSheet, parseEmailList, pickContactSheet, rowsToContacts,
  splitByMatter, matchGroupToDeal, parseMatterLabel, fillMergedCells, hourSheets, combineSheets, identityAmong, matchBudgetTeams,
} from './importer.js';

/* ============================================================
   State
   ============================================================ */

const LS = {
  deal: 'lb_dealId', tab: 'lb_tab', view: 'lb_view', scope: 'lb_ovScope', teamSort: 'lb_teamSort', teamFilter: 'lb_teamFilter',
  dealSort: 'lb_dealSort', expanded: 'lb_open_', unit: 'lb_unit', theme: 'lb_theme', rail: 'lb_side', kinds: 'lb_kinds',
};

/** מיון שנשמר כ"מפתח:כיוון" (למשל "util:desc") — או null לסדר הידני */
const readSort = (raw) => {
  const [key, dir] = String(raw || '').split(':');
  return key && (dir === 'asc' || dir === 'desc') ? { key, dir } : null;
};
/** לחיצה על כותרת: עמודה חדשה → כיוון ברירת המחדל שלה; אותה עמודה → היפוך; היפוך שני → חזרה לסדר הקודם */
function nextSort(current, key, defaults) {
  const first = defaults[key] || 'desc';
  if (!current || current.key !== key) return { key, dir: first };
  if (current.dir === first) return { key, dir: first === 'asc' ? 'desc' : 'asc' };
  return null;
}

/** טאבים שבוטלו באיחוד המסכים → הטאב שקלט את התוכן שלהם */
const LEGACY_TAB = { actuals: 'reports', progress: 'reports', control: 'analysis', review: 'analysis' };
const TABS = ['budget', 'reports', 'analysis', 'profit', 'settings'].filter((t) => t !== 'profit' || FEATURES.profit);
const normTab = (t) => { const v = LEGACY_TAB[t] || t; return TABS.includes(v) ? v : 'budget'; };

function readKindsOpen() {
  try { return new Set((JSON.parse(localStorage.getItem('lb_kinds')) || []).filter((k) => k === 'dd' || k === 'regular')); } catch { return new Set(); }
}

const state = {
  view: 'overview',        // 'overview' | 'deal' | 'rates' | 'people'
  dealId: null,
  tab: 'budget',           // 'budget' | 'reports' | 'analysis' | 'profit' | 'settings'
  // יחידת התצוגה: כל מספר על המסך בשעות או ב-₪ — לא שניהם יחד
  unit: localStorage.getItem('lb_unit') === 'money' ? 'money' : 'hours',
  theme: ['midnight', 'charcoal'].includes(document.documentElement.dataset.theme) ? document.documentElement.dataset.theme : 'sapphire',
  snapshots: new Map(),
  selectedTeams: new Set(),   // צוותים מסומנים לחישוב מצרפי (בעסקה הפעילה)
  expandedTeams: new Set(),   // צוותים שהגיליון שלהם פתוח
  kindsOpen: readKindsOpen(), // פילוח לפי דרג פתוח: 'dd' / 'regular'
  expandedFor: null,          // העסקה שעבורה נקבע הפתיחה האוטומטית
  progressPeriod: 'week',     // תקופת הסיכום במסך המעקב: day | week | month
  // מסך הסקירה: 'open' = פעילות + בהמתנה (ברירת מחדל) · 'all' = כולל שנסגרו ובארכיון
  overviewScope: localStorage.getItem('lb_ovScope') === 'all' ? 'all' : 'open',
  // מיון הצוותים: 'priority' · 'manual' · 'מפתח:כיוון' (לחיצה על כותרת עמודה)
  teamSort: (() => { const v = localStorage.getItem('lb_teamSort') || ''; return v === 'manual' || readSort(v) ? v : 'priority'; })(),
  teamFilter: ['over', 'risk'].includes(localStorage.getItem('lb_teamFilter')) ? localStorage.getItem('lb_teamFilter') : 'all',
  dealSort: readSort(localStorage.getItem('lb_dealSort')),   // null = הסדר הידני
  dealQuery: '',                                             // חיפוש ברשימת התיק — לא נשמר
  sideRail: localStorage.getItem('lb_side') === 'rail',     // סרגל מכווץ לאייקונים
  // טאב הרווחיות: בסיס החישוב, הפילוח, ומצב הסימולטור (לעסקה הפעילה בלבד — לא נשמר)
  profitBasis: ['plan', 'actual', 'eac'].includes(localStorage.getItem('lb_pfBasis')) ? localStorage.getItem('lb_pfBasis') : 'eac',
  profitBy: ['team', 'role', 'person'].includes(localStorage.getItem('lb_pfBy')) ? localStorage.getItem('lb_pfBy') : 'team',
  profitSim: { dealId: null },
};

/** חישוב הרווחיות לעסקה — רק כשהטאב פתוח (העלויות לא נכנסות לשום מסך אחר) */
function profitOf(snap) {
  return computeProfit(snap, {
    costs: store.getSetting('costs', {}), people: store.cache.people, scenarios: snap.deal.profitScenarios || [],
  });
}
function simState(dealId) {
  if (state.profitSim.dealId !== dealId) state.profitSim = { dealId, remaining: 0, shift1: 0, shift2: 0, writeOff: 0, fee: '' };
  return state.profitSim;
}

let els = {};
let importCtx = null;
// הייבוא פועל על העסקה הפתוחה — או, בדוח מצרפי, על העסקה של החלק הנוכחי (importCtx.dealId)
const impDealId = () => importCtx?.dealId || state.dealId;
const impSnap = () => state.snapshots.get(impDealId()) || null;
/** נעשתה בחירה במסך הייבוא — סגירה שלו תשאל קודם */
const markImportTouched = () => { (importCtx.parent || importCtx).touched = true; };
const impRows = () => importCtx.bodyRows || sheetBody(importCtx.sheets[importCtx.sheetIndex].rows, importCtx.headerRow, importCtx.mapping);

/* ============================================================
   Bootstrap
   ============================================================ */

async function init() {
  els = {
    app: document.getElementById('app'),
    side: document.getElementById('side'),
    dlist: document.getElementById('dlist'),
    mbarTitle: document.getElementById('mbar-title'),
    main: document.getElementById('main'),
    modal: document.getElementById('modal'),
    modalTitle: document.getElementById('modal-title'),
    modalBody: document.getElementById('modal-body'),
    modalFoot: document.getElementById('modal-foot'),
    fileInput: document.getElementById('hidden-file'),
  };

  try {
    await store.loadAll();
  } catch (err) {
    els.main.replaceChildren(ui.el('div', { class: 'empty' }, [
      ui.el('h2', { text: 'שגיאה בפתיחת מסד הנתונים' }),
      ui.el('p', { text: String(err.message || err) }),
    ]));
    return;
  }

  // שחזור המסך האחרון שהיה פתוח — העסקה האחרונה רק אם היא המסך האחרון
  const lastDeal = localStorage.getItem(LS.deal);
  const lastView = localStorage.getItem(LS.view);
  if (['overview', 'rates', 'people'].includes(lastView)) state.view = lastView;
  else if (lastDeal && store.getDeal(lastDeal)) {
    state.dealId = lastDeal;
    state.view = 'deal';
    // טאבים שבוטלו (חשבונות, בקרה, תחקיר) ממופים לטאב שקלט את התוכן שלהם
    state.tab = normTab(localStorage.getItem(LS.tab));
  }

  store.setMutationListener(() => { markDirty(); });
  ui.initTips();
  bindEvents();
  registerSW();
  render();
  store.watchOtherWindows(redrawWhenIdle);

  // תיקיית העבודה: אם הקובץ שבה חדש ממה שבדפדפן — הוא נטען עכשיו (ואז render נוסף)
  workFolder.init({
    onLoaded: onWorkFolderLoaded, onStatus: paintWorkFolder,
    canLoad: canLoadFromFolder, resolveConflict: resolveWorkFolderConflict,
  }).then(paintWorkFolder);

  if (store.cache.healedDeals) {
    ui.toast(`${store.cache.healedDeals} עסקאות חוברו מחדש לדרגות התעריפון`);
  }

  window.lexBudget = { store, state, render, seedDemo };
}

/* ============================================================
   Render
   ============================================================ */

function rebuildSnapshots() {
  state.snapshots = new Map(store.cache.deals.map((deal) => [deal.id, store.snapshotOf(deal.id)]));
}

function currentSnapshot() {
  return state.dealId ? state.snapshots.get(state.dealId) : null;
}

function render() {
  rebuildSnapshots();
  closeMenus();
  ui.hideTip();
  // תצוגה מפוצלת: בתוך עסקה רשימת התיק נשארת ליד העסקה (מוצגת רק במסך רחב — ראה styles.css)
  els.app.classList.toggle('app--split', state.view === 'deal');
  els.app.classList.toggle('app--rail', state.sideRail);
  renderSide();
  renderList();
  els.main.replaceChildren();

  if (state.view === 'rates') {
    ui.renderRatesView(els.main, { rateCards: store.cache.rateCards, deals: store.cache.deals, costs: normalizeCosts(store.getSetting('costs', {})) });
    return setMobileTitle('תעריפונים');
  }

  if (state.view === 'people') {
    ui.renderPeopleView(els.main, {
      people: store.peopleList({ includeInactive: true }),
      usageOf: store.personUsage,
      dupes: store.suggestPeopleMerges(),
    });
    return setMobileTitle('אנשי צוות');
  }

  if (state.view === 'deal') {
    const snap = currentSnapshot();
    if (!snap) { state.view = 'overview'; state.dealId = null; return render(); }
    setMobileTitle(snap.deal.name);
    const page = ui.el('div', { class: 'page' });
    els.main.append(page);
    ui.renderDealHeader(page, { snap, tab: state.tab, unit: state.unit });
    if (state.tab === 'budget') {
      // מצב הפתיחה נזכר לכל עסקה; בכניסה ראשונה הרשימה סגורה (צוות יחיד — פתוח)
      if (state.expandedFor !== snap.deal.id) {
        state.expandedFor = snap.deal.id;
        const saved = readExpanded(snap.deal.id);
        const live = new Set(snap.teams.map((t) => t.id));
        state.expandedTeams = new Set(saved ? saved.filter((id) => live.has(id)) : (snap.teams.length === 1 ? [snap.teams[0].id] : []));
      }
      ui.renderBudgetTab(page, {
        snap, rateCard: store.rateCardFor(snap.deal), unit: state.unit,
        selected: state.selectedTeams, expanded: state.expandedTeams, kindsOpen: state.kindsOpen, sort: state.teamSort, filter: state.teamFilter,
      });
    } else if (state.tab === 'reports') {
      ui.renderReportsTab(page, {
        snap, unit: state.unit, period: state.progressPeriod,
        sources: store.dataSourcesOf(snap.deal.id, { costOf: costOfRecord(snap) }),
        allocation: store.allocationBreakdown(snap.deal.id, snap),
      });
    } else if (state.tab === 'analysis') {
      ui.renderAnalysisTab(page, { snap, unit: state.unit });
    } else if (state.tab === 'profit') {
      ui.renderProfitTab(page, { snap, P: profitOf(snap), basis: state.profitBasis, by: state.profitBy, sim: simState(snap.deal.id) });
    } else {
      ui.renderDealSettings(page, { snap, rateCards: store.cache.rateCards });
      const form = document.getElementById('deal-form');
      savedForm.set(form, formValues(form));
      refreshFolderState();
    }
    return;
  }

  setMobileTitle('תיק העסקאות');
  ui.renderOverview(els.main, { snapshots: state.snapshots, scope: state.overviewScope, unit: state.unit, sort: state.dealSort });
}

/** סרגל הצד — נבנה מחדש בכל רינדור (הוא קטן), כולל ניצול כל עסקה ביחידה שנבחרה */
function renderSide() {
  ui.renderSidebar(els.side, {
    deals: store.cache.deals, snapshots: state.snapshots, view: state.view,
    activeId: state.view === 'deal' ? state.dealId : null, unit: state.unit, theme: state.theme, rail: state.sideRail,
  });
  paintWorkFolder();
}

/** רשימת התיק שליד העסקה — רק בתוך עסקה */
function renderList() {
  if (!els.dlist) return;
  els.dlist.hidden = state.view !== 'deal';
  if (state.view !== 'deal') return els.dlist.replaceChildren();
  ui.renderDealList(els.dlist, {
    snapshots: state.snapshots, scope: state.overviewScope, unit: state.unit,
    activeId: state.dealId, sort: state.dealSort, query: state.dealQuery,
  });
}

function setMobileTitle(text) {
  if (els.mbarTitle) els.mbarTitle.textContent = text;
}

/** עלות של רשומת ביצוע לפי השורה שאליה שויכה (לתצוגת ₪ במקורות הדיווח) */
function costOfRecord(snap) {
  const rate = new Map();
  for (const t of snap.teams) for (const l of t.lines) rate.set(l.id, l.rate);
  const byId = new Map((snap.execution || []).map((r) => [r.id, num(r.hours) * num(rate.get(r.lineId) || 0)]));
  return (id) => byId.get(id) || 0;
}

/** רענון קל: מעדכן רק תאים מחושבים (בזמן הקלדה בגיליון התקציב) */
function refreshLive() {
  const snap = store.snapshotOf(state.dealId);
  if (!snap) return;
  state.snapshots.set(snap.deal.id, snap);
  ui.refreshComputed(snap, { unit: state.unit, selected: state.selectedTeams });
}

/** מציג את מצב תיקיית המסמכים במסך ההגדרות */
async function refreshFolderState() {
  const box = document.getElementById('docs-folder-state');
  if (!box) return;
  const deal = store.getDeal(state.dealId);
  const [dealFolder, legacy] = await Promise.all([deal ? fileStore.dealFolderName(deal) : '', fileStore.legacyFolderName()]);
  const wf = workFolder.getStatus();
  ui.renderFolderState(box, { state: wf.state, name: wf.name, dealFolder, legacy });
}

/** מרענן את כותרת העסקה (תגיות + סרגל) בלי לרנדר מחדש את הטופס שבו המשתמש עובד */
function refreshDealHeader() {
  const deal = store.getDeal(state.dealId);
  const head = els.main.querySelector('.dhead');
  if (!deal || !head) return;
  rebuildSnapshots();
  const snap = currentSnapshot();
  if (!snap) return;
  const holder = ui.el('div');
  ui.renderDealHeader(holder, { snap, tab: state.tab, unit: state.unit });
  head.replaceWith(holder.firstElementChild);
  setMobileTitle(snap.deal.name);
  renderSide();
  renderList();
}

/* ============================================================
   תיקיית העבודה — הקובץ שבתיקייה הוא מקור האמת (ראה work-folder.js)
   ============================================================ */

const WF_TIME = (iso) => (iso ? new Date(iso).toLocaleString('he-IL', { dateStyle: 'short', timeStyle: 'short' }) : '');

/** פס ההתראה מעל המסך + שורת המצב בסרגל הצד. נקרא אחרי כל render ובכל שינוי מצב */
function paintWorkFolder() {
  const st = workFolder.getStatus();
  refreshFolderState();   // שורת "קבצי העסקה" במסך ההגדרות מציגה את אותו חיבור
  const line = document.getElementById('wf-state');
  if (line) {
    const tone = st.state === 'ready' ? (st.dirty || st.waiting ? 'warn' : 'ok') : st.state === 'unsup' ? '' : 'warn';
    const text = st.state === 'ready' ? `${st.name}${st.savedAt ? ` · ${WF_TIME(st.savedAt)}` : ''}`
      : st.state === 'prompt' ? 'נדרש אישור גישה לתיקייה'
        : st.state === 'err' ? 'תקלה בתיקיית העבודה'
          : st.state === 'none' ? 'אין תיקיית עבודה' : 'נתונים בדפדפן בלבד';
    line.className = `side__wf${tone ? ` side__wf--${tone}` : ''}`;
    line.replaceChildren(ui.el('span', { class: 'side__wfdot' }), ui.el('span', { class: 'side__text', text }));
    line.title = st.state === 'ready' ? `הנתונים נשמרים בקובץ ${fileStore.DATA_FILE} בתיקייה "${st.name}"` : text;
  }
  const bar = document.getElementById('wf-bar');
  if (!bar) return;
  const msg = st.state === 'prompt'
    ? [`הנתונים נשמרים בתיקייה "${st.name}". אחרי הפעלת הדפדפן נדרש אישור גישה — עד אז שינויים נשמרים בדפדפן בלבד.`, 'אישור גישה לתיקייה', 'wf-grant']
    : st.state === 'none'
      ? ['לא מחוברת תיקיית עבודה — הנתונים שמורים בדפדפן בלבד, ועלולים ללכת לאיבוד בניקוי נתוני גלישה.', 'חיבור תיקיית עבודה', 'wf-connect']
      : st.state === 'err' ? [st.err, 'נסה שוב', 'wf-save']
        : st.waiting ? ['בתיקיית העבודה יש גרסה חדשה יותר של הנתונים.', 'טען עכשיו', 'wf-save'] : null;
  bar.hidden = !msg;
  if (msg) {
    bar.className = `wfbar${st.state === 'err' ? ' wfbar--err' : ''}`;
    bar.replaceChildren(ui.icon('alert'), ui.el('span', { class: 'wfbar__text', text: msg[0] }), btn(msg[1], { action: msg[2], primary: true }));
  }
}

/** שני הצדדים השתנו (או חיבור ראשון לתיקייה שכבר יש בה קובץ) — המשתמש בוחר; הצד שנדחה נשמר ב"גיבויים" */
function resolveWorkFolderConflict({ remote, firstConnect }) {
  if (els.modal.open) return Promise.resolve(null);   // לא קוטעים עבודה במודאל — יישאל בבדיקה הבאה
  return new Promise((resolve) => {
    let done = false;
    const finish = (v) => { if (done) return; done = true; els.modal.removeEventListener('close', onClose); closeModal(); resolve(v); };
    const onClose = () => finish(null);
    const body = ui.el('div', { class: 'modal-form' }, [
      ui.el('p', { class: 'modal-text', text: firstConnect
        ? 'בתיקייה שנבחרה כבר יש קובץ נתונים, וגם בדפדפן הזה יש נתונים. איזה מהם הוא המצב הנכון?'
        : 'קובץ הנתונים בתיקייה השתנה (ממכשיר אחר), וגם בדפדפן הזה יש שינויים שעוד לא נשמרו לתיקייה. איזה מהם לשמור?' }),
      ui.el('div', { class: 'facts' }, [
        ui.el('div', { class: 'fact' }, [ui.el('span', { class: 'fact__label', text: 'בתיקייה' }), ui.el('span', { class: 'fact__value', text: `${remote.deals.length} עסקאות · ${(remote.progress || []).length} דיווחים${remote.meta?.savedAt ? ` · נשמר ${WF_TIME(remote.meta.savedAt)}` : ''}` })]),
        ui.el('div', { class: 'fact' }, [ui.el('span', { class: 'fact__label', text: 'בדפדפן הזה' }), ui.el('span', { class: 'fact__value', text: `${store.cache.deals.length} עסקאות · ${store.cache.progress.length} דיווחים` })]),
      ]),
      ui.el('p', { class: 'field__hint', text: `הצד שלא ייבחר לא נמחק — הוא נשמר כקובץ בתת-התיקייה "${fileStore.BACKUP_DIR}".` }),
    ]);
    const useRemote = btn('טען מהתיקייה', { primary: true, iconName: 'download' });
    useRemote.addEventListener('click', () => finish('remote'));
    const useLocal = btn('שמור את מה שבדפדפן', { iconName: 'upload' });
    useLocal.addEventListener('click', () => finish('local'));
    const later = btn('לא עכשיו');
    later.addEventListener('click', () => finish(null));
    openModal({ title: 'שתי גרסאות של הנתונים', body, actions: [useRemote, useLocal, later] });
    els.modal.addEventListener('close', onClose);
  });
}

/** חלון הגיבוי פתוח? בו מחברים את תיקיית העבודה, ואין בו הזנה שטעינה תמחק */
const inBackupModal = () => els.modal.open && !!document.getElementById('wf-panel');

/** טעינה מהתיקייה מחליפה את כל הנתונים — לא עושים אותה באמצע הקלדה או מודאל פתוח */
function canLoadFromFolder() {
  if (els.modal.open && !inBackupModal()) return false;
  const a = document.activeElement;
  return !(a && /^(INPUT|SELECT|TEXTAREA)$/.test(a.tagName));
}

/* החלפת המסך שלא ביוזמת המשתמש (שינוי מחלון אחר, גרסה חדשה) ממתינה לרגע פנוי:
   לא באמצע הקלדה, חלון פתוח, גרירה, או בין לחיצה לשחרור — אחרת הלחיצה נופלת על מסך אחר. */
let pressEnds = 0;
function whenIdle(fn) {
  const free = Date.now() > pressEnds && !document.querySelector('.dragging') && !els.modal.open && canLoadFromFolder();
  if (free) return fn();
  setTimeout(() => whenIdle(fn), 500);
}

/** חלון אחר של המערכת שמר שינוי. הנתונים כבר רועננו בזיכרון (store.watchOtherWindows) — נשאר לצייר */
let redrawQueued = false;
function redrawWhenIdle() {
  if (redrawQueued) return;
  redrawQueued = true;
  whenIdle(() => {
    redrawQueued = false;
    if (state.dealId && !store.getDeal(state.dealId)) { state.dealId = null; state.view = 'overview'; }
    render();
  });
}

function onWorkFolderLoaded() {
  if (state.dealId && !store.getDeal(state.dealId)) { state.dealId = null; state.view = 'overview'; }
  ui.toast('הנתונים נטענו מתיקיית העבודה');
  render();
  if (inBackupModal()) openBackupModal();   // המספרים שבחלון מתעדכנים
}

function markDirty() {
  const badge = document.getElementById('save-state');
  if (!badge) return;
  badge.textContent = 'נשמר';
  badge.classList.add('saved');
  clearTimeout(markDirty._t);
  markDirty._t = setTimeout(() => badge.classList.remove('saved'), 1400);
}

function goDeal(id, tab) {
  if (id !== state.dealId) { state.selectedTeams.clear(); state.expandedFor = null; }   // הסימון שייך לעסקה שממנה יצאנו
  state.view = 'deal';
  state.dealId = id;
  state.tab = normTab(tab || state.tab);
  localStorage.setItem(LS.deal, id);
  localStorage.setItem(LS.tab, state.tab);
  localStorage.setItem(LS.view, 'deal');
  render();
}

/* ============================================================
   Modal
   ============================================================ */

/*
 * חלון הזנה (form): Enter בשדה טקסט שומר, וסגירה אחרי הקלדה שואלת קודם.
 * enter:false — חלון עם כמה שורות, שבו Enter באמצע ההקלדה לא אמור לשמור.
 * back — חלון שנפתח מעל מסך הייבוא: Esc ו-✕ חוזרים אליו במקום לסגור את הייבוא כולו.
 */
let modalForm = null;   // { dirty, enter, back, asking } — החלון הפתוח

function openModal({ title, body, actions = [], wide = false, form = false, enter = true, back = null }) {
  els.modalTitle.textContent = title;
  els.modalBody.replaceChildren(body);
  els.modalFoot.replaceChildren(...actions);
  els.modal.classList.toggle('modal--wide', !!wide);
  modalForm = { form, dirty: false, enter, back, asking: null };
  if (!els.modal.open) els.modal.showModal();
  const first = els.modalBody.querySelector('input,select,textarea');
  if (first) setTimeout(() => first.focus(), 60);
}

function closeModal() {
  if (els.modal.open) els.modal.close();
  clearModal();
}

function clearModal() {
  // ניקוי התוכן: טופס שנשאר במודאל הסגור ממשיך להיתפס בשאילתות DOM ובדלגציית האירועים
  els.modalBody.replaceChildren();
  els.modalFoot.replaceChildren();
  modalForm = null;
  importCtx = null;
}

/** סגירה לבקשת המשתמש (Esc, ✕, "ביטול"). מה שהוקלד ולא נשמר לא נעלם בלי שאלה, באותו חלון */
function askCloseModal() {
  const m = modalForm;
  if (!m) return closeModal();
  if (m.asking) return m.asking();          // Esc שני — חזרה לעריכה
  if (m.back) return m.back();
  const touched = m.form ? m.dirty : !!(importCtx?.parent || importCtx)?.touched;
  if (!touched) return closeModal();
  const foot = [...els.modalFoot.childNodes];
  const stay = btn('המשך עריכה', { primary: true });
  const leave = btn('סגור בלי לשמור', { danger: true });
  m.asking = () => {
    m.asking = null;
    els.modalFoot.replaceChildren(...foot);
    els.modalBody.querySelector('input,select,textarea')?.focus();
  };
  stay.addEventListener('click', m.asking);
  leave.addEventListener('click', closeModal);
  els.modalFoot.replaceChildren(ui.el('p', { class: 'modal__ask', role: 'alert', text: 'מה שהוזן כאן עוד לא נשמר.' }), stay, leave);
  stay.focus();
}

/** כפתור "ביטול" של חלון הזנה — עובר דרך אותה שאלה כמו Esc */
function cancelBtn(label = 'ביטול') {
  const cancel = btn(label);
  cancel.addEventListener('click', askCloseModal);
  return cancel;
}

function bindModal() {
  const typed = () => { if (modalForm) modalForm.dirty = true; };
  els.modalBody.addEventListener('input', typed);
  els.modalBody.addEventListener('change', typed);
  els.modalBody.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || e.isComposing || !modalForm?.form || !modalForm.enter) return;
    if (!e.target.matches('input:not([type="checkbox"]):not([type="radio"]):not([type="search"])')) return;
    e.preventDefault();
    els.modalFoot.querySelector('.btn--primary:not(:disabled)')?.click();
  });
  // סגירה שהדפדפן יוזם (למשל כפתור "חזרה" בטלפון) — דרך אותה שאלה
  els.modal.addEventListener('cancel', (e) => { e.preventDefault(); askCloseModal(); });
  // האירוע מגיע באיחור: אם בינתיים נפתח חלון חדש, התוכן שלו לא נוגע לסגירה הקודמת
  els.modal.addEventListener('close', () => { if (!els.modal.open) clearModal(); });
}

function btn(label, { primary = false, danger = false, action, iconName } = {}) {
  return ui.el('button', {
    class: `btn ${primary ? 'btn--primary' : danger ? 'btn--danger' : 'btn--ghost'}`,
    type: 'button', dataset: action ? { action } : {},
  }, [iconName ? ui.icon(iconName) : null, label]);
}

function confirmModal(title, message, onConfirm, confirmLabel = 'אישור') {
  const ok = btn(confirmLabel, { danger: true });
  ok.addEventListener('click', async () => { closeModal(); await onConfirm(); });
  const cancel = btn('ביטול');
  cancel.addEventListener('click', closeModal);
  openModal({ title, body: ui.el('p', { class: 'modal-text', text: message }), actions: [ok, cancel] });
}

/* ============================================================
   Events
   ============================================================ */

function bindEvents() {
  document.addEventListener('click', onClick);
  document.addEventListener('input', onInput);
  document.addEventListener('change', onChange);
  document.addEventListener('submit', onSubmit);
  bindModal();
  // לחיצה או גרירה שעוד לא הסתיימו — whenIdle ממתין להן, כדי שרענון לא יחליף כפתור באמצע לחיצה
  document.addEventListener('pointerdown', () => { pressEnds = Infinity; }, true);
  for (const ev of ['pointerup', 'pointercancel', 'dragend']) {
    document.addEventListener(ev, () => { pressEnds = Date.now() + 300; }, true);
  }

  els.fileInput.addEventListener('change', async () => {
    const file = els.fileInput.files?.[0];
    const cb = filePickCallback;
    filePickCallback = null;
    if (file && cb) await cb(file);
  });

  bindReorder();

  // גרירת קבצים לכל המסך כשנמצאים בטאב ביצוע
  const dropTargets = ['dragenter', 'dragover'];
  for (const ev of dropTargets) {
    document.addEventListener(ev, (e) => {
      if (!e.dataTransfer?.types?.includes('Files')) return;
      e.preventDefault();
      document.body.classList.add('dragging-file');
    });
  }
  document.addEventListener('dragleave', (e) => {
    if (e.relatedTarget === null) document.body.classList.remove('dragging-file');
  });
  document.addEventListener('drop', async (e) => {
    if (!e.dataTransfer?.files?.length) return;
    e.preventDefault();
    document.body.classList.remove('dragging-file');
    // כל קובץ שנגרר נכנס לייבוא הדיווח (דוח שעות או חשבון — בוחרים במסך הייבוא).
    // מחוץ לעסקה מתקבל רק דוח מצרפי — startProgressImport מזהה ומנתב
    await startProgressImport(e.dataTransfer.files[0]);
  });

  window.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if (els.modal.open) { e.preventDefault(); return askCloseModal(); }
    if (document.querySelector('.menu:not([hidden])')) return closeMenus(true);
    if (els.app.classList.contains('nav-open')) setNav(false);
  });
  // שורות ואזורים שאינם כפתורים (שורת עסקה בטבלה, אזור הגרירה) — Enter/רווח מפעילים אותם כמו לחיצה
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    const t = e.target;
    if (!t?.dataset?.action || t.matches('button, input, select, textarea, a, summary')) return;
    if (t.getAttribute('tabindex') !== '0') return;
    e.preventDefault();
    t.click();
  });
  document.addEventListener('keydown', onSheetKeydown);
}

/* ============================================================
   תפריטים נפתחים ומגירת הניווט (מובייל)
   ============================================================ */

function closeMenus(refocus = false) {
  for (const m of document.querySelectorAll('.menu:not([hidden])')) {
    m.hidden = true;
    const trigger = m.previousElementSibling;
    trigger?.setAttribute('aria-expanded', 'false');
    if (refocus) trigger?.focus();
  }
}

function toggleMenu(trigger) {
  const list = trigger.nextElementSibling;
  if (!list) return;
  const opening = list.hidden;
  closeMenus();
  if (!opening) return;
  list.hidden = false;
  trigger.setAttribute('aria-expanded', 'true');
  list.querySelector('.menu__item')?.focus();
}

function setNav(open) {
  els.app.classList.toggle('nav-open', !!open);
}

/* ============================================================
   ספריית אנשי הצוות
   ============================================================ */

let pickerCtx = null;   // { teamId, lineId } — השורה שממתינה לבחירה

function openPersonPicker(teamId, lineId) {
  const team = store.getTeam(teamId);
  const line = team?.lines.find((l) => l.id === lineId);
  if (!line) return;
  pickerCtx = { teamId, lineId };
  const body = ui.renderPersonPicker({
    people: store.peopleList(), query: '', currentId: line.personId,
  });
  const clear = btn('ללא שיוך', { iconName: 'close' });
  clear.addEventListener('click', async () => {
    await assignPerson(teamId, lineId, '');
    closeModal(); render();
  });
  const cancel = btn('ביטול');
  cancel.addEventListener('click', closeModal);
  openModal({ title: 'בחירת חבר צוות', body, actions: [clear, cancel] });
}

/** שיוך איש צוות לשורת תקציב. הצוות נקרא ברגע השמירה — החלון יכול להישאר פתוח זמן רב */
async function assignPerson(teamId, lineId, personId) {
  const team = store.getTeam(teamId);
  if (!team?.lines.some((l) => l.id === lineId)) return;
  await store.saveTeam({ id: teamId, lines: team.lines.map((l) => (l.id === lineId ? { ...l, personId, person: '' } : l)) });
}

/** סינון חי בחלון הבחירה — לפי מפתח הזהות, כך ש"כהן" מוצא גם "עו״ד דנה כהן" */
function filterPicker(query) {
  const list = document.getElementById('person-picker-list');
  if (!list) return;
  const q = personKey(query);
  const all = store.peopleList();
  const people = q
    ? all.filter((p) => p.key.includes(q) || (p.aliases || []).some((a) => personKey(a).includes(q)))
    : all;
  const line = store.getTeam(pickerCtx?.teamId)?.lines.find((l) => l.id === pickerCtx?.lineId);
  ui.renderPersonPickerList(list, { people, query: String(query || '').trim(), currentId: line?.personId || '' });
}

function openPersonModal(seed, onSaved) {
  const body = ui.renderPersonForm(seed || {});
  const save = btn('שמור', { primary: true, iconName: 'check' });
  save.addEventListener('click', async () => {
    const data = Object.fromEntries(new FormData(body).entries());
    if (!String(data.name || '').trim()) return ui.toast('שם הוא שדה חובה', 'error');
    const dup = store.findPersonByName(data.name);
    if (dup && dup.id !== data.id) {
      return ui.toast(`"${dup.name}" כבר קיים בספרייה — בחר אותו במקום להקים חדש`, 'error');
    }
    const person = await store.savePerson(data);
    closeModal();
    ui.toast(`"${person.name}" נשמר בספריית אנשי הצוות`);
    if (onSaved) await onSaved(person);
  });
  openModal({ title: seed?.id ? 'עריכת איש צוות' : 'איש צוות חדש', body, actions: [save, cancelBtn()], form: true });
}

function selectedPeopleIds() {
  return [...document.querySelectorAll('[data-pick="person"]:checked')].map((n) => n.dataset.personId);
}

/* ============================================================
   שינוי סדר בגרירה — צוותים (אנכי) ועסקאות (אופקי)
   מנוע אחד לשניהם: ידית גרירה, קו יעד, ומקלדת (Alt+חצים) כחלופה נגישה.
   ============================================================ */

/** סדר חדש למערך מזהים: מזיזים את dragId לפני/אחרי targetId */
function moveId(ids, dragId, targetId, after) {
  const out = ids.filter((id) => id !== dragId);
  const at = out.indexOf(targetId);
  if (at === -1) return ids;
  out.splice(after ? at + 1 : at, 0, dragId);
  return out;
}

function bindReorder() {
  let drag = null;   // { kind: 'team' | 'deal', id, el }

  const clearMarks = () => {
    for (const n of document.querySelectorAll('.drop-before, .drop-after')) {
      n.classList.remove('drop-before', 'drop-after');
    }
  };
  const endDrag = () => {
    drag?.el.classList.remove('dragging');
    drag = null;
    clearMarks();
  };

  // הידית היא מה שהופך את הפריט לגריר — כדי שגרירה בתוך שדות טקסט תמשיך לעבוד
  document.addEventListener('pointerdown', (e) => {
    const grip = e.target.closest('[data-grip]');
    if (!grip) return;
    const item = grip.closest('.trow, tr.bline');
    if (item) item.setAttribute('draggable', 'true');
  });
  document.addEventListener('pointerup', () => {
    for (const n of document.querySelectorAll('.trow[draggable], tr.bline[draggable]')) n.removeAttribute('draggable');
  });

  document.addEventListener('dragstart', (e) => {
    const row = e.target.closest?.('.trow[draggable="true"]');
    const line = e.target.closest?.('tr.bline[draggable="true"]');
    const tab = e.target.closest?.('[data-deal-row][draggable="true"]');
    const item = row || line || tab;
    if (!item) return;
    if (row) drag = { kind: 'team', id: row.dataset.teamId, el: row };
    else if (line) drag = { kind: 'line', id: line.dataset.lineId, el: line, teamId: line.dataset.teamId };
    else drag = { kind: 'deal', id: tab.dataset.id, el: tab };
    item.classList.add('dragging');
    e.dataTransfer.effectAllowed = 'move';
    // חלק מהדפדפנים לא מתחילים גרירה בלי מטען
    try { e.dataTransfer.setData('text/plain', drag.id); } catch { /* noop */ }
  });

  document.addEventListener('dragend', endDrag);

  document.addEventListener('dragover', (e) => {
    if (!drag) return;
    const item = drag.kind === 'team' ? e.target.closest?.('.trow[data-team-id]')
      : drag.kind === 'line' ? e.target.closest?.('tr.bline')
        : e.target.closest?.('[data-deal-row]');
    // שורת דרגה זזה רק בתוך הצוות שלה — מעבר בין צוותים גורר איתו דיווחי ביצוע
    if (!item || item === drag.el) { clearMarks(); return; }
    if (drag.kind === 'line' && item.dataset.teamId !== drag.teamId) { clearMarks(); return; }
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    clearMarks();
    const r = item.getBoundingClientRect();
    // כל הרשימות אנכיות (גם העסקאות בסרגל הצד): חצי עליון = לפני, תחתון = אחרי
    const after = e.clientY > r.top + r.height / 2;
    item.classList.add(after ? 'drop-after' : 'drop-before');
  });

  document.addEventListener('drop', async (e) => {
    if (!drag) return;
    const marked = document.querySelector('.drop-before, .drop-after');
    if (!marked) return;
    e.preventDefault();
    const after = marked.classList.contains('drop-after');
    const kind = drag.kind, id = drag.id;
    endDrag();

    if (kind === 'deal') {
      const ids = store.cache.deals.map((d) => d.id);
      await store.reorderDeals(moveId(ids, id, marked.dataset.id, after));
      return render();
    }
    if (kind === 'line') {
      const teamId = marked.dataset.teamId;
      const ids = [...marked.parentElement.rows].map((n) => n.dataset.lineId);
      await store.reorderLines(teamId, moveId(ids, id, marked.dataset.lineId, after));
      return render();
    }
    // סדר לפי מה שרואים על המסך — כך גרירה במיון "לפי דחיפות" מקבעת אותו כסדר ידני
    const visible = [...document.querySelectorAll('.trow[data-team-id]')].map((n) => n.dataset.teamId);
    await store.reorderTeams(state.dealId, moveId(visible, id, marked.dataset.teamId, after));
    setTeamSort('manual');
  });

  // חלופה למקלדת: Alt+↑/↓ לצוות, לשורה ולעסקה בסרגל הצד
  document.addEventListener('keydown', async (e) => {
    if (!e.altKey) return;
    const dir = { ArrowUp: -1, ArrowRight: -1, ArrowDown: 1, ArrowLeft: 1 }[e.key];
    if (!dir) return;
    const grip = e.target.closest?.('[data-grip="team"]');
    const lineGrip = e.target.closest?.('[data-grip="line"]') || e.target.closest?.('tr.bline')?.querySelector('[data-grip="line"]');
    // עסקה: ברשימת התיק או בסרגל — רק בסדר הידני (במיון לפי עמודה הסדר נקבע מהנתונים)
    const tab = state.dealSort && e.target.closest?.('.ditem') ? null : e.target.closest?.('[data-deal-row]');
    const vertical = e.key === 'ArrowUp' || e.key === 'ArrowDown';

    if (grip && vertical) {
      e.preventDefault();
      const visible = [...document.querySelectorAll('.trow[data-team-id]')].map((n) => n.dataset.teamId);
      const i = visible.indexOf(grip.dataset.teamId);
      const j = i + dir;
      if (i < 0 || j < 0 || j >= visible.length) return;
      await store.reorderTeams(state.dealId, moveId(visible, visible[i], visible[j], dir > 0));
      setTeamSort('manual');
      focusAfterRender(`[data-grip="team"][data-team-id="${CSS.escape(grip.dataset.teamId)}"]`);
    } else if (lineGrip && vertical) {
      // Alt+↑/↓ עובד גם כשהפוקוס בתוך תא בשורה — כדי להזיז בלי לעזוב את המקלדת
      e.preventDefault();
      const focusField = e.target.dataset?.field || null;
      const body = lineGrip.closest('tbody');
      const ids = [...body.rows].map((n) => n.dataset.lineId);
      const i = ids.indexOf(lineGrip.dataset.lineId);
      const j = i + dir;
      if (i < 0 || j < 0 || j >= ids.length) return;
      await store.reorderLines(lineGrip.dataset.teamId, moveId(ids, ids[i], ids[j], dir > 0));
      render();
      const sel = focusField
        ? `tr[data-line-id="${CSS.escape(ids[i])}"] [data-field="${CSS.escape(focusField)}"]`
        : `[data-grip="line"][data-line-id="${CSS.escape(ids[i])}"]`;
      focusAfterRender(sel);
    } else if (tab && vertical) {
      e.preventDefault();
      const ids = store.cache.deals.map((d) => d.id);
      const i = ids.indexOf(tab.dataset.id);
      const j = i + dir;
      if (i < 0 || j < 0 || j >= ids.length) return;
      await store.reorderDeals(moveId(ids, ids[i], ids[j], dir > 0));
      render();
      focusAfterRender(`${tab.classList.contains('ditem') ? '.ditem' : '.side__deal'}[data-id="${CSS.escape(tab.dataset.id)}"]`);
    }
  });
}

/** פותח את הגיליון של צוות, גולל אליו ומדגיש אותו לרגע (מהתראה או מקישור) */
function focusTeam(id) {
  if (!id) return;
  state.expandedTeams.add(id);
  writeExpanded();
  render();
  const row = document.querySelector(`.trow[data-team-id="${CSS.escape(id)}"]`);
  if (!row) return;
  row.scrollIntoView({ behavior: 'smooth', block: 'center' });
  row.classList.add('trow--flash');
  setTimeout(() => row.classList.remove('trow--flash'), 1200);
}

/** ערכת הנושא — על <html>, כדי שגם הרקע מחוץ לאפליקציה יתחלף */
const THEME_COLOR = { sapphire: '#0a1430', midnight: '#05070e', charcoal: '#0a0a0a' };
function applyTheme(theme) {
  document.documentElement.dataset.theme = theme;
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', THEME_COLOR[theme] || THEME_COLOR.sapphire);
}

/** אחרי render() ה-DOM מוחלף — מחזירים את הפוקוס לאותו פריט כדי להמשיך להזיז */
function focusAfterRender(selector) {
  requestAnimationFrame(() => document.querySelector(selector)?.focus());
}

function setTeamSort(mode) {
  state.teamSort = mode;
  localStorage.setItem(LS.teamSort, mode);
  render();
}

/* ---------- זיכרון מצב פתוח/סגור של הצוותים, לכל עסקה ---------- */
function readExpanded(dealId) {
  try {
    const raw = localStorage.getItem(`${LS.expanded}${dealId}`);
    return raw ? JSON.parse(raw) : null;
  } catch { return null; }
}

function writeExpanded() {
  if (!state.expandedFor) return;
  try {
    localStorage.setItem(`${LS.expanded}${state.expandedFor}`, JSON.stringify([...state.expandedTeams]));
  } catch { /* מכסת אחסון — לא קריטי */ }
}

/* ============================================================
   ניווט מקלדת בגיליון — Enter יורד באותה עמודה, Shift+Enter עולה.
   חצים לא נתפסים: בשדה מספר הם משנים את הערך, וזו התנהגות שמצפים לה.
   ============================================================ */
function onSheetKeydown(e) {
  if (e.key !== 'Enter' || e.altKey || e.ctrlKey || e.metaKey) return;
  const cell = e.target.closest?.('.tbl--sheet .cell-input');
  if (!cell) return;
  const field = cell.dataset.field;
  const row = cell.closest('tr');
  const body = row?.parentElement;
  if (!field || !body) return;

  const rows = [...body.rows];
  const next = rows[rows.indexOf(row) + (e.shiftKey ? -1 : 1)];
  e.preventDefault();
  const target = next?.querySelector(`[data-field="${CSS.escape(field)}"]`);
  if (!target) { cell.blur(); return; }   // סוף הטבלה — יציאה מהעריכה
  target.focus();
  if (target.select) target.select();
}

async function onClick(e) {
  // ⓘ מציג הסבר בלבד — לא מפעיל את השורה או הכפתור שהוא יושב בהם (ui-kit.initTips)
  if (e.target.closest('.infotip')) return;
  // תפריט פתוח נסגר בלחיצה מחוצה לו, וגם אחרי בחירת פריט בו
  if (!e.target.closest('.menu-wrap') || e.target.closest('.menu__item')) closeMenus();
  const target = e.target.closest('[data-action]');
  if (!target) return;
  const { action } = target.dataset;
  // ניווט מתוך מגירת המובייל סוגר אותה
  if (els.app.classList.contains('nav-open') && target.closest('.side') && action !== 'set-theme') setNav(false);

  switch (action) {
    case 'toggle-menu':
      return toggleMenu(target);

    case 'toggle-nav':
      return setNav(!els.app.classList.contains('nav-open'));

    case 'close-nav':
      return setNav(false);

    case 'set-unit': {
      const unit = target.dataset.unit === 'money' ? 'money' : 'hours';
      if (unit === state.unit) return;
      state.unit = unit;
      localStorage.setItem(LS.unit, unit);
      return render();
    }

    case 'set-theme': {
      state.theme = THEME_COLOR[target.dataset.themeId] ? target.dataset.themeId : 'sapphire';
      applyTheme(state.theme);
      try { localStorage.setItem(LS.theme, state.theme); } catch { /* העדפה בלבד */ }
      return renderSide();
    }

    case 'open-alert': {
      goDeal(target.dataset.id, 'budget');
      if (target.dataset.teamId) focusTeam(target.dataset.teamId);
      return;
    }

    case 'go-overview':
      state.view = 'overview'; state.dealId = null;
      localStorage.setItem(LS.view, 'overview');
      return render();

    case 'go-rates':
      state.view = 'rates';
      localStorage.setItem(LS.view, 'rates');
      return render();

    case 'go-people':
      state.view = 'people';
      localStorage.setItem(LS.view, 'people');
      return render();

    case 'select-deal':
      return goDeal(target.dataset.id);

    case 'set-tab':
      state.tab = normTab(target.dataset.tab);
      localStorage.setItem(LS.tab, state.tab);
      return render();

    case 'new-deal':
      return openDealModal();

    case 'add-team':
      return openTeamModal();

    case 'test-folder': {
      const res = await fileStore.testWrite(store.getDeal(state.dealId));
      ui.toast(res.ok ? `הכתיבה עובדת · ${res.name}` : `הכתיבה נכשלה: ${res.error}`, res.ok ? '' : 'error');
      return refreshFolderState();
    }

    case 'clear-picks':
      state.selectedTeams.clear();
      return render();

    /* ---------- ספריית אנשי הצוות ---------- */
    case 'open-person-picker':
      return openPersonPicker(target.dataset.teamId, target.dataset.lineId);

    case 'pick-person': {
      if (!pickerCtx) return;
      await assignPerson(pickerCtx.teamId, pickerCtx.lineId, target.dataset.personId);
      closeModal();
      return render();
    }

    case 'new-person-from-picker':
      return openPersonModal({ name: target.dataset.name || '' }, async (person) => {
        if (pickerCtx) await assignPerson(pickerCtx.teamId, pickerCtx.lineId, person.id);
        render();
      });

    case 'new-person':
      return openPersonModal({}, () => render());

    case 'delete-person': {
      const person = store.personById(target.dataset.personId);
      if (!person) return;
      const usage = store.personUsage(person.id);
      if (usage.lines) {
        return ui.toast(`"${person.name}" משויך ל-${usage.lines} שורות תקציב ב-${usage.deals} עסקאות — סמן "לא פעיל" במקום למחוק.`, 'error');
      }
      return confirmModal('מחיקת איש צוות', `למחוק את "${person.name}" מהספרייה?`, async () => {
        await store.deletePerson(person.id);
        ui.toast('נמחק מהספרייה');
        render();
      }, 'מחק');
    }

    case 'merge-people': {
      const keep = store.personById(target.dataset.keepId);
      const drop = store.personById(target.dataset.dropId);
      if (!keep || !drop) return;
      return confirmModal('מיזוג אנשי צוות',
        `כל השורות של "${drop.name}" יעברו ל-"${keep.name}", והשם "${drop.name}" יישמר כזיהוי נוסף.`,
        async () => {
          await store.mergePeople(keep.id, drop.id);
          ui.toast('הרשומות מוזגו');
          render();
        }, 'מזג');
    }

    case 'export-people':
      return exportPeopleXLSX(selectedPeopleIds());

    case 'export-deal-contacts':
      return openDealContactsModal();

    case 'people-template':
      return downloadPeopleTemplate();

    case 'import-people':
      return pickFile((file) => startPeopleImport(file), TABLE_FILES);

    case 'import-emails':
      return startEmailsImport();

    case 'set-team-sort':
      return setTeamSort(target.dataset.sort);

    case 'sort-teams': {
      // כותרת עמודה: כיוון ברירת המחדל → היפוך → חזרה ל"לפי דחיפות"
      const next = nextSort(readSort(state.teamSort), target.dataset.sort, ui.TEAM_SORT_DIR);
      return setTeamSort(next ? `${next.key}:${next.dir}` : 'priority');
    }

    case 'filter-teams':
      state.teamFilter = ['over', 'risk'].includes(target.dataset.filter) ? target.dataset.filter : 'all';
      localStorage.setItem(LS.teamFilter, state.teamFilter);
      return render();

    case 'sort-deals':
      state.dealSort = nextSort(state.dealSort, target.dataset.sort, ui.DEAL_SORT_DIR);
      localStorage.setItem(LS.dealSort, state.dealSort ? `${state.dealSort.key}:${state.dealSort.dir}` : '');
      return render();

    case 'toggle-rail':
      state.sideRail = !state.sideRail;
      localStorage.setItem(LS.rail, state.sideRail ? 'rail' : '');
      return render();

    /*
     * דריסה של שדה מחושב היא פעולה מפורשת: הערך המחושב הנוכחי נכנס כערך
     * התחלתי, השדה נפתח להקלדה ומסומן כאזהרה, ותמיד יש דרך אחת לחזור לחישוב.
     */
    case 'override-hours':
    case 'override-rate': {
      const isHours = action === 'override-hours';
      const team = store.getTeam(target.dataset.teamId);
      const row = currentSnapshot()?.teams
        .find((t) => t.id === target.dataset.teamId)?.lines
        .find((l) => l.id === target.dataset.lineId);
      const line = team?.lines.find((l) => l.id === target.dataset.lineId);
      if (!team || !line || !row) return;
      if (isHours) line.hoursOverride = row.budgetHours; else line.rateOverride = row.rate;
      await store.saveTeam(team);
      render();
      ui.toast(isHours ? 'שעות התקציב נדרסות ידנית — לא יתעדכנו מהמוערכות' : 'התעריף נדרס בשורה זו — לא יתעדכן מהתעריפון');
      return focusAfterRender(`tr[data-line-id="${CSS.escape(target.dataset.lineId)}"] [data-field="${isHours ? 'hoursOverride' : 'rateOverride'}"]`);
    }

    case 'reset-hours':
    case 'reset-rate': {
      const isHours = action === 'reset-hours';
      const team = store.getTeam(target.dataset.teamId);
      const line = team?.lines.find((l) => l.id === target.dataset.lineId);
      if (!team || !line) return;
      if (isHours) line.hoursOverride = null; else line.rateOverride = null;
      await store.saveTeam(team);
      ui.toast(isHours ? 'שעות התקציב חזרו לחישוב אוטומטי' : 'התעריף חזר לתעריפון');
      return render();
    }

    case 'edit-tag': {
      // התגית נערכת במקום: אותיות באנגלית, עד 5. Enter/יציאה שומרים, Esc מבטל, ריק = ברירת מחדל לפי השם
      const team = store.getTeam(target.dataset.teamId);
      if (!team) return;
      const original = team.tag;
      const input = ui.el('input', {
        class: 'input ttag-input ttag-input--inline', value: teamTag(team), maxlength: '5', dir: 'ltr',
        'aria-label': 'תגית הצוות באנגלית', placeholder: defaultTeamTag(team.name),
      });
      target.replaceWith(input);
      input.focus();
      input.select();
      let cancelled = false;
      input.addEventListener('click', (ev) => ev.stopPropagation());
      input.addEventListener('keydown', (ev) => {
        if (ev.key === 'Enter') { ev.preventDefault(); input.blur(); }
        else if (ev.key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); cancelled = true; input.blur(); }
      });
      input.addEventListener('blur', async () => {
        const next = cancelled ? original : cleanTag(input.value);
        // מה שמתאים לברירת המחדל לא נשמר כתגית — כך היא תמשיך להתעדכן עם שם הצוות
        const tag = next === defaultTeamTag(team.name) ? '' : next;
        if (tag !== original) ui.toast(`התגית עודכנה: ${teamTag(await store.saveTeam({ id: team.id, tag }))}`);
        render();
      }, { once: true });
      return;
    }

    case 'rename-team': {
      // שינוי שם רק בלחיצה על השם עצמו: הכפתור מתחלף בשדה; Enter/יציאה שומרים, Esc מבטל
      const team = store.getTeam(target.dataset.teamId);
      if (!team) return;
      const original = team.name;
      const input = ui.el('input', { class: 'trow__name-input', value: team.name, 'aria-label': 'שם הצוות' });
      target.replaceWith(input);
      input.focus();
      input.select();
      let cancelled = false;
      input.addEventListener('keydown', (ev) => {
        if (ev.key === 'Enter') { ev.preventDefault(); input.blur(); }
        else if (ev.key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); cancelled = true; input.blur(); }
      });
      // שם ריק לא נשמר — חוזרים לשם הקודם
      input.addEventListener('blur', async () => {
        const name = input.value.trim();
        if (!cancelled && name && name !== original) await store.saveTeam({ id: team.id, name });
        render();
      }, { once: true });
      return;
    }

    case 'toggle-kind': {
      const k = target.dataset.kind;
      if (state.kindsOpen.has(k)) state.kindsOpen.delete(k);
      else state.kindsOpen.add(k);
      try { localStorage.setItem(LS.kinds, JSON.stringify([...state.kindsOpen])); } catch { /* העדפה בלבד */ }
      return render();
    }

    case 'toggle-team': {
      // לחיצה על שדה בתוך השורה (שם הצוות, סימון) לא מקפלת אותה
      if (e.target.closest('input, select, label, .iconbtn, [data-grip]')) return;
      const id = target.dataset.teamId;
      if (state.expandedTeams.has(id)) state.expandedTeams.delete(id);
      else state.expandedTeams.add(id);
      writeExpanded();
      return render();
    }

    case 'focus-team':
      if (state.tab !== 'budget') { state.tab = 'budget'; localStorage.setItem(LS.tab, 'budget'); }
      return focusTeam(target.dataset.teamId);

    case 'set-scope':
      state.overviewScope = target.dataset.scope === 'all' ? 'all' : 'open';
      localStorage.setItem(LS.scope, state.overviewScope);
      return render();

    case 'set-period':
      state.progressPeriod = target.dataset.period;
      return render();

    case 'add-progress':
      return openProgressModal(null);

    case 'edit-progress':
      return openProgressModal(store.cache.progress.find((p) => p.id === target.dataset.progressId));

    case 'delete-progress':
      return confirmModal('מחיקת עדכון', 'העדכון יימחק והשעות ירדו מהמעקב.', async () => {
        await store.deleteProgress(target.dataset.progressId);
        ui.toast('העדכון נמחק');
        render();
      }, 'מחק');

    // ---- אלוקציה במסך הייבוא ----
    case 'alloc-add': {
      if (!importCtx) return;
      const key = target.dataset.personKey;
      importCtx.peopleAlloc[key] = [...(importCtx.peopleAlloc[key] || []), { teamId: '', lineId: '', pct: 0 }];
      return renderProgressImportModal();
    }

    case 'alloc-remove': {
      if (!importCtx) return;
      const key = target.dataset.personKey;
      const list = [...(importCtx.peopleAlloc[key] || [])];
      list.splice(Number(target.dataset.idx), 1);
      return setImportAlloc(key, list);
    }

    case 'alloc-new-member':
      return openNewMemberModal(target.dataset.personKey);

    // ---- תיקון אלוקציה בדיעבד ----
    case 'edit-allocation':
      return openAllocationModal(target.dataset.personKey);

    case 'alloc-form-add': {
      const form = document.getElementById('alloc-form');
      const list = form?.querySelector('.alloc-list');
      if (form && list && form._allocRow) list.append(form._allocRow());
      return;
    }

    case 'alloc-row-remove': {
      const row = target.closest('[data-alloc-row]');
      const list = row?.parentElement;
      if (list && list.children.length > 1) row.remove();
      return;
    }

    case 'delete-source': {
      const key = target.dataset.sourceKey;
      const src = store.dataSourcesOf(state.dealId).find((s) => s.key === key);
      if (!src) return;
      return confirmModal('מחיקת מקור מידע',
        `"${src.label}" — ${src.count} רשומות · ${src.hours} שעות יימחקו מהמעקב, יחד עם הקובץ השמור.`,
        async () => {
          for (const id of src.fileIds || []) await fileStore.deleteDocument(id).catch(() => {});
          const res = await store.deleteDataSource(key, state.dealId);
          ui.toast(`המקור נמחק · ${res.records} רשומות ירדו מהמעקב`);
          render();
        }, 'מחק');
    }

    case 'import-progress':
      return pickFile((file) => startProgressImport(file));

    case 'multi-people':
      return openPartPeople(target.dataset.key);

    case 'export-progress':
      return exportProgressCSV();

    case 'export-review':
      return exportReviewCSV();

    case 'export-profit':
      return exportProfit();

    case 'set-profit-basis':
      state.profitBasis = target.dataset.basis;
      localStorage.setItem('lb_pfBasis', state.profitBasis);
      return render();

    case 'set-profit-by':
      state.profitBy = target.dataset.by;
      localStorage.setItem('lb_pfBy', state.profitBy);
      return render();

    case 'reset-profit-target':
      await store.saveDeal({ id: state.dealId, targetMargin: null });
      markDirty();
      return render();

    case 'reset-sim':
      state.profitSim = { dealId: null };
      return render();

    case 'save-scenario': {
      const deal = store.getDeal(state.dealId);
      const snap = currentSnapshot();
      if (!deal || !snap) return;
      const sc = ui.simToScenario(simState(deal.id), profitOf(snap));
      if (sc.remainingFactor === 1 && !sc.shifts.length && !sc.fee && !sc.writeOff) return ui.toast('הסימולטור במצב הבסיס — אין מה לשמור');
      const list = deal.profitScenarios || [];
      const saved = normalizeScenario({ ...sc, name: `תרחיש ${list.length + 1}` });
      await store.saveDeal({ id: deal.id, profitScenarios: [...list, saved] });
      markDirty();
      ui.toast(`נשמר: ${describeScenario(saved, snap.rateCard)}`);
      return render();
    }

    case 'delete-scenario': {
      const deal = store.getDeal(state.dealId);
      if (!deal) return;
      await store.saveDeal({ id: deal.id, profitScenarios: (deal.profitScenarios || []).filter((s) => s.id !== target.dataset.id) });
      markDirty();
      return render();
    }

    case 'clone-from-actual': {
      const deal = store.getDeal(state.dealId);
      return confirmModal('עסקה חדשה לפי הביצוע', `תיווצר עסקה חדשה עם אותם צוותים ושורות, כשהשעות המוערכות בה הן השעות שבוצעו בפועל ב"${deal.name}". הדיווחים לא מועתקים.`, async () => {
        const copy = await store.duplicateDealFromActual(state.dealId, `${deal.name} — תבנית לפי ביצוע`);
        ui.toast('העסקה נוצרה מהביצוע בפועל');
        goDeal(copy.id, 'budget');
      }, 'צור עסקה');
    }

    case 'split-by-person':
      return openSplitModal(target.dataset.teamId);

    case 'delete-team': {
      const team = store.getTeam(target.dataset.teamId);
      return confirmModal('מחיקת צוות', `למחוק את "${team?.name}"? רישומי הביצוע שלו יישמרו ויעברו למצב "ללא שיוך".`, async () => {
        const now = store.getTeam(target.dataset.teamId);
        if (!now) return render();
        const snapshot = JSON.parse(JSON.stringify(now));
        const { count, entryIds } = await store.deleteTeam(target.dataset.teamId);
        state.selectedTeams.delete(target.dataset.teamId);
        state.expandedTeams.delete(target.dataset.teamId);
        render();
        ui.undoToast(count ? `"${snapshot.name}" נמחק · ${count} רישומים עברו ל"ללא שיוך"` : `"${snapshot.name}" נמחק`, async () => {
          await store.restoreTeam(snapshot, entryIds);
          ui.toast('הצוות הוחזר');
          render();
        });
      }, 'מחק');
    }

    case 'duplicate-team': {
      const team = store.getTeam(target.dataset.teamId);
      if (!team) return;
      await store.saveTeam({
        ...team, id: undefined, name: `${team.name} — עותק`,
        order: store.nextTeamOrder(team.dealId),
        lines: team.lines.map((l) => ({ ...l, id: undefined })),
      });
      ui.toast('הצוות שוכפל');
      return render();
    }

    case 'add-line': {
      const team = store.getTeam(target.dataset.teamId);
      const roles = store.rateCardFor(store.getDeal(team.dealId)).roles;
      team.lines.push({ id: uid('ln'), roleId: roles[0]?.id || '', roleName: roles[0]?.name || '', estHours: 0, hoursOverride: null, rateOverride: null, note: '' });
      await store.saveTeam(team);
      return render();
    }

    case 'delete-line': {
      const team = store.getTeam(target.dataset.teamId);
      const at = team.lines.findIndex((l) => l.id === target.dataset.lineId);
      if (at < 0) return;
      const removed = JSON.parse(JSON.stringify(team.lines[at]));
      team.lines = team.lines.filter((l) => l.id !== target.dataset.lineId);
      await store.saveTeam(team);
      render();
      ui.undoToast(`השורה "${removed.roleName || 'דרגה'}" נמחקה`, async () => {
        const fresh = store.getTeam(target.dataset.teamId);
        if (!fresh) return;
        const lines = [...fresh.lines];
        lines.splice(Math.min(at, lines.length), 0, removed);
        await store.saveTeam({ ...fresh, lines });
        ui.toast('השורה הוחזרה');
        render();
      });
      return;
    }

    case 'delete-entry':
      return confirmModal('מחיקת רישום', 'הרישום יימחק לצמיתות, יחד עם הקובץ המצורף אם קיים.', async () => {
        await store.deleteEntry(target.dataset.entryId);
        ui.toast('הרישום נמחק');
        render();
      }, 'מחק');

    case 'open-file':
      return openAttachment(target.dataset.fileId);

    case 'import-budget':
      return pickFile((file) => startBudgetImport(file), TABLE_FILES);

    case 'export-deal':
      return exportDealCSV();

    case 'export-portfolio':
      return exportPortfolioCSV();

    case 'capture-baseline':
      await store.captureBaseline(state.dealId);
      ui.toast('תקציב הבסיס עודכן');
      return render();

    case 'clear-baseline':
      await store.clearBaseline(state.dealId);
      return render();

    case 'sync-team-roles': {
      const n = await store.syncTeamRoles(state.dealId);
      ui.toast(n ? `${n} צוותים עודכנו בדרגות חדשות` : 'כל הצוותים מעודכנים');
      return render();
    }

    case 'duplicate-deal': {
      const deal = store.getDeal(state.dealId);
      const copy = await store.duplicateDeal(state.dealId, `${deal.name} — עותק`);
      ui.toast('העסקה שוכפלה');
      return goDeal(copy.id, 'budget');
    }

    case 'delete-deal': {
      const dealId = target.dataset.id || state.dealId;
      const deal = store.getDeal(dealId);
      if (!deal) return;
      // הקבצים שבתיקיית העבודה הם של המשתמש — הם לא נמחקים, ולכן אומרים את זה ואיפה הם
      const folder = await fileStore.savedFolderOf(deal).catch(() => '');
      const files = folder ? ` הקבצים שנשמרו בתיקיית העבודה, בתת-התיקייה "${folder}", יישארו שם.` : '';
      return confirmModal('מחיקת עסקה', `למחוק את "${deal.name}" על כל הצוותים והרישומים שלה? הפעולה בלתי הפיכה.${files}`, async () => {
        await store.deleteDeal(dealId);
        if (state.dealId === dealId) {
          state.view = 'overview'; state.dealId = null;
          localStorage.removeItem(LS.deal);
          localStorage.setItem(LS.view, 'overview');
        }
        ui.toast('העסקה נמחקה');
        render();
      }, 'מחק לצמיתות');
    }

    case 'new-ratecard': {
      const card = await store.saveRateCard({ name: 'תעריפון חדש', roles: store.defaultRateCard().roles.map((r) => ({ ...r, id: uid('role') })) });
      ui.toast('נוצר תעריפון חדש');
      void card;
      return render();
    }

    case 'set-default-ratecard':
      await store.saveRateCard({ ...store.cache.rateCards.find((c) => c.id === target.dataset.cardId), isDefault: true });
      return render();

    case 'delete-ratecard':
      return confirmModal('מחיקת תעריפון', 'עסקאות שמשויכות לתעריפון יעברו לתעריפון ברירת המחדל.', async () => {
        try { await store.deleteRateCard(target.dataset.cardId); ui.toast('התעריפון נמחק'); }
        catch (err) { ui.toast(err.message, 'error'); }
        render();
      }, 'מחק');

    case 'add-role': {
      const card = store.cache.rateCards.find((c) => c.id === target.dataset.cardId);
      card.roles.push({ id: uid('role'), name: 'דרגה חדשה', rate: 0, junior: false });
      await store.saveRateCard(card);
      return render();
    }

    case 'delete-role': {
      const { cardId, roleId } = target.dataset;
      const cardOf = () => store.cache.rateCards.find((c) => c.id === cardId);
      const at = cardOf()?.roles.findIndex((r) => r.id === roleId) ?? -1;
      if (at < 0) return;
      if (cardOf().roles.length <= 1) return ui.toast('חייבת להישאר דרגה אחת לפחות', 'error');
      const removed = { ...cardOf().roles[at] };
      const usage = store.roleUsage(cardId, roleId);
      const remove = async () => {
        await store.saveRateCard({ id: cardId, roles: cardOf().roles.filter((r) => r.id !== roleId) });
        render();
        // השורות שומרות את מזהה הדרגה, ולכן החזרה שלה מחברת אותן מחדש
        ui.undoToast(`הדרגה "${removed.name}" נמחקה`, async () => {
          const roles = [...(cardOf()?.roles || [])];
          if (!roles.length || roles.some((r) => r.id === roleId)) return;
          roles.splice(Math.min(at, roles.length), 0, removed);
          await store.saveRateCard({ id: cardId, roles });
          ui.toast('הדרגה הוחזרה');
          render();
        });
      };
      if (!usage.lines) return remove();
      const where = `${usage.lines === 1 ? 'שורת תקציב אחת' : `${usage.lines} שורות תקציב`} ${usage.deals === 1 ? 'בעסקה אחת' : `ב-${usage.deals} עסקאות`}`;
      return confirmModal('מחיקת דרגה',
        `הדרגה "${removed.name}" (${fmtMoney(removed.rate)} לשעה) קובעת את התעריף של ${where}. בלי הדרגה התקציב והביצוע של השורות האלה יהיו ₪0, עד שתיבחר להן דרגה אחרת.`,
        remove, 'מחק');
    }

    case 'backup':
      return openBackupModal();

    case 'wf-connect':
      try {
        const name = await workFolder.connect();
        if (workFolder.getStatus().state === 'ready') ui.toast(`תיקיית העבודה "${name}" מחוברת — הנתונים נשמרים בה`);
      } catch (err) { if (err?.name !== 'AbortError') ui.toast(err.message || 'חיבור התיקייה נכשל', 'error'); }
      return inBackupModal() ? openBackupModal() : null;

    case 'wf-grant':
      if (!(await workFolder.grant())) ui.toast('לא ניתנה גישה לתיקייה', 'error');
      return inBackupModal() ? openBackupModal() : null;

    case 'wf-save': {
      await workFolder.check();
      const st = workFolder.getStatus();
      if (st.state === 'ready' && !st.dirty && !st.waiting) ui.toast('הנתונים שמורים בתיקיית העבודה');
      return inBackupModal() ? openBackupModal() : null;
    }

    case 'wf-disconnect':
      return confirmModal('ניתוק תיקיית העבודה', 'הקובץ שבתיקייה נשאר, אבל שינויים מכאן והלאה יישמרו בדפדפן בלבד — בלי גיבוי ובלי סנכרון למכשירים אחרים.', async () => {
        await workFolder.disconnect();
        openBackupModal();
      }, 'נתק');

    case 'export-backup':
      return exportBackup();

    case 'import-backup':
      return pickFile((file) => importBackup(file), '.json');

    case 'modal-close':
      return askCloseModal();

    default:
      break;
  }
}

/** הקלדה בגיליון התקציב — עדכון חי ללא רינדור מלא */
function onInput(e) {
  if (e.target.dataset?.pickerSearch) return filterPicker(e.target.value);
  if (e.target.dataset?.dealQuery) { state.dealQuery = e.target.value; return ui.filterDealList(e.target.value); }
  if (e.target.dataset?.peopleSearch !== undefined) return ui.filterPeople(e.target.value);
  const node = e.target;

  // סימולטור הרווחיות — עדכון חי של התוצאה בלבד, בלי רינדור מלא
  if (node.dataset.sim && state.dealId) {
    const sim = simState(state.dealId);
    sim[node.dataset.sim] = node.dataset.sim === 'fee' ? node.value : num(node.value);
    ui.refreshSimLabels(sim);
    const out = document.getElementById('pf-sim-out');
    const snap = currentSnapshot();
    if (out && snap) ui.fillSimOut(out, profitOf(snap), sim);
    return;
  }

  const field = node.dataset.field;
  if (!field) return;

  if (node.dataset.teamId) {
    applyTeamField(node);
    refreshLive();
  }
}

function applyTeamField(node) {
  const team = store.getTeam(node.dataset.teamId);
  if (!team) return null;
  const field = node.dataset.field;
  const line = node.dataset.lineId ? team.lines.find((l) => l.id === node.dataset.lineId) : null;

  if (line) {
    if (field === 'estHours') line.estHours = num(node.value);
    else if (field === 'roleId') {
      line.roleId = node.value;
      // שומרים גם את השם — כך השורה תדע להתחבר לדרגה מקבילה בתעריפון אחר
      const role = store.rateCardFor(store.getDeal(team.dealId)).roles.find((r) => r.id === node.value);
      if (role) line.roleName = role.name;
    }
    else if (field === 'hoursOverride') {
      line.hoursOverride = node.value === '' ? null : num(node.value);
      node.dataset.auto = line.hoursOverride === null ? '1' : '0';
    } else if (field === 'rateOverride') {
      line.rateOverride = node.value === '' ? null : num(node.value);
      node.dataset.auto = line.rateOverride === null ? '1' : '0';
    }
  } else if (field === 'name') team.name = node.value;
  else if (field === 'lead') team.lead = node.value;
  else if (field === 'tag') team.tag = cleanTag(node.value);
  else if (field === 'kind') team.kind = node.checked ? 'dd' : 'regular';
  else if (field === 'overrunFactor') {
    // באחוזים; ערך שנדחה לא נכנס לחישוב גם תוך כדי הקלדה (ההודעה — ביציאה מהשדה)
    const { value, error } = readFactorPct(node.value);
    if (!error) team.overrunFactor = value;
  }

  return team;
}

async function onChange(e) {
  const node = e.target;

  if (node.dataset.imp) return onImportChange(node);

  // סימון צוותים לחישוב מצרפי
  if (node.dataset.pick === 'team') {
    if (node.checked) state.selectedTeams.add(node.dataset.teamId);
    else state.selectedTeams.delete(node.dataset.teamId);
    return render();
  }
  // טופס פרטי העסקה — שמירה אוטומטית בכל שינוי שדה (כמו בגיליון התקציב),
  // עם רענון התגיות והסרגל בכותרת. כפתור "שמור שינויים" נשאר כגיבוי.
  if (node.form && node.form.id === 'deal-form') {
    await saveDealForm(node.form);
    return;
  }

  // הזנת סך מצטבר בשורה → נרשם כעדכון ביצוע מתוארך (שומר היסטוריה)
  if (node.dataset.field === 'manualHours' && node.dataset.lineId) {
    const lineId = node.dataset.lineId;
    const snap = currentSnapshot();
    const row = snap?.teams.flatMap((t) => t.lines).find((l) => l.id === lineId);
    /*
     * התיבה מציגה את סך השעות מכל המקורות, ולכן היא צריכה גם *לקבוע* את הסך.
     * החלק הידני הוא ההפרש מול מה שכבר הגיע מדוחות ומחשבונות — אחרת הקלדה של
     * הסך הייתה מתווספת לדיווחים הקיימים במקום להחליף אותם (ספירה כפולה).
     */
    // נמדד מול הדיווחים **החיים** (אחרי איחוד מקורות): רשומה שהוחלפה כבר לא נספרת בסך,
    // ולכן גם לא צריכה להיכנס לחישוב ההפרש
    const live = (snap?.execution || []).filter((r) => r.lineId === lineId && !r.superseded);
    const fromSources = round2(live.filter((r) => r.source !== 'manual').reduce((sum, r) => sum + num(r.hours), 0));
    const current = round2(live.reduce((sum, r) => sum + num(r.hours), 0));
    const wanted = node.value === '' ? 0 : num(node.value);
    if (wanted + 0.001 < fromSources) {
      ui.toast(`בשורה כבר מדווחות ${fmtHours(fromSources)} שעות מדוחות ומחשבונות — אי אפשר לרדת מתחתן כאן. אפשר לתקן את הדיווח או למחוק את המקור בטאב "דיווחים".`, 'error');
      node.value = row?.actualHours ? String(row.actualHours) : '';
      return;
    }
    const added = await store.addManualDelta(lineId, round2(wanted - current), { first: current === 0, total: wanted });
    refreshLive();
    // כשחלק מהסך הגיע מקובץ, אומרים ממה הוא מורכב ומה יקרה כשיגיע הדוח הבא
    if (added && fromSources > 0) {
      const byHand = round2(wanted - fromSources);
      ui.toast(`הסך עודכן ל-${fmtHours(wanted)}: ${fmtHours(fromSources)} מדוחות ומחשבונות${byHand ? ` ועוד ${fmtHours(byHand)} בהזנה ידנית. דוח חדש לאותו חודש יחליף את ההזנה` : ''}.`);
    }
    return;
  }

  // יעד הרווחיות לעסקה (באחוזים)
  if (node.dataset.profit === 'target' && state.dealId) {
    const v = node.value === '' ? null : Math.max(0, Math.min(95, num(node.value))) / 100;
    await store.saveDeal({ id: state.dealId, targetMargin: v });
    markDirty();
    return render();
  }

  // עלויות — לפי שם דרגה, ויעד ברירת המחדל (מסך התעריפונים)
  if (node.dataset.costRole !== undefined || node.dataset.costSetting) {
    const costs = normalizeCosts(store.getSetting('costs', {}));
    if (node.dataset.costRole !== undefined) {
      const k = normRoleName(node.dataset.costRole);
      if (num(node.value) > 0) costs.byRole[k] = num(node.value); else delete costs.byRole[k];
    } else if (node.dataset.costSetting === 'defaultTarget') costs.defaultTarget = Math.max(0, Math.min(95, num(node.value))) / 100;
    else if (node.dataset.costSetting === 'warnPts') costs.warnPts = Math.max(0, Math.min(50, num(node.value))) / 100;
    await store.setSetting('costs', costs);
    markDirty();
    ui.toast('העלויות עודכנו');
    return render();
  }

  // עריכה בשורה במסך אנשי הצוות
  if (node.dataset.pfield && node.dataset.personId) {
    const person = store.personById(node.dataset.personId);
    if (!person) return;
    let value = node.dataset.pfield === 'active' ? node.checked : node.value;
    if (node.dataset.pfield === 'name') {
      value = value.trim();
      const taken = value ? store.findPersonByName(value) : null;
      const problem = !value ? 'שם לא יכול להישאר ריק'
        : taken && taken.id !== person.id ? `השם "${value}" כבר שייך ל"${taken.name}" בספרייה` : '';
      if (problem) { node.value = person.name; return ui.toast(problem, 'error'); }
    }
    await store.savePerson({ id: person.id, [node.dataset.pfield]: value });
    markDirty();
    if (node.dataset.pfield === 'name' || node.dataset.pfield === 'active') render();
    return;
  }

  if (node.dataset.pick === 'people-all') return ui.pickAllPeople(node.checked);
  if (node.dataset.pick === 'person') return ui.paintPeopleCount();

  if (node.dataset.field && node.dataset.teamId) {
    if (node.dataset.field === 'overrunFactor') {
      const { error } = readFactorPct(node.value);
      if (error) { node.value = node.dataset.saved; ui.toast(error, 'error'); }
      node.dataset.saved = node.value;
    }
    const team = applyTeamField(node);
    if (!team) return;
    await store.saveTeam(team);
    // סיווג הצוות משנה מבנה (צ'יפ, פאנל ההפרדה, הייצואים) — ולכן רינדור מלא
    if (node.dataset.field === 'kind') { ui.toast(team.kind === 'dd' ? 'הצוות סומן כבדיקת נאותות' : 'הסימון הוסר'); render(); }
    // התגית מוצגת בשורת הצוות — מחליפים אותה במקום, בלי לסגור את הגיליון
    else if (node.dataset.field === 'tag') {
      node.value = team.tag;
      for (const t of document.querySelectorAll(`[data-team-row="${team.id}"] .ttag, .trow[data-team-id="${team.id}"] .ttag`)) t.textContent = teamTag(team);
      refreshLive();
    }
    else refreshLive();
    return;
  }

  if (node.dataset.field && node.dataset.cardId) {
    const card = store.cache.rateCards.find((c) => c.id === node.dataset.cardId);
    if (!card) return;
    const role = node.dataset.roleId ? card.roles.find((r) => r.id === node.dataset.roleId) : null;
    if (node.dataset.field === 'name') card.name = node.value;
    else if (role && node.dataset.field === 'roleName') {
      // העלות שמורה לפי שם הדרגה — שינוי שם מעביר אותה (אם אין דרגה אחרת בשם הישן)
      const from = normRoleName(role.name), to = normRoleName(node.value);
      const costs = normalizeCosts(store.getSetting('costs', {}));
      const stillUsed = store.cache.rateCards.some((c) => c.roles.some((r) => r !== role && normRoleName(r.name) === from));
      if (costs.byRole[from] && !costs.byRole[to] && from !== to) {
        costs.byRole[to] = costs.byRole[from];
        if (!stillUsed) delete costs.byRole[from];
        await store.setSetting('costs', costs);
      }
      role.name = node.value;
    }
    else if (role && node.dataset.field === 'roleRate') role.rate = num(node.value);
    else if (role && node.dataset.field === 'roleJunior') role.junior = node.checked;
    await store.saveRateCard(card);
    ui.toast('התעריפון עודכן');
    return;
  }

}

const formValues = (form) => Object.fromEntries(new FormData(form).entries());
/** הערכים השמורים של טופס פתוח — מולם נקבע מה נערך בו */
const savedForm = new WeakMap();

/**
 * שומר את טופס פרטי העסקה — רק את השדות שנערכו בו. הטופס יכול להישאר פתוח זמן רב, ושמירה של כולו
 * הייתה מחזירה ערכים ישנים על שינוי שנעשה בינתיים בחלון אחר.
 * @returns {boolean} false כשערך נדחה (השדה חזר לערך השמור, עם הודעה)
 */
async function saveDealForm(form) {
  const base = savedForm.get(form) || {};
  const patch = {};
  let ok = true;
  const reject = (name, text) => { form.elements[name].value = base[name] ?? ''; ok = false; ui.toast(text, 'error'); };
  for (const [name, value] of Object.entries(formValues(form))) {
    if (value === base[name]) continue;
    if (name === 'name') {
      if (value.trim()) patch.name = value.trim(); else reject(name, 'שם העסקה לא יכול להישאר ריק');
    } else if (name === 'overrunFactor') {
      const read = readFactorPct(value);
      if (read.value === null) reject(name, read.error || 'מקדם החריגה לא יכול להישאר ריק. בלי תוספת — 0');
      else patch.overrunFactor = read.value;
    } else patch[name] = name === 'agreedFee' || name === 'progressPct' ? num(value) : value;
  }
  savedForm.set(form, formValues(form));
  if (!Object.keys(patch).length) return ok;
  const deal = await store.saveDeal({ id: state.dealId, ...patch });
  // החלפת תעריפון משנה את כל הגיליון — שם חובה רינדור מלא
  if (patch.rateCardId) { render(); focusAfterRender('#deal-form [name="rateCardId"]'); return ok; }
  if ('progressPct' in patch) form.elements.progressPct.value = String(deal.progressPct);
  ui.paintFeeField(form, deal);
  refreshDealHeader();
  return ok;
}

async function onSubmit(e) {
  // כל שמירה עוברת דרך store. טופס שנשלח לדפדפן היה טוען את הדף מחדש
  e.preventDefault();
  if (e.target.id === 'deal-form' && await saveDealForm(e.target)) ui.toast('העסקה עודכנה');
}

/* ============================================================
   מודאלים: עסקה / צוות / רישום
   ============================================================ */

function openDealModal() {
  const body = ui.renderDealForm(store.cache.rateCards);
  const presets = body.querySelector('#team-presets');
  for (const name of DEFAULT_TEAM_NAMES) {
    presets.append(ui.el('label', { class: 'inline-check' }, [
      ui.el('input', { type: 'checkbox', value: name, checked: 'checked' }),
      ui.el('span', { text: name }),
    ]));
  }

  // הסכום המוסכם מוצג לפי המודל שנבחר (תקרה / סכום מלא / סכום חודשי)
  const paintFee = () => { const f = formValues(body); ui.paintFeeField(body, { ...f, agreedFee: num(f.agreedFee) }); };
  body.addEventListener('input', paintFee);
  body.addEventListener('change', paintFee);

  const save = btn('צור עסקה', { primary: true, iconName: 'check' });
  save.addEventListener('click', async () => {
    const f = formValues(body);
    const factor = readFactorPct(f.overrunFactor);
    if (!f.name.trim()) return ui.toast('שם עסקה הוא שדה חובה', 'error');
    if (factor.error) return ui.toast(factor.error, 'error');
    const teamNames = [...presets.querySelectorAll('input:checked')].map((i) => i.value);
    save.disabled = true;   // לחיצה כפולה או Enter כפול לא יוצרים שתי עסקאות
    const deal = await store.createDeal({
      name: f.name.trim(), client: f.client, code: f.code, dealType: f.dealType, startDate: f.startDate, targetDate: f.targetDate,
      feeModel: f.feeModel, agreedFee: f.feeModel === 'hourly' ? 0 : num(f.agreedFee),
      overrunFactor: factor.value ?? 0, rateCardId: f.rateCardId,
    }, teamNames);
    closeModal();
    ui.toast('העסקה נוצרה');
    goDeal(deal.id, 'budget');
  });
  openModal({ title: 'עסקה חדשה', body, actions: [save, cancelBtn()], form: true });
}

function openTeamModal() {
  const input = ui.el('input', { class: 'input', name: 'name', placeholder: 'לדוגמה: מיסים / רגולציה / קניין רוחני' });
  const body = ui.el('div', { class: 'modal-form' }, [
    ui.el('label', { class: 'field' }, [
      ui.el('span', { class: 'field__label', text: 'שם הצוות' }), input,
      ui.el('span', { class: 'field__hint', text: 'הצוות ייווצר עם שורה לכל דרגה בתעריפון של העסקה — אותה מתודולוגיה.' }),
    ]),
  ]);
  const save = btn('הוסף צוות', { primary: true, iconName: 'plus' });
  save.addEventListener('click', async () => {
    const name = input.value.trim();
    if (!name) return ui.toast('נדרש שם צוות', 'error');
    save.disabled = true;
    await store.addTeam(state.dealId, name);
    closeModal();
    ui.toast('הצוות נוסף');
    render();
  });
  openModal({ title: 'צוות חדש', body, actions: [save, cancelBtn()], form: true });
}

function openProgressModal(record) {
  const snap = currentSnapshot();
  if (!snap) return;
  const body = ui.renderProgressForm(record, { snap });
  const save = btn(record ? 'שמור' : 'הוסף עדכון', { primary: true, iconName: 'check' });
  save.addEventListener('click', async () => {
    const f = Object.fromEntries(new FormData(body).entries());
    const hours = num(f.hours);
    if (!hours) return ui.toast('נדרשות שעות (אפשר גם שליליות לתיקון)', 'error');
    const [teamId = '', lineId = ''] = String(f.target || '').split('|');
    const line = lineId ? store.findLine(lineId) : null;
    // השם שבדוח נשאר עם הדיווח; הזנה ידנית שהועברה לשורה אחרת מקבלת את השם של השורה
    const own = record && (record.source !== 'manual' || record.lineId === lineId) ? record.person : '';
    const patch = {
      id: record?.id,
      dealId: state.dealId, teamId, lineId,
      roleId: line?.line.roleId || '', person: own || store.personNameOf(line?.line.personId) || record?.person || '',
      date: f.date, hours, note: f.note, source: record?.source || 'manual',
      fileName: record?.fileName || '', batchId: record?.batchId || '',
    };
    save.disabled = true;
    // דיווח ידני חדש נוסף על מה שכבר מוצג (כולל דוח שהגיע לפניו); דוח שיגיע אחריו לאותו חודש יחליף אותו
    if (record) await store.updateProgress(patch); else await store.addProgress({ ...patch, onTop: true });
    closeModal();
    ui.toast(record ? 'העדכון נשמר' : 'העדכון נוסף');
    render();
  });
  openModal({ title: record ? 'עריכת עדכון ביצוע' : 'עדכון ביצוע', body, actions: [save, cancelBtn()], form: true });
}

/** פריסת צוות לשורות לפי אנשים — לתמחור לפי אדם במקום לפי דרג */
function openSplitModal(teamId) {
  const snap = currentSnapshot();
  const team = store.getTeam(teamId);
  if (!snap || !team) return;
  const roles = store.rateCardFor(snap.deal).roles;
  const body = ui.renderSplitForm({ team, roles, people: store.peopleList() });
  const save = btn('צור שורות', { primary: true, iconName: 'check' });
  save.addEventListener('click', async () => {
    const rows = [...body.querySelectorAll('[data-person-row]')]
      .map((row) => ({
        personId: row.querySelector('[data-person-pick]').value,
        roleId: row.querySelector('[data-person-role]').value,
        rate: row.querySelector('[data-person-rate]').value,
      }))
      .filter((r) => r.personId);
    if (!rows.length) return ui.toast('לא נבחרו אנשי צוות', 'error');
    save.disabled = true;
    const n = await store.splitTeamByPeople(teamId, rows);
    closeModal();
    ui.toast(`${n} שורות נוספו לצוות`);
    render();
  });
  openModal({ title: `פריסה לפי אנשי צוות · ${team.name}`, body, actions: [save, cancelBtn()], wide: true, form: true, enter: false });
}

async function openAttachment(fileId) {
  try { await fileStore.openDocument(fileId); }
  catch (err) { ui.toast(err.message || 'הקובץ לא נמצא', 'error'); }
}

/* ============================================================
   בחירת קובץ
   ============================================================ */

const TABLE_FILES = '.xlsx,.xlsm,.csv,.tsv,.txt';
const REPORT_FILES = `${TABLE_FILES},.pdf`;   // רק בדוחות שעות ובחשבונות יש קריאה מ-PDF
let filePickCallback = null;
function pickFile(cb, accept = REPORT_FILES) {
  filePickCallback = cb;
  els.fileInput.value = '';
  els.fileInput.accept = accept;
  els.fileInput.click();
}

/* ============================================================
   קריאת קבצים לייבוא
   ============================================================ */

/** קריאת קובץ לטבלה: XLSX/CSV דרך xlsx.js, PDF דרך pdf-table.js */
async function readAnyTable(file) {
  if (isPdf(file)) return pdfToSheets(file);
  return readTabularFile(file);
}

function onImportChange(node) {
  if (!importCtx) return;
  const kind = node.dataset.imp;
  markImportTouched();

  // ---- דוח מצרפי: הגדרות משותפות ושיוך תיק→עסקה ----
  if (importCtx.mode === 'multi') return onMultiImportChange(node, kind);

  // ---- ייבוא דוח שעות למעקב ----
  if (importCtx.mode === 'progress') {
    if (kind === 'sheet') {
      importCtx.sheetIndex = Number(node.value);
      const hr = detectHeaderRow(importCtx.sheets[importCtx.sheetIndex].rows);
      importCtx.headerRow = hr < 0 ? 0 : hr;
      importCtx.mapping = guessMapping(importCtx.sheets[importCtx.sheetIndex].rows[importCtx.headerRow] || []);
      importCtx.peopleAlloc = {};
      syncProgressPeople();
    } else if (kind === 'headerRow') {
      importCtx.headerRow = Math.max(0, Number(node.value) - 1);
      importCtx.mapping = guessMapping(importCtx.sheets[importCtx.sheetIndex].rows[importCtx.headerRow] || []);
      importCtx.peopleAlloc = {};
      syncProgressPeople();
    } else if (kind === 'map') {
      const col = Number(node.dataset.col);
      for (const [k, v] of Object.entries(importCtx.mapping)) if (v === col) delete importCtx.mapping[k];
      if (node.value) importCtx.mapping[node.value] = col;
      syncProgressPeople();
    } else if (kind === 'cumulative') {
      importCtx.cumulative = node.value === '1';
    } else if (kind === 'sourceKind') {
      importCtx.sourceKind = node.value === 'invoice' ? 'invoice' : 'import';
    } else if (kind === 'overlap') {
      importCtx.overlap = node.value;
    } else if (kind === 'allocLine') {
      const key = node.dataset.personKey;
      const idx = Number(node.dataset.idx);
      const list = [...(importCtx.peopleAlloc[key] || [])];
      const [teamId, lineId] = String(node.value || '').split('|');
      if (!lineId) list.splice(idx, 1);
      else if (list[idx]) {
        // שורה שזה עתה קיבלה יעד מקבלת חלק שווה; שורה קיימת שומרת על האחוז שלה
        const pct = num(list[idx].pct) > 0 ? num(list[idx].pct) : round2(100 / Math.max(1, list.length));
        list[idx] = { ...list[idx], teamId, lineId, pct };
      } else list.push({ teamId, lineId, pct: 100 });
      importCtx.peopleAlloc[key] = balanceSplits(list, lineId ? idx : -1);
    } else if (kind === 'allocPct') {
      const key = node.dataset.personKey;
      const idx = Number(node.dataset.idx);
      const list = [...(importCtx.peopleAlloc[key] || [])];
      if (list[idx]) list[idx] = { ...list[idx], pct: Math.max(0, Math.min(100, num(node.value))) };
      importCtx.peopleAlloc[key] = balanceSplits(list, idx);
    } else if (kind === 'personTeamBulk') {
      assignPeopleToTeam(node.value);
    }
    return renderProgressImportModal();
  }
}

/**
 * הקמת איש צוות חדש מתוך מסך ייבוא דוח השעות — כשבדוח מופיע מישהו שאין לו שורת תקציב.
 * נפתח מעל מודאל הייבוא ומחזיר אליו (importCtx נשמר).
 */
function openNewMemberModal(key) {
  const snap = impSnap();
  if (!snap || !importCtx) return;
  const person = (importCtx.people || []).find((p) => p.key === key);
  if (!person) return;
  const roles = store.rateCardFor(snap.deal).roles;
  const body = ui.renderNewMemberForm({
    name: person.name, teams: snap.teams, roles,
    rateHint: person.rateHint || 0,
    teamId: (importCtx.peopleAlloc[key] || [])[0]?.teamId || snap.teams[0]?.id || '',
  });
  const save = btn('צור ושייך', { primary: true, iconName: 'check' });
  save.addEventListener('click', async () => {
    const f = formValues(body);
    const name = String(f.person || '').trim();
    if (!name) return ui.toast('נדרש שם', 'error');
    save.disabled = true;
    const created = await store.addTeamMember(f.teamId, {
      person: name, roleId: f.roleId, rate: f.rate, estHours: f.estHours,
    });
    save.disabled = false;
    if (!created) return ui.toast('יצירת איש הצוות נכשלה', 'error');
    rebuildSnapshots();   // השורה החדשה צריכה להופיע ברשימת השורות של מסך הייבוא
    const list = [...(importCtx.peopleAlloc[key] || [])].filter((sp) => sp.lineId);
    list.push({ teamId: created.teamId, lineId: created.lineId, pct: list.length ? round2(100 / (list.length + 1)) : 100 });
    importCtx.peopleAlloc[key] = balanceSplits(list, list.length - 1);
    markImportTouched();
    ui.toast(`${name} נוסף כאיש צוות`);
    renderProgressImportModal();
  });
  openModal({ title: `איש צוות חדש · ${person.name}`, body, actions: [save, cancelBtn('חזרה')], form: true, back: renderProgressImportModal });
}

/** תיקון אלוקציה בדיעבד: חלוקה מחדש של שעות שכבר דווחו */
function openAllocationModal(key) {
  const snap = currentSnapshot();
  if (!snap) return;
  const person = store.allocationBreakdown(state.dealId, snap).find((p) => p.key === key);
  if (!person) return;
  const stored = store.allocationsOf(state.dealId)[key] || [];
  const splits = stored.length ? stored : person.splits.map((sp) => ({ teamId: sp.teamId, lineId: sp.lineId, pct: sp.pct }));
  const scopes = [
    { id: 'all', label: `כל הדיווחים בעסקה · ${person.hours} שעות` },
    ...person.periods.map((b) => ({ id: `period:${b}`, label: `תקופת חיוב ${b}` })),
    ...person.batches.filter((b) => b.id).map((b) => ({ id: `batch:${b.id}`, label: `דוח: ${b.label}` })),
  ];
  const body = ui.renderAllocationForm({ person, splits, teams: snap.teams, scopes });

  const save = btn('החל אלוקציה', { primary: true, iconName: 'check' });
  save.addEventListener('click', async () => {
    const scope = body.querySelector('[name="scope"]')?.value || 'all';
    const list = [...body.querySelectorAll('[data-alloc-row]')].map((row) => {
      const [teamId = '', lineId = ''] = String(row.querySelector('[data-alloc-target]')?.value || '').split('|');
      return { teamId, lineId, pct: num(row.querySelector('[data-alloc-pct]')?.value) };
    });
    const clean = normalizeSplits(list);
    if (!clean.length) return ui.toast('בחר לפחות שורת תקציב אחת עם אחוז', 'error');
    if (!isFullSplit(clean)) return ui.toast(`סכום האחוזים הוא ${splitsTotal(clean)}% — צריך 100%`, 'error');
    save.disabled = true;
    const before = store.snapshotOf(state.dealId).actualHours;
    const res = await store.reallocatePerson({ dealId: state.dealId, key, splits: clean, scope });
    const after = store.snapshotOf(state.dealId).actualHours;
    closeModal();
    ui.toast([
      res.groups ? `${person.name}: ${fmtHours(res.hours)} שעות חולקו מחדש ב-${res.groups} דיווחים` : 'לא היה מה להעביר בהיקף שנבחר',
      // הדיווחים עברו לשורה שיש בה הזנה ידנית (או עזבו כזו), והקובץ מחליף אותה — הסך זז, ואומרים את זה
      after !== before ? `סך השעות בעסקה השתנה מ-${fmtHours(before)} ל-${fmtHours(after)}, כי דוח מחליף הזנה ידנית באותה שורה` : '',
    ].filter(Boolean).join('. '));
    render();
  });
  openModal({ title: `חלוקה בין צוותים · ${person.name}`, body, actions: [save, cancelBtn()], wide: true, form: true, enter: false });
}

/* ============================================================
   ייבוא דוח שעות למעקב השוטף
   ============================================================ */

/** גיליון לכל תיק: כשבגיליון עצמו לא מצוין תיק, ושמות הגיליונות הם של עסקאות שונות — קולטים את כולם יחד */
function prefersCombined(sheets, index) {
  const groupsOf = (i) => {
    const { rows } = sheets[i];
    const hr = Math.max(0, detectHeaderRow(rows));
    return splitByMatter(rows, hr, guessMapping(rows[hr] || [])).groups;
  };
  if (groupsOf(index).length) return false;
  const memory = store.getSetting('matterMap', {}) || {};
  const all = groupsOf(sheets.length - 1);
  const known = new Set(all.map((g) => matchGroupToDeal(g, store.cache.deals, memory)?.dealId).filter(Boolean));
  return state.view === 'deal' ? known.size >= 2 : all.length >= 2;
}

/** גיליונות נוספים עם שורות שעות שאינם בגיליון שנבחר — השעות שלהם לא ייקלטו, וזה חייב להיאמר */
function otherHourSheets({ sheets, sheetIndex }) {
  const now = sheets[sheetIndex];
  const inside = new Set(now.members || [sheetIndex]);
  return hourSheets(sheets).filter((s) => !s.sheet.combined && !inside.has(s.index)).map((s) => s.sheet.name);
}

async function startProgressImport(file) {
  let sheets;
  try { sheets = await readAnyTable(file); }
  catch (err) { return ui.toast(err.message || 'קריאת הקובץ נכשלה', 'error'); }

  // בקובץ עם כמה טבלאות (שער חשבון, נספח הוצאות) נבחרת זו שנראית כמו דוח שעות
  fillMergedCells(sheets);
  let sheetIndex = pickBestSheet(sheets);
  const combined = combineSheets(sheets, sheetIndex);
  if (combined) {
    sheets.push(combined);
    if (prefersCombined(sheets, sheetIndex)) sheetIndex = sheets.length - 1;
  }
  const detected = detectHeaderRow(sheets[sheetIndex].rows);
  const headerRow = detected < 0 ? 0 : detected;
  const base = {
    file, sheets, sheetIndex, headerRow,
    mapping: guessMapping(sheets[sheetIndex].rows[headerRow] || []),
    cumulative: false,
    sourceKind: 'import',   // דוח שעות | חשבון (מחליף את הדוח של אותה תקופת חיוב)
    overlap: 'skip',        // חפיפה עם דיווחים קודמים: skip | replace | add
  };

  // דוח מצרפי (כמה תיקים בקובץ אחד) נקלט לכל העסקאות יחד; מחוץ לעסקה — זה המסלול היחיד
  const inDeal = state.view === 'deal' && !!currentSnapshot();
  const split = splitByMatter(sheets[sheetIndex].rows, headerRow, base.mapping);
  if (split.groups.length >= 2 || (split.groups.length && !inDeal)) return startMultiImport(base);
  if (!inDeal) return ui.toast('בחר עסקה תחילה — או העלה דוח מצרפי עם עמודת תיק / כותרות תיק', 'error');
  // דוח של תיק אחד בתוך עסקה: התיק שבדוח קובע — לא העסקה שבמקרה פתוחה על המסך
  if (split.groups.length === 1) {
    const g = split.groups[0];
    const hit = matchGroupToDeal(g, store.cache.deals, store.getSetting('matterMap', {}) || {});
    if (hit && hit.dealId !== state.dealId) {
      const here = store.getDeal(state.dealId)?.name || 'העסקה הפתוחה';
      const there = store.getDeal(hit.dealId)?.name || '';
      return startMultiImport(base, `הדוח הוא של תיק "${g.label}", שזוהה כעסקה "${there}" — לא "${here}" שפתוחה עכשיו. השעות ייקלטו לעסקה שבטבלה; אפשר לשנות לפני הקליטה.`);
    }
    base.matter = { key: g.memKey, label: g.label, how: hit ? hit.how : '' };
  }
  startSingleImport(base);
}

function startSingleImport(base) {
  if (!currentSnapshot()?.teams.length) return ui.toast('צור צוותים בתקציב לפני ייבוא דוח', 'error');
  importCtx = {
    mode: 'progress', ...base,
    // אלוקציה לכל אדם: [{ teamId, lineId, pct }] — כמה יעדים = פיצול השעות ביניהם
    peopleTeams: {}, peopleAlloc: {},
  };
  syncProgressPeople();
  renderProgressImportModal();
}

/* ---------- דוח מצרפי: כמה עסקאות בקובץ אחד ---------- */

function startMultiImport(base, notice = '') {
  importCtx = { mode: 'multi', ...base, notice, matterMode: 'auto', parts: [], splitMode: 'none', unassigned: { rows: 0, hours: 0 } };
  rebuildParts();
  renderMultiImportModal();
}

/** מריץ פונקציה כשהחלק (תיק אחד מהדוח) הוא הקשר הייבוא הפעיל */
function withPart(part, fn) {
  const parent = importCtx;
  importCtx = part.ctx;
  try { return fn(); } finally { importCtx = parent; }
}

/** מפצל מחדש את הדוח לתיקים (אחרי שינוי גיליון / עמודת תיק), ושומר על הבחירות שכבר נעשו */
function rebuildParts() {
  const m = importCtx;
  const split = splitByMatter(m.sheets[m.sheetIndex].rows, m.headerRow, m.mapping, m.matterMode);
  m.splitMode = split.mode;
  m.unassigned = split.unassigned;
  const memory = store.getSetting('matterMap', {}) || {};
  const prev = new Map(m.parts.map((p) => [p.key, p]));
  m.parts = split.groups.map((g) => {
    const old = prev.get(g.key);
    let target = old ? old.target : undefined;
    let how = old ? old.how : '';
    if (target === undefined) {
      const hit = matchGroupToDeal(g, store.cache.deals, memory);
      target = hit?.dealId || '';
      how = hit?.how || '';
    }
    if (target && target !== 'skip' && !store.getDeal(target)) { target = ''; how = ''; }
    return { key: g.key, memKey: g.memKey, label: g.label, client: g.client, title: g.title, rows: g.rows, hours: g.hours, target, how, ctx: old?.ctx || null, stats: old?.done ? old.stats : null, done: old?.done || false };
  });
  for (const part of m.parts) preparePart(part);
}

/** בונה לחלק הקשר ייבוא משלו מול העסקה שנבחרה לו, ומשייך בו את האנשים */
function preparePart(part, { autoAssign = false } = {}) {
  const m = importCtx;
  if (part.done) return;   // כבר נקלט — ההקשר שלו נשאר כפי שנשמר
  if (!part.target || part.target === 'skip') { part.ctx = null; part.stats = null; return; }
  const same = part.ctx && part.ctx.dealId === part.target;
  part.ctx = {
    mode: 'progress', parent: m, part, dealId: part.target, bodyRows: part.rows,
    file: m.file, sheets: m.sheets, sheetIndex: m.sheetIndex, headerRow: m.headerRow,
    mapping: m.mapping,   // משותף לכל החלקים — תיקון מיפוי באחד חל על כולם
    cumulative: m.cumulative, sourceKind: m.sourceKind, overlap: m.overlap,
    peopleTeams: {}, peopleAlloc: same ? part.ctx.peopleAlloc : {}, batchId: same ? part.ctx.batchId : undefined,
  };
  withPart(part, () => {
    syncProgressPeople();
    // עסקה שזה עתה הוקמה: מי שלא זוהה מוצמד לצוות הראשון לפי הדרגה/התעריף שבדוח
    if (autoAssign) assignPeopleToTeam(impSnap()?.teams[0]?.id, { onlyMissing: true });
  });
  refreshPartStats(part);
}

/** כל התיקים שנקלטים לאותה עסקה מושווים יחד, ולכן שינוי באחד מחשב מחדש את כולם */
const refreshParts = () => importCtx.parts.forEach(refreshPartStats);

function refreshPartStats(part) {
  if (!part.ctx) { part.stats = null; return; }
  if (part.done) return;
  const m = part.ctx.parent;
  Object.assign(part.ctx, { cumulative: m.cumulative, sourceKind: m.sourceKind, overlap: m.overlap });
  withPart(part, () => {
    const res = progressPreview();
    const { list, replaces, orphans } = importPlan();
    const people = importCtx.people || [];
    part.stats = {
      people: people.length,
      missing: people.filter((p) => !(importCtx.peopleAlloc[p.key] || []).length).length,
      records: list.length,
      hours: round2(list.reduce((sum, r) => sum + num(r.hours), 0)),
      duplicates: res.duplicates || 0,
      charges: res.charges, absent: res.absent, orphans,
      replaced: replaces.length,
      dateOrder: res.dateOrder,
      warnings: ui.importWarnings(res, m.overlap),
      noTeams: !(impSnap()?.teams.length),
    };
  });
}

function onMultiImportChange(node, kind) {
  const m = importCtx;
  if (kind === 'sheet') {
    m.sheetIndex = Number(node.value);
    const hr = detectHeaderRow(m.sheets[m.sheetIndex].rows);
    m.headerRow = hr < 0 ? 0 : hr;
    // המיפוי משותף בהפניה לכל החלקים — מתעדכן במקום
    const next = guessMapping(m.sheets[m.sheetIndex].rows[m.headerRow] || []);
    for (const k of Object.keys(m.mapping)) delete m.mapping[k];
    Object.assign(m.mapping, next);
    m.matterMode = 'auto';
    m.parts = [];
    rebuildParts();
  } else if (kind === 'matterCol') {
    if (node.value.startsWith('col:')) {
      const col = Number(node.value.slice(4));
      for (const [k, v] of Object.entries(m.mapping)) if (v === col) delete m.mapping[k];
      m.mapping.matter = col;
      m.matterMode = 'column';
    } else {
      m.matterMode = node.value === 'header' ? 'header' : 'auto';
    }
    rebuildParts();
  } else if (kind === 'matterTarget') {
    const part = m.parts.find((p) => p.key === node.dataset.key);
    if (!part) return;
    if (node.value === 'new') return openMatterDealModal(part);
    part.target = node.value;
    part.how = node.value && node.value !== 'skip' ? 'manual' : '';
    preparePart(part);
    refreshParts();
  } else if (kind === 'cumulative' || kind === 'sourceKind' || kind === 'overlap') {
    if (kind === 'cumulative') m.cumulative = node.value === '1';
    else if (kind === 'sourceKind') m.sourceKind = node.value === 'invoice' ? 'invoice' : 'import';
    else m.overlap = node.value;
    refreshParts();
  } else return;
  renderMultiImportModal();
}

/** הקמת עסקה חדשה לתיק שלא זוהה — מתוך מסך הדוח המצרפי, וחזרה אליו */
function openMatterDealModal(part) {
  const guess = parseMatterLabel(part.title || part.label);
  const body = ui.renderMatterDealForm({ label: part.label, name: guess.name, code: guess.code, client: part.client });
  const save = btn('הקם ושייך', { primary: true, iconName: 'check' });
  save.addEventListener('click', async () => {
    const f = formValues(body);
    const name = String(f.name || '').trim();
    if (!name) return ui.toast('נדרש שם לעסקה', 'error');
    save.disabled = true;
    const deal = await store.createDeal({ name, code: String(f.code || '').trim(), client: String(f.client || '').trim() });
    rebuildSnapshots();
    part.target = deal.id;
    part.how = 'new';
    preparePart(part, { autoAssign: true });
    refreshParts();
    ui.toast(`העסקה "${name}" הוקמה`);
    renderMultiImportModal();
    render();
  });
  openModal({ title: `עסקה חדשה · ${part.label}`, body, actions: [save, cancelBtn('חזרה')], form: true, back: renderMultiImportModal });
}

/** פותח את מסך שיוך האנשים של תיק אחד מתוך הדוח המצרפי */
function openPartPeople(key) {
  const part = importCtx?.mode === 'multi' ? importCtx.parts.find((p) => p.key === key) : null;
  if (!part?.ctx) return;
  importCtx = part.ctx;
  renderProgressImportModal();
}

/** קובץ אקסל נפרד לתיק: שורת הכותרות + השורות של התיק בלבד — נשמר בתיקיית העסקה */
async function matterFile(m, part) {
  const header = m.sheets[m.sheetIndex].rows[m.headerRow] || [];
  const width = Math.max(header.length, ...part.rows.map((r) => r.length));
  const cols = Array.from({ length: width }, (_, i) => i);
  const blob = await buildWorkbook([{
    name: 'דוח',
    blocks: [{
      t: 'table',
      head: cols.map((i) => String(header[i] ?? '')),
      fmt: cols.map(() => 'text'),
      rows: part.rows.map((r) => cols.map((i) => r[i] ?? '')),
    }],
  }]);
  const base = m.file.name.replace(/\.[^.]+$/, '');
  const safe = part.label.replace(/[\\/:*?"<>|]/g, '-').replace(/\s+/g, ' ').trim().slice(0, 60);
  return new File([blob], `${base} — ${safe}.xlsx`, { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
}

function renderMultiImportModal() {
  const m = importCtx;
  m.confirmedPartial = false;   // כל שינוי במסך מאפס את אישור הקליטה החלקית
  const header = m.sheets[m.sheetIndex].rows[m.headerRow] || [];
  const body = ui.renderMultiImportPreview({
    sheets: m.sheets, sheetIndex: m.sheetIndex, header, mapping: m.mapping,
    matterMode: m.matterMode, splitMode: m.splitMode, parts: m.parts, unassigned: m.unassigned,
    deals: store.cache.deals, cumulative: m.cumulative, sourceKind: m.sourceKind, overlap: m.overlap,
    message: m.notice || '', otherSheets: otherHourSheets(m),
  });
  const ready = m.parts.filter((p) => p.ctx && !p.done && p.stats?.records);
  const deals = new Set(ready.map((p) => p.target)).size;
  const save = btn(deals ? `קלוט ל${deals === 1 ? 'עסקה אחת' : `-${deals} עסקאות`}` : 'קלוט', { primary: true, iconName: 'check' });
  const block = multiBlocker(m, ready);
  if (block) save.disabled = true;
  save.addEventListener('click', async () => {
    if (!ready.length) return ui.toast('אין תיק עם שורות לקליטה — שייך תיקים לעסקאות', 'error');
    // קליטה חלקית דורשת לחיצה שנייה — כדי שתיק או אדם שלא שויכו לא ייעלמו בשקט
    const open = m.parts.filter((p) => !p.target).length;
    const sumOf = (f) => ready.reduce((sum, p) => sum + f(p.stats), 0);
    const lost = m.parts.reduce((sum, p) => sum + (p.done ? 0 : p.stats?.missing || 0), 0);
    const nameless = sumOf((st) => st.charges.nameless.rows);
    const changed = m.cumulative || m.overlap !== 'skip' ? 0 : sumOf((st) => st.charges.changed.rows);
    const gaps = [
      open ? `${open} תיקים ללא עסקה` : '', lost ? `${lost} אנשים ללא שיוך` : '',
      m.unassigned.rows ? `${m.unassigned.rows} שורות בלי תיק` : '', nameless ? `${nameless} שורות בלי שם` : '',
      changed ? `${changed} שורות ששעותיהן שונות ממה שדווח` : '',
    ].filter(Boolean);
    if (gaps.length && !m.confirmedPartial) {
      m.confirmedPartial = true;
      return ui.toast(`לא ייקלטו: ${gaps.join(', ')}. לחץ שוב כדי לקלוט את השאר`, 'error');
    }
    const remember = els.modalBody.querySelector('[data-imp="rememberPeople"]')?.checked ?? true;
    save.disabled = true;
    let added = 0, orphans = 0, dupes = 0, replaced = 0, held = 0;
    // ההשוואה נקבעת לכל התיקים לפני השמירה הראשונה: תיק שכבר נשמר לא משנה את התוצאה של הבא אחריו
    refreshParts();
    const notes = new Set();
    const failed = [];
    for (const part of ready) {
      // כל תיק נקלט בפני עצמו: תקלה באחד לא עוצרת את האחרים, ומה שנקלט לא נקלט שוב בניסיון חוזר
      try {
        importCtx = part.ctx;
        part.ctx.saveFile = await matterFile(m, part);
        const res = await commitProgressImport({ remember });
        part.done = true;
        added += res.added; orphans += res.orphans; dupes += res.skippedDupes; held += res.held; replaced += res.replaced;
        res.notes.forEach((n) => notes.add(n));
      } catch (err) {
        console.error('קליטת תיק נכשלה', part.label, err);
        failed.push({ label: part.label, reason: err?.message || String(err) });
      } finally { importCtx = m; }
    }
    // שיוך תיק→עסקה נזכר: בדוח הבא אותו שם תיק יזוהה לבד
    const map = { ...(store.getSetting('matterMap', {}) || {}) };
    for (const part of m.parts) if (part.ctx) map[part.memKey] = part.target;
    await store.setSetting('matterMap', map).catch((err) => console.error('שיוך התיקים לא נשמר', err));
    if (failed.length) {
      const ok = ready.length - failed.length;
      m.notice = `${ok ? (ok === 1 ? 'תיק אחד נקלט. ' : `${ok} תיקים נקלטו. `) : ''}לא נקלטו: ${failed.map((x) => `"${x.label}"`).join(', ')} (${failed[0].reason}). אפשר לנסות שוב — מה שכבר נקלט לא ייקלט פעם שנייה.`;
      render();
      return renderMultiImportModal();
    }
    closeModal();
    const extra = [
      orphans ? `${orphans} ללא שיוך` : '',
      dupes ? `${dupes} כפילויות דולגו` : '',
      held ? `${held} שורות ששעותיהן השתנו לא עודכנו` : '',
      replaced ? `${replaced} דיווחים קודמים הוחלפו` : '',
      m.unassigned.rows ? `${m.unassigned.rows} שורות בלי תיק לא נקלטו` : '',
      ...notes,
    ].filter(Boolean).join(' · ');
    ui.toast(`${added} עדכונים נקלטו ל${deals === 1 ? 'עסקה אחת' : `-${deals} עסקאות`}${extra ? ` · ${extra}` : ''}`);
    render();
  });
  const actions = [block, save].filter(Boolean);
  if (state.view === 'deal' && currentSnapshot()) {
    const single = btn('זה דוח של עסקה אחת');
    single.title = `קליטת כל הדוח ל"${currentSnapshot().deal.name}"`;
    single.addEventListener('click', () => {
      const { file, sheets, sheetIndex, headerRow, mapping, cumulative, sourceKind, overlap } = m;
      startSingleImport({ file, sheets, sheetIndex, headerRow, mapping, cumulative, sourceKind, overlap });
    });
    actions.push(single);
  }
  actions.push(cancelBtn());
  openModal({ title: `${m.parts.length > 1 ? 'ייבוא דוח מצרפי' : 'ייבוא דוח'} · ${m.file.name}`, body, actions, wide: true });
}

/** מה מונע את קליטת הדוח המצרפי — מוצג ליד הכפתור. ready — התיקים שיש בהם מה לקלוט */
function multiBlocker(m, ready) {
  if (!ready.length && !m.cumulative && m.overlap === 'skip' && m.parts.some((p) => !p.done && p.stats?.charges.changed.rows)) {
    return blockNote('אין בדוח חיובים חדשים, אבל יש חיובים ששעותיהם השתנו.', updateFix(renderMultiImportModal, refreshParts));
  }
  if (!ready.length && m.parts.some((p) => p.stats?.duplicates)) {
    return blockNote('כל השורות שבדוח כבר דווחו, ולכן אין מה לקלוט. דוח מתוקן לאותה תקופה? בחר "החלף" בשדה "שורות שכבר דווחו בעבר".');
  }
  if (!m.cumulative) return null;
  // דוח מצטבר נרשם כהפרש מול מה שכבר דווח בעסקה, ולכן שני תיקים לאותה עסקה היו מקזזים זה את זה
  const count = new Map();
  for (const p of m.parts) if (p.ctx) count.set(p.target, (count.get(p.target) || 0) + 1);
  const twice = [...count].filter(([, n]) => n > 1).map(([id]) => `"${store.getDeal(id)?.name || ''}"`);
  return twice.length
    ? blockNote(`בדוח מצטבר אפשר לקלוט תיק אחד לכל עסקה, וכאן כמה תיקים משויכים ל${twice.join(', ')}. אפשר לבחור "דלג" באחד מהם, או לקלוט אותו בנפרד כ"שעות לתקופה".`)
    : null;
}

/**
 * שומר על סכום 100% אחרי שינוי ידני: השארית מתחלקת בין שאר היעדים.
 * היעד שהמשתמש נגע בו (`fixed`) לא זז — הוא מה שהוא התכוון אליו.
 */
function balanceSplits(list, fixed = -1) {
  const clean = (list || []).filter((sp) => sp && sp.lineId);
  if (clean.length <= 1) return clean.map((sp) => ({ ...sp, pct: 100 }));
  const rest = clean.filter((_, i) => i !== fixed);
  const fixedPct = fixed >= 0 && clean[fixed] ? Math.max(0, Math.min(100, num(clean[fixed].pct))) : 0;
  const left = round2(100 - fixedPct);
  const restSum = rest.reduce((s2, sp) => s2 + num(sp.pct), 0);
  return clean.map((sp, i) => {
    if (i === fixed) return { ...sp, pct: fixedPct };
    const share = restSum > 0 ? (num(sp.pct) / restSum) * left : left / rest.length;
    return { ...sp, pct: round2(share) };
  });
}

/** האלוקציה של אדם במסך הייבוא, אחרי שינוי — מרכז אחד לעדכון ורינדור */
function setImportAlloc(key, list, fixed = -1) {
  importCtx.peopleAlloc[key] = balanceSplits(list, fixed);
  markImportTouched();
  renderProgressImportModal();
}

/** מזהה את האנשים בדוח ובונה לכל אחד אלוקציה לשורות התקציב (לפי מה שנשמר, שם, דרגה או תעריף) */
function syncProgressPeople() {
  importCtx.people = collectPeople(impRows(), importCtx.mapping);
  // הזהות נקבעת לפי ספריית האנשים (כולל כתיבים נוספים) — כמו בחישוב השעות
  const keyOf = store.personKeyer();
  const memory = store.getPeopleMemory();
  const rememberedAlloc = store.peopleAllocFor(impDealId());   // key → [{teamId, roleName, pct}]
  const dealAlloc = store.allocationsOf(impDealId());          // key → [{teamId, lineId, pct}]
  const norm = (v) => String(v || '').trim().toLowerCase();

  const lines = impSnap().teams.flatMap((t) => t.lines.map((l) => ({
    teamId: t.id, lineId: l.id, roleId: l.roleId, roleName: l.roleName, rate: num(l.rate), person: l.personName, key: keyOf(l.personName),
  })));
  const validLine = new Set(lines.map((l) => l.lineId));
  const lineKeys = new Map();          // מפתח אדם → השורה שעל שמו
  for (const l of lines) if (l.key && !lineKeys.has(l.key)) lineKeys.set(l.key, l);

  /** השורה המתאימה לאדם בתוך צוות מסוים: לפי שמו, לפי הדרגה, ואז לפי התעריף שבדוח */
  const lineInTeam = (teamId, p, me, roleName) => {
    const pool = lines.filter((l) => l.teamId === teamId);
    if (!pool.length) return null;
    const hitKey = fuzzyPersonMatch(me, pool.map((l) => l.key).filter(Boolean))?.key || '';
    const byPerson = hitKey ? pool.find((l) => l.key === hitKey) : null;
    const want = roleName || p.roleHint || '';
    const byRole = want ? pool.find((l) => norm(l.roleName) === norm(want)) : null;
    let byRate = null;
    if (p.rateHint > 0) {
      const near = pool.filter((l) => l.rate > 0 && Math.abs(l.rate - p.rateHint) <= Math.max(1, l.rate * 0.02));
      if (near.length === 1) [byRate] = near;
    }
    return byPerson || byRole || byRate || null;
  };

  const next = {};
  const matches = {};
  for (const p of importCtx.people) {
    if ((importCtx.peopleAlloc[p.key] || []).length) {
      next[p.key] = importCtx.peopleAlloc[p.key];
      matches[p.key] = importCtx.peopleMatch?.[p.key] || '';
      continue;
    }
    const me = keyOf(p.name);

    // 0) אלוקציה שכבר נקבעה בעסקה הזו (כולל תיקון בדיעבד) — היא הקובעת
    const ownKey = fuzzyPersonMatch(me, Object.keys(dealAlloc))?.key || '';
    const own = normalizeSplits((dealAlloc[ownKey] || []).filter((sp) => validLine.has(sp.lineId)));
    if (own.length) {
      next[p.key] = own;
      matches[p.key] = own.length > 1 ? `לפי האלוקציה שנקבעה בעסקה (${own.map((x) => `${round2(x.pct)}%`).join(' / ')})` : '';
      continue;
    }

    // 1) אלוקציה זכורה בין כמה צוותים (מייבוא קודם או מעסקה אחרת)
    const memKey = fuzzyPersonMatch(me, Object.keys(memory))?.key || '';
    const remembered = rememberedAlloc[memKey] || [];
    if (remembered.length > 1) {
      const resolved = normalizeSplits(remembered.map((r) => {
        const line = lineInTeam(r.teamId, p, me, r.roleName);
        return line ? { teamId: r.teamId, lineId: line.lineId, roleId: line.roleId, pct: r.pct } : null;
      }).filter(Boolean));
      if (resolved.length) {
        next[p.key] = resolved;
        matches[p.key] = `לפי האלוקציה הזכורה (${resolved.map((x) => `${round2(x.pct)}%`).join(' / ')})`;
        continue;
      }
    }

    // 2) שורה שנושאת את שמו — כולל וריאציות כתיב ("עו"ד דנה כהן" / "כהן, דנה" / "ד. כהן")
    const byName = lineKeys.get(fuzzyPersonMatch(me, [...lineKeys.keys()])?.key) || null;
    // 3) הצוות הזכור, ובתוכו הדרגה שנרשמה לו או הדרגה/התעריף שבדוח
    const teamId = remembered[0]?.teamId || '';
    const roleName = memory[memKey]?.roleName || '';
    const hit = byName || (teamId ? lineInTeam(teamId, p, me, roleName) : null);

    next[p.key] = hit ? [{ teamId: hit.teamId, lineId: hit.lineId, roleId: hit.roleId, pct: 100 }] : [];
    if (byName) matches[p.key] = personKey(byName.person) === p.key ? '' : `זוהה כ"${byName.person}"`;
    else if (hit) matches[p.key] = `לפי ${roleName || p.roleHint ? 'הדרגה' : 'התעריף'} והצוות הזכור`;
    else {
      // כתיב שמתאים לכמה אנשים לא מנוחש
      const maybe = personCandidates(me, [...lineKeys.keys()]).map((k) => lineKeys.get(k).person);
      matches[p.key] = maybe.length > 1 ? `מתאים לכמה אנשים: ${maybe.join(' · ')} — יש לבחור` : '';
    }
  }
  importCtx.peopleAlloc = next;
  importCtx.peopleMatch = matches;
}

/** שיוך מהיר של כל האנשים בדוח לצוות אחד: לפי שורה על שמם, ואם אין — לפי הדרגה שבדוח */
function assignPeopleToTeam(teamId, { onlyMissing = false } = {}) {
  if (!teamId) return;
  // דרך ה-snapshot ולא ה-store: רק שם לשורה יש `rate` אפקטיבי (תעריפון + דריסה)
  const team = impSnap()?.teams.find((t) => t.id === teamId);
  if (!team) return;
  const norm = (v) => String(v || '').trim().toLowerCase();
  const keyOf = store.personKeyer();
  const keys = team.lines.map((l) => keyOf(l.personName)).filter(Boolean);
  for (const p of importCtx.people || []) {
    if (onlyMissing && (importCtx.peopleAlloc[p.key] || []).length) continue;
    const hitKey = fuzzyPersonMatch(keyOf(p.name), keys)?.key || '';
    const byPerson = hitKey ? team.lines.find((l) => keyOf(l.personName) === hitKey) : null;
    const byRole = p.roleHint ? team.lines.find((l) => norm(l.roleName) === norm(p.roleHint)) : null;
    // אין דרגה בדוח? התעריף מזהה אותה. תעריף שלא קיים בתעריפון → הדרגה הקרובה ביותר.
    const rated = p.rateHint > 0 ? team.lines.filter((l) => num(l.rate) > 0) : [];
    const byRate = rated.length
      ? rated.reduce((best, l) => (Math.abs(num(l.rate) - p.rateHint) < Math.abs(num(best.rate) - p.rateHint) ? l : best))
      : null;
    const hit = byPerson || byRole || byRate || team.lines[0];
    if (hit) importCtx.peopleAlloc[p.key] = [{ teamId: team.id, lineId: hit.id, roleId: hit.roleId, pct: 100 }];
  }
}

/** כפתור "עדכן" ליד הודעת חסימה: עובר למצב שבו חיוב ששעותיו השתנו מחליף את הקודם */
function updateFix(rerender, recalc = () => {}) {
  const fix = btn('עדכן את השעות לפי הקובץ');
  fix.addEventListener('click', () => { importCtx.overlap = 'update'; markImportTouched(); recalc(); rerender(); });
  return fix;
}

/** דיווחי העסקה שמולם נבדק הקובץ — בלי מה שכבר נקלט מאותו דוח מצרפי (שני תיקים יכולים להיקלט לאותה עסקה) */
function priorProgress() {
  const own = new Set((importCtx.parent?.parts || []).map((p) => p.ctx?.batchId).filter(Boolean));
  return store.progressOf(impDealId()).filter((p) => !own.has(p.batchId));
}

function progressPreview() {
  const { mapping, cumulative, peopleAlloc, file } = importCtx;
  const source = importCtx.sourceKind || 'import';
  // כל התיקים בקובץ שנקלטים לאותה עסקה — ההשוואה מול הקיים נעשית עליהם יחד
  const { part, parent } = importCtx;
  const siblings = part ? parent.parts.filter((p) => p.target === part.target).flatMap((p) => p.rows) : null;
  const names = mapping.personName === undefined ? [] : (siblings || impRows()).map((r) => r[mapping.personName]);
  const who = identityAmong([
    ...names, ...priorProgress().map((p) => p.person), ...(impSnap()?.teams || []).flatMap((t) => t.lines.map((l) => l.personName)),
  ], store.personKeyer());
  importCtx.who = who;
  // דוח מצטבר: ההפרש נמדד מול מה שנספר לאותו אדם באותה שורה מקבצים קודמים. הזנה ידנית אינה
  // חלק מהבסיס — הדוח מחליף אותה
  const live = cumulative ? store.snapshotOf(impDealId()).execution.filter((r) => !r.superseded) : [];
  const onLine = (lineId, person, manual) => {
    const recs = live.filter((r) => r.lineId === lineId && (r.source === 'manual') === manual);
    const hit = fuzzyPersonMatch(who(person), recs.map((r) => who(r.person)))?.key;
    return recs.filter((r) => who(r.person) === hit || (manual && !r.person));
  };
  const sumOf = (recs) => round2(recs.reduce((s, r) => s + num(r.hours), 0));
  // אלוקציה: אותו אדם יכול להתחלק בין כמה שורות תקציב, ולכן מוחזר מערך יעדים
  const resolve = (person) => (peopleAlloc[personKey(person)] || []).map((sp) => ({
    teamId: sp.teamId, lineId: sp.lineId,
    roleId: store.findLine(sp.lineId)?.line.roleId || sp.roleId || '',
    pct: sp.pct,
  }));
  const res = rowsToProgress(impRows(), mapping, {
    dealId: impDealId(), resolve, cumulative, source, who, siblings,
    elsewhere: (lineIds, person) => sumOf(live.filter((r) => r.source !== 'manual' && !lineIds.includes(r.lineId) && who(r.person) === who(person))),
    currentFor: (lineId, person) => sumOf(onLine(lineId, person, false)),
    manualFor: (lineId, person) => sumOf(onLine(lineId, person, true)),
    // כפילות היא מסמך מאותו סוג. בין הסוגים אין כפילות אלא החלפה: דוח מחליף הזנה ידנית, וחשבון מחליף דוח
    existing: priorProgress().filter((p) => p.source === source),
    // סדר יום/חודש נקבע לפי הקובץ כולו, גם כשנקלט ממנו תיק אחד
    orderRows: importCtx.sheets[importCtx.sheetIndex].rows,
    fileName: file.name, batchId: importCtx.batchId || (importCtx.batchId = uid('bat')),
  });
  importCtx.records = res.records;
  return res;
}

/** מה ייקלט מהתצוגה המקדימה, מה ידולג, ואילו דיווחים קודמים יוחלפו */
function importPlan() {
  const { records = [], cumulative, overlap = 'skip' } = importCtx;
  const assigned = records.filter((r) => r.lineId || r.teamId);
  const mode = cumulative ? 'add' : overlap;
  // skip — רק חדשים · update — גם מה ששעותיו השתנו, במקום הקודם · replace — כל הקובץ במקום הקודם · add — הכל
  const list = assigned.filter((r) => (mode === 'skip' ? !r.duplicate && !r.changed : mode === 'update' ? !r.duplicate : true));
  const prior = priorProgress();
  const pool = new Set(prior);
  const outdated = new Set(list.filter((r) => r.changed).flatMap((r) => r.matchIds));
  return {
    assigned, list,
    orphans: records.length - assigned.length,
    skippedDupes: mode === 'skip' || mode === 'update' ? assigned.filter((r) => r.duplicate).length : 0,
    held: mode === 'skip' ? assigned.filter((r) => r.changed).length : 0,
    replaces: mode === 'update' ? prior.filter((p) => outdated.has(p.id))
      : mode === 'replace' ? store.replacedByImport(impDealId(), list, importCtx.who).filter((p) => pool.has(p)) : [],
  };
}

/**
 * כותב את הייבוא שבהקשר הפעיל: חפיפה, זיכרון שיוכים, אלוקציה, שמירת הקובץ והדיווחים.
 * משותף לייבוא לעסקה אחת ולכל חלק בדוח מצרפי.
 */
async function commitProgressImport({ remember = true } = {}) {
  const dealId = impDealId();
  const step = (name) => { importCtx.step = name; };
  const { list, orphans, skippedDupes, held, replaces } = importPlan();
  const notes = [];
  if (!list.length) return { added: 0, orphans, skippedDupes, held, replaced: 0, notes };

  // 1) הנתונים עצמם — ראשונים. כל השאר (זיכרון שיוכים, עותק הקובץ) משני להם,
  //    ואסור שתקלה או המתנה שם (למשל בקשת הרשאה לתיקייה) תעכב את הקליטה.
  const fileId = uid('file');
  for (const r of list) r.fileId = fileId;
  step('שמירת הדיווחים');
  await store.addProgressMany(list, { replaces });

  // 2) זיכרון השיוך לייבוא הבא + האלוקציה ברמת העסקה (לתיקון בדיעבד). הדיווחים כבר נשמרו,
  //    ולכן תקלה כאן לא נחשבת כישלון של הקליטה — ניסיון חוזר היה סופר אותם פעמיים
  step('שמירת השיוכים');
  try {
    if (remember) {
      const teamName = new Map(store.teamsOf(dealId).map((t) => [t.id, t.name]));
      await store.rememberPeopleTeams((importCtx.people || []).map((p) => {
        const splits = (importCtx.peopleAlloc[p.key] || []).map((sp) => ({
          teamName: teamName.get(sp.teamId) || '',
          roleName: store.findLine(sp.lineId)?.line.roleName || '',
          pct: sp.pct,
        })).filter((sp) => sp.teamName);
        return { key: p.key, name: p.name, teamName: splits[0]?.teamName || '', roleName: splits[0]?.roleName || '', splits };
      }));
    }
    for (const p of importCtx.people || []) {
      await store.setAllocation(dealId, p.key, importCtx.peopleAlloc[p.key] || []);
    }
  } catch (err) {
    console.error('שמירת השיוכים נכשלה', err);
    notes.push('השיוך לא נשמר לייבוא הבא');
  }

  // 3) עותק קובץ הדוח בתיקיית העסקה (או בתוך המערכת). בדוח מצרפי — הקובץ המפוצל של התיק.
  //    הכתיבה לתיקייה יכולה להמתין לאישור הרשאה של הדפדפן או לתיקיית ענן איטית —
  //    לכן לא מחכים לה יותר מכמה שניות; היא ממשיכה ברקע ונרשמת באותו מזהה.
  step('שמירת קובץ הדוח');
  const saving = fileStore.saveDocument(importCtx.saveFile || importCtx.file, store.getDeal(dealId),
    { kind: importCtx.sourceKind === 'invoice' ? 'invoice' : 'report', id: fileId, ask: false })
    .catch((err) => ({ fallbackReason: err?.message || 'שמירת הקובץ נכשלה' }));
  const doc = await Promise.race([saving, new Promise((res) => setTimeout(() => res({ pending: true }), 6000))]);
  step('');
  if (doc?.pending) notes.push('שמירת עותק הקובץ בתיקייה עדיין מתבצעת (ייתכן שהדפדפן מבקש אישור גישה)');
  else if (doc?.fallbackReason) notes.push(`קובץ הדוח: ${doc.fallbackReason}`);
  return { added: list.length, orphans, skippedDupes, held, replaced: replaces.length, notes };
}

/**
 * למה אין מה לקלוט (אם אין) — מוצג ליד כפתור השמירה, עם תיקון בלחיצה כשיש כזה.
 * בלי זה הכפתור "נלחץ" ושום דבר לא קורה, והסיבה קבורה בתחתית התצוגה המקדימה.
 */
function importBlocker(res) {
  const records = res.records || [];
  const { assigned, list, held } = importPlan();
  if (list.length) return null;

  let text, fix = null;
  if (!records.length) {
    text = importCtx.cumulative
      ? 'הדוח המצטבר זהה למה שכבר דווח — אין הפרש לקלוט.'
      : 'לא זוהו בדוח שורות עם שעות — בדוק בסעיף "עמודות" איזו עמודה היא "שעות", ואת שורת הכותרות.';
  } else if (!assigned.length) {
    const n = (importCtx.people || []).length;
    text = `${n === 1 ? 'האדם שבדוח לא שויך' : `אף אחד מ-${n} האנשים שבדוח לא שויך`} לשורת תקציב — שייך בסעיף "שיוך לשורות התקציב" (או "שיוך מהיר של כולם לצוות").`;
  } else if (held) {
    text = 'אין בדוח חיובים חדשים, אבל יש חיובים ששעותיהם השתנו.';
    fix = updateFix(renderProgressImportModal);
  } else {
    text = `כל ${assigned.length} השורות כבר דווחו בעבר (אותו אדם, תאריך ושעות), ולכן ידולגו.`;
    fix = btn('החלף את הדיווחים הקודמים');
    fix.title = 'מה שיובא קודם לאותם אנשים ולאותה תקופה, מאותו סוג מסמך, יוחלף בתוכן הקובץ הזה';
    fix.addEventListener('click', () => { importCtx.overlap = 'replace'; markImportTouched(); renderProgressImportModal(); });
  }
  return blockNote(text, fix);
}

/** הודעה ליד כפתור שמירה חסום: למה אי אפשר, ואם יש — תיקון בלחיצה */
const blockNote = (text, fix = null) => ui.el('div', { class: 'imp-block', role: 'alert' }, [ui.el('span', { text }), fix]);

function renderProgressImportModal() {
  const snap = impSnap();
  const res = progressPreview();
  const sub = importCtx.parent || null;   // חלק מדוח מצרפי: רק שיוך האנשים, בלי שמירה
  const sourceKind = importCtx.sourceKind || 'import';
  const periodsOf = (source) => new Set(priorProgress().filter((p) => p.source === source).map((p) => p.billPeriod));
  const [same, billed] = [periodsOf(sourceKind), sourceKind === 'import' ? periodsOf('invoice') : new Set()];
  const body = ui.renderProgressImportPreview({
    sheets: importCtx.sheets, sheetIndex: importCtx.sheetIndex, headerRow: importCtx.headerRow,
    mapping: importCtx.mapping, people: importCtx.people, peopleAlloc: importCtx.peopleAlloc,
    cumulative: importCtx.cumulative, sourceKind, teams: snap.teams, res, plan: importPlan(),
    overlap: importCtx.overlap || 'skip',
    knownPeriods: res.billPeriods.filter((b) => same.has(b)),
    billedPeriods: res.billPeriods.filter((b) => billed.has(b)),
    peopleMatch: importCtx.peopleMatch || {},
    sub: !!sub,
    otherSheets: sub ? [] : otherHourSheets(importCtx),
    matter: sub ? null : importCtx.matter || null, dealName: snap.deal.name,
  });

  if (sub) {
    const back = btn('אישור וחזרה לדוח', { primary: true, iconName: 'check' });
    back.addEventListener('click', () => {
      importCtx = sub;
      // תיקון מיפוי עמודות באחד החלקים חל על כל הדוח
      rebuildParts();
      renderMultiImportModal();
    });
    return openModal({ title: `שיוך אנשים · ${importCtx.part.label} ← ${snap.deal.name}`, body, actions: [back], wide: true });
  }

  const save = btn('הוסף למעקב', { primary: true, iconName: 'check' });
  const block = importBlocker(res);
  if (block) save.disabled = true;
  save.addEventListener('click', async () => {
    const remember = els.modalBody.querySelector('[data-imp="rememberPeople"]')?.checked ?? true;
    let res2;
    save.disabled = true;
    const ctx = importCtx;
    // שומר: אם משהו נתקע — אומרים איפה, במקום כפתור שנלחץ ושום דבר לא קורה
    const watchdog = setTimeout(() => {
      if (els.modal.open && importCtx === ctx) ui.toast(`הקליטה עדיין רצה — בשלב: ${ctx.step || 'הכנה'}`, 'error');
    }, 9000);
    try { res2 = await commitProgressImport({ remember }); }
    catch (err) {
      // בלי זה כישלון בשמירה נבלע: החלון נשאר פתוח ושום דבר לא קורה
      console.error('ייבוא דוח נכשל', err);
      save.disabled = false;
      return ui.toast(`השמירה נכשלה (${ctx.step || 'הכנה'}) — ${err?.message || err}`, 'error');
    } finally { clearTimeout(watchdog); }
    save.disabled = false;
    // אין מה לקלוט: החלון נשאר פתוח, וההודעה אומרת למה — כפילות של דוח שכבר נקלט ≠ אנשים בלי שיוך
    if (!res2.added) {
      if (res2.skippedDupes) {
        return ui.toast(`כל ${res2.skippedDupes} השורות כבר דווחו בעבר ולכן דולגו. דוח מתוקן לאותה תקופה? בחר "החלף" בשדה "שורות שכבר דווחו בעבר"`, 'error');
      }
      return ui.toast(res2.orphans ? `${res2.orphans} שורות לא שויכו — שייך את האנשים לשורות התקציב (סעיף 3)` : 'לא נמצאו בדוח שורות עם שעות', 'error');
    }
    // תיק שלא זוהה ונקלט לעסקה הזו — נזכר, כדי שבפעם הבאה ייזוהה (וגם מעסקה אחרת יופנה לכאן)
    if (ctx.matter && ctx.matter.how !== 'memory' && ctx.matter.how !== 'code') {
      const map = { ...(store.getSetting('matterMap', {}) || {}), [ctx.matter.key]: impDealId() };
      await store.setSetting('matterMap', map);
    }
    closeModal();
    const extra = [
      res2.orphans ? `${res2.orphans} ללא שיוך` : '',
      res2.skippedDupes ? `${res2.skippedDupes} כפילויות דולגו` : '',
      res2.held ? `${res2.held} שורות ששעותיהן השתנו לא עודכנו` : '',
      res2.replaced ? `${res2.replaced} דיווחים קודמים הוחלפו` : '',
      ...res2.notes,
    ].filter(Boolean).join(' · ');
    ui.toast(`${res2.added} עדכונים נוספו למעקב${extra ? ` · ${extra}` : ''}`);
    state.tab = 'reports';
    localStorage.setItem(LS.tab, 'reports');
    render();
  });
  openModal({ title: `ייבוא דוח שעות ← ${snap.deal.name} · ${importCtx.file.name}`, body, actions: [block, save, cancelBtn()].filter(Boolean), wide: true });
}

function exportReviewCSV() {
  const snap = currentSnapshot();
  if (!snap) return;
  const r = dealReview(snap);
  const pct = (v) => (v === null || v === undefined ? '' : v);
  const kindOf = (teamId) => (snap.teams.find((t) => t.id === teamId)?.kind === 'dd' ? 'בדיקת נאותות' : 'רגיל');
  const kinds = aggregateByKind(snap);

  const sheets = [{
    name: 'תחקיר',
    blocks: [
      { t: 'title', text: `תחקיר עסקה — ${snap.deal.name}` },
      { t: 'sub', text: `${snap.deal.client || ''} · הופק ב-${stamp()}` },
      { t: 'gap' },
      { t: 'table',
        head: ['נקודת ייחוס', 'שעות', 'כסף'],
        fmt: ['text', 'hours', 'money'],
        rows: [
          ['הערכה מקורית', r.estHours, r.estCost],
          ['תקציב (אחרי מקדם)', r.budgetHours, r.budgetCost],
          ['ביצוע בפועל', r.actualHours, r.actualCost],
        ],
        total: ['חריגה מהתקציב', r.deltaHours, r.deltaCost] },
      { t: 'gap' },
      { t: 'kv', rows: [
        ['חריגה מול ההערכה — שעות', r.deltaVsEstimateHours, 'hours'],
        ['חריגה מול ההערכה — כסף', r.deltaVsEstimateCost, 'money'],
        ['מהחריגה: עוד שעות', r.volumeEffect, 'money'],
        ['מהחריגה: תמהיל יקר יותר', r.mixEffect, 'money'],
        ['בלנדד מתוכנן', r.blendedPlanned, 'money'],
        ['בלנדד בפועל', r.blendedActual, 'money'],
        ...(snap.realized?.applies ? [
          ['בלנדד שהתקבל בפועל (ללא ג\'וניור)', snap.realized.blendedSenior, 'money'],
          ['בלנדד שהתקבל בפועל (כל השעות)', snap.realized.blendedAll, 'money'],
        ] : []),
        ...(kinds.hasDD ? [
          ['— בדיקת נאותות: תקציב', kinds.dd.budgetCost, 'money'],
          ['— בדיקת נאותות: בפועל', kinds.dd.actualCost, 'money'],
          ['— בדיקת נאותות: חלק מהתקציב', kinds.dd.shareOfDeal, 'pct'],
          ['— יתר הצוותים: תקציב', kinds.regular.budgetCost, 'money'],
          ['— יתר הצוותים: בפועל', kinds.regular.actualCost, 'money'],
        ] : []),
        ['מקדם חריגה בשימוש', r.usedFactor, 'pct'],
        ['המקדם שנדרש בפועל', pct(r.requiredFactor), 'pct'],
        ['מקדם מוצע לעסקה דומה', pct(r.suggestedFactor), 'pct'],
      ] },
    ],
  }, {
    name: 'מוקדי חריגה',
    blocks: [
      { t: 'title', text: 'מוקדי החריגה — לפי שורת תקציב' },
      { t: 'gap' },
      { t: 'table',
        head: ['צוות', 'סוג צוות', 'דרגה / אדם', 'הוערך', 'תוקצב', 'בפועל', '% מהצוות', 'Δ שעות', 'Δ ₪', 'ניצול', 'מקדם שנדרש'],
        fmt: ['text', 'text', 'text', 'hours', 'hours', 'hours', 'pct', 'hours', 'money', 'pct', 'pct'],
        rows: r.hotspots.map((l) => [l.teamName, kindOf(l.teamId), l.person ? `${l.person} · ${l.roleName}` : l.roleName,
          l.estHours, l.budgetHours, l.actualHours, l.shareOfTeam, l.deltaHours, l.deltaCost, l.util, pct(l.vsEstimate)]),
        total: ['סה"כ', '', '', r.estHours, r.budgetHours, r.actualHours, '', r.deltaHours, r.deltaCost, '', ''] },
    ],
  }, {
    name: 'תמהיל דרגות',
    blocks: [
      { t: 'title', text: 'תמהיל הדרגות — מתוכנן מול בפועל' },
      { t: 'gap' },
      { t: 'table',
        head: ['דרגה', 'תעריף', 'שעות מתוכננות', '% מהתכנון', 'שעות בפועל', '% מהביצוע', 'Δ שעות', 'Δ ₪'],
        fmt: ['text', 'money', 'hours', 'pct', 'hours', 'pct', 'hours', 'money'],
        rows: r.byRole.map((x) => [x.name + (x.junior ? " (ג'וניור)" : ''), x.rate, x.budgetHours,
          x.plannedShare, x.actualHours, x.actualShare, x.deltaHours, x.deltaCost]) },
    ],
  }];

  if (r.people.length) {
    sheets.push({
      name: 'לפי אדם',
      blocks: [
        { t: 'title', text: 'ביצוע לפי עורך דין' },
        { t: 'gap' },
        { t: 'table',
          head: ['עורך דין', 'צוות', 'שעות בצוות', '% מהצוות', 'תוקצב (סה"כ)', 'בפועל (סה"כ)', 'Δ שעות', 'Δ ₪', 'ניצול'],
          fmt: ['text', 'text', 'hours', 'pct', 'hours', 'hours', 'hours', 'money', 'pct'],
          // שורה לכל שיוך אדם→צוות, ואחריה שורת סיכום לאדם כשהוא חוצה כמה צוותים
          rows: r.people.flatMap((x) => {
            const perTeam = x.teamShares.map((t) => [x.name, t.team, t.actualHours, t.share, '', '', '', '', '']);
            const sum = { kind: 'subtotal', cells: [`${x.name} — סה"כ`, x.teams.join(' · '), x.actualHours, '',
              x.budgetHours, x.actualHours, x.deltaHours, x.deltaCost, x.util] };
            return x.teamShares.length > 1 ? [...perTeam, sum] : [[x.name, x.teamShares[0]?.team || '',
              x.teamShares[0]?.actualHours ?? x.actualHours, x.teamShares[0]?.share ?? 0,
              x.budgetHours, x.actualHours, x.deltaHours, x.deltaCost, x.util]];
          }) },
      ],
    });
  }

  downloadWorkbook(`תחקיר — ${snap.deal.name} — ${stamp()}`, sheets);
}

function exportProgressCSV() {
  const snap = currentSnapshot();
  if (!snap) return;
  const teamName = new Map(snap.teams.map((t) => [t.id, t.name]));
  const lineLabel = new Map();
  for (const t of snap.teams) for (const l of t.lines) lineLabel.set(l.id, l.personName ? `${l.personName} · ${l.roleName}` : l.roleName);

  const live = [...snap.execution].filter((r) => !r.superseded)
    .sort((a, b) => (a.date || '').localeCompare(b.date || ''));
  const periods = ui.progressPeriods(snap, state.progressPeriod);
  const periodLabel = { day: 'יומי', week: 'שבועי', month: 'חודשי' }[state.progressPeriod] || '';
  const sources = store.dataSourcesOf(snap.deal.id);

  downloadWorkbook(`מעקב ביצוע — ${snap.deal.name} — ${stamp()}`, [
    { name: 'דיווחי ביצוע',
      blocks: [
        { t: 'title', text: `דיווחי ביצוע — ${snap.deal.name}` },
        { t: 'sub', text: `${live.length} דיווחים פעילים · ${snap.actualHours} שעות · הופק ב-${stamp()}` },
        { t: 'gap' },
        { t: 'table',
          head: ['תאריך', 'צוות', 'שורת תקציב', 'עורך דין', 'שעות', 'אלוקציה', 'שעות בדיווח המקורי', 'מקור', 'קובץ', 'תקופת חיוב', 'הערה'],
          fmt: ['date', 'text', 'text', 'text', 'hours', 'pct', 'hours', 'text', 'text', 'text', 'text'],
          rows: live.map((p) => [p.date, teamName.get(p.teamId) || '', lineLabel.get(p.lineId) || '', p.person,
            p.hours, num(p.allocPct || 100) / 100, num(p.sourceHours || p.hours),
            sourceLabel(p.source), p.fileName || '', p.billPeriod || '', p.note || '']),
          total: ['סה"כ', '', '', '', snap.actualHours, '', '', '', '', '', ''] },
      ] },
    { name: `סיכום ${periodLabel}`,
      blocks: [
        { t: 'title', text: `סיכום ${periodLabel}` },
        { t: 'gap' },
        { t: 'table',
          head: ['תקופה', 'שעות', 'עלות', 'מצטבר שעות', 'מצטבר עלות', 'ניצול מצטבר'],
          fmt: ['text', 'hours', 'money', 'hours', 'money', 'pct'],
          rows: periods.map((r) => [r.key, r.hours, r.cost, r.cumulativeHours, r.cumulativeCost,
            snap.budgetHours > 0 ? r.cumulativeHours / snap.budgetHours : '']) },
      ] },
    { name: 'אלוקציה לפי אדם',
      blocks: [
        { t: 'title', text: 'חלוקת השעות של כל אדם בין הצוותים' },
        { t: 'gap' },
        { t: 'table',
          head: ['עורך דין / עובד', 'צוות', 'שורת תקציב', 'שעות', 'אחוז'],
          fmt: ['text', 'text', 'text', 'hours', 'pct'],
          rows: store.allocationBreakdown(snap.deal.id, snap).flatMap((p) => (p.splits.length
            ? p.splits.map((sp) => [p.name, teamName.get(sp.teamId) || '', lineLabel.get(sp.lineId) || '', sp.hours, sp.pct / 100])
            : [[p.name, '', '— ללא שיוך —', p.hours, '']])) },
      ] },
    { name: 'מקורות מידע',
      blocks: [
        { t: 'title', text: 'מקורות המידע' },
        { t: 'gap' },
        { t: 'table',
          head: ['מקור', 'סוג', 'תקופת חיוב', 'מתאריך', 'עד תאריך', 'רשומות', 'שעות'],
          fmt: ['text', 'text', 'text', 'date', 'date', 'int', 'hours'],
          rows: sources.map((s) => [s.label, { import: 'דוח שעות', invoice: 'חשבון', manual: 'ידני' }[s.kind] || s.kind,
            s.periods.join(', '), s.from, s.to, s.count, s.hours]) },
      ] },
  ]);
}

/* ============================================================
   ייבוא גיליון תקציב
   ============================================================ */

async function startBudgetImport(file) {
  const snap = currentSnapshot();
  if (!snap) return ui.toast('בחר עסקה תחילה', 'error');
  let sheets;
  try { sheets = await readTabularFile(file); }
  catch (err) { return ui.toast(err.message || 'קריאת הקובץ נכשלה', 'error'); }

  // התקציב אינו תמיד בגיליון הראשון: נבחר הגיליון שזוהו בו הכי הרבה שורות, ואפשר להחליף
  const roleNames = store.rateCardFor(snap.deal).roles.map((r) => r.name);
  const found = sheets.map((s) => ({ name: s.name, parsed: parseBudgetSheet(s.rows, roleNames) })).filter((s) => s.parsed.teams.length);
  if (!found.length) return ui.toast('לא זוהה מבנה תקציב בקובץ', 'error');
  const size = (s) => s.parsed.teams.reduce((n, t) => n + t.lines.length, 0);
  const show = (index) => {
    const plan = planBudgetImport(found[index].parsed, snap);
    const body = ui.renderBudgetImportPreview(plan, { sheets: found.map((s) => s.name), sheetIndex: index, sheetCount: sheets.length });
    body.querySelector('[data-budget-sheet]')?.addEventListener('change', (e) => show(Number(e.target.value)));
    const save = btn('ייבא תקציב', { primary: true, iconName: 'check' });
    save.addEventListener('click', async () => {
      const on = (name) => !!body.querySelector(`[data-imp="${name}"]`)?.checked;
      save.disabled = true;
      await applyBudgetImport(plan, { applyFactor: on('applyFactor'), applyRates: on('applyRates') });
    });
    openModal({ title: `ייבוא תקציב · ${file.name}`, body, actions: [save, cancelBtn()], wide: true, form: true, enter: false });
  };
  show(found.reduce((best, s, i) => (size(s) > size(found[best]) ? i : best), 0));
}

/** מה הייבוא ישנה, לפני שמשנים: צוותים (עדכון או חדש), דרגות חדשות ותעריפים שונים בתעריפון המשותף, ומקדם החריגה */
function planBudgetImport(parsed, snap) {
  const card = store.rateCardFor(snap.deal);
  const inCard = new Map(card.roles.map((r) => [normRoleName(r.name), r]));
  const rates = new Map();   // דרגה → התעריף שבגיליון. טבלת התעריפים קודמת לתעריף שנגזר משורה
  const names = new Map();
  for (const l of parsed.teams.flatMap((t) => t.lines)) {
    const key = normRoleName(l.roleName);
    if (!names.has(key)) names.set(key, l.roleName.trim());
    // דרגה שאינה בתעריפון: בלי טבלת תעריפים בקובץ, התעריף נגזר מהשורה עצמה
    const rate = l.rate || (!inCard.has(key) && l.cost > 0 && l.budgetHours > 0 ? round2(l.cost / l.budgetHours) : 0);
    if (rate > 0 && !rates.has(key)) rates.set(key, rate);
  }
  for (const r of parsed.roles) if (r.rate > 0) rates.set(normRoleName(r.name), r.rate);
  return {
    parsed, card,
    teams: matchBudgetTeams(parsed.teams, snap.teams),
    newRoles: [...names].filter(([key]) => !inCard.has(key)).map(([key, name]) => ({ name, rate: rates.get(key) || 0 })),
    rateChanges: [...rates].filter(([key, rate]) => inCard.has(key) && num(inCard.get(key).rate) !== rate)
      .map(([key, rate]) => ({ id: inCard.get(key).id, name: inCard.get(key).name, from: num(inCard.get(key).rate), to: rate })),
    // התעריפון משותף: שינוי בו נראה גם בעסקאות האחרות שמשתמשות בו
    otherDeals: store.cache.deals.filter((d) => d.id !== snap.deal.id && store.rateCardFor(d).id === card.id).length,
    factor: parsed.overrunFactor !== null && parsed.overrunFactor !== snap.deal.overrunFactor ? parsed.overrunFactor : null,
  };
}

async function applyBudgetImport(plan, { applyFactor, applyRates }) {
  const deal = store.getDeal(state.dealId);
  const { card, newRoles } = plan;
  const newRate = new Map(applyRates ? plan.rateChanges.map((c) => [c.id, c.to]) : []);
  let { roles } = card;
  if (newRoles.length || newRate.size) {
    ({ roles } = await store.saveRateCard({
      id: card.id,
      roles: [
        ...card.roles.map((r) => (newRate.has(r.id) ? { ...r, rate: newRate.get(r.id) } : r)),
        ...newRoles.map((r) => ({ id: uid('role'), ...r, junior: /מתמח|סטודנט|junior|intern/i.test(r.name) })),
      ],
    }));
  }
  if (applyFactor && plan.factor !== null) await store.saveDeal({ id: deal.id, overrunFactor: plan.factor });
  const dealFactor = store.getDeal(deal.id).overrunFactor;

  const roleOf = (name) => roles.find((r) => normRoleName(r.name) === normRoleName(name));
  const hoursOf = (l, factor) => ({
    estHours: l.estHours,
    // אם שעות התקציב בגיליון אינן נגזרות מהנוסחה — נשמרות כדריסה מפורשת
    hoursOverride: l.budgetHours > 0 && l.budgetHours !== roundUpHours(l.estHours * (1 + factor)) ? l.budgetHours : null,
  });
  const newLine = (l, factor) => ({ roleId: roleOf(l.roleName)?.id || '', roleName: l.roleName.trim(), ...hoursOf(l, factor) });

  let updated = 0;
  for (const t of plan.teams) {
    const team = t.team ? store.getTeam(t.team.id) : null;
    if (!team) {
      // צוות שזוהה ללא שורות מקבל את מתודולוגיית הבסיס — שורה לכל דרגה, אפס שעות
      const lines = t.pairs.length ? t.pairs.map((p) => newLine(p.line, dealFactor)) : roles.map((r) => ({ roleId: r.id, roleName: r.name }));
      await store.saveTeam({ dealId: deal.id, name: t.name, lines });
      continue;
    }
    const factor = team.overrunFactor ?? dealFactor;
    const lines = team.lines.map((l) => {
      const hit = t.pairs.find((p) => p.existing?.id === l.id);
      return hit ? { ...l, ...hoursOf(hit.line, factor) } : l;
    });
    await store.saveTeam({ id: team.id, lines: [...lines, ...t.pairs.filter((p) => !p.existing).map((p) => newLine(p.line, factor))] });
    updated += 1;
  }
  closeModal();
  const added = plan.teams.length - updated;
  ui.toast([
    added ? (added === 1 ? 'צוות אחד נוסף' : `${added} צוותים נוספו`) : '',
    updated ? (updated === 1 ? 'צוות אחד עודכן' : `${updated} צוותים עודכנו`) : '',
  ].filter(Boolean).join(' · '));
  state.tab = 'budget';
  render();
}

/* ============================================================
   ייצוא
   ============================================================ */

function downloadFile(name, content, type = 'text/csv;charset=utf-8') {
  const blob = new Blob([content], { type });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = name;
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

function stamp() { return todayISO(); }

/** ייצוא הרווחיות — רק בבחירה מפורשת (נתוני עלות פנימיים) */
function exportProfit() {
  const snap = currentSnapshot();
  if (!snap) return;
  const P = profitOf(snap);
  if (!P.configured) return ui.toast('לא הוגדרו עלויות — אין מה לייצא', 'error');
  const key = state.profitBasis === 'eac' && !P.bases.eac ? P.mainKey : state.profitBasis;
  const label = { plan: 'תקציב', actual: 'עד היום', eac: 'תחזית לסיום' };
  const row = (k) => { const x = P.bases[k]; return x ? [label[k], x.hours, x.revenue, x.cost, x.profit, x.margin ?? '', x.margin === null ? '' : x.margin - P.target, x.required ?? ''] : null; };
  const brk = (by, title) => ({
    name: title,
    blocks: [
      { t: 'title', text: `רווחיות לפי ${title.replace('לפי ', '')} — ${snap.deal.name}` },
      { t: 'sub', text: `${label[key]} · יעד ${fmtPct(P.target)} · הופק ב-${stamp()}` },
      { t: 'gap' },
      { t: 'table',
        head: [title.replace('לפי ', ''), 'שעות', 'הכנסה', 'עלות', 'רווח', 'רווחיות', 'חלק מהרווח'],
        fmt: ['text', 'hours', 'money', 'money', 'money', 'pct', 'pct'],
        rows: P.breakdown(key, by).map((g) => [g.sub ? `${g.name} · ${g.sub}` : g.name, g.hours, g.revenue, g.cost, g.profit, g.margin ?? '', g.profitShare ?? '']),
        total: ['סה"כ', P.bases[key].hours, P.bases[key].revenue, P.bases[key].cost, P.bases[key].profit, P.bases[key].margin ?? '', 1] },
    ],
  });
  downloadWorkbook(`רווחיות — ${snap.deal.name} — ${stamp()}`, [{
    name: 'סיכום',
    blocks: [
      { t: 'title', text: `רווחיות — ${snap.deal.name}` },
      { t: 'sub', text: `${snap.deal.client || ''} · פנימי בלבד · הופק ב-${stamp()}` },
      { t: 'gap' },
      { t: 'kv', rows: [
        ['יעד רווחיות', P.target, 'pct'],
        ['מודל שכר טרחה', FEE_MODELS.find((f) => f.id === snap.deal.feeModel)?.label || ''],
        ...(P.hasFee ? [[feeLabelOf(snap.deal), P.fee, 'money']] : []),
        ...(feeNoteOf(snap.deal) ? [['', feeNoteOf(snap.deal)]] : []),
      ] },
      { t: 'gap' },
      { t: 'table',
        head: ['בסיס', 'שעות', 'הכנסה', 'עלות', 'רווח', 'רווחיות', 'מול היעד', 'שכ"ט נדרש ליעד'],
        fmt: ['text', 'hours', 'money', 'money', 'money', 'pct', 'pct', 'money'],
        rows: ['plan', 'actual', 'eac'].map(row).filter(Boolean) },
    ],
  }, brk('team', 'לפי צוות'), brk('role', 'לפי דרגה'), brk('person', 'לפי אדם'), {
    name: 'תרחישים',
    blocks: [
      { t: 'title', text: `תרחישים — ${snap.deal.name}` },
      { t: 'gap' },
      { t: 'table',
        head: ['תרחיש', 'פירוט', 'שעות', 'הכנסה', 'עלות', 'רווח', 'רווחיות', 'שכ"ט נדרש ליעד'],
        fmt: ['text', 'text', 'hours', 'money', 'money', 'money', 'pct', 'money'],
        rows: P.scenarios.map((x) => [x.name, x.desc, x.totals.hours, x.totals.revenue, x.totals.cost, x.totals.profit, x.totals.margin ?? '', x.totals.required ?? '']) },
    ],
  }]);
}

function exportDealCSV() {
  const snap = currentSnapshot();
  if (!snap) return;
  const kindLabel = (t) => (t.kind === 'dd' ? 'בדיקת נאותות' : 'רגיל');
  const lines = [];
  for (const t of snap.teams) {
    for (const l of t.lines) {
      // שיעור השעות של השורה מכלל שעות הצוות — בתכנון ובביצוע
      lines.push([t.name, kindLabel(t), l.roleName, l.personName, l.estHours, l.budgetHours, l.rate, l.budgetCost,
        l.actualHours, l.shareOfTeam ?? (t.actualHours > 0 ? l.actualHours / t.actualHours : 0),
        l.actualCost, l.remainingHours, l.remainingCost, l.util]);
    }
    lines.push({ kind: 'subtotal', cells: [`${t.name} — סה"כ`, kindLabel(t), '', '', t.estHours, t.budgetHours, '', t.budgetCost,
      t.actualHours, t.actualHours > 0 ? 1 : 0, t.actualCost, t.remainingHours, t.remainingCost, t.util] });
  }

  // פילוח בדיקת נאותות מול השאר — נכנס כשורות סיכום לפני הסה"כ הכללי
  const kinds = aggregateByKind(snap);
  if (kinds.hasDD) {
    for (const [label, agg] of [['כל צוותי בדיקת הנאותות', kinds.dd], ['כל יתר הצוותים', kinds.regular]]) {
      lines.push({ kind: 'subtotal', cells: [label, '', '', '', agg.estHours, agg.budgetHours, '', agg.budgetCost,
        agg.actualHours, '', agg.actualCost, agg.remainingHours, agg.remainingCost, agg.util] });
    }
  }

  const sheets = [{
    name: 'תקציב',
    blocks: [
      { t: 'title', text: `תקציב עסקה — ${snap.deal.name}` },
      { t: 'sub', text: `${snap.deal.client || ''} · מקדם חריגה ${fmtPct(snap.deal.overrunFactor)} · הופק ב-${stamp()}` },
      { t: 'gap' },
      { t: 'table',
        head: ['צוות', 'סוג צוות', 'דרגה', 'חבר צוות', 'שעות מוערכות', 'שעות תקציב', 'תעריף', 'תקציב ₪',
          'שעות בפועל', '% מהצוות', 'עלות בפועל ₪', 'יתרת שעות', 'יתרה ₪', 'ניצול'],
        fmt: ['text', 'text', 'text', 'text', 'hours', 'hours', 'money', 'money', 'hours', 'pct', 'money', 'hours', 'money', 'pct'],
        rows: lines,
        total: ['סה"כ עסקה', '', '', '', snap.estHours, snap.budgetHours, '', snap.budgetCost,
          snap.actualHours, '', snap.actualCost, snap.remainingHours, snap.remainingCost, snap.util] },
      { t: 'gap' },
      { t: 'kv', rows: [
        ['תעריף בלנדד (ללא ג\'וניור)', snap.blendedRate, 'money'],
        ['תעריף ממוצע כולל', snap.blendedAll, 'money'],
        ['בלנדד בפועל', snap.blendedActual, 'money'],
        ['תעריף ממוצע בפועל', snap.effectiveRate, 'money'],
        ...(snap.hasFee ? [[feeLabelOf(snap.deal), snap.agreedFee, 'money']] : []),
        ...(snap.realized?.applies ? [
          ['בלנדד שהתקבל בפועל (ללא ג\'וניור)', snap.realized.blendedSenior, 'money'],
          ['בלנדד שהתקבל בפועל (כל השעות)', snap.realized.blendedAll, 'money'],
        ] : []),
        ...(snap.eac !== null ? [['תחזית לסיום (EAC)', snap.eac, 'money'], ['בסיס התחזית', snap.eacBasis]] : []),
      ] },
    ],
  }];

  if (snap.capBudget.applies) {
    sheets.push({
      name: 'תעריפים אפקטיביים',
      blocks: [
        { t: 'title', text: `${feeLabelOf(snap.deal)} ותעריפים אפקטיביים` },
        { t: 'sub', text: `תקציב ${fmtMoney(snap.budgetCost)} מול ${feeLabelOf(snap.deal)} ${fmtMoney(snap.agreedFee)} — הנחה אפקטיבית ${fmtPct(snap.capBudget.discountPct, 1)}` },
        { t: 'gap' },
        { t: 'table',
          head: ['דרגה', 'תעריף נומינלי', 'תעריף אפקטיבי', 'הפרש'],
          fmt: ['text', 'money', 'money', 'money'],
          rows: [
            ...snap.effectiveRates.roles.map((r) => [r.name, r.rate, r.effective, r.effective - r.rate]),
            ['בלנדד (ללא ג\'וניור)', snap.blendedRate, snap.effectiveRates.blended, snap.effectiveRates.blended - snap.blendedRate],
            ['ממוצע כולל', snap.blendedAll, snap.effectiveRates.blendedAll, snap.effectiveRates.blendedAll - snap.blendedAll],
          ] },
      ],
    });
  }

  downloadWorkbook(`תקציב — ${snap.deal.name} — ${stamp()}`, sheets);
}

/* ---------- אנשי קשר: ייצוא, תבנית וייבוא ---------- */

const CONTACT_HEAD = ['שם', 'תפקיד', 'צוות', 'דוא"ל', 'טלפון'];

function exportPeopleXLSX(ids) {
  const chosen = ids && ids.length
    ? store.peopleList({ includeInactive: true }).filter((p) => ids.includes(p.id))
    : store.peopleList({ includeInactive: true });
  if (!chosen.length) return ui.toast('אין אנשי צוות לייצוא', 'error');
  downloadWorkbook(`אנשי צוות — ${stamp()}`, [{
    name: 'אנשי קשר',
    blocks: [
      { t: 'title', text: 'ספריית אנשי הצוות' },
      { t: 'sub', text: `${chosen.length} אנשים · הופק ב-${stamp()}` },
      { t: 'gap' },
      { t: 'table',
        head: CONTACT_HEAD,
        fmt: ['text', 'text', 'text', 'text', 'text'],
        rows: chosen.map((p) => [p.name, p.title, p.defaultTeamName, p.email, p.phone]) },
    ],
  }]);
}

/** התבנית זהה לעמודות שהייבוא מצפה להן — כך שסבב ייצוא→עריכה→ייבוא נסגר */
function downloadPeopleTemplate() {
  downloadWorkbook(`תבנית אנשי צוות — ${stamp()}`, [{
    name: 'אנשי קשר',
    blocks: [
      { t: 'title', text: 'תבנית לייבוא אנשי צוות' },
      { t: 'sub', text: 'שורה לכל אדם. "שם" הוא השדה היחיד שחובה למלא.' },
      { t: 'gap' },
      { t: 'table',
        head: CONTACT_HEAD,
        fmt: ['text', 'text', 'text', 'text', 'text'],
        rows: [['דנה כהן', 'שותפה', 'קורפורייט', 'dana@firm.co.il', '050-0000000']] },
    ],
  }]);
}

/**
 * עמודות ייצוא אנשי הקשר של העסקה. `budget` = נתון תקציבי/פנימי: כבוי כברירת מחדל,
 * כי הקובץ יוצא מהמשרד (דף אנשי קשר) ואסור שיישא שעות או אחוזים בלי בחירה מפורשת.
 */
const DEAL_CONTACT_COLS = [
  { id: 'name',    label: 'שם',          fmt: 'text',  val: (r) => r.person.name },
  { id: 'title',   label: 'תפקיד',       fmt: 'text',  val: (r) => r.person.title },
  { id: 'team',    label: 'צוות',        fmt: 'text',  val: (r) => r.person.defaultTeamName },
  { id: 'email',   label: 'דוא"ל',       fmt: 'text',  val: (r) => r.person.email },
  { id: 'phone',   label: 'טלפון',       fmt: 'text',  val: (r) => r.person.phone },
  { id: 'dealTeam', label: 'צוות בעסקה', fmt: 'text',  val: (r) => r.teams.join(' · ') },
  { id: 'source',  label: 'מקור השיוך',  fmt: 'text',  budget: true, val: (r) => r.sources.join(' · ') },
  { id: 'hours',   label: 'שעות בעסקה',  fmt: 'hours', budget: true, val: (r) => r.hours },
  { id: 'pct',     label: '% מהצוות',    fmt: 'pct',   budget: true,
    val: (r, teamHours) => { const total = teamHours.get(r.teams[0] || '') || 0; return total > 0 ? r.hours / total : ''; } },
];

/** הבחירה האחרונה נזכרת; בלי בחירה שמורה — רק פרטי הקשר, בלי נתוני תקציב */
function savedContactCols() {
  try {
    const ids = JSON.parse(localStorage.getItem('lb_contactCols'));
    if (Array.isArray(ids) && ids.length) return new Set(ids);
  } catch { /* ברירת מחדל */ }
  return new Set(DEAL_CONTACT_COLS.filter((c) => !c.budget).map((c) => c.id));
}

/** ייצוא אנשי הקשר של העסקה — עם זיהוי אוטומטי ובחירת אנשים ועמודות לפני ההפקה */
function openDealContactsModal() {
  const snap = currentSnapshot();
  if (!snap) return;
  const rows = store.dealContacts(snap.deal.id, snap);
  if (!rows.length) return ui.toast('אין אנשי צוות משויכים לעסקה', 'error');
  const on = savedContactCols();
  const body = ui.renderDealContactsForm({
    rows, dealName: snap.deal.name,
    cols: DEAL_CONTACT_COLS.map((c) => ({ id: c.id, label: c.label, budget: !!c.budget, on: on.has(c.id) })),
  });
  const go = btn('ייצוא לאקסל', { primary: true, iconName: 'download' });
  go.addEventListener('click', () => {
    const picked = [...body.querySelectorAll('[data-contact-pick]:checked')].map((n) => n.dataset.personId);
    const chosen = rows.filter((r) => picked.includes(r.person.id));
    if (!chosen.length) return ui.toast('לא נבחרו אנשים', 'error');
    const colIds = [...body.querySelectorAll('[data-contact-col]:checked')].map((n) => n.dataset.contactCol);
    const cols = DEAL_CONTACT_COLS.filter((c) => colIds.includes(c.id));
    if (!cols.length) return ui.toast('לא נבחרו עמודות', 'error');
    try { localStorage.setItem('lb_contactCols', JSON.stringify(cols.map((c) => c.id))); } catch { /* לא קריטי */ }
    const teamHours = new Map(snap.teams.map((t) => [t.name, t.actualHours]));
    const tbl = {
      t: 'table',
      head: cols.map((c) => c.label),
      fmt: cols.map((c) => c.fmt),
      rows: chosen.map((r) => cols.map((c) => c.val(r, teamHours))),
    };
    // שורת סיכום רק כשיש עמודת שעות — בדף אנשי קשר נקי היא חסרת משמעות
    if (cols.some((c) => c.id === 'hours') && cols.length > 1) {
      tbl.total = cols.map((c, i) => (c.id === 'hours' ? round2(chosen.reduce((a, r) => a + r.hours, 0)) : (i === 0 ? 'סה"כ' : '')));
    }
    downloadWorkbook(`אנשי קשר — ${snap.deal.name} — ${stamp()}`, [{
      name: 'אנשי קשר',
      blocks: [
        { t: 'title', text: `אנשי קשר — ${snap.deal.name}` },
        { t: 'sub', text: `${snap.deal.client || ''} · ${chosen.length} אנשים · הופק ב-${stamp()}` },
        { t: 'gap' },
        tbl,
      ],
    }]);
    closeModal();
  });
  const cancel = btn('ביטול');
  cancel.addEventListener('click', closeModal);
  openModal({ title: 'ייצוא אנשי קשר של העסקה', body, actions: [go, cancel], wide: true });
}

/** הוספה מרשימת מיילים — הדבקה, השלמת שם/דרגה/צוות, ויצירה דרך אותו מנגנון של ייבוא אנשי הקשר (כולל ביטול) */
function startEmailsImport() {
  const uniq = (list) => [...new Set(list.map((v) => String(v || '').trim()).filter(Boolean))];
  const cards = [store.defaultRateCard(), ...store.cache.rateCards].filter(Boolean);
  const people = () => store.peopleList({ includeInactive: true });
  const ranks = uniq([...cards.flatMap((c) => c.roles.map((r) => r.name)), ...people().map((p) => p.title)]);
  const teams = uniq([...people().map((p) => p.defaultTeamName), ...store.cache.teams.map((t) => t.name)])
    .sort((a, b) => a.localeCompare(b, 'he'));

  const form = ui.renderEmailsImportForm({ ranks, teams });
  const box = form.querySelector('[data-em-rows]');
  const text = form.querySelector('[data-em-text]');
  let rows = [];

  // התאמה לספרייה: קודם לפי כתובת (חד-משמעי), אחר כך לפי שם
  const classify = (r) => {
    const byEmail = people().find((p) => p.email && p.email.toLowerCase() === r.email.toLowerCase());
    const byName = byEmail ? null : store.findPersonByName(r.name);
    const match = byEmail || byName;
    const status = byEmail ? 'email' : byName ? 'name' : 'create';
    const action = r.status === status && r.action ? r.action : { create: 'create', email: 'skip', name: 'update' }[status];
    const name = byEmail && r.guessed ? byEmail.name : r.name;
    return { ...r, name, guessed: r.guessed && !byEmail, match, status, action, title: r.title || match?.title || '', team: r.team || match?.defaultTeamName || '' };
  };
  const draw = () => ui.renderEmailsImportRows(box, rows);

  text.addEventListener('input', () => {
    const prev = new Map(rows.map((r) => [r.email.toLowerCase(), r]));
    rows = parseEmailList(text.value).map((p) => {
      const old = prev.get(p.email.toLowerCase());
      return classify(old || { ...p, title: '', team: '', picked: true });
    });
    draw();
  });
  form.addEventListener('input', (e) => {
    const n = e.target;
    if (!n.dataset.em || n.dataset.em === 'action') return;
    const r = rows[Number(n.dataset.i)];
    if (!r) return;
    r[n.dataset.em] = n.value;
    if (n.dataset.em === 'name') { r.guessed = false; n.classList.remove('is-guess'); }
  });
  form.addEventListener('change', (e) => {
    const n = e.target;
    if (n.dataset.em === 'action') { rows[Number(n.dataset.i)].action = n.value; return; }
    if (n.dataset.em === 'name') {
      // מחדשים את הטבלה רק אם השם החדש שינה את ההתאמה — אחרת המיקוד נשמר במעבר בטאב
      const i = Number(n.dataset.i); const was = rows[i].status;
      rows[i] = classify(rows[i]);
      return rows[i].status !== was ? draw() : undefined;
    }
    if (n.dataset.emPick !== undefined) { rows[Number(n.dataset.emPick)].picked = n.checked; return draw(); }
    if (n.dataset.emPickAll) { rows.forEach((r) => { r.picked = n.checked; }); return draw(); }
  });
  form.addEventListener('click', (e) => {
    if (!e.target.closest('[data-em-apply]')) return;
    const title = form.querySelector('[data-em-bulk="title"]')?.value.trim();
    const team = form.querySelector('[data-em-bulk="team"]')?.value.trim();
    if (!title && !team) return ui.toast('בחר דרגה או צוות להחלה', 'error');
    const picked = rows.filter((r) => r.picked);
    if (!picked.length) return ui.toast('לא סומנו שורות', 'error');
    for (const r of picked) { if (title) r.title = title; if (team) r.team = team; }
    draw();
  });
  draw();

  const apply = btn('הוסף לספרייה', { primary: true, iconName: 'check' });
  apply.addEventListener('click', async () => {
    const todo = rows.filter((r) => r.action !== 'skip');
    if (!todo.length) return ui.toast(rows.length ? 'כל השורות מסומנות "דלג"' : 'לא זוהו כתובות', 'error');
    if (todo.some((r) => r.action === 'create' && !String(r.name).trim())) return ui.toast('לכל איש צוות חדש נדרש שם', 'error');
    const decisions = todo.map((r) => ({
      action: r.action,
      personId: r.action === 'update' ? r.match?.id || '' : '',
      fillEmptyOnly: true,
      contact: {
        // בעדכון — שם הרשומה הקיימת, כדי שניחוש מהכתובת לא יישמר ככתיב נוסף
        name: r.action === 'update' && r.match ? r.match.name : String(r.name).trim(),
        title: r.title.trim(), defaultTeamName: r.team.trim(), email: r.email, phone: '',
      },
    }));
    apply.disabled = true;
    const res = await store.applyContactsImport(decisions);
    closeModal();
    render();
    ui.undoToast(`נוספו ${res.created} אנשי צוות${res.updated ? ` · ${res.updated} עודכנו` : ''}`, async () => {
      await store.restorePeople(res.before);
      ui.toast('ההוספה בוטלה');
      render();
    }, 10);
  });
  openModal({ title: 'הוספת אנשי צוות מרשימת מיילים', body: form, actions: [apply, cancelBtn()], wide: true, form: true, enter: false });
}

async function startPeopleImport(file) {
  let sheets;
  try { sheets = await readTabularFile(file); } catch (err) { return ui.toast(err.message || 'קריאת הקובץ נכשלה', 'error'); }
  if (!sheets.some((s) => s.rows?.length)) return ui.toast('לא נמצאו שורות בקובץ', 'error');
  const picked = pickContactSheet(sheets);
  if (picked?.mapping.name === undefined) return ui.toast('לא נמצאה בקובץ עמודה של שמות. הכותרת שלה צריכה להיות "שם" או "שם מלא"', 'error');
  const { headerRow, mapping } = picked;
  const sheet = sheets[picked.index];
  const header = sheet.rows[headerRow];
  const { contacts, skipped } = rowsToContacts(sheetBody(sheet.rows, headerRow), mapping);

  // סטטוס לכל שורה מול הספרייה: חדש · זהה · עדכון · התאמה מקורבת
  const rows = contacts.map((c) => {
    const exact = store.findPersonByName(c.name);
    const near = exact ? null : fuzzyPersonMatch(c.key, store.peopleList({ includeInactive: true }).map((p) => p.key));
    const match = exact || (near ? store.peopleList({ includeInactive: true }).find((p) => p.key === near.key) : null);
    if (!match) return { contact: c, status: 'create', personId: '' };
    const same = ['title', 'defaultTeamName', 'email', 'phone']
      .every((f) => !c[f] || String(match[f] || '') === String(c[f]));
    return { contact: c, status: same ? 'same' : (exact ? 'update' : 'fuzzy'), personId: match.id, match };
  });

  const fileName = sheets.length > 1 ? `${file.name} · גיליון "${sheet.name}"` : file.name;
  const form = ui.renderContactsImportPreview({ rows, header, mapping, fileName, skipped });
  const apply = btn('ייבא', { primary: true, iconName: 'check' });
  apply.addEventListener('click', async () => {
    const fillEmptyOnly = form.querySelector('[data-import-mode]')?.value !== 'full';
    const decisions = rows.map((r, i) => ({
      ...r,
      fillEmptyOnly,
      action: form.querySelector(`[data-row-action="${i}"]`)?.value || 'skip',
    }));
    apply.disabled = true;
    const res = await store.applyContactsImport(decisions);
    closeModal();
    render();
    ui.undoToast(`יובאו ${res.created} חדשים · ${res.updated} עודכנו`, async () => {
      await store.restorePeople(res.before);
      ui.toast('הייבוא בוטל');
      render();
    }, 10);
  });
  openModal({ title: 'ייבוא אנשי קשר מאקסל', body: form, actions: [apply, cancelBtn()], wide: true, form: true, enter: false });
}

function exportPortfolioCSV() {
  // מייצאים את מה שמוצג על המסך — אחרת הקובץ לא תואם את הסקירה
  const all = [...state.snapshots.values()];
  const list = state.overviewScope === 'all' ? all : all.filter((s) => isOpenDeal(s.deal));
  const sum = (f) => round2(list.reduce((a, s) => a + num(f(s)), 0));
  downloadWorkbook(`סקירת תקציבים — ${stamp()}`, [{
    name: 'סקירה',
    blocks: [
      { t: 'title', text: 'סקירת תקציבי עסקאות' },
      { t: 'sub', text: `${list.length} עסקאות${state.overviewScope === 'all' ? '' : ' פתוחות'} · הופק ב-${stamp()}` },
      { t: 'gap' },
      { t: 'table',
        head: ['עסקה', 'לקוח', 'סטטוס', 'שעות תקציב', 'שעות בפועל', 'תקציב', 'בפועל', 'יתרה', 'ניצול', 'שכ"ט מוסכם', 'רווח גולמי', 'תחזית לסיום'],
        fmt: ['text', 'text', 'text', 'hours', 'hours', 'money', 'money', 'money', 'pct', 'money', 'money', 'money'],
        rows: list.map((s) => [
          s.deal.name, s.deal.client, (DEAL_STATUSES.find((x) => x.id === s.deal.status) || {}).label || s.deal.status,
          s.budgetHours, s.actualHours, s.budgetCost, s.actualCost, s.remainingCost,
          s.util, s.hasFee ? s.agreedFee : '', s.margin === null ? '' : s.margin, s.eac === null ? '' : s.eac,
        ]),
        total: ['סה"כ', '', '', sum((s) => s.budgetHours), sum((s) => s.actualHours),
          sum((s) => s.budgetCost), sum((s) => s.actualCost), sum((s) => s.remainingCost), '',
          sum((s) => (s.hasFee ? s.agreedFee : 0)), '', ''] },
    ],
  }]);
}

/* ============================================================
   גיבוי / שחזור
   ============================================================ */

function openBackupModal() {
  const stats = ui.el('div', { class: 'facts' }, [
    ui.el('div', { class: 'fact' }, [ui.el('span', { class: 'fact__label', text: 'עסקאות' }), ui.el('span', { class: 'fact__value num', text: String(store.cache.deals.length) })]),
    ui.el('div', { class: 'fact' }, [ui.el('span', { class: 'fact__label', text: 'צוותים' }), ui.el('span', { class: 'fact__value num', text: String(store.cache.teams.length) })]),
    ui.el('div', { class: 'fact' }, [ui.el('span', { class: 'fact__label', text: 'דיווחי ביצוע' }), ui.el('span', { class: 'fact__value num', text: String(store.cache.progress.length + store.cache.entries.length) })]),
  ]);

  // תיקיית העבודה: הקובץ שבה הוא מקור האמת; הדפדפן רק מטמון
  const wf = workFolder.getStatus();
  const wfText = wf.state === 'unsup'
    ? 'הדפדפן הזה לא תומך בגישה לתיקיות (נתמך בכרום/אדג\' במחשב). כאן הנתונים נשמרים בדפדפן בלבד — לטעינת קובץ הנתונים מהתיקייה (למשל מ-OneDrive) השתמש ב"שחזור מגיבוי".'
    : wf.state === 'none'
      ? 'בחר תיקייה ייעודית (למשל "LexBudget" בתוך OneDrive). כל הנתונים יישמרו בה בקובץ אחד שמתעדכן אחרי כל שינוי, עם גיבוי יומי — ומכשיר אחר שמחובר לאותה תיקייה יראה את אותם נתונים.'
      : wf.state === 'prompt'
        ? `מחוברת לתיקייה "${wf.name}", אבל אחרי הפעלת הדפדפן נדרש אישור גישה. עד אז שינויים נשמרים בדפדפן בלבד.`
        : wf.state === 'err' ? wf.err
          : `הנתונים נשמרים בקובץ ${fileStore.DATA_FILE} בתיקייה "${wf.name}"${wf.savedAt ? ` · נשמר לאחרונה ${WF_TIME(wf.savedAt)}` : ''}. גיבוי יומי של 30 הימים האחרונים בתת-התיקייה "${fileStore.BACKUP_DIR}".`;
  const wfActions = wf.state === 'unsup' ? []
    : wf.state === 'none' ? [btn('חיבור תיקיית עבודה', { iconName: 'cloud', action: 'wf-connect', primary: true })]
      : [
        wf.state === 'prompt' ? btn('אישור גישה לתיקייה', { iconName: 'check', action: 'wf-grant', primary: true })
          : btn(wf.state === 'err' ? 'נסה שוב' : 'שמור ובדוק עכשיו', { iconName: 'refresh', action: 'wf-save' }),
        btn('החלף תיקייה', { iconName: 'cloud', action: 'wf-connect' }),
        btn('נתק', { action: 'wf-disconnect' }),
      ];
  const dataFile = [
    ui.el('p', { class: 'modal-text', id: 'wf-panel', text: wfText }),
    wfActions.length ? ui.el('div', { class: 'form-actions form-actions--wrap' }, wfActions) : null,
  ];

  const body = ui.el('div', { class: 'modal-form' }, [
    stats,
    ui.el('h3', { class: 'modal-sub', text: 'תיקיית העבודה' }),
    ...dataFile,
    ui.el('h3', { class: 'modal-sub', text: 'גיבוי ידני' }),
    ui.el('div', { class: 'form-actions form-actions--wrap' }, [
      btn('ייצוא גיבוי (JSON)', { iconName: 'download', action: 'export-backup' }),
      btn('שחזור מגיבוי', { iconName: 'upload', action: 'import-backup' }),
    ]),
    ui.el('p', { class: 'field__hint', text: 'שחזור מחליף את כל הנתונים הקיימים במערכת התקציבים. אינו נוגע ב-CRM.' }),
  ]);
  const close = btn('סגור');
  close.addEventListener('click', closeModal);
  openModal({ title: 'גיבוי ונתונים', body, actions: [close] });
}

async function exportBackup() {
  const data = await store.collectBackup();
  downloadFile(`lexbudget-backup-${stamp()}.json`, JSON.stringify(data, null, 2), 'application/json');
  ui.toast('הגיבוי הורד');
}

async function importBackup(file) {
  let data;
  try { data = JSON.parse(await file.text()); }
  catch { return ui.toast('קובץ JSON לא תקין', 'error'); }
  if (!store.isValidBackup(data)) return ui.toast('הקובץ אינו גיבוי של מערכת התקציבים', 'error');
  const records = (data.progress || []).length + (data.entries || []).length;
  // תיקיית העבודה מתעדכנת מיד אחרי השחזור, והגיבוי היומי שבה הוא מתחילת היום — לכן נשמר קודם עותק של המצב עכשיו
  const inFolder = workFolder.getStatus().state === 'ready';
  const keep = inFolder
    ? `עותק של המצב הנוכחי יישמר קודם בתיקיית העבודה, בתת-התיקייה "${fileStore.BACKUP_DIR}".`
    : 'המצב הנוכחי לא נשמר לבד. כדי שאפשר יהיה לחזור אליו, כדאי להוריד אותו קודם ב"ייצוא גיבוי".';
  confirmModal('שחזור מגיבוי', `הגיבוי מכיל ${data.deals.length} עסקאות ו-${records} דיווחי ביצוע. כל הנתונים הקיימים יוחלפו. ${keep}`, async () => {
    try {
      if (inFolder) await fileStore.writeBackupCopy(`לפני-שחזור-${workFolder.stampName()}.json`, JSON.stringify(await store.collectBackup()));
    } catch (err) {
      return ui.toast(`השחזור לא בוצע, כי עותק של המצב הנוכחי לא נשמר בתיקייה (${err?.message || err})`, 'error');
    }
    try { await store.applyBackup(data); }
    catch (err) { return ui.toast(`השחזור נכשל, והנתונים הקיימים לא השתנו (${err?.message || err})`, 'error'); }
    state.dealId = null; state.view = 'overview';
    ui.toast('השחזור הושלם');
    render();
  }, 'שחזר והחלף');
}

/* ============================================================
   Service Worker
   ============================================================ */

function registerSW() {
  if (!('serviceWorker' in navigator)) return;
  // קובץ האופליין (file://) לא יכול לרשום רכיב כזה ואינו צריך אותו — הדחייה צפויה
  const start = () => navigator.serviceWorker.register('./sw.js').catch(() => {});
  // האתחול ממתין לנתונים, ועד שמגיעים לכאן הדף בדרך כלל כבר נטען — אירוע load לא יגיע שוב
  if (document.readyState === 'complete') start();
  else window.addEventListener('load', start, { once: true });

  let controlled = !!navigator.serviceWorker.controller;
  let reloading = false;
  // גרסה חדשה נטענת כשאין הקלדה או חלון פתוח, ואחרי שכל השמירות הסתיימו
  const reload = () => (db.writeState().pending ? setTimeout(() => whenIdle(reload), 300) : window.location.reload());
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    // בביקור הראשון הרכיב רק מתחיל לשרת את הדף; אין גרסה חדשה לטעון
    if (!controlled) { controlled = true; return; }
    if (reloading) return;
    reloading = true;
    whenIdle(reload);
  });
}

/* ============================================================
   נתוני דמו — משחזרים את גיליון התקציב המקורי
   ============================================================ */

async function seedDemo() {
  const card = store.defaultRateCard();
  const roles = Object.fromEntries(card.roles.map((r) => [r.name, r.id]));
  const deal = await store.createDeal({
    name: 'רכישת אלפא טכנולוגיות', client: 'קרן מרידיאן', code: 'M&A-2026-01',
    feeModel: 'capped', agreedFee: 280000, overrunFactor: 0.2,
    startDate: '2026-01-15', targetDate: '2026-06-30', progressPct: 45,
  }, []);

  const plan = [
    ['צוות עסקה', { 'מתמחה': 25, 'עו"ד': 50, 'שותף': 70 }],
    ['בדיקת נאותות', { 'מתמחה': 60, 'עו"ד': 40, 'שותף': 8 }],
    ['קורפורייט', { 'מתמחה': 40, 'עו"ד': 35, 'שותף': 10 }],
    ['דיני עבודה', { 'מתמחה': 40, 'עו"ד': 30, 'שותף': 10 }],
    ['אחרים', { 'מתמחה': 20, 'עו"ד': 20, 'שותף': 10 }],
  ];
  for (const [i, [name, hours]] of plan.entries()) {
    await store.saveTeam({
      id: uid('team'), dealId: deal.id, name, order: i,
      lines: Object.entries(hours).map(([roleName, h]) => ({ id: uid('ln'), roleId: roles[roleName], roleName, estHours: h })),
    });
  }

  // דיווחים חודשיים (חשבון לכל חודש) — דרך מסד הדיווחים, כמו ייבוא אמיתי
  const teams = store.teamsOf(deal.id);
  const records = [];
  const months = ['2026-02-05', '2026-03-08', '2026-04-11', '2026-05-14'];
  teams.forEach((t, ti) => {
    months.forEach((date, mi) => {
      t.lines.forEach((l, li) => {
        const h = round2(l.estHours * (0.18 + (ti === 1 ? 0.12 : 0) + mi * 0.02 + li * 0.01));
        if (h <= 0) return;
        const ym = date.slice(0, 7);
        records.push({
          dealId: deal.id, teamId: t.id, lineId: l.id, roleId: l.roleId, date,
          billPeriod: ym, periodFrom: `${ym}-01`, periodTo: monthEndISO(ym),
          hours: h, sourceHours: h, source: 'invoice', fileName: `חשבון ${ym}`, batchId: `demo_${ym}`,
        });
      });
    });
  });
  await store.addProgressMany(records);
  ui.toast('נטענו נתוני דמו');
  goDeal(deal.id, 'budget');
}

init();
