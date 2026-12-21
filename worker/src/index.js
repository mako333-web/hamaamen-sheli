/* שרת קטן (Cloudflare Worker) שמחבר את תיבת ההערות של MY HOME GYM COACH ל-Claude.
   - מפתח ה-API של Claude נשמר כאן כסוד (ANTHROPIC_API_KEY) ולא מגיע אף פעם לאתר הציבורי.
   - רק משתמשים שהמייל שלהם מופיע בסוד ALLOWED_EMAILS (מופרד בפסיקים) מקבלים תשובה.
     הזהות נבדקת לפי אסימון ההתחברות של Firebase (ID token) שהאפליקציה שולחת.
   - Claude מחזיר JSON מובנה, והאפליקציה מיישמת אותו עם הלוגיקה הקיימת שלה.
   סודות והגדרות (Settings > Variables and Secrets ב-Cloudflare):
     ANTHROPIC_API_KEY  (סוד)  מפתח מ-console.anthropic.com
     ALLOWED_EMAILS     (סוד)  למשל: me@gmail.com
     MODEL              (רשות) ברירת מחדל claude-opus-5-5. זול בהרבה: claude-haiku-5-5
     CHAT_MODEL         (רשות) המודל של "שאל את גיא". ברירת מחדל claude-sonnet-5-5
     FIREBASE_PROJECT   (רשות) ברירת מחדל hamaamen-sheli
     ALLOWED_ORIGIN     (רשות) ברירת מחדל https://mako333-web.github.io */
import Anthropic from '@anthropic-ai/sdk';
import { PLAN_RULES, MUSCLES as GM, LOCS as GL } from '../../tools/guy-rules.mjs';

const JWKS_URL = 'https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com';
let jwksCache = { at: 0, keys: [] };

const AREAS = ['k', 's', 'b']; // ברכיים, כתפיים, גב
const MUSCLES = ['chest', 'delts', 'back', 'biceps', 'triceps', 'quads', 'hamstrings', 'glutes', 'abs'];

function cors(env, req) {
  const allowed = (env.ALLOWED_ORIGIN || 'https://mako333-web.github.io').split(',').map(s => s.trim());
  const o = req.headers.get('Origin') || '';
  return {
    'Access-Control-Allow-Origin': allowed.includes(o) ? o : allowed[0],
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Authorization, Content-Type',
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin',
  };
}
const json = (h, status, body) => new Response(JSON.stringify(body), { status, headers: { ...h, 'Content-Type': 'application/json; charset=utf-8' } });

const b64u = s => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4)), c => c.charCodeAt(0));
const dec = s => JSON.parse(new TextDecoder().decode(b64u(s)));

async function getKeys(force) {
  if (!force && Date.now() - jwksCache.at < 3600e3 && jwksCache.keys.length) return jwksCache.keys;
  const r = await fetch(JWKS_URL);
  if (!r.ok) throw new Error('jwks');
  jwksCache = { at: Date.now(), keys: (await r.json()).keys || [] };
  return jwksCache.keys;
}

// בדיקת אסימון Firebase: חתימה (RS256), מנפיק, קהל, תוקף, מייל מאומת
async function verifyFirebase(token, project) {
  const p = String(token || '').split('.');
  if (p.length !== 3) return null;
  let head, body;
  try { head = dec(p[0]); body = dec(p[1]); } catch { return null; }
  if (head.alg !== 'RS256' || !head.kid) return null;
  let jwk = (await getKeys()).find(k => k.kid === head.kid);
  if (!jwk) jwk = (await getKeys(true)).find(k => k.kid === head.kid);
  if (!jwk) return null;
  const key = await crypto.subtle.importKey('jwk', jwk, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
  const ok = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, b64u(p[2]), new TextEncoder().encode(p[0] + '.' + p[1]));
  const now = Date.now() / 1000;
  if (!ok || body.aud !== project || body.iss !== 'https://securetoken.google.com/' + project) return null;
  if (!(body.exp > now) || !(body.iat <= now + 300) || !body.sub) return null;
  if (!body.email || body.email_verified !== true) return null;
  return { uid: body.sub, email: String(body.email).toLowerCase() };
}

