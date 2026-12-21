/* "שאל את גיא" עורך את תכנית האימונים: מה מותר לגיא לשנות, ובאיזו מסגרת.
   המסגרת מבוססת על המחקרים שהאפליקציה כבר בנויה עליהם:
     "התכנית האידיאלית לריצה וכוח" (https://claude.ai/artifact/2YSzzsVidmRsn8dXcZTrdC)
     research/הרחבת מאגר תרגילים ואימונים.md (בתיקיית הפרויקט)
   משמש את tools/guy-chat.mjs (המשימה המתוזמנת) ואת worker/src/index.js (שרת, אם יופעל).
   אותה בדיקה בדיוק (gPlClean) קיימת גם ב-index.html, שבודק שוב לפני שהוא מציג ולפני שהוא מיישם. */

export const MUSCLES = ['chest', 'delts', 'back', 'biceps', 'triceps', 'quads', 'hamstrings', 'glutes', 'abs'];
export const LOCS = ['home', 'park', 'gym', 'travel'];
export const GOALS = ['strength', 'muscle', 'fat', 'endur'];
const LV = ['b', 'm', 'a'];

// המסגרת (באנגלית, בשביל המודל). התשובה עצמה תמיד בעברית
export const PLAN_RULES = `You can change the athlete's WHOLE training plan, not only today's workout, when the athlete asks for it or it clearly follows from what they wrote. Every change is shown to the athlete as a proposal and only goes in after they tap "update". The app's plan engine then rebuilds all workouts from these settings and keeps applying its research rules by itself (weekly sets per muscle, RIR, double progression, readiness-based deloads, run scheduling around leg days, 50+/65+ safety, warm-up). You only set the inputs. Stay inside this research framework:

1. Change only what the athlete asked for or what clearly follows from it. Consistency beats a complicated plan (ACSM 2026). Keep the main lifts fixed within a 4-week block; swapping 1-2 accessory exercises is fine. Prefer a swap for today or a targeted exclude over reshuffling everything.
2. Temporary vs permanent: one day, this week, travel, a busy period -> "days" (date-specific, up to 14 days ahead) or today's fields. "From now on", "I prefer", "I don't like" -> plan settings.
3. Strength days: 2-5 per week; each muscle about 2x per week (the app spreads volume). Beginners (level b) and age 50+: 2-3 strength days (NSCA). Fat-loss goal: lean toward cardio but never below 2 strength days.
4. Recovery: at least one full rest day a week (strength + run days together cover at most 6 weekdays). No more than two hard days in a row (beginners and 50+: one). The app puts hard runs away from leg days; you only choose the weekdays. Do not add runs inside strength workouts (the owner decided this).
5. Run days: 0-5 per week (beginners and 50+: up to 4). Tempo pace (run_pace_sec_per_km) moves at most 20 s/km per change; the app also adjusts it from feedback. Long-run distance grows by the app's 10% rule, do not try to override it.
6. Level: at most one step per change (b<->m<->a). Raise it only after weeks of workouts that were clearly too easy; lower it after a long break, illness or weeks of "too hard". For smaller volume changes use sub_level (1 easy, 2, 3 hard) inside the level.
7. Effort and reps: reps "heavier" (fewer reps, more weight) fits the strength goal; "lighter" fits sore joints or endurance. Light home weights build muscle only close to failure, the app handles that. Rest "shorter" only for fat-loss/endurance or lack of time (rest above 60 s has a small benefit).
8. No scheduled deload weeks: deloads are automatic by readiness. If the athlete is worn out, lower sub_level or shorten specific days instead.
9. Cardio "finisher" (short intervals) is not for beginners in their first 4-8 weeks, age 65+, or anyone who mentions heart problems or high blood pressure.
10. Pain or injury: protect the area (k = knees, s = shoulders, b = back) and exclude the specific exercises that hurt; avoid "jump" / "floor" when relevant. Add the not-a-doctor sentence. Never raise intensity for someone who reports pain.
11. When you change prefs, the app rewrites the athlete's free-notes box (current_plan.notes, already reflected in current_plan.prefs) to match the new prefs. So prefs must hold everything that should stay, including what came from the notes.
12. Guy is an adviser, the athlete decides (the athlete is always right). If the athlete asks for something that goes against these rules or against your opinion: in the reply, give your recommendation and why in one or two plain sentences, then ask what he prefers. Send your recommendation in "plan" AND exactly what he asked for in "plan_as_requested"; the app shows both and he picks one with a tap. The chat is a real conversation: he can also answer in words. If he then accepts your recommendation, send it in "plan". If he heard your recommendation and still insists, do not argue again: send only "plan_as_requested" (plan null) and say briefly that you are going with his choice. plan_as_requested skips the limits above (only technical checks remain), so use it only for what the athlete himself asked for. Safety still comes first: for chest pain, dizziness, shortness of breath or an injury, keep the not-a-doctor advice in the reply.
13. In the reply, list the plan changes in simple words (for example "אני מציע: אימוני כוח בראשון, שלישי וחמישי, וריצה בשני ובשישי").`;

