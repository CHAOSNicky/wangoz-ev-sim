/*
 * map.js — stylised Namakkal (km grid, x = east, y = north, origin near the fort).
 * Traced by eye from Google Maps screenshots of Namakkal town. Five main roads:
 * Salem, Tiruchengode, Paramathi, Mohanur and Trichy. Thuraiyur Rd, the SH95
 * (Vettambadi side) and NH44 bypass are secondary; the rest are connectors.
 * Positions are approximate — good enough for distances and a game feel.
 */
(function (root) {
  'use strict';

  const C = [0.25, -0.02]; // town centre junction (bus stand / clock tower area)
  const J94 = [-0.10, 0.68]; // Salem Rd × Tiruchengode Rd
  const JW = [-0.21, -0.10]; // Salem Main Rd (west of fort) × Paramathi Rd
  const JN = [0.68, 0.48]; // SH95 junction north-east of the fort

  const roads = [
    // ---- main roads ----
    { name: 'Salem Road', kind: 'main', pts: [C, [0.17, 0.37], [0.08, 0.52], J94, [-0.08, 0.91], [-0.06, 1.22], [-0.04, 1.6], [-0.02, 2.2], [0.03, 3.0], [0.06, 3.75]] },
    { name: 'Tiruchengode Road', kind: 'main', pts: [J94, [-0.48, 1.02], [-0.87, 1.37], [-1.07, 1.58], [-1.6, 1.98], [-2.4, 2.37], [-3.39, 2.72], [-3.9, 2.9]] },
    { name: 'Paramathi Road', kind: 'main', pts: [C, [-0.02, -0.10], JW, [-0.52, -0.04], [-1.02, -0.17], [-1.64, -0.33], [-2.22, -0.64], [-2.8, -0.97], [-3.6, -1.22]] },
    { name: 'Mohanur Road', kind: 'main', pts: [C, [0.27, -0.52], [0.29, -1.10], [0.29, -1.66], [0.27, -1.9], [0.26, -2.1], [0.28, -2.92], [0.3, -3.5]] },
    { name: 'Trichy Road', kind: 'main', pts: [C, [0.68, -0.33], [1.06, -0.64], [1.45, -0.95], [1.83, -1.37], [1.95, -1.66], [2.25, -2.0], [2.57, -2.92], [2.72, -3.5]] },
    // ---- secondary ----
    { name: 'Thuraiyur Road', kind: 'secondary', pts: [C, [0.41, -0.10], [1.06, -0.10], [1.83, -0.12], [2.8, -0.21], [3.38, -0.33], [3.95, -0.45]] },
    { name: 'SH95 (Vettambadi side)', kind: 'secondary', pts: [JN, [0.91, 0.68], [1.45, 1.02], [1.85, 1.14], [2.22, 1.25], [3.38, 1.49], [3.95, 1.6]] },
    { name: 'NH44 Bypass', kind: 'secondary', pts: [[-0.99, 3.75], [-1.6, 2.9], [-2.4, 2.37], [-3.0, 1.35], [-3.39, 0.76], [-3.7, 0.25]] },
    // ---- connectors ----
    { name: 'Salem Main Rd (west of fort)', kind: 'minor', pts: [J94, [-0.17, 0.33], JW] },
    { name: 'Fort North Rd', kind: 'minor', pts: [[0.08, 0.52], [0.37, 0.58], JN] },
    { name: 'East Inner Rd', kind: 'minor', pts: [JN, [0.56, 0.25], [0.44, -0.02], [0.41, -0.10]] },
    { name: 'Bodhupatty Road', kind: 'minor', pts: [[-0.17, 0.33], [-0.6, 0.45], [-1.2, 0.6], [-1.9, 0.7], [-2.5, 0.82], [-3.39, 0.76]] },
    { name: 'Nallipalayam Road', kind: 'minor', pts: [[-1.2, 0.6], [-1.4, 1.2], [-1.6, 1.98]] },
    { name: 'C E B Colony link', kind: 'minor', pts: [[-1.02, -0.17], [-1.1, 0.2], [-1.2, 0.6]] },
    { name: 'Periyapatti Road', kind: 'minor', pts: [[-0.52, -0.04], [-0.6, -0.5], [-0.85, -1.0], [-1.1, -1.6], [-1.2, -2.25]] },
    { name: 'PVR Road', kind: 'minor', pts: [[-0.6, -0.5], [-0.15, -0.62], [0.27, -0.52]] },
    { name: 'Kondichettipatti Rd', kind: 'minor', pts: [[-1.1, -1.6], [-0.5, -1.75], [0.27, -1.9]] },
    { name: 'Co-operative Colony Rd', kind: 'minor', pts: [[0.29, -1.10], [0.8, -1.15], [1.45, -0.95]] },
    { name: 'Ganapathi Nagar Rd', kind: 'minor', pts: [[0.29, -1.66], [0.9, -1.75], [1.95, -1.66]] },
    { name: 'Andavar Nagar Rd', kind: 'minor', pts: [[1.45, -0.95], [2.0, -0.9], [2.6, -0.85], [2.8, -0.21]] },
    { name: 'Sathya Nagar Rd', kind: 'minor', pts: [[1.83, -0.12], [2.0, -0.9]] },
    { name: 'Bharathiar Nagar Rd', kind: 'minor', pts: [[1.83, -0.12], [1.8, 0.5], [1.85, 1.14]] },
    { name: 'R.P. Pudur Main Rd', kind: 'minor', pts: [[-0.06, 1.22], [0.35, 1.5], [0.75, 1.95], [1.1, 2.5]] },
    { name: 'Chinnamuthalaipatti Rd', kind: 'minor', pts: [[-0.02, 2.2], [0.6, 2.3], [1.1, 2.5], [1.5, 2.9]] },
    { name: 'Swamy Nagar Rd', kind: 'minor', pts: [[0.03, 3.0], [0.65, 3.1]] },
    { name: 'Nagarajapuram Rd', kind: 'minor', pts: [[1.95, -1.66], [2.4, -1.9], [2.9, -2.55]] },
  ];

  const hub = { id: 'NMK-1', name: 'Wangoz.EV Hub', pos: [-0.42, -0.28], radiusKm: 0.04 };

  const restaurants = [
    { name: 'Barbequeen Restaurant', pos: [0.02, 1.62] },
    { name: 'Aasife Biriyani', pos: [-0.04, 1.9] },
    { name: 'Adyar Ananda Bhavan (A2B)', pos: [-0.10, 0.87] },
    { name: 'Buhari Briyani', pos: [0.37, 0.58] },
    { name: 'Pasumai Family Restaurant', pos: [-1.28, 1.42] },
    { name: 'Table Tree Family Restaurant', pos: [-1.24, 0.56] },
    { name: 'One Dine Namakkal', pos: [-0.52, 0.0] },
    { name: 'Sellappa Hotel', pos: [-1.64, -0.31] },
    { name: 'Tempt Multicuisine', pos: [0.31, -1.27] },
    { name: 'BOLO Cakes', pos: [0.63, -2.39] },
    { name: 'Santhu Kadai Kida Virunthu', pos: [-1.9, 3.0] },
    { name: 'Namakkal Vathu Kadai', pos: [-1.3, 3.33] },
  ];

  // Residential areas where orders are delivered; weight ≈ how busy.
  const areas = [
    { name: 'Swamy Nagar', pos: [0.15, 3.3], w: 2 },
    { name: 'Chinnamuthalaipatti', pos: [1.2, 2.6], w: 2 },
    { name: 'Anbu Nagar', pos: [0.85, 2.05], w: 2 },
    { name: 'R.P. Pudur', pos: [0.35, 1.3], w: 4 },
    { name: 'Thiruvalluvar Colony', pos: [-0.5, 0.68], w: 4 },
    { name: 'Nallipalayam', pos: [-1.5, 1.75], w: 2 },
    { name: 'Thummankurichi', pos: [-2.4, 2.05], w: 1 },
    { name: 'Poonga Nagar', pos: [-1.0, 1.0], w: 3 },
    { name: 'KG Postal Nagar', pos: [-1.9, 0.5], w: 2 },
    { name: 'Bodhupatty', pos: [-2.25, 0.3], w: 1 },
    { name: 'C E B Colony', pos: [-0.95, 0.2], w: 3 },
    { name: 'S P Pudur', pos: [-0.65, -0.22], w: 4 },
    { name: 'Kavettipatti', pos: [-2.9, -1.15], w: 1 },
    { name: 'Kondichettipatti', pos: [-1.0, -1.5], w: 2 },
    { name: 'Periyapatti', pos: [-1.25, -2.2], w: 1 },
    { name: 'Singilipatti', pos: [-0.3, -2.05], w: 2 },
    { name: 'K K Nagar', pos: [0.5, -1.0], w: 4 },
    { name: 'Nethaji Nagar', pos: [0.82, -0.75], w: 4 },
    { name: 'Mullai Nagar', pos: [0.6, -1.35], w: 3 },
    { name: 'Ganapathi Nagar', pos: [0.75, -2.0], w: 2 },
    { name: 'Ganesapuram', pos: [0.88, -0.35], w: 3 },
    { name: 'Natarajapuram', pos: [0.7, 0.08], w: 4 },
    { name: 'Sathya Nagar', pos: [1.9, -0.4], w: 3 },
    { name: 'Ponvizha Nagar', pos: [1.5, -0.6], w: 2 },
    { name: 'Maruthi Nagar', pos: [1.85, -1.0], w: 2 },
    { name: 'Andavar Nagar', pos: [2.35, -1.05], w: 2 },
    { name: 'Bharathiar Nagar', pos: [1.9, 0.45], w: 2 },
    { name: 'Sellappa Colony', pos: [2.4, 1.05], w: 1 },
    { name: 'Anna Nagar', pos: [3.0, -0.35], w: 2 },
    { name: 'Nagarajapuram', pos: [2.4, -2.0], w: 1 },
  ];

  const landmarks = [
    { name: 'Namakkal Fort', pos: [0.0, 0.36], kind: 'fort' },
    { name: 'Anjaneyar Temple', pos: [-0.31, 0.35], kind: 'temple' },
    { name: 'Namakkal Railway Station', pos: [1.52, 0.71], kind: 'rail' },
    { name: 'Bus Stand', pos: [0.25, 0.05], kind: 'bus' },
  ];

  const water = [
    { name: 'Kamalalayam Tank', center: [0.1, 0.17], rx: 0.07, ry: 0.13 },
    { name: 'Singilipatti Tank', center: [0.18, -2.25], rx: 0.06, ry: 0.14 },
    { name: 'Namakkal Lake', center: [1.16, 0.38], rx: 0.1, ry: 0.08 },
  ];
  const greens = [
    { name: 'Namakkal Lake hills', pts: [[0.92, 0.05], [1.3, 0.02], [1.42, 0.35], [1.38, 0.72], [1.05, 0.78], [0.9, 0.5]] },
    { name: 'Kondichettipatti scrub', pts: [[1.95, -1.25], [2.35, -1.35], [2.55, -1.75], [2.2, -1.85], [1.98, -1.6]] },
  ];
  const railway = [[2.05, 3.85], [1.72, 1.8], [1.52, 0.71], [1.37, -0.02], [1.3, -0.8], [1.14, -1.66], [0.95, -3.0], [0.85, -3.6]];
  const townArea = [[-1.3, 1.4], [-0.2, 2.1], [0.9, 1.8], [1.6, 0.9], [2.4, 0.2], [2.5, -1.3], [1.4, -2.1], [0.2, -2.3], [-1.3, -1.4], [-1.9, 0.0]];

  // ---------------- graph ----------------
  function dist(a, b) { return Math.hypot(a[0] - b[0], a[1] - b[1]); }

  function buildGraph() {
    const nodes = []; // {id, p, adj: [{to, w}]}
    const edges = []; // {a, b, road}
    const SNAP = 0.03;
    function nodeAt(p) {
      for (const n of nodes) if (dist(n.p, p) < SNAP) return n.id;
      nodes.push({ id: nodes.length, p: [p[0], p[1]], adj: [] });
      return nodes.length - 1;
    }
    function link(a, b, road) {
      if (a === b) return;
      const w = dist(nodes[a].p, nodes[b].p);
      nodes[a].adj.push({ to: b, w, road });
      nodes[b].adj.push({ to: a, w, road });
      edges.push({ a, b, road });
    }
    function unlink(a, b) {
      nodes[a].adj = nodes[a].adj.filter((e) => e.to !== b);
      nodes[b].adj = nodes[b].adj.filter((e) => e.to !== a);
      const i = edges.findIndex((e) => (e.a === a && e.b === b) || (e.a === b && e.b === a));
      if (i >= 0) edges.splice(i, 1);
    }
    function project(p) {
      let best = null;
      for (const e of edges) {
        const A = nodes[e.a].p, B = nodes[e.b].p;
        const dx = B[0] - A[0], dy = B[1] - A[1];
        const L2 = dx * dx + dy * dy || 1e-9;
        let u = ((p[0] - A[0]) * dx + (p[1] - A[1]) * dy) / L2;
        u = Math.max(0, Math.min(1, u));
        const q = [A[0] + u * dx, A[1] + u * dy];
        const d = dist(p, q);
        if (!best || d < best.d) best = { e, q, d, u };
      }
      return best;
    }
    /** Put point p on the network (split the nearest edge) and return the node id. */
    function attach(p, connectorRoad) {
      const pr = project(p);
      let mid;
      if (pr.u < 0.02) mid = pr.e.a;
      else if (pr.u > 0.98) mid = pr.e.b;
      else {
        const { a, b, road } = pr.e;
        unlink(a, b);
        nodes.push({ id: nodes.length, p: pr.q, adj: [] });
        mid = nodes.length - 1;
        link(a, mid, road);
        link(mid, b, road);
      }
      if (pr.d < 0.01) return mid;
      nodes.push({ id: nodes.length, p: [p[0], p[1]], adj: [] });
      const id = nodes.length - 1;
      link(mid, id, connectorRoad || null);
      return id;
    }

    roads.forEach((r) => {
      r.nodes = r.pts.map((p) => nodeAt(p));
      for (let i = 1; i < r.nodes.length; i++) link(r.nodes[i - 1], r.nodes[i], r.name);
    });
    hub.node = attach(hub.pos, 'Hub access');
    restaurants.forEach((r) => { r.node = attach(r.pos); });
    areas.forEach((a) => { a.node = attach(a.pos); });
    return { nodes, edges, attach, project };
  }

  const graph = buildGraph();

  // Dijkstra with a small cache.
  const cache = new Map();
  function shortest(from, to) {
    if (from === to) return { nodes: [from], km: 0 };
    const key = from + '>' + to;
    if (cache.has(key)) return cache.get(key);
    const N = graph.nodes.length;
    const D = new Float64Array(N).fill(Infinity);
    const P = new Int32Array(N).fill(-1);
    const done = new Uint8Array(N);
    D[from] = 0;
    for (;;) {
      let u = -1, best = Infinity;
      for (let i = 0; i < N; i++) if (!done[i] && D[i] < best) { best = D[i]; u = i; }
      if (u < 0 || u === to) break;
      done[u] = 1;
      for (const e of graph.nodes[u].adj) {
        const nd = D[u] + e.w;
        if (nd < D[e.to]) { D[e.to] = nd; P[e.to] = u; }
      }
    }
    const path = [];
    for (let v = to; v !== -1; v = P[v]) path.unshift(v);
    const res = { nodes: path, km: D[to] };
    if (cache.size > 4000) cache.clear();
    cache.set(key, res);
    return res;
  }

  function nearestNode(p) {
    let best = 0, bd = Infinity;
    graph.nodes.forEach((n) => { const d = dist(n.p, p); if (d < bd) { bd = d; best = n.id; } });
    return best;
  }

  /** Route from a free point to a node: walk to the nearest node first. */
  function route(fromPos, toNode) {
    const start = nearestNode(fromPos);
    const sp = shortest(start, toNode);
    const pts = [fromPos.slice()].concat(sp.nodes.map((id) => graph.nodes[id].p));
    const cum = [0];
    for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + dist(pts[i - 1], pts[i]));
    return { pts, cum, km: cum[cum.length - 1], to: toNode };
  }

  function routeKm(fromPos, toNode) {
    return route(fromPos, toNode).km;
  }

  function nodeKm(a, b) { return shortest(a, b).km; }

  function pointAt(r, d) {
    if (d <= 0) return r.pts[0].slice();
    if (d >= r.km) return r.pts[r.pts.length - 1].slice();
    let i = 1;
    while (i < r.cum.length && r.cum[i] < d) i++;
    const a = r.pts[i - 1], b = r.pts[i];
    const seg = r.cum[i] - r.cum[i - 1] || 1e-9;
    const u = (d - r.cum[i - 1]) / seg;
    return [a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u];
  }

  /** Parking bay i at the hub (two rows of five), in map km. Shared by the sim, the scenario player and both renderers. */
  function bayPos(i) {
    const [x, y] = hub.pos;
    return [x - 0.024 + (i % 5) * 0.012, y + 0.008 - Math.floor(i / 5) * 0.016];
  }

  const api = {
    roads, hub, bayPos, restaurants, areas, landmarks, water, greens, railway, townArea,
    graph, route, routeKm, nodeKm, nearestNode, pointAt, dist,
    bounds: { minX: -4.0, maxX: 4.0, minY: -3.6, maxY: 3.9 },
  };
  root.WMap = api;
  if (typeof module !== 'undefined') module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
