const $ = (s) => document.querySelector(s);
const eur0 = new Intl.NumberFormat('fr-FR', { style: 'currency', currency: 'EUR', maximumFractionDigits: 0 });
const eur2 = new Intl.NumberFormat('fr-FR', { style: 'currency', currency: 'EUR' });
const dShort = new Intl.DateTimeFormat('fr-FR', { day: 'numeric', month: 'short', timeZone: 'UTC' });
const dLong = new Intl.DateTimeFormat('fr-FR', { weekday: 'short', day: 'numeric', month: 'long', timeZone: 'UTC' });
const date = (iso) => new Date(`${iso}T00:00:00Z`);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const signed = (n) => (n > 0 ? '+' : '') + eur2.format(n);

let state = null;
let filter = 'all';

async function api(method, url, body) {
  const res = await fetch(url, {
    method,
    headers: body ? { 'content-type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Erreur ${res.status}`);
  return data;
}

function banner(html, error = false) {
  const el = $('#banner');
  el.hidden = !html;
  el.className = 'banner' + (error ? ' error' : '');
  el.innerHTML = html ? `<div>${html}</div>` : '';
}

async function run(fn) {
  try {
    state = await fn();
    render();
  } catch (err) {
    banner(esc(err.message), true);
  }
}

// ---------- Rendu ----------

function render() {
  const { forecast: f, sync, settings } = state;
  const when = sync.syncedAt ? new Date(sync.syncedAt).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' }) : '—';
  $('#sync-info').textContent =
    sync.source === 'pennylane' ? `Données Pennylane · synchronisées le ${when}` : `Données de démonstration · ${when}`;
  $('#sync-btn').hidden = !sync.tokenConfigured;
  $('#data-card').hidden = sync.source === 'pennylane';
  if (sync.source === 'import') $('#sync-info').textContent = 'Données importées depuis vos fichiers';
  banner(
    sync.source === 'demo'
      ? 'Mode démonstration : les chiffres ci-dessous sont fictifs. Saisissez votre solde bancaire ou importez un export Pennylane pour passer à vos vraies données.'
      : '',
  );
  renderSources(sync);
  renderTiles(f, settings);
  renderChart(f, settings);
  renderWindows(f);
  renderSchedule(f);
  renderPlanned();
  renderSuggestions();
  const form = $('#settings-form');
  if (!form.contains(document.activeElement)) for (const [k, v] of Object.entries(settings)) if (form[k]) form[k].value = v;
}

function renderTiles(f, settings) {
  const w30 = f.windows.find((w) => w.days === 30) || f.horizon;
  const h = f.horizon;
  const availStatus =
    h.available < 0
      ? `<span class="status critical">▼ Réserve entamée le ${dShort.format(date(f.firstBreach.date))}</span>`
      : `<span class="status good">✓ Réserve de ${eur0.format(settings.safetyReserve)} préservée</span>`;
  const tiles = [
    ['hero', `Disponible à engager (${h.days} j)`, eur0.format(Math.max(0, h.available)),
      h.available < 0 ? `Manque ${eur0.format(-h.available)} · ${availStatus}` : availStatus],
    ['', 'Solde bancaire actuel', eur0.format(f.startBalance), `${f.bankAccounts.length} compte${f.bankAccounts.length > 1 ? 's' : ''}`],
    ['', 'À payer sous 30 jours', eur0.format(w30.toPay),
      f.overduePayables.count
        ? `<span class="status critical">⚠ dont ${eur0.format(f.overduePayables.total)} en retard (${f.overduePayables.count})</span>`
        : 'Aucun retard fournisseur'],
    ['', 'À encaisser sous 30 jours', eur0.format(w30.toReceive),
      f.overdueReceivables.count
        ? `<span class="status warning">⚠ ${eur0.format(f.overdueReceivables.total)} en retard client (${f.overdueReceivables.count})</span>`
        : 'Aucun retard client'],
    ['', 'Point bas de trésorerie', eur0.format(h.lowBalance), `le ${dLong.format(date(h.lowDate))}`],
  ];
  $('#tiles').innerHTML = tiles
    .map(([cls, k, v, s]) => `<div class="tile ${cls}"><div class="k">${k}</div><div class="v">${v}</div><div class="s">${s}</div></div>`)
    .join('');
}

function niceStep(range, target = 5) {
  const raw = range / target;
  const pow = 10 ** Math.floor(Math.log10(raw));
  return [1, 2, 2.5, 5, 10].map((m) => m * pow).find((s) => s >= raw);
}

function renderChart(f, settings) {
  const el = $('#chart');
  const W = Math.max(320, el.clientWidth || 900);
  const H = W < 560 ? 240 : 300;
  const m = { t: 22, r: 16, b: 26, l: 58 };
  const pts = f.daily;
  const reserve = settings.safetyReserve;
  const vals = pts.map((p) => p.balance);
  let lo = Math.min(...vals, reserve, 0);
  let hi = Math.max(...vals, reserve);
  const step = niceStep(hi - lo || 1);
  lo = Math.floor(lo / step) * step;
  hi = Math.ceil(hi / step) * step;
  const x = (i) => m.l + (i / (pts.length - 1)) * (W - m.l - m.r);
  const y = (v) => m.t + (1 - (v - lo) / (hi - lo)) * (H - m.t - m.b);

  // Courbe en escalier : le solde ne change qu'aux dates de mouvement.
  let path = `M${x(0)},${y(pts[0].balance)}`;
  for (let i = 1; i < pts.length; i++) path += `H${x(i)}V${y(pts[i].balance)}`;
  const area = `${path}V${y(lo)}H${x(0)}Z`;

  const compact = (v) => (Math.abs(v) >= 1000 ? `${(v / 1000).toLocaleString('fr-FR')} k€` : `${v} €`);
  let grid = '';
  for (let v = lo; v <= hi + 1e-6; v += step) {
    grid += `<line x1="${m.l}" x2="${W - m.r}" y1="${y(v)}" y2="${y(v)}" stroke="var(--grid)" stroke-width="1"/>
      <text x="${m.l - 8}" y="${y(v) + 4}" text-anchor="end">${compact(v)}</text>`;
  }
  let ticks = '';
  const every = Math.max(1, Math.round(pts.length / (W < 560 ? 3 : 7)));
  for (let i = 0; i < pts.length; i += every) {
    const anchor = i === 0 ? 'start' : 'middle';
    ticks += `<text x="${x(i)}" y="${H - 6}" text-anchor="${anchor}">${i === 0 ? (W < 560 ? 'Auj.' : "Aujourd'hui") : dShort.format(date(pts[i].date))}</text>`;
  }
  const lowI = pts.findIndex((p) => p.date === f.horizon.lowDate);
  const lowX = x(lowI);
  const lowAnchor = lowX > W - 150 ? 'end' : lowX < m.l + 60 ? 'start' : 'middle';
  const lowBelow = y(pts[lowI].balance) + 18 < H - m.b;

  el.innerHTML = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Solde bancaire projeté sur ${pts.length - 1} jours. Point bas ${eur0.format(f.horizon.lowBalance)} le ${dLong.format(date(f.horizon.lowDate))}.">
    ${grid}${ticks}
    ${lo < 0 ? `<line x1="${m.l}" x2="${W - m.r}" y1="${y(0)}" y2="${y(0)}" stroke="var(--text-3)" stroke-width="1"/>` : ''}
    <path d="${area}" fill="var(--series-fill)"/>
    <line x1="${m.l}" x2="${W - m.r}" y1="${y(reserve)}" y2="${y(reserve)}" stroke="var(--text-2)" stroke-width="1" stroke-dasharray="5 4"/>
    <text class="lbl" x="${W - m.r}" y="${y(reserve) + 15}" text-anchor="end">Réserve de sécurité ${eur0.format(reserve)}</text>
    <path d="${path}" fill="none" stroke="var(--series)" stroke-width="2" stroke-linejoin="round"/>
    <circle cx="${lowX}" cy="${y(pts[lowI].balance)}" r="5" fill="var(--series)" stroke="var(--surface)" stroke-width="2"/>
    <text class="lbl strong" x="${lowX}" y="${y(pts[lowI].balance) + (lowBelow ? 18 : -10)}" text-anchor="${lowAnchor}">Point bas ${eur0.format(pts[lowI].balance)}</text>
    <g id="cross" visibility="hidden">
      <line id="cross-line" y1="${m.t}" y2="${H - m.b}" stroke="var(--text-3)" stroke-width="1"/>
      <circle id="cross-dot" r="5" fill="var(--series)" stroke="var(--surface)" stroke-width="2"/>
    </g>
    <rect id="hit" x="${m.l}" y="${m.t}" width="${W - m.l - m.r}" height="${H - m.t - m.b}" fill="transparent"/>
  </svg>`;
  $('#chart-sub').textContent = `Du ${dShort.format(date(f.today))} au ${dShort.format(date(f.end))} · factures Pennylane, charges récurrentes et engagements inclus`;

  const tip = $('#tooltip');
  const svg = el.querySelector('svg');
  const hit = el.querySelector('#hit');
  const move = (ev) => {
    const r = svg.getBoundingClientRect();
    const px = ((ev.clientX - r.left) / r.width) * W;
    const i = Math.max(0, Math.min(pts.length - 1, Math.round(((px - m.l) / (W - m.l - m.r)) * (pts.length - 1))));
    const p = pts[i];
    el.querySelector('#cross').setAttribute('visibility', 'visible');
    el.querySelector('#cross-line').setAttribute('x1', x(i));
    el.querySelector('#cross-line').setAttribute('x2', x(i));
    el.querySelector('#cross-dot').setAttribute('cx', x(i));
    el.querySelector('#cross-dot').setAttribute('cy', y(p.balance));
    const moves = f.events.filter((e) => e.date === p.date);
    tip.innerHTML = `<div class="sub">${dLong.format(date(p.date))}</div><div>Solde projeté <b>${eur0.format(p.balance)}</b></div>
      ${moves.slice(0, 6).map((e) => `<div class="line"><span>${esc(e.counterparty || e.label)}</span><b>${signed(e.amount)}</b></div>`).join('')}
      ${moves.length > 6 ? `<div class="sub">+ ${moves.length - 6} autre(s)</div>` : ''}`;
    tip.hidden = false;
    const tw = tip.offsetWidth;
    tip.style.left = `${Math.min(window.innerWidth - tw - 8, Math.max(8, ev.clientX + 14))}px`;
    tip.style.top = `${Math.max(8, ev.clientY - tip.offsetHeight - 12)}px`;
  };
  const leave = () => {
    tip.hidden = true;
    el.querySelector('#cross').setAttribute('visibility', 'hidden');
  };
  hit.addEventListener('pointermove', move);
  hit.addEventListener('pointerdown', move);
  hit.addEventListener('pointerleave', leave);
}

function renderWindows(f) {
  $('#windows').innerHTML = `<thead><tr><th>Période</th><th class="num">À payer</th><th class="num">À encaisser</th><th class="num">Solde en fin de période</th><th class="num">Point bas</th><th class="num">Disponible à engager</th></tr></thead><tbody>${f.windows
    .map(
      (w) => `<tr><td class="nowrap">${w.days} jours</td>
      <td class="num">${eur0.format(w.toPay)}</td><td class="num">${eur0.format(w.toReceive)}</td>
      <td class="num">${eur0.format(w.endBalance)}</td>
      <td class="num">${eur0.format(w.lowBalance)}<div class="sub">${dShort.format(date(w.lowDate))}</div></td>
      <td class="num"><b>${eur0.format(Math.max(0, w.available))}</b>${w.available < 0 ? `<div class="status critical">▼ manque ${eur0.format(-w.available)}</div>` : ''}</td></tr>`,
    )
    .join('')}</tbody>`;
}

const KIND = { fournisseur: 'Fournisseur', client: 'Client', recurrent: 'Récurrent', engagement: 'Engagement', ponctuel: 'Prévu' };

function weekStart(iso) {
  const d = date(iso);
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return d.toISOString().slice(0, 10);
}

function renderSchedule(f) {
  const rows = f.events.filter(
    (e) => filter === 'all' || (filter === 'out' && e.amount < 0) || (filter === 'in' && e.amount > 0) || (filter === 'late' && e.overdue),
  );
  if (!rows.length) {
    $('#schedule').innerHTML = '<tbody><tr><td class="empty">Aucune échéance pour ce filtre.</td></tr></tbody>';
    return;
  }
  const balanceAt = new Map(f.daily.map((p) => [p.date, p.balance]));
  let html = '<thead><tr><th>Date prévue</th><th>Tiers / libellé</th><th>Type</th><th class="num">Montant</th><th class="num">Solde après</th></tr></thead><tbody>';
  let week = null;
  for (const e of rows) {
    const ws = weekStart(e.date);
    if (ws !== week) {
      week = ws;
      const total = rows.filter((r) => weekStart(r.date) === ws).reduce((t, r) => t + r.amount, 0);
      html += `<tr class="week"><td colspan="3">Semaine du ${dShort.format(date(ws))}</td><td class="num">${signed(total)}</td><td></td></tr>`;
    }
    const late = e.overdue
      ? `<div class="status ${e.kind === 'client' ? 'warning' : 'critical'}">⚠ En retard de ${e.daysLate} j (échue le ${dShort.format(date(e.dueDate))})</div>`
      : '';
    const weighted = e.nominal != null && e.nominal !== e.amount ? `<div class="sub">facturé ${eur2.format(e.nominal)}</div>` : '';
    html += `<tr><td class="nowrap">${dShort.format(date(e.date))}</td>
      <td><div>${esc(e.counterparty || e.label)}</div>${e.counterparty && e.label ? `<div class="sub">${esc(e.label)}</div>` : ''}${late}</td>
      <td><span class="tag">${KIND[e.kind]}</span></td>
      <td class="num">${signed(e.amount)}${weighted}</td>
      <td class="num">${eur0.format(balanceAt.get(e.date))}</td></tr>`;
  }
  $('#schedule').innerHTML = html + '</tbody>';
}

const FREQ = { once: 'Ponctuel', weekly: 'Hebdomadaire', monthly: 'Mensuel', quarterly: 'Trimestriel', yearly: 'Annuel' };

function renderPlanned() {
  const items = state.planned;
  if (!items.length) {
    $('#planned').innerHTML = '<tbody><tr><td class="empty">Aucune charge récurrente ni engagement saisi.</td></tr></tbody>';
    return;
  }
  $('#planned').innerHTML = `<thead><tr><th>Libellé</th><th>Fréquence</th><th>À partir du</th><th class="num">Montant</th><th></th></tr></thead><tbody>${items
    .map(
      (p) => `<tr><td>${esc(p.label)}${p.category ? `<div class="sub">${esc(p.category)}</div>` : ''}</td>
      <td>${FREQ[p.frequency]}${p.committed ? ' <span class="tag">Engagement ferme</span>' : ''}${p.estimated ? ' <span class="tag">Estimation</span>' : ''}</td>
      <td class="nowrap">${dShort.format(date(p.startDate))}${p.endDate ? `<div class="sub">jusqu'au ${dShort.format(date(p.endDate))}</div>` : ''}</td>
      <td class="num">${signed(p.type === 'recette' ? p.amount : -p.amount)}</td>
      <td class="num"><button class="btn link" data-del="${esc(p.id)}" aria-label="Supprimer ${esc(p.label)}">Supprimer</button></td></tr>`,
    )
    .join('')}</tbody>`;
}

function renderSources(sync) {
  const stamp = (iso) => new Date(iso).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' });
  $('#src-balance').textContent = sync.balance ? `${eur2.format(sync.balance.amount)} · saisi le ${stamp(sync.balance.at)}` : 'Non renseigné';
  if (sync.balance?.asOf) $('#src-balance').textContent = `${eur2.format(sync.balance.amount)} · d'après le relevé au ${dShort.format(date(sync.balance.asOf))}`;
  for (const kind of ['payables', 'receivables']) {
    const imp = sync.imports[kind];
    $(`#src-${kind}`).textContent = imp
      ? `${imp.count} facture(s) non soldée(s), ${eur2.format(imp.total)} · ${imp.filename} · importé le ${stamp(imp.at)}`
      : `Aucun fichier importé. Attendu : l'export de la liste des factures ${kind === 'payables' ? 'fournisseurs' : 'clients'}.`;
  }
  for (const kind of ['payables', 'receivables', 'transactions']) {
    document.querySelector(`[data-drop="${kind}"]`).hidden = !sync.imports[kind];
  }
  if (!sync.imports.transactions) $('#src-transactions').textContent = 'Aucun fichier importé. Sert à repérer URSSAF, TVA, impôts, salaires, loyers et emprunts.';
  const tx = sync.imports.transactions;
  if (tx) $('#src-transactions').textContent = `${tx.count} opération(s) du ${dShort.format(date(tx.from))} au ${dShort.format(date(tx.to))} · ${tx.found} charge(s) régulière(s) repérée(s) · ${tx.filename}`;
}

// ---------- Import de fichiers ----------

let pending = null; // { kind, filename, data }

async function toBase64(file) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

function currentMapping() {
  const mapping = {};
  for (const sel of $('#import-mapping').querySelectorAll('select')) mapping[sel.name] = sel.value;
  return mapping;
}

const CADENCE = { weekly: 'Chaque semaine', monthly: 'Chaque mois', quarterly: 'Chaque trimestre', yearly: 'Chaque année' };
const estimate = (g) =>
  `${eur2.format(g.amount)}<div class="sub">${g.variable ? `variable, de ${eur0.format(g.min)} à ${eur0.format(g.max)}` : 'montant stable'}</div>`;

function suggestionRows(list, withCheck) {
  return list
    .map(
      (g) => `<tr>${withCheck ? `<td class="check"><input type="checkbox" value="${esc(g.key)}"${g.recommended ? ' checked' : ''} aria-label="Ajouter ${esc(g.label)}"></td>` : ''}
        <td>${esc(g.label)}<div class="sub">${esc(g.category)}</div></td>
        <td>${CADENCE[g.frequency]}<div class="sub">${g.frequency === 'weekly' ? '' : `vers le ${g.day} · `}vu ${g.count} fois</div></td>
        ${withCheck ? `<td class="nowrap">${dShort.format(date(g.nextDate))}</td>` : ''}
        <td class="num">${estimate(g)}</td></tr>`,
    )
    .join('');
}

function renderSuggestions() {
  const list = state.suggestions || [];
  $('#suggestions').innerHTML = list.length
    ? `<div class="suggest"><h3>Charges régulières repérées dans votre relevé bancaire</h3>
      <p class="muted">Date et montant estimés d'après les prélèvements passés. Les charges sans facture (sociales, fiscales, salaires, loyers, emprunts) sont cochées ; les autres sont souvent déjà comptées via une facture fournisseur.</p>
      <div class="table-wrap"><table><thead><tr><th></th><th>Bénéficiaire</th><th>Cadence</th><th>Prochain prélèvement</th><th class="num">Montant estimé</th></tr></thead>
      <tbody>${suggestionRows(list, true)}</tbody></table></div>
      <div class="actions"><span class="muted">Une fois ajoutées, elles entrent dans l'échéancier et le solde projeté.</span><button class="btn primary" id="accept-suggestions">Ajouter la sélection</button></div></div>`
    : '';
}

function renderTxPreview(p) {
  $('#import-title').textContent = 'Import du relevé bancaire';
  const s = p.stats;
  $('#import-summary').innerHTML = `<p class="recap"><b>${s.rows}</b> opération(s) lue(s)${s.from ? ` du ${dShort.format(date(s.from))} au ${dShort.format(date(s.to))}` : ''}
      · <b>${p.found}</b> charge(s) régulière(s) repérée(s)${p.balance ? ` · solde au ${dShort.format(date(p.balance.date))} : <b>${eur2.format(p.balance.amount)}</b>` : ''}</p>
    ${p.warnings.map((w) => `<p class="notice">${esc(w)}</p>`).join('')}
    ${p.sample.length ? `<div class="table-wrap"><table><thead><tr><th>Bénéficiaire</th><th>Cadence</th><th class="num">Montant estimé</th></tr></thead><tbody>${suggestionRows(p.sample, false)}</tbody></table></div>
      <p class="sub">${p.found > p.sample.length ? `Les ${p.sample.length} premières sur ${p.found}. ` : ''}Vous choisirez ensuite lesquelles ajouter.</p>` : ''}`;
  $('#import-confirm').disabled = !s.rows;
}

function renderPreview(p) {
  const isPay = pending.kind === 'payables';
  $('#import-title').textContent = isPay ? 'Import des factures fournisseurs' : 'Import des factures clients';
  $('#import-file').textContent = pending.filename;
  $('#import-mapping').innerHTML = p.fields
    .map(
      (f) => `<label>${esc(f.label)}${f.required ? ' *' : ''}<select name="${f.key}">
        <option value="">— aucune —</option>
        ${p.headers.map((h, i) => `<option value="${i}"${p.mapping[f.key] === i ? ' selected' : ''}>${esc(h)}</option>`).join('')}
      </select></label>`,
    )
    .join('');
  if (pending.kind === 'transactions') return renderTxPreview(p);
  const s = p.stats;
  $('#import-summary').innerHTML = `<p class="recap"><b>${s.open}</b> facture(s) non soldée(s) pour <b>${eur2.format(s.total)}</b>
      · ${s.settled} déjà soldée(s) ignorée(s) · ${s.rows} ligne(s) de facture lue(s)</p>
    ${p.warnings.map((w) => `<p class="notice">${esc(w)}</p>`).join('')}
    ${p.sample.length ? `<div class="table-wrap"><table><thead><tr><th>Tiers</th><th>Libellé</th><th>Date</th><th>Échéance</th><th class="num">${isPay ? 'Reste à payer' : 'Reste à encaisser'}</th></tr></thead><tbody>${p.sample
      .map(
        (it) => `<tr><td>${esc(it.counterparty) || '—'}</td><td>${esc(it.label)}</td>
          <td class="nowrap">${it.date ? dShort.format(date(it.date)) : '—'}</td><td class="nowrap">${it.deadline ? dShort.format(date(it.deadline)) : '—'}</td>
          <td class="num">${eur2.format(it.remaining)}</td></tr>`,
      )
      .join('')}</tbody></table></div><p class="sub">Aperçu des ${p.sample.length} premières factures retenues.</p>` : ''}`;
  $('#import-confirm').disabled = !s.rows || Boolean(p.blocked);
}

async function preview(mapping) {
  try {
    renderPreview(await api('POST', '/api/import/preview', { ...pending, mapping }));
    if (!$('#import-dialog').open) $('#import-dialog').showModal();
  } catch (err) {
    $('#import-dialog').close();
    banner(esc(err.message), true);
  }
}

document.addEventListener('change', async (ev) => {
  const input = ev.target;
  if (input.type === 'file' && input.dataset.kind && input.files[0]) {
    const file = input.files[0];
    pending = { kind: input.dataset.kind, filename: file.name, data: await toBase64(file) };
    input.value = '';
    await preview();
  } else if (input.closest?.('#import-mapping')) {
    await preview(currentMapping());
  }
});

document.addEventListener('click', (ev) => {
  const kind = ev.target.dataset?.drop;
  if (kind) run(() => api('DELETE', `/api/import/${kind}`));
});

$('#import-cancel').addEventListener('click', () => $('#import-dialog').close());

$('#import-form').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const body = { ...pending, mapping: currentMapping() };
  $('#import-dialog').close();
  await run(() => api('POST', '/api/import', body));
});

$('#balance-form').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  await run(() => api('PUT', '/api/balance', { amount: ev.target.amount.value }));
  ev.target.reset();
});

$('#suggestions').addEventListener('click', (ev) => {
  if (ev.target.id !== 'accept-suggestions') return;
  const keys = [...$('#suggestions').querySelectorAll('input:checked')].map((i) => i.value);
  if (keys.length) run(() => api('POST', '/api/suggestions/accept', { keys }));
});

$('#is-form').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const total = Number(ev.target.amount.value);
  if (total < 3000) {
    $('#is-msg').textContent = "IS inférieur à 3 000 € : pas d'acompte, le solde est payé en une fois après la clôture.";
    return;
  }
  // Prochaine échéance parmi les 15 mars / juin / septembre / décembre
  const now = new Date();
  let y = now.getUTCFullYear();
  let m = [3, 6, 9, 12].find((q) => Date.UTC(y, q - 1, 15) >= Date.UTC(y, now.getUTCMonth(), now.getUTCDate()));
  if (!m) { m = 3; y++; }
  const startDate = `${y}-${String(m).padStart(2, '0')}-15`;
  const amount = Math.round(total / 4);
  await run(() => api('POST', '/api/planned', { label: "Acompte d'IS (estimation)", category: 'Impôts et taxes', type: 'depense', amount, frequency: 'quarterly', startDate }));
  $('#is-msg').textContent = `Acomptes de ${eur0.format(amount)} ajoutés, le prochain le ${dShort.format(date(startDate))}.`;
  ev.target.reset();
});

// ---------- Événements ----------

$('#sync-btn').addEventListener('click', async (ev) => {
  ev.target.disabled = true;
  await run(() => api('POST', '/api/sync'));
  ev.target.disabled = false;
});

$('#filters').addEventListener('click', (ev) => {
  const f = ev.target.dataset.f;
  if (!f) return;
  filter = f;
  for (const b of $('#filters').children) b.classList.toggle('on', b.dataset.f === f);
  renderSchedule(state.forecast);
});

$('#planned-form').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const form = ev.target;
  const body = Object.fromEntries(new FormData(form));
  body.committed = form.committed.checked;
  await run(() => api('POST', '/api/planned', body));
  form.reset();
});

$('#planned').addEventListener('click', (ev) => {
  const id = ev.target.dataset.del;
  if (id) run(() => api('DELETE', `/api/planned/${id}`));
});

$('#settings-form').addEventListener('submit', (ev) => {
  ev.preventDefault();
  run(() => api('PUT', '/api/settings', Object.fromEntries(new FormData(ev.target))));
});

let resizeTimer;
window.addEventListener('resize', () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => state && renderChart(state.forecast, state.settings), 150);
});

run(() => api('GET', '/api/state'));
