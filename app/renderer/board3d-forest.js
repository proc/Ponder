// Mystical Forest 3D theme: handcrafted clay woodland chess pieces (turtles,
// snails, hollow stumps, Excalibur-in-the-stump, spellbook serpents, and
// crowned fairy mushrooms) plus living forest ambience (fluttering fairies,
// drifting leaves, mossy frame decor, and bioluminescent fireflies).
import * as THREE from './vendor/three/three.module.js';

export const FOREST_PIECE_TOPS = { p: 0.56, r: 0.88, n: 1.00, b: 0.92, q: 1.12, k: 1.24 };

// ---------------------------------------------------------------------------
// Procedural grassy & mossy PBR textures for the 3D Mystical Forest board.
// ---------------------------------------------------------------------------
function hash2(x, y) {
  const s = Math.sin(x * 127.1 + y * 311.7) * 43758.5453123;
  return s - Math.floor(s);
}
function smoothNoise(x, y, period) {
  const xi = Math.floor(x), yi = Math.floor(y);
  const xf = x - xi, yf = y - yi;
  const u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf);
  const x0 = ((xi % period) + period) % period, x1 = (x0 + 1) % period;
  const y0 = ((yi % period) + period) % period, y1 = (y0 + 1) % period;
  const a = hash2(x0, y0), b = hash2(x1, y0), c = hash2(x0, y1), d = hash2(x1, y1);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}
function fbm(x, y, period) {
  let val = 0, amp = 0.5, freq = 1;
  for (let o = 0; o < 4; o++) {
    val += amp * smoothNoise(x * freq, y * freq, period * freq);
    freq *= 2; amp *= 0.5;
  }
  return val;
}

function createTurfTextureSet({ size = 512, seed, light, dark, accent, isMoss, repeat = 1 }) {
  const [lr, lg, lb] = light;
  const [dr, dg, db] = dark;
  const [ar, ag, ab] = accent;

  const aCanvas = document.createElement('canvas');
  const bCanvas = document.createElement('canvas');
  aCanvas.width = aCanvas.height = size;
  bCanvas.width = bCanvas.height = size;
  const aCtx = aCanvas.getContext('2d');
  const bCtx = bCanvas.getContext('2d');
  const aImg = aCtx.createImageData(size, size);
  const bImg = bCtx.createImageData(size, size);
  const ad = aImg.data, bd = bImg.data;

  for (let y = 0; y < size; y++) {
    const ny = y / size;
    for (let x = 0; x < size; x++) {
      const nx = x / size;
      const patch = fbm(nx * 5 + seed, ny * 5 + seed * 1.3, 5);
      const bladeA = smoothNoise(nx * (isMoss ? 28 : 44) + seed, ny * (isMoss ? 28 : 14) + seed * 2.1, isMoss ? 28 : 44);
      const bladeB = smoothNoise(nx * 64 + seed * 3.7, ny * 64 + seed, 64);
      const tuft = smoothNoise(nx * 14 + seed * 5.1, ny * 14 + seed * 1.9, 14);
      const mix = Math.max(0, Math.min(1, patch * 0.55 + bladeA * 0.28 + bladeB * 0.17));

      let r = dr + (lr - dr) * mix;
      let g = dg + (lg - dg) * mix;
      let b = db + (lb - db) * mix;
      if (tuft > 0.72) {
        const k = ((tuft - 0.72) / 0.28) * 0.45;
        r += (ar - r) * k;
        g += (ag - g) * k;
        b += (ab - b) * k;
      }
      const idx = (y * size + x) * 4;
      ad[idx] = Math.max(0, Math.min(255, Math.round(r)));
      ad[idx + 1] = Math.max(0, Math.min(255, Math.round(g)));
      ad[idx + 2] = Math.max(0, Math.min(255, Math.round(b)));
      ad[idx + 3] = 255;

      const bump = Math.max(0, Math.min(255, Math.round((0.25 + 0.50 * bladeA + 0.25 * bladeB) * 255)));
      bd[idx] = bd[idx + 1] = bd[idx + 2] = bump;
      bd[idx + 3] = 255;
    }
  }
  aCtx.putImageData(aImg, 0, 0);
  bCtx.putImageData(bImg, 0, 0);

  const wrap = (canvas, isColor) => {
    const tex = new THREE.CanvasTexture(canvas);
    tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(repeat, repeat);
    tex.anisotropy = 8;
    if (isColor) tex.colorSpace = THREE.SRGBColorSpace;
    tex.needsUpdate = true;
    return tex;
  };
  return { map: wrap(aCanvas, true), bumpMap: wrap(bCanvas, false) };
}

let forestBoardTextures = null;
function loadForestImageTex(url, repeat = 1) {
  const loader = new THREE.TextureLoader();
  const tex = loader.load(url);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(repeat, repeat);
  tex.anisotropy = 8;
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}
export function getForestBoardTextures() {
  if (forestBoardTextures) return forestBoardTextures;
  const lightBump = createTurfTextureSet({ size: 256, seed: 2.3, light: [190, 218, 142], dark: [120, 162, 86], accent: [216, 236, 164], isMoss: false, repeat: 1 }).bumpMap;
  const darkBump = createTurfTextureSet({ size: 256, seed: 7.1, light: [86, 130, 64], dark: [34, 62, 32], accent: [118, 160, 78], isMoss: true, repeat: 1 }).bumpMap;
  forestBoardTextures = {
    // Sunlit meadow grass (photorealistic top-down grass & clover)
    light: { map: loadForestImageTex('./media/forest-grass.jpg', 1), bumpMap: lightBump },
    // Deep shadowed woodland moss & fern floor
    dark: { map: loadForestImageTex('./media/forest-moss.jpg', 1), bumpMap: darkBump },
    // Plush mossy woodland border frame
    frame: { map: loadForestImageTex('./media/forest-moss.jpg', 3), bumpMap: darkBump },
  };
  return forestBoardTextures;
}

