/*
 * testrunner.js — runs scenarios (web/js/scenarios.js) against the engine.
 *
 * Any value written as a string starting with "=" is a formula over the
 * rulebook values, e.g. "=21*in_slot_rate_paise_per_km". Times are "HH:MM"
 * or a formula giving minutes since midnight. Because expectations are
 * formulas, tests stay valid when you change a rate in the editor; they fail
 * only when the behaviour changes.
 *
 * A scenario is compiled into a list of timed steps (one per event, one per
 * minute while driving or waiting). The terminal runner executes them all at
 * once; the scenario player in the app executes them as its clock advances,
 * so what you watch is exactly what the test checks.
 */
(function (root) {
  'use strict';
  const E = root.WEngine || (typeof require !== 'undefined' ? require('./engine.js') : null);
  const SL = root.WSlots || (typeof require !== 'undefined' ? require('./slots.js') : null);

  const MATH = { min: Math.min, max: Math.max, round: Math.round, floor: Math.floor, ceil: Math.ceil, abs: Math.abs };

  function scopeOf(cfg) {
    const s = {};
    Object.keys(cfg).forEach((k) => { if (typeof cfg[k] === 'number') s[k] = cfg[k]; });
    Object.assign(s, E.CONST, SL.scope());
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

  /** Compare a finished run's results with the scenario's expectations. */
  function check(scn, actual, sc) {
    return Object.keys(scn.expect || {}).map((key) => {
      let expected;
      try { expected = resolve(scn.expect[key], sc); } catch (e) { return { key, expected: '(error)', actual: getPath(actual, key), pass: false, error: e.message }; }
      const a = getPath(actual, key);
      return { key, expected, actual: a, pass: same(a, expected, /paise|cost/i.test(key) ? 1 : 0.01) };
    });
  }

  /** Compile a scenario into timed steps. Returns { kind, st, steps, finish(), scope, cfg }. */
  function compile(scn, baseCfg) {
    const cfg = Object.assign({}, baseCfg, scn.config || {});
    const sc = scopeOf(cfg);
    return scn.kind === 'pool' ? compilePool(scn, cfg, sc) : compileRider(scn, cfg, sc);
  }

  function runScenario(scn, baseCfg) {
    try {
      const run = compile(scn, baseCfg);
      for (const s of run.steps) s.run();
      const actual = run.finish();
      const checks = check(scn, actual, run.scope);
      return { id: scn.id, title: scn.title, rules: scn.rules || [], pass: checks.every((c) => c.pass), checks, log: actual._log || [], actual };
    } catch (e) {
      return { id: scn.id, title: scn.title, rules: scn.rules || [], pass: false, checks: [], log: [], error: e.message + (e.stack ? '\n' + e.stack.split('\n').slice(1, 3).join('\n') : '') };
    }
  }

  // ------------------------------------------------------------------ rider scenarios
  function compileRider(scn, cfg0, sc) {
    let cfg = cfg0;
    // slots are day-part names ("lunch") or explicit ["HH:MM","HH:MM"] pairs
    const slots = (scn.slots || []).map((x) => (Array.isArray(x) ? { start: time(x[0], sc), end: time(x[1], sc) } : { start: SL.startOf(SL.index(x)), end: SL.endOf(SL.index(x)), id: SL.index(x) }));
    const rider = Object.assign({ id: 'R1', type: '1to2' }, resolve(scn.rider || {}, sc));
    const d = E.createDiscipline(rider.discipline);
    const st = {
      trip: null, trips: [], ledger: [], warnings: [], log: [], unlocks: [], assumptions: new Set(), refusals: 0,
      reservations: slots.map(() => ({ state: 'RESERVED', unlocked: false, assignedAt: null })), slotCancelled: false, settlement: null,
      adminAlerts: 0, swapRejected: 0, topOfQueueNext: false, returnDeadline: null, disputes: [], split: null, settledAt: null,
      ei: -1, t: null, discipline: d, slots, rider, companyPaysFines: 0,
    };
    const graceQueue = [].concat(scn.grace || []).map((g) => resolve(g, sc));
    let graceIdx = 0;
    const ctx = { graceContext: () => graceQueue[Math.min(graceIdx++, graceQueue.length - 1)] || { stage: 'none' } };

    const log = (t, msg, rule, extra) => st.log.push(Object.assign({ t: E.hhmm(t), tMin: t, ei: st.ei, msg, rule: rule || '', kind: 'info' }, extra || {}));
    const ledger = (t, type, paise, ref) => {
      st.ledger.push({ t, type, paise, ref });
      log(t, `Ledger ${paise < 0 ? 'credit' : 'debit'} ${E.rupees(Math.abs(paise))} (${type}${ref ? ': ' + ref : ''})`, '§11.5', { kind: 'money' });
    };
    const warn = (w, t) => {
      const r = E.applyWarning(d, w.category, w.reason, t, cfg, w.rule);
      st.warnings.push(r);
      if (r.assumption) st.assumptions.add(r.assumption);
      log(t, `${w.category} warning: ${w.reason} (month ${r.monthCount}/${cfg.monthly_warning_limit})` + (r.crossed ? ` — limit crossed: ${E.consequenceText(r) || 'no consequence'}` : '') + (r.blockPending ? ' — lifetime limit reached, block waits for admin confirmation' : ''), w.rule, { warn: true, kind: 'warn', assumption: r.assumption });
      if (r.penaltyPaise) ledger(t, 'PENALTY', r.penaltyPaise, 'warning limit crossed');
    };
    const kindOf = (ev) => ev.warning ? 'info' : ev.refused || ev.type === 'GRACE_BREACHED' || ev.type === 'SWAP_REJECTED' ? 'alert' : ev.type === 'TRIP_CLOSED' || ev.type === 'AUTO_ENDED' ? 'money' : ev.type === 'GRACE_STARTED' || ev.type === 'TRIP_STARTED' ? 'good' : 'info';
    const drain = () => {
      const tr = st.trip;
      if (!tr) return;
      for (const ev of tr.drainEvents()) {
        log(ev.t, ev.msg, ev.rule, { assumption: ev.assumption, kind: kindOf(ev), type: ev.type });
        if (ev.assumption) st.assumptions.add(ev.assumption);
        if (ev.refused) st.refusals++;
        if (ev.type === 'SWAP_REJECTED') st.swapRejected++;
        if (ev.warning) warn(ev.warning, ev.t);
      }
      if (tr.closed && !tr._ledgered) {
        tr._ledgered = true;
        const c = tr.cost();
        if (c.total > 0) ledger(tr.closedMin, 'TRIP', c.total, tr.id);
      }
    };
    const need = (ev) => { if (!st.trip) throw new Error(`Event "${ev.type}" needs an active trip`); return st.trip; };
    const deadlineOf = (i) => Math.max(slots[i].start, st.reservations[i].assignedAt === null ? -Infinity : st.reservations[i].assignedAt) + cfg.no_show_minutes;

    const steps = [];
    const push = (ei, t, run, o) => steps.push(Object.assign({ ei, t, run: () => { st.ei = ei; st.t = t; run(); } }, o || {}));

    scn.events.forEach((ev, ei) => {
      const t = ev.t !== undefined ? time(ev.t, sc) : ev.from !== undefined ? time(ev.from, sc) : 0;
      switch (ev.type) {
        case 'drive': {
          const from = time(ev.from, sc), to = time(ev.to, sc);
          const km = resolve(ev.km, sc);
          const n = Math.max(1, Math.round(to - from));
          for (let i = 1; i <= n; i++) {
            const ti = from + (i * (to - from)) / n;
            push(ei, ti, () => { need(ev).addKm(km / n, ti, ctx); drain(); }, { motion: 'drive', from, to });
          }
          return;
        }
        case 'wait': {
          const from = time(ev.from, sc), to = time(ev.to, sc);
          if (to <= from) push(ei, from, () => {}, { motion: 'wait', idle: true });
          for (let m = from + 1; m <= to; m++) push(ei, m, () => { need(ev).tick(m, ctx); drain(); }, { motion: 'wait', idle: true, from, to });
          return;
        }
        default:
          push(ei, t, () => point(ev, t));
      }
    });
    push(scn.events.length, steps.length ? steps[steps.length - 1].t : 0, () => drain(), { final: true });

    function point(ev, t) {
      switch (ev.type) {
        case 'unlock': {
          const idx = ev.slot || 0;
          const slot = slots[idx];
          const res = st.reservations[idx];
          const money = resolve(ev.money || scn.money || {}, sc);
          const active = st.trip && !st.trip.closed && st.trip.billing;
          const r = E.checkUnlock({
            t, cfg, discipline: d, money,
            reservation: res && (res.state === 'RESERVED' || res.state === 'ASSIGNED') ? { slotStart: slot.start, deadline: deadlineOf(idx) } : null,
            scooter: resolve(ev.scooter || {}, sc),
            rider: Object.assign({ activeSession: active }, resolve(ev.rider || {}, sc)),
            wangozSlotValid: ev.wangozSlotValid,
          });
          st.unlocks.push(r);
          if (r.ok) log(t, 'QR scanned — all unlock checks passed, MOBILIZE sent, staff hand over the key', '§5.2', { kind: 'good' });
          else {
            const c = r.checks.find((x) => !x.ok);
            log(t, `Unlock refused — ${r.checks.filter((x) => !x.ok).map((x) => x.label + (x.detail ? ` (${x.detail})` : '')).join('; ')}`, c ? c.rule : '§5.2', { kind: 'alert' });
          }
          if (r.ok) {
            const tripSlots = rider.type === '3plus' ? slots.filter((s, i) => i >= idx && st.reservations[i].state !== 'CANCELLED') : [slot];
            st.trip = new E.Trip({ riderId: rider.id, riderType: rider.type, slots: tripSlots, startMin: t, cfg });
            st.trips.push(st.trip);
            st.trip._resIdx = idx;
            res.unlocked = true;
            res.state = 'CONSUMED';
            drain();
          }
          break;
        }
        case 'park': {
          const tr = need(ev);
          if (tr.markParked(t, ctx)) log(t, 'Parked inside the hub, ignition off — but End Ride not tapped', '§8.3');
          drain();
          break;
        }
        case 'move': need(ev).markMoving(); log(t, 'Scooter moves again — idle timer reset, billing continues as normal', '§8.3'); drain(); break;
        case 'endRide': {
          const tr = need(ev);
          tr.endRide(t, ctx); drain();
          if (ev.staff !== false) { const at = ev.staffAt ? time(ev.staffAt, sc) : t; tr.staffConfirm(at); drain(); }
          break;
        }
        case 'endRidePhoto': need(ev).endRideWithPhoto(t, ctx); drain(); break;
        case 'photoRejected': need(ev).photoRejected(t); drain(); break;
        case 'staffConfirm': need(ev).staffConfirm(t); drain(); break;
        case 'arriveHub': {
          const tr = need(ev);
          if (st.returnDeadline !== null && t > st.returnDeadline) {
            st.adminAlerts++;
            log(t, `Returned after the deadline (${E.hhmm(st.returnDeadline)}) — admin alert only, no extra charge`, '§9.2', { kind: 'alert', assumption: 'A8' });
            st.assumptions.add('A8');
          }
          tr.staffConfirm(t); drain();
          break;
        }
        case 'autoEnd': {
          const tr = need(ev);
          if (!tr.autoEnd(t)) log(t, 'Hub idle auto-end does not fire — the trip keeps running', '§8.3');
          drain();
          break;
        }
        case 'restaurantDelay': need(ev).restaurantDelay(resolve(ev.minutes, sc), t, ctx); drain(); break;
        case 'breakdown': {
          need(ev).breakdown(t, ctx); drain();
          if (ev.choice === 'end') {
            st.slotCancelled = true;
            log(t, 'Rider chooses to end the session — the Wangoz slot is cancelled', '§9.1');
            warn({ category: 'BOTH', reason: 'Breakdown → End session', rule: '§9.1' }, t);
          } else {
            const back = resolve(ev.backOnlineAfterMin, sc);
            log(t, `Rider chooses to continue — Wangoz pauses orders for ${cfg.breakdown_continue_window_minutes} min`, '§9.1');
            if (back > cfg.breakdown_continue_window_minutes) {
              st.adminAlerts++;
              warn({ category: 'BOTH', reason: `Breakdown → Continue, not back online within ${cfg.breakdown_continue_window_minutes} min`, rule: '§9.1' }, t + back);
            } else log(t + back, `Back online after ${back} min — no warning`, '§9.1', { kind: 'good' });
          }
          if (ev.falseBreakdown) {
            const at = t + (ev.reviewAfterMin || 90);
            log(at, 'Technician found no fault — false breakdown, treated as a personal emergency', '§9.1', { kind: 'alert' });
            warn({ category: 'BOTH', reason: 'False breakdown', rule: '§9.1' }, at);
          }
          break;
        }
        case 'emergency': {
          const canReturn = ev.canReturn !== false;
          need(ev).emergency(t, canReturn, ctx); st.slotCancelled = true;
          if (canReturn && ev.routeMinToHub !== undefined) {
            st.returnDeadline = t + resolve(ev.routeMinToHub, sc) + E.CONST.return_deadline_buffer_minutes;
            log(t, `Returning deadline ${E.hhmm(st.returnDeadline)} (route time + ${E.CONST.return_deadline_buffer_minutes} min)`, '§9.2', { assumption: 'A8' });
          }
          if (!canReturn) log(t, 'Rider cannot bring the scooter back — admin arranges pickup', '§9.2');
          drain();
          break;
        }
        case 'accident': {
          need(ev).accident(t, ctx); drain();
          if (ev.riderCaused) {
            d.damageCount++;
            if (d.damageCount >= 2) {
              st.assumptions.add('A5');
              ledger(t, 'DAMAGE', E.CONST.insurance_excess_paise, `insurance excess, damage #${d.damageCount} (A5)`);
            } else log(t, 'First rider-caused damage — covered by the one free lifetime incident, no charge', '§12.1', { kind: 'good' });
          }
          log(t, 'Admin reviews the accident before any warning or charge decision', '§9.3');
          break;
        }
        case 'theft': {
          need(ev).theft(t, ctx); drain();
          log(t, 'FIR filed and key returned — no rider liability; admin immobilises once stationary', '§12.2');
          break;
        }
        case 'forceEnd': need(ev).forceEnd(t, ctx); drain(); break;
        case 'faultSwap': {
          const tr = need(ev);
          const res = tr.faultSwap(t, ev.valid !== false, ctx); drain();
          if (res === 'swapped' && !ev.noScooterFree) {
            const r0 = st.reservations[tr._resIdx || 0];
            r0.state = 'RESERVED'; r0.unlocked = false;
            log(t, 'Reservation stays valid — rider can unlock another free scooter', '§5.4');
          }
          if (res === 'swapped' && ev.noScooterFree) {
            st.topOfQueueNext = true;
            log(t, 'No other scooter free — rider uses own vehicle for this slot and goes to the top of the queue for the next one', '§5.4');
          }
          break;
        }
        case 'cancel': {
          const idxs = ev.slots || [0];
          const w = E.cancellationWarning({ t, slotStarts: idxs.map((i) => slots[i].start), evReserved: ev.evReserved !== false, d, cfg });
          if (w.assumption) st.assumptions.add(w.assumption);
          log(t, `Wangoz slot${idxs.length > 1 ? 's' : ''} cancelled — EV reservation auto-cancelled (one combined event)`, '§3.6');
          if (w.category) warn({ category: w.category, reason: w.why, rule: w.rule }, t);
          else log(t, w.why + ' — no warning', w.rule, { kind: 'good' });
          idxs.forEach((i) => { st.reservations[i].state = 'CANCELLED'; });
          if (st.trip && st.trip.billing && rider.type === '3plus') { st.trip.cancelRemaining(t, ctx); drain(); }
          break;
        }
        case 'assigned': {
          const idx = ev.slot || 0;
          st.reservations[idx].assignedAt = t;
          st.reservations[idx].state = 'ASSIGNED';
          log(t, `Freed scooter assigned from the queue — no-show timer runs to ${E.hhmm(deadlineOf(idx))} (assignment + ${cfg.no_show_minutes} min)`, '§3.4', { kind: 'good' });
          break;
        }
        case 'noShow': {
          const idx = ev.slot || 0;
          const res = st.reservations[idx];
          if (!res.unlocked && t > deadlineOf(idx)) {
            res.state = 'EXPIRED_NO_SHOW';
            if (ev.atHub) {
              st.assumptions.add('A11');
              log(t, 'Reservation expired while the rider waited at the hub with no scooter physically free — no warning', '§3.5', { kind: 'alert', assumption: 'A11' });
            } else {
              log(t, 'EV not collected by the deadline — EXPIRED_NO_SHOW, spot freed', '§3.5', { kind: 'alert' });
              warn({ category: 'EV', reason: 'EV no-show', rule: '§3.5' }, t);
            }
          } else log(t, `Not a no-show yet — deadline is ${E.hhmm(deadlineOf(idx))}`, '§3.5');
          break;
        }
        case 'immobilize': need(ev).adminImmobilize(t, ev.stationary !== false, ctx); drain(); break;
        case 'fine': {
          const amt = resolve(ev.amountPaise, sc);
          if (ev.session === false) {
            st.companyPaysFines += amt;
            log(t, `Traffic fine ${E.rupees(amt)} at a time with no active session — company responsibility, no warning`, '§12.3', { kind: 'good' });
            break;
          }
          log(t, `Admin entered a traffic fine of ${E.rupees(amt)}, matched to this rider's trip`, '§12.3');
          ledger(t, 'FINE', amt, 'e-challan');
          warn({ category: 'EV', reason: 'Traffic fine (e-challan)', rule: '§12.3' }, t);
          break;
        }
        case 'rateChange': {
          const set = resolve(ev.set, sc);
          cfg = Object.assign({}, cfg, set);
          log(t, `Admin changes rates: ${Object.keys(set).map((k) => `${k} → ${/paise/.test(k) ? E.rupees(set[k]) : set[k]}`).join(', ')} — running trips keep their locked rates`, '§2.1');
          break;
        }
        case 'cutoff': {
          const tr = need(ev);
          tr.tick(t, ctx); drain();
          st.split = { atPaise: tr.cost().total };
          log(t, `Weekly settlement cutoff with the trip still active — ${E.rupees(st.split.atPaise)} so far goes into this week`, '§11.4');
          break;
        }
        case 'settle': {
          const ded = ev.deductionsPaise !== undefined ? resolve(ev.deductionsPaise, sc) : st.ledger.reduce((a, l) => a + l.paise, 0);
          st.settlement = E.settleWeek({ cfg, deductionsPaise: ded, weeklyEarningsPaise: resolve(ev.weeklyEarningsPaise, sc), depositHeldPaise: ev.depositHeldPaise !== undefined ? resolve(ev.depositHeldPaise, sc) : undefined });
          st.settledAt = t;
          log(t, `Weekly settlement: ${E.rupees(st.settlement.fromEarningsPaise)} from earnings, ${E.rupees(st.settlement.fromDepositPaise)} from deposit, ${E.rupees(st.settlement.carryForwardPaise)} carried forward${st.settlement.evBlocked ? ' — EV access blocked until cleared' : ''}`, '§11.3', { kind: 'money' });
          break;
        }
        case 'dispute': {
          const tr = st.trips[ev.trip || 0];
          if (!tr || tr.closedMin === null) throw new Error('dispute needs a closed trip');
          const hrs = Math.round(((t - tr.closedMin) / 60) * 10) / 10;
          if (t - tr.closedMin > cfg.dispute_window_hours * 60) {
            st.disputes.push({ status: 'REJECTED_LATE', week: null, creditPaise: 0 });
            log(t, `Km dispute raised ${hrs} h after the ride — outside the ${cfg.dispute_window_hours} h window, not accepted`, '§7.5', { kind: 'alert' });
            break;
          }
          st.openDisputes = (st.openDisputes || []).concat([{ raisedAt: t, tr }]);
          log(t, `Km dispute raised ${hrs} h after the ride — inside the ${cfg.dispute_window_hours} h window, goes to the admin queue`, '§7.5');
          break;
        }
        case 'disputeResolve': {
          const open = (st.openDisputes || []).shift();
          if (!open) throw new Error('disputeResolve needs an open dispute');
          const dd = E.disputeDecision({ cfg, closedMin: open.tr.closedMin, raisedAt: open.raisedAt, resolvedAt: t, accepted: ev.accepted !== false, settledAt: st.settledAt });
          const credit = resolve(ev.creditPaise || 0, sc);
          dd.creditPaise = dd.status === 'CREDITED' ? credit : 0;
          st.disputes.push(dd);
          if (dd.slaMissed) { st.adminAlerts++; log(t, `Resolved ${Math.round((t - open.raisedAt) / 6) / 10} h after it was raised — past the ${cfg.dispute_sla_hours} h target, internal alert only`, '§7.5', { kind: 'alert' }); }
          if (dd.status === 'CREDITED') {
            st.ledger.push({ t, type: 'CREDIT', paise: -credit, ref: 'dispute', week: dd.week });
            log(t, `Dispute accepted — credit ${E.rupees(credit)} paid in ${dd.week === 'NEXT_WEEK' ? "next week's settlement (the trip was already settled)" : "this week's settlement"}`, '§7.5', { kind: 'money' });
          } else log(t, 'Dispute rejected by admin', '§7.5');
          break;
        }
        default: throw new Error('Unknown event type: ' + ev.type);
      }
    }

    function finish() {
      drain();
      const last = st.trips[st.trips.length - 1];
      const seg = last ? Object.fromEntries(Object.entries(last.seg).map(([k, v]) => [k, E.round2(v)])) : {};
      const split = st.split && last ? { thisWeekPaise: st.split.atPaise, nextWeekPaise: last.cost().total - st.split.atPaise } : null;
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
        billingStopMin: last ? last.billingStopMin : null,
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
        adminAlerts: st.adminAlerts,
        swapRejected: st.swapRejected,
        topOfQueueNext: st.topOfQueueNext,
        companyPaysFinesPaise: st.companyPaysFines,
        disputes: st.disputes.map((x) => x.status),
        disputeWeeks: st.disputes.map((x) => x.week),
        creditPaise: st.disputes.reduce((a, x) => a + (x.creditPaise || 0), 0),
        split,
        assumptions: Array.from(new Set([...st.assumptions, ...st.trips.flatMap((tr) => [...tr.assumptionsUsed])])).sort(),
        settlement: st.settlement,
      };
    }

    return { kind: 'rider', st, steps, finish, scope: sc, cfg: () => cfg, slots, rider, discipline: d };
  }

  // ------------------------------------------------------------------ pool scenarios
  function compilePool(scn, cfg, sc) {
    const pool = new E.Pool(cfg, () => resolve(scn.scooters, sc));
    const st = { pool, log: [], evHours: {}, types: {}, bookings: {}, top: {}, status: {}, assigned: [], downgraded: {}, riders: [], ei: -1, t: null };
    const log = (t, msg, rule, extra) => st.log.push(Object.assign({ t: E.hhmm(t), tMin: t, ei: st.ei, msg, rule: rule || '', kind: 'info' }, extra || {}));
    const hrs = (list) => list.map((s) => SL.index(s));
    const names = (list) => list.map((i) => SL.nameOf(i)).join(', ');
    const seen = (id) => { if (!st.riders.includes(id)) st.riders.push(id); };
    const steps = [];
    scn.events.forEach((ev, ei) => {
      const t = time(ev.t, sc);
      steps.push({ ei, t, run: () => { st.ei = ei; st.t = t; point(ev, t); } });
    });

    function point(ev, t) {
      if (ev.type === 'book') {
        seen(ev.rider);
        const hours = ev.add && st.evHours[ev.rider] ? Array.from(new Set(st.evHours[ev.rider].concat(hrs(ev.slots)))).sort((a, b) => a - b) : hrs(ev.slots);
        const r = E.book(pool, { id: ev.rider, evBanned: ev.banned, licenceValid: ev.licenceValid }, hours, t, cfg);
        if (r.status !== 'REJECTED') st.evHours[ev.rider] = hours;
        st.types[ev.rider] = r.type;
        st.bookings[ev.rider] = r.status;
        st.status[ev.rider] = r.status;
        st.top[ev.rider] = !!r.top;
        log(t, `${ev.rider} ${ev.add ? 'adds a slot — now' : 'books'} ${hours.length} EV slot(s) (${names(hours)}): ${r.status} — ${r.why}`, r.rule, { kind: r.status === 'RESERVED' ? 'good' : r.status === 'REJECTED' ? 'alert' : 'info', riderId: ev.rider });
      } else if (ev.type === 'release') {
        seen(ev.rider);
        const h = ev.hours === 'all' || !ev.hours ? (st.evHours[ev.rider] ? E.custodySpan(st.evHours[ev.rider], st.types[ev.rider]) : []) : ev.hours;
        pool.release(ev.rider, h);
        st.status[ev.rider] = 'RELEASED';
        log(t, `${ev.rider} gives up their spot${ev.why ? ' (' + ev.why + ')' : ''} — a scooter is free again`, '§3.4', { riderId: ev.rider });
      } else if (ev.type === 'cancel') {
        seen(ev.rider);
        const res = E.cancelSlots(pool, ev.rider, st.evHours[ev.rider] || [], hrs(ev.slots), t, cfg);
        st.evHours[ev.rider] = res.remaining;
        st.types[ev.rider] = res.type;
        if (res.downgraded) { st.downgraded[ev.rider] = true; st.bookings[ev.rider] = 'QUEUED'; st.status[ev.rider] = 'QUEUED'; }
        log(t, `${ev.rider} cancels ${names(hrs(ev.slots))} — ${res.why}`, res.rule, { kind: res.downgraded ? 'alert' : 'info', riderId: ev.rider });
      } else if (ev.type === 'assign') {
        const hour = SL.index(ev.slot);
        const slotName = SL.nameOf(hour);
        const online = ev.online || [];
        online.forEach((id) => log(t, `${id} is already online on their own vehicle for the ${slotName} slot — skipped`, '§3.4', { riderId: id }));
        const a = E.assignQueue(pool, hour, t, { typeOf: (id) => st.types[id], evHoursOf: (id) => st.evHours[id], eligible: (id) => !online.includes(id) });
        st.assigned = st.assigned.concat(a.map((x) => x.riderId));
        a.forEach((x) => { st.status[x.riderId] = 'ASSIGNED'; });
        log(t, a.length ? `Queue assignment for the ${slotName} slot: ${a.map((x) => x.riderId).join(', ')} assigned and notified` : `Queue assignment for the ${slotName} slot: no free spot`, '§3.4', { kind: a.length ? 'good' : 'info' });
      } else throw new Error('Unknown pool event: ' + ev.type);
    }

    function finish() {
      const queuePos = {};
      Object.keys(st.evHours).forEach((id) => {
        const h = st.evHours[id].length ? Math.min(...st.evHours[id]) : null;
        queuePos[id] = h === null ? null : pool.position(id, h);
      });
      return { _log: st.log, bookings: st.bookings, top: st.top, assigned: st.assigned, queuePos, downgraded: st.downgraded };
    }
    return { kind: 'pool', st, steps, finish, scope: sc, cfg: () => cfg };
  }

  function runAll(scenarios, cfg) {
    return scenarios.map((s) => runScenario(s, cfg));
  }

  const api = { runScenario, runAll, compile, check, evalFormula, resolve, scopeOf, time };
  root.WTests = api;
  if (typeof module !== 'undefined') module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
