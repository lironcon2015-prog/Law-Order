// ui-reports.js — טאב הדיווחים (קליטת שעות, גרף שריפה, יומן לפי חודש, מקורות, חלוקה בין צוותים)
// ומודאלי הקליטה: הזנה ידנית, ייבוא דוח, אלוקציה, איש צוות חדש ופריסה לפי אנשים.

import { num, round2, progressByPeriod, sourceLabel, splitsTotal, isFullSplit, todayISO, fmtMoney, fmtHours } from './model.js';
import { burnLine } from './charts.js';
import { TARGET_FIELDS } from './importer.js';
import {
  el, icon, ICONS, fmtU, pctText, monthLabel, fmtDate, seg, button, iconButton, field, card, table,
  emptyState, foldPanel, isFoldOpen, setFold, infoTip, notice,
} from './ui-kit.js';

const PERIODS = [['day', 'יומי'], ['week', 'שבועי'], ['month', 'חודשי']];
const SOURCE_PILL = { import: 'info', invoice: 'dd', manual: 'muted' };

/** עיצוב קצר לציר הגרף: ₪640K / ₪1.2M, ושעות כמספר */
function axisFmt(unit) {
  if (unit !== 'money') return (n) => fmtU(n, 'hours');
  return (n) => (n >= 1e6 ? `₪${round2(n / 1e6)}M` : n >= 1e3 ? `₪${Math.round(n / 1e3)}K` : `₪${Math.round(n)}`);
}

export function renderReportsTab(root, { snap, unit = 'hours', period = 'week', sources = [], allocation = [] }) {
  const d = snap.deal;
  const money = unit === 'money';
  const rateByLine = new Map();
  const lineLabel = new Map();
  const teamName = new Map(snap.teams.map((t) => [t.id, t.name]));
  for (const t of snap.teams) for (const l of t.lines) {
    rateByLine.set(l.id, l.rate);
    lineLabel.set(l.id, l.personName ? `${l.personName} · ${l.roleName}` : l.roleName);
  }
  const valueOf = (hours, lineId) => (money ? num(hours) * num(rateByLine.get(lineId) || 0) : num(hours));
  const U = (n) => fmtU(n, unit, d);

  // ---- קליטה: אזור גרירה + הזנה ידנית ----
  root.append(el('div', { class: 'dropzone', dataset: { action: 'import-progress' }, role: 'button', tabindex: '0' }, [
    el('span', { class: 'dropzone__ic', html: ICONS.upload }),
    el('div', { class: 'dropzone__text' }, [
      el('div', { class: 'dropzone__title', text: 'גרור לכאן דוח שעות או חשבון' }),
      el('div', { class: 'dropzone__hint' }, ['XLSX, CSV או PDF', infoTip('השורות מוצגות לאישור לפני שהן נקלטות. דוח של אותה תקופה לא נספר פעמיים.')]),
    ]),
    el('div', { class: 'dropzone__actions' }, [
      button('בחר קובץ', { action: 'import-progress', iconName: 'upload', kind: 'primary' }),
      button('הזנה ידנית', { action: 'add-progress', iconName: 'edit' }),
    ]),
  ]));

  const rows = progressByPeriod(snap, period);
  if (!rows.length) {
    root.append(el('section', { class: 'card' }, [emptyState('עוד לא דווחו שעות',
      'אפשר לייבא דוח שעות או חשבון, להוסיף הזנה ידנית, או להקליד את השעות שבוצעו ישירות בגיליון התקציב.')]));
    return;
  }

  // ---- התקדמות מצטברת: הגרף קודם (הוא התמונה), טבלת התקופות מקופלת מתחתיו ----
  const budget = money ? snap.budgetCost : snap.budgetHours;
  const cum = (r) => (money ? r.cumulativeCost : r.cumulativeHours);
  const per = (r) => (money ? r.cost : r.hours);
  const periodTable = table(['תקופה', 'בתקופה', 'מצטבר', '% מהתקציב'], [...rows].reverse().map((r) => el('tr', {}, [
    el('td', { class: 'num', text: periodLabel(r.key, period) }),
    el('td', { class: 'num', text: U(per(r)) }),
    el('td', { class: 'num c-strong', text: U(cum(r)) }),
    el('td', { class: 'num', text: budget > 0 ? pctText(cum(r) / budget) : '—' }),
  ])), { cls: 'tbl--compact', more: 8, noun: 'תקופות' });
  const tableKey = `prog-table:${d.id}`;
  const tableFold = el('details', { class: 'subfold', open: isFoldOpen(tableKey, false) ? '' : null }, [
    el('summary', { class: 'subfold__head' }, [el('span', { class: 'fold__chev', html: ICONS.chevronDown }), `טבלת התקופות (${rows.length})`]),
    periodTable,
  ]);
  tableFold.addEventListener('toggle', () => setFold(tableKey, tableFold.open));
  root.append(card({
    title: 'התקדמות מצטברת',
    sub: money ? 'עלות השעות שדווחו (שעות × תעריף התכנון) מול התקציב' : 'שעות שדווחו מול שעות התקציב',
    tools: seg(PERIODS.map(([id, label]) => [id, label]), period, 'set-period', 'period', { cls: 'seg--sm', label: 'תקופה' }),
  }, [
    el('div', { class: 'chartbox', html: burnLine(rows.map((r) => ({ label: shortPeriod(r.key, period), title: periodLabel(r.key, period), cumulative: cum(r) })), budget, { fmt: U, axisFmt: axisFmt(unit), room: root.clientWidth - 40 }) }),
    tableFold,
  ]));

  // ---- יומן הדיווחים — לפי חודש (תקופת החיוב, ואם אין — חודש הביצוע); רק האחרון פתוח ----
  const list = [...(snap.execution || [])].sort((a, b) => (b.date || '').localeCompare(a.date || ''));
  const byMonth = new Map();
  for (const p of list) {
    const ym = p.billPeriod || String(p.date || '').slice(0, 7);
    if (!byMonth.has(ym)) byMonth.set(ym, []);
    byMonth.get(ym).push(p);
  }
  const months = [...byMonth.keys()].sort((a, b) => b.localeCompare(a));
  const log = el('table', { class: 'tbl tbl--log' }, [
    el('thead', {}, el('tr', {}, [
      el('th', { text: 'תאריך' }), el('th', { text: 'צוות' }), el('th', { text: 'שורה בתקציב' }),
      el('th', { text: money ? 'עלות' : 'שעות' }), el('th', { text: 'מקור' }), el('th', { text: 'הערה' }), el('th', { class: 'c-tools' }),
    ])),
  ]);
  months.forEach((ym, mi) => {
    const recs = byMonth.get(ym);
    const live = recs.filter((p) => !p.superseded);
    const total = round2(live.reduce((a, p) => a + valueOf(p.hours, p.lineId), 0));
    const key = `prog-month:${d.id}:${ym}`;
    const open = isFoldOpen(key, mi === 0);
    const body = el('tbody', { class: `mgroup${open ? '' : ' is-collapsed'}` });
    const head = el('tr', { class: 'mgroup__head', tabindex: '0', role: 'button', 'aria-expanded': String(open) }, [
      el('td', { colspan: '3' }, [el('span', { class: 'mgroup__name' }, [
        el('span', { class: 'mgroup__chev', html: ICONS.chevronDown }),
        monthLabel(ym),
        el('span', { class: 'mgroup__count', text: `${recs.length} דיווחים${recs.length !== live.length ? ` · ${recs.length - live.length} הוחלפו` : ''}` }),
      ])]),
      el('td', { class: 'num c-strong', text: U(total) }),
      el('td', { colspan: '3' }),
    ]);
    const toggle = () => {
      const isOpen = body.classList.toggle('is-collapsed') === false;
      head.setAttribute('aria-expanded', String(isOpen));
      setFold(key, isOpen);
    };
    head.addEventListener('click', toggle);
    head.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(); } });
    body.append(head, ...recs.map((p) => logRow(p, { teamName, lineLabel, valueOf, U, money })));
    log.append(body);
  });
  const liveCount = list.filter((p) => !p.superseded).length;
  root.append(card({
    title: 'יומן דיווחים', count: liveCount, flush: true,
    sub: !snap.unassignedHours ? '' : money
      ? 'יש דיווחים בלי שיוך לשורת תקציב — אין להם תעריף ולכן אינם נספרים בעלות.'
      : `${fmtU(snap.unassignedHours, 'hours')} שעות דווחו בלי שיוך לשורת תקציב — אין להן תעריף ולכן אינן נספרות בעלות.`,
  }, [el('div', { class: 'tbl-wrap' }, log)]));

  // ---- מקורות המידע — מאיפה הגיעו השעות; מחיקת מקור מוחקת כל מה שנגזר ממנו ----
  if (sources.length) {
    const kindLabel = { import: 'דוח שעות', invoice: 'חשבון', manual: 'ידני' };
    root.append(foldPanel(`prog-sources:${d.id}`, {
      title: 'מקורות', open: false,
      meta: el('span', { class: 'fold__meta', text: `${sources.length} · ${U(sources.reduce((a, x) => a + (money ? x.cost : x.hours), 0))}` }),
    }, [
      el('p', { class: 'fold__hint', text: 'כל קובץ או הזנה, והשעות שנקלטו ממנו. מקור ודאי יותר מחליף את הפחות ודאי לאותו אדם ואותה תקופה (ידני ← דוח ← חשבון), ולכן אין ספירה כפולה.' }),
      table(['מקור', 'סוג', 'תקופת חיוב', 'טווח תאריכים', 'רשומות', money ? 'עלות' : 'שעות', { text: '', cls: 'c-tools' }], sources.map((s) => el('tr', {}, [
        el('td', {}, [s.fileId
          ? el('button', { class: 'linkbtn', type: 'button', dataset: { action: 'open-file', fileId: s.fileId } }, [icon('file'), s.label])
          : el('span', { text: s.label })]),
        el('td', {}, [el('span', { class: `pill pill--${SOURCE_PILL[s.kind] || 'muted'}`, text: kindLabel[s.kind] || s.kind })]),
        el('td', { class: 'num muted', text: s.periods.length ? s.periods.join(', ') : '—' }),
        el('td', { class: 'num muted', text: s.from ? (s.from === s.to ? fmtDate(s.from) : `${fmtDate(s.from)} – ${fmtDate(s.to)}`) : '—' }),
        el('td', { class: 'num', text: String(s.count) }),
        el('td', { class: 'num c-strong', text: U(money ? s.cost : s.hours) }),
        el('td', { class: 'c-tools' }, [s.deletable
          ? iconButton('trash', { action: 'delete-source', title: 'מחיקת המקור וכל מה שנקלט ממנו', danger: true, dataset: { sourceKey: s.key } })
          : null]),
      ])), { cls: 'tbl--compact', more: 8, noun: 'מקורות' }),
    ]));
  }

  // ---- חלוקה בין צוותים — איך מתחלקות השעות של כל אדם, ותיקון בדיעבד ----
  if (allocation.length) {
    const split = allocation.filter((p) => p.splits.length > 1).length;
    root.append(foldPanel(`prog-alloc:${d.id}`, {
      title: 'חלוקה בין צוותים', open: false,
      meta: el('span', { class: 'fold__meta', text: `${allocation.length} אנשים${split ? ` · ${split} מפוצלים בין צוותים` : ''}` }),
    }, [
      el('p', { class: 'fold__hint', text: '"תקן חלוקה" מחלק מחדש דיווחים שכבר נקלטו — הסך לא משתנה, רק החלוקה בין הצוותים.' }),
      table(['עורך דין / עובד', money ? 'עלות' : 'שעות', 'חלוקה בפועל', 'תקופות', { text: '', cls: 'c-tools' }], allocation.map((p) => el('tr', {}, [
        el('td', {}, [
          el('span', { class: 'strong', text: p.name }),
          p.unassignedHours ? el('span', { class: 'sub', text: money ? 'חלק מהדיווחים בלי שיוך לשורה' : `${fmtU(p.unassignedHours, 'hours')} שעות בלי שיוך לשורה` }) : null,
        ]),
        el('td', { class: 'num c-strong', text: U(p.splits.reduce((a, sp) => a + valueOf(sp.hours, sp.lineId), 0) + (money ? 0 : p.unassignedHours)) }),
        el('td', {}, [el('div', { class: 'alloc-view' }, p.splits.length
          ? p.splits.map((sp) => el('span', { class: 'alloc-view__part' }, [
            el('span', { class: 'alloc-view__pct num', text: `${round2(sp.pct)}%` }),
            el('span', { class: 'alloc-view__team', text: teamName.get(sp.teamId) || '— ללא צוות —' }),
            el('span', { class: 'muted', text: lineLabel.get(sp.lineId) || '' }),
          ]))
          : [el('span', { class: 'muted', text: 'אין שיוך לשורת תקציב' })])]),
        el('td', { class: 'num muted', text: p.periods.length ? p.periods.join(', ') : '—' }),
        el('td', { class: 'c-tools' }, [button('תקן חלוקה', { action: 'edit-allocation', iconName: 'edit', kind: 'ghost', dataset: { personKey: p.key } })]),
      ])), { cls: 'tbl--compact', more: 10, noun: 'אנשים' }),
    ]));
  }
}

