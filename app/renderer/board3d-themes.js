// Bespoke 3D piece models, board textures, and living ambient effects for
// Sakura Shrine (pagodas, samurai horses, drifting cherry blossoms, lanterns)
// and Clockwork Steampunk (turning gears, astrolabe bishops, rising steam).
import * as THREE from './vendor/three/three.module.js';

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

// Procedural 3D toothed gear wheel geometry (for steampunk pieces & frame)
function makeGearGeo(radius = 0.2, teeth = 10, thickness = 0.04) {
  const parts = [
    rx(new THREE.TorusGeometry(radius * 0.78, thickness * 0.55, 8, Math.max(16, teeth * 2)), Math.PI / 2),
    new THREE.CylinderGeometry(radius * 0.28, radius * 0.28, thickness, 12),
  ];
  for (let i = 0; i < teeth; i++) {
    const a = (i / teeth) * Math.PI * 2;
    const tooth = ry(new THREE.BoxGeometry(radius * 0.22, thickness, radius * 0.28), -a);
    parts.push(tr(tooth, Math.cos(a) * radius * 0.94, 0, Math.sin(a) * radius * 0.94));
  }
  for (let i = 0; i < 4; i++) {
    const a = (i / 4) * Math.PI * 2;
    parts.push(ry(new THREE.BoxGeometry(radius * 1.45, thickness * 0.55, radius * 0.14), a));
  }
  return mergeGeos(parts);
}

function makeHorseHeadGeo() {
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
  const g = new THREE.ExtrudeGeometry(s, {
    depth: 0.16, bevelEnabled: true, bevelThickness: 0.052, bevelSize: 0.036, bevelSegments: 4, curveSegments: 8,
  });
  g.translate(0, 0, -0.08);
  g.rotateY(Math.PI / 2);
  return g;
}

