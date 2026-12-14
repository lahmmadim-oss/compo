// Score de discipline : module pur (aucun accès au DOM ni au stockage).
//
// Règles fondamentales :
//  - chaque statistique a un programme (facultatif, tous les jours, jours
//    choisis, N fois par semaine), daté : un changement de programme ne
//    s'applique qu'à partir de sa date, jamais rétroactivement ;
//  - facultative non renseignée : EXCLUE (aucune pénalité) ;
//  - prévue et réalisée : points ; prévue et non réalisée : 0 point mais
//    compte dans le total possible (c'est ainsi qu'elle fait baisser le score) ;
//  - prévue et non renseignée une fois la journée (ou la période) terminée :
//    comptée comme non réalisée ; la période en cours n'est jamais pénalisée
//    prématurément (statut « en cours ») ;
//  - non prévue ce jour-là : n'influence jamais le score ;
//  - score = points obtenus ÷ points possibles des indicateurs comptés × 100.
import { isNum, fmt, addDays, daysBetween, weekStart, monthStart, monthEnd, mean } from './calc.js';

export const CATEGORIES = {
  nutrition: 'Nutrition',
  activity: 'Activité physique',
  recovery: 'Récupération',
  discipline: 'Discipline personnelle',
  body: 'Composition corporelle',
  custom: 'Personnalisées',
};

export const TYPES = {
  int: 'Nombre entier',
  decimal: 'Nombre décimal',
  percent: 'Pourcentage',
  duration: 'Durée',
  time: 'Heure',
  bool: 'Oui / Non',
  scale: 'Échelle de 1 à 10',
  text: 'Texte libre',
  unit: 'Valeur avec unité',
};

export const FREQUENCIES = { daily: 'Quotidienne', weekly: 'Hebdomadaire', monthly: 'Mensuelle' };
export const GOAL_KINDS = { min: 'Au moins', max: 'Au plus', range: 'Entre', done: 'Réalisé', none: 'Sans objectif' };
export const SCORINGS = { proportional: 'Proportionnelle', binary: 'Tout ou rien', none: 'Suivi sans score' };
export const SCHEDULE_MODES = { optional: 'Facultative', every: 'Prévue chaque jour', days: 'Jours choisis', times: 'N fois par semaine' };
export const IMPORTANCE = { 0.5: 'Faible', 1: 'Normale', 1.5: 'Haute', 2: 'Essentielle' };
export const WEEKDAYS = ['Lun', 'Mar', 'Mer', 'Jeu', 'Ven', 'Sam', 'Dim'];

// Statistiques lues dans le suivi corporel (pas de double saisie)
export const ENTRY_SOURCES = { calories: 'calories', protein: 'protein', steps: 'steps', weight: 'weight', bodyFat: 'bodyFat', waist: 'waist' };
// Statistiques calculées (lecture seule)
export const DERIVED_SOURCES = ['fatKg', 'leanKg', 'weighIns', 'streak', 'goal'];
// Statistiques d'affichage uniquement (jamais dans le score d'une journée)
export const DISPLAY_ONLY = ['streak', 'goal'];

const T = (key, name, category, type, unit, o = {}) => ({
  key, name, category, type, unit,
  frequency: o.frequency || 'daily',
  goal: { kind: 'none', value: null, value2: null, fromPlan: false, tolerance: null, ...(o.goal || {}) },
  scoring: o.scoring || (o.goal && o.goal.kind && o.goal.kind !== 'none' ? 'proportional' : 'none'),
  points: o.points ?? 10,
  source: o.source || null,
  schedule: o.schedule || { mode: 'optional', days: [], times: 3, from: null },
  hint: o.hint || '',
});

