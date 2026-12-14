import { db } from './db.js';
import {
  BF_METHODS, isNum, fmt, fmtSigned, frDate, todayISO, addDays, daysBetween,
  checkEntry, deriveEntry, isValidISODate, sortEntries, bmr, equilibriumWeight,
  mean, weekStart, monthStart, modelComposition, targetWeightForBF,
} from './calc.js';
import {
  defaultSettings, normalizeSettings, MIN_MODEL_BF, buildModel, buildTable,
  buildGoals, buildDashboard, listPeriods, buildReport, modelBF, DASHBOARD_SECTIONS,
  newPlan, newPlanId, PLAN_FIELDS, activePlan, planEnergyAt, buildPlanGoals, comparePlans,
  buildObjective, pausedDays,
} from './model.js';
import { lineChart, sparkline } from './charts.js';
import { isValidKey } from './discipline.js';
import { renderDiscipline, renderDday, renderDedit, renderDstats, renderDlib, renderDstat, disciplineCSV } from './discipline-page.js';

// ------------------------------------------------------------- État -----
const state = {
  entries: [], settings: defaultSettings(), model: null,
  page: 'home', arg: null, prevPage: null,
  seg: { history: 'journal', plans: 'progress', reports: 'week' },
  draft: null, open: {}, compare: null, detailPeriod: '90',
  // Discipline : fiches (jour / semaine / mois) et état de l'interface
  stats: [], dMonth: null, dPeriod: '90', dSeg: 'week', dDraft: null, dDraftKey: null,
};

// Couleurs = variables CSS : elles changent avec le thème sans redessin.
const C = {
  real: 'var(--c1)', trend: 'var(--c-trend)', plan: 'var(--c-plan)', proj: 'var(--c2)',
  fat: 'var(--c2)', lean: 'var(--c1)', kcal: 'var(--c3)', tdee: 'var(--c1)', neutral: 'var(--c-plan)',
};
const PLAN_COLORS = ['var(--c1)', 'var(--c2)', 'var(--c3)', 'var(--c4)'];
const PLAN_DASH = [null, '6 4', '2 4', '10 4 2 4'];
const METHOD_STYLE = {
  self: { color: 'var(--c1)', shape: 'circle' },
  bia: { color: 'var(--c2)', shape: 'square' },
  dexa: { color: 'var(--c4)', shape: 'diamond' },
  skinfold: { color: 'var(--c3)', shape: 'triangle' },
  other: { color: 'var(--c-plan)', shape: 'cross' },
};
const TITLES = {
  home: 'Accueil', add: 'Nouvelle journée', history: 'Suivi', plans: 'Objectifs',
  plan: 'Plan', reports: 'Bilans', settings: 'Réglages', detail: 'Détail',
  discipline: 'Discipline', dday: 'Journée', dedit: 'Saisie discipline', dstats: 'Statistiques', dlib: 'Bibliothèque', dstat: 'Statistique',
};
const TAB_OF = { home: 'home', detail: 'home', add: 'add', history: 'history', plans: 'plans', plan: 'plans', reports: 'history', settings: '', discipline: 'discipline', dday: 'discipline', dedit: 'discipline', dstats: 'discipline', dlib: 'discipline', dstat: 'discipline' };
const OPT_COLS = {
  fatKg: 'MG (kg)', leanKg: 'MM (kg)', bmr: 'BMR', tdee: 'TDEE', kcal: 'Calories',
  deficit: 'Déficit', protein: 'Protéines', plan: 'Plan', gapToPlan: 'Écart plan',
};

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const num = (v) => {
  if (v === null || v === undefined) return null;
  const s = String(v).trim().replace(/\s/g, '').replace(',', '.');
  if (s === '') return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : NaN;
};
const inVal = (v) => (isNum(v) ? String(v).replace('.', ',') : '');
const ICON = {
  gear: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z"/><path d="M19.4 12a7.4 7.4 0 0 0-.1-1.2l2-1.6-2-3.4-2.4 1a7 7 0 0 0-2-1.2L14.5 3h-4l-.4 2.6a7 7 0 0 0-2 1.2l-2.4-1-2 3.4 2 1.6a7.4 7.4 0 0 0 0 2.4l-2 1.6 2 3.4 2.4-1a7 7 0 0 0 2 1.2l.4 2.6h4l.4-2.6a7 7 0 0 0 2-1.2l2.4 1 2-3.4-2-1.6c.1-.4.1-.8.1-1.2z"/></svg>',
  chevron: '<svg class="chev" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 6l6 6-6 6"/></svg>',
  plus: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>',
  sliders: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h10M18 7h2M4 17h4M12 17h8"/><circle cx="16" cy="7" r="2"/><circle cx="10" cy="17" r="2"/></svg>',
};

// Thème appliqué au plus tôt (copie locale du réglage pour éviter un flash)
try { const t = localStorage.getItem('compo-theme'); if (t === 'light' || t === 'dark') document.documentElement.dataset.theme = t; } catch (e) { /* stockage indisponible */ }

// ------------------------------------------------------------ Démarrage --
async function init() {
  try {
    const seeded = await db.getMeta('seeded');
    let settings = await db.getMeta('settings');
    if (!seeded) {
      settings = defaultSettings();
      await db.replaceAll([], settings);
    }
    const hadPlans = settings && Array.isArray(settings.plans) && settings.plans.length;
    // Discipline v2.1 → v2.2 : programmes datés (appliqués à partir d'aujourd'hui)
    const discMig = !!(settings && settings.discipline && Array.isArray(settings.discipline.stats) && settings.discipline.stats.some((x) => x && !('validate' in x)));
    state.settings = normalizeSettings(settings, todayISO());
    if (!hadPlans || discMig) await db.setMeta('settings', state.settings); // migration enregistrée une fois
    state.entries = await db.getAll();
    state.stats = await db.getStats();
  } catch (err) {
    document.body.insertAdjacentHTML('afterbegin', `<p class="fatal">Impossible d’ouvrir le stockage local (IndexedDB) : ${esc(err.message)}. En navigation privée, le stockage peut être désactivé.</p>`);
    return;
  }
  applyTheme();
  recompute();
  window.addEventListener('hashchange', route);
  // Redessine les graphiques seulement si la largeur change (rotation), jamais
  // sur un formulaire : l'ouverture du clavier iOS ne doit rien effacer.
  let rt; let lastW = window.innerWidth;
  window.addEventListener('resize', () => {
    clearTimeout(rt);
    rt = setTimeout(() => {
      if (Math.abs(window.innerWidth - lastW) < 2) return;
      lastW = window.innerWidth;
      if (['add', 'plan', 'dedit', 'dstat'].includes(state.page) || document.querySelector('dialog[open]')) return;
      render(false);
    }, 200);
  });
  window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', applyTheme);
  document.addEventListener('click', onSectionToggle);
  $('#tab-add').addEventListener('click', (ev) => { ev.preventDefault(); openQuickAdd(); });
  route();
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
  if ('serviceWorker' in navigator && location.protocol !== 'file:') {
    const hadController = !!navigator.serviceWorker.controller;
    navigator.serviceWorker.register('sw.js').catch(() => {});
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (hadController) toast('Nouvelle version installée : ferme et rouvre l’application.', 6000);
    });
  }
}

function applyTheme() {
  const t = state.settings.theme;
  const root = document.documentElement;
  if (t === 'light' || t === 'dark') root.dataset.theme = t; else delete root.dataset.theme;
  try { localStorage.setItem('compo-theme', t); } catch (e) { /* ignoré */ }
  const bg = getComputedStyle(root).getPropertyValue('--bg').trim();
  $$('meta[name="theme-color"]').forEach((m) => { m.setAttribute('content', bg); });
}

function recompute() { state.model = buildModel(state.entries, state.settings, todayISO()); }

async function reload() {
  state.entries = await db.getAll();
  state.stats = await db.getStats();
  recompute();
  render(false);
}

async function reloadEntries() {
  state.entries = await db.getAll();
  recompute();
}

async function saveSettings() {
  await db.setMeta('settings', state.settings);
  recompute();
}

// --------------------------------------------------------------- Routage --
function route() {
  const [page, ...rest] = (location.hash.slice(1) || 'home').split('/');
  if (page === 'reports') { state.seg.history = 'reports'; location.replace('#history'); return; }
  const p = TITLES[page] ? page : 'home';
  if (p === 'settings' && state.page !== 'settings') state.settingsFrom = state.lastHash || '#home';
  state.lastHash = location.hash || '#home';
  state.prevPage = state.page;
  state.page = p;
  state.arg = rest.join('/') || null;
  if (p !== 'plan') { state.draft = null; state.draftKey = null; }
  if (p !== 'dstat') { state.dDraft = null; state.dDraftKey = null; }
  $$('.tabbar a').forEach((a) => a.classList.toggle('active', a.dataset.nav === TAB_OF[p]));
  render(true);
  window.scrollTo(0, 0);
}

function setTopbar({ title, back = null, actions = '' }) {
  $('#page-title').textContent = title;
  $('#title-small').textContent = title;
  const b = $('#back');
  if (back) { b.hidden = false; b.href = back.href; $('#back-label').textContent = back.label; } else b.hidden = true;
  $('#top-actions').innerHTML = actions;
}

const gearAction = `<a class="icon-btn" href="#settings" aria-label="Réglages">${ICON.gear}</a>`;

function render(animate = false) {
  const view = $('#view');
  const fn = {
    home: renderHome, detail: renderDetail, add: renderAdd, history: renderHistory,
    plans: renderPlans, plan: renderPlanEditor, settings: renderSettings,
    discipline: renderDiscipline, dday: renderDday, dedit: renderDedit, dstats: renderDstats, dlib: renderDlib, dstat: renderDstat,
  }[state.page];
  view.innerHTML = '';
  fn(view);
  $$('[data-w]', view).forEach((e) => { e.style.width = Math.max(0, Math.min(100, Number(e.dataset.w))) + '%'; });
  $$('[data-ring]', view).forEach((e) => { const p = Math.max(0, Math.min(100, Number(e.dataset.ring))); e.style.strokeDashoffset = String(100 - p); e.style.opacity = p > 0 ? '1' : '0'; });
  if (animate) { view.classList.remove('enter'); void view.offsetWidth; view.classList.add('enter'); }
}

// ------------------------------------------------------- Composants -----
// Section dépliable ; l'état ouvert/fermé est mémorisé.
function section({ id, title, summary = '', body, open = false, cls = '' }) {
  const key = id;
  const isOpen = state.open[key] ?? (state.settings.dashboard.collapsed[key] !== undefined ? !state.settings.dashboard.collapsed[key] : open);
  return `<section class="sect ${isOpen ? 'open' : ''} ${cls}" data-sect="${esc(key)}">
    <button type="button" class="sect-head" aria-expanded="${isOpen}">
      <span class="sect-title">${title}</span>
      <span class="sect-sum">${summary}</span>${ICON.chevron}
    </button>
    <div class="sect-body"><div class="sect-inner">${body}</div></div>
  </section>`;
}

function onSectionToggle(e) {
  const head = e.target.closest('.sect-head');
  if (!head) return;
  const sect = head.parentElement;
  const open = !sect.classList.contains('open');
  sect.classList.toggle('open', open);
  head.setAttribute('aria-expanded', open);
  const key = sect.dataset.sect;
  state.open[key] = open;
  if (key.startsWith('home:') || key.startsWith('disc:')) {
    state.settings.dashboard.collapsed[key] = !open;
    db.setMeta('settings', state.settings);
  }
  // Les graphiques d'une section fermée sont dessinés à l'ouverture
  if (open) $$('[data-lazy-chart]', sect).forEach((c) => { const f = lazyCharts.get(c.dataset.lazyChart); if (f && !c.dataset.done) { c.dataset.done = '1'; f(c); } });
}
const lazyCharts = new Map();
function lazyChart(id, draw) { lazyCharts.set(id, draw); return `<div class="lazy-chart" data-lazy-chart="${id}"></div>`; }
function drawOpenLazyCharts(root) {
  $$('.sect.open [data-lazy-chart], .always [data-lazy-chart]', root).forEach((c) => { const f = lazyCharts.get(c.dataset.lazyChart); if (f && !c.dataset.done) { c.dataset.done = '1'; f(c); } });
}

function segmented(name, options, value, attr = 'data-seg') {
  return `<div class="segmented" role="tablist">${options.map(([k, v]) => `<button type="button" role="tab" ${attr}="${k}" data-group="${name}" class="${value === k ? 'on' : ''}" aria-selected="${value === k}">${v}</button>`).join('')}</div>`;
}

function stat(label, value, sub = '', href = null, cls = '') {
  const tag = href ? 'a' : 'div';
  return `<${tag} class="stat ${cls}" ${href ? `href="${href}"` : ''}><span class="stat-label">${label}</span><span class="stat-value">${value}</span>${sub ? `<span class="stat-sub">${sub}</span>` : ''}${href ? ICON.chevron : ''}</${tag}>`;
}
const unit = (v, u, d = 1) => (isNum(v) ? `${fmt(v, d)}<small>${u ? ' ' + u : ''}</small>` : '<span class="muted">—</span>');
const signed = (v, u, d = 1) => (isNum(v) ? `${fmtSigned(v, d)}<small> ${u}</small>` : '<span class="muted">—</span>');
const methodTag = (m) => (m ? `<span class="tag tag-${m}">${esc(BF_METHODS[m] || m)}</span>` : '');
const row = (label, value, sub = '') => `<div class="lrow"><span class="lrow-label">${label}${sub ? `<small>${sub}</small>` : ''}</span><span class="lrow-value">${value}</span></div>`;
const deltaChip = (v, u = 'kg', goodIfNeg = true) => {
  if (!isNum(v)) return '';
  const cls = Math.abs(v) < 0.05 ? 'flat' : (v < 0) === goodIfNeg ? 'down' : 'up';
  return `<span class="delta ${cls}">${fmtSigned(v)} ${u}</span>`;
};
const estimateNote = '<p class="footnote"><b>Estimations.</b> BMR et TDEE viennent de la formule de Mifflin-St Jeor et d’un multiplicateur d’activité : ce ne sont pas des mesures métaboliques. Les projections utilisent un modèle simplifié (≈ 7 700 kcal/kg) qui ignore l’eau, le glycogène, l’évolution musculaire et l’adaptation métabolique.</p>';

function ring(pct, size = 64) {
  const p = isNum(pct) ? pct : 0;
  return `<svg class="ring" width="${size}" height="${size}" viewBox="0 0 36 36" aria-hidden="true">
    <circle class="ring-bg" cx="18" cy="18" r="15.9155" pathLength="100"/>
    <circle class="ring-fg" cx="18" cy="18" r="15.9155" pathLength="100" data-ring="${p}"/>
  </svg>`;
}

// ---------------------------------------------------------- Dialogues ---
function dialog({ title, html, buttons, onOpen }) {
  const d = $('#dialog');
  $('#dialog-title').textContent = title;
  $('#dialog-content').innerHTML = html || '';
  const actions = $('#dialog-actions');
  actions.textContent = '';
  return new Promise((resolve) => {
    let done = false;
    const finish = (v) => { if (done) return; done = true; d.close(); resolve(v); };
    for (const b of buttons) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn ' + (b.cls || '');
      btn.textContent = b.label;
      btn.addEventListener('click', () => {
        if (b.validate && !b.validate()) return;
        finish(typeof b.value === 'function' ? b.value() : b.value);
      });
      actions.appendChild(btn);
    }
    d.oncancel = (e) => { e.preventDefault(); finish(undefined); };
    d.onclick = (e) => { if (e.target === d) finish(undefined); };
    d.showModal();
    if (onOpen) onOpen($('#dialog-content'), finish);
  });
}

function confirmDialog(title, html, okLabel = 'Confirmer', danger = false) {
  return dialog({ title, html, buttons: [
    { label: 'Annuler', value: false, cls: 'btn-ghost' },
    { label: okLabel, value: true, cls: danger ? 'btn-danger' : 'btn-primary' },
  ] }).then((v) => v === true);
}

let toastT;
function toast(msg, ms = 2600) {
  const t = $('#toast');
  t.textContent = msg; t.hidden = false;
  t.classList.remove('show'); void t.offsetWidth; t.classList.add('show');
  clearTimeout(toastT); toastT = setTimeout(() => { t.hidden = true; }, ms);
}

