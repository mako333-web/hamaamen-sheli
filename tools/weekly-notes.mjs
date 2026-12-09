#!/usr/bin/env node
/* בדיקת ההערות השבועית (מוצאי שבת) של MY HOME GYM COACH.
   המשימה המתוזמנת מריצה:
     node tools/weekly-notes.mjs get            מדפיס את הבקשה הממתינה (או pending:false)
     node tools/weekly-notes.mjs put out.json   כותב את ההתאמות של Claude למסמך המשתמש
   משתני סביבה (נשמרים בהגדרות הסביבה, לא בקוד):
     ROBOT_EMAIL     המייל של משתמש-הרובוט ב-Firebase
     ROBOT_PASSWORD  הסיסמה שלו
     NOTES_UID       מזהה המשתמש (User UID) שההערות שלו נבדקות
   הרובוט נכנס כמו משתמש רגיל, וכללי האבטחה של Firebase מרשים לו לגשת רק למסמך של NOTES_UID.
   בלי תלויות: רק Node 18+ (fetch). */
import { readFileSync } from 'node:fs';

const FS_BASE = process.env.FS_BASE || 'https://firestore.googleapis.com/v1';
const IT_BASE = process.env.IT_BASE || 'https://identitytoolkit.googleapis.com/v1';
const MUSCLES = ['chest', 'delts', 'back', 'biceps', 'triceps', 'quads', 'hamstrings', 'glutes', 'abs'];
const AREAS = ['k', 's', 'b'];
const LOCS = ['home', 'park', 'gym', 'travel'];
const HD = ['ראשון', 'שני', 'שלישי', 'רביעי', 'חמישי', 'שישי', 'שבת'];

// השבוע הבא (ראשון עד שבת) לפי שעון ישראל, בפורמט התאריך של האפליקציה (2026-12-6, בלי אפסים)
function nextWeek() {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem', year: 'numeric', month: 'numeric', day: 'numeric', weekday: 'short' }).formatToParts(new Date()).map(x => [x.type, x.value]));
  const wd = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(p.weekday);
  const base = new Date(Date.UTC(+p.year, +p.month - 1, +p.day + (wd === 0 ? 0 : 7 - wd)));
  return [...Array(7)].map((_, i) => { const d = new Date(base.getTime() + i * 864e5); return { date: d.getUTCFullYear() + '-' + (d.getUTCMonth() + 1) + '-' + d.getUTCDate(), day: HD[i], wd: i }; });
}

function die(msg) { console.error('שגיאה: ' + msg); process.exit(1); }

const PROJECT = process.env.FIREBASE_PROJECT || 'hamaamen-sheli';
const WEB_KEY = process.env.FIREBASE_WEB_KEY || 'AIzaSyDAUFpSsM9S3VBdncf4rqj1frT7F5UGRQU'; // מפתח ציבורי של האתר (מופיע ב-index.html), לא סוד