// ---------------------------------------------------------------------------
// Geometry helpers
// ---------------------------------------------------------------------------
function mergeGeos(list) {
  const valid = list.filter(Boolean);
  let totalVerts = 0, totalIdx = 0;
  for (const g of valid) {
    totalVerts += g.attributes.position.count;
    totalIdx += g.index ? g.index.count : g.attributes.position.count;
  }
  const pos = new Float32Array(totalVerts * 3);
  const nor = new Float32Array(totalVerts * 3);
  const uvs = new Float32Array(totalVerts * 2);
  const idx = new Uint32Array(totalIdx);
  let v = 0, k = 0;
  for (const g of valid) {
    if (!g.attributes.normal) g.computeVertexNormals();
    const n = g.attributes.position.count;
    pos.set(g.attributes.position.array.subarray(0, n * 3), v * 3);
    nor.set(g.attributes.normal.array.subarray(0, n * 3), v * 3);
    if (g.attributes.uv) uvs.set(g.attributes.uv.array.subarray(0, n * 2), v * 2);
    if (g.index) {
      const arr = g.index.array;
      for (let i = 0; i < arr.length; i++) idx[k++] = arr[i] + v;
    } else {
      for (let i = 0; i < n; i++) idx[k++] = i + v;
    }
    v += n;
    g.dispose();
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  out.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  out.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  out.setIndex(new THREE.BufferAttribute(idx, 1));
  out.computeBoundingSphere();
  return out;
}

const tr = (g, x = 0, y = 0, z = 0) => { g.translate(x, y, z); return g; };
const rx = (g, a) => { g.rotateX(a); return g; };
const ry = (g, a) => { g.rotateY(a); return g; };
const rz = (g, a) => { g.rotateZ(a); return g; };
const sc = (g, x, y, z) => { g.scale(x, y, z); return g; };
const lathe = (pts, segs = 28) => new THREE.LatheGeometry(pts.map(([r, y]) => new THREE.Vector2(r, y)), segs);

function buckets() {
  return { clay: [], accent: [], accent2: [], leaf: [], metal: [], spot: [], dark: [], glow: [] };
}
function finalize(b) {
  const out = {};
  for (const k of ['clay', 'accent', 'accent2', 'leaf', 'metal', 'spot', 'dark', 'glow']) {
    if (b[k].length) out[k] = mergeGeos(b[k]);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Vibrant storybook woodland materials:
//   White = bright sunlit fairy-tale palette (ivory-pearl, jade-emerald,
//           coral-red toadstool, blossom-lavender, birch & gleaming silver)
//   Black = deep twilight-forest palette (dark mahogany, burnt caramel,
//           royal midnight-violet, deep burgundy, redwood & burnished gold)
// ---------------------------------------------------------------------------
const forestMatCache = {};

export function disposeForestMaterials() {
  for (const k of Object.keys(forestMatCache)) {
    const s = forestMatCache[k];
    for (const m of Object.values(s)) m.dispose();
    delete forestMatCache[k];
  }
}

export function getForestMaterials(white, glass, bumpTex, albedoTex) {
  const key = `${white ? 'w' : 'b'}${glass ? 'g' : ''}`;
  if (forestMatCache[key]) return forestMatCache[key];

  const makeClay = (hex, rough = 0.68) => (glass
    ? new THREE.MeshPhysicalMaterial({
        color: hex, map: albedoTex, bumpMap: bumpTex, bumpScale: 0.012,
        roughness: 0.08, clearcoat: 1, transparent: true, opacity: 0.84,
      })
    : new THREE.MeshPhysicalMaterial({
        color: hex, map: albedoTex, bumpMap: bumpTex, bumpScale: 0.020,
        roughness: rough, metalness: 0.02, clearcoat: 0.14, sheen: 0.25,
      }));

  // Primary body (birch/ivory-pearl for White; rich dark mahogany/chestnut for Black)
  const clay = makeClay(white ? 0xebe6d3 : 0x6b3822, 0.70);
  // Primary vibrant color (coral-red toadstool / emerald turtle shell / teal book for White;
  // deep midnight-violet cap / warm caramel snail shell / crimson book for Black)
  const accent = makeClay(white ? 0xe5594c : 0x523180, 0.56);
  // Secondary storybook color (fairy blossom-lavender for White; burnt caramel-ochre for Black)
  const accent2 = makeClay(white ? 0xd48ec2 : 0xb86532, 0.58);
  // Lush forest green (jade-emerald for White; deep pine-teal for Black)
  const leaf = makeClay(white ? 0x52b872 : 0x2d6b4f, 0.62);

  // Silver crowns & sword for White; antique burnished gold for Black
  const metal = new THREE.MeshPhysicalMaterial({
    color: white ? 0xe2ecf7 : 0xf0be4a,
    roughness: 0.20,
    metalness: 0.92,
    clearcoat: 0.68,
    envMapIntensity: 1.5,
  });

  // Crisp snow-white mushroom spots / cream book pages
  const spot = new THREE.MeshStandardMaterial({
    color: white ? 0xffffff : 0xf7e7c8,
    roughness: 0.55,
    metalness: 0.0,
  });

  // Dark hollow stump interior / eyes
  const dark = new THREE.MeshStandardMaterial({
    color: white ? 0x2a3624 : 0x220e07,
    roughness: 0.85,
  });

  // Enchanted bioluminescent crystal/wisp glow (sky-cyan/mint for White; warm amber-gold for Black)
  const glow = new THREE.MeshStandardMaterial({
    color: white ? 0x9ef5ff : 0xffd268,
    emissive: white ? 0x38d4e8 : 0xf28c24,
    emissiveIntensity: 1.3,
    roughness: 0.18,
  });

  const set = { clay, accent, accent2, leaf, metal, spot, dark, glow };
  forestMatCache[key] = set;
  return set;
}

// ---------------------------------------------------------------------------
// 7 Bespoke 3D Forest Piece Blueprints
// (White Pawn = Turtle, Black Pawn = Snail, plus Rook, Knight, Bishop, Queen, King)
// All face -Z natively.
// ---------------------------------------------------------------------------
const bpCache = {};

function buildTurtleBlueprint() {
  const base = buckets();
  // Classic domed turtle shell (wider oval carapace + scalloped lower rim)
  base.leaf.push(
    tr(sc(new THREE.SphereGeometry(0.27, 20, 14, 0, Math.PI * 2, 0, Math.PI * 0.54), 0.92, 0.88, 1.16), 0, 0.11, 0.04),
  );
  // Distinct pale-ivory underside plastron & scalloped shell rim
  base.clay.push(
    tr(sc(new THREE.CylinderGeometry(0.24, 0.26, 0.055, 16), 0.92, 1, 1.15), 0, 0.105, 0.04),
    // 4 chunky clearly visible turtle legs planted solidly on the ground
    tr(sc(new THREE.CylinderGeometry(0.055, 0.068, 0.11, 10), 1.0, 1.0, 1.15), -0.18, 0.055, -0.14),
    tr(sc(new THREE.CylinderGeometry(0.055, 0.068, 0.11, 10), 1.0, 1.0, 1.15), 0.18, 0.055, -0.14),
    tr(sc(new THREE.CylinderGeometry(0.055, 0.068, 0.11, 10), 1.0, 1.0, 1.15), -0.17, 0.055, 0.21),
    tr(sc(new THREE.CylinderGeometry(0.055, 0.068, 0.11, 10), 1.0, 1.0, 1.15), 0.17, 0.055, 0.21),
    // Cute little pointed tail sticking out the back (+Z)
    tr(rx(new THREE.ConeGeometry(0.042, 0.14, 8), 1.15), 0, 0.10, 0.37),
  );
  // Bold dark-outlined hexagonal tortoise scute plates on the domed shell
  base.dark.push(
    tr(sc(new THREE.CylinderGeometry(0.115, 0.132, 0.022, 6), 1.0, 1.0, 1.15), 0, 0.34, 0.04),
  );
  base.spot.push(
    tr(sc(new THREE.CylinderGeometry(0.095, 0.110, 0.026, 6), 1.0, 1.0, 1.15), 0, 0.346, 0.04),
  );
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2 + Math.PI / 6;
    const r = 0.175;
    const x = Math.cos(a) * r * 0.92;
    const z = 0.04 + Math.sin(a) * r * 1.15;
    base.dark.push(tr(sc(new THREE.SphereGeometry(0.062, 8, 6), 1.0, 0.42, 1.0), x, 0.235, z));
    base.spot.push(tr(sc(new THREE.SphereGeometry(0.048, 8, 6), 1.0, 0.46, 1.0), x, 0.244, z));
  }

  // Long, clearly extended curved turtle neck + big adorable raised head (-Z)
  const head = buckets();
  head.clay.push(
    // Extended curved neck reaching forward and upward out of the shell
    tr(rx(new THREE.CylinderGeometry(0.058, 0.072, 0.19, 12), 0.72), 0, 0.06, -0.06),
    // Expressive rounded turtle head with subtle snout
    tr(sc(new THREE.SphereGeometry(0.115, 16, 12), 0.92, 0.88, 1.22), 0, 0.16, -0.17),
    // Cute rounded lower jaw / chin
    tr(sc(new THREE.SphereGeometry(0.072, 12, 8), 0.95, 0.7, 1.15), 0, 0.115, -0.21),
  );
  // Big expressive dark turtle eyes + tiny bright catchlight dots
  head.dark.push(
    tr(new THREE.SphereGeometry(0.032, 10, 8), -0.082, 0.195, -0.22),
    tr(new THREE.SphereGeometry(0.032, 10, 8), 0.082, 0.195, -0.22),
  );
  head.spot.push(
    tr(new THREE.SphereGeometry(0.012, 6, 6), -0.095, 0.208, -0.238),
    tr(new THREE.SphereGeometry(0.012, 6, 6), 0.095, 0.208, -0.238),
  );

  return {
    base: finalize(base),
    parts: {
      head: { geo: finalize(head), pos: [0, 0.12, -0.20] },
    },
  };
}

function buildSnailBlueprint() {
  const base = buckets();
  // Deep mahogany gliding snail foot body (facing -Z)
  base.clay.push(
    tr(sc(new THREE.SphereGeometry(0.16, 16, 12), 0.85, 0.52, 2.25), 0, 0.075, 0.0),
    // Raised neck & head at front (-Z)
    tr(rx(new THREE.CylinderGeometry(0.07, 0.09, 0.18, 12), -0.42), 0, 0.15, -0.24),
    tr(sc(new THREE.SphereGeometry(0.088, 14, 10), 1.0, 0.9, 1.1), 0, 0.23, -0.29),
  );
  // Warm burnt-caramel / amber coiled spiral snail shell perched on the back
  base.accent2.push(
    tr(ry(new THREE.TorusGeometry(0.15, 0.095, 14, 24), Math.PI / 2), 0, 0.26, 0.07),
    tr(sc(new THREE.SphereGeometry(0.13, 14, 12), 1.25, 1.0, 1.0), 0, 0.26, 0.07),
  );
  // Decorative golden-cream spiral whorl rings on both sides of the shell
  base.metal.push(
    tr(ry(new THREE.TorusGeometry(0.09, 0.018, 8, 18), Math.PI / 2), -0.11, 0.26, 0.07),
    tr(ry(new THREE.TorusGeometry(0.09, 0.018, 8, 18), Math.PI / 2), 0.11, 0.26, 0.07),
  );

  // Cute swaying eye-stalk antennae
  const makeAnt = (sign) => {
    const a = buckets();
    a.clay.push(tr(rz(rx(new THREE.CylinderGeometry(0.016, 0.022, 0.17, 8), -0.25), sign * -0.22), sign * 0.02, 0.08, -0.02));
    a.glow.push(tr(new THREE.SphereGeometry(0.028, 10, 8), sign * 0.04, 0.165, -0.045));
    return finalize(a);
  };

  return {
    base: finalize(base),
    parts: {
      antL: { geo: makeAnt(-1), pos: [-0.045, 0.27, -0.32] },
      antR: { geo: makeAnt(1), pos: [0.045, 0.27, -0.32] },
    },
  };
}

function buildStumpRookBlueprint() {
  const base = buckets();
  // Gnarled tapered tree stump trunk
  base.clay.push(
    lathe([
      [0, 0], [0.34, 0], [0.29, 0.10], [0.25, 0.26],
      [0.24, 0.56], [0.26, 0.68], [0.21, 0.70], [0.18, 0.67], [0, 0.67],
    ], 14),
  );
  // 5 flared roots gripping the ground
  for (let i = 0; i < 5; i++) {
    const a = (i / 5) * Math.PI * 2 + 0.3;
    const root = ry(rz(new THREE.ConeGeometry(0.095, 0.32, 7), -0.45), -a);
    base.clay.push(tr(root, Math.cos(a) * 0.25, 0.13, Math.sin(a) * 0.25));
  }
  // Moss cushions nestled on the stump's roots & rim
  base.leaf.push(
    tr(sc(new THREE.SphereGeometry(0.11, 10, 8), 1.2, 0.45, 1.0), -0.22, 0.10, -0.14),
    tr(sc(new THREE.SphereGeometry(0.10, 10, 8), 1.1, 0.45, 1.1), 0.22, 0.11, 0.12),
    tr(sc(new THREE.SphereGeometry(0.09, 10, 8), 1.3, 0.40, 0.9), 0.14, 0.68, -0.12),
  );
  // Tree rings on top
  base.spot.push(
    tr(rx(new THREE.TorusGeometry(0.15, 0.012, 6, 20), Math.PI / 2), 0, 0.685, 0),
    tr(rx(new THREE.TorusGeometry(0.085, 0.010, 6, 16), Math.PI / 2), 0, 0.685, 0),
  );
  // Hollow dark doorway on front (-Z) + warm glowing interior wisp
  base.dark.push(
    tr(new THREE.BoxGeometry(0.14, 0.24, 0.07), 0, 0.16, -0.225),
    tr(rx(new THREE.CylinderGeometry(0.07, 0.07, 0.07, 12), Math.PI / 2), 0, 0.28, -0.225),
  );
  base.glow.push(
    tr(new THREE.SphereGeometry(0.042, 10, 8), 0, 0.19, -0.23),
  );

  // Animated little emerald forest sprout on top of the stump
  const sprout = buckets();
  sprout.leaf.push(
    tr(new THREE.CylinderGeometry(0.015, 0.020, 0.15, 8), 0, 0.075, 0),
    tr(rz(sc(new THREE.SphereGeometry(0.062, 10, 8), 1.4, 0.35, 0.8), 0.45), -0.06, 0.145, 0),
    tr(rz(sc(new THREE.SphereGeometry(0.062, 10, 8), 1.4, 0.35, 0.8), -0.45), 0.06, 0.145, 0),
  );
  sprout.glow.push(tr(new THREE.SphereGeometry(0.028, 8, 8), 0, 0.17, 0));

  return {
    base: finalize(base),
    parts: {
      sprout: { geo: finalize(sprout), pos: [0, 0.68, 0] },
    },
  };
}

function buildForestHorseKnightBlueprint() {
  const base = buckets();
  // Mossy woodland pedestal base
  base.clay.push(
    lathe([
      [0, 0], [0.33, 0], [0.31, 0.06], [0.26, 0.13], [0.23, 0.22], [0, 0.22],
    ], 20),
  );
  // Lush moss collar & tiny blossoms around the base
  base.leaf.push(
    tr(rx(new THREE.TorusGeometry(0.28, 0.032, 8, 20), Math.PI / 2), 0, 0.09, 0),
    tr(sc(new THREE.SphereGeometry(0.08, 10, 8), 1.3, 0.45, 1.0), -0.22, 0.06, -0.14),
    tr(sc(new THREE.SphereGeometry(0.08, 10, 8), 1.2, 0.45, 1.1), 0.22, 0.06, 0.12),
  );
  base.accent2.push(
    tr(new THREE.SphereGeometry(0.036, 8, 6), -0.24, 0.095, -0.14),
    tr(new THREE.SphereGeometry(0.034, 8, 6), 0.23, 0.095, 0.12),
  );

  // Articulated Sculpted Forest Horse Head & Neck (facing -Z natively)
  const head = buckets();
  const s = new THREE.Shape();
  const pts = [
    [-0.22, -0.02], [0.20, -0.02], [0.18, 0.08], [0.12, 0.18],
    [0.10, 0.28], [0.20, 0.30], [0.35, 0.32], [0.42, 0.38],
    [0.39, 0.46], [0.28, 0.50], [0.16, 0.55], [0.10, 0.63],
    [0.06, 0.73], [0.00, 0.64], [-0.07, 0.71], [-0.13, 0.60],
    [-0.18, 0.51], [-0.26, 0.39], [-0.30, 0.22], [-0.27, 0.08],
  ];
  s.moveTo(...pts[0]);
  for (const p of pts.slice(1)) s.lineTo(...p);
  s.closePath();
  const headGeo = new THREE.ExtrudeGeometry(s, {
    depth: 0.16,
    bevelEnabled: true,
    bevelThickness: 0.052,
    bevelSize: 0.036,
    bevelSegments: 4,
    curveSegments: 8,
  });
  headGeo.translate(0, 0, -0.08);
  headGeo.rotateY(Math.PI / 2); // +X snout -> -Z forward
  head.clay.push(headGeo);

  // Enchanted Leafy Mane running down the back of the horse's neck (+Z)
  for (let i = 0; i < 6; i++) {
    const t = i / 5;
    const leafFrond = rx(sc(new THREE.SphereGeometry(0.075 - t * 0.01, 10, 8), 0.9, 1.35, 0.55), -0.45 + t * 0.3);
    head.leaf.push(tr(leafFrond, 0, 0.60 - t * 0.46, 0.19 + Math.sin(t * Math.PI) * 0.14));
  }
  // Tiny fairy blossoms woven into the leafy mane
  head.accent2.push(
    tr(new THREE.SphereGeometry(0.038, 8, 6), 0, 0.52, 0.28),
    tr(new THREE.SphereGeometry(0.036, 8, 6), 0, 0.34, 0.34),
  );
  // Delicate metallic woodland bridle & forehead brow-band
  head.metal.push(
    tr(rx(new THREE.TorusGeometry(0.102, 0.015, 8, 16), 0.32), 0, 0.39, -0.29),
    tr(rx(new THREE.BoxGeometry(0.15, 0.035, 0.24), 0.34), 0, 0.51, -0.19),
  );
  // Glowing enchanted forest horse eyes + nostril dots
  head.glow.push(
    tr(new THREE.SphereGeometry(0.032, 10, 8), -0.122, 0.49, -0.15),
    tr(new THREE.SphereGeometry(0.032, 10, 8), 0.122, 0.49, -0.15),
  );
  head.dark.push(
    tr(new THREE.SphereGeometry(0.018, 8, 6), -0.095, 0.38, -0.37),
    tr(new THREE.SphereGeometry(0.018, 8, 6), 0.095, 0.38, -0.37),
  );

  // Animated leafy forelock / fairy crest atop the horse's brow
  const crest = buckets();
  crest.leaf.push(
    tr(rx(sc(new THREE.ConeGeometry(0.048, 0.17, 6), 1, 1, 0.7), 0.95), 0, 0.03, 0.07),
  );
  crest.glow.push(tr(new THREE.OctahedronGeometry(0.030, 0), 0, 0.02, -0.02));

  return {
    base: finalize(base),
    parts: {
      head: { geo: finalize(head), pos: [0, 0.20, 0.04] },
      crest: { geo: finalize(crest), pos: [0, 0.85, 0.06] },
    },
  };
}

function buildForestBishopBlueprint() {
  const base = buckets();
  // Mossy flared pedestal + slender woodland druid robe
  base.clay.push(
    lathe([
      [0, 0], [0.31, 0], [0.29, 0.06], [0.23, 0.14],
      [0.14, 0.28], [0.12, 0.50], [0.19, 0.56], [0.19, 0.60], [0.11, 0.62], [0, 0.62],
    ], 22),
  );
  // Lush leafy collar & mossy rim around base
  base.leaf.push(
    tr(rx(new THREE.TorusGeometry(0.27, 0.028, 8, 20), Math.PI / 2), 0, 0.08, 0),
    tr(rx(new THREE.TorusGeometry(0.195, 0.022, 8, 20), Math.PI / 2), 0, 0.58, 0),
    // Pointed leaf shoulder petals
    tr(rz(sc(new THREE.ConeGeometry(0.08, 0.19, 6), 1, 1, 0.6), 0.9), -0.18, 0.54, 0),
    tr(rz(sc(new THREE.ConeGeometry(0.08, 0.19, 6), 1, 1, 0.6), -0.9), 0.18, 0.54, 0),
  );
  // Iconic Tall Cleft Bishop Miter (unmistakable split miter silhouette!)
  const miterHalf = (zSign) => {
    const g = sc(new THREE.ConeGeometry(0.155, 0.38, 14), 1.0, 1.0, 0.64);
    rx(g, zSign * 0.24);
    tr(g, 0, 0.82, zSign * 0.055);
    return g;
  };
  base.leaf.push(miterHalf(-1), miterHalf(1));
  // Metallic filigree miter band & brow trim
  base.metal.push(
    tr(rx(new THREE.TorusGeometry(0.155, 0.018, 8, 20), Math.PI / 2), 0, 0.67, 0),
    tr(rx(new THREE.BoxGeometry(0.032, 0.26, 0.03), -0.24), 0, 0.81, -0.125),
  );
  // Glowing brow gem
  base.glow.push(
    tr(sc(new THREE.OctahedronGeometry(0.044, 0), 0.9, 1.25, 0.6), 0, 0.80, -0.148),
  );

  // Animated glowing woodland dewdrop finial & delicate orbiting leaf-halo
  const finial = buckets();
  finial.metal.push(
    tr(new THREE.SphereGeometry(0.052, 12, 10), 0, 0.02, 0),
    rx(new THREE.TorusGeometry(0.21, 0.012, 8, 26), Math.PI / 2),
  );
  finial.glow.push(
    tr(new THREE.OctahedronGeometry(0.042, 0), 0, 0.09, 0),
  );

  return {
    base: finalize(base),
    parts: {
      finial: { geo: finalize(finial), pos: [0, 1.02, 0] },
    },
  };
}

function buildForestQueenBlueprint() {
  const base = buckets();
  // Tall graceful flared fairy-blossom gown
  base.clay.push(
    lathe([
      [0, 0], [0.34, 0], [0.32, 0.07], [0.25, 0.16],
      [0.17, 0.30], [0.13, 0.58], [0.22, 0.67], [0.22, 0.72],
      [0.16, 0.76], [0.25, 0.90], [0.15, 0.87], [0, 0.85],
    ], 26),
  );
  // Layered blossom petals draping the gown + leafy waist belt
  base.leaf.push(
    tr(rx(new THREE.TorusGeometry(0.29, 0.028, 8, 22), Math.PI / 2), 0, 0.09, 0),
    tr(rx(new THREE.TorusGeometry(0.155, 0.022, 8, 20), Math.PI / 2), 0, 0.48, 0),
  );
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2;
    const petal = ry(rz(sc(new THREE.SphereGeometry(0.08, 10, 8), 0.7, 1.75, 0.55), 0.22), -a);
    base.accent2.push(tr(petal, Math.cos(a) * 0.19, 0.32, Math.sin(a) * 0.19));
  }
  // Wide, dramatic, unmistakable 6-spired flared Royal Queen Coronet Crown!
  base.metal.push(
    tr(rx(new THREE.TorusGeometry(0.23, 0.022, 8, 26), Math.PI / 2), 0, 0.70, 0),
    tr(rx(new THREE.TorusGeometry(0.24, 0.024, 8, 26), Math.PI / 2), 0, 0.89, 0),
  );
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2;
    const spike = ry(rz(new THREE.ConeGeometry(0.052, 0.26, 6), -0.36), -a);
    base.metal.push(tr(spike, Math.cos(a) * 0.255, 0.98, Math.sin(a) * 0.255));
    // Bright blossom/pearl orb perched on every spire tip!
    base.accent2.push(tr(new THREE.SphereGeometry(0.044, 10, 8), Math.cos(a) * 0.30, 1.10, Math.sin(a) * 0.30));
  }

  // Animated floating fairy crystal & blossom halo hovering inside the Queen's crown
  const crown = buckets();
  crown.glow.push(sc(new THREE.OctahedronGeometry(0.088, 0), 1.0, 1.4, 1.0));
  crown.metal.push(rx(new THREE.TorusGeometry(0.14, 0.013, 8, 22), Math.PI / 2));

  return {
    base: finalize(base),
    parts: {
      crown: { geo: finalize(crown), pos: [0, 1.06, 0] },
    },
  };
}

