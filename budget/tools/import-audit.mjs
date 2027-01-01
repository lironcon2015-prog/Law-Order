// import-audit.mjs — בדיקת קצה-לקצה לייבוא דוח מצרפי (כמה תיקים בקובץ אחד, חלק מהחיובים כבר קיימים).
// הרצה:  python3 -m http.server 8765  ואז  node budget/tools/import-audit.mjs [url]
// בונה קובצי XLSX אמיתיים, מעלה אותם דרך הממשק, ומשווה את מה שנשמר במסד לשעות הצפויות. חייב להסתיים ב-0 כשלים.
import { chromium } from '/opt/node22/lib/node_modules/playwright/index.mjs';
import zlib from 'node:zlib';
import { AsyncLocalStorage } from 'node:async_hooks';

const URL_ = process.argv[2] || 'http://localhost:8765/budget/';

/* ---------- כתיבת XLSX עצמאית (לא דרך קוד המערכת) ---------- */
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
const colName = (i) => (i >= 26 ? String.fromCharCode(64 + Math.floor(i / 26)) : '') + String.fromCharCode(65 + (i % 26));
function zip(files) {
  const locals = [], central = [];
  let offset = 0;
  for (const [name, text] of Object.entries(files)) {
    const n = Buffer.from(name), raw = Buffer.from(text), data = zlib.deflateRawSync(raw);
    const h = Buffer.alloc(30);
    h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(20, 4); h.writeUInt16LE(8, 8); h.writeUInt32LE(zlib.crc32(raw), 14);
    h.writeUInt32LE(data.length, 18); h.writeUInt32LE(raw.length, 22); h.writeUInt16LE(n.length, 26);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt16LE(8, 10); c.writeUInt32LE(zlib.crc32(raw), 16);
    c.writeUInt32LE(data.length, 20); c.writeUInt32LE(raw.length, 24); c.writeUInt16LE(n.length, 28); c.writeUInt32LE(offset, 42);
    locals.push(h, n, data); central.push(c, n);
    offset += 30 + n.length + data.length;
  }
  const cd = Buffer.concat(central), e = Buffer.alloc(22);
  e.writeUInt32LE(0x06054b50, 0); e.writeUInt16LE(central.length / 2, 8); e.writeUInt16LE(central.length / 2, 10);
  e.writeUInt32LE(cd.length, 12); e.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, e]);
}
const serial = (iso) => Date.parse(`${iso}T00:00:00Z`) / 86400000 + 25569;
/** sheets: [{name, rows, merges}] · prefix 'x:' = כמו בקבצים של OpenXML SDK · noRefs = תאים בלי r · date1904 */
function xlsx(sheets, { prefix = '', noRefs = false, date1904 = false } = {}) {
  const x = prefix, ns = `xmlns${x ? ':x' : ''}="http://schemas.openxmlformats.org/spreadsheetml/2006/main"`;
  const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const cell = (v, r, c) => {
    const ref = noRefs ? '' : ` r="${colName(c)}${r + 1}"`;
    if (v === null || v === undefined || v === '') return noRefs ? `<${x}c/>` : '';
    if (typeof v === 'number') return `<${x}c${ref}><${x}v>${v}</${x}v></${x}c>`;
    if (/^\d{4}-\d\d-\d\d$/.test(v)) return `<${x}c${ref} s="1"><${x}v>${serial(v) - (date1904 ? 1462 : 0)}</${x}v></${x}c>`;
    return `<${x}c${ref} t="inlineStr"><${x}is><${x}t>${esc(v)}</${x}t></${x}is></${x}c>`;
  };
  const files = {
    'xl/workbook.xml': `<${x}workbook ${ns} xmlns:r="${R}"><${x}workbookPr${date1904 ? ' date1904="1"' : ''}/><${x}sheets>${sheets.map((s, i) => `<${x}sheet name="${esc(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</${x}sheets></${x}workbook>`,
    'xl/_rels/workbook.xml.rels': `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheets.map((s, i) => `<Relationship Id="rId${i + 1}" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}</Relationships>`,
    'xl/styles.xml': `<${x}styleSheet ${ns}><${x}cellXfs><${x}xf numFmtId="0"/><${x}xf numFmtId="14"/></${x}cellXfs></${x}styleSheet>`,
  };
  sheets.forEach((s, i) => {
    files[`xl/worksheets/sheet${i + 1}.xml`] = `<${x}worksheet ${ns}><${x}sheetData>${s.rows.map((r, ri) => `<${x}row r="${ri + 1}">${r.map((v, ci) => cell(v, ri, ci)).join('')}</${x}row>`).join('')}</${x}sheetData>${s.merges ? `<${x}mergeCells>${s.merges.map((m) => `<${x}mergeCell ref="${m}"/>`).join('')}</${x}mergeCells>` : ''}</${x}worksheet>`;
  });
  return zip(files);
}

/* ---------- הרצה ---------- */
const b = await chromium.launch();
const errs = [];
let failures = 0, checks = 0;
const only = process.argv[3] || '';
// התרחישים עצמאיים (דפדפן נקי לכל אחד) ורצים ארבעה במקביל; page ו-log שייכים לתרחיש הרץ
const ctx = new AsyncLocalStorage();
const page = new Proxy({}, { get: (_, k) => { const p = ctx.getStore().page; return typeof p[k] === 'function' ? p[k].bind(p) : p[k]; } });
const log = (t) => ctx.getStore().lines.push(t);
const queue = [];
const scenario = (name, fn) => { if (!only || name.includes(only)) queue.push([name, fn]); };

async function run(name, fn) {
  ctx.getStore().page = await (await b.newContext({ viewport: { width: 1500, height: 1000 }, locale: 'he-IL' })).newPage();
  page.on('pageerror', (e) => errs.push(`${name}: ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error') errs.push(`${name}: ${m.text()}`); });
  await page.goto(URL_); await page.waitForFunction(() => window.lexBudget?.store.cache.loaded);
  // שלוש עסקאות עם אותם אנשים: דנה כהן (שותף), משה לוי (עו"ד)
  await page.evaluate(async () => {
    const { store, render } = window.lexBudget;
    for (const d of store.cache.deals.slice()) await store.deleteDeal(d.id);
    for (const [name, code] of [['רכישת אלפא', '1001'], ['מיזוג ביתא', '1002'], ['השקעה בגמא', '1003']]) {
      const deal = await store.createDeal({ name, code });
      const team = store.teamsOf(deal.id)[0];
      await store.addTeamMember(team.id, { person: 'דנה כהן', roleId: 'partner', estHours: 100 });
      await store.addTeamMember(team.id, { person: 'משה לוי', roleId: 'lawyer', estHours: 100 });
    }
    window.lexBudget.state.view = 'overview'; render();
  });
  log(`\n— ${name}`);
  await fn();
  await page.context().close();
}
const check = (label, got, want) => {
  checks += 1;
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) failures += 1;
  log(`  ${ok ? '✓' : '✗'} ${label}${ok ? '' : ` — קיבלנו ${JSON.stringify(got)}, ציפינו ל-${JSON.stringify(want)}`}`);
};
const openFile = async (buffer, name = 'דוח.xlsx') => {
  await page.evaluate(() => { document.getElementById('modal')?.open && document.getElementById('modal').close(); });
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.evaluate(() => {
    const n = document.createElement('button'); n.dataset.action = 'import-progress'; document.body.append(n); n.click(); n.remove();
  })]);
  await chooser.setFiles({ name, mimeType: 'application/octet-stream', buffer });
  await page.waitForTimeout(350);
};
const modalText = () => page.evaluate(() => (document.querySelector('dialog[open]')?.innerText || ''));
const press = async (times = 1) => {
  for (let i = 0; i < times; i++) {
    await page.evaluate(() => { const n = [...document.querySelectorAll('dialog[open] button')].find((x) => /^(קלוט|הוסף למעקב)/.test(x.textContent.trim())); if (n && !n.disabled) n.click(); });
    await page.waitForTimeout(600);
  }
};
const pickOption = async (imp, value, key) => {
  await page.evaluate(([i, v, k]) => {
    const n = [...document.querySelectorAll(`dialog[open] [data-imp="${i}"]`)].find((x) => !k || x.dataset.key === k);
    n.value = v; n.dispatchEvent(new Event('change', { bubbles: true }));
  }, [imp, value, key]);
  await page.waitForTimeout(250);
};
/** השעות שנספרות בפועל בכל עסקה */
const totals = () => page.evaluate(() => Object.fromEntries(window.lexBudget.store.cache.deals
  .map((d) => [d.code, window.lexBudget.store.snapshotOf(d.id).actualHours]).sort()));
