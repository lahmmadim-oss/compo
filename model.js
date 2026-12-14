// Assemble les données réelles et les calculs (plan, projection, tableau,
// objectifs, bilans). Pur : aucune écriture, aucune dépendance au DOM.
import { defaultDiscipline, normalizeDiscipline } from './discipline.js';
import {
  addDays, daysBetween, simulate, bmr, isNum, mean, sortEntries, deriveEntry,
  leanMassKg, fatMassKg, modelComposition, targetWeightForBF, dateToReachWeight,
  trend, nearestWeighIn, bfComparable, weekStart, monthStart, monthEnd,
  fmt, fmtSigned, frDate, BF_METHODS, todayISO, KCAL_PER_KG_DEFAULT,
} from './calc.js';

export const MIN_MODEL_BF = 3;

export const DEFAULT_GOALS = [
  { id: 'bf20', bf: 20 },
  { id: 'bf15', bf: 15 },
  { id: 'bf13', bf: 13 },
  { id: 'bf10', bf: 10 },
  { id: 'bf7', bf: 7, extreme: true },
];

export const DASHBOARD_SECTIONS = {
  goals: 'Objectifs du plan',
  weightChart: 'Courbe de poids',
  planVsReal: 'Plan et réalité',
  composition: 'Composition corporelle',
  energy: 'Énergie et nutrition',
  evolution: 'Évolution récente',
  lastEntry: 'Dernière saisie',
};

export function defaultSettings() {
  return {
    sex: 'male',
    // Valeurs génériques : le profil personnel est importé depuis le fichier
    // de données initiales, qui reste sur le téléphone (jamais dans le code).
    age: 30,
    height: 175,
    multiplier: 1.5,
    kcalPerKg: KCAL_PER_KG_DEFAULT,
    referenceDate: null,
    plans: null, // créé par normalizeSettings
    activePlanId: null,
    planLog: [],
    goals: DEFAULT_GOALS.map((g) => ({ ...g })),
    table: { period: 'all', future: true, gaps: true, cols: ['fatKg', 'leanKg', 'tdee', 'kcal', 'deficit'] },
    chartPeriod: '90',
    theme: 'auto', // 'auto' | 'light' | 'dark'
    discipline: defaultDiscipline(),
    dashboard: {
      sections: Object.keys(DASHBOARD_SECTIONS).map((id) => ({ id, visible: true })),
      collapsed: {},
      showMore: false,
    },
  };
}

export function newPlanId() {
  return 'p' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
}

// Paramètres modifiables d'un plan (ce qui est archivé dans son historique)
export const PLAN_FIELDS = ['name', 'startDate', 'goalType', 'targetWeight', 'targetBF', 'energyMode', 'kcal', 'deficit', 'protein', 'multiplier', 'bfMode', 'leanLossPct', 'endDate'];

export function newPlan(over = {}, today = todayISO()) {
  const now = new Date().toISOString();
  return {
    id: newPlanId(),
    name: 'Nouveau plan',
    startDate: today,
    goalType: 'bf', // 'weight' | 'bf' | 'both'
    targetWeight: null,
    targetBF: 13,
    energyMode: 'deficit', // 'deficit' : déficit fixé ; 'intake' : apport fixé
    kcal: null,
    deficit: 500,
    protein: null,
    multiplier: 1.5,
    bfMode: 'constantLean',
    leanLossPct: 20,
    endDate: null,
    archived: false,
    createdAt: now,
    updatedAt: now,
    history: [],
    pauses: [], // [{ from, to }] : périodes de pause de l'objectif
    ...over,
  };
}

// Ancien format (un seul jeu de paramètres « projection ») -> plan
export function planFromLegacy(proj, settings) {
  return newPlan({
    name: 'Plan initial',
    startDate: settings.referenceDate || todayISO(),
    goalType: isNum(proj.targetWeight) && isNum(proj.targetBF) ? 'both' : isNum(proj.targetWeight) ? 'weight' : 'bf',
    targetWeight: isNum(proj.targetWeight) ? proj.targetWeight : null,
    targetBF: isNum(proj.targetBF) ? proj.targetBF : 13,
    energyMode: 'intake',
    kcal: isNum(proj.kcal) ? proj.kcal : 1500,
    deficit: null,
    multiplier: isNum(proj.multiplier) ? proj.multiplier : settings.multiplier,
    bfMode: proj.bfMode || 'constantLean',
    leanLossPct: isNum(proj.leanLossPct) ? proj.leanLossPct : 20,
    endDate: proj.endDate || null,
  });
}

// Fusionne des paramètres partiels avec les valeurs par défaut et migre
// l'ancien format sans rien perdre.
const NORMALIZED = Symbol('normalized');