function buildToadstoolKingBlueprint() {
  const base = buckets();
  // Tallest sturdy mushroom stalk (ivory-pearl for White, dark mahogany for Black)
  base.clay.push(
    lathe([
      [0, 0], [0.27, 0], [0.22, 0.09], [0.17, 0.28],
      [0.16, 0.56], [0.20, 0.64], [0, 0.64],
    ], 24),
  );
  // Iconic wide domed Toadstool Cap (bright coral-red Amanita for White;
  // royal midnight-violet enchanted cap for Black)
  base.accent.push(
    lathe([
      [0, 0.58], [0.35, 0.59], [0.38, 0.65], [0.36, 0.78],
      [0.29, 0.90], [0.18, 0.98], [0.08, 1.01], [0, 1.02],
    ], 28),
  );
  // Iconic raised cream-white toadstool spots all around the cap!
  const spots = [
    [0.24, 0.89, 0.045], [-0.23, 0.88, 0.044], [0.02, 0.92, 0.042],
    [0.31, 0.76, 0.046], [-0.30, 0.77, 0.046], [0.16, 0.74, 0.044],
    [-0.17, 0.73, 0.042], [0.28, 0.68, 0.038], [-0.28, 0.68, 0.038],
  ];
  for (let i = 0; i < 10; i++) {
    const a = (i / 10) * Math.PI * 2 + 0.2;
    const tier = i % 2;
    const r = tier === 0 ? 0.345 : 0.255;
    const y = tier === 0 ? 0.73 : 0.88;
    base.spot.push(tr(new THREE.SphereGeometry(tier === 0 ? 0.044 : 0.040, 10, 8), Math.cos(a) * r, y, Math.sin(a) * r));
  }
  // Glowing gill ring beneath the toadstool cap
  base.glow.push(tr(rx(new THREE.TorusGeometry(0.24, 0.020, 8, 24), Math.PI / 2), 0, 0.585, 0));

  // Grand Royal Monarch Crown resting proudly atop the toadstool
  const crown = buckets();
  crown.metal.push(
    tr(rx(new THREE.TorusGeometry(0.155, 0.024, 8, 24), Math.PI / 2), 0, 0.025, 0),
    tr(rx(new THREE.TorusGeometry(0.165, 0.016, 8, 24), Math.PI / 2), 0, 0.075, 0),
  );
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2;
    const tall = i % 2 === 0 ? 0.145 : 0.105;
    const prong = ry(rz(new THREE.ConeGeometry(0.028, tall, 5), -0.15), -a);
    crown.metal.push(tr(prong, Math.cos(a) * 0.158, 0.04 + tall * 0.5, Math.sin(a) * 0.158));
    crown.spot.push(tr(new THREE.SphereGeometry(0.022, 8, 6), Math.cos(a) * 0.17, 0.045 + tall, Math.sin(a) * 0.17));
  }
  crown.glow.push(tr(sc(new THREE.OctahedronGeometry(0.052, 0), 1, 1.35, 1), 0, 0.15, 0));

  return {
    base: finalize(base),
    parts: {
      crown: { geo: finalize(crown), pos: [0, 1.00, 0] },
    },
  };
}

