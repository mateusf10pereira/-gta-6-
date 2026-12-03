import * as THREE from 'three';
import { LAYOUT, RING, RING_W } from './layout.js';
import { districtAt, inRunway, inWaterBody } from './districts.js';

/* ============================================================================
   NEON HARBOR — buildings.js
   ----------------------------------------------------------------------------
   Geração procedural do estoque construído dos 8 distritos.

   O que este arquivo entrega:
     • 7 arquétipos com footprint fixo e UV assada em metros reais → as janelas
       têm SEMPRE o mesmo tamanho físico, não importa a altura do prédio.
     • 2 grupos por geometria (paredes / laje) → telhado nunca recebe janela.
     • Mapa de cor + mapa emissivo separados: só o vidro aceso brilha à noite.
     • Embasamento, recuo de cobertura (setback), caixas d'água, condensadores,
       antenas com baliza vermelha e vitrines de térreo — tudo instanciado.
     • Letreiros em ATLAS único: todos os neons da cidade em 2 draw calls, com
       brilho por instância (flicker) controlado por atributo, não por material.
     • Colisores por footprint, com regras de afastamento de pista, água e anel.

   Contrato preservado: new Buildings(scene, rng, colliders, plaza) + update(t, night).
   Dependências: apenas layout.js e districts.js (exports já existentes).
   ========================================================================== */

const { GRID, CELL, HALF, ROAD } = LAYOUT;

/* altura e largura de uma célula de janela, em metros — o coração da escala */
const WIN_W = 3.05;
const WIN_H = 3.35;
const LOT = ROAD / 2 + 2.2;          // recuo mínimo da calçada para o lote
const EDGE = CELL / 2 - LOT;         // meia-largura útil do quarteirão

/* ---------------------------------------------------------------------------
   Arquétipos. w/d são fixos por tipo: é isso que permite assar o UV em metros
   e manter a janela quadrada em qualquer instância. Só a altura varia (±18%).
   ------------------------------------------------------------------------ */
const ARCH = {
  tower: { w: 13, d: 13, h: 62, hv: 0.20, lit: 0.52, style: 'glass', roof: 0x151d26, tier: 0.55, shop: 0.00 },
  mid: { w: 17, d: 15, h: 26, hv: 0.18, lit: 0.44, style: 'panel', roof: 0x1a222c, tier: 0.22, shop: 0.55 },
  low: { w: 21, d: 17, h: 9, hv: 0.16, lit: 0.30, style: 'stucco', roof: 0x20262c, tier: 0.00, shop: 0.92 },
  shed: { w: 30, d: 22, h: 8, hv: 0.14, lit: 0.12, style: 'ribbed', roof: 0x1c242a, tier: 0.00, shop: 0.10 },
  mansion: { w: 20, d: 16, h: 7, hv: 0.16, lit: 0.36, style: 'stucco', roof: 0x2a2018, tier: 0.00, shop: 0.30 },
  hut: { w: 7, d: 7, h: 4, hv: 0.18, lit: 0.22, style: 'wood', roof: 0x241c14, tier: 0.00, shop: 0.00 },
  hangar: { w: 40, d: 30, h: 12, hv: 0.12, lit: 0.08, style: 'ribbed', roof: 0x1e262c, tier: 0.00, shop: 0.00 }
};
const KINDS = Object.keys(ARCH);
const MIX_FALLBACK = ['mid', 'low'];

/* personalidade construtiva por distrito — local, para não acoplar em districts.js */
const STYLE = {
  centro: { lit: 1.15, sat: 0.20, lum: 1.00, sign: 0.85, roofProps: 1.00 },
  baia: { lit: 1.05, sat: 0.34, lum: 1.14, sign: 0.95, roofProps: 0.70 },
  vila: { lit: 0.92, sat: 0.46, lum: 0.96, sign: 1.00, roofProps: 0.85 },
  porto: { lit: 0.62, sat: 0.16, lum: 0.86, sign: 0.55, roofProps: 1.00 },
  colinas: { lit: 0.80, sat: 0.24, lum: 1.20, sign: 0.28, roofProps: 0.35 },
  pantano: { lit: 0.55, sat: 0.20, lum: 0.80, sign: 0.35, roofProps: 0.20 },
  orbital: { lit: 0.72, sat: 0.22, lum: 0.92, sign: 0.75, roofProps: 0.80 },
  aero: { lit: 0.58, sat: 0.10, lum: 1.02, sign: 0.45, roofProps: 0.90 }
};
const styleOf = id => STYLE[id] || STYLE.centro;

