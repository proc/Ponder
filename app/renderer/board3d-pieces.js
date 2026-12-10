// Armored, textured, articulated 3D chess pieces with idle and action animations.
// Built procedurally with Three.js (no external model or texture files needed).
import * as THREE from './vendor/three/three.module.js';
import {
  getForestMaterials, disposeForestMaterials,
  createForestPiece, animateForestPiece,
} from './board3d-forest.js';
import {
  getSakuraMaterials, getSteampunkMaterials, disposeThemeMaterials,
  createThemedPiece, animateThemedPiece,
} from './board3d-themes.js';

export const PIECE_TOPS = { p: 0.70, r: 0.88, n: 0.98, b: 1.12, q: 1.22, k: 1.34 };

// ---------------------------------------------------------------------------
// Procedural PBR textures (carved stone/marble body + forged riveted armor).
// Generated once on offscreen canvases and shared across all pieces.
// ---------------------------------------------------------------------------
let sharedTextures = null;

function hash2(x, y) {
  const s = Math.sin(x * 127.1 + y * 311.7) * 43758.5453123;
  return s - Math.floor(s);
}
function smoothNoise(x, y, period) {
  const xi = Math.floor(x);
  const yi = Math.floor(y);
  const xf = x - xi;
  const yf = y - yi;
  const u = xf * xf * (3 - 2 * xf);
  const v = yf * yf * (3 - 2 * yf);
  const x0 = ((xi % period) + period) % period;
  const x1 = (x0 + 1) % period;
  const y0 = ((yi % period) + period) % period;
  const y1 = (y0 + 1) % period;
  const a = hash2(x0, y0);
  const b = hash2(x1, y0);
  const c = hash2(x0, y1);
  const d = hash2(x1, y1);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}
function fbm(x, y, period) {
  let val = 0;
  let amp = 0.5;
  let freq = 1;
  for (let o = 0; o < 4; o++) {
    val += amp * smoothNoise(x * freq, y * freq, period * freq);
    freq *= 2;
    amp *= 0.5;
  }
  return val;
}

