// ui-admin.js — מסכי ניהול: הגדרות עסקה, ספריית אנשי הצוות, תעריפונים, וטפסי המודאלים
// (עסקה חדשה, בורר אנשים, אנשי קשר, ייבוא תקציב).

import {
  DEAL_STATUSES, FEE_MODELS, DEAL_TYPES, dealTypeOf, fmtMoney, fmtHours, fmtPct, normRoleName, personKey,
  factorPct, MAX_FACTOR_PCT, feeNoteOf, localISO, todayISO, FEATURES,
} from './model.js';
import { BUILD } from './version.js';
import {
  el, icon, field, fact, button, iconButton, menu, card, table, limitItems, emptyState, fmtDate, fmtDelta,
  infoTip, notice,
} from './ui-kit.js';

/* ============================================================
   הגדרות עסקה — שני טורים: כותרת | שדות. ההסבר על כל מקטע מאחורי ⓘ;
   רק אזהרה (מחיקה) נשארת גלויה.
   ============================================================ */

function srow(title, text, body, cls = '', { visible = false } = {}) {
  return el('section', { class: `srow ${cls}`.trim() }, [
    el('div', { class: 'srow__info' }, [
      el('h2', { class: 'srow__title' }, [title, text && !visible ? infoTip(text) : null]),
      text && visible ? el('p', { class: 'srow__text', text }) : null,
    ]),
    el('div', { class: 'srow__body' }, [].concat(body)),
  ]);
}

export function renderDealSettings(root, { snap, rateCards }) {
  const d = snap.deal;
  const form = el('form', { class: 'settings', id: 'deal-form', autocomplete: 'off' });

  form.append(srow('פרטי העסקה', 'תאריך היעד משמש גם לתחזית לסיום לפי קצב לוח הזמנים, כשלא הוזן אחוז התקדמות.', [
    el('div', { class: 'grid-2' }, [
      field('שם העסקה', el('input', { class: 'input', name: 'name', value: d.name, required: 'required' })),
      field('לקוח', el('input', { class: 'input', name: 'client', value: d.client, placeholder: 'שם הלקוח' })),
      field('מספר עסקה / תיק', el('input', { class: 'input', name: 'code', value: d.code, placeholder: 'לדוגמה: M&A-2026-04' })),
      dealTypeField(d),
      field('סטטוס', el('select', { class: 'select', name: 'status' }, DEAL_STATUSES.map((s) => el('option', { value: s.id, text: s.label, selected: s.id === d.status ? 'selected' : null }))),
        'עסקה שנסגרה או בארכיון יוצאת מהסרגל ומתיק העסקאות הפתוחות.'),
      field('תאריך פתיחה', el('input', { class: 'input num', type: 'date', name: 'startDate', value: d.startDate })),
      field('תאריך סגירה יעד', el('input', { class: 'input num', type: 'date', name: 'targetDate', value: d.targetDate })),
    ]),
    field('הערות', el('textarea', { class: 'input', name: 'notes', rows: '3', text: d.notes })),
  ]));

  form.append(srow('שכר טרחה ותקציב', 'מודל החיוב והתקרה קובעים את הרווחיות ואת התעריפים האפקטיביים. מקדם החריגה מגדיל את השעות המוערכות לשעות התקציב.', [
    el('div', { class: 'grid-2' }, [
      ...feeFields(d),
      factorField(d.overrunFactor),
      field('תעריפון', el('select', { class: 'select', name: 'rateCardId' }, rateCards.map((c) => el('option', { value: c.id, text: c.name, selected: c.id === d.rateCardId ? 'selected' : null }))),
        'החלפת תעריפון מתאימה את השורות לפי שם הדרגה.'),
      field('התקדמות מדווחת (%)', el('input', { class: 'input num', type: 'number', step: '5', min: '0', max: '100', name: 'progressPct', value: String(d.progressPct) }),
        'הבסיס לתחזית לסיום. 0 = לפי קצב לוח הזמנים.'),
    ]),
    el('div', { class: 'form-actions' }, [
      el('button', { class: 'btn btn--sm', type: 'submit' }, [icon('check'), 'שמור']),
      el('span', { class: 'field__hint', text: 'השינויים נשמרים אוטומטית ביציאה מכל שדה.' }),
    ]),
  ]));
  root.append(el('section', { class: 'card card--pad' }, [form]));

  const extra = el('div', { class: 'settings' });
  extra.append(srow('תקציב בסיס', 'קיבוע התקציב המאושר כדי לזהות זחילת היקף: כל שינוי אחריו מוצג כסטייה בניתוח (₪).', [
    d.baseline
      ? el('div', { class: 'facts' }, [
        fact('תקציב הבסיס', fmtMoney(d.baseline.budgetCost)),
        fact('נקבע בתאריך', fmtDate(localISO(new Date(d.baseline.capturedAt)))),
        fact('התקציב הנוכחי', fmtMoney(snap.budgetCost)),
        fact('סטייה', fmtDelta(snap.baselineDelta.delta, 'money'), snap.baselineDelta.delta > 0 ? 'neg' : ''),
      ])
      : el('p', { class: 'muted', text: 'טרם נקבע תקציב בסיס.' }),
    el('div', { class: 'form-actions form-actions--wrap' }, [
      button(d.baseline ? 'עדכן לתקציב הנוכחי' : 'קבע תקציב בסיס', { action: 'capture-baseline', iconName: 'flag' }),
      d.baseline ? button('בטל בסיס', { action: 'clear-baseline', kind: 'ghost' }) : null,
    ]),
  ]));

  // קבצי העסקה נשמרים בתיקיית העבודה — אותו חיבור של קובץ הנתונים (מקומי למכשיר)
  extra.append(srow('קבצי העסקה', 'כל דוח, חשבון או מסמך שמועלה נשמר בתיקיית העבודה, בתת-תיקייה של העסקה שנוצרת אוטומטית. זה אותו חיבור של קובץ הנתונים — אין תיקייה נוספת לחבר.', [
    el('div', { id: 'docs-folder-state' }, [fact('סטטוס', 'נטען…')]),
  ], 'srow--folder'));

  extra.append(renderBuildRow());
  extra.append(srow('מחיקת העסקה', 'מוחקת את העסקה, הצוותים והדיווחים שלה. הפעולה אינה הפיכה — כדאי לייצא גיבוי לפני. קבצים שנשמרו בתיקיית העבודה נשארים בה.', [
    el('div', {}, [button('מחק את העסקה', { action: 'delete-deal', iconName: 'trash', kind: 'danger' })]),
  ], 'srow--danger', { visible: true }));
  root.append(el('section', { class: 'card card--pad' }, [extra]));
  paintFeeField(form, d);
}