const SIGNS = [
  ['HOTEL AURORA', '#19e3ff'], ['MARÉ FM 88.7', '#ff2e88'], ['CORVINA MOTORS', '#ffb347'],
  ['BANCO CORAL', '#0fd1b2'], ['SUSHI BOTO', '#ff2e88'], ['POSTO VELA', '#ffb347'],
  ['CLUBE ESPADARTE', '#8a4fff'], ['MERCADO TAINHA', '#3ddc84'], ['GARÇA AIR', '#19e3ff'],
  ['CASCUDO SECURITY', '#ff4757'], ['VILA SOMBRA MC', '#ffb347'], ['PORTO FERRO LOG', '#0fd1b2'],
  ['MARINA CORAL', '#19e3ff'], ['PÂNTANO BAR', '#7a8a5a'], ['ORBITAL MOTEL', '#8a4fff'],
  ['COLINAS REALTY', '#3ddc84']
];
const SHOP_TINTS = [0xffd9a0, 0x9fe8ff, 0xffb0c8, 0xbdf5e2, 0xffe0b0, 0xc9b4ff];

/* ---------------------------------------------------------------------------
   Geometria utilitária
   ------------------------------------------------------------------------ */
function overlap(a, b, pad = 2) {
  return Math.abs(a.x - b.x) < (a.w + b.w) / 2 + pad &&
    Math.abs(a.z - b.z) < (a.d + b.d) / 2 + pad;
}
function hitsRect(x, z, w, d, r, m = 0) {
  return x + w / 2 > r.x0 - m && x - w / 2 < r.x1 + m &&
    z + d / 2 > r.z0 - m && z - d / 2 < r.z1 + m;
}
function hitsWater(x, z, w, d) {
  const p = 3;
  return inWaterBody(x, z) ||
    inWaterBody(x - w / 2 - p, z - d / 2 - p) || inWaterBody(x + w / 2 + p, z - d / 2 - p) ||
    inWaterBody(x - w / 2 - p, z + d / 2 + p) || inWaterBody(x + w / 2 + p, z + d / 2 + p);
}
function hitsRunway(x, z, w, d) {
  const p = 6;
  return inRunway(x, z) ||
    inRunway(x - w / 2 - p, z - d / 2 - p) || inRunway(x + w / 2 + p, z - d / 2 - p) ||
    inRunway(x - w / 2 - p, z + d / 2 + p) || inRunway(x + w / 2 + p, z + d / 2 + p);
}
function hitsRing(x, z, w, d) {
  const band = RING_W / 2 + 7;
  const hx = w / 2, hz = d / 2;
  const nearX = Math.abs(Math.abs(x) - RING) < band + hx;
  const nearZ = Math.abs(Math.abs(z) - RING) < band + hz;
  return (nearX && Math.abs(z) < RING + band + hz) ||
    (nearZ && Math.abs(x) < RING + band + hx);
}
/* cone de aproximação: nada de arranha-céu colado na pista */
function heightCap(x, z) {
  const dx = Math.max(0, Math.abs(x) - 210);
  const dz = Math.max(0, z > 520 ? z - 520 : 480 - z > 0 ? 0 : 0);
  const d = Math.hypot(dx, Math.max(0, z - 480));
  if (z < 380) return 140;
  return 9 + Math.min(1, d / 320) * 120;
}

/* Caixa unitária com UV assada em metros e grupos paredes(0) / laje(1).
   BoxGeometry emite 4 índices por face na ordem px, nx, py, ny, pz, nz. */
function facadeBox(w, h, d) {
  const g = new THREE.BoxGeometry(1, 1, 1);
  const uv = g.attributes.uv;
  const spans = [[d, h], [d, h], [w, d], [w, d], [w, h], [w, h]];
  for (let f = 0; f < 6; f++) {
    const su = spans[f][0] / WIN_W, sv = spans[f][1] / WIN_H;
    for (let i = 0; i < 4; i++) {
      const k = f * 4 + i;
      if (f === 2 || f === 3) uv.setXY(k, 0.5, 0.5);
      else uv.setXY(k, uv.getX(k) * su, uv.getY(k) * sv);
    }
  }
  uv.needsUpdate = true;
  g.clearGroups();
  g.addGroup(0, 12, 0);
  g.addGroup(12, 12, 1);
  g.addGroup(24, 12, 0);
  return g;
}

/* ---------------------------------------------------------------------------
   Texturas procedurais
   ------------------------------------------------------------------------ */