// ------------------------------------------------ Bouton central « + » --
// Feuille d'actions rapides (jamais une page vide).
const QUICK = [
  { id: 'weight', title: 'Ajouter une pesée', sub: 'poids, masse grasse', icon: '<path d="M5 20h14l-1.5-11h-11z"/><path d="M9.5 9a2.5 2.5 0 0 1 5 0"/><path d="M12 13.5l1.5-1.5"/>' },
  { id: 'calories', title: 'Nutrition du jour', sub: 'calories, protéines', icon: '<path d="M7 3v8a2 2 0 0 0 4 0V3M9 11v10M16 21V3c-2 1.5-3 4-3 7h3"/>' },
  { id: 'deficit', title: 'Déficit calorique', sub: 'déficit ou dépense du jour', icon: '<path d="M12 3c3 4 5 6.5 5 10a5 5 0 0 1-10 0c0-2 1-3.5 2-5 .5 1.5 1.5 2.5 3 2.5 0-3-1-5 0-7.5z"/>' },
  { id: 'activity', title: 'Activité sportive', sub: 'séances, pas, durée', icon: '<path d="M4 9v6M20 9v6M7 7v10M17 7v10M7 12h10"/>' },
  { id: 'discipline', title: 'Statistiques discipline', sub: 'compléter la journée', icon: '<circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="12" r="4.5"/><path d="M12 12l6.5-6.5"/>' },
  { id: 'objective', title: 'Nouvel objectif', sub: 'poids cible, échéance', icon: '<path d="M6 21V4.5M6 4.5h11l-2.5 4 2.5 4H6"/>' },
];
function openQuickAdd() {
  if ($('#dialog').open) return;
  const today = todayISO();
  const hasToday = state.entries.some((e) => e.date === today);
  const html = `<div class="quick-grid">${QUICK.map((q) => `<button type="button" class="quick-tile" data-quick="${q.id}"><svg viewBox="0 0 24 24" aria-hidden="true">${q.icon}</svg><b>${q.title}</b><small>${q.sub}</small></button>`).join('')}</div>
    <p class="muted small center">${hasToday ? 'Une saisie existe déjà aujourd’hui : elle sera complétée, rien n’est écrasé sans confirmation.' : `Aujourd’hui, ${frDate(today, { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' })}`}</p>`;
  dialog({ title: 'Ajouter', html, buttons: [{ label: 'Fermer', value: null, cls: 'btn-ghost' }], onOpen: (c, finish) => {
    $('#dialog').classList.add('quick');
    $$('[data-quick]', c).forEach((b) => b.addEventListener('click', () => finish(b.dataset.quick)));
  } }).then((id) => {
    $('#dialog').classList.remove('quick');
    if (!id) return;
    const addHash = hasToday ? '#add/' + today : '#add';
    if (id === 'weight') { state.addFocus = 'weight'; go(addHash); }
    else if (id === 'calories') { state.addFocus = 'calories'; go(addHash); }
    else if (id === 'deficit') { state.addFocus = 'deficit'; go(addHash); }
    else if (id === 'activity') { state.dFocus = 'activity'; go('#dedit/' + today); }
    else if (id === 'discipline') { state.dFocus = null; go('#dedit/' + today); }
    else if (id === 'objective') go('#plan/new');
  });
}
// Navigue ; si l'adresse est déjà la bonne, redessine quand même (focus).
function go(hash) { if (location.hash === hash) route(); else location.hash = hash; }

// ------------------------------------------------------------- Accueil --
function renderHome(root) {
  setTopbar({ title: 'Accueil', actions: gearAction });
  const m = state.model;
  const d = buildDashboard(m);
  if (!d.hasData) {
    root.innerHTML = `<div class="card empty">
      <div class="empty-icon">${ICON.plus}</div>
      <h2>Bienvenue</h2>
      <p class="muted">Aucune pesée enregistrée pour l’instant.</p>
      <button type="button" class="btn btn-primary btn-block" id="btn-import-first">Importer mes données (fichier JSON)</button>
      <a class="btn btn-ghost btn-block" href="#add">Ajouter une journée</a>
      <p class="muted small">Le fichier de données initiales ou une sauvegarde se trouve dans l’app Fichiers / Téléchargements de ton téléphone. Il est lu localement, rien n’est envoyé.</p></div>`;
    $('#btn-import-first', root).addEventListener('click', () => { const fi = $('#file-input'); fi.value = ''; fi.click(); });
    return;
  }
  const today = m.today;
  const lastAge = daysBetween(d.latest.date, today);
  const goal = d.planGoals.find((g) => isNum(g.targetWeight) && !g.impossible) || null;
  const dateLine = frDate(today, { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' });
  const showMore = state.settings.dashboard.showMore;

  root.innerHTML = `
    <div class="home-head">
      <span class="date-line">${dateLine}</span>
      <a class="plan-chip" href="#plans"><i class="dot-live"></i>${esc(d.plan.name)}${ICON.chevron}</a>
    </div>

    <a class="card hero" href="#detail/weight">
      <div class="hero-top">
        <span class="label">Poids actuel</span>
        ${d.delta7 ? deltaChip(d.delta7.value).replace('</span>', ' · 7 j</span>') : ''}
      </div>
      <div class="hero-value">${fmt(d.currentWeight)}<small> kg</small></div>
      <div class="hero-sub">${lastAge === 0 ? 'Pesée aujourd’hui' : `Dernière pesée il y a ${lastAge} j · ${frDate(d.latest.date, { day: 'numeric', month: 'short', timeZone: 'UTC' })}`}</div>
      <div class="hero-spark" id="hero-spark"></div>
    </a>

    ${goal ? goalHero(goal, d.plan) : `<a class="card goal-hero" href="#plans"><div><span class="label">Objectif</span><p class="muted">Aucun objectif chiffré dans le plan actif.</p></div></a>`}

    <div class="stat-grid">
      ${stat('Masse grasse', isNum(d.bf) ? unit(d.bf, '%') : '—', d.lastBF ? `${frDate(d.lastBF.date, { day: 'numeric', month: 'short', timeZone: 'UTC' })} · ${esc(BF_METHODS[d.lastBF.bfMethod] || '')}` : 'aucune mesure', '#detail/bf')}
      ${stat(d.totalLoss < 0 ? 'Prise totale' : 'Perte totale', isNum(d.totalLoss) ? `${fmt(Math.abs(d.totalLoss))}<small> kg</small>` : '—', `depuis le ${frDate(d.ref.date, { day: 'numeric', month: 'short', timeZone: 'UTC' })}`, '#detail/loss')}
      ${stat('TDEE estimé', unit(d.tdeeNow, 'kcal', 0), 'estimation', '#detail/tdee')}
      ${stat('Apport moyen 7 j', isNum(d.kcal7) ? unit(d.kcal7, 'kcal', 0) : '—', d.kcal7n ? `${d.kcal7n}/7 jours saisis` : 'aucune saisie', '#detail/kcal')}
    </div>

    <div class="more-bar">
      <button type="button" class="btn-text" id="btn-more">${showMore ? 'Masquer les détails' : 'Afficher plus de détails'}</button>
      <button type="button" class="btn-text" id="btn-custom">${ICON.sliders}Personnaliser</button>
    </div>
    <div id="home-more" class="${showMore ? '' : 'hidden'}">${showMore ? homeSections(m, d) : ''}</div>
    ${estimateNote}`;

  sparkline($('#hero-spark', root), m.weighIns.filter((e) => e.date >= addDays(today, -60)).map((e) => ({ date: e.date, value: e.weight })));
  $('#btn-more', root).addEventListener('click', async () => {
    state.settings.dashboard.showMore = !showMore; await db.setMeta('settings', state.settings); render(false);
  });
  $('#btn-custom', root).addEventListener('click', customizeDashboard);
  drawOpenLazyCharts(root);
}

function goalHero(g, plan) {
  const label = g.kind === 'weight' ? `${fmt(g.targetWeight)} kg` : `${fmt(g.bf, g.bf % 1 ? 1 : 0)} % de MG`;
  const r = g.reach || {};
  const when = r.date ? `${frDate(r.date, { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })} · ${g.daysLeft} j` : r.alreadyReached ? 'Atteint' : r.unreachable ? 'Non atteint avec ce plan' : '—';
  return `<a class="card goal-hero" href="#detail/goal">
    <div class="goal-ring">${ring(g.progress)}<span>${fmt(Math.max(0, g.progress || 0), 0)}<small>%</small></span></div>
    <div class="goal-text">
      <span class="label">Objectif · ${esc(plan.name)}</span>
      <b>${label}</b>
      <span class="muted small">${g.kind === 'bf' ? `≈ ${fmt(g.targetWeight)} kg · ` : ''}reste ${fmt(Math.max(0, g.remainingKg))} kg</span>
      <span class="muted small">Date théorique : ${when}</span>
    </div>${ICON.chevron}
  </a>`;
}

function homeSections(m, d) {
  const out = [];
  const s = state.settings;
  for (const { id, visible } of s.dashboard.sections) {
    if (!visible) continue;
    const key = 'home:' + id;
    const title = DASHBOARD_SECTIONS[id];
    if (id === 'goals') {
      const gs = d.planGoals;
      out.push(section({ id: key, title, summary: gs.length ? `${gs.length} objectif${gs.length > 1 ? 's' : ''}` : 'aucun',
        body: gs.length ? `<div class="list">${gs.map(compactGoal).join('')}</div><a class="link" href="#plans">Gérer les plans →</a>` : '<p class="muted">Aucun objectif dans le plan actif.</p>' }));
    } else if (id === 'weightChart') {
      out.push(section({ id: key, title, summary: '90 j + projection', open: true,
        body: lazyChart('home-weight', (c) => weightChart(c, addDays(m.today, -89), addDays(m.today, 60))) + '<a class="link" href="#detail/weight">Voir le détail →</a>' }));
    } else if (id === 'planVsReal') {
      out.push(section({ id: key, title, summary: isNum(d.gapToPlan) ? `${fmtSigned(d.gapToPlan)} kg vs plan` : '—',
        body: `
          ${row('Plan actif', esc(d.plan.name))}
          ${row('Poids réel', unit(d.currentWeight, 'kg'), frDate(d.latest.date))}
          ${row('Poids théorique du plan', unit(d.planAtLatest, 'kg'), m.planAnchor ? `depuis le ${frDate(m.planAnchor.date)}` : '')}
          ${row('Écart', signed(d.gapToPlan, 'kg'), 'négatif = en avance sur le plan')}
          ${row(d.plan.energyMode === 'deficit' ? 'Déficit fixé' : 'Apport fixé', d.plan.energyMode === 'deficit' ? unit(d.plan.deficit, 'kcal', 0) : unit(d.plan.kcal, 'kcal', 0))}
          ${row(d.plan.energyMode === 'deficit' ? 'Apport correspondant aujourd’hui' : 'Déficit correspondant aujourd’hui', d.plan.energyMode === 'deficit' ? unit(d.planEnergy.kcal, 'kcal', 0) : unit(d.planEnergy.deficit, 'kcal', 0), 'estimation')}` }));
    } else if (id === 'composition') {
      out.push(section({ id: key, title, summary: isNum(d.bf) ? `${fmt(d.bf)} % mesurés` : '—',
        body: `
          ${row('Masse grasse mesurée', isNum(d.bf) ? unit(d.bf, '%') : '—', d.lastBF ? `${frDate(d.lastBF.date)} ${methodTag(d.lastBF.bfMethod)}` : '')}
          ${row('Masse grasse', unit(d.fatKg, 'kg'), d.lastBF ? `à ${fmt(d.lastBF.weight)} kg` : '')}
          ${row('Masse maigre estimée', unit(d.leanKg, 'kg'), 'poids − masse grasse')}
          ${row('MG modélisée aujourd’hui', d.modelNow ? unit(d.modelNow.bfPct, '%') : '—', d.modelNow ? `modèle depuis la référence du ${frDate(d.ref.date)}` : '')}
          <a class="link" href="#detail/bf">Voir le détail →</a>` }));
    } else if (id === 'energy') {
      out.push(section({ id: key, title, summary: isNum(d.deficit7) ? `déficit moy. ${fmt(d.deficit7, 0)} kcal` : '—',
        body: `
          ${row('BMR estimé', unit(d.bmrNow, 'kcal', 0))}
          ${row('TDEE estimé', unit(d.tdeeNow, 'kcal', 0), `BMR × ${fmt(s.multiplier, 2)}`)}
          ${row('Apport moyen 7 j', unit(d.kcal7, 'kcal', 0), d.kcal7n ? `${d.kcal7n}/7 jours` : 'aucune saisie')}
          ${row('Déficit moyen 7 j', unit(d.deficit7, 'kcal', 0), 'TDEE − apport, estimation')}
          ${row('Protéines moyennes 7 j', unit(d.prot7, 'g', 0), d.protTarget ? `cible du plan : ${fmt(d.protTarget, 0)} g` : (d.prot7n ? `${d.prot7n}/7 jours` : 'aucune saisie'))}
          <div class="link-row"><a class="link" href="#detail/kcal">Apports →</a><a class="link" href="#detail/protein">Protéines →</a><a class="link" href="#detail/deficit">Déficit →</a></div>` }));
    } else if (id === 'evolution') {
      out.push(section({ id: key, title, summary: d.delta30 ? `${fmtSigned(d.delta30.value)} kg sur 30 j` : '—',
        body: `
          ${row('Sur 7 jours', d.delta7 ? signed(d.delta7.value, 'kg') : '<span class="muted">pas de pesée comparable</span>', d.delta7 ? `vs ${frDate(d.delta7.from.date)}` : '')}
          ${row('Sur 30 jours', d.delta30 ? signed(d.delta30.value, 'kg') : '<span class="muted">pas de pesée comparable</span>', d.delta30 ? `vs ${frDate(d.delta30.from.date)}` : '')}
          ${row('Tendance lissée', unit(d.trendNow, 'kg'), 'moyenne mobile exponentielle')}
          ${row('Pesées sur 30 jours', String(m.weighIns.filter((e) => e.date > addDays(m.today, -30)).length))}` }));
    } else if (id === 'lastEntry') {
      const e = m.sorted[m.sorted.length - 1];
      out.push(section({ id: key, title, summary: frDate(e.date, { day: 'numeric', month: 'short', timeZone: 'UTC' }),
        body: `${entryValues(e)}<a class="link" href="#add/${e.date}">Modifier cette journée →</a>` }));
    }
  }
  return out.join('') || '<p class="muted center">Aucune section affichée. Touchez « Personnaliser ».</p>';
}

function compactGoal(g) {
  const label = g.kind === 'weight' ? `Poids ${fmt(g.targetWeight)} kg` : `${fmt(g.bf, g.bf % 1 ? 1 : 0)} % de MG`;
  if (g.noLean) return `<div class="mini-goal"><b>${label}</b><span class="muted small">Référence sans MG : non calculable.</span></div>`;
  if (g.impossible) return `<div class="mini-goal"><b>${label}</b><span class="muted small">Non atteignable avec ces hypothèses.</span></div>`;
  return `<div class="mini-goal"><div class="mini-goal-head"><b>${label}</b><span>${fmt(Math.max(0, g.progress || 0), 0)} %</span></div>
    <div class="bar"><span data-w="${g.progress || 0}"></span></div>
    <span class="muted small">${g.kind === 'bf' ? `Poids théorique ${fmt(g.targetWeight)} kg · ` : ''}${reachText(g)}</span></div>`;
}

function reachText(g) {
  const r = g.reach;
  if (!r) return '—';
  if (r.alreadyReached) return 'atteint';
  if (r.unreachable) return isNum(r.equilibrium) ? `non atteint : équilibre vers ${fmt(r.equilibrium)} kg` : 'non atteint : déficit nul ou négatif';
  if (r.beyondHorizon) return 'au-delà de 10 ans';
  return `date théorique ${frDate(r.date)} · ${g.daysLeft} j${isNum(g.lateBy) && g.lateBy > 0 ? ` · ${g.lateBy} j après la date limite` : ''}`;
}

async function customizeDashboard() {
  const s = state.settings.dashboard;
  const list = s.sections.map((x) => ({ ...x }));
  const draw = (c) => {
    c.innerHTML = `<p class="muted small">Sections affichées sous « Afficher plus de détails ». Les 6 indicateurs principaux restent toujours visibles.</p>
      <div class="cust-list">${list.map((x, i) => `<div class="cust-row">
        <label class="switch"><input type="checkbox" data-vis="${i}" ${x.visible ? 'checked' : ''}><span></span></label>
        <span class="cust-name">${DASHBOARD_SECTIONS[x.id]}</span>
        <button type="button" class="icon-btn sm" data-up="${i}" ${i === 0 ? 'disabled' : ''} aria-label="Monter">↑</button>
        <button type="button" class="icon-btn sm" data-down="${i}" ${i === list.length - 1 ? 'disabled' : ''} aria-label="Descendre">↓</button>
      </div>`).join('')}</div>
      <label class="lrow"><span class="lrow-label">Afficher les détails à l’ouverture</span><label class="switch"><input type="checkbox" id="cust-more" ${s.showMore ? 'checked' : ''}><span></span></label></label>
      <button type="button" class="btn-text" id="cust-expand">Tout déplier</button> <button type="button" class="btn-text" id="cust-collapse">Tout replier</button>`;
    $$('[data-vis]', c).forEach((b) => b.addEventListener('change', () => { list[b.dataset.vis].visible = b.checked; }));
    $$('[data-up]', c).forEach((b) => b.addEventListener('click', () => { const i = +b.dataset.up; [list[i - 1], list[i]] = [list[i], list[i - 1]]; draw(c); }));
    $$('[data-down]', c).forEach((b) => b.addEventListener('click', () => { const i = +b.dataset.down; [list[i + 1], list[i]] = [list[i], list[i + 1]]; draw(c); }));
    $('#cust-expand', c).addEventListener('click', () => { list.forEach((x) => { s.collapsed['home:' + x.id] = false; delete state.open['home:' + x.id]; }); toast('Toutes les sections seront dépliées'); });
    $('#cust-collapse', c).addEventListener('click', () => { list.forEach((x) => { s.collapsed['home:' + x.id] = true; delete state.open['home:' + x.id]; }); toast('Toutes les sections seront repliées'); });
  };
  const ok = await dialog({ title: 'Personnaliser l’accueil', html: '<div id="cust"></div>', onOpen: (c) => draw($('#cust', c)),
    buttons: [{ label: 'Annuler', value: false, cls: 'btn-ghost' }, { label: 'Enregistrer', value: () => ({ more: $('#cust-more').checked }), cls: 'btn-primary' }] });
  if (!ok) return;
  s.sections = list;
  s.showMore = ok.more;
  await saveSettings();
  render(false);
  toast('Accueil personnalisé');
}

// ------------------------------------------------------------- Détails --
function metricSeries(m, key) {
  const s = state.settings;
  switch (key) {
    case 'weight': return m.weighIns.map((e) => ({ date: e.date, value: e.weight }));
    case 'loss': return m.weighIns.map((e) => ({ date: e.date, value: m.ref.weight - e.weight }));
    case 'bf': return m.sorted.filter((e) => isNum(e.bodyFat)).map((e) => ({ date: e.date, value: e.bodyFat, meta: { ...(METHOD_STYLE[e.bfMethod] || METHOD_STYLE.other), label: BF_METHODS[e.bfMethod] || 'méthode ?' } }));
    case 'tdee': return m.weighIns.map((e) => ({ date: e.date, value: deriveEntry(e, s).tdee }));
    case 'kcal': return m.sorted.filter((e) => isNum(e.calories)).map((e) => ({ date: e.date, value: e.calories }));
    case 'protein': return m.sorted.filter((e) => isNum(e.protein)).map((e) => ({ date: e.date, value: e.protein }));
    case 'deficit': return m.sorted.filter((e) => isNum(e.calories)).map((e) => ({ date: e.date, value: deriveEntry(e, s).deficit }));
    default: return [];
  }
}

const METRICS = {
  weight: { title: 'Poids', unit: 'kg', d: 1 },
  loss: { title: 'Perte totale', unit: 'kg', d: 1 },
  bf: { title: 'Masse grasse', unit: '%', d: 1 },
  tdee: { title: 'TDEE estimé', unit: 'kcal', d: 0 },
  kcal: { title: 'Apport calorique', unit: 'kcal', d: 0 },
  protein: { title: 'Protéines', unit: 'g', d: 0 },
  deficit: { title: 'Déficit estimé', unit: 'kcal', d: 0 },
  goal: { title: 'Objectif', unit: 'kg', d: 1 },
};

function renderDetail(root) {
  const key = METRICS[state.arg] ? state.arg : 'weight';
  const M = METRICS[key];
  setTopbar({ title: M.title, back: { href: '#home', label: 'Accueil' } });
  const m = state.model;
  if (!m.latest) { root.innerHTML = '<div class="card empty"><p>Aucune donnée.</p></div>'; return; }
  if (key === 'goal') return renderGoalDetail(root);
  const pts = metricSeries(m, key);
  const last = pts[pts.length - 1];
  const per = state.detailPeriod;
  const from = per === 'all' ? null : addDays(m.today, -(Number(per) - 1));
  const s = state.settings;

  // Évolutions quotidiennes
  const daily = [...pts].reverse().slice(0, 60).map((p, i, arr) => {
    const prev = arr[i + 1];
    const dv = prev ? p.value - prev.value : null;
    const gap = prev ? daysBetween(prev.date, p.date) : null;
    return `<div class="trow"><span>${frDate(p.date, { weekday: 'short', day: 'numeric', month: 'short', year: '2-digit', timeZone: 'UTC' })}</span><b>${fmt(p.value, M.d)}</b><span class="${dv === null ? 'muted' : ''}">${dv === null ? '—' : fmtSigned(dv, M.d)}${gap && gap > 1 ? `<small> / ${gap} j</small>` : ''}</span></div>`;
  }).join('');
  const agg = (fn) => {
    const groups = new Map();
    for (const p of pts) { const k = fn(p.date); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(p.value); }
    const rows = [...groups.entries()].sort((a, b) => (a[0] < b[0] ? 1 : -1));
    return rows.map(([k, v], i) => {
      const avg = mean(v);
      const prev = rows[i + 1] ? mean(rows[i + 1][1]) : null;
      return `<div class="trow"><span>${fn === weekStart ? 'Sem. du ' + frDate(k, { day: 'numeric', month: 'short', year: '2-digit', timeZone: 'UTC' }) : frDate(k, { month: 'long', year: 'numeric', timeZone: 'UTC' })}</span><b>${fmt(avg, M.d)}</b><span>${prev === null ? '—' : fmtSigned(avg - prev, M.d)}<small> · n=${v.length}</small></span></div>`;
    }).join('');
  };
  const thead = (a, b, c) => `<div class="trow thead"><span>${a}</span><span>${b}</span><span>${c}</span></div>`;

  // Prévision et réalité (poids / perte)
  let compare = '';
  if ((key === 'weight' || key === 'loss') && m.planAnchor) {
    const rows = m.weighIns.filter((e) => e.date >= m.planAnchor.date && m.planByDate.get(e.date)).reverse().slice(0, 40).map((e) => {
      const p = m.planByDate.get(e.date).weight;
      return `<div class="trow"><span>${frDate(e.date, { day: 'numeric', month: 'short', timeZone: 'UTC' })}</span><b>${fmt(e.weight)} / ${fmt(p)}</b><span class="${e.weight - p <= 0 ? 'good' : 'bad'}">${fmtSigned(e.weight - p)}</span></div>`;
    }).join('');
    compare = section({ id: `detail:${key}:cmp`, title: 'Prévision et réalité', summary: esc(m.activePlan.name), body: rows ? thead('Date', 'Réel / plan', 'Écart') + rows : '<p class="muted">Pas encore de pesée depuis le début du plan.</p>' });
  }

  const lw = m.latest.weight;
  const calc = {
    weight: `<p>Valeurs saisies. La tendance est une moyenne mobile exponentielle (α = 0,1 par jour) qui atténue les variations d’eau et de digestion : dernière valeur ${fmt(m.trendByDate.get(m.latest.date))} kg.</p><p>Le plan théorique (${esc(m.activePlan.name)}) part de ${fmt(m.planAnchor ? m.planAnchor.weight : NaN)} kg le ${frDate(m.planAnchor && m.planAnchor.date)} et la projection repart de la dernière pesée.</p>`,
    loss: `<p>Perte = poids de référence − poids du jour = ${fmt(m.ref.weight)} − ${fmt(lw)} = <b>${fmtSigned(m.ref.weight - lw)} kg</b>.</p><p>Référence : ${frDate(m.ref.date)} (modifiable dans Réglages). Une variation de poids n’est pas une variation certaine de masse grasse.</p>`,
    bf: `<p>Masse grasse (kg) = poids × % / 100 ; masse maigre = poids − masse grasse.</p><p>Référence du ${frDate(m.ref.date)} : ${fmt(m.ref.weight)} kg × ${fmt(m.ref.bodyFat)} % = ${fmt(m.ref.weight - (m.refLean ?? NaN))} kg de MG, masse maigre ${fmt(m.refLean)} kg.</p><p>MG modélisée = (poids − masse maigre retenue) / poids. Les mesures de méthodes différentes ne sont pas directement comparables.</p>`,
    tdee: (() => { const b = bmr({ weight: lw, height: s.height, age: s.age, sex: s.sex }); return `<p>Mifflin-St Jeor (${s.sex === 'female' ? 'femme' : 'homme'}) : BMR = 10 × ${fmt(lw)} + 6,25 × ${fmt(s.height, 0)} − 5 × ${fmt(s.age, 0)} ${s.sex === 'female' ? '− 161' : '+ 5'} = <b>${fmt(b, 0)} kcal</b>.</p><p>TDEE = BMR × ${fmt(s.multiplier, 2)} = <b>${fmt(b * s.multiplier, 0)} kcal</b>.</p><p>Chaque journée passée garde les paramètres en vigueur lors de sa saisie. Il s’agit d’une estimation, pas d’une mesure.</p>`; })(),
    kcal: '<p>Valeurs saisies. Les moyennes ne comptent que les jours renseignés (n = nombre de jours).</p>',
    protein: `<p>Valeurs saisies.${isNum(m.activePlan.protein) ? ` Cible du plan actif : ${fmt(m.activePlan.protein, 0)} g/jour.` : ''}</p>`,
    deficit: '<p>Déficit estimé = TDEE du jour (Mifflin-St Jeor × multiplicateur) − apport saisi. Positif = déficit, négatif = surplus. Ne pas confondre avec l’apport.</p>',
  }[key];

  const big = key === 'bf' && last ? `${fmt(last.value)}<small> %</small>` : last ? `${key === 'loss' ? fmtSigned(-last.value, M.d) : fmt(last.value, M.d)}<small> ${M.unit}</small>` : '—';
  root.innerHTML = `
    <div class="card detail-hero">
      <span class="label">${last ? `Dernière valeur · ${frDate(last.date, { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' })}` : 'Aucune valeur'}</span>
      <div class="hero-value">${big}</div>
      ${key === 'bf' && last ? methodTag(m.byDate.get(last.date).bfMethod) : ''}
      ${key === 'protein' && isNum(m.activePlan.protein) ? `<span class="muted small">Cible : ${fmt(m.activePlan.protein, 0)} g</span>` : ''}
    </div>
    <div class="card always">
      <div class="chips">${[['30', '30 j'], ['90', '90 j'], ['180', '6 mois'], ['365', '1 an'], ['all', 'Tout']].map(([k, v]) => `<button type="button" class="chip ${per === k ? 'on' : ''}" data-dp="${k}">${v}</button>`).join('')}</div>
      <div id="detail-chart"></div>
    </div>
    ${section({ id: `detail:${key}:daily`, title: 'Évolutions quotidiennes', summary: `${pts.length} valeur${pts.length > 1 ? 's' : ''}`, open: true, body: pts.length ? thead('Date', 'Valeur', 'Variation') + daily + (pts.length > 60 ? '<p class="muted small">60 dernières valeurs. Historique complet dans l’onglet Historique.</p>' : '') : '<p class="muted">Aucune donnée.</p>' })}
    ${section({ id: `detail:${key}:week`, title: 'Moyennes hebdomadaires', summary: '', body: pts.length ? thead('Semaine', 'Moyenne', 'vs préc.') + agg(weekStart) : '<p class="muted">Aucune donnée.</p>' })}
    ${section({ id: `detail:${key}:month`, title: 'Moyennes mensuelles', summary: '', body: pts.length ? thead('Mois', 'Moyenne', 'vs préc.') + agg(monthStart) : '<p class="muted">Aucune donnée.</p>' })}
    ${compare}
    ${section({ id: `detail:${key}:calc`, title: 'Comment c’est calculé', summary: '', body: calc })}
    <a class="btn btn-ghost btn-block" href="#history">Ouvrir le suivi complet</a>`;
  $$('[data-dp]', root).forEach((b) => b.addEventListener('click', () => { state.detailPeriod = b.dataset.dp; render(false); }));
  const c = $('#detail-chart', root);
  if (key === 'weight') weightChart(c, from, m.endDate);
  else if (key === 'bf') bfChart(c, from, m.endDate);
  else {
    const extra = [];
    if (key === 'loss') extra.push({ name: 'Plan théorique', color: C.plan, kind: 'line', dash: '5 4', points: m.plan.map((p) => ({ date: p.date, value: m.ref.weight - p.weight })) });
    if (key === 'tdee') extra.push({ name: 'TDEE projeté', color: C.proj, kind: 'line', dash: '2 4', points: m.projection.map((p) => ({ date: p.date, value: p.tdee })) });
    if (key === 'protein' && isNum(m.activePlan.protein) && pts.length) extra.push({ name: 'Cible', color: C.plan, kind: 'line', dash: '5 4', points: [{ date: from || pts[0].date, value: m.activePlan.protein }, { date: m.today, value: m.activePlan.protein }] });
    lineChart(c, { unit: ' ' + M.unit, decimals: M.d, from, to: key === 'loss' || key === 'tdee' ? m.endDate : m.today,
      series: [{ name: M.title, color: C.real, kind: pts.length > 40 ? 'line' : 'linedots', points: pts, shape: 'circle' }, ...extra] });
  }
}

function renderGoalDetail(root) {
  const m = state.model;
  const goals = buildPlanGoals(m);
  const others = buildGoals(m);
  root.innerHTML = `
    <p class="muted small pad">Objectifs du plan actif <b>${esc(m.activePlan.name)}</b>. Progression mesurée depuis le début du plan (${m.planAnchor ? `${fmt(m.planAnchor.weight)} kg le ${frDate(m.planAnchor.date)}` : '—'}).</p>
    <div class="list">${goals.length ? goals.map((g) => goalCard(g, true)).join('') : '<div class="card"><p class="muted">Aucun objectif chiffré : modifie le plan.</p></div>'}</div>
    <div class="card always"><h3>Trajectoire</h3><div id="goal-chart"></div></div>
    ${section({ id: 'detail:goal:levels', title: 'Paliers de masse grasse', summary: `${others.length} paliers`, body: `<p class="muted small">Dates théoriques selon le plan actif ; progression depuis la référence.</p><div class="list">${others.map((g) => goalCard(g, false)).join('')}</div>` })}
    ${section({ id: 'detail:goal:calc', title: 'Comment c’est calculé', body: `<p>Masse maigre de référence : ${fmt(m.refLean)} kg (${frDate(m.ref.date)}).</p><p>Poids cible = (MM réf. − f × poids réf.) ÷ (1 − MG cible − f), avec f = part de la perte venant de la masse maigre (${m.f ? fmt(m.f * 100, 0) + ' %' : '0, masse maigre constante'}).</p><p>Date théorique : simulation jour par jour depuis la dernière pesée, TDEE recalculé chaque jour, ${m.pp.mode === 'deficit' ? `déficit constant de ${fmt(m.pp.deficit, 0)} kcal` : `apport constant de ${fmt(m.pp.kcal, 0)} kcal`}, ${fmt(state.settings.kcalPerKg, 0)} kcal/kg.</p>` })}`;
  const targets = goals.filter((g) => isNum(g.targetWeight));
  weightChart($('#goal-chart', root), m.planAnchor ? m.planAnchor.date : null, m.endDate, targets.map((g, i) => ({
    name: g.kind === 'weight' ? `Cible ${fmt(g.targetWeight)} kg` : `Cible ${fmt(g.bf, 0)} %`, color: 'var(--c3)', kind: 'line', dash: i ? '2 3' : '8 4', width: 1.5,
    points: [{ date: m.planAnchor ? m.planAnchor.date : m.latest.date, value: g.targetWeight }, { date: m.endDate, value: g.targetWeight }],
  })));
}

function goalCard(g, isPlan) {
  const title = g.kind === 'weight' ? `Poids cible : ${fmt(g.targetWeight)} kg` : `${fmt(g.bf, g.bf % 1 ? 1 : 0)} % de masse grasse`;
  const zone = g.kind === 'bf' && g.bf >= 10 && g.bf <= 13 ? '<span class="tag tag-zone">Zone de maintien visée 10–13 %</span>' : '';
  const extreme = g.extreme || (g.kind === 'bf' && g.bf < 8)
    ? '<p class="warn">⚠ Niveau extrêmement bas : ni une cible de santé ni un niveau de maintien. À n’envisager que ponctuellement et avec un encadrement médical.</p>' : '';
  if (g.noLean || g.impossible) {
    return `<div class="card goal"><h3>${title}</h3>${extreme}<p class="muted">${g.noLean ? 'Référence sans MG : non calculable.' : 'Non atteignable avec ces hypothèses de masse maigre.'}</p></div>`;
  }
  const p = isNum(g.progress) ? g.progress : 0;
  return `<div class="card goal ${isPlan ? 'is-plan' : ''}">
    <div class="goal-head"><h3>${title}</h3><span class="pct">${fmt(Math.max(0, p), 0)} %</span></div>
    ${zone}${extreme}
    <div class="bar"><span data-w="${p}"></span></div>
    <div class="kv-grid">
      <span>Poids théorique<b>${fmt(g.targetWeight)} kg</b></span>
      <span>Masse grasse<b>${isNum(g.fatKg) ? fmt(g.fatKg) + ' kg' : '—'}${g.kind === 'weight' && isNum(g.bfAtTarget) ? ` · ${fmt(g.bfAtTarget)} %` : ''}</b></span>
      <span>Masse maigre retenue<b>${isNum(g.lean) ? fmt(g.lean) + ' kg' : '—'}</b></span>
      <span>Date théorique<b>${g.reach && g.reach.date ? frDate(g.reach.date) : '—'}</b></span>
      <span>Jours restants<b>${isNum(g.daysLeft) ? g.daysLeft : '—'}</b></span>
      <span>Reste<b>${isNum(g.remainingKg) ? fmt(Math.max(0, g.remainingKg)) + ' kg' : '—'}</b></span>
    </div>
    ${g.reach && !g.reach.date ? `<p class="muted small">${reachText(g)}</p>` : ''}
    ${isNum(g.lateBy) && g.lateBy > 0 ? `<p class="warn small">Atteinte théorique ${g.lateBy} j après la date limite du plan.</p>` : ''}
  </div>`;
}

// --------------------------------------------------------------- Saisie --
function renderAdd(root) {
  const editing = state.arg ? state.entries.find((e) => e.date === state.arg) : null;
  if (state.arg && !editing) { location.hash = '#add'; return; }
  setTopbar({ title: editing ? 'Modifier la journée' : 'Nouvelle journée', back: editing ? { href: '#history', label: 'Suivi' } : null });
  const e = editing || { date: todayISO(), bfMethod: lastMethod() };
  const field = (id, label, value, unitTxt, mode = 'decimal', ph = '') => `
    <label class="frow"><span>${label}</span><span class="frow-input"><input id="f-${id}" name="${id}" type="text" inputmode="${mode}" autocomplete="off" placeholder="${ph}" value="${esc(value)}"><em>${unitTxt}</em></span></label>`;
  const lastW = state.model.latest ? state.model.latest.weight : null;
  root.innerHTML = `
    <form id="entry-form" class="entry-form" novalidate>
      <div class="card weight-card">
        <label class="date-pill"><input id="f-date" name="date" type="date" value="${e.date}" required></label>
        <div class="weight-input"><input id="f-weight" name="weight" type="text" inputmode="decimal" autocomplete="off" placeholder="${isNum(lastW) ? inVal(lastW) : '0,0'}" value="${esc(inVal(e.weight))}" aria-label="Poids en kg"><span>kg</span></div>
        <span class="muted small">Poids <i>facultatif si tu saisis autre chose</i>${isNum(lastW) && !editing ? ` · dernier : ${fmt(lastW)} kg` : ''}</span>
      </div>

      <div class="group">
        <div class="group-title">Composition</div>
        ${field('bodyFat', 'Masse grasse', inVal(e.bodyFat), '%')}
        <label class="frow"><span>Méthode</span><span class="frow-input"><select id="f-bfMethod" name="bfMethod">
          <option value="">—</option>
          ${Object.entries(BF_METHODS).map(([k, v]) => `<option value="${k}" ${e.bfMethod === k ? 'selected' : ''}>${v}</option>`).join('')}
        </select></span></label>
      </div>

      <div class="group">
        <div class="group-title">Nutrition et énergie</div>
        ${field('calories', 'Apport calorique', inVal(e.calories), 'kcal', 'numeric')}
        ${field('protein', 'Protéines', inVal(e.protein), 'g', 'numeric')}
        ${field('tdee', 'Dépense du jour (TDEE)<small>facultatif : sinon estimée</small>', inVal(e.tdee), 'kcal', 'numeric', 'estimée')}
        ${field('deficit', 'Déficit du jour<small>facultatif : sinon TDEE − apport</small>', inVal(e.deficit), 'kcal', 'text', 'calculé')}
      </div>

      <div id="calc-preview" class="preview card"></div>

      ${section({ id: 'add:more', title: 'Plus de détails', summary: 'taille, pas, activité, note', open: !!(isNum(e.waist) || isNum(e.steps) || e.activity || e.comment), cls: 'group-sect',
        body: `<div class="group flat">
          ${field('waist', 'Tour de taille', inVal(e.waist), 'cm')}
          ${field('steps', 'Pas', isNum(e.steps) ? String(e.steps) : '', 'pas', 'numeric')}
          <label class="frow"><span>Activité</span><span class="frow-input"><input id="f-activity" name="activity" type="text" value="${esc(e.activity || '')}" placeholder="ex. musculation 1 h"></span></label>
          <label class="frow col"><span>Commentaire</span><textarea id="f-comment" name="comment" rows="2">${esc(e.comment || '')}</textarea></label>
        </div>` })}

      <div id="form-errors" class="errors" hidden></div>
      <button type="submit" class="btn btn-primary btn-block btn-lg" id="btn-save">${editing ? 'Enregistrer les modifications' : 'Enregistrer'}</button>
      ${editing ? '<button type="button" class="btn btn-danger-ghost btn-block" id="btn-delete">Supprimer cette journée</button>' : ''}
      <p class="muted small center">Les champs vides restent vides : aucune valeur n’est inventée.</p>
    </form>`;
  const form = $('#entry-form', root);
  const preview = () => {
    const w = num($('#f-weight').value); const bf = num($('#f-bodyFat').value);
    const p = editing && editing.snapshot ? editing.snapshot : state.settings;
    const date = $('#f-date').value || todayISO();
    const draft = { date, weight: w, bodyFat: bf, calories: num($('#f-calories').value), tdee: num($('#f-tdee').value), deficit: num($('#f-deficit').value), snapshot: p };
    for (const k of Object.keys(draft)) if (Number.isNaN(draft[k]) || draft[k] === null) delete draft[k];
    const fbW = isNum(w) ? null : state.model.weightAt(date);
    const der = deriveEntry(draft, { ...state.settings, ...p }, fbW);
    const out = [];
    if (isNum(w) && isNum(bf)) out.push(['Masse grasse', `${fmt(w * bf / 100)} kg`], ['Masse maigre est.', `${fmt(w - w * bf / 100)} kg`]);
    if (isNum(der.bmr) && !isNum(draft.tdee)) out.push(['BMR', `${fmt(der.bmr, 0)} kcal`]);
    if (isNum(der.tdee)) out.push([isNum(draft.tdee) ? 'TDEE saisi' : `TDEE estimé${isNum(w) ? '' : ' (dernier poids)'}`, `${fmt(der.tdee, 0)} kcal`]);
    if (isNum(der.deficit)) {
      const src = { manual: 'saisi', tdee: 'TDEE saisi − apport', computed: 'TDEE estimé − apport' }[der.deficitSource];
      out.push([`${der.deficit >= 0 ? 'Déficit' : 'Surplus'} retenu · ${src}`, `${fmt(Math.abs(der.deficit), 0)} kcal`]);
    } else if (isNum(draft.tdee) || isNum(w)) out.push(['Déficit', 'inconnu sans apport']);
    const pv = $('#calc-preview');
    pv.innerHTML = out.map(([a, b]) => `<span><small>${a}</small><b>${b}</b></span>`).join('');
    pv.classList.toggle('hidden', !out.length);
  };
  form.addEventListener('input', preview);
  preview();
  form.addEventListener('submit', (ev) => { ev.preventDefault(); submitEntry(editing); });
  if (editing) $('#btn-delete').addEventListener('click', () => deleteEntry(editing.date));
  const focus = state.addFocus; state.addFocus = null;
  if (focus && $('#f-' + focus)) setTimeout(() => { const el = $('#f-' + focus); el.focus({ preventScroll: true }); el.scrollIntoView({ block: 'center' }); }, 80);
  else if (!editing) setTimeout(() => $('#f-weight').focus({ preventScroll: true }), 80);
}

function lastMethod() {
  const withBF = sortEntries(state.entries).filter((e) => e.bfMethod);
  return withBF.length ? withBF[withBF.length - 1].bfMethod : '';
}

async function submitEntry(editing) {
  const errs = [];
  const date = $('#f-date').value;
  if (!isValidISODate(date)) errs.push('Date invalide.');
  const vals = {};
  const labels = { weight: 'poids', bodyFat: 'masse grasse', calories: 'apport calorique', protein: 'protéines', tdee: 'dépense (TDEE)', deficit: 'déficit', waist: 'tour de taille', steps: 'pas' };
  for (const k of Object.keys(labels)) {
    const v = num($('#f-' + k).value);
    if (Number.isNaN(v)) errs.push(`Valeur non numérique : ${labels[k]}.`);
    vals[k] = Number.isNaN(v) ? null : v;
  }
  const hasText = $('#f-activity').value.trim() || $('#f-comment').value.trim();
  if (!Object.values(vals).some(isNum) && !hasText) errs.push('Saisis au moins une valeur (poids, calories, déficit…).');
  if (isNum(vals.bodyFat) && !isNum(vals.weight)) errs.push('La masse grasse nécessite le poids du même jour.');
  const box = $('#form-errors');
  if (errs.length) { box.innerHTML = errs.map(esc).join('<br>'); box.hidden = false; box.scrollIntoView({ block: 'center', behavior: 'smooth' }); return; }
  box.hidden = true;
  const now = new Date().toISOString();
  const entry = {
    date,
    weight: vals.weight,
    bodyFat: vals.bodyFat,
    bfMethod: $('#f-bfMethod').value || null,
    calories: vals.calories,
    protein: vals.protein,
    tdee: vals.tdee,
    deficit: vals.deficit,
    waist: vals.waist,
    steps: vals.steps,
    activity: $('#f-activity').value.trim() || null,
    comment: $('#f-comment').value.trim() || null,
    // Paramètres figés au moment de la saisie : l'historique n'est pas
    // modifié si les réglages changent ensuite.
    snapshot: editing && editing.snapshot ? editing.snapshot : {
      sex: state.settings.sex, age: state.settings.age, height: state.settings.height, multiplier: state.settings.multiplier,
    },
    createdAt: editing ? editing.createdAt || now : now,
    updatedAt: now,
  };
  if (!isNum(entry.bodyFat)) entry.bfMethod = null;
  for (const k of Object.keys(entry)) if (entry[k] === null) delete entry[k];

  const clash = state.entries.find((e) => e.date === date && (!editing || editing.date !== date));
  if (clash) {
    const ok = await confirmDialog('Une entrée existe déjà',
      `<p>Une journée est déjà enregistrée le <b>${frDate(date)}</b> (${isNum(clash.weight) ? `${fmt(clash.weight)} kg` : 'sans pesée'}${isNum(clash.bodyFat) ? `, ${fmt(clash.bodyFat)} %` : ''}${isNum(clash.calories) ? `, ${fmt(clash.calories, 0)} kcal` : ''}).</p><p>Veux-tu la <b>remplacer</b> par cette saisie ?</p>`,
      'Remplacer', true);
    if (!ok) return;
  }
  const warnings = checkEntry(entry, state.entries.filter((e) => !editing || e.date !== editing.date));
  if (warnings.length) {
    const ok = await confirmDialog('Données à vérifier',
      `<ul class="warn-list">${warnings.map((w) => `<li>${esc(w)}</li>`).join('')}</ul><p class="muted">Tu peux enregistrer quand même.</p>`,
      'Enregistrer quand même');
    if (!ok) return;
  }
  try {
    if (editing || clash) await db.replace(editing ? editing.date : null, entry);
    else await db.add(entry);
  } catch (err) {
    toast('Erreur d’enregistrement : ' + err.message);
    return;
  }
  state.entries = await db.getAll();
  recompute();
  toast(editing ? 'Journée modifiée' : 'Journée enregistrée');
  location.hash = '#home';
}

async function deleteEntry(date) {
  const ok = await confirmDialog('Supprimer cette journée ?', `<p>La saisie du <b>${frDate(date)}</b> sera définitivement supprimée.</p>`, 'Supprimer', true);
  if (!ok) return;
  if (date === state.settings.referenceDate) toast('Attention : c’était la mesure de référence.');
  await db.remove(date);
  state.entries = await db.getAll();
  recompute();
  toast('Journée supprimée');
  location.hash = '#history';
}

// ----------------------------------------------------------- Historique --
function renderHistory(root) {
  setTopbar({ title: 'Suivi', actions: gearAction });
  const tab = state.seg.history;
  root.innerHTML = `${segmented('history', [['journal', 'Journal'], ['table', 'Tableau'], ['charts', 'Graphiques'], ['reports', 'Bilans']], tab)}<div id="history-body"></div>`;
  $$('[data-seg]', root).forEach((b) => b.addEventListener('click', () => { state.seg.history = b.dataset.seg; render(false); }));
  const body = $('#history-body', root);
  if (!state.model.ref) { body.innerHTML = '<div class="card empty"><p>Aucune donnée.</p><a class="btn btn-primary" href="#add">Ajouter une journée</a></div>'; return; }
  if (tab === 'table') renderTable(body);
  else if (tab === 'charts') renderCharts(body);
  else if (tab === 'reports') renderReports(body);
  else renderJournal(body);
}

function entryValues(e) {
  const der = deriveEntry(e, state.settings, state.model.weightAt(e.date));
  return `<div class="entry-vals">
    ${isNum(e.weight) ? `<span><b>${fmt(e.weight)}</b> kg</span>` : '<span class="muted">sans pesée</span>'}
    ${isNum(e.bodyFat) ? `<span><b>${fmt(e.bodyFat)}</b> % ${methodTag(e.bfMethod)}</span>` : ''}
    ${isNum(der.leanKg) ? `<span>MM ${fmt(der.leanKg)} kg</span>` : ''}
    ${isNum(e.calories) ? `<span>${fmt(e.calories, 0)} kcal</span>` : ''}
    ${isNum(e.protein) ? `<span>${fmt(e.protein, 0)} g prot.</span>` : ''}
    ${isNum(e.waist) ? `<span>taille ${fmt(e.waist)} cm</span>` : ''}
    ${isNum(e.steps) ? `<span>${fmt(e.steps, 0)} pas</span>` : ''}
    <span class="muted">TDEE est. ${fmt(der.tdee, 0)}</span>
  </div>
  ${e.activity ? `<div class="entry-txt">${esc(e.activity)}</div>` : ''}
  ${e.comment ? `<div class="entry-txt muted">${esc(e.comment)}</div>` : ''}`;
}

function renderJournal(body) {
  const list = sortEntries(state.entries).reverse();
  const refDate = state.model.ref ? state.model.ref.date : null;
  const byMonth = new Map();
  list.forEach((e, i) => {
    const k = monthStart(e.date);
    if (!byMonth.has(k)) byMonth.set(k, []);
    const prev = list.slice(i + 1).find((x) => isNum(x.weight));
    byMonth.get(k).push({ e, prev });
  });
  let first = true;
  const html = [...byMonth.entries()].map(([k, items]) => {
    const ws = items.map((x) => x.e.weight).filter(isNum);
    const sum = `${items.length} j · moy. ${fmt(mean(ws))} kg`;
    const rows = items.map(({ e, prev }) => {
      const warns = checkEntry(e, state.entries).filter((w) => !w.includes('futur'));
      const dv = prev && isNum(e.weight) ? e.weight - prev.weight : null;
      const der = deriveEntry(e, state.settings, state.model.weightAt(e.date));
      return `<a class="jrow" href="#add/${e.date}">
        <span class="jdate"><b>${frDate(e.date, { day: 'numeric', timeZone: 'UTC' })}</b><small>${frDate(e.date, { weekday: 'short', timeZone: 'UTC' })}</small></span>
        <span class="jmain">${isNum(e.weight) ? `<b>${fmt(e.weight)} kg</b>` : '<b class="muted">Sans pesée</b>'}${deltaChip(dv)}
          <span class="jtags">${isNum(der.deficit) ? `<span class="tag">${der.deficit >= 0 ? 'déficit' : 'surplus'} ${fmt(Math.abs(der.deficit), 0)}${der.deficitSource === 'manual' ? ' (saisi)' : ''}</span>` : ''}${isNum(e.bodyFat) ? `<span class="tag tag-${e.bfMethod || 'other'}">${fmt(e.bodyFat)} %</span>` : ''}${isNum(e.calories) ? `<span class="tag">${fmt(e.calories, 0)} kcal</span>` : ''}${isNum(e.protein) ? `<span class="tag">${fmt(e.protein, 0)} g</span>` : ''}${e.date === refDate ? '<span class="tag tag-ref">Référence</span>' : ''}${warns.length ? '<span class="tag tag-warn">à vérifier</span>' : ''}${e.comment ? '<span class="tag">note</span>' : ''}</span>
        </span>${ICON.chevron}</a>`;
    }).join('');
    const out = section({ id: 'journal:' + k, title: frDate(k, { month: 'long', year: 'numeric', timeZone: 'UTC' }), summary: sum, open: first, cls: 'month' , body: `<div class="jlist">${rows}</div>` });
    first = false;
    return out;
  }).join('');
  body.innerHTML = html;
}

function renderTable(body) {
  const t = state.settings.table;
  const all = buildTable(state.model, t);
  // Affichage par tranches : seules les ~200 dernières lignes passées sont
  // dessinées au départ (fluidité sur iPhone), le reste à la demande.
  const limit = state.tableLimit || 200;
  const past = all.filter((r) => r.date <= state.model.today).length;
  const hidden = Math.max(0, past - limit);
  const rows = hidden ? all.slice(hidden) : all;
  const cols = Object.keys(OPT_COLS).filter((k) => t.cols.includes(k));
  const periodBtns = [['all', 'Tout'], ['7', '7 j'], ['30', '30 j'], ['60', '60 j'], ['90', '90 j']];
  const cell = (r, k) => {
    const v = r[k];
    if (!isNum(v)) return '<td class="muted">—</td>';
    switch (k) {
      case 'fatKg': case 'leanKg': case 'plan': return `<td>${fmt(v)}</td>`;
      case 'gapToPlan': return `<td class="${v <= 0 ? 'good' : 'bad'}">${fmtSigned(v)}</td>`;
      default: return `<td>${fmt(v, 0)}</td>`;
    }
  };
  const today = state.model.today;
  body.innerHTML = `
    <div class="chips scroll">${periodBtns.map(([k, v]) => `<button type="button" class="chip ${t.period === k ? 'on' : ''}" data-period="${k}">${v}</button>`).join('')}</div>
    ${section({ id: 'table:opts', title: 'Options d’affichage', summary: `${cols.length} colonne${cols.length > 1 ? 's' : ''} en plus`, body: `
      <label class="lrow"><span class="lrow-label">Projection future</span><label class="switch"><input type="checkbox" id="t-future" ${t.future ? 'checked' : ''}><span></span></label></label>
      <label class="lrow"><span class="lrow-label">Jours sans pesée</span><label class="switch"><input type="checkbox" id="t-gaps" ${t.gaps ? 'checked' : ''}><span></span></label></label>
      <div class="group-title">Colonnes complémentaires</div>
      <div class="chips">${Object.entries(OPT_COLS).map(([k, v]) => `<label class="chip check ${t.cols.includes(k) ? 'on' : ''}"><input type="checkbox" data-col="${k}" ${t.cols.includes(k) ? 'checked' : ''}>${v}</label>`).join('')}</div>` })}
    <div class="legend-row">
      <span><i class="dot real"></i>Mesure</span>
      <span><i class="dot gap"></i>Sans pesée (modèle)</span>
      <span><i class="dot proj"></i>Projection</span>
      <span><i class="tagm">m</i>MG modélisée</span>
    </div>
    ${hidden ? `<button type="button" class="btn btn-ghost btn-block" id="t-more">Afficher ${Math.min(hidden, 200)} jours précédents (${hidden} masqués)</button>` : ''}
    <div class="table-wrap" id="table-wrap">
      <table class="data">
        <thead><tr><th>Date</th><th>Poids</th><th>MG est.</th><th>Perte cum.</th>${cols.map((k) => `<th>${OPT_COLS[k]}</th>`).join('')}</tr></thead>
        <tbody>${rows.map((r) => `
          <tr class="r-${r.type}${r.date === today ? ' today' : ''}${r.date === state.model.ref.date ? ' ref' : ''}" ${r.type === 'real' || r.entry ? `data-edit="${r.date}"` : ''}>
            <td class="date"><i class="dot ${r.type === 'projection' ? 'proj' : r.type}"></i>${frDate(r.date, { day: '2-digit', month: '2-digit', year: '2-digit', timeZone: 'UTC' })}</td>
            <td class="w">${r.type === 'gap' ? `<span class="muted">${isNum(r.estimate) ? '≈' + fmt(r.estimate) : '—'}</span>` : fmt(r.weight)}</td>
            <td>${isNum(r.bf) ? `${fmt(r.bf)} %${r.bfSource === 'model' ? '<i class="tagm">m</i>' : ''}` : '<span class="muted">—</span>'}</td>
            <td>${isNum(r.loss) ? fmtSigned(r.loss) : '<span class="muted">—</span>'}</td>
            ${cols.map((k) => cell(r, k)).join('')}
          </tr>`).join('')}
        </tbody>
      </table>
    </div>
    <p class="footnote">Perte cumulée par rapport à la référence du ${frDate(state.model.ref.date)} (${fmt(state.model.ref.weight)} kg). Plan et projection : <b>${esc(state.model.activePlan.name)}</b>. Touche une ligne réelle pour la modifier. « m » : MG calculée par le modèle (${state.model.f ? `perte de masse maigre ${fmt(state.model.f * 100, 0)} %` : 'masse maigre constante'}), pas une mesure.</p>
    ${estimateNote}`;
  const save = async () => { await db.setMeta('settings', state.settings); render(false); };
  $$('[data-period]', body).forEach((b) => b.addEventListener('click', () => { t.period = b.dataset.period; save(); }));
  $('#t-future', body).addEventListener('change', (e) => { t.future = e.target.checked; save(); });
  $('#t-gaps', body).addEventListener('change', (e) => { t.gaps = e.target.checked; save(); });
  $$('[data-col]', body).forEach((c) => c.addEventListener('change', () => {
    t.cols = $$('[data-col]', body).filter((x) => x.checked).map((x) => x.dataset.col); save();
  }));
  const more = $('#t-more', body);
  if (more) more.addEventListener('click', () => { state.tableLimit = limit + 200; render(false); });
  $$('[data-edit]', body).forEach((tr) => tr.addEventListener('click', () => { location.hash = '#add/' + tr.dataset.edit; }));
  const todayRow = $('tr.today', body) || $$('tr.r-real', body).pop();
  if (todayRow) $('#table-wrap', body).scrollTop = Math.max(0, todayRow.offsetTop - 120);
}

function chartRange() {
  const p = state.settings.chartPeriod;
  const m = state.model;
  if (p === 'all') return { from: null, to: m.endDate };
  return { from: addDays(m.today, -(Number(p) - 1)), to: m.endDate };
}

function weightChart(container, from, to, extra = []) {
  const m = state.model;
  if (!m.ref) return;
  const end = to || m.endDate;
  lineChart(container, {
    unit: ' kg', from, to: end,
    series: [
      { name: 'Poids réel', color: C.real, kind: 'linedots', points: m.weighIns.map((e) => ({ date: e.date, value: e.weight })), shape: 'circle', width: 1.5 },
      { name: 'Tendance', color: C.trend, kind: 'line', points: m.trend.map((t) => ({ date: t.date, value: t.value })), width: 2.5 },
      { name: 'Plan théorique', color: C.plan, kind: 'line', dash: '5 4', points: m.plan.filter((p) => p.date <= end).map((p) => ({ date: p.date, value: p.weight })) },
      { name: 'Projection', color: C.proj, kind: 'line', dash: '2 4', points: m.projection.map((p) => ({ date: p.date, value: p.weight })) },
      ...extra,
    ],
  });
}

function bfChart(container, from, to) {
  const m = state.model;
  const used = [...new Set(m.sorted.filter((e) => isNum(e.bodyFat)).map((e) => e.bfMethod || 'other'))];
  const modelLine = m.weighIns.map((e) => { const c = modelBF(m, e.date, e.weight); return c ? { date: e.date, value: c.bfPct } : null; }).filter(Boolean);
  const projLine = m.projection.map((p) => { const c = modelBF(m, p.date, p.weight); return c ? { date: p.date, value: c.bfPct } : null; }).filter(Boolean);
  lineChart(container, {
    unit: ' %', from, to,
    series: [
      ...used.map((k) => ({
        name: BF_METHODS[k], color: METHOD_STYLE[k].color, shape: METHOD_STYLE[k].shape, kind: 'dots',
        points: m.sorted.filter((e) => isNum(e.bodyFat) && (e.bfMethod || 'other') === k).map((e) => ({ date: e.date, value: e.bodyFat })),
      })),
      { name: 'Modèle (pesées)', color: C.neutral, kind: 'line', points: modelLine, width: 1.5 },
      { name: 'Projection', color: C.proj, kind: 'line', dash: '2 4', points: projLine },
    ],
    note: `Les mesures de méthodes différentes ne sont pas directement comparables. Le modèle part de la référence du ${frDate(m.ref.date)}.`,
  });
}

function renderCharts(body) {
  const m = state.model;
  const per = [['30', '30 j'], ['90', '90 j'], ['180', '6 mois'], ['365', '1 an'], ['all', 'Tout']];
  const { from, to } = chartRange();
  body.innerHTML = `
    <div class="chips scroll">${per.map(([k, v]) => `<button type="button" class="chip ${state.settings.chartPeriod === k ? 'on' : ''}" data-cp="${k}">${v}</button>`).join('')}</div>
    <div class="card always"><h3>Poids</h3><div id="c-weight"></div></div>
    ${section({ id: 'charts:bf', title: 'Masse grasse (%)', open: true, body: lazyChart('c-bf', (c) => bfChart(c, from, to)) })}
    ${section({ id: 'charts:comp', title: 'Masse grasse et masse maigre (kg)', open: true, body: lazyChart('c-comp', (c) => {
      const measured = m.sorted.filter((e) => isNum(e.bodyFat) && isNum(e.weight));
      const ml = (k) => [...m.weighIns.map((e) => ({ d: e.date, c: modelBF(m, e.date, e.weight) })), ...m.projection.slice(1).map((p) => ({ d: p.date, c: modelBF(m, p.date, p.weight) }))].filter((x) => x.c).map((x) => ({ date: x.d, value: x.c[k] }));
      lineChart(c, { unit: ' kg', from, to, series: [
        { name: 'MG mesurée', color: C.fat, kind: 'dots', shape: 'circle', points: measured.map((e) => ({ date: e.date, value: e.weight * e.bodyFat / 100 })) },
        { name: 'MM mesurée', color: C.lean, kind: 'dots', shape: 'square', points: measured.map((e) => ({ date: e.date, value: e.weight - e.weight * e.bodyFat / 100 })) },
        { name: 'MG modèle', color: C.fat, kind: 'line', dash: '2 4', points: ml('fat') },
        { name: 'MM modèle', color: C.lean, kind: 'line', dash: '2 4', points: ml('lean') },
      ] });
    }) })}
    ${section({ id: 'charts:energy', title: 'TDEE estimé et apport calorique', open: true, body: lazyChart('c-energy', (c) => {
      const kc = m.sorted.filter((e) => isNum(e.calories));
      lineChart(c, { unit: ' kcal', decimals: 0, from, to, emptyText: 'Aucune donnée de TDEE ou d’apport sur cette période.', series: [
        { name: 'TDEE estimé', color: C.tdee, kind: 'line', points: m.weighIns.map((e) => ({ date: e.date, value: deriveEntry(e, state.settings).tdee })) },
        { name: 'TDEE projeté', color: C.tdee, kind: 'line', dash: '2 4', points: m.projection.map((p) => ({ date: p.date, value: p.tdee })) },
        { name: 'Apport réel', color: C.kcal, kind: 'dots', shape: 'diamond', points: kc.map((e) => ({ date: e.date, value: e.calories })) },
        { name: 'Apport du plan', color: C.neutral, kind: 'line', dash: '5 4', width: 1.5, points: m.projection.map((p) => ({ date: p.date, value: p.kcal })) },
      ] });
    }) })}
    ${estimateNote}`;
  $$('[data-cp]', body).forEach((b) => b.addEventListener('click', async () => {
    state.settings.chartPeriod = b.dataset.cp; await db.setMeta('settings', state.settings); render(false);
  }));
  weightChart($('#c-weight', body), from, to);
  drawOpenLazyCharts(body);
}

// ---------------------------------------------------------------- Plans --
function energyLine(plan, weight) {
  const e = isNum(weight) ? planEnergyAt(state.settings, plan, weight) : null;
  if (plan.energyMode === 'deficit') {
    return `Déficit <b>${fmt(plan.deficit, 0)} kcal/j</b>${e ? ` · apport ≈ ${fmt(e.kcal, 0)} kcal aujourd’hui` : ''}`;
  }
  return `Apport <b>${fmt(plan.kcal, 0)} kcal/j</b>${e ? ` · déficit ≈ ${fmt(e.deficit, 0)} kcal aujourd’hui` : ''}`;
}

function goalsLine(plan, m) {
  const parts = [];
  if ((plan.goalType === 'weight' || plan.goalType === 'both') && isNum(plan.targetWeight)) parts.push(`${fmt(plan.targetWeight)} kg`);
  if ((plan.goalType === 'bf' || plan.goalType === 'both') && isNum(plan.targetBF)) {
    const tw = m && m.refLean !== null && m.refLean !== undefined ? targetWeightForBF({ lean0: m.refLean, weight0: m.ref.weight, targetBFPct: plan.targetBF, leanLossFraction: plan.bfMode === 'custom' ? (plan.leanLossPct || 0) / 100 : 0 }) : null;
    parts.push(`${fmt(plan.targetBF, plan.targetBF % 1 ? 1 : 0)} % MG${isNum(tw) ? ` (≈ ${fmt(tw)} kg)` : ''}`);
  }
  return parts.join(' + ') || 'aucun objectif chiffré';
}

function renderPlans(root) {
  setTopbar({ title: 'Objectifs', actions: gearAction });
  const tab = state.seg.plans;
  root.innerHTML = `${segmented('plans', [['progress', 'Progression'], ['list', 'Plans'], ['projection', 'Projection'], ['compare', 'Comparer']], tab)}<div id="plans-body"></div>`;
  $$('[data-seg]', root).forEach((b) => b.addEventListener('click', () => { state.seg.plans = b.dataset.seg; render(false); }));
  const body = $('#plans-body', root);
  if (tab === 'progress') renderProgress(body);
  else if (tab === 'projection') renderProjection(body);
  else if (tab === 'compare') renderCompare(body);
  else renderPlanList(body);
}

function renderPlanList(body) {
  const s = state.settings;
  const m = state.model;
  const w = m.latest ? m.latest.weight : null;
  const act = activePlan(s);
  const others = s.plans.filter((p) => p.id !== act.id && !p.archived);
  const archived = s.plans.filter((p) => p.archived);
  const since = [...s.planLog].reverse().find((l) => l.planId === act.id);
  const goals = m.latest ? buildPlanGoals(m) : [];
  const card = (p, active) => {
    const pm = m.latest ? (active ? m : buildModel(state.entries, s, m.today, p)) : null;
    const pg = active ? goals : (pm ? buildPlanGoals(pm, p) : []);
    const reachG = pg.filter((g) => g.reach && g.reach.date).map((g) => `${g.kind === 'weight' ? fmt(g.targetWeight) + ' kg' : fmt(g.bf, 0) + ' %'} le ${frDate(g.reach.date)}`).join(' · ');
    return `<div class="card plan-card ${active ? 'active' : ''} ${p.archived ? 'archived' : ''}">
      <div class="plan-head">
        <div><h3>${esc(p.name)}</h3><span class="muted small">Début ${frDate(p.startDate)}${p.endDate ? ` · limite ${frDate(p.endDate)}` : ''}</span></div>
        ${active ? '<span class="badge">Actif</span>' : p.archived ? '<span class="badge muted">Archivé</span>' : ''}
      </div>
      <div class="plan-lines">
        <span>${energyLine(p, w)}</span>
        <span>Objectif : ${goalsLine(p, pm || m)}</span>
        ${isNum(p.protein) ? `<span>Protéines : ${fmt(p.protein, 0)} g/j</span>` : ''}
        ${reachG ? `<span class="muted">Théorique : ${reachG}</span>` : ''}
        ${active && since ? `<span class="muted small">Actif depuis le ${frDate(since.at.slice(0, 10))}</span>` : ''}
      </div>
      <div class="plan-actions">
        ${!active && !p.archived ? `<button type="button" class="btn btn-primary sm" data-activate="${p.id}">Activer</button>` : ''}
        ${!p.archived ? `<a class="btn btn-ghost sm" href="#plan/${p.id}">Modifier</a>` : ''}
        <button type="button" class="btn btn-ghost sm" data-dup="${p.id}">Dupliquer</button>
        ${p.archived ? `<button type="button" class="btn btn-ghost sm" data-unarchive="${p.id}">Restaurer</button><button type="button" class="btn btn-danger-ghost sm" data-del="${p.id}">Supprimer</button>` : ''}
        ${!active && !p.archived ? `<button type="button" class="btn btn-ghost sm" data-archive="${p.id}">Archiver</button>` : ''}
      </div>
    </div>`;
  };
  body.innerHTML = `
    <div class="section-label">Plan actif</div>
    ${card(act, true)}
    ${others.length ? `<div class="section-label">Autres scénarios</div><div class="list">${others.map((p) => card(p, false)).join('')}</div>` : ''}
    <a class="btn btn-tinted btn-block" href="#plan/new">${ICON.plus}Nouveau plan</a>
    ${archived.length ? section({ id: 'plans:archived', title: 'Plans archivés', summary: String(archived.length), body: `<div class="list">${archived.map((p) => card(p, false)).join('')}</div>` }) : ''}
    ${section({ id: 'plans:log', title: 'Historique des activations', summary: `${s.planLog.length}`, body: s.planLog.length ? [...s.planLog].reverse().map((l) => row(esc(l.name), frDate(l.at.slice(0, 10)))).join('') : '<p class="muted">Aucune activation enregistrée.</p>' })}
    <p class="footnote">Modifier ou changer de plan recalcule uniquement les projections : les mesures réelles ne sont jamais modifiées. Chaque modification d’un plan est archivée dans son historique.</p>`;
  $$('[data-activate]', body).forEach((b) => b.addEventListener('click', () => activatePlan(b.dataset.activate)));
  $$('[data-dup]', body).forEach((b) => b.addEventListener('click', () => duplicatePlan(b.dataset.dup)));
  $$('[data-archive]', body).forEach((b) => b.addEventListener('click', () => archivePlan(b.dataset.archive, true)));
  $$('[data-unarchive]', body).forEach((b) => b.addEventListener('click', () => archivePlan(b.dataset.unarchive, false)));
  $$('[data-del]', body).forEach((b) => b.addEventListener('click', () => deletePlan(b.dataset.del)));
}

async function activatePlan(id) {
  const s = state.settings;
  const p = s.plans.find((x) => x.id === id);
  if (!p) return;
  s.activePlanId = id;
  p.archived = false;
  s.planLog.push({ at: new Date().toISOString(), planId: id, name: p.name });
  await saveSettings();
  render(false);
  toast(`« ${p.name} » est le plan actif`);
}

async function duplicatePlan(id) {
  const s = state.settings;
  const src = s.plans.find((x) => x.id === id);
  const now = new Date().toISOString();
  const copy = { ...JSON.parse(JSON.stringify(src)), id: newPlanId(), name: `${src.name} (copie)`, archived: false, history: [], createdAt: now, updatedAt: now };
  s.plans.push(copy);
  await saveSettings();
  location.hash = '#plan/' + copy.id;
  toast('Plan dupliqué');
}

async function archivePlan(id, archived) {
  const s = state.settings;
  const p = s.plans.find((x) => x.id === id);
  if (id === s.activePlanId && archived) { toast('Active un autre plan avant d’archiver celui-ci.'); return; }
  p.archived = archived;
  await saveSettings();
  render(false);
  toast(archived ? 'Plan archivé' : 'Plan restauré');
}

async function deletePlan(id) {
  const s = state.settings;
  const p = s.plans.find((x) => x.id === id);
  if (id === s.activePlanId) { toast('Impossible de supprimer le plan actif.'); return; }
  const ok = await confirmDialog('Supprimer ce plan ?', `<p>« ${esc(p.name)} » et l’historique de ses paramètres seront supprimés. Tes mesures ne sont pas concernées.</p><p class="muted">Astuce : « Archiver » le conserve sans l’afficher.</p>`, 'Supprimer', true);
  if (!ok) return;
  s.plans = s.plans.filter((x) => x.id !== id);
  await saveSettings();
  if (state.page === 'plan') location.hash = '#plans'; else render(false);
  toast('Plan supprimé');
}

// Éditeur de plan : brouillon modifié en direct, enregistré sur demande.
function renderPlanEditor(root) {
  const s = state.settings;
  const isNew = state.arg === 'new';
  const existing = isNew ? null : s.plans.find((p) => p.id === state.arg);
  if (!isNew && !existing) { location.hash = '#plans'; return; }
  const draftKey = isNew ? '__new' : existing.id;
  if (!state.draft || state.draftKey !== draftKey) {
    state.draft = existing ? JSON.parse(JSON.stringify(existing)) : newPlan({ multiplier: s.multiplier, startDate: todayISO() });
    state.draftKey = draftKey;
  }
  const p = state.draft;
  setTopbar({ title: isNew ? 'Nouveau plan' : 'Modifier le plan', back: { href: '#plans', label: 'Objectifs' } });
  const isActive = existing && existing.id === s.activePlanId;
  const goalHas = (k) => p.goalType === k || p.goalType === 'both';
  root.innerHTML = `
    <form id="plan-form" novalidate>
      ${isActive ? '<div class="banner">Plan actif : tes projections utilisent ces paramètres.</div>' : ''}
      <div class="group">
        <div class="group-title">Général</div>
        <label class="frow"><span>Nom</span><span class="frow-input"><input type="text" id="pl-name" value="${esc(p.name)}" maxlength="60"></span></label>
        <label class="frow"><span>Date de début</span><span class="frow-input"><input type="date" id="pl-start" value="${p.startDate || ''}"></span></label>
        <div class="frow"><span>Date limite<small>facultative</small></span><span class="frow-input"><input type="date" id="pl-end" value="${p.endDate || ''}"><button type="button" class="btn-text sm" id="pl-end-clear" ${p.endDate ? '' : 'hidden'}>Effacer</button></span></div>
      </div>

      <div class="group">
        <div class="group-title">Objectif</div>
        <div class="frow-seg">${segmented('goal', [['weight', 'Poids'], ['bf', 'Masse grasse'], ['both', 'Les deux']], p.goalType, 'data-goaltype')}</div>
        <label class="frow ${goalHas('weight') ? '' : 'hidden'}" id="row-tw"><span>Poids cible</span><span class="frow-input"><input type="text" inputmode="decimal" id="pl-tw" value="${inVal(p.targetWeight)}" placeholder="ex. 80"><em>kg</em></span></label>
        <label class="frow ${goalHas('bf') ? '' : 'hidden'}" id="row-tbf"><span>Masse grasse cible</span><span class="frow-input"><input type="text" inputmode="decimal" id="pl-tbf" value="${inVal(p.targetBF)}" placeholder="ex. 13"><em>%</em></span></label>
      </div>

      <div class="group">
        <div class="group-title">Énergie</div>
        <div class="frow-seg">${segmented('energy', [['deficit', 'Je fixe le déficit'], ['intake', 'Je fixe l’apport']], p.energyMode, 'data-energy')}</div>
        <label class="frow ${p.energyMode === 'deficit' ? '' : 'hidden'}" id="row-def"><span>Déficit quotidien</span><span class="frow-input"><input type="text" inputmode="numeric" id="pl-def" value="${inVal(p.deficit)}" placeholder="ex. 600"><em>kcal</em></span></label>
        <label class="frow ${p.energyMode === 'intake' ? '' : 'hidden'}" id="row-kcal"><span>Apport quotidien</span><span class="frow-input"><input type="text" inputmode="numeric" id="pl-kcal" value="${inVal(p.kcal)}" placeholder="ex. 2100"><em>kcal</em></span></label>
        <div class="energy-calc" id="energy-calc"></div>
        <label class="frow"><span>Multiplicateur d’activité</span><span class="frow-input"><input type="text" inputmode="decimal" id="pl-mult" value="${inVal(p.multiplier)}"></span></label>
        <label class="frow"><span>Protéines cibles<small>facultatif</small></span><span class="frow-input"><input type="text" inputmode="numeric" id="pl-prot" value="${inVal(p.protein)}" placeholder="—"><em>g/j</em></span></label>
      </div>

      <div class="group">
        <div class="group-title">Méthode de projection de la MG</div>
        <label class="frow radio"><span>Masse maigre constante</span><input type="radio" name="bfmode" value="constantLean" ${p.bfMode !== 'custom' ? 'checked' : ''}></label>
        <label class="frow radio"><span>Perte de masse maigre personnalisée</span><input type="radio" name="bfmode" value="custom" ${p.bfMode === 'custom' ? 'checked' : ''}></label>
        <label class="frow ${p.bfMode === 'custom' ? '' : 'hidden'}" id="row-lean"><span>Part de la perte venant de la masse maigre</span><span class="frow-input"><input type="text" inputmode="decimal" id="pl-lean" value="${inVal(p.leanLossPct)}"><em>%</em></span></label>
      </div>

      <div class="card preview-plan" id="plan-preview"></div>
      <div id="plan-errors" class="errors" hidden></div>

      <button type="submit" class="btn btn-primary btn-block btn-lg">${isNew ? 'Créer le plan' : 'Enregistrer'}</button>
      ${!isActive ? `<button type="button" class="btn btn-tinted btn-block" id="pl-save-activate">${isNew ? 'Créer et activer' : 'Enregistrer et activer'}</button>` : ''}
      ${existing ? `<div class="plan-actions center">
        <button type="button" class="btn btn-ghost sm" id="pl-dup">Dupliquer</button>
        ${!isActive ? `<button type="button" class="btn btn-ghost sm" id="pl-archive">Archiver</button><button type="button" class="btn btn-danger-ghost sm" id="pl-del">Supprimer</button>` : ''}
      </div>` : ''}
      ${existing ? section({ id: 'plan:history:' + existing.id, title: 'Historique des modifications', summary: `${existing.history.length} version${existing.history.length > 1 ? 's' : ''}`, body: existing.history.length ? [...existing.history].reverse().map((h, i) => `<div class="hist-row"><div><b>${frDate(h.at.slice(0, 10))}</b> <span class="muted small">${h.at.slice(11, 16)}</span><div class="muted small">${esc(planSummary(h.params))}</div></div><button type="button" class="btn btn-ghost sm" data-restore="${existing.history.length - 1 - i}">Restaurer</button></div>`).join('') : '<p class="muted">Aucune modification enregistrée pour l’instant.</p>' }) : ''}
    </form>`;

  const form = $('#plan-form', root);
  const read = () => {
    p.name = $('#pl-name').value;
    p.startDate = $('#pl-start').value;
    p.endDate = $('#pl-end').value || null;
    p.targetWeight = num($('#pl-tw').value);
    p.targetBF = num($('#pl-tbf').value);
    p.deficit = num($('#pl-def').value);
    p.kcal = num($('#pl-kcal').value);
    p.multiplier = num($('#pl-mult').value);
    p.protein = num($('#pl-prot').value);
    p.bfMode = ($('input[name="bfmode"]:checked') || {}).value || 'constantLean';
    p.leanLossPct = num($('#pl-lean').value);
  };
  const refresh = () => {
    read();
    $('#row-tw').classList.toggle('hidden', !(p.goalType === 'weight' || p.goalType === 'both'));
    $('#row-tbf').classList.toggle('hidden', !(p.goalType === 'bf' || p.goalType === 'both'));
    $('#row-def').classList.toggle('hidden', p.energyMode !== 'deficit');
    $('#row-kcal').classList.toggle('hidden', p.energyMode !== 'intake');
    $('#row-lean').classList.toggle('hidden', p.bfMode !== 'custom');
    $('#pl-end-clear').hidden = !p.endDate;
    planPreview(p);
  };
  $$('[data-goaltype]', root).forEach((b) => b.addEventListener('click', () => {
    p.goalType = b.dataset.goaltype;
    $$('[data-goaltype]', root).forEach((x) => { x.classList.toggle('on', x === b); x.setAttribute('aria-selected', x === b); });
    refresh();
  }));
  $$('[data-energy]', root).forEach((b) => b.addEventListener('click', () => {
    read();
    const w = state.model.latest ? state.model.latest.weight : null;
    // Bascule sans confondre les notions : on pré-remplit l'autre valeur
    // avec son équivalent du jour, que l'utilisateur peut ensuite modifier.
    if (isNum(w)) {
      const e = planEnergyAt(state.settings, { ...p, multiplier: isNum(p.multiplier) ? p.multiplier : 1.5 }, w);
      if (b.dataset.energy === 'intake' && p.energyMode === 'deficit' && !isNum(p.kcal) && isNum(p.deficit)) { p.kcal = Math.round(e.kcal / 10) * 10; $('#pl-kcal').value = inVal(p.kcal); }
      if (b.dataset.energy === 'deficit' && p.energyMode === 'intake' && !isNum(p.deficit) && isNum(p.kcal)) { p.deficit = Math.round(e.deficit / 10) * 10; $('#pl-def').value = inVal(p.deficit); }
    }
    p.energyMode = b.dataset.energy;
    $$('[data-energy]', root).forEach((x) => { x.classList.toggle('on', x === b); x.setAttribute('aria-selected', x === b); });
    refresh();
  }));
  $('#pl-end-clear').addEventListener('click', () => { $('#pl-end').value = ''; refresh(); });
  form.addEventListener('input', refresh);
  form.addEventListener('change', refresh);
  form.addEventListener('submit', (e) => { e.preventDefault(); savePlan(false); });
  const sa = $('#pl-save-activate'); if (sa) sa.addEventListener('click', () => savePlan(true));
  if (existing) {
    $('#pl-dup').addEventListener('click', () => duplicatePlan(existing.id));
    const ar = $('#pl-archive'); if (ar) ar.addEventListener('click', async () => { await archivePlan(existing.id, true); location.hash = '#plans'; });
    const de = $('#pl-del'); if (de) de.addEventListener('click', () => deletePlan(existing.id));
    $$('[data-restore]', root).forEach((b) => b.addEventListener('click', () => {
      const h = existing.history[+b.dataset.restore];
      Object.assign(state.draft, JSON.parse(JSON.stringify(h.params)));
      render(false);
      toast('Version chargée : enregistre pour l’appliquer');
    }));
  }
  refresh();
}

function planSummary(pp) {
  const e = pp.energyMode === 'deficit' ? `déficit ${fmt(pp.deficit, 0)} kcal` : `apport ${fmt(pp.kcal, 0)} kcal`;
  const g = [];
  if ((pp.goalType === 'weight' || pp.goalType === 'both') && isNum(pp.targetWeight)) g.push(`${fmt(pp.targetWeight)} kg`);
  if ((pp.goalType === 'bf' || pp.goalType === 'both') && isNum(pp.targetBF)) g.push(`${fmt(pp.targetBF, 0)} % MG`);
  return `${pp.name} · ${e} · ×${fmt(pp.multiplier, 2)} · ${g.join(' + ') || 'sans objectif'}${pp.endDate ? ` · limite ${frDate(pp.endDate)}` : ''}`;
}

function validatePlan(p) {
  const errs = []; const warns = [];
  if (!p.name || !p.name.trim()) errs.push('Donne un nom au plan.');
  if (!isValidISODate(p.startDate)) errs.push('Date de début invalide.');
  if (p.endDate && (!isValidISODate(p.endDate) || p.endDate <= p.startDate)) errs.push('La date limite doit être postérieure à la date de début.');
  if (p.goalType === 'weight' || p.goalType === 'both') { if (!isNum(p.targetWeight) || p.targetWeight < 30 || p.targetWeight > 300) errs.push('Poids cible invalide (30–300 kg).'); }
  if (p.goalType === 'bf' || p.goalType === 'both') { if (!isNum(p.targetBF) || p.targetBF < 3 || p.targetBF > 60) errs.push('Masse grasse cible invalide (3–60 %).'); }
  if (p.energyMode === 'deficit') {
    if (!isNum(p.deficit) || p.deficit < -2000 || p.deficit > 3000) errs.push('Déficit invalide (entre −2 000 et 3 000 kcal).');
    else if (p.deficit > 1000) warns.push('Déficit supérieur à 1 000 kcal/jour : déficit élevé.');
    else if (p.deficit <= 0) warns.push('Un déficit nul ou négatif correspond à un maintien ou un surplus.');
  } else if (!isNum(p.kcal) || p.kcal < 0 || p.kcal > 10000) errs.push('Apport invalide (0–10 000 kcal).');
  if (!isNum(p.multiplier) || p.multiplier < 1 || p.multiplier > 2.5) errs.push('Multiplicateur entre 1 et 2,5.');
  if (p.protein !== null && (!isNum(p.protein) || p.protein < 0 || p.protein > 600)) errs.push('Protéines cibles invalides.');
  if (p.bfMode === 'custom' && (!isNum(p.leanLossPct) || p.leanLossPct < 0 || p.leanLossPct >= 80)) errs.push('Part de masse maigre entre 0 et 80 %.');
  if (p.goalType === 'bf' && isNum(p.targetBF) && p.targetBF < 8) warns.push('Objectif de MG extrêmement bas : ni une cible de santé ni un niveau de maintien, à n’envisager qu’avec un encadrement médical.');
  return { errs, warns };
}

function planPreview(p) {
  const box = $('#plan-preview');
  const calc = $('#energy-calc');
  const m0 = state.model;
  const { errs, warns } = validatePlan(p);
  const w = m0.latest ? m0.latest.weight : null;
  if (isNum(w) && isNum(p.multiplier)) {
    const e = planEnergyAt(state.settings, p, w);
    const b = bmr({ weight: w, height: state.settings.height, age: state.settings.age, sex: state.settings.sex });
    calc.innerHTML = p.energyMode === 'deficit'
      ? `<div class="eq"><span>TDEE estimé<b>${fmt(e.tdee, 0)}</b></span><i>−</i><span>Déficit<b>${isNum(p.deficit) ? fmt(p.deficit, 0) : '—'}</b></span><i>=</i><span class="hl">Apport<b>${isNum(p.deficit) ? fmt(e.kcal, 0) : '—'}</b></span></div><p class="muted small">Calcul du jour (${fmt(w)} kg). Le déficit reste constant ; l’apport correspondant baisse avec le TDEE quand le poids diminue.${isNum(p.deficit) && e.kcal < b ? ` Cet apport est inférieur au BMR estimé (${fmt(b, 0)} kcal).` : ''}</p>`
      : `<div class="eq"><span>TDEE estimé<b>${fmt(e.tdee, 0)}</b></span><i>−</i><span>Apport<b>${isNum(p.kcal) ? fmt(p.kcal, 0) : '—'}</b></span><i>=</i><span class="hl">Déficit<b>${isNum(p.kcal) ? fmt(e.deficit, 0) : '—'}</b></span></div><p class="muted small">Calcul du jour (${fmt(w)} kg). L’apport reste constant ; le déficit diminue avec le TDEE quand le poids baisse.${isNum(p.kcal) && p.kcal < b ? ` Cet apport est inférieur au BMR estimé (${fmt(b, 0)} kcal).` : ''}</p>`;
  } else calc.innerHTML = '<p class="muted small">Ajoute une pesée pour voir le calcul.</p>';
  if (errs.length || !m0.latest) {
    box.innerHTML = `<h3>Aperçu</h3><p class="muted small">${errs.length ? 'Complète les champs pour voir la projection.' : 'Aucune pesée.'}</p>`;
    return;
  }
  const m = buildModel(state.entries, state.settings, m0.today, { ...p, protein: p.protein });
  const goals = buildPlanGoals(m, p);
  const wk = m.projection.length > 7 ? m.projection[0].weight - m.projection[7].weight : null;
  const atEnd = p.endDate ? m.projByDate.get(p.endDate) : null;
  box.innerHTML = `<h3>Aperçu de la projection</h3>
    ${row('Perte la 1re semaine', isNum(wk) ? `${fmt(wk, 2)} kg` : '—', 'théorique')}
    ${goals.map((g) => row(g.kind === 'weight' ? `Atteinte ${fmt(g.targetWeight)} kg` : `Atteinte ${fmt(g.bf, 0)} % MG`, g.reach && g.reach.date ? frDate(g.reach.date) : `<span class="muted small">${g.impossible ? 'impossible' : g.noLean ? 'référence sans MG' : reachText(g)}</span>`, isNum(g.targetWeight) && g.kind === 'bf' ? `≈ ${fmt(g.targetWeight)} kg` : (g.reach && g.reach.date ? `${g.daysLeft} j` : ''))).join('')}
    ${p.endDate ? row('Poids à la date limite', atEnd ? `${fmt(atEnd.weight)} kg` : '—', frDate(p.endDate)) : ''}
    ${warns.map((x) => `<p class="warn small">${esc(x)}</p>`).join('')}
    <div id="plan-prev-chart"></div>`;
  lineChart($('#plan-prev-chart'), { unit: ' kg', height: 150, legend: false, series: [
    { name: 'Poids réel', color: C.real, kind: 'line', points: m.weighIns.filter((e) => e.date >= addDays(m.latest.date, -60)).map((e) => ({ date: e.date, value: e.weight })) },
    { name: 'Projection', color: C.proj, kind: 'line', dash: '2 4', points: m.projection.map((x) => ({ date: x.date, value: x.weight })) },
  ] });
}

async function savePlan(activate) {
  const p = state.draft;
  const { errs } = validatePlan(p);
  const box = $('#plan-errors');
  if (errs.length) { box.innerHTML = errs.map(esc).join('<br>'); box.hidden = false; box.scrollIntoView({ block: 'center', behavior: 'smooth' }); return; }
  box.hidden = true;
  const s = state.settings;
  const now = new Date().toISOString();
  const clean = {};
  for (const k of PLAN_FIELDS) clean[k] = p[k] === undefined ? null : p[k];
  clean.name = clean.name.trim();
  const existing = s.plans.find((x) => x.id === p.id);
  if (existing) {
    const prev = {}; for (const k of PLAN_FIELDS) prev[k] = existing[k];
    const changed = PLAN_FIELDS.some((k) => JSON.stringify(prev[k]) !== JSON.stringify(clean[k]));
    if (changed) {
      existing.history = [...(existing.history || []), { at: now, params: prev }].slice(-50);
      Object.assign(existing, clean, { updatedAt: now });
    }
  } else {
    s.plans.push(newPlan({ ...clean, id: p.id, createdAt: now, updatedAt: now }));
  }
  if (activate) {
    s.activePlanId = p.id;
    s.planLog.push({ at: now, planId: p.id, name: clean.name });
  }
  state.draft = null; state.draftKey = null;
  await saveSettings();
  toast(existing ? 'Plan enregistré' : 'Plan créé');
  location.hash = '#plans';
}

// --------------------------------------------- Objectif : progression --
// Deux mesures distinctes, jamais confondues : la progression RÉELLE (pesées)
// et la progression du DÉFICIT CUMULÉ (journées saisies).
function renderProgress(body) {
  const m = state.model;
  const plan = m.activePlan;
  const o = buildObjective(m, todayISO());
  const kpi = (label, value, sub = '') => row(label, value, sub);
  if (!o) { body.innerHTML = `<div class="card empty"><p>Ajoute une pesée pour suivre ton objectif.</p><a class="btn btn-primary" href="#add">Ajouter une pesée</a></div>`; return; }
  const head = `<a class="card plan-mini" href="#plan/${plan.id}">
      <div><span class="label">Objectif actif${o.paused ? ' · <span class="tag tag-warn">en pause</span>' : ''}</span><b>${esc(plan.name)}</b><span class="muted small">${energyLine(plan, m.latest.weight)}</span></div>${ICON.chevron}
    </a>`;
  if (o.noTarget || !isNum(o.progress)) {
    body.innerHTML = `${head}<div class="card empty"><p>Ce plan n’a pas de poids cible exploitable${o.noTarget ? '' : ' (poids de départ = cible)'}.</p><a class="btn btn-primary" href="#plan/${plan.id}">Définir un poids cible</a></div>`;
    return;
  }
  const kg = (v) => `${fmt(Math.abs(v))} kg`;
  const lossWord = o.dir > 0 ? 'perdu' : 'pris';
  const pct = o.progress;
  const state2 = o.remainingKg <= 0
    ? (o.exceededKg > 0.05 ? `<span class="tag tag-ok">Objectif dépassé de ${fmt(o.exceededKg)} kg</span>` : '<span class="tag tag-ok">Objectif atteint</span>')
    : '';
  const reached = o.reachedAt ? `<p class="small">Atteint pour la première fois le <b>${frDate(o.reachedAt)}</b>${isNum(o.reachedEarlyBy) && o.reachedEarlyBy > 0 ? `, <b>${o.reachedEarlyBy} jour${o.reachedEarlyBy > 1 ? 's' : ''} avant l’échéance</b>` : ''}.</p>` : '';
  const ahead = isNum(o.aheadDays) && o.remainingKg > 0
    ? (Math.abs(o.aheadDays) < 1 ? 'Dans les temps' : o.aheadDays > 0 ? `En avance de ${o.aheadDays} j` : `En retard de ${-o.aheadDays} j`) : null;
  const dSum = o.deficit;
  const fat = o.fat.reliable
    ? kpi('Masse grasse perdue', `${fmt(o.fat.lost)} / ${fmt(o.fat.toLose)} kg`, `mesures comparables du ${frDate(o.fat.from.date)} et du ${frDate(o.fat.to.date)}`)
    : kpi('Masse grasse perdue', '<span class="muted">non affichée</span>', esc(o.fat.reason || 'données insuffisantes'));
  body.innerHTML = `
    ${head}
    <div class="card obj-hero">
      <div class="obj-ring">${ring(Math.min(100, Math.max(0, pct)), 112)}<span class="obj-pct ${pct > 100 ? 'over' : ''}">${fmt(pct, 0)}<small>%</small></span></div>
      <div class="obj-text">
        <b>${fmt(pct, 0)} % de ton objectif final accompli</b>
        <span class="muted small">${fmt(o.startWeight)} kg → ${fmt(o.current)} kg · cible ${fmt(o.target)} kg</span>
        ${state2}
        <span class="muted small">Calculé sur ton poids réel (pesée du ${frDate(o.currentDate, { day: 'numeric', month: 'short', timeZone: 'UTC' })}).</span>
      </div>
    </div>
    ${reached}
    ${o.paused ? `<div class="banner">Objectif en pause depuis le ${frDate(plan.pauses.find((p) => !p.to).from)} : les jours de pause ne comptent pas dans le temps écoulé.</div>` : ''}
    <div class="group">
      <div class="group-title">Où j’en suis</div>
      ${kpi(`Poids ${lossWord}`, `${fmt(o.lost * o.dir)} / ${kg(o.toLose)}`, o.remainingKg > 0 ? `reste ${kg(o.remainingKg)}` : 'cible atteinte')}
      ${kpi('Déficit cumulé', `${fmt(dSum.sum, 0)} / ${fmt(o.deficitNeeded, 0)} kcal`, `${isNum(o.deficitPct) ? fmt(o.deficitPct, 0) + ' % du total nécessaire · ' : ''}${dSum.known} j connus${dSum.unknown ? `, ${dSum.unknown} j inconnus (non comptés)` : ''}${dSum.manual ? `, ${dSum.manual} saisi${dSum.manual > 1 ? 's' : ''} à la main` : ''}`)}
      ${fat}
      ${o.end ? kpi('Jours écoulés / disponibles', `${o.elapsed} / ${o.total} j`, `${fmt(o.timePct, 0)} % du temps${o.pausedDays ? ` · ${o.pausedDays} j de pause exclus` : ''}`) : kpi('Jours écoulés', `${o.elapsed} j`, 'aucune date de fin : ajoute une échéance au plan')}
      ${o.end ? kpi('Jours restants', `${o.daysLeft} j`, `échéance le ${frDate(o.end)}`) : ''}
      ${kpi('Déficit moyen réalisé', isNum(o.avgDeficit) ? `${fmt(o.avgDeficit, 0)} kcal/j` : '<span class="muted">inconnu</span>', isNum(o.recentDeficit) ? `${fmt(o.recentDeficit, 0)} kcal/j sur les ${o.recentN} derniers jours connus` : 'aucune journée avec calories ou déficit')}
      ${o.end ? kpi('Déficit moyen nécessaire', isNum(o.deficitRequired) ? `${fmt(o.deficitRequired, 0)} kcal/j` : '—', o.remainingKg <= 0 ? 'objectif atteint' : `d’ici l’échéance · ${fmt(o.deficitRequiredTotal, 0)} kcal/j sur toute la période`) : ''}
    </div>
    <p class="footnote">Progression réelle = (poids de départ − poids actuel) ÷ (poids de départ − cible), non plafonnée. Le déficit cumulé est une <b>autre</b> mesure (somme des déficits journaliers connus ÷ kg à perdre × ${fmt(o.kcalPerKg, 0)}) : un écart entre les deux est normal (eau, glycogène, estimation du TDEE).</p>
    <div class="card always"><h3>Réel, plan et projection</h3><div id="obj-chart"></div></div>
    ${section({ id: 'obj:proj', title: 'Projections', summary: ahead || '', open: true, body: `
      ${kpi('Poids théorique à la dernière pesée', isNum(o.planWeight) ? `${fmt(o.planWeight)} kg` : '—', `plan simulé jour par jour (TDEE recalculé selon le poids), au ${frDate(o.currentDate, { day: 'numeric', month: 'short', timeZone: 'UTC' })}`)}
      ${kpi('Écart réel / théorique', isNum(o.gapToPlan) ? `${fmtSigned(o.gapToPlan)} kg` : '—', ahead || '')}
      ${o.end && isNum(o.requiredToday) ? kpi('Trajectoire linéaire requise', `${fmt(o.requiredToday)} kg`, 'poids à avoir aujourd’hui pour une progression régulière') : ''}
      ${kpi('Atteinte théorique (plan)', o.planReach ? frDate(o.planReach) : '—', o.end && isNum(o.planLateBy) ? (o.planLateBy > 0 ? `${o.planLateBy} j après l’échéance` : `${-o.planLateBy} j avant l’échéance`) : '')}
      ${kpi('Atteinte au rythme réel', o.remainingKg <= 0 ? 'atteint' : o.realReach ? frDate(o.realReach) : '<span class="muted">rythme inconnu</span>', isNum(o.rate) && o.remainingKg > 0 ? `à ${fmt(o.rate, 0)} kcal/j de déficit réalisé${o.end && isNum(o.realLateBy) ? ` · ${o.realLateBy > 0 ? `${o.realLateBy} j de retard` : `${-o.realLateBy} j d’avance`}` : ''}` : '')}
      ${o.end && isNum(o.realAtEnd) && o.remainingKg > 0 ? kpi('Poids à l’échéance au rythme réel', `${fmt(o.realAtEnd)} kg`, 'estimation') : ''}
      <p class="muted small">Projections = estimations (≈ ${fmt(o.kcalPerKg, 0)} kcal/kg), séparées des mesures réelles. La perte réelle n’est jamais parfaitement linéaire.</p>` })}
    ${section({ id: 'obj:manage', title: 'Gérer l’objectif', open: false, body: `
      <div class="btn-row">
        <a class="btn btn-tinted" href="#plan/${plan.id}">Modifier</a>
        <button type="button" class="btn btn-ghost" id="obj-pause">${o.paused ? 'Reprendre' : 'Mettre en pause'}</button>
      </div>
      <p class="muted small">Modifier la date de fin, le poids cible ou le déficit prévu ne change jamais tes données enregistrées : l’ancienne version est archivée dans l’historique du plan.</p>
      <div class="btn-row">
        <button type="button" class="btn btn-ghost" data-goto-seg="list">Anciens objectifs</button>
        <button type="button" class="btn btn-ghost" data-goto-seg="compare">Comparer des scénarios</button>
      </div>` })}
    ${estimateNote}`;
  const from = o.start < m.planAnchor.date ? o.start : m.planAnchor.date;
  const tEnd = [o.end, o.realReach, m.latest.date].filter(Boolean).sort().pop();
  lineChart($('#obj-chart', body), { unit: ' kg', series: [
    { name: 'Poids réel', color: C.real, kind: 'linedots', points: m.weighIns.filter((e) => e.date >= addDays(from, -7)).map((e) => ({ date: e.date, value: e.weight })), width: 1.5 },
    { name: 'Plan théorique', color: C.plan, kind: 'line', dash: '5 4', points: m.plan.filter((x) => x.date <= tEnd).map((x) => ({ date: x.date, value: x.weight })) },
    { name: 'Rythme réel (est.)', color: C.proj, kind: 'line', dash: '2 4', points: (o.realSim || []).filter((x) => x.date <= tEnd).map((x) => ({ date: x.date, value: x.weight })) },
    { name: 'Cible', color: 'var(--good, var(--c3))', kind: 'line', dash: '1 3', points: [{ date: from, value: o.target }, { date: tEnd, value: o.target }] },
  ] });
  $('#obj-pause', body).addEventListener('click', () => togglePause(plan));
  $$('[data-goto-seg]', body).forEach((b) => b.addEventListener('click', () => { state.seg.plans = b.dataset.gotoSeg; render(false); window.scrollTo(0, 0); }));
}

// Pause / reprise d'un objectif : n'affecte que le calendrier de l'objectif.
async function togglePause(plan) {
  const today = todayISO();
  const p = state.settings.plans.find((x) => x.id === plan.id);
  if (!p) return;
  p.pauses = Array.isArray(p.pauses) ? p.pauses : [];
  const open = p.pauses.find((x) => !x.to);
  if (!open) {
    const ok = await confirmDialog('Mettre l’objectif en pause ?', '<p>Les jours de pause ne comptent pas dans le temps écoulé. Tes saisies continuent d’être enregistrées normalement.</p>', 'Mettre en pause');
    if (!ok) return;
    p.pauses.push({ from: today });
    toast('Objectif en pause');
  } else {
    open.to = today;
    const n = Math.max(0, daysBetween(open.from, today));
    if (p.endDate && n > 0) {
      const shift = await confirmDialog('Reprendre l’objectif', `<p>La pause a duré <b>${n} jour${n > 1 ? 's' : ''}</b>. Décaler la date de fin du ${frDate(p.endDate)} au <b>${frDate(addDays(p.endDate, n))}</b> ?</p>`, 'Décaler', false);
      if (shift) {
        p.history = Array.isArray(p.history) ? p.history : [];
        p.history.push({ at: new Date().toISOString(), params: Object.fromEntries(PLAN_FIELDS.map((k) => [k, p[k]])) });
        p.endDate = addDays(p.endDate, n);
      }
    }
    toast('Objectif repris');
  }
  p.pauses = p.pauses.filter((x) => !x.to || x.to > x.from);
  p.updatedAt = new Date().toISOString();
  await saveSettings();
  render(false);
}

function renderProjection(body) {
  const m = state.model;
  const s = state.settings;
  if (!m.ref) { body.innerHTML = '<div class="card empty"><p>Ajoute une pesée pour activer les projections.</p></div>'; return; }
  const plan = m.activePlan;
  const goals = buildGoals(m);
  const planGoals = buildPlanGoals(m);
  const end = m.projection.length ? m.projection[m.projection.length - 1] : null;
  const endComp = end ? modelBF(m, end.date, end.weight) : null;
  const refIsEstimate = m.ref.bfMethod === 'self' || !m.ref.bfMethod;
  const eq = plan.energyMode === 'intake' ? equilibriumWeight({ kcal: plan.kcal, height: s.height, age: s.age, sex: s.sex, multiplier: plan.multiplier }) : null;
  const planToday = m.planByDate.get(m.latest.date);
  const laterOtherMethod = m.sorted.filter((e) => e.date > m.ref.date && isNum(e.bodyFat) && e.bfMethod !== m.ref.bfMethod);
  const lowest = goals.filter((g) => isNum(g.targetWeight)).sort((a, b) => a.targetWeight - b.targetWeight)[0];
  let overshoot = null;
  if (end && m.refLean !== null && !modelBF(m, end.date, end.weight)) overshoot = `le seuil où la MG modélisée tombe sous ${MIN_MODEL_BF} %`;
  else if (end && lowest && end.weight < lowest.targetWeight) overshoot = `le poids théorique du palier le plus bas (${fmt(lowest.bf, 0)} % : ${fmt(lowest.targetWeight)} kg)`;

  body.innerHTML = `
    <a class="card plan-mini" href="#plan/${plan.id}">
      <div><span class="label">Plan actif</span><b>${esc(plan.name)}</b><span class="muted small">${energyLine(plan, m.latest.weight)}</span></div>${ICON.chevron}
    </a>
    <div class="stat-grid">
      ${stat('Poids projeté', end ? unit(end.weight, 'kg') : '—', end ? `au ${frDate(end.date)}` : '')}
      ${stat('MG modélisée', endComp ? unit(endComp.bfPct, '%') : '—', end ? (endComp ? `au ${frDate(end.date)}` : 'hors du domaine du modèle') : '')}
      ${stat('Écart réel / plan', planToday ? `${fmtSigned(m.latest.weight - planToday.weight)}<small> kg</small>` : '—', planToday ? `plan : ${fmt(planToday.weight)} kg` : 'plan pas encore commencé')}
      ${stat('TDEE en fin de période', end ? unit(end.tdee, 'kcal', 0) : '—', end ? `vs ${fmt(m.projection[0].tdee, 0)} aujourd’hui` : '')}
    </div>
    ${overshoot ? `<div class="banner warn">Avec ce plan jusqu’au ${frDate(m.endDate)}, le poids projeté (${fmt(end.weight)} kg) passe sous ${overshoot}. Au-delà, le modèle n’est plus représentatif.</div>` : ''}
    <div class="card always"><h3>Projection du poids</h3><div id="proj-chart"></div></div>
    ${section({ id: 'proj:goals', title: 'Objectifs du plan', summary: `${planGoals.length}`, open: true, body: planGoals.length ? `<div class="list">${planGoals.map((g) => goalCard(g, true)).join('')}</div>` : '<p class="muted">Aucun objectif chiffré.</p>' })}
    ${section({ id: 'proj:levels', title: 'Paliers de masse grasse', summary: goals.map((g) => fmt(g.bf, 0) + ' %').join(' · '), body: `<p class="muted small">Progression depuis la référence ; dates théoriques selon le plan actif. Paliers modifiables dans Réglages.</p><div class="list">${goals.map((g) => goalCard(g, false)).join('')}</div>` })}
    ${section({ id: 'proj:ref', title: 'Mesure de référence', summary: frDate(m.ref.date), body: `
      ${row('Date', frDate(m.ref.date))}
      ${row('Poids', unit(m.ref.weight, 'kg'))}
      ${row('Masse grasse', isNum(m.ref.bodyFat) ? `${fmt(m.ref.bodyFat)} % ${methodTag(m.ref.bfMethod)}` : '—')}
      ${row('Masse maigre retenue', unit(m.refLean, 'kg'))}
      ${refIsEstimate ? '<p class="warn small">La référence est une estimation personnelle : les objectifs de MG qui en découlent sont peu fiables.</p>' : ''}
      ${laterOtherMethod.length ? `<p class="warn small">${laterOtherMethod.length} mesure(s) de MG postérieure(s) utilisent une autre méthode : elles ne modifient pas le modèle.</p>` : ''}
      <a class="link" href="#settings">Changer de référence →</a>` })}
    ${section({ id: 'proj:more', title: 'Valeurs du modèle', body: `
      ${row('Déficit au départ', m.projection.length ? unit(m.projection[0].deficit, 'kcal', 0) : '—', 'estimation')}
      ${row('Déficit en fin de période', end ? unit(end.deficit, 'kcal', 0) : '—')}
      ${row('Apport au départ', m.projection.length ? unit(m.projection[0].kcal, 'kcal', 0) : '—')}
      ${row('Apport en fin de période', end ? unit(end.kcal, 'kcal', 0) : '—')}
      ${plan.energyMode === 'intake' ? row('Poids d’équilibre', eq > 30 ? unit(eq, 'kg') : '—', 'TDEE = apport (asymptote)') : ''}
      ${row('Horizon', frDate(m.endDate), plan.endDate ? 'date limite du plan' : 'atteinte de l’objectif + 14 j')}` })}
    ${section({ id: 'proj:hyp', title: 'Hypothèses du modèle', body: `<ul class="plain">
        <li>Chaque jour : BMR (Mifflin-St Jeor) recalculé sur le poids projeté, TDEE = BMR × ${fmt(plan.multiplier, 2)}, ${plan.energyMode === 'deficit' ? `déficit constant de ${fmt(plan.deficit, 0)} kcal (apport = TDEE − déficit)` : `apport constant de ${fmt(plan.kcal, 0)} kcal (déficit = TDEE − apport)`}, variation = déficit ÷ ${fmt(s.kcalPerKg, 0)} kcal/kg.</li>
        <li>Le plan théorique part du ${m.planAnchor ? frDate(m.planAnchor.date) : '—'} et n’est jamais ré-ancré ; la projection repart de la dernière pesée réelle (${frDate(m.latest.date)}).</li>
        <li>MG : ${plan.bfMode === 'custom' ? `${fmt(plan.leanLossPct, 0)} % de la perte de poids est supposée venir de la masse maigre` : 'masse maigre de la référence supposée constante'}.</li>
        <li>Ordres de grandeur, pas des prédictions : l’eau, le glycogène, la masse musculaire, le contenu digestif et l’adaptation métabolique font varier le poids réel.</li>
        <li>Une mesure de MG obtenue par une autre méthode que la référence ne doit pas être comparée directement au modèle.</li>
      </ul>` })}`;
  lineChart($('#proj-chart', body), { unit: ' kg', series: [
    { name: 'Poids réel', color: C.real, kind: 'linedots', points: m.weighIns.filter((e) => e.date >= (m.planAnchor ? m.planAnchor.date : m.ref.date)).map((e) => ({ date: e.date, value: e.weight })), width: 1.5 },
    { name: 'Plan théorique', color: C.plan, kind: 'line', dash: '5 4', points: m.plan.filter((x) => x.date <= m.endDate).map((x) => ({ date: x.date, value: x.weight })) },
    { name: 'Projection', color: C.proj, kind: 'line', dash: '2 4', points: m.projection.map((x) => ({ date: x.date, value: x.weight })) },
  ] });
}

function renderCompare(body) {
  const s = state.settings;
  const m = state.model;
  const avail = s.plans.filter((p) => !p.archived);
  if (!m.latest) { body.innerHTML = '<div class="card empty"><p>Ajoute une pesée pour comparer les plans.</p></div>'; return; }
  if (!state.compare) state.compare = avail.slice(0, 4).map((p) => p.id);
  state.compare = state.compare.filter((id) => avail.some((p) => p.id === id));
  const res = comparePlans(state.entries, s, m.today, state.compare);
  const colorOf = (id) => PLAN_COLORS[state.compare.indexOf(id) % 4];
  const dashOf = (id) => PLAN_DASH[state.compare.indexOf(id) % 4];
  body.innerHTML = `
    <p class="muted small pad">Chaque scénario est projeté depuis ta dernière pesée (${fmt(m.latest.weight)} kg le ${frDate(m.latest.date)}). Ton suivi réel n’est pas modifié. Jusqu’à 4 plans.</p>
    <div class="chips">${avail.map((p) => `<label class="chip check ${state.compare.includes(p.id) ? 'on' : ''}"><input type="checkbox" data-cmp="${p.id}" ${state.compare.includes(p.id) ? 'checked' : ''}>${esc(p.name)}</label>`).join('')}</div>
    ${res.length ? `<div class="card always"><div id="cmp-chart"></div></div>
    <div class="list">${res.map((r) => `<div class="card cmp-card">
      <div class="plan-head"><h3><i class="swatch" data-color="${colorOf(r.plan.id)}"></i>${esc(r.plan.name)}</h3>${r.plan.id === s.activePlanId ? '<span class="badge">Actif</span>' : `<button type="button" class="btn btn-ghost sm" data-activate="${r.plan.id}">Activer</button>`}</div>
      <div class="kv-grid">
        <span>Apport aujourd’hui<b>${fmt(r.energy.kcal, 0)} kcal</b></span>
        <span>Déficit aujourd’hui<b>${fmt(r.energy.deficit, 0)} kcal</b></span>
        <span>Perte / semaine<b>${isNum(r.weeklyLoss) ? fmt(r.weeklyLoss, 2) + ' kg' : '—'}</b></span>
        <span>Dans 30 j<b>${r.in30 ? fmt(r.in30.weight) + ' kg' : '—'}</b></span>
        <span>Dans 90 j<b>${r.in90 ? fmt(r.in90.weight) + ' kg' : '—'}</b></span>
        <span>À la date limite<b>${r.atDeadline ? fmt(r.atDeadline.weight) + ' kg' : '—'}</b></span>
      </div>
      ${r.goals.map((g) => `<div class="cmp-goal">${g.kind === 'weight' ? `Objectif ${fmt(g.targetWeight)} kg` : `Objectif ${fmt(g.bf, 0)} % MG${isNum(g.targetWeight) ? ` (≈ ${fmt(g.targetWeight)} kg)` : ''}`} : <b>${g.reach && g.reach.date ? frDate(g.reach.date) : reachText(g)}</b></div>`).join('')}
    </div>`).join('')}</div>` : '<div class="card empty"><p>Sélectionne au moins un plan.</p></div>'}
    <a class="btn btn-tinted btn-block" href="#plan/new">${ICON.plus}Nouveau scénario</a>`;
  $$('[data-color]', body).forEach((e) => { e.style.background = e.dataset.color; });
  $$('[data-cmp]', body).forEach((c) => c.addEventListener('change', () => {
    const id = c.dataset.cmp;
    if (c.checked) { if (state.compare.length >= 4) { c.checked = false; toast('4 plans au maximum'); return; } state.compare.push(id); } else state.compare = state.compare.filter((x) => x !== id);
    render(false);
  }));
  $$('[data-activate]', body).forEach((b) => b.addEventListener('click', () => activatePlan(b.dataset.activate)));
  if (res.length) {
    lineChart($('#cmp-chart', body), { unit: ' kg', series: [
      { name: 'Poids réel', color: 'var(--text-2)', kind: 'linedots', points: m.weighIns.filter((e) => e.date >= addDays(m.latest.date, -45)).map((e) => ({ date: e.date, value: e.weight })), width: 1.5 },
      ...res.map((r) => ({ name: r.plan.name, color: colorOf(r.plan.id), kind: 'line', dash: dashOf(r.plan.id), points: r.sim.map((x) => ({ date: x.date, value: x.weight })) })),
    ] });
  }
}

// --------------------------------------------------------------- Bilans --
// Bilans : intégrés à l'onglet Suivi (l'ancienne adresse #reports y mène)
function renderReports(root) {
  const m = state.model;
  const kind = state.seg.reports;
  const periods = listPeriods(m, kind);
  root.innerHTML = `
    ${segmented('reports', [['week', 'Hebdomadaire'], ['month', 'Mensuel']], kind, 'data-rseg')}
    <div class="list">${periods.length ? periods.map((p, i) => reportCard(buildReport(m, p), i === 0)).join('') : '<div class="card empty"><p>Aucune donnée.</p></div>'}</div>
    ${estimateNote}`;
  $$('[data-rseg]', root).forEach((b) => b.addEventListener('click', () => { state.seg.reports = b.dataset.rseg; render(false); }));
}

function reportCard(r, open) {
  const title = r.kind === 'week'
    ? `Semaine du ${frDate(r.start, { day: 'numeric', month: 'short', timeZone: 'UTC' })} au ${frDate(r.end, { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })}`
    : frDate(r.start, { month: 'long', year: 'numeric', timeZone: 'UTC' });
  const bfCell = r.bfFirst
    ? (r.bfComparable ? `${fmtSigned(r.bfDelta)} pt` : '<span class="muted">non comparable</span>')
    : r.bfSingle ? `${fmt(r.bfSingle.bodyFat)} % (1 mesure)` : '—';
  const summary = isNum(r.delta) ? deltaChip(r.delta) : `<span class="muted small">${r.weighIns} pesée${r.weighIns > 1 ? 's' : ''}</span>`;
  return section({ id: `report:${r.kind}:${r.start}`, title: `<span class="cap">${title}</span>`, summary, open, cls: 'report', body: `
    <div class="kv-grid">
      <span>Poids début<b>${r.first ? fmt(r.first.weight) + ' kg' : '—'}</b></span>
      <span>Poids fin<b>${r.last && r.weighIns > 1 ? fmt(r.last.weight) + ' kg' : '—'}</b></span>
      <span>Variation<b>${isNum(r.delta) ? fmtSigned(r.delta) + ' kg' : '—'}</b></span>
      <span>Évolution MG<b>${bfCell}</b></span>
      <span>Apport moyen<b>${isNum(r.kcal) ? fmt(r.kcal, 0) + ' kcal' : '—'}</b></span>
      <span>Protéines moy.<b>${isNum(r.prot) ? fmt(r.prot, 0) + ' g' : '—'}</b></span>
      <span>Déficit est.<b>${isNum(r.deficit) ? fmt(r.deficit, 0) + ' kcal' : '—'}</b></span>
      <span>Écart vs plan<b>${isNum(r.gapToPlan) ? fmtSigned(r.gapToPlan) + ' kg' : '—'}</b></span>
      <span>Tour de taille<b>${isNum(r.waistDelta) ? fmtSigned(r.waistDelta) + ' cm' : r.waistFirst ? fmt(r.waistFirst.waist) + ' cm' : '—'}</b></span>
    </div>
    <ul class="analysis">${r.text.map((t) => `<li>${esc(t)}</li>`).join('')}</ul>` });
}

// ------------------------------------------------------------ Réglages --
function renderSettings(root) {
  setTopbar({ title: 'Réglages', back: { href: state.settingsFrom && !state.settingsFrom.startsWith('#settings') ? state.settingsFrom : '#home', label: 'Retour' } });
  const s = state.settings;
  const withWeight = sortEntries(state.entries).filter((e) => isNum(e.weight)).reverse();
  root.innerHTML = `
    <div class="group">
      <div class="group-title">Apparence</div>
      <div class="frow-seg">${segmented('theme', [['auto', 'Automatique'], ['light', 'Clair'], ['dark', 'Sombre']], s.theme, 'data-theme-opt')}</div>
      <p class="group-foot">« Automatique » suit le thème de l’iPhone, y compris s’il change pendant l’utilisation.</p>
    </div>

    <div class="group">
      <div class="group-title">Accueil</div>
      <button type="button" class="frow link-row-btn" id="btn-customize"><span>Personnaliser le tableau de bord</span>${ICON.chevron}</button>
    </div>

    <form class="group" id="profile-form" novalidate>
      <div class="group-title">Profil métabolique</div>
      <label class="frow"><span>Sexe (formule)</span><span class="frow-input"><select id="s-sex"><option value="male" ${s.sex === 'male' ? 'selected' : ''}>Masculin</option><option value="female" ${s.sex === 'female' ? 'selected' : ''}>Féminin</option></select></span></label>
      <label class="frow"><span>Âge de référence</span><span class="frow-input"><input type="text" inputmode="numeric" id="s-age" value="${inVal(s.age)}"><em>ans</em></span></label>
      <label class="frow"><span>Taille</span><span class="frow-input"><input type="text" inputmode="decimal" id="s-height" value="${inVal(s.height)}"><em>cm</em></span></label>
      <label class="frow"><span>Multiplicateur (suivi réel)</span><span class="frow-input"><input type="text" inputmode="decimal" id="s-mult" value="${inVal(s.multiplier)}"></span></label>
      <label class="frow"><span>Énergie par kg</span><span class="frow-input"><input type="text" inputmode="numeric" id="s-kpk" value="${inVal(s.kcalPerKg)}"><em>kcal/kg</em></span></label>
      <div id="profile-errors" class="errors" hidden></div>
      <div class="group-actions"><button type="button" class="btn btn-ghost sm" id="btn-resnap">Recalculer l’historique</button><button type="submit" class="btn btn-primary sm">Enregistrer</button></div>
      <p class="group-foot">Les nouvelles saisies utilisent ces paramètres ; les saisies existantes conservent ceux de leur enregistrement. Chaque plan a son propre multiplicateur pour les projections.</p>
    </form>

    <div class="group">
      <div class="group-title">Mesure de référence</div>
      <label class="frow col"><span>Référence</span><span class="frow-input wide"><select id="s-ref">${withWeight.map((e) => `<option value="${e.date}" ${state.model.ref && state.model.ref.date === e.date ? 'selected' : ''}>${frDate(e.date)} · ${fmt(e.weight)} kg${isNum(e.bodyFat) ? ` · ${fmt(e.bodyFat)} %` : ''}</option>`).join('')}</select></span></label>
      <p class="group-foot">Sert à la perte cumulée et au calcul de la masse maigre. L’historique n’est pas modifié.</p>
    </div>

    <div class="group">
      <div class="group-title">Paliers de masse grasse suivis</div>
      <div class="chips pad-row">${s.goals.map((g) => `<span class="chip on">${fmt(g.bf, g.bf % 1 ? 1 : 0)} %${g.extreme || g.bf < 8 ? ' ⚠' : ''}<button type="button" class="x" data-rmgoal="${g.id}" aria-label="Retirer">×</button></span>`).join('')}</div>
      <div class="frow"><span class="frow-input grow left"><input type="text" inputmode="decimal" id="s-newgoal" placeholder="Ajouter un palier, ex. 12"><em>%</em></span><button type="button" class="btn btn-ghost sm" id="btn-addgoal">Ajouter</button></div>
    </div>

    <div class="group">
      <div class="group-title">Données</div>
      <p class="group-foot top">${state.entries.length} journée(s) de suivi corporel et ${state.stats.length} fiche(s) Discipline dans ce téléphone (IndexedDB). Rien n’est envoyé sur Internet.</p>
      <button type="button" class="frow link-row-btn accent" id="btn-backup"><span>Sauvegarde complète (JSON)</span>${ICON.chevron}</button>
      <button type="button" class="frow link-row-btn" id="btn-restore"><span>Restaurer depuis un fichier JSON</span>${ICON.chevron}</button>
      <button type="button" class="frow link-row-btn" id="btn-csv"><span>Exporter l’historique (CSV)</span>${ICON.chevron}</button>
      <button type="button" class="frow link-row-btn" id="btn-csv-disc"><span>Exporter Discipline (CSV)</span>${ICON.chevron}</button>
      <button type="button" class="frow link-row-btn danger" id="btn-wipe"><span>Supprimer toutes les données</span>${ICON.chevron}</button>
      <p class="group-foot" id="persist-status"></p>
    </div>

    ${section({ id: 'settings:privacy', title: 'Confidentialité', body: `<ul class="plain">
        <li>Aucun serveur, aucun compte, aucune statistique d’usage, aucune publicité.</li>
        <li>Aucune requête réseau : la politique de sécurité de la page (CSP <code>connect-src 'none'</code>) l’interdit techniquement.</li>
        <li>Toutes les ressources sont locales et mises en cache pour un usage hors ligne.</li>
        <li>Les sauvegardes ne quittent le téléphone que si tu choisis de les partager.</li>
      </ul><p class="muted small">Version 2.2.0</p>` })}`;

  $$('[data-theme-opt]', root).forEach((b) => b.addEventListener('click', async () => {
    s.theme = b.dataset.themeOpt; applyTheme(); await db.setMeta('settings', s); render(false);
  }));
  $('#btn-customize', root).addEventListener('click', customizeDashboard);
  $('#profile-form', root).addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const age = num($('#s-age').value); const h = num($('#s-height').value); const mult = num($('#s-mult').value); const kpk = num($('#s-kpk').value);
    const errs = [];
    if (!isNum(age) || age < 10 || age > 110) errs.push('Âge invalide.');
    if (!isNum(h) || h < 100 || h > 250) errs.push('Taille invalide.');
    if (!isNum(mult) || mult < 1 || mult > 2.5) errs.push('Multiplicateur entre 1 et 2,5.');
    if (!isNum(kpk) || kpk < 3000 || kpk > 10000) errs.push('Énergie par kg invalide (3 000–10 000).');
    const box = $('#profile-errors');
    if (errs.length) { box.textContent = errs.join(' '); box.hidden = false; return; }
    Object.assign(s, { sex: $('#s-sex').value, age, height: h, multiplier: mult, kcalPerKg: kpk });
    await saveSettings(); render(false); toast('Paramètres enregistrés');
  });
  $('#btn-resnap', root).addEventListener('click', async () => {
    const ok = await confirmDialog('Recalculer l’historique ?', '<p>Les BMR/TDEE de <b>toutes</b> les saisies existantes seront recalculés avec les paramètres actuels (âge, taille, multiplicateur). Les mesures (poids, MG, apports) ne sont pas modifiées.</p>', 'Recalculer');
    if (!ok) return;
    const snap = { sex: s.sex, age: s.age, height: s.height, multiplier: s.multiplier };
    await db.mergeEntries(state.entries.map((e) => ({ ...e, snapshot: { ...snap } })));
    await reload(); toast('Historique recalculé');
  });
  const refSel = $('#s-ref', root);
  if (refSel) refSel.addEventListener('change', async (e) => { s.referenceDate = e.target.value; await saveSettings(); render(false); toast('Référence mise à jour'); });
  $$('[data-rmgoal]', root).forEach((b) => b.addEventListener('click', async () => {
    s.goals = s.goals.filter((g) => g.id !== b.dataset.rmgoal); await saveSettings(); render(false);
  }));
  $('#btn-addgoal', root).addEventListener('click', async () => {
    const v = num($('#s-newgoal').value);
    if (!isNum(v) || v <= 2 || v >= 50) { toast('Palier invalide'); return; }
    if (!s.goals.some((g) => g.bf === v)) s.goals.push({ id: 'bf' + v, bf: v, extreme: v < 8 });
    s.goals.sort((a, b) => b.bf - a.bf);
    await saveSettings(); render(false);
  });
  $('#btn-backup', root).addEventListener('click', exportJSON);
  $('#btn-restore', root).addEventListener('click', () => { const fi = $('#file-input'); fi.value = ''; fi.click(); });
  $('#btn-csv', root).addEventListener('click', exportCSV);
  $('#btn-csv-disc', root).addEventListener('click', async () => {
    await deliver(new Blob(['\ufeff' + disciplineCSV()], { type: 'text/csv;charset=utf-8' }), `compo-discipline-${todayISO()}.csv`);
    toast('Export Discipline généré');
  });
  $('#btn-wipe', root).addEventListener('click', wipeAll);
  if (navigator.storage && navigator.storage.persisted) {
    navigator.storage.persisted().then((p) => { const el = $('#persist-status'); if (el) el.textContent = p ? 'Stockage persistant accordé par le navigateur.' : 'Stockage non garanti persistant : fais des sauvegardes régulières.'; }).catch(() => {});
  }
}

// ---------------------------------------------------- Sauvegarde ---------
async function deliver(blob, filename) {
  const file = new File([blob], filename, { type: blob.type });
  const standalone = window.matchMedia('(display-mode: standalone)').matches || navigator.standalone;
  // Application installée sur iOS : la feuille de partage (« Enregistrer dans
  // Fichiers ») est plus fiable qu'un téléchargement. Le fichier reste local
  // tant qu'aucune destination n'est choisie.
  if (standalone && navigator.canShare && navigator.canShare({ files: [file] })) {
    try { await navigator.share({ files: [file], title: filename }); return; } catch (e) { if (e.name === 'AbortError') return; }
  }
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = filename; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

function backupPayload(entries, settings) {
  return { app: 'compo-tracker', format: 2, exportedAt: new Date().toISOString(), settings, entries: sortEntries(entries), stats: [...state.stats].sort((a, b) => a.key.localeCompare(b.key)) };
}

async function exportJSON() {
  await deliver(new Blob([JSON.stringify(backupPayload(state.entries, state.settings), null, 2)], { type: 'application/json' }), `compo-sauvegarde-${todayISO()}.json`);
  await db.setMeta('lastBackup', new Date().toISOString());
  toast('Sauvegarde générée');
}

async function exportCSV() {
  const cols = ['date', 'poids_kg', 'mg_pct', 'methode_mg', 'mg_kg', 'masse_maigre_kg', 'bmr_kcal', 'tdee_kcal', 'calories_kcal', 'deficit_kcal', 'source_deficit', 'proteines_g', 'tour_taille_cm', 'pas', 'activite', 'commentaire'];
  const n = (v, d = 2) => (isNum(v) ? v.toFixed(d).replace('.', ',') : '');
  const q = (s) => (s ? `"${String(s).replace(/"/g, '""')}"` : '');
  const lines = [cols.join(';')];
  for (const e of sortEntries(state.entries)) {
    const d = deriveEntry(e, state.settings, state.model.weightAt(e.date));
    const src = { manual: 'saisi', tdee: 'tdee saisi - apport', computed: 'tdee estime - apport' }[d.deficitSource] || '';
    lines.push([e.date, n(e.weight), n(e.bodyFat), q(BF_METHODS[e.bfMethod] || ''), n(d.fatKg), n(d.leanKg), n(d.bmr, 0), n(d.tdee, 0), n(e.calories, 0), n(d.deficit, 0), q(src), n(e.protein, 0), n(e.waist, 1), isNum(e.steps) ? e.steps : '', q(e.activity), q(e.comment)].join(';'));
  }
  await deliver(new Blob(['﻿' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' }), `compo-historique-${todayISO()}.csv`);
  toast('Export CSV généré');
}

function validateBackup(data) {
  if (!data || typeof data !== 'object' || data.app !== 'compo-tracker' || !Array.isArray(data.entries)) throw new Error('Ce fichier n’est pas une sauvegarde de cette application.');
  const seen = new Set();
  const entries = [];
  for (const e of data.entries) {
    if (!e || !isValidISODate(e.date)) throw new Error('Entrée avec une date invalide.');
    if (seen.has(e.date)) throw new Error(`Date en double : ${e.date}.`);
    seen.add(e.date);
    const clean = {};
    for (const k of ['date', 'weight', 'bodyFat', 'bfMethod', 'calories', 'protein', 'tdee', 'deficit', 'waist', 'steps', 'activity', 'comment', 'snapshot', 'createdAt', 'updatedAt']) {
      if (e[k] !== undefined && e[k] !== null) clean[k] = e[k];
    }
    for (const k of ['weight', 'bodyFat', 'calories', 'protein', 'tdee', 'deficit', 'waist', 'steps']) if (k in clean && !isNum(clean[k])) delete clean[k];
    if (!isNum(clean.weight)) delete clean.bodyFat;
    if (clean.bfMethod && !BF_METHODS[clean.bfMethod]) clean.bfMethod = 'other';
    entries.push(clean);
  }
  // Discipline (format 2). Absent d'une ancienne sauvegarde : null = conserver.
  let stats = null;
  if (Array.isArray(data.stats)) {
    const keys = new Set();
    stats = [];
    for (const r of data.stats) {
      if (!r || !isValidKey(r.key)) throw new Error('Fiche Discipline avec une clé invalide.');
      if (keys.has(r.key)) throw new Error(`Fiche Discipline en double : ${r.key}.`);
      keys.add(r.key);
      const values = {};
      for (const [k, v] of Object.entries(r.values && typeof r.values === 'object' ? r.values : {})) {
        if (typeof v === 'number' ? Number.isFinite(v) : typeof v === 'boolean' || v === 'unplanned' || (typeof v === 'string' && v.length <= 2000)) values[k] = v;
      }
      if (Object.keys(values).length) stats.push({ key: r.key, values, ...(r.updatedAt ? { updatedAt: String(r.updatedAt) } : {}) });
    }
  }
  return { entries, settings: normalizeSettings(data.settings, todayISO()), stats };
}

async function restoreFromFile(file) {
  let parsed;
  try { parsed = validateBackup(JSON.parse(await file.text())); } catch (err) { toast('Restauration impossible : ' + err.message, 4000); return; }
  const choice = await dialog({
    title: 'Restaurer la sauvegarde',
    html: `<p>Le fichier contient <b>${parsed.entries.length}</b> journée(s)${parsed.entries.length ? ` du ${frDate(parsed.entries[0].date)} au ${frDate(parsed.entries[parsed.entries.length - 1].date)}` : ''} et ${parsed.settings.plans.length} plan(s)${parsed.stats ? `, ${parsed.stats.length} fiche(s) Discipline` : ''}.</p>${parsed.stats ? '' : '<p class="muted small">Sauvegarde antérieure à Discipline : tes statistiques actuelles seront conservées.</p>'}
      <p><b>Remplacer</b> : efface les données actuelles (${state.entries.length} journée(s)), les paramètres et les plans.<br><b>Fusionner</b> : ajoute les journées et les fiches Discipline du fichier ; en cas de même date, la valeur du fichier est conservée. Paramètres et plans actuels conservés.</p>`,
    buttons: [
      { label: 'Annuler', value: null, cls: 'btn-ghost' },
      { label: 'Fusionner', value: 'merge', cls: 'btn-ghost' },
      { label: 'Remplacer', value: 'replace', cls: 'btn-danger' },
    ],
  });
  if (choice === 'replace') {
    if (!parsed.stats) parsed.settings.discipline = state.settings.discipline; // ancienne sauvegarde : statistiques conservées
    await db.replaceAll(parsed.entries, parsed.settings, parsed.stats); state.settings = parsed.settings; applyTheme();
  } else if (choice === 'merge') {
    await db.mergeEntries(parsed.entries);
    if (parsed.stats) {
      // Fusion fiche par fiche : pour une même statistique, la valeur du fichier l'emporte
      const cur = new Map(state.stats.map((r) => [r.key, r]));
      await db.putStats(parsed.stats.map((r) => ({ ...r, values: { ...((cur.get(r.key) || {}).values || {}), ...r.values } })));
      // Définitions de statistiques absentes de ce téléphone : ajoutées
      const known = new Set(state.settings.discipline.stats.map((x) => x.id));
      for (const st of parsed.settings.discipline.stats) if (!known.has(st.id)) state.settings.discipline.stats.push(st);
      await db.setMeta('settings', state.settings);
    }
  }
  else return;
  await reload();
  toast('Restauration terminée');
}

async function wipeAll() {
  const ok = await dialog({
    title: 'Supprimer toutes les données ?',
    html: `<p>Toutes les journées (${state.entries.length}), les fiches Discipline (${state.stats.length}), les plans et les paramètres seront effacés de cet appareil. Action irréversible.</p><p>Pense à faire une sauvegarde JSON avant.</p><label class="frow col"><span>Tape <b>SUPPRIMER</b> pour confirmer</span><input type="text" id="wipe-confirm" autocomplete="off"></label>`,
    buttons: [
      { label: 'Annuler', value: false, cls: 'btn-ghost' },
      { label: 'Tout supprimer', value: true, cls: 'btn-danger', validate: () => $('#wipe-confirm').value.trim().toUpperCase() === 'SUPPRIMER' },
    ],
  });
  if (!ok) return;
  await db.clearAll();
  state.settings = normalizeSettings(defaultSettings());
  await db.setMeta('settings', state.settings);
  applyTheme();
  await reload();
  toast('Toutes les données ont été supprimées');
}

document.addEventListener('DOMContentLoaded', () => {
  $('#file-input').addEventListener('change', (e) => { const f = e.target.files[0]; if (f) restoreFromFile(f); });
  init();
});

// Utilitaires partagés avec les pages Discipline (discipline-page.js)
export {
  state, $, $$, esc, num, inVal, ICON, section, segmented, stat, row, ring, lazyChart, drawOpenLazyCharts,
  dialog, confirmDialog, toast, setTopbar, gearAction, render, saveSettings, reloadEntries,
};