function buckets() {
  return { body: [], accent: [], metal: [], glow: [] };
}
function finalize(b) {
  const out = {};
  for (const k of ['body', 'accent', 'metal', 'glow']) {
    if (b[k].length) out[k] = mergeGeos(b[k]);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Board Image Textures (Sakura Shrine & Clockwork Steampunk)
// ---------------------------------------------------------------------------
const boardTexCache = {};
function loadImageTex(url, repeat = 1) {
  const tex = new THREE.TextureLoader().load(url);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(repeat, repeat);
  tex.anisotropy = 8;
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export function getSakuraBoardTextures() {
  return (boardTexCache.sakura ??= {
    light: loadImageTex('./media/sakura-light.jpg', 1),
    dark: loadImageTex('./media/sakura-dark.jpg', 1),
  });
}

export function getSteampunkBoardTextures() {
  return (boardTexCache.steampunk ??= {
    light: loadImageTex('./media/steampunk-light.jpg', 1),
    dark: loadImageTex('./media/steampunk-dark.jpg', 1),
  });
}

// ---------------------------------------------------------------------------
// Material sets (Sakura Shrine & Clockwork Steampunk)
// ---------------------------------------------------------------------------
const themeMatCache = {};

export function disposeThemeMaterials() {
  for (const k of Object.keys(themeMatCache)) {
    for (const m of Object.values(themeMatCache[k])) m.dispose?.();
    delete themeMatCache[k];
  }
}

export function getSakuraMaterials(white, glass, bumpTex, albedoTex) {
  const key = `sakura-${white ? 'w' : 'b'}${glass ? 'g' : ''}`;
  if (themeMatCache[key]) return themeMatCache[key];

  const body = glass
    ? new THREE.MeshPhysicalMaterial({
        color: white ? 0xfaf0ee : 0x2a2434, roughness: 0.06, clearcoat: 1, transparent: true, opacity: 0.82,
      })
    : new THREE.MeshPhysicalMaterial({
        color: white ? 0xfaf0ee : 0x25202e, map: albedoTex, bumpMap: bumpTex, bumpScale: 0.010,
        roughness: 0.22, metalness: 0.04, clearcoat: 0.9, clearcoatRoughness: 0.12,
      });

  const accent = new THREE.MeshPhysicalMaterial({
    color: white ? 0xf294b6 : 0xd93c36, roughness: 0.28, metalness: 0.06, clearcoat: 0.8,
  });
  const metal = new THREE.MeshPhysicalMaterial({
    color: white ? 0xf0c458 : 0xf2be4c, roughness: 0.20, metalness: 0.92, clearcoat: 0.65, envMapIntensity: 1.5,
  });
  const glow = new THREE.MeshStandardMaterial({
    color: white ? 0xffd2e4 : 0xffb878, emissive: white ? 0xf27ea8 : 0xf06040, emissiveIntensity: 1.15, roughness: 0.2,
  });

  const set = { body, accent, metal, glow, themeKind: 'sakura' };
  themeMatCache[key] = set;
  return set;
}

export function getSteampunkMaterials(white, glass, armorBump, armorRough) {
  const key = `steampunk-${white ? 'w' : 'b'}${glass ? 'g' : ''}`;
  if (themeMatCache[key]) return themeMatCache[key];

  const body = glass
    ? new THREE.MeshPhysicalMaterial({
        color: white ? 0xf2e4c4 : 0x322f38, roughness: 0.08, clearcoat: 1, transparent: true, opacity: 0.82,
      })
    : new THREE.MeshPhysicalMaterial({
        color: white ? 0xf2e4c4 : 0x2d2a34, bumpMap: armorBump, bumpScale: 0.016, roughnessMap: armorRough,
        roughness: white ? 0.36 : 0.34, metalness: white ? 0.18 : 0.78, clearcoat: 0.45,
      });

  const accent = new THREE.MeshPhysicalMaterial({
    color: white ? 0xd48548 : 0xc46e38, bumpMap: armorBump, bumpScale: 0.02, roughness: 0.28, metalness: 0.88, clearcoat: 0.4,
  });
  const metal = new THREE.MeshPhysicalMaterial({
    color: white ? 0xf0be4c : 0xd89648, bumpMap: armorBump, bumpScale: 0.016, roughness: 0.22, metalness: 0.94, clearcoat: 0.55, envMapIntensity: 1.5,
  });
  const glow = new THREE.MeshStandardMaterial({
    color: white ? 0x8ef5ff : 0xffbe55, emissive: white ? 0x28c8e8 : 0xf27c18, emissiveIntensity: 1.35, roughness: 0.15,
  });

  const set = { body, accent, metal, glow, themeKind: 'steampunk' };
  themeMatCache[key] = set;
  return set;
}

// ---------------------------------------------------------------------------
// SAKURA SHRINE 3D PIECE BLUEPRINTS
// ---------------------------------------------------------------------------
const sakuraBP = {};
function buildSakuraBP(type) {
  if (sakuraBP[type]) return sakuraBP[type];
  const base = buckets();
  const parts = {};

  const addBase = (r = 0.34, h = 0.14) => {
    base.body.push(lathe([[0, 0], [r, 0], [r + 0.012, 0.03], [r * 0.86, 0.09], [r * 0.82, h], [0, h]], 24));
    base.metal.push(tr(rx(new THREE.TorusGeometry(r * 0.96, 0.015, 8, 24), Math.PI / 2), 0, 0.032, 0));
  };

  if (type === 'p') {
    addBase(0.30, 0.12);
    base.body.push(lathe([[0, 0.12], [0.22, 0.12], [0.16, 0.26], [0.13, 0.38], [0, 0.40]], 20));
    base.accent.push(tr(rx(new THREE.TorusGeometry(0.18, 0.024, 8, 20), Math.PI / 2), 0, 0.22, 0));
    base.metal.push(tr(rx(new THREE.TorusGeometry(0.14, 0.016, 8, 20), Math.PI / 2), 0, 0.38, 0));
    const head = buckets();
    head.body.push(tr(new THREE.SphereGeometry(0.145, 20, 14), 0, 0.13, 0));
    // 5-petal sakura blossom perched atop the pawn
    for (let i = 0; i < 5; i++) {
      const a = (i / 5) * Math.PI * 2;
      head.accent.push(tr(sc(new THREE.SphereGeometry(0.052, 8, 6), 1.1, 0.45, 0.85), Math.cos(a) * 0.055, 0.27, Math.sin(a) * 0.055));
    }
    head.glow.push(tr(new THREE.SphereGeometry(0.032, 8, 8), 0, 0.28, 0));
    parts.head = { geo: finalize(head), pos: [0, 0.38, 0] };
  } else if (type === 'r') {
    // Tiered Japanese Pagoda Watchtower
    addBase(0.36, 0.14);
    base.body.push(
      tr(new THREE.BoxGeometry(0.46, 0.24, 0.46), 0, 0.26, 0),
      tr(new THREE.BoxGeometry(0.36, 0.22, 0.36), 0, 0.50, 0),
    );
    // Two flared curved pagoda eaves!
    base.accent.push(
      tr(ry(new THREE.ConeGeometry(0.42, 0.10, 4), Math.PI / 4), 0, 0.40, 0),
      tr(ry(new THREE.ConeGeometry(0.38, 0.11, 4), Math.PI / 4), 0, 0.64, 0),
    );
    // 4 pagoda battlements on top
    for (let i = 0; i < 4; i++) {
      const a = (i / 4) * Math.PI * 2 + Math.PI / 4;
      base.metal.push(tr(new THREE.BoxGeometry(0.10, 0.09, 0.10), Math.cos(a) * 0.19, 0.72, Math.sin(a) * 0.19));
    }
    base.glow.push(tr(new THREE.BoxGeometry(0.12, 0.16, 0.48), 0, 0.24, 0));
    const finial = buckets();
    finial.metal.push(tr(new THREE.CylinderGeometry(0.02, 0.035, 0.18, 10), 0, 0.09, 0));
    finial.glow.push(tr(new THREE.OctahedronGeometry(0.065, 0), 0, 0.16, 0));
    parts.finial = { geo: finalize(finial), pos: [0, 0.68, 0] };
  } else if (type === 'n') {
    // Samurai Armored Warhorse with golden kuwagata kabuto horns!
    addBase(0.34, 0.14);
    base.body.push(lathe([[0, 0.14], [0.26, 0.14], [0.22, 0.28], [0, 0.28]], 20));
    base.accent.push(tr(rx(new THREE.TorusGeometry(0.24, 0.024, 8, 20), Math.PI / 2), 0, 0.22, 0));
    const head = buckets();
    head.body.push(makeHorseHeadGeo());
    for (let i = 0; i < 5; i++) {
      const t = i / 4;
      head.accent.push(tr(rx(new THREE.BoxGeometry(0.14, 0.085, 0.08), -0.4 + t * 0.25), 0, 0.56 - t * 0.40, 0.20 + Math.sin(t * Math.PI) * 0.13));
    }
    // Curved golden Samurai kabuto crest horns!
    head.metal.push(
      tr(rz(rx(new THREE.ConeGeometry(0.032, 0.24, 6), -0.35), 0.55), -0.09, 0.68, -0.14),
      tr(rz(rx(new THREE.ConeGeometry(0.032, 0.24, 6), -0.35), -0.55), 0.09, 0.68, -0.14),
      tr(rx(new THREE.TorusGeometry(0.10, 0.015, 8, 14), 0.3), 0, 0.39, -0.29),
    );
    head.glow.push(
      tr(new THREE.SphereGeometry(0.030, 10, 8), -0.122, 0.48, -0.15),
      tr(new THREE.SphereGeometry(0.030, 10, 8), 0.122, 0.48, -0.15),
    );
    parts.head = { geo: finalize(head), pos: [0, 0.24, 0.04] };
  } else if (type === 'b') {
    // Shrine Priest Cleft Miter + Orbiting Sakura Halo
    addBase(0.32, 0.14);
    base.body.push(lathe([[0, 0.14], [0.23, 0.14], [0.14, 0.28], [0.12, 0.54], [0.20, 0.60], [0.11, 0.64], [0, 0.64]], 24));
    base.metal.push(tr(rx(new THREE.TorusGeometry(0.20, 0.018, 8, 22), Math.PI / 2), 0, 0.60, 0));
    const miterHalf = (s) => tr(rx(sc(new THREE.ConeGeometry(0.155, 0.38, 14), 1, 1, 0.64), s * 0.24), 0, 0.84, s * 0.055);
    base.accent.push(miterHalf(-1), miterHalf(1));
    base.metal.push(tr(new THREE.SphereGeometry(0.05, 12, 10), 0, 1.05, 0));
    const halo = buckets();
    halo.metal.push(rx(new THREE.TorusGeometry(0.23, 0.014, 8, 28), Math.PI / 2));
    for (let i = 0; i < 4; i++) {
      const a = (i / 4) * Math.PI * 2;
      halo.glow.push(tr(new THREE.SphereGeometry(0.028, 8, 6), Math.cos(a) * 0.23, 0, Math.sin(a) * 0.23));
    }
    parts.halo = { geo: finalize(halo), pos: [0, 0.84, 0] };
  } else if (type === 'q') {
    // Sakura Empress with Wide 6-Spired Fan Coronet & Floating Blossom Crystal
    addBase(0.35, 0.15);
    base.body.push(lathe([[0, 0.15], [0.27, 0.15], [0.16, 0.32], [0.12, 0.62], [0.22, 0.70], [0.15, 0.76], [0.24, 0.90], [0.14, 0.87], [0, 0.85]], 26));
    base.accent.push(tr(rx(new THREE.TorusGeometry(0.16, 0.028, 8, 22), Math.PI / 2), 0, 0.48, 0));
    base.metal.push(
      tr(rx(new THREE.TorusGeometry(0.235, 0.022, 8, 26), Math.PI / 2), 0, 0.89, 0),
    );
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2;
      base.metal.push(tr(ry(rz(new THREE.ConeGeometry(0.05, 0.25, 6), -0.36), -a), Math.cos(a) * 0.25, 0.98, Math.sin(a) * 0.25));
      base.accent.push(tr(new THREE.SphereGeometry(0.042, 10, 8), Math.cos(a) * 0.295, 1.09, Math.sin(a) * 0.295));
    }
    const crystal = buckets();
    crystal.glow.push(sc(new THREE.OctahedronGeometry(0.085, 0), 1, 1.4, 1));
    crystal.metal.push(rx(new THREE.TorusGeometry(0.14, 0.013, 8, 22), Math.PI / 2));
    parts.crystal = { geo: finalize(crystal), pos: [0, 1.08, 0] };
  } else {
    // Shogun Sovereign King with Kabuto Crest Horns & Imperial Cross
    addBase(0.37, 0.16);
    base.body.push(lathe([[0, 0.16], [0.29, 0.16], [0.18, 0.34], [0.22, 0.62], [0.18, 0.74], [0.24, 0.86], [0, 0.86]], 26));
    base.accent.push(
      tr(sc(new THREE.SphereGeometry(0.23, 16, 12), 1.1, 0.9, 0.95), 0, 0.58, 0),
      tr(sc(new THREE.SphereGeometry(0.13, 12, 10), 1.1, 0.85, 1.1), -0.25, 0.66, 0),
      tr(sc(new THREE.SphereGeometry(0.13, 12, 10), 1.1, 0.85, 1.1), 0.25, 0.66, 0),
    );
    base.metal.push(
      tr(rx(new THREE.TorusGeometry(0.23, 0.022, 8, 24), Math.PI / 2), 0, 0.86, 0),
      tr(new THREE.TorusGeometry(0.20, 0.022, 8, 20, Math.PI), 0, 0.85, 0),
      tr(ry(new THREE.TorusGeometry(0.20, 0.022, 8, 20, Math.PI), Math.PI / 2), 0, 0.85, 0),
      // Shogun kabuto golden V-crest horns
      tr(rz(new THREE.ConeGeometry(0.034, 0.30, 6), 0.55), -0.15, 0.98, -0.14),
      tr(rz(new THREE.ConeGeometry(0.034, 0.30, 6), -0.55), 0.15, 0.98, -0.14),
    );
    const cross = buckets();
    cross.metal.push(
      tr(new THREE.BoxGeometry(0.07, 0.27, 0.06), 0, 0.135, 0),
      tr(new THREE.BoxGeometry(0.22, 0.066, 0.06), 0, 0.17, 0),
    );
    cross.glow.push(tr(new THREE.OctahedronGeometry(0.048, 0), 0, 0.17, 0));
    parts.cross = { geo: finalize(cross), pos: [0, 1.04, 0] };
  }

  sakuraBP[type] = { base: finalize(base), parts };
  return sakuraBP[type];
}

// ---------------------------------------------------------------------------
// CLOCKWORK STEAMPUNK 3D PIECE BLUEPRINTS (with turning 3D gears!)
// ---------------------------------------------------------------------------
const steamBP = {};
function buildSteampunkBP(type) {
  if (steamBP[type]) return steamBP[type];
  const base = buckets();
  const parts = {};

  const addBase = (r = 0.34, h = 0.14) => {
    base.body.push(lathe([[0, 0], [r, 0], [r + 0.015, 0.03], [r * 0.86, 0.09], [r * 0.82, h], [0, h]], 16));
    base.metal.push(tr(makeGearGeo(r * 0.95, 12, 0.032), 0, 0.035, 0));
  };

  if (type === 'p') {
    // Automaton Pawn with brass goggles + spinning back gear!
    addBase(0.30, 0.13);
    base.body.push(lathe([[0, 0.13], [0.21, 0.13], [0.16, 0.26], [0.14, 0.38], [0, 0.39]], 16));
    base.body.push(tr(new THREE.SphereGeometry(0.145, 18, 12), 0, 0.51, 0));
    base.metal.push(
      tr(rx(new THREE.TorusGeometry(0.142, 0.018, 8, 18), Math.PI / 2), 0, 0.52, 0),
      tr(new THREE.CylinderGeometry(0.048, 0.048, 0.05, 12), -0.055, 0.52, -0.125),
      tr(new THREE.CylinderGeometry(0.048, 0.048, 0.05, 12), 0.055, 0.52, -0.125),
    );
    base.glow.push(
      tr(new THREE.SphereGeometry(0.034, 10, 8), -0.055, 0.52, -0.145),
      tr(new THREE.SphereGeometry(0.034, 10, 8), 0.055, 0.52, -0.145),
    );
    const gear = buckets();
    gear.metal.push(rx(makeGearGeo(0.12, 8, 0.03), Math.PI / 2));
    parts.gear = { geo: finalize(gear), pos: [0, 0.30, 0.15] };
  } else if (type === 'r') {
    // Clockwork Gear-Turret Castle with continuously rotating cogwheel ring!
    addBase(0.36, 0.14);
    base.body.push(tr(new THREE.CylinderGeometry(0.24, 0.28, 0.44, 8), 0, 0.36, 0));
    base.accent.push(tr(new THREE.CylinderGeometry(0.27, 0.27, 0.06, 8), 0, 0.36, 0));
    base.glow.push(tr(new THREE.SphereGeometry(0.065, 12, 10), 0, 0.36, -0.24));
    const turret = buckets();
    turret.metal.push(tr(makeGearGeo(0.33, 12, 0.05), 0, 0.04, 0));
    for (let i = 0; i < 4; i++) {
      const a = (i / 4) * Math.PI * 2;
      turret.body.push(tr(ry(new THREE.BoxGeometry(0.20, 0.16, 0.12), -a), Math.cos(a) * 0.22, 0.16, Math.sin(a) * 0.22));
      turret.metal.push(tr(ry(new THREE.BoxGeometry(0.22, 0.035, 0.14), -a), Math.cos(a) * 0.22, 0.25, Math.sin(a) * 0.22));
    }
    turret.glow.push(tr(sc(new THREE.OctahedronGeometry(0.09, 0), 1, 1.3, 1), 0, 0.20, 0));
    parts.turret = { geo: finalize(turret), pos: [0, 0.56, 0] };
  } else if (type === 'n') {
    // Clockwork Automaton Warhorse with spinning side cogwheel!
    addBase(0.34, 0.14);
    base.body.push(lathe([[0, 0.14], [0.26, 0.14], [0.22, 0.28], [0, 0.28]], 16));
    const head = buckets();
    head.body.push(makeHorseHeadGeo());
    head.metal.push(
      tr(rx(new THREE.BoxGeometry(0.15, 0.05, 0.28), 0.34), 0, 0.50, -0.21),
      tr(rx(new THREE.TorusGeometry(0.105, 0.016, 8, 14), 0.3), 0, 0.38, -0.29),
    );
    head.glow.push(
      tr(new THREE.SphereGeometry(0.034, 10, 8), -0.125, 0.48, -0.15),
      tr(new THREE.SphereGeometry(0.034, 10, 8), 0.125, 0.48, -0.15),
    );
    const gear = buckets();
    gear.accent.push(rz(makeGearGeo(0.16, 10, 0.035), Math.PI / 2));
    parts.head = { geo: finalize(head), pos: [0, 0.24, 0.04] };
    parts.gear = { geo: finalize(gear), pos: [0, 0.52, 0.22] };
  } else if (type === 'b') {
    // Astrolabe Bishop with Counter-Rotating Gyro Rings!
    addBase(0.32, 0.14);
    base.body.push(lathe([[0, 0.14], [0.23, 0.14], [0.14, 0.28], [0.12, 0.54], [0.20, 0.60], [0.11, 0.64], [0, 0.64]], 20));
    const miterHalf = (s) => tr(rx(sc(new THREE.ConeGeometry(0.155, 0.38, 14), 1, 1, 0.64), s * 0.24), 0, 0.84, s * 0.055);
    base.metal.push(miterHalf(-1), miterHalf(1));
    base.glow.push(tr(new THREE.OctahedronGeometry(0.055, 0), 0, 1.06, 0));
    const ringA = buckets();
    ringA.metal.push(rx(new THREE.TorusGeometry(0.24, 0.016, 8, 28), Math.PI / 2));
    const ringB = buckets();
    ringB.accent.push(rx(new THREE.TorusGeometry(0.20, 0.014, 8, 24), Math.PI / 3));
    parts.ringA = { geo: finalize(ringA), pos: [0, 0.84, 0] };
    parts.ringB = { geo: finalize(ringB), pos: [0, 0.84, 0] };
  } else if (type === 'q') {
    // Chronometer Empress with Wide Brass Coronet & Rotating Escapement Crystal
    addBase(0.35, 0.15);
    base.body.push(lathe([[0, 0.15], [0.27, 0.15], [0.16, 0.32], [0.12, 0.62], [0.22, 0.70], [0.15, 0.76], [0.24, 0.90], [0.14, 0.87], [0, 0.85]], 24));
    base.metal.push(tr(rx(new THREE.TorusGeometry(0.235, 0.022, 8, 24), Math.PI / 2), 0, 0.89, 0));
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2;
      base.metal.push(tr(ry(rz(new THREE.ConeGeometry(0.05, 0.25, 6), -0.36), -a), Math.cos(a) * 0.25, 0.98, Math.sin(a) * 0.25));
      base.glow.push(tr(new THREE.SphereGeometry(0.038, 10, 8), Math.cos(a) * 0.295, 1.09, Math.sin(a) * 0.295));
    }
    const gear = buckets();
    gear.metal.push(makeGearGeo(0.15, 10, 0.028));
    gear.glow.push(sc(new THREE.OctahedronGeometry(0.082, 0), 1, 1.4, 1));
    parts.gear = { geo: finalize(gear), pos: [0, 1.08, 0] };
  } else {
    // Grand Clockwork Sovereign King with Rotating Balance Wheel & Imperial Cross
    addBase(0.37, 0.16);
    base.body.push(lathe([[0, 0.16], [0.29, 0.16], [0.18, 0.34], [0.23, 0.62], [0.18, 0.74], [0.24, 0.86], [0, 0.86]], 20));
    base.accent.push(
      tr(sc(new THREE.SphereGeometry(0.14, 12, 10), 1.1, 0.9, 1.1), -0.25, 0.66, 0),
      tr(sc(new THREE.SphereGeometry(0.14, 12, 10), 1.1, 0.9, 1.1), 0.25, 0.66, 0),
    );
    base.metal.push(
      tr(rx(new THREE.TorusGeometry(0.23, 0.024, 8, 24), Math.PI / 2), 0, 0.86, 0),
      tr(new THREE.TorusGeometry(0.20, 0.022, 8, 20, Math.PI), 0, 0.85, 0),
      tr(ry(new THREE.TorusGeometry(0.20, 0.022, 8, 20, Math.PI), Math.PI / 2), 0, 0.85, 0),
    );
    const gear = buckets();
    gear.metal.push(makeGearGeo(0.18, 12, 0.028));
    const cross = buckets();
    cross.metal.push(
      tr(new THREE.BoxGeometry(0.072, 0.27, 0.062), 0, 0.135, 0),
      tr(new THREE.BoxGeometry(0.22, 0.068, 0.062), 0, 0.17, 0),
    );
    cross.glow.push(tr(new THREE.OctahedronGeometry(0.050, 0), 0, 0.17, 0));
    parts.gear = { geo: finalize(gear), pos: [0, 0.96, 0] };
    parts.cross = { geo: finalize(cross), pos: [0, 1.04, 0] };
  }

  steamBP[type] = { base: finalize(base), parts };
  return steamBP[type];
}

function addBuckets(parent, b, mats) {
  for (const slot of ['body', 'accent', 'metal', 'glow']) {
    if (!b[slot]) continue;
    const m = new THREE.Mesh(b[slot], mats[slot]);
    m.castShadow = true;
    m.receiveShadow = true;
    parent.add(m);
  }
}

let themePhase = 0;
export function createThemedPiece(letter, mats) {
  const type = letter.toLowerCase();
  const kind = mats.themeKind;
  const bp = kind === 'sakura' ? buildSakuraBP(type) : buildSteampunkBP(type);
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
    themeKind: kind,
    rig,
    phase: (themePhase++ * 1.6180339) % (Math.PI * 2),
    selected: false,
    inCheck: false,
    dragging: false,
    moveState: null,
    settleUntil: 0,
  };
  return root;
}