const strArr = (extra = {}) => ({ type: 'array', items: { type: 'string', ...extra } });

const PROFILE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['summary', 'exclude', 'prefer', 'focus_muscles', 'less_muscles', 'protect', 'avoid', 'cardio', 'rest', 'reps', 'no_supersets'],
  properties: {
    summary: { type: 'string', description: 'משפט או שניים בעברית: מה הבנת ומה ישתנה באימונים' },
    exclude: strArr({ description: 'שמות מדויקים מרשימת התרגילים להוצאה מהתכנית' }),
    prefer: strArr({ description: 'שמות מדויקים מרשימת התרגילים שהמתאמן אוהב או רוצה' }),
    focus_muscles: { type: 'array', items: { type: 'string', enum: MUSCLES } },
    less_muscles: { type: 'array', items: { type: 'string', enum: MUSCLES } },
    protect: { type: 'array', items: { type: 'string', enum: AREAS }, description: 'k=ברכיים s=כתפיים b=גב, כשיש כאב או פציעה' },
    avoid: { type: 'array', items: { type: 'string', enum: ['jump', 'floor'] }, description: 'jump=בלי קפיצות, floor=בלי תרגילים על הרצפה' },
    cardio: { type: 'string', enum: ['default', 'none', 'finisher'] },
    rest: { type: 'string', enum: ['normal', 'shorter', 'longer'] },
    reps: { type: 'string', enum: ['normal', 'heavier', 'lighter'], description: 'heavier=משקל כבד ופחות חזרות, lighter=יותר חזרות' },
    no_supersets: { type: 'boolean' },
  },
};

const WORKOUT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['summary', 'items', 'protect'],
  properties: {
    summary: { type: 'string', description: 'משפט או שניים בעברית למתאמן' },
    items: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['exercise', 'action'],
        properties: {
          exercise: { type: 'string', description: 'שם מדויק מרשימת התרגילים של האימון' },
          action: { type: 'string', enum: ['felt_easy', 'felt_hard', 'remove'] },
        },
      },
    },
    protect: { type: 'array', items: { type: 'string', enum: AREAS } },
  },
};