export const LIBRARY = [
  // Nutrition
  T('calories', 'Calories consommées', 'nutrition', 'int', 'kcal', { source: 'calories', goal: { kind: 'max', fromPlan: true }, points: 25, hint: 'Objectif = apport du plan actif (ou une valeur fixe).' }),
  T('protein', 'Protéines', 'nutrition', 'int', 'g', { source: 'protein', goal: { kind: 'min', fromPlan: true }, points: 20, hint: 'Objectif = protéines du plan actif (ou une valeur fixe).' }),
  T('carbs', 'Glucides', 'nutrition', 'int', 'g'),
  T('fat', 'Lipides', 'nutrition', 'int', 'g'),
  T('fiber', 'Fibres', 'nutrition', 'int', 'g', { goal: { kind: 'min', value: 30 }, points: 5 }),
  T('water', 'Quantité d’eau', 'nutrition', 'decimal', 'L', { goal: { kind: 'min', value: 2 }, points: 10 }),
  T('mealPlan', 'Respect du plan alimentaire', 'nutrition', 'bool', '', { goal: { kind: 'done' }, scoring: 'binary', points: 15 }),
  T('mealsOnPlan', 'Repas respectant mon plan', 'nutrition', 'int', 'repas', { goal: { kind: 'min', value: 3 }, points: 10 }),
  T('cheats', 'Écarts alimentaires', 'nutrition', 'int', 'écarts', { goal: { kind: 'max', value: 0 }, scoring: 'binary', points: 10 }),
  // Activité
  T('strength', 'Séance de musculation', 'activity', 'bool', '', { goal: { kind: 'done' }, scoring: 'binary', points: 20 }),
  T('cardio', 'Séance de cardio', 'activity', 'bool', '', { goal: { kind: 'done' }, scoring: 'binary', points: 15 }),
  T('swim', 'Séance de piscine', 'activity', 'bool', '', { goal: { kind: 'done' }, scoring: 'binary', points: 15 }),
  T('calisthenics', 'Séance de calisthénie', 'activity', 'bool', '', { goal: { kind: 'done' }, scoring: 'binary', points: 15 }),
  T('mobility', 'Séance de mobilité', 'activity', 'bool', '', { goal: { kind: 'done' }, scoring: 'binary', points: 10 }),
  T('steps', 'Nombre de pas', 'activity', 'int', 'pas', { source: 'steps', goal: { kind: 'min', value: 10000 }, points: 15 }),
  T('distance', 'Distance parcourue', 'activity', 'decimal', 'km'),
  T('activeTime', 'Durée d’activité physique', 'activity', 'duration', '', { goal: { kind: 'min', value: 30 }, points: 10 }),
  T('activeKcal', 'Calories actives', 'activity', 'int', 'kcal'),
  T('walkTime', 'Temps de marche', 'activity', 'duration', '', { goal: { kind: 'min', value: 45 }, points: 5 }),
  // Récupération
  T('sleep', 'Heures de sommeil', 'recovery', 'duration', '', { goal: { kind: 'min', value: 420 }, points: 20 }),
  T('sleepQuality', 'Qualité du sommeil', 'recovery', 'scale', '/10', { goal: { kind: 'min', value: 7 }, points: 10 }),
  T('bedtime', 'Heure de coucher', 'recovery', 'time', '', { goal: { kind: 'max', value: 23 * 60 + 30, tolerance: 60 }, points: 10 }),
  T('wake', 'Heure de réveil', 'recovery', 'time', ''),
  T('energy', 'Niveau d’énergie', 'recovery', 'scale', '/10'),
  T('fatigue', 'Niveau de fatigue', 'recovery', 'scale', '/10'),
  T('recovery', 'Niveau de récupération', 'recovery', 'scale', '/10'),
  // Discipline personnelle
  T('dailyProgram', 'Respect du programme quotidien', 'discipline', 'bool', '', { goal: { kind: 'done' }, scoring: 'binary', points: 20 }),
  T('weeklyProgram', 'Respect du programme hebdomadaire', 'discipline', 'bool', '', { frequency: 'weekly', goal: { kind: 'done' }, scoring: 'binary', points: 20 }),
  T('onTime', 'Respect des horaires', 'discipline', 'bool', '', { goal: { kind: 'done' }, scoring: 'binary', points: 10 }),
  T('tasks', 'Tâches quotidiennes accomplies', 'discipline', 'percent', '%', { goal: { kind: 'min', value: 100 }, points: 15 }),
  T('habits', 'Habitudes respectées', 'discipline', 'percent', '%', { goal: { kind: 'min', value: 100 }, points: 15 }),
  T('noQuit', 'Journée sans abandonner une tâche prévue', 'discipline', 'bool', '', { goal: { kind: 'done' }, scoring: 'binary', points: 10 }),
  T('weighIns', 'Régularité des pesées', 'discipline', 'int', 'pesées', { frequency: 'weekly', source: 'weighIns', goal: { kind: 'min', value: 3 }, points: 10, hint: 'Nombre de pesées de la semaine, lu dans ton suivi. Compté une fois la semaine terminée (ou l’objectif atteint), seulement si la semaine a été suivie.' }),
  T('streak', 'Jours consécutifs de régularité', 'discipline', 'int', 'j', { source: 'streak', hint: 'Calculé : jours suivis consécutifs au-dessus du seuil de régularité.' }),
  // Composition corporelle (lue dans le suivi existant)
  T('weight', 'Poids', 'body', 'decimal', 'kg', { source: 'weight' }),
  T('bodyFat', 'Masse grasse', 'body', 'percent', '%', { source: 'bodyFat' }),
  T('fatKg', 'Masse grasse (kg)', 'body', 'decimal', 'kg', { source: 'fatKg' }),
  T('leanKg', 'Masse maigre', 'body', 'decimal', 'kg', { source: 'leanKg' }),
  T('waist', 'Tour de taille', 'body', 'decimal', 'cm', { source: 'waist' }),
  T('goalProgress', 'Progression vers l’objectif', 'body', 'percent', '%', { source: 'goal', hint: 'Calculé depuis le plan actif.' }),
];

export const STARTER = ['calories', 'protein', 'strength', 'cardio', 'steps', 'water', 'sleep', 'weighIns'];

