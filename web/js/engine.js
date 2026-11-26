/*
 * engine.js — the Wangoz.EV rules as code.
 *
 * Pure logic, no map and no UI. Both the game simulation and the test runner
 * drive these objects with timestamps (minutes since midnight) and distances
 * (km). Every value comes from the §2 config parsed out of the rulebook.
 *
 * Events emitted by a Trip carry a `rule` (section of the MD) and, where the
 * rulebook is undecided, an `assumption` id from ASSUMPTIONS.
 */
(function (root) {
  'use strict';
  const SL = root.WSlots || (typeof require !== 'undefined' ? require('./slots.js') : null);

  const ASSUMPTIONS = {
    A1: { ref: '§4.3 / §21.2', text: 'After the cancellation grace, billing stays at the overtime km rate until the scooter is returned (no per-minute phase), as the rule is currently written.' },
    A2: { ref: '§10.2 / §21.3', text: 'The 4th+ early cancellation in a month gives a Wangoz warning, or a Both warning if an EV was reserved.' },
    A3: { ref: '§8.3 / §21.4', text: 'Hub idle auto-ended trips close straight away; hub staff collect the key on their next round.' },
    A4: { ref: '§10.1', text: '"Crossing the limit" means the warning that takes the monthly count above the limit (the 3rd warning when the limit is 2).' },
    A5: { ref: '§12.1', text: 'The insurance excess amount is not in the rulebook; the simulator uses ₹2,000.' },
    A6: { ref: '§5.1 / §19 P3', text: 'Battery % checks are skipped until battery reading is confirmed.' },
    A7: { ref: '§4.1 / §3.1', text: "A 3+ rider's scooter stays out of the pool during their breaks, because they keep it." },
    A8: { ref: '§9.2', text: 'The returning deadline buffer after a personal emergency is a fixed 15 min (it is not a §2 value).' },
    A9: { ref: '§10.2', text: 'The cancellation warning window is a fixed 2 h (it is not a §2 value).' },
    A10: { ref: '§2.3 / §19 P9', text: 'GST is not applied to any amount.' },
    A11: { ref: '§3.5', text: 'If the rider is waiting at the hub but no scooter is physically free (the previous rider is late), the reservation expires at the no-show deadline without a warning.' },
    A12: { ref: '§8.2', text: 'When hub staff reject the parked-scooter photo, billing resumes from the moment of rejection; the minutes spent waiting for staff are not billed.' },
    A13: { ref: '§1.3 / §3', text: 'Wangoz slots are four fixed day parts (Morning, Lunch, Evening, Night — see slots.js), modelled on the slot pattern Swiggy uses; no midnight slot. "3+ EV slots" means 3 or more of these day parts.' },
  };

  const CONST = {
    insurance_excess_paise: 200000, // A5
    cancel_warning_window_minutes: 120, // A9
    return_deadline_buffer_minutes: 15, // A8
  };

  // ---------- formatting helpers ----------
  function hhmm(min) {
    if (min === null || min === undefined || !isFinite(min)) return '--:--';
    const day = Math.floor(min / 1440);
    let m = Math.round(min - day * 1440);
    if (m === 1440) m = 0;
    const s = String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0');
    return day > 0 ? s + ` (+${day}d)` : s;
  }
  function parseHHMM(s) {
    const m = String(s).match(/^(\d{1,2}):(\d{2})$/);
    if (!m) throw new Error('Bad time: ' + s);
    return Number(m[1]) * 60 + Number(m[2]);
  }
  function rupees(paise) {
    const neg = paise < 0;
    const r = Math.abs(Math.round(paise)) / 100;
    const s = r.toLocaleString('en-IN', { minimumFractionDigits: r % 1 ? 2 : 0, maximumFractionDigits: 2 });
    return (neg ? '−₹' : '₹') + s;
  }
  function round2(n) { return Math.round(n * 100) / 100; }
  function clone(o) { return JSON.parse(JSON.stringify(o)); }

  // ---------- grace (§6.2) ----------
  /**
   * g.stage: 'to_restaurant' | 'at_restaurant' | 'to_customer' | 'none'
   * distances in km, times in minutes (route values, as OSRM would give).
   */
  function computeGrace(g, cfg) {
    const kb = cfg.grace_km_buffer, tb = cfg.grace_time_buffer_minutes;
    let km, min, formula;
    switch (g.stage) {
      case 'to_restaurant':
      case 'at_restaurant':
        km = (g.toRestaurantKm || 0) + (g.restToCustKm || 0) + (g.custToHubKm || 0) + kb;
        min = (g.remainingDeliveryMin || 0) + (g.custToHubMin || 0) + tb;
        formula = 'rider→restaurant→customer→hub + buffer';
        break;
      case 'to_customer':
        km = (g.toCustKm || 0) + (g.custToHubKm || 0) + kb;
        min = (g.remainingDeliveryMin || 0) + (g.custToHubMin || 0) + tb;
        formula = 'customer route + customer→hub + buffer';
        break;
      default:
        km = (g.posToHubKm || 0) + kb;
        min = (g.posToHubMin || 0) + tb;
        formula = 'current position→hub + buffer';
    }
    return { km: round2(km), min: Math.round(min * 10) / 10, formula, stage: g.stage || 'none' };
  }

  // ---------- Trip: billing state machine (§2.1, §4, §6, §8, §9) ----------
  let tripSeq = 0;

  class Trip {
    /**
     * o: { riderId, riderType: '3plus' | '1to2', slots: [{start,end}], startMin, cfg, scooterId, hubId }
     */
    constructor(o) {
      this.id = o.id || 'T' + (++tripSeq);
      this.riderId = o.riderId;
      this.riderType = o.riderType;
      this.scooterId = o.scooterId || null;
      this.startHubId = o.hubId || 'NMK-1';
      this.returnHubId = this.startHubId; // §1.5 — equal in Phase 1
      this.slots = o.slots.map((s) => ({ start: s.start, end: s.end })).sort((a, b) => a.start - b.start);
      this.cfg = Object.freeze(Object.assign({}, o.cfg)); // §2.1 rate lock snapshot
      this.startMin = o.startMin;
      this.lastT = o.startMin;
      this.phase = 'ACTIVE';
      this.seg = { IN_SLOT: 0, BREAK: 0, GRACE: 0, CANCEL_GRACE: 0, OVERTIME_KM: 0, OVERTIME_TIME_MIN: 0, OT_TIME_KM: 0, UNBILLED_KM: 0 };
      this.totalKm = 0;
      this.grace = null;
      this.graceCount = 0;
      this.otStart = null;
      this.otTimeStart = null;
      this.otFlat = false;
      this.cancel = null;
      this.restaurantDelayMin = 0;
      this.breached = false;
      this.billing = true;
      this.stopReason = null;
      this.billingStopMin = null;
      this.closedMin = null;
      this.zeroed = false;
      this.events = [];
      this.pending = null;
      this.snapshot = null;
      this.assumptionsUsed = new Set();
      this.emit(o.startMin, 'TRIP_STARTED', '§5.3', 'Trip started; rates locked for this trip');
    }

    get lastSlotEnd() { return this.slots[this.slots.length - 1].end; }
    get closed() { return this.phase === 'CLOSED' || this.phase === 'FORCE_ENDED'; }

    emit(t, type, rule, msg, extra) {
      const ev = Object.assign({ t, type, rule, msg, tripId: this.id, riderId: this.riderId }, extra || {});
      if (ev.assumption) this.assumptionsUsed.add(ev.assumption);
      (this.snapshot ? this.pending : this.events).push(ev);
      return ev;
    }

    drainEvents() { const e = this.events; this.events = []; return e; }

    isBreak(t) {
      if (this.riderType !== '3plus') return false;
      for (let i = 0; i < this.slots.length - 1; i++) {
        if (t > this.slots[i].end && t <= this.slots[i + 1].start) return true;
      }
      return false;
    }

    /** Advance time. Transitions happen strictly after the boundary minute. */
    tick(t, ctx) {
      if (!this.billing) { this.lastT = Math.max(this.lastT, t); return; }
      const c = this.cfg;
      for (let guard = 0; guard < 12; guard++) {
        const p = this.phase;
        if (this.cancel) {
          const cgEnd = this.cancel.at + c.cancellation_grace_minutes;
          if (p === 'CANCEL_GRACE' && t > cgEnd) {
            this.phase = 'OVERTIME_KM';
            this.otStart = cgEnd;
            this.otFlat = true;
            this.emit(cgEnd, 'CANCEL_GRACE_ENDED', '§4.3',
              `Cancellation grace over; ${rupees(c.overtime_km_rate_paise_per_km)}/km until the scooter is returned`,
              { assumption: 'A1' });
            continue;
          }
          break;
        }
        if (p === 'ACTIVE' || p === 'IN_BREAK') {
          if (t > this.lastSlotEnd) { this.startGrace(this.lastSlotEnd, ctx); continue; }
          const np = this.isBreak(t) ? 'IN_BREAK' : 'ACTIVE';
          if (np !== p) {
            this.phase = np;
            this.emit(t, np === 'IN_BREAK' ? 'BREAK_STARTED' : 'BREAK_ENDED', '§4.1',
              np === 'IN_BREAK' ? 'Break between slots — rider keeps the scooter, km at in-slot rate' : 'Next slot started');
          }
          break;
        }
        if (p === 'GRACE') {
          const limit = this.grace.startMin + this.grace.timeAllowance + this.restaurantDelayMin;
          if (t > limit) { this.breach(limit, 'time'); continue; }
          break;
        }
        if (p === 'OVERTIME_KM' && !this.otFlat) {
          const phaseEnd = this.otStart + c.overtime_km_phase_minutes;
          if (t > phaseEnd) {
            this.phase = 'OVERTIME_TIME';
            this.otTimeStart = phaseEnd;
            this.emit(phaseEnd, 'OVERTIME_TIME_STARTED', '§6.4',
              `${c.overtime_km_phase_minutes} min of overtime passed — now ${rupees(c.overtime_time_rate_paise_per_min)}/min until the admin immobilises`);
            continue;
          }
        }
        break;
      }
      if (this.phase === 'OVERTIME_TIME') {
        const from = Math.max(this.lastT, this.otTimeStart);
        if (t > from) this.seg.OVERTIME_TIME_MIN += t - from;
      }
      this.lastT = Math.max(this.lastT, t);
    }

    startGrace(at, ctx) {
      const g = ctx && ctx.graceContext ? ctx.graceContext(this, at) : { stage: 'none' };
      const a = computeGrace(g || { stage: 'none' }, this.cfg);
      this.grace = { startMin: at, kmAllowance: a.km, timeAllowance: a.min, kmUsed: 0, stage: a.stage, formula: a.formula, input: g };
      this.graceCount++;
      this.phase = 'GRACE';
      this.emit(at, 'GRACE_STARTED', '§6.2',
        `Grace started (${stageLabel(a.stage)}): ${a.km} km or ${a.min} min, whichever comes first`,
        { notify: true, grace: this.grace });
    }

    breach(at, reason) {
      this.phase = 'OVERTIME_KM';
      this.otStart = at;
      this.breached = true;
      this.emit(at, 'GRACE_BREACHED', '§6.4',
        `Grace ${reason === 'km' ? 'km' : 'time'} limit reached — overtime ${rupees(this.cfg.overtime_km_rate_paise_per_km)}/km, admin calls the rider`,
        { notify: true, warning: { category: 'EV', reason: 'Grace breached (late return)', rule: '§10.2' } });
    }

    addKm(km, t, ctx) {
      if (km <= 0) { this.tick(t, ctx); return; }
      this.tick(t, ctx);
      this.totalKm += km;
      if (!this.billing) { this.seg.UNBILLED_KM += km; return; }
      switch (this.phase) {
        case 'ACTIVE': this.seg.IN_SLOT += km; break;
        case 'IN_BREAK': this.seg.BREAK += km; break;
        case 'GRACE': {
          const left = this.grace.kmAllowance - this.grace.kmUsed;
          if (km <= left) { this.seg.GRACE += km; this.grace.kmUsed += km; }
          else {
            this.seg.GRACE += Math.max(0, left);
            this.grace.kmUsed = this.grace.kmAllowance;
            this.breach(t, 'km');
            this.seg.OVERTIME_KM += km - Math.max(0, left);
          }
          break;
        }
        case 'CANCEL_GRACE': this.seg.CANCEL_GRACE += km; break;
        case 'OVERTIME_KM': this.seg.OVERTIME_KM += km; break;
        case 'OVERTIME_TIME': this.seg.OT_TIME_KM += km; break;
        default: this.seg.UNBILLED_KM += km;
      }
    }

    /** §6.2 exception — Wangoz reports a revised food-ready time. */
    restaurantDelay(minutes, t, ctx) {
      this.tick(t, ctx);
      if (this.phase !== 'GRACE') {
        this.emit(t, 'DELAY_IGNORED', '§6.2', 'Restaurant delay only extends grace once grace has started');
        return false;
      }
      this.restaurantDelayMin += minutes;
      this.emit(t, 'GRACE_EXTENDED', '§6.2', `Restaurant delay: grace time extended by ${minutes} min`);
      return true;
    }

    /** §4.3 — 3+ rider cancels the rest of the day while holding the scooter. */
    cancelRemaining(t, ctx) {
      this.tick(t, ctx);
      if (!(this.phase === 'ACTIVE' || this.phase === 'IN_BREAK')) return false;
      this.cancel = { at: t };
      this.phase = 'CANCEL_GRACE';
      this.emit(t, 'CANCEL_GRACE_STARTED', '§4.3',
        `Mid-day cancellation: ${this.cfg.cancellation_grace_minutes}-min cancellation grace at ${rupees(this.cfg.in_slot_rate_paise_per_km)}/km`,
        { notify: true });
      return true;
    }

    /** Scooter parked inside the hub (ignition off, speed 0). Billing is frozen in a snapshot in case of auto-end. */
    markParked(t, ctx) {
      this.tick(t, ctx);
      if (!this.billing || this.snapshot) return false;
      if (!this.autoEndAllowed(t)) {
        this.emit(t, 'PARKED_NO_AUTOEND', '§8.3', this.isBreak(t)
          ? "Parked in the hub during a 3+ rider's break — hub idle auto-end never applies during a break"
          : 'Parked in the hub before the slot ended — hub idle auto-end applies only after slot end');
        return false;
      }
      this.snapshot = { at: t, state: clone(this.billingState()) };
      this.pending = [];
      return true;
    }

    markMoving() {
      if (!this.snapshot) return;
      const p = this.pending;
      this.snapshot = null; this.pending = null;
      this.events.push(...p);
    }

    billingState() {
      return {
        phase: this.phase, seg: this.seg, grace: this.grace, otStart: this.otStart, otTimeStart: this.otTimeStart,
        breached: this.breached, lastT: this.lastT, otFlat: this.otFlat, restaurantDelayMin: this.restaurantDelayMin,
      };
    }

    stop(t, reason, phase, rule, msg, extra, ctx) {
      this.tick(t, ctx);
      if (this.snapshot) this.markMoving(); // tap / report while parked: billing ran up to now
      this.preStopPhase = this.phase;
      this.billing = false;
      this.stopReason = reason;
      this.billingStopMin = t;
      this.phase = phase;
      if (phase === 'CLOSED' || phase === 'FORCE_ENDED') this.closedMin = t;
      this.emit(t, 'BILLING_STOPPED', rule, msg, Object.assign({ reason }, extra || {}));
    }

    /** §8.1 — rider taps End Ride (caller has verified geofence, speed 0, ignition off). */
    endRide(t, ctx) {
      this.stop(t, 'END_RIDE', 'END_PENDING_STAFF', '§8.1', 'End Ride tapped — billing stopped, IMMOBILIZE sent, waiting for staff "Key received"', null, ctx);
    }

    /** §8.2 — GPS can't confirm hub; billing stops at photo submission. */
    endRideWithPhoto(t, ctx) {
      this.stop(t, 'END_RIDE_PHOTO', 'END_PENDING_STAFF', '§8.2', 'GPS could not confirm the hub — photo submitted, billing stopped, staff to confirm', null, ctx);
    }

    /** §8.2 — staff reject the photo: billing resumes (A12: from the rejection). */
    photoRejected(t) {
      if (this.stopReason !== 'END_RIDE_PHOTO' || this.phase !== 'END_PENDING_STAFF') return false;
      this.phase = this.preStopPhase || 'ACTIVE';
      this.billing = true;
      this.stopReason = null;
      this.billingStopMin = null;
      this.lastT = Math.max(this.lastT, t);
      this.emit(t, 'PHOTO_REJECTED', '§8.2', 'Hub staff rejected the photo — billing resumes; park properly and tap End Ride again', { assumption: 'A12' });
      return true;
    }

    staffConfirm(t) {
      if (this.phase !== 'END_PENDING_STAFF' && this.phase !== 'RETURNING_UNBILLED') return false;
      this.phase = 'CLOSED';
      this.closedMin = t;
      this.emit(t, 'TRIP_CLOSED', '§8.1', `Staff marked "Key received" — trip closed, ${rupees(this.cost().total)} debited`, { closed: true });
      return true;
    }

    /** §8.3 — scooter idle in hub for hub_idle_autoend_minutes after slot end. */
    autoEnd(t) {
      if (!this.snapshot) return false;
      const snap = this.snapshot;
      Object.assign(this, clone(snap.state));
      this.snapshot = null; this.pending = null; // discard anything that happened while parked
      this.billing = false;
      this.stopReason = 'HUB_IDLE_AUTOEND';
      this.billingStopMin = snap.at;
      this.phase = 'CLOSED';
      this.closedMin = t;
      this.emit(t, 'AUTO_ENDED', '§8.3',
        `Forgotten End Ride — idle in hub for ${this.cfg.hub_idle_autoend_minutes} min; billed up to ${hhmm(snap.at)} (notification only, no warning)`,
        { notify: true, assumption: 'A3', closed: true });
      return true;
    }

    /** True when the auto-end rule may fire (§8.3: only after slot end, never in a 3+ break). */
    autoEndAllowed(t) {
      return this.billing && t > this.lastSlotEnd;
    }

    breakdown(t, ctx) {
      this.stop(t, 'BREAKDOWN', 'CLOSED', '§9.1', 'Breakdown reported — billing stopped immediately, rescue arranged', { closed: true }, ctx);
    }

    emergency(t, canReturn, ctx) {
      this.stop(t, 'EMERGENCY', canReturn ? 'RETURNING_UNBILLED' : 'CLOSED', '§9.2',
        canReturn ? 'Personal emergency — billing stopped, returning to hub (unbilled)' : 'Personal emergency — billing stopped, admin arranges pickup',
        { closed: !canReturn, warning: { category: 'BOTH', reason: 'Personal emergency end', rule: '§10.2' } }, ctx);
    }

    accident(t, ctx) {
      this.stop(t, 'ACCIDENT', 'CLOSED', '§9.3', 'Accident reported — billing stopped, admin reviews before any charge', { closed: true }, ctx);
    }

    theft(t, ctx) {
      this.stop(t, 'THEFT', 'CLOSED', '§12.2', 'Theft reported — billing stopped, admin alerted, live tracking shared with police', { closed: true }, ctx);
    }

    /** §5.4 — fault reported within swap window. */
    faultSwap(t, valid, ctx) {
      const within = t - this.startMin <= this.cfg.swap_window_minutes;
      if (!within) {
        this.emit(t, 'SWAP_REJECTED', '§5.4', `Fault swap only within ${this.cfg.swap_window_minutes} min of unlock — report a breakdown instead`);
        return 'too_late';
      }
      if (valid) {
        this.stop(t, 'FAULT_SWAP', 'CLOSED', '§5.4', 'Staff verified the fault — session closed at ₹0, no warning, scooter to maintenance', { closed: true }, ctx);
        this.zeroed = true;
        return 'swapped';
      }
      this.emit(t, 'FALSE_FAULT', '§5.4', 'Staff found no fault — false fault report, trip continues',
        { warning: { category: 'EV', reason: 'False fault report at swap', rule: '§10.2' } });
      return 'false';
    }

    /** §6.4 / §17 — admin immobilise. Never while moving. */
    adminImmobilize(t, stationary, ctx) {
      if (!stationary) {
        this.emit(t, 'IMMOBILIZE_REFUSED', '§17', 'Scooter is moving — immobilise waits until it is stationary', { refused: true });
        return false;
      }
      this.stop(t, 'ADMIN_IMMOBILIZED', 'FORCE_ENDED', '§6.4', 'Admin immobilised the stationary scooter — charging stops, pickup arranged', { closed: true }, ctx);
      return true;
    }

    /** §9.4 */
    forceEnd(t, ctx) {
      this.stop(t, 'FORCE_ENDED', 'FORCE_ENDED', '§9.4', 'Admin force-ended the session at the current location', { closed: true }, ctx);
    }

    /** Segment the trip is billing in right now (for the map colours). */
    currentSegment() {
      if (!this.billing) return this.phase === 'RETURNING_UNBILLED' ? 'UNBILLED_RETURN' : 'STOPPED';
      return ({ ACTIVE: 'IN_SLOT', IN_BREAK: 'BREAK', GRACE: 'GRACE', CANCEL_GRACE: 'CANCEL_GRACE', OVERTIME_KM: 'OVERTIME_KM', OVERTIME_TIME: 'OVERTIME_TIME' })[this.phase] || this.phase;
    }

    cost() {
      const c = this.cfg, s = this.seg;
      const lines = [
        { seg: 'IN_SLOT', label: 'In-slot', qty: s.IN_SLOT, unit: 'km', rate: c.in_slot_rate_paise_per_km },
        { seg: 'BREAK', label: 'Break (in-slot rate)', qty: s.BREAK, unit: 'km', rate: c.in_slot_rate_paise_per_km },
        { seg: 'GRACE', label: 'Grace (in-slot rate)', qty: s.GRACE, unit: 'km', rate: c.in_slot_rate_paise_per_km },
        { seg: 'CANCEL_GRACE', label: 'Cancellation grace', qty: s.CANCEL_GRACE, unit: 'km', rate: c.in_slot_rate_paise_per_km },
        { seg: 'OVERTIME_KM', label: 'Overtime (km)', qty: s.OVERTIME_KM, unit: 'km', rate: c.overtime_km_rate_paise_per_km },
        { seg: 'OVERTIME_TIME', label: 'Overtime (time)', qty: s.OVERTIME_TIME_MIN, unit: 'min', rate: c.overtime_time_rate_paise_per_min },
      ];
      lines.forEach((l) => { l.paise = this.zeroed ? 0 : Math.round(l.qty * l.rate); });
      const total = lines.reduce((a, l) => a + l.paise, 0);
      return { lines, total, zeroed: this.zeroed };
    }
  }

  function stageLabel(s) {
    return ({ to_restaurant: 'heading to restaurant', at_restaurant: 'waiting at restaurant', to_customer: 'order picked up', none: 'no active order' })[s] || s;
  }

  // ---------- discipline (§10) ----------
  function createDiscipline(o) {
    o = o || {};
    return {
      monthCount: o.monthCount || 0,
      lifetimeCount: o.lifetimeCount || o.monthCount || 0,
      consequenceApplied: !!o.consequenceApplied,
      evBanUntilMin: o.evBanUntilMin || null,
      noIncentiveNextDay: false,
      blockPending: false,
      damageCount: o.damageCount || 0,
      earlyCancels: o.earlyCancels || 0,
      history: [],
    };
  }

  function applyWarning(d, category, reason, t, cfg, rule) {
    d.monthCount++;
    d.lifetimeCount++;
    const out = { category, reason, rule: rule || '§10.2', t, crossed: false, penaltyPaise: 0, banDays: 0, noIncentive: false, blockPending: false, monthCount: d.monthCount };
    if (d.monthCount > cfg.monthly_warning_limit && !d.consequenceApplied) {
      d.consequenceApplied = true;
      out.crossed = true;
      out.assumption = 'A4';
      if (category === 'EV' || category === 'BOTH') {
        out.penaltyPaise = cfg.ev_warning_penalty_paise;
        out.banDays = cfg.ev_ban_days;
        d.evBanUntilMin = t + cfg.ev_ban_days * 1440;
      }
      if (category === 'WANGOZ' || category === 'BOTH') {
        out.noIncentive = true;
        d.noIncentiveNextDay = true;
      }
    }
    if (d.lifetimeCount >= cfg.lifetime_block_threshold && !d.blockPending) {
      d.blockPending = true;
      out.blockPending = true;
    }
    d.history.push(out);
    return out;
  }

  function consequenceText(w) {
    if (!w.crossed) return '';
    const parts = [];
    if (w.penaltyPaise) parts.push(`${rupees(w.penaltyPaise)} penalty`);
    if (w.banDays) parts.push(`${w.banDays}-day EV ban`);
    if (w.noIncentive) parts.push('no incentive next day');
    return parts.join(' + ');
  }

  // ---------- cancellation warnings (§3.6, §10.2) ----------
  /** One combined event, one warning at most. slotStarts: the slots being cancelled. */
  function cancellationWarning(o) {
    const { t, slotStarts, evReserved, d, cfg } = o;
    const minLead = Math.min(...slotStarts.map((s) => s - t));
    if (minLead <= CONST.cancel_warning_window_minutes) {
      return { category: evReserved ? 'BOTH' : 'WANGOZ', rule: '§10.2', why: 'Cancelled within 2 h of the slot', assumption: 'A9' };
    }
    d.earlyCancels++;
    if (d.earlyCancels <= cfg.free_early_cancellations_per_month) {
      return { category: null, rule: '§10.2', why: `Early cancellation ${d.earlyCancels} of ${cfg.free_early_cancellations_per_month} free this month` };
    }
    return { category: evReserved ? 'BOTH' : 'WANGOZ', rule: '§10.2', why: `Early cancellation #${d.earlyCancels} (beyond the free ${cfg.free_early_cancellations_per_month})`, assumption: 'A2' };
  }

  // ---------- unlock checks (§5.1, §5.2, §11.2) ----------
  function allowedBalance(cfg, money) {
    const dep = money.depositAvailablePaise !== undefined ? money.depositAvailablePaise : cfg.security_deposit_paise;
    return Math.round((cfg.unpaid_limit_earnings_pct / 100) * (money.weeklyUnpaidEarningsPaise || 0) + dep);
  }

  function checkUnlock(o) {
    const { t, cfg } = o;
    const r = o.reservation, s = o.scooter || {}, rider = o.rider || {}, d = o.discipline || createDiscipline(), money = o.money || {};
    const checks = [];
    const add = (code, label, ok, rule, detail) => checks.push({ code, label, ok: !!ok, rule, detail: detail || '' });
    add('STATUS', 'Scooter is AVAILABLE', (s.status || 'AVAILABLE') === 'AVAILABLE', '§5.1', s.status || 'AVAILABLE');
    add('GEOFENCE', `Scooter inside hub geofence + ${cfg.geofence_buffer_m} m`, s.inGeofence !== false, '§5.1');
    add('TELEMETRY', 'Telemetry online (heartbeat < 10 min)', s.telemetryOnline !== false, '§5.1');
    add('BATTERY', 'Battery check skipped (pending decision)', true, '§5.1', 'A6');
    if (!r) add('RESERVATION', 'Holds a valid reservation', false, '§5.2', 'No reservation');
    else {
      const from = r.slotStart - cfg.early_unlock_minutes;
      const deadline = r.deadline !== undefined ? r.deadline : r.slotStart + cfg.no_show_minutes;
      add('WINDOW', `Within ${hhmm(from)} – ${hhmm(deadline)}`, t >= from && t <= deadline, '§5.2 / §3.5', `now ${hhmm(t)}`);
    }
    add('WANGOZ_SLOT', 'Live check: Wangoz slot still valid', o.wangozSlotValid !== false, '§5.2');
    add('LICENCE', 'Driving licence verified and not expired', rider.licenceValid !== false, '§13');
    const banned = d.evBanUntilMin !== null && t < d.evBanUntilMin;
    add('EV_BAN', 'No active EV ban', !banned, '§10.3', banned ? `ban until ${hhmm(d.evBanUntilMin)}` : '');
    add('BLOCKED', 'Not blocked', !rider.blocked && !d.blockPending, '§10.1');
    add('TERMS', 'EV terms accepted', rider.termsAccepted !== false, '§12.4');
    add('SESSION', 'No other active session', !rider.activeSession, '§5.2');
    add('CARRY_FORWARD', 'No carried-forward balance', !(money.carryForwardPaise > 0), '§11.3', money.carryForwardPaise > 0 ? rupees(money.carryForwardPaise) + ' owed' : '');
    const allowed = allowedBalance(cfg, money);
    const unsettled = money.unsettledEvPaise || 0;
    add('UNPAID_LIMIT', 'Unsettled EV balance within limit', unsettled <= allowed, '§11.2', `${rupees(unsettled)} of ${rupees(allowed)} allowed`);
    return { ok: checks.every((c) => c.ok), checks, allowedPaise: allowed, failures: checks.filter((c) => !c.ok).map((c) => c.code) };
  }

  // ---------- settlement (§11.3, §11.4) ----------
  function settleWeek(o) {
    const { cfg } = o;
    const deductions = Math.round((o.deductionsPaise || 0) + (o.carryInPaise || 0));
    const earnings = Math.round(o.weeklyEarningsPaise || 0);
    const depositHeld = o.depositHeldPaise !== undefined ? o.depositHeldPaise : cfg.security_deposit_paise;
    let fromEarnings, fromDeposit = 0, carry = 0;
    if (deductions <= earnings) fromEarnings = deductions;
    else {
      fromEarnings = earnings;
      const short = deductions - earnings;
      fromDeposit = Math.min(short, depositHeld);
      carry = short - fromDeposit;
    }
    const depositAfter = depositHeld - fromDeposit;
    return {
      deductionsPaise: deductions,
      weeklyEarningsPaise: earnings,
      fromEarningsPaise: fromEarnings,
      fromDepositPaise: fromDeposit,
      carryForwardPaise: carry,
      netPayPaise: earnings - fromEarnings,
      depositAfterPaise: depositAfter,
      topUpPaise: Math.max(0, cfg.security_deposit_paise - depositAfter),
      evBlocked: carry > 0,
    };
  }

  // ---------- reservation pool & queue (§3) ----------
  /**
   * Slot-based pool. Keys are slot indices from slots.js (0 = first slot of the day).
   * operationalFn() returns the number of operational scooters right now.
   */
  class Pool {
    constructor(cfg, operationalFn) {
      this.cfg = cfg;
      this.operationalFn = operationalFn;
      this.spots = {}; // hour -> Set(riderId)
      this.queue = []; // {riderId, hour, bookedAt, top, seq}
      this.seq = 0;
      this.log = [];
    }
    taken(h) { return this.spots[h] ? this.spots[h].size : 0; }
    holds(riderId, h) { return !!(this.spots[h] && this.spots[h].has(riderId)); }
    available(h) { return Math.max(0, this.operationalFn() - this.taken(h)); }
    reserve(riderId, hours) {
      hours.forEach((h) => { (this.spots[h] = this.spots[h] || new Set()).add(riderId); });
      this.queue = this.queue.filter((q) => !(q.riderId === riderId && hours.includes(q.hour)));
    }
    release(riderId, hours) {
      hours.forEach((h) => { if (this.spots[h]) this.spots[h].delete(riderId); });
    }
    spanAvailable(riderId, hours) { return hours.every((h) => this.holds(riderId, h) || this.available(h) > 0); }
    enqueue(riderId, hour, t, top) {
      if (this.queue.some((q) => q.riderId === riderId && q.hour === hour)) return;
      this.queue.push({ riderId, hour, bookedAt: t, top: !!top, seq: ++this.seq });
    }
    dequeue(riderId, hours) {
      this.queue = this.queue.filter((q) => !(q.riderId === riderId && (!hours || hours.includes(q.hour))));
    }
    queueFor(hour) {
      return this.queue.filter((q) => q.hour === hour)
        .sort((a, b) => (b.top - a.top) || (a.seq - b.seq));
    }
    position(riderId, hour) {
      const q = this.queueFor(hour);
      const i = q.findIndex((e) => e.riderId === riderId);
      return i < 0 ? null : i + 1;
    }
  }

  /** Hours a rider keeps the scooter for, from a set of EV slot hours (3+ riders keep it through breaks — A7). */
  function custodySpan(evHours, riderType) {
    const hs = evHours.slice().sort((a, b) => a - b);
    if (riderType !== '3plus') return hs;
    const out = [];
    for (let h = hs[0]; h <= hs[hs.length - 1]; h++) out.push(h);
    return out;
  }

  /**
   * §3.2 booking. Returns { status: 'RESERVED' | 'QUEUED', top, hours, rule, why }.
   */
  function book(pool, rider, evHours, t, cfg) {
    const priority = evHours.length >= cfg.min_ev_slots_for_direct_reservation;
    const type = priority ? '3plus' : '1to2';
    const d = rider.discipline;
    const banned = rider.evBanned || (d && d.evBanUntilMin !== null && d.evBanUntilMin !== undefined && t < d.evBanUntilMin);
    if (banned || rider.licenceValid === false || rider.blocked || (d && d.blockPending)) {
      const why = banned ? 'Active EV ban' : rider.licenceValid === false ? 'Driving licence invalid or expired' : 'Rider is blocked';
      return { status: 'REJECTED', type, top: false, hours: [], rule: '§3.3', why: `${why} — Wangoz offers: book without EV or cancel` };
    }
    if (priority) {
      const before = evHours.filter((h) => t <= SL.startOf(h) - cfg.priority_cutoff_minutes);
      const after = evHours.filter((h) => !before.includes(h));
      after.forEach((h) => pool.enqueue(rider.id, h, t, true));
      const lateNote = after.length ? `; ${after.length} slot(s) already past the cutoff go to the top of the queue` : '';
      if (before.length) {
        const span = custodySpan(before, type);
        if (pool.spanAvailable(rider.id, span)) {
          pool.reserve(rider.id, span);
          return { status: 'RESERVED', type, top: after.length > 0, hours: span, rule: '§3.2', why: `${evHours.length} EV slots, booked before the cutoff, spot available${lateNote}` };
        }
        before.forEach((h) => pool.enqueue(rider.id, h, t, false));
        return { status: 'QUEUED', type, top: after.length > 0, hours: evHours, rule: '§3.2', why: `Pool full — joined the queue${lateNote}` };
      }
      return { status: 'QUEUED', type, top: true, hours: evHours, rule: '§3.2', why: 'Booked after the priority cutoff — top of the queue' };
    }
    evHours.forEach((h) => pool.enqueue(rider.id, h, t, false));
    return { status: 'QUEUED', type, top: false, hours: evHours, rule: '§3.2', why: `Only ${evHours.length} EV slot(s) — goes straight to the queue` };
  }

  /**
   * §3.4 assign free spots for `hour` to the queue.
   * eligible(riderId) lets the caller skip riders already online on their own vehicle.
   * evHoursOf(riderId) and typeOf(riderId) give the rider's EV slots, so a 3+ rider keeps the scooter for the rest of their day.
   */
  function assignQueue(pool, hour, t, o) {
    const assigned = [];
    o = o || {};
    for (const q of pool.queueFor(hour)) {
      if (pool.available(hour) <= 0) break;
      if (o.eligible && !o.eligible(q.riderId)) continue;
      let hours = [hour];
      const type = o.typeOf ? o.typeOf(q.riderId) : '1to2';
      if (type === '3plus' && o.evHoursOf) {
        const later = o.evHoursOf(q.riderId).filter((h) => h >= hour);
        const span = custodySpan(later, '3plus');
        hours = [];
        for (const h of span) { if (pool.holds(q.riderId, h) || pool.available(h) > 0) hours.push(h); else break; }
      }
      pool.reserve(q.riderId, hours);
      assigned.push({ riderId: q.riderId, hour, hours, top: q.top, t });
    }
    return assigned;
  }

  /**
   * §3.2 cancellation of some EV slots. A 3+ rider who drops below the minimum is downgraded:
   * every remaining reservation goes back to the queue, like any 1–2 slot rider.
   */
  function cancelSlots(pool, riderId, evHours, cancelHours, t, cfg) {
    const before = evHours.slice().sort((a, b) => a - b);
    const remaining = before.filter((h) => !cancelHours.includes(h));
    const wasPriority = before.length >= cfg.min_ev_slots_for_direct_reservation;
    const nowPriority = remaining.length >= cfg.min_ev_slots_for_direct_reservation;
    const heldBefore = [];
    for (let h = 0; h <= 30; h++) if (pool.holds(riderId, h)) heldBefore.push(h);
    pool.dequeue(riderId, cancelHours);
    const out = { remaining, type: nowPriority ? '3plus' : '1to2', downgraded: false, released: [], requeued: [], rule: '§3.2' };
    if (wasPriority && !nowPriority) {
      pool.release(riderId, heldBefore);
      out.released = heldBefore;
      remaining.forEach((h) => { if (heldBefore.includes(h)) { pool.enqueue(riderId, h, t, false); out.requeued.push(h); } });
      out.downgraded = true;
      out.why = `Dropped to ${remaining.length} EV slot(s) — remaining reservations released to the queue`;
      return out;
    }
    const keep = nowPriority && remaining.length ? custodySpan(remaining, '3plus') : remaining;
    const drop = heldBefore.filter((h) => !keep.includes(h));
    pool.release(riderId, drop);
    out.released = drop;
    out.why = `Cancelled ${cancelHours.length} slot(s); ${remaining.length} EV slot(s) left`;
    return out;
  }

  /** §7.5 km dispute. Times in minutes. settledAt: when the week containing the trip was settled (or null). */
  function disputeDecision(o) {
    const { cfg, closedMin, raisedAt, resolvedAt, accepted, settledAt } = o;
    const inWindow = raisedAt - closedMin <= cfg.dispute_window_hours * 60;
    const slaMissed = resolvedAt - raisedAt > cfg.dispute_sla_hours * 60;
    if (!inWindow) return { status: 'REJECTED_LATE', inWindow, slaMissed: false, week: null, rule: '§7.5' };
    if (!accepted) return { status: 'REJECTED', inWindow, slaMissed, week: null, rule: '§7.5' };
    const settled = settledAt !== null && settledAt !== undefined && settledAt >= closedMin && settledAt <= resolvedAt;
    return { status: 'CREDITED', inWindow, slaMissed, week: settled ? 'NEXT_WEEK' : 'THIS_WEEK', rule: '§7.5' };
  }

  const api = {
    ASSUMPTIONS, CONST, Trip, computeGrace, stageLabel, cancelSlots, disputeDecision,
    createDiscipline, applyWarning, consequenceText, cancellationWarning,
    checkUnlock, allowedBalance, settleWeek,
    Pool, book, assignQueue, custodySpan,
    hhmm, parseHHMM, rupees, round2, clone,
  };
  root.WEngine = api;
  if (typeof module !== 'undefined') module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