function facadeTextures(rng, a, litMul) {
  const S = 256, N = 8, C = S / N;
  const cm = document.createElement('canvas'); cm.width = cm.height = S;
  const em = document.createElement('canvas'); em.width = em.height = S;
  const g = cm.getContext('2d'), e = em.getContext('2d');
  const lit = Math.min(0.85, a.lit * litMul);

  const wall = a.style === 'wood' ? '#3a2c1e' : a.style === 'ribbed' ? '#232c33' : '#2b343d';
  g.fillStyle = wall; g.fillRect(0, 0, S, S);
  e.fillStyle = '#000'; e.fillRect(0, 0, S, S);

  /* textura de fundo por estilo */
  if (a.style === 'ribbed') {
    for (let y = 0; y < S; y += 6) {
      g.fillStyle = y % 12 ? 'rgba(255,255,255,.035)' : 'rgba(0,0,0,.22)';
      g.fillRect(0, y, S, 3);
    }
  } else if (a.style === 'wood') {
    for (let y = 0; y < S; y += 9) { g.fillStyle = 'rgba(0,0,0,.24)'; g.fillRect(0, y, S, 2); }
  } else {
    for (let i = 0; i < 900; i++) {
      g.fillStyle = rng() < 0.5 ? 'rgba(255,255,255,.022)' : 'rgba(0,0,0,.05)';
      g.fillRect(rng() * S, rng() * S, 2, 2);
    }
    g.strokeStyle = 'rgba(0,0,0,.20)'; g.lineWidth = 1;
    for (let i = 0; i <= N; i++) { g.beginPath(); g.moveTo(0, i * C); g.lineTo(S, i * C); g.stroke(); }
  }

  const glass = a.style === 'glass';
  const pad = glass ? 2.5 : 6;
  for (let r = 0; r < N; r++) {
    for (let c = 0; c < N; c++) {
      const x = c * C + pad, y = r * C + pad * 0.85;
      const w = C - pad * 2, h = C - pad * 1.7;
      /* vidro apagado no mapa de cor */
      g.fillStyle = glass ? '#101c26' : '#0c1218';
      g.fillRect(x, y, w, h);
      g.strokeStyle = 'rgba(150,190,215,.10)'; g.lineWidth = 1;
      g.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1);
      if (glass) { g.fillStyle = 'rgba(122,240,255,.05)'; g.fillRect(x, y, w, h * 0.35); }

      const roll = rng();
      if (roll < lit) {
        const warm = rng() < 0.62;
        const base = warm ? [255, 214, 158] : [158, 232, 255];
        const inten = 0.55 + rng() * 0.45;
        const css = `rgb(${Math.round(base[0] * inten)},${Math.round(base[1] * inten)},${Math.round(base[2] * inten)})`;
        e.fillStyle = css; e.fillRect(x, y, w, h);
        g.fillStyle = css; g.globalAlpha = 0.55; g.fillRect(x, y, w, h); g.globalAlpha = 1;
        /* persiana / meio andar / silhueta de móvel */
        const detail = rng();
        if (detail < 0.28) { e.fillStyle = 'rgba(0,0,0,.72)'; e.fillRect(x, y, w, h * (0.25 + rng() * 0.4)); }
        else if (detail < 0.44) { e.fillStyle = 'rgba(0,0,0,.55)'; e.fillRect(x, y + h * 0.55, w, h * 0.45); }
        else if (detail < 0.56) { e.fillStyle = 'rgba(0,0,0,.6)'; e.fillRect(x + w * 0.2, y + h * 0.45, w * 0.3, h * 0.55); }
        if (rng() < 0.12) { e.fillStyle = warm ? '#9fe8ff' : '#ffd9a0'; e.fillRect(x + w * 0.6, y + h * 0.2, w * 0.3, h * 0.3); }
      }
    }
  }

  const mk = cv => {
    const t = new THREE.CanvasTexture(cv);
    t.colorSpace = THREE.SRGBColorSpace;
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.anisotropy = 4;
    return t;
  };
  return { map: mk(cm), emissive: mk(em) };
}

function roofTexture(rng) {
  const S = 128;
  const c = document.createElement('canvas'); c.width = c.height = S;
  const g = c.getContext('2d');
  g.fillStyle = '#1b232b'; g.fillRect(0, 0, S, S);
  for (let i = 0; i < 2200; i++) {
    g.fillStyle = rng() < 0.5 ? 'rgba(255,255,255,.03)' : 'rgba(0,0,0,.09)';
    g.fillRect(rng() * S, rng() * S, 2, 2);
  }
  for (let i = 0; i < 7; i++) {
    g.fillStyle = 'rgba(0,0,0,.16)';
    g.fillRect(rng() * S * 0.7, rng() * S * 0.7, 14 + rng() * 26, 10 + rng() * 20);
  }
  g.strokeStyle = 'rgba(150,185,205,.14)'; g.lineWidth = 5;
  g.strokeRect(2.5, 2.5, S - 5, S - 5);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  return t;
}

