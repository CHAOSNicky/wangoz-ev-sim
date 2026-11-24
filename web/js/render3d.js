/*
 * render3d.js — stylised low-poly 3D Namakkal (Three.js, loaded from a CDN).
 *
 * Same interface as render.js (setSim, draw, resize, fit, selectedId, onSelect),
 * so app.js can swap between the 2D canvas and this. If Three.js can't load
 * (offline), WRender3D.load() resolves false and the app keeps the 2D map.
 *
 * 1 world unit = 10 m on the ground (map km × 100). Buildings, vehicles and
 * roads are scaled up for readability, like a city-builder game.
 */
(function (root) {
  'use strict';
  const M = root.WMap;
  const K = 100;
  let THREE = null, OrbitControls = null, EffectComposer = null, RenderPass = null, UnrealBloomPass = null, OutputPass = null;
  let loadPromise = null;

  const api = { ready: false, Renderer: null, load };

  function load(timeoutMs) {
    if (loadPromise) return loadPromise;
    const timeout = new Promise((_, rej) => setTimeout(() => rej(new Error('Three.js load timed out')), timeoutMs || 10000));
    loadPromise = Promise.race([Promise.all([
      import('three'),
      import('three/addons/controls/OrbitControls.js'),
      import('three/addons/postprocessing/EffectComposer.js'),
      import('three/addons/postprocessing/RenderPass.js'),
      import('three/addons/postprocessing/UnrealBloomPass.js'),
      import('three/addons/postprocessing/OutputPass.js'),
    ]), timeout]).then((m) => {
      THREE = m[0]; OrbitControls = m[1].OrbitControls; EffectComposer = m[2].EffectComposer; RenderPass = m[3].RenderPass;
      UnrealBloomPass = m[4].UnrealBloomPass; OutputPass = m[5].OutputPass;
      const probe = document.createElement('canvas');
      if (!(probe.getContext('webgl2') || probe.getContext('webgl'))) throw new Error('WebGL not available');
      api.ready = true; api.Renderer = Renderer3D;
      return true;
    }).catch((e) => { console.warn('3D view unavailable, using 2D map:', e.message); return false; });
    return loadPromise;
  }

  // ------------------------------------------------------------------ helpers
  function rng(seed) { let s = seed >>> 0; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; }; }
  const wx = (p) => p[0] * K, wz = (p) => -p[1] * K;
  const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
  const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
  function lerpAngle(a, b, t) { let d = b - a; while (d > Math.PI) d -= 2 * Math.PI; while (d < -Math.PI) d += 2 * Math.PI; return a + d * t; }
  function pointInPoly(x, y, poly) {
    let c = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const [xi, yi] = poly[i], [xj, yj] = poly[j];
      if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) c = !c;
    }
    return c;
  }
  function segDist(px, pz, ax, az, bx, bz) {
    const dx = bx - ax, dz = bz - az, L2 = dx * dx + dz * dz || 1e-9;
    const u = clamp(((px - ax) * dx + (pz - az) * dz) / L2, 0, 1);
    return Math.hypot(px - (ax + u * dx), pz - (az + u * dz));
  }
  // value noise for ground colours
  function noise2(seed) {
    const r = rng(seed), G = 64, g = [];
    for (let i = 0; i < G * G; i++) g.push(r());
    const at = (i, j) => g[((i % G + G) % G) * G + ((j % G + G) % G)];
    return (x, y) => {
      const i = Math.floor(x), j = Math.floor(y), fx = x - i, fy = y - j;
      const sx = fx * fx * (3 - 2 * fx), sy = fy * fy * (3 - 2 * fy);
      const a = at(i, j), b = at(i + 1, j), c = at(i, j + 1), d = at(i + 1, j + 1);
      return a + (b - a) * sx + (c - a) * sy + (a - b - c + d) * sx * sy;
    };
  }

  /** Accumulates flat triangles into one BufferGeometry (roads, markings, fields). */
  class Geo {
    constructor() { this.p = []; this.c = []; this.uv = []; this.i = []; }
    v(x, y, z, col, u, w) { this.p.push(x, y, z); if (col) this.c.push(col.r, col.g, col.b); this.uv.push(u || 0, w || 0); return this.p.length / 3 - 1; }
    quad(a, b, c, d, y, col, uv) {
      const u = uv || [0, 0, 1, 0, 1, 1, 0, 1];
      const i0 = this.v(a[0], y, a[1], col, u[0], u[1]), i1 = this.v(b[0], y, b[1], col, u[2], u[3]), i2 = this.v(c[0], y, c[1], col, u[4], u[5]), i3 = this.v(d[0], y, d[1], col, u[6], u[7]);
      this.tri(i0, i1, i2); this.tri(i0, i2, i3);
    }
    /** add a triangle wound so its face points up (+y) */
    tri(a, b, c) {
      const P = this.p;
      const ax = P[a * 3], az = P[a * 3 + 2], bx = P[b * 3], bz = P[b * 3 + 2], cx = P[c * 3], cz = P[c * 3 + 2];
      const ny = (bz - az) * (cx - ax) - (bx - ax) * (cz - az);
      if (ny >= 0) this.i.push(a, b, c); else this.i.push(a, c, b);
    }
    disc(cx, cz, r, y, col, n) {
      n = n || 12;
      const c0 = this.v(cx, y, cz, col);
      const first = this.p.length / 3;
      for (let k = 0; k <= n; k++) { const a = (k / n) * Math.PI * 2; this.v(cx + Math.cos(a) * r, y, cz + Math.sin(a) * r, col); }
      for (let k = 0; k < n; k++) this.tri(c0, first + k + 1, first + k);
    }
    /** ribbon along a polyline (x,z pairs) */
    ribbon(pts, w, y, col, opts) {
      opts = opts || {};
      let run = 0;
      for (let k = 1; k < pts.length; k++) {
        const [ax, az] = pts[k - 1], [bx, bz] = pts[k];
        const L = Math.hypot(bx - ax, bz - az); if (L < 1e-6) continue;
        const nx = -(bz - az) / L * (w / 2), nz = (bx - ax) / L * (w / 2);
        const u0 = run / (opts.uvLen || 1), u1 = (run + L) / (opts.uvLen || 1);
        this.quad([ax + nx, az + nz], [bx + nx, bz + nz], [bx - nx, bz - nz], [ax - nx, az - nz], y, col, [u0, 0, u1, 0, u1, 1, u0, 1]);
        run += L;
      }
      if (opts.joints) pts.forEach(([x, z]) => this.disc(x, z, w / 2, y, col, 10));
    }
    dashes(pts, w, y, col, dash, gap) {
      let carry = 0;
      for (let k = 1; k < pts.length; k++) {
        const [ax, az] = pts[k - 1], [bx, bz] = pts[k];
        const L = Math.hypot(bx - ax, bz - az); if (L < 1e-6) continue;
        const ux = (bx - ax) / L, uz = (bz - az) / L, nx = -uz * w / 2, nz = ux * w / 2;
        for (let s = carry; s < L; s += dash + gap) {
          const e = Math.min(L, s + dash);
          const p0 = [ax + ux * s, az + uz * s], p1 = [ax + ux * e, az + uz * e];
          this.quad([p0[0] + nx, p0[1] + nz], [p1[0] + nx, p1[1] + nz], [p1[0] - nx, p1[1] - nz], [p0[0] - nx, p0[1] - nz], y, col);
          carry = s + dash + gap - L;
        }
      }
    }
    build() {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(this.p, 3));
      if (this.c.length) g.setAttribute('color', new THREE.Float32BufferAttribute(this.c, 3));
      g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2));
      g.setIndex(this.i);
      const n = new Float32Array(this.p.length);
      for (let k = 1; k < n.length; k += 3) n[k] = 1;
      g.setAttribute('normal', new THREE.BufferAttribute(n, 3));
      return g;
    }
  }

  function canvasTex(w, h, draw) {
    const cv = document.createElement('canvas'); cv.width = w; cv.height = h;
    draw(cv.getContext('2d'), w, h);
    const t = new THREE.CanvasTexture(cv);
    t.colorSpace = THREE.SRGBColorSpace;
    t.anisotropy = 4;
    return t;
  }
  function rrect(c, x, y, w, h, r) { c.beginPath(); c.moveTo(x + r, y); c.arcTo(x + w, y, x + w, y + h, r); c.arcTo(x + w, y + h, x, y + h, r); c.arcTo(x, y + h, x, y, r); c.arcTo(x, y, x + w, y, r); c.closePath(); }

  const ROAD = {
    main: { w: 3.4, y: 0.36, col: '#3b414b', shoulder: '#cdbf9f', line: '#f6d36b' },
    secondary: { w: 2.6, y: 0.33, col: '#454c57', shoulder: '#cfc4a8', line: '#f1f1ea' },
    minor: { w: 1.8, y: 0.30, col: '#555c66', shoulder: null, line: null },
    link: { w: 1.2, y: 0.28, col: '#666c74', shoulder: null, line: null },
  };
  const PALETTE = ['#f3efe6', '#efe1c6', '#f6d7c3', '#d9ecf2', '#e6f0d8', '#f4e3a1', '#f2c6c2', '#cfe0f5', '#e9d5ef', '#ffffff', '#e7c9a5', '#d8e8c8', '#f7ead2'];
  const HELMETS = ['#e63946', '#1d4ed8', '#f59e0b', '#10b981', '#8b5cf6', '#ec4899', '#0ea5e9', '#84cc16', '#f97316', '#14b8a6', '#eab308', '#6366f1'];

  // ================================================================== renderer
  class Renderer3D {
    constructor(canvas, opts) {
      opts = opts || {};
      this.cv = canvas;
      this.quality = opts.quality || 'high';
      this.hq = this.quality === 'high';
      this.SEG = root.WRender.SEG_COLOR;
      this.SCOL = root.WRender.SCOOTER_COLOR;
      this.sim = null;
      this.selectedId = null;
      this.onSelect = null;
      this.clock = new THREE.Clock();
      this.texCache = new Map();
      this.popups = [];
      this.lastLog = 0;
      this.riderObjs = new Map();
      this.scooterObjs = new Map();
      this.routeKey = null;

      const R = this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
      R.setPixelRatio(Math.min(this.hq ? 2 : 1.25, window.devicePixelRatio || 1));
      R.toneMapping = THREE.ACESFilmicToneMapping;
      R.toneMappingExposure = 1.05;
      R.shadowMap.enabled = this.hq;
      R.shadowMap.type = THREE.PCFSoftShadowMap;

      this.scene = new THREE.Scene();
      this.camera = new THREE.PerspectiveCamera(42, 1, 1.5, 9000);
      this.scene.fog = new THREE.Fog('#cfe8f5', 900, 3000);

      const C = this.controls = new OrbitControls(this.camera, canvas);
      C.enableDamping = true; C.dampingFactor = 0.09;
      C.screenSpacePanning = false;
      C.mouseButtons = { LEFT: THREE.MOUSE.PAN, MIDDLE: THREE.MOUSE.DOLLY, RIGHT: THREE.MOUSE.ROTATE };
      C.touches = { ONE: THREE.TOUCH.PAN, TWO: THREE.TOUCH.DOLLY_ROTATE };
      C.maxPolarAngle = 1.22; C.minDistance = 8; C.maxDistance = 1500; C.zoomSpeed = 1.15;
      C.target.set(5, 0, -30);
      this.camera.position.set(5, 560, 440);

      this.buildMaterials();
      this.buildSky();
      this.buildLights();
      this.buildGround();
      this.buildRoads();
      this.buildWaterAndHills();
      this.buildRailway();
      this.buildLandmarks();
      this.buildHub();
      this.buildBuildings();
      this.buildTrees();
      this.buildLamps();
      this.buildRestaurants();
      this.buildLabels();
      this.buildTraffic();
      this.buildFx();

      if (this.hq) {
        this.composer = new EffectComposer(R);
        this.composer.addPass(new RenderPass(this.scene, this.camera));
        this.bloom = new UnrealBloomPass(new THREE.Vector2(512, 512), 0.35, 0.5, 0.82);
        this.composer.addPass(this.bloom);
        this.composer.addPass(new OutputPass());
      }
      this.bind();
      this.resize();
    }

    // ------------------------------------------------------------ materials & templates
    buildMaterials() {
      const S = (c, o) => new THREE.MeshStandardMaterial(Object.assign({ color: c, roughness: 0.8, metalness: 0.02 }, o || {}));
      this.mat = {
        teal: S('#12b5a0', { roughness: 0.35, metalness: 0.15 }),
        tealGlow: new THREE.MeshStandardMaterial({ color: '#0f9d8a', emissive: '#19e6c8', emissiveIntensity: 1.6 }),
        cream: S('#f4efe4', { roughness: 0.5 }),
        dark: S('#23282f', { roughness: 0.6 }),
        tyre: S('#141414', { roughness: 0.9 }),
        chrome: S('#cfd5db', { roughness: 0.25, metalness: 0.8 }),
        seat: S('#1d1d1f', { roughness: 0.7 }),
        head: new THREE.MeshStandardMaterial({ color: '#ffffff', emissive: '#fff4d6', emissiveIntensity: 1.2 }),
        tail: new THREE.MeshStandardMaterial({ color: '#ff3b3b', emissive: '#ff2020', emissiveIntensity: 1.2 }),
        box: S('#ff7a1a', { roughness: 0.55 }),
        skin: S('#8a5a3c', { roughness: 0.9 }),
        pants: S('#2b3a55', { roughness: 0.9 }),
        visor: S('#111827', { roughness: 0.15, metalness: 0.6 }),
        maroon: S('#8f1f2e', { roughness: 0.35, metalness: 0.2 }),
        autoY: S('#f2c230', { roughness: 0.5 }),
        autoG: S('#2e9e4f', { roughness: 0.5 }),
        canopyBlack: S('#1f2328', { roughness: 0.8 }),
        concrete: S('#d9dcd8', { roughness: 0.95 }),
        white: S('#ffffff', { roughness: 0.6 }),
        glass: S('#9cc7d8', { roughness: 0.1, metalness: 0.4, emissive: '#ffd890', emissiveIntensity: 0 }),
        solar: S('#1e3a6b', { roughness: 0.25, metalness: 0.6 }),
        rock: S('#8f8173', { roughness: 1, flatShading: true }),
        fortWall: S('#b59d7b', { roughness: 1, flatShading: true }),
        hill: S('#6f9a4b', { roughness: 1, flatShading: true }),
        ochre: S('#d9a441', { roughness: 0.8, flatShading: true }),
        gold: S('#f4c542', { roughness: 0.3, metalness: 0.7 }),
        terracotta: S('#b5563a', { roughness: 0.9 }),
      };
      this.mat.headlights = [this.mat.head];
      this.mat.night = []; // [material, dayIntensity, nightIntensity]
      this.mat.night.push([this.mat.head, 0.6, 2.2], [this.mat.tail, 0.8, 1.8], [this.mat.tealGlow, 1.0, 1.6], [this.mat.glass, 0, 0.6]);
    }

    mesh(geo, mat, x, y, z, o) {
      const m = new THREE.Mesh(geo, mat);
      m.position.set(x || 0, y || 0, z || 0);
      if (o && o.rx) m.rotation.x = o.rx;
      if (o && o.ry) m.rotation.y = o.ry;
      if (o && o.rz) m.rotation.z = o.rz;
      if (this.hq) { m.castShadow = !(o && o.noShadow); m.receiveShadow = !!(o && o.receive); }
      return m;
    }

    /** Two-wheeler, facing +z. kind: 'ev' | 'bike'. withRider adds the delivery rider. */
    makeTwoWheeler(kind, helmetCol, withRider) {
      const g = new THREE.Group(), mt = this.mat;
      const body = kind === 'ev' ? mt.teal : mt.maroon;
      const B = (w, h, d) => new THREE.BoxGeometry(w, h, d);
      g.add(this.mesh(B(0.46, 0.1, 0.95), mt.dark, 0, 0.36, 0.02));
      g.add(this.mesh(B(0.48, 0.85, 0.22), body, 0, 0.72, 0.5, { rx: -0.28 }));
      const rear = this.mesh(new THREE.CapsuleGeometry(0.25, 0.5, 4, 10), body, 0, 0.6, -0.34, { rx: Math.PI / 2 });
      rear.scale.set(1, 1, 0.85); g.add(rear);
      g.add(this.mesh(B(0.36, 0.1, 0.62), mt.seat, 0, 0.88, -0.28));
      g.add(this.mesh(new THREE.CylinderGeometry(0.035, 0.035, 0.55, 6), mt.chrome, 0, 1.05, 0.62, { rx: -0.3 }));
      g.add(this.mesh(new THREE.CylinderGeometry(0.03, 0.03, 0.72, 6), mt.dark, 0, 1.3, 0.7, { rz: Math.PI / 2 }));
      g.add(this.mesh(new THREE.SphereGeometry(0.1, 10, 8), mt.head, 0, 1.12, 0.74, { noShadow: true }));
      g.add(this.mesh(B(0.3, 0.06, 0.05), mt.tail, 0, 0.74, -0.8, { noShadow: true }));
      if (kind === 'ev') g.add(this.mesh(B(0.5, 0.04, 0.7), mt.tealGlow, 0, 0.29, 0.02, { noShadow: true }));
      else g.add(this.mesh(B(0.36, 0.26, 0.4), mt.chrome, 0, 0.68, 0.15));
      const wheels = [];
      [0.56, -0.55].forEach((z) => {
        const w = new THREE.Group();
        w.add(this.mesh(new THREE.CylinderGeometry(0.25, 0.25, 0.14, 14), mt.tyre, 0, 0, 0, { rz: Math.PI / 2 }));
        w.add(this.mesh(new THREE.CylinderGeometry(0.12, 0.12, 0.16, 8), mt.chrome, 0, 0, 0, { rz: Math.PI / 2 }));
        w.position.set(0, 0.25, z); g.add(w); wheels.push(w);
      });
      g.add(this.mesh(B(0.56, 0.5, 0.52), mt.box, 0, 1.18, -0.74));
      if (withRider) g.add(this.makeRiderBody(helmetCol, true));
      g.userData.wheels = wheels;
      return g;
    }

    makeRiderBody(helmetCol, seated) {
      const g = new THREE.Group(), mt = this.mat;
      const helmet = new THREE.MeshStandardMaterial({ color: helmetCol, roughness: 0.3, metalness: 0.1 });
      const shirt = new THREE.MeshStandardMaterial({ color: '#ff7a1a', roughness: 0.8 });
      const B = (w, h, d) => new THREE.BoxGeometry(w, h, d);
      if (seated) {
        g.add(this.mesh(B(0.42, 0.18, 0.5), mt.pants, 0, 1.0, -0.12));
        [-0.15, 0.15].forEach((x) => g.add(this.mesh(B(0.14, 0.5, 0.16), mt.pants, x, 0.66, 0.12, { rx: 0.35 })));
        g.add(this.mesh(B(0.46, 0.56, 0.3), shirt, 0, 1.38, -0.05, { rx: 0.28 }));
        [-0.24, 0.24].forEach((x) => g.add(this.mesh(new THREE.CylinderGeometry(0.06, 0.06, 0.6, 6), shirt, x, 1.36, 0.32, { rx: 1.15 })));
        g.add(this.mesh(new THREE.SphereGeometry(0.15, 10, 8), mt.skin, 0, 1.78, 0.06));
        g.add(this.mesh(new THREE.SphereGeometry(0.2, 12, 8, 0, Math.PI * 2, 0, Math.PI * 0.62), helmet, 0, 1.8, 0.04));
        g.add(this.mesh(B(0.28, 0.1, 0.06), mt.visor, 0, 1.78, 0.2));
      } else {
        [-0.1, 0.1].forEach((x) => g.add(this.mesh(B(0.14, 0.7, 0.16), mt.pants, x, 0.35, 0)));
        g.add(this.mesh(B(0.44, 0.6, 0.26), shirt, 0, 1.0, 0));
        [-0.27, 0.27].forEach((x) => g.add(this.mesh(new THREE.CylinderGeometry(0.06, 0.055, 0.58, 6), shirt, x, 0.98, 0)));
        g.add(this.mesh(new THREE.SphereGeometry(0.16, 10, 8), mt.skin, 0, 1.47, 0));
        g.add(this.mesh(new THREE.SphereGeometry(0.2, 12, 8, 0, Math.PI * 2, 0, Math.PI * 0.62), helmet, 0, 1.5, 0));
      }
      return g;
    }

    makeAuto() {
      const g = new THREE.Group(), mt = this.mat;
      const B = (w, h, d) => new THREE.BoxGeometry(w, h, d);
      g.add(this.mesh(B(1.0, 0.55, 1.5), mt.autoG, 0, 0.6, -0.05));
      g.add(this.mesh(B(1.02, 0.12, 1.52), mt.autoY, 0, 0.92, -0.05));
      g.add(this.mesh(B(0.96, 0.66, 1.25), mt.canopyBlack, 0, 1.32, -0.15));
      g.add(this.mesh(B(0.8, 0.5, 0.05), mt.glass, 0, 1.25, 0.62, { rx: -0.2 }));
      g.add(this.mesh(B(0.5, 0.35, 0.4), mt.autoY, 0, 0.6, 0.85));
      g.add(this.mesh(new THREE.SphereGeometry(0.09, 8, 6), mt.head, 0, 0.82, 1.06, { noShadow: true }));
      const wheels = [];
      [[0, 0.95], [-0.45, -0.55], [0.45, -0.55]].forEach(([x, z]) => {
        const w = this.mesh(new THREE.CylinderGeometry(0.22, 0.22, 0.14, 12), mt.tyre, 0, 0, 0, { rz: Math.PI / 2 });
        const wg = new THREE.Group(); wg.add(w); wg.position.set(x, 0.22, z); g.add(wg); wheels.push(wg);
      });
      g.userData.wheels = wheels;
      return g;
    }

    makeCar(col) {
      const g = new THREE.Group(), mt = this.mat;
      const paint = new THREE.MeshStandardMaterial({ color: col, roughness: 0.35, metalness: 0.3 });
      g.add(this.mesh(new THREE.BoxGeometry(1.15, 0.5, 2.3), paint, 0, 0.5, 0));
      g.add(this.mesh(new THREE.BoxGeometry(1.0, 0.45, 1.25), mt.glass, 0, 0.95, -0.12));
      g.add(this.mesh(new THREE.BoxGeometry(1.02, 0.08, 1.2), paint, 0, 1.2, -0.12));
      [-0.42, 0.42].forEach((x) => g.add(this.mesh(new THREE.SphereGeometry(0.08, 6, 4), mt.head, x, 0.55, 1.16, { noShadow: true })));
      [[-0.55, 0.75], [0.55, 0.75], [-0.55, -0.75], [0.55, -0.75]].forEach(([x, z]) => g.add(this.mesh(new THREE.CylinderGeometry(0.22, 0.22, 0.16, 10), mt.tyre, x, 0.22, z, { rz: Math.PI / 2 })));
      return g;
    }

    makeBus() {
      const g = new THREE.Group(), mt = this.mat;
      const paint = new THREE.MeshStandardMaterial({ color: ['#c0392b', '#2563eb', '#16a34a'][Math.floor(Math.random() * 3)], roughness: 0.5 });
      g.add(this.mesh(new THREE.BoxGeometry(1.35, 1.3, 4.4), paint, 0, 0.95, 0));
      g.add(this.mesh(new THREE.BoxGeometry(1.37, 0.4, 4.0), mt.glass, 0, 1.25, 0));
      g.add(this.mesh(new THREE.BoxGeometry(1.37, 0.12, 4.42), mt.white, 0, 1.62, 0));
      [-0.42, 0.42].forEach((x) => g.add(this.mesh(new THREE.SphereGeometry(0.09, 6, 4), mt.head, x, 0.6, 2.21, { noShadow: true })));
      [[-0.62, 1.5], [0.62, 1.5], [-0.62, -1.4], [0.62, -1.4]].forEach(([x, z]) => g.add(this.mesh(new THREE.CylinderGeometry(0.28, 0.28, 0.18, 10), mt.tyre, x, 0.28, z, { rz: Math.PI / 2 })));
      return g;
    }

    // ------------------------------------------------------------ sky & light
    buildSky() {
      this.skyU = { top: { value: new THREE.Color('#4f9ee8') }, horizon: { value: new THREE.Color('#cfe8f5') }, bottom: { value: new THREE.Color('#b9c79a') } };
      const sky = new THREE.Mesh(new THREE.SphereGeometry(6000, 32, 16), new THREE.ShaderMaterial({
        uniforms: this.skyU, side: THREE.BackSide, depthWrite: false, fog: false,
        vertexShader: 'varying vec3 vW; void main(){ vec4 w = modelMatrix * vec4(position,1.0); vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }',
        fragmentShader: 'uniform vec3 top; uniform vec3 horizon; uniform vec3 bottom; varying vec3 vW; void main(){ float h = normalize(vW - cameraPosition).y; vec3 c = h > 0.0 ? mix(horizon, top, pow(clamp(h,0.0,1.0), 0.55)) : mix(horizon, bottom, pow(clamp(-h,0.0,1.0), 0.4)); gl_FragColor = vec4(c, 1.0);\n#include <tonemapping_fragment>\n#include <colorspace_fragment>\n}',
      }));
      sky.renderOrder = -10;
      this.sky = sky; this.scene.add(sky);
      const sp = [], r = rng(99);
      for (let i = 0; i < 900; i++) {
        const th = r() * Math.PI * 2, ph = Math.acos(1 - r() * 0.9);
        sp.push(Math.sin(ph) * Math.cos(th) * 5000, Math.cos(ph) * 5000, Math.sin(ph) * Math.sin(th) * 5000);
      }
      const sg = new THREE.BufferGeometry(); sg.setAttribute('position', new THREE.Float32BufferAttribute(sp, 3));
      this.stars = new THREE.Points(sg, new THREE.PointsMaterial({ color: '#ffffff', size: 1.6, sizeAttenuation: false, transparent: true, opacity: 0, fog: false, depthWrite: false }));
      this.scene.add(this.stars);
    }

    buildLights() {
      this.hemi = new THREE.HemisphereLight('#cfe8ff', '#a89a74', 0.9);
      this.scene.add(this.hemi);
      const sun = this.sun = new THREE.DirectionalLight('#fff3e0', 2.6);
      sun.castShadow = this.hq;
      sun.shadow.mapSize.set(2048, 2048);
      sun.shadow.bias = -0.0004; sun.shadow.normalBias = 0.35;
      this.scene.add(sun); this.scene.add(sun.target);
      this.moon = new THREE.DirectionalLight('#8fb0ff', 0);
      this.moon.position.set(-300, 500, -200);
      this.scene.add(this.moon);
    }

    // ------------------------------------------------------------ ground
    buildGround() {
      const N = noise2(5), N2 = noise2(11);
      const g = new THREE.PlaneGeometry(2400, 2400, 120, 120);
      g.rotateX(-Math.PI / 2);
      const pos = g.attributes.position, cols = [];
      const a = new THREE.Color('#a9bf78'), b = new THREE.Color('#c9b98a'), c = new THREE.Color('#8fae63'), tmp = new THREE.Color();
      for (let i = 0; i < pos.count; i++) {
        const x = pos.getX(i), z = pos.getZ(i);
        const n = N(x / 90, z / 90), m = N2(x / 30, z / 30);
        tmp.copy(a).lerp(b, smooth(0.35, 0.75, n)).lerp(c, smooth(0.6, 0.9, m) * 0.6);
        cols.push(tmp.r, tmp.g, tmp.b);
      }
      g.setAttribute('color', new THREE.Float32BufferAttribute(cols, 3));
      const ground = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1 }));
      ground.receiveShadow = this.hq;
      this.scene.add(ground);

      // road segments index (for clearance tests)
      this.segs = [];
      M.roads.forEach((r) => {
        const st = ROAD[r.kind];
        for (let k = 1; k < r.pts.length; k++) this.segs.push({ ax: wx(r.pts[k - 1]), az: wz(r.pts[k - 1]), bx: wx(r.pts[k]), bz: wz(r.pts[k]), hw: st.w / 2 });
      });
      M.graph.edges.filter((e) => !e.road || e.road === 'Hub access').forEach((e) => {
        const A = M.graph.nodes[e.a].p, B = M.graph.nodes[e.b].p;
        this.segs.push({ ax: wx(A), az: wz(A), bx: wx(B), bz: wz(B), hw: ROAD.link.w / 2, link: true });
      });
      this.grid = new Map();
      const CELL = 20;
      this.segs.forEach((s, i) => {
        const x0 = Math.floor((Math.min(s.ax, s.bx) - 8) / CELL), x1 = Math.floor((Math.max(s.ax, s.bx) + 8) / CELL);
        const z0 = Math.floor((Math.min(s.az, s.bz) - 8) / CELL), z1 = Math.floor((Math.max(s.az, s.bz) + 8) / CELL);
        for (let x = x0; x <= x1; x++) for (let z = z0; z <= z1; z++) { const k = x + ',' + z; if (!this.grid.has(k)) this.grid.set(k, []); this.grid.get(k).push(i); }
      });
      this.roadClear = (x, z, m) => {
        const list = this.grid.get(Math.floor(x / CELL) + ',' + Math.floor(z / CELL));
        if (!list) return true;
        for (const i of list) { const s = this.segs[i]; if (segDist(x, z, s.ax, s.az, s.bx, s.bz) < s.hw + m) return false; }
        return true;
      };
      this.occ = new Map();
      this.occFree = (x, z, r) => {
        const C2 = 6, cx = Math.floor(x / C2), cz = Math.floor(z / C2);
        for (let i = cx - 1; i <= cx + 1; i++) for (let j = cz - 1; j <= cz + 1; j++) {
          const l = this.occ.get(i + ',' + j); if (!l) continue;
          for (const o of l) if (Math.hypot(o[0] - x, o[1] - z) < o[2] + r) return false;
        }
        return true;
      };
      this.occAdd = (x, z, r) => { const k = Math.floor(x / 6) + ',' + Math.floor(z / 6); if (!this.occ.has(k)) this.occ.set(k, []); this.occ.get(k).push([x, z, r]); };

      // town ground + fields
      const tg = new Geo();
      const town = new THREE.Shape(M.townArea.map((p) => new THREE.Vector2(wx(p), -wz(p))));
      const tgeo = new THREE.ShapeGeometry(town, 12); tgeo.rotateX(-Math.PI / 2);
      const townMesh = new THREE.Mesh(tgeo, new THREE.MeshStandardMaterial({ color: '#cfd0b0', roughness: 1 }));
      townMesh.position.y = 0.12; townMesh.receiveShadow = this.hq; this.scene.add(townMesh);
      const r = rng(7), crops = ['#d9c27a', '#b8cf74', '#9dc165', '#e0c98f', '#c4b36b', '#a7c47a', '#7fa955'].map((c) => new THREE.Color(c));
      for (let i = 0; i < 340; i++) {
        const x = (-4 + r() * 8), y = (-3.6 + r() * 7.5);
        const w = 0.1 + r() * 0.28, h = 0.08 + r() * 0.24, a = r() * Math.PI;
        if (pointInPoly(x, y, M.townArea)) continue;
        const X = x * K, Z = -y * K;
        if (!this.roadClear(X, Z, Math.max(w, h) * K * 0.9)) continue;
        const pts = [[-w, -h], [w, -h * (0.8 + r() * 0.3)], [w * (0.85 + r() * 0.2), h], [-w * (0.8 + r() * 0.3), h * (0.85 + r() * 0.2)]]
          .map(([px, py]) => [X + (px * Math.cos(a) - py * Math.sin(a)) * K, Z + (px * Math.sin(a) + py * Math.cos(a)) * K]);
        tg.quad(pts[0], pts[1], pts[2], pts[3], 0.08 + (i % 5) * 0.004, crops[Math.floor(r() * crops.length)]);
        this.occAdd(X, Z, Math.max(w, h) * K * 0.7);
      }
      const fields = new THREE.Mesh(tg.build(), new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1, side: THREE.DoubleSide }));
      fields.receiveShadow = this.hq; this.scene.add(fields);
    }

    buildRoads() {
      const geos = {};
      const get = (k) => geos[k] || (geos[k] = new Geo());
      const P = (pts) => pts.map((p) => [wx(p), wz(p)]);
      const col = (c) => new THREE.Color(c);
      ['minor', 'secondary', 'main'].forEach((kind) => {
        const st = ROAD[kind];
        M.roads.filter((r) => r.kind === kind).forEach((r) => {
          const pts = P(r.pts);
          if (st.shoulder) get('shoulder').ribbon(pts, st.w + 1.3, st.y - 0.03, col(st.shoulder), { joints: true });
          get('asphalt').ribbon(pts, st.w, st.y, col(st.col), { joints: true });
          if (st.line) get('lines').dashes(pts, kind === 'main' ? 0.16 : 0.12, st.y + 0.04, col(st.line), 1.4, 1.6);
        });
      });
      M.graph.edges.filter((e) => !e.road || e.road === 'Hub access').forEach((e) => {
        get('asphalt').ribbon(P([M.graph.nodes[e.a].p, M.graph.nodes[e.b].p]), ROAD.link.w, ROAD.link.y, col(ROAD.link.col), { joints: true });
      });
      const add = (g, mat) => { const m = new THREE.Mesh(g.build(), mat); m.receiveShadow = this.hq; this.scene.add(m); return m; };
      add(get('shoulder'), new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1 }));
      add(get('asphalt'), new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.92, polygonOffset: true, polygonOffsetFactor: -1 }));
      add(get('lines'), new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.6, emissive: '#3a3420', polygonOffset: true, polygonOffsetFactor: -2 }));
    }

    buildWaterAndHills() {
      this.waterMat = new THREE.MeshStandardMaterial({ color: '#2b8fc6', roughness: 0.12, metalness: 0.35, emissive: '#0b3550', emissiveIntensity: 0.25 });
      M.water.forEach((w) => {
        const rim = new THREE.Mesh(new THREE.CircleGeometry(1, 48), new THREE.MeshStandardMaterial({ color: '#c8b48c', roughness: 1 }));
        rim.rotation.x = -Math.PI / 2; rim.scale.set(w.rx * K + 1.4, w.ry * K + 1.4, 1); rim.position.set(wx(w.center), 0.16, wz(w.center));
        rim.receiveShadow = this.hq; this.scene.add(rim);
        const m = new THREE.Mesh(new THREE.CircleGeometry(1, 48), this.waterMat);
        m.rotation.x = -Math.PI / 2; m.scale.set(w.rx * K, w.ry * K, 1); m.position.set(wx(w.center), 0.22, wz(w.center));
        m.receiveShadow = this.hq; this.scene.add(m);
        this.occAdd(wx(w.center), wz(w.center), Math.max(w.rx, w.ry) * K + 2);
      });
      this.hills = [];
      const r = rng(31);
      M.greens.forEach((gp) => {
        const cx = gp.pts.reduce((a, p) => a + p[0], 0) / gp.pts.length, cy = gp.pts.reduce((a, p) => a + p[1], 0) / gp.pts.length;
        const R = gp.pts.reduce((a, p) => a + M.dist(p, [cx, cy]), 0) / gp.pts.length * K;
        for (let k = 0; k < 4; k++) {
          const ox = (r() - 0.5) * R * 0.8, oz = (r() - 0.5) * R * 0.8, rr = R * (0.45 + r() * 0.35), hh = rr * (0.28 + r() * 0.18);
          const geo = new THREE.SphereGeometry(1, 12, 7, 0, Math.PI * 2, 0, Math.PI / 2);
          const p = geo.attributes.position;
          for (let i = 0; i < p.count; i++) { const n = 0.85 + r() * 0.25; p.setXYZ(i, p.getX(i) * n, p.getY(i) * (0.9 + r() * 0.2), p.getZ(i) * n); }
          geo.computeVertexNormals();
          const m = this.mesh(geo, this.mat.hill, wx([cx, cy]) + ox, 0, wz([cx, cy]) + oz, { receive: true });
          m.scale.set(rr, hh, rr); this.scene.add(m);
          this.hills.push({ x: wx([cx, cy]) + ox, z: wz([cx, cy]) + oz, r: rr, h: hh });
        }
        this.occAdd(wx([cx, cy]), wz([cx, cy]), R * 0.9);
      });
      this.hillHeight = (x, z) => {
        let h = 0;
        this.hills.forEach((hl) => { const d = Math.hypot(x - hl.x, z - hl.z) / hl.r; if (d < 0.95) h = Math.max(h, hl.h * Math.sqrt(1 - d * d) * 0.9); });
        return h;
      };
    }

    buildRailway() {
      const pts = M.railway.map((p) => [wx(p), wz(p)]);
      const g = new Geo();
      g.ribbon(pts, 1.6, 0.2, new THREE.Color('#8b7d6b'), { joints: true });
      const railG = new Geo();
      [-0.32, 0.32].forEach((off) => {
        const shifted = pts.map((p, i) => {
          const a = pts[Math.max(0, i - 1)], b = pts[Math.min(pts.length - 1, i + 1)];
          const L = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
          return [p[0] - (b[1] - a[1]) / L * off, p[1] + (b[0] - a[0]) / L * off];
        });
        railG.ribbon(shifted, 0.1, 0.42, new THREE.Color('#5d646d'));
      });
      const bed = new THREE.Mesh(g.build(), new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1 }));
      bed.receiveShadow = this.hq; this.scene.add(bed);
      this.scene.add(new THREE.Mesh(railG.build(), new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.3, metalness: 0.7 })));
      // sleepers
      const sl = [];
      let L = 0; const cum = [0];
      for (let i = 1; i < pts.length; i++) { L += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]); cum.push(L); }
      this.rail = { pts, cum, L };
      for (let s = 0; s < L; s += 0.9) sl.push(this.railAt(s));
      const im = new THREE.InstancedMesh(new THREE.BoxGeometry(1.1, 0.08, 0.22), new THREE.MeshStandardMaterial({ color: '#5a4636', roughness: 1 }), sl.length);
      const o = new THREE.Object3D();
      sl.forEach((p, i) => { o.position.set(p.x, 0.3, p.z); o.rotation.set(0, p.yaw, 0); o.updateMatrix(); im.setMatrixAt(i, o.matrix); });
      this.scene.add(im);
      for (let s = 0; s < L; s += 3) { const p = this.railAt(s); this.occAdd(p.x, p.z, 1.8); }
      // train
      this.train = new THREE.Group();
      const blue = new THREE.MeshStandardMaterial({ color: '#2c5aa0', roughness: 0.4, metalness: 0.2 });
      const cream = new THREE.MeshStandardMaterial({ color: '#efe6cf', roughness: 0.5 });
      this.cars = [];
      for (let c = 0; c < 5; c++) {
        const car = new THREE.Group();
        car.add(this.mesh(new THREE.BoxGeometry(1.15, 1.1, 3.3), c === 0 ? this.mat.maroon : blue, 0, 1.0, 0));
        car.add(this.mesh(new THREE.BoxGeometry(1.17, 0.28, 3.1), cream, 0, 1.15, 0));
        car.add(this.mesh(new THREE.BoxGeometry(1.0, 0.12, 3.2), this.mat.concrete, 0, 1.6, 0));
        this.train.add(car); this.cars.push(car);
      }
      this.scene.add(this.train);
      this.trainS = 0; this.trainDir = 1;
    }

    railAt(s) {
      const { pts, cum, L } = this.rail;
      s = clamp(s, 0, L);
      let i = 1; while (i < cum.length - 1 && cum[i] < s) i++;
      const a = pts[i - 1], b = pts[i], u = (s - cum[i - 1]) / ((cum[i] - cum[i - 1]) || 1);
      return { x: a[0] + (b[0] - a[0]) * u, z: a[1] + (b[1] - a[1]) * u, yaw: Math.atan2(b[0] - a[0], b[1] - a[1]) };
    }

    buildLandmarks() {
      const mt = this.mat;
      M.landmarks.forEach((l) => {
        const X = wx(l.pos), Z = wz(l.pos);
        if (l.kind === 'fort') {
          const geo = new THREE.IcosahedronGeometry(1, 2), p = geo.attributes.position, r = rng(3);
          for (let i = 0; i < p.count; i++) {
            let x = p.getX(i), y = p.getY(i), z = p.getZ(i);
            const n = 0.86 + r() * 0.22; x *= n; z *= n; y = Math.min(y * (0.95 + r() * 0.1), 0.62);
            p.setXYZ(i, x, y, z);
          }
          geo.computeVertexNormals();
          const rock = this.mesh(geo, mt.rock, X, 0, Z, { receive: true });
          rock.scale.set(11, 10, 9); this.scene.add(rock);
          const top = 6.2;
          for (let k = 0; k < 16; k++) {
            const a = (k / 16) * Math.PI * 2, a2 = ((k + 1) / 16) * Math.PI * 2;
            const R = 4.6, x1 = Math.cos(a) * R * 1.15, z1 = Math.sin(a) * R * 0.9, x2 = Math.cos(a2) * R * 1.15, z2 = Math.sin(a2) * R * 0.9;
            const len = Math.hypot(x2 - x1, z2 - z1);
            const w = this.mesh(new THREE.BoxGeometry(len + 0.1, 1.1, 0.45), mt.fortWall, X + (x1 + x2) / 2, top + 0.4, Z + (z1 + z2) / 2, { ry: -Math.atan2(z2 - z1, x2 - x1) });
            this.scene.add(w);
            if (k % 4 === 0) this.scene.add(this.mesh(new THREE.CylinderGeometry(0.75, 0.9, 2.2, 8), mt.fortWall, X + x1, top + 0.9, Z + z1));
          }
          this.scene.add(this.mesh(new THREE.BoxGeometry(2.2, 1.6, 1.6), mt.fortWall, X + 0.5, top + 0.6, Z - 0.5));
          this.occAdd(X, Z, 12);
          this.fortTop = { x: X, z: Z, y: top + 5 };
        } else if (l.kind === 'temple') {
          let h = 0;
          for (let k = 0; k < 6; k++) {
            const s = 3.4 - k * 0.48, hh = 1.1;
            this.scene.add(this.mesh(new THREE.BoxGeometry(s, hh, s * 0.7), k % 2 ? mt.ochre : new THREE.MeshStandardMaterial({ color: '#e8b85a', flatShading: true, roughness: 0.8 }), X, h + hh / 2, Z));
            h += hh;
          }
          this.scene.add(this.mesh(new THREE.ConeGeometry(0.35, 1.1, 8), mt.gold, X, h + 0.5, Z));
          this.scene.add(this.mesh(new THREE.BoxGeometry(4.5, 1.6, 3.6), mt.cream, X + 3.6, 0.8, Z));
          this.occAdd(X + 1.5, Z, 5.5);
        } else if (l.kind === 'rail') {
          this.scene.add(this.mesh(new THREE.BoxGeometry(9, 2.4, 3), mt.cream, X - 2.5, 1.2, Z));
          this.scene.add(this.mesh(new THREE.BoxGeometry(9.4, 0.4, 3.4), mt.terracotta, X - 2.5, 2.6, Z));
          this.scene.add(this.mesh(new THREE.BoxGeometry(12, 0.5, 1.8), mt.concrete, X - 2.5, 0.25, Z + 2.6, { receive: true }));
          this.occAdd(X - 2.5, Z, 7);
        } else if (l.kind === 'bus') {
          for (const [dx, dz] of [[-5, -2.4], [5, -2.4], [-5, 2.4], [5, 2.4], [0, -2.4], [0, 2.4]]) this.scene.add(this.mesh(new THREE.CylinderGeometry(0.18, 0.18, 3.2, 8), mt.white, X + dx, 1.6, Z + dz));
          this.scene.add(this.mesh(new THREE.BoxGeometry(11.5, 0.3, 6), new THREE.MeshStandardMaterial({ color: '#2a9d8f', roughness: 0.6 }), X, 3.3, Z));
          this.scene.add(this.mesh(new THREE.BoxGeometry(12, 0.15, 7), mt.concrete, X, 0.2, Z, { receive: true }));
          [-3, 0, 3].forEach((dx, i) => { const b = this.makeBus(); b.position.set(X + dx, 0.2, Z + (i % 2 ? 0.5 : -0.5)); this.scene.add(b); });
          this.occAdd(X, Z, 7.5);
        }
      });
    }

    // ------------------------------------------------------------ the EV hub
    buildHub() {
      const mt = this.mat, H = [wx(M.hub.pos), wz(M.hub.pos)];
      this.hubW = H;
      const g = new THREE.Group(); g.position.set(H[0], 0, H[1]);
      const B = (w, h, d) => new THREE.BoxGeometry(w, h, d);
      g.add(this.mesh(B(10.4, 0.22, 6.6), mt.tealGlow, 0, 0.2, 0, { receive: true }));
      g.add(this.mesh(B(10, 0.3, 6.2), mt.concrete, 0, 0.32, 0, { receive: true }));
      // bay markings
      const lineM = new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.5 });
      for (let i = 0; i <= 5; i++) {
        const x = -3.0 + i * 1.2;
        [-0.8, 0.8].forEach((z) => g.add(this.mesh(B(0.06, 0.02, 1.25), lineM, x, 0.48, z, { noShadow: true })));
      }
      // charging posts, ring coloured by scooter status
      this.posts = [];
      for (let i = 0; i < 10; i++) {
        const bp = M.bayPos(i), x = wx(bp) - H[0], z = wz(bp) - H[1];
        const zPost = z + (z < 0 ? -0.95 : 0.95);
        g.add(this.mesh(B(0.28, 1.15, 0.24), mt.white, x, 1.0, zPost));
        const ringM = new THREE.MeshStandardMaterial({ color: '#1aa179', emissive: '#1aa179', emissiveIntensity: 1.8 });
        const ring = this.mesh(B(0.3, 0.08, 0.26), ringM, x, 1.45, zPost, { noShadow: true });
        g.add(ring);
        this.posts.push({ ring, mat: ringM });
      }
      // canopy with solar roof
      [[-4.6, -2.9], [4.6, -2.9], [-4.6, 2.9], [4.6, 2.9]].forEach(([x, z]) => g.add(this.mesh(new THREE.CylinderGeometry(0.13, 0.13, 3.8, 8), mt.white, x, 2.3, z)));
      g.add(this.mesh(B(10.4, 0.22, 6.8), mt.white, 0, 4.25, 0));
      const solarTex = canvasTex(256, 128, (c, w, h) => { c.fillStyle = '#132a52'; c.fillRect(0, 0, w, h); c.strokeStyle = '#5b7fb8'; c.lineWidth = 2; for (let x = 0; x <= w; x += 32) { c.beginPath(); c.moveTo(x, 0); c.lineTo(x, h); c.stroke(); } for (let y = 0; y <= h; y += 32) { c.beginPath(); c.moveTo(0, y); c.lineTo(w, y); c.stroke(); } });
      g.add(this.mesh(B(9.8, 0.06, 6.2), new THREE.MeshStandardMaterial({ map: solarTex, roughness: 0.25, metalness: 0.5 }), 0, 4.39, 0, { noShadow: true }));
      const strip = new THREE.MeshStandardMaterial({ color: '#ffffff', emissive: '#e8fffb', emissiveIntensity: 0.2 });
      this.mat.night.push([strip, 0.1, 2.0]);
      g.add(this.mesh(B(9.4, 0.05, 0.25), strip, 0, 4.12, -1.5, { noShadow: true }));
      g.add(this.mesh(B(9.4, 0.05, 0.25), strip, 0, 4.12, 1.5, { noShadow: true }));
      // sign
      const signTex = canvasTex(512, 96, (c, w, h) => {
        const gr = c.createLinearGradient(0, 0, w, 0); gr.addColorStop(0, '#0b7a6b'); gr.addColorStop(1, '#15b39c');
        c.fillStyle = gr; rrect(c, 0, 0, w, h, 18); c.fill();
        c.fillStyle = '#fff'; c.font = '900 56px system-ui, sans-serif'; c.textAlign = 'center'; c.textBaseline = 'middle';
        c.fillText('⚡ WANGOZ.EV  HUB', w / 2, h / 2 + 3);
      });
      const signM = new THREE.MeshStandardMaterial({ map: signTex, emissive: '#ffffff', emissiveMap: signTex, emissiveIntensity: 0.5 });
      this.mat.night.push([signM, 0.45, 1.6]);
      const sign = this.mesh(new THREE.PlaneGeometry(7.2, 1.35), signM, 0, 5.15, 3.25, { noShadow: true });
      g.add(sign);
      const signBack = this.mesh(B(7.4, 1.5, 0.12), mt.dark, 0, 5.15, 3.17);
      g.add(signBack);
      // staff kiosk + staff
      g.add(this.mesh(B(1.8, 1.8, 1.6), mt.cream, -6.4, 0.95, 0.6));
      g.add(this.mesh(B(2.0, 0.16, 1.8), mt.teal, -6.4, 1.92, 0.6));
      g.add(this.mesh(B(1.0, 0.6, 0.05), mt.glass, -6.4, 1.15, 1.42, { noShadow: true }));
      const staff = this.makeRiderBody('#ffffff', false); staff.position.set(-5.2, 0.35, 1.7); staff.rotation.y = 0.4; g.add(staff);
      this.scene.add(g);
      this.hubGroup = g;
      this.occAdd(H[0], H[1], 9.5);
      // geofence pulse ring
      this.geo = new THREE.Mesh(new THREE.RingGeometry(7.6, 8.0, 64), new THREE.MeshBasicMaterial({ color: '#19e6c8', transparent: true, opacity: 0.5, depthWrite: false, blending: THREE.AdditiveBlending }));
      this.geo.rotation.x = -Math.PI / 2; this.geo.position.set(H[0], 0.55, H[1]); this.scene.add(this.geo);
      // 3 km circle (§1.3), dashed
      const dg = new Geo(), tc = new THREE.Color('#0f9d8a');
      for (let k = 0; k < 160; k += 2) {
        const a0 = (k / 160) * Math.PI * 2, a1 = ((k + 1) / 160) * Math.PI * 2, r0 = 299, r1 = 301.5;
        dg.quad([H[0] + Math.cos(a0) * r0, H[1] + Math.sin(a0) * r0], [H[0] + Math.cos(a1) * r0, H[1] + Math.sin(a1) * r0], [H[0] + Math.cos(a1) * r1, H[1] + Math.sin(a1) * r1], [H[0] + Math.cos(a0) * r1, H[1] + Math.sin(a0) * r1], 0.6, tc);
      }
      this.ring3 = new THREE.Mesh(dg.build(), new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.55, depthWrite: false, side: THREE.DoubleSide }));
      this.scene.add(this.ring3);
    }

    // ------------------------------------------------------------ buildings
    buildBuildings() {
      const r = rng(2026), mt = this.mat;
      const items = [];
      const tryPlace = (x, z, w, d, yaw, inTown) => {
        const rad = Math.max(w, d) * 0.62;
        if (!this.roadClear(x, z, rad + 0.25)) return false;
        if (!this.occFree(x, z, rad)) return false;
        if (this.hillHeight(x, z) > 0.2) return false;
        let floors;
        if (inTown) { const q = r(); floors = q < 0.08 ? 4 + Math.floor(r() * 2) : q < 0.45 ? 2 : q < 0.8 ? 3 : 1; }
        else floors = r() < 0.75 ? 1 : 2;
        const sloped = !inTown && r() < 0.55;
        items.push({ x, z, w, d, yaw, floors, sloped, col: PALETTE[Math.floor(r() * PALETTE.length)], tank: !sloped && r() < 0.45 });
        this.occAdd(x, z, rad);
        return true;
      };
      const all = M.roads.map((rd) => ({ pts: rd.pts, hw: ROAD[rd.kind].w / 2 }));
      all.forEach((rd) => {
        for (let k = 1; k < rd.pts.length; k++) {
          const A = rd.pts[k - 1], Bp = rd.pts[k];
          const ax = wx(A), az = wz(A), bx = wx(Bp), bz = wz(Bp);
          const L = Math.hypot(bx - ax, bz - az); if (L < 2) continue;
          const ux = (bx - ax) / L, uz = (bz - az) / L, nx = -uz, nz = ux, yaw = Math.atan2(ux, uz);
          for (let s = 1.5; s < L - 1.5; s += 2.8 + r() * 1.8) {
            const px = ax + ux * s, pz = az + uz * s;
            const inTown = pointInPoly(px / K, -pz / K, M.townArea);
            const dHub = Math.hypot(px - this.hubW[0], pz - this.hubW[1]);
            const densityFar = Math.exp(-Math.hypot(px, pz) / 260);
            for (const side of [-1, 1]) {
              let off = rd.hw + 0.9;
              const rows = inTown ? 2 : 1;
              for (let row = 0; row < rows; row++) {
                const p = inTown ? [0.8, 0.4][row] * (rd.hw > 1.2 ? 1 : 0.75) : 0.08 + densityFar * 0.35;
                const w = 1.5 + r() * 1.6, d = 1.5 + r() * 1.5;
                off += d / 2;
                if (r() < p && dHub > 11) tryPlace(px + nx * side * off, pz + nz * side * off, w, d, yaw, inTown);
                off += d / 2 + 0.5 + r() * 0.6;
              }
            }
          }
        }
      });
      // scattered village houses near areas
      M.areas.forEach((a) => {
        const yaw0 = r() * Math.PI;
        for (let i = 0; i < 5; i++) {
          const x = wx(a.pos) + (r() - 0.5) * 26, z = wz(a.pos) + (r() - 0.5) * 26;
          tryPlace(x, z, 1.4 + r() * 1.2, 1.4 + r() * 1.2, yaw0 + (r() < 0.5 ? 0 : Math.PI / 2), pointInPoly(x / K, -z / K, M.townArea));
        }
      });
      this.buildingCount = items.length;

      // window textures: one floor, two windows
      const winTex = canvasTex(128, 64, (c, w, h) => {
        c.fillStyle = '#ffffff'; c.fillRect(0, 0, w, h);
        c.fillStyle = 'rgba(0,0,0,0.06)'; c.fillRect(0, h - 6, w, 6);
        c.fillStyle = '#5d7387';
        [18, 74].forEach((x) => { c.fillRect(x, 16, 36, 30); });
      });
      winTex.wrapS = winTex.wrapT = THREE.RepeatWrapping;
      const emTex = canvasTex(128, 64, (c, w, h) => { c.fillStyle = '#000'; c.fillRect(0, 0, w, h); c.fillStyle = '#ffd38a'; c.fillRect(18, 16, 36, 30); c.fillStyle = '#ffc56a'; c.fillRect(74, 16, 36, 30); });
      emTex.wrapS = emTex.wrapT = THREE.RepeatWrapping;
      const sideM = new THREE.MeshStandardMaterial({ map: winTex, emissiveMap: emTex, emissive: '#ffb860', emissiveIntensity: 0, roughness: 0.85 });
      const topM = new THREE.MeshStandardMaterial({ color: '#e9e4da', roughness: 0.9 });
      this.mat.night.push([sideM, 0, 0.55]);
      const FLOOR = 1.35;
      const byFloors = {};
      items.forEach((b) => { (byFloors[b.floors] = byFloors[b.floors] || []).push(b); });
      const o = new THREE.Object3D(), col = new THREE.Color();
      Object.entries(byFloors).forEach(([f, list]) => {
        f = Number(f);
        const geo = new THREE.BoxGeometry(1, 1, 1);
        const uv = geo.attributes.uv;
        for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * 1, uv.getY(i) * f);
        const im = new THREE.InstancedMesh(geo, [sideM, sideM, topM, topM, sideM, sideM], list.length);
        list.forEach((b, i) => {
          o.position.set(b.x, (f * FLOOR) / 2 + 0.12, b.z); o.rotation.set(0, b.yaw, 0); o.scale.set(b.w, f * FLOOR, b.d); o.updateMatrix();
          im.setMatrixAt(i, o.matrix); im.setColorAt(i, col.set(b.col));
        });
        im.castShadow = im.receiveShadow = this.hq;
        this.scene.add(im);
      });
      // sloped roofs
      const sl = items.filter((b) => b.sloped);
      const prism = new THREE.BufferGeometry();
      prism.setAttribute('position', new THREE.Float32BufferAttribute([
        -0.55, 0, -0.55, 0.55, 0, -0.55, 0, 1, -0.55, -0.55, 0, 0.55, 0.55, 0, 0.55, 0, 1, 0.55,
      ], 3));
      prism.setIndex([0, 2, 1, 3, 4, 5, 0, 3, 5, 0, 5, 2, 1, 2, 5, 1, 5, 4, 0, 1, 4, 0, 4, 3]);
      prism.computeVertexNormals();
      const roofs = new THREE.InstancedMesh(prism, new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.9, flatShading: true }), Math.max(1, sl.length));
      const roofCols = ['#b5563a', '#a5482f', '#c2684a', '#8f3f2a', '#7d5a46'];
      sl.forEach((b, i) => {
        o.position.set(b.x, b.floors * FLOOR + 0.12, b.z); o.rotation.set(0, b.yaw, 0); o.scale.set(b.w, 0.9, b.d); o.updateMatrix();
        roofs.setMatrixAt(i, o.matrix); roofs.setColorAt(i, col.set(roofCols[i % roofCols.length]));
      });
      roofs.count = sl.length; roofs.castShadow = this.hq; this.scene.add(roofs);
      // rooftop water tanks (very Tamil Nadu)
      const tk = items.filter((b) => b.tank);
      const tanks = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.3, 0.3, 0.5, 10), new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.6 }), Math.max(1, tk.length));
      const tankCols = ['#1b1f24', '#1b1f24', '#2c5aa0', '#d9d4c7'];
      tk.forEach((b, i) => {
        o.position.set(b.x + b.w * 0.22, b.floors * FLOOR + 0.42, b.z - b.d * 0.2); o.rotation.set(0, 0, 0); o.scale.set(1, 1, 1); o.updateMatrix();
        tanks.setMatrixAt(i, o.matrix); tanks.setColorAt(i, col.set(tankCols[i % tankCols.length]));
      });
      tanks.count = tk.length; tanks.castShadow = this.hq; this.scene.add(tanks);
    }

    // ------------------------------------------------------------ trees
    buildTrees() {
      const r = rng(77), want = this.hq ? 2400 : 900;
      const round = [], palms = [];
      const place = (x, z, palm) => {
        if (!this.roadClear(x, z, 0.9) || !this.occFree(x, z, 0.7)) return;
        const y = this.hillHeight(x, z);
        (palm ? palms : round).push({ x, z, y, s: 0.75 + r() * 0.7 });
        this.occAdd(x, z, 0.55);
      };
      // avenue trees along main roads outside the town
      M.roads.filter((rd) => rd.kind !== 'minor').forEach((rd) => {
        for (let k = 1; k < rd.pts.length; k++) {
          const ax = wx(rd.pts[k - 1]), az = wz(rd.pts[k - 1]), bx = wx(rd.pts[k]), bz = wz(rd.pts[k]);
          const L = Math.hypot(bx - ax, bz - az), ux = (bx - ax) / L, uz = (bz - az) / L;
          for (let s = 2; s < L; s += 6 + r() * 4) {
            const px = ax + ux * s, pz = az + uz * s;
            if (pointInPoly(px / K, -pz / K, M.townArea)) continue;
            const off = ROAD[rd.kind].w / 2 + 1.6;
            [-1, 1].forEach((sd) => place(px - uz * sd * off, pz + ux * sd * off, r() < 0.35));
          }
        }
      });
      let guard = 0;
      while (round.length + palms.length < want && guard++ < want * 6) {
        const x = (-3.9 + r() * 7.8) * K, z = -(-3.5 + r() * 7.3) * K;
        const inTown = pointInPoly(x / K, -z / K, M.townArea);
        if (inTown && r() < 0.75) continue;
        // clusters: favour spots near fields edges using noise
        place(x, z, r() < 0.3);
      }
      this.hills.forEach((h) => { for (let i = 0; i < 26; i++) { const a = r() * Math.PI * 2, d = r() * h.r * 0.8; place(h.x + Math.cos(a) * d, h.z + Math.sin(a) * d, false); } });
      const o = new THREE.Object3D(), col = new THREE.Color();
      const trunkM = new THREE.MeshStandardMaterial({ color: '#6b4a2f', roughness: 1 });
      const leafM = new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.9, flatShading: true });
      const greens = ['#4f8f3a', '#5c9c43', '#3f7f35', '#6aa84f', '#78a845', '#2f6f3a'];
      const trunks = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.1, 0.14, 1, 6), trunkM, round.length + palms.length);
      const canopy = new THREE.InstancedMesh(new THREE.IcosahedronGeometry(1, 0), leafM, round.length);
      const crown = new THREE.InstancedMesh(new THREE.ConeGeometry(1.25, 0.55, 7, 1, true), new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.9, flatShading: true, side: THREE.DoubleSide }), Math.max(1, palms.length));
      let ti = 0;
      round.forEach((t, i) => {
        o.position.set(t.x, t.y + 0.5 * t.s, t.z); o.rotation.set(0, 0, 0); o.scale.set(t.s, t.s, t.s); o.updateMatrix(); trunks.setMatrixAt(ti++, o.matrix);
        o.position.set(t.x, t.y + 1.45 * t.s, t.z); o.rotation.set(r(), r() * 3, 0); o.scale.set(t.s * 1.05, t.s * 0.9, t.s * 1.05); o.updateMatrix(); canopy.setMatrixAt(i, o.matrix);
        canopy.setColorAt(i, col.set(greens[i % greens.length]));
      });
      palms.forEach((t, i) => {
        o.position.set(t.x, t.y + 1.5 * t.s, t.z); o.rotation.set((r() - 0.5) * 0.15, 0, (r() - 0.5) * 0.15); o.scale.set(t.s * 0.6, t.s * 3, t.s * 0.6); o.updateMatrix(); trunks.setMatrixAt(ti++, o.matrix);
        o.position.set(t.x, t.y + 3.05 * t.s, t.z); o.rotation.set(0, r() * 3, 0); o.scale.set(t.s, t.s, t.s); o.updateMatrix(); crown.setMatrixAt(i, o.matrix);
        crown.setColorAt(i, col.set(['#3d7d34', '#4e8c3b', '#5a9a42'][i % 3]));
      });
      crown.count = palms.length;
      [trunks, canopy, crown].forEach((m) => { m.castShadow = this.hq; m.receiveShadow = false; this.scene.add(m); });
    }

    // ------------------------------------------------------------ street lamps (glow at night)
    buildLamps() {
      const spots = [];
      M.roads.filter((rd) => rd.kind !== 'minor').forEach((rd) => {
        let side = 1;
        for (let k = 1; k < rd.pts.length; k++) {
          const ax = wx(rd.pts[k - 1]), az = wz(rd.pts[k - 1]), bx = wx(rd.pts[k]), bz = wz(rd.pts[k]);
          const L = Math.hypot(bx - ax, bz - az), ux = (bx - ax) / L, uz = (bz - az) / L;
          for (let s = 4; s < L; s += 13) {
            const px = ax + ux * s, pz = az + uz * s;
            if (Math.hypot(px, pz) > 330) continue;
            const off = ROAD[rd.kind].w / 2 + 0.45;
            spots.push({ x: px - uz * side * off, z: pz + ux * side * off, lx: px - uz * side * (off - 1.0), lz: pz + ux * side * (off - 1.0) });
            side = -side;
          }
        }
      });
      const o = new THREE.Object3D();
      const pole = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.05, 0.07, 2.6, 5), new THREE.MeshStandardMaterial({ color: '#6b7280', roughness: 0.6, metalness: 0.5 }), spots.length);
      this.lampHeadM = new THREE.MeshStandardMaterial({ color: '#fff7e0', emissive: '#ffd27a', emissiveIntensity: 0.2 });
      this.mat.night.push([this.lampHeadM, 0.15, 2.4]);
      const head = new THREE.InstancedMesh(new THREE.BoxGeometry(0.5, 0.12, 0.26), this.lampHeadM, spots.length);
      this.poolM = new THREE.MeshBasicMaterial({ color: '#ffcf7a', transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false });
      const pools = new THREE.InstancedMesh(new THREE.CircleGeometry(2.2, 16), this.poolM, spots.length);
      spots.forEach((s, i) => {
        o.position.set(s.x, 1.3, s.z); o.rotation.set(0, 0, 0); o.scale.set(1, 1, 1); o.updateMatrix(); pole.setMatrixAt(i, o.matrix);
        o.position.set((s.x + s.lx) / 2, 2.6, (s.z + s.lz) / 2); o.rotation.set(0, Math.atan2(s.lx - s.x, s.lz - s.z) + Math.PI / 2, 0); o.updateMatrix(); head.setMatrixAt(i, o.matrix);
        o.position.set(s.lx, 0.5, s.lz); o.rotation.set(-Math.PI / 2, 0, 0); o.updateMatrix(); pools.setMatrixAt(i, o.matrix);
      });
      pole.castShadow = this.hq;
      this.scene.add(pole, head, pools);
    }

    // ------------------------------------------------------------ restaurants
    buildRestaurants() {
      const mt = this.mat;
      const awnTex = canvasTex(64, 16, (c, w, h) => { for (let i = 0; i < 8; i++) { c.fillStyle = i % 2 ? '#ffffff' : '#e8571e'; c.fillRect(i * 8, 0, 8, h); } });
      const awnM = new THREE.MeshStandardMaterial({ map: awnTex, roughness: 0.8 });
      this.restSprites = [];
      M.restaurants.forEach((rs, i) => {
        const X = wx(rs.pos), Z = wz(rs.pos);
        const g = new THREE.Group(); g.position.set(X + 1.4, 0, Z); g.rotation.y = (i * 1.3) % Math.PI;
        g.add(this.mesh(new THREE.BoxGeometry(2.4, 1.9, 1.8), new THREE.MeshStandardMaterial({ color: ['#fbe3c8', '#ffe9a8', '#f6d0c4'][i % 3], roughness: 0.8 }), 0, 0.95, 0));
        g.add(this.mesh(new THREE.BoxGeometry(2.6, 0.08, 0.9), awnM, 0, 1.55, 1.25, { rx: 0.35 }));
        g.add(this.mesh(new THREE.BoxGeometry(1.6, 0.8, 0.05), mt.glass, 0, 0.9, 0.92, { noShadow: true }));
        g.add(this.mesh(new THREE.BoxGeometry(2.2, 0.45, 0.08), new THREE.MeshStandardMaterial({ color: '#e8571e', emissive: '#ff6a1f', emissiveIntensity: 0.4 }), 0, 2.15, 0.9));
        this.scene.add(g);
        const sp = this.iconSprite('🍴', '#ef7d22', 0.028);
        sp.position.set(X + 1.4, 4.2, Z); this.scene.add(sp);
        this.restSprites.push(sp);
      });
    }

    iconSprite(icon, bg, scale) {
      const key = 'icon|' + icon + bg;
      let tex = this.texCache.get(key);
      if (!tex) {
        tex = canvasTex(96, 120, (c) => {
          c.fillStyle = 'rgba(0,0,0,0.25)'; c.beginPath(); c.ellipse(48, 112, 16, 5, 0, 0, Math.PI * 2); c.fill();
          c.fillStyle = bg; c.beginPath(); c.arc(48, 44, 38, 0, Math.PI * 2); c.fill();
          c.beginPath(); c.moveTo(30, 72); c.lineTo(48, 104); c.lineTo(66, 72); c.fill();
          c.strokeStyle = '#fff'; c.lineWidth = 6; c.beginPath(); c.arc(48, 44, 38, 0, Math.PI * 2); c.stroke();
          c.font = '40px system-ui, "Segoe UI Emoji", sans-serif'; c.textAlign = 'center'; c.textBaseline = 'middle'; c.fillStyle = '#fff'; c.fillText(icon, 48, 46);
        });
        this.texCache.set(key, tex);
      }
      const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, sizeAttenuation: false, depthTest: false, transparent: true }));
      sp.center.set(0.5, 0); sp.scale.set(scale * 0.8, scale, 1); sp.renderOrder = 5;
      return sp;
    }

    textSprite(text, o) {
      o = o || {};
      const key = 'txt|' + text + JSON.stringify(o);
      let entry = this.texCache.get(key);
      if (!entry) {
        const font = `${o.weight || 700} ${o.size || 34}px system-ui, "Segoe UI", sans-serif`;
        const mc = document.createElement('canvas').getContext('2d'); mc.font = font;
        const tw = Math.ceil(mc.measureText(text).width), pad = o.bg ? 22 : 8, w = tw + pad * 2, h = (o.size || 34) + (o.bg ? 26 : 14);
        const tex = canvasTex(w, h, (c) => {
          if (o.bg) { c.fillStyle = o.bg; rrect(c, 2, 2, w - 4, h - 4, h / 2 - 2); c.fill(); if (o.border) { c.strokeStyle = o.border; c.lineWidth = 4; c.stroke(); } }
          c.font = font; c.textAlign = 'center'; c.textBaseline = 'middle';
          if (!o.bg) { c.lineWidth = 7; c.strokeStyle = o.halo || 'rgba(255,255,255,0.9)'; c.strokeText(text, w / 2, h / 2 + 1); }
          c.fillStyle = o.color || '#1b2230'; c.fillText(text, w / 2, h / 2 + 1);
        });
        entry = { tex, aspect: w / h };
        this.texCache.set(key, entry);
      }
      const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: entry.tex, sizeAttenuation: !!o.world, depthTest: !!o.depth, transparent: true }));
      const s = o.scale || 0.028;
      sp.scale.set(s * entry.aspect, s, 1);
      sp.userData.aspect = entry.aspect;
      sp.renderOrder = 6;
      return sp;
    }

    buildLabels() {
      this.labels = [];
      M.areas.forEach((a) => {
        const sp = this.textSprite(a.name, { size: 30, weight: 600, color: '#4b4436', scale: 0.022 });
        sp.position.set(wx(a.pos), 3, wz(a.pos)); this.scene.add(sp);
        this.labels.push({ sp, near: 260 });
      });
      M.landmarks.forEach((l) => {
        const sp = this.textSprite(l.name, { size: 32, weight: 800, color: '#5b3d1e', scale: 0.026 });
        sp.position.set(wx(l.pos), l.kind === 'fort' ? 15 : 8, wz(l.pos)); this.scene.add(sp);
        this.labels.push({ sp, near: 700 });
      });
      M.restaurants.forEach((rs, i) => {
        const sp = this.textSprite(rs.name, { size: 28, weight: 700, color: '#9a3d0b', scale: 0.02 });
        sp.center.set(0.5, -1.6); sp.position.set(wx(rs.pos) + 1.4, 4.2, wz(rs.pos)); this.scene.add(sp);
        this.labels.push({ sp, near: 140 });
      });
      const hubL = this.textSprite('⚡ EV HUB', { size: 40, weight: 900, color: '#ffffff', bg: '#0b7a6b', border: '#ffffff', scale: 0.036 });
      hubL.center.set(0.5, 0); hubL.position.set(this.hubW[0], 7.2, this.hubW[1]); this.scene.add(hubL);
      this.hubLabel = hubL;
      const ringL = this.textSprite('3 km from hub', { size: 30, weight: 700, color: '#0b7a6b', scale: 0.022 });
      ringL.position.set(this.hubW[0] + 212, 2, this.hubW[1] - 212); this.scene.add(ringL);
      this.labels.push({ sp: ringL, near: 1600, far: 150 });
    }

    // ------------------------------------------------------------ ambient traffic
    buildTraffic() {
      const r = rng(4242), n = this.hq ? 34 : 14;
      this.npcs = [];
      const nodes = M.graph.nodes.filter((nd) => Math.hypot(nd.p[0], nd.p[1]) < 3.2);
      for (let i = 0; i < n; i++) {
        const kind = i % 7 === 0 ? 'bus' : i % 3 === 0 ? 'auto' : i % 3 === 1 ? 'bike' : 'car';
        const obj = kind === 'bus' ? this.makeBus() : kind === 'auto' ? this.makeAuto() : kind === 'bike' ? this.makeTwoWheeler('bike', HELMETS[i % HELMETS.length], true) : this.makeCar(['#e5e7eb', '#9ca3af', '#1f2937', '#b91c1c', '#1d4ed8', '#f8fafc', '#065f46'][i % 7]);
        if (kind === 'bike') { obj.children.forEach((c) => { if (c.material === this.mat.maroon) c.material = new THREE.MeshStandardMaterial({ color: ['#374151', '#7f1d1d', '#1e3a8a', '#111827'][i % 4], roughness: 0.4, metalness: 0.3 }); }); }
        const start = nodes[Math.floor(r() * nodes.length)];
        const npc = { obj, kind, pos: start.p.slice(), path: null, d: 0, speed: (kind === 'bus' ? 3.2 : kind === 'auto' ? 3.6 : 4.4 + r() * 1.6) / K, r, nodes, yaw: 0 };
        this.newNpcRoute(npc);
        npc.d = r() * npc.path.km;
        this.scene.add(obj);
        this.npcs.push(npc);
      }
    }

    newNpcRoute(n) {
      const to = n.nodes[Math.floor(n.r() * n.nodes.length)];
      const rt = M.route(n.pos, to.id);
      n.path = rt.km > 0.2 ? rt : M.route(n.pos, n.nodes[0].id);
      n.d = 0;
    }

    // ------------------------------------------------------------ fx
    buildFx() {
      const chev = canvasTex(64, 32, (c, w, h) => { c.clearRect(0, 0, w, h); c.fillStyle = '#ffffff'; c.beginPath(); c.moveTo(8, 4); c.lineTo(30, 16); c.lineTo(8, 28); c.lineTo(18, 16); c.fill(); c.beginPath(); c.moveTo(36, 4); c.lineTo(58, 16); c.lineTo(36, 28); c.lineTo(46, 16); c.fill(); });
      chev.wrapS = THREE.RepeatWrapping;
      this.routeTex = chev;
      this.routeMat = new THREE.MeshBasicMaterial({ map: chev, color: '#19e6c8', transparent: true, opacity: 0.95, depthWrite: false });
      this.routeUnder = new THREE.MeshBasicMaterial({ color: '#0b7a6b', transparent: true, opacity: 0.35, depthWrite: false });
      this.routeMesh = null;
      this.destMarker = new THREE.Mesh(new THREE.RingGeometry(1.1, 1.6, 32), new THREE.MeshBasicMaterial({ color: '#19e6c8', transparent: true, opacity: 0.9, depthWrite: false, side: THREE.DoubleSide }));
      this.destMarker.rotation.x = -Math.PI / 2; this.destMarker.visible = false; this.scene.add(this.destMarker);
      this.selRing = new THREE.Mesh(new THREE.RingGeometry(1.7, 2.1, 40), new THREE.MeshBasicMaterial({ color: '#ffffff', transparent: true, opacity: 0.9, depthWrite: false }));
      this.selRing.rotation.x = -Math.PI / 2; this.selRing.visible = false; this.scene.add(this.selRing);
      this.custSprites = [];
    }

    // ------------------------------------------------------------ input
    bind() {
      const cv = this.cv;
      let down = null;
      cv.addEventListener('pointerdown', (e) => {
        down = { x: e.clientX, y: e.clientY, t: performance.now(), b: e.button };
        if (e.button === 0) this.userPanned = false;
      });
      cv.addEventListener('pointermove', (e) => {
        if (down && Math.hypot(e.clientX - down.x, e.clientY - down.y) > 6 && down.b === 0) { this.userPanned = true; this.follow = false; this.fly = null; }
      });
      cv.addEventListener('pointerup', (e) => {
        if (down && Math.hypot(e.clientX - down.x, e.clientY - down.y) < 6 && performance.now() - down.t < 500) {
          const rect = cv.getBoundingClientRect();
          this.tap(e.clientX - rect.left, e.clientY - rect.top);
        }
        down = null;
      });
      cv.addEventListener('wheel', () => { this.fly = null; }, { passive: true });
      cv.addEventListener('contextmenu', (e) => e.preventDefault());
      this.onResize = () => this.resize();
      window.addEventListener('resize', this.onResize);
    }

    toScreen(v) {
      const p = v.clone().project(this.camera);
      if (p.z > 1) return null;
      return [(p.x + 1) / 2 * this.w, (1 - p.y) / 2 * this.h];
    }

    tap(sx, sy) {
      if (!this.sim) return;
      let best = null, bd = 30;
      for (const r of this.sim.riders) {
        const o = this.riderObjs.get(r.id);
        if (!o || !o.pin.visible) continue;
        const wp = new THREE.Vector3(); o.pin.getWorldPosition(wp);
        const s = this.toScreen(wp);
        if (!s) continue;
        const d = Math.hypot(s[0] - sx, s[1] - sy - 22);
        if (d < bd) { bd = d; best = r; }
      }
      if (!best) {
        const hs = this.toScreen(new THREE.Vector3(this.hubW[0], 3, this.hubW[1]));
        if (hs && Math.hypot(hs[0] - sx, hs[1] - sy) < 46) { if (this.onSelect) this.onSelect('HUB'); this.flyTo([this.hubW[0], this.hubW[1]], 38); return; }
      }
      if (this.onSelect) this.onSelect(best ? best.id : null);
    }

    resize() {
      const w = this.cv.clientWidth || 600, h = this.cv.clientHeight || 400;
      this.w = w; this.h = h;
      this.renderer.setSize(w, h, false);
      this.camera.aspect = w / h; this.camera.updateProjectionMatrix();
      if (this.composer) { this.composer.setSize(w, h); this.bloom.setSize(w, h); }
    }

    fit() {
      this.follow = false;
      this.flyTo([5, -30], null, new THREE.Vector3(5, 560, 440));
    }

    flyTo(xz, dist, camPos) {
      const C = this.controls, cam = this.camera;
      const toT = new THREE.Vector3(xz[0], 0, xz[1]);
      let toP;
      if (camPos) toP = camPos;
      else {
        const dir = cam.position.clone().sub(C.target);
        const hor = Math.hypot(dir.x, dir.z) || 1;
        const pol = 0.95; // ~54° from vertical
        dir.set(dir.x / hor * Math.sin(pol), Math.cos(pol), dir.z / hor * Math.sin(pol)).multiplyScalar(dist);
        toP = toT.clone().add(dir);
      }
      this.fly = { t0: performance.now(), dur: 900, fT: C.target.clone(), fP: cam.position.clone(), toT, toP };
    }

    setSim(sim) {
      this.sim = sim;
      this.lastLog = sim ? sim.log.length : 0;
      this.riderObjs.forEach((o) => this.scene.remove(o.root));
      this.riderObjs.clear();
      this.scooterObjs.forEach((o) => this.scene.remove(o.root));
      this.scooterObjs.clear();
      this.popups.forEach((p) => this.scene.remove(p.sp)); this.popups = []; this.popQ = [];
      this.custSprites.forEach((s) => this.scene.remove(s)); this.custSprites = [];
      if (this.routeMesh) { this.scene.remove(this.routeMesh); this.routeMesh = null; this.routeKey = null; }
      this.prevSelected = undefined;
    }

    // ------------------------------------------------------------ per-entity objects
    riderObj(r, i) {
      let o = this.riderObjs.get(r.id);
      if (o) return o;
      const helmet = HELMETS[(r.color !== undefined ? r.color : i) % HELMETS.length];
      const root3 = new THREE.Group();
      const ev = this.makeTwoWheeler('ev', helmet, true);
      const evParked = this.makeTwoWheeler('ev', helmet, false);
      const bike = this.makeTwoWheeler('bike', helmet, true);
      const auto = this.makeAuto();
      const person = this.makeRiderBody(helmet, false);
      const veh = new THREE.Group(); [ev, evParked, bike, auto, person].forEach((m) => { m.visible = false; veh.add(m); });
      root3.add(veh);
      const ring = new THREE.Mesh(new THREE.RingGeometry(0.95, 1.3, 32), new THREE.MeshBasicMaterial({ color: '#0f9d8a', transparent: true, opacity: 0.9, depthWrite: false }));
      ring.rotation.x = -Math.PI / 2; ring.position.y = 0.52; root3.add(ring);
      const beam = new THREE.Mesh(new THREE.CylinderGeometry(0.45, 0.45, 40, 12, 1, true), new THREE.MeshBasicMaterial({ color: '#ff3b3b', transparent: true, opacity: 0.25, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide }));
      beam.position.y = 20; beam.visible = false; root3.add(beam);
      const beamG = new THREE.Mesh(new THREE.ConeGeometry(1.1, 3.2, 3, 1, true), new THREE.MeshBasicMaterial({ color: '#fff3c4', transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide }));
      beamG.rotation.x = -Math.PI / 2; beamG.position.set(0, 0.55, 2.3); beamG.scale.set(1, 1, 0.12); veh.add(beamG);
      const pin = new THREE.Sprite(new THREE.SpriteMaterial({ sizeAttenuation: false, depthTest: false, transparent: true }));
      pin.center.set(0.5, 0); pin.renderOrder = 10; root3.add(pin);
      this.scene.add(root3);
      o = { root: root3, veh, ev, evParked, bike, auto, person, ring, beam, beamG, pin, yaw: 0, prev: null, pinKey: null, mode: null, roll: 0 };
      this.riderObjs.set(r.id, o);
      return o;
    }

    pinTexture(seg, initials, onEv, sel, faded) {
      const key = `pin|${seg}|${initials}|${onEv}|${sel}|${faded}`;
      let t = this.texCache.get(key);
      if (t) return t;
      const col = this.SEG[seg] || '#888';
      t = canvasTex(128, 168, (c) => {
        c.globalAlpha = faded ? 0.7 : 1;
        c.fillStyle = 'rgba(0,0,0,0.28)'; c.beginPath(); c.ellipse(64, 160, 18, 6, 0, 0, Math.PI * 2); c.fill();
        if (sel) { c.fillStyle = 'rgba(255,255,255,0.35)'; c.beginPath(); c.arc(64, 58, 60, 0, Math.PI * 2); c.fill(); }
        c.fillStyle = col; c.beginPath(); c.arc(64, 58, 48, 0, Math.PI * 2); c.fill();
        c.beginPath(); c.moveTo(40, 94); c.lineTo(64, 150); c.lineTo(88, 94); c.fill();
        c.lineWidth = 8; c.strokeStyle = '#fff'; c.beginPath(); c.arc(64, 58, 48, 0, Math.PI * 2); c.stroke();
        c.fillStyle = '#fff'; c.font = '900 40px system-ui, sans-serif'; c.textAlign = 'center'; c.textBaseline = 'middle'; c.fillText(initials, 64, 60);
        if (onEv) {
          c.fillStyle = '#fde047'; c.strokeStyle = '#1f2937'; c.lineWidth = 3;
          c.beginPath(); c.arc(104, 20, 18, 0, Math.PI * 2); c.fill(); c.stroke();
          c.fillStyle = '#1f2937'; c.beginPath(); c.moveTo(107, 6); c.lineTo(96, 23); c.lineTo(104, 23); c.lineTo(100, 35); c.lineTo(112, 17); c.lineTo(104, 17); c.closePath(); c.fill();
        }
      });
      this.texCache.set(key, t);
      return t;
    }

    modeOf(r) {
      const a = r.activity;
      if (r.vehicle === 'ev') {
        if (a === 'BREAK' || a === 'LINGER') return 'evParked';
        if (a === 'AT_HUB' || a === 'END_PENDING' || a === 'KEY_ISSUE') return 'evParked';
        return 'ev';
      }
      if (r.vehicle === 'own') return a === 'HOME' ? 'hidden' : 'bike';
      if (['COMMUTE_HUB', 'WALK_HOME', 'TO_HUB_AFTER_BREAKDOWN'].includes(a)) return 'auto';
      if (['AT_HUB', 'KEY_ISSUE', 'END_PENDING', 'STRANDED'].includes(a)) return 'person';
      return 'hidden';
    }

    // ------------------------------------------------------------ per-frame
    draw() {
      const dt = Math.min(0.1, this.clock.getDelta());
      const now = performance.now();
      const C = this.controls, cam = this.camera;
      if (this.fly) {
        const u = clamp((now - this.fly.t0) / this.fly.dur, 0, 1), e = u < 0.5 ? 4 * u * u * u : 1 - Math.pow(-2 * u + 2, 3) / 2;
        C.target.lerpVectors(this.fly.fT, this.fly.toT, e);
        cam.position.lerpVectors(this.fly.fP, this.fly.toP, e);
        if (u >= 1) this.fly = null;
      }
      const sim = this.sim;
      if (sim) this.syncWorld(sim, dt, now);
      this.syncTraffic(dt);
      C.update();
      this.environment(sim ? sim.t : 12 * 60, now);
      this.sky.position.copy(cam.position);
      this.stars.position.copy(cam.position);
      if (this.composer) this.composer.render(dt); else this.renderer.render(this.scene, cam);
    }

    environment(tMin, now) {
      const t = ((tMin % 1440) + 1440) % 1440;
      const f = (t - 360) / (1110 - 360);
      const elev = Math.sin(Math.PI * clamp(f, -0.25, 1.25));
      const night = clamp((0.16 - elev) / 0.36, 0, 1);
      const dusk = clamp(1 - Math.abs(elev - 0.08) / 0.3, 0, 1) * (1 - night * 0.6);
      this.night = night;
      const C = this.controls, cam = this.camera;
      const dist = cam.position.distanceTo(C.target);
      // sun
      const az = Math.PI * clamp(f, 0, 1);
      const dir = new THREE.Vector3(Math.cos(az), Math.max(0.08, elev) * 1.25 + 0.05, 0.5).normalize();
      const half = clamp(dist * 0.75, 40, 460);
      const sh = this.sun.shadow.camera;
      sh.left = -half; sh.right = half; sh.top = half; sh.bottom = -half; sh.near = 10; sh.far = 2400; sh.updateProjectionMatrix();
      this.sun.position.copy(C.target).addScaledVector(dir, 900);
      this.sun.target.position.copy(C.target);
      this.sun.intensity = 2.7 * (1 - night) * (0.55 + 0.45 * clamp(elev * 2, 0, 1));
      this.sun.color.set('#fff3e0').lerp(new THREE.Color('#ff9d5c'), dusk * 0.8);
      this.moon.intensity = 0.55 * night;
      this.hemi.intensity = 1.0 - night * 0.62;
      this.hemi.color.set('#cfe8ff').lerp(new THREE.Color('#ffc59a'), dusk * 0.4).lerp(new THREE.Color('#3a4f86'), night);
      this.hemi.groundColor.set('#a89a74').lerp(new THREE.Color('#141a24'), night);
      // sky
      const top = new THREE.Color('#3f8fe0').lerp(new THREE.Color('#2b3f7a'), dusk * 0.7).lerp(new THREE.Color('#040914'), night);
      const hor = new THREE.Color('#cfe8f5').lerp(new THREE.Color('#f7a463'), dusk).lerp(new THREE.Color('#14223f'), night);
      this.skyU.top.value.copy(top); this.skyU.horizon.value.copy(hor);
      this.skyU.bottom.value.copy(new THREE.Color('#b9c79a').lerp(new THREE.Color('#0b0f16'), night));
      this.scene.fog.color.copy(hor);
      this.scene.fog.near = dist * 1.1 + 200; this.scene.fog.far = dist * 4 + 900;
      this.stars.material.opacity = night * 0.9;
      // emissive night lights
      this.mat.night.forEach(([m, d, n]) => { m.emissiveIntensity = d + (n - d) * night; });
      this.poolM.opacity = night * 0.22;
      this.waterMat.emissiveIntensity = 0.25 + night * 0.15;
      this.renderer.toneMappingExposure = 1.05 - night * 0.2;
      if (this.bloom) { this.bloom.strength = 0.12 + night * 0.4; this.bloom.radius = 0.35; this.bloom.threshold = 0.92 - night * 0.12; }
      // geofence pulse
      const pulse = 0.5 + 0.5 * Math.sin(now / 420);
      this.geo.material.opacity = 0.25 + 0.45 * pulse;
      this.geo.scale.setScalar(1 + 0.04 * pulse);
      // labels by distance
      this.labels.forEach((l) => {
        const op = l.far ? clamp((dist - l.far) / 100, 0, 1) : clamp((l.near - dist) / (l.near * 0.35), 0, 1);
        l.sp.visible = op > 0.02; l.sp.material.opacity = op;
      });
      this.restSprites.forEach((s) => { s.visible = dist < 900; });
      this.ring3.material.opacity = clamp(dist / 600, 0.15, 0.6);
    }

    syncTraffic(dt) {
      this.npcs.forEach((n) => {
        n.d += n.speed * dt * 60;
        if (n.d >= n.path.km) { n.pos = n.path.pts[n.path.pts.length - 1].slice(); this.newNpcRoute(n); }
        const p = M.pointAt(n.path, n.d), q = M.pointAt(n.path, Math.min(n.path.km, n.d + 0.01));
        const dx = wx(q) - wx(p), dz = wz(q) - wz(p), L = Math.hypot(dx, dz);
        if (L > 1e-4) n.yaw = lerpAngle(n.yaw, Math.atan2(dx, dz), 0.25);
        const lane = n.kind === 'bus' ? 0.8 : 0.65;
        const ox = Math.cos(n.yaw) * lane, oz = -Math.sin(n.yaw) * lane; // keep left (India)
        n.obj.position.set(wx(p) + ox, 0.38, wz(p) + oz);
        n.obj.rotation.y = n.yaw;
        if (n.obj.userData.wheels) n.obj.userData.wheels.forEach((w) => { w.rotation.x += n.speed * dt * 60 * K / 0.25; });
      });
      // train shuttles along the line
      const tr = this.rail;
      this.trainS += this.trainDir * dt * 9;
      if (this.trainS > tr.L - 5) this.trainDir = -1;
      if (this.trainS < 25) this.trainDir = 1;
      this.cars.forEach((c, i) => {
        const p = this.railAt(this.trainS - this.trainDir * i * 3.5);
        c.position.set(p.x, 0.25, p.z); c.rotation.y = p.yaw;
      });
    }

    syncWorld(sim, dt, now) {
      const night = this.night || 0;
      const cam = this.camera, C = this.controls;
      const dist = cam.position.distanceTo(C.target);
      // scooters at the hub / waiting for rescue
      const bayStatus = {};
      sim.scooters.forEach((s, i) => {
        let o = this.scooterObjs.get(s.id);
        if (!o) {
          const m = this.makeTwoWheeler('ev', '#ffffff', false);
          const ring = new THREE.Mesh(new THREE.RingGeometry(0.62, 0.82, 24), new THREE.MeshBasicMaterial({ color: '#1aa179', transparent: true, opacity: 0.9, depthWrite: false }));
          ring.rotation.x = -Math.PI / 2; ring.position.y = 0.5;
          const beacon = new THREE.Mesh(new THREE.SphereGeometry(0.3, 10, 8), new THREE.MeshStandardMaterial({ color: '#ff2b2b', emissive: '#ff2020', emissiveIntensity: 3 }));
          beacon.position.y = 2.1;
          const alert = this.iconSprite('!', '#d64545', 0.03); alert.position.y = 2.8;
          const rootS = new THREE.Group(); rootS.add(m, ring, beacon, alert);
          this.scene.add(rootS);
          o = { root: rootS, m, ring, beacon, alert };
          this.scooterObjs.set(s.id, o);
        }
        const rescue = s.status === 'MAINTENANCE_RESCUE';
        const inBay = s.status !== 'IN_USE' && !rescue;
        o.root.visible = s.status !== 'IN_USE';
        o.root.position.set(wx(s.pos), 0.47, wz(s.pos));
        if (inBay) { o.root.rotation.y = wz(s.pos) < this.hubW[1] ? Math.PI : 0; o.root.position.y = 0.47; }
        else { o.root.position.y = 0.38; o.root.rotation.y = 0.6; }
        o.m.rotation.z = rescue ? 0.35 : 0;
        o.ring.material.color.set(this.SCOL[s.status] || '#999');
        o.beacon.visible = rescue; o.alert.visible = rescue;
        if (rescue) o.beacon.material.emissiveIntensity = 1 + 3 * (0.5 + 0.5 * Math.sin(now / 160));
        bayStatus[i] = s.status;
      });
      this.posts.forEach((p, i) => {
        const st = bayStatus[i];
        p.ring.visible = st !== undefined;
        if (st !== undefined) { const c = this.SCOL[st] || '#6b7280'; p.mat.color.set(st === 'IN_USE' ? '#475569' : c); p.mat.emissive.set(st === 'IN_USE' ? '#0b1220' : c); }
      });

      // riders
      const hubRiders = [];
      sim.riders.forEach((r, i) => {
        const o = this.riderObj(r, i);
        const st = sim.statusOf(r);
        let mode = this.modeOf(r);
        const atHub = M.dist(r.pos, M.hub.pos) < 0.07;
        let X = wx(r.pos), Z = wz(r.pos);
        if (mode === 'person' && atHub) { hubRiders.push(r.id); const k = hubRiders.length - 1; X = this.hubW[0] - 6.6 + (k % 4) * 0.9; Z = this.hubW[1] + 2.6 + Math.floor(k / 4) * 0.9; }
        if ((mode === 'evParked') && atHub && r.scooter) { const bi = sim.scooters.indexOf(r.scooter); if (bi >= 0) { X = wx(M.bayPos(bi)); Z = wz(M.bayPos(bi)); } }
        const home = mode === 'hidden';
        // heading
        if (o.prev) {
          const dx = X - o.prev[0], dz = Z - o.prev[1], d = Math.hypot(dx, dz);
          if (d > 0.015 && d < 30) {
            const target = Math.atan2(dx, dz);
            const before = o.yaw;
            o.yaw = lerpAngle(o.yaw, target, 1 - Math.exp(-dt * 9));
            const rate = (o.yaw - before) / Math.max(dt, 1e-3);
            o.roll += (clamp(-rate * 0.06, -0.38, 0.38) - o.roll) * Math.min(1, dt * 6);
            const spin = d / 0.25;
            [o.ev, o.bike, o.auto].forEach((m) => m.userData.wheels && m.userData.wheels.forEach((w) => { w.rotation.x += spin; }));
            o.moving = true;
          } else { o.moving = false; o.roll *= 0.9; }
        }
        o.prev = [X, Z];
        if (mode !== o.mode) {
          ['ev', 'evParked', 'bike', 'auto', 'person'].forEach((k) => { o[k].visible = k === mode; });
          o.mode = mode;
        }
        const groundY = 0.38 + (atHub ? 0.1 : 0);
        o.root.position.set(X, groundY, Z);
        o.veh.rotation.set(0, mode === 'person' ? 0.3 : o.yaw, 0);
        if (mode === 'ev' || mode === 'bike') { o.ev.rotation.z = o.roll; o.bike.rotation.z = o.roll; }
        o.beamG.visible = (mode === 'ev' || mode === 'bike' || mode === 'auto');
        o.beamG.material.opacity = night * 0.18;
        // ring & beacons
        const segCol = this.SEG[st.seg] || '#888';
        o.ring.material.color.set(segCol);
        o.ring.visible = !home;
        const alertSeg = st.seg === 'OVERTIME_KM' || st.seg === 'OVERTIME_TIME' || st.seg === 'GRACE' || st.seg === 'CANCEL_GRACE' || st.seg === 'STRANDED';
        const pulse = 0.5 + 0.5 * Math.sin(now / (alertSeg ? 180 : 600) + i);
        o.ring.scale.setScalar(alertSeg ? 1 + 0.25 * pulse : 1);
        o.beam.visible = alertSeg && !home;
        if (o.beam.visible) { o.beam.material.color.set(segCol); o.beam.material.opacity = (st.seg.startsWith('OVERTIME') ? 0.32 : 0.16) * (0.6 + 0.4 * pulse) * clamp(dist / 120, 0.25, 1); }
        // pin
        const sel = r.id === this.selectedId;
        const initials = r.name.slice(0, 2);
        const onEv = r.vehicle === 'ev';
        const key = st.seg + initials + onEv + sel + home;
        if (o.pinKey !== key) { o.pin.material.map = this.pinTexture(st.seg, initials, onEv, sel, home); o.pin.material.needsUpdate = true; o.pinKey = key; }
        const s = sel ? 0.072 : home ? 0.036 : 0.052;
        o.pin.scale.set(s * (128 / 168), s, 1);
        o.pin.position.y = home ? 1.2 : mode === 'person' ? 2.4 : 2.7;
        o.pin.renderOrder = sel ? 12 : 10;
        o.root.renderOrder = sel ? 2 : 1;
      });

      // selection
      const selR = sim.riders.find((r) => r.id === this.selectedId);
      if (this.prevSelected !== this.selectedId) {
        this.prevSelected = this.selectedId;
        if (selR) { this.follow = true; this.flyTo([wx(selR.pos), wz(selR.pos)], clamp(dist, 14, 24)); }
      }
      if (selR) {
        const o = this.riderObjs.get(selR.id);
        this.selRing.visible = o.mode !== 'hidden';
        this.selRing.position.set(o.root.position.x, 0.55, o.root.position.z);
        this.selRing.scale.setScalar(1 + 0.12 * Math.sin(now / 260));
        if (this.follow && !this.fly) {
          const want = new THREE.Vector3(o.root.position.x, 0, o.root.position.z);
          const off = want.clone().sub(C.target);
          const k = off.length() > 6 ? 1 : 1 - Math.exp(-dt * 10);
          const delta = off.multiplyScalar(k);
          C.target.add(delta); cam.position.add(delta);
        }
        this.drawRoute(selR);
      } else {
        this.selRing.visible = false;
        this.drawRoute(null);
      }

      // customer markers for active orders
      const orders = sim.riders.filter((r) => r.order);
      while (this.custSprites.length < orders.length) { const sp = this.iconSprite('🏠', '#1d4ed8', 0.026); this.scene.add(sp); this.custSprites.push(sp); }
      this.custSprites.forEach((sp, k) => {
        const r = orders[k];
        sp.visible = !!r;
        if (r) { sp.position.set(wx(r.order.customer.pos), 2.5, wz(r.order.customer.pos)); sp.material.opacity = r.id === this.selectedId ? 1 : 0.6; }
      });

      // event popups
      if (sim.log.length < this.lastLog) this.lastLog = sim.log.length;
      const fresh = sim.log.slice(this.lastLog);
      this.lastLog = sim.log.length;
      fresh.forEach((l) => this.maybePopup(sim, l));
      // release queued popups one at a time per rider so they don't pile up
      this.popQ = this.popQ || [];
      this.popNext = this.popNext || {};
      this.popQ = this.popQ.filter((q) => {
        const k = q.riderId || 'hub';
        if ((this.popNext[k] || 0) > now) return true;
        this.spawnPopup(q);
        this.popNext[k] = now + 750;
        return false;
      });
      this.popups = this.popups.filter((p) => {
        const age = (now - p.t0) / 1000;
        if (age > p.life) { this.scene.remove(p.sp); return false; }
        const o = p.riderId && this.riderObjs.get(p.riderId);
        const base = o ? o.root.position : p.base;
        p.sp.position.set(base.x, base.y + 3 + dist * 0.06 + age * dist * 0.05, base.z);
        p.sp.material.opacity = age < 0.2 ? age / 0.2 : clamp((p.life - age) / 0.6, 0, 1);
        const pop = age < 0.25 ? 0.7 + 1.2 * age : 1;
        p.sp.scale.set(p.s * p.sp.userData.aspect * pop, p.s * pop, 1);
        return true;
      });
      this.hubLabel.position.y = 7.2 + Math.sin(now / 700) * 0.25;
    }

    maybePopup(sim, l) {
      if (!l || !l.msg) return;
      const scenario = !!sim.isScenario;
      const sel = l.riderId && l.riderId === this.selectedId;
      const important = l.kind === 'warn' || l.kind === 'alert' || l.kind === 'money' || l.notify;
      if (!scenario && !sel && !(important && (l.kind === 'warn' || l.notify))) return;
      if (!scenario && sim.t - l.t > 30) return;
      const icon = { warn: '⚠', alert: '❗', money: '₹', good: '✔', info: '•' }[l.kind] || '•';
      const bg = { warn: '#b42318', alert: '#c2410c', money: '#0b6b5d', good: '#0f9d8a', info: '#1f2937' }[l.kind] || '#1f2937';
      let text = l.msg.split(/ — |: (?=[A-Z])/)[0];
      if (text.length > 46) text = text.slice(0, 44) + '…';
      this.popQ = this.popQ || [];
      this.popQ.push({ text: `${icon} ${text}`, bg, riderId: l.riderId, life: scenario ? 3.2 : 2.8 });
      const mine = this.popQ.filter((q) => q.riderId === l.riderId);
      if (mine.length > 4) this.popQ.splice(this.popQ.indexOf(mine[0]), 1);
    }

    spawnPopup(q) {
      const sp = this.textSprite(q.text, { size: 30, weight: 800, color: '#ffffff', bg: q.bg, border: 'rgba(255,255,255,0.85)', scale: 0.03 });
      this.scene.add(sp);
      const base = q.riderId ? null : new THREE.Vector3(this.hubW[0], 4, this.hubW[1]);
      this.popups.push({ sp, t0: performance.now(), life: q.life, riderId: q.riderId, base, stack: 0, s: 0.03 });
      if (this.popups.length > 12) { const old = this.popups.shift(); this.scene.remove(old.sp); }
    }

    drawRoute(r) {
      const route = r && r.route && r.route.km > 0.05 ? r.route : null;
      const now = performance.now();
      const d0 = route ? Math.max(0, r.routeD || 0) : 0;
      const stale = route && (route !== this.routeKey || now - (this.routeBuilt || 0) > 350);
      if (!route && this.routeKey) this.routeKey = null;
      if (stale || (!route && this.routeMesh)) {
        if (this.routeMesh) { this.scene.remove(this.routeMesh); this.routeMesh.children.forEach((c) => c.geometry.dispose()); this.routeMesh = null; }
        if (route) {
          this.routeKey = route; this.routeBuilt = now;
          const ahead = [M.pointAt(route, d0)];
          const d1 = Math.min(route.km, d0 + 1.5);
          for (let i = 1; i < route.pts.length; i++) { if (route.cum[i] > d0 && route.cum[i] < d1) ahead.push(route.pts[i]); }
          ahead.push(M.pointAt(route, d1));
          const pts = ahead.map((p) => [wx(p), wz(p)]);
          const g = new Geo(); g.ribbon(pts, 0.9, 0.62, null, { uvLen: 2.2 });
          const under = new Geo(); under.ribbon(pts, 1.5, 0.58, null, { joints: true });
          const grp = new THREE.Group();
          grp.add(new THREE.Mesh(under.build(), this.routeUnder));
          grp.add(new THREE.Mesh(g.build(), this.routeMat));
          this.routeMesh = grp; this.scene.add(grp);
          const end = route.pts[route.pts.length - 1];
          this.destMarker.position.set(wx(end), 0.66, wz(end));
        }
      }
      this.destMarker.visible = !!route;
      if (route) { this.routeTex.offset.x -= 0.03; this.destMarker.scale.setScalar(1 + 0.2 * Math.sin(now / 200)); }
    }

    dispose() {
      window.removeEventListener('resize', this.onResize);
      this.controls.dispose();
      this.renderer.dispose();
    }
  }

  root.WRender3D = api;
})(typeof window !== 'undefined' ? window : globalThis);
