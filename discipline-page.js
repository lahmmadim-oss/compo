// Pages « Discipline & statistiques » : tableau de bord, calendrier, détail
// d'une journée (score expliqué), saisie, gestion des statistiques.
// Toutes les données restent dans IndexedDB (magasin « stats »).
import { db } from './db.js';
import { isNum, fmt, frDate, todayISO, addDays, weekStart, monthStart, monthEnd, isValidISODate, sortEntries } from './calc.js';
import { activePlan, planEnergyAt, buildPlanGoals } from './model.js';
import * as D from './discipline.js';
import { lineChart } from './charts.js';
import {
  state, $, $$, esc, num, inVal, ICON, section, segmented, stat, row, ring, lazyChart, drawOpenLazyCharts,
  dialog, confirmDialog, toast, setTopbar, gearAction, render, saveSettings, reloadEntries,
} from './app.js';

const ICON_D = {
  target: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="12" r="4.5"/><circle cx="12" cy="12" r="0.8"/></svg>',
  list: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 6h11M9 12h11M9 18h11M4.5 6h.01M4.5 12h.01M4.5 18h.01"/></svg>',
  left: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 6l-6 6 6 6"/></svg>',
  right: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 6l6 6-6 6"/></svg>',
};
const statsAction = `<a class="icon-btn" href="#dstats" aria-label="Gérer les statistiques">${ICON_D.list}</a>`;
const s100 = (v) => (isNum(v) ? fmt(v, v >= 99.95 || Number.isInteger(Math.round(v * 10) / 10) ? 0 : 1) : '—');
const pct = (v) => (isNum(v) ? `${s100(v)}<small> /100</small>` : '<span class="muted">—</span>');
const disc = () => state.settings.discipline;

// ------------------------------------------------------------- Modèle ----
const weightAt = (date) => state.model.weightAt(date);

function context() {
  const plan = activePlan(state.settings);
  return {
    planKcalAt: (date) => {
      if (plan.energyMode === 'intake') return isNum(plan.kcal) ? plan.kcal : null;
      const w = weightAt(date);
      if (!isNum(w) || !isNum(plan.deficit)) return null;
      return planEnergyAt(state.settings, plan, w).kcal;
    },
    planProtein: isNum(plan.protein) ? plan.protein : null,
  };
}

// Modèle mémorisé : recalculé seulement si les données, les statistiques,
// le plan ou la date changent (navigation plus rapide).
let memo = { key: null, model: null, stats: null, records: null, entries: null };
export function discModel(records = state.stats) {
  const today = todayISO();
  if (records !== state.stats) return D.buildDiscipline({ discipline: disc(), records, entries: state.entries, today, ...context() });
  const key = today + JSON.stringify(disc()) + JSON.stringify(activePlan(state.settings));
  if (memo.key === key && memo.records === records && memo.entries === state.entries) return memo.model;
  const model = D.buildDiscipline({ discipline: disc(), records, entries: state.entries, today, ...context() });
  memo = { key, model, records, entries: state.entries };
  return model;
}
const countsTxt = (c) => `${c.planned} prévu${c.planned > 1 ? 's' : ''} · ${c.done} réalisé${c.done > 1 ? 's' : ''} · ${c.missed} manqué${c.missed > 1 ? 's' : ''}${c.pending ? ` · ${c.pending} en cours` : ''}`;
const hasProgram = (m) => m.stats.some((s) => s.schedule.mode !== 'optional');

function goalProgress() {
  try {
    const g = state.model.latest ? buildPlanGoals(state.model) : [];
    const first = g.find((x) => isNum(x.progress));
    return first ? Math.max(0, Math.min(100, first.progress)) : null;
  } catch (e) { return null; }
}

// Dernière valeur et taux de réussite d'une statistique (30 j)
function statSummary(m, s) {
  if (s.source === 'streak') return { last: { value: m.streak.current, date: m.ctx.today }, rate: null };
  if (s.source === 'goal') return { last: { value: goalProgress(), date: m.ctx.today }, rate: null };
  const today = m.ctx.today;
  let last = null; let earned = 0; let max = 0; let n = 0;
  const from = addDays(today, -29);
  const visit = (date) => {
    const it = D.evaluate(s, date, m.ctx);
    if (!last && !D.isEmptyValue(it.value) && !(s.source === 'weighIns' && it.status === 'excluded')) last = { value: it.value, date };
    if (date >= from && it.status === 'scored') { earned += it.earned; max += it.max; n++; }
  };
  if (s.frequency === 'daily') for (let d = today, i = 0; i < 400; i++, d = addDays(d, -1)) visit(d);
  else if (s.frequency === 'weekly') for (let d = weekStart(today), i = 0; i < 60; i++, d = addDays(d, -7)) visit(d);
  else for (let d = monthStart(today), i = 0; i < 24; i++, d = monthStart(addDays(d, -1))) visit(d);
  return { last, rate: max ? (earned / max) * 100 : null, n };
}