// today : date de migration (planifications Discipline existantes).
// Un objet déjà normalisé est renvoyé tel quel (évite des recalculs inutiles).
export function normalizeSettings(s, today = null) {
  if (s && s[NORMALIZED]) return s;
  const d = defaultSettings();
  const out = { ...d, ...(s || {}) };
  out.table = { ...d.table, ...((s && s.table) || {}) };
  if (!Array.isArray(out.goals) || !out.goals.length) out.goals = d.goals;
  const dash = (s && s.dashboard) || {};
  out.dashboard = { ...d.dashboard, ...dash, collapsed: { ...(dash.collapsed || {}) } };
  const known = new Set((dash.sections || []).map((x) => x.id));
  out.dashboard.sections = [
    ...(dash.sections || []).filter((x) => DASHBOARD_SECTIONS[x.id]),
    ...d.dashboard.sections.filter((x) => !known.has(x.id)),
  ];
  if (!['auto', 'light', 'dark'].includes(out.theme)) out.theme = 'auto';
  if (!Array.isArray(out.plans) || !out.plans.length) {
    out.plans = [s && s.projection ? planFromLegacy(s.projection, out) : newPlan({ name: 'Mon plan', startDate: out.referenceDate || todayISO() })];
  } else {
    out.plans = out.plans.map((p) => newPlan(p));
  }
  for (const p of out.plans) if (!Array.isArray(p.pauses)) p.pauses = [];
  if (!out.plans.some((p) => p.id === out.activePlanId && !p.archived)) {
    out.activePlanId = (out.plans.find((p) => !p.archived) || out.plans[0]).id;
  }
  if (!Array.isArray(out.planLog)) out.planLog = [];
  delete out.projection;
  out.discipline = normalizeDiscipline(s && s.discipline, today);
  Object.defineProperty(out, NORMALIZED, { value: true, enumerable: false });
  return out;
}

export function activePlan(settings) {
  return settings.plans.find((p) => p.id === settings.activePlanId) || settings.plans[0];
}

export function leanLossFraction(plan) {
  return plan.bfMode === 'custom' ? (Number(plan.leanLossPct) || 0) / 100 : 0;
}

export function projParams(settings, plan = activePlan(settings)) {
  return {
    mode: plan.energyMode === 'intake' ? 'intake' : 'deficit',
    kcal: plan.kcal,
    deficit: plan.deficit,
    multiplier: plan.multiplier,
    height: settings.height,
    age: settings.age,
    sex: settings.sex,
    kcalPerKg: settings.kcalPerKg || KCAL_PER_KG_DEFAULT,
  };
}

// Apport et déficit d'un plan pour un poids donné (aujourd'hui)
export function planEnergyAt(settings, plan, weight) {
  const pp = projParams(settings, plan);
  const t = bmr({ weight, height: pp.height, age: pp.age, sex: pp.sex }) * pp.multiplier;
  if (pp.mode === 'deficit') return { tdee: t, deficit: pp.deficit, kcal: t - pp.deficit };
  return { tdee: t, kcal: pp.kcal, deficit: t - pp.kcal };
}

// Choix de la mesure de référence : celle sélectionnée si elle existe,
// sinon la plus récente comportant poids + MG, sinon la plus récente pesée.
export function findReference(entries, settings) {
  const s = sortEntries(entries).filter((e) => isNum(e.weight));
  if (!s.length) return null;
  const sel = s.find((e) => e.date === settings.referenceDate);
  if (sel) return sel;
  const withBF = s.filter((e) => isNum(e.bodyFat));
  return withBF.length ? withBF[withBF.length - 1] : s[s.length - 1];
}

// Point de départ du plan théorique : poids réel à la date de début (dernière
// pesée connue à cette date), sinon première pesée après.
export function planAnchor(weighIns, startDate) {
  const before = weighIns.filter((e) => e.date <= startDate);
  if (before.length) return { date: startDate, weight: before[before.length - 1].weight, from: before[before.length - 1].date };
  const after = weighIns.find((e) => e.date > startDate);
  return after ? { date: after.date, weight: after.weight, from: after.date } : null;
}

// Poids cibles d'un plan (objectifs indépendants : poids, MG ou les deux)
export function planTargets(m, plan = m.activePlan) {
  const out = [];
  if ((plan.goalType === 'weight' || plan.goalType === 'both') && isNum(plan.targetWeight)) {
    out.push({ id: 'plan-weight', kind: 'weight', targetWeight: plan.targetWeight });
  }
  if ((plan.goalType === 'bf' || plan.goalType === 'both') && isNum(plan.targetBF)) {
    const g = { id: 'plan-bf', kind: 'bf', bf: plan.targetBF, extreme: plan.targetBF < 8 };
    if (m.refLean === null || m.refLean === undefined) g.noLean = true;
    else {
      g.targetWeight = targetWeightForBF({ lean0: m.refLean, weight0: m.ref.weight, targetBFPct: plan.targetBF, leanLossFraction: m.f });
      if (g.targetWeight === null) g.impossible = true;
    }
    out.push(g);
  }
  return out;
}