const load = async (rows, opts = {}) => { await openFile(xlsx([{ name: 'דוח', rows, merges: opts.merges }], opts)); await press(opts.press || 1); };

const H = ['תאריך', 'מספר תיק', 'שם תיק', 'עורך דין', 'תיאור', 'שעות', 'סכום'];
const A = (d, who, h, desc = 'עבודה') => [d, '1001', 'רכישת אלפא', who, desc, h, h * 900];
const B = (d, who, h, desc = 'עבודה') => [d, '1002', 'מיזוג ביתא', who, desc, h, h * 900];
const C = (d, who, h, desc = 'עבודה') => [d, '1003', 'השקעה בגמא', who, desc, h, h * 900];
const [dana, moshe] = ['דנה כהן', 'משה לוי'];

scenario('01 דוח נקי עם שלושה תיקים', async () => {
  await load([H, A('2026-05-03', dana, 3), A('2026-05-04', moshe, 2.5), B('2026-05-03', dana, 4), C('2026-05-05', moshe, 1.25), ['סה"כ', '', '', '', '', 10.75, 9675]]);
  check('שעות לכל עסקה', await totals(), { 1001: 5.5, 1002: 4, 1003: 1.25 });
});

scenario('02 אותו קובץ פעמיים', async () => {
  const rows = [H, A('2026-05-03', dana, 3), A('2026-05-03', dana, 2), B('2026-05-03', dana, 4)];
  await load(rows); await load(rows, { press: 2 });
  check('שום דבר לא נספר פעמיים', await totals(), { 1001: 5, 1002: 4, 1003: 0 });
});

