import { db } from './db.js';
import {
  BF_METHODS, isNum, fmt, fmtSigned, frDate, todayISO, addDays, daysBetween,
  checkEntry, deriveEntry, isValidISODate, sortEntries, bmr, equilibriumWeight,
} from './calc.js';
import {
  defaultSettings, normalizeSettings, MIN_MODEL_BF, buildModel, buildTable,
  buildGoals, buildDashboard, listPeriods, buildReport, modelBF,
} from './model.js';
import { lineChart } from './charts.js';

// ------------------------------------------------------------- État -----
const state = { entries: [], settings: defaultSettings(), model: null, page: 'home', editDate: null, reportKind: 'week', historyTab: 'table' };

const COLORS = {
  real: '#338ced', trend: '#00a888', plan: '#e76624', proj: '#9887ef',
  fat: '#e76624', lean: '#338ced', kcal: '#d28e05', tdee: '#00a888',
};
const METHOD_STYLE = {
  self: { color: '#338ced', shape: 'circle' },
  bia: { color: '#e76624', shape: 'square' },
  dexa: { color: '#00a888', shape: 'diamond' },
  skinfold: { color: '#d28e05', shape: 'triangle' },
  other: { color: '#e24d8b', shape: 'cross' },
};
const PAGES = {
  home: 'Accueil', add: 'Ajouter une journée', history: 'Historique',
  projections: 'Projections', reports: 'Bilans', settings: 'Réglages',
};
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

// ------------------------------------------------------------ Démarrage --
async function init() {
  try {
    const seeded = await db.getMeta('seeded');
    let settings = await db.getMeta('settings');
    if (!seeded) {
      settings = defaultSettings();
      await db.replaceAll([], settings);
    }
    state.settings = normalizeSettings(settings);
    state.entries = await db.getAll();
  } catch (err) {
    document.body.insertAdjacentHTML('afterbegin', `<p class="fatal">Impossible d’ouvrir le stockage local (IndexedDB) : ${esc(err.message)}. En navigation privée, le stockage peut être désactivé.</p>`);
    return;
  }
  recompute();
  window.addEventListener('hashchange', route);
  window.addEventListener('online', updateOnline);
  window.addEventListener('offline', updateOnline);
  let rt; window.addEventListener('resize', () => { clearTimeout(rt); rt = setTimeout(render, 200); });
  updateOnline();
  route();
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
  if ('serviceWorker' in navigator && location.protocol !== 'file:') {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }
}

function updateOnline() { $('#offline-badge').hidden = navigator.onLine; }

function recompute() {
  state.model = buildModel(state.entries, state.settings, todayISO());
}

async function reload() {
  state.entries = await db.getAll();
  recompute();
  render();
}

async function saveSettings() {
  await db.setMeta('settings', state.settings);
  recompute();
}

function route() {
  const [page, arg] = (location.hash.slice(1) || 'home').split('/');
  state.page = PAGES[page] ? page : 'home';
  state.editDate = state.page === 'add' && arg && isValidISODate(arg) ? arg : null;
  $$('.page').forEach((p) => { p.hidden = p.dataset.page !== state.page; });
  $$('.tabbar a').forEach((a) => a.classList.toggle('active', a.dataset.nav === state.page));
  $('#page-title').textContent = state.editDate ? 'Modifier une journée' : PAGES[state.page];
  render();
  window.scrollTo(0, 0);
}

function render() {
  const fn = { home: renderHome, add: renderAdd, history: renderHistory, projections: renderProjections, reports: renderReports, settings: renderSettings }[state.page];
  const root = $(`.page[data-page="${state.page}"]`);
  fn(root);
  $$('[data-w]', root).forEach((e) => { e.style.width = Math.max(0, Math.min(100, Number(e.dataset.w))) + '%'; });
}

// ---------------------------------------------------------- Dialogues ---
function dialog({ title, html, buttons }) {
  const d = $('#dialog');
  $('#dialog-title').textContent = title;
  $('#dialog-content').innerHTML = html || '';
  const actions = $('#dialog-actions');
  actions.textContent = '';
  return new Promise((resolve) => {
    for (const b of buttons) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn ' + (b.cls || '');
      btn.textContent = b.label;
      btn.addEventListener('click', () => {
        if (b.validate && !b.validate()) return;
        const extra = b.value === undefined ? undefined : b.value;
        d.close();
        resolve(extra);
      });
      actions.appendChild(btn);
    }
    d.addEventListener('cancel', () => resolve(undefined), { once: true });
    d.showModal();
  });
}

function confirmDialog(title, html, okLabel = 'Confirmer', danger = false) {
  return dialog({ title, html, buttons: [
    { label: 'Annuler', value: false, cls: 'btn-ghost' },
    { label: okLabel, value: true, cls: danger ? 'btn-danger' : 'btn-primary' },
  ] }).then((v) => v === true);
}

let toastT;
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg; t.hidden = false;
  clearTimeout(toastT); toastT = setTimeout(() => { t.hidden = true; }, 2600);
}

// -------------------------------------------------------- Composants ----
function kpi(label, value, sub = '', cls = '') {
  return `<div class="kpi ${cls}"><div class="kpi-label">${label}</div><div class="kpi-value">${value}</div>${sub ? `<div class="kpi-sub">${sub}</div>` : ''}</div>`;
}
const unit = (v, u, d = 1) => (isNum(v) ? `${fmt(v, d)}<small> ${u}</small>` : '<span class="muted">—</span>');
const methodTag = (m) => (m ? `<span class="tag tag-${m}">${esc(BF_METHODS[m] || m)}</span>` : '');
const estimateNote = '<p class="disclaimer"><b>Estimations.</b> BMR et TDEE sont calculés par la formule de Mifflin-St Jeor et un multiplicateur d’activité : ce ne sont pas des mesures métaboliques directes. Les projections reposent sur un modèle simplifié (≈ 7 700 kcal/kg) qui ne prend pas en compte l’eau, le glycogène, l’évolution musculaire ni l’adaptation métabolique.</p>';