export function buildModel(entries, settingsIn, today = todayISO(), planOverride = null) {
  const settings = normalizeSettings(settingsIn);
  const plan = planOverride || activePlan(settings);
  const sorted = sortEntries(entries);
  const weighIns = sorted.filter((e) => isNum(e.weight));
  const byDate = new Map(sorted.map((e) => [e.date, e]));
  const ref = findReference(sorted, settings);
  const latest = weighIns.length ? weighIns[weighIns.length - 1] : null;
  const pp = projParams(settings, plan);
  const f = leanLossFraction(plan);

  const m = { settings, today, sorted, weighIns, byDate, ref, latest, pp, f, activePlan: plan, endDate: null };
  // Poids de référence d'une date : pesée du jour, sinon la précédente, sinon la suivante
  m.weightAt = (date) => {
    let lo = 0; let hi = weighIns.length - 1; let best = -1;
    while (lo <= hi) { const mid = (lo + hi) >> 1; if (weighIns[mid].date <= date) { best = mid; lo = mid + 1; } else hi = mid - 1; }
    if (best >= 0) return weighIns[best].weight;
    return weighIns.length ? weighIns[0].weight : null;
  };
  if (!ref) return m;

  m.refLean = isNum(ref.bodyFat) ? leanMassKg(ref.weight, ref.bodyFat) : null;
  m.targets = planTargets(m, plan);

  // Horizon : date limite du plan, sinon atteinte de l'objectif le plus bas
  // (+ 14 j), sinon 6 mois ; jamais plus de 3 ans après la dernière pesée.
  let endDate = plan.endDate && plan.endDate > latest.date ? plan.endDate : null;
  if (!endDate) {
    const tw = m.targets.filter((t) => isNum(t.targetWeight)).map((t) => t.targetWeight);
    const r = tw.length ? dateToReachWeight({ startDate: latest.date, startWeight: latest.weight, targetWeight: Math.min(...tw), ...pp }) : null;
    endDate = r && r.date && r.date > latest.date ? addDays(r.date, 14) : addDays(latest.date, 182);
  }
  const maxEnd = addDays(latest.date, 1095);
  if (endDate > maxEnd) endDate = maxEnd;
  m.endDate = endDate;

  // Plan théorique : depuis la date de début du plan, avec ses paramètres,
  // TDEE recalculé chaque jour. Jamais ré-ancré : base de comparaison.
  m.planAnchor = planAnchor(weighIns, plan.startDate || ref.date);
  const planEnd = [endDate, today, latest.date].sort().pop();
  m.plan = m.planAnchor && m.planAnchor.date <= planEnd
    ? simulate({ startDate: m.planAnchor.date, startWeight: m.planAnchor.weight, endDate: planEnd, ...pp })
    : [];
  m.planByDate = new Map(m.plan.map((p) => [p.date, p]));

  // Projection : depuis la dernière pesée réelle jusqu'à l'horizon.
  m.projection = endDate > latest.date
    ? simulate({ startDate: latest.date, startWeight: latest.weight, endDate, ...pp })
    : [];
  m.projByDate = new Map(m.projection.map((p) => [p.date, p]));

  m.trend = trend(weighIns.map((e) => ({ date: e.date, value: e.weight })));
  m.trendByDate = new Map(m.trend.map((t) => [t.date, t.value]));
  return m;
}

// Composition modélisée (uniquement à partir de la date de référence)
export function modelBF(m, date, weight) {
  if (!m.ref || m.refLean === null || date < m.ref.date) return null;
  const c = modelComposition({ weight, lean0: m.refLean, weight0: m.ref.weight, leanLossFraction: m.f });
  // En dessous de 3 % de MG, le modèle n'a plus de sens physiologique :
  // aucune valeur n'est affichée plutôt qu'un chiffre absurde.
  return c.bfPct >= MIN_MODEL_BF ? c : null;
}

