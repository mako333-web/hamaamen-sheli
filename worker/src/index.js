/* שרת קטן (Cloudflare Worker) שמחבר את תיבת ההערות של MY HOME GYM COACH ל-Claude.
   - מפתח ה-API של Claude נשמר כאן כסוד (ANTHROPIC_API_KEY) ולא מגיע אף פעם לאתר הציבורי.
   - רק משתמשים שהמייל שלהם מופיע בסוד ALLOWED_EMAILS (מופרד בפסיקים) מקבלים תשובה.
     הזהות נבדקת לפי אסימון ההתחברות של Firebase (ID token) שהאפליקציה שולחת.
   - Claude מחזיר JSON מובנה, והאפליקציה מיישמת אותו עם הלוגיקה הקיימת שלה.
   סודות והגדרות (Settings > Variables and Secrets ב-Cloudflare):
     ANTHROPIC_API_KEY  (סוד)  מפתח מ-console.anthropic.com
     ALLOWED_EMAILS     (סוד)  למשל: me@gmail.com
     MODEL              (רשות) ברירת מחדל claude-opus-5-5. זול בהרבה: claude-haiku-5-5
     FIREBASE_PROJECT   (רשות) ברירת מחדל hamaamen-sheli
     ALLOWED_ORIGIN     (רשות) ברירת מחדל https://mako333-web.github.io */
import Anthropic from '@anthropic-ai/sdk';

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
    const kind = b.kind === 'workout' ? 'workout' : 'profile';
    const text = clip(b.text, 600).trim();
    if (!text) return json(h, 400, { error: 'empty' });
    const list = names(b.exercises);
    const prof = clip(JSON.stringify(b.profile || {}), 1500);

    const userMsg = kind === 'profile'
      ? `פרופיל המתאמן: ${prof}\n\nרשימת התרגילים האפשריים (לפי הציוד שלו):\n${list.join('\n')}\n\nההערות הכלליות שכתב (משפיעות על כל האימונים מעכשיו):\n"""${text}"""`
      : `פרופיל המתאמן: ${prof}\n\nהתרגילים באימון שהוא סיים עכשיו:\n${list.join('\n')}\n\nההערה שכתב בסוף האימון:\n"""${text}"""\n\nfelt_easy = היה קל (להעלות משקל או חזרות), felt_hard = היה קשה (להוריד), remove = לא אוהב / לא רוצה / כאב בתרגיל.`;

    const client = new Anthropic({ apiKey: env.ANTHROPIC_API_KEY, maxRetries: 1, timeout: 45000 });
    let r;
    try {
      r = await client.beta.messages.create({
        model: env.MODEL || 'claude-opus-5-5',
        max_tokens: 4000,
        betas: ['server-side-fallback-2026-07-01'],
        fallbacks: 'default',
        output_config: { effort: 'low', format: { type: 'json_schema', schema: kind === 'profile' ? PROFILE_SCHEMA : WORKOUT_SCHEMA } },
        system: SYSTEM,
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
    if (kind === 'profile') {
      out.exclude = (out.exclude || []).filter(n => ok.has(n));
      out.prefer = (out.prefer || []).filter(n => ok.has(n) && !out.exclude.includes(n));
    } else {
      out.items = (out.items || []).filter(i => ok.has(i.exercise));
    }
    return json(h, 200, { kind, r: out, model: r.model });
  },
};