export function animateThemedPiece(mesh, timeSec) {
  const ud = mesh.userData;
  const { type, themeKind, rig, phase, selected, inCheck, dragging, moveState, settleUntil, dying } = ud;
  const t = timeSec + phase;
  const br = rig.bodyRoot;
  br.position.set(0, 0, 0);
  br.rotation.set(0, 0, 0);
  br.scale.set(1, 1, 1);

  if (dying) {
    const tremor = (1 - dying.flight) * 0.1;
    br.rotation.z = Math.sin(timeSec * 44 + phase) * tremor;
    br.rotation.x = Math.cos(timeSec * 38 + phase) * tremor;
    if (rig.gear) rig.gear.rotation.y = timeSec * 12;
    if (rig.turret) rig.turret.rotation.y = timeSec * 8;
    return;
  }
  if (selected && !dragging && !moveState) br.position.y = 0.045 + 0.025 * Math.sin(timeSec * 5.2);
  if (dragging) { br.rotation.x = 0.12 * Math.sin(timeSec * 4.5); br.rotation.z = 0.09 * Math.cos(timeSec * 3.8); }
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
  if (inCheck && type === 'k') br.rotation.z += Math.sin(timeSec * 28) * 0.055;

  const speed = selected || dragging || moveState ? 2.6 : 1.0;

  if (rig.head) {
    const hp = rig.head.userData.basePos;
    if (type === 'n' && moveState) {
      rig.head.rotation.x = Math.sin(Math.PI * moveState.t) * 0.28;
    } else {
      rig.head.rotation.x = 0.06 * Math.sin(t * 1.8 * speed);
      rig.head.position.y = hp[1] + 0.008 * Math.sin(t * 2.0 * speed);
    }
  }
  if (rig.gear) {
    if (type === 'p') rig.gear.rotation.z = timeSec * 1.4 * speed + phase;
    else if (type === 'n') rig.gear.rotation.x = timeSec * 1.6 * speed + phase;
    else rig.gear.rotation.y = timeSec * 1.4 * speed + phase;
  }
  if (rig.turret) rig.turret.rotation.y = timeSec * 0.65 * speed + phase;
  if (rig.ringA) { rig.ringA.rotation.y = timeSec * 1.1 * speed + phase; rig.ringA.rotation.x = 0.35 * Math.sin(t); }
  if (rig.ringB) { rig.ringB.rotation.y = -timeSec * 1.4 * speed + phase; rig.ringB.rotation.z = 0.45 * Math.cos(t * 1.1); }
  if (rig.halo) { rig.halo.rotation.y = timeSec * 0.9 * speed + phase; rig.halo.rotation.x = 0.28 * Math.sin(t * 1.2); }
  if (rig.finial) { rig.finial.rotation.y = timeSec * 1.2 * speed + phase; rig.finial.position.y = rig.finial.userData.basePos[1] + 0.015 * Math.sin(t * 2.2); }
  if (rig.crystal) { rig.crystal.rotation.y = timeSec * 1.1 * speed + phase; rig.crystal.position.y = rig.crystal.userData.basePos[1] + 0.025 * Math.sin(t * 2.4); }
  if (rig.cross) { rig.cross.rotation.y = themeKind === 'steampunk' ? timeSec * 0.5 * speed : Math.sin(t * 0.9) * 0.2; }
}