export function statFromTemplate(tpl, over = {}) {
  const now = new Date().toISOString();
  return normalizeStat({
    id: 'lib:' + tpl.key, name: tpl.name, category: tpl.category, type: tpl.type, unit: tpl.unit,
    frequency: tpl.frequency, goal: { ...tpl.goal }, scoring: tpl.scoring, points: tpl.points,
    importance: 1, required: false, source: tpl.source, schedule: { ...tpl.schedule, days: [...tpl.schedule.days] }, validate: 100,
    visible: true, archived: false, createdAt: now, ...over,
  });
}

export function newCustomStat(over = {}) {
  return normalizeStat({
    id: 'c' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
    name: '', category: 'custom', type: 'int', unit: '', frequency: 'daily',
    goal: { kind: 'min', value: null }, scoring: 'proportional', points: 10, importance: 1,
    required: false, source: null, schedule: { mode: 'optional', days: [], times: 3, from: null }, validate: 100, visible: true, archived: false,
    createdAt: new Date().toISOString(), ...over,
  });
}

const cleanDays = (d) => [...new Set((Array.isArray(d) ? d : []).map(Number).filter((x) => Number.isInteger(x) && x >= 0 && x <= 6))].sort();
const isDate = (x) => typeof x === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(x);

// Programme normalisé. Ancien format v2.1 : 'always' (= facultatif : seul ce
// qui est renseigné comptait) et 'days' (appliqué à partir d'aujourd'hui pour
// ne jamais pénaliser rétroactivement des jours passés non renseignés).
export function normalizeSchedule(sc, today = null) {
  const x = sc && typeof sc === 'object' ? sc : {};
  let mode = SCHEDULE_MODES[x.mode] ? x.mode : 'optional';
  let from = isDate(x.from) ? x.from : null;
  if (x.mode === 'days' && !('from' in x)) from = today; // migration v2.1
  const days = cleanDays(x.days);
  const times = Number.isInteger(Number(x.times)) && x.times >= 1 && x.times <= 7 ? Number(x.times) : 3;
  if (mode === 'days' && !days.length) mode = 'optional';
  return { mode, days, times, from };
}

export function normalizeStat(s, today = null) {
  const out = {
    id: String(s.id), name: String(s.name || '').slice(0, 60),
    category: CATEGORIES[s.category] ? s.category : 'custom',
    type: TYPES[s.type] ? s.type : 'decimal',
    unit: String(s.unit || '').slice(0, 16),
    frequency: FREQUENCIES[s.frequency] ? s.frequency : 'daily',
    goal: { kind: 'none', value: null, value2: null, fromPlan: false, tolerance: null, ...(s.goal || {}) },
    scoring: SCORINGS[s.scoring] ? s.scoring : 'proportional',
    points: isNum(s.points) && s.points >= 0 ? s.points : 10,
    importance: IMPORTANCE[s.importance] ? Number(s.importance) : 1,
    required: !!s.required,
    source: s.source && (ENTRY_SOURCES[s.source] || DERIVED_SOURCES.includes(s.source)) ? s.source : null,
    schedule: normalizeSchedule(s.schedule, today),
    scheduleHistory: (Array.isArray(s.scheduleHistory) ? s.scheduleHistory : []).map((h) => normalizeSchedule(h, today)).filter((h) => h.from).sort((a, b) => (a.from < b.from ? -1 : 1)),
    validate: isNum(s.validate) && s.validate > 0 && s.validate <= 100 ? s.validate : 100,
    visible: s.visible !== false,
    archived: !!s.archived,
    createdAt: s.createdAt || null,
    updatedAt: s.updatedAt || null,
  };
  if (!GOAL_KINDS[out.goal.kind]) out.goal.kind = 'none';
  if (out.type === 'bool') out.goal.kind = out.goal.kind === 'none' ? 'none' : 'done';
  if (out.type !== 'bool' && out.goal.kind === 'done') out.goal.kind = 'none';
  if (out.type === 'text' || DISPLAY_ONLY.includes(out.source)) { out.goal.kind = 'none'; out.scoring = 'none'; }
  if (out.goal.kind === 'none') out.scoring = 'none';
  if (out.type === 'bool' && out.scoring === 'proportional') out.scoring = 'binary';
  if (out.goal.fromPlan && !['calories', 'protein'].includes(out.source)) out.goal.fromPlan = false;
  // DERIVED / entrées : fréquence fixe
  if (ENTRY_SOURCES[out.source] || ['fatKg', 'leanKg'].includes(out.source)) out.frequency = 'daily';
  if (out.source === 'weighIns') { out.frequency = 'weekly'; out.type = 'int'; }
  // Jours choisis / N fois par semaine : seulement pour les statistiques quotidiennes
  const fixSched = (h) => { if (out.frequency !== 'daily' && (h.mode === 'days' || h.mode === 'times')) h.mode = 'every'; };
  fixSched(out.schedule); out.scheduleHistory.forEach(fixSched);
  if (out.schedule.from) out.scheduleHistory = out.scheduleHistory.filter((h) => h.from < out.schedule.from);
  return out;
}