const CHAT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['reply', 'swaps', 'minutes', 'skip_today', 'location'],
  properties: {
    reply: { type: 'string', description: 'התשובה של גיא למתאמן, בעברית, 1-4 משפטים קצרים' },
    swaps: {
      type: 'array',
      description: 'החלפות תרגילים באימון של היום. from = שם מרשימת האימון של היום, to = שם מרשימת התרגילים האפשריים',
      items: { type: 'object', additionalProperties: false, required: ['from', 'to'], properties: { from: { type: 'string' }, to: { type: 'string' } } },
    },
    minutes: { type: 'integer', description: 'משך חדש לאימון של היום בדקות (10-120), או 0 אם לא משנים' },
    skip_today: { type: 'boolean', description: 'true רק אם צריך לבטל את האימון של היום' },
    location: { type: 'string', enum: ['same', 'home', 'park', 'gym', 'travel'], description: 'איפה מתאמנים היום, same = בלי שינוי' },
    plan: {
      description: 'שינויים בתכנית כולה (רק השדות שמשתנים), או null. האפליקציה בודקת שוב כל שדה',
      anyOf: [{ type: 'null' }, {
        type: 'object', additionalProperties: false,
        properties: {
          goals: { type: 'array', items: { type: 'string' } },
          level: { type: 'string', enum: ['b', 'm', 'a'] },
          sub_level: { type: 'integer' },
          strength_days: { type: 'array', items: { type: 'integer' } },
          run_days: { type: 'array', items: { type: 'integer' } },
          default_minutes: { type: 'integer' },
          default_location: { type: 'string', enum: GL },
          run_pace_sec_per_km: { type: 'integer' },
          prefs: {
            type: 'object', additionalProperties: false,
            properties: {
              exclude: { type: 'array', items: { type: 'string' } },
              prefer: { type: 'array', items: { type: 'string' } },
              focus_muscles: { type: 'array', items: { type: 'string', enum: GM } },
              less_muscles: { type: 'array', items: { type: 'string', enum: GM } },
              protect: { type: 'array', items: { type: 'string', enum: ['k', 's', 'b'] } },
              avoid: { type: 'array', items: { type: 'string', enum: ['jump', 'floor'] } },
              cardio: { type: 'string', enum: ['default', 'none', 'finisher'] },
              rest: { type: 'string', enum: ['normal', 'shorter', 'longer'] },
              reps: { type: 'string', enum: ['normal', 'heavier', 'lighter'] },
              no_supersets: { type: 'boolean' },
              split: { type: 'string', enum: ['legs_push_pull', 'none'] },
              kb_first: { type: 'boolean' },
              abs_minutes: { type: 'integer' },
            },
          },
          days: {
            type: 'array',
            items: { type: 'object', additionalProperties: false, required: ['date', 'action'], properties: { date: { type: 'string' }, action: { type: 'string', enum: ['skip', 'unskip', 'minutes', 'location'] }, minutes: { type: 'integer' }, location: { type: 'string', enum: GL } } },
          },
        },
      }],
    },
    plan_as_requested: {
      description: 'מה שהמתאמן ביקש כשזה סותר את ההמלצה (אותו מבנה כמו plan), או null',
      anyOf: [{ type: 'null' }, {
        type: 'object', additionalProperties: false,
        properties: {
          goals: { type: 'array', items: { type: 'string' } },
          level: { type: 'string', enum: ['b', 'm', 'a'] },
          sub_level: { type: 'integer' },
          strength_days: { type: 'array', items: { type: 'integer' } },
          run_days: { type: 'array', items: { type: 'integer' } },
          default_minutes: { type: 'integer' },
          default_location: { type: 'string', enum: GL },
          run_pace_sec_per_km: { type: 'integer' },
          prefs: {
            type: 'object', additionalProperties: false,
            properties: {
              exclude: { type: 'array', items: { type: 'string' } },
              prefer: { type: 'array', items: { type: 'string' } },
              focus_muscles: { type: 'array', items: { type: 'string', enum: GM } },
              less_muscles: { type: 'array', items: { type: 'string', enum: GM } },
              protect: { type: 'array', items: { type: 'string', enum: ['k', 's', 'b'] } },
              avoid: { type: 'array', items: { type: 'string', enum: ['jump', 'floor'] } },
              cardio: { type: 'string', enum: ['default', 'none', 'finisher'] },
              rest: { type: 'string', enum: ['normal', 'shorter', 'longer'] },
              reps: { type: 'string', enum: ['normal', 'heavier', 'lighter'] },
              no_supersets: { type: 'boolean' },
              split: { type: 'string', enum: ['legs_push_pull', 'none'] },
              kb_first: { type: 'boolean' },
              abs_minutes: { type: 'integer' },
            },
          },
          days: {
            type: 'array',
            items: { type: 'object', additionalProperties: false, required: ['date', 'action'], properties: { date: { type: 'string' }, action: { type: 'string', enum: ['skip', 'unskip', 'minutes', 'location'] }, minutes: { type: 'integer' }, location: { type: 'string', enum: GL } } },
          },
        },
      }],
    },
  },
};