function getForestBlueprint(letter) {
  const white = letter === letter.toUpperCase();
  const type = letter.toLowerCase();
  const key = type === 'p' ? (white ? 'P' : 'p') : type;
  if (bpCache[key]) return bpCache[key];
  let bp;
  if (key === 'P') bp = buildTurtleBlueprint();
  else if (key === 'p') bp = buildSnailBlueprint();
  else if (type === 'r') bp = buildStumpRookBlueprint();
  else if (type === 'n') bp = buildForestHorseKnightBlueprint();
  else if (type === 'b') bp = buildForestBishopBlueprint();
  else if (type === 'q') bp = buildForestQueenBlueprint();
  else bp = buildToadstoolKingBlueprint();
  bpCache[key] = bp;
  return bp;
}

function addBuckets(parent, b, mats) {
  for (const slot of ['clay', 'accent', 'accent2', 'leaf', 'metal', 'spot', 'dark', 'glow']) {
    if (!b[slot]) continue;
    const m = new THREE.Mesh(b[slot], mats[slot]);
    m.castShadow = true;
    m.receiveShadow = true;
    parent.add(m);
  }
}

let forestPhase = 0;
export function createForestPiece(letter, mats) {
  const type = letter.toLowerCase();
  const white = letter === letter.toUpperCase();
  const bp = getForestBlueprint(letter);
  const root = new THREE.Group();
  const bodyRoot = new THREE.Group();
  root.add(bodyRoot);
  addBuckets(bodyRoot, bp.base, mats);

  const rig = { bodyRoot };
  for (const [name, def] of Object.entries(bp.parts)) {
    const node = new THREE.Group();
    node.position.set(...def.pos);
    node.userData.basePos = def.pos.slice();
    addBuckets(node, def.geo, mats);
    bodyRoot.add(node);
    rig[name] = node;
  }

  root.userData = {
    letter,
    type,
    white,
    forest: true,
    rig,
    phase: (forestPhase++ * 1.6180339) % (Math.PI * 2),
    selected: false,
    inCheck: false,
    dragging: false,
    moveState: null,
    settleUntil: 0,
  };
  return root;
}