const bin = (score) => (!isNum(score) ? 0 : score < 40 ? 1 : score < 60 ? 2 : score < 80 ? 3 : 4);
const shortDate = (d) => frDate(d, { day: 'numeric', month: 'short', timeZone: 'UTC' });
const longDate = (d) => frDate(d, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
const monthName = (d) => frDate(d, { month: 'long', year: 'numeric', timeZone: 'UTC' });

function scoreRing(score, size = 92) {
  return `<div class="score-ring" data-size="${size}">${ring(isNum(score) ? score : 0, size)}<span>${isNum(score) ? s100(score) : '—'}${isNum(score) ? '<small>/100</small>' : ''}</span></div>`;
}

function confidence(n) {
  if (n === 0) return '';
  if (n < 3) return `<span class="tag tag-warn">Indicatif : ${n} indicateur${n > 1 ? 's' : ''} seulement</span>`;
  return `<span class="tag">${n} indicateurs</span>`;
}

// -------------------------------------------------- Tableau de bord -----
export function renderDiscipline(root) {
  setTopbar({ title: 'Discipline', actions: statsAction + gearAction });
  const m = discModel();
  const today = m.ctx.today;
  const t = m.day(today);
  const cur = t.score !== null ? t : m.current;
  const active = m.stats;
  const scored = active.filter((s) => s.scoring !== 'none' && s.goal.kind !== 'none');
  const hasToday = m.ctx.records.has(today);

  const hero = `<div class="card disc-hero">
    <div class="disc-hero-top">
      ${scoreRing(cur ? cur.score : null)}
      <div class="disc-hero-text">
        <span class="label">${cur ? (cur.date === today ? 'Score du jour' : `Dernier score · ${shortDate(cur.date)}`) : 'Score de discipline'}</span>
        ${cur ? `<b>${s100(cur.score)} / 100</b>
          <span class="muted small">${fmt(cur.earned, 0)} / ${fmt(cur.max, 0)} points · ${countsTxt(cur.counts)}</span>
          ${heroDelta(m, cur)}
          ${confidence(cur.n)}`
        : `<b>Pas encore de score</b><span class="muted small">${t.counts.pending ? `${countsTxt(t.counts)} : la journée est en cours, rien n’est encore pénalisé.` : 'Renseigne au moins une statistique qui a un objectif. Une statistique facultative non renseignée n’enlève jamais de points.'}</span>`}
        ${cur && cur.date !== today && t.counts.planned ? `<span class="muted small">Aujourd’hui : ${countsTxt(t.counts)}</span>` : ''}
      </div>
    </div>
    <div class="disc-hero-actions">
      <a class="btn btn-primary" href="#dedit/${today}">${hasToday ? 'Modifier ma journée' : 'Saisir ma journée'}</a>
      ${cur ? `<a class="btn btn-ghost" href="#dday/${cur.date}">Voir le détail</a>` : ''}
    </div>
  </div>`;

  const wk = m.week(today);
  const c7 = m.countsOver(7);
  const tiles = `${hasProgram(m) ? '' : '<div class="banner">Aucune habitude n’est encore programmée : seules les statistiques renseignées comptent. Choisis pour chacune ses jours ou sa fréquence dans <a class="link" href="#dstats">Statistiques</a>.</div>'}
  <div class="stat-grid">
    ${stat('Moyenne 7 jours', pct(m.avg7.value), m.avg7.n ? `${m.avg7.n} jour${m.avg7.n > 1 ? 's' : ''} suivi${m.avg7.n > 1 ? 's' : ''}` : 'aucun jour suivi')}
    ${stat('Moyenne 30 jours', pct(m.avg30.value), m.avg30.n ? `${m.avg30.n} jours suivis` : 'aucun jour suivi')}
    ${stat('Score de la semaine', pct(wk.score), wk.counts.planned ? `${wk.counts.done}/${wk.counts.planned - wk.counts.pending} réalisés${wk.counts.pending ? ` · ${wk.counts.pending} en cours` : ''}` : 'aucun objectif prévu', `#dday/${today}`)}
    ${stat('Objectifs sur 7 jours', c7.planned ? `${c7.done}<small> / ${c7.planned - c7.pending}</small>` : '<span class="muted">—</span>', c7.planned ? `réalisés · ${c7.missed} manqué${c7.missed > 1 ? 's' : ''}` : 'aucun objectif prévu')}
    ${stat('Meilleure série', m.streak.best ? `${m.streak.best}<small> j</small>` : '<span class="muted">—</span>', m.streak.best ? `en cours : ${m.streak.current} j · seuil ${m.threshold}` : `seuil : ${m.threshold}/100`)}
    ${stat('Statistiques suivies', `${active.length}`, `${scored.length} dans le score`, '#dstats')}
    ${stat('Meilleur score', m.best ? pct(m.best.score) : '<span class="muted">—</span>', m.best ? shortDate(m.best.date) : '', m.best ? `#dday/${m.best.date}` : null)}
    ${stat('Jours suivis', `${m.trackedDays}`, m.avgAll.n ? `moyenne ${s100(m.avgAll.value)}/100` : '')}
  </div>`;

  root.innerHTML = `${hero}${tiles}
    ${section({ id: 'disc:calendar', title: 'Calendrier', summary: monthName(state.dMonth || monthStart(today)), open: true, body: '<div id="disc-cal"></div>' })}
    ${section({ id: 'disc:trend', title: 'Évolution du score', summary: m.avg30.n ? `moy. 30 j ${s100(m.avg30.value)}` : '', body: trendBody(m) })}
    ${section({ id: 'disc:periods', title: 'Scores hebdomadaires et mensuels', summary: (() => { const w = m.week(today); return w.score !== null ? `semaine ${s100(w.score)}` : ''; })(), body: '<div id="disc-periods"></div>' })}
    ${section({ id: 'disc:categories', title: 'Progression par catégorie', summary: `${m.categories.filter((c) => c.score !== null).length} catégorie(s) notée(s)`, body: categoriesBody(m) })}
    ${section({ id: 'disc:stats', title: 'Mes statistiques', summary: `${active.filter((s) => s.visible).length} affichée(s)`, body: statsBody(m) })}
    ${active.some((s) => s.category === 'body') ? section({ id: 'disc:body', title: 'Composition corporelle', summary: state.model.latest ? `${fmt(state.model.latest.weight)} kg` : '', body: bodyBody(m) }) : ''}
    ${section({ id: 'disc:how', title: 'Comment le score est calculé', body: howBody(m) })}`;

  renderCalendar($('#disc-cal', root), m);
  renderPeriods($('#disc-periods', root), m);
  $$('[data-dperiod]', root).forEach((b) => b.addEventListener('click', () => { state.dPeriod = b.dataset.dperiod; state.open['disc:trend'] = true; render(false); }));
  drawOpenLazyCharts(root);
}

function heroDelta(m, cur) {
  const prev = m.prevScored(cur.date);
  if (!prev) return '';
  const d = cur.score - prev.score;
  return `<a class="link small" href="#dday/${cur.date}">${Math.abs(d) < 0.05 ? 'Stable' : `${d > 0 ? '+' : '−'}${s100(Math.abs(d))} pts`} par rapport au ${shortDate(prev.date)} · pourquoi ?</a>`;
}

function trendBody(m) {
  const per = state.dPeriod || '90';
  const chips = [['30', '30 j'], ['90', '90 j'], ['365', '1 an'], ['all', 'Tout']].map(([k, v]) => `<button type="button" class="chip ${per === k ? 'on' : ''}" data-dperiod="${k}">${v}</button>`).join('');
  return `<div class="chips">${chips}</div>${lazyChart('disc-trend', (c) => {
    const from = per === 'all' ? null : addDays(m.ctx.today, -(Number(per) - 1));
    const pts = m.scoredDays.filter((d) => !from || d.date >= from).map((d) => ({ date: d.date, value: d.score }));
    const avg = [];
    for (const d of m.scoredDays) {
      if (from && d.date < from) continue;
      const w = m.scoredDays.filter((x) => x.date <= d.date && x.date > addDays(d.date, -7));
      avg.push({ date: d.date, value: w.reduce((a, x) => a + x.score, 0) / w.length });
    }
    const thr = pts.length ? [{ date: pts[0].date, value: m.threshold }, { date: pts[pts.length - 1].date, value: m.threshold }] : [];
    lineChart(c, { unit: '/100', decimals: 0, height: 200, yMin: 0, yMax: 100, emptyText: 'Aucun jour noté pour cette période.', series: [
      { name: 'Score du jour', color: 'var(--c1)', kind: 'dots', shape: 'circle', points: pts },
      { name: 'Moyenne 7 j', color: 'var(--c2)', kind: 'line', points: avg },
      { name: `Seuil ${m.threshold}`, color: 'var(--c-plan)', kind: 'line', dash: '4 4', points: thr },
    ] });
  })}<p class="muted small">Moyenne glissante calculée sur les jours suivis des 7 derniers jours. Les jours sans donnée ne sont pas comptés comme 0.</p>`;
}

function renderCalendar(box, m) {
  const today = m.ctx.today;
  const ms = state.dMonth || monthStart(today);
  const me = monthEnd(ms);
  const lead = D.weekdayIndex(ms);
  const cells = [];
  for (let i = 0; i < lead; i++) cells.push('<span class="cal-day pad"></span>');
  for (let d = ms; d <= me; d = addDays(d, 1)) {
    const n = Number(d.slice(8));
    if (d > today) { cells.push(`<span class="cal-day future"><b>${n}</b></span>`); continue; }
    const day = m.day(d);
    cells.push(`<a class="cal-day h${bin(day.score)}${d === today ? ' today' : ''}" href="#dday/${d}" aria-label="${longDate(d)} : ${day.score !== null ? s100(day.score) + ' sur 100' : 'non suivi'}"><b>${n}</b><small>${day.score !== null ? s100(day.score) : ''}</small></a>`);
  }
  const mo = m.month(ms);
  const prevOk = ms > (m.days[0] ? monthStart(m.days[0].date) : ms);
  const nextOk = ms < monthStart(today);
  box.innerHTML = `<div class="cal-head">
      <button type="button" class="icon-btn sm" data-cal="-1" ${prevOk ? '' : 'disabled'} aria-label="Mois précédent">${ICON_D.left}</button>
      <b>${monthName(ms)}</b>
      <button type="button" class="icon-btn sm" data-cal="1" ${nextOk ? '' : 'disabled'} aria-label="Mois suivant">${ICON_D.right}</button>
    </div>
    <div class="cal-grid">${D.WEEKDAYS.map((w) => `<span class="cal-wd">${w.slice(0, 1)}</span>`).join('')}${cells.join('')}</div>
    <div class="cal-legend"><span><i class="h0"></i>non suivi</span><span><i class="h1"></i>&lt; 40</span><span><i class="h2"></i>40–59</span><span><i class="h3"></i>60–79</span><span><i class="h4"></i>≥ 80</span></div>
    <div class="lrow"><span class="lrow-label">Score du mois<small>${mo.trackedDays} jour(s) suivi(s) · ${mo.n} indicateur(s) noté(s)</small></span><span class="lrow-value">${pct(mo.score)}</span></div>`;
  $$('[data-cal]', box).forEach((b) => b.addEventListener('click', () => {
    const cur = state.dMonth || monthStart(today);
    state.dMonth = b.dataset.cal === '1' ? addDays(monthEnd(cur), 1) : monthStart(addDays(cur, -1));
    state.open['disc:calendar'] = true;
    renderCalendar(box, m);
    const sum = box.closest('.sect').querySelector('.sect-sum'); if (sum) sum.textContent = monthName(state.dMonth);
  }));
}

function periodRow(label, sub, agg, href) {
  const w = isNum(agg.score) ? agg.score : 0;
  return `<${href ? `a href="${href}"` : 'div'} class="prow">
    <span class="prow-label">${label}<small>${sub}</small></span>
    <span class="prow-bar"><span class="bar"><span data-w="${w}"></span></span></span>
    <span class="prow-val">${isNum(agg.score) ? s100(agg.score) : '—'}</span>
  </${href ? 'a' : 'div'}>`;
}

function renderPeriods(box, m) {
  const kind = state.dSeg || 'week';
  const today = m.ctx.today;
  let rows = '';
  if (kind === 'week') {
    for (let i = 0, ws = weekStart(today); i < 8; i++, ws = addDays(ws, -7)) {
      const w = m.week(ws);
      const wk = w.weekItems.filter((x) => x.status === 'scored').length;
      rows += periodRow(`Sem. du ${shortDate(ws)}`, `${w.trackedDays}/${w.days.length} j suivis${wk ? ` · ${wk} stat. hebdo` : ''}`, w, `#dday/${ws}`);
    }
  } else {
    for (let i = 0, ms = monthStart(today); i < 6; i++, ms = monthStart(addDays(ms, -1))) {
      const mo = m.month(ms);
      rows += periodRow(monthName(ms), `${mo.trackedDays} j suivis · ${mo.n} notes`, mo, null);
    }
  }
  box.innerHTML = `${segmented('dper', [['week', 'Semaines'], ['month', 'Mois']], kind, 'data-dseg')}<div class="prows">${rows}</div>
    <p class="muted small">Score de période = points obtenus ÷ points possibles de tous les indicateurs renseignés de la période (quotidiens${m.weekly.length ? ', hebdomadaires' : ''}${m.monthly.length ? ', mensuels' : ''}).</p>`;
  $$('[data-w]', box).forEach((e) => { e.style.width = Math.max(0, Math.min(100, Number(e.dataset.w))) + '%'; });
  $$('[data-dseg]', box).forEach((b) => b.addEventListener('click', () => { state.dSeg = b.dataset.dseg; renderPeriods(box, m); }));
}

function categoriesBody(m) {
  if (!m.categories.length) return '<p class="muted">Aucune statistique suivie.</p>';
  return m.categories.map((c) => {
    const delta = isNum(c.score) && isNum(c.prev) ? c.score - c.prev : null;
    return `<div class="mini-goal">
      <div class="mini-goal-head"><b>${esc(c.name)}</b><span>${isNum(c.score) ? `${s100(c.score)}/100` : '<span class="muted">non noté</span>'}${isNum(delta) ? ` <span class="delta ${Math.abs(delta) < 0.5 ? 'flat' : delta > 0 ? 'down' : 'up'}">${delta > 0 ? '+' : '−'}${fmt(Math.abs(delta), 0)}</span>` : ''}</span></div>
      <div class="bar"><span data-w="${isNum(c.score) ? c.score : 0}"></span></div>
      <span class="muted small">${c.stats} statistique(s) · ${c.n} note(s) sur 30 jours${isNum(c.prev) ? ` · 30 j précédents : ${s100(c.prev)}` : ''}</span>
    </div>`;
  }).join('');
}