// ------------------------------------------------------------- Accueil --
function renderHome(root) {
  const m = state.model;
  const d = buildDashboard(m);
  if (!d.hasData) {
    root.innerHTML = `<div class="card empty form"><p>Aucune pesée enregistrée.</p>
      <button type="button" class="btn btn-primary btn-block" id="btn-import-first">Importer mes données (fichier JSON)</button>
      <a class="btn btn-ghost btn-block" href="#add">Ajouter une journée</a>
      <p class="muted small">Le fichier de données initiales ou une sauvegarde se trouve dans l’app Fichiers / Téléchargements de ton téléphone. Il est lu localement, rien n’est envoyé.</p></div>`;
    $('#btn-import-first', root).addEventListener('click', () => { const fi = $('#file-input'); fi.value = ''; fi.click(); });
    return;
  }
  const delta = (x, n) => (x
    ? `${fmtSigned(x.value)}<small> kg</small>`
    : '<span class="muted">—</span>');
  const deltaSub = (x) => (x ? `vs ${frDate(x.from.date)}` : 'pas de pesée comparable');
  const g = d.goal;
  const lastAge = daysBetween(d.latest.date, m.today);
  root.innerHTML = `
    <div class="hero card">
      <div class="hero-main">
        <div class="kpi-label">Poids actuel</div>
        <div class="hero-value">${fmt(d.currentWeight)}<small> kg</small></div>
        <div class="kpi-sub">Dernière pesée : ${frDate(d.latest.date)}${lastAge > 0 ? ` (il y a ${lastAge} j)` : ' (aujourd’hui)'}</div>
      </div>
      <div class="hero-side">
        <div><span class="kpi-label">7 j</span><b>${delta(d.delta7)}</b><span class="kpi-sub">${deltaSub(d.delta7)}</span></div>
        <div><span class="kpi-label">30 j</span><b>${delta(d.delta30)}</b><span class="kpi-sub">${deltaSub(d.delta30)}</span></div>
      </div>
    </div>

    ${g ? goalProgressCard(g) : ''}

    <div class="grid">
      ${kpi('Masse grasse', isNum(d.bf) ? unit(d.bf, '%') : '<span class="muted">—</span>', d.lastBF ? `mesure du ${frDate(d.lastBF.date)} ${methodTag(d.lastBF.bfMethod)}` : 'aucune mesure')}
      ${kpi('MG en kg', unit(d.fatKg, 'kg'), d.lastBF ? `à ${fmt(d.lastBF.weight)} kg` : '')}
      ${kpi('Masse maigre est.', unit(d.leanKg, 'kg'), d.lastBF ? 'poids − masse grasse' : '')}
      ${kpi('MG modélisée', d.modelNow ? unit(d.modelNow.bfPct, '%') : '<span class="muted">—</span>', d.modelNow ? `modèle depuis la réf. du ${frDate(d.ref.date)}` : 'nécessite une référence avec MG')}
      ${kpi('Poids de référence', unit(d.startWeight, 'kg'), frDate(d.ref.date))}
      ${kpi('Perte totale', isNum(d.totalLoss) ? `${fmtSigned(-d.totalLoss)}<small> kg</small>` : '—', 'depuis la référence')}
      ${kpi('TDEE estimé', unit(d.tdeeNow, 'kcal', 0), `BMR ${fmt(d.bmrNow, 0)} × ${fmt(state.settings.multiplier, 2)}`, 'est')}
      ${kpi('Apport moyen 7 j', unit(d.kcal7, 'kcal', 0), d.kcal7n ? `${d.kcal7n}/7 jours renseignés` : 'aucune donnée')}
      ${kpi('Protéines moy. 7 j', unit(d.prot7, 'g', 0), d.prot7n ? `${d.prot7n}/7 jours renseignés` : 'aucune donnée')}
      ${kpi('Déficit moyen 7 j', isNum(d.deficit7) ? `${fmt(d.deficit7, 0)}<small> kcal</small>` : '<span class="muted">—</span>', isNum(d.deficit7) ? 'estimé (TDEE − apport)' : 'apports non renseignés', 'est')}
      ${kpi('Écart vs projection', isNum(d.gapToPlan) ? `${fmtSigned(d.gapToPlan)}<small> kg</small>` : '<span class="muted">—</span>', isNum(d.gapToPlan) ? `réel ${fmt(d.currentWeight)} / plan ${fmt(d.planAtLatest)} kg` : 'pas encore de recul')}
      ${kpi('Tendance lissée', unit(d.trendNow, 'kg'), 'moyenne mobile exp.')}
    </div>

    <div class="card">
      <div class="card-head"><h2>Poids</h2><a class="link" href="#history" data-tab="charts">Tous les graphiques →</a></div>
      <div id="home-chart"></div>
    </div>
    ${estimateNote}
  `;
  $('[data-tab="charts"]', root).addEventListener('click', () => { state.historyTab = 'charts'; });
  weightChart($('#home-chart', root), addDays(m.today, -89), addDays(m.today, 45));
}

function goalProgressCard(g) {
  const label = g.kind === 'weight' ? `Objectif ${fmt(g.targetWeight)} kg` : `Objectif ${fmt(g.bf, 0)} % MG`;
  if (g.noLean) return `<div class="card"><h2>${label}</h2><p class="muted">La mesure de référence n’a pas de masse grasse : objectif non calculable.</p></div>`;
  if (g.impossible) return `<div class="card"><h2>${label}</h2><p class="muted">Non atteignable avec les hypothèses de masse maigre actuelles.</p></div>`;
  const p = isNum(g.progress) ? g.progress : 0;
  return `<a class="card goal-card" href="#projections">
    <div class="card-head"><h2>${label}</h2><span class="pct">${fmt(Math.max(0, p), 0)} %</span></div>
    <div class="bar"><span data-w="${p}"></span></div>
    <div class="goal-meta">
      <span>Poids théorique <b>${fmt(g.targetWeight)} kg</b></span>
      <span>Reste <b>${fmt(Math.max(0, g.remainingKg))} kg</b></span>
      <span>${reachText(g)}</span>
    </div>
  </a>`;
}

function reachText(g) {
  const r = g.reach;
  if (!r) return '—';
  if (r.alreadyReached) return '<b>Atteint (poids)</b>';
  if (r.unreachable) return `Non atteint : équilibre vers ${fmt(r.equilibrium)} kg`;
  if (r.beyondHorizon) return 'Au-delà de 10 ans';
  return `Date théorique <b>${frDate(r.date)}</b> · ${g.daysLeft} j`;
}

