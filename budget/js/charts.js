// charts.js — גרף שריפה מצטברת (SVG סטטי, ללא ספריות). מחזיר מחרוזת SVG; טקסט מוברח (escape).
// הצבעים מגיעים ממחלקות CSS (‎.ch-*) ולכן הגרף מתחלף יחד עם ערכת הנושא, ומספרים מעוצבים
// בפונקציה שמקבלים מבחוץ — כך אותו גרף משמש גם לשעות וגם ל-₪.

import { round2 } from './model.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/** מאפייני ריחוף: נקודות (ביחידות ה-viewBox) וטקסט לכל נקודה — ui-kit.initTips מציג את הקרובה לסמן */
const hoverAttrs = (pts, tips) => (tips && tips.length === pts.length
  ? ` data-pts="${pts.map(([x, y]) => `${round2(x)},${round2(y)}`).join(' ')}" data-tips="${esc(JSON.stringify(tips))}"`
  : '');

/** צעד "עגול" לקווי הרשת: 1 / 2 / 2.5 / 5 × חזקת 10 */
function niceStep(raw) {
  if (!(raw > 0)) return 1;
  const p = 10 ** Math.floor(Math.log10(raw));
  const n = raw / p;
  return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 2.5 ? 2.5 : n <= 5 ? 5 : 10) * p;
}

/**
 * שריפה מצטברת מול קו התקציב.
 * ציר הזמן משמאל לימין (גם בממשק RTL) — כמו כל ציר זמן; קו מצטבר שעולה צריך להיראות עולה.
 * series = [{ label, cumulative, title? }] · fmt = עיצוב ערך מלא · axisFmt = עיצוב קצר לציר
 * room = הרוחב שיש לגרף בעמוד. הציור נבנה ברוחב הזה, ולכן הכיתוב נשאר בגודלו גם במסך צר ולא מתכווץ איתו
 */
export function burnLine(series, budget, { fmt = String, axisFmt = fmt, room = 0 } = {}) {
  if (!series.length) return '';
  const width = Math.round(Math.min(1040, Math.max(300, room || 1040)));
  const narrow = width < 560;
  const height = narrow ? 230 : 290;
  const pad = { t: 26, r: narrow ? 20 : 30, b: 34, l: narrow ? 52 : 64 };
  const w = width - pad.l - pad.r;
  const h = height - pad.t - pad.b;
  const top = Math.max(budget || 0, ...series.map((s) => s.cumulative)) * 1.06 || 1;
  const step = niceStep(top / 4);
  const max = Math.ceil(top / step) * step;
  const x = (i) => pad.l + (series.length === 1 ? w / 2 : (i / (series.length - 1)) * w);
  const y = (v) => pad.t + h - (v / max) * h;

  const grid = [];
  for (let v = step; v <= max + 1e-9; v += step) {
    grid.push(`<line class="ch-grid" x1="${pad.l}" y1="${round2(y(v))}" x2="${pad.l + w}" y2="${round2(y(v))}"/>`
      + `<text class="ch-axis" x="${pad.l - 10}" y="${round2(y(v)) + 4}" text-anchor="end">${esc(axisFmt(v))}</text>`);
  }

  const path = series.map((s, i) => `${i === 0 ? 'M' : 'L'}${round2(x(i))},${round2(y(s.cumulative))}`).join(' ');
  const area = `${path} L${round2(x(series.length - 1))},${pad.t + h} L${round2(x(0))},${pad.t + h} Z`;
  // הכיתובים נספרים מהסוף: התקופה האחרונה תמיד מסומנת, ואף כיתוב לא נדחק אליה
  const every = Math.ceil(series.length / Math.min(8, Math.max(2, Math.floor(w / 48))));
  const xLabels = series.map((s, i) => ((series.length - 1 - i) % every === 0)
    ? `<text class="ch-axis" x="${round2(x(i))}" y="${height - 10}" text-anchor="middle">${esc(s.label)}</text>` : '').join('');
  const dots = series.length <= 40
    ? series.map((s, i) => `<circle class="ch-dot" cx="${round2(x(i))}" cy="${round2(y(s.cumulative))}" r="3.2"/>`).join('')
    : '';
  const last = series[series.length - 1];
  const budgetY = budget > 0 ? round2(y(budget)) : null;
  const tips = series.map((s) => `${s.title || s.label} · ${fmt(s.cumulative)}${budget > 0 ? ` · ${Math.round((s.cumulative / budget) * 100)}% מהתקציב` : ''}`);
  const hover = hoverAttrs(series.map((s, i) => [x(i), y(s.cumulative)]), tips);

  return `<svg class="chart" viewBox="0 0 ${width} ${height}" role="img" aria-label="שריפה מצטברת מול התקציב" style="direction:ltr;min-width:${Math.round(width * 0.7)}px"${hover}>
    <defs><linearGradient id="burnGrad" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" class="ch-stop-a"/><stop offset="100%" class="ch-stop-b"/></linearGradient></defs>
    ${grid.join('')}
    <line class="ch-base" x1="${pad.l}" y1="${pad.t + h}" x2="${pad.l + w}" y2="${pad.t + h}"/>
    <text class="ch-axis" x="${pad.l - 10}" y="${pad.t + h + 4}" text-anchor="end">0</text>
    ${budgetY !== null ? `<line class="ch-budget" x1="${pad.l}" y1="${budgetY}" x2="${pad.l + w}" y2="${budgetY}"/>
      <text class="ch-label" x="${pad.l + w}" y="${budgetY - 7}" text-anchor="end">תקציב ${esc(fmt(budget))}</text>` : ''}
    <path class="ch-area" d="${area}"/>
    <line class="ch-guide" x1="0" x2="0" y1="${pad.t}" y2="${pad.t + h}"/>
    <path class="ch-line" d="${path}"/>
    ${dots}${xLabels}
    <text class="ch-num" x="${round2(x(series.length - 1))}" y="${round2(y(last.cumulative)) - 11}" text-anchor="${series.length > 1 ? 'end' : 'middle'}">${esc(fmt(last.cumulative))}</text>
  </svg>`;
}