/** שורת דיווח ביומן */
function logRow(p, { teamName, lineLabel, valueOf, U, money }) {
  const assigned = lineLabel.get(p.lineId);
  return el('tr', { class: p.superseded ? 'row--superseded' : '' }, [
    el('td', { class: 'num', text: fmtDate(p.date) }),
    el('td', { text: teamName.get(p.teamId) || '—' }),
    el('td', {}, [
      el('span', { text: assigned || (p.person ? p.person : '— ללא שיוך —') }),
      p.person && assigned && !assigned.includes(p.person) ? el('span', { class: 'sub', text: `בדוח: ${p.person}` }) : null,
    ]),
    el('td', { class: `num ${p.hours < 0 ? 'neg' : ''}`.trim() }, [
      money && !p.lineId ? el('span', { class: 'muted', title: 'בלי שיוך לשורה אין תעריף', text: '—' }) : el('span', { text: U(valueOf(p.hours, p.lineId)) }),
      num(p.allocPct) && round2(num(p.allocPct)) !== 100
        ? el('span', { class: 'sub', text: money ? `${round2(num(p.allocPct))}% מהדיווח` : `${round2(num(p.allocPct))}% מתוך ${fmtU(p.sourceHours, 'hours')}` }) : null,
      // סך שהוקלד בגיליון, וחלק ממנו כבר מופיע בדוח — נספר רק מה שמעבר לדוח
      !p.superseded && num(p.enteredHours) !== num(p.hours)
        ? el('span', { class: 'sub', text: `מתוך ${U(valueOf(p.enteredHours, p.lineId))} שהוקלדו. היתר כבר בדוח` }) : null,
    ]),
    el('td', {}, [el('span', { class: `pill pill--${SOURCE_PILL[p.source] || 'muted'}`, text: sourceLabel(p.source) })]),
    el('td', { class: 'muted', text: p.superseded ? `הוחלף ע"י ${p.supersededBy}` : (p.note || p.fileName || '') }),
    el('td', { class: 'c-tools' }, p.entryId
      // רישום מטאב החשבונות שבוטל — נשאר בחישוב, ואפשר רק למחוק אותו
      ? [iconButton('trash', { action: 'delete-entry', title: 'מחיקה', danger: true, cls: 'iconbtn--sm', dataset: { entryId: p.entryId } })]
      : [
        iconButton('edit', { action: 'edit-progress', title: 'עריכה', cls: 'iconbtn--sm', dataset: { progressId: p.id } }),
        iconButton('trash', { action: 'delete-progress', title: 'מחיקה', danger: true, cls: 'iconbtn--sm', dataset: { progressId: p.id } }),
      ]),
  ]);
}