/* ---------- שדות שמשותפים להגדרות ולטופס "עסקה חדשה" ---------- */

/** מודל שכר הטרחה והסכום שלו. התווית, ההסבר והסך תלויים במודל — paintFeeField ממלא אותם */
const feeFields = (d) => [
  field('מודל שכר טרחה', el('select', { class: 'select', name: 'feeModel' }, FEE_MODELS.map((f) => el('option', { value: f.id, text: f.label, selected: f.id === d.feeModel ? 'selected' : null }))),
    FEE_MODELS[0].hint),
  el('label', { class: 'field', dataset: { feeAmount: '1' } }, [
    el('span', { class: 'field__label' }),
    el('input', { class: 'input num', type: 'number', step: '1000', min: '0', name: 'agreedFee', value: String(d.agreedFee || 0) }),
    el('span', { class: 'field__hint', dataset: { feeNote: '1' } }),
  ]),
];

/** מתאים את שדה הסכום למודל שנבחר, בלי לבנות את הטופס מחדש (הפוקוס נשאר במקומו) */
export function paintFeeField(form, deal) {
  const model = FEE_MODELS.find((f) => f.id === deal.feeModel) || FEE_MODELS[0];
  const box = form.querySelector('[data-fee-amount]');
  box.hidden = !model.amount;
  box.querySelector('.field__label').textContent = model.amount;
  const note = box.querySelector('[data-fee-note]');
  note.textContent = feeNoteOf(deal);
  note.hidden = !note.textContent;
  const tip = form.querySelector('[name="feeModel"]').closest('.field').querySelector('.infotip');
  tip.dataset.tip = model.hint;
  tip.setAttribute('aria-label', `הסבר: ${model.hint}`);
}

const factorField = (factor) => field('מקדם חריגה (%)', el('input', {
  class: 'input num', type: 'number', step: '5', min: '0', max: String(MAX_FACTOR_PCT), name: 'overrunFactor', value: factorPct(factor),
}), 'התוספת לשעות המוערכות, באחוזים: 20 = תוספת של 20%. שעות התקציב מעוגלות כלפי מעלה בכל שורה.');

/**
 * חותמת הגרסה — מאיזה בילד רץ מה שאתה רואה עכשיו.
 * מאפשר להשוות בשנייה בין קובץ אופליין לאתר החי, ובין שני קבצים, בלי לנחש.
 */
function renderBuildRow() {
  const when = BUILD.builtAt ? BUILD.builtAt.slice(0, 16).replace('T', ' ') : '—';
  return srow('גרסה', 'נכתבת אוטומטית בכל בנייה. השוו בין הקובץ שבידכם לאתר החי — המאוחר יותר הוא המעודכן.', [
    el('div', { class: 'buildinfo' }, [
      fact('נבנה בתאריך', when),
      fact('מקור', BUILD.channel === 'offline-lite' ? 'קובץ אופליין · גרסה מופחתת' : BUILD.channel === 'offline' ? 'קובץ אופליין' : 'אתר / PWA'),
      fact('commit', BUILD.commit || '—'),
      fact('גרסת cache', BUILD.cache || '—'),
    ]),
  ]);
}

/** מצב תיקיית העבודה (שבה נשמרים קבצי העסקה) במסך ההגדרות, עם הפעולה שמתאימה למצב */
export function renderFolderState(root, { state, name, dealFolder, legacy = '' }) {
  if (!root) return;
  root.replaceChildren();
  if (state === 'unsup') {
    root.append(el('div', { class: 'facts' }, [fact('סטטוס', 'הדפדפן אינו תומך בתיקיות — הקבצים נשמרים בתוך המערכת', 'warn')]));
    return;
  }
  const status = state === 'ready' ? 'מחוברת · הרשאה בתוקף'
    : state === 'prompt' ? 'ממתינה לאישור גישה'
      : state === 'err' ? 'תקלה בגישה לתיקייה' : 'לא מחוברת';
  root.append(
    el('div', { class: 'facts' }, [
      fact('תיקיית העבודה', name || (state === 'none' ? 'לא נבחרה' : '—'), state === 'none' ? 'warn' : ''),
      fact('מצב', status, state === 'ready' ? '' : 'warn'),
      fact('תת-התיקייה של העסקה', dealFolder || '—'),
    ]),
    ...(legacy ? [el('p', { class: 'field__hint', text: `קבצים מלפני האיחוד נמצאים בתיקייה "${legacy}" (תיקיית המסמכים הנפרדת של פעם). הם נפתחים גם משם, ואפשר להעביר את תתי-התיקיות של העסקאות לתיקיית העבודה כמו שהן — המערכת תמצא אותם.` })] : []),
    el('div', { class: 'form-actions form-actions--wrap' }, [
      state === 'none' ? button('חיבור תיקיית עבודה', { action: 'wf-connect', iconName: 'upload' }) : null,
      state === 'prompt' ? button('אישור גישה לתיקייה', { action: 'wf-grant', iconName: 'check' }) : null,
      state === 'ready' ? button('בדוק כתיבה', { action: 'test-folder', iconName: 'check', kind: 'ghost' }) : null,
    ]),
  );
}

/* ============================================================
   ספריית אנשי הצוות — משותפת לכל העסקאות
   ============================================================ */