function signAtlas() {
  const CW = 512, CH = 128, COLS = 4, ROWS = 4;
  const c = document.createElement('canvas');
  c.width = CW * COLS; c.height = CH * ROWS;
  const g = c.getContext('2d');
  g.clearRect(0, 0, c.width, c.height);
  const rects = [];

  SIGNS.forEach(([text, color], i) => {
    const ox = (i % COLS) * CW, oy = Math.floor(i / COLS) * CH;
    g.save();
    g.translate(ox, oy);
    g.fillStyle = 'rgba(4,10,16,.94)';
    g.fillRect(6, 6, CW - 12, CH - 12);
    g.strokeStyle = color; g.lineWidth = 5;
    g.strokeRect(12, 12, CW - 24, CH - 24);
    g.strokeStyle = 'rgba(255,255,255,.16)'; g.lineWidth = 1;
    g.strokeRect(20, 20, CW - 40, CH - 40);

    let size = 54;
    g.font = `700 ${size}px "Chakra Petch", sans-serif`;
    while (g.measureText(text).width > CW - 60 && size > 22) {
      size -= 2;
      g.font = `700 ${size}px "Chakra Petch", sans-serif`;
    }
    g.textAlign = 'center'; g.textBaseline = 'middle';
    g.shadowColor = color; g.shadowBlur = 30; g.fillStyle = color;
    g.fillText(text, CW / 2, CH / 2 + 2);
    g.fillText(text, CW / 2, CH / 2 + 2);
    g.shadowBlur = 0; g.fillStyle = 'rgba(255,255,255,.72)';
    g.fillText(text, CW / 2, CH / 2 + 2);
    g.restore();

    const pu = 8 / c.width, pv = 8 / c.height;
    const u0 = ox / c.width + pu, u1 = (ox + CW) / c.width - pu;
    const v1 = 1 - oy / c.height - pv, v0 = 1 - (oy + CH) / c.height + pv;
    rects.push([u0, v0, u1 - u0, v1 - v0]);
  });

  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return { texture: t, rects };
}

/* ---------------------------------------------------------------------------
   Buildings
   ------------------------------------------------------------------------ */
export class Buildings {
  constructor(scene, rng, colliders, plaza) {
    this.scene = scene;
    this.rng = rng;
    this.meshes = [];
    this.windowMats = [];
    this.roofMats = [];
    this.signs = [];
    this.flickers = [];
    this.detail = 1;
    this._dummy = new THREE.Object3D();
    this._col = new THREE.Color();
    this._tmp = new THREE.Color();

    const placed = this._layout(rng, colliders, plaza);
    this.count = placed.length;

    this._buildStock(placed, rng);
    this._buildPlinths(placed);
    this._buildTiers(placed, rng);
    this._buildRoofProps(placed, rng);
    this._buildShopfronts(placed, rng);
    this._buildSigns(placed, rng);

    this.stats = {
      buildings: placed.length,
      signs: this.signs.length,
      roofProps: this._roofCount || 0,
      shopfronts: this._shopCount || 0,
      draws: this.meshes.length + 6
    };
  }