// ------------------------------------------------------------ Tableau ----
export function buildTable(m, { period = 'all', future = true, gaps = true } = {}) {
  if (!m.ref) return [];
  const first = [m.sorted[0].date, m.ref.date].sort()[0];
  const lastPast = [m.latest.date, m.today].sort().pop();
  const last = future && m.endDate && m.endDate > lastPast ? m.endDate : lastPast;
  let from = first;
  if (period !== 'all') {
    const n = Number(period);
    const cut = addDays(m.today, -(n - 1));
    if (cut > from) from = cut;
  }
  const rows = [];
  // Estimation des jours sans pesée : simulation depuis la pesée précédente,
  // avec les calories saisies quand elles existent, sinon l'apport cible.
  let anchor = null;
  let anchorSim = null;
  const kcalForDate = (d) => {
    const e = m.byDate.get(d);
    return e && isNum(e.calories) ? e.calories : null; // null = apport du plan
  };
  for (let d = first; d <= last; d = addDays(d, 1)) {
    const e = m.byDate.get(d);
    const plan = m.planByDate.get(d) || null;
    let row;
    if (e && isNum(e.weight)) {
      anchor = e; anchorSim = null;
      const der = deriveEntry(e, m.settings);
      const mc = modelBF(m, d, e.weight);
      row = {
        date: d, type: 'real', weight: e.weight,
        bf: isNum(e.bodyFat) ? e.bodyFat : mc ? mc.bfPct : null,
        bfSource: isNum(e.bodyFat) ? 'measured' : mc ? 'model' : null,
        bfMethod: e.bfMethod || null,
        fatKg: isNum(e.bodyFat) ? der.fatKg : mc ? mc.fat : null,
        leanKg: isNum(e.bodyFat) ? der.leanKg : mc ? mc.lean : null,
        bmr: der.bmr, tdee: der.tdee, kcal: e.calories ?? null, deficit: der.deficit,
        protein: e.protein ?? null, entry: e,
      };
    } else if (d > m.latest.date && !e) {
      const p = m.projByDate.get(d);
      if (!p) continue;
      const mc = modelBF(m, d, p.weight);
      row = {
        date: d, type: 'projection', weight: p.weight,
        bf: mc ? mc.bfPct : null, bfSource: mc ? 'model' : null,
        fatKg: mc ? mc.fat : null, leanKg: mc ? mc.lean : null,
        bmr: p.bmr, tdee: p.tdee, kcal: p.kcal, deficit: p.deficit, protein: null,
      };
    } else {
      if (!anchor) continue;
      if (!anchorSim) {
        const sim = simulate({ startDate: anchor.date, startWeight: anchor.weight, endDate: m.latest.date, ...m.pp, kcalForDate });
        anchorSim = new Map(sim.map((s) => [s.date, s]));
      }
      const s = anchorSim.get(d) || m.projByDate.get(d);
      row = {
        date: d, type: 'gap', weight: null, estimate: s ? s.weight : null,
        bf: null, fatKg: null, leanKg: null, bmr: s ? s.bmr : null, tdee: e && isNum(e.tdee) ? e.tdee : s ? s.tdee : null,
        kcal: e && isNum(e.calories) ? e.calories : null,
        deficit: e ? deriveEntry(e, m.settings, s ? s.weight : m.weightAt(d)).deficit : null,
        protein: e && isNum(e.protein) ? e.protein : null, entry: e || null,
      };
    }
    row.plan = plan ? plan.weight : null;
    const w = row.weight;
    row.loss = isNum(w) ? m.ref.weight - w : null;
    row.gapToPlan = isNum(w) && row.type === 'real' && plan ? w - plan.weight : null;
    if (d >= from && (gaps || row.type !== 'gap')) rows.push(row);
  }
  return rows;
}

// ------------------------------------------------------------ Objectifs --
export function buildGoals(m) {
  if (!m.ref || !m.latest) return [];
  const goals = [];
  const current = m.latest.weight;
  for (const g of m.settings.goals) {
    const res = { ...g, kind: 'bf' };
    if (m.refLean === null) { res.noLean = true; goals.push(res); continue; }
    res.lean = m.f ? null : m.refLean;
    res.targetWeight = targetWeightForBF({ lean0: m.refLean, weight0: m.ref.weight, targetBFPct: g.bf, leanLossFraction: m.f });
    if (res.targetWeight === null) { res.impossible = true; goals.push(res); continue; }
    const comp = modelComposition({ weight: res.targetWeight, lean0: m.refLean, weight0: m.ref.weight, leanLossFraction: m.f });
    res.lean = comp.lean;
    res.fatKg = comp.fat;
    Object.assign(res, reach(m, res.targetWeight, current));
    goals.push(res);
  }
  return goals;
}

// Objectifs du plan actif, enrichis (poids, date théorique, progression
// depuis le début du plan).
export function buildPlanGoals(m, plan = m.activePlan) {
  if (!m.ref || !m.latest) return [];
  const from = m.planAnchor ? m.planAnchor.weight : m.ref.weight;
  return planTargets(m, plan).map((g) => {
    const res = { ...g };
    if (!isNum(g.targetWeight)) return res;
    const comp = modelBF(m, m.ref.date, g.targetWeight);
    if (comp) { res.bfAtTarget = comp.bfPct; res.fatKg = comp.fat; res.lean = comp.lean; }
    else if (g.kind === 'bf' && m.refLean !== null) {
      const c = modelComposition({ weight: g.targetWeight, lean0: m.refLean, weight0: m.ref.weight, leanLossFraction: m.f });
      res.fatKg = c.fat; res.lean = c.lean;
    }
    Object.assign(res, reach(m, g.targetWeight, m.latest.weight, from));
    return res;
  });
}