function statsBody(m) {
  const vis = m.stats.filter((s) => s.visible);
  if (!vis.length) return '<p class="muted">Aucune statistique affichée.</p><a class="link" href="#dstats">Choisir les statistiques →</a>';
  return `${vis.map((s) => {
    const sm = statSummary(m, s);
    return `<a class="lrow lrow-link" href="#dstat/${encodeURIComponent(s.id)}"><span class="lrow-label"><span class="lrow-title">${esc(s.name)}</span><small>${D.formatGoal(s, D.goalOf(s, m.ctx.today, m.ctx))}${isNum(sm.rate) ? ` · réussite 30 j ${s100(sm.rate)} %` : ''}</small></span>
      <span class="lrow-value">${sm.last ? esc(D.formatValue(s, sm.last.value)) : '<span class="muted">—</span>'}${sm.last && sm.last.date !== m.ctx.today ? `<small>${shortDate(sm.last.date)}</small>` : ''}</span></a>`;
  }).join('')}<a class="link" href="#dstats">Personnaliser l’affichage →</a>`;
}

function bodyBody(m) {
  const mm = state.model;
  if (!mm.latest) return '<p class="muted">Aucune pesée.</p>';
  const lastBF = [...mm.sorted].reverse().find((e) => isNum(e.bodyFat));
  const lastWaist = [...mm.sorted].reverse().find((e) => isNum(e.waist));
  const gp = goalProgress();
  return `${row('Poids', `${fmt(mm.latest.weight)} kg`, shortDate(mm.latest.date))}
    ${lastBF ? row('Masse grasse', `${fmt(lastBF.bodyFat)} %`, shortDate(lastBF.date)) : ''}
    ${lastBF ? row('Masse grasse / maigre', `${fmt(lastBF.weight * lastBF.bodyFat / 100)} / ${fmt(lastBF.weight * (1 - lastBF.bodyFat / 100))} kg`) : ''}
    ${lastWaist ? row('Tour de taille', `${fmt(lastWaist.waist)} cm`, shortDate(lastWaist.date)) : ''}
    ${isNum(gp) ? row('Progression vers l’objectif', `${fmt(gp, 0)} %`, esc(activePlan(state.settings).name)) : ''}
    <a class="link" href="#home">Suivi corporel complet →</a>`;
}

function howBody(m) {
  const sc = m.stats.filter((s) => s.scoring !== 'none' && s.goal.kind !== 'none');
  const tot = sc.reduce((a, s) => a + D.maxPoints(s), 0);
  return `<ol class="how">
      <li>Chaque statistique avec un objectif rapporte jusqu’à <b>points × importance</b>.</li>
      <li><b>Programme</b> de chaque statistique : facultative, chaque jour, jours choisis ou N fois par semaine. Un changement de programme s’applique à partir de sa date, jamais aux jours passés.</li>
      <li><b>Prévue et réalisée</b> : tous ses points (ou une part, méthode proportionnelle). <b>Prévue et non réalisée</b> : 0 point, ce qui fait baisser le score.</li>
      <li><b>Prévue mais non renseignée</b> : comptée comme non réalisée une fois la journée terminée. <b>La journée en cours n’est jamais pénalisée</b> : elle reste « en cours ».</li>
      <li><b>Facultative non renseignée</b>, <b>non prévue ce jour-là</b> ou <b>sans objectif</b> : exclue, aucun effet. Une séance faite un jour non prévu est un bonus affiché, sans effet sur le score.</li>
      <li>« N fois par semaine » : compté dans le score de la <b>semaine</b> (atteint dès N séances, sinon au prorata à la fin de la semaine).</li>
      <li><b>Score = points obtenus ÷ points possibles des indicateurs comptés × 100</b> = 100 − la somme des pertes détaillées dans chaque journée.</li>
      <li>Série : jours suivis consécutifs avec un score ≥ ${m.threshold}. Un jour sans donnée est neutre.</li>
    </ol>
    <div class="wtable">${sc.map((s) => `<div class="wrow"><span>${esc(s.name)}<small>${D.FREQUENCIES[s.frequency].toLowerCase()} · ${D.SCORINGS[s.scoring].toLowerCase()}</small></span><span>${fmt(s.points, 0)}${s.importance !== 1 ? ` × ${fmt(s.importance, 1)}` : ''}</span><b>${tot ? fmt((D.maxPoints(s) / tot) * 100, 0) : 0} %</b></div>`).join('')}</div>
    <p class="muted small">Le pourcentage indique le poids maximal de chaque statistique lorsque toutes sont renseignées. Modifiable dans <a class="link" href="#dstats">Statistiques</a>.</p>`;
}

// ------------------------------------------------------- Journée --------
function itemRow(it) {
  const s = it.stat;
  const val = esc(D.formatValue(s, it.value));
  const tags = `${it.from === 'entry' ? '<span class="tag">suivi corporel</span>' : ''}${it.bonus ? '<span class="tag tag-ref">bonus</span>' : ''}`;
  const outTag = { done: '<span class="tag tag-ok">réalisé</span>', partial: '<span class="tag tag-warn">partiel</span>', missed: '<span class="tag tag-bad">manqué</span>' }[it.outcome] || '';
  if (it.times) {
    const v = `${it.value}/${it.target} séance${it.target > 1 ? 's' : ''} cette semaine`;
    if (it.status === 'pending') return `<div class="srow excl"><div class="srow-main"><b>${esc(s.name)}</b><small>${esc(v)} · <span class="tag">en cours</span></small><div class="bar"><span data-w="${(it.progress || 0) * 100}"></span></div></div><div class="srow-pts"><small>en cours</small></div></div>`;
    return `<div class="srow"><div class="srow-main"><b>${esc(s.name)}</b><small>${esc(v)} ${outTag}</small><div class="bar"><span data-w="${it.ratio * 100}"></span></div></div><div class="srow-pts"><b>${D.fmtPts(it.earned)}/${D.fmtPts(it.max)}</b><small>${fmt(it.ratio * 100, 0)} %</small></div></div>`;
  }
  if (it.status === 'scored') {
    return `<div class="srow"><div class="srow-main"><b>${esc(s.name)}</b><small>${it.unfilled ? esc(it.reason) : `${val} · objectif ${esc(D.formatGoal(s, it.goal))}`} ${outTag} ${tags}</small><div class="bar"><span data-w="${it.ratio * 100}"></span></div></div>
      <div class="srow-pts"><b>${D.fmtPts(it.earned)}/${D.fmtPts(it.max)}</b><small>${fmt(it.ratio * 100, 0)} %</small></div></div>`;
  }
  if (it.status === 'pending') {
    return `<div class="srow excl"><div class="srow-main"><b>${esc(s.name)}</b><small>${D.isEmptyValue(it.value) ? '' : `${val} · objectif ${esc(D.formatGoal(s, it.goal))} · `}${esc(it.reason)}</small>${isNum(it.progress) ? `<div class="bar"><span data-w="${it.progress * 100}"></span></div>` : ''}</div><div class="srow-pts"><small>en cours</small></div></div>`;
  }
  const label = it.status === 'info' ? 'sans score' : it.status === 'weekly' ? 'semaine' : 'exclu';
  return `<div class="srow excl"><div class="srow-main"><b>${esc(s.name)}</b><small>${it.status === 'info' ? val : esc(it.reason)}${it.status !== 'info' && !D.isEmptyValue(it.value) ? ` · ${val}` : ''} ${tags}</small></div><div class="srow-pts"><small>${label}</small></div></div>`;
}

function breakdown(agg, title) {
  const sc = agg.items.filter((i) => i.status === 'scored');
  const pend = agg.items.filter((i) => i.status === 'pending');
  const wk = agg.items.filter((i) => i.status === 'weekly');
  const ex = agg.items.filter((i) => i.status === 'excluded');
  const inf = agg.items.filter((i) => i.status === 'info' && !D.isEmptyValue(i.value));
  return `<div class="card">
    <h3>${title}</h3>
    ${sc.length ? sc.map(itemRow).join('') : '<p class="muted small">Aucun indicateur noté.</p>'}
    ${agg.score !== null ? `<div class="total-line">Total : <b>${D.fmtPts(agg.earned)} / ${D.fmtPts(agg.max)} pts</b> → ${D.fmtPts(agg.earned)} ÷ ${D.fmtPts(agg.max)} × 100 = <b>${s100(agg.score)}/100</b></div>` : '<div class="total-line">Pas encore de score : aucun indicateur renseigné et applicable.</div>'}
    ${pend.length ? `<h4>En cours (pas encore pénalisé)</h4>${pend.map(itemRow).join('')}` : ''}
    ${wk.length ? `<details class="excl-list"><summary>${wk.length} objectif(s) hebdomadaire(s) — comptés dans la semaine</summary>${wk.map(itemRow).join('')}</details>` : ''}
    ${ex.length ? `<details class="excl-list"><summary>${ex.length} exclu(s) du calcul</summary>${ex.map(itemRow).join('')}</details>` : ''}
    ${inf.length ? `<details class="excl-list"><summary>${inf.length} suivi(s) sans score</summary>${inf.map(itemRow).join('')}</details>` : ''}
  </div>`;
}