export function defaultDiscipline() {
  return {
    stats: STARTER.map((k) => statFromTemplate(LIBRARY.find((t) => t.key === k), { createdAt: null })),
    threshold: 70,
    collapsed: {},
  };
}

export function normalizeDiscipline(d, today = null) {
  const def = defaultDiscipline();
  if (!d || typeof d !== 'object') return def;
  const seen = new Set();
  const stats = (Array.isArray(d.stats) ? d.stats : def.stats)
    .filter((s) => s && s.id && !seen.has(s.id) && seen.add(s.id))
    .map((s) => normalizeStat(s, today));
  return {
    stats,
    threshold: isNum(d.threshold) && d.threshold >= 0 && d.threshold <= 100 ? d.threshold : 70,
    collapsed: d.collapsed && typeof d.collapsed === 'object' ? { ...d.collapsed } : {},
  };
}

// --------------------------------------------------------------- Clés ----
export const dayKey = (date) => date;
export const weekKey = (date) => 'W:' + weekStart(date);
export const monthKey = (date) => 'M:' + date.slice(0, 7);
export function keyFor(stat, date) {
  return stat.frequency === 'weekly' ? weekKey(date) : stat.frequency === 'monthly' ? monthKey(date) : dayKey(date);
}
export const isValidKey = (k) => typeof k === 'string' && /^(\d{4}-\d{2}-\d{2}|W:\d{4}-\d{2}-\d{2}|M:\d{4}-\d{2})$/.test(k);

// ------------------------------------------------------- Valeurs ---------
export function isEmptyValue(v) {
  return v === undefined || v === null || v === '' || (typeof v === 'number' && !Number.isFinite(v));
}

export function weekdayIndex(date) { return (daysBetween(weekStart(date), date)); } // 0 = lundi

// Valeur d'une statistique pour une clé de période. Les statistiques liées au
// suivi corporel lisent la pesée du jour ; à défaut, la valeur saisie ici.
export function valueOf(stat, date, ctx) {
  const rec = ctx.records.get(keyFor(stat, date));
  const own = rec && rec.values ? rec.values[stat.id] : undefined;
  const src = stat.source;
  if (src && ENTRY_SOURCES[src]) {
    const e = ctx.entryByDate.get(date);
    if (e && isNum(e[ENTRY_SOURCES[src]])) return { value: e[ENTRY_SOURCES[src]], from: 'entry' };
    return { value: own, from: isEmptyValue(own) ? null : 'own' };
  }
  if (src === 'fatKg' || src === 'leanKg') {
    const e = ctx.entryByDate.get(date);
    if (e && isNum(e.weight) && isNum(e.bodyFat)) {
      const f = (e.weight * e.bodyFat) / 100;
      return { value: src === 'fatKg' ? f : e.weight - f, from: 'entry' };
    }
    return { value: undefined, from: null };
  }
  if (src === 'weighIns') {
    const ws = weekStart(date);
    let n = 0;
    for (let i = 0; i < 7; i++) { const e = ctx.entryByDate.get(addDays(ws, i)); if (e && isNum(e.weight)) n++; }
    return { value: n, from: 'derived' };
  }
  return { value: own, from: isEmptyValue(own) ? null : 'own' };
}

// Objectif résolu pour une date (les objectifs « du plan » suivent le plan actif)
export function goalOf(stat, date, ctx) {
  const g = { ...stat.goal };
  if (g.fromPlan) {
    if (stat.source === 'calories') { const k = ctx.planKcalAt ? ctx.planKcalAt(date) : null; if (isNum(k)) g.value = k; }
    if (stat.source === 'protein' && isNum(ctx.planProtein)) g.value = ctx.planProtein;
  }
  return g;
}

const circ = (d) => ((((d % 1440) + 1440 + 720) % 1440) - 720); // écart d'heure circulaire (minutes)

export function defaultTolerance(stat, g) {
  if (isNum(g.tolerance) && g.tolerance > 0) return g.tolerance;
  if (stat.type === 'time') return 60;
  if (g.kind === 'range') return Math.max(Math.abs(g.value2 ?? g.value ?? 0) * 0.1, 1e-9);
  if (g.kind === 'max') return Math.max(Math.abs(g.value || 0) * 0.1, 1);
  return null; // min : proportion simple valeur ÷ objectif
}