function reach(m, targetWeight, current, fromWeight = m.ref.weight) {
  const r = dateToReachWeight({ startDate: m.latest.date, startWeight: current, targetWeight, ...m.pp });
  const out = { reach: r, fromWeight };
  if (r && r.date) out.daysLeft = Math.max(0, daysBetween(m.today, r.date));
  const span = fromWeight - targetWeight;
  out.progress = span > 0 ? ((fromWeight - current) / span) * 100 : current <= targetWeight ? 100 : null;
  out.remainingKg = current - targetWeight;
  if (m.activePlan.endDate && r && r.date) out.lateBy = daysBetween(m.activePlan.endDate, r.date);
  return out;
}

// Comparaison de scénarios : chaque plan est projeté depuis la dernière pesée
// réelle, sans rien modifier du suivi.
export function comparePlans(entries, settingsIn, today = todayISO(), ids = null) {
  const settings = normalizeSettings(settingsIn);
  const plans = settings.plans.filter((p) => (ids ? ids.includes(p.id) : !p.archived));
  const models = plans.map((p) => buildModel(entries, settings, today, p));
  if (!models.length || !models[0].latest) return [];
  const end = models.map((m) => m.endDate).sort().pop();
  return models.map((m) => {
    const plan = m.activePlan;
    const sim = simulate({ startDate: m.latest.date, startWeight: m.latest.weight, endDate: end, ...m.pp });
    const goals = buildPlanGoals(m, plan);
    const energy = planEnergyAt(settings, plan, m.latest.weight);
    const at = (d) => (sim.find((x) => x.date === d) || null);
    return {
      plan, model: m, sim, goals, energy, end,
      in30: at(addDays(m.latest.date, 30)), in90: at(addDays(m.latest.date, 90)),
      atDeadline: plan.endDate ? at(plan.endDate) : null,
      weeklyLoss: sim.length > 7 ? sim[0].weight - sim[7].weight : null,
    };
  });
}

// ------------------------------------------------------- Tableau de bord --
export function buildDashboard(m) {
  const d = { hasData: !!m.latest };
  if (!m.latest) return d;
  const s = m.settings;
  d.latest = m.latest;
  d.ref = m.ref;
  d.currentWeight = m.latest.weight;
  const lastBF = [...m.sorted].reverse().find((e) => isNum(e.bodyFat) && isNum(e.weight));
  d.lastBF = lastBF || null;
  if (lastBF) {
    d.bf = lastBF.bodyFat;
    d.fatKg = fatMassKg(lastBF.weight, lastBF.bodyFat);
    d.leanKg = lastBF.weight - d.fatKg;
  }
  d.modelNow = modelBF(m, m.latest.date, m.latest.weight);
  d.startWeight = m.ref.weight;
  d.totalLoss = m.ref.weight - m.latest.weight;
  d.bmrNow = bmr({ weight: m.latest.weight, height: s.height, age: s.age, sex: s.sex });
  d.tdeeNow = d.bmrNow * s.multiplier;
  d.plan = m.activePlan;
  d.planEnergy = planEnergyAt(s, m.activePlan, m.latest.weight);
  d.protTarget = isNum(m.activePlan.protein) ? m.activePlan.protein : null;

  const from7 = addDays(m.today, -6);
  const last7 = m.sorted.filter((e) => e.date >= from7 && e.date <= m.today);
  const kc = last7.filter((e) => isNum(e.calories));
  const pr = last7.filter((e) => isNum(e.protein));
  d.kcal7 = mean(kc.map((e) => e.calories)); d.kcal7n = kc.length;
  d.prot7 = mean(pr.map((e) => e.protein)); d.prot7n = pr.length;
  const def7 = last7.map((e) => deriveEntry(e, s, m.weightAt(e.date)).deficit).filter(isNum);
  d.deficit7 = mean(def7); d.deficit7n = def7.length;

  const plan = m.planByDate && m.planByDate.get(m.latest.date);
  d.planAtLatest = plan ? plan.weight : null;
  d.gapToPlan = plan ? m.latest.weight - plan.weight : null;

  for (const [n, tol] of [[7, 3], [30, 7]]) {
    const past = nearestWeighIn(m.weighIns.filter((e) => e.date < m.latest.date), addDays(m.latest.date, -n), tol);
    d['delta' + n] = past ? { value: m.latest.weight - past.weight, from: past } : null;
  }
  d.planGoals = buildPlanGoals(m);
  d.trendNow = m.trendByDate.get(m.latest.date) ?? null;
  return d;
}

