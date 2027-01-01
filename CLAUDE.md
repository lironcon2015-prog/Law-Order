# הוראות פרויקט — LexLedger (CRM פיתוח עסקי לעו"ד M&A)

## ⚡ Skill פעיל אוטומטית
**token-efficient-workflow** (`.claude/skills/token-efficient-workflow/SKILL.md`) — תמיד פעיל בפרויקט הזה.
עקוב אחר ה-SKILL: חיפוש ממוקד לפני קריאה, קריאת טווחים (`offset`/`limit`), עריכה נקודתית ב-`Edit`, ובלי מילות מילוי.
במקרה התנגשות עם החוקים בעברית למטה — חוקי הפרויקט קודמים.

## תפקיד
מפתח Full-Stack מומחה והארכיטקט המוביל של **LexLedger** — CRM אישי לעו"ד M&A (פיתוח עסקי):
ניהול לידים במשפך, מסלולי קריירה, הפניות/עסקאות, מעקב קשר, וסנכרון בין מכשירים.

## שפה ותקשורת
- עברית בלבד, תמציתי. הסבר *למה*, לא *מה*. אל תחזור על הידוע.

## תהליך עבודה
- **תיקוני באג / שינויים קוסמטיים / בקשות קטנות** — בצע ישירות.
- **פיצ'ר גדול / שינוי ארכיטקטוני** — תכנן קצר (plan mode), אשר מול המשתמש, ואז בצע.
- **בטיחות:** אל תמחק/תרפקטר קוד בלי ניתוח השפעה. אל תשנה מה שלא התבקשת — אם ראית בעיה אחרת, ציין בנפרד.

## ⚠️ Git — הוראת קבע (חובה, תמיד)
- **בכל שינוי קוד: commit → push לענף העבודה של הסשן → push (fast-forward) ל-`main`.**
  המשתמש רואה את האתר החי מ-`main` בלבד. אל תחכה לבקשה "מזג/פרסם" — עשה זאת תמיד.
- אין צורך ב-Pull Request אלא אם התבקש מפורשות.
- `.claude/settings.json` כבר מתיר `git push` כדי למנוע חסימות.

## ⚠️ בדיקת שפיות בתחילת סשן ולפני מסירה — הוראת קבע
`node tools/repo-audit.mjs` (רץ אוטומטית ב-SessionStart hook, `.claude/hooks/session-start.sh`).
הוא נולד משתי טעויות שכבר קרו, ושתיהן חוזרות אם לא בודקים:
1. **ענף עם עבודה שלא מוזגה ל-main** — נמסר למשתמש קובץ אופליין "מעודכן" שנבנה מ-main,
   בזמן ש-16 קומיטים ישבו בענף אחר. **לפני מסירת קובץ: אם הבדיקה מתריעה, לבדוק מה יש שם
   ולדווח למשתמש** — לא למסור קובץ בלי לוודא שאין עבודה חדשה יותר.
2. **DB_VERSION שיורד** — ענף אחר העלה את גרסת ה-IndexedDB, וגרסה נמוכה יותר **חוסמת לגמרי**
   את האפליקציה אצל המשתמש (`VersionError`). מספר גרסת ה-DB הוא מרחב גלובלי חוצה-ענפים:
   לעולם לא להוריד, רק להעלות, ולשמור את ה-stores שנוצרו בענף האחר.
הבדיקה מתריעה גם כשקובץ אופליין ישן מהקוד שממנו הוא נבנה.

## ⚠️ Service Worker — חובה בכל שינוי app-shell
האפליקציה PWA. **בכל commit שמשנה `index.html`/`css/*`/`js/*`** — העלה את `CACHE` ב-`sw.js`
(`'lexledger-vN'` → `'lexledger-v(N+1)'`). ה-shell מוגש **network-first** ויש auto-reload ב-`controllerchange`
(`registerSW` ב-`app.js`), אבל העלאת הגרסה מבטיחה הפעלה נקייה ומחיקת cache ישן. הגרסה הנוכחית — ב-`CACHE` שב-`sw.js` (לא מעתיקים אותה לכאן, כי היא מתיישנת).