scenario('03 חלק קיים וחלק חדש — ימים שונים', async () => {
  await load([H, A('2026-05-03', dana, 3), B('2026-05-03', dana, 4)]);
  await load([H, A('2026-05-03', dana, 3), A('2026-05-10', dana, 2), B('2026-05-03', dana, 4), C('2026-05-11', moshe, 6)]);
  check('רק החדש נוסף', await totals(), { 1001: 5, 1002: 4, 1003: 6 });
});

scenario('04 חיוב חדש לאותו אדם באותו יום', async () => {
  await load([H, A('2026-05-03', dana, 3, 'טיוטה'), B('2026-05-03', moshe, 1)]);
  await load([H, A('2026-05-03', dana, 3, 'טיוטה'), A('2026-05-03', dana, 1.5, 'שיחה'), B('2026-05-03', moshe, 1)]);
  check('השורה החדשה באותו יום לא נבלעה', await totals(), { 1001: 4.5, 1002: 1, 1003: 0 });
});

scenario('05 תקופת חיוב זהה, הדוח השני מלא יותר', async () => {
  const H2 = [...H, 'חודש חיוב'];
  const r = (row) => [...row, '05/2026'];
  await load([H2, r(A('2026-05-03', dana, 3)), r(B('2026-05-04', dana, 2))]);
  await load([H2, r(A('2026-05-03', dana, 3)), r(A('2026-05-20', dana, 7)), r(B('2026-05-04', dana, 2)), r(B('2026-05-25', dana, 5))]);
  check('שורות חדשות באותה תקופת חיוב נקלטו', await totals(), { 1001: 10, 1002: 7, 1003: 0 });
});

scenario('06 שני חיובים זהים באותו יום, אחד כבר קיים', async () => {
  await load([H, A('2026-05-03', dana, 1), B('2026-05-03', dana, 1)]);
  await load([H, A('2026-05-03', dana, 1, 'שיחה'), A('2026-05-03', dana, 1, 'פגישה'), B('2026-05-03', dana, 1)]);
  check('השני נקלט', await totals(), { 1001: 2, 1002: 1, 1003: 0 });
});

scenario('07 שעות שתוקנו בשורה קיימת', async () => {
  await load([H, A('2026-05-03', dana, 3), B('2026-05-03', dana, 4)]);
  await openFile(xlsx([{ name: 'דוח', rows: [H, A('2026-05-03', dana, 5), B('2026-05-03', dana, 4), C('2026-05-09', dana, 1)] }]));
  check('המסך מתריע על שורה ששעותיה השתנו', /שונות|השתנו/.test(await modalText()), true);
  await pickOption('overlap', 'replace'); await press();
  check('אחרי "החלף" — השעות המתוקנות', await totals(), { 1001: 5, 1002: 4, 1003: 1 });
});

scenario('08 אותו אדם עבר לשורת תקציב אחרת', async () => {
  const rows = [H, A('2026-05-03', dana, 3), B('2026-05-03', dana, 4)];
  await load(rows);
  await page.evaluate(async () => {
    const { store, render } = window.lexBudget;
    const deal = store.cache.deals.find((d) => d.code === '1001');
    const team = store.teamsOf(deal.id)[1];
    const made = await store.addTeamMember(team.id, { person: 'דנה כהן', roleId: 'partner', estHours: 10 });
    await store.setAllocation(deal.id, 'דנה כהן', [{ teamId: team.id, lineId: made.lineId, pct: 100 }]); render();
  });
  await load(rows, { press: 2 });
  check('לא נספר פעמיים', await totals(), { 1001: 3, 1002: 4, 1003: 0 });
});