// --------------------------------------------------------------- Bilans --
export function listPeriods(m, kind) {
  if (!m.sorted.length) return [];
  const keys = new Set(m.sorted.map((e) => (kind === 'week' ? weekStart(e.date) : monthStart(e.date))));
  return [...keys].sort().reverse().map((start) => ({
    kind, start, end: kind === 'week' ? addDays(start, 6) : monthEnd(start),
  }));
}

export function buildReport(m, { kind, start, end }) {
  const s = m.settings;
  const inRange = m.sorted.filter((e) => e.date >= start && e.date <= end);
  const w = inRange.filter((e) => isNum(e.weight));
  const r = { kind, start, end, entries: inRange.length, weighIns: w.length, notes: [] };
  if (w.length) {
    r.first = w[0]; r.last = w[w.length - 1];
    r.delta = w.length > 1 ? r.last.weight - r.first.weight : null;
  }
  const bfs = inRange.filter((e) => isNum(e.bodyFat));
  if (bfs.length >= 2) {
    const a = bfs[0]; const b = bfs[bfs.length - 1];
    r.bfFirst = a; r.bfLast = b;
    r.bfComparable = bfComparable(a, b);
    r.bfDelta = r.bfComparable ? b.bodyFat - a.bodyFat : null;
  } else if (bfs.length === 1) r.bfSingle = bfs[0];
  const kc = inRange.filter((e) => isNum(e.calories));
  const pr = inRange.filter((e) => isNum(e.protein));
  r.kcal = mean(kc.map((e) => e.calories)); r.kcalN = kc.length;
  r.prot = mean(pr.map((e) => e.protein)); r.protN = pr.length;
  const defs = inRange.map((e) => deriveEntry(e, s, m.weightAt(e.date)).deficit).filter(isNum);
  r.deficit = mean(defs); r.deficitN = defs.length;
  const ws = inRange.filter((e) => isNum(e.waist));
  if (ws.length >= 2) r.waistDelta = ws[ws.length - 1].waist - ws[0].waist;
  if (ws.length) { r.waistFirst = ws[0]; r.waistLast = ws[ws.length - 1]; }
  if (r.last && m.planByDate) {
    const pl = m.planByDate.get(r.last.date);
    if (pl) { r.planAtEnd = pl.weight; r.gapToPlan = r.last.weight - pl.weight; }
    const pf = r.first && m.planByDate.get(r.first.date);
    if (pl && pf && w.length > 1) r.planDelta = pl.weight - pf.weight;
  }
  r.days = daysBetween(start, end) + 1;
  r.text = reportSentences(r);
  return r;
}

function reportSentences(r) {
  const t = [];
  const label = r.kind === 'week' ? 'cette semaine' : 'ce mois-ci';
  if (r.weighIns === 0) t.push('Aucune pesée sur cette période.');
  else if (r.weighIns === 1) t.push(`Une seule pesée sur cette période (${fmt(r.first.weight)} kg le ${frDate(r.first.date)}) : pas de variation calculable.`);
  else {
    const d = r.delta;
    const span = daysBetween(r.first.date, r.last.date);
    if (Math.abs(d) < 0.05) t.push(`Ton poids est stable ${label} (${fmt(r.first.weight)} → ${fmt(r.last.weight)} kg).`);
    else t.push(`Tu as ${d < 0 ? 'perdu' : 'pris'} ${fmt(Math.abs(d))} kg ${label} (du ${frDate(r.first.date)} au ${frDate(r.last.date)}, ${span} jour${span > 1 ? 's' : ''}).`);
    if (r.weighIns < 3 || span < 5) t.push('Peu de pesées sur la période : la variation peut refléter l’eau, le glycogène ou le contenu digestif plus que la masse grasse.');
  }
  if (isNum(r.gapToPlan)) {
    if (Math.abs(r.gapToPlan) < 0.05) t.push('Ton poids correspond à la projection théorique.');
    else t.push(`Ton poids est ${r.gapToPlan < 0 ? 'inférieur' : 'supérieur'} de ${fmt(Math.abs(r.gapToPlan))} kg à la projection.`);
  }
  if (isNum(r.planDelta) && isNum(r.delta)) {
    t.push(`Variation théorique sur la même période : ${fmtSigned(r.planDelta)} kg ; variation réelle : ${fmtSigned(r.delta)} kg.`);
  }
  if (isNum(r.prot)) t.push(`Tes apports protéiques moyens sont de ${fmt(r.prot, 0)} g/jour (${r.protN} jour${r.protN > 1 ? 's' : ''} renseigné${r.protN > 1 ? 's' : ''}).`);
  if (isNum(r.kcal)) t.push(`Ton apport calorique moyen est de ${fmt(r.kcal, 0)} kcal/jour (${r.kcalN} jour${r.kcalN > 1 ? 's' : ''} renseigné${r.kcalN > 1 ? 's' : ''}).`);
  if (isNum(r.deficit)) t.push(`Déficit moyen estimé : ${fmt(r.deficit, 0)} kcal/jour (estimation fondée sur la formule de Mifflin-St Jeor).`);
  if (r.bfFirst && r.bfLast) {
    if (r.bfComparable) t.push(`Masse grasse : ${fmt(r.bfFirst.bodyFat)} % → ${fmt(r.bfLast.bodyFat)} % (${fmtSigned(r.bfDelta)} point, même méthode : ${BF_METHODS[r.bfLast.bfMethod]}).`);
    else t.push('Les données de masse grasse ne sont pas directement comparables entre ces deux mesures (méthodes différentes ou estimations).');
  }
  if (isNum(r.waistDelta)) t.push(`Tour de taille : ${fmtSigned(r.waistDelta)} cm.`);
  return t;
}