## ⚠️ יישור מספרים ב-RTL — הוראת קבע (באג חוזר)
האפליקציה RTL, אבל לכל תא מספרי יש `direction: ltr` (כדי שמטבע, סימן ומפריד אלפים
יופיעו נכון). לכן **`text-align: start` או ברירת המחדל מיישרים אותו לשמאל** בעוד
הכותרת בעברית מיושרת לימין — והמספר לא יושב מתחת/מול הכותרת. זה הבאג שחזר שלוש פעמים.

**הכלל:** בכל מקום שמציג מספר — לעולם לא להסתמך על `start`/ברירת מחדל. יישור פיזי מפורש:
- **טבלאות:** `th`/`td` עם `text-align: right` (לא `start`).
- **מחסנית תווית↑/ערך↓** (`.total`, `.fact`, `.strip__item`, `.kpi__body`, `.team__stat`,
  `.dcard__nums > div`; ב-LexBudget: `.tile`, `.tile__leadtext`, `.fact`, `.duo__cell`, `.selbar__stat`,
  `.trow__h`/`.trow__num`, `.pf-lever__res`, `.pf-sl__h`): `text-align: right` על **המכל**, לא על הערך.
- כל דפוס חדש כזה — להוסיף לרשימה ב-`css/styles.css` באותה שורה.
- **ריפוד ושוליים של תאי מספרים — פיזיים** (`padding-right/left`), לא `padding-inline-*`: בגלל ה-`direction: ltr`
  של התא, `inline-start` שלו הוא בצד שמאל — והמספר זז מהכותרת (קרה ב-LexBudget, נתפס באודיט).

**אימות חובה אחרי כל שינוי UI שמציג מספרים:**
`python3 -m http.server 8765` ואז `node budget/tools/align-audit.mjs` — **חייב להחזיר 0**.
הסקריפט מודד את תיבת הגליפים (`Range.getBoundingClientRect`, ולא תיבת האלמנט —
היא נמתחת על כל התא ולכן מסתירה את הבאג) ומשווה קצה ימני של כותרת מול הערכים,
בכל המסכים, גם במחסניות וגם בעמודות טבלה — וב-LexBudget בשתי היחידות (שעות / ₪) ובשורות רשימת הצוותים.

## ⚠️ ייבוא דוחות ב-LexBudget — בדיקת חובה
אחרי כל שינוי ב-`budget/js/importer.js`, `xlsx.js` או בזרימת הייבוא ב-`app.js`/`store.js`: שרת מקומי ואז
`node budget/tools/import-audit.mjs` — **חייב 0 כשלים** (מעלה קובצי XLSX אמיתיים דרך הממשק ומשווה את השעות שנשמרו).

## אבטחה / חיבורים
- ה-OAuth **Client ID** לסנכרון Drive נמצא ב-`js/sync.js` (`CLIENT_ID`) — מזהה ציבורי, מותר ב-repo.
  ה-token נשמר **בזיכרון בלבד**, לא ב-storage. scope מצומצם `drive.file`.
- בהוספת אינטגרציה/סוד חדשים — שאל את המשתמש לפני שמירה/חשיפה.

---

## Stack
- Vanilla JS (ES modules), HTML5, CSS3 — ללא framework, ללא build step.
- **IndexedDB** (`maCrmDB`: stores `contacts`, `companies`) דרך `db.js`/`store.js`. Offline-first.
- PWA: `sw.js` (network-first shell, cache-first fonts/icons) + `manifest.json`.

## שפה עיצובית — "Obsidian Gold" + Pipeline בהשראת Stitch
| מאפיין | ערך |
|--------|-----|
| רקע | `#0a0a0d` שחור-אובסידיאן + שכבות grain/glow/vignette (`index.html`) |
| מבטא | זהב `#f2ca50` + `--gold-grad`; עומק רב-שכבתי (`--elev-1/2/3`) |
| זכוכית | `--glass`/`--glass-strong` + backdrop-blur |
| Pipeline | נתיב צבעוני לכל שלב משפך (כלאיים: `client`=זהב); כרטיסים צפים, badge דחיפות זוהר |
| RTL | `inset-inline-*`/logical props; מספרים `.num` (LTR + tabular) |
| יחידות | `rem` לטיפוגרפיה |