export function renderDday(root) {
  const date = isValidISODate(state.arg) ? state.arg : todayISO();
  const m = discModel();
  setTopbar({ title: 'Journée', back: { href: '#discipline', label: 'Discipline' }, actions: statsAction });
  const today = m.ctx.today;
  const day = m.day(date);
  const w = m.week(date);
  const mo = m.month(date);
  const regular = day.score !== null && day.score >= m.threshold;
  root.innerHTML = `
    <div class="day-nav">
      <a class="icon-btn sm" href="#dday/${addDays(date, -1)}" aria-label="Jour précédent">${ICON_D.left}</a>
      <b>${longDate(date)}</b>
      ${date < today ? `<a class="icon-btn sm" href="#dday/${addDays(date, 1)}" aria-label="Jour suivant">${ICON_D.right}</a>` : '<span class="icon-btn sm ghost"></span>'}
    </div>
    <div class="card disc-hero">
      <div class="disc-hero-top">${scoreRing(day.score)}
        <div class="disc-hero-text">
          <span class="label">Score du jour</span>
          <b>${day.score !== null ? `${s100(day.score)} / 100` : 'Pas encore de score'}</b>
          <span class="muted small">${day.score !== null ? `${D.fmtPts(day.earned)} / ${D.fmtPts(day.max)} points · ${regular ? 'journée régulière' : `sous le seuil de ${m.threshold}`}` : day.counts.pending ? 'Journée en cours : rien n’est encore pénalisé.' : 'Rien de compté ce jour : aucune pénalité.'}</span>
          ${day.counts.planned ? `<span class="muted small">${countsTxt(day.counts)}</span>` : ''}
          ${confidence(day.n)}
        </div>
      </div>
      <div class="disc-hero-actions">${date <= today ? `<a class="btn btn-primary" href="#dedit/${date}">${m.ctx.records.has(date) ? 'Modifier cette journée' : 'Saisir cette journée'}</a>` : ''}</div>
    </div>
    ${day.score !== null ? explainCard(day, m.prevScored(date)) : ''}
    ${breakdown(day, 'Détail du score')}
    ${section({ id: 'dday:week', title: `Semaine du ${shortDate(w.start)}`, summary: w.score !== null ? `${s100(w.score)}/100` : '—', open: !!w.weekItems.length, body: `
      ${row('Score de la semaine', pct(w.score), `${w.trackedDays} jour(s) suivi(s) · ${countsTxt(w.counts)}`)}
      ${row('Points', w.max ? `${D.fmtPts(w.earned)} / ${D.fmtPts(w.max)}` : '—')}
      ${w.weekItems.length ? `<h4>Objectifs de la semaine</h4>${w.weekItems.map(itemRow).join('')}` : ''}
      <div class="week-strip">${w.days.map((d) => `<a class="cal-day h${bin(d.score)}${d.date === date ? ' sel' : ''}" href="#dday/${d.date}"><b>${D.WEEKDAYS[D.weekdayIndex(d.date)].slice(0, 1)}</b><small>${d.score !== null ? s100(d.score) : ''}</small></a>`).join('')}</div>
      ${w.weekItems.some((i) => !i.times) ? `<a class="btn btn-ghost btn-block" href="#dedit/${date}">Saisir les statistiques de la semaine</a>` : ''}` })}
    ${section({ id: 'dday:month', title: monthName(date), summary: mo.score !== null ? `${s100(mo.score)}/100` : '—', body: `
      ${row('Score du mois', pct(mo.score), `${mo.trackedDays} jour(s) suivi(s)`)}
      ${row('Points', mo.max ? `${D.fmtPts(mo.earned)} / ${D.fmtPts(mo.max)}` : '—')}
      ${mo.monthItems.length ? `<h4>Statistiques mensuelles</h4>${mo.monthItems.map(itemRow).join('')}` : ''}` })}`;
}

// Pourquoi ce score : 100 − pertes, et ce qui a changé depuis le jour noté précédent
function explainCard(day, prev) {
  const ex = D.explain(day, prev);
  const lossRows = ex.losses.map((l) => `<div class="wrow"><span>${esc(l.item.name)}<small>${esc(l.item.unfilled ? 'prévu, non renseigné' : l.item.outcome === 'partial' ? `partiel : ${D.formatValue(l.item.stat, l.item.value)} pour ${D.formatGoal(l.item.stat, l.item.goal)}` : l.item.stat.type === 'bool' ? 'prévu, non réalisé' : `${D.formatValue(l.item.stat, l.item.value)} pour ${D.formatGoal(l.item.stat, l.item.goal)}`)}</small></span><span></span><b>−${s100(l.pts)}</b></div>`).join('');
  const lab = (i) => (!i ? 'absent' : i.status === 'scored' ? `${fmt(i.ratio * 100, 0)} %` : i.status === 'pending' ? 'en cours' : i.status === 'weekly' ? 'semaine' : 'exclu');
  const chRows = ex.changes.map((c) => `<div class="wrow"><span>${esc(c.name)}<small>${lab(c.before)} → ${lab(c.after)}</small></span><span></span><b class="${c.effect === 'down' ? 'bad' : 'good'}">${c.effect === 'down' ? '↓' : '↑'}</b></div>`).join('');
  return `<div class="card">
    <h3>Pourquoi ${s100(day.score)} ?</h3>
    ${ex.losses.length ? `<p class="muted small">100 − points perdus = ${s100(day.score)}. Chaque perte est rapportée au total des points comptés ce jour (${D.fmtPts(day.max)}).</p><div class="wtable">${lossRows}</div>` : '<p class="muted small">Aucun point perdu : tous les objectifs comptés sont atteints.</p>'}
    ${prev ? `<h4>Par rapport au ${shortDate(prev.date)} (${s100(prev.score)} → ${s100(day.score)}, ${ex.delta >= 0 ? '+' : '−'}${s100(Math.abs(ex.delta))})</h4>${chRows ? `<div class="wtable">${chRows}</div>` : '<p class="muted small">Mêmes résultats indicateur par indicateur.</p>'}` : ''}
  </div>`;
}

// -------------------------------------------------------- Saisie --------
// Calories, protéines et pas saisis ici sont écrits dans la journée du suivi
// corporel (une seule source : le déficit et les bilans les utilisent aussi).
const WRITE_TO_ENTRY = ['calories', 'protein', 'steps'];
function readOnlyReason(s, date) {
  if (s.source === 'fatKg' || s.source === 'leanKg' || s.source === 'weighIns') return 'calculé';
  if (s.source && D.ENTRY_SOURCES[s.source] && WRITE_TO_ENTRY.includes(s.source) && s.frequency === 'daily') return null;
  if (s.source && D.ENTRY_SOURCES[s.source]) {
    const e = state.entries.find((x) => x.date === date);
    if (e && isNum(e[D.ENTRY_SOURCES[s.source]])) return 'entry';
    if (s.category === 'body') return 'body';
  }
  return null;
}

function fieldFor(s, v, date, ctx) {
  const ro = readOnlyReason(s, date);
  const id = esc(s.id);
  const goal = D.goalOf(s, date, ctx);
  const sch = D.scheduleAt(s, date);
  const planned = sch.mode === 'every' || (sch.mode === 'days' && sch.days.includes(D.weekdayIndex(date)));
  const schTxt = sch.mode === 'optional' ? 'facultatif' : sch.mode === 'times' ? `${sch.times}×/semaine` : planned ? '<b>prévu ce jour</b>' : 'non prévu ce jour';
  const hint = `${s.goal.kind !== 'none' && s.scoring !== 'none' ? `Objectif ${esc(D.formatGoal(s, goal))} · ${schTxt}` : 'Suivi sans score'}`;
  const label = `<span>${esc(s.name)}${s.required ? ' <i class="req">obligatoire</i>' : ''}<small>${hint}</small></span>`;
  if (ro) {
    const val = D.evaluate(s, date, ctx).value;
    const note = ro === 'entry' ? `<a class="link small" href="#add/${date}">depuis ta pesée · modifier</a>` : ro === 'body' ? `<a class="link small" href="#add${state.entries.some((e) => e.date === date) ? '/' + date : ''}">saisir dans le suivi</a>` : '<span class="muted small">calculé</span>';
    return `<div class="frow">${label}<span class="frow-ro"><b>${esc(D.formatValue(s, val))}</b>${note}</span></div>`;
  }
  if (s.type === 'bool') {
    const cur = v === true ? '1' : v === false ? '0' : v === 'unplanned' ? 'u' : '';
    return `<div class="frow col">${label}<div class="segmented sm" data-bool="${id}">${[['', '—'], ['1', 'Fait'], ['0', 'Pas fait'], ['u', 'Non prévu']].map(([k, t]) => `<button type="button" data-v="${k}" class="${cur === k ? 'on' : ''}">${t}</button>`).join('')}</div></div>`;
  }
  if (s.type === 'scale') {
    return `<div class="frow col">${label}<div class="scale" data-scale="${id}">${Array.from({ length: 10 }, (_, i) => `<button type="button" data-v="${i + 1}" class="${v === i + 1 ? 'on' : ''}">${i + 1}</button>`).join('')}</div></div>`;
  }
  if (s.type === 'duration') {
    const h = isNum(v) ? Math.floor(v / 60) : ''; const mn = isNum(v) ? Math.round(v - Math.floor(v / 60) * 60) : '';
    return `<label class="frow">${label}<span class="frow-input dur"><input type="text" inputmode="numeric" data-dur-h="${id}" value="${h}" placeholder="0" aria-label="heures"><em>h</em><input type="text" inputmode="numeric" data-dur-m="${id}" value="${mn}" placeholder="00" aria-label="minutes"><em>min</em></span></label>`;
  }
  if (s.type === 'time') {
    return `<label class="frow">${label}<span class="frow-input"><input type="time" data-time="${id}" value="${isNum(v) ? D.fmtTime(v) : ''}"></span></label>`;
  }
  if (s.type === 'text') {
    return `<label class="frow col">${label}<textarea data-text="${id}" rows="2">${esc(v || '')}</textarea></label>`;
  }
  const u = s.type === 'percent' ? '%' : s.unit;
  return `<label class="frow">${label}<span class="frow-input"><input type="text" inputmode="${s.type === 'int' ? 'numeric' : 'decimal'}" data-num="${id}" value="${esc(inVal(v))}" placeholder="—">${u ? `<em>${esc(u)}</em>` : ''}</span></label>`;
}

