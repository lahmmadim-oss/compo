// Assemble les données réelles et les calculs (plan, projection, tableau,
// objectifs, bilans). Pur : aucune écriture, aucune dépendance au DOM.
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
    projection: {
      kcal: 1500,
      multiplier: 1.5,
      endDate: '2027-03-31',
      targetBF: 13,
      targetWeight: null,
      bfMode: 'constantLean', // ou 'custom'
      leanLossPct: 20, // % de la perte de poids issu de la masse maigre (mode custom)
    },
    goals: DEFAULT_GOALS.map((g) => ({ ...g })),
    selectedGoal: 'bf13',
    table: { period: 'all', future: true, gaps: true, cols: ['fatKg', 'leanKg', 'tdee', 'kcal', 'deficit'] },
    chartPeriod: '90',
  };
}

// Fusionne des paramètres partiels avec les valeurs par défaut
export function normalizeSettings(s) {
  const d = defaultSettings();
  const out = { ...d, ...(s || {}) };
  out.projection = { ...d.projection, ...((s && s.projection) || {}) };
  out.table = { ...d.table, ...((s && s.table) || {}) };
  if (!Array.isArray(out.goals) || !out.goals.length) out.goals = d.goals;
  return out;
}

export function leanLossFraction(settings) {
  const p = settings.projection;
  return p.bfMode === 'custom' ? (Number(p.leanLossPct) || 0) / 100 : 0;
}

export function projParams(settings) {
  return {
    kcal: settings.projection.kcal,
    multiplier: settings.projection.multiplier,
    height: settings.height,
    age: settings.age,
    sex: settings.sex,
    kcalPerKg: settings.kcalPerKg || KCAL_PER_KG_DEFAULT,
  };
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

export function buildModel(entries, settingsIn, today = todayISO()) {
  const settings = normalizeSettings(settingsIn);
  const sorted = sortEntries(entries);
  const weighIns = sorted.filter((e) => isNum(e.weight));
  const byDate = new Map(sorted.map((e) => [e.date, e]));
  const ref = findReference(sorted, settings);
  const latest = weighIns.length ? weighIns[weighIns.length - 1] : null;
  const pp = projParams(settings);
  const f = leanLossFraction(settings);
  const endDate = settings.projection.endDate;

  const m = { settings, today, sorted, weighIns, byDate, ref, latest, pp, f, endDate };
  if (!ref) return m;

  m.refLean = isNum(ref.bodyFat) ? leanMassKg(ref.weight, ref.bodyFat) : null;

  // Plan théorique : depuis la référence, apport cible constant, TDEE recalculé
  // chaque jour. Jamais ré-ancré : sert de base de comparaison.
  const planEnd = [endDate, today, latest.date].filter(Boolean).sort().pop();
  m.plan = simulate({ startDate: ref.date, startWeight: ref.weight, endDate: planEnd, ...pp });
  m.planByDate = new Map(m.plan.map((p) => [p.date, p]));

  // Projection : depuis la dernière pesée réelle jusqu'à la date de fin.
  m.projection = endDate && endDate > latest.date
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
    return e && isNum(e.calories) ? e.calories : m.pp.kcal;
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
    } else if (d > m.latest.date) {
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
      const s = anchorSim.get(d);
      row = {
        date: d, type: 'gap', weight: null, estimate: s ? s.weight : null,
        bf: null, fatKg: null, leanKg: null, bmr: s ? s.bmr : null, tdee: s ? s.tdee : null,
        kcal: e && isNum(e.calories) ? e.calories : null,
        deficit: e && isNum(e.calories) && s ? s.tdee - e.calories : null,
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
  const tw = m.settings.projection.targetWeight;
  if (isNum(tw)) {
    const res = { id: 'weight', kind: 'weight', targetWeight: tw };
    const comp = modelBF(m, m.ref.date, tw);
    if (comp) { res.bfAtTarget = comp.bfPct; res.fatKg = comp.fat; res.lean = comp.lean; }
    Object.assign(res, reach(m, tw, current));
    goals.push(res);
  }
  return goals;
}

function reach(m, targetWeight, current) {
  const r = dateToReachWeight({ startDate: m.latest.date, startWeight: current, targetWeight, ...m.pp });
  const out = { reach: r };
  if (r && r.date) out.daysLeft = Math.max(0, daysBetween(m.today, r.date));
  const span = m.ref.weight - targetWeight;
  out.progress = span > 0 ? ((m.ref.weight - current) / span) * 100 : current <= targetWeight ? 100 : null;
  out.remainingKg = current - targetWeight;
  return out;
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

  const from7 = addDays(m.today, -6);
  const last7 = m.sorted.filter((e) => e.date >= from7 && e.date <= m.today);
  const kc = last7.filter((e) => isNum(e.calories));
  const pr = last7.filter((e) => isNum(e.protein));
  d.kcal7 = mean(kc.map((e) => e.calories)); d.kcal7n = kc.length;
  d.prot7 = mean(pr.map((e) => e.protein)); d.prot7n = pr.length;
  d.deficit7 = mean(kc.map((e) => deriveEntry(e, s).deficit));

  const plan = m.planByDate && m.planByDate.get(m.latest.date);
  d.planAtLatest = plan ? plan.weight : null;
  d.gapToPlan = plan ? m.latest.weight - plan.weight : null;

  for (const [n, tol] of [[7, 3], [30, 7]]) {
    const past = nearestWeighIn(m.weighIns.filter((e) => e.date < m.latest.date), addDays(m.latest.date, -n), tol);
    d['delta' + n] = past ? { value: m.latest.weight - past.weight, from: past } : null;
  }
  const goals = buildGoals(m);
  d.goal = goals.find((g) => g.id === s.selectedGoal) || null;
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
  r.deficit = mean(kc.map((e) => deriveEntry(e, s).deficit));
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