export function renderPeopleView(root, { people, usageOf, dupes = [] }) {
  root.replaceChildren();
  const page = el('div', { class: 'page' });
  root.append(page);
  page.append(el('header', { class: 'phead' }, [
    el('div', { class: 'phead__main' }, [
      el('h1', { class: 'phead__title' }, ['אנשי צוות', infoTip('מקור האמת לשמות: כל שם בעסקה נבחר מכאן, ותיקון כאן משתקף בכל העסקאות ובכל הייצואים.')]),
    ]),
    el('div', { class: 'phead__actions' }, [
      menu({
        label: 'אקסל', iconName: 'file', items: [
          { label: 'ייבוא אנשי קשר מאקסל', action: 'import-people', icon: 'upload' },
          { label: 'הוספה מרשימת מיילים', action: 'import-emails', icon: 'plus' },
          { label: 'הורדת תבנית לייבוא', action: 'people-template', icon: 'download' },
          '-',
          { label: 'ייצוא המסומנים (או כולם)', action: 'export-people', icon: 'download' },
        ],
      }),
      button('איש צוות חדש', { action: 'new-person', iconName: 'plus', kind: 'primary' }),
    ]),
  ]));

  if (dupes.length) {
    page.append(card({ title: 'ייתכן שאותו אדם נרשם פעמיים', count: dupes.length, info: 'מיזוג מעביר את כל השורות לרשומה שנשארת, ושומר את הכתיב השני כזיהוי נוסף.', flush: true }, [
      el('ul', { class: 'alist' }, dupes.map(([a, b]) => el('li', { class: 'alist__item' }, [el('div', { class: 'dupe' }, [
        el('span', { class: 'strong', text: `${a.name}  ·  ${b.name}` }),
        el('span', { class: 'toolbar__spacer' }),
        button(`השאר "${a.name}"`, { action: 'merge-people', kind: 'ghost', dataset: { keepId: a.id, dropId: b.id } }),
        button(`השאר "${b.name}"`, { action: 'merge-people', kind: 'ghost', dataset: { keepId: b.id, dropId: a.id } }),
      ])]))),
    ]));
  }

  if (!people.length) {
    page.append(el('section', { class: 'card' }, [emptyState('הספרייה ריקה',
      'אפשר להוסיף ידנית, לייבא מאקסל, או לבחור "איש צוות חדש" מתוך הגיליון של עסקה.',
      [button('איש צוות חדש', { action: 'new-person', iconName: 'plus', kind: 'primary', size: '' })])]));
    return;
  }

  const rows = people.map((person) => {
    const use = usageOf(person.id);
    return el('tr', { class: person.active ? '' : 'is-inactive', dataset: { personId: person.id, search: [person.key, ...(person.aliases || []).map(personKey)].join(' ') } }, [
      el('td', { class: 'c-pick' }, [el('input', { type: 'checkbox', dataset: { pick: 'person', personId: person.id }, 'aria-label': `סימון ${person.name}` })]),
      el('td', {}, [el('div', { class: 'pname' }, [
        el('div', { class: 'pname__text' }, [
          el('input', { class: 'qinput strong', value: person.name, dataset: { pfield: 'name', personId: person.id }, 'aria-label': 'שם' }),
          person.aliases.length ? el('span', { class: 'sub', text: `ידוע גם כ: ${person.aliases.join(' · ')}` }) : null,
        ]),
      ])]),
      el('td', {}, [el('input', { class: 'qinput', value: person.title, placeholder: 'שותף / עו״ד', dataset: { pfield: 'title', personId: person.id }, 'aria-label': 'תפקיד' })]),
      !FEATURES.profit ? null : el('td', { class: 'c-cost' }, [el('input', { class: 'qinput num', type: 'number', min: '0', step: '10', value: person.cost === null || person.cost === undefined ? '' : String(person.cost), placeholder: 'לפי הדרגה', title: 'עלות פנימית אישית לשעה — גוברת על עלות הדרגה בכל העסקאות. ריק = לפי הדרגה', dataset: { pfield: 'cost', personId: person.id }, 'aria-label': 'עלות אישית לשעה' })]),
      el('td', {}, [el('input', { class: 'qinput', value: person.defaultTeamName, placeholder: 'צוות ברירת מחדל', dataset: { pfield: 'defaultTeamName', personId: person.id }, 'aria-label': 'צוות' })]),
      el('td', {}, [el('input', { class: 'qinput ltr', type: 'email', value: person.email, placeholder: 'name@firm.co.il', dataset: { pfield: 'email', personId: person.id }, 'aria-label': 'דוא״ל' })]),
      el('td', {}, [el('input', { class: 'qinput ltr', value: person.phone, placeholder: '050-0000000', dataset: { pfield: 'phone', personId: person.id }, 'aria-label': 'טלפון' })]),
      el('td', { class: 'num muted', title: `${use.lines} שורות תקציב`, text: use.deals ? `${use.deals}` : '—' }),
      el('td', { class: 'c-pick' }, [el('input', { type: 'checkbox', checked: person.active ? 'checked' : null, title: 'פעיל — מופיע בחלונות הבחירה', dataset: { pfield: 'active', personId: person.id }, 'aria-label': 'פעיל' })]),
      el('td', { class: 'c-tools' }, [iconButton('trash', {
        action: 'delete-person', danger: true, tabindex: '-1', cls: 'iconbtn--sm',
        title: use.lines ? 'משויך לשורות תקציב — אפשר לסמן כלא פעיל' : 'מחיקה', dataset: { personId: person.id },
      })]),
    ]);
  });

  page.append(el('section', { class: 'card' }, [
    el('div', { class: 'card__head' }, [
      el('div', { class: 'toolbar' }, [
        el('label', { class: 'search' }, [icon('search'), el('input', { class: 'input', type: 'search', placeholder: 'חיפוש לפי שם…', dataset: { peopleSearch: '1' }, 'aria-label': 'חיפוש אנשי צוות' })]),
        el('span', { class: 'muted', id: 'people-count', text: `${people.length} אנשים` }),
      ]),
    ]),
    el('div', { class: 'tbl-wrap' }, el('table', { class: 'tbl tbl--people' }, [
      el('thead', {}, el('tr', {}, [
        el('th', { class: 'c-pick' }, [el('input', { type: 'checkbox', dataset: { pick: 'people-all' }, 'aria-label': 'סימון הכל' })]),
        el('th', { text: 'שם' }), el('th', { text: 'תפקיד' }), FEATURES.profit ? el('th', { class: 'c-cost', text: 'עלות אישית ₪/ש׳', title: 'עלות פנימית לשעה — ריק = לפי הדרגה' }) : null, el('th', { text: 'צוות' }),
        el('th', { text: 'דוא"ל' }), el('th', { text: 'טלפון' }), el('th', { text: 'עסקאות', title: 'בכמה עסקאות משויך לשורת תקציב' }),
        el('th', { text: 'פעיל' }), el('th', { class: 'c-tools' }),
      ])),
      el('tbody', { class: 'has-more' }, limitItems(rows, 40, { colspan: FEATURES.profit ? 10 : 9, noun: 'אנשים' })),
    ])),
  ]));
}