// ---------------------------------------------------------------------------
// 3D AMBIENT EFFECTS: Sakura Shrine (drifting petals + glowing paper lanterns)
// ---------------------------------------------------------------------------
export function createSakuraAmbience(softDotTexture) {
  const group = new THREE.Group();
  const disposables = [];

  // 4 Corner Japanese Stone/Wood Lanterns (Toro) on the outer frame
  const woodMat = new THREE.MeshStandardMaterial({ color: 0x3b181e, roughness: 0.55 });
  const roofMat = new THREE.MeshStandardMaterial({ color: 0xb8342e, roughness: 0.45 });
  const paperMat = new THREE.MeshStandardMaterial({ color: 0xfff0cc, emissive: 0xffb866, emissiveIntensity: 1.35, roughness: 0.4 });
  const postGeo = new THREE.BoxGeometry(0.14, 0.26, 0.14);
  const paperGeo = new THREE.BoxGeometry(0.18, 0.18, 0.18);
  const roofGeo = ry(new THREE.ConeGeometry(0.22, 0.11, 4), Math.PI / 4);
  disposables.push(woodMat, roofMat, paperMat, postGeo, paperGeo, roofGeo);

  const lanterns = [];
  for (const [cx, cz] of [[-4.26, -4.26], [4.26, -4.26], [-4.26, 4.26], [4.26, 4.26]]) {
    const post = new THREE.Mesh(postGeo, woodMat);
    post.position.set(cx, 0.04, cz);
    const paper = new THREE.Mesh(paperGeo, paperMat);
    paper.position.set(cx, 0.26, cz);
    const roof = new THREE.Mesh(roofGeo, roofMat);
    roof.position.set(cx, 0.40, cz);
    group.add(post, paper, roof);
    lanterns.push(paper);
  }

  // 32 Drifting Pink Cherry Blossom Petals
  const petalShape = new THREE.Shape();
  petalShape.moveTo(0, -0.09);
  petalShape.quadraticCurveTo(0.08, 0, 0.02, 0.09);
  petalShape.lineTo(0, 0.06);
  petalShape.lineTo(-0.02, 0.09);
  petalShape.quadraticCurveTo(-0.08, 0, 0, -0.09);
  const petalGeo = new THREE.ShapeGeometry(petalShape, 6);
  const petalMats = [0xffbcd4, 0xffd6e6, 0xf796b8, 0xffeef4].map((hex) => new THREE.MeshStandardMaterial({
    color: hex, emissive: hex, emissiveIntensity: 0.15, roughness: 0.5, side: THREE.DoubleSide,
  }));
  disposables.push(petalGeo, ...petalMats);

  const petals = [];
  for (let i = 0; i < 32; i++) {
    const mesh = new THREE.Mesh(petalGeo, petalMats[i % petalMats.length]);
    mesh.scale.setScalar(0.7 + (i % 4) * 0.18);
    group.add(mesh);
    petals.push({
      mesh,
      baseX: -5.4 + ((i * 1.67) % 10.8),
      baseZ: -5.4 + ((i * 2.23) % 10.8),
      speed: 0.22 + (i % 6) * 0.05,
      phase: i * 0.91,
      drift: 0.65 + (i % 4) * 0.22,
    });
  }

  // Soft glowing pink & warm-gold floating blossom motes
  const moteCount = 50;
  const moteGeo = new THREE.BufferGeometry();
  const motePos = new Float32Array(moteCount * 3);
  const motes = Array.from({ length: moteCount }, (_, i) => ({
    x: -5.2 + ((i * 2.31) % 10.4), z: -5.2 + ((i * 3.07) % 10.4), y: 0.3 + ((i * 0.67) % 2.4), phase: i * 0.87, speed: 0.4 + (i % 4) * 0.12,
  }));
  moteGeo.setAttribute('position', new THREE.BufferAttribute(motePos, 3));
  const moteMat = new THREE.PointsMaterial({
    color: 0xffc4dc, map: softDotTexture, size: 0.20, transparent: true, opacity: 0.72, depthWrite: false, blending: THREE.AdditiveBlending,
  });
  group.add(new THREE.Points(moteGeo, moteMat));
  disposables.push(moteGeo, moteMat);

  function update(timeSec) {
    paperMat.emissiveIntensity = 1.2 + 0.22 * Math.sin(timeSec * 3.1);
    for (const p of petals) {
      const cyc = ((timeSec * p.speed + p.phase) % 4.5) / 4.5;
      const y = 3.9 * (1 - cyc) + 0.03;
      const x = p.baseX + Math.sin(timeSec * 0.9 + p.phase) * p.drift + cyc * 1.1;
      const z = p.baseZ + Math.cos(timeSec * 0.75 + p.phase) * p.drift;
      p.mesh.position.set(x, y, z);
      p.mesh.rotation.set(Math.sin(timeSec * 2.0 + p.phase) * 1.1, timeSec * 1.3 + p.phase, Math.cos(timeSec * 1.6 + p.phase) * 0.9);
      p.mesh.visible = cyc > 0.04 && cyc < 0.96;
    }
    for (let i = 0; i < moteCount; i++) {
      const m = motes[i];
      const t = timeSec * m.speed + m.phase;
      motePos[i * 3] = m.x + Math.sin(t) * 0.35;
      motePos[i * 3 + 1] = m.y + Math.sin(t * 1.4) * 0.22;
      motePos[i * 3 + 2] = m.z + Math.cos(t * 0.9) * 0.35;
    }
    moteGeo.attributes.position.needsUpdate = true;
  }

  return { group, update, dispose() { for (const d of disposables) d.dispose(); } };
}

