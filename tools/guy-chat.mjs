#!/usr/bin/env node
/* "שאל את גיא" דרך המנוי ל-Claude (בלי מפתח API בתשלום).
   האפליקציה שומרת את ההודעות במסמך המשתמש (P.gch), ומשימה מתוזמנת מריצה:
     node tools/guy-chat.mjs get            מדפיס את השאלות שממתינות (או pending:false)
     node tools/guy-chat.mjs check out.json בודק את התשובה מול המסגרת בלי לכתוב (מה נזרק ולמה)
     node tools/guy-chat.mjs put out.json   מוסיף את התשובה של גיא ואת השינויים המוצעים: לאימון של היום ולתכנית כולה (plan)
   אותם משתני סביבה ואותו משתמש-רובוט כמו tools/weekly-notes.mjs: ROBOT_EMAIL, ROBOT_PASSWORD, NOTES_UID.
   השינויים לא נכנסים לאימון מכאן: האפליקציה מציגה אותם, והם נכנסים רק אחרי לחיצה על "לעדכן".
   המסגרת לשינויים בתכנית (לפי המחקר) ובדיקת השדות: tools/guy-rules.mjs */
import { readFileSync } from 'node:fs';
import { PLAN_RULES, PLAN_FORMAT, cleanPlan } from './guy-rules.mjs';

const FS_BASE = process.env.FS_BASE || 'https://firestore.googleapis.com/v1';
const IT_BASE = process.env.IT_BASE || 'https://identitytoolkit.googleapis.com/v1';
const PROJECT = process.env.FIREBASE_PROJECT || 'hamaamen-sheli';
const WEB_KEY = process.env.FIREBASE_WEB_KEY || 'AIzaSyDAUFpSsM9S3VBdncf4rqj1frT7F5UGRQU'; // מפתח ציבורי של האתר, לא סוד
const LOCS = ['home', 'park', 'gym', 'travel'];
const HD = ['ראשון', 'שני', 'שלישי', 'רביעי', 'חמישי', 'שישי', 'שבת'];