/** חיפוש חי בספרייה — מסנן שורות בלי רינדור מחדש (לפי מפתח הזהות: "כהן" מוצא "עו״ד דנה כהן") */
export function filterPeople(query) {
  const q = personKey(query || '');
  const body = document.querySelector('.tbl--people tbody');
  if (!body) return;
  body.classList.toggle('show-all', !!q);
  for (const tr of body.querySelectorAll('tr[data-person-id]')) tr.hidden = !!q && !(tr.dataset.search || '').includes(q);
  const more = body.querySelector('.more-row');
  if (more) more.hidden = !!q;
  paintPeopleCount();
}

/** "סימון הכל" — רק השורות שמתאימות לחיפוש. רשימה מקוצרת נפתחת, כדי שכל מה שסומן ייראה */
export function pickAllPeople(on) {
  const body = document.querySelector('.tbl--people tbody');
  if (!body) return;
  if (on) {
    body.classList.add('show-all');
    const more = body.querySelector('.more-row');
    if (more) more.hidden = true;
  }
  for (const tr of body.querySelectorAll('tr[data-person-id]')) {
    if (!tr.hidden) tr.querySelector('[data-pick="person"]').checked = on;
  }
  paintPeopleCount();
}

/** הספירה שליד החיפוש, ומצב תיבת "סימון הכל" — לפי השורות שמוצגות */
export function paintPeopleCount() {
  const rows = [...document.querySelectorAll('.tbl--people tr[data-person-id]')];
  const picked = rows.filter((tr) => tr.querySelector('[data-pick="person"]').checked);
  const shown = rows.filter((tr) => !tr.hidden);
  const away = picked.filter((tr) => tr.hidden).length;
  const on = picked.length - away;
  const count = document.getElementById('people-count');
  if (count) {
    count.textContent = [
      shown.length === rows.length ? `${rows.length} אנשים` : `${shown.length} תוצאות`,
      picked.length ? `${picked.length} מסומנים${away ? ` (${away} מהם לא בתוצאות החיפוש)` : ''}` : '',
    ].filter(Boolean).join(' · ');
  }
  const all = document.querySelector('[data-pick="people-all"]');
  if (all) { all.checked = !!on && on === shown.length; all.indeterminate = !!on && on < shown.length; }
}

/** טופס איש צוות — לחלון "חדש" ולעריכה מלאה */
export function renderPersonForm(person = {}) {
  const form = el('form', { class: 'modal-form', id: 'person-form' }, [
    field('שם מלא', el('input', { class: 'input', name: 'name', value: person.name || '', required: 'required', placeholder: 'לדוגמה: דנה כהן' })),
    el('div', { class: 'grid-2' }, [
      field('תפקיד', el('input', { class: 'input', name: 'title', value: person.title || '', placeholder: 'שותף / עו״ד / מתמחה' })),
      !FEATURES.profit ? null : field('עלות אישית לשעה (₪)', el('input', { class: 'input num', type: 'number', min: '0', step: '10', name: 'cost', value: person.cost === null || person.cost === undefined ? '' : String(person.cost), placeholder: 'לפי הדרגה' }), 'עלות פנימית מלאה (כולל תקורה). גוברת על עלות הדרגה בכל העסקאות; ריק = לפי הדרגה.'),
      field('צוות ברירת מחדל', el('input', { class: 'input', name: 'defaultTeamName', value: person.defaultTeamName || '', placeholder: 'לדוגמה: קורפורייט' })),
      field('דוא"ל', el('input', { class: 'input ltr', type: 'email', name: 'email', value: person.email || '', placeholder: 'name@firm.co.il' })),
      field('טלפון', el('input', { class: 'input ltr', name: 'phone', value: person.phone || '', placeholder: '050-0000000' })),
    ]),
  ]);
  if (person.id) form.append(el('input', { type: 'hidden', name: 'id', value: person.id }));
  return form;
}

/**
 * חלון בחירת איש צוות — הדרך היחידה לשייך שם לשורה.
 * מחפש לפי מפתח זהות (כך ש"כהן" מוצא גם "עו״ד דנה כהן"), ומציע הקמה כשאין התאמה.
 */
export function renderPersonPicker({ people, query = '', currentId = '' }) {
  const wrap = el('div', { class: 'picker' });
  wrap.append(el('label', { class: 'search' }, [icon('search'), el('input', {
    class: 'input picker__search', id: 'person-search', value: query, type: 'search',
    placeholder: 'חיפוש לפי שם…', autocomplete: 'off', dataset: { pickerSearch: '1' }, 'aria-label': 'חיפוש איש צוות',
  })]));
  const list = el('div', { class: 'picker__list', id: 'person-picker-list' });
  wrap.append(list);
  renderPersonPickerList(list, { people, query, currentId });
  return wrap;
}

export function renderPersonPickerList(list, { people, query = '', currentId = '' }) {
  list.replaceChildren();
  if (!people.length) {
    list.append(el('div', { class: 'picker__empty' }, [
      el('p', { text: query ? `"${query}" לא נמצא בספריית אנשי הצוות.` : 'הספרייה ריקה.' }),
      button(query ? `הקם את "${query}" כאיש צוות` : 'איש צוות חדש', { action: 'new-person-from-picker', iconName: 'plus', kind: 'primary', dataset: { name: query } }),
    ]));
    return;
  }
  for (const person of people) {
    list.append(el('button', {
      class: `picker__item${person.id === currentId ? ' is-current' : ''}`, type: 'button',
      dataset: { action: 'pick-person', personId: person.id },
    }, [
      el('span', { class: 'picker__name', text: person.name }),
      el('span', { class: 'picker__meta', text: [person.title, person.defaultTeamName].filter(Boolean).join(' · ') }),
    ]));
  }
  list.append(el('button', { class: 'picker__new', type: 'button', dataset: { action: 'new-person-from-picker', name: query } },
    [icon('plus'), query ? `לא זה? הקם את "${query}" כאיש צוות` : 'איש צוות חדש…']));
}