function readEdit(root) {
  const out = {}; const errs = [];
  const sel = (a, id) => $(`[${a}="${CSS.escape(id)}"]`, root);
  for (const s of disc().stats.filter((x) => !x.archived)) {
    let v; let present = false;
    const b = sel('data-bool', s.id);
    if (b) { present = true; const on = $('button.on', b); const k = on ? on.dataset.v : ''; v = k === '1' ? true : k === '0' ? false : k === 'u' ? 'unplanned' : undefined; }
    const sc = sel('data-scale', s.id);
    if (sc) { present = true; const on = $('button.on', sc); v = on ? Number(on.dataset.v) : undefined; }
    const dh = sel('data-dur-h', s.id);
    if (dh) {
      present = true;
      const h = num(dh.value); const mn = num(sel('data-dur-m', s.id).value);
      if (Number.isNaN(h) || Number.isNaN(mn)) errs.push(`${s.name} : durée invalide.`);
      else v = h === null && mn === null ? undefined : (h || 0) * 60 + (mn || 0);
    }
    const tm = sel('data-time', s.id);
    if (tm) { present = true; v = tm.value ? Number(tm.value.slice(0, 2)) * 60 + Number(tm.value.slice(3, 5)) : undefined; }
    const tx = sel('data-text', s.id);
    if (tx) { present = true; v = tx.value.trim() || undefined; }
    const nu = sel('data-num', s.id);
    if (nu) {
      present = true;
      const n = num(nu.value);
      if (Number.isNaN(n)) errs.push(`${s.name} : valeur non numérique.`);
      else if (n !== null && s.type === 'int' && !Number.isInteger(n)) errs.push(`${s.name} : nombre entier attendu.`);
      else if (n !== null && s.type === 'percent' && (n < 0 || n > 1000)) errs.push(`${s.name} : pourcentage invalide.`);
      else if (n !== null && n < 0) errs.push(`${s.name} : valeur négative.`);
      else v = n === null ? undefined : n;
    }
    if (present) out[s.id] = v;
  }
  return { values: out, errs };
}

function editedRecords(date, values) {
  const recs = new Map(state.stats.map((r) => [r.key, { ...r, values: { ...(r.values || {}) } }]));
  for (const s of disc().stats) {
    if (!(s.id in values)) continue;
    const k = D.keyFor(s, date);
    const r = recs.get(k) || { key: k, values: {} };
    if (D.isEmptyValue(values[s.id])) delete r.values[s.id]; else r.values[s.id] = values[s.id];
    recs.set(k, r);
  }
  return recs;
}

export function renderDedit(root) {
  const date = isValidISODate(state.arg) ? state.arg : todayISO();
  const today = todayISO();
  setTopbar({ title: 'Saisie discipline', back: { href: `#dday/${date}`, label: 'Journée' } });
  const m = discModel();
  const active = disc().stats.filter((s) => !s.archived && !D.DISPLAY_ONLY.includes(s.source));
  const entry = state.entries.find((e) => e.date === date);
  const val = (s) => {
    if (WRITE_TO_ENTRY.includes(s.source) && entry && isNum(entry[s.source])) return entry[s.source];
    const r = m.ctx.records.get(D.keyFor(s, date)); return r && r.values ? r.values[s.id] : undefined;
  };
  const group = (title, list, foot = '') => (list.length ? `<div class="group"><div class="group-title">${title}</div>${list.map((s) => fieldFor(s, val(s), date, m.ctx)).join('')}${foot ? `<p class="group-foot">${foot}</p>` : ''}</div>` : '');
  const daily = active.filter((s) => s.frequency === 'daily');
  const byCat = Object.keys(D.CATEGORIES).map((c) => group(D.CATEGORIES[c], daily.filter((s) => s.category === c))).join('');
  const ws = weekStart(date);
  root.innerHTML = `<form id="disc-form" class="entry-form" novalidate>
    <div class="card weight-card">
      <label class="date-pill"><input id="d-date" type="date" value="${date}" max="${today}"></label>
      <span class="muted small">Ne renseigne que ce que tu veux suivre : un champ vide n’enlève aucun point.</span>
    </div>
    <div class="card live-score" id="live-score"></div>
    ${active.length ? '' : '<div class="card empty"><p>Aucune statistique suivie.</p><a class="btn btn-primary" href="#dlib">Ajouter des statistiques</a></div>'}
    ${byCat}
    ${group(`Semaine du ${shortDate(ws)} au ${shortDate(addDays(ws, 6))}`, active.filter((s) => s.frequency === 'weekly'), 'Valeur unique pour toute la semaine.')}
    ${group(monthName(date), active.filter((s) => s.frequency === 'monthly'), 'Valeur unique pour tout le mois.')}
    <div id="disc-errors" class="errors" hidden></div>
    <button type="submit" class="btn btn-primary btn-block btn-lg" id="d-save">Enregistrer</button>
    ${m.ctx.records.has(date) ? '<button type="button" class="btn btn-danger-ghost btn-block" id="d-clear">Effacer les saisies de ce jour</button>' : ''}
    <p class="muted small center">Calories, protéines et pas sont enregistrés dans ta journée du suivi corporel (une seule valeur, jamais en double). Poids et mensurations se saisissent dans le suivi.</p>
  </form>`;

  const form = $('#disc-form', root);
  const live = () => {
    const { values } = readEdit(root);
    const mm = discModel([...editedRecords(date, values).values()]);
    const d = mm.day(date); const w = mm.week(date);
    const req = active.filter((s) => s.required && s.frequency === 'daily' && D.isEmptyValue(D.evaluate(s, date, mm.ctx).value));
    $('#live-score').innerHTML = `<div class="live-row"><span>Score du jour</span><b>${d.score !== null ? `${s100(d.score)}<small>/100</small>` : '<span class="muted">pas encore de score</span>'}</b></div>
      <span class="muted small">${d.n} indicateur(s) noté(s)${d.score !== null ? ` · ${D.fmtPts(d.earned)}/${D.fmtPts(d.max)} pts` : ''}${w.score !== null ? ` · semaine ${s100(w.score)}/100` : ''}</span>
      ${req.length ? `<span class="tag tag-warn">À renseigner : ${req.map((s) => esc(s.name)).join(', ')}</span>` : ''}`;
  };
  $$('.segmented[data-bool] button, .scale button', root).forEach((b) => b.addEventListener('click', () => {
    const wasOn = b.classList.contains('on');
    $$('button', b.parentElement).forEach((x) => x.classList.remove('on'));
    if (!(wasOn && b.parentElement.classList.contains('scale'))) b.classList.add('on');
    live();
  }));
  form.addEventListener('input', live);
  $('#d-date', root).addEventListener('change', (e) => { if (isValidISODate(e.target.value) && e.target.value <= today) location.hash = '#dedit/' + e.target.value; });
  form.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const { values, errs } = readEdit(root);
    const box = $('#disc-errors');
    if (errs.length) { box.innerHTML = errs.map(esc).join('<br>'); box.hidden = false; return; }
    box.hidden = true;
    const now = new Date().toISOString();
    // 1) champs du suivi corporel → la journée (créée sans pesée si besoin)
    const toEntry = disc().stats.filter((s) => s.id in values && WRITE_TO_ENTRY.includes(s.source) && s.frequency === 'daily');
    if (toEntry.length) {
      const cur = state.entries.find((e) => e.date === date);
      const next = cur ? { ...cur } : { date, snapshot: { sex: state.settings.sex, age: state.settings.age, height: state.settings.height, multiplier: state.settings.multiplier }, createdAt: now };
      let changed = false;
      for (const s of toEntry) {
        const v = values[s.id];
        const old = next[s.source];
        if (D.isEmptyValue(v)) { if (old !== undefined) { delete next[s.source]; changed = true; } } else if (old !== v) { next[s.source] = v; changed = true; }
        values[s.id] = undefined; // jamais en double dans la fiche discipline
      }
      const meaningful = Object.keys(next).some((k) => !['date', 'snapshot', 'createdAt', 'updatedAt'].includes(k));
      if (changed) {
        next.updatedAt = now;
        try {
          if (cur && !meaningful) await db.remove(date);
          else if (meaningful) await (cur ? db.replace(date, next) : db.add(next));
        } catch (err) { toast('Erreur d’enregistrement : ' + err.message); return; }
        await reloadEntries();
      }
    }
    // 2) statistiques discipline → fiches jour / semaine / mois
    const recs = editedRecords(date, values);
    const keys = new Set(disc().stats.filter((s) => s.id in values).map((s) => D.keyFor(s, date)));
    for (const k of keys) {
      const r = recs.get(k);
      if (!r || !Object.keys(r.values).length) await db.removeStat(k);
      else await db.putStat({ key: k, values: r.values, updatedAt: now });
    }
    state.stats = await db.getStats();
    toast('Journée enregistrée');
    location.hash = '#dday/' + date;
  });
  const clr = $('#d-clear', root);
  if (clr) clr.addEventListener('click', async () => {
    if (!(await confirmDialog('Effacer cette journée ?', `<p>Les statistiques quotidiennes saisies le <b>${frDate(date)}</b> seront supprimées. Ta pesée et tes statistiques hebdomadaires/mensuelles ne sont pas concernées.</p>`, 'Effacer', true))) return;
    await db.removeStat(date);
    state.stats = await db.getStats();
    toast('Saisies effacées');
    location.hash = '#dday/' + date;
  });
  live();
  const focus = state.dFocus; state.dFocus = null;
  if (focus) {
    const g = $$('.group-title', root).find((t) => t.textContent === D.CATEGORIES[focus]);
    if (g) setTimeout(() => g.scrollIntoView({ block: 'start', behavior: 'smooth' }), 60);
  }
}