// מבנה השדה plan בתשובה
export const PLAN_FORMAT = {
  plan_as_requested: 'Optional, same shape as plan. Exactly what the athlete asked for when it conflicts with your recommendation (see rule 12). Omit or null otherwise.',
  plan: {
    _note: 'Optional. Omit it, or send null, when nothing in the plan changes. Include ONLY the fields you change.',
    goals: '1-3 of strength, muscle, fat, endur (first = main goal)',
    level: 'b | m | a (one step from the current level)',
    sub_level: '1 | 2 | 3 (volume inside the level)',
    strength_days: '[weekday numbers, 0 = Sunday ... 6 = Saturday] - the full new list',
    run_days: '[weekday numbers] - the full new list ([] = no runs)',
    default_minutes: '10-120, normal strength workout length',
    default_location: 'home | park | gym | travel',
    run_pace_sec_per_km: 'tempo pace in seconds per km (within 20 of the current one)',
    prefs: {
      _note: 'Each field you send REPLACES the current value, so for lists include the current items you keep (see current_plan.prefs).',
      exclude: '[exact exercise names never to use]',
      prefer: '[exact exercise names to put first]',
      focus_muscles: '[muscles to emphasize]: ' + MUSCLES.join(', '),
      less_muscles: '[muscles to train less]',
      protect: '[k | s | b] knees / shoulders / back',
      avoid: '[jump | floor]',
      cardio: 'default | none | finisher',
      rest: 'normal | shorter | longer',
      reps: 'normal | heavier | lighter',
      no_supersets: 'true | false',
      split: 'legs_push_pull | none (legs / chest+shoulders+triceps / back+biceps days, or full body)',
      kb_first: 'true | false (open each strength workout with a kettlebell exercise; only with split legs_push_pull)',
      abs_minutes: '0 or 3-10 (abs finisher at the end; only with split legs_push_pull)',
    },
    days: '[{"date":"<a date from current_plan.week or up to 14 days ahead, same format>","action":"skip | unskip | minutes | location","minutes":30,"location":"park"}]',
  },
};

const isStr = x => typeof x === 'string';
const arr = a => (Array.isArray(a) ? a.filter(isStr) : null);
const wds = a => [...new Set((Array.isArray(a) ? a : []).map(Number).filter(d => Number.isInteger(d) && d >= 0 && d <= 6))].sort((x, y) => x - y);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const min5 = v => { v = Math.round(+v); return v ? Math.round(Math.max(10, Math.min(120, v)) / 5) * 5 : 0; };

/* בודק את ההצעה של גיא מול התכנית הנוכחית ומול המסגרת.
   cur = current_plan מהאפליקציה; exs = שמות התרגילים שאפשר עם הציוד; dates = התאריכים המותרים (היום ועוד 13 ימים)
   מחזיר { plan: רק השינויים התקינים (או null), dropped: מה נזרק ולמה } */