  /* ---- distribuição por quarteirão e distrito ---- */
  _layout(rng, colliders, plaza) {
    const out = [];
    for (let bi = 0; bi < GRID; bi++) {
      for (let bj = 0; bj < GRID; bj++) {
        if (plaza.has(bi + ',' + bj)) continue;
        const bx = -HALF + bi * CELL + CELL / 2;
        const bz = -HALF + bj * CELL + CELL / 2;
        if (inRunway(bx, bz) || inWaterBody(bx, bz)) continue;

        const dist = districtAt(bx, bz);
        const st = styleOf(dist.id);
        const mix = (dist.mix && dist.mix.length) ? dist.mix : MIX_FALLBACK;
        const dens = typeof dist.dens === 'number' ? dist.dens : 0.8;
        const hScale = typeof dist.hScale === 'number' ? dist.hScale : 1;
        const tint = dist.tint || [0.55, 0.2, 0.42];
        const local = [];
        const want = Math.max(1, Math.round((1 + rng() * 3) * dens));

        for (let k = 0; k < want; k++) {
          const kind = mix[Math.floor(rng() * mix.length)];
          const a = ARCH[kind] || ARCH.mid;
          const w = a.w, d = a.d;
          const cap = heightCap(bx, bz);
          const h = Math.min(cap, a.h * hScale * (1 - a.hv + rng() * a.hv * 2));
          if (h < 3) continue;

          const spanX = Math.max(0, EDGE * 2 - w);
          const spanZ = Math.max(0, EDGE * 2 - d);
          let x = 0, z = 0, ok = false;

          for (let attempt = 0; attempt < 10 && !ok; attempt++) {
            x = bx + (rng() - 0.5) * spanX;
            z = bz + (rng() - 0.5) * spanZ;
            if (Math.abs(x - bx) + w / 2 > EDGE + 0.5) continue;
            if (Math.abs(z - bz) + d / 2 > EDGE + 0.5) continue;
            if (hitsWater(x, z, w, d) || hitsRunway(x, z, w, d) || hitsRing(x, z, w, d)) continue;
            ok = true;
            for (const o of local) if (overlap({ x, z, w, d }, o, 2.4)) { ok = false; break; }
          }
          if (!ok) continue;

          const b = {
            x, z, w, d, h, kind, a,
            bx, bz, dist, st,
            hue: tint[0] + (rng() - 0.5) * 0.07,
            sat: Math.min(0.85, tint[1] * st.sat * 3.2),
            lum: Math.min(0.72, tint[2] * st.lum * (0.86 + rng() * 0.28)),
            seed: rng() * 100
          };
          local.push(b);
          out.push(b);
          colliders.push({ x, z, hx: w / 2, hz: d / 2, h: h + (a.tier > 0 ? h * 0.3 : 0) });
        }
      }
    }
    return out;
  }

  /* ---- estoque principal: 2 draw calls por arquétipo ---- */
  _buildStock(placed, rng) {
    this.geos = {};
    this.mats = {};
    for (const kind of KINDS) {
      const list = placed.filter(b => b.kind === kind);
      if (!list.length) continue;
      const a = ARCH[kind];
      const geo = facadeBox(a.w, a.h, a.d);
      const tex = facadeTextures(rng, a, 1);
      const facade = new THREE.MeshLambertMaterial({
        color: 0xffffff, map: tex.map,
        emissive: 0xffffff, emissiveMap: tex.emissive, emissiveIntensity: 0.06
      });
      const roof = new THREE.MeshLambertMaterial({ color: a.roof, map: this._roofTex || (this._roofTex = roofTexture(rng)) });
      const mesh = new THREE.InstancedMesh(geo, [facade, roof], list.length);
      const d = this._dummy;
      list.forEach((b, i) => {
        d.position.set(b.x, 0.15, b.z);
        d.rotation.set(0, 0, 0);
        d.scale.set(b.w, b.h, b.d);
        d.updateMatrix();
        mesh.setMatrixAt(i, d.matrix);
        mesh.setColorAt(i, this._col.setHSL(b.hue, b.sat, b.lum));
        b.slot = i;
        b.mesh = mesh;
      });
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      mesh.frustumCulled = false;
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
      this.scene.add(mesh);
      this.meshes.push(mesh);
      this.windowMats.push(facade);
      this.roofMats.push(roof);
      this.geos[kind] = geo;
      this.mats[kind] = [facade, roof];
    }
  }

  /* ---- embasamento: ancora o prédio no chão ---- */
  _buildPlinths(placed) {
    if (!placed.length) return;
    const geo = new THREE.BoxGeometry(1, 1, 1);
    const mat = new THREE.MeshLambertMaterial({ color: 0x151d25 });
    const m = new THREE.InstancedMesh(geo, mat, placed.length);
    const d = this._dummy;
    placed.forEach((b, i) => {
      d.position.set(b.x, 0.42, b.z);
      d.rotation.set(0, 0, 0);
      d.scale.set(b.w + 0.7, 0.86, b.d + 0.7);
      d.updateMatrix();
      m.setMatrixAt(i, d.matrix);
    });
    m.receiveShadow = true;
    m.frustumCulled = false;
    this.scene.add(m);
    this.plinths = m;
  }

