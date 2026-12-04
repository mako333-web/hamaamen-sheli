#!/usr/bin/env node
/* בדיקת ההערות השבועית (מוצאי שבת) של "המאמן שלי".
   המשימה המתוזמנת מריצה:
     node tools/weekly-notes.mjs get            מדפיס את הבקשה הממתינה (או pending:false)
     node tools/weekly-notes.mjs put out.json   כותב את ההתאמות של Claude למסמך המשתמש
   משתני סביבה (נשמרים בהגדרות הסביבה, לא בקוד):
     FIREBASE_SA   קובץ מפתח השירות של Firebase (JSON כמו שהוא, או בקידוד base64)
     NOTES_UID     מזהה המשתמש (User UID) שההערות שלו נבדקות. או NOTES_EMAIL במקומו
   בלי תלויות: רק Node 18+ (fetch + crypto). */
import { createSign } from 'node:crypto';
import { readFileSync } from 'node:fs';

const TOKEN_URL = process.env.TOKEN_URL || 'https://oauth2.googleapis.com/token';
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

function sa() {
  let raw = process.env.FIREBASE_SA || '';
  if (!raw) die('חסר משתנה הסביבה FIREBASE_SA');
  raw = raw.trim();
  if (!raw.startsWith('{')) raw = Buffer.from(raw, 'base64').toString('utf8');
  const j = JSON.parse(raw);
  if (!j.client_email || !j.private_key || !j.project_id) die('FIREBASE_SA לא נראה כמו מפתח שירות');
  return j;
}

async function token(k) {
  const b = o => Buffer.from(JSON.stringify(o)).toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  const head = b({ alg: 'RS256', typ: 'JWT' });
  const body = b({ iss: k.client_email, scope: 'https://www.googleapis.com/auth/cloud-platform', aud: TOKEN_URL, iat: now, exp: now + 3600 });
  const sig = createSign('RSA-SHA256').update(head + '.' + body).sign(k.private_key).toString('base64url');
  const r = await fetch(TOKEN_URL, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: head + '.' + body + '.' + sig }) });
  if (!r.ok) die('קבלת הרשאה מ-Google נכשלה (' + r.status + ')');
  return (await r.json()).access_token;
}

async function api(tok, url, opt = {}) {
  const r = await fetch(url, { ...opt, headers: { Authorization: 'Bearer ' + tok, 'Content-Type': 'application/json', ...(opt.headers || {}) } });
  const t = await r.text();
  if (!r.ok) die(url.split('?')[0] + ' החזיר ' + r.status + ': ' + t.slice(0, 300));
  return t ? JSON.parse(t) : {};
}

async function ctx() {
  const k = sa(), tok = await token(k), pid = k.project_id;
  // NOTES_UID (מזהה המשתמש מ-Firebase > Authentication) עדיף: אז מספיק למפתח תפקיד Cloud Datastore User בלבד.
  // NOTES_EMAIL דורש מפתח עם הרשאת ניהול משתמשים.
  let uid = String(process.env.NOTES_UID || '').trim();
  if (!uid) {
    const email = String(process.env.NOTES_EMAIL || '').trim().toLowerCase();
    if (!email) die('חסר משתנה הסביבה NOTES_UID');
    const lu = await api(tok, `${IT_BASE}/projects/${pid}/accounts:lookup`, { method: 'POST', body: JSON.stringify({ email: [email] }) });
    uid = lu.users && lu.users[0] && lu.users[0].localId;
  }
  if (!uid) die('לא מצאתי משתמש Firebase עם המייל הזה');
  const docUrl = `${FS_BASE}/projects/${pid}/databases/(default)/documents/users/${uid}`;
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
  };
}

const cmd = process.argv[2];
if (cmd === 'get') {
  const { data } = await ctx();
  const q = data.P && data.P.npq;
  if (!q || !(q.t || q.wc)) { console.log(JSON.stringify({ pending: false })); process.exit(0); }
  const cal = data.cal || {}, fit = cal.fit || [], run = cal.run || [];
  const week = nextWeek().map(d => ({ date: d.date, day: d.day, strength: fit.includes(d.wd), run: run.includes(d.wd), minutes: (data.dm || {})[d.date] || data.P.min || 45, location: (data.lc || {})[d.date] || data.P.loc || 'home' }));
  console.log(JSON.stringify({ pending: true, notes: q.t, week_constraints: q.wc || '', next_week: week, profile: q.prof || {}, exercises: q.exs || [], week_workout_notes: q.wk || [], requested_at: new Date(q.at || 0).toISOString(), previous: (data.P.nai && data.P.nai.r) || null }, null, 1));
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