/**
 * מד טבעתי — אחוז הניצול כטבעת. מעל 100% הטבעת מלאה ובצבע החריגה.
 * הצבע מגיע ממחלקה (‎.ring--ok/risk/over) ולכן מתחלף עם ערכת הנושא.
 */
export function ring(util, status, { size = 128, stroke = 11, label = '' } = {}) {
  const u = Number.isFinite(util) ? Math.max(0, util) : 0;   // בלי תקציב — טבעת ריקה
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  const shown = Math.min(1, u);
  const tone = status === 'over' ? 'over' : status === 'risk' ? 'risk' : 'ok';
  return `<svg class="ring ring--${tone}" viewBox="0 0 ${size} ${size}" width="${size}" height="${size}" role="img" aria-label="${esc(label)}">
    <circle class="ring__track" cx="${size / 2}" cy="${size / 2}" r="${round2(r)}" stroke-width="${stroke}" fill="none"/>
    ${shown > 0 ? `<circle class="ring__fill" cx="${size / 2}" cy="${size / 2}" r="${round2(r)}" stroke-width="${stroke}" fill="none"
      stroke-linecap="round" stroke-dasharray="${round2(c * shown)} ${round2(c)}" transform="rotate(-90 ${size / 2} ${size / 2})"/>` : ''}
  </svg>`;
}

/**
 * קו מגמה קטן (sparkline) — מצטבר לאורך זמן, משמאל לימין. בלי צירים: הוא מראה צורה וקצב,
 * והמספרים עצמם נמצאים לידו. budget (אופציונלי) קובע את התקרה של הסקאלה ומסומן כקו אופקי עדין
 * (budgetLine:false — רק סקאלה, בלי קו). tips = טקסט לכל נקודה — הערך המדויק בריחוף.
 */
export function sparkline(values, { width = 120, height = 34, budget = 0, budgetLine = true, cls = '', fill = true, dot = true, tips = null } = {}) {
  if (!values.length) return '';
  const pad = 3;
  const max = Math.max(budget || 0, ...values) || 1;
  const x = (i) => pad + (values.length === 1 ? (width - 2 * pad) / 2 : (i / (values.length - 1)) * (width - 2 * pad));
  const y = (v) => height - pad - (v / max) * (height - 2 * pad);
  const pts = values.map((v, i) => `${round2(x(i))},${round2(y(v))}`);
  const line = `M${pts.join(' L')}`;
  const area = `${line} L${round2(x(values.length - 1))},${height - pad} L${round2(x(0))},${height - pad} Z`;
  const last = values[values.length - 1];
  const hover = hoverAttrs(values.map((v, i) => [x(i), y(v)]), tips);
  return `<svg class="spark ${cls}" viewBox="0 0 ${width} ${height}" preserveAspectRatio="none" aria-hidden="true" style="direction:ltr"${hover}>
    ${budget > 0 && budgetLine ? `<line class="spark__budget" x1="${pad}" x2="${width - pad}" y1="${round2(y(budget))}" y2="${round2(y(budget))}"/>` : ''}
    ${fill ? `<path class="spark__area" d="${area}"/>` : ''}
    <path class="spark__line" d="${line}" vector-effect="non-scaling-stroke"/>
    ${dot ? `<circle class="spark__dot" cx="${round2(x(values.length - 1))}" cy="${round2(y(last))}" r="2.6"/>` : ''}
  </svg>`;
}