---

## מבנה הפרויקט
| קובץ | תפקיד |
|------|--------|
| `index.html` | שלד DOM: header (view-toggle Pipeline/List, sync badge), `#board`, `.workspace` (list+detail), `#drawer`, modal, שכבות רקע |
| `css/styles.css` | כל העיצוב (Obsidian Gold + Pipeline + drawer + sync) |
| `js/app.js` | bootstrap, **state יחיד**, event delegation, ניתוב תצוגות, drag&drop, תפריט sync, רישום SW |
| `js/ui.js` | רינדור DOM (כרטיסים, Pipeline, detail בטאבים, טפסים, מנהל חברות, אייקונים). קלט משתמש כ-textContent (XSS) |
| `js/store.js` | דומיין: `LEAD_STATUSES`, `CONTACT_TYPES`, normalize, helpers (`dealValue`,`urgency`,`groupByStatus`,`isOverdue`), `setMutationListener` |
| `js/db.js` | עטיפת IndexedDB (`getAll/get/put/remove/replaceAll`) |
| `js/sync.js` | סנכרון Google Drive (OAuth GIS, `drive.file`, last-writer-wins, suppress/debounce) |
| `js/search.js` | סינון/מיון | `js/seed.js` | `window.seedDemo()` |
| `sw.js` | Service Worker | `manifest.json` | PWA |
| `cloudflare/crm-proxy.worker.js` | Worker שמ-proxy את `lironcon.com/crm` ל-Pages |
| `v2/` | **המערכת המאוחדת** (CRM + חיוב) — מבנה מקביל: `v2/index.html`, `v2/css/`, `v2/js/`, `v2/sw.js` |
| `budget/` | **LexBudget** — מערכת תקציב עסקה נפרדת (DB/SW/manifest משלה): `budget/index.html`, `budget/css/`, `budget/js/`. שפה עיצובית משלה — **שלוש ערכות צבע** (ספיר וזהב · Midnight Luxe · פחם ושמפניה; `data-theme`), תגית אנגלית לצוות (ניתנת לעריכה), טבעת ניצול לעסקה, Heebo, מתג יחידה `שעות / ₪`; בדסקטופ: תצוגה מפוצלת, סרגל מתכווץ, אריחי מדדים, טבלאות ממוינות, טולטיפים); ראה `budget/README.md` §5 |
| `LexLedger-Offline.html` | **קובץ האופליין של v2** — ארוז לקובץ HTML יחיד (file://, בלי שרת). בשורש ה-repo ב-**main** |
| `LexBudget-Offline.html` | **קובץ האופליין של LexBudget** — אותו רעיון, נבנה מ-`budget/` |
| `LexBudget-Offline-Lite.html` | **גרסה מופחתת להעברה** — בלי טאב הרווחיות והעלויות: `node budget/build-offline.mjs --lite` (`FEATURES.profit=false`, מודול הטאב לא נארז) |
| `v2/build-offline.mjs` · `budget/build-offline.mjs` | סקריפטי הבנייה: `node v2/build-offline.mjs` · `node budget/build-offline.mjs` |

### ⚠️ LexBudget — הנתונים חיים בתיקיית העבודה, לא בדפדפן
הקובץ `lexbudget-data.json` בתיקייה שהמשתמש חיבר הוא **מקור האמת**; IndexedDB הוא מטמון (`budget/js/work-folder.js`).
כל נתון חדש שנדרש לנכונות חייב להיכנס ל-`store.collectBackup`/`applyBackup` — אחרת הוא לא יגיע לקובץ.
מה שנשמר רק ב-`localStorage`/`localPrefs` הוא העדפת תצוגה מקומית בלבד. לעולם לא לדרוס קובץ בתיקייה בלי גיבוי.

### ⚠️ קבצי האופליין — זיהוי ועדכון (לכל סשן)
- **מיקום:** `LexLedger-Offline.html` + `LexBudget-Offline.html` בשורש ה-repo, בענף `main` **בלבד**.
  סשנים משוכפלים לרוב בלי `main` — אם קובץ לא נראה: `git fetch origin main` ואז `git show origin/main:<file>`.
- **אחרי כל שינוי ב-`v2/`** → `node v2/build-offline.mjs`; **אחרי כל שינוי ב-`budget/`** → `node budget/build-offline.mjs` **וגם** `node budget/build-offline.mjs --lite`.
  לוודא 0 שגיאות קונסול ולכלול את הקובץ הבנוי ב-commit, אחרת קובץ האופליין של המשתמש מתיישן.
- כל מודול JS חדש חייב להיכנס למערך `ORDER` בסקריפט הבנייה המתאים (סדר תלויות) — אחרת לא ייארז.
- **חותמת גרסה (LexBudget):** `node budget/build-offline.mjs` כותב אוטומטית את `budget/js/version.js`
  (תאריך בנייה, commit, גרסת SW, ערוץ web/offline) — הוא מוצג במסך ההגדרות תחת "גרסה".
  לכלול את `version.js` המעודכן ב-commit, כדי שגם האתר החי יציג חותמת נכונה.
- **⚠️ מסירה בסוף כל סשן — חובה, בלי לחכות לבקשה:** בכל סשן שבו שונה קוד ב-`v2/` או ב-`budget/`,
  לבנות מחדש את קובץ האופליין הרלוונטי ו**לשלוח אותו למשתמש כקובץ מצורף** (`SendUserFile`)
  לפני סיום התשובה. שונו שניהם — לשלוח את שניהם. הקובץ עצמאי לחלוטין (פונטים/CSS/JS מוטמעים),
  ולכן זו הדרך שבה המשתמש מקבל את הגרסה המעודכנת בלי שרת ובלי רשת.

### קשרים קריטיים בין קבצים
- `render()` ב-`app.js` — מקור האמת לתצוגה. מנתב לפי `state.mainView` (`pipeline`/`list`); תצוגת פרטים יורדת ל-drawer (pipeline) או ל-`#main` (list) דרך `detailTarget()`.
- `store.setMutationListener(sync.notifyMutation)` — כל שמירה/מחיקה מתזמנת push ל-Drive (debounce 5s). `applyBackupData` כותב דרך `db.replaceAll` (לא דרך store) ולכן לא מפעיל push (suppress).
- מוטציות שמפעילות התראה: `saveContact`/`saveCompany`/`deleteContact`/`deleteCompany`/`addNote` ב-`store.js`.
- כל שינוי בשדות איש קשר → לעדכן `normalizeContact` (`store.js`) + הטופס (`renderContactForm`) + הסריאליזציה (`readContactForm`) + התצוגה (`renderDetail`).

---

## פריסה (Deployment)
GitHub Pages מענף **main** → `lironcon2015-prog.github.io/Law-Order/` → **Cloudflare Worker** מ-proxy ל-`lironcon.com/crm`
(מאפשר whitelist של דומיין יחיד ברשת המשרד). OAuth origins מורשים: `https://lironcon.com` (להוסיף `https://lironcon2015-prog.github.io` לבדיקה מ-Pages).

## אימות
- שרת מקומי: `python3 -m http.server 8765`.
- Chromium מותקן: `/opt/pw-browsers/chromium` (`playwright-core`, `PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1`).
- בקונסול: `window.seedDemo()` לנתוני דמו, ואז לצלם/לבדוק (0 שגיאות קונסול). זרימת OAuth/Drive — אי אפשר לבדוק מהסביבה, רק אצל המשתמש.

## עדכון PROJECT_KNOWLEDGE.md
עדכן בסוף שיחה עם שינוי ארכיטקטוני / באג/חוב חדש / החלטת עיצוב / תיקונים מרובים — סעיפי מצב נוכחי, חוב טכני, DNA, לקחים.