scenario('09 דוח ראשון בלי חודש חיוב, שני עם', async () => {
  await load([H, A('2026-05-03', dana, 3), B('2026-05-03', dana, 4)]);
  await load([[...H, 'חודש חיוב'], [...A('2026-05-03', dana, 3), '05/2026'], [...B('2026-05-03', dana, 4), '05/2026'], [...B('2026-05-06', dana, 1), '05/2026']]);
  check('רק החדש נוסף', await totals(), { 1001: 3, 1002: 5, 1003: 0 });
});

scenario('10 אותו אדם בכתיב מקוצר בדוח השני', async () => {
  await load([H, A('2026-05-03', dana, 3), B('2026-05-03', dana, 4)]);
  await load([H, A('2026-05-03', 'ד. כהן', 3), B('2026-05-03', 'כהן, דנה', 4)], { press: 2 });
  check('לא נספר פעמיים', await totals(), { 1001: 3, 1002: 4, 1003: 0 });
});

scenario('11 דוח מסכם לחודש ואחריו דוח יומי', async () => {
  const S = ['חודש חיוב', 'מספר תיק', 'עורך דין', 'שעות'];
  await load([S, ['05/2026', '1001', dana, 10], ['05/2026', '1002', dana, 4]]);
  const H2 = [...H, 'חודש חיוב'];
  await load([H2, [...A('2026-05-03', dana, 6), '05/2026'], [...A('2026-05-09', dana, 4), '05/2026'], [...B('2026-05-09', dana, 4), '05/2026']], { press: 2 });
  check('לא נספר פעמיים', await totals(), { 1001: 10, 1002: 4, 1003: 0 });
});

scenario('12 אותו מספר תיק אצל שני לקוחות', async () => {
  const S = ['תאריך', 'לקוח', 'מספר תיק', 'עורך דין', 'שעות'];
  await openFile(xlsx([{ name: 'דוח', rows: [S, ['2026-05-03', 'חברה א', '1', dana, 3], ['2026-05-03', 'חברה ב', '1', dana, 4]] }]));
  check('שני תיקים נפרדים', await page.evaluate(() => document.querySelectorAll('[data-imp="matterTarget"]').length), 2);
});

scenario('13 תיק בתאים ממוזגים', async () => {
  await load([H, A('2026-05-03', dana, 3), ['2026-05-04', null, null, moshe, 'x', 2, 0], B('2026-05-03', dana, 4), ['2026-05-04', null, null, moshe, 'x', 5, 0]], { merges: ['B2:B3', 'C2:C3', 'B4:B5', 'C4:C5'] });
  check('כל השורות שויכו', await totals(), { 1001: 5, 1002: 9, 1003: 0 });
});

scenario('14 קובץ עם קידומת x: (מערכות .NET)', async () => {
  await load([H, A('2026-05-03', dana, 3), B('2026-05-03', dana, 4)], { prefix: 'x:' });
  check('נקרא', await totals(), { 1001: 3, 1002: 4, 1003: 0 });
});
scenario('15 קובץ בלי כתובות תאים', async () => {
  await load([H, A('2026-05-03', dana, 3), B('2026-05-03', dana, 4)], { noRefs: true });
  check('נקרא', await totals(), { 1001: 3, 1002: 4, 1003: 0 });
});
scenario('16 לוח שנה 1904', async () => {
  await load([H, A('2026-05-03', dana, 3), B('2026-05-03', dana, 4)], { date1904: true });
  check('תאריך', await page.evaluate(() => window.lexBudget.store.cache.progress[0]?.date), '2026-05-03');
});

scenario('17 כותרות-ביניים, זיכוי וסיכומים', async () => {
  const S = ['תאריך', 'עורך דין', 'תיאור', 'שעות'];
  await load([['תיק: 1001 — רכישת אלפא'], S, ['2026-05-03', dana, 'א', 3], [null, null, 'המשך תיאור של תיק העובדים', null], ['2026-05-04', dana, 'ב', 2], ['סה"כ', null, null, 5],
    ['תיק: 1002 — מיזוג ביתא'], S, ['2026-05-03', moshe, 'ג', 4], ['2026-05-04', moshe, 'זיכוי', -1], ['סה"כ לתיק', null, null, 3],
    ['תיק: 1003 — השקעה בגמא'], S, ['2026-05-06', moshe, 'זיכוי', -2]]);
  check('שעות, כולל זיכוי', await totals(), { 1001: 5, 1002: 3, 1003: -2 });
});