  /* ---- recuo de cobertura nos edifícios altos ---- */
  _buildTiers(placed, rng) {
    const groups = {};
    for (const b of placed) {
      if (b.a.tier <= 0 || b.h < 22 || rng() > b.a.tier) continue;
      (groups[b.kind] ||= []).push(b);
    }
    this.tiers = [];
    for (const kind in groups) {
      const list = groups[kind];
      const geo = this.geos[kind];
      const mats = this.mats[kind];
      if (!geo || !mats) continue;
      const m = new THREE.InstancedMesh(geo, mats, list.length);
      const d = this._dummy;
      list.forEach((b, i) => {
        const sw = b.w * (0.58 + rng() * 0.14);
        const sd = b.d * (0.58 + rng() * 0.14);
        const sh = b.h * (0.22 + rng() * 0.16);
        d.position.set(b.x + (rng() - 0.5) * (b.w - sw) * 0.5, 0.15 + b.h * 0.94, b.z + (rng() - 0.5) * (b.d - sd) * 0.5);
        d.rotation.set(0, 0, 0);
        d.scale.set(sw, sh, sd);
        d.updateMatrix();
        m.setMatrixAt(i, d.matrix);
        m.setColorAt(i, this._col.setHSL(b.hue, b.sat, b.lum * 1.06));
        b.tierTop = 0.15 + b.h * 0.94 + sh;
      });
      m.castShadow = true;
      m.frustumCulled = false;
      this.scene.add(m);
      this.meshes.push(m);
      this.tiers.push(m);
    }
  }