/** תווית קצרה לציר הגרף: יום/שבוע → 03.05, חודש → 05/26 */
function shortPeriod(key, period) {
  const [y, m, d] = String(key).split('-');
  if (period === 'month') return `${m}/${(y || '').slice(2)}`;
  return d ? `${d}.${m}` : key;
}

/** תווית תקופה לטבלה: חודש → "מאי 2026", שבוע → "10.05–16.05.2026", יום → "14.05.2026" */
function periodLabel(key, period) {
  if (period === 'month') return monthLabel(key);
  const [y, m, d] = String(key).split('-');
  if (!d) return key;
  if (period === 'week') {
    const end = new Date(Number(y), Number(m) - 1, Number(d) + 6);
    const e = `${String(end.getDate()).padStart(2, '0')}.${String(end.getMonth() + 1).padStart(2, '0')}.${end.getFullYear()}`;
    return `${d}.${m}–${e}`;
  }
  return `${d}.${m}.${y}`;
}

/** גישה לסיכום התקופתי מחוץ למודול (לייצוא) */
export const progressPeriods = (snap, period) => progressByPeriod(snap, period);

/* ============================================================
   טפסי קליטה
   ============================================================ */

/** טופס עדכון ביצוע ידני */
export function renderProgressForm(record, { snap }) {
  const p = record || {};
  return el('form', { class: 'modal-form', id: 'progress-form' }, [
    el('div', { class: 'grid-2' }, [
      field('תאריך', el('input', { class: 'input num', type: 'date', name: 'date', value: p.date || todayISO(), required: 'required' })),
      field('שעות שבוצעו', el('input', { class: 'input num', type: 'number', step: '0.25', name: 'hours', value: String(p.hours ?? ''), required: 'required' }),
        'אפשר גם מספר שלילי לתיקון דיווח קודם.'),
    ]),
    field('שורת תקציב', el('select', { class: 'select', name: 'target' },
      lineOptionsFor(snap.teams, p.lineId ? `${p.teamId}|${p.lineId}` : '', { emptyLabel: '— ללא שיוך לשורה —' })),
    'העלות נגזרת מהתעריף של השורה שנבחרה.'),
    field('הערה', el('input', { class: 'input', name: 'note', value: p.note || '', placeholder: 'לדוגמה: הערכה עד קבלת דוח החודש' })),
  ]);
}

/** אפשרויות בחירת שורת תקציב (מקובצות לפי צוות) */
export function lineOptionsFor(teams, selected, { emptyLabel = '— ללא שיוך —' } = {}) {
  return [
    el('option', { value: '', text: emptyLabel }),
    // שם הצוות חוזר גם בטקסט האופציה — ב-select סגור התווית של ה-optgroup אינה נראית
    ...teams.map((t) => el('optgroup', { label: t.name },
      t.lines.map((l) => el('option', {
        value: `${t.id}|${l.id}`,
        text: `${t.name} · ${l.personName ? `${l.personName} (${l.roleName})` : l.roleName}`,
        selected: `${t.id}|${l.id}` === selected ? 'selected' : null,
      })))),
  ];
}

/**
 * עורך אלוקציה: שורה לכל צוות שהאדם עובד בו, עם אחוז השעות שלו.
 * `dataset.imp` מטופל ב-app.js (שינוי) ו-`data-action` (הוספה/הסרה/איש צוות חדש).
 */
export function allocEditor({ personKey: key, splits, teams, hours = 0 }) {
  const total = splitsTotal(splits);
  const box = el('div', { class: 'alloc' });
  splits.forEach((sp, idx) => {
    box.append(el('div', { class: 'alloc__row' }, [
      el('select', { class: 'select select--sm', dataset: { imp: 'allocLine', personKey: key, idx: String(idx) } },
        lineOptionsFor(teams, `${sp.teamId}|${sp.lineId}`)),
      splits.length > 1 || !isFullSplit(splits)
        ? el('span', { class: 'alloc__pct' }, [
          el('input', {
            class: 'input input--sm num', type: 'number', min: '0', max: '100', step: '1',
            value: String(round2(sp.pct)), dataset: { imp: 'allocPct', personKey: key, idx: String(idx) },
          }),
          '%',
          hours ? el('span', { text: `≈ ${fmtU((num(hours) * num(sp.pct)) / 100, 'hours')} ש׳` }) : null,
        ])
        : null,
      splits.length > 1
        ? iconButton('close', { action: 'alloc-remove', title: 'הסרת השיוך', danger: true, cls: 'iconbtn--sm', dataset: { personKey: key, idx: String(idx) } })
        : null,
    ]));
  });
  if (!splits.length) {
    box.append(el('div', { class: 'alloc__row' }, [
      el('select', { class: 'select select--sm', dataset: { imp: 'allocLine', personKey: key, idx: '0' } }, lineOptionsFor(teams, '')),
    ]));
  }
  box.append(el('div', { class: 'alloc__tools' }, [
    el('button', { class: 'linkbtn', type: 'button', dataset: { action: 'alloc-add', personKey: key } }, [icon('plus'), 'צוות נוסף']),
    el('button', { class: 'linkbtn', type: 'button', dataset: { action: 'alloc-new-member', personKey: key } }, [icon('users'), 'איש צוות חדש']),
    splits.length > 1
      ? el('span', { class: `pill pill--${isFullSplit(splits) ? 'ok' : 'over'}`, text: `סה"כ ${isFullSplit(splits) ? 100 : round2(total)}%` })
      : null,
  ]));
  return box;
}

/** טופס הקמת איש צוות חדש מתוך דוח שעות */
export function renderNewMemberForm({ name, teams, roles, rateHint = 0, teamId = '' }) {
  return el('form', { class: 'modal-form', id: 'member-form' }, [
    el('p', { class: 'modal-text', text: 'תיווצר שורת תקציב על שמו בצוות שנבחר, והשעות שלו בדוח ישויכו אליה. אפשר לפצל אותו אחר כך בין כמה צוותים.' }),
    field('שם', el('input', { class: 'input', name: 'person', value: name || '', required: 'required' })),
    el('div', { class: 'grid-2' }, [
      field('צוות', el('select', { class: 'select', name: 'teamId' },
        teams.map((t) => el('option', { value: t.id, text: t.name, selected: t.id === teamId ? 'selected' : null })))),
      field('דרגה', el('select', { class: 'select', name: 'roleId' },
        roles.map((r) => el('option', { value: r.id, text: `${r.name} · ${fmtMoney(r.rate)}` })))),
    ]),
    el('div', { class: 'grid-2' }, [
      field('תעריף אישי', el('input', { class: 'input num', type: 'number', step: '10', name: 'rate', value: rateHint ? String(rateHint) : '' }),
        'ריק = התעריף של הדרגה בתעריפון.'),
      field('שעות מוערכות', el('input', { class: 'input num', type: 'number', step: '1', name: 'estHours', value: '0' }),
        'אפשר להשאיר 0 — השורה נועדה לקלוט את השעות שדווחו.'),
    ]),
  ]);
}

