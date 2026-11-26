/*
 * replay.js — plays one scenario from scenarios.js on the map.
 *
 * The rules come from the compiled test (testrunner.compile), step by step,
 * so what you watch is exactly what the test checks. This file only adds the
 * picture: where the rider is, which vehicle they are on, which scooter is
 * where. It exposes the same shape as the day simulation (riders, scooters,
 * log, t, statusOf), so both map renderers can draw it.
 */
(function (root) {
  'use strict';
  const E = root.WEngine, T = root.WTests, M = root.WMap, S = root.WSim, SL = root.WSlots;

  const POOL_NAMES = { A: 'Arun', B: 'Bala', C: 'Chitra', D: 'Dinesh', E: 'Eswar', F: 'Farook', G: 'Gopi', H: 'Hari' };
  const POOL_HOMES = { A: 'Nethaji Nagar', B: 'R.P. Pudur', C: 'C E B Colony', D: 'Ganesapuram', E: 'K K Nagar', F: 'Natarajapuram', G: 'Thiruvalluvar Colony', H: 'Sathya Nagar' };
  const SOLO = { id: 'R1', name: 'Kavin', home: 'Natarajapuram' };

  const HUB_EVENTS = ['endRide', 'endRidePhoto', 'arriveHub', 'park', 'faultSwap', 'unlock', 'staffConfirm', 'photoRejected', 'move', 'autoEnd'];
  const MARKERS = ['rateChange', 'cutoff', 'restaurantDelay', 'dispute', 'disputeResolve', 'fine', 'assigned', 'settle', 'cancel'];
  const AWAY_STOPS = ['breakdown', 'accident', 'theft', 'forceEnd', 'emergency', 'immobilize'];

  function rng(seed) { let s = (seed >>> 0) || 1; return () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s / 4294967296; }; }
  function hash(str) { let h = 2166136261; for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0; }
  function areaByName(n) { return M.areas.find((a) => a.name === n) || M.areas[0]; }
  function lerp(a, b, u) { return [a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u]; }
  function mkPath(pts) {
    const cum = [0];
    for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + M.dist(pts[i - 1], pts[i]));
    return { pts, cum, km: cum[cum.length - 1] };
  }
  function cutPath(p, km) {
    if (km >= p.km) return p;
    const pts = [p.pts[0]];
    for (let i = 1; i < p.pts.length; i++) {
      if (p.cum[i] < km) pts.push(p.pts[i]);
      else { pts.push(M.pointAt(p, km)); break; }
    }
    return mkPath(pts);
  }

  /** Describe one scenario event in plain words (for the step list). */
  function describe(ev, sc, cfg, scn) {
    const slotName = (x) => { try { return SL.nameOf(SL.index(x)); } catch (e) { return String(x); } };
    const riderSlot = (i) => { const s = scn && scn.slots ? scn.slots[i] : null; return typeof s === 'string' ? slotName(s) : `slot ${i + 1}`; };
    const tm = (v) => { try { return E.hhmm(T.time(v, sc)); } catch (e) { return String(v); } };
    const val = (v) => { try { return T.resolve(v, sc); } catch (e) { return v; } };
    const money = (m) => m ? Object.entries(val(m)).map(([k, v]) => `${k.replace(/Paise$/, '').replace(/([A-Z])/g, ' $1').toLowerCase()} ${E.rupees(v)}`).join(', ') : '';
    switch (ev.type) {
      case 'unlock': {
        const bits = [];
        if (ev.scooter) bits.push(Object.entries(val(ev.scooter)).map(([k, v]) => k === 'status' ? `scooter is ${String(v).toLowerCase()}` : k === 'inGeofence' ? 'scooter just outside the geofence' : k === 'telemetryOnline' ? 'scooter telemetry offline' : k).join(', '));
        if (ev.rider) bits.push(Object.entries(val(ev.rider)).map(([k]) => k === 'licenceValid' ? 'licence expired' : k === 'termsAccepted' ? 'EV terms not accepted' : k).join(', '));
        if (ev.wangozSlotValid === false) bits.push('Wangoz says the slot is no longer valid');
        if (ev.money) bits.push(money(ev.money));
        return `Scans the QR at the hub to unlock${scn && scn.slots && scn.slots.length > 1 ? ` for ${riderSlot(ev.slot || 0)}` : ''}${bits.length ? ' — ' + bits.join('; ') : ''}`;
      }
      case 'drive': return `Rides ${val(ev.km)} km (${tm(ev.from)}–${tm(ev.to)})`;
      case 'wait': return `Stays parked (${tm(ev.from)}–${tm(ev.to)})`;
      case 'park': return 'Parks inside the hub, ignition off — forgets to tap End Ride';
      case 'move': return 'Moves the scooter again';
      case 'endRide': return `Taps End Ride at the hub${ev.staffAt ? ` — staff confirm the key at ${tm(ev.staffAt)}` : ''}`;
      case 'endRidePhoto': return 'GPS can’t confirm the hub — submits a photo of the parked scooter';
      case 'photoRejected': return 'Hub staff reject the photo';
      case 'staffConfirm': return 'Hub staff confirm the photo and mark “Key received”';
      case 'arriveHub': return 'Arrives back at the hub';
      case 'autoEnd': return `${cfg.hub_idle_autoend_minutes} min idle in the hub — auto-end check`;
      case 'restaurantDelay': return `Wangoz reports the food will be ${val(ev.minutes)} min late`;
      case 'breakdown': return `Scooter breaks down — rider chooses to ${ev.choice === 'end' ? 'end the session' : `continue (back online after ${val(ev.backOnlineAfterMin)} min)`}${ev.falseBreakdown ? '; technician later finds no fault' : ''}`;
      case 'emergency': return ev.canReturn === false ? 'Personal emergency — can’t bring the scooter back' : `Personal emergency — ends the session and rides back${ev.routeMinToHub ? ` (route ${val(ev.routeMinToHub)} min)` : ''}`;
      case 'accident': return `Accident${ev.riderCaused ? ' (rider-caused)' : ''} — reports it in the app`;
      case 'theft': return 'Scooter stolen — rider reports theft';
      case 'forceEnd': return 'Admin force-ends the stuck session';
      case 'faultSwap': return ev.valid === false ? 'Reports a fault — staff find nothing wrong' : `Reports a fault — staff confirm it${ev.noScooterFree ? '; no other scooter is free' : ''}`;
      case 'cancel': return `Cancels the ${(ev.slots || [0]).map(riderSlot).join(' and ')} slot${(ev.slots || [0]).length > 1 ? 's' : ''}${ev.evReserved === false ? ' (no EV booked)' : ''}`;
      case 'assigned': return 'A scooter frees up — assigned from the queue';
      case 'noShow': return ev.atHub ? `Waits at the hub for ${riderSlot(ev.slot || 0)}, but no scooter is physically free` : `Doesn’t come to collect the EV for ${riderSlot(ev.slot || 0)}`;
      case 'immobilize': return `Admin tries to immobilise — scooter is ${ev.stationary === false ? 'moving' : 'stationary'}`;
      case 'fine': return `E-challan of ${E.rupees(val(ev.amountPaise))}${ev.session === false ? ' at a time nobody had the scooter' : ' matched to this rider'}`;
      case 'rateChange': return `Admin changes ${Object.keys(ev.set).join(', ')}`;
      case 'cutoff': return 'Weekly settlement cutoff (trip still running)';
      case 'settle': return 'Weekly settlement runs';
      case 'dispute': return 'Rider raises a km dispute';
      case 'disputeResolve': return `Admin ${ev.accepted === false ? 'rejects' : 'accepts'} the dispute`;
      case 'book': return `${POOL_NAMES[ev.rider] || ev.rider} ${ev.add ? 'adds' : 'books'} ${ev.slots.length} EV slot${ev.slots.length > 1 ? 's' : ''} (${ev.slots.map(slotName).join(', ')})${ev.banned ? ' — has an EV ban' : ''}${ev.licenceValid === false ? ' — licence expired' : ''}`;
      case 'release': return `${POOL_NAMES[ev.rider] || ev.rider} gives up their spot${ev.why ? ' (' + ev.why + ')' : ''}`;
      case 'assign': return `Queue assignment for the ${slotName(ev.slot)} slot${ev.online && ev.online.length ? ` — ${ev.online.map((x) => POOL_NAMES[x] || x).join(', ')} already online` : ''}`;
      default: return ev.type;
    }
  }

  class ScenarioWorld {
    constructor(scn, cfg) {
      this.scn = scn;
      this.isScenario = true;
      this.cfg = Object.assign({}, cfg);
      this.prog = T.compile(scn, cfg);
      this.sc = this.prog.scope;
      this.steps = this.prog.steps;
      this.idx = 0;
      this.log = [];
      this.logSeen = 0;
      this.finished = false;
      this.done = false; // all steps executed
      this.result = null;
      this.error = null;
      this.rand = rng(hash(scn.id));
      this.counters = { orders: 0, trips: 0, warnings: 0, revenuePaise: 0 };
      this.isPool = this.prog.kind === 'pool';
      this.descs = scn.events.map((ev) => describe(ev, this.sc, this.cfg, scn));
      this.virtualTimes();
      this.vStart = (this.steps.length ? this.steps[0].vt : 12 * 60) - (this.isPool ? 4 : 16);
      this.vEnd = (this.steps.length ? this.steps[this.steps.length - 1].vt : 12 * 60) + 10;
      this.t = this.vStart;
      this.opt = { startMin: this.vStart, endMin: this.vEnd };
      this.hub = { pos: M.hub.pos.slice(), node: M.hub.node };
      this.setupScooters();
      if (this.isPool) this.setupPool(); else this.setupSolo();
      this.update();
    }

    // ---------- timeline ----------
    virtualTimes() {
      let off = 0, prev = -Infinity;
      this.evV = {};
      for (const s of this.steps) {
        let v = s.t + off;
        if (v < prev - 0.5) {
          const k = Math.ceil((prev - v) / 1440);
          off += k * 1440; v = s.t + off;
          s.jump = true;
        }
        s.vt = v; s.off = off;
        prev = Math.max(prev, v);
        const e = this.evV[s.ei] || (this.evV[s.ei] = { v0: Infinity, v1: -Infinity, off });
        if (s.motion) { e.v0 = Math.min(e.v0, s.from + off); e.v1 = Math.max(e.v1, s.to + off); } else { e.v0 = Math.min(e.v0, v); e.v1 = Math.max(e.v1, v); }
      }
    }

    // ---------- scooters ----------
    setupScooters() {
      const evs = this.scn.events;
      let n = this.isPool ? Math.max(1, T.resolve(this.scn.scooters, this.sc)) : 3;
      if (evs.some((e) => e.noScooterFree)) n = 1;
      this.scooters = [];
      for (let i = 0; i < n; i++) this.scooters.push({ id: 'EV-' + String(i + 1).padStart(2, '0'), status: 'AVAILABLE', riderId: null, pos: M.bayPos(i) });
      if (evs.some((e) => e.type === 'noShow' && e.atHub)) this.scooters.forEach((s) => { s.status = 'IN_USE'; s.riderId = 'OTHER'; s.pos = [9, 9]; });
      this.tripScooter = new Map();
      this.tripsSeen = 0;
    }

    // ---------- solo rider (the usual scenario) ----------
    setupSolo() {
      const a = areaByName(SOLO.home);
      const r = this.mkRider(SOLO.id, SOLO.name, a, 0);
      r.bookingType = this.prog.rider.type;
      r.hours = this.prog.slots.map((s) => (s.id !== undefined ? s.id : SL.indexOfStart(s.start)));
      r.evHours = r.hours.slice();
      r.discipline = this.prog.discipline;
      this.riders = [r];
      this.plan(r);
    }

    mkRider(id, name, area, color) {
      const p = M.graph.nodes[area.node].p.slice();
      return {
        id, name, homeName: area.name, homeNode: area.node, homePos: p, pos: p.slice(), route: null, speed: 0,
        activity: 'HOME', vehicle: null, scooter: null, trip: null, trips: [], order: null, online: false,
        hours: [], evHours: [], cancelledHours: new Set(), ledger: [], ordersDone: 0, color,
        discipline: E.createDiscipline(), money: {}, bookingType: '1to2',
      };
    }

    /** Lay out where the rider is at every moment, from the event script. */
    plan(r) {
      const evs = this.scn.events;
      const segs = [];
      const hubP = M.hub.pos;
      let cur = r.homePos.slice(), curV = this.vStart, atHub = false;
      const push = (v0, v1, path, mode, pos) => {
        if (v1 < v0) v1 = v0;
        segs.push({ v0, v1, path, mode, pos: pos ? pos.slice() : cur.slice() });
        if (path) cur = path.pts[path.pts.length - 1].slice();
        curV = Math.max(curV, v1);
      };
      const travel = (toNode, v0, v1, mode, exact) => {
        const rt = M.route(cur, toNode);
        const pts = rt.pts.slice();
        if (exact) pts.push(exact);
        push(v0, v1, mkPath(pts), mode);
      };
      const toHub = (v, mode) => {
        if (atHub) return;
        const dur = Math.min(14, Math.max(3, v - curV));
        travel(M.hub.node, Math.max(curV, v - dur), v, mode || 'auto', hubP);
        atHub = true;
      };
      const leave = (v, mode, dest) => {
        const node = dest === 'hub' ? M.hub.node : r.homeNode;
        travel(node, v + 1, v + 13, mode || 'auto', dest === 'hub' ? hubP : null);
        atHub = dest === 'hub';
      };
      const grace = [].concat(this.scn.grace || [])[0];
      const slotEnds = this.prog.slots.map((s) => s.end);
      const anchorAfter = (i) => {
        for (let j = i + 1; j < evs.length; j++) {
          const e = evs[j];
          if (MARKERS.includes(e.type) || e.type === 'noShow') continue;
          if (HUB_EVENTS.includes(e.type)) return { dest: 'hub' };
          if (e.type === 'wait') {
            const w = this.evV[j];
            return { dest: w && w.v1 - w.v0 >= 45 ? 'home' : 'stop', wait: w };
          }
          return { dest: 'wander' };
        }
        return { dest: 'wander' };
      };

      evs.forEach((ev, i) => {
        const w = this.evV[i];
        if (!w) return;
        switch (ev.type) {
          case 'unlock':
            toHub(w.v0, 'auto');
            push(w.v0, w.v0, null, 'hub');
            break;
          case 'drive': {
            const a = anchorAfter(i);
            const km = Math.max(0.05, T.resolve(ev.km, this.sc));
            let dest = a.dest;
            const toSlotEnd = slotEnds.some((e) => Math.abs(e + w.off - w.v1) < 0.5);
            if (dest === 'stop') dest = toSlotEnd && grace && /restaurant/.test(grace.stage) ? 'restaurant' : 'home';
            const destNode = dest === 'hub' ? M.hub.node : dest === 'home' ? r.homeNode : dest === 'restaurant' ? this.nearRestaurant(cur).node : null;
            const path = this.wander(cur, km, destNode, dest === 'hub' ? hubP : null);
            push(w.v0, w.v1, path, 'ev');
            atHub = dest === 'hub';
            break;
          }
          case 'wait':
            push(w.v0, w.v1, null, atHub ? 'hubpark' : 'evstop');
            break;
          case 'noShow':
            if (ev.atHub) { toHub(w.v0 - 20, 'auto'); push(w.v0 - 20, w.v0, null, 'hubwait'); }
            else push(w.v0, w.v0, null, atHub ? 'hub' : 'home');
            break;
          default:
            if (AWAY_STOPS.includes(ev.type)) {
              const stays = ev.type === 'immobilize' && ev.stationary === false;
              push(w.v0, w.v0 + 1, null, stays ? 'ev' : 'stranded');
              if (!stays && !(ev.type === 'emergency' && ev.canReturn !== false)) {
                const next = evs.slice(i + 1).find((e) => !MARKERS.includes(e.type));
                if (!next) leave(w.v0 + 1, 'auto', ev.type === 'breakdown' && ev.choice !== 'end' ? 'hub' : 'home');
              }
            } else if (['endRide', 'arriveHub', 'staffConfirm', 'autoEnd'].includes(ev.type) || (ev.type === 'faultSwap' && ev.noScooterFree)) {
              const last = ev.staffAt ? T.time(ev.staffAt, this.sc) + w.off : w.v1;
              push(w.v0, last, null, 'hub');
              const nextLoc = evs.slice(i + 1).find((e) => !MARKERS.includes(e.type));
              if (!nextLoc || nextLoc.type === 'unlock' || nextLoc.type === 'dispute') leave(last + 1, ev.type === 'faultSwap' ? 'own' : 'auto', 'home');
            } else push(w.v0, w.v1, null, atHub ? 'hub' : 'home');
        }
      });
      r.segs = segs;
    }

    nearRestaurant(p) {
      let best = M.restaurants[0], bd = Infinity;
      M.restaurants.forEach((x) => { const d = M.dist(x.pos, p); if (d < bd && d > 0.3) { bd = d; best = x; } });
      return best;
    }

    /** A delivery-looking path of about `km`, ending at destNode if given. */
    wander(start, km, destNode, exactEnd) {
      let pts = [start.slice()], len = 0, cur = start.slice(), legs = 0, wantRest = true;
      const remain = () => (destNode !== null ? M.routeKm(cur, destNode) : 0);
      while (len + remain() < km * 0.92 && legs < 40) {
        const pool = wantRest ? M.restaurants.map((x) => ({ node: x.node, pos: x.pos })) : M.areas.map((x) => ({ node: x.node, pos: x.pos }));
        const near = pool.filter((x) => { const d = M.dist(x.pos, cur); return d > 0.35 && d < 2.6; });
        const pick = (near.length ? near : pool)[Math.floor(this.rand() * (near.length || pool.length))];
        const rt = M.route(cur, pick.node);
        if (rt.km < 0.05) { legs++; continue; }
        pts = pts.concat(rt.pts.slice(1));
        len += rt.km;
        cur = rt.pts[rt.pts.length - 1].slice();
        wantRest = !wantRest; legs++;
      }
      let p = mkPath(pts);
      if (destNode !== null) {
        const rt = M.route(cur, destNode);
        const tail = rt.pts.slice(1);
        if (exactEnd) tail.push(exactEnd);
        p = mkPath(pts.concat(tail));
      } else p = cutPath(p, km);
      return p;
    }

    segAt(r, v) {
      const segs = r.segs || [];
      let last = null, hit = null;
      for (const s of segs) {
        if (v >= s.v0 && v <= s.v1 && (s.v1 > s.v0 || !hit)) hit = s;
        if (s.v0 <= v) last = s;
      }
      return hit ? { seg: hit, inside: true } : { seg: last, inside: false };
    }

    // ---------- pool scenarios ----------
    setupPool() {
      const ids = [];
      this.scn.events.forEach((e) => { if (e.rider && !ids.includes(e.rider)) ids.push(e.rider); });
      (this.scn.events.find((e) => e.online) || { online: [] }).online.forEach((x) => { if (!ids.includes(x)) ids.push(x); });
      this.riders = ids.map((id, i) => {
        const r = this.mkRider(id, POOL_NAMES[id] || id, areaByName(POOL_HOMES[id] || M.areas[i].name), i);
        r.target = null;
        return r;
      });
      this.focusHour = (() => {
        const b = this.scn.events.find((e) => e.type === 'assign') || this.scn.events.find((e) => e.slots);
        return b ? SL.index(b.slot || b.slots[0]) : 1;
      })();
    }

    poolTargets() {
      const st = this.prog.st, pool = st.pool;
      const bays = {}; let bay = 0;
      const out = {};
      const online = new Set();
      this.scn.events.slice(0, this.lastEi + 1).forEach((e) => (e.online || []).forEach((x) => online.add(x)));
      this.riders.forEach((r) => {
        const status = st.status[r.id];
        const holds = Object.keys(pool.spots).some((h) => pool.holds(r.id, Number(h)));
        if (holds) { bays[r.id] = bay++; out[r.id] = { pos: lerp(M.bayPos(bays[r.id]), [M.bayPos(bays[r.id])[0], M.bayPos(bays[r.id])[1] - 0.006], 1), mode: 'hub', status: status === 'ASSIGNED' ? 'ASSIGNED' : 'RESERVED' }; return; }
        if (online.has(r.id)) { out[r.id] = { pos: null, mode: 'own', status: 'ONLINE' }; return; }
        if (status === 'QUEUED' || pool.queue.some((q) => q.riderId === r.id)) {
          const hs = pool.queue.filter((q) => q.riderId === r.id).map((q) => q.hour);
          const h = hs.includes(this.focusHour) ? this.focusHour : Math.min(...hs);
          const pos = pool.position(r.id, h) || 1;
          const [hx, hy] = M.hub.pos;
          out[r.id] = { pos: [hx + 0.034 + (pos - 1) * 0.0075, hy - 0.022], mode: 'queue', status: 'QUEUED', qpos: pos };
          return;
        }
        out[r.id] = { pos: null, mode: 'home', status: status || 'NOT_BOOKED' };
      });
      return out;
    }

    updatePool(dt) {
      const tg = this.poolTargets();
      this.riders.forEach((r) => {
        const g = tg[r.id];
        r.poolStatus = g.status; r.qpos = g.qpos || null;
        const want = g.pos || r.homePos;
        const key = want[0].toFixed(4) + ',' + want[1].toFixed(4) + g.mode;
        if (r.tkey !== key) {
          r.tkey = key;
          const rt = M.route(r.pos, g.pos ? M.hub.node : r.homeNode);
          const pts = rt.pts.slice(); if (g.pos) pts.push(g.pos);
          r.travel = { path: mkPath(pts), v0: this.t, v1: this.t + 9, mode: g.mode };
        }
        const tv = r.travel;
        if (tv && this.t < tv.v1) {
          const u = Math.max(0, Math.min(1, (this.t - tv.v0) / (tv.v1 - tv.v0)));
          r.routeD = u * tv.path.km;
          r.pos = M.pointAt(tv.path, r.routeD);
          r.activity = 'COMMUTE_HUB'; r.vehicle = null; r.route = tv.path;
        } else {
          if (tv) r.pos = tv.path.pts[tv.path.pts.length - 1].slice();
          r.route = null;
          r.activity = g.mode === 'home' ? 'HOME' : g.mode === 'own' ? 'WORK' : 'AT_HUB';
          r.vehicle = g.mode === 'own' ? 'own' : null;
          r.online = g.mode === 'own';
        }
      });
    }

    // ---------- clock ----------
    nextStep() { return this.steps[this.idx]; }

    run(minutes) {
      if (this.finished) return;
      const nx = this.nextStep();
      let rate = 1;
      if (nx) {
        const gap = nx.vt - this.t;
        if (nx.idle || gap > 6) rate = gap > 60 ? 14 : 5;
      } else rate = 2;
      let t = this.t + minutes * rate;
      if (rate > 1 && nx) {
        let cap = null;
        for (let i = this.idx; i < this.steps.length; i++) if (!this.steps[i].idle) { cap = this.steps[i].vt; break; }
        if (cap !== null && t > cap && this.t < cap) t = cap;
      }
      this.advanceTo(t);
    }

    advanceTo(t) {
      this.t = t;
      while (this.idx < this.steps.length && this.steps[this.idx].vt <= this.t + 1e-9) this.exec(this.idx++);
      if (this.idx >= this.steps.length && !this.done) this.complete();
      if (this.done && this.t >= this.vEnd) { this.t = this.vEnd; this.finished = true; }
      this.update();
    }

    /**
     * Jump forward: stop when a rule fires (the log grows) or when the next event in
     * the story is finished, whichever comes first. Skips minute-by-minute drive/wait steps.
     */
    stepToNextEvent() {
      if (this.done) { this.advanceTo(this.vEnd); return; }
      const before = this.prog.st.log.length;
      let guard = 0;
      while (this.idx < this.steps.length && guard++ < 5000) {
        const s = this.steps[this.idx];
        this.t = s.vt;
        this.exec(this.idx++);
        if (s.final) continue;
        if (this.prog.st.log.length > before) break;
        const nx = this.steps[this.idx];
        if (!nx || nx.ei !== s.ei) break; // event s.ei is complete
      }
      if (this.idx >= this.steps.length && !this.done) this.complete();
      this.update();
    }

    /** Run every step up to and including the end of event `target` (-1 = the very start). */
    runThroughEvent(target) {
      while (this.idx < this.steps.length && this.steps[this.idx].ei <= target) {
        const s = this.steps[this.idx];
        this.t = s.vt;
        this.exec(this.idx++);
      }
      if (target >= this.scn.events.length && this.idx >= this.steps.length && !this.done) this.complete();
      if (target < 0) this.t = this.vStart;
      this.update();
    }

    exec(i) {
      const s = this.steps[i];
      try { s.run(); } catch (e) { this.error = e.message; this.idx = this.steps.length; }
      this.lastEi = s.ei;
      if (s.jump) this.log.push({ t: s.vt, riderId: null, rider: null, msg: '⏩ Time skip — the story continues later', rule: '', kind: 'good', notify: true });
      this.syncLog(s);
      if (!this.isPool) this.syncScooters(s.vt);
    }

    /** Pool tests name riders A, B, C…; show their names instead. */
    nameMsg(msg) {
      if (!this.isPool) return msg;
      return msg.replace(/\b([A-H])\b(?=[ ,:.)]|$)/g, (m, id) => (this.riders.some((r) => r.id === id) ? POOL_NAMES[id] || id : m));
    }

    syncLog(s) {
      const L = this.prog.st.log;
      const solo = this.isPool ? null : this.riders[0];
      for (; this.logSeen < L.length; this.logSeen++) {
        const l = L[this.logSeen];
        const rid = this.isPool ? (l.riderId || null) : solo.id;
        const r = rid ? this.riders.find((x) => x.id === rid) : null;
        const kind = l.kind || (l.warn ? 'warn' : 'info');
        this.log.push({ t: (l.tMin !== undefined ? l.tMin : s.t) + s.off, riderId: rid, rider: r ? r.name : null, msg: this.nameMsg(l.msg), rule: l.rule, kind, assumption: l.assumption, ei: l.ei, notify: kind === 'warn' || kind === 'alert' });
        if (kind === 'warn') this.counters.warnings++;
      }
    }

    posAt(r, v) {
      const { seg, inside } = this.segAt(r, v);
      if (!seg) return r.homePos.slice();
      if (inside && seg.path) return M.pointAt(seg.path, Math.max(0, Math.min(1, seg.v1 > seg.v0 ? (v - seg.v0) / (seg.v1 - seg.v0) : 1)) * seg.path.km);
      return seg.path ? seg.path.pts[seg.path.pts.length - 1].slice() : seg.pos.slice();
    }

    syncScooters(v) {
      const st = this.prog.st, r = this.riders[0];
      while (this.tripsSeen < st.trips.length) {
        const tr = st.trips[this.tripsSeen++];
        const sc = this.scooters.find((x) => x.status === 'AVAILABLE');
        if (sc) { sc.status = 'IN_USE'; sc.riderId = r.id; this.tripScooter.set(tr, sc); tr.scooterId = sc.id; }
        this.counters.trips++;
      }
      st.trips.forEach((tr) => {
        const sc = this.tripScooter.get(tr);
        if (!sc || tr._vDone) return;
        if (tr.closed) {
          tr._vDone = true;
          sc.riderId = null;
          const p = this.posAt(r, v);
          const atHub = M.dist(p, M.hub.pos) < 0.06;
          if (tr.stopReason === 'FAULT_SWAP') { sc.status = 'MAINTENANCE'; sc.pos = M.bayPos(this.scooters.indexOf(sc)); }
          else if (atHub && !['BREAKDOWN', 'ACCIDENT', 'THEFT'].includes(tr.stopReason)) { sc.status = 'AVAILABLE'; sc.pos = M.bayPos(this.scooters.indexOf(sc)); }
          else { sc.status = 'MAINTENANCE_RESCUE'; sc.pos = p; }
        }
      });
      this.counters.revenuePaise = st.ledger.reduce((a, l) => a + l.paise, 0);
    }

    complete() {
      this.done = true;
      try {
        const actual = this.prog.finish();
        const checks = T.check(this.scn, actual, this.sc);
        this.result = { pass: !this.error && checks.every((c) => c.pass), checks, actual, error: this.error };
      } catch (e) { this.result = { pass: false, checks: [], error: e.message }; }
      this.syncLog(this.steps[this.steps.length - 1] || { t: this.t, off: 0 });
      this.log.push({ t: this.t, riderId: null, rider: null, msg: this.result.pass ? `Scenario complete — all ${this.result.checks.length} checks pass` : 'Scenario complete — some checks fail', rule: '', kind: this.result.pass ? 'good' : 'warn', notify: true });
    }

    // ---------- visual state ----------
    update() {
      if (this.isPool) { this.updatePool(); return; }
      const r = this.riders[0], st = this.prog.st;
      const { seg, inside } = this.segAt(r, this.t);
      let mode = 'home';
      if (seg) {
        mode = seg.mode;
        if (inside && seg.path) {
          const u = seg.v1 > seg.v0 ? (this.t - seg.v0) / (seg.v1 - seg.v0) : 1;
          r.routeD = Math.max(0, Math.min(1, u)) * seg.path.km;
          r.pos = M.pointAt(seg.path, r.routeD);
          r.route = seg.path;
        } else {
          r.pos = seg.path ? seg.path.pts[seg.path.pts.length - 1].slice() : seg.pos.slice();
          r.route = null;
          if (!inside && (mode === 'auto' || mode === 'own')) mode = 'home';
          if (!inside && mode === 'ev') mode = 'evstop';
        }
      }
      const tr = st.trip;
      const tripLive = tr && (tr.billing || tr.phase === 'RETURNING_UNBILLED' || tr.phase === 'END_PENDING_STAFF');
      r.trip = tr || null;
      r.trips = st.trips;
      r.discipline = st.discipline;
      r.ledger = st.ledger;
      const sc = tr ? this.tripScooter.get(tr) : null;
      r.scooter = tripLive ? sc : null;
      if (tripLive && sc) sc.pos = r.pos.slice();
      r.vehicle = tripLive ? 'ev' : mode === 'own' ? 'own' : null;
      r.online = tripLive && tr.billing;
      const ACT = { auto: 'COMMUTE_HUB', hub: 'AT_HUB', hubwait: 'AT_HUB', hubpark: tripLive ? 'WORK' : 'AT_HUB', ev: 'WORK', evstop: tripLive ? (M.dist(r.pos, r.homePos) < 0.05 ? 'BREAK' : 'WORK') : 'HOME', stranded: 'STRANDED', home: 'HOME', own: 'WORK' };
      r.activity = ACT[mode] || 'HOME';
      if ((mode === 'ev' || mode === 'own') && !tripLive && r.vehicle !== 'own') r.activity = M.dist(r.pos, M.hub.pos) < 0.06 ? 'AT_HUB' : 'STRANDED';
      if (r.activity === 'AT_HUB' && tr && tr.phase === 'END_PENDING_STAFF') r.activity = 'END_PENDING';
      if (r.activity === 'HOME' && M.dist(r.pos, r.homePos) > 0.05) r.activity = tripLive ? 'WORK' : 'STRANDED';
      r.speed = inside && seg && seg.path ? 22 : 0;
    }

    statusOf(r) {
      if (this.isPool) {
        const m = { RESERVED: ['IN_SLOT', 'Direct reservation'], ASSIGNED: ['IN_SLOT', 'Assigned from queue'], QUEUED: ['GRACE', r.qpos ? `Queued #${r.qpos}` : 'Queued'], REJECTED: ['OVERTIME_KM', 'Booking rejected'], RELEASED: ['OFF', 'Gave up the spot'], ONLINE: ['OWN', 'Online · own vehicle'], NOT_BOOKED: ['OFF', 'Not booked yet'] };
        const [seg, label] = m[r.poolStatus] || ['OFF', r.poolStatus || ''];
        return { seg, label };
      }
      const tr = r.trip;
      if (tr && r.vehicle === 'ev') {
        const seg = tr.phase === 'END_PENDING_STAFF' ? 'HUB' : tr.currentSegment();
        return { seg, label: tr.phase === 'END_PENDING_STAFF' ? 'Waiting for staff' : (S.SEG_LABEL[seg] || seg) };
      }
      if (r.activity === 'AT_HUB' || r.activity === 'END_PENDING') return { seg: 'HUB', label: 'At the hub' };
      if (r.activity === 'COMMUTE_HUB') return { seg: 'COMMUTE', label: 'Travelling' };
      if (r.vehicle === 'own') return { seg: 'OWN', label: 'Own vehicle' };
      if (r.activity === 'STRANDED') return { seg: 'STRANDED', label: 'Scooter stopped' };
      return { seg: 'OFF', label: 'At home' };
    }

    /** Index of the scenario event being played (for the step list). */
    currentEvent() {
      const s = this.steps[Math.min(this.idx, this.steps.length - 1)];
      if (!s) return -1;
      if (this.idx >= this.steps.length) return this.done ? this.scn.events.length : this.steps[this.steps.length - 1].ei;
      const prev = this.steps[this.idx - 1];
      if (s.motion && prev && prev.ei === s.ei) return s.ei;
      return prev ? prev.ei : -1;
    }

    progress() { return Math.max(0, Math.min(1, (this.t - this.vStart) / Math.max(1, this.vEnd - this.vStart))); }
  }

  root.WReplay = { ScenarioWorld, describe, POOL_NAMES };
  if (typeof module !== 'undefined') module.exports = root.WReplay;
})(typeof window !== 'undefined' ? window : globalThis);