  /* ---- condensadores, caixas d'água, antenas e balizas ---- */
  _buildRoofProps(placed, rng) {
    const ac = [], tank = [], mast = [];
    for (const b of placed) {
      if (b.h < 6) continue;
      const top = 0.15 + b.h;
      const density = b.st.roofProps;
      const n = Math.floor(rng() * 3 * density);
      for (let i = 0; i < n; i++) {
        ac.push({
          x: b.x + (rng() - 0.5) * b.w * 0.62,
          y: top + 0.52,
          z: b.z + (rng() - 0.5) * b.d * 0.62,
          sx: 1.3 + rng() * 1.5, sy: 0.85 + rng() * 0.7, sz: 1.3 + rng() * 1.5,
          rot: rng() < 0.5 ? 0 : Math.PI / 2
        });
      }
      if (rng() < 0.34 * density && b.w > 9) {
        tank.push({ x: b.x + (rng() - 0.5) * b.w * 0.4, y: top, z: b.z + (rng() - 0.5) * b.d * 0.4, r: 0.85 + rng() * 0.6, h: 1.5 + rng() * 1.2 });
      }
      if (b.h > 38 && rng() < 0.55) {
        mast.push({ x: b.x + (rng() - 0.5) * b.w * 0.3, y: top, z: b.z + (rng() - 0.5) * b.d * 0.3, h: 3.5 + rng() * 6 });
      }
    }
    this._roofCount = ac.length + tank.length + mast.length;
    const d = this._dummy;

    if (ac.length) {
      const m = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshLambertMaterial({ color: 0x39454f }), ac.length);
      ac.forEach((p, i) => {
        d.position.set(p.x, p.y, p.z); d.rotation.set(0, p.rot, 0); d.scale.set(p.sx, p.sy, p.sz);
        d.updateMatrix(); m.setMatrixAt(i, d.matrix);
      });
      m.castShadow = true; m.frustumCulled = false; this.scene.add(m); this.roofAC = m;
    }
    if (tank.length) {
      const g = new THREE.CylinderGeometry(1, 1, 1, 10);
      g.translate(0, 0.5, 0);
      const m = new THREE.InstancedMesh(g, new THREE.MeshLambertMaterial({ color: 0x5b4a38 }), tank.length);
      tank.forEach((p, i) => {
        d.position.set(p.x, p.y, p.z); d.rotation.set(0, 0, 0); d.scale.set(p.r, p.h, p.r);
        d.updateMatrix(); m.setMatrixAt(i, d.matrix);
      });
      m.castShadow = true; m.frustumCulled = false; this.scene.add(m); this.roofTanks = m;
    }
    if (mast.length) {
      const g = new THREE.CylinderGeometry(0.07, 0.11, 1, 5);
      g.translate(0, 0.5, 0);
      const m = new THREE.InstancedMesh(g, new THREE.MeshLambertMaterial({ color: 0x2b333b }), mast.length);
      const bg = new THREE.SphereGeometry(0.2, 6, 5);
      this.beaconMat = new THREE.MeshBasicMaterial({ color: 0xff3040 });
      const bm = new THREE.InstancedMesh(bg, this.beaconMat, mast.length);
      mast.forEach((p, i) => {
        d.position.set(p.x, p.y, p.z); d.rotation.set(0, 0, 0); d.scale.set(1, p.h, 1);
        d.updateMatrix(); m.setMatrixAt(i, d.matrix);
        d.position.set(p.x, p.y + p.h, p.z); d.scale.setScalar(1);
        d.updateMatrix(); bm.setMatrixAt(i, d.matrix);
      });
      m.frustumCulled = false; bm.frustumCulled = false;
      this.scene.add(m, bm);
      this.roofMasts = m; this.beacons = bm;
    }
  }

  /* ---- vitrines de térreo ---- */
  _buildShopfronts(placed, rng) {
    const list = [];
    for (const b of placed) {
      if (b.a.shop <= 0 || rng() > b.a.shop) continue;
      const side = this._streetSide(b);
      const along = side.axis === 'x' ? b.w : b.d;
      const w = Math.min(along * 0.72, 9);
      list.push({ b, side, w, tint: SHOP_TINTS[Math.floor(rng() * SHOP_TINTS.length)] });
    }
    this._shopCount = list.length;
    if (!list.length) return;
    const m = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial({ color: 0xffffff }), list.length);
    const d = this._dummy;
    this._shopBase = new Float32Array(list.length * 3);
    list.forEach((s, i) => {
      const { b, side } = s;
      const off = 0.07;
      const px = b.x + side.nx * (b.w / 2 + off);
      const pz = b.z + side.nz * (b.d / 2 + off);
      d.position.set(px, 1.85, pz);
      d.rotation.set(0, side.rot, 0);
      d.scale.set(s.w, 1.75, 0.14);
      d.updateMatrix();
      m.setMatrixAt(i, d.matrix);
      this._col.setHex(s.tint);
      this._shopBase[i * 3] = this._col.r;
      this._shopBase[i * 3 + 1] = this._col.g;
      this._shopBase[i * 3 + 2] = this._col.b;
      m.setColorAt(i, this._col);
    });
    m.frustumCulled = false;
    this.scene.add(m);
    this.shopfronts = m;
  }

  /* ---- letreiros: atlas único, 2 draw calls, flicker por atributo ---- */
  _buildSigns(placed, rng) {
    const candidates = placed.filter(b => b.h > 5.5 && rng() < b.st.sign);
    if (!candidates.length) return;
    const { texture, rects } = signAtlas();
    const entries = [];

    candidates.forEach((b, i) => {
      const idx = i % SIGNS.length;
      const side = this._streetSide(b);
      const blade = rng() < 0.26 && b.h > 12;
      const along = side.axis === 'x' ? b.w : b.d;
      const w = blade ? Math.min(3.2, along * 0.3) : Math.min(along * 0.86, 12);
      const h = blade ? w * 2.6 : w * 0.26;
      const maxY = Math.max(3.2, b.h - h / 2 - 1);
      const y = blade ? Math.min(maxY, 6 + rng() * 9 + h / 2) : Math.min(maxY, 4.5 + rng() * Math.min(12, b.h * 0.5));
      const out = blade ? 0.55 + w / 2 : 0.2;
      const px = b.x + side.nx * (b.w / 2 + out) + (blade ? 0 : (rng() - 0.5) * (along - w) * 0.4 * side.tx);
      const pz = b.z + side.nz * (b.d / 2 + out) + (blade ? 0 : (rng() - 0.5) * (along - w) * 0.4 * side.tz);
      entries.push({
        x: px, y, z: pz, w, h,
        rot: side.rot + (blade ? Math.PI / 2 : 0),
        rect: rects[idx],
        flick: i % 3 === 0 ? 1 : 0,
        seed: rng() * 10,
        nx: side.nx, nz: side.nz
      });
      this.signs.push({ building: b, text: SIGNS[idx][0], color: SIGNS[idx][1], blade });
    });

    const geo = new THREE.PlaneGeometry(1, 1);
    const n = entries.length;
    const uvRect = new THREE.InstancedBufferAttribute(new Float32Array(n * 4), 4);
    const glow = new THREE.InstancedBufferAttribute(new Float32Array(n * 2), 2);
    entries.forEach((s, i) => {
      uvRect.setXYZW(i, s.rect[0], s.rect[1], s.rect[2], s.rect[3]);
      glow.setXY(i, s.flick, s.seed);
      if (s.flick) this.flickers.push({ index: i, seed: s.seed });
    });
    geo.setAttribute('aUvRect', uvRect);
    geo.setAttribute('aGlow', glow);
    this._signGlow = glow;

    const mat = new THREE.MeshBasicMaterial({ map: texture, alphaTest: 0.32, side: THREE.DoubleSide });
    mat.onBeforeCompile = shader => {
      shader.uniforms.uNight = { value: 0 };
      shader.vertexShader =
        'attribute vec4 aUvRect;\nattribute vec2 aGlow;\nvarying vec4 vUvRect;\nvarying vec2 vGlow;\n' +
        shader.vertexShader.replace('#include <uv_vertex>', '#include <uv_vertex>\n\tvUvRect = aUvRect;\n\tvGlow = aGlow;');
      shader.fragmentShader =
        'uniform float uNight;\nvarying vec4 vUvRect;\nvarying vec2 vGlow;\n' +
        shader.fragmentShader.replace('#include <map_fragment>', `
#ifdef USE_MAP
	vec4 nhTexel = texture2D( map, vMapUv * vUvRect.zw + vUvRect.xy );
	float nhMix = clamp( vGlow.x, 0.0, 1.0 );
	float nhNight = clamp( uNight, 0.0, 1.0 );
	float nhLevel = mix( 0.55, 1.75, nhNight );
	float nhFlick = mix( 1.0, nhMix, nhNight * 0.9 );
	diffuseColor *= vec4( nhTexel.rgb * nhLevel * nhFlick, nhTexel.a );
#endif
`);
      mat.userData.shader = shader;
    };

    const mesh = new THREE.InstancedMesh(geo, mat, n);
    const back = new THREE.InstancedMesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshLambertMaterial({ color: 0x090f16, side: THREE.DoubleSide }), n);
    const d = this._dummy;
    entries.forEach((s, i) => {
      d.position.set(s.x, s.y, s.z);
      d.rotation.set(0, s.rot, 0);
      d.scale.set(s.w, s.h, 1);
      d.updateMatrix();
      mesh.setMatrixAt(i, d.matrix);
      d.position.set(s.x - s.nx * 0.05, s.y, s.z - s.nz * 0.05);
      d.scale.set(s.w * 1.07, s.h * 1.14, 1);
      d.updateMatrix();
      back.setMatrixAt(i, d.matrix);
    });
    mesh.frustumCulled = false;
    back.frustumCulled = false;
    this.scene.add(back, mesh);
    this.signMesh = mesh;
    this.signBack = back;
    this.signMat = mat;
  }

  /* face do prédio voltada para a rua mais próxima do quarteirão */
  _streetSide(b) {
    const dx = b.x - b.bx, dz = b.z - b.bz;
    if (Math.abs(dx) >= Math.abs(dz)) {
      return dx >= 0
        ? { nx: 1, nz: 0, tx: 0, tz: 1, rot: Math.PI / 2, axis: 'x' }
        : { nx: -1, nz: 0, tx: 0, tz: 1, rot: -Math.PI / 2, axis: 'x' };
    }
    return dz >= 0
      ? { nx: 0, nz: 1, tx: 1, tz: 0, rot: 0, axis: 'z' }
      : { nx: 0, nz: -1, tx: 1, tz: 0, rot: Math.PI, axis: 'z' };
  }

  /* nível de detalhe: 0 enxuga telhados/vitrines sem tocar no estoque */
  setDetail(level) {
    this.detail = level;
    const on = level > 0.5;
    if (this.roofAC) this.roofAC.visible = on;
    if (this.roofTanks) this.roofTanks.visible = on;
    if (this.roofMasts) this.roofMasts.visible = on;
    if (this.beacons) this.beacons.visible = on;
    if (this.shopfronts) this.shopfronts.visible = level > 0.25;
    if (this.signBack) this.signBack.visible = on;
    for (const t of this.tiers || []) t.visible = level > 0.25;
  }

  update(t, night) {
    const n = Math.max(0, Math.min(1, night));
    const winI = 0.05 + n * 1.32;
    for (const m of this.windowMats) m.emissiveIntensity = winI;

    if (this.signMat && this.signMat.userData.shader) {
      this.signMat.userData.shader.uniforms.uNight.value = n;
    }
    if (this._signGlow && this.flickers.length && n > 0.08) {
      const arr = this._signGlow.array;
      for (const f of this.flickers) {
        const a = Math.sin(t * 12.7 + f.seed) * Math.sin(t * 7.3 + f.seed * 2.1);
        const b = Math.sin(t * 31.1 + f.seed * 3.7);
        arr[f.index * 2] = a > -0.82 ? (b > 0.94 ? 0.42 : 1) : 0.16;
      }
      this._signGlow.needsUpdate = true;
    }
    if (this.shopfronts && this.shopfronts.instanceColor) {
      const arr = this.shopfronts.instanceColor.array;
      const base = this._shopBase;
      const k = 0.22 + n * 1.55;
      for (let i = 0; i < arr.length; i++) arr[i] = base[i] * k;
      this.shopfronts.instanceColor.needsUpdate = true;
    }
    if (this.beaconMat) {
      const pulse = 0.35 + 0.65 * Math.abs(Math.sin(t * 1.6));
      this.beaconMat.color.setRGB(1.9 * pulse * (0.35 + n), 0.12 * pulse, 0.16 * pulse);
    }
  }
}