// ------------------------------------------- Gestion des statistiques ---
function statSub(s, total) {
  const parts = [D.TYPES[s.type], D.FREQUENCIES[s.frequency].toLowerCase()];
  if (s.scoring !== 'none' && s.goal.kind !== 'none') {
    parts.push(D.formatGoal(s, s.goal));
    parts.push(D.scheduleLabel(s.schedule).toLowerCase());
    parts.push(`${fmt(D.maxPoints(s), Number.isInteger(D.maxPoints(s)) ? 0 : 1)} pts${total ? ` (${fmt((D.maxPoints(s) / total) * 100, 0)} %)` : ''}`);
  } else parts.push('sans score');
  return parts.join(' · ');
}

export function renderDstats(root) {
  setTopbar({ title: 'Statistiques', back: { href: '#discipline', label: 'Discipline' } });
  const d = disc();
  const active = d.stats.filter((s) => !s.archived);
  const archived = d.stats.filter((s) => s.archived);
  const total = active.filter((s) => s.scoring !== 'none' && s.goal.kind !== 'none').reduce((a, s) => a + D.maxPoints(s), 0);
  const cats = Object.keys(D.CATEGORIES).filter((c) => active.some((s) => s.category === c));
  root.innerHTML = `
    <div class="btn-row">
      <a class="btn btn-tinted" href="#dlib">${ICON.plus}Bibliothèque</a>
      <a class="btn btn-tinted" href="#dstat/new">${ICON.plus}Personnalisée</a>
    </div>
    <div class="group">
      <div class="group-title">Régularité</div>
      <label class="frow"><span>Seuil d’une journée régulière<small>utilisé pour les séries</small></span><span class="frow-input"><input type="text" inputmode="numeric" id="d-thr" value="${d.threshold}"><em>/100</em></span></label>
    </div>
    ${cats.map((c) => `<div class="group"><div class="group-title">${D.CATEGORIES[c]}</div>
      ${active.filter((s) => s.category === c).map((s) => `<a class="frow link-row-btn" href="#dstat/${encodeURIComponent(s.id)}"><span>${esc(s.name)}${s.visible ? '' : ' <i class="tag">masquée</i>'}${s.required ? ' <i class="tag tag-ref">obligatoire</i>' : ''}<small>${esc(statSub(s, total))}</small></span>${ICON.chevron}</a>`).join('')}
    </div>`).join('')}
    ${active.length ? '' : '<div class="card empty"><p>Aucune statistique suivie. Commence avec quelques statistiques de la bibliothèque.</p></div>'}
    <p class="muted small">Le pourcentage est le poids maximal de chaque statistique dans le score quand tout est renseigné (total ${fmt(total, 0)} points). Une statistique non renseignée est retirée du calcul : le score est toujours ramené sur 100.</p>
    ${archived.length ? section({ id: 'dstats:archived', title: 'Statistiques retirées', summary: String(archived.length), body: archived.map((s) => `<div class="hist-row"><div><b>${esc(s.name)}</b><div class="muted small">${D.CATEGORIES[s.category]} · valeurs conservées</div></div><div class="btn-row sm"><button type="button" class="btn btn-ghost sm" data-unarch="${esc(s.id)}">Restaurer</button><button type="button" class="btn btn-danger-ghost sm" data-purge="${esc(s.id)}">Supprimer</button></div></div>`).join('') }) : ''}`;
  $('#d-thr', root).addEventListener('change', async (e) => {
    const v = num(e.target.value);
    if (!isNum(v) || v < 0 || v > 100) { toast('Seuil entre 0 et 100'); e.target.value = d.threshold; return; }
    d.threshold = v; await saveSettings(); toast('Seuil enregistré');
  });
  $$('[data-unarch]', root).forEach((b) => b.addEventListener('click', async () => {
    const s = d.stats.find((x) => x.id === b.dataset.unarch); s.archived = false; await saveSettings(); render(false); toast('Statistique restaurée');
  }));
  $$('[data-purge]', root).forEach((b) => b.addEventListener('click', () => purgeStat(b.dataset.purge)));
}

async function purgeStat(id) {
  const d = disc();
  const s = d.stats.find((x) => x.id === id);
  const ok = await confirmDialog('Supprimer définitivement ?', `<p>« ${esc(s.name)} » et <b>toutes ses valeurs saisies</b> seront supprimés. Les autres statistiques et ton suivi corporel ne sont pas concernés.</p><p class="muted">« Retirer » la conserve sans l’afficher.</p>`, 'Supprimer', true);
  if (!ok) return;
  const changed = [];
  for (const r of state.stats) if (r.values && id in r.values) { const v = { ...r.values }; delete v[id]; changed.push({ ...r, values: v }); }
  for (const r of changed) { if (Object.keys(r.values).length) await db.putStat(r); else await db.removeStat(r.key); }
  d.stats = d.stats.filter((x) => x.id !== id);
  await saveSettings();
  state.stats = await db.getStats();
  toast('Statistique supprimée');
  if (state.page === 'dstat') location.hash = '#dstats'; else render(false);
}

export function renderDlib(root) {
  setTopbar({ title: 'Bibliothèque', back: { href: '#dstats', label: 'Statistiques' } });
  const d = disc();
  root.innerHTML = `<p class="muted small">Ajoute des statistiques au fil de tes besoins. Tu peux ensuite les renommer et changer leurs objectifs, points et méthode. Celles marquées « suivi » sont lues dans ton suivi corporel.</p>
    ${Object.keys(D.CATEGORIES).filter((c) => D.LIBRARY.some((t) => t.category === c)).map((c) => `<div class="group"><div class="group-title">${D.CATEGORIES[c]}</div>
      ${D.LIBRARY.filter((t) => t.category === c).map((t) => {
        const ex = d.stats.find((s) => s.id === 'lib:' + t.key);
        const btn = !ex ? `<button type="button" class="btn btn-ghost sm" data-add="${t.key}">Ajouter</button>` : ex.archived ? `<button type="button" class="btn btn-ghost sm" data-add="${t.key}">Restaurer</button>` : '<span class="tag tag-ref">Ajoutée</span>';
        const fake = D.normalizeStat({ ...t, id: 'x' });
        return `<div class="frow"><span>${esc(t.name)}${t.source ? ' <i class="tag">suivi</i>' : ''}<small>${esc(statSub(fake, 0))}${t.hint ? ' — ' + esc(t.hint) : ''}</small></span>${btn}</div>`;
      }).join('')}</div>`).join('')}
    <a class="btn btn-tinted btn-block" href="#dstat/new">${ICON.plus}Créer une statistique personnalisée</a>`;
  $$('[data-add]', root).forEach((b) => b.addEventListener('click', async () => {
    const t = D.LIBRARY.find((x) => x.key === b.dataset.add);
    const ex = d.stats.find((s) => s.id === 'lib:' + t.key);
    if (ex) ex.archived = false; else d.stats.push(D.statFromTemplate(t));
    await saveSettings();
    render(false);
    toast(`« ${t.name} » ajoutée`);
  }));
}

// ------------------------------------------------- Éditeur de statistique
function goalInput(s, key, v, label) {
  if (s.type === 'duration') {
    const h = isNum(v) ? Math.floor(v / 60) : ''; const mn = isNum(v) ? Math.round(v - Math.floor(v / 60) * 60) : '';
    return `<label class="frow"><span>${label}</span><span class="frow-input dur"><input type="text" inputmode="numeric" data-g="${key}-h" value="${h}" placeholder="0"><em>h</em><input type="text" inputmode="numeric" data-g="${key}-m" value="${mn}" placeholder="00"><em>min</em></span></label>`;
  }
  if (s.type === 'time') return `<label class="frow"><span>${label}</span><span class="frow-input"><input type="time" data-g="${key}-t" value="${isNum(v) ? D.fmtTime(v) : ''}"></span></label>`;
  const u = s.type === 'percent' ? '%' : s.type === 'scale' ? '/10' : s.unit;
  return `<label class="frow"><span>${label}</span><span class="frow-input"><input type="text" inputmode="decimal" data-g="${key}" value="${esc(inVal(v))}" placeholder="—">${u ? `<em>${esc(u)}</em>` : ''}</span></label>`;
}

function readGoal(root, s, key) {
  if (s.type === 'duration') {
    const h = num($(`[data-g="${key}-h"]`, root)?.value); const m = num($(`[data-g="${key}-m"]`, root)?.value);
    if (Number.isNaN(h) || Number.isNaN(m)) return NaN;
    return h === null && m === null ? null : (h || 0) * 60 + (m || 0);
  }
  if (s.type === 'time') { const t = $(`[data-g="${key}-t"]`, root)?.value; return t ? Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5)) : null; }
  const el = $(`[data-g="${key}"]`, root);
  return el ? num(el.value) : undefined;
}