export function animateForestPiece(mesh, timeSec) {
  const ud = mesh.userData;
  const { type, white, rig, phase, selected, inCheck, dragging, moveState, settleUntil, dying } = ud;
  const t = timeSec + phase;
  const br = rig.bodyRoot;
  br.position.set(0, 0, 0);
  br.rotation.set(0, 0, 0);
  br.scale.set(1, 1, 1);

  if (dying) {
    const tremor = (1 - dying.flight) * 0.1;
    br.rotation.z = Math.sin(timeSec * 44 + phase) * tremor;
    br.rotation.x = Math.cos(timeSec * 38 + phase) * tremor;
    if (rig.crown) rig.crown.rotation.y = timeSec * 10;
    if (rig.sword) rig.sword.position.y = rig.sword.userData.basePos[1] + 0.18;
    return;
  }

  if (selected && !dragging && !moveState) {
    br.position.y = 0.045 + 0.025 * Math.sin(timeSec * 5.2);
  }
  if (dragging) {
    br.rotation.x = 0.12 * Math.sin(timeSec * 4.5);
    br.rotation.z = 0.09 * Math.cos(timeSec * 3.8);
  }
  if (moveState) {
    const mt = moveState.t;
    const lunge = moveState.isCapture ? Math.sin(Math.PI * mt) * 0.25 : Math.sin(Math.PI * mt) * 0.12;
    const cos = Math.cos(-mesh.rotation.y), sin = Math.sin(-mesh.rotation.y);
    const lx = moveState.dirX * cos - moveState.dirZ * sin;
    const lz = moveState.dirX * sin + moveState.dirZ * cos;
    br.rotation.x = lz * lunge;
    br.rotation.z = -lx * lunge;
  } else if (settleUntil > timeSec) {
    const p = 1 - (settleUntil - timeSec) / 0.35;
    const bounce = Math.sin(p * Math.PI * 2.5) * Math.exp(-p * 5) * 0.07;
    br.scale.set(1 + bounce * 0.5, 1 - bounce, 1 + bounce * 0.5);
  }
  if (inCheck && type === 'k') {
    br.rotation.z += Math.sin(timeSec * 28) * 0.055;
  }

  const speed = selected || dragging || moveState ? 2.4 : 1.0;

  if (type === 'p' && white && rig.head) {
    // Turtle head bobs and peeks curiously left/right
    rig.head.rotation.y = 0.24 * Math.sin(t * 1.4 * speed);
    rig.head.rotation.x = 0.10 * Math.sin(t * 2.2 * speed) - (selected ? 0.16 : 0);
  } else if (type === 'p' && !white && rig.antL && rig.antR) {
    // Snail eye-stalk antennae wiggle & sway
    rig.antL.rotation.z = 0.16 * Math.sin(t * 2.6 * speed);
    rig.antL.rotation.x = 0.14 * Math.cos(t * 2.1 * speed);
    rig.antR.rotation.z = -0.16 * Math.sin(t * 2.6 * speed + 0.7);
    rig.antR.rotation.x = 0.14 * Math.cos(t * 2.1 * speed + 0.5);
  } else if (type === 'r' && rig.sprout) {
    // Forest sprout sways gently atop the hollow stump
    rig.sprout.rotation.z = 0.12 * Math.sin(t * 1.8 * speed);
    rig.sprout.rotation.y = 0.35 * Math.sin(t * 0.9);
  } else if (type === 'n' && rig.head) {
    // Woodland horse head nods proudly in idle and rears during its leap!
    const hp = rig.head.userData.basePos;
    if (moveState) {
      const mt = moveState.t;
      rig.head.rotation.x = Math.sin(Math.PI * mt) * (moveState.isCapture ? 0.34 : 0.26) - (mt > 0.75 ? (mt - 0.75) * 0.8 : 0);
      rig.head.position.y = hp[1] + Math.sin(Math.PI * mt) * 0.04;
    } else {
      rig.head.rotation.x = 0.07 * Math.sin(t * 1.9 * speed) + (selected ? 0.12 : 0);
      rig.head.rotation.y = 0.06 * Math.sin(t * 1.1);
      rig.head.position.y = hp[1] + 0.008 * Math.sin(t * 1.9 * speed);
    }
    if (rig.crest) rig.crest.rotation.x = -0.12 * Math.sin(t * 3.0 * speed);
  } else if (type === 'b' && rig.finial) {
    // Glowing dewdrop finial & orbiting halo gently bob and spin atop the cleft miter
    const fp = rig.finial.userData.basePos;
    rig.finial.position.y = fp[1] + 0.018 * Math.sin(t * 2.2 * speed) + (selected ? 0.03 : 0);
    rig.finial.rotation.y = timeSec * (selected || moveState ? 3.2 : 0.85) + phase;
    rig.finial.rotation.x = 0.22 * Math.sin(t * 1.4);
  } else if ((type === 'q' || type === 'k') && rig.crown) {
    // Sparkling fairy/royal crown gently bobs and gleams
    const bp = rig.crown.userData.basePos;
    rig.crown.position.y = bp[1] + 0.016 * Math.sin(t * 2.2 * speed) + (selected ? 0.035 : 0);
    rig.crown.rotation.y = timeSec * (selected || moveState ? 2.6 : 0.45) + phase;
  }
}