scenario('18 גיליון לכל תיק', async () => {
  const S = ['תאריך', 'עורך דין', 'תיאור', 'שעות'];
  await openFile(xlsx([{ name: 'רכישת אלפא', rows: [S, ['2026-05-03', dana, 'א', 3]] }, { name: 'מיזוג ביתא', rows: [S, ['2026-05-03', dana, 'ב', 4]] }]));
  await press(2);
  check('שני הגיליונות נקלטו', await totals(), { 1001: 3, 1002: 4, 1003: 0 });
});

scenario('19 גיליון נוסף עם שעות לא נעלם בשקט', async () => {
  await openFile(xlsx([{ name: 'אפריל', rows: [H, A('2026-04-03', dana, 3), B('2026-04-03', dana, 4)] }, { name: 'מאי', rows: [H, A('2026-05-03', dana, 1), B('2026-05-03', dana, 2)] }]));
  check('התראה על הגיליון השני', /גיליונות נוספים|גיליון נוסף/.test(await modalText()), true);
  const all = await page.evaluate(() => [...document.querySelectorAll('[data-imp="sheet"] option')].find((o) => /כל הגיליונות/.test(o.textContent))?.value ?? null);
  if (all !== null) { await pickOption('sheet', all); await press(); }
  check('כל הגיליונות יחד', await totals(), { 1001: 4, 1002: 6, 1003: 0 });
});

scenario('20 שני תיקים לאותה עסקה, אחד כבר קיים', async () => {
  await load([H, A('2026-05-03', dana, 2), B('2026-05-03', dana, 4)]);
  await openFile(xlsx([{ name: 'דוח', rows: [H, A('2026-05-03', dana, 2), ['2026-05-03', '7777', 'נלווה', dana, 'ת', 2, 0], B('2026-05-03', dana, 4)] }]));
  const id = await page.evaluate(() => window.lexBudget.store.cache.deals.find((d) => d.code === '1001').id);
  await pickOption('matterTarget', id, '7777'); await press(2);
  check('התיק הנוסף נקלט', await totals(), { 1001: 4, 1002: 4, 1003: 0 });
});

scenario('21 שורות בלי תיק / בלי שם — נדרש אישור', async () => {
  await openFile(xlsx([{ name: 'דוח', rows: [H, A('2026-05-03', dana, 2), B('2026-05-03', dana, 4), ['2026-05-04', null, null, dana, 'ת', 3, 0], A('2026-05-06', null, 1.5)] }]));
  const t = await modalText();
  check('שורה בלי שם מוצגת', /בלי שם/.test(t), true);
  await press();
  check('לחיצה ראשונה לא קולטת', await totals(), { 1001: 0, 1002: 0, 1003: 0 });
  await press();
  check('לחיצה שנייה קולטת', await totals(), { 1001: 2, 1002: 4, 1003: 0 });
});

scenario('22 דוח בלי תאריכים נטען שוב ביום אחר', async () => {
  const S = ['מספר תיק', 'עורך דין', 'שעות'];
  const rows = [S, ['1001', dana, 10], ['1002', dana, 4]];
  await load(rows);
  await page.evaluate(async () => {
    const { store } = window.lexBudget;
    for (const p of store.cache.progress.slice()) await store.updateProgress({ id: p.id, date: '2026-05-01', periodFrom: '2026-05-01', periodTo: '2026-05-01', createdAt: '2026-05-01T09:00:00.000Z' });
  });
  await load(rows, { press: 2 });
  check('לא נספר פעמיים', await totals(), { 1001: 10, 1002: 4, 1003: 0 });
});

scenario('23 פיצול 80/20 ודוח חופף', async () => {
  await page.evaluate(async () => {
    const { store, render } = window.lexBudget;
    const deal = store.cache.deals.find((d) => d.code === '1001');
    const [t1, t2] = store.teamsOf(deal.id);
    const l1 = t1.lines.find((l) => store.personById(l.personId)?.name === 'דנה כהן');
    const made = await store.addTeamMember(t2.id, { person: 'דנה כהן', roleId: 'partner', estHours: 10 });
    await store.setAllocation(deal.id, 'דנה כהן', [{ teamId: t1.id, lineId: l1.id, pct: 80 }, { teamId: t2.id, lineId: made.lineId, pct: 20 }]); render();
  });
  await load([H, A('2026-05-03', dana, 3.33), B('2026-05-03', dana, 4)]);
  await load([H, A('2026-05-03', dana, 3.33), A('2026-05-03', dana, 1), B('2026-05-03', dana, 4)]);
  check('סך נכון', await totals(), { 1001: 4.33, 1002: 4, 1003: 0 });
});

