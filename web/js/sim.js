/*
 * sim.js — one working day in Namakkal, driven by the rules engine.
 *
 * The world (riders, orders, movement, random incidents) is simulation-only.
 * Every rule decision — booking, queue, unlock checks, billing, grace,
 * overtime, warnings, penalties — is made by engine.js with the §2 values.
 */
(function (root) {
  'use strict';
  const E = root.WEngine, M = root.WMap, SL = root.WSlots;
  const N = SL.count;

  const SIM_DEFAULTS = {
    speedKmh: 22, // rider speed in town
    commuteKmh: 16, // getting to the hub without the EV (bus/auto/walk+ride)
    ordersPerHour: 2.4,
    prepMin: [4, 14],
    earningsPerOrderPaise: 3500,
    incidents: 'normal',
    adminResponseMin: 45, // minutes after a grace breach before the admin immobilises (if stationary)
    rescueMin: 35,
    repairMin: 60,
    staffKeyMin: 2,
    staffConfirmMin: 2,
    startMin: 7 * 60,
    endMin: 23 * 60 + 45,
    scooters: 5,
  };

  const RATES = {
    off: { lateReturn: 0, forgetEnd: 0, noShow: 0, breakdown: 0, restaurantDelay: 0, gpsFail: 0, falseFault: 0, validFault: 0, ghost: 0, emergency: 0 },
    normal: { lateReturn: 0.14, forgetEnd: 0.08, noShow: 0.05, breakdown: 0.05, restaurantDelay: 0.3, gpsFail: 0.06, falseFault: 0.03, validFault: 0.04, ghost: 0, emergency: 0.02 },
    chaotic: { lateReturn: 0.35, forgetEnd: 0.2, noShow: 0.15, breakdown: 0.15, restaurantDelay: 0.5, gpsFail: 0.15, falseFault: 0.1, validFault: 0.1, ghost: 0.12, emergency: 0.06 },
  };

  // Slots are Wangoz day parts (slots.js). ev: which of the rider's slots use an EV ('all' = every slot).
  const PROFILES = [
    { id: 'R1', name: 'Arun', home: 'Nethaji Nagar', slots: ['lunch', 'evening', 'night'], ev: 'all', bookAt: '08:00' },
    { id: 'R2', name: 'Karthik', home: 'R.P. Pudur', slots: ['lunch', 'evening', 'night'], ev: ['lunch'], bookAt: '08:02' },
    { id: 'R3', name: 'Murugan', home: 'S P Pudur', slots: ['morning', 'lunch', 'night'], ev: 'all', bookAt: '05:30' },
    { id: 'R4', name: 'Senthil', home: 'Natarajapuram', slots: ['lunch', 'evening', 'night'], ev: 'all', bookAt: '08:05', discipline: { monthCount: 2, lifetimeCount: 3 } },
    { id: 'R5', name: 'Prakash', home: 'K K Nagar', slots: ['lunch', 'night'], ev: 'all', bookAt: '08:08' },
    { id: 'R6', name: 'Vignesh', home: 'C E B Colony', slots: ['morning', 'lunch', 'night'], ev: ['morning', 'lunch'], bookAt: '05:40' },
    { id: 'R7', name: 'Saravanan', home: 'Thiruvalluvar Colony', slots: ['lunch', 'evening', 'night'], ev: ['lunch', 'night'], bookAt: '07:30' },
    { id: 'R8', name: 'Dinesh', home: 'Ganesapuram', slots: ['lunch', 'evening', 'night'], ev: ['evening'], bookAt: '07:40', money: { weeklyUnpaidEarningsPaise: 120000, unsettledEvPaise: 95000 } },
    { id: 'R9', name: 'Bala', home: 'Kondichettipatti', slots: ['lunch', 'evening', 'night'], ev: 'all', bookAt: '10:30' },
    { id: 'R10', name: 'Ravi', home: 'Poonga Nagar', slots: ['lunch', 'evening', 'night'], ev: [], bookAt: '08:30' },
  ];

  function rngFrom(seed) {
    let s = (seed >>> 0) || 1;
    return () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s / 4294967296; };
  }

  class Sim {
    constructor(cfg, opts) {
      this.cfg = Object.assign({}, cfg);
      this.opt = Object.assign({}, SIM_DEFAULTS, opts || {});
      this.seed = this.opt.seed || 20261123;
      this.rand = rngFrom(this.seed);
      this.rates = RATES[this.opt.incidents] || RATES.normal;
      this.t = this.opt.startMin;
      this.log = [];
      this.timers = [];
      this.orderSeq = 0;
      this.finished = false;
      this.counters = { orders: 0, trips: 0, warnings: 0, revenuePaise: 0 };
      this.ctx = { graceContext: (trip) => this.graceContextFor(this.riderById(trip.riderId)) };

      this.hub = { id: M.hub.id, pos: M.hub.pos.slice(), node: M.hub.node };
      this.scooters = [];
      for (let i = 0; i < this.opt.scooters; i++) {
        this.scooters.push({ id: 'EV-' + String(i + 1).padStart(2, '0'), status: 'AVAILABLE', riderId: null, pos: this.bayPos(i), timer: null });
      }
      this.pool = new E.Pool(this.cfg, () => this.scooters.filter((s) => !['MAINTENANCE', 'MAINTENANCE_RESCUE', 'CHARGING_REQUIRED', 'IMMOBILIZED_FAULT', 'OFFLINE'].includes(s.status)).length);

      this.riders = PROFILES.map((p, i) => this.makeRider(p, i));
      this.note(null, `Day starts — ${this.opt.scooters} scooters at the hub, ${this.riders.length} riders, incidents: ${this.opt.incidents}`, '§1.3', { t: this.opt.startMin - 0.01 });

      // bookings already made before the day starts, in booking order
      this.riders.slice().sort((a, b) => a.bookAt - b.bookAt).forEach((r) => {
        if (r.bookAt <= this.t) this.bookRider(r, r.bookAt);
        else this.at(r.bookAt, () => this.bookRider(r, this.t), `${r.name} books`);
      });
      // §3.4 queue assignment at slot start − cutoff, for every slot of the day
      for (let h = 0; h < N; h++) {
        const at = SL.startOf(h) - this.cfg.priority_cutoff_minutes;
        if (at < this.t) this.assignHour(h, 'cutoff');
        else this.at(at, () => this.assignHour(h, 'cutoff'), `queue assignment for the ${SL.nameOf(h)} slot`);
      }
      this.at(this.opt.endMin, () => this.endDay(), 'end of day');
    }

    // ---------- setup ----------
    makeRider(p, i) {
      const area = M.areas.find((a) => a.name === p.home) || M.areas[i % M.areas.length];
      const hours = p.slots.map((x) => SL.index(x));
      const evHours = p.ev === 'all' ? hours.slice() : p.ev.map((x) => SL.index(x));
      const r = {
        id: p.id, name: p.name, homeName: area.name, homeNode: area.node, homePos: M.graph.nodes[area.node].p.slice(),
        hours, evHours, bookAt: E.parseHHMM(p.bookAt),
        bookingType: evHours.length >= this.cfg.min_ev_slots_for_direct_reservation ? '3plus' : '1to2',
        booking: null,
        discipline: E.createDiscipline(p.discipline),
        money: Object.assign({ weeklyUnpaidEarningsPaise: 180000, unsettledEvPaise: 0, depositAvailablePaise: this.cfg.security_deposit_paise, carryForwardPaise: 0 }, p.money || {}),
        licenceValid: true, termsAccepted: true,
        pos: null, route: null, routeD: 0, speed: 0,
        activity: 'HOME', vehicle: null, scooter: null, trip: null, trips: [], order: null, online: false,
        pausedUntil: 0, actionAt: null, waitLogged: {}, unlockedHours: new Set(), skipHours: new Set(), cancelledHours: new Set(),
        assignedAt: {}, flags: {}, todayEarningsPaise: 0, ordersDone: 0, ledger: [], color: i,
      };
      r.pos = r.homePos.slice();
      if (evHours.length && this.rand() < this.rates.noShow) r.skipHours.add(Math.min(...evHours));
      return r;
    }

    bayPos(i) { return M.bayPos(i); }

    riderById(id) { return this.riders.find((r) => r.id === id); }

    at(t, fn, label) { this.timers.push({ at: t, fn, label }); this.timers.sort((a, b) => a.at - b.at); }

    note(r, msg, rule, extra) {
      const e = Object.assign({ t: this.t, riderId: r ? r.id : null, rider: r ? r.name : null, msg, rule: rule || '', kind: 'info' }, extra || {});
      if (e.t === undefined) e.t = this.t;
      this.log.push(e);
      if (this.log.length > 3000) this.log.splice(0, 500);
      return e;
    }

    // ---------- booking & queue (§3) ----------
    bookRider(r, t) {
      if (!r.evHours.length) { this.note(r, `Books ${r.hours.length} Wangoz slots without the EV option`, '§3.3', { t }); return; }
      const res = E.book(this.pool, r, r.evHours, t, this.cfg);
      r.booking = res;
      r.bookingType = res.type;
      this.note(r, `Books ${r.evHours.length} EV slot(s): ${res.status === "REJECTED" ? "rejected" : res.status === "RESERVED" ? "direct reservation" : res.top ? 'queued at the top' : 'queued'} — ${res.why}`, res.rule, { kind: res.status === 'RESERVED' ? 'good' : 'info', t });
    }

    assignHour(h, why) {
      const now = this.t;
      const got = E.assignQueue(this.pool, h, now, {
        eligible: (id) => {
          const q = this.riderById(id);
          if (q.cancelledHours.has(h) || q.activity === 'DONE') return false;
          if (now >= SL.startOf(h) && q.online) return false; // §3.4 riders already online are skipped
          if (q.trip && q.trip.billing) return false;
          return true;
        },
        typeOf: (id) => this.riderById(id).bookingType,
        evHoursOf: (id) => this.riderById(id).evHours.filter((x) => !this.riderById(id).cancelledHours.has(x)),
      });
      got.forEach((g) => {
        const q = this.riderById(g.riderId);
        g.hours.forEach((x) => { q.assignedAt[x] = now; });
        const slotsHeld = g.hours.filter((x) => q.hours.includes(x));
        this.note(q, `Assigned an EV for ${slotsHeld.map((x) => SL.nameOf(x)).join(', ')} — ${why === 'cutoff' ? 'queue assignment at the cutoff' : why}`, '§3.4', { kind: 'good', notify: true });
      });
      return got;
    }

    /** Event-driven availability: a spot came free. */
    freeUp(reason) {
      for (let h = SL.nextOrCurrent(this.t); h < N; h++) {
        if (this.t < SL.startOf(h) - this.cfg.priority_cutoff_minutes) break;
        this.assignHour(h, reason);
      }
    }

    noShowDeadline(r, h) {
      const assigned = r.assignedAt[h];
      return Math.max(SL.startOf(h), assigned !== undefined ? assigned : -Infinity) + this.cfg.no_show_minutes;
    }

    /** Release a rider's held block starting at hour h (that block of slots and the break after it). */
    releaseBlock(r, h) {
      const held = [];
      let x = h;
      while (x < N && this.pool.holds(r.id, x) && r.hours.includes(x)) held.push(x++);
      while (x < N && this.pool.holds(r.id, x) && !r.hours.includes(x)) held.push(x++);
      this.pool.release(r.id, held);
      return held;
    }

    // ---------- grace context (§6.2) ----------
    graceContextFor(r) {
      const sp = this.opt.speedKmh / 60; // km per minute
      const hub = this.hub.node;
      const o = r.order;
      if (!o) {
        const k = M.routeKm(r.pos, hub);
        return { stage: 'none', posToHubKm: E.round2(k), posToHubMin: Math.round(k / sp) };
      }
      const restN = o.restaurant.node, custN = o.customer.node;
      const custToHubKm = M.nodeKm(custN, hub), custToHubMin = custToHubKm / sp;
      if (o.stage === 'to_customer') {
        const toCust = M.routeKm(r.pos, custN);
        return { stage: 'to_customer', toCustKm: E.round2(toCust), custToHubKm: E.round2(custToHubKm), remainingDeliveryMin: Math.round(toCust / sp), custToHubMin: Math.round(custToHubMin) };
      }
      const toRest = o.stage === 'at_restaurant' ? 0 : M.routeKm(r.pos, restN);
      const restToCust = M.nodeKm(restN, custN);
      const waitMin = Math.max(0, o.readyAt - this.t - toRest / sp);
      return {
        stage: o.stage, toRestaurantKm: E.round2(toRest), restToCustKm: E.round2(restToCust), custToHubKm: E.round2(custToHubKm),
        remainingDeliveryMin: Math.round((toRest + restToCust) / sp + waitMin), custToHubMin: Math.round(custToHubMin),
      };
    }

    // ---------- main loop ----------
    run(minutes) {
      let left = minutes;
      while (left > 1e-9 && !this.finished) {
        const dt = Math.min(0.5, left);
        this.step(dt);
        left -= dt;
      }
    }

    step(dt) {
      this.t += dt;
      while (this.timers.length && this.timers[0].at <= this.t + 1e-9) {
        const tm = this.timers.shift();
        tm.fn();
        if (this.finished) return;
      }
      for (const r of this.riders) this.updateRider(r, dt);
    }

    endDay() {
      const open = this.riders.some((r) => r.trip && !r.trip.closed) || (this.parked || []).some((tr) => tr.snapshot);
      if (open && this.t < 26 * 60) {
        if (!this.overtimeNoted) { this.overtimeNoted = true; this.note(null, 'Wangoz slots are over, but some scooters are still out — waiting for them', ''); }
        this.at(this.t + 5, () => this.endDay(), 'end of day');
        return;
      }
      this.finished = true;
      this.note(null, `Day over — ${this.counters.orders} orders, ${this.counters.trips} EV trips, ${E.rupees(this.counters.revenuePaise)} EV charges, ${this.counters.warnings} warnings`, '', { kind: 'good' });
    }

    // ---------- movement ----------
    go(r, toNode, kmh, activity) {
      r.route = M.route(r.pos, toNode);
      r.routeD = 0;
      r.speed = kmh;
      r.activity = activity;
    }

    move(r, dt) {
      if (!r.route) return false;
      const adv = Math.min(r.speed * dt / 60, r.route.km - r.routeD);
      r.routeD += adv;
      r.pos = M.pointAt(r.route, r.routeD);
      if (r.vehicle === 'ev' && r.trip) r.trip.addKm(adv, this.t, this.ctx);
      if (r.scooter) r.scooter.pos = r.pos.slice();
      if (r.routeD >= r.route.km - 1e-9) { r.route = null; return true; }
      return false;
    }

    inHub(r) { return M.dist(r.pos, this.hub.pos) <= M.hub.radiusKm + this.cfg.geofence_buffer_m / 1000; }

    // ---------- rider behaviour ----------
    /** Index of the Wangoz slot running now (-1 outside slot hours). */
    hourNow() { return SL.at(this.t); }
    inSlot(r, h) { h = h === undefined ? this.hourNow() : h; return r.hours.includes(h) && !r.cancelledHours.has(h); }

    nextEvHour(r) {
      for (let h = SL.nextOrCurrent(this.t); h < N; h++) {
        if (!r.hours.includes(h) || r.cancelledHours.has(h) || r.unlockedHours.has(h) || r.skipHours.has(h)) continue;
        if (!this.pool.holds(r.id, h)) continue;
        if (this.t > this.noShowDeadline(r, h)) continue;
        return h;
      }
      return null;
    }

    updateRider(r, dt) {
      if (r.trip && r.trip.billing && !r.route) r.trip.tick(this.t, this.ctx); // stationary riders still accrue time
      this.drainTrip(r);
      const arrived = this.move(r, dt);
      const h = this.hourNow();
      switch (r.activity) {
        case 'HOME':
        case 'WORK':
        case 'RIDE_HOME': {
          if (r.activity === 'RIDE_HOME' && arrived) { r.activity = 'HOME'; r.vehicle = null; }
          // need to collect an EV?
          if (!r.trip || !r.trip.billing) {
            const nh = this.nextEvHour(r);
            if (nh !== null && !r.order) {
              const km = M.routeKm(r.pos, this.hub.node);
              const kmh = r.vehicle === 'own' ? this.opt.speedKmh : this.opt.commuteKmh;
              const leave = SL.startOf(nh) - (km / kmh) * 60 - 8;
              if (this.t >= leave) {
                r.online = false;
                this.go(r, this.hub.node, kmh, 'COMMUTE_HUB');
                this.note(r, `Heading to the hub for the ${SL.nameOf(nh)} EV slot`, '§3.5');
                break;
              }
            }
          }
          if (r.activity === 'WORK') this.work(r, dt, arrived);
          else if (r.activity === 'HOME' && this.inSlot(r) && !(r.trip && r.trip.billing)) {
            r.vehicle = 'own';
            r.activity = 'WORK';
            r.online = true;
            this.note(r, 'Online on own vehicle', '');
          }
          break;
        }
        case 'COMMUTE_HUB':
          if (arrived) { r.activity = 'AT_HUB'; r.waitLogged = {}; }
          break;
        case 'AT_HUB':
          if (Math.floor(this.t) !== r.lastTry) { r.lastTry = Math.floor(this.t); this.tryUnlock(r); }
          break;
        case 'KEY_ISSUE':
          if (this.t >= r.actionAt) this.startTrip(r);
          break;
        case 'PRE_SLOT':
          if (this.inSlot(r) && r.trip && r.trip.phase === 'ACTIVE') { r.activity = 'WORK'; r.online = true; this.note(r, 'Slot started — online on EV', '§5.3'); }
          break;
        case 'BREAK_RIDE':
          if (arrived) { r.activity = 'BREAK'; }
          break;
        case 'BREAK':
          if (r.trip && r.trip.phase === 'ACTIVE' && this.inSlot(r)) { r.activity = 'WORK'; r.online = true; this.note(r, 'Break over — online again on the same EV', '§4.1'); }
          else if (r.trip && r.trip.phase !== 'IN_BREAK' && !this.inSlot(r)) this.afterOrder(r);
          break;
        case 'RETURN':
        case 'RETURN_UNBILLED':
          if (arrived) this.arriveHub(r);
          break;
        case 'DETOUR':
          if (arrived) { r.activity = 'LINGER'; }
          break;
        case 'LINGER':
          if (this.t >= r.actionAt) { this.go(r, this.hub.node, this.opt.speedKmh, 'RETURN'); this.note(r, 'Finally heading back to the hub', '§6.4'); }
          else this.maybeImmobilize(r);
          break;
        case 'GHOST':
          if (arrived) r.ghostParked = true;
          this.maybeImmobilize(r);
          break;
        case 'END_PENDING':
          if (this.t >= r.actionAt) this.staffConfirm(r);
          break;
        case 'STRANDED':
          if (this.t >= r.actionAt) this.afterBreakdown(r);
          break;
        case 'TO_HUB_AFTER_BREAKDOWN':
          if (arrived) this.arriveHubAfterBreakdown(r);
          break;
        case 'WALK_HOME':
          if (arrived) { r.activity = 'HOME'; r.vehicle = null; }
          break;
        case 'DONE':
          break;
        default:
          break;
      }
    }

    work(r, dt, arrived) {
      const h = this.hourNow();
      const evTrip = r.vehicle === 'ev' && r.trip;
      const slotOn = this.inSlot(r, h) && (!evTrip || r.trip.phase === 'ACTIVE');
      r.online = slotOn && this.t >= r.pausedUntil;
      if (r.order) {
        const o = r.order;
        if (o.stage === 'to_restaurant' && arrived) { o.stage = 'at_restaurant'; }
        if (o.stage === 'at_restaurant' && this.t >= o.readyAt) {
          o.stage = 'to_customer';
          this.go(r, o.customer.node, this.opt.speedKmh, 'WORK');
        }
        if (o.stage === 'to_customer' && arrived) {
          r.order = null;
          r.ordersDone++;
          r.todayEarningsPaise += this.opt.earningsPerOrderPaise;
          r.money.weeklyUnpaidEarningsPaise += this.opt.earningsPerOrderPaise;
          this.counters.orders++;
          if (!slotOn) this.afterOrder(r);
        }
        return;
      }
      if (!slotOn) { this.afterOrder(r); return; }
      if (r.online && this.rand() < (this.opt.ordersPerHour / 60) * dt) this.newOrder(r);
    }

    newOrder(r) {
      const near = M.restaurants.filter((x) => M.dist(x.pos, r.pos) < 3.2);
      const rest = (near.length ? near : M.restaurants)[Math.floor(this.rand() * (near.length || M.restaurants.length))];
      const cands = M.areas.filter((a) => M.dist(a.pos, rest.pos) < 4);
      const tot = cands.reduce((s, a) => s + a.w, 0);
      let x = this.rand() * tot, cust = cands[0];
      for (const a of cands) { x -= a.w; if (x <= 0) { cust = a; break; } }
      const prep = this.opt.prepMin[0] + this.rand() * (this.opt.prepMin[1] - this.opt.prepMin[0]);
      r.order = { id: 'O' + (++this.orderSeq), restaurant: rest, customer: cust, stage: 'to_restaurant', readyAt: this.t + prep, createdAt: this.t };
      this.go(r, rest.node, this.opt.speedKmh, 'WORK');
    }

    /** What to do when the rider is free and not in an active slot. */
    afterOrder(r) {
      r.online = false;
      if (r.vehicle === 'ev' && r.trip) {
        const p = r.trip.phase;
        if (p === 'ACTIVE') { r.activity = 'WORK'; return; }
        if (p === 'IN_BREAK') { this.go(r, r.homeNode, this.opt.speedKmh, 'BREAK_RIDE'); this.note(r, 'Break — rides home on the EV (km billed at in-slot rate)', '§4.1'); return; }
        if (r.trip.billing) {
          if (r.trip.flags && r.trip.flags.ghost) {
            const a = M.areas[Math.floor(this.rand() * M.areas.length)];
            this.go(r, a.node, this.opt.speedKmh, 'GHOST');
            this.note(r, `Not returning — riding off to ${a.name}`, '§6.4', { kind: 'alert' });
            return;
          }
          if (r.trip.flags && r.trip.flags.late && !r.trip.flags.lateDone) {
            r.trip.flags.lateDone = true;
            r.actionAt = this.t + 25 + this.rand() * 45;
            this.go(r, r.homeNode, this.opt.speedKmh, 'DETOUR');
            this.note(r, 'Slot over, but stops at home before returning the scooter', '§6.4');
            return;
          }
          this.go(r, this.hub.node, this.opt.speedKmh, 'RETURN');
          return;
        }
        return;
      }
      // own vehicle or none
      if (this.inSlot(r)) { r.vehicle = r.vehicle || 'own'; r.activity = 'WORK'; return; }
      const next = r.hours.filter((x) => SL.startOf(x) > this.t && !r.cancelledHours.has(x));
      if (next.length && SL.startOf(next[0]) - this.t < 40) { r.activity = 'WORK'; return; }
      if (r.activity !== 'RIDE_HOME' && r.activity !== 'HOME') {
        if (r.vehicle === 'own') this.go(r, r.homeNode, this.opt.speedKmh, 'RIDE_HOME');
        else this.go(r, r.homeNode, this.opt.commuteKmh, 'WALK_HOME');
      }
    }

    // ---------- unlock (§5) ----------
    tryUnlock(r) {
      const h = this.nextEvHour(r);
      if (h === null) {
        r.activity = 'HOME';
        this.afterOrder(r);
        return;
      }
      const sc = this.scooters.find((s) => s.status === 'AVAILABLE');
      const res = E.checkUnlock({
        t: this.t, cfg: this.cfg,
        reservation: { slotStart: SL.startOf(h), deadline: this.noShowDeadline(r, h) },
        scooter: sc ? { status: 'AVAILABLE', inGeofence: true, telemetryOnline: true } : { status: 'NONE FREE' },
        rider: { licenceValid: r.licenceValid, termsAccepted: r.termsAccepted, activeSession: !!(r.trip && r.trip.billing) },
        discipline: r.discipline, money: r.money,
      });
      if (res.ok) {
        r.activity = 'KEY_ISSUE';
        r.actionAt = this.t + this.opt.staffKeyMin;
        r.pendingScooter = sc;
        r.pendingHour = h;
        sc.status = 'RESERVED_AT_COUNTER';
        this.note(r, `Unlock checks passed for ${sc.id} — MOBILIZE sent, staff issuing key`, '§5.3');
        return;
      }
      const blocking = res.failures.filter((f) => f !== 'WINDOW' && f !== 'STATUS');
      if (blocking.length) {
        const c = res.checks.find((x) => x.code === blocking[0]);
        this.note(r, `Unlock refused: ${c.label}${c.detail ? ' (' + c.detail + ')' : ''} — works on own vehicle instead`, c.rule, { kind: 'alert' });
        this.releaseAll(r);
        this.freeUp('a reserved rider could not unlock');
        r.vehicle = 'own';
        r.activity = 'HOME';
        return;
      }
      if (res.failures.includes('STATUS') && !r.waitLogged.status) {
        r.waitLogged.status = true;
        this.note(r, 'At the hub but no scooter is free yet — waiting (previous rider still out?)', '§5.1', { kind: 'alert' });
      }
    }

    startTrip(r) {
      const sc = r.pendingScooter, h0 = r.pendingHour;
      const held = [];
      for (let x = h0; x < N && this.pool.holds(r.id, x); x++) held.push(x);
      const type = r.bookingType === '3plus' ? '3plus' : '1to2';
      const slotHours = type === '3plus' ? held.filter((x) => r.hours.includes(x)) : [h0];
      const trip = new E.Trip({ riderId: r.id, riderType: type, slots: slotHours.map((x) => ({ start: SL.startOf(x), end: SL.endOf(x) })), startMin: this.t, cfg: this.cfg, scooterId: sc.id, hubId: this.hub.id });
      (type === '3plus' ? held : [h0]).forEach((x) => r.unlockedHours.add(x));
      trip.flags = {
        late: this.rand() < this.rates.lateReturn,
        forgetEnd: this.rand() < this.rates.forgetEnd,
        gpsFail: this.rand() < this.rates.gpsFail,
        ghost: this.rand() < this.rates.ghost,
      };
      r.trip = trip; r.trips.push(trip);
      r.scooter = sc; r.vehicle = 'ev';
      sc.status = 'IN_USE'; sc.riderId = r.id;
      this.counters.trips++;
      this.note(r, `Staff marked "Key issued" for ${sc.id}; rider and staff took photos. ${type === '3plus' ? `3+ session ${slotHours.length} slots, keeps scooter through breaks` : 'Must return after this slot + grace'}`, '§5.3', { kind: 'good', scooterId: sc.id });
      this.drainTrip(r);
      r.activity = this.inSlot(r) ? 'WORK' : 'PRE_SLOT';
      if (r.activity === 'WORK') r.online = true;
      // random incidents during this trip
      const win = this.cfg.swap_window_minutes;
      if (this.rand() < this.rates.validFault) this.at(this.t + 1 + this.rand() * (win - 2), () => this.action(r.id, 'faultSwap', { valid: true, auto: true }), 'fault');
      else if (this.rand() < this.rates.falseFault) this.at(this.t + 1 + this.rand() * (win - 2), () => this.action(r.id, 'faultSwap', { valid: false, auto: true }), 'false fault');
      const end = trip.lastSlotEnd;
      if (this.rand() < this.rates.breakdown) {
        const when = Math.max(this.t + win + 2, SL.startOf(h0)) + this.rand() * Math.max(10, end - Math.max(this.t + win + 2, SL.startOf(h0)) - 10);
        this.at(when, () => { if (r.trip === trip && trip.billing) this.action(r.id, 'breakdown', { choice: this.rand() < 0.75 ? 'continue' : 'end', auto: true }); }, 'breakdown');
      } else if (this.rand() < this.rates.emergency) {
        const when = SL.startOf(h0) + 10 + this.rand() * 60;
        this.at(when, () => { if (r.trip === trip && trip.billing) this.action(r.id, 'emergency', { auto: true }); }, 'emergency');
      }
      // §3.5 no-show checks for later blocks are scheduled per hour
    }

    // ---------- trip events → warnings, ledger ----------
    drainTrip(r) { if (r.trip) this.drainTripFor(r, r.trip); }

    drainTripFor(r, tr) {
      for (const ev of tr.drainEvents()) {
        if (ev.type === 'TRIP_STARTED') continue;
        const kind = ev.warning ? 'warn' : ev.type === 'GRACE_BREACHED' || ev.refused ? 'alert' : ev.type === 'TRIP_CLOSED' ? 'money' : 'info';
        this.log.push({ t: ev.t, riderId: r.id, rider: r.name, msg: ev.msg, rule: ev.rule, kind, assumption: ev.assumption, scooterId: tr.scooterId, notify: ev.notify });
        if (ev.type === 'GRACE_STARTED' && r.order && (r.order.stage === 'at_restaurant' || r.order.stage === 'to_restaurant') && this.rand() < this.rates.restaurantDelay) {
          const extra = 8 + Math.round(this.rand() * 17);
          this.at(this.t + 1, () => this.action(r.id, 'restaurantDelay', { minutes: extra, auto: true }), 'delay');
        }
        if (ev.type === 'GRACE_BREACHED') this.note(r, 'Push notification sent; admin is calling the rider', '§6.4', { kind: 'alert' });
        if (ev.warning) this.warn(r, ev.warning.category, ev.warning.reason, ev.warning.rule, ev.t);
      }
      if (tr.closed && !tr._ledgered) this.closeTrip(r, tr);
    }

    warn(r, category, reason, rule, t) {
      const w = E.applyWarning(r.discipline, category, reason, t === undefined ? this.t : t, this.cfg, rule);
      this.counters.warnings++;
      let msg = `${category === 'BOTH' ? 'Both' : category === 'EV' ? 'EV' : 'Wangoz'} warning: ${reason} (this month ${w.monthCount}/${this.cfg.monthly_warning_limit})`;
      if (w.crossed) msg += ` — limit crossed: ${E.consequenceText(w) || 'no consequence'}`;
      if (w.blockPending) msg += ' — lifetime limit reached, block waiting for admin confirmation';
      this.note(r, msg, rule, { kind: 'warn', assumption: w.assumption });
      if (w.penaltyPaise) this.debit(r, 'PENALTY', w.penaltyPaise, 'Warning limit crossed', '§10.3');
      return w;
    }

    debit(r, type, paise, what, rule) {
      r.ledger.push({ t: this.t, type, paise, what, status: 'UNBILLED' });
      r.money.unsettledEvPaise += paise;
      this.counters.revenuePaise += paise;
      this.note(r, `Ledger debit ${E.rupees(paise)} — ${what}`, rule || '§11.5', { kind: 'money' });
    }

    closeTrip(r, tr) {
      tr._ledgered = true;
      const c = tr.cost();
      if (c.total > 0) {
        r.ledger.push({ t: this.t, type: 'TRIP', paise: c.total, what: `Trip ${tr.id} (${E.round2(tr.totalKm)} km)`, status: 'UNBILLED', trip: tr.id, lines: c.lines });
        r.money.unsettledEvPaise += c.total;
        this.counters.revenuePaise += c.total;
      }
    }

    // ---------- returning (§8) ----------
    arriveHub(r) {
      const tr = r.trip;
      if (!tr) { r.activity = 'HOME'; return; }
      if (tr.phase === 'RETURNING_UNBILLED') {
        tr.staffConfirm(this.t);
        this.drainTrip(r);
        this.releaseScooter(r, 'AVAILABLE', 'returned after emergency');
        r.activity = 'DONE';
        return;
      }
      if (!tr.billing) return;
      if (tr.flags.forgetEnd && tr.autoEndAllowed(this.t)) {
        tr.markParked(this.t, this.ctx);
        this.note(r, 'Parked at the hub but forgot to tap End Ride', '§8.3');
        const sc = r.scooter;
        const parkedAt = this.t;
        this.at(this.t + this.cfg.hub_idle_autoend_minutes, () => {
          if (tr.snapshot && tr.snapshot.at === parkedAt) {
            tr.autoEnd(this.t);
            this.drainTripFor(r, tr);
            this.note(null, `Hub staff collected the key for ${sc.id}`, '§8.3', { assumption: 'A3', scooterId: sc.id });
            sc.status = 'AVAILABLE'; sc.riderId = null;
            this.releasePast(r);
            this.freeUp('a scooter became free');
          }
        }, 'auto end');
        sc.pos = this.bayPos(this.scooters.indexOf(sc));
        this.parked = (this.parked || []).concat([tr]);
        this.afterReturn(r);
        return;
      }
      if (tr.flags.gpsFail) {
        tr.endRideWithPhoto(this.t, this.ctx);
        this.note(r, 'GPS could not confirm the hub — rider submitted a photo of the parked scooter', '§8.2');
      } else tr.endRide(this.t, this.ctx);
      this.drainTrip(r);
      r.activity = 'END_PENDING';
      r.online = false;
      r.actionAt = this.t + (tr.flags.gpsFail ? this.opt.staffConfirmMin + 2 : this.opt.staffConfirmMin);
    }

    staffConfirm(r) {
      const tr = r.trip;
      tr.staffConfirm(this.t);
      this.drainTrip(r);
      this.releaseScooter(r, 'AVAILABLE', 'returned');
      this.afterReturn(r);
    }

    releaseScooter(r, status, why) {
      const sc = r.scooter || this.scooters.find((s) => r.trip && s.id === r.trip.scooterId);
      if (sc) {
        sc.status = status;
        sc.riderId = null;
        if (status === 'AVAILABLE' || status === 'MAINTENANCE') sc.pos = this.bayPos(this.scooters.indexOf(sc));
      }
      this.releasePast(r, r.trip);
      if (r.trip && r.trip.billing === false) { r.trip = null; }
      r.scooter = null;
      if (r.vehicle === 'ev') r.vehicle = null;
      if (status === 'AVAILABLE') this.freeUp('a scooter became free');
    }

    /** Free held hours that already started (and a 1–2 rider's returned slot). */
    releasePast(r, tr) {
      const past = [];
      for (let x = 0; x < N; x++) if (SL.startOf(x) <= this.t && this.pool.holds(r.id, x)) past.push(x);
      if (tr && tr.riderType === '1to2') past.push(...tr.slots.map((s) => SL.indexOfStart(s.start)));
      this.pool.release(r.id, past);
    }

    releaseAll(r) {
      const held = [];
      for (let x = 0; x < N; x++) if (this.pool.holds(r.id, x)) held.push(x);
      this.pool.release(r.id, held);
      this.pool.dequeue(r.id);
      held.forEach((x) => r.skipHours.add(x));
    }

    afterReturn(r) {
      r.trip = null; r.vehicle = null; r.scooter = null; r.online = false;
      if (this.inSlot(r)) { r.vehicle = 'own'; r.activity = 'WORK'; this.note(r, 'Back online on own vehicle', ''); return; }
      this.go(r, r.homeNode, this.opt.commuteKmh, 'WALK_HOME');
    }

    maybeImmobilize(r) {
      const tr = r.trip;
      if (!tr || !tr.billing || !tr.otStart) return;
      if (this.t - tr.otStart < this.opt.adminResponseMin) return;
      const stationary = !r.route;
      if (!stationary) {
        if (!tr._refusedLogged) { tr._refusedLogged = true; tr.adminImmobilize(this.t, false, this.ctx); this.drainTrip(r); }
        return;
      }
      tr.adminImmobilize(this.t, true, this.ctx);
      this.drainTrip(r);
      this.rescue(r, 'immobilised by admin');
      r.activity = 'WALK_HOME';
      this.go(r, r.homeNode, this.opt.commuteKmh, 'WALK_HOME');
    }

    rescue(r, why) {
      const sc = r.scooter;
      if (!sc) return;
      sc.status = 'MAINTENANCE_RESCUE';
      sc.riderId = null;
      const at = this.t;
      this.note(null, `${sc.id} marked MAINTENANCE_RESCUE (${why}) — rescue van on the way`, '§9.4', { kind: 'alert', scooterId: sc.id });
      this.at(at + this.opt.rescueMin, () => {
        sc.status = 'MAINTENANCE';
        sc.pos = this.bayPos(this.scooters.indexOf(sc));
        this.note(null, `${sc.id} brought back to the hub for repair`, '', { scooterId: sc.id });
        this.at(this.t + this.opt.repairMin, () => {
          sc.status = 'AVAILABLE';
          this.note(null, `${sc.id} repaired — AVAILABLE again`, '§3.4', { kind: 'good', scooterId: sc.id });
          this.freeUp('a scooter was repaired');
        }, 'repair');
      }, 'rescue');
      // pool: this scooter is out, so spots shrink; riders who held spots keep them (operational count drops)
      const held = [];
      for (let x = 0; x < N; x++) if (this.pool.holds(r.id, x) && SL.startOf(x) <= this.t) held.push(x);
      this.pool.release(r.id, held);
      r.scooter = null;
      if (r.vehicle === 'ev') r.vehicle = null;
      r.trip = null;
    }

    // ---------- breakdown aftermath (§9.1) ----------
    afterBreakdown(r) {
      if (r.breakdownChoice === 'end') {
        this.cancelDay(r, 'Breakdown → End session: EV session ends and the Wangoz slot is cancelled', false);
        this.warn(r, 'BOTH', 'Breakdown → End session', '§9.1');
        this.go(r, r.homeNode, this.opt.commuteKmh, 'WALK_HOME');
        return;
      }
      this.note(r, `Continues the slot — Wangoz pauses orders for ${this.cfg.breakdown_continue_window_minutes} min; rider heads to the hub for a free EV`, '§9.1');
      r.pausedUntil = this.t + this.cfg.breakdown_continue_window_minutes;
      r.breakdownAt = r.breakdownAt || this.t;
      this.go(r, this.hub.node, this.opt.commuteKmh, 'TO_HUB_AFTER_BREAKDOWN');
    }

    arriveHubAfterBreakdown(r) {
      const late = this.t - r.breakdownAt > this.cfg.breakdown_continue_window_minutes;
      const sc = this.scooters.find((s) => s.status === 'AVAILABLE');
      const h = this.hourNow();
      if (sc && this.inSlot(r)) {
        if (!this.pool.holds(r.id, h)) this.pool.reserve(r.id, [h]);
        r.unlockedHours.add(h);
        r.pendingScooter = sc; r.pendingHour = h;
        sc.status = 'RESERVED_AT_COUNTER';
        r.activity = 'KEY_ISSUE';
        r.actionAt = this.t + this.opt.staffKeyMin;
        this.note(r, `Takes free scooter ${sc.id} after the breakdown`, '§9.1');
      } else {
        r.vehicle = 'own';
        r.activity = this.inSlot(r) ? 'WORK' : 'HOME';
        this.note(r, 'No free EV at the hub — switches to own vehicle', '§9.1');
      }
      if (late) this.warn(r, 'BOTH', `Breakdown → Continue, not back online within ${this.cfg.breakdown_continue_window_minutes} min`, '§9.1');
      else this.note(r, 'Back online within the breakdown window — no warning', '§9.1', { kind: 'good' });
      r.breakdownAt = null;
      r.pausedUntil = 0;
    }

    /** Release all remaining holds and cancel the rest of the Wangoz slots today. */
    cancelDay(r, why, logIt) {
      r.hours.filter((x) => SL.endOf(x) > this.t).forEach((x) => r.cancelledHours.add(x));
      const held = [];
      for (let x = 0; x < N; x++) if (this.pool.holds(r.id, x)) held.push(x);
      this.pool.release(r.id, held);
      this.pool.dequeue(r.id);
      if (logIt !== false) this.note(r, why, '§3.6');
      this.freeUp('a reservation was released');
    }

    // ---------- scheduled hourly checks ----------
    checkNoShows() {
      for (const r of this.riders) {
        for (let x = 0; x < N; x++) {
          if (!this.pool.holds(r.id, x) || r.unlockedHours.has(x) || !r.hours.includes(x) || r.cancelledHours.has(x)) continue;
          if (r.trip && r.trip.billing) continue;
          if (this.t <= this.noShowDeadline(r, x)) continue;
          if (r.activity === 'KEY_ISSUE') continue; // key is being handed over
          const present = r.activity === 'AT_HUB';
          const freed = this.releaseBlock(r, x);
          if (present) {
            this.note(r, `Reservation for the ${SL.nameOf(x)} slot expired while the rider waited at the hub (no scooter physically free) — no warning`, '§3.5', { kind: 'alert', assumption: 'A11' });
            r.activity = 'HOME';
            r.vehicle = 'own';
            this.afterOrder(r);
          } else {
            this.note(r, `Did not collect the reserved EV for the ${SL.nameOf(x)} slot — EXPIRED_NO_SHOW, spot freed`, '§3.5', { kind: 'alert' });
            this.warn(r, 'EV', 'EV no-show (did not collect a reserved EV)', '§3.5');
          }
          r.skipHours.add(x);
          if (freed.length) this.freeUp('a no-show freed a spot');
        }
      }
    }

    // ---------- manual & random actions ----------
    action(riderId, type, o) {
      o = o || {};
      const r = this.riderById(riderId);
      if (!r) return { ok: false, msg: 'Unknown rider' };
      const tr = r.trip;
      const by = o.auto ? '' : ' (triggered manually)';
      switch (type) {
        case 'breakdown': {
          if (!tr || !tr.billing || r.vehicle !== 'ev') return { ok: false, msg: 'Needs an active EV trip' };
          tr.breakdown(this.t, this.ctx);
          this.drainTrip(r);
          if (r.order) { this.note(r, `Order ${r.order.id} reassigned by Wangoz`, ''); r.order = null; }
          this.rescue(r, 'breakdown' + by);
          r.route = null;
          r.online = false;
          r.breakdownChoice = o.choice || 'continue';
          r.breakdownAt = this.t;
          r.activity = 'STRANDED';
          r.actionAt = this.t + 1;
          return { ok: true };
        }
        case 'emergency': {
          if (!tr || !tr.billing || r.vehicle !== 'ev') return { ok: false, msg: 'Needs an active EV trip' };
          tr.emergency(this.t, true, this.ctx);
          this.drainTrip(r);
          if (r.order) { this.note(r, `Order ${r.order.id} reassigned by Wangoz`, ''); r.order = null; }
          this.cancelDay(r, 'Personal emergency — Wangoz slot ended' + by, true);
          const deadline = this.t + (M.routeKm(r.pos, this.hub.node) / this.opt.speedKmh) * 60 + E.CONST.return_deadline_buffer_minutes;
          this.note(r, `Returning to the hub unbilled — deadline ${E.hhmm(deadline)}`, '§9.2', { assumption: 'A8' });
          this.go(r, this.hub.node, this.opt.speedKmh * 0.8, 'RETURN_UNBILLED');
          return { ok: true };
        }
        case 'accident': {
          if (!tr || !tr.billing || r.vehicle !== 'ev') return { ok: false, msg: 'Needs an active EV trip' };
          tr.accident(this.t, this.ctx);
          this.drainTrip(r);
          if (r.order) r.order = null;
          r.discipline.damageCount++;
          if (r.discipline.damageCount >= 2) {
            this.debit(r, 'DAMAGE', E.CONST.insurance_excess_paise, `Insurance excess — rider-caused damage #${r.discipline.damageCount}`, '§12.1');
            this.log[this.log.length - 1].assumption = 'A5';
          } else this.note(r, 'First rider-caused damage — covered by the one free lifetime incident', '§12.1');
          this.note(r, 'Admin reviews the accident before any further charge or warning', '§9.3');
          this.rescue(r, 'accident' + by);
          this.cancelDay(r, 'Off for the day after the accident', true);
          r.route = null;
          this.go(r, r.homeNode, this.opt.commuteKmh, 'WALK_HOME');
          return { ok: true };
        }
        case 'theft': {
          if (!tr || !tr.billing) return { ok: false, msg: 'Needs an active EV trip' };
          tr.theft(this.t, this.ctx);
          this.drainTrip(r);
          this.note(r, 'FIR filed and key returned — no rider liability', '§12.2');
          this.rescue(r, 'theft — immobilised once stationary, recovered');
          this.cancelDay(r, 'Off for the day after the theft', true);
          r.order = null; r.route = null;
          this.go(r, r.homeNode, this.opt.commuteKmh, 'WALK_HOME');
          return { ok: true };
        }
        case 'faultSwap': {
          if (!tr || !tr.billing) return { ok: false, msg: 'Needs an active EV trip' };
          const result = tr.faultSwap(this.t, o.valid !== false, this.ctx);
          this.drainTrip(r);
          if (result === 'swapped') {
            const old = r.scooter;
            old.status = 'MAINTENANCE'; old.riderId = null; old.pos = this.bayPos(this.scooters.indexOf(old));
            this.at(this.t + this.opt.repairMin, () => { old.status = 'AVAILABLE'; this.note(null, `${old.id} repaired — AVAILABLE again`, '§3.4', { kind: 'good' }); this.freeUp('a scooter was repaired'); }, 'repair');
            r.scooter = null; r.vehicle = null; r.trip = null; r.order = null;
            const h = Math.max(SL.nextOrCurrent(this.t), SL.indexOfStart(tr.slots[0].start));
            tr.slots.forEach((s) => r.unlockedHours.delete(SL.indexOfStart(s.start)));
            for (let x = h; x < N && this.pool.holds(r.id, x); x++) r.unlockedHours.delete(x);
            const free = this.scooters.find((s) => s.status === 'AVAILABLE');
            r.pos = this.hub.pos.slice(); r.route = null;
            if (free) { r.activity = 'AT_HUB'; r.waitLogged = {}; this.tryUnlock(r); }
            else {
              this.note(r, 'No other scooter free — uses own vehicle now, top of the queue for the next slot', '§5.4');
              const cur = SL.nextOrCurrent(this.t);
              const next = r.evHours.find((x) => SL.startOf(x) > this.t);
              this.releaseBlock(r, cur);
              if (next !== undefined) this.pool.enqueue(r.id, next, this.t, true);
              r.skipHours.add(cur);
              r.vehicle = 'own'; r.activity = this.inSlot(r) ? 'WORK' : 'HOME';
            }
          }
          return { ok: result !== 'too_late', msg: result === 'too_late' ? `Only within ${this.cfg.swap_window_minutes} min of unlock` : '' };
        }
        case 'cancelRest': {
          const future = r.hours.filter((x) => SL.startOf(x) > this.t - 1 && !r.cancelledHours.has(x));
          const starts = future.map((x) => SL.startOf(x));
          const holding = tr && tr.billing && r.vehicle === 'ev';
          if (!future.length && !holding) return { ok: false, msg: 'No slots left today' };
          const evReserved = future.some((x) => this.pool.holds(r.id, x)) || holding;
          const w = E.cancellationWarning({ t: this.t, slotStarts: starts.length ? starts : [this.t], evReserved, d: r.discipline, cfg: this.cfg });
          this.note(r, `Cancels the rest of today's Wangoz slots${by} — EV reservations auto-cancelled (one combined event)`, '§3.6');
          if (w.category) this.warn(r, w.category, w.why, w.rule);
          else this.note(r, w.why + ' — no warning', w.rule);
          if (w.assumption) this.log[this.log.length - 1].assumption = w.assumption;
          if (holding && tr.riderType === '3plus' && tr.cancelRemaining(this.t, this.ctx)) {
            this.drainTrip(r);
            r.online = false;
            if (!r.order) this.go(r, this.hub.node, this.opt.speedKmh, 'RETURN');
          }
          future.forEach((x) => r.cancelledHours.add(x));
          const held = [];
          for (let x = 0; x < N; x++) if (SL.startOf(x) > this.t && this.pool.holds(r.id, x)) held.push(x);
          this.pool.release(r.id, held);
          this.pool.dequeue(r.id);
          this.freeUp('a reservation was released');
          return { ok: true };
        }
        case 'restaurantDelay': {
          if (!tr || !r.order || tr.phase !== 'GRACE') return { ok: false, msg: 'Only during grace with an order at the restaurant' };
          r.order.readyAt += o.minutes || 15;
          tr.restaurantDelay(o.minutes || 15, this.t, this.ctx);
          this.drainTrip(r);
          return { ok: true };
        }
        case 'fine': {
          this.debit(r, 'FINE', o.amountPaise || 50000, 'Traffic fine (e-challan) matched to this rider\'s trip', '§12.3');
          this.warn(r, 'EV', 'Traffic fine (e-challan)', '§12.3');
          return { ok: true };
        }
        case 'late': {
          if (!tr) return { ok: false, msg: 'Needs an EV trip' };
          tr.flags.late = true; tr.flags.lateDone = false;
          this.note(r, 'Will return late after the slot' + by, '');
          return { ok: true };
        }
        case 'forgetEnd': {
          if (!tr) return { ok: false, msg: 'Needs an EV trip' };
          tr.flags.forgetEnd = true;
          this.note(r, 'Will forget to tap End Ride' + by, '');
          return { ok: true };
        }
        case 'gpsFail': {
          if (!tr) return { ok: false, msg: 'Needs an EV trip' };
          tr.flags.gpsFail = true;
          this.note(r, 'GPS will fail at the hub on return' + by, '');
          return { ok: true };
        }
        case 'noShow': {
          const nh = this.nextEvHour(r);
          if (nh === null) return { ok: false, msg: 'No upcoming EV reservation' };
          r.skipHours.add(nh);
          if (r.activity === 'COMMUTE_HUB' || r.activity === 'AT_HUB') { r.activity = 'HOME'; r.route = null; }
          this.note(r, `Will not collect the EV for the ${SL.nameOf(nh)} slot${by}`, '');
          return { ok: true };
        }
        case 'immobilize': {
          if (!tr || !tr.billing) return { ok: false, msg: 'Needs an active EV trip' };
          const stationary = !r.route;
          const ok = tr.adminImmobilize(this.t, stationary, this.ctx);
          this.drainTrip(r);
          if (ok) { this.rescue(r, 'immobilised by admin'); r.order = null; this.go(r, r.homeNode, this.opt.commuteKmh, 'WALK_HOME'); }
          return { ok, msg: ok ? '' : 'Scooter is moving — §17' };
        }
        default:
          return { ok: false, msg: 'Unknown action' };
      }
    }

    // ---------- views ----------
    statusOf(r) {
      const tr = r.trip;
      if (tr && r.vehicle === 'ev') {
        const seg = tr.currentSegment();
        return { seg, label: SEG_LABEL[seg] || seg };
      }
      if (tr && tr.phase === 'RETURNING_UNBILLED') return { seg: 'UNBILLED_RETURN', label: 'Returning (unbilled)' };
      if (r.activity === 'AT_HUB' || r.activity === 'KEY_ISSUE') return { seg: 'HUB', label: r.activity === 'KEY_ISSUE' ? 'Collecting key' : 'Waiting at hub' };
      if (r.activity === 'COMMUTE_HUB') return { seg: 'COMMUTE', label: 'Going to hub' };
      if (r.vehicle === 'own' && r.online) return { seg: 'OWN', label: 'Online · own vehicle' };
      if (r.vehicle === 'own') return { seg: 'OWN_OFF', label: 'Own vehicle · offline' };
      if (r.activity === 'STRANDED' || r.activity === 'TO_HUB_AFTER_BREAKDOWN') return { seg: 'STRANDED', label: 'After breakdown' };
      if (r.activity === 'END_PENDING') return { seg: 'HUB', label: 'Waiting for staff' };
      if (r.activity === 'DONE') return { seg: 'OFF', label: 'Done for the day' };
      return { seg: 'OFF', label: r.activity === 'WALK_HOME' ? 'Going home' : 'Off duty' };
    }

    hubStatus() {
      const h = Math.min(N - 1, SL.nextOrCurrent(this.t));
      const nextH = Math.min(N - 1, h + 1);
      const operational = this.pool.operationalFn();
      return {
        hour: h, operational,
        reservedNow: this.pool.taken(h), freeNow: this.pool.available(h),
        reservedNext: this.pool.taken(nextH), freeNext: this.pool.available(nextH),
        queueNow: this.pool.queueFor(h).map((q) => ({ name: this.riderById(q.riderId).name, top: q.top })),
        queueNext: this.pool.queueFor(nextH).map((q) => ({ name: this.riderById(q.riderId).name, top: q.top })),
        atHub: this.scooters.filter((s) => s.status === 'AVAILABLE').length,
      };
    }

    settlement() {
      return this.riders.map((r) => {
        const s = E.settleWeek({ cfg: this.cfg, deductionsPaise: r.money.unsettledEvPaise, weeklyEarningsPaise: r.money.weeklyUnpaidEarningsPaise, depositHeldPaise: r.money.depositAvailablePaise, carryInPaise: r.money.carryForwardPaise });
        return { rider: r.name, id: r.id, s };
      });
    }
  }

  const SEG_LABEL = {
    IN_SLOT: 'In slot', BREAK: 'Break', GRACE: 'Grace', CANCEL_GRACE: 'Cancellation grace', OVERTIME_KM: 'Overtime (km)',
    OVERTIME_TIME: 'Overtime (₹/min)', UNBILLED_RETURN: 'Returning (unbilled)', STOPPED: 'Billing stopped',
  };

  // hourly no-show checks: wrap step to run them each minute boundary
  const baseStep = Sim.prototype.step;
  Sim.prototype.step = function (dt) {
    const before = Math.floor(this.t);
    baseStep.call(this, dt);
    if (Math.floor(this.t) !== before && !this.finished) this.checkNoShows();
  };

  root.WSim = { Sim, SIM_DEFAULTS, PROFILES, RATES, SEG_LABEL };
  if (typeof module !== 'undefined') module.exports = root.WSim;
})(typeof window !== 'undefined' ? window : globalThis);
