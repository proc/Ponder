// The engine window's visualizer: the search drawn as a living scene, in the
// manner of Soundwave's visualizers. Everything the engine reports has a
// place in it:
//
//   - the core: the position being searched, glowing in the colour of the
//     engine's evaluation (cyan level, gold winning, magenta losing), with a
//     pulse at each new depth;
//   - depth rings: one per iteration of the search, outward from the core;
//     the next one is drawn round as the iteration goes, and a dashed ring
//     further out is the selective depth, with the quiescence haze between;
//   - threads: one comet a search thread, each walking the tree out from the
//     root ply by ply, leaving the branches it tried as fading light, and a
//     spark at each leaf; their pace is the engine's speed, and they lean
//     towards the principal variation the way an alpha-beta search does;
//   - the principal variation: the bright line through the rings, its moves
//     named, easing as it changes; a new best move strikes as lightning;
//   - the hash table: the segmented ring round the edge, lit as full as it is;
//   - the root move being searched ("currmove"), when the engine says, as a
//     beam from the core;
//   - the strip along the bottom: the evaluation at each depth of this
//     search (and faintly the last one), fail highs and lows marked;
//   - the move played bursts out of the core; a ponder hit flares gold;
//     pondering goes cool and dreamy; waiting for the opponent, the threads
//     drift round the core.
//
// Engines that describe their search in detail (Esper, with its Telemetry
// option, which the backend turns on while this is shown) add panels, beside
// the scene when it is wide and under it when it is tall: the effort spent on
// each root move with its score, the clock (time used against the time
// planned, the stop target and the hard limit; the factors on hover), each
// thread's depth, and the speed and the hash table's fill. The threads'
// comets then go as deep as their thread has, and to the root moves in
// proportion to the effort on them.
//
// Turned on with the button in the window's header (remembered); a
// double-click on the scene fills the screen with it.
(() => {
  'use strict';
  const TAU = Math.PI * 2;
  const PAL = {
    cyan: [34, 211, 238], violet: [168, 85, 247], pink: [236, 72, 153], gold: [251, 191, 36],
    white: [244, 246, 255], red: [248, 113, 113], orange: [251, 146, 60], blue: [96, 165, 250],
  };
  const MAX_VIS_THREADS = 24;
  const MAX_PARTICLES = 900;
  const MAX_STEPS_FRAME = 420;
  const STORE_KEY = 'engineViz';

  const mix = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
  const rgba = (c, a) => `rgba(${c[0] | 0},${c[1] | 0},${c[2] | 0},${Math.max(0, Math.min(1, a)).toFixed(3)})`;
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  // Soundwave's gradient: cyan → violet → pink → gold.
  function gradient(t) {
    const stops = [PAL.cyan, PAL.violet, PAL.pink, PAL.gold];
    const x = clamp(t, 0, 1) * (stops.length - 1);
    const i = Math.min(stops.length - 2, Math.floor(x));
    return mix(stops[i], stops[i + 1], x - i);
  }
  function hash01(str) {
    let h = 2166136261;
    for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); }
    h ^= h >>> 13; h = Math.imul(h, 0x5bd1e995); h ^= h >>> 15;
    return (h >>> 0) / 4294967296;
  }
  function gauss() {
    const u = 1 - Math.random();
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(TAU * Math.random());
  }
  const angleDiff = (a, b) => ((b - a + Math.PI * 3) % TAU) - Math.PI;
  function count(n) {
    if (n >= 1e9) return (n / 1e9).toFixed(2) + 'B';
    if (n >= 1e6) return (n / 1e6).toFixed(2) + 'M';
    if (n >= 1e4) return (n / 1e3).toFixed(1) + 'k';
    return String(Math.round(n));
  }
  function seconds(ms) {
    const s = ms / 1000;
    if (s < 60) return s.toFixed(1) + 's';
    return `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
  }
  // The evaluation's colour, from the engine's side (v in pawns).
  function evalColor(v) {
    if (v == null) return PAL.cyan;
    const t = Math.tanh(v / 2.5);
    return t >= 0 ? mix(PAL.cyan, PAL.gold, t) : mix(PAL.cyan, mix(PAL.pink, PAL.red, clamp(-t * 1.4 - 0.4, 0, 1)), -t);
  }

  let enabled = (() => { try { return localStorage.getItem(STORE_KEY) === '1'; } catch { return false; } })();
  const scenes = {};

  class Scene {
    constructor(side) {
      this.side = side;
      this.stage = document.createElement('div');
      this.stage.className = 'viz-stage';
      this.stage.title = 'Double-click to fill the screen';
      this.canvas = document.createElement('canvas');
      this.canvas.setAttribute('role', 'img');
      this.canvas.setAttribute('aria-label', 'The engine\'s search, visualized');
      this.stage.append(this.canvas);
      this.ctx = this.canvas.getContext('2d');
      this.trail = document.createElement('canvas');
      this.tctx = this.trail.getContext('2d');
      this.w = 0; this.h = 0; this.dpr = 1;
      this.time = 0;
      this.stars = Array.from({ length: 70 }, () => ({ x: Math.random(), y: Math.random(), s: Math.random() * 1.2 + 0.3, p: Math.random() * TAU }));
      this.particles = [];
      this.waves = [];
      this.banners = [];
      this.ghosts = [];
      this.bolts = [];
      this.threads = [];
      this.hashTw = new Float32Array(72);
      this.dmax = 12;
      this.pulse = 0;
      this.flash = 0;
      this.flashColor = PAL.white;
      this.tele = null;     // the search's telemetry: { d, at, iterAt, nps: [], eff: Map }
      this.teleLast = 0;    // when telemetry last came, 0 when none in this game
      this.teleOn = false;  // its panels are shown
      this.searchAt = 0;
      this.hits = [];       // the panels' parts with something to say on hover
      this.tip = document.createElement('div');
      this.tip.className = 'viz-tip';
      this.tip.hidden = true;
      this.stage.append(this.tip);
      this.stage.addEventListener('mousemove', (e) => this.hover(e));
      this.stage.addEventListener('mouseleave', () => { this.tip.hidden = true; this.mouse = null; });
      this.focus = null;    // the thread followed, from the list
      this.stage.addEventListener('click', (e) => {
        const r = this.stage.getBoundingClientRect();
        const x = e.clientX - r.left;
        const y = e.clientY - r.top;
        const hit = this.hits.find((b) => b.focus != null && x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h);
        this.focus = hit && this.focus !== hit.focus ? hit.focus : null;
        if (hit) this.hover(e);
      });
      this.reset();
      new ResizeObserver(() => this.resize()).observe(this.stage);
      this.stage.addEventListener('dblclick', () => {
        const panel = this.stage.closest('.engine');
        if (document.fullscreenElement) document.exitFullscreen?.();
        else panel?.requestFullscreen?.().catch(() => { /* not allowed */ });
      });
    }

    reset() {
      this.s = {
        ply: null, pondering: false, last: 0, depth: 0, seldepth: 0, nodes: 0, nodesAt: 0, nps: 0,
        timeMs: 0, threads: this.s?.threads ?? 0, hashfull: this.s?.hashfull ?? null, hashMB: this.s?.hashMB ?? 0,
        v: null, scoreText: '', mate: false, wdl: null, pv: [], curr: null, currN: 0, currAt: 0,
        depthAt: performance.now(), durs: [], trace: [], prevTrace: this.s?.trace ?? [], movedPly: this.s?.movedPly ?? -1,
      };
      this.pv = []; // displayed nodes: { th, a, san }
      this.tctx?.clearRect(0, 0, this.trail.width, this.trail.height);
    }

    resize() {
      const r = this.stage.getBoundingClientRect();
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const w = Math.max(1, Math.round(r.width));
      const h = Math.max(1, Math.round(r.height));
      if (w === this.w && h === this.h && dpr === this.dpr) return;
      this.w = w; this.h = h; this.dpr = dpr;
      for (const c of [this.canvas, this.trail]) { c.width = w * dpr; c.height = h * dpr; }
      this.canvas.style.width = w + 'px';
      this.canvas.style.height = h + 'px';
      this.layout();
      wake();
    }

    layout() {
      const { w, h } = this;
      // The telemetry's panels: a column to the right when the stage is
      // wide, a band under the scene when it is tall.
      this.mode = !this.teleOn ? null : w >= 400 && w >= h * 1.2 ? 'col' : h >= 190 ? 'band' : null;
      let traceH = h >= 200 ? Math.round(Math.min(90, h * 0.17)) : 0;
      let bandH = 0;
      this.sw = w;
      if (this.mode === 'col') {
        this.sw = w - Math.round(clamp(w * 0.36, 170, 280));
      } else if (this.mode === 'band') {
        bandH = Math.round(clamp(h * 0.36, 84, 180));
        if (h - traceH - bandH < 160) traceH = 0; // the scene first
      }
      this.traceH = traceH;
      this.bandH = bandH;
      const avail = h - traceH - bandH;
      this.cx = this.sw / 2;
      this.cy = avail / 2 + (traceH && !bandH ? 4 : 0);
      this.R = Math.max(20, Math.min(this.sw * 0.5, avail * 0.5) * 0.94);
      this.font = clamp(this.R * 0.085, 9.5, 15);
      this.pf = clamp(Math.min(w, h) / 30, 9.5, 12); // the panels' type
    }

    // Radius of the ring for depth d.
    ringR(d) { return this.R * (0.13 + 0.7 * d / this.dmax); }
    polar(r, th) { return [this.cx + Math.cos(th) * r, this.cy + Math.sin(th) * r]; }

    // ------------------------------------------------------------------
    // What the engine says
    // ------------------------------------------------------------------
    feed(d) {
      const s = this.s;
      const now = performance.now();
      const pondering = Boolean(d.pondering);
      if (d.played) { this.moved(d.ply, s.pv[0] ?? ''); return; }
      if (d.ply != null && (d.ply !== s.ply || pondering !== s.pondering)) this.newSearch(d.ply, pondering);
      s.last = now;
      if (d.threads > 0) s.threads = d.threads;
      if (d.hashMB > 0) s.hashMB = d.hashMB;
      if (d.hashfull != null) s.hashfull = d.hashfull;
      if (d.nodes) { s.nodes = d.nodes; s.nodesAt = now; }
      if (d.nps) s.nps = d.nps;
      if (d.timeMs) s.timeMs = d.timeMs;
      if (d.seldepth) s.seldepth = Math.max(d.seldepth, d.depth || 0);
      if (d.currMove) { s.curr = d.currMove; s.currN = d.currMoveNumber || 0; s.currAt = now; }
      if (d.depth) this.noteDepth(d.depth, now);
      if (d.ponderHit) this.onPonderHit();
      if (d.stats || !d.pv?.length) return;
      // A line: its score and its moves.
      if (d.hasEval) {
        const sign = this.side === 'black' ? -1 : 1;
        const v = d.isMate ? Math.sign(d.mate * sign || 1) * (12 - Math.min(6, Math.abs(d.mate) * 0.3)) : (d.cp * sign) / 100;
        const prev = s.trace.length ? s.trace[s.trace.length - 1] : null;
        const dep = d.depth || s.depth;
        const pt = { d: dep, v, jump: prev && prev.d < dep && Math.abs(v - prev.v) >= 0.45 ? Math.sign(v - prev.v) : 0 };
        if (prev && prev.d === dep) { pt.jump = prev.jump; s.trace[s.trace.length - 1] = pt; } else s.trace.push(pt);
        if (pt.jump && pt.jump !== prev?.jump) this.flashOut(pt.jump > 0 ? PAL.gold : PAL.pink, 0.25);
        s.v = v;
        s.mate = Boolean(d.isMate);
        s.scoreText = typeof formatEval === 'function' ? formatEval(d) : '';
        s.wdl = d.wdl ?? s.wdl;
      }
      const old = s.pv[0];
      s.pv = d.pv.slice(0, 12);
      if (old && old !== s.pv[0]) this.onBestChange(old);
      this.targetPV();
    }

    noteDepth(depth, now) {
      const s = this.s;
      if (depth <= s.depth) return;
      if (s.depth) s.durs.push(now - s.depthAt);
      s.depthAt = now;
      const first = !s.depth;
      s.depth = depth;
      if (!first) this.onDepth();
    }

    // Esper's telemetry: the search in detail, ten times a second and as
    // each iteration completes.
    telemetry(d) {
      const s = this.s;
      const now = performance.now();
      const pondering = Boolean(d.pondering);
      if (d.ply != null && (d.ply !== s.ply || pondering !== s.pondering)) this.newSearch(d.ply, pondering);
      s.last = now;
      if (d.nodes) { s.nodes = d.nodes; s.nodesAt = now; }
      if (d.nps) s.nps = d.nps;
      if (d.t) s.timeMs = d.t;
      if (d.hashfull != null) s.hashfull = d.hashfull;
      if (d.threads?.length) s.threads = d.threads.length;
      if (d.seldepth) s.seldepth = Math.max(d.seldepth, d.depth || 0, s.seldepth);
      if (d.depth) this.noteDepth(d.depth, now);
      const T = (this.tele ??= { nps: [], eff: new Map(), iterAt: 0 });
      T.d = { ...d, root: Array.isArray(d.root) ? d.root : [], threads: Array.isArray(d.threads) ? d.threads : [] };
      // What each thread is doing (Esper's telemetry v2): its line, placed.
      // Pondering, the threads search from after the reply it expects, which
      // starts the line drawn: theirs go on from it.
      const pre = pondering && s.pv[0] ? [s.pv[0]] : [];
      T.act = Array.isArray(d.act) ? d.act.map((a) => {
        const path = [...pre, ...(a.path ?? [])];
        return { ...a, path, ply: (a.ply || 0) + pre.length, angles: this.lineAngles(path), key: path.join(' ') };
      }) : null;
      if (T.act?.length) s.threads = T.act.length;
      T.at = now;
      if (d.kind === 'iter') T.iterAt = now;
      if (d.nps) { T.nps.push(d.nps); if (T.nps.length > 120) T.nps.shift(); }
      this.teleLast = now;
    }

    newSearch(ply, pondering) {
      const s = this.s;
      if (this.pv.length) this.ghost();
      s.prevTrace = s.trace.length ? s.trace : s.prevTrace;
      Object.assign(s, {
        ply, pondering, depth: 0, seldepth: 0, nodes: 0, nodesAt: performance.now(), nps: s.nps, timeMs: 0,
        pv: [], curr: null, trace: [], durs: [], depthAt: performance.now(),
      });
      this.pv = [];
      this.tele = null;
      this.searchAt = performance.now();
      this.pulse = 0.6;
      this.waves.push({ r0: 0, r1: this.R * 0.3, life: 1, max: 0.7, c: pondering ? PAL.violet : PAL.cyan, w: 2 });
    }

    onDepth() {
      const s = this.s;
      this.pulse = 1;
      const c = s.pondering ? PAL.violet : gradient((s.depth % 12) / 12);
      this.waves.push({ r0: this.R * 0.1, r1: this.ringR(s.depth), life: 1, max: 0.9, c, w: 1.5 });
      this.banner(`d${s.depth}`, c, 0.7, 'depth');
      const r = this.ringR(s.depth);
      for (let i = 0; i < 8; i++) {
        const th = Math.random() * TAU;
        const [x, y] = this.polar(r, th);
        this.spark(x, y, Math.cos(th) * 30, Math.sin(th) * 30, 0.7, 1.4, c);
      }
    }

    onBestChange(old) {
      this.flashOut(PAL.white, 0.35);
      this.banner(`new best ${this.s.pv[0]}`, PAL.gold, 1.4, 'best');
      // Lightning down the new line.
      const pts = [[this.cx, this.cy]];
      const th0 = this.rootAngle(this.s.pv[0]);
      for (let k = 1; k <= Math.min(this.s.depth || 6, 14); k++) {
        const th = th0 + gauss() * 0.12 * Math.sqrt(k);
        pts.push(this.polar(this.ringR(k), th));
      }
      this.bolts.push({ pts, life: 1, max: 0.55 });
      void old;
    }

    // Quietly: a thin gold ring and a word; the search goes on.
    onPonderHit() {
      this.waves.push({ r0: this.R * 0.1, r1: this.R * 0.4, life: 1, max: 0.8, c: PAL.gold, w: 1.2 });
      this.banner('ponder hit', PAL.gold, 1.2, 'note');
    }

    // The engine has played its move: the search bursts.
    moved(ply, san) {
      if (ply != null && ply === this.s.movedPly) return;
      this.s.movedPly = ply ?? -1;
      const c = evalColor(this.s.v);
      this.flashOut(c, 0.55);
      this.banner(san || 'played', PAL.white, 2, 'big');
      this.waves.push({ r0: this.R * 0.08, r1: this.R * 1.15, life: 1, max: 1.2, c, w: 5 });
      this.waves.push({ r0: this.R * 0.05, r1: this.R * 0.8, life: 1, max: 0.9, c: PAL.white, w: 2 });
      this.burst(c, 260, 1.6, this.pv.length ? this.pv[0].th : null);
      if (this.pv.length) this.ghost();
      this.pv = [];
      this.s.pv = [];
      this.s.curr = null;
      this.s.prevTrace = this.s.trace.length ? this.s.trace : this.s.prevTrace;
      this.s.trace = [];
      this.s.depth = 0;
      this.s.seldepth = 0;
      this.s.last = 0; // the search is over
    }

    flashOut(c, a) { this.flash = Math.max(this.flash, a); this.flashColor = c; }
    banner(text, c, life, kind) {
      if (kind === 'depth') this.banners = this.banners.filter((b) => b.kind !== 'depth');
      this.banners.push({ text, c, life: 1, max: life, kind });
    }
    spark(x, y, vx, vy, life, size, c) {
      if (this.particles.length >= MAX_PARTICLES) this.particles.shift();
      this.particles.push({ x, y, vx, vy, life, max: life, size, c });
    }
    burst(c, n, speed, dir) {
      for (let i = 0; i < n; i++) {
        const th = dir != null && Math.random() < 0.5 ? dir + gauss() * 0.35 : Math.random() * TAU;
        const v = (0.25 + Math.random() * 0.9) * this.R * speed;
        this.spark(this.cx, this.cy, Math.cos(th) * v, Math.sin(th) * v, 0.6 + Math.random() * 0.9, 1 + Math.random() * 2.2,
          Math.random() < 0.3 ? PAL.white : mix(c, gradient(Math.random()), 0.3));
      }
    }

    // ------------------------------------------------------------------
    // The principal variation's place in the rings
    // ------------------------------------------------------------------
    rootAngle(san) { return hash01(`${this.s.ply}:${san}`) * TAU; }
    // Where a line's moves sit in the rings: the same moves, the same place,
    // so a thread down the best line is drawn on it.
    lineAngles(moves) {
      const out = [];
      let th = 0;
      moves.forEach((san, k) => {
        th = k === 0 ? this.rootAngle(san) : th + (hash01(moves.slice(0, k + 1).join(' ')) - 0.5) * 1.7 / (1 + 0.25 * k);
        out.push(th);
      });
      return out;
    }
    targetPV() {
      const pv = this.s.pv;
      const angles = this.lineAngles(pv);
      pv.forEach((san, k) => {
        const th = angles[k];
        const node = this.pv[k];
        if (node && node.san === san) node.target = th;
        else if (node) { node.san = san; node.target = th; node.a = Math.min(node.a, 0.3); }
        else {
          const from = k ? this.pv[k - 1]?.th ?? th : th;
          this.pv[k] = { san, th: from, target: th, a: 0 };
        }
      });
      this.pv.length = pv.length;
    }
    ghost() {
      const pts = [[this.cx, this.cy], ...this.pv.map((n, k) => this.polar(this.ringR(k + 1), n.th))];
      this.ghosts.push({ pts, life: 1, max: 1.4 });
      if (this.ghosts.length > 4) this.ghosts.shift();
    }

    // ------------------------------------------------------------------
    // The threads
    // ------------------------------------------------------------------
    syncThreads() {
      const want = clamp(this.s.threads || 1, 1, MAX_VIS_THREADS);
      while (this.threads.length < want) {
        const i = this.threads.length;
        this.threads.push({
          i, level: 0, target: 4, stack: [Math.random() * TAU], acc: Math.random(), th: Math.random() * TAU,
          x: this.cx, y: this.cy, hx: this.cx, hy: this.cy, orbit: Math.random() * TAU, lazy: (i % 3) - (i % 2),
        });
      }
      this.threads.length = want;
      const n = this.threads.length;
      this.threads.forEach((t, i) => { t.c = gradient(n === 1 ? 0 : i / (n - 1)); });
    }

    searching() {
      const s = this.s;
      if (!s.last || performance.now() - s.last > 2500) return false;
      return !(typeof engineStopped === 'function' && engineStopped());
    }

    stepThreads(dt) {
      const s = this.s;
      const T = this.threads.length;
      const perThread = (s.nps || 200000) / Math.max(1, s.threads || 1);
      // The steps a thread takes a second: the engine's speed, on a log scale.
      const rate = clamp(6 + (Math.log10(Math.max(10, perThread)) - 3) * 11, 5, 48) * (s.pondering ? 0.7 : 1);
      const budget = Math.max(1, Math.floor(MAX_STEPS_FRAME / T));
      const tc = this.tctx;
      tc.save();
      tc.scale(this.dpr, this.dpr);
      tc.globalCompositeOperation = 'lighter';
      tc.lineCap = 'round';
      for (const t of this.threads) {
        t.acc += dt * rate;
        let n = 0;
        while (t.acc >= 1 && n < budget) { t.acc -= 1; n++; this.step(t, tc); }
        if (n >= budget) t.acc = 0;
      }
      tc.restore();
    }

    // A thread's real line, when the engine's telemetry has said it lately.
    realAct(i) {
      const T = this.tele;
      if (!T?.act || performance.now() - T.at > 900) return null;
      const a = T.act[i];
      return a && a.path.length ? a : null;
    }

    // Puts a thread on its real line: the moves it is down, as the engine
    // said, drawn into the tree; it searches on beneath them from there.
    pin(t, a, tc) {
      const len = a.path.length;
      t.stack[0] = a.angles[0];
      for (let j = 1; j <= len; j++) t.stack[j] = a.angles[j - 1];
      t.level = len;
      t.realLen = len;
      t.root = a.path[0];
      t.target = clamp(Math.max(a.ply, len + 1) + (Math.random() < 0.3 ? 1 : 0), len + 1, 64);
      t.qs = Boolean(a.qs);
      if (t.key !== a.key) {
        t.key = a.key;
        const dim = this.focus != null && this.focus !== t.i ? 0.3 : 1;
        tc.strokeStyle = rgba(mix(t.c, PAL.white, 0.2), (this.s.pondering ? 0.45 : 0.75) * dim);
        tc.lineWidth = 2.2;
        tc.beginPath();
        tc.moveTo(...this.polar(this.R * 0.075, t.stack[0]));
        for (let j = 1; j <= len; j++) tc.lineTo(...this.polar(this.ringR(j), t.stack[j]));
        tc.stroke();
      }
      const [x, y] = this.polar(this.ringR(len), t.stack[len]);
      t.hx = x; t.hy = y;
    }

    step(t, tc) {
      const s = this.s;
      const depth = Math.max(2, s.depth || 3);
      const real = this.realAct(t.i);
      t.realLen = real ? t.realLen ?? 0 : 0;
      // Above its real node, or the engine says it has moved on: back to it.
      if (real && (t.level <= real.path.length || t.key !== real.key)) { this.pin(t, real, tc); return; }
      if (!real) { t.key = null; t.qs = false; }
      if (t.level === 0) {
        // A root move: the one the engine names, the best so far, or another.
        const currFresh = s.curr && performance.now() - s.currAt < 1500;
        const T = this.tele?.d;
        const r = Math.random();
        t.root = null;
        if (currFresh && r < 0.55) { t.root = s.curr; t.stack[0] = this.rootAngle(s.curr) + gauss() * 0.04; }
        else if (T?.root.length && r < 0.9) {
          // The root moves as often as the engine spends its effort on them.
          const sum = T.root.reduce((a, m) => a + m.e, 0);
          let u = Math.random() * sum;
          const m = T.root.find((x) => (u -= x.e) <= 0) ?? T.root[0];
          t.root = m.san;
          t.stack[0] = this.rootAngle(m.san) + gauss() * 0.035;
        } else if (this.pv.length && r < 0.8) { t.root = this.pv[0].san; t.stack[0] = this.pv[0].th + gauss() * 0.04; }
        else t.stack[0] = Math.random() * TAU;
        // As deep as its own thread has gone, when the engine says.
        const own = T?.threads[t.i];
        t.target = clamp((own ? own + 1 : depth + t.lazy) + (Math.random() < 0.3 ? 1 : 0), 1, 64);
        // Now and then a line goes on past the depth: extensions and quiescence.
        if (Math.random() < 0.22 && s.seldepth > depth) t.target = depth + 1 + Math.floor(Math.random() * (s.seldepth - depth));
      }
      if (t.level < t.target) {
        const k = t.level;
        const th0 = t.stack[k];
        // Near the line it knows best, and a little further off ply by ply.
        const pvTh = this.pv[k]?.th;
        let th = th0 + gauss() * (0.05 + 0.5 / (k + 3));
        const onPV = k === 0 ? this.pv.length && Math.abs(angleDiff(th0, this.pv[0].th)) < 0.08 : Math.abs(angleDiff(th0, this.pv[k - 1]?.th ?? th0 + 1)) < 0.08;
        if (pvTh != null && onPV && Math.random() < 0.6) th = pvTh + gauss() * 0.05;
        t.stack[k + 1] = th;
        t.level = k + 1;
        const r0 = k ? this.ringR(k) : this.R * 0.075;
        const r1 = this.ringR(k + 1);
        const [x0, y0] = this.polar(r0, th0);
        const [x1, y1] = this.polar(r1, th);
        const beyond = k + 1 > depth || (t.qs && k + 1 > (t.realLen || 0));
        t.state = beyond ? 'ext' : 'dive';
        t.nodes = (t.nodes ?? 0) + 1;
        const c = beyond ? mix(t.c, PAL.orange, 0.55) : t.c;
        const dim = this.focus != null && this.focus !== t.i ? 0.3 : 1;
        const a = (s.pondering ? 0.38 : 0.62) * (beyond ? 0.85 : 1) * dim;
        tc.strokeStyle = rgba(c, a);
        tc.lineWidth = beyond ? 1 : Math.max(0.9, 2.1 - k * 0.08);
        tc.beginPath();
        tc.moveTo(x0, y0);
        const mr = (r0 + r1) / 2;
        const [mx, my] = this.polar(mr, th0 + angleDiff(th0, th) * 0.3);
        tc.quadraticCurveTo(mx, my, x1, y1);
        tc.stroke();
        t.hx = x1; t.hy = y1;
        if (t.level >= t.target) {
          // A leaf: a spark, and now and then a store in the hash table.
          t.state = 'leaf';
          t.leaves = (t.leaves ?? 0) + 1;
          tc.fillStyle = rgba(mix(beyond ? PAL.orange : t.c, PAL.white, 0.5), 0.85 * dim);
          tc.beginPath();
          tc.arc(x1, y1, beyond ? 1.4 : 1.9, 0, TAU);
          tc.fill();
          if (Math.random() < 0.08) {
            const filled = Math.round(((s.hashfull ?? 0) / 1000) * this.hashTw.length);
            if (filled) this.hashTw[Math.floor(Math.random() * filled)] = 1;
          }
        }
      } else {
        // Back up the tree: mostly a ply or two, sometimes to the root.
        const back = Math.random() < 0.06 ? t.level : 1 + Math.floor(-Math.log(1 - Math.random()) * 1.6);
        t.level = Math.max(0, t.level - back);
        t.state = 'back';
        const own = this.tele?.d.threads[t.i];
        t.target = Math.random() < 0.7 ? t.target : clamp(own ? own + 1 : depth + t.lazy, 1, 64);
      }
    }

    // ------------------------------------------------------------------
    // Drawing
    // ------------------------------------------------------------------
    frame(dt) {
      if (!this.w || !this.h) this.resize();
      if (!this.w || !this.h) return;
      this.time += dt;
      const s = this.s;
      const live = this.searching();
      const ctx = this.ctx;
      // The panels while the engine sends telemetry: kept between searches,
      // dropped when a search goes on without it (another engine).
      const now = performance.now();
      const teleOn = this.teleLast > 0 && !(live && now - Math.max(this.teleLast, this.searchAt) > 3000);
      if (teleOn !== this.teleOn) {
        // The scene moves: its old branches would be out of place.
        this.teleOn = teleOn;
        this.layout();
        this.tctx.clearRect(0, 0, this.trail.width, this.trail.height);
        if (!teleOn) this.tip.hidden = true;
      }
      // The rings spread to fit the deepest line.
      const want = Math.max(10, (s.seldepth || 0) + 1, (s.depth || 0) + 3);
      this.dmax += (want - this.dmax) * Math.min(1, dt * 2);
      this.pulse = Math.max(0, this.pulse - dt * 1.6);
      this.flash = Math.max(0, this.flash - dt * 1.8);
      this.syncThreads();

      // Old branches fade.
      const tc = this.tctx;
      tc.save();
      tc.globalCompositeOperation = 'destination-out';
      tc.fillStyle = `rgba(0,0,0,${(1 - Math.exp(-dt * (live ? 1.3 : 1))).toFixed(4)})`;
      tc.fillRect(0, 0, this.trail.width, this.trail.height);
      tc.restore();
      if (live) this.stepThreads(dt);

      ctx.save();
      ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
      this.drawBackground(ctx, live);
      ctx.drawImage(this.trail, 0, 0, this.w, this.h);
      ctx.globalCompositeOperation = 'lighter';
      this.drawHash(ctx, dt);
      this.drawRings(ctx, live);
      this.drawCurrMove(ctx);
      this.drawGhosts(ctx, dt);
      this.drawPV(ctx, dt);
      this.drawBolts(ctx, dt);
      this.drawWaves(ctx, dt);
      this.drawThreads(ctx, dt, live);
      this.drawCore(ctx, live);
      this.drawParticles(ctx, dt);
      ctx.globalCompositeOperation = 'source-over';
      if (this.flash > 0) {
        ctx.fillStyle = rgba(this.flashColor, this.flash * 0.18);
        ctx.fillRect(0, 0, this.w, this.h);
      }
      this.drawTrace(ctx);
      this.drawPanels(ctx, dt, live);
      this.drawThreadList(ctx, live);
      // A thread's tip changes as it goes: kept up to date under the pointer.
      if (this.mouse && !this.tip.hidden) this.hover(this.mouse);
      this.drawHud(ctx, live);
      this.drawBanners(ctx, dt);
      ctx.restore();
    }

    drawBackground(ctx, live) {
      const { w, h, cx, cy, R } = this;
      ctx.fillStyle = '#06070d';
      ctx.fillRect(0, 0, w, h);
      const c = this.s.pondering ? PAL.violet : evalColor(this.s.v);
      const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, R * 1.5);
      g.addColorStop(0, rgba(c, live ? 0.09 : 0.05));
      g.addColorStop(0.5, rgba(mix(c, PAL.violet, 0.6), live ? 0.035 : 0.02));
      g.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, w, h);
      for (const st of this.stars) {
        const a = 0.25 + 0.35 * Math.sin(this.time * 1.3 + st.p);
        ctx.fillStyle = `rgba(210,220,255,${a.toFixed(3)})`;
        ctx.fillRect(st.x * w, st.y * h, st.s, st.s);
      }
    }

    drawHash(ctx, dt) {
      const s = this.s;
      if (s.hashfull == null && !s.hashMB) return;
      const N = this.hashTw.length;
      const filled = Math.round(((s.hashfull ?? 0) / 1000) * N);
      const r = this.R * 0.985;
      const width = Math.max(2, this.R * 0.03);
      const gap = 0.012;
      ctx.lineWidth = width;
      ctx.lineCap = 'butt';
      for (let i = 0; i < N; i++) {
        this.hashTw[i] = Math.max(0, this.hashTw[i] - dt * 2.5);
        const a0 = -Math.PI / 2 + (i / N) * TAU + gap;
        const a1 = -Math.PI / 2 + ((i + 1) / N) * TAU - gap;
        const on = i < filled;
        ctx.strokeStyle = on ? rgba(mix(gradient(i / N), PAL.white, this.hashTw[i] * 0.7), 0.35 + this.hashTw[i] * 0.6) : 'rgba(150,160,200,0.07)';
        ctx.beginPath();
        ctx.arc(this.cx, this.cy, r, a0, a1);
        ctx.stroke();
      }
    }

    drawRings(ctx, live) {
      const s = this.s;
      const { cx, cy } = this;
      ctx.lineWidth = 1;
      for (let d = 1; d <= s.depth; d++) {
        const newest = d === s.depth;
        ctx.strokeStyle = rgba(newest ? gradient((d % 12) / 12) : [140, 160, 220], newest ? 0.24 : 0.03 + 0.05 * (d / s.depth));
        ctx.beginPath();
        ctx.arc(cx, cy, this.ringR(d), 0, TAU);
        ctx.stroke();
      }
      // Selective depth and the quiescence haze.
      if (s.seldepth > s.depth && s.depth) {
        const r0 = this.ringR(s.depth);
        const r1 = this.ringR(s.seldepth);
        const g = ctx.createRadialGradient(cx, cy, r0, cx, cy, r1);
        g.addColorStop(0, rgba(PAL.pink, 0.07));
        g.addColorStop(1, rgba(PAL.orange, 0));
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.arc(cx, cy, r1, 0, TAU);
        ctx.arc(cx, cy, r0, 0, TAU, true);
        ctx.fill();
        ctx.setLineDash([2, 5]);
        ctx.strokeStyle = rgba(PAL.pink, 0.35);
        ctx.beginPath();
        ctx.arc(cx, cy, r1, 0, TAU);
        ctx.stroke();
        ctx.setLineDash([]);
      }
      // The iteration under way, drawn round as it goes: how long the last
      // one took, times the tree's growth, is how long this one may take.
      if (live && s.depth) {
        const last = s.durs.length ? s.durs[s.durs.length - 1] : 400;
        const expect = Math.max(150, last * 1.9);
        const p = 1 - Math.exp(-(performance.now() - s.depthAt) / expect * 1.2);
        const r = this.ringR(s.depth + 1);
        const a0 = -Math.PI / 2;
        const a1 = a0 + p * TAU;
        const c = gradient(((s.depth + 1) % 12) / 12);
        ctx.lineCap = 'round';
        ctx.strokeStyle = rgba(c, 0.18);
        ctx.lineWidth = 5;
        ctx.beginPath(); ctx.arc(cx, cy, r, a0, a1); ctx.stroke();
        ctx.strokeStyle = rgba(c, 0.75);
        ctx.lineWidth = 1.6;
        ctx.beginPath(); ctx.arc(cx, cy, r, a0, a1); ctx.stroke();
        const [x, y] = this.polar(r, a1);
        this.glow(ctx, x, y, 7, c, 0.9);
      }
    }

    drawCurrMove(ctx) {
      const s = this.s;
      if (!s.curr) return;
      const age = (performance.now() - s.currAt) / 1000;
      if (age > 2) return;
      const a = (1 - age / 2) * (0.6 + 0.2 * Math.sin(this.time * 20));
      const th = this.rootAngle(s.curr);
      const r = this.ringR(Math.max(1, s.depth));
      const spread = 0.06;
      const g = ctx.createRadialGradient(this.cx, this.cy, 0, this.cx, this.cy, r);
      g.addColorStop(0, rgba(PAL.cyan, 0.35 * a));
      g.addColorStop(1, rgba(PAL.cyan, 0));
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.moveTo(this.cx, this.cy);
      ctx.arc(this.cx, this.cy, r, th - spread, th + spread);
      ctx.closePath();
      ctx.fill();
      const [x, y] = this.polar(Math.min(r + 12, this.R * 0.9), th);
      ctx.globalCompositeOperation = 'source-over';
      this.label(ctx, s.currN ? `${s.curr} ${s.currN}` : s.curr, x, y, rgba(PAL.cyan, a + 0.2), this.font * 0.85);
      ctx.globalCompositeOperation = 'lighter';
    }

    drawGhosts(ctx, dt) {
      for (const g of this.ghosts) g.life -= dt / g.max;
      this.ghosts = this.ghosts.filter((g) => g.life > 0);
      for (const g of this.ghosts) {
        ctx.strokeStyle = rgba(PAL.violet, 0.35 * g.life);
        ctx.lineWidth = 1.5;
        this.path(ctx, g.pts);
      }
    }

    drawPV(ctx, dt) {
      if (!this.pv.length) return;
      const k = Math.min(1, dt * 5);
      for (const n of this.pv) {
        n.th += angleDiff(n.th, n.target) * k;
        n.a = Math.min(1, n.a + dt * 2.5);
      }
      const pts = [[this.cx, this.cy], ...this.pv.map((n, i) => this.polar(this.ringR(i + 1), n.th))];
      const c = this.s.pondering ? mix(PAL.violet, PAL.white, 0.3) : mix(PAL.gold, PAL.white, 0.25);
      if (this.s.pondering) ctx.setLineDash([5, 4]);
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';
      ctx.strokeStyle = rgba(c, 0.08);
      ctx.lineWidth = 5;
      this.path(ctx, pts);
      ctx.strokeStyle = rgba(c, 0.72);
      ctx.lineWidth = 1.5;
      this.path(ctx, pts);
      ctx.setLineDash([]);
      // Its moves; names where there is room.
      const named = this.R > 90 ? 6 : this.R > 60 ? 3 : 1;
      const placed = [];
      this.pv.forEach((n, i) => {
        const [x, y] = pts[i + 1];
        const fade = n.a * (1 - i * 0.05);
        this.glow(ctx, x, y, i === 0 ? 8 : 5, c, fade);
        // Named where a name fits: not on top of one already there.
        const room = placed.every(([px, py]) => Math.abs(px - x) > this.font * 2.6 || Math.abs(py - y) > this.font * 1.15);
        if (i < named && room) {
          placed.push([x, y]);
          ctx.globalCompositeOperation = 'source-over';
          const lx = x + (x >= this.cx ? 7 : -7);
          this.label(ctx, n.san, lx, y - 7, rgba(i === 0 ? PAL.white : [220, 225, 245], fade * (i === 0 ? 1 : 0.75)),
            this.font * (i === 0 ? 1 : 0.82), x >= this.cx ? 'left' : 'right', i === 0 ? 700 : 500);
          ctx.globalCompositeOperation = 'lighter';
        }
      });
    }

    drawBolts(ctx, dt) {
      for (const b of this.bolts) b.life -= dt / b.max;
      this.bolts = this.bolts.filter((b) => b.life > 0);
      for (const b of this.bolts) {
        const jag = b.pts.map(([x, y], i) => (i ? [x + gauss() * 3, y + gauss() * 3] : [x, y]));
        ctx.strokeStyle = rgba(PAL.blue, 0.35 * b.life);
        ctx.lineWidth = 7 * b.life;
        this.path(ctx, jag, true);
        ctx.strokeStyle = rgba(PAL.white, 0.95 * b.life);
        ctx.lineWidth = 1.6;
        this.path(ctx, jag, true);
      }
    }

    drawWaves(ctx, dt) {
      for (const w of this.waves) w.life -= dt / w.max;
      this.waves = this.waves.filter((w) => w.life > 0);
      for (const w of this.waves) {
        const t = 1 - w.life;
        const e = 1 - (1 - t) * (1 - t);
        ctx.strokeStyle = rgba(w.c, w.life * 0.7);
        ctx.lineWidth = w.w * w.life + 0.5;
        ctx.beginPath();
        ctx.arc(this.cx, this.cy, w.r0 + (w.r1 - w.r0) * e, 0, TAU);
        ctx.stroke();
      }
    }

    drawThreads(ctx, dt, live) {
      const n = this.threads.length;
      this.threads.forEach((t, i) => {
        let tx, ty;
        if (live) { tx = t.hx; ty = t.hy; } else {
          // Waiting: they drift round the core.
          t.orbit += dt * (0.5 + (i % 5) * 0.08);
          const r = this.R * (0.13 + 0.05 * Math.sin(this.time * 0.7 + i));
          tx = this.cx + Math.cos(t.orbit + (i / n) * TAU) * r;
          ty = this.cy + Math.sin(t.orbit + (i / n) * TAU) * r;
        }
        const k = Math.min(1, dt * (live ? 18 : 6));
        t.x += (tx - t.x) * k;
        t.y += (ty - t.y) * k;
        const focused = this.focus === i;
        const dim = this.focus != null && !focused ? 0.3 : 1;
        if (live && t.level > 0) {
          const pts = [this.polar(this.R * 0.075, t.stack[0])];
          for (let j = 1; j <= t.level; j++) pts.push(this.polar(this.ringR(j), t.stack[j]));
          const realN = Math.min(t.realLen || 0, t.level);
          // Its real moves, as the engine said them, then its search beneath.
          const head = realN ? pts.slice(0, realN + 1) : pts;
          const tail = realN ? pts.slice(realN) : [];
          ctx.lineJoin = 'round';
          ctx.lineCap = 'round';
          ctx.strokeStyle = rgba(t.c, (focused ? 0.3 : 0.16) * dim);
          ctx.lineWidth = focused ? 8 : 5;
          this.path(ctx, head, true);
          ctx.strokeStyle = rgba(mix(t.c, PAL.white, 0.25), 0.9 * dim);
          ctx.lineWidth = focused ? 2.4 : 1.7;
          this.path(ctx, head, true);
          if (tail.length > 1) {
            ctx.setLineDash([3, 3]);
            ctx.strokeStyle = rgba(t.qs ? PAL.orange : t.c, 0.6 * dim);
            ctx.lineWidth = 1.2;
            this.path(ctx, tail, true);
            ctx.setLineDash([]);
          }
          // The moves of the thread followed, named.
          const real = this.realAct(i);
          if (real && (focused || n === 1)) {
            ctx.globalCompositeOperation = 'source-over';
            const placed = [];
            real.path.forEach((san, k) => {
              const [x, y] = pts[k + 1] ?? [];
              if (x == null || placed.some(([px, py]) => Math.abs(px - x) < this.font * 2.4 && Math.abs(py - y) < this.font * 1.1)) return;
              placed.push([x, y]);
              this.label(ctx, san, x + (x >= this.cx ? 6 : -6), y + 8, rgba(mix(t.c, PAL.white, 0.6), 0.95), this.font * 0.78, x >= this.cx ? 'left' : 'right', 600);
            });
            ctx.globalCompositeOperation = 'lighter';
          }
        }
        this.glow(ctx, t.x, t.y, (live ? 9 : 5) * (focused ? 1.4 : 1), t.c, (live ? 1 : 0.5) * dim);
        // Its number by its head, where there is room.
        if (live && n <= 12 && this.R > 70 && dim === 1) {
          const ang = Math.atan2(t.y - this.cy, t.x - this.cx);
          ctx.globalCompositeOperation = 'source-over';
          this.label(ctx, String(i + 1), t.x + Math.cos(ang) * 11, t.y + Math.sin(ang) * 11, rgba(mix(t.c, PAL.white, 0.5), 0.95), this.font * 0.72, 'center', 700);
          ctx.globalCompositeOperation = 'lighter';
        }
      });
    }

    // What each thread is doing: the root move it is under, how deep it
    // is and where it is going. A click on a row follows that thread.
    drawThreadList(ctx, live) {
      const n = this.threads.length;
      const f = this.font;
      if (!live || !n || this.sw < 300) return;
      const pad = 9;
      const top = pad + f * 2.9;
      const bottom = this.h - this.traceH - this.bandH - f * 3;
      const rh = Math.round(f * 1.2);
      const rows = Math.floor((bottom - top) / rh);
      if (rows < 2) return;
      const shown = Math.min(n, n > rows ? rows - 1 : rows);
      const own = this.tele?.d.threads ?? [];
      const anyReal = this.threads.some((t) => this.realAct(t.i));
      const w = f * (anyReal ? 13.5 : 9.4);
      const totalNodes = (this.tele?.act ?? []).reduce((a, x) => a + (x.nodes || 0), 0);
      ctx.fillStyle = 'rgba(6,7,13,0.62)';
      ctx.beginPath(); ctx.roundRect(pad - 4, top - 3, w, shown * rh + (n > shown ? rh : 0) + 6, 6); ctx.fill();
      const glyph = { dive: '↓', ext: '⇣', leaf: '•', back: '↑' };
      const doing = { dive: 'searching deeper', ext: 'past the depth (extensions, quiescence)', leaf: 'at a leaf', back: 'backing up' };
      for (let i = 0; i < shown; i++) {
        const t = this.threads[i];
        const y = top + i * rh + rh / 2;
        const dim = this.focus != null && this.focus !== i ? 0.4 : 1;
        if (this.focus === i) { ctx.fillStyle = rgba(t.c, 0.16); ctx.fillRect(pad - 4, y - rh / 2, w, rh); }
        ctx.fillStyle = rgba(t.c, dim);
        ctx.beginPath(); ctx.arc(pad + 3, y, 3, 0, TAU); ctx.fill();
        this.label(ctx, String(i + 1), pad + 10, y, `rgba(200,210,240,${0.6 * dim})`, f * 0.7, 'left', 600);
        const real = this.realAct(i);
        const name = i ? `Thread ${i + 1}` : 'Main thread';
        const follow = ` · click to ${this.focus === i ? 'show all threads' : 'follow it'}`;
        if (real) {
          // Its real line (its first moves), and the ply it is at.
          const line = real.path.slice(0, 3).join(' ') + (real.path.length > 3 ? ' …' : '');
          this.label(ctx, line, pad + 10 + f * 1.4, y, rgba(PAL.white, 0.95 * dim), f * 0.74, 'left', 650);
          this.label(ctx, `${real.qs ? '⇣' : '↓'} ${real.ply}`, pad - 4 + w - 5, y, rgba(real.qs ? PAL.orange : mix(t.c, PAL.white, 0.4), dim), f * 0.72, 'right', 650);
          const share = totalNodes ? ` (${Math.round((real.nodes / totalNodes) * 100)}%)` : '';
          this.hits.push({
            x: pad - 4, y: y - rh / 2, w, h: rh, focus: i,
            tip: `${name}: ${real.path.join(' ')}${real.null ? ' (null move)' : ''}${real.ply > real.path.length ? ' …' : ''} · at ply ${real.ply}${real.qs ? ', in quiescence' : ''}`
              + ` · iteration ${real.depth}, selective depth ${real.seldepth}${real.moveNo ? ` · root move ${real.moveNo}` : ''}`
              + `${real.nodes ? ` · ${count(real.nodes)} nodes${share}` : ''}${follow}`,
          });
          continue;
        }
        this.label(ctx, t.root ?? '·', pad + 10 + f * 1.4, y, rgba(PAL.white, 0.95 * dim), f * 0.78, 'left', 700);
        const state = t.state ?? 'dive';
        this.label(ctx, `${glyph[state]} ${t.level}`, pad + 10 + f * 4.6, y, rgba(state === 'ext' ? PAL.orange : mix(t.c, PAL.white, 0.4), dim), f * 0.74, 'left', 600);
        if (own[i]) this.label(ctx, `d${own[i]}`, pad - 4 + w - 5, y, `rgba(200,210,240,${0.65 * dim})`, f * 0.66, 'right', 600);
        this.hits.push({
          x: pad - 4, y: y - rh / 2, w, h: rh, focus: i,
          tip: `${name} (as drawn; the engine does not say what its threads search): ${t.root ? `under ${t.root}` : 'under another root move'}, ply ${t.level} of ${t.target}, ${doing[state]}`
            + `${own[i] ? ` · completed depth ${own[i]}` : ''}${follow}`,
        });
      }
      if (n > shown) this.label(ctx, `+${n - shown} more`, pad + 10, top + shown * rh + rh / 2, 'rgba(200,210,240,0.5)', f * 0.68, 'left', 600);
    }

    drawCore(ctx, live) {
      const s = this.s;
      const c = s.pondering ? mix(PAL.violet, PAL.cyan, 0.3) : evalColor(s.v);
      const mateBeat = s.mate ? 0.15 * (0.5 + 0.5 * Math.sin(this.time * 9)) : 0;
      const r = this.R * 0.06 * (1 + 0.3 * this.pulse + 0.05 * Math.sin(this.time * (live ? 3 : 1.2)) + mateBeat);
      const g = ctx.createRadialGradient(this.cx, this.cy, 0, this.cx, this.cy, r * 3.2);
      g.addColorStop(0, rgba(PAL.white, live ? 0.8 : 0.5));
      g.addColorStop(0.25, rgba(c, live ? 0.7 : 0.4));
      g.addColorStop(0.6, rgba(c, 0.18));
      g.addColorStop(1, rgba(c, 0));
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(this.cx, this.cy, r * 3.2, 0, TAU);
      ctx.fill();
    }

    drawParticles(ctx, dt) {
      for (const p of this.particles) {
        p.life -= dt;
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        p.vx *= 1 - dt * 1.4;
        p.vy *= 1 - dt * 1.4;
      }
      this.particles = this.particles.filter((p) => p.life > 0);
      for (const p of this.particles) {
        const a = p.life / p.max;
        ctx.fillStyle = rgba(p.c, a);
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.size * (0.5 + a * 0.5), 0, TAU);
        ctx.fill();
      }
    }

    // The evaluation at each depth of this search, along the bottom.
    drawTrace(ctx) {
      if (!this.traceH) return;
      const s = this.s;
      const x0 = 10;
      const x1 = this.sw - 10;
      const y0 = this.h - this.traceH + 6;
      const y1 = this.h - 8;
      const mid = (y0 + y1) / 2;
      const half = (y1 - y0) / 2;
      ctx.fillStyle = 'rgba(255,255,255,0.025)';
      ctx.fillRect(x0, y0, x1 - x0, y1 - y0);
      ctx.strokeStyle = 'rgba(255,255,255,0.08)';
      ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(x0, mid); ctx.lineTo(x1, mid); ctx.stroke();
      const maxD = Math.max(12, ...s.trace.map((p) => p.d), ...s.prevTrace.map((p) => p.d)) + 1;
      const X = (d) => x0 + ((d - 1) / Math.max(1, maxD - 1)) * (x1 - x0);
      const Y = (v) => mid - Math.tanh(v / 3) * half * 0.92;
      const line = (tr, stroke, width) => {
        if (tr.length < 2) return;
        ctx.strokeStyle = stroke;
        ctx.lineWidth = width;
        ctx.beginPath();
        tr.forEach((p, i) => (i ? ctx.lineTo(X(p.d), Y(p.v)) : ctx.moveTo(X(p.d), Y(p.v))));
        ctx.stroke();
      };
      line(s.prevTrace, 'rgba(168,85,247,0.28)', 1);
      if (s.trace.length) {
        const tr = s.trace;
        // The area to the line: gold above level, magenta below.
        const g = ctx.createLinearGradient(0, y0, 0, y1);
        g.addColorStop(0, rgba(PAL.gold, 0.35));
        g.addColorStop(0.5, rgba(PAL.cyan, 0.05));
        g.addColorStop(1, rgba(PAL.pink, 0.35));
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.moveTo(X(tr[0].d), mid);
        for (const p of tr) ctx.lineTo(X(p.d), Y(p.v));
        ctx.lineTo(X(tr[tr.length - 1].d), mid);
        ctx.closePath();
        ctx.fill();
        ctx.globalCompositeOperation = 'lighter';
        line(tr, rgba(evalColor(s.v), 0.25), 5);
        line(tr, rgba(mix(evalColor(s.v), PAL.white, 0.4), 0.95), 1.5);
        for (const p of tr) {
          if (!p.jump) continue;
          // A fail high or low: the score leapt from one depth to the next.
          const c = p.jump > 0 ? PAL.gold : PAL.pink;
          ctx.strokeStyle = rgba(c, 0.6);
          ctx.beginPath(); ctx.moveTo(X(p.d), y0); ctx.lineTo(X(p.d), y1); ctx.stroke();
          this.glow(ctx, X(p.d), Y(p.v), 6, c, 1);
        }
        const last = tr[tr.length - 1];
        this.glow(ctx, X(last.d), Y(last.v), 7, PAL.white, 0.9);
        ctx.globalCompositeOperation = 'source-over';
      }
      this.label(ctx, 'EVAL BY DEPTH', x0 + 4, y0 + 8, 'rgba(200,210,240,0.35)', this.font * 0.62, 'left', 600);
    }

    drawHud(ctx, live) {
      const s = this.s;
      const f = this.font;
      const pad = 9;
      const stopped = typeof engineStopped === 'function' && engineStopped();
      // Top left: the depth.
      this.label(ctx, 'DEPTH', pad, pad + f * 0.4, 'rgba(200,210,240,0.55)', f * 0.62, 'left', 600);
      this.label(ctx, s.depth ? String(s.depth) : '–', pad, pad + f * 1.55, rgba(PAL.white, 0.95), f * 2, 'left', 700);
      if (s.seldepth > s.depth) {
        const dw = ctx.measureText(String(s.depth || '–')).width;
        this.label(ctx, `/${s.seldepth}`, pad + dw + 3, pad + f * 1.75, rgba(PAL.pink, 0.8), f * 0.95, 'left', 600);
      }
      // Top right: nodes, speed, time.
      const sw = this.sw;
      const shown = s.nodes + (live && s.nps ? s.nps * (performance.now() - s.nodesAt) / 1000 * 0.98 : 0);
      this.label(ctx, s.nodes ? count(shown) : '–', sw - pad, pad + f * 0.9, rgba(PAL.white, 0.95), f * 1.25, 'right', 700);
      this.label(ctx, 'NODES', sw - pad, pad + f * 1.9, 'rgba(200,210,240,0.55)', f * 0.62, 'right', 600);
      const sub = [s.nps ? `${count(s.nps)} n/s` : '', s.timeMs ? seconds(s.timeMs) : ''].filter(Boolean).join(' · ');
      if (sub) this.label(ctx, sub, sw - pad, pad + f * 2.85, 'rgba(200,210,240,0.75)', f * 0.78, 'right', 500);
      // Above the strip: the evaluation, the chances, the threads and the
      // hash (in the panels when there are panels).
      const by = this.h - this.traceH - this.bandH - pad;
      if (s.scoreText) {
        this.label(ctx, s.scoreText, pad, by - f * 0.2, rgba(mix(evalColor(s.v), PAL.white, 0.3), 1), f * 1.35, 'left', 700);
        if (s.wdl) this.wdlBar(ctx, pad, by + 3, Math.min(90, this.w * 0.22), s.wdl);
      }
      const T = this.mode ? 0 : s.threads || 0;
      const right = this.mode ? [] : [T ? `${T} thread${T === 1 ? '' : 's'}${T > MAX_VIS_THREADS ? ` (${MAX_VIS_THREADS} shown)` : ''}` : '',
        s.hashfull != null ? `hash ${Math.round(s.hashfull / 10)}%` : s.hashMB ? `hash ${s.hashMB} MB` : ''].filter(Boolean);
      right.forEach((t, i) => this.label(ctx, t, sw - pad, by - (right.length - 1 - i) * f * 1.05, 'rgba(200,210,240,0.7)', f * 0.78, 'right', 500));
      // What it is doing.
      const status = stopped ? 'STOPPED' : !live ? 'WAITING' : s.pondering ? `PONDERING${s.pv[0] ? ` · EXPECTS ${s.pv[0]}` : ''}` : 'SEARCHING';
      const sc = stopped ? 'rgba(200,210,240,0.45)' : !live ? 'rgba(200,210,240,0.5)' : s.pondering ? rgba(PAL.violet, 0.95) : rgba(PAL.cyan, 0.95);
      if (sw > 260) this.label(ctx, status, sw / 2, pad + f * 0.4, sc, f * 0.66, 'center', 700, 0.14);
    }

    // ------------------------------------------------------------------
    // The telemetry's panels
    // ------------------------------------------------------------------
    drawPanels(ctx, dt, live) {
      this.hits = [];
      if (!this.mode) return;
      const { w, h } = this;
      const pf = this.pf;
      const gap = pf * 0.9;
      const T = this.tele;
      const tm = T?.d.tm;
      const clockH = tm ? pf * 3.6 : 0;
      ctx.save();
      if (this.mode === 'col') {
        const x = this.sw + 2;
        const cw = w - x - 10;
        const y0 = 10;
        const y1 = h - 10;
        ctx.fillStyle = 'rgba(255,255,255,0.025)';
        ctx.beginPath(); ctx.roundRect(x - 6, y0 - 4, cw + 12, y1 - y0 + 8, 8); ctx.fill();
        const speedH = pf * 3.4;
        const threadsH = clamp((y1 - y0) * 0.17, pf * 3.2, pf * 5.5);
        let y = y0;
        if (tm) { this.drawClock(ctx, x, y, cw, clockH, live); y += clockH + gap; }
        const rootH = y1 - y - threadsH - speedH - gap * 2;
        this.drawRoot(ctx, x, y, cw, rootH, dt);
        y += rootH + gap;
        this.drawThreadDepths(ctx, x, y, cw, threadsH);
        this.drawSpeed(ctx, x, y + threadsH + gap, cw, speedH);
      } else {
        const y0 = h - this.traceH - this.bandH + 4;
        const bh = this.bandH - 8;
        const half = (w - 30) / 2;
        const lx = 10;
        const rx = lx + half + 10;
        ctx.fillStyle = 'rgba(255,255,255,0.025)';
        ctx.beginPath(); ctx.roundRect(4, y0 - 2, w - 8, bh + 4, 8); ctx.fill();
        this.drawRoot(ctx, lx, y0 + 2, half, bh - 4, dt);
        let y = y0 + 2;
        let left = bh - 4;
        if (tm) { this.drawClock(ctx, rx, y, half, clockH, live); y += clockH + gap * 0.6; left -= clockH + gap * 0.6; }
        const speedH = left >= pf * 7 ? pf * 3.2 : 0;
        this.drawThreadDepths(ctx, rx, y, half, left - (speedH ? speedH + gap * 0.6 : 0));
        if (speedH) this.drawSpeed(ctx, rx, y + left - speedH, half, speedH);
      }
      ctx.restore();
    }

    // The root moves by the share of the main thread's nodes spent on them.
    drawRoot(ctx, x, y, w, h, dt) {
      const pf = this.pf;
      const T = this.tele;
      const d = T?.d;
      this.label(ctx, 'ROOT EFFORT', x, y + pf * 0.5, 'rgba(200,210,240,0.5)', pf * 0.72, 'left', 700, 0.12);
      if (d?.best) this.label(ctx, `best ${d.best}`, x + w, y + pf * 0.5, rgba(PAL.gold, 0.9), pf * 0.82, 'right', 600);
      const top = y + pf * 1.5;
      const rowH = clamp(pf * 1.6, 13, 21);
      if (!d?.root.length) {
        this.label(ctx, d ? 'no root moves yet' : 'waiting for the search', x, top + rowH * 0.5, 'rgba(200,210,240,0.35)', pf * 0.82);
        return;
      }
      const rows = Math.max(1, Math.min(d.root.length, Math.floor((y + h - top) / rowH)));
      const nameW = pf * 3.9;
      const scoreW = pf * 3.6;
      const bx = x + nameW;
      const bw = Math.max(12, w - nameW - scoreW);
      const barH = clamp(rowH * 0.42, 5, 8);
      const sign = this.side === 'black' ? -1 : 1;
      const currFresh = this.s.curr && performance.now() - this.s.currAt < 1500;
      const k = Math.min(1, dt * 8);
      for (let i = 0; i < rows; i++) {
        const m = d.root[i];
        const mid = top + i * rowH + rowH / 2;
        const shown = T.eff.get(m.uci) ?? 0;
        const e = shown + (m.e - shown) * k;
        T.eff.set(m.uci, e);
        const best = m.san === d.best;
        const v = m.hasEval ? (m.isMate ? Math.sign(m.mate * sign || 1) * 10 : (m.cp * sign) / 100) : null;
        const c = m.hasEval ? evalColor(v) : [130, 140, 190];
        // The move, its bar and its score.
        this.label(ctx, m.san, x, mid, best ? rgba(PAL.gold, 1) : 'rgba(225,230,248,0.88)', pf * 0.9, 'left', best ? 700 : 500);
        if (currFresh && m.san === this.s.curr) this.glow(ctx, bx - pf * 0.45, mid, pf * 0.45, PAL.cyan, 0.9);
        ctx.fillStyle = 'rgba(255,255,255,0.05)';
        ctx.beginPath(); ctx.roundRect(bx, mid - barH / 2, bw, barH, barH / 2); ctx.fill();
        const fw = Math.max(barH, e * bw);
        const g = ctx.createLinearGradient(bx, 0, bx + fw, 0);
        g.addColorStop(0, rgba(c, 0.35));
        g.addColorStop(1, rgba(mix(c, PAL.white, best ? 0.35 : 0.1), best ? 1 : 0.85));
        ctx.fillStyle = g;
        ctx.beginPath(); ctx.roundRect(bx, mid - barH / 2, fw, barH, barH / 2); ctx.fill();
        if (best) {
          ctx.globalCompositeOperation = 'lighter';
          this.glow(ctx, bx + fw, mid, barH * 1.6, PAL.gold, 0.7);
          ctx.globalCompositeOperation = 'source-over';
        }
        const pct = `${Math.round(m.e * 100)}%`;
        if (e * bw + pf * 2.4 < bw) this.label(ctx, pct, bx + fw + 4, mid, 'rgba(200,210,240,0.5)', pf * 0.7);
        const score = m.hasEval && typeof formatEval === 'function' ? formatEval(m) : '·';
        this.label(ctx, score, x + w, mid, m.hasEval ? rgba(mix(c, PAL.white, 0.25), 0.95) : 'rgba(200,210,240,0.3)', pf * 0.88, 'right', 600);
        this.hits.push({ x, y: mid - rowH / 2, w, h: rowH,
          tip: `${m.san}: ${(m.e * 100).toFixed(1)}% of the main thread's nodes\n${m.hasEval ? `score ${score}` : 'no exact score yet'}${best ? '\nthe best move so far' : ''}` });
      }
      if (d.root.length > rows) {
        // What the rows left out, together.
        const rest = d.root.slice(rows).reduce((a, m) => a + m.e, 0);
        this.label(ctx, `+${d.root.length - rows} more · ${Math.round(rest * 100)}%`, x + w, Math.min(y + h, top + rows * rowH + pf * 0.6), 'rgba(200,210,240,0.35)', pf * 0.7, 'right');
      }
    }

    // The clock: the time used against the time planned, the stop target as
    // it stands and the hard limit.
    drawClock(ctx, x, y, w, h, live) {
      const pf = this.pf;
      const T = this.tele;
      const tm = T.d.tm;
      const now = performance.now();
      const t = T.d.t + (live ? now - T.at : 0);
      const target = tm.target ?? null;
      const goal = target ?? tm.soft;
      const max = Math.max(tm.hard || 0, tm.soft || 0, target || 0, t) * 1.04 || 1;
      const over = target != null && t > target;
      this.label(ctx, 'CLOCK', x, y + pf * 0.5, 'rgba(200,210,240,0.5)', pf * 0.72, 'left', 700, 0.12);
      this.label(ctx, `${seconds(t)} / ${seconds(goal)}`, x + w, y + pf * 0.5, over ? rgba(PAL.pink, 0.95) : 'rgba(225,230,248,0.9)', pf * 0.85, 'right', 600);
      const by = y + pf * 1.45;
      const bh = clamp(pf * 0.75, 6, 10);
      const X = (ms) => x + clamp(ms / max, 0, 1) * w;
      ctx.fillStyle = 'rgba(255,255,255,0.05)';
      ctx.beginPath(); ctx.roundRect(x, by, w, bh, bh / 2); ctx.fill();
      // Past the plan and past the hard limit.
      ctx.fillStyle = rgba(PAL.pink, 0.08);
      ctx.fillRect(X(tm.soft), by, X(tm.hard) - X(tm.soft), bh);
      ctx.fillStyle = rgba(PAL.red, 0.14);
      ctx.fillRect(X(tm.hard), by, x + w - X(tm.hard), bh);
      // The time used.
      const fw = X(t) - x;
      if (fw > 0) {
        const g = ctx.createLinearGradient(x, 0, x + w, 0);
        const stop = clamp((goal || max) / max, 0.01, 0.99);
        g.addColorStop(0, rgba(PAL.cyan, 0.85));
        g.addColorStop(stop, rgba(PAL.violet, 0.95));
        g.addColorStop(Math.min(0.995, stop + 0.005), rgba(PAL.pink, 0.95));
        g.addColorStop(1, rgba(PAL.red, 1));
        ctx.fillStyle = g;
        ctx.save();
        ctx.beginPath(); ctx.roundRect(x, by, w, bh, bh / 2); ctx.clip();
        ctx.fillRect(x, by, fw, bh);
        ctx.restore();
        if (live) {
          ctx.globalCompositeOperation = 'lighter';
          this.glow(ctx, x + fw, by + bh / 2, bh * 1.4, over ? PAL.pink : PAL.cyan, 0.9);
          ctx.globalCompositeOperation = 'source-over';
        }
      }
      // The marks: planned, the target (flaring as an iteration completes)
      // and the hard limit; named under the bar where there is room.
      const flare = Math.max(0, 1 - (now - (T.iterAt || 0)) / 600);
      // A fixed time a move: one mark, the time itself.
      const marks = tm.fixed ? [{ ms: tm.hard, c: PAL.red, a: 0.9, name: 'fixed' }] : [
        { ms: tm.soft, c: [220, 226, 245], a: 0.6, name: 'plan', dash: true },
        target != null && { ms: target, c: PAL.gold, a: 0.95, name: 'stop', wide: 1 + flare * 2 },
        { ms: tm.hard, c: PAL.red, a: 0.9, name: 'hard' },
      ].filter(Boolean);
      let lastX = -Infinity;
      for (const m of marks.sort((a, b) => a.ms - b.ms)) {
        const mx = X(m.ms);
        ctx.strokeStyle = rgba(m.c, m.a);
        ctx.lineWidth = m.wide ?? 1.2;
        ctx.setLineDash(m.dash ? [2, 2] : []);
        ctx.beginPath(); ctx.moveTo(mx, by - 3); ctx.lineTo(mx, by + bh + 3); ctx.stroke();
        ctx.setLineDash([]);
        if (m.wide && flare) {
          ctx.globalCompositeOperation = 'lighter';
          this.glow(ctx, mx, by + bh / 2, bh * (1 + flare * 2), PAL.gold, flare);
          ctx.globalCompositeOperation = 'source-over';
        }
        if (mx - lastX > pf * 2.6 && y + h >= by + bh + pf * 1.2) {
          this.label(ctx, m.name, clamp(mx, x + pf, x + w - pf), by + bh + pf * 0.75, rgba(m.c, 0.7), pf * 0.68, 'center', 600);
          lastX = mx;
        }
      }
      const f = (v) => (v == null ? '–' : `×${v.toFixed(2)}`);
      this.hits.push({ x, y, w, h,
        tip: tm.fixed ? `Time used ${seconds(t)} of a fixed ${seconds(tm.soft)} a move` : `Time used ${seconds(t)} of ${seconds(tm.soft)} planned\n`
          + `stop target ${target != null ? seconds(target) : 'set when the first iteration completes'} · hard limit ${seconds(tm.hard)}\n`
          + `falling eval ${f(tm.falling)} · best-move stability ${f(tm.reduction)}\n`
          + `instability ${f(tm.instability)} · node effort ${f(tm.effort)}\n`
          + `best-move changes ${tm.bmc?.toFixed(2) ?? '–'}` });
    }

    // Each search thread's completed depth, in the colours of its comet.
    drawThreadDepths(ctx, x, y, w, h) {
      const pf = this.pf;
      const th = this.tele?.d.threads ?? [];
      if (h < pf * 2.2) return;
      const lo = th.length ? Math.min(...th) : 0;
      const hi = th.length ? Math.max(...th) : 0;
      this.label(ctx, th.length > 1 ? `THREADS · ${th.length}` : 'THREAD', x, y + pf * 0.5, 'rgba(200,210,240,0.5)', pf * 0.72, 'left', 700, 0.12);
      if (th.length) this.label(ctx, lo === hi ? `depth ${hi}` : `depth ${lo}–${hi}`, x + w, y + pf * 0.5, 'rgba(225,230,248,0.85)', pf * 0.82, 'right', 600);
      const top = y + pf * 1.35;
      const bot = y + h - 1;
      if (!th.length || bot - top < 4) return;
      // From a little under the shallowest, so that a ply shows.
      const base = Math.max(0, lo - 3);
      const n = th.length;
      const gap = n > 32 ? 1 : 2;
      const bw = Math.max(1, Math.min(pf * 1.1, (w - gap * (n - 1)) / n));
      const step = bw + gap;
      th.forEach((dep, i) => {
        const bh = Math.max(2, ((dep - base) / Math.max(1, hi - base)) * (bot - top));
        const bx = x + i * step;
        const c = gradient(n === 1 ? 0 : i / (n - 1));
        ctx.fillStyle = rgba(c, dep === hi ? 0.95 : 0.6);
        ctx.fillRect(bx, bot - bh, bw, bh);
        if (i === 0) { ctx.fillStyle = rgba(PAL.white, 0.95); ctx.fillRect(bx, bot - bh, bw, 1.5); }
        this.hits.push({ x: bx - gap / 2, y: top, w: step, h: bot - top, tip: `${i ? `Thread ${i + 1}` : 'Main thread'}: depth ${dep}` });
      });
    }

    // The speed over this search, and the hash table's fill.
    drawSpeed(ctx, x, y, w, h) {
      const pf = this.pf;
      const T = this.tele;
      const nps = T?.nps ?? [];
      const hf = T?.d.hashfull ?? this.s.hashfull;
      const sw = w * 0.6;
      const hx = x + sw + pf;
      const hw = w - sw - pf;
      this.label(ctx, 'SPEED', x, y + pf * 0.5, 'rgba(200,210,240,0.5)', pf * 0.72, 'left', 700, 0.12);
      if (nps.length) this.label(ctx, `${count(nps[nps.length - 1])} n/s`, x + sw, y + pf * 0.5, 'rgba(225,230,248,0.85)', pf * 0.82, 'right', 600);
      this.label(ctx, 'HASH', hx, y + pf * 0.5, 'rgba(200,210,240,0.5)', pf * 0.72, 'left', 700, 0.12);
      if (hf != null) this.label(ctx, `${(hf / 10).toFixed(hf < 100 ? 1 : 0)}%`, x + w, y + pf * 0.5, 'rgba(225,230,248,0.85)', pf * 0.82, 'right', 600);
      const top = y + pf * 1.4;
      const bot = y + h - 1;
      if (nps.length > 1) {
        const hi = Math.max(...nps) * 1.08;
        const X = (i) => x + (i / (nps.length - 1)) * sw;
        const Y = (v) => bot - (v / hi) * (bot - top);
        const g = ctx.createLinearGradient(0, top, 0, bot);
        g.addColorStop(0, rgba(PAL.cyan, 0.3));
        g.addColorStop(1, rgba(PAL.cyan, 0));
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.moveTo(x, bot);
        nps.forEach((v, i) => ctx.lineTo(X(i), Y(v)));
        ctx.lineTo(x + sw, bot);
        ctx.closePath();
        ctx.fill();
        ctx.strokeStyle = rgba(mix(PAL.cyan, PAL.white, 0.3), 0.9);
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        nps.forEach((v, i) => (i ? ctx.lineTo(X(i), Y(v)) : ctx.moveTo(X(i), Y(v))));
        ctx.stroke();
      }
      // The hash: a bar in the colours of its ring.
      const bh = clamp(pf * 0.75, 6, 10);
      const hy = (top + bot) / 2 - bh / 2;
      ctx.fillStyle = 'rgba(255,255,255,0.05)';
      ctx.beginPath(); ctx.roundRect(hx, hy, hw, bh, bh / 2); ctx.fill();
      if (hf) {
        const g = ctx.createLinearGradient(hx, 0, hx + hw, 0);
        [0, 1 / 3, 2 / 3, 1].forEach((t) => g.addColorStop(t, rgba(gradient(t), 0.9)));
        ctx.fillStyle = g;
        ctx.save();
        ctx.beginPath(); ctx.roundRect(hx, hy, hw, bh, bh / 2); ctx.clip();
        ctx.fillRect(hx, hy, (hf / 1000) * hw, bh);
        ctx.restore();
      }
      const mb = this.s.hashMB;
      this.hits.push({ x: hx, y, w: hw, h, tip: `Hash table ${hf != null ? `${(hf / 10).toFixed(1)}% full` : ''}${mb ? ` of ${mb} MB` : ''}` });
    }

    // The panels' tooltip.
    hover(e) {
      this.mouse = e;
      const r = this.stage.getBoundingClientRect();
      const x = e.clientX - r.left;
      const y = e.clientY - r.top;
      const hit = this.hits.find((b) => x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h);
      if (!hit) { this.tip.hidden = true; return; }
      if (this.tip.textContent !== hit.tip) this.tip.textContent = hit.tip;
      this.tip.hidden = false;
      const tw = this.tip.offsetWidth;
      const th = this.tip.offsetHeight;
      this.tip.style.left = `${clamp(x + 12, 4, Math.max(4, this.w - tw - 4))}px`;
      this.tip.style.top = `${y + 16 + th > this.h ? Math.max(4, y - th - 8) : y + 16}px`;
    }

    drawBanners(ctx, dt) {
      for (const b of this.banners) b.life -= dt / b.max;
      this.banners = this.banners.filter((b) => b.life > 0);
      for (const b of this.banners) {
        const t = 1 - b.life;
        const a = Math.min(1, b.life * 2.5) * Math.min(1, t * 8);
        const big = b.kind === 'big';
        const note = b.kind === 'note';
        const size = this.font * (big ? 2.1 : b.kind === 'best' ? 1.1 : note ? 0.8 : 0.95) * (1 + (big ? 0.15 * t : 0));
        const y = big ? this.cy - this.R * 0.25 - t * 10 : b.kind === 'best' ? this.cy + this.R * 0.3 : note ? this.cy + this.R * 0.42 : this.cy - this.R * 0.16;
        ctx.save();
        ctx.shadowColor = rgba(b.c, (note ? 0.5 : 0.9) * a);
        ctx.shadowBlur = note ? 6 : 14;
        this.label(ctx, b.text, this.cx, y, rgba(b.c, a), size, 'center', 800, big ? 0.06 : 0.02);
        ctx.restore();
      }
    }

    // ------------------------------------------------------------------
    // Helpers
    // ------------------------------------------------------------------
    path(ctx, pts, straight) {
      if (pts.length < 2) return;
      ctx.beginPath();
      ctx.moveTo(pts[0][0], pts[0][1]);
      if (straight || pts.length < 3) {
        for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
      } else {
        for (let i = 1; i < pts.length - 1; i++) {
          const mx = (pts[i][0] + pts[i + 1][0]) / 2;
          const my = (pts[i][1] + pts[i + 1][1]) / 2;
          ctx.quadraticCurveTo(pts[i][0], pts[i][1], mx, my);
        }
        const l = pts[pts.length - 1];
        ctx.lineTo(l[0], l[1]);
      }
      ctx.stroke();
    }
    glow(ctx, x, y, r, c, a) {
      const g = ctx.createRadialGradient(x, y, 0, x, y, r);
      g.addColorStop(0, rgba(PAL.white, a));
      g.addColorStop(0.3, rgba(c, a * 0.8));
      g.addColorStop(1, rgba(c, 0));
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(x, y, r, 0, TAU);
      ctx.fill();
    }
    label(ctx, text, x, y, color, size, align = 'left', weight = 500, spacing = 0) {
      ctx.font = `${weight} ${size.toFixed(1)}px -apple-system, system-ui, "Segoe UI", sans-serif`;
      ctx.textAlign = align;
      ctx.textBaseline = 'middle';
      ctx.fillStyle = color;
      if ('letterSpacing' in ctx) ctx.letterSpacing = spacing ? `${(size * spacing).toFixed(1)}px` : '0px';
      ctx.fillText(text, x, y);
      if ('letterSpacing' in ctx) ctx.letterSpacing = '0px';
    }
    wdlBar(ctx, x, y, w, wdl) {
      // White's chances first; shown from the engine's side.
      const [a, d, b] = this.side === 'black' ? [wdl[2], wdl[1], wdl[0]] : wdl;
      const sum = a + d + b || 1;
      const h = 3;
      let at = x;
      for (const [v, c] of [[a, PAL.gold], [d, [150, 160, 190]], [b, PAL.pink]]) {
        const ww = (v / sum) * w;
        ctx.fillStyle = rgba(c, 0.85);
        ctx.fillRect(at, y, ww, h);
        at += ww;
      }
    }
  }

  // ----------------------------------------------------------------------
  // The loop: running while a visualizer can be seen.
  // ----------------------------------------------------------------------
  let raf = 0;
  let lastT = 0;
  function visible(sc) {
    const panel = sc.stage.closest('.engine');
    return enabled && sc.stage.isConnected && panel && !panel.hidden && sc.stage.offsetWidth > 0 && sc.stage.offsetHeight > 0;
  }
  function tick(t) {
    raf = 0;
    if (document.hidden) return;
    const dt = Math.min(0.05, lastT ? (t - lastT) / 1000 : 0.016);
    lastT = t;
    let any = false;
    for (const sc of Object.values(scenes)) {
      if (!visible(sc)) continue;
      any = true;
      sc.frame(dt);
    }
    if (any) raf = requestAnimationFrame(tick);
    else lastT = 0;
  }
  function wake() {
    if (!raf && enabled && !document.hidden) { lastT = 0; raf = requestAnimationFrame(tick); }
  }
  document.addEventListener('visibilitychange', wake);
  document.addEventListener('fullscreenchange', () => { for (const sc of Object.values(scenes)) sc.resize(); wake(); });

  const scene = (side) => (scenes[side] ??= new Scene(side));

  // The backend asks engines that can for their telemetry while this is on.
  function tellBackend() {
    try { window.board?.backend('engineViz', { on: enabled })?.catch?.(() => { /* an older backend */ }); } catch { /* none */ }
  }
  tellBackend();

  function setEnabled(on) {
    enabled = Boolean(on);
    tellBackend();
    try { localStorage.setItem(STORE_KEY, enabled ? '1' : '0'); } catch { /* not kept */ }
    for (const side of ['white', 'black']) {
      const panel = document.getElementById(`engine-${side}`);
      if (panel?.firstChild) sync(side, panel);
    }
    if (!enabled && document.fullscreenElement?.classList.contains('engine')) document.exitFullscreen?.();
    wake();
  }

  // The engine window's button, and the scene in place of its lines.
  function sync(side, panel) {
    const head = panel.querySelector('.head');
    if (!head) return;
    let btn = head.querySelector('.viz-toggle');
    if (!btn) {
      btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'viz-toggle';
      btn.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><g fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"><circle cx="12" cy="12" r="2.2"/><circle cx="12" cy="12" r="6" opacity=".55"/><circle cx="12" cy="12" r="9.5" opacity=".3"/><path d="M12 12l5.5-6.5M12 12l-7 3"/></g></svg>';
      btn.addEventListener('click', () => setEnabled(!enabled));
      head.append(btn);
    }
    btn.setAttribute('aria-pressed', String(enabled));
    btn.title = enabled ? 'Show the engine\'s lines' : 'Visualize the engine\'s search';
    btn.setAttribute('aria-label', btn.title);
    const sc = scene(side);
    if (enabled && sc.stage.parentNode !== panel) panel.insertBefore(sc.stage, panel.querySelector('.engine-sum'));
    panel.classList.toggle('viz', enabled);
    if (enabled) { sc.resize(); wake(); }
  }

  window.engineViz = {
    sync,
    feed(data) {
      if (!data?.side) return;
      scene(data.side).feed(data);
      wake();
    },
    telemetry(data) {
      if (!data?.side) return;
      scene(data.side).telemetry(data);
      wake();
    },
    ponderHit(data) {
      if (data?.side) scene(data.side).feed({ ...data, ponderHit: true, stats: true });
    },
    // A new game clears the scenes; a move an engine has just made bursts
    // out of its scene (once, however it is told).
    state(prev, next, newGame) {
      if (newGame) {
        for (const sc of Object.values(scenes)) { sc.s.prevTrace = []; sc.s.trace = []; sc.reset(); sc.threads = []; sc.tele = null; sc.teleLast = 0; }
        tellBackend(); // a backend started afresh has forgotten
        return;
      }
      const n = next?.moves?.length ?? 0;
      if (!prev || n !== (prev.moves?.length ?? 0) + 1) return;
      const before = n >= 2 ? next.moves[n - 2].fen : next.startFen;
      const mover = before?.split(' ')[1] === 'b' ? 'black' : 'white';
      if (next.players?.[mover]?.type !== 'engine' || !scenes[mover]) return;
      scenes[mover].moved(n - 1, next.moves[n - 1].san);
      wake();
    },
  };
})();