scenario('24 החלפה כשחודש החיוב נוסף בדוח המתוקן', async () => {
  await load([H, A('2026-05-03', dana, 3), B('2026-05-03', dana, 4)]);
  await openFile(xlsx([{ name: 'דוח', rows: [[...H, 'חודש חיוב'], [...A('2026-05-03', dana, 5), '05/2026'], [...B('2026-05-03', dana, 4), '05/2026']] }]));
  await pickOption('overlap', 'replace'); await press();
  check('הוחלף ולא נוסף', await totals(), { 1001: 5, 1002: 4, 1003: 0 });
});

scenario('25 דוח גדול: 40 תיקים, חצי קיים', async () => {
  const codes = Array.from({ length: 40 }, (_, i) => String(2001 + i));
  await page.evaluate(async (cs) => {
    const { store, render } = window.lexBudget;
    for (const code of cs) {
      const deal = await store.createDeal({ name: `פרויקט מספר ${code}`, code });
      for (const person of ['דנה כהן', 'משה לוי']) await store.addTeamMember(store.teamsOf(deal.id)[0].id, { person, roleId: 'partner', estHours: 50 });
    }
    render();
  }, codes);
  // מחולל דטרמיניסטי: לכל תיק 60 שורות, עם חזרות רבות של אדם+יום
  const all = [];
  let seed = 7;
  const rnd = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
  for (let i = 0; i < 2400; i++) {
    const code = codes[i % 40];
    all.push([`2026-05-${String(1 + rnd(28)).padStart(2, '0')}`, code, `פרויקט מספר ${code}`, rnd(2) ? dana : moshe, `פעולה ${i}`, (1 + rnd(20)) / 4, 0]);
  }
  const want = {};
  for (const r of all) want[r[1]] = (want[r[1]] || 0) + r[5];
  await openFile(xlsx([{ name: 'דוח', rows: [H, ...all.filter((_, i) => rnd(2) || i % 3 === 0)] }])); await press(); await page.waitForTimeout(3000);
  await openFile(xlsx([{ name: 'דוח', rows: [H, ...all] }])); await press(); await page.waitForTimeout(3000);
  const got = await totals();
  check('כל 40 התיקים מדויקים', codes.filter((c) => Math.abs(got[c] - want[c]) > 0.001).map((c) => [c, got[c], want[c]]), []);
});

scenario('26 "עדכן": רק מה שהשתנה מוחלף, והשאר נשאר', async () => {
  await load([H, A('2026-05-03', dana, 3), A('2026-05-04', dana, 2), A('2026-05-05', dana, 7), B('2026-05-03', dana, 4)]);
  await openFile(xlsx([{ name: 'דוח', rows: [H, A('2026-05-03', dana, 5), A('2026-05-04', dana, 2), A('2026-05-09', dana, 1), B('2026-05-03', dana, 4)] }]));
  await pickOption('overlap', 'update'); await press();
  check('5+2+7+1', await totals(), { 1001: 15, 1002: 4, 1003: 0 });
});

scenario('27 דוח מצטבר, מעבר צוות, ואז דוח רגיל', async () => {
  const S = ['תאריך', 'מספר תיק', 'עורך דין', 'שעות'];
  await openFile(xlsx([{ name: 'דוח', rows: [S, ['2026-05-31', '1001', dana, 50], ['2026-05-31', '1002', dana, 20]] }]));
  await pickOption('cumulative', '1'); await press();
  check('מצטבר ראשון', await totals(), { 1001: 50, 1002: 20, 1003: 0 });
  await page.evaluate(async () => {
    const { store, render } = window.lexBudget;
    const deal = store.cache.deals.find((d) => d.code === '1001');
    const team = store.teamsOf(deal.id)[1];
    const made = await store.addTeamMember(team.id, { person: 'דנה כהן', roleId: 'partner', estHours: 10 });
    await store.setAllocation(deal.id, 'דנה כהן', [{ teamId: team.id, lineId: made.lineId, pct: 100 }]); render();
  });
  await openFile(xlsx([{ name: 'דוח', rows: [S, ['2026-06-30', '1001', dana, 60], ['2026-06-30', '1002', dana, 25]] }]));
  await pickOption('cumulative', '1'); await press();
  check('מצטבר שני — רק ההפרש', await totals(), { 1001: 60, 1002: 25, 1003: 0 });
  await load([S, ['2026-06-10', '1001', dana, 5], ['2026-07-02', '1001', dana, 3], ['2026-07-02', '1002', dana, 1]]);
  check('דוח רגיל אחרי מצטבר', await totals(), { 1001: 63, 1002: 26, 1003: 0 });
});