// ------------------------------------------------- Objectif à échéance ---
// Mesure la progression vers l'objectif final du plan (le poids cible le plus
// exigeant). Deux indicateurs distincts, jamais confondus :
//  - progression RÉELLE = (poids initial − poids actuel) ÷ (poids initial − cible),
//    à partir des pesées, non plafonnée (dépassement affiché) ;
//  - déficit CUMULÉ = somme des déficits journaliers connus ÷ (kg à perdre × kcal/kg).
// Jours de pause dans [from, to) ; une pause en cours court jusqu'à « to ».
export function pausedDays(plan, from, to) {
  let n = 0;
  for (const p of plan.pauses || []) {
    const a = p.from > from ? p.from : from;
    const end = p.to || to;
    const b = end < to ? end : to;
    if (b > a) n += daysBetween(a, b);
  }
  return n;
}

export function buildObjective(m, today = m.today) {
  const plan = m.activePlan;
  if (!m.latest || !m.planAnchor) return null;
  const targets = planTargets(m, plan).filter((t) => isNum(t.targetWeight));
  const W0 = m.planAnchor.weight;
  const start = plan.startDate || m.planAnchor.date;
  const Wn = m.latest.weight;
  const kpk = m.settings.kcalPerKg || KCAL_PER_KG_DEFAULT;
  const o = { plan, start, startWeight: W0, startFrom: m.planAnchor.from, current: Wn, currentDate: m.latest.date, kcalPerKg: kpk };
  o.paused = (plan.pauses || []).some((p) => !p.to);
  o.pausedDays = pausedDays(plan, start, today);
  if (!targets.length) return { ...o, noTarget: true };
  // Objectif final : la cible la plus éloignée du poids de départ
  const final = targets.reduce((a, t) => (Math.abs(W0 - t.targetWeight) > Math.abs(W0 - a.targetWeight) ? t : a));
  const T = final.targetWeight;
  const dir = W0 >= T ? 1 : -1; // 1 = perte
  o.final = final; o.target = T; o.dir = dir;
  o.toLose = W0 - T;
  o.lost = W0 - Wn;
  o.progress = Math.abs(o.toLose) > 1e-9 ? (o.lost / o.toLose) * 100 : null;
  o.remainingKg = (Wn - T) * dir;
  o.exceededKg = o.remainingKg < 0 ? -o.remainingKg : 0;
  const reached = m.weighIns.find((e) => e.date >= start && (dir > 0 ? e.weight <= T : e.weight >= T));
  o.reachedAt = reached ? reached.date : null;
  o.targets = targets.map((t) => ({ ...t, progress: Math.abs(W0 - t.targetWeight) > 1e-9 ? ((W0 - Wn) / (W0 - t.targetWeight)) * 100 : null }));

  // Déficit cumulé : jours connus seulement (un jour inconnu n'est pas un déficit nul)
  let sum = 0; let known = 0; let manual = 0; let days = 0;
  const last = today;
  for (let d = start; d <= last; d = addDays(d, 1)) {
    days++;
    const e = m.byDate.get(d);
    if (!e) continue;
    const der = deriveEntry(e, m.settings, m.weightAt(d));
    if (isNum(der.deficit)) { sum += der.deficit; known++; if (der.deficitSource === 'manual') manual++; }
  }
  o.deficit = { sum, known, unknown: Math.max(0, days - known), manual, days };
  o.deficitNeeded = o.toLose * kpk;
  o.deficitPct = Math.abs(o.deficitNeeded) > 1e-9 ? (sum / o.deficitNeeded) * 100 : null;
  o.avgDeficit = known ? sum / known : null;
  // rythme récent : 14 derniers jours connus
  const recent = [];
  for (let d = last; d >= start && recent.length < 14; d = addDays(d, -1)) {
    const e = m.byDate.get(d);
    if (!e) continue;
    const der = deriveEntry(e, m.settings, m.weightAt(d));
    if (isNum(der.deficit)) recent.push(der.deficit);
  }
  o.recentDeficit = recent.length ? mean(recent) : null;
  o.recentN = recent.length;

  // Masse grasse : seulement si deux mesures comparables (même méthode fiable)
  const bfs = m.weighIns.filter((e) => isNum(e.bodyFat));
  const bf0 = [...bfs].reverse().find((e) => e.date <= start) || bfs.find((e) => e.date > start);
  const bf1 = bfs.length ? bfs[bfs.length - 1] : null;
  o.fat = { reliable: false };
  if (bf0 && bf1 && bf1.date > bf0.date) {
    const fat0 = (bf0.weight * bf0.bodyFat) / 100;
    const fatNow = (bf1.weight * bf1.bodyFat) / 100;
    const fatTarget = final.kind === 'bf' ? (T * final.bf) / 100 : fat0 - o.toLose * (1 - m.f);
    o.fat = { reliable: bfComparable(bf0, bf1), from: bf0, to: bf1, lost: fat0 - fatNow, toLose: fat0 - fatTarget };
    if (!o.fat.reliable) o.fat.reason = 'Méthodes de mesure différentes ou peu fiables (estimation personnelle / autre).';
  } else o.fat.reason = bfs.length ? 'Une seule mesure de masse grasse depuis le début.' : 'Aucune mesure de masse grasse.';

  // Calendrier
  const end = plan.endDate || null;
  o.end = end;
  o.elapsed = Math.max(0, daysBetween(start, today) - o.pausedDays);
  if (end) {
    o.total = Math.max(1, daysBetween(start, end));
    o.daysLeft = Math.max(0, daysBetween(today, end));
    o.timePct = Math.min(100, (o.elapsed / o.total) * 100);
    // Trajectoire requise (linéaire de W0 à la cible sur la période)
    o.requiredToday = W0 - o.toLose * Math.min(1, o.elapsed / o.total);
    o.deficitRequiredTotal = (o.toLose * kpk) / o.total;
    o.deficitRequired = o.daysLeft > 0 && o.remainingKg > 0 ? (o.remainingKg * kpk) / o.daysLeft : o.remainingKg <= 0 ? 0 : null;
  }
  // Plan théorique (simulation du plan, TDEE recalculé) vs réel
  const planAtLatest = m.planByDate.get(m.latest.date);
  o.planWeight = planAtLatest ? planAtLatest.weight : null;
  o.gapToPlan = isNum(o.planWeight) ? Wn - o.planWeight : null;
  // Avance/retard : date à laquelle le plan théorique atteint le poids actuel
  if (m.plan.length && o.remainingKg > 0) {
    const hit = m.plan.find((p) => (dir > 0 ? p.weight <= Wn : p.weight >= Wn));
    const sim = hit ? null : simulate({ startDate: m.plan[m.plan.length - 1].date, startWeight: m.plan[m.plan.length - 1].weight, endDate: addDays(m.plan[m.plan.length - 1].date, 1095), ...m.pp });
    const h = hit || (sim || []).find((p) => (dir > 0 ? p.weight <= Wn : p.weight >= Wn));
    o.aheadDays = h ? daysBetween(m.latest.date, h.date) : null; // > 0 : en avance
  }
  // Projections depuis la dernière pesée
  const planReach = dateToReachWeight({ startDate: m.latest.date, startWeight: Wn, targetWeight: T, ...m.pp });
  o.planReach = planReach && planReach.date ? planReach.date : null;
  const rate = isNum(o.recentDeficit) ? o.recentDeficit : o.avgDeficit;
  o.rate = rate;
  if (o.remainingKg <= 0) o.realReach = o.reachedAt || m.latest.date;
  else if (isNum(rate) && rate * dir > 0) {
    o.realReach = addDays(m.latest.date, Math.ceil((o.remainingKg * kpk) / Math.abs(rate)));
    const hz = [end, o.realReach].filter(Boolean).sort().pop();
    o.realSim = simulate({ startDate: m.latest.date, startWeight: Wn, endDate: hz > addDays(m.latest.date, 1095) ? addDays(m.latest.date, 1095) : hz, mode: 'deficit', deficit: rate, height: m.settings.height, age: m.settings.age, sex: m.settings.sex, multiplier: m.pp.multiplier, kcalPerKg: kpk });
    if (end) { const at = o.realSim.find((p) => p.date === end); o.realAtEnd = at ? at.weight : null; }
  } else o.realReach = null;
  if (end && o.realReach) o.realLateBy = daysBetween(end, o.realReach);
  if (end && o.planReach) o.planLateBy = daysBetween(end, o.planReach);
  if (o.reachedAt && end) o.reachedEarlyBy = daysBetween(o.reachedAt, end);
  return o;
}