/** טופס תיקון אלוקציה בדיעבד */
export function renderAllocationForm({ person, splits, teams, scopes }) {
  const form = el('form', { class: 'modal-form', id: 'alloc-form' }, [
    el('p', { class: 'modal-text', text: `חלוקת השעות של ${person.name} בין הצוותים. השינוי חל על דיווחים שכבר נקלטו — כל דיווח מחולק מחדש לפי האחוזים החדשים, והסך הכולל (${fmtU(person.hours, 'hours')} שעות) נשמר.` }),
    field('היקף התיקון', el('select', { class: 'select', name: 'scope' },
      scopes.map((sc) => el('option', { value: sc.id, text: sc.label }))),
    'אפשר לתקן רק תקופת חיוב או דוח מסוים, אם החלוקה השתנתה באמצע.'),
  ]);
  const list = el('div', { class: 'alloc-list' });
  const row = (teamId = '', lineId = '', pct = '') => el('div', { class: 'alloc-list__row', dataset: { allocRow: '1' } }, [
    el('select', { class: 'select', dataset: { allocTarget: '1' } }, lineOptionsFor(teams, lineId ? `${teamId}|${lineId}` : '', { emptyLabel: '— בחר שורת תקציב —' })),
    el('input', { class: 'input num', type: 'number', min: '0', max: '100', step: '1', value: pct === '' ? '' : String(round2(pct)), dataset: { allocPct: '1' }, placeholder: '%' }),
    iconButton('close', { action: 'alloc-row-remove', title: 'הסרה', danger: true }),
  ]);
  const rows = (splits.length ? splits : [{ teamId: '', lineId: '', pct: 100 }]).map((sp) => row(sp.teamId, sp.lineId, sp.pct));
  list.append(...rows);
  form.append(field('חלוקה', list, 'הסכום צריך להיות 100%. שורה בלי אחוז לא תיכלל.'));
  form.append(el('div', {}, [button('צוות נוסף', { action: 'alloc-form-add', iconName: 'plus', kind: 'ghost' })]));
  form._allocRow = row;
  return form;
}

/** טופס פריסת צוות לשורות לפי אנשים */
export function renderSplitForm({ team, roles, people }) {
  const form = el('form', { class: 'modal-form', id: 'split-form' }, [
    el('p', { class: 'modal-text', text: `כל איש צוות יקבל שורה נפרדת בצוות "${team.name}", עם דרגה משלו ואפשרות לתעריף אישי. שורות דרגה ריקות שלא דווח עליהן יוסרו. מי שאינו ברשימה — להוסיף קודם במסך "אנשי צוות".` }),
  ]);
  const list = el('div', { class: 'split-list' });

  // הבחירה היא מהספרייה בלבד (select של אנשים), לא הקלדה חופשית
  const row = (personId = '', roleId = '') => el('div', { class: 'split-row', dataset: { personRow: '1' } }, [
    el('select', { class: 'select', dataset: { personPick: '1' }, 'aria-label': 'איש צוות' }, [
      el('option', { value: '', text: '— בחר איש צוות —' }),
      ...people.map((p) => el('option', {
        value: p.id, selected: p.id === personId ? 'selected' : null,
        text: [p.name, p.title].filter(Boolean).join(' · '),
      })),
    ]),
    el('select', { class: 'select', dataset: { personRole: '1' }, 'aria-label': 'דרגה' },
      roles.map((r) => el('option', { value: r.id, text: `${r.name} · ${fmtMoney(r.rate)}`, selected: r.id === roleId ? 'selected' : null }))),
    el('input', { class: 'input num', type: 'number', step: '10', min: '0', placeholder: 'תעריף אישי (רשות)', dataset: { personRate: '1' } }),
  ]);

  const roleByName = new Map(roles.map((r) => [String(r.name).trim().toLowerCase(), r.id]));
  // אנשים שכבר משויכים לצוות הזה בספרייה — מוצעים ראשונים
  const suggested = people.filter((p) => String(p.defaultTeamName || '').trim() === String(team.name || '').trim());
  for (const p of suggested) list.append(row(p.id, roleByName.get(String(p.title || '').trim().toLowerCase()) || ''));
  for (let i = suggested.length; i < Math.max(3, suggested.length + 2); i++) list.append(row());

  form.append(list);
  const add = button('שורה', { iconName: 'plus', kind: 'ghost' });
  add.addEventListener('click', () => list.append(row()));
  form.append(el('div', {}, [add]));
  return form;
}

/* ============================================================
   מסך ייבוא דוח שעות — ארבעה שלבים: המסמך · עמודות · שיוך אנשים · תצוגה מקדימה
   ============================================================ */

const TARGET_FIELD_OPTIONS = TARGET_FIELDS.map((f) => ({ id: f.id, label: f.label }));

function step(n, title, { meta = null, aside = null, collapsible = false, open = true } = {}, body = []) {
  const head = el(collapsible ? 'summary' : 'div', { class: 'istep__head' }, [
    el('span', { class: 'istep__num', text: String(n) }),
    el('span', { class: 'istep__title', text: title }),
    meta ? el('span', { class: 'istep__meta', text: meta }) : null,
    aside ? el('span', { class: 'istep__aside' }, [].concat(aside)) : null,
    collapsible ? el('span', { class: 'fold__chev', html: ICONS.chevronDown }) : null,
  ]);
  return el(collapsible ? 'details' : 'section', { class: 'istep', open: collapsible && open ? '' : null }, [head, el('div', { class: 'istep__body' }, body)]);
}


/** שורות שנקלטות אחרת ממה שכתוב בקובץ, או שנראות כמו טעות בו — מוצג לפני הקליטה */
export function importWarnings({ badDates, badPeriods, longDays, charges, absent }, overlap = 'skip') {
  const out = [];
  const rowsWith = (n) => (n === 1 ? 'בשורה אחת' : `ב-${n} שורות`);
  if (badDates.count) out.push(`${rowsWith(badDates.count)} התאריך לא נקרא. למשל "${badDates.sample}" יירשם בתאריך ${fmtDate(badDates.date)}.`);
  if (badPeriods.count) out.push(`${rowsWith(badPeriods.count)} תקופת החיוב לא נקראה (למשל "${badPeriods.sample}"), ולכן הכפילויות בהן מזוהות לפי תאריך הביצוע.`);
  if (longDays.length) {
    const d = longDays[0];
    out.push(`יותר מ-24 שעות ביום אחד: ${d.person || 'ללא שם'}, ${fmtHours(d.hours)} שעות ב-${fmtDate(d.date)}${longDays.length > 1 ? `, ועוד ${longDays.length - 1} מקרים` : ''}. כדאי לבדוק שעמודת השעות היא הנכונה.`);
  }
  if (charges?.nameless.rows) out.push(`${rowsWith(charges.nameless.rows)} בלי שם של עובד (${fmtU(charges.nameless.hours, 'hours')} שעות) לא ייקלטו.`);
  if (absent?.rows && overlap !== 'replace') {
    out.push(`${absent.rows === 1 ? 'חיוב אחד שכבר דווח' : `${absent.rows} חיובים שכבר דווחו`} (${fmtU(absent.hours, 'hours')} שעות) באותם ימים לא נמצאים בקובץ, ונשארים במערכת. אם הקובץ הוא תיקון שלהם, למשל תאריך שהשתנה, יש לבחור "החלף".`);
  }
  return out;
}