scenario('28 חשבון מחליף דוח שעות', async () => {
  const H2 = [...H, 'חודש חיוב'], r = (row) => [...row, '05/2026'];
  await load([H2, r(A('2026-05-03', dana, 3)), r(A('2026-05-04', dana, 2)), r(B('2026-05-03', dana, 4))]);
  await openFile(xlsx([{ name: 'דוח', rows: [H2, r(A('2026-05-03', dana, 3)), r(A('2026-05-04', dana, 1)), r(B('2026-05-03', dana, 4))] }]));
  await pickOption('sourceKind', 'invoice'); await press();
  check('לפי החשבון', await totals(), { 1001: 4, 1002: 4, 1003: 0 });
});

scenario('29 הנתונים נשמרו למסד, ותיקון אחרי טעינה מחדש', async () => {
  const rows = [H, A('2026-05-03', dana, 3.33), A('2026-05-03', dana, '7:20'), B('2026-05-03', moshe, 4)];
  await load(rows);
  await page.reload(); await page.waitForFunction(() => window.lexBudget?.store.cache.loaded);
  check('אחרי רענון', await totals(), { 1001: 10.66, 1002: 4, 1003: 0 });
  await load(rows, { press: 2 });
  check('ייבוא חוזר', await totals(), { 1001: 10.66, 1002: 4, 1003: 0 });
});

scenario('30 תיק "1" של לקוח אחר בקובץ הבא', async () => {
  const S = ['תאריך', 'לקוח', 'מספר תיק', 'עורך דין', 'שעות'];
  const ids = await page.evaluate(() => Object.fromEntries(window.lexBudget.store.cache.deals.map((d) => [d.code, d.id])));
  await openFile(xlsx([{ name: 'דוח', rows: [S, ['2026-05-03', 'חברה א', '1', dana, 3], ['2026-05-03', 'חברה א', '2', dana, 4]] }]));
  await pickOption('matterTarget', ids['1001'], '1'); await pickOption('matterTarget', ids['1002'], '2'); await press(2);
  await openFile(xlsx([{ name: 'דוח', rows: [S, ['2026-06-03', 'חברה ב', '1', dana, 9], ['2026-06-03', 'חברה א', '2', dana, 1]] }]));
  check('השיוך הזכור לא עובר בין לקוחות', await page.evaluate(() => [...document.querySelectorAll('[data-imp="matterTarget"]')].map((n) => n.value)), ['', ids['1002']]);
});

scenario('31 תקלה בשמירת תיק אחד ואז ניסיון חוזר', async () => {
  await openFile(xlsx([{ name: 'דוח', rows: [H, A('2026-05-03', dana, 3), B('2026-05-03', dana, 4), C('2026-05-03', dana, 5)] }]));
  await page.evaluate(() => {
    const bad = window.lexBudget.store.cache.deals.find((d) => d.code === '1002').id;
    const put = IDBObjectStore.prototype.put;
    console.error = () => {};   // הכישלון כאן מכוון
    IDBObjectStore.prototype.put = function (v, ...a) {
      if (v?.dealId === bad && v.hours) { IDBObjectStore.prototype.put = put; throw new Error('תקלה מדומה'); }
      return put.call(this, v, ...a);
    };
  });
  await press();
  check('השאר נקלטו', await totals(), { 1001: 3, 1002: 0, 1003: 5 });
  await press();
  check('ניסיון חוזר משלים בלי להכפיל', await totals(), { 1001: 3, 1002: 4, 1003: 5 });
});

scenario('32 CSV עם רשומות קיימות מגרסה ישנה', async () => {
  const csv = (rows) => Buffer.from('\ufeff' + rows.map((r) => r.join(',')).join('\r\n'));
  const S = ['תאריך', 'מספר תיק', 'עורך דין', 'שעות'];
  await openFile(csv([S, ['03/05/2026', '1001', dana, '3'], ['04/05/2026', '1002', moshe, '4.5']]), 'דוח.csv'); await press();
  await page.evaluate(async () => { const { store } = window.lexBudget; for (const p of store.cache.progress.slice()) await store.updateProgress({ id: p.id, noDate: undefined }); });
  await openFile(csv([S, ['03/05/2026', '1001', dana, '3'], ['03/05/2026', '1001', dana, '1'], ['04/05/2026', '1002', moshe, '4.5']]), 'דוח.csv'); await press();
  check('רק החדש', await totals(), { 1001: 4, 1002: 4.5, 1003: 0 });
});