/** בחירת אנשי הקשר לייצוא מתוך העסקה — עם מקור השיוך לכל אחד */
export function renderDealContactsForm({ rows, dealName, cols = [] }) {
  const form = el('form', { class: 'modal-form', id: 'deal-contacts-form' }, [
    el('p', { class: 'modal-text', text: `האנשים שהמערכת מזהה כמשויכים ל"${dealName}". בטל סימון למי שלא צריך להיכנס לרשימה.` }),
  ]);
  form.append(table([{ text: '', cls: 'c-pick' }, 'שם', 'תפקיד', 'צוות בעסקה', 'מקור השיוך', 'שעות', 'דוא"ל'], rows.map((r) => el('tr', {}, [
    el('td', { class: 'c-pick' }, [el('input', { type: 'checkbox', checked: 'checked', dataset: { contactPick: '1', personId: r.person.id }, 'aria-label': `כלול את ${r.person.name}` })]),
    el('td', { class: 'c-strong', text: r.person.name }),
    el('td', { text: r.person.title || '—' }),
    el('td', { text: r.teams.join(' · ') || '—' }),
    el('td', { class: 'muted', text: r.sources.join(' · ') }),
    el('td', { class: 'num', text: r.hours ? fmtHours(r.hours) : '—' }),
    el('td', { class: 'ltr muted', text: r.person.email || '—' }),
  ])), { cls: 'tbl--compact' }));
  if (cols.length) {
    const check = (c) => el('label', { class: 'inline-check' }, [
      el('input', { type: 'checkbox', checked: c.on ? 'checked' : null, dataset: { contactCol: c.id } }),
      el('span', { text: c.label }),
    ]);
    // div ולא field(): field הוא <label>, ותווית שעוטפת כמה תיבות מסמנת רק את הראשונה
    const group = (label, list, hint) => el('div', { class: 'field' }, [
      el('span', { class: 'field__label', text: label }),
      el('div', { class: 'check-row' }, list.map(check)),
      hint ? el('span', { class: 'field__hint', text: hint }) : null,
    ]);
    form.append(
      group('עמודות בקובץ — פרטי קשר', cols.filter((c) => !c.budget)),
      group('נתוני תקציב (פנימי)', cols.filter((c) => c.budget),
        'לדף אנשי קשר שיוצא מהמשרד השאר את אלה כבויים. הבחירה נזכרת לפעם הבאה.'),
    );
  }
  return form;
}

/** תצוגה מקדימה לייבוא אנשי קשר — סטטוס לכל שורה והחלטה לכל שורה */
export function renderContactsImportPreview({ rows, header, mapping, fileName, skipped }) {
  const STATUS = {
    create: { label: 'חדש', tone: 'ok' },
    same: { label: 'קיים · זהה', tone: 'muted' },
    update: { label: 'קיים · עדכון', tone: 'info' },
    fuzzy: { label: 'התאמה מקורבת', tone: 'risk' },
  };
  const names = { name: 'שם', title: 'תפקיד', team: 'צוות', email: 'דוא"ל', phone: 'טלפון' };
  const found = Object.entries(mapping).filter(([, idx]) => idx !== undefined)
    .map(([f, idx]) => `${names[f] || f} ← "${String(header[idx] ?? '').trim()}"`);
  const form = el('form', { class: 'modal-form', id: 'contacts-import-form' }, [
    el('p', { class: 'modal-text', text: `${fileName} · ${rows.length} שורות${skipped ? ` · ${skipped} שורות בלי שם דולגו` : ''}` }),
    el('p', { class: 'field__hint', text: `עמודות שזוהו: ${found.length ? found.join(' · ') : 'לא זוהו — ודא שיש שורת כותרות'}` }),
    field('עדכון רשומות קיימות', el('select', { class: 'select', dataset: { importMode: '1' } }, [
      el('option', { value: 'fill', text: 'השלמת שדות ריקים בלבד (מומלץ)' }),
      el('option', { value: 'full', text: 'עדכון מלא — הקובץ דורס את הקיים' }),
    ])),
  ]);
  form.append(el('div', { class: 'tbl-scroll' }, el('table', { class: 'tbl tbl--compact' }, [
    el('thead', {}, el('tr', {}, ['שם בקובץ', 'סטטוס', 'ברשומה בספרייה', 'תפקיד', 'צוות', 'דוא"ל', 'טלפון', 'פעולה'].map((t) => el('th', { text: t })))),
    el('tbody', {}, rows.map((r, i) => {
      const st = STATUS[r.status];
      const options = r.status === 'create'
        ? [['create', 'צור חדש'], ['skip', 'דלג']]
        : r.status === 'same'
          ? [['skip', 'דלג'], ['update', 'עדכן בכל זאת']]
          : [['update', r.status === 'fuzzy' ? `עדכן את "${r.match.name}"` : 'עדכן'], ['create', 'צור רשומה נפרדת'], ['skip', 'דלג']];
      return el('tr', {}, [
        el('td', { class: 'c-strong', text: r.contact.name }),
        el('td', {}, [el('span', { class: `pill pill--${st.tone}`, text: st.label })]),
        el('td', { class: 'muted', text: r.match?.name || '—' }),
        el('td', { text: r.contact.title || '—' }),
        el('td', { text: r.contact.defaultTeamName || '—' }),
        el('td', { class: 'ltr', text: r.contact.email || '—' }),
        el('td', { class: 'ltr', text: r.contact.phone || '—' }),
        el('td', {}, [el('select', { class: 'select select--sm', dataset: { rowAction: String(i) } },
          options.map(([v, label], k) => el('option', { value: v, text: label, selected: k === 0 ? 'selected' : null })))]),
      ]);
    })),
  ])));
  return form;
}

/**
 * הוספה מרשימת מיילים: תיבת הדבקה למעלה, וטבלת השלמה (שם · דרגה · צוות) שמתעדכנת תוך כדי הקלדה.
 * הדרגה והצוות — טקסט חופשי עם הצעות (datalist), כמו בטופס איש הצוות.
 */
export function renderEmailsImportForm({ ranks = [], teams = [] }) {
  const form = el('form', { class: 'modal-form', id: 'emails-import-form' }, [
    el('p', { class: 'modal-text', text: 'הדבק כתובות דוא"ל — מופרדות בפסיק, בנקודה-פסיק או בשורות, או שורת "אל:" שהועתקה מ-Outlook (השמות יילקחו ממנה).' }),
    el('textarea', { class: 'input ltr em-paste', rows: '4', dataset: { emText: '1' }, placeholder: 'Dana Cohen <dana.cohen@firm.co.il>; moshe.levi@firm.co.il', 'aria-label': 'רשימת כתובות' }),
    el('datalist', { id: 'em-ranks' }, ranks.map((r) => el('option', { value: r }))),
    el('datalist', { id: 'em-teams' }, teams.map((t) => el('option', { value: t }))),
    el('div', { class: 'em-rows', dataset: { emRows: '1' } }),
  ]);
  return form;
}

