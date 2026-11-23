/*
 * app.js — UI: loads the rulebook, runs the simulation, the values editor,
 * the tests and the rulebook view.
 */
(function () {
  'use strict';
  const R = window.WRules, E = window.WEngine, T = window.WTests, M = window.WMap, S = window.WSim, MD = window.WMarkdown;
  const COLORS = window.WRender.SEG_COLOR, SCOL = window.WRender.SCOOTER_COLOR;
  const $ = (s, el) => (el || document).querySelector(s);
  const $$ = (s, el) => Array.from((el || document).querySelectorAll(s));
  const esc = (s) => String(s === undefined || s === null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const LS_KEY = 'wangoz-ev-rules-md';

  const state = {
    md: '', repoMd: '', etag: null, parsed: null, cfg: null, source: '', server: null,
    sim: null, renderer: null, running: true, speed: 5, selected: null, panel: 'riders',
    logFilter: 'all', logRider: null, edits: {}, results: null, incidents: 'normal', seed: 20261123,
    lastLogLen: 0, toasts: [],
  };

  // ---------------------------------------------------------------- storage
  const store = {
    get(k) { try { return window.localStorage.getItem(k); } catch (e) { return null; } },
    set(k, v) { try { window.localStorage.setItem(k, v); return true; } catch (e) { return false; } },
    del(k) { try { window.localStorage.removeItem(k); } catch (e) { /* ignore */ } },
  };

  // ---------------------------------------------------------------- loading
  async function loadRules() {
    try {
      const st = await fetch('api/status', { cache: 'no-store' });
      if (st.ok && (st.headers.get('content-type') || '').includes('json')) {
        state.server = await st.json();
        const r = await (await fetch('api/rules', { cache: 'no-store' })).json();
        state.md = state.repoMd = r.markdown; state.etag = r.etag; state.source = 'server';
        return;
      }
    } catch (e) { /* not running under the Go server */ }
    try {
      const r = await fetch('rules/wangoz-ev-rules.md', { cache: 'no-store' });
      if (r.ok) {
        const txt = await r.text();
        if (txt.includes('`in_slot_rate_paise_per_km`')) { state.md = state.repoMd = txt; state.source = 'file'; }
      }
    } catch (e) { /* file:// or sandbox */ }
    if (!state.md) {
      const emb = document.getElementById('embedded-rules');
      if (emb) { state.md = state.repoMd = emb.textContent.replace(/^\n/, ''); state.source = 'embedded'; }
    }
    const local = store.get(LS_KEY);
    if (local && state.source !== 'server') { state.md = local; state.localCopy = true; }
  }

  function applyRules(md, opts) {
    opts = opts || {};
    state.md = md;
    state.parsed = R.parseConfig(md);
    state.cfg = state.parsed.values;
    const m = state.parsed.meta;
    const src = state.source === 'server' ? 'saved to repo by the local server' : state.localCopy ? 'your browser copy' : state.source === 'file' ? 'repo file (read-only)' : 'built-in copy (read-only)';
    $('#rulebookMeta').textContent = `Rulebook v${m.version.split(' ')[0]} · updated ${m.lastUpdated} · ${Object.keys(state.cfg).length} values · ${src}`;
    runTests();
    renderBook();
    renderEditor();
    if (state.sim && opts.liveUpdate) {
      Object.assign(state.sim.cfg, state.cfg);
      state.sim.note(null, 'Rulebook values changed — new trips use the new values; trips already running keep the rates they started with', '§2.1', { kind: 'good' });
    }
  }

  // ---------------------------------------------------------------- tabs
  function showTab(name) {
    $$('#tabs button').forEach((b) => b.classList.toggle('on', b.dataset.tab === name));
    $$('.tab').forEach((t) => t.classList.toggle('on', t.id === 'tab-' + name));
    if (name === 'sim' && state.renderer) setTimeout(() => state.renderer.resize(), 0);
    window.scrollTo(0, 0);
  }

  // ================================================================ SIMULATE
  function newSim() {
    state.sim = new S.Sim(state.cfg, { seed: state.seed, incidents: state.incidents });
    state.lastLogLen = 0;
    state.selected = null;
    if (state.renderer) { state.renderer.setSim(state.sim); state.renderer.selectedId = null; }
    renderPanel(true);
  }

  function setupSim() {
    const cv = $('#map');
    state.renderer = new window.WRender.Renderer(cv);
    state.renderer.onSelect = (id) => {
      if (id === 'HUB') { setPanel('hub'); return; }
      select(id);
    };
    newSim();
    state.renderer.setSim(state.sim);

    $('#btnPlay').onclick = () => { state.running = !state.running; $('#btnPlay').textContent = state.running ? '❚❚' : '▶'; };
    $$('#speedSeg button').forEach((b) => b.onclick = () => {
      state.speed = Number(b.dataset.speed);
      $$('#speedSeg button').forEach((x) => x.classList.toggle('on', x === b));
    });
    $('#btnHour').onclick = () => { state.sim.run(60); renderPanel(true); };
    $('#btnRestart').onclick = () => { state.seed = Math.floor(Math.random() * 1e9); newSim(); };
    $('#incidents').onchange = (e) => { state.incidents = e.target.value; newSim(); };
    $('#btnFit').onclick = () => state.renderer.fit();
    $('#legendBtn').onclick = () => { const l = $('#legend'); l.hidden = !l.hidden; };
    $('#legend').innerHTML = legendHtml();
    $$('#ptabs button').forEach((b) => b.onclick = () => setPanel(b.dataset.p));

    $('#pbody').addEventListener('click', onPanelClick);
    $('#pbody').addEventListener('change', (e) => {
      if (e.target.id === 'logRider') { state.logRider = e.target.value || null; renderPanel(true); }
    });

    let last = performance.now(), lastUi = 0;
    const loop = (now) => {
      const dt = Math.min(0.1, (now - last) / 1000);
      last = now;
      if (state.running && !state.sim.finished) state.sim.run(dt * state.speed);
      state.renderer.draw();
      if (now - lastUi > 250) { lastUi = now; updateHud(); renderPanel(false); pushToasts(); }
      requestAnimationFrame(loop);
    };
    requestAnimationFrame(loop);
  }

  function legendHtml() {
    const segs = [['IN_SLOT', 'In slot (₹/km in-slot)'], ['BREAK', 'Break (3+ keeps EV)'], ['GRACE', 'Grace'], ['CANCEL_GRACE', 'Cancellation grace'], ['OVERTIME_KM', 'Overtime ₹/km'], ['OVERTIME_TIME', 'Overtime ₹/min'], ['UNBILLED_RETURN', 'Returning unbilled'], ['OWN', 'Own vehicle'], ['HUB', 'At hub'], ['OFF', 'Off duty / home']];
    return '<b>Riders (billing segment)</b>' + segs.map(([k, l]) => `<span><i style="background:${COLORS[k]}"></i>${l}</span>`).join('') +
      '<b>Map</b><span><i style="background:#ef7d22"></i>Restaurant</span><span><i style="background:#1d4ed8;border-radius:2px"></i>Customer (active order)</span>' +
      `<span><i style="background:${SCOL.AVAILABLE};border-radius:2px"></i>Scooter available</span><span><i style="background:${SCOL.MAINTENANCE};border-radius:2px"></i>Maintenance</span>` +
      '<span><i style="background:#fde047;border-radius:2px"></i>⚡ on an EV</span><span><i style="background:transparent;border:1.5px dashed #0f9d8a"></i>3 km from hub</span>';
  }

  function updateHud() {
    const sim = state.sim;
    $('#clock').textContent = E.hhmm(sim.t).slice(0, 5);
    const frac = (sim.t - sim.opt.startMin) / (sim.opt.endMin - sim.opt.startMin);
    $('#dayBar').style.width = Math.max(0, Math.min(100, frac * 100)) + '%';
    $('#dayLabel').textContent = sim.finished ? 'Day over' : `${state.incidents} incidents`;
    const hs = sim.hubStatus();
    const onEv = sim.riders.filter((r) => r.vehicle === 'ev').length;
    $('#kpis').innerHTML = [
      ['At hub', `${hs.atHub}/${sim.scooters.length}`], ['On EV', onEv], ['Free spots now', hs.freeNow],
      ['Orders', sim.counters.orders], ['EV charges', E.rupees(sim.counters.revenuePaise)], ['Warnings', sim.counters.warnings],
    ].map(([l, v]) => `<div class="kpi">${l}<b>${v}</b></div>`).join('');
  }

  function pushToasts() {
    const sim = state.sim;
    const fresh = sim.log.slice(state.lastToastIdx || 0);
    state.lastToastIdx = sim.log.length;
    const box = $('#toasts');
    fresh.filter((l) => sim.t - l.t < 20 && (l.kind === 'warn' || l.notify || (l.kind === 'alert' && /admin|breach|refused|expired/i.test(l.msg)))).slice(-3).forEach((l) => {
      const d = document.createElement('div');
      d.className = 'toast ' + (l.kind === 'warn' || l.kind === 'alert' ? 'warn' : l.kind === 'good' ? 'good' : '');
      d.textContent = `${E.hhmm(l.t).slice(0, 5)} ${l.rider ? l.rider + ': ' : ''}${l.msg}`;
      box.appendChild(d);
      setTimeout(() => d.remove(), 3800);
      while (box.children.length > 3) box.firstChild.remove();
    });
  }

  function setPanel(p) {
    state.panel = p;
    $$('#ptabs button').forEach((b) => b.classList.toggle('on', b.dataset.p === p));
    renderPanel(true);
  }

  function select(id) {
    state.selected = id;
    state.renderer.selectedId = id;
    if (id && state.panel !== 'riders') setPanel('riders');
    else renderPanel(true);
  }

  // Panel rendering keeps scroll position and avoids re-rendering while the user is interacting.
  function renderPanel(force) {
    const body = $('#pbody');
    if (!body || !state.sim) return;
    if (!force && body.matches(':hover') && state.panel === 'log') return;
    if (!force && document.activeElement && body.contains(document.activeElement) && document.activeElement.tagName === 'SELECT') return;
    const html = state.panel === 'riders' ? ridersHtml() : state.panel === 'hub' ? hubHtml() : state.panel === 'log' ? logHtml() : moneyHtml();
    if (html !== body._last) { body.innerHTML = html; body._last = html; }
  }

  function segOf(r) { return state.sim.statusOf(r); }
  function dotHtml(r) { const st = segOf(r); return `<div class="dot" style="background:${COLORS[st.seg] || '#999'}">${esc(r.name.slice(0, 2))}</div>`; }
  function typeChip(r) {
    if (!r.evHours.length) return '<span class="chip">No EV</span>';
    return r.bookingType === '3plus' ? '<span class="chip teal">3+ EV rider</span>' : '<span class="chip amber">1–2 EV slots</span>';
  }

  function ridersHtml() {
    const sim = state.sim;
    let html = '';
    const sel = sim.riders.find((r) => r.id === state.selected);
    if (sel) html += riderDetail(sel);
    else html += '<p class="muted" style="margin:2px 0 10px;font-size:13px">Tap a rider on the map or below to follow them and trigger events (breakdown, late return, cancellation…).</p>';
    html += sim.riders.map((r) => {
      const st = segOf(r);
      const today = r.ledger.reduce((a, l) => a + l.paise, 0) + (r.trip && !r.trip._ledgered ? r.trip.cost().total : 0);
      const w = r.discipline.monthCount;
      return `<div class="rcard ${r.id === state.selected ? 'sel' : ''}" data-rider="${r.id}">${dotHtml(r)}
        <div class="rname">${esc(r.name)}<small>${r.bookingType === '3plus' && r.evHours.length ? '3+' : r.evHours.length ? '1–2' : 'no EV'}</small>${w ? `<span class="wbadge" title="Warnings this month">${w}</span>` : ''}</div>
        <div class="rright"><b>${E.rupees(today)}</b>${r.ordersDone} orders</div>
        <div class="rstat">${esc(st.label)}${r.trip && r.vehicle === 'ev' ? ' · ' + r.trip.scooterId : ''}${r.order ? ' · order ' + r.order.stage.replace('_', ' ') : ''}</div></div>`;
    }).join('');
    return html;
  }

  function slotStrip(r) {
    const sim = state.sim, h0 = sim.hourNow();
    let s = '<div class="slotstrip">';
    for (let h = 9; h <= 23; h++) {
      const w = r.hours.includes(h);
      const x = r.cancelledHours.has(h);
      const held = sim.pool.holds(r.id, h);
      const qpos = sim.pool.position(r.id, h);
      let cls = '', txt = h;
      if (x && w) cls = 'x';
      else if (held && w) cls = 'ev';
      else if (qpos && w) { cls = 'q'; txt = '#' + qpos; }
      else if (w) cls = 'w';
      s += `<div class="${cls} ${h === h0 ? 'now' : ''}" title="${h}:00 ${cls === 'ev' ? 'EV reserved' : cls === 'q' ? 'queued #' + qpos : w ? 'Wangoz slot' : ''}">${txt}</div>`;
    }
    return s + '</div>';
  }

  function riderDetail(r) {
    const sim = state.sim, cfg = sim.cfg;
    const st = segOf(r);
    const tr = r.trip;
    let h = `<div class="detail"><div class="dhead">${dotHtml(r)}<div><h3>${esc(r.name)}</h3><div class="rstat">Home: ${esc(r.homeName)} · ${esc(st.label)}</div></div>${typeChip(r)}</div>`;
    h += slotStrip(r);
    h += '<div class="rstat" style="margin:-4px 0 6px">White = Wangoz slot · teal = EV reserved · striped = queued (#position)</div>';
    if (tr) {
      const c = tr.cost();
      h += `<div class="box"><h4>Trip ${esc(tr.id)} · ${esc(tr.scooterId)} <span class="chip ${tr.billing ? 'teal' : ''}">${tr.billing ? 'billing' : 'billing stopped'}</span></h4>`;
      h += `<dl class="kv"><dt>Started</dt><dd>${E.hhmm(tr.startMin)}</dd><dt>Type</dt><dd>${tr.riderType === '3plus' ? `3+ session · ${tr.slots.length} slots` : '1–2 slot rider'}</dd><dt>Phase</dt><dd>${esc(tr.phase)}</dd><dt>Distance</dt><dd>${E.round2(tr.totalKm)} km</dd><dt>Rates locked</dt><dd>${E.rupees(tr.cfg.in_slot_rate_paise_per_km)} / ${E.rupees(tr.cfg.overtime_km_rate_paise_per_km)} per km · ${E.rupees(tr.cfg.overtime_time_rate_paise_per_min)}/min <span class="rule" data-rule="§2.1">§2.1</span></dd></dl>`;
      h += '<table class="bill">' + c.lines.filter((l) => l.qty > 0.001).map((l) => `<tr><td>${esc(l.label)}</td><td>${E.round2(l.qty)} ${l.unit} × ${E.rupees(l.rate)}</td><td>${E.rupees(l.paise)}</td></tr>`).join('') +
        `<tr class="tot"><td>Total${c.zeroed ? ' (fault swap — ₹0)' : ''}</td><td></td><td>${E.rupees(c.total)}</td></tr></table>`;
      if (tr.grace && (tr.phase === 'GRACE' || tr.breached)) {
        const g = tr.grace;
        const limit = g.startMin + g.timeAllowance + tr.restaurantDelayMin;
        const kmPct = Math.min(100, (g.kmUsed / g.kmAllowance) * 100);
        const tPct = Math.min(100, ((sim.t - g.startMin) / (limit - g.startMin)) * 100);
        h += `<div class="box" style="background:#fffaf0"><h4>Grace <span class="rule" data-rule="§6.2">§6.2</span></h4><div class="rstat">${esc(E.stageLabel(g.stage))} at ${E.hhmm(g.startMin)} — ${esc(g.formula)}</div>
          <div class="rstat" style="margin-top:6px">Km: ${E.round2(g.kmUsed)} of ${g.kmAllowance} km</div><div class="meter ${tr.breached ? 'red' : ''}"><div style="width:${kmPct}%"></div></div>
          <div class="rstat">Time: until ${E.hhmm(limit)} (${g.timeAllowance} min${tr.restaurantDelayMin ? ` + ${tr.restaurantDelayMin} min restaurant delay` : ''})</div><div class="meter ${tr.breached ? 'red' : ''}"><div style="width:${Math.max(0, tPct)}%"></div></div>
          ${tr.breached ? `<div class="rstat" style="color:#b42318;font-weight:700;margin-top:4px">Breached at ${E.hhmm(tr.otStart)} — overtime ladder running</div>` : ''}</div>`;
      }
      h += '</div>';
    } else {
      const nh = sim.nextEvHour(r);
      if (nh !== null) h += `<div class="box"><h4>Next EV pickup <span class="rule" data-rule="§3.5">§3.5</span></h4><dl class="kv"><dt>Slot</dt><dd>${nh}:00</dd><dt>Unlock window</dt><dd>${E.hhmm(nh * 60 - cfg.early_unlock_minutes)} – ${E.hhmm(sim.noShowDeadline(r, nh))}</dd></dl></div>`;
    }
    const d = r.discipline, mny = r.money;
    const allowed = E.allowedBalance(cfg, mny);
    h += `<div class="box"><h4>Discipline <span class="rule" data-rule="§10">§10</span></h4><dl class="kv"><dt>Warnings this month</dt><dd>${d.monthCount} / ${cfg.monthly_warning_limit}${d.consequenceApplied ? ' · consequence applied' : ''}</dd><dt>Lifetime</dt><dd>${d.lifetimeCount} / ${cfg.lifetime_block_threshold}${d.blockPending ? ' · block pending admin' : ''}</dd><dt>EV ban</dt><dd>${d.evBanUntilMin && sim.t < d.evBanUntilMin ? 'until ' + E.hhmm(d.evBanUntilMin) : 'none'}</dd><dt>Rider-caused damages</dt><dd>${d.damageCount}</dd><dt>Early cancellations</dt><dd>${d.earlyCancels} (${cfg.free_early_cancellations_per_month} free)</dd></dl></div>`;
    h += `<div class="box"><h4>Money <span class="rule" data-rule="§11">§11</span></h4><dl class="kv"><dt>Unsettled EV balance</dt><dd>${E.rupees(mny.unsettledEvPaise)}</dd><dt>Allowed at unlock</dt><dd>${E.rupees(allowed)}</dd><dt>Unpaid Wangoz earnings (week)</dt><dd>${E.rupees(mny.weeklyUnpaidEarningsPaise)}</dd><dt>Deposit</dt><dd>${E.rupees(mny.depositAvailablePaise)}</dd></dl></div>`;
    h += actionsHtml(r);
    const logs = sim.log.filter((l) => l.riderId === r.id).slice(-10).reverse();
    h += `<div class="box"><h4>Recent events</h4>${logs.map(logRow).join('') || '<div class="rstat">Nothing yet.</div>'}</div>`;
    h += `<div style="text-align:right"><button class="textbtn" data-act="deselect">Close</button></div></div>`;
    return h;
  }

  function actionsHtml(r) {
    const sim = state.sim, tr = r.trip;
    const evActive = !!(tr && tr.billing && r.vehicle === 'ev');
    const inWindow = evActive && sim.t - tr.startMin <= sim.cfg.swap_window_minutes;
    const graceRest = !!(tr && tr.phase === 'GRACE' && r.order && (r.order.stage === 'at_restaurant' || r.order.stage === 'to_restaurant'));
    const otActive = !!(tr && tr.billing && tr.otStart !== null);
    const hasFuture = r.hours.some((x) => x >= sim.hourNow() && !r.cancelledHours.has(x));
    const b = (act, label, sub, on, extra) => `<button data-act="${act}" ${extra || ''} ${on ? '' : 'disabled'}>${label}<small>${sub}</small></button>`;
    return `<div class="box"><h4>Make something happen</h4><div class="actions">
      <div class="sep">During the trip</div>
      ${b('breakdown', 'Breakdown → continue', '§9.1 · no warning if back in time', evActive, 'data-choice="continue"')}
      ${b('breakdown', 'Breakdown → end session', '§9.1 · Both warning', evActive, 'data-choice="end"')}
      ${b('emergency', 'Personal emergency', '§9.2 · Both warning', evActive)}
      ${b('accident', 'Accident (rider-caused)', '§9.3 · §12.1 damage count', evActive)}
      ${b('theft', 'Theft reported', '§12.2', evActive)}
      ${b('faultSwap', 'Fault swap (valid)', `§5.4 · within ${sim.cfg.swap_window_minutes} min`, inWindow, 'data-valid="1"')}
      ${b('faultSwap', 'False fault report', '§5.4 · EV warning', inWindow, 'data-valid="0"')}
      ${b('restaurantDelay', 'Restaurant delay +15 min', '§6.2 · extends grace', graceRest)}
      <div class="sep">Behaviour</div>
      ${b('late', 'Will return late', '§6.4 · overtime ladder', !!tr && tr.billing)}
      ${b('forgetEnd', 'Forgets End Ride', '§8.3 · hub idle auto-end', !!tr && tr.billing)}
      ${b('gpsFail', 'GPS fails at hub', '§8.2 · photo + staff', !!tr && tr.billing)}
      ${b('noShow', 'Skip next EV pickup', '§3.5 · no-show', sim.nextEvHour(r) !== null && !evActive)}
      ${b('cancelRest', 'Cancel rest of today', '§3.6 · §4.3 · §10.2', hasFuture || evActive)}
      ${b('fine', 'Traffic fine ₹500', '§12.3 · EV warning', true)}
      <div class="sep">Admin</div>
      ${b('immobilize', 'Immobilise now', '§6.4 · §17 only if stationary', otActive)}
    </div></div>`;
  }

  function onPanelClick(e) {
    const rc = e.target.closest('[data-rider]');
    if (rc) { select(rc.dataset.rider); return; }
    const rule = e.target.closest('[data-rule]');
    if (rule) { openRule(rule.dataset.rule); return; }
    const as = e.target.closest('[data-assume]');
    if (as) { showAssumption(as.dataset.assume); return; }
    const who = e.target.closest('[data-who]');
    if (who) { select(who.dataset.who); return; }
    const f = e.target.closest('[data-filter]');
    if (f) { state.logFilter = f.dataset.filter; renderPanel(true); return; }
    if (e.target.closest('[data-act="settle"]')) { showSettlement(); return; }
    const a = e.target.closest('[data-act]');
    if (!a || a.disabled) return;
    const act = a.dataset.act;
    if (act === 'deselect') { select(null); return; }
    const r = state.sim.riderById(state.selected);
    if (!r) return;
    const res = state.sim.action(r.id, act, { choice: a.dataset.choice, valid: a.dataset.valid !== '0', amountPaise: 50000, minutes: 15 });
    if (!res.ok && res.msg) toast(res.msg, 'warn');
    renderPanel(true);
  }

  function toast(msg, kind) {
    const d = document.createElement('div');
    d.className = 'toast ' + (kind || '');
    d.textContent = msg;
    $('#toasts').appendChild(d);
    setTimeout(() => d.remove(), 3500);
  }

  function logRow(l) {
    return `<div class="logrow ${l.kind || ''}"><div class="t">${E.hhmm(l.t).slice(0, 5)}</div><div class="m">${l.rider ? `<span class="who" data-who="${l.riderId}">${esc(l.rider)}</span> · ` : ''}${esc(l.msg)}${l.rule ? `<span class="rule" data-rule="${esc(l.rule)}">${esc(l.rule)}</span>` : ''}${l.assumption ? `<span class="assume" data-assume="${l.assumption}" title="${esc(E.ASSUMPTIONS[l.assumption].text)}">undecided · ${l.assumption}</span>` : ''}</div></div>`;
  }

  function logHtml() {
    const sim = state.sim;
    const f = state.logFilter;
    let rows = sim.log.slice();
    if (state.logRider) rows = rows.filter((l) => l.riderId === state.logRider);
    if (f === 'warn') rows = rows.filter((l) => l.kind === 'warn');
    if (f === 'money') rows = rows.filter((l) => l.kind === 'money' || /debit|₹/.test(l.msg));
    if (f === 'alert') rows = rows.filter((l) => l.kind === 'alert' || l.kind === 'warn');
    if (f === 'undecided') rows = rows.filter((l) => l.assumption);
    rows.sort((a, b) => b.t - a.t);
    const chips = [['all', 'All'], ['warn', 'Warnings'], ['alert', 'Alerts'], ['money', 'Money'], ['undecided', 'Undecided rules']].map(([k, l]) => `<button data-filter="${k}" class="${f === k ? 'on' : ''}">${l}</button>`).join('');
    const opts = '<option value="">All riders</option>' + sim.riders.map((r) => `<option value="${r.id}" ${state.logRider === r.id ? 'selected' : ''}>${esc(r.name)}</option>`).join('');
    return `<div class="filters">${chips}<select id="logRider" style="margin-left:auto;border-radius:99px;border:1px solid var(--line);padding:3px 8px;font:inherit;font-size:12px">${opts}</select></div>` +
      (rows.slice(0, 400).map(logRow).join('') || '<p class="muted">No events yet.</p>');
  }

  function hubHtml() {
    const sim = state.sim, hs = sim.hubStatus(), h0 = sim.hourNow();
    let h = `<div class="box"><h4>Scooters <span class="rule" data-rule="§3.1">§3.1</span></h4><div class="scooters">` + sim.scooters.map((s) => {
      const r = s.riderId ? sim.riderById(s.riderId) : null;
      return `<div class="scooter"><b>${s.id}</b><span class="chip" style="background:${SCOL[s.status] || '#ddd'}22;color:${SCOL[s.status] || '#333'}">${s.status.replace(/_/g, ' ').toLowerCase()}</span><div class="rstat">${r ? esc(r.name) : '&nbsp;'}</div></div>`;
    }).join('') + '</div></div>';
    h += `<div class="box"><h4>Pool <span class="rule" data-rule="§3.1">§3.1</span></h4><dl class="kv"><dt>Operational scooters</dt><dd>${hs.operational}</dd><dt>Spots reserved ${h0}:00</dt><dd>${hs.reservedNow} · ${hs.freeNow} free</dd><dt>Spots reserved ${Math.min(23, h0 + 1)}:00</dt><dd>${hs.reservedNext} · ${hs.freeNext} free</dd></dl>
      <div class="rstat">Available pool = operational scooters − reserved spots. A 3+ rider's spot stays taken during their break <span class="assume" data-assume="A7">undecided · A7</span></div></div>`;
    // slot board
    const hours = []; for (let x = 9; x <= 23; x++) hours.push(x);
    let tb = `<table class="board"><thead><tr><th></th>${hours.map((x) => `<th class="${x === h0 ? 'now' : ''}">${x}</th>`).join('')}</tr></thead><tbody>`;
    sim.riders.forEach((r) => {
      tb += `<tr><td class="name" data-who="${r.id}">${esc(r.name)}</td>` + hours.map((x) => {
        const w = r.hours.includes(x), held = sim.pool.holds(r.id, x), q = sim.pool.position(r.id, x);
        if (r.cancelledHours.has(x) && w) return '<td class="x" title="cancelled"></td>';
        if (held && w) return '<td class="ev" title="EV reserved">⚡</td>';
        if (held) return '<td class="hold" title="kept through break"></td>';
        if (q && w) return `<td class="q" title="queued #${q}">${q}</td>`;
        if (w) return '<td class="w" title="Wangoz slot, own vehicle"></td>';
        return '<td></td>';
      }).join('') + '</tr>';
    });
    tb += `<tr class="free"><td class="name">free</td>${hours.map((x) => `<td>${sim.pool.available(x)}</td>`).join('')}</tr></tbody></table>`;
    h += `<div class="box"><h4>Slot board <span class="rule" data-rule="§3.2">§3.2</span></h4><div style="overflow-x:auto">${tb}</div>
      <div class="rstat" style="margin-top:6px">⚡ EV reserved · light teal = kept through break · striped = queue position · white = Wangoz slot on own vehicle. Queue is assigned at slot start − ${sim.cfg.priority_cutoff_minutes / 60} h and whenever a scooter frees up <span class="rule" data-rule="§3.4">§3.4</span></div></div>`;
    const q = (list) => list.length ? list.map((x, i) => `${i + 1}. ${esc(x.name)}${x.top ? ' <span class="chip amber">top</span>' : ''}`).join('<br>') : '<span class="muted">empty</span>';
    h += `<div class="box"><h4>Queue</h4><dl class="kv"><dt>${h0}:00</dt><dd style="text-align:left">${q(hs.queueNow)}</dd><dt>${Math.min(23, h0 + 1)}:00</dt><dd style="text-align:left">${q(hs.queueNext)}</dd></dl></div>`;
    return h;
  }

  function moneyHtml() {
    const sim = state.sim, cfg = sim.cfg;
    let h = `<div class="box"><h4>Today <span class="rule" data-rule="§11">§11</span></h4><table class="data"><thead><tr><th>Rider</th><th class="num">EV today</th><th class="num">Unsettled</th><th class="num">Allowed</th><th class="num">Earnings (wk)</th></tr></thead><tbody>`;
    sim.riders.forEach((r) => {
      const today = r.ledger.reduce((a, l) => a + l.paise, 0);
      const allowed = E.allowedBalance(cfg, r.money);
      const over = r.money.unsettledEvPaise > allowed;
      h += `<tr><td><span class="who" data-who="${r.id}" style="font-weight:700;cursor:pointer">${esc(r.name)}</span></td><td class="num">${E.rupees(today)}</td><td class="num" style="${over ? 'color:#b42318;font-weight:800' : ''}">${E.rupees(r.money.unsettledEvPaise)}</td><td class="num">${E.rupees(allowed)}</td><td class="num">${E.rupees(r.money.weeklyUnpaidEarningsPaise)}</td></tr>`;
    });
    h += `</tbody></table><div class="rstat" style="margin-top:8px">Allowed = ${cfg.unpaid_limit_earnings_pct}% of unpaid Wangoz earnings + deposit (${E.rupees(cfg.security_deposit_paise)}). Checked only at unlock.</div></div>`;
    h += `<div class="box"><h4>Ledger (latest)</h4>${sim.riders.flatMap((r) => r.ledger.map((l) => ({ ...l, name: r.name }))).sort((a, b) => b.t - a.t).slice(0, 25).map((l) => `<div class="logrow money"><div class="t">${E.hhmm(l.t).slice(0, 5)}</div><div class="m"><b>${esc(l.name)}</b> · ${esc(l.type)} ${E.rupees(l.paise)} — ${esc(l.what)}</div></div>`).join('') || '<div class="rstat">No debits yet.</div>'}</div>`;
    h += `<div style="text-align:center;margin:10px 0"><button class="primary" data-act="settle">Run weekly settlement now</button><div class="rstat" style="margin-top:6px">Pretends the ${esc(cfg.settlement_cutoff)} cutoff is now <span class="rule" data-rule="§11.4">§11.4</span></div></div>`;
    return h;
  }

  function showSettlement() {
    const rows = state.sim.settlement();
    const html = `<p class="muted">Each rider's unsettled EV balance is deducted from this week's unpaid Wangoz earnings. A shortfall comes from the deposit first; anything left is carried forward and blocks EV access until cleared <span class="rule" data-rule="§11.3">§11.3</span>.</p>
      <div style="overflow-x:auto"><table class="data"><thead><tr><th>Rider</th><th class="num">Deductions</th><th class="num">Earnings</th><th class="num">From deposit</th><th class="num">Carried fwd</th><th class="num">Net pay</th><th>EV</th></tr></thead><tbody>` +
      rows.map(({ rider, s }) => `<tr><td><b>${esc(rider)}</b></td><td class="num">${E.rupees(s.deductionsPaise)}</td><td class="num">${E.rupees(s.weeklyEarningsPaise)}</td><td class="num">${E.rupees(s.fromDepositPaise)}</td><td class="num">${E.rupees(s.carryForwardPaise)}</td><td class="num">${E.rupees(s.netPayPaise)}</td><td>${s.evBlocked ? '<span class="chip red">blocked</span>' : '<span class="chip teal">ok</span>'}</td></tr>`).join('') +
      '</tbody></table></div><p class="muted" style="font-size:12.5px">Deposit top-ups are taken from the next salary. Ledger entries would be marked SETTLED after Wangoz payroll confirms (idempotent payload).</p>';
    openModal('Weekly settlement', html);
  }

  function showAssumption(id) {
    const a = E.ASSUMPTIONS[id];
    openModal(`Undecided rule · ${id}`, `<p><b>${esc(a.ref)}</b></p><p>${esc(a.text)}</p><p class="muted">The rulebook doesn't settle this yet, so the simulator makes this assumption. When you decide, update the MD and the engine (see README → "Changing a rule").</p>`);
  }

  // ================================================================ EDIT VALUES
  const GROUPS = [
    ['Rates', ['in_slot_rate_paise_per_km', 'overtime_km_rate_paise_per_km', 'overtime_km_phase_minutes', 'overtime_time_rate_paise_per_min', 'rate_change_notice_days']],
    ['Grace & time windows', ['grace_km_buffer', 'grace_time_buffer_minutes', 'cancellation_grace_minutes', 'hub_idle_autoend_minutes', 'early_unlock_minutes', 'no_show_minutes', 'swap_window_minutes', 'breakdown_continue_window_minutes', 'geofence_buffer_m']],
    ['Booking & queue', ['priority_cutoff_minutes', 'min_ev_slots_for_direct_reservation', 'free_early_cancellations_per_month']],
    ['Warnings & discipline', ['ev_warning_penalty_paise', 'ev_ban_days', 'monthly_warning_limit', 'lifetime_block_threshold']],
    ['Money & settlement', ['security_deposit_paise', 'unpaid_limit_earnings_pct', 'settlement_cutoff']],
    ['Disputes & licence', ['dispute_window_hours', 'dispute_sla_hours', 'licence_expiry_reminder_days']],
    ['Battery (pending decision)', ['min_dispatch_soc_pct', 'charging_required_soc_pct']],
  ];
  const USED = new Set(['in_slot_rate_paise_per_km', 'overtime_km_rate_paise_per_km', 'overtime_km_phase_minutes', 'overtime_time_rate_paise_per_min', 'grace_km_buffer', 'grace_time_buffer_minutes', 'cancellation_grace_minutes', 'hub_idle_autoend_minutes', 'early_unlock_minutes', 'no_show_minutes', 'swap_window_minutes', 'breakdown_continue_window_minutes', 'geofence_buffer_m', 'priority_cutoff_minutes', 'min_ev_slots_for_direct_reservation', 'free_early_cancellations_per_month', 'ev_warning_penalty_paise', 'ev_ban_days', 'monthly_warning_limit', 'lifetime_block_threshold', 'security_deposit_paise', 'unpaid_limit_earnings_pct']);
  const UNIT = { paise_km: ['₹', '/km'], paise_min: ['₹', '/min'], paise: ['₹', ''], min: ['', 'min'], pct: ['', '%'], km: ['', 'km'], m: ['', 'm'], hours: ['', 'h'], days: ['', 'days'], count: ['', ''], text: ['', ''] };

  function displayVal(row, v) {
    if (v === null || v === undefined) return '';
    if (row.unit.startsWith('paise')) return v % 100 ? (v / 100).toFixed(2) : String(v / 100);
    return String(v);
  }

  function parseInput(row, s) {
    s = String(s).trim();
    if (row.unit === 'text') {
      if (!/^(Mon|Tues|Wednes|Thurs|Fri|Satur|Sun)day \d{2}:\d{2} IST$/.test(s)) return { err: 'Use e.g. "Sunday 23:59 IST"' };
      return { v: s };
    }
    if (s === '') return row.value === null ? { v: null } : { err: 'Enter a value' };
    const n = Number(s);
    if (!isFinite(n) || n < 0) return { err: 'Must be a number ≥ 0' };
    if (row.unit.startsWith('paise')) {
      const p = Math.round(n * 100);
      if (Math.abs(p - n * 100) > 1e-6) return { err: 'Max 2 decimals (paise)' };
      return { v: p };
    }
    if (row.unit === 'pct' && n > 100) return { err: 'Must be 0–100' };
    if (['min', 'count', 'days', 'hours', 'm'].includes(row.unit) && !Number.isInteger(n)) return { err: 'Whole numbers only' };
    if (row.key === 'min_ev_slots_for_direct_reservation' && n < 1) return { err: 'At least 1' };
    return { v: n };
  }

  function renderEditor() {
    const p = state.parsed;
    if (!p) return;
    const banner = $('#editBanner');
    if (state.source === 'server') {
      const g = state.server && state.server.git;
      banner.className = 'banner server';
      banner.innerHTML = `<b>Connected to the local server.</b> Saving rewrites <code>rules/wangoz-ev-rules.md</code> (the §2 table and every tagged mention in the text) and ${g ? `commits on branch <b>${esc(g.branch)}</b>${state.server.push && g.hasRemote ? ' and pushes to GitHub' : ' (no push)'}` : 'writes the file (folder is not a git repo)'}.${g && g.lastCommit ? `<div class="rstat" style="margin-top:4px">Last rules commit: ${esc(g.lastCommit)}</div>` : ''}`;
    } else {
      banner.className = 'banner static';
      banner.innerHTML = `<b>Read-only copy of the rulebook.</b> You can still try new values: they apply in this browser only${state.localCopy ? ' (you have a browser copy with changes)' : ''}. To change the repo, run <code>go run ./server</code> and open <code>localhost:8080</code>, or download the MD.
        <div class="row"><button class="textbtn" id="btnDownload">${state.source === 'embedded' ? 'Copy MD' : 'Download MD'}</button>${state.localCopy ? '<button class="textbtn" id="btnResetLocal">Reset to repo version</button>' : ''}</div>`;
    }
    const drift = R.checkSync(state.md, state.cfg);
    const unknown = R.unknownTags(state.md, state.cfg);
    $('#driftBox').innerHTML = drift.length || unknown.length
      ? `<div class="notice warn"><b>${drift.length + unknown.length} tagged value(s) in the text don't match §2.</b> Someone edited the prose by hand. ${drift.slice(0, 5).map((d) => `Line ${d.line}: <code>${esc(d.key)}</code> shows “${esc(d.inner)}”, §2 says “${esc(d.expected)}”.`).join(' ')}${unknown.map((u) => ` Line ${u.line}: unknown key <code>${esc(u.key)}</code>.`).join('')} <button class="textbtn" id="btnFixDrift">Fix the text to match §2</button></div>`
      : '';

    const byKey = Object.fromEntries(p.rows.map((r) => [r.key, r]));
    const used = new Set();
    const groups = GROUPS.map(([title, keys]) => [title, keys.filter((k) => byKey[k]).map((k) => { used.add(k); return byKey[k]; })]);
    const rest = p.rows.filter((r) => !used.has(r.key));
    if (rest.length) groups.push(['Other', rest]);
    const tagCount = {};
    R.listTags(state.md).forEach((t) => { tagCount[t.key] = (tagCount[t.key] || 0) + 1; });

    $('#editGroups').innerHTML = groups.filter(([, rows]) => rows.length).map(([title, rows]) => `<div class="group"><h3>${esc(title)}</h3>` + rows.map((row) => {
      const ed = state.edits[row.key];
      const [pre, post] = UNIT[row.unit] || ['', ''];
      const val = ed ? ed.raw : displayVal(row, row.value);
      const changed = ed && !ed.err && ed.v !== row.value;
      const tags = `${USED.has(row.key) ? '<span class="chip teal">used by simulator</span>' : '<span class="chip">documented only</span>'} ${row.pending ? '<span class="chip amber">⏳ pending</span>' : ''} ${tagCount[row.key] ? `<span class="chip" title="Tagged mentions in the text that update automatically">${tagCount[row.key]} mention${tagCount[row.key] > 1 ? 's' : ''} in text</span>` : ''}`;
      return `<div class="vrow ${changed ? 'changed' : ''} ${ed && ed.err ? 'invalid' : ''}">
        <div class="vkey">${esc(row.key)}<span class="tags">${tags}</span></div>
        <div class="vin">${pre ? `<span>${pre}</span>` : ''}<input data-key="${row.key}" value="${esc(val)}" inputmode="${row.unit === 'text' ? 'text' : 'decimal'}" placeholder="${row.value === null ? 'not set' : ''}">${post ? `<span>${post}</span>` : ''}</div>
        <div class="vnote">${MD.inline(row.notes)}${changed ? `<span class="was">was ${esc(R.stripTags(row.raw))}</span>` : ''}${ed && ed.err ? `<span class="err">${esc(ed.err)}</span>` : ''}</div></div>`;
    }).join('') + '</div>').join('');
    updateSaveBar();
  }

  function onEditInput(e) {
    const inp = e.target.closest('input[data-key]');
    if (!inp) return;
    const row = state.parsed.rows.find((r) => r.key === inp.dataset.key);
    const res = parseInput(row, inp.value);
    if (!res.err && res.v === row.value) delete state.edits[row.key];
    else state.edits[row.key] = { raw: inp.value, v: res.v, err: res.err };
    const vr = inp.closest('.vrow');
    const changed = state.edits[row.key] && !state.edits[row.key].err;
    vr.classList.toggle('changed', !!changed);
    vr.classList.toggle('invalid', !!(state.edits[row.key] && state.edits[row.key].err));
    const note = vr.querySelector('.vnote');
    note.querySelectorAll('.was,.err').forEach((x) => x.remove());
    if (changed) note.insertAdjacentHTML('beforeend', `<span class="was">was ${esc(R.stripTags(row.raw))}</span>`);
    if (state.edits[row.key] && state.edits[row.key].err) note.insertAdjacentHTML('beforeend', `<span class="err">${esc(state.edits[row.key].err)}</span>`);
    updateSaveBar();
  }

  function validChanges() {
    const out = {};
    Object.entries(state.edits).forEach(([k, e]) => { if (!e.err) out[k] = e.v; });
    return out;
  }

  function updateSaveBar() {
    const n = Object.keys(state.edits).length;
    const bad = Object.values(state.edits).filter((e) => e.err).length;
    $('#saveBar').hidden = n === 0;
    $('#changeCount').textContent = `${n} change${n === 1 ? '' : 's'}${bad ? ` · ${bad} invalid` : ''}`;
    $('#btnReview').disabled = bad > 0;
  }

  function review() {
    const ch = validChanges();
    const out = R.applyChanges(state.md, ch);
    const rowsBy = Object.fromEntries(state.parsed.rows.map((r) => [r.key, r]));
    const list = Object.keys(ch).map((k) => `<li><code>${esc(k)}</code>: ${esc(R.stripTags(rowsBy[k].raw))} → <b>${esc(R.formatCell(rowsBy[k].raw, k, ch[k]))}</b></li>`).join('');
    const diff = R.lineDiff(state.md, out.md);
    // dry-run tests with the new values
    const newCfg = R.parseConfig(out.md).values;
    const res = T.runAll(window.WScenarios, newCfg);
    const fails = res.filter((r) => !r.pass);
    const msg = 'rules: ' + Object.keys(ch).map((k) => `${k} ${displayShort(rowsBy[k], rowsBy[k].value)} → ${displayShort(rowsBy[k], ch[k])}`).join(', ');
    const html = `<ul>${list}</ul>
      <p class="muted">${out.tableEdits} §2 row(s) and ${out.proseEdits} tagged mention(s) in the text will change; “Last updated” becomes today.</p>
      <div class="notice ${fails.length ? 'bad' : 'ok'}">${fails.length ? `<b>${fails.length} test(s) would fail</b> with these values: ${fails.map((f) => esc(f.title)).join('; ')}. Behaviour changes — check before saving.` : `All ${res.length} tests still pass with these values.`}</div>
      <details><summary style="cursor:pointer;font-weight:700">Show the ${diff.length} changed line(s)</summary><div class="diff">${diff.map((d) => `<div class="ln">Line ${d.line}</div><div class="del">− ${esc(R.stripTags(d.before))}</div><div class="add">+ ${esc(R.stripTags(d.after))}</div>`).join('')}</div></details>
      ${state.source === 'server' ? `<label class="field">Commit message<input id="commitMsg" value="${esc(msg)}"></label>` : ''}
      <div style="display:flex;gap:8px;justify-content:flex-end;margin-top:12px;flex-wrap:wrap">
        <button class="textbtn" id="mCancel">Cancel</button>
        ${state.source === 'server' ? '<button class="primary" id="mSave">Save &amp; commit</button>' : `<button class="textbtn" id="mDownload">Apply + ${state.source === 'embedded' ? 'copy' : 'download'} MD</button>`+'<button class="primary" id="mApply">Apply in this browser</button>'}
      </div><div id="saveResult"></div>`;
    openModal('Review changes', html);
    $('#mCancel').onclick = closeModal;
    if ($('#mSave')) $('#mSave').onclick = () => saveServer(out.md, $('#commitMsg').value);
    if ($('#mApply')) $('#mApply').onclick = () => applyLocal(out.md, false);
    if ($('#mDownload')) $('#mDownload').onclick = () => applyLocal(out.md, true);
  }

  function displayShort(row, v) {
    if (v === null || v === undefined) return 'unset';
    if (row.unit.startsWith('paise')) return E.rupees(v);
    return String(v);
  }

  async function saveServer(md, message) {
    const btn = $('#mSave');
    btn.disabled = true; btn.textContent = 'Saving…';
    try {
      const resp = await fetch('api/rules', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ markdown: md, etag: state.etag, message }) });
      const j = await resp.json();
      if (!resp.ok) throw new Error(j.error || resp.statusText);
      state.etag = j.etag;
      state.edits = {};
      try { state.server = await (await fetch('api/status', { cache: 'no-store' })).json(); } catch (e) { /* ignore */ }
      applyRules(md, { liveUpdate: true });
      $('#saveResult').innerHTML = `<div class="notice ${j.warning ? 'warn' : 'ok'}" style="margin-top:12px">${j.commit ? `Committed <code>${esc(j.commit)}</code>${j.pushed ? ' and pushed' : ''}.` : 'Saved.'} ${esc(j.warning || '')} Tests: ${testSummaryText()}. <button class="textbtn" id="mRestart">Restart the day with the new values</button></div>`;
      $('#mRestart').onclick = () => { closeModal(); newSim(); showTab('sim'); };
      btn.textContent = 'Saved';
    } catch (e) {
      $('#saveResult').innerHTML = `<div class="notice bad" style="margin-top:12px">${esc(e.message)}</div>`;
      btn.disabled = false; btn.textContent = 'Save & commit';
    }
  }

  function applyLocal(md, download) {
    state.localCopy = true;
    store.set(LS_KEY, md);
    state.edits = {};
    applyRules(md, { liveUpdate: true });
    if (download) downloadMd(md);
    $('#saveResult').innerHTML = `<div class="notice ok" style="margin-top:12px">Applied in this browser. Tests: ${testSummaryText()}. <button class="textbtn" id="mRestart">Restart the day with the new values</button></div>`;
    $('#mRestart').onclick = () => { closeModal(); newSim(); showTab('sim'); };
  }

  // Hosted single-file copies can't start downloads, so they copy to the clipboard instead.
  function saveText(text, filename, type) {
    if (state.source === 'embedded') {
      try {
        navigator.clipboard.writeText(text).then(() => toast(`Copied ${filename} to the clipboard`, 'good'), () => toast('Copy was blocked by the browser', 'warn'));
      } catch (e) { toast('Copy was blocked by the browser', 'warn'); }
      return;
    }
    const blob = new Blob([text], { type });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }

  function downloadMd(md) {
    saveText(md || state.md, 'wangoz-ev-rules.md', 'text/markdown');
  }

  // ================================================================ TESTS
  function runTests() {
    state.results = T.runAll(window.WScenarios, state.cfg);
    const pass = state.results.filter((r) => r.pass).length;
    const pill = $('#testPill');
    pill.textContent = `${pass}/${state.results.length}`;
    pill.classList.toggle('bad', pass !== state.results.length);
    renderTests();
  }

  function testSummaryText() {
    const pass = state.results.filter((r) => r.pass).length;
    return `${pass}/${state.results.length} pass`;
  }

  function fmtVal(v, key) {
    if (typeof v === 'number' && /paise|cost/i.test(key)) return `${v} (${E.rupees(v)})`;
    return JSON.stringify(v);
  }

  function renderTests() {
    const res = state.results;
    if (!res) return;
    const pass = res.filter((r) => r.pass).length;
    $('#testSummary').innerHTML = `${pass === res.length ? '✅' : '❌'} ${pass} of ${res.length} rule tests pass`;
    let html = '', group = null;
    res.forEach((r, i) => {
      const scn = window.WScenarios[i];
      if (scn.group !== group) { group = scn.group; html += `<div class="tgroup">${esc(group)}</div>`; }
      html += `<details class="test" ${r.pass ? '' : 'open'}><summary><span class="ic ${r.pass ? 'ok' : 'bad'}">${r.pass ? '✓' : '✕'}</span><span>${esc(r.title)}</span><span class="rules">${(r.rules || []).map((x) => `<span class="rule" data-rule="${esc(x)}">${esc(x)}</span>`).join('')}</span></summary>
        <div class="tbody"><div><table class="data"><thead><tr><th>Check</th><th>Expected</th><th>Got</th></tr></thead><tbody>${r.checks.map((c) => `<tr><td><code>${esc(c.key)}</code><div class="rstat">${esc(typeof scn.expect[c.key] === 'string' && scn.expect[c.key].startsWith('=') ? scn.expect[c.key].slice(1) : '')}</div></td><td>${esc(fmtVal(c.expected, c.key))}</td><td class="${c.pass ? 'cpass' : 'cfail'}">${esc(fmtVal(c.actual, c.key))}</td></tr>`).join('')}</tbody></table>${r.error ? `<pre style="color:#b42318">${esc(r.error)}</pre>` : ''}</div>
        <pre>${esc(r.log.map((l) => `${l.t}  ${l.rule ? '[' + l.rule + '] ' : ''}${l.msg}${l.assumption ? '  {undecided ' + l.assumption + '}' : ''}`).join('\n'))}</pre></div></details>`;
    });
    $('#testList').innerHTML = html;
  }

  function exportTests() {
    const data = { rulebook: state.parsed.meta, values: state.cfg, scenarios: window.WScenarios, results: state.results.map((r) => ({ id: r.id, pass: r.pass, checks: r.checks })) };
    saveText(JSON.stringify(data, null, 2), 'wangoz-ev-scenarios.json', 'application/json');
  }

  // ================================================================ RULEBOOK
  function renderBook() {
    const { html, toc } = MD.render(state.md);
    const assumptions = Object.entries(E.ASSUMPTIONS).map(([id, a]) => `<li><span class="assume">${id}</span> <b>${esc(a.ref)}</b> — ${esc(a.text)}</li>`).join('');
    $('#book').innerHTML = `<div class="callout"><h3>How the simulator fills the gaps</h3>Highlighted values (<span class="cfgval">like this</span>) come from the §2 table and update when you save in <b>Edit values</b>. Where the rulebook is still undecided, the simulator assumes:<ul>${assumptions}</ul></div>` + html;
    $('#toc').innerHTML = toc.map((t) => `<a href="#${t.id}" class="l${t.lvl}" data-goto="${t.id}">${esc(R.stripTags(t.text)).replace(/[*`]/g, '')}</a>`).join('');
  }

  function openRule(ref) {
    showTab('book');
    const m = String(ref).match(/§\s*([\d.]+)/);
    if (!m) return;
    const num = m[1].replace(/\.$/, '');
    const hs = $$('#book h2, #book h3');
    const target = hs.find((h) => h.textContent.trim().startsWith(num + ' ') || h.textContent.trim().startsWith(num + '. ')) ||
      hs.find((h) => h.textContent.trim().startsWith(num.split('.')[0] + '. '));
    if (target) {
      const book = $('#book');
      if (getComputedStyle(book).overflowY === 'auto') book.scrollTop = target.offsetTop - 10;
      else target.scrollIntoView();
      target.classList.remove('flash'); void target.offsetWidth; target.classList.add('flash');
    }
  }

  // ================================================================ modal
  function openModal(title, html) {
    $('#modalTitle').textContent = title;
    $('#modalBody').innerHTML = html;
    $('#modal').hidden = false;
  }
  function closeModal() { $('#modal').hidden = true; }

  // ================================================================ boot
  async function boot() {
    await loadRules();
    $$('#tabs button').forEach((b) => b.onclick = () => showTab(b.dataset.tab));
    $('#modalClose').onclick = closeModal;
    $('#modal').addEventListener('click', (e) => {
      if (e.target.id === 'modal') closeModal();
      const rule = e.target.closest('[data-rule]');
      if (rule) { closeModal(); openRule(rule.dataset.rule); }
    });
    $('#editGroups').addEventListener('input', onEditInput);
    $('#btnDiscard').onclick = () => { state.edits = {}; renderEditor(); };
    $('#btnReview').onclick = review;
    $('#tab-edit').addEventListener('click', (e) => {
      if (e.target.id === 'btnDownload') downloadMd();
      if (e.target.id === 'btnResetLocal') { store.del(LS_KEY); state.localCopy = false; state.edits = {}; applyRules(state.repoMd, { liveUpdate: true }); }
      if (e.target.id === 'btnFixDrift') { const fixed = R.applyChanges(state.md, state.cfg, { date: false }).md; state.md = fixed; review0(fixed); }
    });
    $('#btnRunTests').onclick = runTests;
    $('#btnExportTests').onclick = exportTests;
    $('#testList').addEventListener('click', (e) => { const r = e.target.closest('[data-rule]'); if (r) { e.preventDefault(); openRule(r.dataset.rule); } });
    $('#toc').addEventListener('click', (e) => {
      const a = e.target.closest('[data-goto]');
      if (!a) return;
      e.preventDefault();
      const t = document.getElementById(a.dataset.goto);
      if (t) $('#book').scrollTop = t.offsetTop - 10;
    });
    $('#book').addEventListener('click', (e) => {
      const v = e.target.closest('.cfgval');
      if (v) { showTab('edit'); const inp = $(`input[data-key="${v.dataset.key}"]`); if (inp) { inp.scrollIntoView({ block: 'center' }); inp.focus(); } }
    });
    applyRules(state.md);
    setupSim();
  }

  // "Fix drift": treat the corrected text as a change to review/save
  function review0(fixedMd) {
    const diff = R.lineDiff(state.repoMd === fixedMd ? fixedMd : state.md, fixedMd);
    if (state.source === 'server') saveServerDirect(fixedMd);
    else applyLocal0(fixedMd, diff);
  }
  async function saveServerDirect(md) {
    openModal('Fixing the text', '<p>Saving…</p><div id="saveResult"></div><button class="primary" id="mSave" hidden></button>');
    await saveServer(md, 'rules: resync tagged values with §2');
  }
  function applyLocal0(md) {
    openModal('Fixing the text', '<div id="saveResult"></div>');
    applyLocal(md, false);
  }

  boot();
})();