export function renderDstat(root) {
  const d = disc();
  const isNew = state.arg === 'new';
  const existing = isNew ? null : d.stats.find((s) => s.id === decodeURIComponent(state.arg || ''));
  if (!isNew && !existing) { location.hash = '#dstats'; return; }
  const key = isNew ? 'new' : existing.id;
  if (!state.dDraft || state.dDraftKey !== key) { state.dDraft = isNew ? D.newCustomStat() : JSON.parse(JSON.stringify(existing)); state.dDraftKey = key; }
  const s = state.dDraft;
  const locked = !!s.source;
  setTopbar({ title: isNew ? 'Nouvelle statistique' : s.name || 'Statistique', back: { href: '#dstats', label: 'Statistiques' } });
  const m = discModel();
  const sum = existing ? statSummary(m, existing) : null;
  const totalOthers = d.stats.filter((x) => !x.archived && x.id !== s.id && x.scoring !== 'none' && x.goal.kind !== 'none').reduce((a, x) => a + D.maxPoints(x), 0);
  const kinds = s.type === 'bool' ? ['done', 'none'] : s.type === 'text' || D.DISPLAY_ONLY.includes(s.source) ? ['none'] : ['min', 'max', 'range', 'none'];
  const scorings = s.type === 'bool' ? ['binary', 'none'] : ['proportional', 'binary', 'none'];
  const opt = (obj, keys, v) => keys.map((k) => `<option value="${k}" ${String(v) === String(k) ? 'selected' : ''}>${obj[k]}</option>`).join('');
  const scored = s.goal.kind !== 'none' && s.scoring !== 'none';
  const eff = D.maxPoints(s);
  const share = scored && eff + totalOthers > 0 ? (eff / (eff + totalOthers)) * 100 : 0;
  const tolUnit = s.type === 'time' || s.type === 'duration' ? 'min' : s.type === 'percent' ? '%' : s.type === 'scale' ? 'pt' : s.unit;
  const recent = [];
  if (existing && !D.DISPLAY_ONLY.includes(existing.source)) {
    const today = m.ctx.today;
    const step = existing.frequency === 'daily' ? (x) => addDays(x, -1) : existing.frequency === 'weekly' ? (x) => addDays(x, -7) : (x) => monthStart(addDays(x, -1));
    let x = existing.frequency === 'daily' ? today : existing.frequency === 'weekly' ? weekStart(today) : monthStart(today);
    for (let i = 0; i < 400 && recent.length < 14; i++, x = step(x)) { const it = D.evaluate(existing, x, m.ctx); if (!D.isEmptyValue(it.value) && !(existing.source === 'weighIns' && it.reason === 'Semaine non suivie')) recent.push(it); }
  }

  root.innerHTML = `<form id="dstat-form" class="entry-form" novalidate>
    <div class="group">
      <div class="group-title">Statistique</div>
      <label class="frow"><span>Nom</span><span class="frow-input"><input type="text" id="ds-name" value="${esc(s.name)}" maxlength="60" placeholder="ex. Méditation"></span></label>
      <label class="frow"><span>Catégorie</span><span class="frow-input"><select id="ds-cat">${opt(D.CATEGORIES, Object.keys(D.CATEGORIES), s.category)}</select></span></label>
      <label class="frow"><span>Type de saisie${locked ? '<small>fixé : lu dans le suivi</small>' : ''}</span><span class="frow-input"><select id="ds-type" ${locked ? 'disabled' : ''}>${opt(D.TYPES, Object.keys(D.TYPES), s.type)}</select></span></label>
      ${['int', 'decimal', 'unit'].includes(s.type) ? `<label class="frow"><span>Unité</span><span class="frow-input"><input type="text" id="ds-unit" value="${esc(s.unit)}" maxlength="16" placeholder="ex. km, verres"></span></label>` : ''}
      <div class="frow col"><span>Fréquence${locked ? '<small>fixée par la source</small>' : ''}</span>${locked ? `<b>${D.FREQUENCIES[s.frequency]}</b>` : segmented('dsfreq', Object.entries(D.FREQUENCIES), s.frequency, 'data-dsfreq')}</div>
    </div>

    <div class="group">
      <div class="group-title">Objectif</div>
      <label class="frow"><span>Type d’objectif</span><span class="frow-input"><select id="ds-kind">${opt(D.GOAL_KINDS, kinds, s.goal.kind)}</select></span></label>
      ${['calories', 'protein'].includes(s.source) && s.goal.kind !== 'none' ? `<label class="frow"><span>Suivre l’objectif du plan actif<small>${s.source === 'calories' ? 'apport du plan (recalculé si tu fixes un déficit)' : 'protéines cibles du plan'}</small></span><label class="switch"><input type="checkbox" id="ds-fromplan" ${s.goal.fromPlan ? 'checked' : ''}><span></span></label></label>` : ''}
      ${['min', 'max', 'range'].includes(s.goal.kind) && !s.goal.fromPlan ? goalInput(s, 'v', s.goal.value, s.goal.kind === 'range' ? 'Minimum' : 'Objectif') : ''}
      ${s.goal.kind === 'range' ? goalInput(s, 'v2', s.goal.value2, 'Maximum') : ''}
      ${['max', 'range'].includes(s.goal.kind) || (s.goal.kind === 'min' && s.type === 'time') ? `<label class="frow"><span>Écart toléré<small>au-delà : 0 point (méthode proportionnelle)</small></span><span class="frow-input"><input type="text" inputmode="decimal" id="ds-tol" value="${esc(inVal(s.goal.tolerance))}" placeholder="auto">${tolUnit ? `<em>${esc(tolUnit)}</em>` : ''}</span></label>` : ''}
      ${scored && s.type !== 'bool' ? `<label class="frow"><span>Considéré comme réalisé à partir de<small>condition de validation : part de la cible atteinte</small></span><span class="frow-input"><input type="text" inputmode="numeric" id="ds-val" value="${esc(inVal(s.validate))}" placeholder="100"><em>%</em></span></label>` : ''}
    </div>

    ${scored ? programGroup(s, existing) : ''}

    <div class="group">
      <div class="group-title">Score</div>
      <div class="frow col"><span>Méthode de calcul</span>${segmented('dsscore', scorings.map((k) => [k, D.SCORINGS[k]]), s.scoring, 'data-dsscore')}</div>
      ${scored ? `<label class="frow"><span>Points maximum</span><span class="frow-input"><input type="text" inputmode="numeric" id="ds-pts" value="${esc(inVal(s.points))}"><em>pts</em></span></label>
      <label class="frow"><span>Importance</span><span class="frow-input"><select id="ds-imp">${opt(D.IMPORTANCE, Object.keys(D.IMPORTANCE), s.importance)}</select></span></label>
      <p class="group-foot">Poids : ${fmt(s.points, 0)} pts${s.importance !== 1 ? ` × ${fmt(s.importance, 1)}` : ''} = <b>${fmt(eff, Number.isInteger(eff) ? 0 : 1)} pts</b>, soit ${fmt(share, 0)} % du score quand tout est renseigné.
        ${s.scoring === 'proportional' ? (s.goal.kind === 'min' && s.type !== 'time' ? 'En dessous de l’objectif : points × valeur ÷ objectif.' : 'Hors objectif : les points diminuent jusqu’à 0 à la limite de l’écart toléré.') : 'Tout ou rien : tous les points si l’objectif est atteint, 0 sinon.'}</p>` : '<p class="group-foot">Suivie sans score : la valeur est enregistrée et affichée, sans effet sur le score.</p>'}
    </div>

    <div class="group">
      <div class="group-title">Suivi</div>
      <label class="frow"><span>Obligatoire dans mon suivi<small>simple rappel à la saisie : un oubli n’est jamais compté comme un échec</small></span><label class="switch"><input type="checkbox" id="ds-req" ${s.required ? 'checked' : ''}><span></span></label></label>
      <label class="frow"><span>Afficher sur la page Discipline</span><label class="switch"><input type="checkbox" id="ds-vis" ${s.visible ? 'checked' : ''}><span></span></label></label>
    </div>

    <div id="ds-errors" class="errors" hidden></div>
    <button type="submit" class="btn btn-primary btn-block btn-lg">${isNew ? 'Créer la statistique' : 'Enregistrer'}</button>
    ${existing ? `<div class="plan-actions center"><button type="button" class="btn btn-ghost sm" id="ds-archive">Retirer du suivi</button><button type="button" class="btn btn-danger-ghost sm" id="ds-delete">Supprimer définitivement</button></div>` : ''}
    ${existing && sum ? section({ id: 'dstat:recent', title: 'Dernières valeurs', summary: isNum(sum.rate) ? `réussite 30 j ${s100(sum.rate)} %` : `${recent.length}`, body: recent.length ? recent.map((it) => `<div class="lrow"><span class="lrow-label">${existing.frequency === 'daily' ? longDate(it.date) : existing.frequency === 'weekly' ? 'Semaine du ' + shortDate(it.date) : monthName(it.date)}<small>${it.status === 'scored' ? `${D.fmtPts(it.earned)}/${D.fmtPts(it.max)} pts` : esc(it.reason || '')}</small></span><span class="lrow-value">${esc(D.formatValue(existing, it.value))}</span></div>`).join('') : '<p class="muted">Aucune valeur saisie.</p>' }) : ''}
  </form>`;

  const read = () => {
    s.name = $('#ds-name').value;
    s.category = $('#ds-cat').value;
    if (!locked) s.type = $('#ds-type').value;
    if ($('#ds-unit')) s.unit = $('#ds-unit').value.trim();
    s.goal.kind = $('#ds-kind').value;
    if ($('#ds-fromplan')) s.goal.fromPlan = $('#ds-fromplan').checked;
    const v = readGoal(root, s, 'v'); if (v !== undefined) s.goal.value = v;
    const v2 = readGoal(root, s, 'v2'); if (v2 !== undefined) s.goal.value2 = v2;
    if ($('#ds-tol')) s.goal.tolerance = num($('#ds-tol').value);
    if ($('#ds-pts')) s.points = num($('#ds-pts').value);
    if ($('#ds-imp')) s.importance = Number($('#ds-imp').value);
    s.required = $('#ds-req').checked;
    s.visible = $('#ds-vis').checked;
    if ($('#ds-val')) s.validate = num($('#ds-val').value);
    if ($('#ds-times')) s.schedule.times = Number($('#ds-times').value);
    if ($('#ds-from')) s.schedule.from = $('#ds-from').value || null;
  };
  const rerender = () => { read(); Object.assign(s, D.normalizeStat({ ...s, points: isNum(s.points) ? s.points : 10 }), { points: s.points }); render(false); };
  ['#ds-type', '#ds-kind', '#ds-imp', '#ds-fromplan', '#ds-cat'].forEach((q) => { const e = $(q, root); if (e) e.addEventListener('change', rerender); });
  $('#ds-pts', root)?.addEventListener('change', rerender);
  $$('[data-dsfreq]', root).forEach((b) => b.addEventListener('click', () => { read(); s.frequency = b.dataset.dsfreq; rerender(); }));
  $$('[data-dsscore]', root).forEach((b) => b.addEventListener('click', () => { read(); s.scoring = b.dataset.dsscore; if (s.scoring !== 'none' && s.goal.kind === 'none') s.goal.kind = s.type === 'bool' ? 'done' : 'min'; rerender(); }));
  $$('[data-dssched]', root).forEach((b) => b.addEventListener('click', () => { read(); s.schedule.mode = b.dataset.dssched; render(false); }));
  $('#ds-times', root)?.addEventListener('change', () => { read(); render(false); });
  $$('[data-wd]', root).forEach((b) => b.addEventListener('click', () => {
    read(); const i = Number(b.dataset.wd);
    s.schedule.days = s.schedule.days.includes(i) ? s.schedule.days.filter((x) => x !== i) : [...s.schedule.days, i].sort();
    render(false);
  }));
  $('#dstat-form', root).addEventListener('submit', async (ev) => {
    ev.preventDefault();
    read();
    const errs = [];
    if (!s.name.trim()) errs.push('Donne un nom à la statistique.');
    if (d.stats.some((x) => x.id !== s.id && !x.archived && x.name.trim().toLowerCase() === s.name.trim().toLowerCase())) errs.push('Une statistique porte déjà ce nom.');
    if (s.goal.kind !== 'none' && s.scoring !== 'none' && s.type !== 'bool' && !s.goal.fromPlan) {
      if (!isNum(s.goal.value)) errs.push('Indique la valeur de l’objectif (ou choisis « Sans objectif »).');
      if (s.goal.kind === 'range' && !isNum(s.goal.value2)) errs.push('Indique le maximum de la plage.');
    }
    if ([s.goal.value, s.goal.value2, s.goal.tolerance].some((x) => Number.isNaN(x))) errs.push('Valeur non numérique dans l’objectif.');
    if (s.goal.tolerance !== null && isNum(s.goal.tolerance) && s.goal.tolerance <= 0) errs.push('L’écart toléré doit être positif.');
    if (s.scoring !== 'none' && (!isNum(s.points) || s.points < 0 || s.points > 1000)) errs.push('Points maximum entre 0 et 1000.');
    if (s.schedule.mode === 'days' && !s.schedule.days.length) errs.push('Choisis au moins un jour de programme.');
    if (s.validate !== null && (!isNum(s.validate) || s.validate <= 0 || s.validate > 100)) errs.push('Condition de validation entre 1 et 100 %.');
    if (s.schedule.mode !== 'optional' && !isValidISODate(s.schedule.from || '')) errs.push('Indique la date de début du programme.');
    const box = $('#ds-errors');
    if (errs.length) { box.innerHTML = errs.map(esc).join('<br>'); box.hidden = false; box.scrollIntoView({ block: 'center', behavior: 'smooth' }); return; }
    box.hidden = true;
    // Programme modifié : l'ancien est conservé pour sa période (jamais rétroactif)
    const sameSched = (a, b) => a.mode === b.mode && a.times === b.times && a.days.join() === b.days.join();
    if (existing && !sameSched(existing.schedule, s.schedule)) {
      const old = { ...existing.schedule, days: [...existing.schedule.days] };
      if (s.schedule.mode === 'optional') s.schedule.from = s.schedule.from || todayISO();
      s.scheduleHistory = [...(existing.scheduleHistory || [])];
      if (old.mode !== 'optional') s.scheduleHistory.push({ ...old, from: old.from || '2000-01-01' });
    }
    if (!isNum(s.validate)) s.validate = 100;
    const clean = D.normalizeStat({ ...s, name: s.name.trim(), updatedAt: new Date().toISOString() });
    const i = d.stats.findIndex((x) => x.id === clean.id);
    if (i >= 0) d.stats[i] = clean; else d.stats.push(clean);
    state.dDraft = null; state.dDraftKey = null;
    await saveSettings();
    toast(isNew ? 'Statistique créée' : 'Statistique enregistrée');
    location.hash = '#dstats';
  });
  if (existing) {
    $('#ds-archive', root).addEventListener('click', async () => {
      existing.archived = true; state.dDraft = null; await saveSettings(); toast('Statistique retirée (valeurs conservées)'); location.hash = '#dstats';
    });
    $('#ds-delete', root).addEventListener('click', () => { state.dDraft = null; purgeStat(existing.id); });
  }
  $$('[data-w]', root).forEach((e) => { e.style.width = Math.max(0, Math.min(100, Number(e.dataset.w))) + '%'; });
}