// ---------------------------------------------------------------------------
// Living 3D Enchanted Forest Ambience:
//   - Moss tufts, tiny glowing corner mushrooms, and resting leaves on the frame
//   - 6 fluttering glowing fairies with rapidly flapping translucent wings
//   - 22 drifting 3D leaves spiraling softly through the forest air
//   - 65 bioluminescent fireflies / forest spores
// ---------------------------------------------------------------------------
export function createForestAmbience(softDotTexture) {
  const group = new THREE.Group();
  const disposables = [];

  // 1. Frame decorations: plush moss cushions, 3D grass-blade tufts, wildflowers,
  //    and tiny glowing corner mushrooms around the outer mossy border.
  const mossMat = new THREE.MeshStandardMaterial({ color: 0x3f7032, roughness: 0.92 });
  const mossBrightMat = new THREE.MeshStandardMaterial({ color: 0x5d9442, roughness: 0.88 });
  const grassBladeMat = new THREE.MeshStandardMaterial({ color: 0x6ca848, roughness: 0.8, side: THREE.DoubleSide });
  const flowerMat = new THREE.MeshStandardMaterial({ color: 0xfff0a8, emissive: 0xe8c454, emissiveIntensity: 0.6, roughness: 0.4 });
  const stemMat = new THREE.MeshStandardMaterial({ color: 0xd8d8b8, roughness: 0.7 });
  const capGlowA = new THREE.MeshStandardMaterial({ color: 0x7ef58a, emissive: 0x32c458, emissiveIntensity: 0.9, roughness: 0.3 });
  const capGlowB = new THREE.MeshStandardMaterial({ color: 0xffb86c, emissive: 0xe87b28, emissiveIntensity: 0.85, roughness: 0.3 });
  const mossGeo = new THREE.SphereGeometry(0.18, 10, 8);
  const bladeGeo = new THREE.ConeGeometry(0.032, 0.24, 4);
  bladeGeo.translate(0, 0.12, 0);
  const flowerGeo = new THREE.SphereGeometry(0.035, 8, 6);
  const miniStemGeo = new THREE.CylinderGeometry(0.025, 0.032, 0.14, 8);
  const miniCapGeo = new THREE.SphereGeometry(0.075, 10, 8, 0, Math.PI * 2, 0, Math.PI * 0.58);
  disposables.push(
    mossMat, mossBrightMat, grassBladeMat, flowerMat, stemMat, capGlowA, capGlowB,
    mossGeo, bladeGeo, flowerGeo, miniStemGeo, miniCapGeo,
  );

  const spots = [
    [-4.28, -4.28], [4.28, -4.28], [-4.28, 4.28], [4.28, 4.28],
    [-4.30, -2.4], [-4.30, 0.2], [-4.30, 2.5],
    [4.30, -2.2], [4.30, 0.4], [4.30, 2.6],
    [-2.4, -4.30], [0.2, -4.30], [2.4, -4.30],
    [-2.2, 4.30], [0.5, 4.30], [2.6, 4.30],
  ];
  spots.forEach(([cx, cz], idx) => {
    for (let j = 0; j < 3; j++) {
      const m = new THREE.Mesh(mossGeo, j === 1 ? mossBrightMat : mossMat);
      m.position.set(cx + (j - 1) * 0.15, -0.02, cz + ((j % 2) - 0.5) * 0.13);
      m.scale.set(1.25, 0.42, 1.05);
      group.add(m);
    }
    // 3D grass-blade tufts sprouting from every mossy cluster
    for (let b = 0; b < 5; b++) {
      const a = (b / 5) * Math.PI * 2 + idx * 0.7;
      const blade = new THREE.Mesh(bladeGeo, grassBladeMat);
      blade.position.set(cx + Math.cos(a) * 0.11, -0.01, cz + Math.sin(a) * 0.11);
      blade.rotation.set(Math.sin(a) * 0.35, a, Math.cos(a) * 0.35);
      blade.scale.setScalar(0.75 + (b % 3) * 0.22);
      group.add(blade);
    }
    if (idx % 3 === 0) {
      const fl = new THREE.Mesh(flowerGeo, flowerMat);
      fl.position.set(cx + 0.06, 0.07, cz - 0.05);
      group.add(fl);
    }
    if (idx < 4) {
      for (let k = 0; k < 2; k++) {
        const s = 0.75 + k * 0.4;
        const mx = cx + (k === 0 ? -0.1 : 0.11);
        const mz = cz + (k === 0 ? 0.08 : -0.09);
        const st = new THREE.Mesh(miniStemGeo, stemMat);
        st.position.set(mx, 0.05 * s, mz);
        st.scale.setScalar(s);
        const cp = new THREE.Mesh(miniCapGeo, k === 0 ? capGlowA : capGlowB);
        cp.position.set(mx, 0.11 * s, mz);
        cp.scale.setScalar(s);
        group.add(st, cp);
      }
    }
  });

  // 2. Drifting 3D Enchanted Leaves
  const leafShape = new THREE.Shape();
  leafShape.moveTo(0, -0.14);
  leafShape.quadraticCurveTo(0.09, -0.02, 0, 0.15);
  leafShape.quadraticCurveTo(-0.09, -0.02, 0, -0.14);
  const leafGeo = new THREE.ShapeGeometry(leafShape, 6);
  const leafColors = [0x58a846, 0x8cc85a, 0xdba042, 0xc76d38, 0x458540];
  const leafMats = leafColors.map((hex) => new THREE.MeshStandardMaterial({
    color: hex, roughness: 0.65, side: THREE.DoubleSide,
  }));
  disposables.push(leafGeo, ...leafMats);

  const leaves = [];
  for (let i = 0; i < 22; i++) {
    const mesh = new THREE.Mesh(leafGeo, leafMats[i % leafMats.length]);
    const scale = 0.65 + (i % 5) * 0.14;
    mesh.scale.setScalar(scale);
    group.add(mesh);
    leaves.push({
      mesh,
      baseX: -5.2 + ((i * 1.73) % 10.4),
      baseZ: -5.2 + ((i * 2.31) % 10.4),
      speed: 0.24 + (i % 6) * 0.055,
      phase: i * 1.17,
      sway: 0.45 + (i % 4) * 0.18,
    });
  }

  // 3. Fluttering Glowing Fairies (with flapping translucent wings!)
  const wingShape = new THREE.Shape();
  wingShape.moveTo(0, 0);
  wingShape.quadraticCurveTo(0.16, 0.12, 0.20, 0.02);
  wingShape.quadraticCurveTo(0.14, -0.09, 0, -0.02);
  const wingGeo = new THREE.ShapeGeometry(wingShape, 6);
  const coreGeo = new THREE.SphereGeometry(0.055, 10, 8);
  const haloGeo = new THREE.SphereGeometry(0.12, 10, 8);
  disposables.push(wingGeo, coreGeo, haloGeo);

  const fairyPalettes = [0xa8ff9e, 0xffe484, 0x8ef0ff, 0xffb0e0, 0xc6ff7a, 0xffd288];
  const fairies = [];
  for (let i = 0; i < 6; i++) {
    const hex = fairyPalettes[i % fairyPalettes.length];
    const coreMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
    const haloMat = new THREE.MeshBasicMaterial({
      color: hex, transparent: true, opacity: 0.42, depthWrite: false, blending: THREE.AdditiveBlending,
    });
    const wingMat = new THREE.MeshBasicMaterial({
      color: hex, transparent: true, opacity: 0.72, side: THREE.DoubleSide, depthWrite: false, blending: THREE.AdditiveBlending,
    });
    disposables.push(coreMat, haloMat, wingMat);

    const fairy = new THREE.Group();
    fairy.add(new THREE.Mesh(coreGeo, coreMat), new THREE.Mesh(haloGeo, haloMat));
    const wingL = new THREE.Mesh(wingGeo, wingMat);
    const wingR = new THREE.Mesh(wingGeo, wingMat);
    wingL.scale.x = -1;
    fairy.add(wingL, wingR);
    group.add(fairy);

    fairies.push({
      group: fairy,
      wingL,
      wingR,
      radiusX: 3.4 + (i % 3) * 0.9,
      radiusZ: 3.2 + ((i + 1) % 3) * 0.95,
      speed: 0.28 + (i % 4) * 0.07,
      dir: i % 2 === 0 ? 1 : -1,
      phase: i * 1.05,
      baseY: 1.35 + (i % 3) * 0.42,
    });
  }

  // 4. Floating Bioluminescent Fireflies / Forest Spores
  const ffCount = 65;
  const ffGeo = new THREE.BufferGeometry();
  const ffPos = new Float32Array(ffCount * 3);
  const ffData = [];
  for (let i = 0; i < ffCount; i++) {
    ffData.push({
      x: -5.4 + ((i * 2.13) % 10.8),
      z: -5.4 + ((i * 3.17) % 10.8),
      y: 0.25 + ((i * 0.71) % 2.6),
      phase: i * 0.93,
      speed: 0.45 + (i % 5) * 0.14,
    });
  }
  ffGeo.setAttribute('position', new THREE.BufferAttribute(ffPos, 3));
  const ffMat = new THREE.PointsMaterial({
    color: 0xc8ff88,
    map: softDotTexture,
    size: 0.22,
    transparent: true,
    opacity: 0.85,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
  const fireflies = new THREE.Points(ffGeo, ffMat);
  fireflies.frustumCulled = false;
  group.add(fireflies);
  disposables.push(ffGeo, ffMat);

  function update(timeSec) {
    // Animate drifting leaves
    for (const lf of leaves) {
      const cycle = ((timeSec * lf.speed + lf.phase) % 4.4) / 4.4;
      const y = 3.8 * (1 - cycle) + 0.04;
      const x = lf.baseX + Math.sin(timeSec * 1.1 + lf.phase) * lf.sway;
      const z = lf.baseZ + Math.cos(timeSec * 0.85 + lf.phase) * lf.sway;
      lf.mesh.position.set(x, y, z);
      lf.mesh.rotation.set(
        Math.sin(timeSec * 1.8 + lf.phase) * 0.9,
        timeSec * 1.1 + lf.phase,
        Math.cos(timeSec * 1.5 + lf.phase) * 0.8,
      );
      // Fade scale smoothly at top & bottom of fall cycle
      const fade = Math.min(1, cycle * 8) * Math.min(1, (1 - cycle) * 8);
      lf.mesh.visible = fade > 0.02;
    }

    // Animate fluttering glowing fairies
    for (const f of fairies) {
      const a = timeSec * f.speed * f.dir + f.phase;
      const x = Math.cos(a) * f.radiusX + Math.sin(a * 2.1) * 0.55;
      const z = Math.sin(a) * f.radiusZ + Math.cos(a * 1.7) * 0.45;
      const y = f.baseY + 0.35 * Math.sin(timeSec * 1.7 + f.phase);
      f.group.position.set(x, y, z);
      // Face direction of travel
      f.group.rotation.y = Math.atan2(-Math.sin(a) * f.dir, Math.cos(a) * f.dir);
      const flap = 0.25 + 0.85 * Math.sin(timeSec * 26 + f.phase * 5);
      f.wingL.rotation.y = flap;
      f.wingR.rotation.y = -flap;
    }

    // Animate fireflies
    for (let i = 0; i < ffCount; i++) {
      const d = ffData[i];
      const t = timeSec * d.speed + d.phase;
      ffPos[i * 3] = d.x + Math.sin(t * 1.1) * 0.38;
      ffPos[i * 3 + 1] = d.y + Math.sin(t * 1.6) * 0.26;
      ffPos[i * 3 + 2] = d.z + Math.cos(t * 0.9) * 0.38;
    }
    ffGeo.attributes.position.needsUpdate = true;
    ffMat.opacity = 0.62 + 0.28 * Math.sin(timeSec * 2.2);
  }

  function dispose() {
    for (const d of disposables) d.dispose();
  }

  return { group, update, dispose };
}
