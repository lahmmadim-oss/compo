// Moteur de calcul pur (aucune dépendance au DOM, testable sous Node).
// Toutes les valeurs sont conservées en précision complète ; l'arrondi est
// réservé à l'affichage.

export const KCAL_PER_KG_DEFAULT = 7700;
export const DAY_MS = 86400000;

export const BF_METHODS = {
  self: 'Estimation personnelle',
  bia: 'Impédancemétrie',
  dexa: 'DEXA',
  skinfold: 'Plis cutanés',
  other: 'Autre',
};

// ---------------------------------------------------------------- Dates ---
// Les dates sont des chaînes ISO « AAAA-MM-JJ ». Les calculs passent par
// l'UTC pour éviter tout décalage d'heure d'été ; les années bissextiles sont
// gérées nativement par Date.UTC.

export function isValidISODate(s) {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const [y, m, d] = s.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

export function toUTC(s) {
  const [y, m, d] = s.split('-').map(Number);
  return Date.UTC(y, m - 1, d);
}

export function fromUTC(ms) {
  const dt = new Date(ms);
  const y = dt.getUTCFullYear();
  const m = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const d = String(dt.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function addDays(s, n) {
  return fromUTC(toUTC(s) + n * DAY_MS);
}

export function daysBetween(a, b) {
  // nombre de jours de a vers b (b - a)
  return Math.round((toUTC(b) - toUTC(a)) / DAY_MS);
}

export function todayISO(now = new Date()) {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function isLeapYear(y) {
  return (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
}

// Lundi de la semaine ISO contenant la date
export function weekStart(s) {
  const dow = new Date(toUTC(s)).getUTCDay(); // 0 = dimanche
  const offset = (dow + 6) % 7;
  return addDays(s, -offset);
}

export function monthStart(s) {
  return s.slice(0, 8) + '01';
}

export function monthEnd(s) {
  const [y, m] = s.split('-').map(Number);
  return fromUTC(Date.UTC(y, m, 0)); // jour 0 du mois suivant
}

// ------------------------------------------------------------ Métabolisme -
// Mifflin-St Jeor
export function bmr({ weight, height, age, sex = 'male' }) {
  if (!isNum(weight) || !isNum(height) || !isNum(age)) return null;
  const base = 10 * weight + 6.25 * height - 5 * age;
  return sex === 'female' ? base - 161 : base + 5;
}

export function tdee(params, multiplier) {
  const b = bmr(params);
  if (b === null || !isNum(multiplier)) return null;
  return b * multiplier;
}

// Poids d'équilibre : poids pour lequel TDEE(poids) = apport.
export function equilibriumWeight({ kcal, height, age, sex = 'male', multiplier }) {
  const c = sex === 'female' ? -161 : 5;
  return (kcal / multiplier - 6.25 * height + 5 * age - c) / 10;
}

// ------------------------------------------------------- Composition ----
export function fatMassKg(weight, bfPct) {
  if (!isNum(weight) || !isNum(bfPct)) return null;
  return (weight * bfPct) / 100;
}

export function leanMassKg(weight, bfPct) {
  const fm = fatMassKg(weight, bfPct);
  return fm === null ? null : weight - fm;
}

// Poids cible pour un taux de MG donné.
// leanLossFraction = part de la perte de poids qui provient de la masse maigre
// (0 = masse maigre constante).
//   MM(W) = MM0 - f (W0 - W) ;  BF = 1 - MM(W)/W = t
//   => W = (MM0 - f W0) / (1 - t - f)
export function targetWeightForBF({ lean0, weight0, targetBFPct, leanLossFraction = 0 }) {
  const t = targetBFPct / 100;
  const f = leanLossFraction || 0;
  const denom = 1 - t - f;
  if (!(denom > 0)) return null;
  const w = (lean0 - f * weight0) / denom;
  return w > 0 ? w : null;
}

// Masse maigre et % MG modélisés pour un poids donné
export function modelComposition({ weight, lean0, weight0, leanLossFraction = 0 }) {
  const lean = lean0 - (leanLossFraction || 0) * (weight0 - weight);
  const fat = weight - lean;
  return { lean, fat, bfPct: (fat / weight) * 100 };
}

// ------------------------------------------------------- Simulation -----
// Simule jour par jour : le poids du jour J est le poids au début de J ; la
// balance énergétique de J détermine le poids de J+1. Le BMR et le TDEE sont
// recalculés chaque jour à partir du poids simulé.
//   opts.kcalForDate(date) -> apport du jour (par défaut opts.kcal)
//   opts.stopAtWeight : arrête dès que le poids est <= à cette valeur
//   mode 'deficit' : le déficit (opts.deficit) est constant ; l'apport
//   correspondant (TDEE - déficit) baisse avec le poids.
//   mode 'intake' (défaut) : l'apport (opts.kcal) est constant ; le déficit
//   diminue à mesure que le TDEE baisse.
export function simulate({
  startDate, startWeight, endDate, maxDays = 3650,
  kcal, kcalForDate, multiplier, height, age, sex = 'male',
  kcalPerKg = KCAL_PER_KG_DEFAULT, stopAtWeight = null,
  mode = 'intake', deficit = null,
}) {
  const out = [];
  let w = startWeight;
  let date = startDate;
  const limit = endDate ? Math.min(daysBetween(startDate, endDate), maxDays) : maxDays;
  for (let i = 0; i <= limit; i++) {
    const b = bmr({ weight: w, height, age, sex });
    const t = b * multiplier;
    let intake = kcalForDate ? kcalForDate(date) : null;
    if (intake === null || intake === undefined) intake = mode === 'deficit' ? t - deficit : kcal;
    const def = t - intake;
    out.push({ date, weight: w, bmr: b, tdee: t, kcal: intake, deficit: def });
    if (stopAtWeight !== null && w <= stopAtWeight) break;
    w = w - def / kcalPerKg;
    date = addDays(date, 1);
  }
  return out;
}

// Date de première atteinte d'un poids cible (ou null si jamais atteint
// dans l'horizon).
export function dateToReachWeight({ startDate, startWeight, targetWeight, ...p }) {
  if (targetWeight === null || targetWeight === undefined) return null;
  if (startWeight <= targetWeight) return { date: startDate, days: 0, alreadyReached: true };
  if (p.mode === 'deficit') {
    if (!(p.deficit > 0)) return { date: null, days: null, unreachable: true, equilibrium: null };
  } else {
    const eq = equilibriumWeight({ kcal: p.kcal, height: p.height, age: p.age, sex: p.sex, multiplier: p.multiplier });
    if (eq >= targetWeight) return { date: null, days: null, unreachable: true, equilibrium: eq };
  }
  const sim = simulate({ startDate, startWeight, stopAtWeight: targetWeight, maxDays: 3650, ...p });
  const last = sim[sim.length - 1];
  if (last.weight <= targetWeight) {
    return { date: last.date, days: daysBetween(startDate, last.date) };
  }
  return { date: null, days: null, beyondHorizon: true };
}

// ---------------------------------------------------------- Tendance ----
// Moyenne mobile exponentielle tenant compte des jours sans pesée.
export function trend(points, alpha = 0.1) {
  const out = [];
  let prev = null;
  for (const p of points) {
    if (prev === null) {
      out.push({ date: p.date, value: p.value });
    } else {
      const gap = Math.max(1, daysBetween(prev.date, p.date));
      const a = 1 - Math.pow(1 - alpha, gap);
      out.push({ date: p.date, value: prev.value + a * (p.value - prev.value) });
    }
    prev = out[out.length - 1];
  }
  return out;
}

// --------------------------------------------------------- Utilitaires --
export function isNum(v) {
  return typeof v === 'number' && Number.isFinite(v);
}

export function mean(values) {
  const v = values.filter(isNum);
  if (!v.length) return null;
  return v.reduce((a, b) => a + b, 0) / v.length;
}

export function sortEntries(entries) {
  return [...entries].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
}

// Paramètres métaboliques à appliquer à une entrée : instantané figé lors de la
// saisie (conservation de l'historique), sinon paramètres actuels.
export function entryParams(entry, settings) {
  const s = entry && entry.snapshot ? entry.snapshot : settings;
  return {
    height: s.height, age: s.age, sex: s.sex || settings.sex,
    multiplier: s.multiplier ?? settings.multiplier,
  };
}

// Valeurs dérivées d'une entrée réelle (jamais stockées comme mesures)
// Valeurs dérivées d'une journée. Point de calcul UNIQUE du TDEE et du déficit :
//  - TDEE : valeur saisie (ex. montre) sinon estimation Mifflin-St Jeor ×
//    multiplicateur sur le poids du jour (ou, sans pesée, le poids le plus proche) ;
//  - déficit : valeur saisie si elle existe (jamais comptée deux fois), sinon
//    TDEE − apport ; inconnu (null) s'il manque une donnée, jamais 0.
export function deriveEntry(entry, settings, fallbackWeight = null) {
  const p = entryParams(entry, settings);
  const w = isNum(entry.weight) ? entry.weight : fallbackWeight;
  const b = bmr({ weight: w, height: p.height, age: p.age, sex: p.sex });
  const tEst = b === null ? null : b * p.multiplier;
  const t = isNum(entry.tdee) ? entry.tdee : tEst;
  const fm = fatMassKg(entry.weight, entry.bodyFat);
  const lm = fm === null ? null : entry.weight - fm;
  let deficit = null; let deficitSource = null;
  if (isNum(entry.deficit)) { deficit = entry.deficit; deficitSource = 'manual'; }
  else if (t !== null && isNum(entry.calories)) { deficit = t - entry.calories; deficitSource = isNum(entry.tdee) ? 'tdee' : 'computed'; }
  return {
    bmr: b, tdee: t, tdeeEst: tEst, tdeeSource: isNum(entry.tdee) ? 'manual' : tEst !== null ? 'estimated' : null,
    fatKg: fm, leanKg: lm, deficit, deficitSource,
  };
}

// Mesures de MG comparables : même méthode, et différente de « estimation
// personnelle » ou « autre » (dont la constance n'est pas garantie).
export function bfComparable(a, b) {
  if (!a || !b || !a.bfMethod || !b.bfMethod) return false;
  if (a.bfMethod !== b.bfMethod) return false;
  return a.bfMethod !== 'self' && a.bfMethod !== 'other';
}

// Retrouve l'entrée pesée la plus proche d'une date cible dans une tolérance
export function nearestWeighIn(entries, target, toleranceDays) {
  let best = null;
  let bestGap = Infinity;
  for (const e of entries) {
    if (!isNum(e.weight)) continue;
    const gap = Math.abs(daysBetween(e.date, target));
    if (gap <= toleranceDays && (gap < bestGap || (gap === bestGap && e.date < best.date))) {
      best = e; bestGap = gap;
    }
  }
  return best;
}

// ------------------------------------------------------ Contrôles -------
// Renvoie une liste d'avertissements (texte) pour une entrée, par rapport à
// l'historique. Ne bloque jamais la saisie.
export function checkEntry(entry, entries) {
  const w = [];
  if (isNum(entry.weight) && (entry.weight < 30 || entry.weight > 300)) w.push('Poids hors de la plage plausible (30–300 kg).');
  if (!isNum(entry.weight) && isNum(entry.bodyFat)) w.push('Masse grasse sans poids : la masse grasse en kg ne pourra pas être calculée.');
  if (isNum(entry.tdee) && (entry.tdee < 800 || entry.tdee > 8000)) w.push('TDEE inhabituel (800–8 000 kcal).');
  if (isNum(entry.deficit) && (entry.deficit < -4000 || entry.deficit > 4000)) w.push('Déficit inhabituel (−4 000 à 4 000 kcal).');
  if (isNum(entry.bodyFat) && (entry.bodyFat < 2 || entry.bodyFat > 70)) w.push('Masse grasse hors de la plage plausible (2–70 %).');
  if (isNum(entry.bodyFat) && !entry.bfMethod) w.push('Méthode de mesure de la masse grasse non renseignée.');
  if (isNum(entry.calories) && (entry.calories < 0 || entry.calories > 10000)) w.push('Apport calorique inhabituel (0–10 000 kcal).');
  if (isNum(entry.protein) && (entry.protein < 0 || entry.protein > 600)) w.push('Apport protéique inhabituel (0–600 g).');
  if (isNum(entry.waist) && (entry.waist < 40 || entry.waist > 250)) w.push('Tour de taille hors de la plage plausible (40–250 cm).');
  if (isNum(entry.steps) && (entry.steps < 0 || entry.steps > 150000)) w.push('Nombre de pas inhabituel.');
  if (isNum(entry.protein) && isNum(entry.calories) && entry.protein * 4 > entry.calories * 1.05) {
    w.push('Les protéines (4 kcal/g) dépassent l’apport calorique total.');
  }
  const others = sortEntries(entries.filter((e) => e.date !== entry.date && isNum(e.weight)));
  const prev = [...others].reverse().find((e) => e.date < entry.date);
  if (prev && isNum(entry.weight)) {
    const days = daysBetween(prev.date, entry.date);
    const diff = entry.weight - prev.weight;
    if (Math.abs(diff) > Math.max(2.5, days * 1.0)) {
      w.push(`Variation de ${fmtSigned(diff, 1)} kg en ${days} jour(s) depuis le ${frDate(prev.date)} : vérifie la saisie.`);
    }
    const prevBF = [...others].reverse().find((e) => e.date < entry.date && isNum(e.bodyFat));
    if (prevBF && isNum(entry.bodyFat)) {
      const d2 = daysBetween(prevBF.date, entry.date);
      const dbf = entry.bodyFat - prevBF.bodyFat;
      if (prevBF.bfMethod !== entry.bfMethod) {
        w.push(`Méthode de MG différente de la mesure du ${frDate(prevBF.date)} : les valeurs ne sont pas directement comparables.`);
      } else if (Math.abs(dbf) > Math.max(2, d2 * 0.15)) {
        w.push(`Variation de MG de ${fmtSigned(dbf, 1)} points en ${d2} jour(s) : peu plausible physiologiquement.`);
      }
    }
  }
  if (entry.date && entry.date > todayISO()) w.push('La date est dans le futur.');
  return w;
}

// ------------------------------------------------------ Formatage -------
export function fmt(v, d = 1) {
  if (!isNum(v)) return '—';
  return v.toLocaleString('fr-FR', { minimumFractionDigits: d, maximumFractionDigits: d });
}

export function fmtSigned(v, d = 1) {
  if (!isNum(v)) return '—';
  const s = fmt(Math.abs(v), d);
  if (Math.abs(v) < 0.5 * Math.pow(10, -d)) return fmt(0, d);
  return (v > 0 ? '+' : '−') + s;
}

export function frDate(s, opts) {
  if (!s) return '—';
  const [y, m, d] = s.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.toLocaleDateString('fr-FR', opts || { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'UTC' });
}