const US_DATES = 'התאריכים בקובץ כתובים בסדר אמריקאי (חודש/יום/שנה), וכך הם נקראו.';

/** שעות בדיוק מלא (3.25): בהשוואת דוח מול מערכת עיגול לספרה אחת מסתיר את ההפרש */
const exactHours = (n) => (num(n) < 0 ? '−' : '') + Math.abs(round2(num(n))).toLocaleString('en-US', { maximumFractionDigits: 2 });

/** חיובים שקיימים במערכת בשעות אחרות: לא נקלטים ולא מתעדכנים בלי החלטה. changed — {rows,hours,was,sample} */
function changedNotice(changed, overlap) {
  if (!changed.rows || (overlap !== 'skip' && overlap !== 'update')) return null;
  const x = changed.sample;
  const what = `${changed.rows === 1 ? 'שורה אחת' : `${changed.rows} שורות`} עם שעות שונות ממה שכבר דווח: בקובץ ${exactHours(changed.hours)} שעות, ובמערכת ${exactHours(changed.was)}${
    x ? ` (למשל ${x.person}, ${fmtDate(x.date)})` : ''}.`;
  return notice(overlap === 'update' ? `${what} המערכת תתעדכן לפי הקובץ.` : `${what} הן לא ייקלטו. כדי לעדכן לפי הקובץ יש לבחור למטה "עדכן".`, 'warn');
}

function sheetsNotice(names) {
  if (!names.length) return null;
  return notice(`בקובץ יש ${names.length === 1 ? 'גיליון נוסף' : `${names.length} גיליונות נוספים`} עם שעות שלא ייקלטו עכשיו: ${names.slice(0, 4).map((n) => `"${n}"`).join(', ')}${names.length > 4 ? '…' : ''}. אפשר לבחור גיליון אחר, או "כל הגיליונות יחד" אם הוא מופיע ברשימה.`, 'warn');
}

/** מה לעשות בשורות שכבר דווחו — אותו שדה בדוח של עסקה אחת ובדוח מצרפי */
function overlapField({ overlap, sourceKind, replaced, hint = null }) {
  const doc = sourceKind === 'invoice' ? ['חשבונות', 'דוחות שעות'] : ['דוחות שעות', 'חשבונות'];
  return [
    field('שורות שכבר דווחו בעבר', el('select', { class: 'select', dataset: { imp: 'overlap' } }, [
      el('option', { value: 'skip', text: 'קלוט רק חיובים חדשים (מומלץ)', selected: overlap === 'skip' ? 'selected' : null }),
      el('option', { value: 'update', text: 'קלוט חדשים, ועדכן חיובים ששעותיהם השתנו', selected: overlap === 'update' ? 'selected' : null }),
      el('option', { value: 'replace', text: 'החלף את הדיווחים הקודמים של אותה תקופה', selected: overlap === 'replace' ? 'selected' : null }),
      el('option', { value: 'add', text: 'הוסף בכל זאת (ייספר פעמיים)', selected: overlap === 'add' ? 'selected' : null }),
    ]), hint, { note: true }),
    overlap === 'replace' ? notice(`${replaced ? `${replaced} דיווחים קודמים יוחלפו בתוכן הקובץ` : 'לא נמצאו דיווחים קודמים להחלפה'}. מוחלפים רק ${doc[0]} של אותם אנשים ולאותה תקופה. ${doc[1]}, הזנות ידניות ואנשים שאינם בקובץ לא נמחקים.`, replaced ? 'warn' : '') : null,
  ].filter(Boolean);
}