// --------------------------------------------------------------- Saisie --
function renderAdd(root) {
  const editing = state.editDate ? state.entries.find((e) => e.date === state.editDate) : null;
  if (state.editDate && !editing) { location.hash = '#add'; return; }
  const e = editing || { date: todayISO(), bfMethod: lastMethod() };
  const field = (id, label, value, unitTxt, attrs = '') => `
    <label class="field"><span>${label}</span><div class="input-unit"><input id="f-${id}" name="${id}" type="text" inputmode="decimal" autocomplete="off" value="${esc(value)}" ${attrs}><em>${unitTxt}</em></div></label>`;
  root.innerHTML = `
    <form id="entry-form" class="card form" novalidate>
      <label class="field"><span>Date</span><input id="f-date" name="date" type="date" value="${e.date}" required></label>
      <div class="row2">
        ${field('weight', 'Poids <i class="req">*</i>', inVal(e.weight), 'kg', 'required enterkeyhint="next"')}
        ${field('bodyFat', 'Masse grasse', inVal(e.bodyFat), '%')}
      </div>
      <label class="field"><span>Méthode de mesure de la MG</span>
        <select id="f-bfMethod" name="bfMethod">
          <option value="">—</option>
          ${Object.entries(BF_METHODS).map(([k, v]) => `<option value="${k}" ${e.bfMethod === k ? 'selected' : ''}>${v}</option>`).join('')}
        </select>
      </label>
      <div id="calc-preview" class="preview"></div>
      <div class="row2">
        ${field('calories', 'Apport calorique', inVal(e.calories), 'kcal', 'inputmode="numeric"')}
        ${field('protein', 'Protéines', inVal(e.protein), 'g', 'inputmode="numeric"')}
      </div>
      <details ${isNum(e.waist) || isNum(e.steps) || e.activity || e.comment ? 'open' : ''}>
        <summary>Facultatif : taille, pas, activité, commentaire</summary>
        <div class="row2">
          ${field('waist', 'Tour de taille', inVal(e.waist), 'cm')}
          ${field('steps', 'Pas', isNum(e.steps) ? String(e.steps) : '', 'pas', 'inputmode="numeric"')}
        </div>
        <label class="field"><span>Activité sportive</span><input id="f-activity" name="activity" type="text" value="${esc(e.activity || '')}" placeholder="ex. musculation 1 h"></label>
        <label class="field"><span>Commentaire</span><textarea id="f-comment" name="comment" rows="2">${esc(e.comment || '')}</textarea></label>
      </details>
      <div id="form-errors" class="errors" hidden></div>
      <div class="form-actions">
        ${editing ? '<button type="button" class="btn btn-danger-ghost" id="btn-delete">Supprimer</button>' : ''}
        <button type="submit" class="btn btn-primary btn-block" id="btn-save">${editing ? 'Enregistrer les modifications' : 'Enregistrer'}</button>
      </div>
      <p class="muted small">Seul le poids est obligatoire. Les champs vides restent vides : aucune valeur n’est inventée.</p>
    </form>`;
  const form = $('#entry-form', root);
  const preview = () => {
    const w = num($('#f-weight').value); const bf = num($('#f-bodyFat').value); const kc = num($('#f-calories').value);
    const p = editing && editing.snapshot ? editing.snapshot : state.settings;
    const out = [];
    if (isNum(w) && isNum(bf)) {
      out.push(`MG <b>${fmt(w * bf / 100)} kg</b>`, `Masse maigre est. <b>${fmt(w - w * bf / 100)} kg</b>`);
    }
    if (isNum(w)) {
      const b = bmr({ weight: w, height: p.height, age: p.age, sex: p.sex || state.settings.sex });
      const t = b * p.multiplier;
      out.push(`BMR <b>${fmt(b, 0)}</b>`, `TDEE est. <b>${fmt(t, 0)} kcal</b>`);
      if (isNum(kc)) out.push(`${t - kc >= 0 ? 'Déficit' : 'Surplus'} est. <b>${fmt(Math.abs(t - kc), 0)} kcal</b>`);
    }
    $('#calc-preview').innerHTML = out.length ? out.map((x) => `<span>${x}</span>`).join('') : '';
  };
  form.addEventListener('input', preview);
  preview();
  form.addEventListener('submit', (ev) => { ev.preventDefault(); submitEntry(editing); });
  if (editing) $('#btn-delete').addEventListener('click', () => deleteEntry(editing.date));
  if (!editing) setTimeout(() => $('#f-weight').focus({ preventScroll: true }), 50);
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
  for (const k of ['weight', 'bodyFat', 'calories', 'protein', 'waist', 'steps']) {
    const v = num($('#f-' + k).value);
    if (Number.isNaN(v)) errs.push(`Valeur non numérique : ${$('#f-' + k).closest('label').querySelector('span').textContent.replace('*', '').trim()}.`);
    vals[k] = Number.isNaN(v) ? null : v;
  }
  if (!isNum(vals.weight)) errs.push('Le poids est obligatoire.');
  const box = $('#form-errors');
  if (errs.length) { box.innerHTML = errs.map(esc).join('<br>'); box.hidden = false; return; }
  box.hidden = true;
  const now = new Date().toISOString();
  const entry = {
    date,
    weight: vals.weight,
    bodyFat: vals.bodyFat,
    bfMethod: $('#f-bfMethod').value || null,
    calories: vals.calories,
    protein: vals.protein,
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

  // Doublon de date
  const clash = state.entries.find((e) => e.date === date && (!editing || editing.date !== date));
  if (clash) {
    const ok = await confirmDialog('Une entrée existe déjà',
      `<p>Une journée est déjà enregistrée le <b>${frDate(date)}</b> (${fmt(clash.weight)} kg${isNum(clash.bodyFat) ? `, ${fmt(clash.bodyFat)} %` : ''}).</p><p>Voulez-vous la <b>remplacer</b> par cette saisie ?</p>`,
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
  await reload();
  toast(editing ? 'Journée modifiée' : 'Journée enregistrée');
  location.hash = '#home';
}

async function deleteEntry(date) {
  const ok = await confirmDialog('Supprimer cette journée ?', `<p>La saisie du <b>${frDate(date)}</b> sera définitivement supprimée.</p>`, 'Supprimer', true);
  if (!ok) return;
  if (date === state.settings.referenceDate) toast('Attention : c’était la mesure de référence.');
  await db.remove(date);
  await reload();
  if (state.page === 'add') location.hash = '#history';
  toast('Journée supprimée');
}

// ----------------------------------------------------------- Historique --
function renderHistory(root) {
  const tabs = { table: 'Tableau', charts: 'Graphiques', entries: 'Saisies' };
  root.innerHTML = `
    <div class="segmented" role="tablist">${Object.entries(tabs).map(([k, v]) => `<button type="button" data-ht="${k}" class="${state.historyTab === k ? 'on' : ''}">${v}</button>`).join('')}</div>
    <div id="history-body"></div>`;
  $$('[data-ht]', root).forEach((b) => b.addEventListener('click', () => { state.historyTab = b.dataset.ht; render(); }));
  const body = $('#history-body', root);
  if (!state.model.ref) { body.innerHTML = '<div class="card empty"><p>Aucune donnée.</p></div>'; return; }
  if (state.historyTab === 'table') renderTable(body);
  else if (state.historyTab === 'charts') renderCharts(body);
  else renderEntries(body);
}

function renderTable(body) {
  const t = state.settings.table;
  const rows = buildTable(state.model, t);
  const cols = Object.keys(OPT_COLS).filter((k) => t.cols.includes(k));
  const periodBtns = [['all', 'Tout'], ['7', '7 j'], ['30', '30 j'], ['60', '60 j'], ['90', '90 j']];
  const cell = (r, k) => {
    const v = r[k];
    if (!isNum(v)) return '<td class="muted">—</td>';
    switch (k) {
      case 'fatKg': case 'leanKg': case 'plan': return `<td>${fmt(v)}</td>`;
      case 'gapToPlan': return `<td class="${v <= 0 ? 'good' : 'bad'}">${fmtSigned(v)}</td>`;
      case 'deficit': return `<td>${fmt(v, 0)}</td>`;
      default: return `<td>${fmt(v, 0)}</td>`;
    }
  };
  const today = state.model.today;
  body.innerHTML = `
    <div class="card controls">
      <div class="chips">${periodBtns.map(([k, v]) => `<button type="button" class="chip ${t.period === k ? 'on' : ''}" data-period="${k}">${v}</button>`).join('')}</div>
      <div class="chips">
        <label class="chk"><input type="checkbox" id="t-future" ${t.future ? 'checked' : ''}> Projection future</label>
        <label class="chk"><input type="checkbox" id="t-gaps" ${t.gaps ? 'checked' : ''}> Jours sans pesée</label>
      </div>
      <details><summary>Colonnes complémentaires</summary>
        <div class="chips">${Object.entries(OPT_COLS).map(([k, v]) => `<label class="chk"><input type="checkbox" data-col="${k}" ${t.cols.includes(k) ? 'checked' : ''}> ${v}</label>`).join('')}</div>
      </details>
    </div>
    <div class="legend-row">
      <span><i class="dot real"></i>Mesure réelle</span>
      <span><i class="dot gap"></i>Sans pesée (modèle, non mesuré)</span>
      <span><i class="dot proj"></i>Projection</span>
      <span><i class="tagm">m</i>MG modélisée</span>
    </div>
    <div class="table-wrap" id="table-wrap">
      <table class="data">
        <thead><tr><th>Date</th><th>Poids</th><th>MG estimée</th><th>Perte cumulée</th>${cols.map((k) => `<th>${OPT_COLS[k]}</th>`).join('')}</tr></thead>
        <tbody>${rows.map((r) => `
          <tr class="r-${r.type}${r.date === today ? ' today' : ''}${r.date === state.model.ref.date ? ' ref' : ''}" ${r.type === 'real' ? `data-edit="${r.date}"` : ''}>
            <td class="date"><i class="dot ${r.type === 'projection' ? 'proj' : r.type}"></i>${frDate(r.date, { day: '2-digit', month: '2-digit', year: '2-digit', timeZone: 'UTC' })}</td>
            <td class="w">${r.type === 'gap' ? `<span class="muted">${isNum(r.estimate) ? '≈' + fmt(r.estimate) : '—'}</span>` : fmt(r.weight)}</td>
            <td>${isNum(r.bf) ? `${fmt(r.bf)} %${r.bfSource === 'model' ? '<i class="tagm">m</i>' : ''}` : '<span class="muted">—</span>'}</td>
            <td>${isNum(r.loss) ? fmtSigned(r.loss) : '<span class="muted">—</span>'}</td>
            ${cols.map((k) => cell(r, k)).join('')}
          </tr>`).join('')}
        </tbody>
      </table>
    </div>
    <p class="muted small">Perte cumulée calculée par rapport à la référence du ${frDate(state.model.ref.date)} (${fmt(state.model.ref.weight)} kg). Touchez une ligne réelle pour la modifier. « m » : MG calculée par le modèle (${state.settings.projection.bfMode === 'custom' ? `perte de masse maigre ${fmt(state.settings.projection.leanLossPct, 0)} %` : 'masse maigre constante'}), pas une mesure.</p>
    ${estimateNote}`;
  const save = async () => { await db.setMeta('settings', state.settings); render(); };
  $$('[data-period]', body).forEach((b) => b.addEventListener('click', () => { t.period = b.dataset.period; save(); }));
  $('#t-future', body).addEventListener('change', (e) => { t.future = e.target.checked; save(); });
  $('#t-gaps', body).addEventListener('change', (e) => { t.gaps = e.target.checked; save(); });
  $$('[data-col]', body).forEach((c) => c.addEventListener('change', () => {
    t.cols = $$('[data-col]', body).filter((x) => x.checked).map((x) => x.dataset.col); save();
  }));
  $$('[data-edit]', body).forEach((tr) => tr.addEventListener('click', () => { location.hash = '#add/' + tr.dataset.edit; }));
  const todayRow = $('tr.today', body) || $$('tr.r-real', body).pop();
  if (todayRow) {
    const wrap = $('#table-wrap', body);
    wrap.scrollTop = Math.max(0, todayRow.offsetTop - 120);
  }
}

function chartRange() {
  const p = state.settings.chartPeriod;
  const m = state.model;
  if (p === 'all') return { from: null, to: m.endDate };
  const n = Number(p);
  return { from: addDays(m.today, -(n - 1)), to: m.endDate };
}

function weightChart(container, from, to) {
  const m = state.model;
  if (!m.ref) return;
  const real = m.weighIns.map((e) => ({ date: e.date, value: e.weight }));
  const planEnd = to || m.endDate;
  lineChart(container, {
    unit: ' kg', from, to,
    series: [
      { name: 'Poids réel', color: COLORS.real, kind: 'linedots', points: real, shape: 'circle', width: 1.5 },
      { name: 'Tendance', color: COLORS.trend, kind: 'line', points: m.trend.map((t) => ({ date: t.date, value: t.value })) },
      { name: 'Plan théorique', color: COLORS.plan, kind: 'line', dash: '5 4', points: m.plan.filter((p) => p.date <= planEnd).map((p) => ({ date: p.date, value: p.weight })) },
      { name: 'Projection', color: COLORS.proj, kind: 'line', dash: '2 4', points: m.projection.map((p) => ({ date: p.date, value: p.weight })) },
    ],
  });
}

function renderCharts(body) {
  const m = state.model;
  const per = [['30', '30 j'], ['90', '90 j'], ['180', '6 mois'], ['365', '1 an'], ['all', 'Tout']];
  body.innerHTML = `
    <div class="card controls"><div class="chips">${per.map(([k, v]) => `<button type="button" class="chip ${state.settings.chartPeriod === k ? 'on' : ''}" data-cp="${k}">${v}</button>`).join('')}</div>
    <p class="muted small">Période passée affichée ; la projection court jusqu’au ${frDate(m.endDate)}.</p></div>
    <div class="card"><h2>Évolution du poids</h2><div id="c-weight"></div></div>
    <div class="card"><h2>Masse grasse (%)</h2><div id="c-bf"></div></div>
    <div class="card"><h2>Masse grasse et masse maigre (kg)</h2><div id="c-comp"></div></div>
    <div class="card"><h2>TDEE estimé et apport calorique</h2><div id="c-energy"></div></div>
    ${estimateNote}`;
  $$('[data-cp]', body).forEach((b) => b.addEventListener('click', async () => {
    state.settings.chartPeriod = b.dataset.cp; await db.setMeta('settings', state.settings); render();
  }));
  const { from, to } = chartRange();
  weightChart($('#c-weight', body), from, to);

  // MG % : mesures par méthode + modèle projeté
  const bfPts = m.sorted.filter((e) => isNum(e.bodyFat)).map((e) => {
    const st = METHOD_STYLE[e.bfMethod] || METHOD_STYLE.other;
    return { date: e.date, value: e.bodyFat, meta: { ...st, label: BF_METHODS[e.bfMethod] || 'méthode non précisée' } };
  });
  const usedMethods = [...new Set(m.sorted.filter((e) => isNum(e.bodyFat)).map((e) => e.bfMethod || 'other'))];
  const methodSeries = usedMethods.map((k) => ({
    name: BF_METHODS[k], color: METHOD_STYLE[k].color, shape: METHOD_STYLE[k].shape, kind: 'dots',
    points: bfPts.filter((p) => (m.byDate.get(p.date).bfMethod || 'other') === k),
  }));
  const modelLine = (key) => {
    const pts = [];
    for (const e of m.weighIns) { const c = modelBF(m, e.date, e.weight); if (c) pts.push({ date: e.date, value: key === 'bf' ? c.bfPct : c[key] }); }
    return pts;
  };
  const projLine = (key) => m.projection.map((p) => { const c = modelBF(m, p.date, p.weight); return c ? { date: p.date, value: key === 'bf' ? c.bfPct : c[key] } : null; }).filter(Boolean);
  lineChart($('#c-bf', body), {
    unit: ' %', from, to,
    series: [
      ...methodSeries,
      { name: 'Modèle (pesées)', color: '#9c9c9c', kind: 'line', points: modelLine('bf'), width: 1.5 },
      { name: 'Projection', color: COLORS.proj, kind: 'line', dash: '2 4', points: projLine('bf') },
    ],
    note: 'Les mesures issues de méthodes différentes ne sont pas directement comparables. Le modèle part de la référence du ' + frDate(m.ref.date) + '.',
  });

  const measured = m.sorted.filter((e) => isNum(e.bodyFat) && isNum(e.weight));
  lineChart($('#c-comp', body), {
    unit: ' kg', from, to,
    series: [
      { name: 'MG mesurée', color: COLORS.fat, kind: 'dots', shape: 'circle', points: measured.map((e) => ({ date: e.date, value: e.weight * e.bodyFat / 100 })) },
      { name: 'MM mesurée', color: COLORS.lean, kind: 'dots', shape: 'square', points: measured.map((e) => ({ date: e.date, value: e.weight - e.weight * e.bodyFat / 100 })) },
      { name: 'MG modèle', color: COLORS.fat, kind: 'line', dash: '2 4', points: [...modelLine('fat'), ...projLine('fat').slice(1)] },
      { name: 'MM modèle', color: COLORS.lean, kind: 'line', dash: '2 4', points: [...modelLine('lean'), ...projLine('lean').slice(1)] },
    ],
  });

  const kc = m.sorted.filter((e) => isNum(e.calories));
  lineChart($('#c-energy', body), {
    unit: ' kcal', decimals: 0, from, to,
    series: [
      { name: 'TDEE estimé', color: COLORS.tdee, kind: 'line', points: m.weighIns.map((e) => ({ date: e.date, value: deriveEntry(e, state.settings).tdee })) },
      { name: 'TDEE projeté', color: COLORS.proj, kind: 'line', dash: '2 4', points: m.projection.map((p) => ({ date: p.date, value: p.tdee })) },
      { name: 'Apport réel', color: COLORS.kcal, kind: 'dots', shape: 'diamond', points: kc.map((e) => ({ date: e.date, value: e.calories })) },
      { name: 'Apport cible', color: '#9c9c9c', kind: 'line', dash: '5 4', width: 1.5, points: m.projection.length ? [{ date: m.projection[0].date, value: m.pp.kcal }, { date: m.projection[m.projection.length - 1].date, value: m.pp.kcal }] : [] },
    ],
    emptyText: 'Aucune donnée de TDEE ou d’apport sur cette période.',
  });
}

function renderEntries(body) {
  const list = sortEntries(state.entries).reverse();
  const refDate = state.model.ref ? state.model.ref.date : null;
  body.innerHTML = `
    <div class="list">${list.map((e) => {
      const der = deriveEntry(e, state.settings);
      const warns = checkEntry(e, state.entries).filter((w) => !w.includes('futur'));
      return `<a class="card entry" href="#add/${e.date}">
        <div class="entry-head"><b>${frDate(e.date, { weekday: 'short', day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' })}</b>
          ${e.date === refDate ? '<span class="tag tag-ref">Référence</span>' : ''}${warns.length ? `<span class="tag tag-warn" title="${esc(warns.join(' '))}">⚠ à vérifier</span>` : ''}</div>
        <div class="entry-vals">
          <span><b>${fmt(e.weight)}</b> kg</span>
          ${isNum(e.bodyFat) ? `<span><b>${fmt(e.bodyFat)}</b> % ${methodTag(e.bfMethod)}</span>` : ''}
          ${isNum(der.leanKg) ? `<span>MM ${fmt(der.leanKg)} kg</span>` : ''}
          ${isNum(e.calories) ? `<span>${fmt(e.calories, 0)} kcal</span>` : ''}
          ${isNum(e.protein) ? `<span>${fmt(e.protein, 0)} g prot.</span>` : ''}
          ${isNum(e.waist) ? `<span>taille ${fmt(e.waist)} cm</span>` : ''}
          ${isNum(e.steps) ? `<span>${fmt(e.steps, 0)} pas</span>` : ''}
          <span class="muted">TDEE est. ${fmt(der.tdee, 0)}</span>
        </div>
        ${e.activity ? `<div class="entry-txt">🏋 ${esc(e.activity)}</div>` : ''}
        ${e.comment ? `<div class="entry-txt muted">${esc(e.comment)}</div>` : ''}
        ${warns.length ? `<div class="entry-txt warn">${warns.map(esc).join('<br>')}</div>` : ''}
      </a>`;
    }).join('')}</div>`;
}

// ---------------------------------------------------------- Projections --
function renderProjections(root) {
  const m = state.model;
  const s = state.settings;
  const p = s.projection;
  if (!m.ref) { root.innerHTML = '<div class="card empty"><p>Ajoutez une pesée pour activer les projections.</p></div>'; return; }
  const goals = buildGoals(m);
  const end = m.projection.length ? m.projection[m.projection.length - 1] : null;
  const endComp = end ? modelBF(m, end.date, end.weight) : null;
  const refIsEstimate = m.ref.bfMethod === 'self' || !m.ref.bfMethod;
  const eq = equilibriumWeight({ kcal: p.kcal, height: s.height, age: s.age, sex: s.sex, multiplier: p.multiplier });
  const planToday = m.planByDate.get(m.latest.date);
  const validGoals = goals.filter((g) => g.kind === 'bf' && isNum(g.targetWeight));
  const lowest = validGoals.length ? validGoals.reduce((a, b) => (a.targetWeight < b.targetWeight ? a : b)) : null;
  let overshoot = null;
  if (end && m.refLean !== null && !modelBF(m, end.date, end.weight)) overshoot = { label: `le seuil où la MG modélisée tombe sous ${MIN_MODEL_BF} %` };
  else if (end && lowest && end.weight < lowest.targetWeight) overshoot = { label: `le poids théorique de l’objectif le plus bas (${fmt(lowest.bf, 0)} % : ${fmt(lowest.targetWeight)} kg)` };
  const laterOtherMethod = m.sorted.filter((e) => e.date > m.ref.date && isNum(e.bodyFat) && e.bfMethod !== m.ref.bfMethod);

  root.innerHTML = `
    <form class="card form" id="proj-form" novalidate>
      <h2>Paramètres de projection</h2>
      <div class="row2">
        <label class="field"><span>Apport quotidien</span><div class="input-unit"><input type="text" inputmode="numeric" id="p-kcal" value="${inVal(p.kcal)}"><em>kcal</em></div></label>
        <label class="field"><span>Multiplicateur</span><input type="text" inputmode="decimal" id="p-mult" value="${inVal(p.multiplier)}"></label>
      </div>
      <div class="row2">
        <label class="field"><span>Date de fin</span><input type="date" id="p-end" value="${p.endDate || ''}"></label>
        <label class="field"><span>Objectif MG</span><div class="input-unit"><input type="text" inputmode="decimal" id="p-bf" value="${inVal(p.targetBF)}"><em>%</em></div></label>
      </div>
      <label class="field"><span>Objectif de poids (facultatif)</span><div class="input-unit"><input type="text" inputmode="decimal" id="p-tw" value="${inVal(p.targetWeight)}"><em>kg</em></div></label>
      <fieldset class="field"><legend>Évolution de la masse maigre</legend>
        <label class="radio"><input type="radio" name="bfmode" value="constantLean" ${p.bfMode !== 'custom' ? 'checked' : ''}> Masse maigre constante</label>
        <label class="radio"><input type="radio" name="bfmode" value="custom" ${p.bfMode === 'custom' ? 'checked' : ''}> Perte de masse maigre personnalisée</label>
        <div class="input-unit ${p.bfMode === 'custom' ? '' : 'hidden'}" id="lean-wrap"><input type="text" inputmode="decimal" id="p-lean" value="${inVal(p.leanLossPct)}"><em>% de la perte de poids</em></div>
      </fieldset>
      <div id="proj-errors" class="errors" hidden></div>
    </form>

    <div class="card">
      <h2>Mesure de référence</h2>
      <p><b>${frDate(m.ref.date)}</b> · ${fmt(m.ref.weight)} kg${isNum(m.ref.bodyFat) ? ` · ${fmt(m.ref.bodyFat)} % ${methodTag(m.ref.bfMethod)}` : ''}</p>
      ${m.refLean !== null ? `<p>Masse maigre retenue : <b>${fmt(m.refLean)} kg</b> · Masse grasse : <b>${fmt(m.ref.weight - m.refLean)} kg</b></p>` : '<p class="warn">Cette référence n’a pas de mesure de MG : les projections de MG sont indisponibles.</p>'}
      ${refIsEstimate ? '<p class="warn">La référence est une estimation personnelle : les objectifs de MG qui en découlent sont peu fiables.</p>' : ''}
      ${laterOtherMethod.length ? `<p class="warn">${laterOtherMethod.length} mesure(s) de MG postérieure(s) utilisent une autre méthode : elles ne sont pas comparables au modèle et ne le modifient pas.</p>` : ''}
      <p class="muted small">Modifiable dans Réglages → Mesure de référence.</p>
    </div>

    <div class="grid">
      ${kpi('Poids projeté', end ? unit(end.weight, 'kg') : '<span class="muted">—</span>', end ? `au ${frDate(end.date)}` : 'date de fin passée')}
      ${kpi('MG modélisée', endComp ? unit(endComp.bfPct, '%') : '<span class="muted">—</span>', end ? (endComp ? `au ${frDate(end.date)}` : 'hors du domaine du modèle') : '')}
      ${kpi('TDEE en fin de période', end ? unit(end.tdee, 'kcal', 0) : '—', end ? `vs ${fmt(m.projection[0].tdee, 0)} aujourd’hui` : '', 'est')}
      ${kpi('Déficit initial', m.projection.length ? unit(m.projection[0].deficit, 'kcal', 0) : '—', end ? `${fmt(end.deficit, 0)} en fin de période` : '', 'est')}
      ${kpi('Écart réel vs plan', planToday ? `${fmtSigned(m.latest.weight - planToday.weight)}<small> kg</small>` : '—', planToday ? `plan au ${frDate(m.latest.date)} : ${fmt(planToday.weight)} kg` : '')}
      ${kpi('Poids d’équilibre', eq > 30 ? unit(eq, 'kg') : '<span class="muted">—</span>', eq > 30 ? 'TDEE = apport (asymptote)' : 'apport inférieur au TDEE à tout poids réaliste')}
    </div>

    ${overshoot ? `<div class="card"><p class="warn">⚠ Avec ${fmt(p.kcal, 0)} kcal/jour jusqu’au ${frDate(m.endDate)}, le poids projeté (${fmt(end.weight)} kg) passe sous ${overshoot.label}. Au-delà, le modèle n’est plus représentatif : avance la date de fin ou ajuste l’apport.</p></div>` : ''}
    <div class="card"><h2>Projection du poids</h2><div id="proj-chart"></div></div>

    <h2 class="section-title">Objectifs</h2>
    <div class="list">${goals.map(goalCard).join('')}</div>

    <div class="card hypotheses">
      <h2>Hypothèses du modèle</h2>
      <ul>
        <li>Chaque jour : BMR (Mifflin-St Jeor) recalculé sur le poids projeté, TDEE = BMR × ${fmt(p.multiplier, 2)}, déficit = TDEE − ${fmt(p.kcal, 0)} kcal, variation = déficit ÷ ${fmt(s.kcalPerKg, 0)} kcal/kg.</li>
        <li>Le plan théorique part de la référence (${frDate(m.ref.date)}) et n’est jamais ré-ancré ; la projection repart de la dernière pesée réelle (${frDate(m.latest.date)}).</li>
        <li>MG : ${p.bfMode === 'custom' ? `${fmt(p.leanLossPct, 0)} % de la perte de poids est supposée provenir de la masse maigre` : 'masse maigre de la référence supposée constante'}. Poids cible = (MM réf. − f × poids réf.) ÷ (1 − MG cible − f).</li>
        <li>Ces résultats sont des ordres de grandeur, pas des prédictions : l’eau, le glycogène, la masse musculaire, le contenu digestif et l’adaptation métabolique font varier le poids réel.</li>
        <li>Une mesure de MG obtenue par une autre méthode que la référence ne doit pas être comparée directement au modèle.</li>
      </ul>
    </div>`;

  // Graphique
  lineChart($('#proj-chart', root), {
    unit: ' kg',
    series: [
      { name: 'Poids réel', color: COLORS.real, kind: 'linedots', points: m.weighIns.filter((e) => e.date >= m.ref.date).map((e) => ({ date: e.date, value: e.weight })), width: 1.5 },
      { name: 'Plan théorique', color: COLORS.plan, kind: 'line', dash: '5 4', points: m.plan.filter((x) => x.date <= m.endDate).map((x) => ({ date: x.date, value: x.weight })) },
      { name: 'Projection', color: COLORS.proj, kind: 'line', dash: '2 4', points: m.projection.map((x) => ({ date: x.date, value: x.weight })) },
    ],
  });

  // Mise à jour en direct
  const form = $('#proj-form', root);
  let t;
  form.addEventListener('change', () => { clearTimeout(t); t = setTimeout(applyProj, 50); });
  form.addEventListener('input', (e) => { if (e.target.type === 'radio') return; clearTimeout(t); t = setTimeout(applyProj, 700); });
  form.addEventListener('submit', (e) => e.preventDefault());
}

async function applyProj() {
  const p = state.settings.projection;
  const errs = [];
  const kcal = num($('#p-kcal').value);
  const mult = num($('#p-mult').value);
  const end = $('#p-end').value;
  const bf = num($('#p-bf').value);
  const tw = num($('#p-tw').value);
  const mode = ($('input[name="bfmode"]:checked') || {}).value || 'constantLean';
  const lean = num($('#p-lean').value);
  if (!isNum(kcal) || kcal < 0 || kcal > 10000) errs.push('Apport invalide.');
  if (!isNum(mult) || mult < 1 || mult > 2.5) errs.push('Multiplicateur entre 1 et 2,5.');
  if (!isValidISODate(end)) errs.push('Date de fin invalide.');
  if (bf !== null && (!isNum(bf) || bf <= 0 || bf >= 60)) errs.push('Objectif de MG invalide.');
  if (tw !== null && (!isNum(tw) || tw < 30 || tw > 300)) errs.push('Objectif de poids invalide.');
  if (mode === 'custom' && (!isNum(lean) || lean < 0 || lean >= 80)) errs.push('Part de masse maigre entre 0 et 80 %.');
  const box = $('#proj-errors');
  if (errs.length) { box.textContent = errs.join(' '); box.hidden = false; return; }
  const focusId = document.activeElement && document.activeElement.id;
  Object.assign(p, { kcal, multiplier: mult, endDate: end, targetBF: bf, targetWeight: tw, bfMode: mode, leanLossPct: isNum(lean) ? lean : p.leanLossPct });
  // L'objectif MG choisi ici devient un objectif suivi
  if (isNum(bf) && !state.settings.goals.some((g) => g.bf === bf)) {
    state.settings.goals.push({ id: 'bf' + bf, bf, extreme: bf < 8 });
    state.settings.goals.sort((a, b) => b.bf - a.bf);
  }
  if (isNum(bf)) state.settings.selectedGoal = (state.settings.goals.find((g) => g.bf === bf) || {}).id || state.settings.selectedGoal;
  await saveSettings();
  render();
  if (focusId && $('#' + focusId)) $('#' + focusId).focus({ preventScroll: true });
}

function goalCard(g) {
  const title = g.kind === 'weight' ? `Objectif de poids : ${fmt(g.targetWeight)} kg` : `${fmt(g.bf, 0)} % de masse grasse`;
  const sel = state.settings.selectedGoal === g.id;
  const zone = g.kind === 'bf' && g.bf >= 10 && g.bf <= 13 ? '<span class="tag tag-zone">Zone de maintien visée 10–13 %</span>' : '';
  const extreme = g.extreme || (g.kind === 'bf' && g.bf < 8)
    ? '<p class="warn">⚠ Niveau extrêmement bas : ce n’est ni une cible de santé ni un niveau de maintien. À n’envisager que ponctuellement et avec un encadrement médical.</p>' : '';
  if (g.noLean || g.impossible) {
    return `<div class="card goal"><div class="card-head"><h3>${title}</h3></div>${extreme}<p class="muted">${g.noLean ? 'Référence sans MG : non calculable.' : 'Non atteignable avec ces hypothèses de masse maigre.'}</p></div>`;
  }
  const p = isNum(g.progress) ? g.progress : 0;
  return `<div class="card goal ${sel ? 'selected' : ''}">
    <div class="card-head"><h3>${title}</h3>
      <button type="button" class="chip ${sel ? 'on' : ''}" data-goal="${g.id}">${sel ? 'Suivi' : 'Suivre'}</button></div>
    ${zone}${extreme}
    <div class="bar"><span data-w="${p}"></span></div>
    <div class="goal-grid">
      <span>Poids théorique<b>${fmt(g.targetWeight)} kg</b></span>
      <span>Masse grasse<b>${isNum(g.fatKg) ? fmt(g.fatKg) + ' kg' : '—'}${g.kind === 'weight' && isNum(g.bfAtTarget) ? ` (${fmt(g.bfAtTarget)} %)` : ''}</b></span>
      <span>Masse maigre retenue<b>${isNum(g.lean) ? fmt(g.lean) + ' kg' : '—'}</b></span>
      <span>Progression<b>${fmt(Math.max(0, p), 0)} %</b></span>
      <span>Date théorique<b>${g.reach && g.reach.date ? frDate(g.reach.date) : '—'}</b></span>
      <span>Jours restants<b>${isNum(g.daysLeft) ? g.daysLeft : '—'}</b></span>
    </div>
    ${g.reach && !g.reach.date ? `<p class="muted small">${reachText(g)}</p>` : ''}
  </div>`;
}

// --------------------------------------------------------------- Bilans --
function renderReports(root) {
  const m = state.model;
  const periods = listPeriods(m, state.reportKind);
  root.innerHTML = `
    <div class="segmented">
      <button type="button" data-rk="week" class="${state.reportKind === 'week' ? 'on' : ''}">Hebdomadaire</button>
      <button type="button" data-rk="month" class="${state.reportKind === 'month' ? 'on' : ''}">Mensuel</button>
    </div>
    <div class="list">${periods.length ? periods.map((p) => reportCard(buildReport(m, p))).join('') : '<div class="card empty"><p>Aucune donnée.</p></div>'}</div>
    ${estimateNote}`;
  $$('[data-rk]', root).forEach((b) => b.addEventListener('click', () => { state.reportKind = b.dataset.rk; render(); }));
}

function reportCard(r) {
  const title = r.kind === 'week'
    ? `Semaine du ${frDate(r.start, { day: 'numeric', month: 'short', timeZone: 'UTC' })} au ${frDate(r.end, { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })}`
    : frDate(r.start, { month: 'long', year: 'numeric', timeZone: 'UTC' });
  const bfCell = r.bfFirst
    ? (r.bfComparable ? `${fmtSigned(r.bfDelta)} pt` : '<span class="muted">non comparable</span>')
    : r.bfSingle ? `${fmt(r.bfSingle.bodyFat)} % (1 mesure)` : '<span class="muted">—</span>';
  return `<div class="card report">
    <h3>${title}</h3>
    <div class="goal-grid">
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
    <ul class="analysis">${r.text.map((t) => `<li>${esc(t)}</li>`).join('')}</ul>
  </div>`;
}

// ------------------------------------------------------------ Réglages --
function renderSettings(root) {
  const s = state.settings;
  const withWeight = sortEntries(state.entries).filter((e) => isNum(e.weight)).reverse();
  root.innerHTML = `
    <form class="card form" id="profile-form" novalidate>
      <h2>Profil métabolique</h2>
      <div class="row2">
        <label class="field"><span>Sexe (formule)</span><select id="s-sex"><option value="male" ${s.sex === 'male' ? 'selected' : ''}>Masculin</option><option value="female" ${s.sex === 'female' ? 'selected' : ''}>Féminin</option></select></label>
        <label class="field"><span>Âge de référence</span><div class="input-unit"><input type="text" inputmode="numeric" id="s-age" value="${inVal(s.age)}"><em>ans</em></div></label>
      </div>
      <div class="row2">
        <label class="field"><span>Taille</span><div class="input-unit"><input type="text" inputmode="decimal" id="s-height" value="${inVal(s.height)}"><em>cm</em></div></label>
        <label class="field"><span>Multiplicateur d’activité</span><input type="text" inputmode="decimal" id="s-mult" value="${inVal(s.multiplier)}"></label>
      </div>
      <label class="field"><span>Énergie par kg de variation de poids</span><div class="input-unit"><input type="text" inputmode="numeric" id="s-kpk" value="${inVal(s.kcalPerKg)}"><em>kcal/kg</em></div></label>
      <p class="muted small">Les nouvelles saisies utilisent ces paramètres. Les saisies existantes conservent ceux en vigueur lors de leur enregistrement.</p>
      <div id="profile-errors" class="errors" hidden></div>
      <div class="form-actions"><button type="button" class="btn btn-ghost" id="btn-resnap">Recalculer l’historique</button><button type="submit" class="btn btn-primary">Enregistrer</button></div>
    </form>

    <div class="card form">
      <h2>Mesure de référence</h2>
      <p class="muted small">Sert de point de départ aux projections, à la perte cumulée et au calcul de la masse maigre. L’historique n’est pas modifié.</p>
      <select id="s-ref">${withWeight.map((e) => `<option value="${e.date}" ${state.model.ref && state.model.ref.date === e.date ? 'selected' : ''}>${frDate(e.date)} · ${fmt(e.weight)} kg${isNum(e.bodyFat) ? ` · ${fmt(e.bodyFat)} % (${BF_METHODS[e.bfMethod] || 'méthode ?'})` : ' · sans MG'}</option>`).join('')}</select>
    </div>

    <div class="card form">
      <h2>Objectifs de masse grasse</h2>
      <div class="goal-edit">${s.goals.map((g) => `<span class="chip on">${fmt(g.bf, g.bf % 1 ? 1 : 0)} %${g.extreme || g.bf < 8 ? ' ⚠' : ''} <button type="button" class="x" data-rmgoal="${g.id}" aria-label="Retirer">×</button></span>`).join('')}</div>
      <div class="row2"><div class="input-unit"><input type="text" inputmode="decimal" id="s-newgoal" placeholder="ex. 12"><em>%</em></div><button type="button" class="btn btn-ghost" id="btn-addgoal">Ajouter</button></div>
    </div>

    <div class="card form">
      <h2>Données</h2>
      <p class="muted small">${state.entries.length} journée(s) enregistrée(s) dans ce navigateur (IndexedDB). Rien n’est envoyé sur Internet.</p>
      <button type="button" class="btn btn-primary btn-block" id="btn-backup">Sauvegarde complète (JSON)</button>
      <button type="button" class="btn btn-ghost btn-block" id="btn-restore">Restaurer depuis un fichier JSON</button>
      <button type="button" class="btn btn-ghost btn-block" id="btn-csv">Exporter l’historique (CSV)</button>
      <button type="button" class="btn btn-danger-ghost btn-block" id="btn-wipe">Supprimer toutes les données</button>
      <p class="muted small" id="persist-status"></p>
    </div>

    <div class="card">
      <h2>Confidentialité</h2>
      <ul class="small">
        <li>Aucun serveur, aucun compte, aucune statistique d’usage, aucune publicité.</li>
        <li>L’application ne fait aucune requête réseau : la politique de sécurité de la page (CSP <code>connect-src 'none'</code>) l’interdit techniquement.</li>
        <li>Toutes les ressources (code, styles, icônes) sont locales et mises en cache pour un usage hors ligne.</li>
        <li>Les fichiers de sauvegarde ne quittent l’appareil que si tu choisis toi-même de les partager.</li>
      </ul>
      <p class="muted small">Version 1.0.0</p>
    </div>`;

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
    await saveSettings(); render(); toast('Paramètres enregistrés');
  });
  $('#btn-resnap', root).addEventListener('click', async () => {
    const ok = await confirmDialog('Recalculer l’historique ?', '<p>Les BMR/TDEE de <b>toutes</b> les saisies existantes seront recalculés avec les paramètres actuels (âge, taille, multiplicateur). Les mesures (poids, MG, apports) ne sont pas modifiées.</p>', 'Recalculer');
    if (!ok) return;
    const snap = { sex: s.sex, age: s.age, height: s.height, multiplier: s.multiplier };
    await db.mergeEntries(state.entries.map((e) => ({ ...e, snapshot: { ...snap } })));
    await reload(); toast('Historique recalculé');
  });
  $('#s-ref', root).addEventListener('change', async (e) => { s.referenceDate = e.target.value; await saveSettings(); render(); toast('Référence mise à jour'); });
  $$('[data-rmgoal]', root).forEach((b) => b.addEventListener('click', async () => {
    s.goals = s.goals.filter((g) => g.id !== b.dataset.rmgoal); await saveSettings(); render();
  }));
  $('#btn-addgoal', root).addEventListener('click', async () => {
    const v = num($('#s-newgoal').value);
    if (!isNum(v) || v <= 2 || v >= 50) { toast('Objectif invalide'); return; }
    if (!s.goals.some((g) => g.bf === v)) s.goals.push({ id: 'bf' + v, bf: v, extreme: v < 8 });
    s.goals.sort((a, b) => b.bf - a.bf);
    await saveSettings(); render();
  });
  $('#btn-backup', root).addEventListener('click', exportJSON);
  $('#btn-restore', root).addEventListener('click', () => { const fi = $('#file-input'); fi.value = ''; fi.click(); });
  $('#btn-csv', root).addEventListener('click', exportCSV);
  $('#btn-wipe', root).addEventListener('click', wipeAll);
  if (navigator.storage && navigator.storage.persisted) {
    navigator.storage.persisted().then((p) => { const el = $('#persist-status'); if (el) el.textContent = p ? 'Stockage persistant accordé par le navigateur.' : 'Stockage non garanti persistant par le navigateur : fais des sauvegardes régulières.'; }).catch(() => {});
  }
}

// ---------------------------------------------------- Sauvegarde ---------
function stamp() { return todayISO(); }

async function deliver(blob, filename) {
  const file = new File([blob], filename, { type: blob.type });
  const standalone = window.matchMedia('(display-mode: standalone)').matches || navigator.standalone;
  // En mode application installée sur iOS, le partage natif (« Enregistrer dans
  // Fichiers ») est plus fiable que le téléchargement. Le fichier reste local
  // tant que tu ne choisis pas une destination.
  if (standalone && navigator.canShare && navigator.canShare({ files: [file] })) {
    try { await navigator.share({ files: [file], title: filename }); return; } catch (e) { if (e.name === 'AbortError') return; }
  }
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = filename; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

export function backupPayload(entries, settings) {
  return { app: 'compo-tracker', format: 1, exportedAt: new Date().toISOString(), settings, entries: sortEntries(entries) };
}

async function exportJSON() {
  const data = backupPayload(state.entries, state.settings);
  await deliver(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }), `compo-sauvegarde-${stamp()}.json`);
  await db.setMeta('lastBackup', new Date().toISOString());
  toast('Sauvegarde générée');
}

async function exportCSV() {
  const cols = ['date', 'poids_kg', 'mg_pct', 'methode_mg', 'mg_kg', 'masse_maigre_kg', 'bmr_kcal', 'tdee_kcal', 'calories_kcal', 'deficit_kcal', 'proteines_g', 'tour_taille_cm', 'pas', 'activite', 'commentaire'];
  const n = (v, d = 2) => (isNum(v) ? v.toFixed(d).replace('.', ',') : '');
  const q = (s) => (s ? `"${String(s).replace(/"/g, '""')}"` : '');
  const lines = [cols.join(';')];
  for (const e of sortEntries(state.entries)) {
    const d = deriveEntry(e, state.settings);
    lines.push([e.date, n(e.weight), n(e.bodyFat), q(BF_METHODS[e.bfMethod] || ''), n(d.fatKg), n(d.leanKg), n(d.bmr, 0), n(d.tdee, 0), n(e.calories, 0), n(d.deficit, 0), n(e.protein, 0), n(e.waist, 1), isNum(e.steps) ? e.steps : '', q(e.activity), q(e.comment)].join(';'));
  }
  await deliver(new Blob(['﻿' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' }), `compo-historique-${stamp()}.csv`);
  toast('Export CSV généré');
}

export function validateBackup(data) {
  if (!data || typeof data !== 'object' || data.app !== 'compo-tracker' || !Array.isArray(data.entries)) throw new Error('Ce fichier n’est pas une sauvegarde de cette application.');
  const seen = new Set();
  const entries = [];
  for (const e of data.entries) {
    if (!e || !isValidISODate(e.date)) throw new Error('Entrée avec une date invalide.');
    if (!isNum(e.weight)) throw new Error(`Poids manquant le ${e.date}.`);
    if (seen.has(e.date)) throw new Error(`Date en double : ${e.date}.`);
    seen.add(e.date);
    const clean = {};
    for (const k of ['date', 'weight', 'bodyFat', 'bfMethod', 'calories', 'protein', 'waist', 'steps', 'activity', 'comment', 'snapshot', 'createdAt', 'updatedAt']) {
      if (e[k] !== undefined && e[k] !== null) clean[k] = e[k];
    }
    for (const k of ['bodyFat', 'calories', 'protein', 'waist', 'steps']) if (k in clean && !isNum(clean[k])) delete clean[k];
    if (clean.bfMethod && !BF_METHODS[clean.bfMethod]) clean.bfMethod = 'other';
    entries.push(clean);
  }
  return { entries, settings: normalizeSettings(data.settings) };
}

async function restoreFromFile(file) {
  let parsed;
  try { parsed = validateBackup(JSON.parse(await file.text())); } catch (err) { toast('Restauration impossible : ' + err.message); return; }
  const choice = await dialog({
    title: 'Restaurer la sauvegarde',
    html: `<p>Le fichier contient <b>${parsed.entries.length}</b> journée(s)${parsed.entries.length ? ` du ${frDate(parsed.entries[0].date)} au ${frDate(parsed.entries[parsed.entries.length - 1].date)}` : ''}.</p>
      <p><b>Remplacer</b> : efface les données actuelles (${state.entries.length} journée(s)) et les paramètres.<br><b>Fusionner</b> : ajoute les journées du fichier ; en cas de même date, celle du fichier est conservée.</p>`,
    buttons: [
      { label: 'Annuler', value: null, cls: 'btn-ghost' },
      { label: 'Fusionner', value: 'merge', cls: 'btn-ghost' },
      { label: 'Remplacer', value: 'replace', cls: 'btn-danger' },
    ],
  });
  if (choice === 'replace') { await db.replaceAll(parsed.entries, parsed.settings); state.settings = parsed.settings; }
  else if (choice === 'merge') await db.mergeEntries(parsed.entries);
  else return;
  await reload();
  toast('Restauration terminée');
}

async function wipeAll() {
  const ok = await dialog({
    title: 'Supprimer toutes les données ?',
    html: `<p>Toutes les journées (${state.entries.length}) et les paramètres seront effacés de cet appareil. Cette action est irréversible.</p><p>Pense à faire une sauvegarde JSON avant.</p><label class="field"><span>Tape <b>SUPPRIMER</b> pour confirmer</span><input type="text" id="wipe-confirm" autocomplete="off"></label>`,
    buttons: [
      { label: 'Annuler', value: false, cls: 'btn-ghost' },
      { label: 'Tout supprimer', value: true, cls: 'btn-danger', validate: () => $('#wipe-confirm').value.trim().toUpperCase() === 'SUPPRIMER' },
    ],
  });
  if (!ok) return;
  await db.clearAll();
  state.settings = defaultSettings();
  await db.setMeta('settings', state.settings);
  await reload();
  toast('Toutes les données ont été supprimées');
}

document.addEventListener('DOMContentLoaded', () => {
  $('#file-input').addEventListener('change', (e) => { const f = e.target.files[0]; if (f) restoreFromFile(f); });
  init();
});