function makeCanvasTex(size, drawFn, isColor = false) {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const ctx = c.getContext('2d');
  drawFn(ctx, size);
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = 4;
  if (isColor) tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

function getSharedTextures() {
  if (sharedTextures) return sharedTextures;
  const S = 256;

  // 1. Body textures: subtle carved stone / marble veining + micro-grain.
  const bodyBump = makeCanvasTex(S, (ctx, n) => {
    const img = ctx.createImageData(n, n);
    const d = img.data;
    for (let y = 0; y < n; y++) {
      for (let x = 0; x < n; x++) {
        const u = (x / n) * 6;
        const v = (y / n) * 6;
        const warp = fbm(u + 1.7, v + 3.1, 6);
        const vein = Math.abs(Math.sin((u + v * 0.6 + warp * 2.2) * Math.PI));
        const grain = fbm(u * 2, v * 2, 12);
        const h = Math.max(0, Math.min(255, Math.round((0.55 + 0.25 * Math.pow(vein, 0.35) + 0.2 * grain) * 255)));
        const idx = (y * n + x) * 4;
        d[idx] = d[idx + 1] = d[idx + 2] = h;
        d[idx + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);
  });

  const bodyAlbedo = makeCanvasTex(S, (ctx, n) => {
    const img = ctx.createImageData(n, n);
    const d = img.data;
    for (let y = 0; y < n; y++) {
      for (let x = 0; x < n; x++) {
        const u = (x / n) * 6;
        const v = (y / n) * 6;
        const warp = fbm(u + 1.7, v + 3.1, 6);
        const vein = Math.abs(Math.sin((u + v * 0.6 + warp * 2.2) * Math.PI));
        const micro = smoothNoise((x / n) * 24, (y / n) * 24, 24);
        // Subtle 0.84–1.0 luminance variation so theme color stays faithful.
        const lum = 0.84 + 0.11 * Math.pow(vein, 0.3) + 0.05 * micro;
        const c = Math.max(0, Math.min(255, Math.round(lum * 255)));
        const idx = (y * n + x) * 4;
        d[idx] = d[idx + 1] = d[idx + 2] = c;
        d[idx + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);
  }, true);

  // 2. Armor textures: brushed forged metal, beveled plate seams, and rivets.
  const armorBump = makeCanvasTex(S, (ctx, n) => {
    ctx.fillStyle = '#888';
    ctx.fillRect(0, 0, n, n);
    // Fine horizontal brushed metal streaks
    for (let y = 0; y < n; y++) {
      const v = 122 + Math.round((hash2(y, 13.7) - 0.5) * 32);
      ctx.fillStyle = `rgb(${v},${v},${v})`;
      ctx.fillRect(0, y, n, 1);
    }
    // Subtle hammered dimples
    for (let i = 0; i < 90; i++) {
      const cx = hash2(i, 1.3) * n;
      const cy = hash2(i, 7.9) * n;
      const r = 6 + hash2(i, 3.1) * 14;
      const g = ctx.createRadialGradient(cx, cy, 1, cx, cy, r);
      g.addColorStop(0, 'rgba(65,65,65,0.28)');
      g.addColorStop(1, 'rgba(136,136,136,0)');
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.fill();
    }
    // Recessed armor plate seams + bright bevel lips
    const seams = [64, 192];
    for (const sy of seams) {
      ctx.fillStyle = '#323232';
      ctx.fillRect(0, sy - 2, n, 4);
      ctx.fillStyle = '#d4d4d4';
      ctx.fillRect(0, sy - 4, n, 2);
      ctx.fillStyle = '#bcbcbc';
      ctx.fillRect(0, sy + 2, n, 2);
      // Rivets flanking the seam
      for (let rx = 16; rx < n; rx += 32) {
        for (const dy of [-11, 11]) {
          const g = ctx.createRadialGradient(rx - 1, sy + dy - 1, 0.5, rx, sy + dy, 4.5);
          g.addColorStop(0, '#ffffff');
          g.addColorStop(0.65, '#c8c8c8');
          g.addColorStop(1, '#404040');
          ctx.fillStyle = g;
          ctx.beginPath();
          ctx.arc(rx, sy + dy, 4.5, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }
  });

  const armorRough = makeCanvasTex(S, (ctx, n) => {
    ctx.fillStyle = '#585858';
    ctx.fillRect(0, 0, n, n);
    for (let y = 0; y < n; y++) {
      const v = 78 + Math.round((hash2(y, 29.1) - 0.5) * 34);
      ctx.fillStyle = `rgb(${v},${v},${v})`;
      ctx.fillRect(0, y, n, 1);
    }
    // Seams are rougher; bevels & rivets are shinier (darker in roughnessMap)
    for (const sy of [64, 192]) {
      ctx.fillStyle = '#b8b8b8';
      ctx.fillRect(0, sy - 2, n, 4);
      ctx.fillStyle = '#323232';
      ctx.fillRect(0, sy - 4, n, 2);
      ctx.fillRect(0, sy + 2, n, 2);
      for (let rx = 16; rx < n; rx += 32) {
        for (const dy of [-11, 11]) {
          ctx.fillStyle = '#282828';
          ctx.beginPath();
          ctx.arc(rx, sy + dy, 4, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }
  });

  bodyBump.repeat.set(2, 2);
  bodyAlbedo.repeat.set(2, 2);
  armorBump.repeat.set(2, 2);
  armorRough.repeat.set(2, 2);

  sharedTextures = { bodyBump, bodyAlbedo, armorBump, armorRough };
  return sharedTextures;
}

// ---------------------------------------------------------------------------
// Procedural wood-grain textures (for the Wooden theme's board & pieces).
// Generates seamless hardwood grain with wavy growth rings and fine fibers.
// ---------------------------------------------------------------------------
function createWoodTextureSet({ size = 256, seed = 0, lightHex = 0xe6c696, darkHex = 0xb88652, rings = 7, repeatX = 1, repeatY = 1 }) {
  const cLight = new THREE.Color(lightHex);
  const cDark = new THREE.Color(darkHex);
  const lr = Math.round(cLight.r * 255), lg = Math.round(cLight.g * 255), lb = Math.round(cLight.b * 255);
  const dr = Math.round(cDark.r * 255), dg = Math.round(cDark.g * 255), db = Math.round(cDark.b * 255);

  const albedoCanvas = document.createElement('canvas');
  const bumpCanvas = document.createElement('canvas');
  const roughCanvas = document.createElement('canvas');
  albedoCanvas.width = albedoCanvas.height = size;
  bumpCanvas.width = bumpCanvas.height = size;
  roughCanvas.width = roughCanvas.height = size;

  const aCtx = albedoCanvas.getContext('2d');
  const bCtx = bumpCanvas.getContext('2d');
  const rCtx = roughCanvas.getContext('2d');
  const aImg = aCtx.createImageData(size, size);
  const bImg = bCtx.createImageData(size, size);
  const rImg = rCtx.createImageData(size, size);
  const ad = aImg.data, bd = bImg.data, rd = rImg.data;

  for (let y = 0; y < size; y++) {
    const ny = y / size;
    for (let x = 0; x < size; x++) {
      const nx = x / size;
      // Elongated along X for realistic plank grain, wavy rings across Y
      const warp = fbm(nx * 2 + seed, ny * 6 + seed * 1.7, 6);
      const ringVal = Math.sin((ny * rings + warp * 1.65) * Math.PI * 2);
      const ring = 0.5 + 0.5 * Math.pow(0.5 + 0.5 * ringVal, 0.65);
      // Fine wood fibers & pores stretched along the plank
      const fiber = smoothNoise(nx * 8 + seed * 3.1, ny * 48 + seed, 48);
      const pore = smoothNoise(nx * 16 + seed * 5.3, ny * 96, 96);
      const mix = Math.max(0, Math.min(1, ring * 0.68 + fiber * 0.24 + (pore > 0.78 ? -0.14 : 0.08)));

      const idx = (y * size + x) * 4;
      ad[idx] = Math.round(dr + (lr - dr) * mix);
      ad[idx + 1] = Math.round(dg + (lg - dg) * mix);
      ad[idx + 2] = Math.round(db + (lb - db) * mix);
      ad[idx + 3] = 255;

      const bump = Math.max(0, Math.min(255, Math.round((0.35 + 0.45 * mix + (pore > 0.78 ? -0.25 : 0.1)) * 255)));
      bd[idx] = bd[idx + 1] = bd[idx + 2] = bump;
      bd[idx + 3] = 255;

      // Smooth satin wood along fibers, slightly matte in recessed pores
      const rough = Math.max(0, Math.min(255, Math.round((0.36 + (1 - mix) * 0.22 + (pore > 0.78 ? 0.22 : 0)) * 255)));
      rd[idx] = rd[idx + 1] = rd[idx + 2] = rough;
      rd[idx + 3] = 255;
    }
  }
  aCtx.putImageData(aImg, 0, 0);
  bCtx.putImageData(bImg, 0, 0);
  rCtx.putImageData(rImg, 0, 0);

  const wrap = (canvas, isColor) => {
    const tex = new THREE.CanvasTexture(canvas);
    tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(repeatX, repeatY);
    tex.anisotropy = 8;
    if (isColor) tex.colorSpace = THREE.SRGBColorSpace;
    tex.needsUpdate = true;
    return tex;
  };
  return {
    map: wrap(albedoCanvas, true),
    bumpMap: wrap(bumpCanvas, false),
    roughnessMap: wrap(roughCanvas, false),
  };
}

let woodPieceTextures = null;
function getWoodPieceTextures() {
  if (woodPieceTextures) return woodPieceTextures;
  woodPieceTextures = {
    // Neutral luminance wood grain multiplied by theme piece color
    white: createWoodTextureSet({ size: 256, seed: 2.1, lightHex: 0xffffff, darkHex: 0xc2a278, rings: 8, repeatX: 2, repeatY: 2 }),
    black: createWoodTextureSet({ size: 256, seed: 5.7, lightHex: 0xffffff, darkHex: 0x9c7b5c, rings: 9, repeatX: 2, repeatY: 2 }),
  };
  return woodPieceTextures;
}

let woodBoardTextures = null;
export function getWoodBoardTextures() {
  if (woodBoardTextures) return woodBoardTextures;
  woodBoardTextures = {
    light: createWoodTextureSet({ size: 512, seed: 1.3, lightHex: 0xf1d6a8, darkHex: 0xc99c62, rings: 5, repeatX: 1, repeatY: 1 }),
    dark: createWoodTextureSet({ size: 512, seed: 4.9, lightHex: 0x9e6339, darkHex: 0x5c3116, rings: 6, repeatX: 1, repeatY: 1 }),
    frame: createWoodTextureSet({ size: 512, seed: 8.4, lightHex: 0x5a341c, darkHex: 0x2c160a, rings: 8, repeatX: 3, repeatY: 3 }),
  };
  return woodBoardTextures;
}

// ---------------------------------------------------------------------------
// Material sets per side & theme (body, armor metal, dark trim, glowing gem).
// ---------------------------------------------------------------------------
const materialSets = {};

export function disposePieceMaterials() {
  for (const key of Object.keys(materialSets)) {
    const set = materialSets[key];
    set.body.dispose();
    set.armor.dispose();
    set.trim.dispose();
    set.gem.dispose();
    delete materialSets[key];
  }
  disposeForestMaterials();
  disposeThemeMaterials();
}

export function getPieceMaterials(white, glass, style, addRim) {
  if (style.material === 'forest') {
    const tex = getSharedTextures();
    return { ...getForestMaterials(white, glass, tex.bodyBump, tex.bodyAlbedo), isForest: true };
  }
  if (style.material === 'sakura') {
    const tex = getSharedTextures();
    return getSakuraMaterials(white, glass, tex.bodyBump, tex.bodyAlbedo);
  }
  if (style.material === 'steampunk') {
    const tex = getSharedTextures();
    return getSteampunkMaterials(white, glass, tex.armorBump, tex.armorRough);
  }
  const isWood = style.material === 'wood';
  const key = `${white ? 'w' : 'b'}${glass ? 'g' : ''}${isWood ? 'W' : ''}`;
  if (materialSets[key]) return materialSets[key];

  const tex = getSharedTextures();
  const woodTex = isWood ? getWoodPieceTextures()[white ? 'white' : 'black'] : null;
  const { color, rim, finish } = style;
  const hsl = {};
  color.getHSL(hsl);

  // 1. Primary sculpted body material (carved wood / carved stone / glass)
  const body = glass
    ? new THREE.MeshPhysicalMaterial({
        color,
        map: woodTex ? woodTex.map : tex.bodyAlbedo,
        bumpMap: woodTex ? woodTex.bumpMap : tex.bodyBump,
        bumpScale: 0.008,
        roughness: 0.06,
        metalness: 0.02,
        ior: 1.5,
        clearcoat: 1,
        clearcoatRoughness: 0.04,
        transparent: true,
        opacity: 0.82,
        specularIntensity: 1,
        depthWrite: true,
        envMapIntensity: hsl.l < 0.3 ? 0.75 : 1.45,
      })
    : isWood
      ? new THREE.MeshPhysicalMaterial({
          color,
          map: woodTex.map,
          bumpMap: woodTex.bumpMap,
          bumpScale: 0.024,
          roughnessMap: woodTex.roughnessMap,
          roughness: 0.44,
          metalness: 0.02,
          clearcoat: 0.55,
          clearcoatRoughness: 0.24,
          sheen: 0.12,
        })
      : new THREE.MeshPhysicalMaterial({
          color,
          map: tex.bodyAlbedo,
          bumpMap: tex.bodyBump,
          bumpScale: 0.015,
          ...finish,
        });

  // 2. Armor plate material (high-contrast metallic plates so every silhouette &
  //    armor detail pops clearly against both light and dark pieces).
  let armorColor;
  let trimColor;
  let gemColor;
  let gemEmissive;

  if (rim) {
    // Neon / cyberpunk theme: dark chrome armor + vivid rim-colored energy cores
    armorColor = color.clone().lerp(rim, 0.32).multiplyScalar(1.15);
    trimColor = rim.clone().lerp(new THREE.Color(0xffffff), 0.25);
    gemColor = rim.clone().lerp(new THREE.Color(0xffffff), 0.45);
    gemEmissive = rim.clone();
  } else if (isWood) {
    // Heirloom carved wood & inlaid brass/bronze armor
    if (white) {
      armorColor = new THREE.Color(0xc89d4c); // warm burnished brass on boxwood
      trimColor = new THREE.Color(0xe6c373);
      gemColor = new THREE.Color(0x52c48c); // inlaid jade-emerald gem
      gemEmissive = new THREE.Color(0x1e8a52);
    } else {
      armorColor = new THREE.Color(0x8a5b38); // antique hammered copper-bronze on walnut
      trimColor = new THREE.Color(0xc78f54);
      gemColor = new THREE.Color(0xff9f38); // warm amber-ember gem
      gemEmissive = new THREE.Color(0xc95210);
    }
  } else if (white) {
    // White side: warm champagne-gold / burnished steel armor & sapphire-gold core
    armorColor = hsl.s > 0.25
      ? color.clone().lerp(new THREE.Color(0xe9edf5), 0.52)
      : new THREE.Color(0xd9b86c); // classic champagne gold on ivory/white
    trimColor = hsl.s > 0.25
      ? new THREE.Color(0xcfd8e6)
      : new THREE.Color(0xf0d58c);
    gemColor = hsl.s > 0.25 ? new THREE.Color(0x9ff5ff) : new THREE.Color(0x3a8fff);
    gemEmissive = hsl.s > 0.25 ? new THREE.Color(0x28c4d8) : new THREE.Color(0x1b62e8);
  } else {
    // Black side: forged gunmetal / burnished bronze armor & warm ember-ruby core
    const isWarmAccent = hsl.h > 0.04 && hsl.h < 0.18 && hsl.s > 0.4; // e.g. Obsidian amber
    const isCoral = hsl.h > 0.9 || hsl.h < 0.04;
    if (isWarmAccent) {
      armorColor = new THREE.Color(0x3a3b42); // dark forged iron on amber
      trimColor = new THREE.Color(0x6b6d78);
      gemColor = new THREE.Color(0xffd27a);
      gemEmissive = new THREE.Color(0xff8c1a);
    } else if (isCoral && hsl.s > 0.35) {
      armorColor = new THREE.Color(0x4b3446); // dark plum-bronze on coral
      trimColor = new THREE.Color(0xe5a49c);
      gemColor = new THREE.Color(0xff9eb5);
      gemEmissive = new THREE.Color(0xe83b66);
    } else {
      armorColor = new THREE.Color(0x786552); // forged antique bronze on obsidian black
      trimColor = new THREE.Color(0xb89668);
      gemColor = new THREE.Color(0xff5248);
      gemEmissive = new THREE.Color(0xd4221c);
    }
  }

  const armor = new THREE.MeshPhysicalMaterial({
    color: armorColor,
    bumpMap: tex.armorBump,
    bumpScale: 0.022,
    roughnessMap: tex.armorRough,
    roughness: glass ? 0.16 : 0.32,
    metalness: glass ? 0.72 : 0.84,
    clearcoat: glass ? 0.9 : 0.4,
    clearcoatRoughness: 0.18,
    envMapIntensity: 1.35,
  });

  const trim = new THREE.MeshPhysicalMaterial({
    color: trimColor,
    bumpMap: tex.armorBump,
    bumpScale: 0.012,
    roughness: 0.22,
    metalness: 0.92,
    clearcoat: 0.6,
    clearcoatRoughness: 0.12,
    envMapIntensity: 1.5,
  });

  const gem = new THREE.MeshPhysicalMaterial({
    color: gemColor,
    emissive: gemEmissive,
    emissiveIntensity: rim ? 1.55 : 0.85,
    roughness: 0.1,
    metalness: 0.15,
    clearcoat: 1,
    clearcoatRoughness: 0.05,
  });

  if (rim && addRim) {
    addRim(body, rim, glass ? 1.6 : 2.2);
    addRim(armor, rim, glass ? 1.1 : 1.5);
  }

  const set = { body, armor, trim, gem };
  materialSets[key] = set;
  return set;
}

// ---------------------------------------------------------------------------
// Geometry helpers (preserving position, normal, and uv for textured meshes).
// ---------------------------------------------------------------------------
function mergeGeos(list) {
  const valid = list.filter(Boolean);
  let totalVerts = 0;
  let totalIdx = 0;
  for (const g of valid) {
    totalVerts += g.attributes.position.count;
    totalIdx += g.index ? g.index.count : g.attributes.position.count;
  }
  const pos = new Float32Array(totalVerts * 3);
  const nor = new Float32Array(totalVerts * 3);
  const uvs = new Float32Array(totalVerts * 2);
  const idx = new Uint32Array(totalIdx);
  let v = 0;
  let k = 0;
  for (const g of valid) {
    if (!g.attributes.normal) g.computeVertexNormals();
    const n = g.attributes.position.count;
    pos.set(g.attributes.position.array.subarray(0, n * 3), v * 3);
    nor.set(g.attributes.normal.array.subarray(0, n * 3), v * 3);
    if (g.attributes.uv) {
      uvs.set(g.attributes.uv.array.subarray(0, n * 2), v * 2);
    }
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

function lathe(points, segs = 32) {
  return new THREE.LatheGeometry(points.map(([r, y]) => new THREE.Vector2(r, y)), segs);
}
const tr = (g, x = 0, y = 0, z = 0) => { g.translate(x, y, z); return g; };
const rx = (g, a) => { g.rotateX(a); return g; };
const ry = (g, a) => { g.rotateY(a); return g; };
const rz = (g, a) => { g.rotateZ(a); return g; };
const sc = (g, x, y, z) => { g.scale(x, y, z); return g; };

function makePartBuckets() {
  return { body: [], armor: [], trim: [], gem: [] };
}
function finalizeBuckets(buckets) {
  const out = {};
  for (const slot of ['body', 'armor', 'trim', 'gem']) {
    if (buckets[slot].length) out[slot] = mergeGeos(buckets[slot]);
  }
  return out;
}

// Common armored pedestal base helper
function addPedestal(b, radius = 0.34, height = 0.14, segs = 24) {
  b.body.push(
    lathe([
      [0, 0],
      [radius, 0],
      [radius + 0.015, 0.025],
      [radius, 0.055],
      [radius * 0.85, 0.09],
      [radius * 0.82, height],
      [0, height],
    ], segs),
  );
  b.armor.push(
    tr(rx(new THREE.TorusGeometry(radius * 0.98, 0.018, 10, segs), Math.PI / 2), 0, 0.032, 0),
    tr(rx(new THREE.TorusGeometry(radius * 0.85, 0.016, 10, segs), Math.PI / 2), 0, height - 0.01, 0),
  );
  // Rivets around the base ring
  const rivets = 8;
  for (let i = 0; i < rivets; i++) {
    const a = (i / rivets) * Math.PI * 2;
    b.trim.push(tr(new THREE.SphereGeometry(0.014, 8, 6), Math.cos(a) * radius * 0.99, 0.035, Math.sin(a) * radius * 0.99));
  }
}

// ---------------------------------------------------------------------------
// Cached blueprints for the 6 distinct armored piece archetypes.
// Each blueprint defines static geometry buckets + named articulated sub-parts
// with pivot positions so they can animate smoothly.
// All pieces face -Z natively.
// ---------------------------------------------------------------------------
const blueprints = {};

function buildPawnBlueprint() {
  const base = makePartBuckets();
  addPedestal(base, 0.30, 0.13, 16);
  // Armored greave / lower skirt
  base.body.push(lathe([[0, 0.13], [0.22, 0.13], [0.18, 0.24], [0, 0.24]], 16));
  base.armor.push(tr(new THREE.CylinderGeometry(0.185, 0.225, 0.06, 8), 0, 0.17, 0));

  // Animated upper body (cuirass + pauldrons + sallet helmet + visor)
  const upper = makePartBuckets();
  // Torso cuirass
  upper.body.push(lathe([[0, 0], [0.17, 0], [0.19, 0.10], [0.15, 0.20], [0, 0.21]], 16));
  upper.armor.push(
    tr(sc(new THREE.SphereGeometry(0.16, 16, 12), 1.05, 0.95, 0.95), 0, 0.10, 0),
    // Shoulder pauldrons
    tr(sc(new THREE.SphereGeometry(0.095, 12, 10), 1.0, 0.85, 1.1), -0.17, 0.17, 0),
    tr(sc(new THREE.SphereGeometry(0.095, 12, 10), 1.0, 0.85, 1.1), 0.17, 0.17, 0),
  );
  upper.trim.push(
    tr(rx(new THREE.TorusGeometry(0.155, 0.015, 8, 20), Math.PI / 2), 0, 0.21, 0),
  );
  // Domed Sallet Helmet
  upper.body.push(tr(sc(new THREE.SphereGeometry(0.145, 20, 14), 1, 1.08, 1.05), 0, 0.33, 0));
  // Helmet crest & brow band
  upper.armor.push(
    tr(rx(new THREE.TorusGeometry(0.142, 0.02, 8, 20), Math.PI / 2), 0, 0.32, 0),
    tr(sc(new THREE.BoxGeometry(0.04, 0.09, 0.24), 1, 1, 1), 0, 0.44, 0.01),
    // Cheek guards
    tr(new THREE.BoxGeometry(0.04, 0.11, 0.11), -0.125, 0.28, -0.04),
    tr(new THREE.BoxGeometry(0.04, 0.11, 0.11), 0.125, 0.28, -0.04),
  );
  upper.trim.push(
    tr(new THREE.BoxGeometry(0.026, 0.10, 0.03), 0, 0.31, -0.142), // nasal bar
  );
  // Glowing visor slit
  upper.gem.push(
    tr(new THREE.BoxGeometry(0.17, 0.032, 0.04), 0, 0.33, -0.125),
  );

  // Kite shield (left front)
  const shield = makePartBuckets();
  const sh = new THREE.Shape();
  sh.moveTo(0, 0.16);
  sh.lineTo(0.12, 0.13);
  sh.lineTo(0.11, -0.02);
  sh.lineTo(0, -0.17);
  sh.lineTo(-0.11, -0.02);
  sh.lineTo(-0.12, 0.13);
  sh.closePath();
  const shieldGeo = new THREE.ExtrudeGeometry(sh, { depth: 0.03, bevelEnabled: true, bevelThickness: 0.012, bevelSize: 0.01, bevelSegments: 2 });
  shieldGeo.translate(0, 0, -0.015);
  shield.armor.push(shieldGeo);
  shield.trim.push(
    tr(new THREE.BoxGeometry(0.03, 0.24, 0.045), 0, 0.0, -0.01),
    tr(new THREE.BoxGeometry(0.17, 0.03, 0.045), 0, 0.04, -0.01),
  );
  shield.gem.push(tr(new THREE.OctahedronGeometry(0.032), 0, 0.04, -0.032));

  // Upright Halberd / Spear (right side)
  const weapon = makePartBuckets();
  weapon.trim.push(tr(new THREE.CylinderGeometry(0.016, 0.018, 0.56, 8), 0, 0.18, 0));
  weapon.armor.push(
    tr(rx(new THREE.ConeGeometry(0.042, 0.16, 4), 0), 0, 0.51, 0),
    // Small axe flange
    tr(new THREE.BoxGeometry(0.018, 0.09, 0.07), 0, 0.42, -0.035),
  );
  weapon.gem.push(tr(new THREE.SphereGeometry(0.02, 8, 8), 0, 0.43, 0));

  return {
    base: finalizeBuckets(base),
    parts: {
      upper: { geo: finalizeBuckets(upper), pos: [0, 0.21, 0] },
      shield: { geo: finalizeBuckets(shield), pos: [-0.21, 0.16, -0.12], rot: [0, 0.42, 0.08], parent: 'upper' },
      weapon: { geo: finalizeBuckets(weapon), pos: [0.22, 0.06, -0.04], rot: [0.06, 0, -0.06], parent: 'upper' },
    },
  };
}

function buildRookBlueprint() {
  const base = makePartBuckets();
  addPedestal(base, 0.36, 0.14, 8);
  // Heavy octagonal fortified tower shaft
  base.body.push(
    tr(new THREE.CylinderGeometry(0.24, 0.29, 0.42, 8), 0, 0.35, 0),
  );
  // 4 Corner buttresses for unmistakable castle silhouette
  for (let i = 0; i < 4; i++) {
    const a = (i / 4) * Math.PI * 2 + Math.PI / 4;
    const fin = new THREE.BoxGeometry(0.11, 0.38, 0.16);
    ry(fin, -a);
    base.armor.push(tr(fin, Math.cos(a) * 0.24, 0.28, Math.sin(a) * 0.24));
  }
  // Iron reinforcement bands
  base.trim.push(
    tr(rx(new THREE.TorusGeometry(0.265, 0.018, 8, 8), Math.PI / 2), 0, 0.28, 0),
    tr(rx(new THREE.TorusGeometry(0.245, 0.018, 8, 8), Math.PI / 2), 0, 0.46, 0),
  );
  // Front portcullis gate frame + glowing arch
  base.armor.push(
    tr(new THREE.BoxGeometry(0.18, 0.24, 0.06), 0, 0.25, -0.25),
  );
  base.gem.push(
    tr(new THREE.BoxGeometry(0.10, 0.16, 0.03), 0, 0.24, -0.275),
  );
  // Portcullis bars
  for (const bx of [-0.03, 0, 0.03]) {
    base.trim.push(tr(new THREE.BoxGeometry(0.012, 0.17, 0.04), bx, 0.24, -0.285));
  }

  // Animated rotating turret head with 4 bold crenellated battlements
  const turret = makePartBuckets();
  turret.body.push(
    // Machicolation flared collar
    tr(new THREE.CylinderGeometry(0.32, 0.24, 0.12, 8), 0, 0.06, 0),
    tr(new THREE.CylinderGeometry(0.31, 0.31, 0.06, 8), 0, 0.15, 0),
  );
  turret.trim.push(
    tr(rx(new THREE.TorusGeometry(0.31, 0.018, 8, 16), Math.PI / 2), 0, 0.13, 0),
  );
  // 4 chunky merlons (unmistakable square/cross battlement top from above!)
  for (let i = 0; i < 4; i++) {
    const a = (i / 4) * Math.PI * 2;
    const mBody = ry(new THREE.BoxGeometry(0.21, 0.15, 0.12), -a);
    turret.body.push(tr(mBody, Math.cos(a) * 0.23, 0.23, Math.sin(a) * 0.23));
    const mCap = ry(new THREE.BoxGeometry(0.23, 0.035, 0.14), -a);
    turret.armor.push(tr(mCap, Math.cos(a) * 0.23, 0.31, Math.sin(a) * 0.23));
    // Glowing embrasure slit in each merlon
    const slit = ry(new THREE.BoxGeometry(0.035, 0.07, 0.135), -a);
    turret.gem.push(tr(slit, Math.cos(a) * 0.23, 0.23, Math.sin(a) * 0.23));
  }
  // Central cradle prongs
  for (let i = 0; i < 4; i++) {
    const a = (i / 4) * Math.PI * 2 + Math.PI / 4;
    const prong = ry(rz(new THREE.BoxGeometry(0.03, 0.12, 0.03), 0.25), -a);
    turret.trim.push(tr(prong, Math.cos(a) * 0.10, 0.21, Math.sin(a) * 0.10));
  }

  // Animated pulsing siege brazier crystal in center of turret
  const core = makePartBuckets();
  core.gem.push(sc(new THREE.OctahedronGeometry(0.095, 0), 1, 1.35, 1));
  core.trim.push(rx(new THREE.TorusGeometry(0.11, 0.012, 8, 16), Math.PI / 2));

  return {
    base: finalizeBuckets(base),
    parts: {
      turret: { geo: finalizeBuckets(turret), pos: [0, 0.54, 0] },
      core: { geo: finalizeBuckets(core), pos: [0, 0.27, 0], parent: 'turret' },
    },
  };
}

function buildKnightBlueprint() {
  const base = makePartBuckets();
  addPedestal(base, 0.34, 0.14, 24);
  // Broad armored chest barding (peytral)
  base.body.push(lathe([[0, 0.14], [0.27, 0.14], [0.25, 0.26], [0.19, 0.34], [0, 0.34]], 20));
  base.armor.push(
    // Front breastplate shield on horse chest
    tr(sc(new THREE.SphereGeometry(0.18, 16, 12), 1.15, 0.9, 0.75), 0, 0.24, -0.14),
    // Side barding pauldrons
    tr(sc(new THREE.SphereGeometry(0.13, 12, 10), 0.8, 0.9, 1.25), -0.21, 0.23, -0.02),
    tr(sc(new THREE.SphereGeometry(0.13, 12, 10), 0.8, 0.9, 1.25), 0.21, 0.23, -0.02),
  );
  base.trim.push(
    tr(rx(new THREE.TorusGeometry(0.22, 0.018, 8, 20), Math.PI / 2), 0, 0.31, 0),
  );

  // Articulated Warhorse Head & Neck (facing -Z natively!)
  const head = makePartBuckets();
  // Profile drawn in (+X = forward -> rotated to -Z), Y = height above pivot
  const s = new THREE.Shape();
  const pts = [
    [-0.22, -0.04], [0.20, -0.04], [0.18, 0.06], [0.11, 0.16],
    [0.09, 0.26], [0.18, 0.28], [0.33, 0.30], [0.40, 0.36],
    [0.37, 0.44], [0.27, 0.48], [0.15, 0.53], [0.09, 0.61],
    [0.05, 0.70], [-0.01, 0.62], [-0.08, 0.68], [-0.14, 0.58],
    [-0.18, 0.50], [-0.26, 0.38], [-0.30, 0.22], [-0.27, 0.08],
  ];
  s.moveTo(...pts[0]);
  for (const p of pts.slice(1)) s.lineTo(...p);
  s.closePath();
  const headGeo = new THREE.ExtrudeGeometry(s, {
    depth: 0.17,
    bevelEnabled: true,
    bevelThickness: 0.055,
    bevelSize: 0.038,
    bevelSegments: 4,
    curveSegments: 8,
  });
  headGeo.translate(0, 0, -0.085);
  // Rotate +X forward to -Z forward
  headGeo.rotateY(Math.PI / 2);
  head.body.push(headGeo);

  // Chanfron (metallic horse face armor plate along snout & brow)
  head.armor.push(
    tr(rx(new THREE.BoxGeometry(0.15, 0.055, 0.30), 0.34), 0, 0.49, -0.22),
    // Forehead brow guard + spike
    tr(rx(new THREE.ConeGeometry(0.038, 0.14, 6), -0.95), 0, 0.57, -0.17),
    // Cheek plates
    tr(rx(new THREE.BoxGeometry(0.035, 0.13, 0.17), 0.25), -0.115, 0.42, -0.14),
    tr(rx(new THREE.BoxGeometry(0.035, 0.13, 0.17), 0.25), 0.115, 0.42, -0.14),
    // Armored noseband / bridle
    tr(rx(new THREE.TorusGeometry(0.105, 0.016, 8, 14), 0.3), 0, 0.38, -0.29),
  );
  // Segmented armored mane plates down the back of the neck (+Z)
  for (let i = 0; i < 5; i++) {
    const t = i / 4;
    const plate = rx(new THREE.BoxGeometry(0.14 - t * 0.02, 0.09, 0.085), -0.40 + t * 0.28);
    head.trim.push(tr(plate, 0, 0.56 - t * 0.40, 0.20 + Math.sin(t * Math.PI) * 0.14));
  }
  // Glowing warhorse eyes
  head.gem.push(
    tr(new THREE.SphereGeometry(0.032, 10, 8), -0.125, 0.47, -0.15),
    tr(new THREE.SphereGeometry(0.032, 10, 8), 0.125, 0.47, -0.15),
  );

  // Swept Plume / Crest at top of head
  const plume = makePartBuckets();
  plume.trim.push(tr(rx(new THREE.ConeGeometry(0.045, 0.20, 8), 1.05), 0, 0.04, 0.09));
  plume.gem.push(tr(new THREE.SphereGeometry(0.028, 8, 8), 0, 0.02, 0.01));

  return {
    base: finalizeBuckets(base),
    parts: {
      head: { geo: finalizeBuckets(head), pos: [0, 0.28, 0.04] },
      plume: { geo: finalizeBuckets(plume), pos: [0, 0.64, 0.05], parent: 'head' },
    },
  };
}

function buildBishopBlueprint() {
  const base = makePartBuckets();
  addPedestal(base, 0.32, 0.14, 24);
  // Slender fluted cleric body
  base.body.push(
    lathe([
      [0, 0.14], [0.23, 0.14], [0.16, 0.24], [0.12, 0.54],
      [0.20, 0.59], [0.20, 0.63], [0.11, 0.65], [0, 0.65],
    ], 24),
  );
  // Front armored stole / tabard strip + winged shoulder mantle
  base.armor.push(
    tr(new THREE.BoxGeometry(0.09, 0.42, 0.04), 0, 0.36, -0.145),
    tr(new THREE.BoxGeometry(0.09, 0.42, 0.04), 0, 0.36, 0.145),
    // Pointed clerical pauldrons
    tr(rz(new THREE.ConeGeometry(0.10, 0.20, 6), 0.85), -0.19, 0.56, 0),
    tr(rz(new THREE.ConeGeometry(0.10, 0.20, 6), -0.85), 0.19, 0.56, 0),
  );
  base.trim.push(
    tr(rx(new THREE.TorusGeometry(0.205, 0.017, 8, 24), Math.PI / 2), 0, 0.61, 0),
    tr(rx(new THREE.TorusGeometry(0.145, 0.014, 8, 20), Math.PI / 2), 0, 0.25, 0),
  );

  // Iconic Tall Cleft Miter Head (unmistakable split bishop silhouette!)
  const head = makePartBuckets();
  // Front miter peak (angled slightly forward) and back peak (angled slightly back)
  // creating a crisp V-cleft down the top!
  const miterHalf = (zSign) => {
    const g = sc(new THREE.ConeGeometry(0.145, 0.38, 12), 1.0, 1.0, 0.62);
    rx(g, zSign * 0.22);
    tr(g, 0, 0.21, zSign * 0.055);
    return g;
  };
  head.body.push(miterHalf(-1), miterHalf(1));
  // Lower miter collar & filigree arch
  head.armor.push(
    tr(new THREE.CylinderGeometry(0.16, 0.12, 0.10, 16), 0, 0.05, 0),
    tr(rx(new THREE.TorusGeometry(0.155, 0.016, 8, 20), Math.PI / 2), 0, 0.09, 0),
    // Vertical filigree spine on front miter
    tr(rx(new THREE.BoxGeometry(0.032, 0.28, 0.03), -0.22), 0, 0.22, -0.12),
  );
  // Top finial orb + glowing brow diamond
  head.trim.push(tr(new THREE.SphereGeometry(0.048, 14, 10), 0, 0.42, 0));
  head.gem.push(
    tr(sc(new THREE.OctahedronGeometry(0.048), 0.9, 1.3, 0.6), 0, 0.20, -0.145),
    tr(new THREE.OctahedronGeometry(0.038), 0, 0.42, 0),
  );

  // Continuously orbiting arcane halo ring around the miter!
  const halo = makePartBuckets();
  halo.trim.push(rx(new THREE.TorusGeometry(0.24, 0.014, 8, 32), Math.PI / 2));
  for (let i = 0; i < 4; i++) {
    const a = (i / 4) * Math.PI * 2;
    halo.gem.push(tr(new THREE.OctahedronGeometry(0.028), Math.cos(a) * 0.24, 0, Math.sin(a) * 0.24));
  }

  return {
    base: finalizeBuckets(base),
    parts: {
      head: { geo: finalizeBuckets(head), pos: [0, 0.64, 0] },
      halo: { geo: finalizeBuckets(halo), pos: [0, 0.84, 0], rot: [0.32, 0, 0.18] },
    },
  };
}

function buildQueenBlueprint() {
  const base = makePartBuckets();
  addPedestal(base, 0.35, 0.15, 28);
  // Graceful flared armored gown & corset
  base.body.push(
    lathe([
      [0, 0.15], [0.27, 0.15], [0.18, 0.28], [0.12, 0.60],
      [0.22, 0.68], [0.22, 0.72], [0.14, 0.75], [0.23, 0.88],
      [0.14, 0.86], [0, 0.84],
    ], 28),
  );
  // Sculpted armor corset ribs around waist & gown
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2;
    const rib = ry(rz(new THREE.BoxGeometry(0.025, 0.42, 0.03), 0.16), -a);
    base.armor.push(tr(rib, Math.cos(a) * 0.16, 0.38, Math.sin(a) * 0.16));
  }
  base.trim.push(
    tr(rx(new THREE.TorusGeometry(0.225, 0.018, 8, 28), Math.PI / 2), 0, 0.70, 0),
    tr(rx(new THREE.TorusGeometry(0.225, 0.020, 8, 28), Math.PI / 2), 0, 0.87, 0),
  );
  // Dramatic wide 6-spired flared Royal Crown (unmistakable wide star from above!)
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2;
    const spike = new THREE.ConeGeometry(0.052, 0.24, 6);
    rz(spike, -0.34);
    ry(spike, -a);
    base.armor.push(tr(spike, Math.cos(a) * 0.24, 0.96, Math.sin(a) * 0.24));
    // Crown jewel perched on each spire tip
    base.gem.push(tr(new THREE.SphereGeometry(0.036, 10, 8), Math.cos(a) * 0.285, 1.07, Math.sin(a) * 0.285));
  }

  // Articulated winged shoulder pauldrons
  const makeWing = (sign) => {
    const w = makePartBuckets();
    w.armor.push(
      tr(rz(new THREE.BoxGeometry(0.18, 0.04, 0.14), sign * 0.45), sign * 0.08, 0.04, 0),
      tr(rz(new THREE.BoxGeometry(0.14, 0.032, 0.11), sign * 0.65), sign * 0.13, 0.11, 0.02),
    );
    w.trim.push(
      tr(rz(new THREE.BoxGeometry(0.19, 0.018, 0.03), sign * 0.45), sign * 0.08, 0.06, -0.06),
    );
    return finalizeBuckets(w);
  };

  // Floating rotating royal diamond + diadem ring above the crown
  const crystal = makePartBuckets();
  crystal.gem.push(sc(new THREE.OctahedronGeometry(0.082, 0), 1.0, 1.45, 1.0));
  crystal.trim.push(
    rx(new THREE.TorusGeometry(0.135, 0.013, 8, 24), Math.PI / 2),
    rx(new THREE.TorusGeometry(0.135, 0.010, 8, 24), Math.PI / 3),
  );

  return {
    base: finalizeBuckets(base),
    parts: {
      leftWing: { geo: makeWing(-1), pos: [-0.18, 0.68, 0] },
      rightWing: { geo: makeWing(1), pos: [0.18, 0.68, 0] },
      crystal: { geo: finalizeBuckets(crystal), pos: [0, 1.08, 0] },
    },
  };
}

function buildKingBlueprint() {
  const base = makePartBuckets();
  addPedestal(base, 0.37, 0.16, 28);
  // Commanding lower armored skirt
  base.body.push(
    lathe([
      [0, 0.16], [0.29, 0.16], [0.22, 0.32], [0.18, 0.48], [0, 0.48],
    ], 24),
  );
  base.armor.push(
    tr(new THREE.CylinderGeometry(0.20, 0.28, 0.14, 8), 0, 0.25, 0),
  );
  base.trim.push(
    tr(rx(new THREE.TorusGeometry(0.24, 0.018, 8, 24), Math.PI / 2), 0, 0.32, 0),
  );

  // Articulated Imperial Upper Torso + Massive Pauldrons + Closed Arched Crown
  const upper = makePartBuckets();
  upper.body.push(
    lathe([
      [0, 0], [0.18, 0], [0.23, 0.18], [0.24, 0.34],
      [0.18, 0.42], [0.22, 0.50], [0.21, 0.58], [0, 0.58],
    ], 24),
  );
  // Broad heavy imperial cuirass + gorget + massive layered domed pauldrons
  upper.armor.push(
    tr(sc(new THREE.SphereGeometry(0.22, 16, 12), 1.15, 0.95, 0.95), 0, 0.22, 0),
    // Left & right heavy imperial pauldrons
    tr(sc(new THREE.SphereGeometry(0.14, 14, 10), 1.1, 0.9, 1.15), -0.25, 0.32, 0),
    tr(sc(new THREE.SphereGeometry(0.14, 14, 10), 1.1, 0.9, 1.15), 0.25, 0.32, 0),
    // High protective gorget collar
    tr(new THREE.CylinderGeometry(0.21, 0.18, 0.09, 16), 0, 0.42, 0),
    // Imperial crown band
    tr(new THREE.CylinderGeometry(0.235, 0.21, 0.10, 16), 0, 0.53, 0),
  );
  upper.trim.push(
    // Chest cross emblem
    tr(new THREE.BoxGeometry(0.04, 0.18, 0.04), 0, 0.22, -0.215),
    tr(new THREE.BoxGeometry(0.14, 0.04, 0.04), 0, 0.25, -0.215),
    // Pauldron trim rings
    tr(rz(new THREE.TorusGeometry(0.135, 0.016, 8, 16), Math.PI / 2), -0.25, 0.31, 0),
    tr(rz(new THREE.TorusGeometry(0.135, 0.016, 8, 16), Math.PI / 2), 0.25, 0.31, 0),
    // Crown band rim
    tr(rx(new THREE.TorusGeometry(0.235, 0.02, 8, 24), Math.PI / 2), 0, 0.58, 0),
    // 4 Arched Imperial Crown Hoops converging to the royal orb
    tr(new THREE.TorusGeometry(0.20, 0.022, 8, 20, Math.PI), 0, 0.57, 0),
    tr(ry(new THREE.TorusGeometry(0.20, 0.022, 8, 20, Math.PI), Math.PI / 2), 0, 0.57, 0),
    // Royal orb under the cross
    tr(new THREE.SphereGeometry(0.068, 14, 10), 0, 0.77, 0),
  );
  // Crown jewels around the band
  for (let i = 0; i < 4; i++) {
    const a = (i / 4) * Math.PI * 2;
    upper.gem.push(tr(new THREE.OctahedronGeometry(0.032), Math.cos(a) * 0.24, 0.53, Math.sin(a) * 0.24));
  }

  // Animated Flowing Regal Cape (hinged at back shoulders, +Z)
  const cape = makePartBuckets();
  const cs = new THREE.Shape();
  cs.moveTo(-0.16, 0);
  cs.lineTo(0.16, 0);
  cs.lineTo(0.22, -0.42);
  cs.lineTo(0, -0.47);
  cs.lineTo(-0.22, -0.42);
  cs.closePath();
  const capeGeo = new THREE.ExtrudeGeometry(cs, { depth: 0.024, bevelEnabled: true, bevelThickness: 0.007, bevelSize: 0.007, bevelSegments: 2 });
  capeGeo.translate(0, 0, -0.012);
  rx(capeGeo, 0.14);
  cape.armor.push(capeGeo);
  cape.trim.push(tr(rx(new THREE.BoxGeometry(0.38, 0.032, 0.036), 0.14), 0, -0.41, 0.065));

  // Bold, unmistakable 3D Imperial Cross finial (reaches y = 1.30!)
  const cross = makePartBuckets();
  cross.trim.push(
    tr(new THREE.BoxGeometry(0.072, 0.27, 0.062), 0, 0.135, 0),
    tr(new THREE.BoxGeometry(0.22, 0.068, 0.062), 0, 0.17, 0),
    // Flared cross-end caps
    tr(new THREE.BoxGeometry(0.095, 0.035, 0.075), 0, 0.265, 0),
    tr(new THREE.BoxGeometry(0.035, 0.092, 0.075), -0.105, 0.17, 0),
    tr(new THREE.BoxGeometry(0.035, 0.092, 0.075), 0.105, 0.17, 0),
  );
  cross.gem.push(tr(new THREE.OctahedronGeometry(0.048), 0, 0.17, 0));

  return {
    base: finalizeBuckets(base),
    parts: {
      upper: { geo: finalizeBuckets(upper), pos: [0, 0.34, 0] },
      cape: { geo: finalizeBuckets(cape), pos: [0, 0.34, 0.15], parent: 'upper' },
      cross: { geo: finalizeBuckets(cross), pos: [0, 0.81, 0], parent: 'upper' },
    },
  };
}

const BUILDERS = {
  p: buildPawnBlueprint,
  r: buildRookBlueprint,
  n: buildKnightBlueprint,
  b: buildBishopBlueprint,
  q: buildQueenBlueprint,
  k: buildKingBlueprint,
};

function getBlueprint(type) {
  return (blueprints[type] ??= (BUILDERS[type] || buildPawnBlueprint)());
}

function addBucketsTo(parent, buckets, mats) {
  for (const slot of ['body', 'armor', 'trim', 'gem']) {
    const geo = buckets[slot];
    if (!geo) continue;
    const m = new THREE.Mesh(geo, mats[slot]);
    m.castShadow = true;
    m.receiveShadow = true;
    parent.add(m);
  }
}

// ---------------------------------------------------------------------------
// Soft grounding contact shadow (ambient occlusion disc beneath each piece).
// Fades and softens naturally when a piece lifts, jumps, or floats away.
// ---------------------------------------------------------------------------
let contactShadowGeo = null;
let contactShadowMat = null;

function createContactShadowMesh(radius = 0.44) {
  if (!contactShadowGeo) {
    contactShadowGeo = new THREE.PlaneGeometry(1, 1);
    contactShadowGeo.rotateX(-Math.PI / 2);
  }
  if (!contactShadowMat) {
    const c = document.createElement('canvas');
    c.width = c.height = 128;
    const g = c.getContext('2d');
    const grad = g.createRadialGradient(64, 64, 8, 64, 64, 62);
    grad.addColorStop(0, 'rgba(0,0,0,0.44)');
    grad.addColorStop(0.55, 'rgba(0,0,0,0.22)');
    grad.addColorStop(0.82, 'rgba(0,0,0,0.06)');
    grad.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = grad;
    g.fillRect(0, 0, 128, 128);
    const tex = new THREE.CanvasTexture(c);
    contactShadowMat = new THREE.MeshBasicMaterial({
      map: tex,
      transparent: true,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -1,
    });
  }
  const m = new THREE.Mesh(contactShadowGeo, contactShadowMat);
  m.position.y = 0.004;
  m.scale.setScalar(radius * 2);
  m.renderOrder = 2;
  m.userData.isContactShadow = true;
  m.userData.baseRadius = radius * 2;
  return m;
}

const SHADOW_RADIUS = { p: 0.40, r: 0.45, n: 0.44, b: 0.42, q: 0.45, k: 0.48 };

// ---------------------------------------------------------------------------
// Piece construction
// ---------------------------------------------------------------------------
let phaseCounter = 0;

export function createArmoredPiece(letter, mats) {
  const type = letter.toLowerCase();
  if (mats?.isForest) {
    const root = createForestPiece(letter, mats);
    const shadow = createContactShadowMesh(SHADOW_RADIUS[type] ?? 0.44);
    root.add(shadow);
    root.userData.contactShadow = shadow;
    return root;
  }
  if (mats?.themeKind) {
    const root = createThemedPiece(letter, mats);
    const shadow = createContactShadowMesh(SHADOW_RADIUS[type] ?? 0.44);
    root.add(shadow);
    root.userData.contactShadow = shadow;
    return root;
  }
  const bp = getBlueprint(type);
  const root = new THREE.Group();

  // Inner motion pivot so slide/drag/check animations can tilt/bob the piece
  // cleanly without fighting board position or facing rotation on `root`.
  const bodyRoot = new THREE.Group();
  root.add(bodyRoot);

  const shadow = createContactShadowMesh(SHADOW_RADIUS[type] ?? 0.44);
  root.add(shadow);

  addBucketsTo(bodyRoot, bp.base, mats);

  const rig = { bodyRoot };
  for (const [name, def] of Object.entries(bp.parts)) {
    const node = new THREE.Group();
    node.position.set(...def.pos);
    if (def.rot) node.rotation.set(...def.rot);
    node.userData.basePos = def.pos.slice();
    node.userData.baseRot = def.rot ? def.rot.slice() : [0, 0, 0];
    addBucketsTo(node, def.geo, mats);
    const parent = def.parent ? rig[def.parent] : bodyRoot;
    parent.add(node);
    rig[name] = node;
  }

  root.userData = {
    letter,
    type,
    rig,
    contactShadow: shadow,
    phase: (phaseCounter++ * 1.6180339) % (Math.PI * 2),
    selected: false,
    inCheck: false,
    dragging: false,
    moveState: null, // { t, dirX, dirZ, isCapture } while sliding
    settleUntil: 0,
  };
  return root;
}

// Orient every piece to face the opposing side (and show Knight's side profile).
export function facePiece(mesh, letter, flipped) {
  const white = letter === letter.toUpperCase();
  const near = white !== flipped;
  const type = letter.toLowerCase();
  if (mesh.userData?.forest) {
    // Angle turtles, snails, and forest horses so their side profiles read clearly.
    if (type === 'p') mesh.rotation.y = near ? (white ? 0.95 : 0.55) : Math.PI + (white ? 0.95 : 0.55);
    else if (type === 'n') mesh.rotation.y = near ? 1.08 : -Math.PI + 1.08;
    else mesh.rotation.y = near ? 0 : Math.PI;
    return;
  }
  // Native front is -Z: near side faces -Z (0), far side faces +Z (Math.PI).
  // Knights turn ~62 deg so their sculpted warhorse profile reads clearly.
  if (type === 'n') {
    mesh.rotation.y = near ? 1.08 : -Math.PI + 1.08;
  } else {
    mesh.rotation.y = near ? 0 : Math.PI;
  }
}

// ---------------------------------------------------------------------------
// Per-frame living animations (idle, selection, drag, move/capture, check).
// ---------------------------------------------------------------------------
export function animatePiece(mesh, timeSec) {
  const ud = mesh.userData;
  if (!ud?.rig) return;
  // Hide contact shadow while piece is lifted/dying off the board
  if (ud.contactShadow) {
    const lifted = mesh.position.y > 0.05 || Boolean(ud.dying) || Boolean(ud.dragging);
    ud.contactShadow.visible = !lifted;
  }
  if (ud.forest) { animateForestPiece(mesh, timeSec); return; }
  if (ud.themeKind) { animateThemedPiece(mesh, timeSec); return; }
  const { type, rig, phase, selected, inCheck, dragging, moveState, settleUntil, dying } = ud;
  const t = timeSec + phase;

  // Reset root motion transforms before applying active state
  const br = rig.bodyRoot;
  br.position.set(0, 0, 0);
  br.rotation.set(0, 0, 0);
  br.scale.set(1, 1, 1);

  if (dying) {
    // Dying tremor & destabilized articulated parts while floating in mid-air
    const tremor = (1 - dying.flight) * 0.09;
    br.rotation.z = Math.sin(timeSec * 46 + phase) * tremor;
    br.rotation.x = Math.cos(timeSec * 39 + phase) * tremor;
    if (type === 'p') {
      rig.shield.rotation.z = 0.45 * Math.sin(timeSec * 24);
      rig.weapon.rotation.x = -0.6 + 0.4 * Math.sin(timeSec * 28);
    } else if (type === 'r') {
      rig.turret.rotation.y = timeSec * 7.5;
      rig.core.position.y = rig.core.userData.basePos[1] + 0.08 * Math.sin(timeSec * 18);
    } else if (type === 'n') {
      rig.head.rotation.x = 0.42 + 0.16 * Math.sin(timeSec * 26);
      rig.plume.rotation.x = -0.35 * Math.sin(timeSec * 30);
    } else if (type === 'b') {
      rig.halo.rotation.y = timeSec * 12;
      rig.halo.rotation.x = 0.75 * Math.sin(timeSec * 14);
    } else if (type === 'q') {
      rig.leftWing.rotation.z = -0.35 - 0.18 * Math.sin(timeSec * 22);
      rig.rightWing.rotation.z = 0.35 + 0.18 * Math.sin(timeSec * 22);
      rig.crystal.rotation.y = timeSec * 14;
      rig.crystal.position.y = rig.crystal.userData.basePos[1] + 0.10;
    } else if (type === 'k') {
      rig.cape.rotation.x = 0.45 + 0.2 * Math.sin(timeSec * 24);
      rig.cross.rotation.y = timeSec * 9;
    }
    return;
  }

  // Subtle eager hover/lift when selected
  if (selected && !dragging && !moveState) {
    br.position.y = 0.045 + 0.025 * Math.sin(timeSec * 5.2);
  }

  // Dragging hover sway
  if (dragging) {
    br.rotation.x = 0.14 * Math.sin(timeSec * 4.5);
    br.rotation.z = 0.10 * Math.cos(timeSec * 3.8);
  }

  // Expressive lean / lunge during move & capture
  if (moveState) {
    const mt = moveState.t;
    const arc = Math.sin(Math.PI * mt);
    const lunge = moveState.isCapture ? Math.sin(Math.PI * Math.min(1, mt * 1.15)) * 0.28 : arc * 0.14;
    // Transform world move direction into piece-local space for forward/side tilt
    const cos = Math.cos(-mesh.rotation.y);
    const sin = Math.sin(-mesh.rotation.y);
    const lx = moveState.dirX * cos - moveState.dirZ * sin;
    const lz = moveState.dirX * sin + moveState.dirZ * cos;
    br.rotation.x = lz * lunge;
    br.rotation.z = -lx * lunge;
  } else if (settleUntil > timeSec) {
    // Crisp damped landing settle bounce
    const rem = settleUntil - timeSec; // 0.35 -> 0
    const p = 1 - rem / 0.35;
    const bounce = Math.sin(p * Math.PI * 2.5) * Math.exp(-p * 5) * 0.07;
    br.scale.set(1 + bounce * 0.5, 1 - bounce, 1 + bounce * 0.5);
  }

  // King warning tremor when in check
  if (inCheck && type === 'k') {
    br.rotation.z += Math.sin(timeSec * 28) * 0.055;
    br.rotation.x += Math.cos(timeSec * 23) * 0.04;
  }

  const speed = selected || dragging || moveState ? 2.4 : 1.0;

  // Per-archetype articulated sub-part animations
  if (type === 'p') {
    const upper = rig.upper;
    const bp = upper.userData.basePos;
    upper.position.y = bp[1] + 0.010 * Math.sin(t * 2.4 * speed);
    upper.rotation.y = 0.06 * Math.sin(t * 1.3);

    const shield = rig.shield;
    const sRot = shield.userData.baseRot;
    const brace = moveState ? Math.sin(Math.PI * moveState.t) * 0.22 : (selected ? 0.14 : 0);
    shield.rotation.set(sRot[0] - brace * 0.5, sRot[1] - brace, sRot[2] + 0.04 * Math.sin(t * 2.4));

    const weapon = rig.weapon;
    const wRot = weapon.userData.baseRot;
    const thrust = moveState ? Math.sin(Math.PI * moveState.t) * (moveState.isCapture ? 0.65 : 0.32) : (selected ? 0.22 : 0);
    weapon.rotation.set(wRot[0] - thrust, wRot[1], wRot[2] + 0.03 * Math.cos(t * 2.1));
  } else if (type === 'r') {
    const turret = rig.turret;
    if (moveState) {
      // Lock turret slightly into movement sweep
      turret.rotation.y = Math.sin(Math.PI * moveState.t) * 0.55;
    } else {
      // Slow sentry scan oscillation
      turret.rotation.y = 0.38 * Math.sin(t * 0.75 * speed);
    }
    const core = rig.core;
    const cp = core.userData.basePos;
    core.position.y = cp[1] + 0.018 * Math.sin(t * 3.0 * speed);
    core.rotation.y = timeSec * (selected || moveState ? 2.6 : 0.9) + phase;
  } else if (type === 'n') {
    const head = rig.head;
    const hp = head.userData.basePos;
    if (moveState) {
      // Rear head proudly during knight leap, nod down on strike/landing
      const mt = moveState.t;
      head.rotation.x = Math.sin(Math.PI * mt) * (moveState.isCapture ? 0.34 : 0.26) - (mt > 0.75 ? (mt - 0.75) * 0.8 : 0);
      head.position.y = hp[1] + Math.sin(Math.PI * mt) * 0.04;
    } else {
      head.rotation.x = 0.065 * Math.sin(t * 1.9 * speed) + (selected ? 0.12 : 0);
      head.rotation.y = 0.05 * Math.sin(t * 1.1);
      head.position.y = hp[1] + 0.008 * Math.sin(t * 1.9 * speed);
    }
    const plume = rig.plume;
    plume.rotation.x = -0.10 * Math.sin(t * 3.2 * speed);
  } else if (type === 'b') {
    const head = rig.head;
    const hp = head.userData.basePos;
    head.position.y = hp[1] + 0.010 * Math.sin(t * 2.0);
    const halo = rig.halo;
    const hr = halo.userData.baseRot;
    const hp2 = halo.userData.basePos;
    halo.position.y = hp2[1] + 0.016 * Math.sin(t * 2.4 * speed);
    halo.rotation.set(
      hr[0] + 0.12 * Math.sin(t * 1.4),
      timeSec * (selected || moveState ? 3.2 : 0.85) + phase,
      hr[2] + 0.10 * Math.cos(t * 1.2),
    );
  } else if (type === 'q') {
    const lw = rig.leftWing;
    const rw = rig.rightWing;
    const flare = 0.06 * Math.sin(t * 2.1 * speed) + (selected || moveState ? 0.14 : 0);
    lw.rotation.z = -flare;
    rw.rotation.z = flare;

    const crystal = rig.crystal;
    const cp = crystal.userData.basePos;
    crystal.position.y = cp[1] + 0.028 * Math.sin(t * 2.5 * speed) + (selected ? 0.03 : 0);
    crystal.rotation.y = timeSec * (selected || moveState ? 3.4 : 1.05) + phase;
    crystal.rotation.x = 0.16 * Math.sin(t * 1.6);
  } else if (type === 'k') {
    const upper = rig.upper;
    const up = upper.userData.basePos;
    upper.position.y = up[1] + 0.009 * Math.sin(t * 1.6);

    const cape = rig.cape;
    const billow = moveState ? Math.sin(Math.PI * moveState.t) * 0.24 : 0;
    cape.rotation.x = 0.055 * Math.sin(t * 1.8 * speed) + billow;

    const cross = rig.cross;
    const xp = cross.userData.basePos;
    cross.position.y = xp[1] + 0.012 * Math.sin(t * 2.2 * speed);
    cross.rotation.y = (selected || moveState ? timeSec * 2.4 : Math.sin(t * 0.9) * 0.22);
  }
}