export function renderProgressImportPreview({
  sheets, sheetIndex, headerRow, mapping, people, peopleAlloc, cumulative, sourceKind = 'import', teams,
  res, plan, overlap = 'skip', knownPeriods = [], billedPeriods = [], peopleMatch = {}, sub = false, otherSheets = [], matter = null, dealName = '',
}) {
  const { records, unmatched, skipped, duplicates, dateRange, billPeriods } = res;
  const wrap = el('div', { class: 'import' });
  // לאיזו עסקה נכנסות השעות — ומה הדוח עצמו אומר על התיק
  if (!sub) {
    const how = { memory: 'לפי שיוך קודם', code: 'לפי מספר התיק', name: 'לפי שם העסקה' }[matter?.how];
    wrap.append(el('div', { class: `notice${matter && !how ? ' notice--warn' : ''}` }, [icon(matter && !how ? 'alert' : 'info'), el('span', {
      text: !matter ? `השעות ייקלטו לעסקה "${dealName}". בדוח לא מצוין תיק.`
        : how ? `הדוח הוא של תיק "${matter.label}" — תואם לעסקה "${dealName}" (${how}).`
          : `הדוח הוא של תיק "${matter.label}", שלא הותאם לאף עסקה. השעות ייקלטו לעסקה הפתוחה "${dealName}" — ודא שזו העסקה הנכונה. השיוך ייזכר לדוחות הבאים.`,
    })]));
  }
  const sheet = sheets[sheetIndex] || {};
  const nums = sheet.pageNumbers || [];

  /* ---- 1. המסמך ---- */
  const docBody = [];
  if (sheet.pages > 1 || sheets.length > 1) {
    const spread = nums.length > 1 ? ` (עמודים ${nums[0]}–${nums[nums.length - 1]})` : nums.length ? ` (עמוד ${nums[0]})` : '';
    docBody.push(el('div', { class: 'notice' }, [icon('info'), el('span', { text: sheet.pages > 1
      ? `הטבלה משתרעת על ${sheet.pages} עמודים${spread} — כולם נקראו כטבלה אחת וההגדרות כאן חלות על כולם.${sheets.length > 1 ? ' בקובץ יש טבלאות נוספות במבנה אחר — אפשר לעבור אליהן בבורר הטבלה.' : ''}`
      : `בקובץ זוהו ${sheets.length} טבלאות במבנה שונה. נבחרה זו שנראית כמו דוח שעות${spread}; אפשר להחליף בבורר הטבלה.` })]));
  }
  if (sheets.length > 1) {
    docBody.push(field('טבלה / גיליון', el('select', { class: 'select', dataset: { imp: 'sheet' } },
      sheets.map((s, i) => el('option', { value: String(i), text: s.rows ? `${s.name} · ${s.rows.length} שורות` : s.name, selected: i === sheetIndex ? 'selected' : null })))));
  }
  docBody.push(sheetsNotice(otherSheets));
  docBody.push(el('div', { class: 'grid-3' }, [
    field('סוג המסמך', el('select', { class: 'select', dataset: { imp: 'sourceKind' } }, [
      el('option', { value: 'import', text: 'דוח שעות', selected: sourceKind === 'invoice' ? null : 'selected' }),
      el('option', { value: 'invoice', text: 'חשבון', selected: sourceKind === 'invoice' ? 'selected' : null }),
    ]), sourceKind === 'invoice'
      ? 'חשבון הוא המקור הסופי: מחליף את דוח השעות וההזנה הידנית של אותה תקופת חיוב.'
      : 'דוח שעות מחליף הזנה ידנית של אותה תקופה; חשבון שיגיע אחריו יחליף אותו.'),
    field('סוג הדוח', el('select', { class: 'select', dataset: { imp: 'cumulative' } }, [
      el('option', { value: '0', text: 'שעות לתקופה', selected: cumulative ? null : 'selected' }),
      el('option', { value: '1', text: 'סך מצטבר מתחילת העסקה', selected: cumulative ? 'selected' : null }),
    ]), cumulative ? 'ייקלט רק ההפרש מול מה שכבר דווח — כדי לא לספור פעמיים.' : 'כל שורה בדוח נוספת לשעות שכבר דווחו.'),
    field('שורת הכותרות', el('input', { class: 'input num', type: 'number', min: '1', value: String(headerRow + 1), dataset: { imp: 'headerRow' } })),
  ]));

  // תקופת החיוב שזוהתה בדוח — זו הזהות שמונעת כפילות בין דוחות
  if (billPeriods.length) {
    docBody.push(knownPeriods.length
      ? notice(`לתקופת חיוב ${knownPeriods.join(', ')} כבר יובא ${sourceKind === 'invoice' ? 'חשבון' : 'דוח שעות'}. חיובים שכבר דווחו בה ידולגו, וחדשים ייקלטו.`, 'over')
      : notice(`זוהתה תקופת חיוב: ${billPeriods.join(', ')}. `));
  }
  if (billedPeriods.length) docBody.push(notice(`לתקופת חיוב ${billedPeriods.join(', ')} כבר נקלט חשבון, והוא הקובע: שורות הדוח של אותם אנשים יישמרו ביומן ולא ייספרו.`));
  if (res.dateOrder === 'mdy') docBody.push(notice(US_DATES));
  // חפיפה בין דוחות — רלוונטי רק בדוח לתקופה
  if (!cumulative) {
    docBody.push(changedNotice(res.charges.changed, overlap));
    docBody.push(...overlapField({
      overlap, sourceKind, replaced: plan.replaces.length,
      hint: `כל חיוב מושווה לפי שם, תאריך ושעות. ${duplicates ? `זוהו ${duplicates} שורות שכבר דווחו.` : 'לא זוהתה חפיפה עם דיווחים קיימים.'}${
        dateRange ? ` הדוח מכסה ${fmtDate(dateRange.from)} עד ${fmtDate(dateRange.to)}.` : ''}`,
    }));
  }
  // חלק מדוח מצרפי: הגדרות המסמך נקבעות במסך הדוח ומשותפות לכל התיקים
  if (sub) wrap.append(el('div', { class: 'notice' }, [icon('info'), el('span', { text: 'כאן משייכים את האנשים של התיק הזה לשורות התקציב של העסקה. סוג המסמך והטיפול בכפילויות נקבעים במסך הדוח המצרפי.' })]));
  else wrap.append(step(1, 'המסמך', {}, docBody));

  /* ---- 2. עמודות — מקופל כשהזיהוי האוטומטי מצא את המינימום (תאריך + שעות + שם) ---- */
  const rows = sheets[sheetIndex].rows;
  const header = rows[headerRow] || [];
  const found = Object.entries(mapping).filter(([, idx]) => idx !== undefined && idx !== null && idx >= 0);
  const label = (id) => TARGET_FIELD_OPTIONS.find((f) => f.id === id)?.label || id;
  const complete = ['date', 'hours', 'personName'].every((k) => mapping[k] !== undefined && mapping[k] !== null && mapping[k] >= 0);
  const mapTable = el('div', { class: 'tbl-scroll' }, el('table', { class: 'tbl tbl--compact' }, [
    el('thead', {}, el('tr', {}, [el('th', { text: 'עמודה בקובץ' }), el('th', { text: 'דוגמה' }), el('th', { text: 'שדה במערכת' })])),
    el('tbody', {}, header.map((h, idx) => {
      const sample = (rows.slice(headerRow + 1).find((r) => r && r[idx] !== null && r[idx] !== undefined) || [])[idx];
      const current = Object.entries(mapping).find(([, v]) => v === idx)?.[0] || '';
      return el('tr', {}, [
        el('td', { text: String(h ?? `עמודה ${idx + 1}`) }),
        el('td', { class: 'muted', text: sample === null || sample === undefined ? '—' : String(sample) }),
        el('td', {}, [el('select', { class: 'select select--sm', dataset: { imp: 'map', col: String(idx) } }, [
          el('option', { value: '', text: '— התעלם —' }),
          ...TARGET_FIELD_OPTIONS.map((f) => el('option', { value: f.id, text: f.label, selected: f.id === current ? 'selected' : null })),
        ])]),
      ]);
    })),
  ]));
  wrap.append(step(2, 'עמודות', {
    meta: complete ? `זוהו ${found.length} עמודות` : 'חסרה עמודה חיונית — בדוק את המיפוי',
    aside: complete ? null : el('span', { class: 'pill pill--risk', text: 'נדרשת בדיקה' }),
    collapsible: true, open: !complete,
  }, [
    el('p', { class: 'muted', text: found.length ? found.map(([id, idx]) => `${label(id)} ← "${String(header[idx] ?? '').trim()}"`).join(' · ') : 'לא זוהו עמודות — ודא ששורת הכותרות נכונה.' }),
    mapTable,
  ]));

  /* ---- 3. שיוך אנשים לשורות התקציב — כולל אלוקציה של אותו אדם בין כמה צוותים ---- */
  if (people.length) {
    const missing = people.filter((p) => !(peopleAlloc[p.key] || []).length).length;
    const offBalance = people.filter((p) => splitsTotal(peopleAlloc[p.key]) > 0 && !isFullSplit(peopleAlloc[p.key])).length;
    wrap.append(step(3, 'שיוך לשורות התקציב', {
      meta: `${people.length} שמות`,
      aside: [
        missing ? el('span', { class: 'pill pill--risk', text: `${missing} ללא שיוך` }) : el('span', { class: 'pill pill--ok', text: 'כולם משויכים' }),
        offBalance ? el('span', { class: 'pill pill--over', text: `${offBalance} חלוקה שאינה 100%` }) : null,
      ],
    }, [
      el('p', { class: 'muted', text: 'העלות נגזרת מהתעריף של השורה שנבחרה. מי שעובד בכמה צוותים — "צוות נוסף" ופיצול באחוזים (למשל 80/20). השיוך נזכר לייבוא הבא.' }),
      // שיוך מהיר: בוחרים צוות וכל אדם מוצמד לשורה שלו בו (לפי שם, ואם אין — לפי הדרגה שבדוח)
      el('div', { class: 'people-bulk' }, [
        el('span', { text: 'שיוך מהיר של כולם לצוות:' }),
        el('select', { class: 'select select--sm', dataset: { imp: 'personTeamBulk' } }, [
          el('option', { value: '', text: '— בחר צוות —' }),
          ...teams.map((t) => el('option', { value: t.id, text: t.name })),
        ]),
      ]),
      el('div', { class: 'tbl-wrap' }, el('table', { class: 'tbl tbl--compact' }, [
        el('thead', {}, el('tr', {}, [
          el('th', { text: 'עורך דין / עובד' }), el('th', { text: 'שורות' }), el('th', { text: 'שעות' }),
          el('th', { text: 'תעריף בדוח' }), el('th', { text: 'שורת תקציב' }),
        ])),
        el('tbody', {}, people.map((p) => {
          const splits = peopleAlloc[p.key] || [];
          return el('tr', { class: splits.length ? '' : 'row--attention' }, [
            el('td', {}, [
              el('span', { class: 'strong', text: p.name }),
              peopleMatch[p.key] ? el('span', { class: 'sub', text: peopleMatch[p.key] }) : null,
              (p.variants || []).length > 1 ? el('span', { class: 'sub', text: `בדוח: ${p.variants.join(' · ')}` }) : null,
            ]),
            el('td', { class: 'num', text: String(p.rows) }),
            el('td', { class: 'num', text: fmtU(p.hours, 'hours') }),
            el('td', { class: 'num muted', text: p.rateHint ? fmtMoney(p.rateHint) : '—' }),
            el('td', {}, [allocEditor({ personKey: p.key, splits, teams, hours: p.hours })]),
          ]);
        })),
      ])),
      el('label', { class: 'inline-check' }, [
        el('input', { type: 'checkbox', checked: 'checked', dataset: { imp: 'rememberPeople' } }),
        el('span', { text: 'לזכור את השיוך והחלוקה לייבוא הבא' }),
      ]),
    ]));
  }

  /* ---- 4. תצוגה מקדימה ---- */
  // רק מה שבאמת ייקלט: שורה בלי שיוך לא נקלטת, וכפילות מדולגת במצב "דלג"
  const counted = plan.list;
  const totalHours = counted.reduce((s, r) => s + num(r.hours), 0);
  const warnings = importWarnings(res, overlap).map((text) => notice(text, 'warn'));
  wrap.append(step(people.length ? 4 : 3, 'תצוגה מקדימה', {
    meta: `${counted.length} דיווחים · ${fmtU(totalHours, 'hours')} שעות ייקלטו`,
    aside: [
      duplicates ? el('span', { class: 'pill pill--muted', text: `${duplicates} כבר דווחו` }) : null,
      skipped ? el('span', { class: 'pill pill--muted', text: `${skipped} שורות דולגו` }) : null,
      unmatched.length ? el('span', { class: 'pill pill--over', text: `ללא שיוך: ${unmatched.slice(0, 3).join(', ')}${unmatched.length > 3 ? '…' : ''}` }) : null,
    ],
  }, records.length ? [...warnings, el('div', { class: 'tbl-scroll' }, el('table', { class: 'tbl tbl--compact' }, [
    el('thead', {}, el('tr', {}, [el('th', { text: 'תאריך' }), el('th', { text: 'עורך דין' }), el('th', { text: 'שעות' }), el('th', { text: 'הערה' })])),
    el('tbody', {}, records.slice(0, 60).map((r) => el('tr', { class: (!r.lineId || (r.duplicate && (overlap === 'skip' || overlap === 'update')) || (r.changed && overlap === 'skip')) ? 'row--dupe' : '' }, [
      el('td', { class: 'num', text: fmtDate(r.date) }),
      el('td', { text: r.person || '—' }),
      el('td', { class: 'num', text: fmtU(r.hours, 'hours') }),
      el('td', { class: 'muted', text: [!r.lineId ? 'לא שויך לשורה — לא ייקלט'
        : r.duplicate ? `כבר דווח${overlap === 'skip' || overlap === 'update' ? ' — ידולג' : ''}`
          : r.changed ? `דווחו ${fmtU(r.existingHours, 'hours')} שעות${overlap === 'skip' ? ' — לא ייקלט' : overlap === 'update' ? ' — יעודכן' : ''}` : '', r.note].filter(Boolean).join(' · ') }),
    ]))),
  ]))] : [el('p', { class: 'muted', text: 'לא נמצאו שורות לקליטה — בדוק את מיפוי העמודות ואת שורת הכותרות.' })]));
  return wrap;
}


