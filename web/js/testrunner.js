/*
 * testrunner.js — runs scenarios (web/js/scenarios.js) against the engine.
 *
 * Any value written as a string starting with "=" is a formula over the
 * rulebook values, e.g. "=21*in_slot_rate_paise_per_km". Times are "HH:MM"
 * or a formula giving minutes since midnight. Because expectations are
 * formulas, tests stay valid when you change a rate in the editor; they fail
 * only when the behaviour changes.
 */
(function (root) {
  'use strict';
  const E = root.WEngine || (typeof require !== 'undefined' ? require('./engine.js') : null);

  const MATH = { min: Math.min, max: Math.max, round: Math.round, floor: Math.floor, ceil: Math.ceil, abs: Math.abs };

  function scopeOf(cfg) {
    const s = {};
    Object.keys(cfg).forEach((k) => { if (typeof cfg[k] === 'number') s[k] = cfg[k]; });
    Object.assign(s, E.CONST);
    return s;
  }

  function evalFormula(expr, scope) {
    if (!/^[\w\s+\-*/().,]*$/.test(expr)) throw new Error('Formula has unsupported characters: ' + expr);
    const ids = expr.match(/[A-Za-z_]\w*/g) || [];
    for (const id of ids) {
      if (!(id in scope) && !(id in MATH)) throw new Error(`Unknown name "${id}" in formula: ${expr}`);
    }
    const names = Object.keys(scope).concat(Object.keys(MATH));
    const vals = names.map((n) => (n in scope ? scope[n] : MATH[n]));
    // eslint-disable-next-line no-new-func
    return Function(...names, `"use strict"; return (${expr});`)(...vals);
  }

  function resolve(v, scope) {
    if (typeof v === 'string' && v.startsWith('=')) return evalFormula(v.slice(1), scope);
    if (Array.isArray(v)) return v.map((x) => resolve(x, scope));
    if (v && typeof v === 'object') {
      const o = {};
      Object.keys(v).forEach((k) => { o[k] = resolve(v[k], scope); });
      return o;
    }
    return v;
  }

  function time(v, scope) {
    if (typeof v === 'number') return v;
    if (typeof v === 'string' && v.startsWith('=')) return evalFormula(v.slice(1), scope);
    return E.parseHHMM(v);
  }

  function getPath(o, path) {
    return path.split('.').reduce((a, k) => (a === undefined || a === null ? undefined : a[k]), o);
  }

  // Money is rounded to whole paise per bill line, so paise values may differ by 1 from a formula.
  function same(a, b, tol) {
    tol = tol || 0.01;
    if (typeof a === 'number' && typeof b === 'number') return Math.abs(a - b) <= tol + 1e-9 * Math.abs(b);
    if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((x, i) => same(x, b[i], tol));
    return JSON.stringify(a) === JSON.stringify(b);
  }

  function runScenario(scn, baseCfg) {
    const cfg = Object.assign({}, baseCfg, scn.config || {});
    const sc = scopeOf(cfg);
    try {
      const actual = scn.kind === 'pool' ? runPool(scn, cfg, sc) : runRider(scn, cfg, sc);
      const checks = Object.keys(scn.expect || {}).map((key) => {
        let expected;
        try { expected = resolve(scn.expect[key], sc); } catch (e) { return { key, expected: '(error)', actual: getPath(actual, key), pass: false, error: e.message }; }
        const a = getPath(actual, key);
        return { key, expected, actual: a, pass: same(a, expected, /paise|cost/i.test(key) ? 1 : 0.01) };
      });
      return { id: scn.id, title: scn.title, rules: scn.rules || [], pass: checks.every((c) => c.pass), checks, log: actual._log || [], actual };
    } catch (e) {
      return { id: scn.id, title: scn.title, rules: scn.rules || [], pass: false, checks: [], log: [], error: e.message + (e.stack ? '\n' + e.stack.split('\n').slice(1, 3).join('\n') : '') };
    }
  }

  function runRider(scn, cfg, sc) {
    const slots = (scn.slots || []).map(([a, b]) => ({ start: time(a, sc), end: time(b, sc) }));
    const rider = Object.assign({ id: 'R1', type: '1to2' }, resolve(scn.rider || {}, sc));
    const d = E.createDiscipline(rider.discipline);
    const st = {
      trip: null, trips: [], ledger: [], warnings: [], log: [], unlocks: [], assumptions: new Set(), refusals: 0,
      reservations: slots.map(() => ({ state: 'RESERVED', unlocked: false })), slotCancelled: false, settlement: null,
    };
    const graceQueue = [].concat(scn.grace || []).map((g) => resolve(g, sc));
    let graceIdx = 0;
    const ctx = { graceContext: () => graceQueue[Math.min(graceIdx++, graceQueue.length - 1)] || { stage: 'none' } };

    const log = (t, msg, rule, extra) => st.log.push(Object.assign({ t: E.hhmm(t), msg, rule: rule || '' }, extra || {}));
    const ledger = (t, type, paise, ref) => {
      st.ledger.push({ t, type, paise, ref });
      log(t, `Ledger debit ${E.rupees(paise)} (${type}${ref ? ': ' + ref : ''})`, '§11.5');
    };
    const warn = (w, t) => {
      const r = E.applyWarning(d, w.category, w.reason, t, cfg, w.rule);
      st.warnings.push(r);
      if (r.assumption) st.assumptions.add(r.assumption);
      log(t, `${w.category} warning: ${w.reason} (month ${r.monthCount}/${cfg.monthly_warning_limit})` + (r.crossed ? ` — limit crossed: ${E.consequenceText(r) || 'no consequence'}` : ''), w.rule, { warn: true });
      if (r.penaltyPaise) ledger(t, 'PENALTY', r.penaltyPaise, 'warning limit crossed');
    };
    const drain = () => {
      const tr = st.trip;
      if (!tr) return;
      for (const ev of tr.drainEvents()) {
        log(ev.t, ev.msg, ev.rule, ev.assumption ? { assumption: ev.assumption } : null);
        if (ev.assumption) st.assumptions.add(ev.assumption);
        if (ev.refused) st.refusals++;
        if (ev.warning) warn(ev.warning, ev.t);
      }
      if (tr.closed && !tr._ledgered) {
        tr._ledgered = true;
        const c = tr.cost();
        if (c.total > 0) ledger(tr.closedMin, 'TRIP', c.total, tr.id);
      }
    };
    const need = (ev) => { if (!st.trip) throw new Error(`Event "${ev.type}" needs an active trip`); return st.trip; };

    for (const ev of scn.events) {
      const t = ev.t !== undefined ? time(ev.t, sc) : ev.from !== undefined ? time(ev.from, sc) : 0;
      switch (ev.type) {
        case 'unlock': {
          const idx = ev.slot || 0;
          const slot = slots[idx];
          const res = st.reservations[idx];
          const money = resolve(ev.money || scn.money || {}, sc);
          const active = st.trip && !st.trip.closed && st.trip.billing;
          const r = E.checkUnlock({
            t, cfg, discipline: d, money,
            reservation: res && (res.state === 'RESERVED' || res.state === 'ASSIGNED') ? { slotStart: slot.start } : null,
            scooter: resolve(ev.scooter || {}, sc),
            rider: Object.assign({ activeSession: active }, resolve(ev.rider || {}, sc)),
          });
          st.unlocks.push(r);
          log(t, r.ok ? 'Unlock checks passed' : 'Unlock refused: ' + r.failures.join(', '), '§5.2');
          if (r.ok) {
            const tripSlots = rider.type === '3plus' ? slots.filter((s, i) => i >= idx && st.reservations[i].state !== 'CANCELLED') : [slot];
            st.trip = new E.Trip({ riderId: rider.id, riderType: rider.type, slots: tripSlots, startMin: t, cfg });
            st.trips.push(st.trip);
            res.unlocked = true;
            drain();
          }
          break;
        }
        case 'drive': {
          const tr = need(ev);
          const from = time(ev.from, sc), to = time(ev.to, sc);
          const km = resolve(ev.km, sc);
          const steps = Math.max(1, Math.round(to - from));
          for (let i = 1; i <= steps; i++) { tr.addKm(km / steps, from + (i * (to - from)) / steps, ctx); drain(); }
          break;
        }
        case 'wait': {
          const tr = need(ev);
          const from = time(ev.from, sc), to = time(ev.to, sc);
          for (let m = from + 1; m <= to; m++) { tr.tick(m, ctx); drain(); }
          break;
        }
        case 'park': need(ev).markParked(t, ctx); drain(); break;
        case 'move': need(ev).markMoving(); drain(); break;
        case 'endRide': {
          const tr = need(ev);
          tr.endRide(t, ctx); drain();
          if (ev.staff !== false) { tr.staffConfirm(ev.staffAt ? time(ev.staffAt, sc) : t); drain(); }
          break;
        }
        case 'arriveHub': need(ev).staffConfirm(t); drain(); break;
        case 'autoEnd': need(ev).autoEnd(t); drain(); break;
        case 'restaurantDelay': need(ev).restaurantDelay(resolve(ev.minutes, sc), t, ctx); drain(); break;
        case 'breakdown': {
          need(ev).breakdown(t, ctx); drain();
          if (ev.choice === 'end') {
            st.slotCancelled = true;
            warn({ category: 'BOTH', reason: 'Breakdown → End session', rule: '§9.1' }, t);
          } else {
            const back = resolve(ev.backOnlineAfterMin, sc);
            if (back > cfg.breakdown_continue_window_minutes) warn({ category: 'BOTH', reason: `Breakdown → Continue, not back online within ${cfg.breakdown_continue_window_minutes} min`, rule: '§9.1' }, t + back);
            else log(t + back, `Back online after ${back} min — no warning`, '§9.1');
          }
          break;
        }
        case 'emergency': need(ev).emergency(t, ev.canReturn !== false, ctx); st.slotCancelled = true; drain(); break;
        case 'accident': {
          need(ev).accident(t, ctx); drain();
          if (ev.riderCaused) {
            d.damageCount++;
            if (d.damageCount >= 2) {
              st.assumptions.add('A5');
              ledger(t, 'DAMAGE', E.CONST.insurance_excess_paise, `insurance excess, damage #${d.damageCount} (A5)`);
            } else log(t, 'First rider-caused damage — free (lifetime allowance used)', '§12.1');
          }
          break;
        }
        case 'theft': need(ev).theft(t, ctx); drain(); break;
        case 'faultSwap': need(ev).faultSwap(t, ev.valid !== false, ctx); drain(); break;
        case 'cancel': {
          const idxs = ev.slots || [0];
          const w = E.cancellationWarning({ t, slotStarts: idxs.map((i) => slots[i].start), evReserved: ev.evReserved !== false, d, cfg });
          if (w.assumption) st.assumptions.add(w.assumption);
          if (w.category) warn({ category: w.category, reason: w.why, rule: w.rule }, t);
          else log(t, w.why + ' — no warning', w.rule);
          idxs.forEach((i) => { st.reservations[i].state = 'CANCELLED'; });
          if (st.trip && st.trip.billing && rider.type === '3plus') { st.trip.cancelRemaining(t, ctx); drain(); }
          break;
        }
        case 'noShow': {
          const idx = ev.slot || 0;
          const res = st.reservations[idx];
          if (!res.unlocked && t > slots[idx].start + cfg.no_show_minutes) {
            res.state = 'EXPIRED_NO_SHOW';
            log(t, 'Reservation expired — EV no-show, spot freed', '§3.5');
            warn({ category: 'EV', reason: 'EV no-show', rule: '§3.5' }, t);
          } else log(t, 'Not a no-show yet', '§3.5');
          break;
        }
        case 'immobilize': need(ev).adminImmobilize(t, ev.stationary !== false, ctx); drain(); break;
        case 'fine': {
          const amt = resolve(ev.amountPaise, sc);
          ledger(t, 'FINE', amt, 'e-challan');
          warn({ category: 'EV', reason: 'Traffic fine (e-challan)', rule: '§12.3' }, t);
          break;
        }
        case 'settle': {
          const ded = ev.deductionsPaise !== undefined ? resolve(ev.deductionsPaise, sc) : st.ledger.reduce((a, l) => a + l.paise, 0);
          st.settlement = E.settleWeek({ cfg, deductionsPaise: ded, weeklyEarningsPaise: resolve(ev.weeklyEarningsPaise, sc), depositHeldPaise: ev.depositHeldPaise !== undefined ? resolve(ev.depositHeldPaise, sc) : undefined });
          log(t, `Weekly settlement: ${E.rupees(st.settlement.fromEarningsPaise)} from earnings, ${E.rupees(st.settlement.fromDepositPaise)} from deposit, ${E.rupees(st.settlement.carryForwardPaise)} carried forward`, '§11.3');
          break;
        }
        default: throw new Error('Unknown event type: ' + ev.type);
      }
    }
    drain();

    const last = st.trips[st.trips.length - 1];
    const seg = last ? Object.fromEntries(Object.entries(last.seg).map(([k, v]) => [k, E.round2(v)])) : {};
    return {
      _log: st.log,
      totalPaise: st.ledger.reduce((a, l) => a + l.paise, 0),
      tripCostPaise: last ? last.cost().total : 0,
      tripCosts: st.trips.map((tr) => tr.cost().total),
      tripsTotalPaise: st.trips.reduce((a, tr) => a + tr.cost().total, 0),
      trips: st.trips.length,
      seg,
      warnings: st.warnings.map((w) => w.category),
      warningCount: st.warnings.length,
      penaltyPaise: st.warnings.reduce((a, w) => a + w.penaltyPaise, 0),
      banDays: st.warnings.reduce((a, w) => Math.max(a, w.banDays), 0),
      noIncentive: st.warnings.some((w) => w.noIncentive),
      blockPending: d.blockPending,
      tripPhase: last ? last.phase : null,
      stopReason: last ? last.stopReason : null,
      billingStop: last ? E.hhmm(last.billingStopMin) : null,
      graceKmAllowance: last && last.grace ? last.grace.kmAllowance : null,
      graceTimeAllowance: last && last.grace ? last.grace.timeAllowance : null,
      graceExtensionMin: last ? last.restaurantDelayMin : 0,
      graceCount: last ? last.graceCount : 0,
      unlockOk: st.unlocks.map((u) => u.ok),
      unlockFailures: st.unlocks.flatMap((u) => u.failures),
      allowedPaise: st.unlocks.length ? st.unlocks[st.unlocks.length - 1].allowedPaise : null,
      reservationStates: st.reservations.map((r) => r.state),
      slotCancelled: st.slotCancelled,
      immobilizeRefused: st.refusals,
      assumptions: Array.from(new Set([...st.assumptions, ...st.trips.flatMap((tr) => [...tr.assumptionsUsed])])).sort(),
      settlement: st.settlement,
    };
  }

  function runPool(scn, cfg, sc) {
    const pool = new E.Pool(cfg, () => resolve(scn.scooters, sc));
    const log = [];
    const evHours = {}, types = {}, bookings = {}, top = {};
    let assigned = [];
    for (const ev of scn.events) {
      const t = time(ev.t, sc);
      if (ev.type === 'book') {
        const hours = ev.slots.map((s) => Math.floor(E.parseHHMM(s) / 60));
        evHours[ev.rider] = hours;
        const r = E.book(pool, { id: ev.rider }, hours, t, cfg);
        types[ev.rider] = r.type;
        bookings[ev.rider] = r.status;
        if (r.top) top[ev.rider] = true;
        log.push({ t: E.hhmm(t), msg: `${ev.rider} books ${hours.length} EV slot(s): ${r.status} — ${r.why}`, rule: r.rule });
      } else if (ev.type === 'release') {
        const hrs = ev.hours === 'all' || !ev.hours ? (evHours[ev.rider] ? E.custodySpan(evHours[ev.rider], types[ev.rider]) : []) : ev.hours;
        pool.release(ev.rider, hrs);
        log.push({ t: E.hhmm(t), msg: `${ev.rider} releases their spot`, rule: '§3.4' });
      } else if (ev.type === 'assign') {
        const hour = Math.floor(E.parseHHMM(ev.slot) / 60);
        const a = E.assignQueue(pool, hour, t, { typeOf: (id) => types[id], evHoursOf: (id) => evHours[id] });
        assigned = assigned.concat(a.map((x) => x.riderId));
        log.push({ t: E.hhmm(t), msg: a.length ? `Assigned for ${ev.slot}: ${a.map((x) => x.riderId).join(', ')}` : `No free spot for ${ev.slot}`, rule: '§3.4' });
      } else throw new Error('Unknown pool event: ' + ev.type);
    }
    const queuePos = {};
    Object.keys(evHours).forEach((id) => {
      const h = Math.min(...evHours[id]);
      queuePos[id] = pool.position(id, h);
    });
    return { _log: log, bookings, top, assigned, queuePos };
  }

  function runAll(scenarios, cfg) {
    return scenarios.map((s) => runScenario(s, cfg));
  }

  const api = { runScenario, runAll, evalFormula, resolve, scopeOf };
  root.WTests = api;
  if (typeof module !== 'undefined') module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