const CHAT_SYSTEM = `אתה גיא, המאמן הווירטואלי של האפליקציה MY HOME GYM COACH לאימון ביתי. המתאמן מדבר איתך בצ'אט.
סגנון: עברית יומיומית, חם וישיר, משפטים קצרים, בלי סימני קריאה מיותרים ובלי אימוג'י. פונה בגוף שני.
מה אתה יכול לעשות באימון של היום (רק אם זה עוזר למה שהמתאמן ביקש):
- swaps: להחליף תרגילים. from חייב להיות שם מדויק מהאימון של היום, to חייב להיות שם מדויק מרשימת התרגילים האפשריים, ושונה מכל התרגילים שכבר באימון.
- minutes: לקצר או להאריך את האימון של היום (האפליקציה שומרת את התרגילים הראשיים ומעבירה סטים חסרים לאימונים אחרים בשבוע).
- skip_today: לבטל את האימון של היום (למשל מחלה, עייפות קיצונית).
- location: לשנות איפה מתאמנים היום.
כל שינוי מוצג למתאמן כהצעה, והוא מאשר אותו בלחיצה. בתשובה תתאר מה אתה מציע, אל תכתוב שכבר שינית.
אם אין צורך בשינוי, השאר swaps ריק, minutes 0, skip_today false, location same.
בטיחות: אתה לא רופא ולא פיזיותרפיסט. בכאב או פציעה: מציעים תרגילים שלא מעמיסים על האזור, ואומרים במשפט אחד שאם הכאב חד, יש נפיחות, או שהוא לא עובר תוך כמה ימים, צריך לעצור ולפנות לרופא. בכאב בחזה, סחרחורת או קוצר נשימה: לבטל את האימון ולהמליץ לפנות לטיפול רפואי מיד. לא נותנים אבחנות, תרופות או תפריטי תזונה רפואיים.
שאלות שלא קשורות לאימון: עונים בקצרה שאתה כאן בשביל האימונים.
שינויים בתכנית כולה (השדה plan, או null כשאין): תמיד לפי המסגרת הזו:
${PLAN_RULES}`;

const SYSTEM = `אתה מאמן כושר אישי באפליקציה MY HOME GYM COACH לאימון ביתי.
המתאמן כותב הערה חופשית בעברית. תפקידך להבין אותה ולתרגם אותה להתאמות מובנות שהאפליקציה מיישמת.
כללים:
- השתמש רק בשמות תרגילים שמופיעים ברשימה שקיבלת, בדיוק כפי שהם כתובים.
- כאב או פציעה באזור: הוסף את האזור ל-protect. כאב בתרגיל מסוים: הוצא את התרגיל.
- אל תמציא שינויים שלא נכתבו או לא משתמעים בבירור מההערה.
- summary קצר, בעברית פשוטה, בגוף שני.`;

const clip = (s, n) => String(s || '').slice(0, n);
const names = a => (Array.isArray(a) ? a : []).map(x => clip(x, 80)).filter(Boolean).slice(0, 500);