// Ratio de réussite [0, 1] d'une valeur numérique selon l'objectif
export function ratioOf(stat, v, g) {
  const proportional = stat.scoring === 'proportional';
  const tol = defaultTolerance(stat, g);
  const diff = (a, b) => (stat.type === 'time' ? circ(a - b) : a - b);
  let r;
  if (g.kind === 'min') {
    const d = diff(v, g.value);
    if (d >= 0) r = 1;
    else if (!proportional) r = 0;
    else if (tol) r = 1 + d / tol;
    else r = g.value > 0 ? v / g.value : 0;
  } else if (g.kind === 'max') {
    const d = diff(v, g.value);
    if (d <= 0) r = 1;
    else r = proportional ? 1 - d / tol : 0;
  } else if (g.kind === 'range') {
    const lo = Math.min(g.value, g.value2); const hi = Math.max(g.value, g.value2);
    const dLo = diff(v, lo); const dHi = diff(v, hi);
    if (dLo >= 0 && dHi <= 0) r = 1;
    else r = proportional ? 1 - (dLo < 0 ? -dLo : dHi) / tol : 0;
  } else r = null;
  return r === null ? null : Math.max(0, Math.min(1, r));
}

export function maxPoints(stat) { return stat.points * (stat.importance || 1); }

// Programme en vigueur à une date : le dernier programme dont la date de début
// est ≤ date ; avant toute date de début, la statistique est facultative.
const OPTIONAL = { mode: 'optional', days: [], times: 3, from: null };
export function scheduleAt(stat, date) {
  const sc = stat.schedule;
  if (!sc.from || sc.from <= date) return sc;
  for (let i = stat.scheduleHistory.length - 1; i >= 0; i--) if (stat.scheduleHistory[i].from <= date) return stat.scheduleHistory[i];
  return OPTIONAL;
}
export function scheduleLabel(sc) {
  if (!sc || sc.mode === 'optional') return 'Facultative';
  if (sc.mode === 'every') return 'Prévue chaque jour';
  if (sc.mode === 'days') return 'Prévue ' + sc.days.map((d) => WEEKDAYS[d]).join(', ');
  return `${sc.times} fois par semaine`;
}

// Fin de la période d'une statistique (le jour, la semaine ou le mois)
function periodEnd(stat, date) {
  if (stat.frequency === 'weekly') return addDays(weekStart(date), 6);
  if (stat.frequency === 'monthly') return monthEnd(date);
  return date;
}
const validOf = (stat) => (stat.validate || 100) / 100 - 1e-9;

// Évalue une statistique pour une date (jour ou période selon sa fréquence).
// status :
//   'scored'   compte dans le score (outcome 'done' | 'partial' | 'missed') ;
//   'pending'  prévue, période en cours, pas encore atteinte : pas de pénalité ;
//   'excluded' ne compte pas (raison donnée) ;
//   'weekly'   objectif « N fois par semaine » : compté dans le score de la semaine ;
//   'info'     suivie sans score.
export function evaluate(stat, date, ctx) {
  const { value, from } = valueOf(stat, date, ctx);
  const sch = scheduleAt(stat, date);
  const base = { id: stat.id, name: stat.name, category: stat.category, stat, value, from, date, key: keyFor(stat, date), schedule: sch };
  const max = maxPoints(stat);
  if (stat.goal.kind === 'none' || stat.scoring === 'none' || max === 0) return { ...base, status: 'info', reason: 'Suivi sans score' };
  const empty = isEmptyValue(value) || (stat.type !== 'bool' && !isNum(value));
  if (stat.type === 'bool' && value === 'unplanned') return { ...base, status: 'excluded', reason: 'Marqué « non prévu » ce jour : aucun effet' };
  const g = stat.type === 'bool' ? { kind: 'done' } : goalOf(stat, date, ctx);
  if (stat.type !== 'bool' && (!isNum(g.value) || (g.kind === 'range' && !isNum(g.value2)))) return { ...base, status: 'excluded', reason: g.fromPlan ? 'Pas d’objectif dans le plan actif' : 'Pas d’objectif défini' };
  const raw = empty ? null : stat.type === 'bool' ? (value === true ? 1 : 0) : ratioOf({ ...stat, scoring: 'proportional' }, value, g);
  const done = raw !== null && raw >= validOf(stat);
  if (sch.mode === 'times') return { ...base, status: 'weekly', goal: g, done, reason: `Objectif ${sch.times}×/semaine : compté dans le score de la semaine` };
  const planned = sch.mode === 'every' || (sch.mode === 'days' && sch.days.includes(weekdayIndex(date)));
  if (sch.mode === 'days' && !planned) {
    return { ...base, status: 'excluded', goal: g, bonus: done, reason: done ? 'Réalisé hors programme : bonus, sans effet sur le score' : 'Non prévu ce jour : aucun effet sur le score' };
  }
  const ended = periodEnd(stat, date) < ctx.today;
  if (empty) {
    if (!planned) return { ...base, status: 'excluded', goal: g, reason: 'Non renseigné (facultative) : aucune pénalité' };
    if (!ended) return { ...base, status: 'pending', goal: g, reason: stat.frequency === 'daily' ? 'Prévu aujourd’hui, pas encore renseigné : la journée est en cours' : 'Prévu, période en cours : pas encore pénalisé' };
    return { ...base, status: 'scored', goal: g, ratio: 0, earned: 0, max, outcome: 'missed', unfilled: true, reason: 'Prévu, non renseigné : compté comme non réalisé' };
  }
  if (stat.source === 'weighIns' && !planned) {
    const ws = weekStart(date);
    let tracked = false;
    for (let i = 0; i < 7 && !tracked; i++) { const d = addDays(ws, i); if (ctx.entryByDate.has(d) || ctx.records.has(d)) tracked = true; }
    if (!tracked) return { ...base, status: 'excluded', reason: 'Semaine non suivie', goal: g };
  }
  // Période en cours : un objectif « au moins » pas encore atteint peut encore l'être
  const canStillRise = stat.type !== 'bool' && (g.kind === 'min' || (g.kind === 'range' && value < Math.min(g.value, g.value2)));
  if (!ended && !done && canStillRise) return { ...base, status: 'pending', goal: g, progress: raw, reason: 'En cours : pas encore pénalisé' };
  const ratio = stat.scoring === 'binary' ? (done ? 1 : 0) : raw;
  return { ...base, status: 'scored', goal: g, ratio, earned: ratio * max, max, outcome: done ? 'done' : ratio > 0 ? 'partial' : 'missed' };
}