function die(msg) { console.error('שגיאה: ' + msg); process.exit(1); }
const bare = v => String(v || '').trim().replace(/^[<"']+|[>"']+$/g, '').trim();

// היום לפי שעון ישראל, בפורמט התאריך של האפליקציה (2026-12-6, בלי אפסים)
function todayIL() {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem', year: 'numeric', month: 'numeric', day: 'numeric' }).formatToParts(new Date()).map(x => [x.type, x.value]));
  return `${+p.year}-${+p.month}-${+p.day}`;
}

// היום ועוד 13 ימים לפי שעון ישראל (התאריכים שמותר לשנות בהם ימים ספציפיים)
function datesIL(n = 14) {
  const [y, m, d] = todayIL().split('-').map(Number);
  return [...Array(n)].map((_, i) => { const t = new Date(Date.UTC(y, m - 1, d + i)); return t.getUTCFullYear() + '-' + (t.getUTCMonth() + 1) + '-' + t.getUTCDate(); });
}

// בודק את out.json: שינויים באימון של היום + שינויים בתכנית. מחזיר את מה שייכנס להצעה ומה נזרק
function build(r, cx) {
  const today = todayIL(), t = cx.today || {}, live = t.date === today && t.training, dropped = [];
  const cur = new Set(live ? t.exercises || [] : []), ok = new Set(cx.exs || []), used = new Set(), a = {};
  const rawSw = Array.isArray(r.swaps) ? r.swaps : [];
  const sw = rawSw.filter(x => x && cur.has(x.from) && ok.has(x.to) && !cur.has(x.to) && !used.has(x.to) && used.add(x.to)).slice(0, 6).map(x => ({ from: x.from, to: x.to }));
  if (sw.length < rawSw.length) dropped.push('swaps: ' + (rawSw.length - sw.length) + ' swap(s) dropped (from must be in today_workout, to in exercises and not already in today\'s workout)');
  if (sw.length) a.sw = sw;
  const mm = Math.round(+r.minutes || 0);
  if (live && mm >= 10 && mm <= 120 && mm !== +t.minutes) a.mm = Math.round(mm / 5) * 5;
  else if (mm && !live) dropped.push('minutes: there is no live workout today');
  if (r.skip_today === true) { if (live) a.off = 1; else dropped.push('skip_today: there is no live workout today'); }
  if (LOCS.includes(r.location) && r.location !== t.location) { if (live) a.lc = r.location; else dropped.push('location: there is no live workout today (use plan.days or plan.default_location)'); }
  if (r.plan) {
    const c = cleanPlan(r.plan, cx.plan, cx.exs || [], datesIL(), (cx.plan && cx.plan.goals_available) || []);
    dropped.push(...c.dropped);
    if (c.plan) a.pl = c.plan;
  }
  // מה שהמתאמן ביקש כשזה סותר את ההמלצה של גיא: האפליקציה מציגה את שתי האפשרויות, והמתאמן בוחר
  if (r.plan_as_requested) {
    const c = cleanPlan(r.plan_as_requested, cx.plan, cx.exs || [], datesIL(), (cx.plan && cx.plan.goals_available) || [], true);
    dropped.push(...c.dropped.map(x => 'plan_as_requested.' + x));
    if (c.plan && JSON.stringify(c.plan) !== JSON.stringify(a.pl || null)) a.pl2 = c.plan;
  }
  return { a, dropped, k: t.date || today };
}

async function token() {
  const email = bare(process.env.ROBOT_EMAIL), password = bare(process.env.ROBOT_PASSWORD);
  if (!email || !password) die('חסרים משתני הסביבה ROBOT_EMAIL / ROBOT_PASSWORD');
  const r = await fetch(`${IT_BASE}/accounts:signInWithPassword?key=${WEB_KEY}`, { method: 'POST', headers: { 'Content-Type': 'application/json', Referer: 'https://mako333-web.github.io/' }, body: JSON.stringify({ email, password, returnSecureToken: true }) });
  if (!r.ok) die('הכניסה של הרובוט נכשלה (' + r.status + ')');
  return (await r.json()).idToken;
}
async function api(tok, url, opt = {}) {
  const r = await fetch(url, { ...opt, headers: { Authorization: 'Bearer ' + tok, 'Content-Type': 'application/json', ...(opt.headers || {}) } });
  const t = await r.text();
  if (!r.ok) die(url.split('?')[0] + ' החזיר ' + r.status + ': ' + t.slice(0, 300));
  return t ? JSON.parse(t) : {};
}
async function ctx() {
  const uid = bare(process.env.NOTES_UID);
  if (!uid) die('חסר משתנה הסביבה NOTES_UID');
  const tok = await token();
  const docUrl = `${FS_BASE}/projects/${PROJECT}/databases/(default)/documents/users/${uid}`;
  const doc = await api(tok, docUrl);
  const s = doc.fields && doc.fields.s && doc.fields.s.stringValue;
  if (!s) die('אין נתוני אפליקציה במסמך של המשתמש');
  return { tok, docUrl, data: JSON.parse(s) };
}

const cmd = process.argv[2];
if (cmd === 'get') {
  const { data } = await ctx();
  const P = data.P || {}, m = Array.isArray(P.gch) ? P.gch : [], cx = P.gcx || {};
  const waiting = m.filter(x => x && x.r === 'u' && x.q);
  if (!waiting.length) { console.log(JSON.stringify({ pending: false })); process.exit(0); }
  const today = todayIL(), t = cx.today || {}, fresh = t.date === today;
  console.log(JSON.stringify({
    pending: true,
    now_date: today,
    new_messages: waiting.map(x => ({ text: String(x.t || ''), sent_at: new Date(x.at || 0).toISOString() })),
    conversation_before: m.filter(x => x && !x.q && !x.e).slice(-10).map(x => ({ from: x.r === 'g' ? 'guy' : 'athlete', text: String(x.t || '') })),
    today_workout: fresh && t.training ? { date: t.date, minutes: t.minutes, location: t.location, exercises: t.exercises || [] } : null,
    today_note: fresh ? '' : 'The workout snapshot is from another day, so no changes to today\'s workout can be proposed (plan changes and plan.days still can).',
    exercises: cx.exs || [],
    profile: cx.prof || {},
    current_plan: cx.plan || null,
    plan_note: cx.plan ? 'current_plan.week = the next 7 days as planned when the athlete wrote. Weekdays: 0 = Sunday (' + HD.join(', ') + ').' : 'The app has not sent the plan yet (old app version), so only today\'s changes are possible.',
    allowed_dates: datesIL(),
    plan_rules: PLAN_RULES,
    plan_format: PLAN_FORMAT,
  }, null, 1));
} else if (cmd === 'check') {
  const file = process.argv[3] || die('צריך קובץ JSON עם התשובה');
  const r = JSON.parse(readFileSync(file, 'utf8'));
  const { data } = await ctx();
  const { a, dropped } = build(r, (data.P || {}).gcx || {});
  console.log(JSON.stringify({ will_propose: a, dropped, ok: dropped.length === 0 }, null, 1));
} else if (cmd === 'put') {
  const file = process.argv[3] || die('צריך קובץ JSON עם התשובה');
  const r = JSON.parse(readFileSync(file, 'utf8'));
  const { tok, docUrl, data } = await ctx();
  const P = data.P = data.P || {}, m = Array.isArray(P.gch) ? P.gch : (P.gch = []), cx = P.gcx || {};
  if (!m.some(x => x && x.r === 'u' && x.q)) die('אין שאלות ממתינות (אולי כבר נענו)');
  const reply = String(r.reply || '').trim().slice(0, 1200);
  if (!reply) die('reply ריק');
  const { a, dropped, k } = build(r, cx);
  const has = Object.keys(a).length > 0;
  m.forEach(x => { if (x && x.q) delete x.q });
  m.push({ r: 'g', t: reply, a: has ? a : null, k, st: has ? 'p' : '', at: Date.now() });
  if (m.length > 40) m.splice(0, m.length - 40);
  const now = Date.now();
  data.u = now;
  await api(tok, docUrl + '?updateMask.fieldPaths=s&updateMask.fieldPaths=upd', { method: 'PATCH', body: JSON.stringify({ fields: { s: { stringValue: JSON.stringify(data) }, upd: { integerValue: String(now) } } }) });
  console.log(JSON.stringify({ ok: true, reply, changes: a, dropped }, null, 1));
} else {
  die('שימוש: get | check <file.json> | put <file.json>');
}