export default {
  async fetch(req, env) {
    const h = cors(env, req);
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: h });
    if (req.method !== 'POST') return json(h, 405, { error: 'method' });
    if (!env.ANTHROPIC_API_KEY) return json(h, 500, { error: 'no_key' });

    const tok = (req.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '');
    let user = null;
    try { user = await verifyFirebase(tok, env.FIREBASE_PROJECT || 'hamaamen-sheli'); } catch { return json(h, 502, { error: 'auth_check' }); }
    if (!user) return json(h, 401, { error: 'auth' });
    const allow = String(env.ALLOWED_EMAILS || '').toLowerCase().split(',').map(s => s.trim()).filter(Boolean);
    if (!allow.includes(user.email)) return json(h, 403, { error: 'not_allowed' });

    let b;
    try { b = await req.json(); } catch { return json(h, 400, { error: 'body' }); }
    const kind = b.kind === 'chat' ? 'chat' : b.kind === 'workout' ? 'workout' : 'profile';
    const text = clip(b.text, kind === 'chat' ? 800 : 600).trim();
    if (!text) return json(h, 400, { error: 'empty' });
    const list = names(b.exercises);
    const prof = clip(JSON.stringify(b.profile || {}), 1500);

    const today = b.today && typeof b.today === 'object' ? b.today : {};
    const todayList = names(today.exercises).slice(0, 40);
    const planCtx = b.plan && typeof b.plan === 'object' ? clip(JSON.stringify(b.plan), 6000) : '';
    const hist = (Array.isArray(b.history) ? b.history : []).slice(-8).map(m => (m && m.r === 'g' ? 'גיא: ' : 'מתאמן: ') + clip(m && m.t, 400)).join('\n');
    const userMsg = kind === 'chat'
      ? `פרופיל המתאמן: ${prof}\n\nהיום: ${clip(today.date, 20)}. ${today.training ? `אימון כוח של ${+today.minutes || 0} דקות, מקום: ${clip(today.location, 10)}.\nהתרגילים באימון של היום:\n${todayList.join('\n')}` : 'אין אימון כוח מתוכנן היום.'}\n\nרשימת התרגילים האפשריים (לפי הציוד שלו):\n${list.join('\n')}\n\n${planCtx ? `התכנית הנוכחית (current_plan, ימי השבוע 0 = ראשון):\n${planCtx}\n\n` : ''}${hist ? `השיחה עד עכשיו:\n${hist}\n\n` : ''}ההודעה החדשה של המתאמן:\n"""${text}"""`
      : kind === 'profile'
      ? `פרופיל המתאמן: ${prof}\n\nרשימת התרגילים האפשריים (לפי הציוד שלו):\n${list.join('\n')}\n\nההערות הכלליות שכתב (משפיעות על כל האימונים מעכשיו):\n"""${text}"""`
      : `פרופיל המתאמן: ${prof}\n\nהתרגילים באימון שהוא סיים עכשיו:\n${list.join('\n')}\n\nההערה שכתב בסוף האימון:\n"""${text}"""\n\nfelt_easy = היה קל (להעלות משקל או חזרות), felt_hard = היה קשה (להוריד), remove = לא אוהב / לא רוצה / כאב בתרגיל.`;

    const client = new Anthropic({ apiKey: env.ANTHROPIC_API_KEY, maxRetries: 1, timeout: 45000 });
    let r;
    try {
      r = await client.beta.messages.create({
        model: kind === 'chat' ? (env.CHAT_MODEL || 'claude-sonnet-5-5') : (env.MODEL || 'claude-opus-5-5'),
        max_tokens: 4000,
        betas: ['server-side-fallback-2026-07-01'],
        fallbacks: 'default',
        output_config: { effort: 'low', format: { type: 'json_schema', schema: kind === 'chat' ? CHAT_SCHEMA : kind === 'profile' ? PROFILE_SCHEMA : WORKOUT_SCHEMA } },
        system: kind === 'chat' ? CHAT_SYSTEM : SYSTEM,
        messages: [{ role: 'user', content: userMsg }],
      });
    } catch (e) {
      if (e instanceof Anthropic.RateLimitError) return json(h, 429, { error: 'rate' });
      if (e instanceof Anthropic.AuthenticationError) return json(h, 500, { error: 'bad_key' });
      if (e instanceof Anthropic.APIError) return json(h, 502, { error: 'claude', status: e.status || 0 });
      return json(h, 502, { error: 'claude' });
    }
    if (r.stop_reason === 'refusal') return json(h, 422, { error: 'refusal' });
    const t = r.content.filter(c => c.type === 'text').map(c => c.text).join('');
    let out;
    try { out = JSON.parse(t); } catch { return json(h, 502, { error: 'parse' }); }

    // סינון: רק שמות שבאמת ברשימה
    const ok = new Set(list);
    if (kind === 'chat') {
      const cur = new Set(todayList), used = new Set();
      out.swaps = (out.swaps || []).filter(x => cur.has(x.from) && ok.has(x.to) && !cur.has(x.to) && !used.has(x.to) && used.add(x.to)).slice(0, 6);
      const m = Math.round(+out.minutes || 0);
      out.minutes = m >= 10 && m <= 120 && m !== +today.minutes ? m : 0;
      out.skip_today = !!out.skip_today && !!today.training;
      if (!['home', 'park', 'gym', 'travel'].includes(out.location) || out.location === today.location) out.location = 'same';
      if (!today.training) { out.swaps = []; out.minutes = 0; }
      out.reply = clip(out.reply, 1200);
    } else if (kind === 'profile') {
      out.exclude = (out.exclude || []).filter(n => ok.has(n));
      out.prefer = (out.prefer || []).filter(n => ok.has(n) && !out.exclude.includes(n));
    } else {
      out.items = (out.items || []).filter(i => ok.has(i.exercise));
    }
    return json(h, 200, { kind, r: out, model: r.model });
  },
};