// Objectif « N fois par semaine » d'une statistique quotidienne, évalué sur la
// semaine (lundi ws) : atteint dès que N jours sont réalisés ; sinon compté à
// la fin de la semaine, au prorata (séances réalisées ÷ séances prévues).
export function evaluateTimes(stat, ws, ctx) {
  const we = addDays(ws, 6);
  const sch = scheduleAt(stat, we < ctx.today ? we : ctx.today);
  if (sch.mode !== 'times' || stat.goal.kind === 'none' || stat.scoring === 'none') return null;
  const max = maxPoints(stat);
  const doneDays = [];
  for (let i = 0; i < 7; i++) {
    const d = addDays(ws, i);
    if (d > ctx.today) break;
    if (sch.from && d < sch.from) continue;
    const it = evaluate(stat, d, ctx);
    if (it.done) doneDays.push(d);
  }
  const n = doneDays.length; const target = sch.times;
  const base = { id: stat.id + '#w', name: stat.name, category: stat.category, stat, value: n, target, doneDays, date: ws, key: 'W:' + ws, schedule: sch, times: true, goal: { kind: 'times', value: target } };
  if (n >= target) return { ...base, status: 'scored', ratio: 1, earned: max, max, outcome: 'done' };
  if (we >= ctx.today) return { ...base, status: 'pending', progress: n / target, reason: `${n}/${target} cette semaine, semaine en cours : pas encore pénalisé` };
  const ratio = n / target;
  return { ...base, status: 'scored', ratio, earned: ratio * max, max, outcome: ratio > 0 ? 'partial' : 'missed', reason: `${n}/${target} sur la semaine` };
}

export function aggregate(items) {
  const scored = items.filter((i) => i.status === 'scored');
  const earned = scored.reduce((a, i) => a + i.earned, 0);
  const max = scored.reduce((a, i) => a + i.max, 0);
  const done = scored.filter((i) => i.outcome === 'done').length;
  const pending = items.filter((i) => i.status === 'pending').length;
  return {
    earned, max, score: max > 0 ? (earned / max) * 100 : null, n: scored.length, items,
    counts: { planned: scored.length + pending, done, missed: scored.length - done, pending },
  };
}

// Explication précise d'un score : score = 100 − somme des pertes, chaque
// perte = points non obtenus ÷ points possibles comptés × 100. Et, par rapport
// à une période de référence, les indicateurs qui ont changé.
export function explain(cur, prev = null) {
  const losses = cur.max > 0 ? cur.items.filter((i) => i.status === 'scored' && i.earned < i.max - 1e-9)
    .map((i) => ({ item: i, pts: ((i.max - i.earned) / cur.max) * 100 })).sort((a, b) => b.pts - a.pts) : [];
  const changes = [];
  if (prev) {
    const st = (i) => (!i ? 'absent' : i.status === 'scored' ? (i.ratio >= 1 - 1e-9 ? 'full' : 'lost') : i.status);
    const pm = new Map(prev.items.map((i) => [i.id, i]));
    const ids = new Set([...pm.keys(), ...cur.items.map((i) => i.id)]);
    const cm = new Map(cur.items.map((i) => [i.id, i]));
    for (const id of ids) {
      const a = pm.get(id); const b = cm.get(id);
      const sa = st(a); const sb = st(b);
      const ra = a && a.status === 'scored' ? a.ratio : null; const rb = b && b.status === 'scored' ? b.ratio : null;
      if (sa === sb && (ra === rb || (ra !== null && rb !== null && Math.abs(ra - rb) < 0.005))) continue;
      if (ra === null && rb === null) continue;
      const effect = rb !== null && (ra === null ? rb < (prev.score ?? 100) / 100 : rb < ra) ? 'down'
        : rb === null ? ((ra ?? 1) < (cur.score ?? 100) / 100 ? 'up' : 'down') : 'up';
      changes.push({ id, name: (b || a).name, before: a, after: b, effect });
    }
  }
  return { losses, changes, delta: prev && prev.score !== null && cur.score !== null ? cur.score - prev.score : null };
}