export function renderEmailsImportRows(box, rows) {
  box.replaceChildren();
  if (!rows.length) {
    box.append(el('p', { class: 'field__hint', text: 'לא זוהו כתובות עדיין.' }));
    return;
  }
  const STATUS = {
    create: { label: 'חדש', tone: 'ok' },
    email: { label: 'קיים · אותה כתובת', tone: 'muted' },
    name: { label: 'קיים · לפי שם', tone: 'info' },
  };
  const OPTIONS = {
    create: [['create', 'צור'], ['skip', 'דלג']],
    email: [['skip', 'דלג'], ['update', 'השלם חסרים']],
    name: [['update', 'הוסף כתובת'], ['create', 'צור רשומה נפרדת'], ['skip', 'דלג']],
  };
  const fresh = rows.filter((r) => r.status === 'create').length;
  box.append(
    el('p', { class: 'field__hint', text: `${rows.length} כתובות · ${fresh} חדשות${rows.length - fresh ? ` · ${rows.length - fresh} כבר בספרייה` : ''}. שם שנוחש מהכתובת מסומן — כדאי לבדוק אותו.` }),
    el('div', { class: 'toolbar em-bulk' }, [
      el('span', { class: 'strong', text: 'למסומנים:' }),
      el('input', { class: 'input input--sm', list: 'em-ranks', placeholder: 'דרגה', dataset: { emBulk: 'title' }, 'aria-label': 'דרגה למסומנים' }),
      el('input', { class: 'input input--sm', list: 'em-teams', placeholder: 'צוות', dataset: { emBulk: 'team' }, 'aria-label': 'צוות למסומנים' }),
      el('button', { class: 'btn btn--sm', type: 'button', dataset: { emApply: '1' } }, ['החל']),
    ]),
  );
  box.append(el('div', { class: 'tbl-scroll' }, el('table', { class: 'tbl tbl--compact' }, [
    el('thead', {}, el('tr', {}, [
      el('th', { class: 'c-pick' }, [el('input', { type: 'checkbox', dataset: { emPickAll: '1' }, checked: rows.every((r) => r.picked) ? 'checked' : null, 'aria-label': 'סימון הכל' })]),
      ...['שם', 'דוא"ל', 'סטטוס', 'דרגה', 'צוות', 'פעולה'].map((t) => el('th', { text: t })),
    ])),
    el('tbody', {}, rows.map((r, i) => el('tr', {}, [
      el('td', { class: 'c-pick' }, [el('input', { type: 'checkbox', checked: r.picked ? 'checked' : null, dataset: { emPick: String(i) }, 'aria-label': `סימון ${r.email}` })]),
      el('td', {}, [el('input', { class: `qinput${r.guessed ? ' is-guess' : ''}`, value: r.name, title: r.guessed ? 'נוחש מהכתובת' : null, dataset: { em: 'name', i: String(i) }, 'aria-label': 'שם' })]),
      el('td', { class: 'ltr muted em-email', text: r.email }),
      el('td', {}, [el('span', { class: `pill pill--${STATUS[r.status].tone}`, text: STATUS[r.status].label, title: r.match ? r.match.name : null })]),
      el('td', {}, [el('input', { class: 'qinput', list: 'em-ranks', value: r.title, dataset: { em: 'title', i: String(i) }, 'aria-label': 'דרגה' })]),
      el('td', {}, [el('input', { class: 'qinput', list: 'em-teams', value: r.team, dataset: { em: 'team', i: String(i) }, 'aria-label': 'צוות' })]),
      el('td', {}, [el('select', { class: 'select select--sm', dataset: { em: 'action', i: String(i) } },
        OPTIONS[r.status].map(([v, label]) => el('option', { value: v, text: label, selected: v === r.action ? 'selected' : null })))]),
    ]))),
  ])));
}

/* ============================================================
   תעריפונים — משותפים לכל העסקאות
   ============================================================ */

export function renderRatesView(root, { rateCards, deals, costs = null }) {
  root.replaceChildren();
  const page = el('div', { class: 'page' });
  root.append(page);
  page.append(el('header', { class: 'phead' }, [
    el('div', { class: 'phead__main' }, [
      el('h1', { class: 'phead__title' }, ['תעריפונים', infoTip('הדרגות והתעריפים שכל העסקאות משתמשות בהם. אפשר להחזיק כמה תעריפונים — לקוח אסטרטגי, שנה קודמת, מטבע אחר.')]),
    ]),
    el('div', { class: 'phead__actions' }, [button('תעריפון חדש', { action: 'new-ratecard', iconName: 'plus', kind: 'primary' })]),
  ]));
  if (costs && FEATURES.profit) page.append(costsCard(rateCards, costs));

  for (const rc of rateCards) {
    const used = deals.filter((d) => d.rateCardId === rc.id).length;
    page.append(el('section', { class: 'card', dataset: { cardId: rc.id } }, [
      el('header', { class: 'card__head' }, [
        el('div', { class: 'toolbar' }, [
          el('input', { class: 'rc-name', value: rc.name, dataset: { field: 'name', cardId: rc.id }, 'aria-label': 'שם התעריפון' }),
          rc.isDefault ? el('span', { class: 'pill pill--ok', text: 'ברירת מחדל' }) : null,
          el('span', { class: 'muted', text: used === 1 ? 'עסקה אחת' : `${used} עסקאות` }),
        ]),
        el('div', { class: 'card__tools' }, [
          rc.isDefault ? null : button('הפוך לברירת מחדל', { action: 'set-default-ratecard', kind: 'ghost', dataset: { cardId: rc.id } }),
          iconButton('trash', { action: 'delete-ratecard', title: 'מחיקת התעריפון', danger: true, dataset: { cardId: rc.id } }),
        ]),
      ]),
      el('div', { class: 'tbl-wrap' }, el('table', { class: 'tbl tbl--rates' }, [
        el('thead', {}, el('tr', {}, [
          el('th', { text: 'דרגה' }), el('th', { text: 'תעריף לשעה (₪)' }),
          el('th', { text: 'ג׳וניור', title: 'דרגות ג׳וניור אינן נכללות בתעריף הבלנדד' }), el('th', { class: 'c-tools' }),
        ])),
        el('tbody', {}, rc.roles.map((r) => el('tr', {}, [
          el('td', {}, [el('input', { class: 'qinput strong', value: r.name, 'aria-label': 'שם הדרגה', dataset: { field: 'roleName', cardId: rc.id, roleId: r.id } })]),
          el('td', {}, [el('input', { class: 'qinput num', type: 'number', step: '10', min: '0', value: String(r.rate), 'aria-label': 'תעריף לשעה', dataset: { field: 'roleRate', cardId: rc.id, roleId: r.id } })]),
          el('td', {}, [el('input', { type: 'checkbox', checked: r.junior ? 'checked' : null, 'aria-label': 'ג׳וניור', dataset: { field: 'roleJunior', cardId: rc.id, roleId: r.id } })]),
          el('td', { class: 'c-tools' }, [iconButton('trash', { action: 'delete-role', title: 'מחיקת הדרגה', danger: true, cls: 'iconbtn--sm', dataset: { cardId: rc.id, roleId: r.id } })]),
        ]))),
      ])),
      el('div', { class: 'card__foot' }, [button('דרגה', { action: 'add-role', iconName: 'plus', kind: 'ghost', dataset: { cardId: rc.id } })]),
    ]));
  }
}