// כניסה כמשתמש-הרובוט (אימייל וסיסמה) ← אסימון כניסה זמני (שעה)
async function token() {
  // מסירים רווחים, גרשיים או סוגריים <> שנשארו בטעות סביב הערך בהגדרות
  const bare = v => String(v || '').trim().replace(/^[<"']+|[>"']+$/g, '').trim();
  const email = bare(process.env.ROBOT_EMAIL), password = bare(process.env.ROBOT_PASSWORD);
  if (!email || !password) die('חסרים משתני הסביבה ROBOT_EMAIL / ROBOT_PASSWORD');
  const r = await fetch(`${IT_BASE}/accounts:signInWithPassword?key=${WEB_KEY}`, { method: 'POST', headers: { 'Content-Type': 'application/json', Referer: 'https://mako333-web.github.io/' }, body: JSON.stringify({ email, password, returnSecureToken: true }) });
  if (!r.ok) die('הכניסה של הרובוט נכשלה (' + r.status + '). לבדוק מייל וסיסמה, ושכניסה עם אימייל וסיסמה מופעלת ב-Firebase');
  return (await r.json()).idToken;
}

async function api(tok, url, opt = {}) {
  const r = await fetch(url, { ...opt, headers: { Authorization: 'Bearer ' + tok, 'Content-Type': 'application/json', ...(opt.headers || {}) } });
  const t = await r.text();
  if (!r.ok) die(url.split('?')[0] + ' החזיר ' + r.status + ': ' + t.slice(0, 300));
  return t ? JSON.parse(t) : {};
}

async function ctx() {
  const uid = String(process.env.NOTES_UID || '').trim().replace(/^[<"']+|[>"']+$/g, '');
  if (!uid) die('חסר משתנה הסביבה NOTES_UID');
  const tok = await token();
  const docUrl = `${FS_BASE}/projects/${PROJECT}/databases/(default)/documents/users/${uid}`;
  const doc = await api(tok, docUrl);
  const s = doc.fields && doc.fields.s && doc.fields.s.stringValue;
  if (!s) die('אין נתוני אפליקציה במסמך של המשתמש');
  return { tok, docUrl, data: JSON.parse(s) };
}

const arr = (a, ok) => (Array.isArray(a) ? a : []).filter(x => typeof x === 'string' && (!ok || ok.includes(x)));
const one = (v, ok, d) => (ok.includes(v) ? v : d);

function clean(r, exs) {
  const ex = arr(r.exclude, exs);
  const fm = [...new Set(arr(r.focus_muscles, MUSCLES))];
  return {
    summary: String(r.summary || '').slice(0, 400),
    exclude: [...new Set(ex)],
    prefer: [...new Set(arr(r.prefer, exs).filter(n => !ex.includes(n)))],
    focus_muscles: fm,
    less_muscles: [...new Set(arr(r.less_muscles, MUSCLES).filter(m => !fm.includes(m)))],
    protect: [...new Set(arr(r.protect, AREAS))],
    avoid: [...new Set(arr(r.avoid, ['jump', 'floor']))],
    cardio: one(r.cardio, ['default', 'none', 'finisher'], 'default'),
    rest: one(r.rest, ['normal', 'shorter', 'longer'], 'normal'),
    reps: one(r.reps, ['normal', 'heavier', 'lighter'], 'normal'),
    no_supersets: r.no_supersets === true,
    // מבנה אימון הכוח: חלוקת שרירים (רגליים / חזה+כתפיים+יד אחורית / גב+יד קדמית), פתיחה בקטלבל, דקות בטן בסוף. מה שלא נשלח לא משתנה
    ...(['legs_push_pull', 'none'].includes(r.split) ? { split: r.split } : {}),
    ...(typeof r.kb_first === 'boolean' ? { kb_first: r.kb_first } : {}),
    ...(Number.isFinite(+r.abs_minutes) && r.abs_minutes !== null && r.abs_minutes !== '' ? { abs_minutes: Math.max(0, Math.min(10, Math.round(+r.abs_minutes))) } : {}),
  };
}

const cmd = process.argv[2];
if (cmd === 'get') {
  const { data } = await ctx();
  const q = data.P && data.P.npq;
  if (!q || !(q.t || q.wc)) { console.log(JSON.stringify({ pending: false })); process.exit(0); }
  const cal = data.cal || {}, fit = cal.fit || [], run = cal.run || [];
  const week = nextWeek().map(d => ({ date: d.date, day: d.day, strength: fit.includes(d.wd), run: run.includes(d.wd), minutes: (data.dm || {})[d.date] || data.P.min || 45, location: (data.lc || {})[d.date] || data.P.loc || 'home' }));
  console.log(JSON.stringify({ pending: true, notes: q.t, week_constraints: q.wc || '', next_week: week, profile: q.prof || {}, exercises: q.exs || [], week_workout_notes: q.wk || [], requested_at: new Date(q.at || 0).toISOString(), previous: (data.P.nai && data.P.nai.r) || null, strength_structure: (() => { const x = data.P.spl || {}; return { split: x.on === 0 ? 'none' : 'legs_push_pull', kb_first: x.kb !== 0, abs_minutes: x.ab != null ? x.ab : 6 }; })() }, null, 1));
} else if (cmd === 'put') {
  const file = process.argv[3] || die('צריך קובץ JSON עם התוצאה');
  const r = JSON.parse(readFileSync(file, 'utf8'));
  const { tok, docUrl, data } = await ctx();
  const q = data.P && data.P.npq;
  if (!q || !(q.t || q.wc)) die('אין בקשה ממתינה (אולי כבר טופלה)');
  const out = clean(r, q.exs || []);
  if (q.t) data.P.nai = { t: q.t, r: out, at: Date.now(), src: 'weekly' };
  // אילוצים לשבוע הבא: רק תאריכים של השבוע הבא
  const dates = nextWeek(), byDate = Object.fromEntries(dates.map(d => [d.date, d])), items = [];
  data.dm = data.dm || {}; data.lc = data.lc || {}; data.off = data.off || {};
  for (const w of Array.isArray(r.week) ? r.week : []) {
    const d = w && byDate[w.date]; if (!d) continue;
    const why = String(w.reason || '').slice(0, 120);
    if (w.action === 'skip') { data.off[w.date] = { r: why }; items.push(d.day + ': בלי אימון'); }
    else if (w.action === 'minutes' && Number.isFinite(+w.minutes)) { const m = Math.max(10, Math.min(120, Math.round(+w.minutes / 5) * 5)); data.dm[w.date] = m; delete data.off[w.date]; items.push(d.day + ': ' + m + ' דקות'); }
    else if (w.action === 'location' && LOCS.includes(w.location)) { data.lc[w.date] = w.location; delete data.off[w.date]; items.push(d.day + ': ' + { home: 'בבית', park: 'בפארק', gym: 'בחדר כושר', travel: 'בדרך, בלי ציוד' }[w.location]); }
  }
  if (q.wc) data.P.wkr = { at: Date.now(), wc: q.wc, items, sum: String(r.week_summary || '').slice(0, 300) };
  out.week = items;
  delete data.P.npq;
  data.P.npv = 0; // האפליקציה תחשב מחדש את ההערות ותשתמש בתוצאה של Claude
  const now = Date.now();
  data.u = now;
  await api(tok, docUrl + '?updateMask.fieldPaths=s&updateMask.fieldPaths=upd', { method: 'PATCH', body: JSON.stringify({ fields: { s: { stringValue: JSON.stringify(data) }, upd: { integerValue: String(now) } } }) });
  console.log(JSON.stringify({ ok: true, applied: out }, null, 1));
} else {
  die('שימוש: get | put <file.json>');
}