// ----------------------------------------------------- Construction -------
// records : tableau { key, values } ; entries : saisies du suivi corporel.
export function buildDiscipline({ discipline, records = [], entries = [], today, planKcalAt = null, planProtein = null }) {
  const stats = discipline.stats.filter((s) => !s.archived);
  const ctx = {
    today,
    records: new Map(records.filter((r) => r && isValidKey(r.key)).map((r) => [r.key, r])),
    entryByDate: new Map(entries.map((e) => [e.date, e])),
    planKcalAt, planProtein,
  };
  const daily = stats.filter((s) => s.frequency === 'daily' && !DISPLAY_ONLY.includes(s.source));
  const weekly = stats.filter((s) => s.frequency === 'weekly');
  const monthly = stats.filter((s) => s.frequency === 'monthly');

  const dayDates = [...ctx.records.keys()].filter((k) => /^\d{4}-/.test(k));
  for (const e of entries) dayDates.push(e.date);
  // Un programme daté (non facultatif) fait commencer l'historique à sa date
  for (const st of stats) for (const h of [st.schedule, ...st.scheduleHistory]) if (h.mode !== 'optional' && h.from && h.from <= today) dayDates.push(h.from);
  if (stats.some((st) => st.schedule.mode !== 'optional' && !st.schedule.from)) dayDates.push(today);
  const first = dayDates.length ? dayDates.reduce((a, b) => (a < b ? a : b)) : null;

  const dayCache = new Map();
  const day = (date) => {
    if (!dayCache.has(date)) dayCache.set(date, { date, ...aggregate(daily.map((s) => evaluate(s, date, ctx))) });
    return dayCache.get(date);
  };
  const days = [];
  if (first) for (let d = first; d <= today; d = addDays(d, 1)) days.push(day(d));
  const scoredDays = days.filter((d) => d.score !== null);

  const timesCache = new Map();
  const weekItemsOf = (ws) => {
    if (!timesCache.has(ws)) timesCache.set(ws, [...weekly.map((s) => evaluate(s, ws, ctx)), ...daily.map((s) => evaluateTimes(s, ws, ctx)).filter(Boolean)]);
    return timesCache.get(ws);
  };
  const week = (date) => {
    const ws = weekStart(date);
    const ds = []; for (let i = 0; i < 7; i++) { const d = addDays(ws, i); if (d <= today) ds.push(day(d)); }
    const wItems = weekItemsOf(ws);
    const agg = aggregate([...ds.flatMap((d) => d.items), ...wItems]);
    return { start: ws, end: addDays(ws, 6), days: ds, weekItems: wItems, ...agg, trackedDays: ds.filter((d) => d.score !== null).length };
  };
  const month = (date) => {
    const ms = monthStart(date); const me = monthEnd(date);
    const ds = []; for (let d = ms; d <= me && d <= today; d = addDays(d, 1)) ds.push(day(d));
    const wItems = [];
    for (let ws = weekStart(ms); ws <= me; ws = addDays(ws, 7)) if (ws >= ms && ws <= today) wItems.push(...weekItemsOf(ws));
    const mItems = monthly.map((s) => evaluate(s, ms, ctx));
    const agg = aggregate([...ds.flatMap((d) => d.items), ...wItems, ...mItems]);
    return { start: ms, end: me, days: ds, weekItems: wItems, monthItems: mItems, ...agg, trackedDays: ds.filter((d) => d.score !== null).length };
  };

  const avgOver = (n) => {
    const from = addDays(today, -(n - 1));
    const v = scoredDays.filter((d) => d.date >= from).map((d) => d.score);
    return { value: mean(v), n: v.length };
  };

  // Séries : jours suivis consécutifs au-dessus du seuil. Un jour sans donnée
  // est neutre (il n'interrompt pas la série et ne la prolonge pas).
  const thr = discipline.threshold;
  let cur = 0; let best = 0; let bestEnd = null; let curStart = null; let bestStart = null;
  for (const d of scoredDays) {
    if (d.score >= thr) {
      if (cur === 0) curStart = d.date;
      cur++;
      if (cur > best) { best = cur; bestEnd = d.date; bestStart = curStart; }
    } else cur = 0;
  }
  const streakAt = (date) => {
    let n = 0;
    for (let i = scoredDays.length - 1; i >= 0; i--) {
      const d = scoredDays[i];
      if (d.date > date) continue;
      if (d.score >= thr) n++; else break;
    }
    return n;
  };

  const bestDay = scoredDays.reduce((a, d) => (!a || d.score > a.score ? d : a), null);
  const latest = scoredDays.length ? scoredDays[scoredDays.length - 1] : null;

  // Progression par catégorie sur 30 jours (et 30 jours précédents)
  const catWindow = (fromD, toD) => {
    const res = {};
    const add = (it) => { if (it.status !== 'scored') return; const c = (res[it.category] ||= { earned: 0, max: 0, n: 0 }); c.earned += it.earned; c.max += it.max; c.n++; };
    for (const d of days) if (d.date >= fromD && d.date <= toD) d.items.forEach(add);
    for (let ws = weekStart(fromD); ws <= toD; ws = addDays(ws, 7)) weekItemsOf(ws).forEach(add);
    return res;
  };
  const c30 = catWindow(addDays(today, -29), today);
  const cPrev = catWindow(addDays(today, -59), addDays(today, -30));
  const categories = Object.keys(CATEGORIES).map((k) => ({
    id: k, name: CATEGORIES[k],
    stats: stats.filter((s) => s.category === k).length,
    score: c30[k] && c30[k].max ? (c30[k].earned / c30[k].max) * 100 : null,
    n: c30[k] ? c30[k].n : 0,
    prev: cPrev[k] && cPrev[k].max ? (cPrev[k].earned / cPrev[k].max) * 100 : null,
  })).filter((c) => c.stats > 0);

  // Compteurs sur une fenêtre glissante (jours + objectifs hebdomadaires terminés dans la fenêtre)
  const countsOver = (n) => {
    const from = addDays(today, -(n - 1));
    const c = { planned: 0, done: 0, missed: 0, pending: 0 };
    const addC = (k) => { c.planned += k.planned; c.done += k.done; c.missed += k.missed; c.pending += k.pending; };
    for (const d of days) if (d.date >= from) addC(d.counts);
    for (let ws = weekStart(from); ws <= today; ws = addDays(ws, 7)) {
      const items = weekItemsOf(ws).filter((i) => addDays(ws, 6) >= from);
      addC(aggregate(items).counts);
    }
    return c;
  };
  const prevScored = (date) => { for (let i = scoredDays.length - 1; i >= 0; i--) if (scoredDays[i].date < date) return scoredDays[i]; return null; };

  return {
    countsOver, prevScored, weekItemsOf,
    ctx, stats, daily, weekly, monthly, days, scoredDays, day, week, month,
    current: latest, avg7: avgOver(7), avg30: avgOver(30), avgAll: { value: mean(scoredDays.map((d) => d.score)), n: scoredDays.length },
    best: bestDay, trackedDays: scoredDays.length,
    streak: { current: streakAt(today), best, bestStart, bestEnd },
    streakAt, categories, threshold: thr,
  };
}