/**
 * עלויות פנימיות — לפי **שם** דרגה (איחוד הדרגות מכל התעריפונים), כי עלות שותף היא עלות של המשרד
 * ולא של תעריפון לקוח. עלות מלאה, כולל תקורה. עלות אישית — בספריית אנשי הצוות.
 */
function costsCard(rateCards, costs) {
  const main = rateCards.find((c) => c.isDefault) || rateCards[0];
  const seen = new Map();
  for (const rc of [main, ...rateCards].filter(Boolean)) for (const r of rc.roles) {
    const k = normRoleName(r.name);
    if (!seen.has(k)) seen.set(k, { name: r.name, rate: num0(r.rate), junior: r.junior });
  }
  const roles = [...seen.entries()].sort((a, b) => b[1].rate - a[1].rate);
  const pct = (v) => String(Math.round(v * 100));
  return el('section', { class: 'card costs-card' }, [
    el('header', { class: 'card__head' }, [el('div', {}, [
      el('h2', { class: 'card__title' }, ['עלות פנימית לשעה', infoTip('עלות מלאה לשעה — שכר, הטבות ותקורה. משמשת את טאב הרווחיות בכל העסקאות. לפי שם הדרגה (בכל התעריפונים); איש צוות עם עלות שונה — עלות אישית בספריית אנשי הצוות, והיא גוברת.')]),
      el('p', { class: 'card__sub', text: `לפי דרגה · מרווח מול "${main?.name || 'התעריפון'}" · נתון פנימי` }),
    ])]),
    el('div', { class: 'costs-grid' }, [
      el('div', { class: 'tbl-wrap' }, el('table', { class: 'tbl tbl--costs' }, [
        el('thead', {}, el('tr', {}, ['דרגה', 'תעריף', 'עלות לשעה (₪)', 'מרווח לשעה', 'מרווח %'].map((t) => el('th', { text: t })))),
        el('tbody', {}, roles.map(([k, r]) => {
          const c = costs.byRole[k] || 0;
          const m = r.rate > 0 && c > 0 ? (r.rate - c) / r.rate : null;
          const tone = m === null ? '' : m >= costs.defaultTarget ? 'is-ok' : m >= costs.defaultTarget - costs.warnPts ? 'is-risk' : 'is-over';
          return el('tr', {}, [
            el('td', { class: 'strong', text: r.name }),
            el('td', {}, el('span', { class: 'num', text: fmtMoney(r.rate) })),
            el('td', {}, [el('input', { class: 'qinput num', type: 'number', min: '0', step: '10', value: c ? String(c) : '', placeholder: 'לא הוגדר', dataset: { costRole: r.name }, 'aria-label': `עלות לשעה — ${r.name}` })]),
            el('td', {}, el('span', { class: 'num', text: c ? fmtMoney(r.rate - c) : '—' })),
            el('td', {}, el('span', { class: `num ${tone}`.trim(), text: m === null ? '—' : fmtPct(m, 1) })),
          ]);
        })),
      ])),
      el('div', { class: 'costs-side' }, [
        field('יעד רווחיות ברירת מחדל (%)', el('input', { class: 'input num', type: 'number', min: '0', max: '95', step: '1', value: pct(costs.defaultTarget), dataset: { costSetting: 'defaultTarget' } }), 'לכל עסקה; אפשר לקבוע יעד אחר בטאב הרווחיות של העסקה.'),
        field('סף אזהרה (נקודות מתחת ליעד)', el('input', { class: 'input num', type: 'number', min: '0', max: '50', step: '1', value: pct(costs.warnPts), dataset: { costSetting: 'warnPts' } }), 'עד כמה מתחת ליעד הרווחיות מסומנת בכתום; מתחת לזה — באדום.'),
      ]),
    ]),
  ]);
}
const num0 = (v) => Number(v) || 0;

/* ============================================================
   טפסים במודאל
   ============================================================ */

/** סוג העסקה — מוצג מתחת לשם העסקה ברשימות. ריק = נגזר מקידומת מספר התיק (M&A-…, VC-…) */
function dealTypeField(d) {
  const derived = dealTypeOf({ code: d.code });
  return field('סוג עסקה', el('span', { class: 'combo' }, [
    el('input', { class: 'input', name: 'dealType', value: d.dealType || '', list: 'deal-types', placeholder: derived || 'M&A, גיוס הון…', autocomplete: 'off' }),
    el('datalist', { id: 'deal-types' }, DEAL_TYPES.map((t) => el('option', { value: t }))),
  ]), 'מופיע מתחת לשם העסקה, יחד עם תאריך הפתיחה. ריק — לפי קידומת מספר התיק.');
}

/** טופס "עסקה חדשה" */
export function renderDealForm(rateCards) {
  const form = el('form', { class: 'modal-form', id: 'deal-modal-form' }, [
    field('שם העסקה', el('input', { class: 'input', name: 'name', required: 'required', placeholder: 'רכישת חברת …' })),
    el('div', { class: 'grid-2' }, [
      field('לקוח', el('input', { class: 'input', name: 'client' })),
      field('מספר תיק', el('input', { class: 'input', name: 'code' })),
      dealTypeField({}),
      field('תעריפון', el('select', { class: 'select', name: 'rateCardId' }, rateCards.map((c) => el('option', { value: c.id, text: c.name, selected: c.isDefault ? 'selected' : null })))),
      field('תאריך פתיחה', el('input', { class: 'input num', type: 'date', name: 'startDate', value: todayISO() })),
      field('תאריך סגירה יעד', el('input', { class: 'input num', type: 'date', name: 'targetDate' })),
      factorField(0.2),
      ...feeFields({ feeModel: 'hourly' }),
    ]),
    el('div', { class: 'field' }, [
      el('span', { class: 'field__label', text: 'צוותים ראשוניים' }),
      el('div', { class: 'checkline', id: 'team-presets' }),
      el('span', { class: 'field__hint', text: 'כל צוות נוצר עם שורה לכל דרגה בתעריפון. אפשר להוסיף ולמחוק צוותים בהמשך.' }),
    ]),
  ]);
  paintFeeField(form, { feeModel: 'hourly' });
  return form;
}

