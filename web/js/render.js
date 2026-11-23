/*
 * render.js — draws the Namakkal game map on a canvas (pan, pinch/wheel zoom, tap to select).
 */
(function (root) {
  'use strict';
  const M = root.WMap;

  const SEG_COLOR = {
    IN_SLOT: '#0f9d8a', BREAK: '#3b7dd8', GRACE: '#e8a317', CANCEL_GRACE: '#e07b24', OVERTIME_KM: '#d64545',
    OVERTIME_TIME: '#9b1c5a', UNBILLED_RETURN: '#7b5cc4', STOPPED: '#475569', OWN: '#7c8594', OWN_OFF: '#a9b0bb',
    HUB: '#475569', COMMUTE: '#64748b', STRANDED: '#1f2937', OFF: '#c3c8cf',
  };
  const SCOOTER_COLOR = {
    AVAILABLE: '#1aa179', IN_USE: '#0f9d8a', RESERVED_AT_COUNTER: '#3b7dd8', MAINTENANCE: '#c98b2b',
    MAINTENANCE_RESCUE: '#d64545', CHARGING_REQUIRED: '#e8a317', IMMOBILIZED_FAULT: '#d64545', OFFLINE: '#6b7280',
  };

  function rng(seed) { let s = seed; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; }; }

  class Renderer {
    constructor(canvas) {
      this.cv = canvas;
      this.ctx = canvas.getContext('2d');
      this.sim = null;
      this.scale = 110;
      this.cx = 0.1; this.cy = 0.3;
      this.selectedId = null;
      this.onSelect = null;
      this.pointers = new Map();
      this.patches = this.makePatches();
      this.resize();
      this.fit();
      this.bind();
    }

    setSim(sim) { this.sim = sim; }

    makePatches() {
      const r = rng(7), out = [];
      const pal = ['#e7cfae', '#dcb895', '#d4dcb4', '#c9d6a6', '#e9d7bb', '#d8ae8c', '#cfdcae', '#e2c39f'];
      for (let i = 0; i < 260; i++) {
        const x = -4 + r() * 8, y = -3.6 + r() * 7.5;
        const w = 0.12 + r() * 0.35, h = 0.1 + r() * 0.3, a = r() * Math.PI;
        const pts = [[-w, -h], [w, -h * (0.7 + r() * 0.5)], [w * (0.8 + r() * 0.3), h], [-w * (0.7 + r() * 0.4), h * (0.8 + r() * 0.3)]]
          .map(([px, py]) => [x + px * Math.cos(a) - py * Math.sin(a), y + px * Math.sin(a) + py * Math.cos(a)]);
        out.push({ pts, c: pal[Math.floor(r() * pal.length)] });
      }
      return out;
    }

    resize() {
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const w = this.cv.clientWidth || 600, h = this.cv.clientHeight || 400;
      this.w = w; this.h = h; this.dpr = dpr;
      this.cv.width = Math.round(w * dpr);
      this.cv.height = Math.round(h * dpr);
    }

    fit() {
      this.scale = Math.max(40, Math.min(this.w / 6.2, this.h / 6.0));
      this.cx = 0.1; this.cy = 0.35;
    }

    focus(pos, scale) {
      this.cx = pos[0]; this.cy = pos[1];
      if (scale) this.scale = scale;
    }

    S(p) { return [this.w / 2 + (p[0] - this.cx) * this.scale, this.h / 2 - (p[1] - this.cy) * this.scale]; }
    W(x, y) { return [this.cx + (x - this.w / 2) / this.scale, this.cy - (y - this.h / 2) / this.scale]; }

    bind() {
      const cv = this.cv;
      cv.addEventListener('wheel', (e) => {
        e.preventDefault();
        const rect = cv.getBoundingClientRect();
        this.zoomAt(e.clientX - rect.left, e.clientY - rect.top, Math.exp(-e.deltaY * 0.0015));
      }, { passive: false });
      cv.addEventListener('pointerdown', (e) => {
        cv.setPointerCapture(e.pointerId);
        this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY, sx: e.clientX, sy: e.clientY });
        this.moved = false;
        if (this.pointers.size === 2) this.pinch = this.pinchState();
      });
      cv.addEventListener('pointermove', (e) => {
        const p = this.pointers.get(e.pointerId);
        if (!p) return;
        const dx = e.clientX - p.x, dy = e.clientY - p.y;
        p.x = e.clientX; p.y = e.clientY;
        if (Math.hypot(p.x - p.sx, p.y - p.sy) > 6) this.moved = true;
        if (this.pointers.size === 1) {
          this.cx -= dx / this.scale; this.cy += dy / this.scale;
        } else if (this.pointers.size === 2 && this.pinch) {
          const now = this.pinchState();
          const rect = cv.getBoundingClientRect();
          this.zoomAt(now.mx - rect.left, now.my - rect.top, now.d / this.pinch.d);
          this.cx -= (now.mx - this.pinch.mx) / this.scale; this.cy += (now.my - this.pinch.my) / this.scale;
          this.pinch = now;
        }
      });
      const up = (e) => {
        const p = this.pointers.get(e.pointerId);
        this.pointers.delete(e.pointerId);
        if (this.pointers.size < 2) this.pinch = null;
        if (p && !this.moved && this.pointers.size === 0) {
          const rect = cv.getBoundingClientRect();
          this.tap(e.clientX - rect.left, e.clientY - rect.top);
        }
      };
      cv.addEventListener('pointerup', up);
      cv.addEventListener('pointercancel', (e) => { this.pointers.delete(e.pointerId); this.pinch = null; });
      window.addEventListener('resize', () => this.resize());
    }

    pinchState() {
      const [a, b] = Array.from(this.pointers.values());
      return { d: Math.hypot(a.x - b.x, a.y - b.y) || 1, mx: (a.x + b.x) / 2, my: (a.y + b.y) / 2 };
    }

    zoomAt(sx, sy, f) {
      const before = this.W(sx, sy);
      this.scale = Math.max(35, Math.min(2500, this.scale * f));
      const after = this.W(sx, sy);
      this.cx += before[0] - after[0];
      this.cy += before[1] - after[1];
    }

    tap(sx, sy) {
      if (!this.sim) return;
      let best = null, bd = 18;
      for (const r of this.sim.riders) {
        const [x, y] = this.S(r.pos);
        const d = Math.hypot(x - sx, y - sy);
        if (d < bd) { bd = d; best = r; }
      }
      const [hx, hy] = this.S(M.hub.pos);
      if (!best && Math.hypot(hx - sx, hy - sy) < 22) { if (this.onSelect) this.onSelect('HUB'); return; }
      if (this.onSelect) this.onSelect(best ? best.id : null);
    }

    // ---------------- drawing ----------------
    draw() {
      const c = this.ctx;
      c.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
      c.fillStyle = '#efe6d2';
      c.fillRect(0, 0, this.w, this.h);
      const sc = this.scale;

      // fields
      c.globalAlpha = 0.75;
      for (const p of this.patches) { c.fillStyle = p.c; this.poly(p.pts, true); }
      c.globalAlpha = 1;
      // town
      c.fillStyle = 'rgba(222,218,208,0.9)';
      this.poly(M.townArea, true, true);
      // greens
      c.fillStyle = '#9fbf86';
      M.greens.forEach((g) => this.poly(g.pts, true, true));
      // water
      c.fillStyle = '#7fb6d9';
      M.water.forEach((w) => {
        const [x, y] = this.S(w.center);
        c.beginPath(); c.ellipse(x, y, w.rx * sc, w.ry * sc, 0, 0, Math.PI * 2); c.fill();
      });
      // railway
      c.strokeStyle = '#6b6257'; c.lineWidth = 2; c.setLineDash([6, 4]);
      this.line(M.railway); c.setLineDash([]);

      // 3 km hub radius (§1.3)
      const [hx, hy] = this.S(M.hub.pos);
      c.strokeStyle = 'rgba(15,157,138,0.35)'; c.lineWidth = 1.5; c.setLineDash([5, 6]);
      c.beginPath(); c.arc(hx, hy, 3 * sc, 0, Math.PI * 2); c.stroke(); c.setLineDash([]);
      if (sc > 60) { c.fillStyle = 'rgba(15,157,138,0.8)'; c.font = '600 11px system-ui, sans-serif'; c.fillText('3 km from hub', hx + 3 * sc * 0.72, hy - 3 * sc * 0.72); }

      // roads
      const order = ['minor', 'secondary', 'main'];
      const style = {
        minor: { w: Math.max(1.5, sc * 0.018), c: '#ffffff', b: '#cdbfa2' },
        secondary: { w: Math.max(2.5, sc * 0.03), c: '#fff4c9', b: '#d6b867' },
        main: { w: Math.max(4, sc * 0.045), c: '#f6c744', b: '#b98a1d' },
      };
      for (const k of order) {
        const st = style[k];
        c.lineCap = 'round'; c.lineJoin = 'round';
        c.strokeStyle = st.b; c.lineWidth = st.w + 2;
        M.roads.filter((r) => r.kind === k).forEach((r) => this.line(r.pts));
        c.strokeStyle = st.c; c.lineWidth = st.w;
        M.roads.filter((r) => r.kind === k).forEach((r) => this.line(r.pts));
      }
      // road names
      if (sc > 70) {
        M.roads.filter((r) => r.kind !== 'minor' || sc > 260).forEach((r) => this.roadLabel(r, r.kind === 'main' ? 12 : 10.5, r.kind === 'main' ? '#5b4207' : '#6b5b3a'));
      }

      // landmarks
      M.landmarks.forEach((l) => {
        const [x, y] = this.S(l.pos);
        if (l.kind === 'fort') {
          c.fillStyle = '#a8876a';
          c.beginPath(); c.ellipse(x, y, Math.max(5, 0.06 * sc), Math.max(4, 0.05 * sc), 0.3, 0, Math.PI * 2); c.fill();
          c.fillStyle = '#7d6149';
          c.fillRect(x - 3, y - 6, 6, 5);
        } else if (l.kind === 'rail') {
          c.fillStyle = '#4b5563'; c.fillRect(x - 5, y - 4, 10, 8);
        } else {
          c.fillStyle = '#8b5cf6'; c.beginPath(); c.arc(x, y, 3.5, 0, Math.PI * 2); c.fill();
        }
        if (sc > 120) {
          const left = l.kind === 'temple' || l.kind === 'bus';
          this.ctx.font = '600 10.5px system-ui, sans-serif';
          this.label(l.name, left ? x - this.ctx.measureText(l.name).width - 7 : x + 8, y + (l.kind === 'bus' ? 12 : 4), '#4b5563', '600 10.5px system-ui, sans-serif');
        }
      });

      // areas
      if (sc > 95) {
        M.areas.forEach((a) => {
          const [x, y] = this.S(a.pos);
          c.fillStyle = 'rgba(80,72,60,0.35)'; c.beginPath(); c.arc(x, y, 2.2, 0, Math.PI * 2); c.fill();
          this.label(a.name, x + 5, y - 4, 'rgba(70,64,54,0.75)', '500 10px system-ui, sans-serif');
        });
      }

      // restaurants
      M.restaurants.forEach((rs) => {
        const [x, y] = this.S(rs.pos);
        c.fillStyle = '#ef7d22'; c.beginPath(); c.arc(x, y, sc > 120 ? 6 : 4.5, 0, Math.PI * 2); c.fill();
        c.strokeStyle = '#fff'; c.lineWidth = 1.5; c.stroke();
        if (sc > 120) {
          c.strokeStyle = '#fff'; c.lineWidth = 1.2;
          c.beginPath(); c.moveTo(x - 2, y - 3); c.lineTo(x - 2, y + 3); c.moveTo(x + 2, y - 3); c.lineTo(x + 2, y + 3); c.stroke();
        }
        if (sc > 170) this.label(rs.name, x + 8, y + 3, '#9a4a0b', '600 10.5px system-ui, sans-serif');
      });

      if (!this.sim) return;
      const sim = this.sim;

      // active orders
      sim.riders.forEach((r) => {
        if (!r.order) return;
        const sel = r.id === this.selectedId;
        const tgt = r.order.stage === 'to_customer' ? r.order.customer.pos : r.order.restaurant.pos;
        const [cx2, cy2] = this.S(r.order.customer.pos);
        this.house(cx2, cy2, sel ? '#1d4ed8' : 'rgba(29,78,216,0.55)', sel ? 6 : 4);
        if (sel || sc > 160) {
          c.strokeStyle = sel ? 'rgba(29,78,216,0.9)' : 'rgba(29,78,216,0.35)'; c.lineWidth = sel ? 2 : 1; c.setLineDash([4, 4]);
          this.line([r.pos, tgt]); c.setLineDash([]);
        }
      });

      // hub
      const lotW = Math.max(30, 0.075 * sc), lotH = Math.max(20, 0.05 * sc);
      c.fillStyle = '#ffffff'; c.strokeStyle = '#0f9d8a'; c.lineWidth = 2.5;
      this.rrect(hx - lotW / 2, hy - lotH / 2, lotW, lotH, 5); c.fill(); c.stroke();
      c.fillStyle = '#0f9d8a'; c.font = '800 11px system-ui, sans-serif';
      c.textAlign = 'center';
      c.fillText('EV HUB', hx, hy - lotH / 2 - 6);
      c.textAlign = 'left';
      // scooters at hub (bays) or summary
      const atHub = sim.scooters.filter((s) => s.status !== 'IN_USE' && s.status !== 'MAINTENANCE_RESCUE');
      if (sc > 300) {
        atHub.forEach((s) => { const [x, y] = this.S(s.pos); this.scooter(x, y, SCOOTER_COLOR[s.status] || '#999', 1.4); });
      } else {
        const n = sim.scooters.length;
        const bw = Math.min(7, (lotW - 6) / n - 1.5);
        sim.scooters.forEach((s, i) => {
          const here = s.status !== 'IN_USE' && s.status !== 'MAINTENANCE_RESCUE';
          c.fillStyle = here ? (SCOOTER_COLOR[s.status] || '#999') : 'rgba(0,0,0,0.08)';
          this.rrect(hx - lotW / 2 + 3 + i * (bw + 1.5), hy - 5, bw, 10, 2); c.fill();
        });
      }
      // scooters waiting for rescue
      sim.scooters.filter((s) => s.status === 'MAINTENANCE_RESCUE').forEach((s) => {
        const [x, y] = this.S(s.pos);
        c.fillStyle = '#d64545';
        c.beginPath(); c.moveTo(x, y - 9); c.lineTo(x + 8, y + 5); c.lineTo(x - 8, y + 5); c.closePath(); c.fill();
        c.fillStyle = '#fff'; c.font = '800 10px system-ui'; c.textAlign = 'center'; c.fillText('!', x, y + 3.5); c.textAlign = 'left';
        if (sc > 90) this.label(s.id + ' rescue', x + 9, y + 4, '#b91c1c', '700 10px system-ui, sans-serif');
      });

      // selected route
      const selR = sim.riders.find((r) => r.id === this.selectedId);
      if (selR && selR.route) {
        c.strokeStyle = 'rgba(17,24,39,0.55)'; c.lineWidth = 3; c.setLineDash([2, 5]);
        this.line(selR.route.pts.slice()); c.setLineDash([]);
      }

      // riders
      const drawn = sim.riders.slice().sort((a, b) => (a.id === this.selectedId) - (b.id === this.selectedId));
      for (const r of drawn) {
        const st = sim.statusOf(r);
        const atHome = (r.activity === 'HOME' || r.activity === 'DONE' || r.activity === 'BREAK') && M.dist(r.pos, r.homePos) < 0.02;
        const [x, y] = this.S(r.pos);
        const sel = r.id === this.selectedId;
        const rad = sel ? 12 : atHome ? 7 : 10;
        c.globalAlpha = atHome && !sel ? 0.7 : 1;
        if (sel) { c.fillStyle = 'rgba(17,24,39,0.15)'; c.beginPath(); c.arc(x, y, rad + 7, 0, Math.PI * 2); c.fill(); }
        c.fillStyle = SEG_COLOR[st.seg] || '#888';
        c.beginPath(); c.arc(x, y, rad, 0, Math.PI * 2); c.fill();
        c.strokeStyle = '#fff'; c.lineWidth = 2; c.stroke();
        c.fillStyle = '#fff'; c.font = `800 ${sel ? 11 : atHome ? 8 : 10}px system-ui, sans-serif`; c.textAlign = 'center';
        c.fillText(r.name.slice(0, 2), x, y + (sel ? 4 : 3.5));
        c.textAlign = 'left';
        if (r.vehicle === 'ev' || (r.trip && r.trip.billing)) this.bolt(x + rad * 0.75, y - rad * 0.75);
        if (atHome && r.activity === 'BREAK') this.scooter(x + 10, y + 6, '#3b7dd8', 0.9);
        c.globalAlpha = 1;
        if (sel || sc > 220) this.label(r.name, x + rad + 4, y + 4, '#111827', '700 11px system-ui, sans-serif', true);
      }
    }

    poly(pts, fill, smooth) {
      const c = this.ctx;
      c.beginPath();
      pts.forEach((p, i) => { const [x, y] = this.S(p); if (i) c.lineTo(x, y); else c.moveTo(x, y); });
      c.closePath();
      if (fill) c.fill(); else c.stroke();
    }

    line(pts) {
      const c = this.ctx;
      c.beginPath();
      pts.forEach((p, i) => { const [x, y] = this.S(p); if (i) c.lineTo(x, y); else c.moveTo(x, y); });
      c.stroke();
    }

    rrect(x, y, w, h, r) {
      const c = this.ctx;
      c.beginPath();
      c.moveTo(x + r, y); c.arcTo(x + w, y, x + w, y + h, r); c.arcTo(x + w, y + h, x, y + h, r);
      c.arcTo(x, y + h, x, y, r); c.arcTo(x, y, x + w, y, r); c.closePath();
    }

    label(text, x, y, color, font, halo) {
      const c = this.ctx;
      c.font = font || '500 10px system-ui, sans-serif';
      if (halo !== false) { c.strokeStyle = 'rgba(255,255,255,0.85)'; c.lineWidth = 3; c.strokeText(text, x, y); }
      c.fillStyle = color; c.fillText(text, x, y);
    }

    roadLabel(r, size, color) {
      // longest segment in the outer half of the road
      let best = null;
      for (let i = 1; i < r.pts.length; i++) {
        const a = r.pts[i - 1], b = r.pts[i];
        const L = M.dist(a, b);
        if (!best || L > best.L) best = { a, b, L };
      }
      if (!best || best.L * this.scale < r.name.length * size * 0.55) return;
      const [x1, y1] = this.S(best.a), [x2, y2] = this.S(best.b);
      let ang = Math.atan2(y2 - y1, x2 - x1);
      if (ang > Math.PI / 2 || ang < -Math.PI / 2) ang += Math.PI;
      const c = this.ctx;
      c.save();
      c.translate((x1 + x2) / 2, (y1 + y2) / 2);
      c.rotate(ang);
      c.font = `700 ${size}px system-ui, sans-serif`;
      c.textAlign = 'center';
      c.strokeStyle = 'rgba(255,255,255,0.9)'; c.lineWidth = 3; c.strokeText(r.name, 0, -7);
      c.fillStyle = color; c.fillText(r.name, 0, -7);
      c.restore();
    }

    house(x, y, color, s) {
      const c = this.ctx;
      c.fillStyle = color;
      c.beginPath(); c.moveTo(x - s, y); c.lineTo(x, y - s); c.lineTo(x + s, y); c.lineTo(x + s, y + s); c.lineTo(x - s, y + s); c.closePath(); c.fill();
    }

    scooter(x, y, color, k) {
      const c = this.ctx;
      k = k || 1;
      c.fillStyle = color;
      this.rrect(x - 4 * k, y - 6 * k, 8 * k, 12 * k, 2 * k); c.fill();
      c.strokeStyle = '#fff'; c.lineWidth = 1; c.stroke();
    }

    bolt(x, y) {
      const c = this.ctx;
      c.fillStyle = '#fde047'; c.strokeStyle = '#1f2937'; c.lineWidth = 0.8;
      c.beginPath();
      c.moveTo(x + 1, y - 5); c.lineTo(x - 3, y + 1); c.lineTo(x, y + 1); c.lineTo(x - 1, y + 5); c.lineTo(x + 3, y - 1); c.lineTo(x, y - 1); c.closePath();
      c.fill(); c.stroke();
    }
  }

  root.WRender = { Renderer, SEG_COLOR, SCOOTER_COLOR };
})(typeof window !== 'undefined' ? window : globalThis);