// ---------------------------------------------------------------------------
// 3D AMBIENT EFFECTS: Clockwork Steampunk (meshing turning gears + steam wisps)
// ---------------------------------------------------------------------------
export function createSteampunkAmbience(softDotTexture) {
  const group = new THREE.Group();
  const disposables = [];

  const brassMat = new THREE.MeshPhysicalMaterial({ color: 0xe3b149, roughness: 0.24, metalness: 0.92, clearcoat: 0.5 });
  const copperMat = new THREE.MeshPhysicalMaterial({ color: 0xc46e38, roughness: 0.28, metalness: 0.88, clearcoat: 0.4 });
  const gearBigGeo = makeGearGeo(0.32, 12, 0.045);
  const gearSmallGeo = makeGearGeo(0.21, 8, 0.045);
  disposables.push(brassMat, copperMat, gearBigGeo, gearSmallGeo);

  // 8 Interlocking counter-rotating gears mounted along the outer board frame
  const gearSpecs = [
    [-4.34, -4.34, true, 1], [-3.82, -4.34, false, -1.5],
    [4.34, -4.34, true, -1], [4.34, -3.82, false, 1.5],
    [-4.34, 4.34, true, -1], [-4.34, 3.82, false, 1.5],
    [4.34, 4.34, true, 1], [3.82, 4.34, false, -1.5],
  ];
  const gears = gearSpecs.map(([x, z, big, speed], idx) => {
    const m = new THREE.Mesh(big ? gearBigGeo : gearSmallGeo, idx % 2 === 0 ? brassMat : copperMat);
    m.position.set(x, 0.015, z);
    group.add(m);
    return { mesh: m, speed };
  });

  // Soft rising steam wisps drifting from the 4 corner vents
  const steamCount = 44;
  const steamGeo = new THREE.BufferGeometry();
  const steamPos = new Float32Array(steamCount * 3);
  const vents = [[-4.28, -4.28], [4.28, -4.28], [-4.28, 4.28], [4.28, 4.28]];
  const wisps = Array.from({ length: steamCount }, (_, i) => {
    const [vx, vz] = vents[i % 4];
    return { vx, vz, phase: i * 0.47, speed: 0.34 + (i % 5) * 0.07, sway: 0.16 + (i % 3) * 0.08 };
  });
  steamGeo.setAttribute('position', new THREE.BufferAttribute(steamPos, 3));
  const steamMat = new THREE.PointsMaterial({
    color: 0xeae4da, map: softDotTexture, size: 0.42, transparent: true, opacity: 0.24, depthWrite: false,
  });
  group.add(new THREE.Points(steamGeo, steamMat));
  disposables.push(steamGeo, steamMat);

  function update(timeSec) {
    for (const g of gears) g.mesh.rotation.y = timeSec * 0.55 * g.speed;
    for (let i = 0; i < steamCount; i++) {
      const w = wisps[i];
      const cyc = ((timeSec * w.speed + w.phase) % 2.4) / 2.4;
      steamPos[i * 3] = w.vx + Math.sin(timeSec * 1.4 + w.phase) * w.sway * cyc;
      steamPos[i * 3 + 1] = 0.08 + cyc * 1.65;
      steamPos[i * 3 + 2] = w.vz + Math.cos(timeSec * 1.2 + w.phase) * w.sway * cyc;
    }
    steamGeo.attributes.position.needsUpdate = true;
  }

  return { group, update, dispose() { for (const d of disposables) d.dispose(); } };
}