// Programme : quand l'habitude est prévue (et depuis quand)
function programGroup(s, existing) {
  const daily = s.frequency === 'daily';
  const per = s.frequency === 'weekly' ? 'Chaque semaine' : s.frequency === 'monthly' ? 'Chaque mois' : 'Chaque jour';
  const modes = daily ? [['optional', 'Facultative'], ['every', per], ['days', 'Jours'], ['times', 'N×/sem.']] : [['optional', 'Facultative'], ['every', per]];
  const sc = s.schedule;
  const changed = existing && (existing.schedule.mode !== sc.mode || existing.schedule.times !== sc.times || existing.schedule.days.join() !== sc.days.join());
  if (changed && (!sc.from || (existing.schedule.from && sc.from === existing.schedule.from))) sc.from = todayISO();
  if (!existing && sc.mode !== 'optional' && !sc.from) sc.from = todayISO();
  const explain = {
    optional: 'Comptée seulement quand tu la renseignes. Non renseignée : aucune pénalité.',
    every: `Prévue ${daily ? 'chaque jour' : s.frequency === 'weekly' ? 'chaque semaine' : 'chaque mois'} : non réalisée ou non renseignée à la fin de la ${daily ? 'journée' : 'période'} = 0 point. La ${daily ? 'journée' : 'période'} en cours n’est jamais pénalisée.`,
    days: 'Prévue uniquement les jours choisis. Les autres jours, elle n’influence jamais le score (une séance faite quand même est affichée en bonus).',
    times: `Objectif de ${sc.times} fois par semaine, compté dans le score de la semaine : atteint dès ${sc.times} jour${sc.times > 1 ? 's' : ''} réalisé${sc.times > 1 ? 's' : ''}, sinon au prorata à la fin de la semaine.`,
  }[sc.mode];
  const hist = existing && existing.scheduleHistory && existing.scheduleHistory.length
    ? `<p class="group-foot">Programmes précédents : ${existing.scheduleHistory.map((h) => `${D.scheduleLabel(h).toLowerCase()} depuis le ${shortDate(h.from)}`).join(' ; ')}.</p>` : '';
  return `<div class="group">
    <div class="group-title">Programme</div>
    <div class="frow col"><span>Quand est-elle prévue ?</span>${segmented('dssched', modes, sc.mode, 'data-dssched')}
      ${sc.mode === 'days' ? `<div class="chips">${D.WEEKDAYS.map((w, i) => `<button type="button" class="chip ${sc.days.includes(i) ? 'on' : ''}" data-wd="${i}">${w}</button>`).join('')}</div>` : ''}
    </div>
    ${sc.mode === 'times' ? `<label class="frow"><span>Fréquence hebdomadaire</span><span class="frow-input"><select id="ds-times">${[1, 2, 3, 4, 5, 6, 7].map((n) => `<option value="${n}" ${sc.times === n ? 'selected' : ''}>${n} fois</option>`).join('')}</select></span></label>` : ''}
    ${sc.mode !== 'optional' ? `<label class="frow"><span>À partir du<small>les jours précédents ne sont pas recalculés</small></span><span class="frow-input"><input type="date" id="ds-from" value="${esc(sc.from || todayISO())}"></span></label>` : ''}
    <p class="group-foot">${explain}</p>${hist}
  </div>`;
}

// ---------------------------------------------------- Export CSV --------
export function disciplineCSV() {
  const m = discModel();
  const stats = disc().stats;
  const cell = (s, v) => {
    if (D.isEmptyValue(v)) return '';
    if (s.type === 'bool') return v === true ? 'oui' : v === false ? 'non' : 'non prévu';
    if (s.type === 'text') return `"${String(v).replace(/"/g, '""')}"`;
    if (s.type === 'duration') return String(v);
    if (s.type === 'time') return D.fmtTime(v);
    return String(v).replace('.', ',');
  };
  const head = ['periode', 'score_jour', ...stats.map((s) => `"${s.name.replace(/"/g, '""')}${s.type === 'duration' ? ' (min)' : ''}"`)];
  const lines = [head.join(';')];
  const keys = [...new Set(state.stats.map((r) => r.key))].sort();
  for (const k of keys) {
    const r = state.stats.find((x) => x.key === k);
    const sc = /^\d{4}-/.test(k) ? m.day(k).score : null;
    lines.push([k, isNum(sc) ? sc.toFixed(1).replace('.', ',') : '', ...stats.map((s) => cell(s, r.values ? r.values[s.id] : undefined))].join(';'));
  }
  return lines.join('\r\n');
}