/* ============================================================
   דוח מצרפי — כמה עסקאות בקובץ אחד
   ============================================================ */

const MATTER_HOW = {
  memory: ['זכור משיוך קודם', 'info'], code: ['לפי מספר התיק', 'ok'], name: ['לפי שם העסקה', 'ok'],
  manual: ['שיוך ידני', 'muted'], new: ['עסקה חדשה', 'info'],
};

export function renderMultiImportPreview({
  sheets, sheetIndex, header, mapping, matterMode, splitMode, parts, unassigned, deals,
  cumulative, sourceKind = 'import', overlap = 'skip', message = '', otherSheets = [],
}) {
  const wrap = el('div', { class: 'import' });
  if (message) wrap.append(notice(message, 'warn'));

  /* ---- 1. המסמך ---- */
  const docBody = [];
  if (sheets.length > 1) {
    docBody.push(field('טבלה / גיליון', el('select', { class: 'select', dataset: { imp: 'sheet' } },
      sheets.map((s, i) => el('option', { value: String(i), text: s.rows ? `${s.name} · ${s.rows.length} שורות` : s.name, selected: i === sheetIndex ? 'selected' : null })))));
  }
  const colValue = splitMode === 'column' && mapping.matter !== undefined ? `col:${mapping.matter}` : (matterMode === 'header' || splitMode === 'header' ? 'header' : 'auto');
  docBody.push(el('div', { class: 'grid-3' }, [
    field('איך מזוהה התיק', el('select', { class: 'select', dataset: { imp: 'matterCol' } }, [
      el('option', { value: 'header', text: 'כותרת-ביניים מעל כל תיק', selected: colValue === 'header' ? 'selected' : null }),
      ...header.map((h, i) => (String(h ?? '').trim()
        ? el('option', { value: `col:${i}`, text: `עמודה: ${String(h).trim()}`, selected: colValue === `col:${i}` ? 'selected' : null })
        : null)),
    ]), 'המערכת מחפשת עמודת תיק בכל שורה, ואם אין — כותרת-ביניים מעל כל בלוק שורות. אפשר לכפות כאן אחת מהשיטות.'),
    field('סוג המסמך', el('select', { class: 'select', dataset: { imp: 'sourceKind' } }, [
      el('option', { value: 'import', text: 'דוח שעות', selected: sourceKind === 'invoice' ? null : 'selected' }),
      el('option', { value: 'invoice', text: 'חשבון', selected: sourceKind === 'invoice' ? 'selected' : null }),
    ])),
    field('סוג הדוח', el('select', { class: 'select', dataset: { imp: 'cumulative' } }, [
      el('option', { value: '0', text: 'שעות לתקופה', selected: cumulative ? null : 'selected' }),
      el('option', { value: '1', text: 'סך מצטבר מתחילת העסקה', selected: cumulative ? 'selected' : null }),
    ])),
  ]));
  docBody.push(sheetsNotice(otherSheets));
  const sum = (f) => parts.reduce((s, p) => s + (f(p.stats || {}) || 0), 0);
  const live = parts.filter((p) => p.stats && !p.done);
  const ofCharges = (slot, f = 'hours') => live.reduce((s, p) => s + num(p.stats.charges[slot][f]), 0);
  if (!cumulative) {
    docBody.push(changedNotice({ rows: ofCharges('changed', 'rows'), hours: ofCharges('changed'), was: ofCharges('changed', 'was'), sample: live.map((p) => p.stats.charges.changed.sample).find(Boolean) }, overlap));
  }
  if (!cumulative) docBody.push(...overlapField({ overlap, sourceKind, replaced: sum((s) => s.replaced) }));
  if (parts.some((p) => p.stats?.dateOrder === 'mdy')) docBody.push(notice(US_DATES));
  if (unassigned.rows) {
    docBody.push(el('div', { class: 'notice notice--warn' }, [icon('alert'), el('span', { text: `${unassigned.rows} שורות חיוב (${fmtU(unassigned.hours, 'hours')} שעות) אינן משויכות לאף תיק — הן לא ייקלטו.` })]));
  }
  wrap.append(step(1, 'המסמך', {}, docBody));

  /* ---- 2. התיקים שבדוח ---- */
  const open = parts.filter((p) => !p.target).length;
  const missing = sum((s) => s.missing);
  const total = parts.reduce((s, p) => s + (p.done ? 0 : p.stats?.hours || 0), 0);
  const odd = parts.filter((p) => !p.done && p.stats?.warnings.length);
  const byDeal = new Map();
  for (const p of parts) if (p.stats && !p.done) byDeal.set(p.target, [...(byDeal.get(p.target) || []), p.label]);
  const sharedDeals = [...byDeal].filter(([, l]) => l.length > 1).map(([id, l]) => `${l.map((x) => `"${x}"`).join(' + ')} ← ${deals.find((d) => d.id === id)?.name || ''}`);
  /** לאן הלכה כל שעה בדוח — החלקים מסתכמים לסך הקובץ, ולכן שום דבר לא נעלם בלי שיוצג */
  const hoursBalance = () => {
    if (cumulative || parts.some((p) => p.done)) return null;
    const all = parts.reduce((s, p) => s + p.hours, 0) + unassigned.hours;
    const skips = overlap === 'skip' || overlap === 'update';
    const bits = [
      [total, 'ייקלטו'], [skips ? ofCharges('same') : 0, 'כבר דווחו'], [overlap === 'skip' ? ofCharges('changed') : 0, 'שונות ממה שדווח'],
      [ofCharges('lost'), 'של מי שלא שויך'], [parts.reduce((s, p) => s + (p.stats ? 0 : p.hours), 0), 'בתיקים בלי עסקה או שדולגו'], [unassigned.hours, 'בלי תיק'],
    ].filter(([h], i) => !i || round2(h)).map(([h, t]) => `${exactHours(h)} ${t}`);
    return notice(`בקובץ ${exactHours(all)} שעות: ${bits.join(' · ')}.`);
  };
  const tbody = parts.map((p) => {
    const st = p.stats;
    const how = MATTER_HOW[p.how];
    return el('tr', { class: p.target ? '' : 'row--attention' }, [
      el('td', {}, [
        el('span', { class: 'strong', text: p.label }),
        how && p.target && p.target !== 'skip' ? el('span', { class: 'sub', text: how[0] }) : null,
      ]),
      el('td', { class: 'num', text: String(p.rows.length) }),
      el('td', { class: 'num', text: fmtU(p.hours, 'hours') }),
      el('td', {}, [el('select', { class: 'select select--sm', dataset: { imp: 'matterTarget', key: p.key }, 'aria-label': `עסקה לתיק ${p.label}`, disabled: p.done ? '' : null }, [
        el('option', { value: '', text: '— בחר עסקה —', selected: p.target ? null : 'selected' }),
        el('option', { value: 'new', text: '＋ עסקה חדשה…' }),
        el('option', { value: 'skip', text: 'דלג — לא לקלוט', selected: p.target === 'skip' ? 'selected' : null }),
        ...deals.map((d) => el('option', { value: d.id, text: [d.code, d.name].filter(Boolean).join(' · '), selected: p.target === d.id ? 'selected' : null })),
      ])]),
      el('td', {}, !st ? [el('span', { class: 'muted', text: '—' })] : [
        st.noTeams ? el('span', { class: 'pill pill--over', text: 'אין צוותים בעסקה' })
          : st.missing ? el('span', { class: 'pill pill--risk', text: `${st.missing} מתוך ${st.people} ללא שיוך` })
            : el('span', { class: 'pill pill--ok', text: `${st.people} משויכים` }),
        ' ',
        p.done ? null : button('שיוך', { action: 'multi-people', size: 'sm', dataset: { key: p.key }, title: 'שיוך האנשים של התיק לשורות התקציב' }),
      ]),
      el('td', { class: 'num', text: st ? fmtU(st.hours, 'hours') : '—' }),
      el('td', { class: 'muted', text: p.done ? 'נקלט' : !st ? (p.target === 'skip' ? 'לא ייקלט' : 'ממתין לשיוך')
        : [`${st.records} דיווחים`, ...(cumulative ? [] : [
          st.duplicates && (overlap === 'skip' || overlap === 'update') ? `${st.duplicates} כבר דווחו` : '',
          st.charges.changed.rows && (overlap === 'skip' || overlap === 'update') ? `${st.charges.changed.rows} בשעות שונות` : '',
        ])].filter(Boolean).join(' · ') }),
    ]);
  });
  wrap.append(step(2, 'התיקים שבדוח', {
    meta: `${parts.length} תיקים · ${fmtU(total, 'hours')} שעות ייקלטו`,
    aside: [
      open ? el('span', { class: 'pill pill--risk', text: `${open} תיקים ללא עסקה` }) : null,
      missing ? el('span', { class: 'pill pill--over', text: `${missing} אנשים ללא שיוך` }) : null,
    ],
  }, parts.length ? [
    el('p', { class: 'muted', text: 'כל תיק נקלט לעסקה שלו, והשורות שלו נשמרות כקובץ אקסל נפרד בתיקיית העסקה. תיק שלא זוהה — בחר לו עסקה או הקם חדשה; הבחירה נזכרת לדוח הבא.' }),
    el('div', { class: 'tbl-scroll' }, el('table', { class: 'tbl tbl--compact' }, [
      el('thead', {}, el('tr', {}, ['תיק בדוח', 'שורות', 'שעות בדוח', 'עסקה במערכת', 'אנשים', 'שעות לקליטה', 'מצב'].map((t) => el('th', { text: t })))),
      el('tbody', {}, tbody),
    ])),
    hoursBalance(),
    sharedDeals.length ? notice(`כמה תיקים מהדוח נקלטים לאותה עסקה: ${sharedDeals.join(' · ')}. אם אחד מהם שייך לעסקה אחרת, יש לשנות אותו בטבלה.`, 'warn') : null,
    ...odd.slice(0, 4).map((p) => notice(`תיק "${p.label}": ${p.stats.warnings.join(' ')}`, 'warn')),
    odd.length > 4 ? notice(`ב-${odd.length - 4} תיקים נוספים יש הערות דומות. הן מופיעות במסך "שיוך" של כל תיק.`, 'warn') : null,
    el('label', { class: 'inline-check' }, [
      el('input', { type: 'checkbox', checked: 'checked', dataset: { imp: 'rememberPeople' } }),
      el('span', { text: 'לזכור את שיוך האנשים לייבוא הבא' }),
    ]),
  ] : [el('p', { class: 'muted', text: 'לא זוהו תיקים בדוח — בחר למעלה את העמודה שמזהה את התיק.' })]));
  return wrap;
}

/** טופס קצר להקמת עסקה לתיק שהופיע בדוח המצרפי ואינו קיים במערכת */
export function renderMatterDealForm({ label, name, code, client = '' }) {
  return el('form', { class: 'modal-form', id: 'matter-deal-form' }, [
    el('p', { class: 'modal-text', text: `בדוח: "${label}". העסקה מוקמת מיד עם צוותי ברירת המחדל, והאנשים שבדוח משויכים לשורות לפי הדרגה/התעריף — אפשר לתקן ב"שיוך".` }),
    field('שם העסקה', el('input', { class: 'input', name: 'name', value: name || '', required: 'required' })),
    el('div', { class: 'grid-2' }, [
      field('מספר תיק', el('input', { class: 'input', name: 'code', value: code || '' })),
      field('לקוח', el('input', { class: 'input', name: 'client', value: client })),
    ]),
  ]);
}