scenario('33 מאזן השעות על המסך מסתכם לסך הקובץ', async () => {
  await load([H, A('2026-05-03', dana, 3), A('2026-05-04', dana, 2), B('2026-05-03', dana, 4)]);
  await openFile(xlsx([{ name: 'דוח', rows: [H, A('2026-05-03', dana, 3), A('2026-05-04', dana, 2.75), A('2026-05-05', dana, 1.25), B('2026-05-03', dana, 4),
    ['2026-05-06', '9999', 'לא מוכר', dana, 'x', 6, 0], ['2026-05-06', null, null, dana, 'x', 0.5, 0], A('2026-05-06', 'רון חדש', 2)] }]));
  const line = (await modalText()).split('\n').find((t) => /^בקובץ .* שעות: /.test(t)) || '';
  const [all, ...parts] = (line.match(/\d+(\.\d+)?/g) || []).map(Number);
  check('סך הקובץ', all, 19.5);
  check('החלקים', parts, [1.25, 7, 2.75, 2, 6, 0.5]);
});

scenario('34 אקראי: 1500 זוגות של דוח חלקי ודוח מלא', async () => {
  const bad = await page.evaluate(async () => {
    const imp = await import('./js/importer.js');
    const map = { date: 0, personName: 1, hours: 2, billDate: 3 };
    const names = ['דנה כהן', 'משה לוי', 'רון בר'];
    let seed = 11; const rnd = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor((seed / 2147483648) * n); };
    const opts = (existing) => ({ dealId: 'd', existing, resolve: () => [{ teamId: 't', lineId: 'l', pct: 70 }, { teamId: 't', lineId: 'm', pct: 30 }] });
    const sum = (recs) => Math.round(recs.reduce((s, r) => s + r.hours, 0) * 100) / 100;
    const out = [];
    for (let i = 0; i < 1500; i++) {
      const bill = rnd(3);   // 0 — בלי, 1 — בשני הדוחות, 2 — רק במלא
      const full = Array.from({ length: 1 + rnd(25) }, () => [`2026-05-${String(1 + rnd(6)).padStart(2, '0')}`, names[rnd(3)], (1 + rnd(6)) / 2, bill ? '05/2026' : '']);
      const part = full.filter(() => rnd(2)).map((r) => (bill === 2 ? [r[0], r[1], r[2], ''] : r));
      const first = imp.rowsToProgress(part, map, opts([])).records.map((r, k) => ({ ...r, id: `e${k}` }));
      const shuffled = [...full].sort(() => rnd(3) - 1);
      const res = imp.rowsToProgress(shuffled, map, opts(first));
      const added = res.records.filter((r) => !r.duplicate && !r.changed);
      const want = sum(full.map((r) => ({ hours: r[2] })));
      if (res.charges.changed.rows || sum([...first, ...added]) !== want) out.push(['חלקי→מלא', i, sum([...first, ...added]), want]);
      // עדכון: שעות של כמה שורות השתנו
      const edited = full.map((r) => (rnd(4) ? r : [r[0], r[1], r[2] + 0.25, r[3]]));
      const upd = imp.rowsToProgress(edited, map, opts(first));
      const list = upd.records.filter((r) => !r.duplicate);
      const gone = new Set(list.filter((r) => r.changed).flatMap((r) => r.matchIds));
      const got = sum([...first.filter((r) => !gone.has(r.id)), ...list]);
      const wantUpd = sum(edited.map((r) => ({ hours: r[2] })));
      if (got !== wantUpd) out.push(['עדכון', i, got, wantUpd]);
      const c = upd.charges;
      if (Math.abs(c.total.hours - c.same.hours - c.changed.hours - c.fresh.hours - c.lost.hours) > 0.001) out.push(['מאזן', i]);
    }
    return out.slice(0, 5).concat(out.length ? [out.length] : []);
  });
  check('הכל מסתכם', bad, []);
});

await Promise.all(Array.from({ length: 4 }, async () => {
  for (let job = queue.shift(); job; job = queue.shift()) {
    const store = { lines: [] };
    await ctx.run(store, () => run(...job)).catch((e) => { failures += 1; store.lines.push(`  ✗ ${job[0]}: ${e.message}`); });
    console.log(store.lines.join('\n'));
  }
}));
await b.close();
console.log(`\n${checks} בדיקות · ${failures} כשלים · ${errs.length} שגיאות קונסול`);
errs.slice(0, 10).forEach((e) => console.log('  ', e));
process.exit(failures || errs.length ? 1 : 0);