// ------------------------------------------------------ Formatage --------
export function fmtDuration(min) {
  if (!isNum(min)) return '—';
  const h = Math.floor(min / 60); const m = Math.round(min - h * 60);
  return m ? `${h} h ${String(m).padStart(2, '0')}` : `${h} h`;
}
export function fmtTime(min) {
  if (!isNum(min)) return '—';
  const t = ((Math.round(min) % 1440) + 1440) % 1440;
  return `${String(Math.floor(t / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`;
}
export function formatValue(stat, v) {
  if (isEmptyValue(v)) return '—';
  if (stat.type === 'bool') return v === true ? 'Fait' : v === false ? 'Pas fait' : v === 'unplanned' ? 'Non prévu' : '—';
  if (stat.type === 'text') return String(v);
  if (!isNum(v)) return '—';
  if (stat.type === 'duration') return fmtDuration(v);
  if (stat.type === 'time') return fmtTime(v);
  const d = stat.type === 'int' || stat.type === 'scale' ? 0 : stat.type === 'percent' ? (Number.isInteger(v) ? 0 : 1) : (Math.abs(v) < 10 && !Number.isInteger(v) ? 2 : 1);
  const unit = stat.type === 'percent' ? ' %' : stat.type === 'scale' ? '/10' : stat.unit ? ' ' + stat.unit : '';
  return fmt(v, Number.isInteger(v) && stat.type !== 'decimal' ? 0 : d) + unit;
}
export function formatGoal(stat, g) {
  if (!g || g.kind === 'none') return 'Aucun';
  if (g.kind === 'done') return 'Réalisé';
  const f = (x) => formatValue(stat, x);
  const plan = g.fromPlan ? ' (plan)' : '';
  if (!isNum(g.value) || (g.kind === 'range' && !isNum(g.value2))) return g.fromPlan ? 'à définir dans le plan actif' : 'à définir';
  if (g.kind === 'min') return `≥ ${f(g.value)}${plan}`;
  if (g.kind === 'max') return `≤ ${f(g.value)}${plan}`;
  if (g.kind === 'range') return `${f(Math.min(g.value, g.value2))} – ${f(Math.max(g.value, g.value2))}`;
  return '—';
}
export const fmtPts = (x) => fmt(x, Number.isInteger(Math.round(x * 10) / 10) ? 0 : 1);