/** תצוגה מקדימה של ייבוא תקציב: מה יתעדכן, מה יתווסף, ומה ישתנה בתעריפון המשותף. plan — מ-planBudgetImport ב-app.js */
export function renderBudgetImportPreview(plan, { sheets, sheetIndex, sheetCount }) {
  const { parsed, card, teams, newRoles, rateChanges, otherDeals, factor } = plan;
  const wrap = el('div', { class: 'import' });
  wrap.append(el('p', { class: 'modal-text', text: teams.some((t) => t.team)
    ? 'צוות ששמו כבר קיים בעסקה מתעדכן במקומו, ורק השעות שבקובץ משתנות. צוות בשם חדש מתווסף.'
    : 'הצוותים שזוהו יתווספו לעסקה, עם השעות המוערכות שבקובץ.' }));
  if (sheets.length > 1) {
    wrap.append(field('גיליון', el('select', { class: 'select', dataset: { budgetSheet: '1' } },
      sheets.map((name, i) => el('option', { value: String(i), text: name, selected: i === sheetIndex ? 'selected' : null })))));
  } else if (sheetCount > 1) {
    wrap.append(notice(`התקציב נקרא מהגיליון "${sheets[0]}". בשאר הגיליונות בקובץ לא זוהה מבנה תקציב.`));
  }

  // התעריפון משותף לכמה עסקאות, ולכן כל שינוי בו נאמר לפני שהוא קורה
  const shared = !otherDeals ? '' : ` התעריפון משמש גם ${otherDeals === 1 ? 'עסקה נוספת אחת' : `${otherDeals} עסקאות נוספות`}, והשינוי יחול גם שם.`;
  if (newRoles.length) {
    const noRate = newRoles.filter((r) => !r.rate).map((r) => r.name);
    wrap.append(notice(`דרגות שאינן בתעריפון "${card.name}" ויתווספו אליו: ${newRoles.map((r) => (r.rate ? `${r.name} (${fmtMoney(r.rate)})` : r.name)).join(', ')}.${
      noRate.length ? ` בקובץ אין תעריף ל: ${noRate.join(', ')}. עד שיוזן תעריף, השעות שלהן לא יתומחרו.` : ''}`, 'warn'));
  }
  const opts = [];
  if (factor !== null) {
    opts.push(el('label', { class: 'inline-check' }, [
      el('input', { type: 'checkbox', checked: 'checked', dataset: { imp: 'applyFactor' } }),
      el('span', { text: `החל על העסקה את מקדם החריגה שבקובץ (${fmtPct(factor)})` }),
    ]));
  }
  if (rateChanges.length) {
    opts.push(el('label', { class: 'inline-check' }, [
      el('input', { type: 'checkbox', dataset: { imp: 'applyRates' } }),
      el('span', { text: `עדכן את התעריפון "${card.name}" לפי הקובץ: ${rateChanges.map((r) => `${r.name} מ-${fmtMoney(r.from)} ל-${fmtMoney(r.to)}`).join(' · ')}.${shared}` }),
    ]));
  }
  if (opts.length) wrap.append(el('div', { class: 'stack-sm' }, opts));

  const added = new Set(newRoles.map((r) => normRoleName(r.name)));
  const fate = (t) => (t.team ? 'הצוות הקיים יתעדכן'
    : t.split ? 'ייווצר בנפרד: בצוות הקיים יש כמה שורות לאותה דרגה' : 'צוות חדש');
  const row = (t, p, i) => {
    const name = el('td', {}, i ? [] : [el('span', { class: 'strong', text: t.name }), el('span', { class: 'sub', text: fate(t) })]);
    if (!p) {
      return el('tr', {}, [name, el('td', { class: 'muted', colspan: '5',
        text: t.team ? 'בלי שעות בקובץ. הצוות נשאר כמו שהוא' : 'בלי שעות בקובץ. ייווצר עם שורה לכל דרגה' })]);
    }
    const l = p.line;
    const now = p.existing && p.existing.estHours !== l.estHours ? p.existing.estHours : null;
    const isNew = added.has(normRoleName(l.roleName));
    return el('tr', {}, [
      name,
      el('td', { text: l.roleName }),
      el('td', { class: 'num' }, [el('span', { text: fmtHours(l.estHours) }), now === null ? null : el('span', { class: 'sub', text: `כרגע ${fmtHours(now)}` })]),
      el('td', { class: 'num', text: fmtHours(l.budgetHours) }),
      el('td', { class: 'num', text: fmtMoney(l.cost) }),
      el('td', {}, [el('span', { class: `pill pill--${isNew ? 'risk' : 'ok'}`, text: isNew ? 'דרגה חדשה' : 'דרגה קיימת' })]),
    ]);
  };
  const kept = (l) => el('tr', {}, [
    el('td'),
    el('td', { class: 'muted', text: l.personName ? `${l.roleName} · ${l.personName}` : l.roleName }),
    el('td', { class: 'num muted', text: fmtHours(l.estHours) }),
    el('td', { class: 'muted', colspan: '3', text: 'לא בקובץ. השורה נשארת כמו שהיא' }),
  ]);
  wrap.append(el('div', { class: 'tbl-scroll' }, el('table', { class: 'tbl tbl--compact' }, [
    el('thead', {}, el('tr', {}, ['צוות', 'דרגה', 'שעות מוערכות', 'שעות תקציב', 'עלות', 'בתעריפון'].map((t) => el('th', { text: t })))),
    el('tbody', {}, teams.flatMap((t) => [...(t.pairs.length ? t.pairs : [null]).map((p, i) => row(t, p, i)), ...t.kept.map(kept)])),
  ])));

  if (parsed.notes.length) wrap.append(el('div', { class: 'stack-sm' }, parsed.notes.map((n) => notice(n))));
  return wrap;
}