export function cleanPlan(p, cur, exs, dates, goalsOk, free = false) {
  // free = plan_as_requested: מה שהמתאמן ביקש, בלי מגבלות המסגרת (המתאמן תמיד צודק). נשארות רק בדיקות טכניות: ימים 0-6, טווחים, שמות תרגילים
  const dropped = [], o = {};
  if (!p || typeof p !== 'object') return { plan: null, dropped };
  if (!cur || typeof cur !== 'object') return { plan: null, dropped: ['current_plan is missing (the app has not sent it yet), so plan changes cannot be applied'] };
  const ex = new Set(exs || []), gok = new Set([...GOALS, ...(goalsOk || []), ...(cur.goals || [])]);
  const curGoals = cur.goals || [], curLv = LV.includes(cur.level) ? cur.level : 'b', age = +cur.age || 0;
  const curF = wds(cur.strength_days), curR = wds(cur.run_days);

  if (p.goals != null) {
    const g = [...new Set((arr(p.goals) || []).filter(x => gok.has(x)))].slice(0, 3);
    if (!g.length) dropped.push('goals: no valid goal');
    else if (!same(g, curGoals)) o.goals = g;
  }
  if (p.level != null && p.level !== curLv) {
    if (!LV.includes(p.level)) dropped.push('level: must be b, m or a');
    else if (!free && Math.abs(LV.indexOf(p.level) - LV.indexOf(curLv)) !== 1) dropped.push('level: only one step at a time');
    else o.level = p.level;
  }
  if (p.sub_level != null) {
    const s = Math.round(+p.sub_level);
    if (!(s >= 1 && s <= 3)) dropped.push('sub_level: must be 1-3');
    else if (s !== +cur.sub_level || o.level) o.sub_level = s;
  }
  const lv = o.level || curLv, small = !free && (lv === 'b' || age >= 50), capF = free ? 7 : small ? 3 : 5, capR = free ? 7 : small ? 4 : 5, minF = free ? 0 : 2;
  if (p.strength_days != null || p.run_days != null) {
    const f = p.strength_days != null ? wds(p.strength_days) : curF, r = p.run_days != null ? wds(p.run_days) : curR;
    const why = [];
    if (p.strength_days != null && (f.length < minF || f.length > capF)) why.push(`strength_days: ${f.length} days, allowed ${minF}-${capF}${small ? ' for a beginner / age 50+' : ''}`);
    if (p.run_days != null && r.length > capR) why.push(`run_days: ${r.length} days, allowed up to ${capR}`);
    if (!free && new Set([...f, ...r]).size > 6) why.push('days: at least one full rest day a week is required');
    if (why.length) dropped.push(...why);
    else {
      if (p.strength_days != null && !same(f, curF)) o.strength_days = f;
      if (p.run_days != null && !same(r, curR)) o.run_days = r;
    }
  }
  if (p.default_minutes != null) {
    const m = min5(p.default_minutes);
    if (!m) dropped.push('default_minutes: must be 10-120');
    else if (m !== +cur.default_minutes) o.default_minutes = m;
  }
  if (p.default_location != null && p.default_location !== cur.default_location) {
    if (LOCS.includes(p.default_location)) o.default_location = p.default_location; else dropped.push('default_location: unknown');
  }
  if (p.run_pace_sec_per_km != null) {
    const v = Math.round(+p.run_pace_sec_per_km), b = +cur.run_pace_sec_per_km || 0;
    if (!(v >= 180 && v <= 720)) dropped.push('run_pace_sec_per_km: must be 180-720');
    else { const c = b && !free ? Math.max(b - 20, Math.min(b + 20, v)) : v; if (c !== v) dropped.push(`run_pace_sec_per_km: limited to ${c} (max 20 s/km per change)`); if (c !== b) o.run_pace_sec_per_km = c; }
  }
  if (p.prefs && typeof p.prefs === 'object') {
    const q = p.prefs, cp = cur.prefs || {}, x = {};
    const list = (k, ok) => { if (q[k] == null) return; const a = arr(q[k]) || [], good = [...new Set(a.filter(ok))]; if (good.length < a.length) dropped.push(`prefs.${k}: dropped ${a.filter(n => !good.includes(n)).join(', ')}`); x[k] = good; };
    list('exclude', n => ex.has(n));
    list('prefer', n => ex.has(n) && !(x.exclude || cp.exclude || []).includes(n));
    list('focus_muscles', m => MUSCLES.includes(m));
    list('less_muscles', m => MUSCLES.includes(m) && !(x.focus_muscles || cp.focus_muscles || []).includes(m));
    list('protect', a => ['k', 's', 'b'].includes(a));
    list('avoid', a => a === 'jump' || a === 'floor');
    for (const [k, ok] of [['cardio', ['default', 'none', 'finisher']], ['rest', ['normal', 'shorter', 'longer']], ['reps', ['normal', 'heavier', 'lighter']], ['split', ['legs_push_pull', 'none']]]) {
      if (q[k] == null) continue; if (ok.includes(q[k])) x[k] = q[k]; else dropped.push(`prefs.${k}: unknown value`);
    }
    if (!free && x.cardio === 'finisher' && (age >= 65 || lv === 'b')) { delete x.cardio; dropped.push('prefs.cardio: no interval finisher for beginners or age 65+'); }
    for (const k of ['no_supersets', 'kb_first']) if (typeof q[k] === 'boolean') x[k] = q[k];
    if (q.abs_minutes != null && Number.isFinite(+q.abs_minutes)) { const v = Math.round(+q.abs_minutes); x.abs_minutes = v <= 0 ? 0 : Math.max(3, Math.min(10, v)); }
    if ((x.split || cp.split) === 'none' && (x.kb_first != null || x.abs_minutes != null)) { delete x.kb_first; delete x.abs_minutes; dropped.push('prefs.kb_first / abs_minutes: they only work with split legs_push_pull'); }
    for (const k of Object.keys(x)) if (same(x[k], cp[k])) delete x[k];
    if (Object.keys(x).length) o.prefs = x;
  }
  if (Array.isArray(p.days)) {
    const ok = new Set(dates || []), dd = [];
    for (const d of p.days) {
      if (!d || !ok.has(d.date)) { dropped.push(`days: ${d && d.date} is not within the next 14 days`); continue; }
      if (dd.some(z => z.date === d.date)) continue;
      if (d.action === 'skip' || d.action === 'unskip') dd.push({ date: d.date, action: d.action });
      else if (d.action === 'minutes' && min5(d.minutes)) dd.push({ date: d.date, action: 'minutes', minutes: min5(d.minutes) });
      else if (d.action === 'location' && LOCS.includes(d.location)) dd.push({ date: d.date, action: 'location', location: d.location });
      else dropped.push(`days: ${d.date} has an unknown action`);
    }
    if (dd.length) o.days = dd.slice(0, 14);
  }
  return { plan: Object.keys(o).length ? o : null, dropped };
}
