import * as THREE from 'three';
import { LAYOUT, lineAt, RING, RING_W } from './layout.js';
import { districtAt, inWaterBody, inRunway, WATER_BODIES } from './districts.js';
import { WATER_X } from './ocean.js';

/* ============================================================================
   NEON HARBOR — props.js
   ----------------------------------------------------------------------------
   O miolo da rua: o que faz a cidade parecer habitada em vez de maquete.

   Correções e ganhos desta versão:
     • QUIOSQUES INSTANCIADOS. Eram 24 meshes soltos (8 quiosques × 3 peças);
       agora são 4 draw calls para a orla inteira.
     • PALMEIRA DE VERDADE. Tronco curvado na geometria, folha em leque com
       caimento e nervura, cocos no coroado. A copa acompanha a curvatura do
       tronco em vez de ficar flutuando no eixo.
     • ALTURA CERTA. O calçadão tinha topo em 0,30 enquanto heightAt() devolve
       0,15 — o jogador afundava 15 cm na tábua. Quiosques e torres de salva-vidas
       agora nascem na altura real da areia, não num y chumbado.
     • NADA DENTRO DE PRÉDIO. Cada prop de calçada testa os colisores já
       existentes (prédios vêm antes no construtor da cidade) e respeita água,
       pista e a faixa do anel.
     • LUZ COM IDENTIDADE. Sódio quente na Vila, branco frio no Centro, âmbar
       no Porto. Braço sobre a via e poça elíptica alongada no asfalto.
     • VIDA NOTURNA. Cordão de luzes no calçadão, vaga-lumes no Pântano,
       luminárias do píer e grafite que ainda lê depois do escurecer.
     • MOBILIÁRIO URBANO. Bancos, lixeiras, bollards, floreiras, abrigos de
       ônibus, placas, hidrantes, paletes e pneus — tudo instanciado.

   Contrato preservado: new Props(scene, rng, colliders), .pier, update(night).
   Adições: update(night, wet), setWet(w), setDetail(level), .stats.
   ========================================================================== */

const { GRID, CELL, HALF, ROAD } = LAYOUT;
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

/* mesma fórmula de city.heightAt para a faixa de areia */
function beachY(x) {
  if (x <= HALF + 22) return 0.15;
  if (x < HALF + 30) return 0.14;
  return Math.max(-1.6, 0.14 - (x - HALF - 24) * 0.045);
}

/* anel do mobiliário: entre a testada dos prédios e o meio-fio */
const FURN_RING = CELL / 2 - ROAD / 2 - 0.6;

const LAMP_HUE = {
  centro: 0xbfe8ff, baia: 0xffd9a0, vila: 0xffb060, porto: 0xffc98a,
  colinas: 0xffe0b0, pantano: 0xa8c090, orbital: 0xcfe8ff, aero: 0xe8f0ff
};

function palette() {
  const L = (color, extra) => new THREE.MeshLambertMaterial(Object.assign({ color }, extra));
  return {
    sand: L(0xffffff),
    board: L(0x3a4a56),
    wood: L(0x6b4a2f),
    woodDark: L(0x4a3320),
    trunk: L(0x7a5a3a),
    frond: L(0x1e6b3a, { side: THREE.DoubleSide }),
    frondYoung: L(0x35914f, { side: THREE.DoubleSide }),
    coconut: L(0x4a3a22),
    steel: L(0x22303a),
    steelLight: L(0x39454f),
    concrete: L(0x2b3540),
    hydrant: L(0xd94f30),
    bin: L(0x1f3a34),
    planter: L(0x3a4a56),
    soil: L(0x2a2018),
    foliage: L(0x2e7a44),
    reed: L(0x4a6b3a),
    tire: L(0x14181e),
    kiosk: L(0x0e3a46),
    counter: L(0x8a6a44),
    glass: L(0x9fd8e8, { transparent: true, opacity: 0.28 }),
    lampHead: new THREE.MeshBasicMaterial({ color: 0xffffff }),
    pool: new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false }),
    bulb: new THREE.MeshBasicMaterial({ color: 0xffd9a0 }),
    sign: L(0xffffff),
    canopyA: L(0xff2e88),
    canopyB: L(0xffb347),
    canopyC: L(0x0fd1b2),
    canopyD: L(0xe8d5b5)
  };
}

/* ---------------------------------------------------------------------------
   Geometrias procedurais
   ------------------------------------------------------------------------ */
function trunkGeometry() {
  const g = new THREE.CylinderGeometry(0.15, 0.29, 5.4, 7, 5);
  const p = g.attributes.position;
  for (let i = 0; i < p.count; i++) {
    const t = clamp((p.getY(i) + 2.7) / 5.4, 0, 1);
    p.setX(i, p.getX(i) + 0.42 * t * t);
    p.setZ(i, p.getZ(i) + 0.10 * t * t * t);
  }
  g.translate(0, 2.7, 0);
  g.computeVertexNormals();
  return g;
}
const CROWN_X = 0.42, CROWN_Z = 0.10, CROWN_Y = 5.32;

function frondGeometry(len, wide) {
  const segs = 6;
  const pos = [], idx = [], uvs = [];
  for (let i = 0; i <= segs; i++) {
    const t = i / segs;
    const z = t * len;
    const y = -Math.pow(t, 1.85) * len * 0.30;
    const hw = wide * 0.5 * Math.sin(Math.PI * Math.min(1, t * 1.12)) * (1 - t * 0.30);
    pos.push(-hw, y, z, hw, y, z);
    uvs.push(0, t, 1, t);
  }
  for (let i = 0; i < segs; i++) {
    const a = i * 2, b = a + 1, c = a + 2, d = a + 3;
    idx.push(a, c, b, b, c, d);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

function benchGeometry() {
  const parts = [];
  const seat = new THREE.BoxGeometry(2.4, 0.12, 0.62); seat.translate(0, 0.44, 0); parts.push(seat);
  const back = new THREE.BoxGeometry(2.4, 0.5, 0.1); back.translate(0, 0.72, -0.26); parts.push(back);
  for (const sx of [-1, 1]) {
    const leg = new THREE.BoxGeometry(0.12, 0.44, 0.5); leg.translate(sx * 1.0, 0.22, 0); parts.push(leg);
  }
  return mergeParts(parts);
}

function planterGeometry() {
  const pot = new THREE.CylinderGeometry(0.72, 0.6, 0.7, 10); pot.translate(0, 0.35, 0);
  const soil = new THREE.CylinderGeometry(0.66, 0.66, 0.08, 10); soil.translate(0, 0.72, 0);
  const bush = new THREE.SphereGeometry(0.62, 8, 6); bush.translate(0, 1.06, 0);
  return mergeParts([pot, soil, bush]);
}

function lifeguardGeometry() {
  const parts = [];
  for (const [ox, oz] of [[-0.9, -0.9], [0.9, -0.9], [-0.9, 0.9], [0.9, 0.9]]) {
    const leg = new THREE.BoxGeometry(0.16, 2.2, 0.16); leg.translate(ox, 1.1, oz); parts.push(leg);
  }
  const deck = new THREE.BoxGeometry(2.4, 0.16, 2.4); deck.translate(0, 2.2, 0); parts.push(deck);
  const cabin = new THREE.BoxGeometry(2.0, 1.5, 1.8); cabin.translate(0, 3.0, -0.2); parts.push(cabin);
  const rail = new THREE.BoxGeometry(2.4, 0.1, 0.1); rail.translate(0, 2.75, 1.15); parts.push(rail);
  return mergeParts(parts);
}

function shelterFrameGeometry() {
  const parts = [];
  for (const [ox, oz] of [[-1.7, -0.7], [1.7, -0.7], [-1.7, 0.7], [1.7, 0.7]]) {
    const p = new THREE.BoxGeometry(0.1, 2.5, 0.1); p.translate(ox, 1.25, oz); parts.push(p);
  }
  const bench = new THREE.BoxGeometry(3.2, 0.1, 0.4); bench.translate(0, 0.62, -0.45); parts.push(bench);
  return mergeParts(parts);
}

function mergeParts(list) {
  let total = 0;
  for (const g of list) total += g.attributes.position.count;
  const pos = new Float32Array(total * 3);
  const nor = new Float32Array(total * 3);
  const uv = new Float32Array(total * 2);
  const idx = [];
  let vo = 0;
  for (const g of list) {
    const n = g.attributes.position.count;
    pos.set(g.attributes.position.array, vo * 3);
    if (g.attributes.normal) nor.set(g.attributes.normal.array, vo * 3);
    if (g.attributes.uv) uv.set(g.attributes.uv.array, vo * 2);
    if (g.index) for (let i = 0; i < g.index.count; i++) idx.push(g.index.array[i] + vo);
    else for (let i = 0; i < n; i++) idx.push(i + vo);
    vo += n;
    g.dispose();
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  out.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  out.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  out.setIndex(idx);
  return out;
}

/* ---------------------------------------------------------------------------
   Texturas
   ------------------------------------------------------------------------ */
function glowTexture() {
  const c = document.createElement('canvas'); c.width = c.height = 64;
  const g = c.getContext('2d');
  const gr = g.createRadialGradient(32, 32, 2, 32, 32, 32);
  gr.addColorStop(0, 'rgba(255,255,255,.62)');
  gr.addColorStop(0.5, 'rgba(255,255,255,.20)');
  gr.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = gr; g.fillRect(0, 0, 64, 64);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

function graffitiTexture(rng, seedHue) {
  const W = 256, H = 128;
  const c = document.createElement('canvas'); c.width = W; c.height = H;
  const g = c.getContext('2d');
  g.clearRect(0, 0, W, H);
  const hue = (seedHue + rng() * 0.18) % 1;
  const main = `hsl(${Math.round(hue * 360)},88%,58%)`;
  const alt = `hsl(${Math.round(((hue + 0.45) % 1) * 360)},90%,62%)`;

  g.lineJoin = 'round'; g.lineCap = 'round';
  /* throw-up: blocos inclinados com contorno grosso */
  const letters = 3 + Math.floor(rng() * 3);
  for (let i = 0; i < letters; i++) {
    const x = 22 + i * (W - 50) / letters;
    const y = 40 + rng() * 26;
    const w = 30 + rng() * 22, h = 44 + rng() * 26;
    g.save();
    g.translate(x, y);
    g.rotate((rng() - 0.5) * 0.34);
    g.fillStyle = main;
    g.strokeStyle = 'rgba(6,10,16,.92)';
    g.lineWidth = 7;
    g.beginPath();
    g.moveTo(0, 0); g.lineTo(w, -6 - rng() * 8); g.lineTo(w * 0.86, h); g.lineTo(-4, h * 0.9);
    g.closePath(); g.stroke(); g.fill();
    g.fillStyle = alt;
    g.fillRect(w * 0.18, h * 0.22, w * 0.34, h * 0.24);
    g.restore();
  }
  /* seta e respingos */
  g.strokeStyle = alt; g.lineWidth = 6;
  g.beginPath();
  g.moveTo(W - 60, H - 26); g.lineTo(W - 20, H - 34); g.lineTo(W - 30, H - 46);
  g.moveTo(W - 20, H - 34); g.lineTo(W - 32, H - 22);
  g.stroke();
  for (let i = 0; i < 26; i++) {
    g.fillStyle = rng() < 0.5 ? main : alt;
    g.globalAlpha = 0.35 + rng() * 0.5;
    g.beginPath(); g.arc(rng() * W, rng() * H, 1 + rng() * 3, 0, 7); g.fill();
  }
  g.globalAlpha = 1;
  /* escorrido */
  for (let i = 0; i < 5; i++) {
    const x = 30 + rng() * (W - 60);
    g.strokeStyle = main; g.lineWidth = 2 + rng() * 2;
    g.beginPath(); g.moveTo(x, 80); g.lineTo(x + (rng() - 0.5) * 4, 100 + rng() * 22); g.stroke();
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

function signTexture(kind) {
  const S = 128;
  const c = document.createElement('canvas'); c.width = c.height = S;
  const g = c.getContext('2d');
  g.clearRect(0, 0, S, S);
  if (kind === 'cross') {
    g.fillStyle = '#1b4fa8'; g.fillRect(8, 8, S - 16, S - 16);
    g.strokeStyle = '#eaf6fb'; g.lineWidth = 5; g.strokeRect(16, 16, S - 32, S - 32);
    g.fillStyle = '#eaf6fb';
    g.beginPath(); g.arc(64, 40, 9, 0, 7); g.fill();
    g.lineWidth = 8; g.strokeStyle = '#eaf6fb'; g.lineCap = 'round';
    g.beginPath();
    g.moveTo(64, 52); g.lineTo(60, 76); g.moveTo(60, 76); g.lineTo(48, 96);
    g.moveTo(60, 76); g.lineTo(74, 92); g.moveTo(64, 60); g.lineTo(80, 66);
    g.moveTo(64, 60); g.lineTo(48, 64);
    g.stroke();
  } else {
    g.fillStyle = '#f2f4f6'; g.beginPath(); g.arc(64, 64, 52, 0, 7); g.fill();
    g.strokeStyle = '#d92b3a'; g.lineWidth = 12; g.beginPath(); g.arc(64, 64, 45, 0, 7); g.stroke();
    g.fillStyle = '#12181f'; g.font = '700 54px "Chakra Petch", sans-serif';
    g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText('40', 64, 68);
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

/* ---------------------------------------------------------------------------
   Props
   ------------------------------------------------------------------------ */
export class Props {
  constructor(scene, rng, colliders) {
    this.scene = scene;
    this.rng = rng;
    this.colliders = colliders;
    this.M = palette();
    this._d = new THREE.Object3D();
    this._c = new THREE.Color();
    this._wet = 0;
    this._night = 0;
    this._detail = 1;
    this._t = 0;
    this._small = [];
    this._counts = { instances: 0, meshes: 0 };

    this._beach();
    this._boardwalk();
    this._palms();
    this._lamps();
    this._furniture();
    this._shelters();
    this._signs();
    this._pier();
    this._kiosks();
    this._lifeguards();
    this._graffiti();
    this._swamp();
    this._portClutter();

    this.stats = {
      meshes: this._counts.meshes,
      instances: this._counts.instances,
      palms: this._palmCount || 0,
      lamps: this._lampCount || 0
    };
  }

  /* ---- helpers ---- */
  _add(mesh) { this.scene.add(mesh); this._counts.meshes++; return mesh; }

  _inst(geo, mat, count, shadow = false, small = false) {
    if (count <= 0) return null;
    const m = new THREE.InstancedMesh(geo, mat, count);
    m.frustumCulled = false;
    m.castShadow = shadow;
    m.receiveShadow = shadow;
    this._counts.instances += count;
    if (small) this._small.push(m);
    return this._add(m);
  }

  _free(x, z, hx, hz, pad = 0.35) {
    if (inWaterBody(x, z) || inRunway(x, z)) return false;
    if (Math.abs(Math.abs(x) - RING) < RING_W / 2 + 2 && Math.abs(z) < RING + 20) return false;
    if (Math.abs(Math.abs(z) - RING) < RING_W / 2 + 2 && Math.abs(x) < RING + 20) return false;
    for (let i = 0; i < this.colliders.length; i++) {
      const b = this.colliders[i];
      if (Math.abs(x - b.x) < hx + b.hx + pad && Math.abs(z - b.z) < hz + b.hz + pad) return false;
    }
    return true;
  }

  _onSidewalk(x, z) {
    if (Math.abs(x) > HALF || Math.abs(z) > HALF) return false;
    const lx = (x + HALF) % CELL, lz = (z + HALF) % CELL;
    return lx > ROAD / 2 && lx < CELL - ROAD / 2 && lz > ROAD / 2 && lz < CELL - ROAD / 2;
  }

  /* ponto no anel de mobiliário de um quarteirão */
  _ringSpot(bi, bj, horiz, side, along) {
    const bx = -HALF + bi * CELL + CELL / 2;
    const bz = -HALF + bj * CELL + CELL / 2;
    return horiz
      ? { x: bx + along, z: bz + side * FURN_RING, rot: 0 }
      : { x: bx + side * FURN_RING, z: bz + along, rot: Math.PI / 2 };
  }

  /* ---------------------------------------------------------------------------
     Praia
     ------------------------------------------------------------------------ */
  _beach() {
    const geo = new THREE.PlaneGeometry(96, HALF * 2 + 40, 24, 60);
    geo.rotateX(-Math.PI / 2);
    const p = geo.attributes.position;
    const col = new Float32Array(p.count * 3);
    const dry = new THREE.Color(0xd9b98a), wet = new THREE.Color(0x8f7550);
    const tmp = new THREE.Color();
    for (let i = 0; i < p.count; i++) {
      const wx = p.getX(i) + HALF + 56;
      const wz = p.getZ(i);
      let y = beachY(wx);
      /* duna suave longe da água */
      if (wx < WATER_X - 26) y += Math.sin(wz * 0.035) * 0.10 + Math.sin(wx * 0.09 + wz * 0.05) * 0.05;
      p.setY(i, y);
      const wetness = clamp((wx - (WATER_X - 30)) / 34, 0, 1);
      tmp.copy(dry).lerp(wet, wetness);
      col[i * 3] = tmp.r; col[i * 3 + 1] = tmp.g; col[i * 3 + 2] = tmp.b;
    }
    geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
    geo.computeVertexNormals();
    this.M.sand.vertexColors = true;
    const beach = new THREE.Mesh(geo, this.M.sand);
    beach.position.set(HALF + 56, 0, 0);
    beach.receiveShadow = true;
    this._add(beach);
    this.beach = beach;
  }

  /* ---------------------------------------------------------------------------
     Calçadão: deck na altura física, guarda-corpo e cordão de luzes
     ------------------------------------------------------------------------ */
  _boardwalk() {
    const d = this._d;
    /* topo em 0,15 — igual a heightAt() para x > HALF + 8 */
    const board = new THREE.Mesh(new THREE.BoxGeometry(14, 0.3, HALF * 2 + 20), this.M.board);
    board.position.set(HALF + 15, 0, 0);
    board.receiveShadow = true;
    this._add(board);
    this.board = board;

    /* guarda-corpo na borda da areia */
    const railX = HALF + 21.6;
    const top = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.12, HALF * 2 + 20), this.M.steelLight);
    top.position.set(railX, 1.05, 0);
    this._add(top);
    const posts = [];
    for (let z = -HALF; z <= HALF; z += 8) posts.push(z);
    const pm = this._inst(new THREE.BoxGeometry(0.12, 1.05, 0.12), this.M.steelLight, posts.length, false, true);
    posts.forEach((z, i) => {
      d.position.set(railX, 0.66, z); d.rotation.set(0, 0, 0); d.scale.setScalar(1);
      d.updateMatrix(); pm.setMatrixAt(i, d.matrix);
    });

    /* cordão de luzes entre postes do calçadão */
    const bulbs = [];
    for (let z = -HALF + 12; z < HALF; z += 26) {
      const x0 = HALF + 9.5, x1 = HALF + 20.5;
      for (let k = 0; k <= 7; k++) {
        const t = k / 7;
        const sag = Math.sin(t * Math.PI) * 0.55;
        bulbs.push({ x: x0 + (x1 - x0) * t, y: 3.5 - sag, z: z + t * 26 });
      }
    }
    this.bulbMat = this.M.bulb;
    const bm = this._inst(new THREE.SphereGeometry(0.11, 6, 5), this.bulbMat, bulbs.length, false, true);
    bulbs.forEach((b, i) => {
      d.position.set(b.x, b.y, b.z); d.rotation.set(0, 0, 0); d.scale.setScalar(1);
      d.updateMatrix(); bm.setMatrixAt(i, d.matrix);
    });
    this.bulbs = bm;
    this._bulbCount = bulbs.length;
  }

  /* ---------------------------------------------------------------------------
     Palmeiras
     ------------------------------------------------------------------------ */
  _palms() {
    const rng = this.rng, d = this._d;
    const spots = [];

    /* orla: fileira regular no calçadão */
    for (let z = -HALF + 10; z <= HALF - 10; z += 24) {
      spots.push({ x: HALF + 12.5, z: z + rng() * 3, s: 0.92 + rng() * 0.42, base: 0.15, solid: false });
    }
    /* jardins e praças urbanas, só onde há espaço livre */
    for (let bi = 0; bi < GRID; bi++) {
      for (let bj = 0; bj < GRID; bj++) {
        const bx = -HALF + bi * CELL + CELL / 2;
        const bz = -HALF + bj * CELL + CELL / 2;
        const dist = districtAt(bx, bz);
        if (dist.id !== 'colinas' && dist.id !== 'baia' && dist.id !== 'centro') continue;
        const tries = dist.id === 'colinas' ? 3 : 2;
        for (let k = 0; k < tries; k++) {
          if (rng() < 0.42) continue;
          const horiz = rng() < 0.5, side = rng() < 0.5 ? -1 : 1;
          const along = (rng() - 0.5) * (CELL - ROAD - 10);
          const s = this._ringSpot(bi, bj, horiz, side, along);
          if (!this._onSidewalk(s.x, s.z)) continue;
          if (!this._free(s.x, s.z, 0.45, 0.45, 0.6)) continue;
          spots.push({ x: s.x, z: s.z, s: 0.8 + rng() * 0.55, base: 0.15, solid: true, rot: s.rot });
        }
      }
    }
    this._palmCount = spots.length;
    if (!spots.length) return;

    const trunks = this._inst(trunkGeometry(), this.M.trunk, spots.length, true);
    const nFrond = 7;
    const fronds = this._inst(frondGeometry(3.1, 0.52), this.M.frond, spots.length * nFrond, true);
    const young = this._inst(frondGeometry(1.9, 0.34), this.M.frondYoung, spots.length * 2, false, true);
    const nuts = this._inst(new THREE.SphereGeometry(0.15, 6, 5), this.M.coconut, spots.length * 3, false, true);

    let fi = 0, yi = 0, ni = 0;
    spots.forEach((p, i) => {
      const yaw = rng() * Math.PI * 2;
      const cy = Math.cos(yaw), sy = Math.sin(yaw);
      d.position.set(p.x, p.base, p.z);
      d.rotation.set(0, yaw, 0);
      d.scale.setScalar(p.s);
      d.updateMatrix();
      trunks.setMatrixAt(i, d.matrix);

      const cx = p.x + (CROWN_X * cy + CROWN_Z * sy) * p.s;
      const cz = p.z + (-CROWN_X * sy + CROWN_Z * cy) * p.s;
      const cyy = p.base + CROWN_Y * p.s;

      for (let k = 0; k < nFrond; k++) {
        const a = yaw + (k / nFrond) * Math.PI * 2 + rng() * 0.22;
        d.position.set(cx, cyy, cz);
        d.rotation.set(-0.34 - rng() * 0.22, a, 0, 'YXZ');
        d.scale.setScalar(p.s * (0.9 + rng() * 0.25));
        d.updateMatrix();
        fronds.setMatrixAt(fi++, d.matrix);
      }
      for (let k = 0; k < 2; k++) {
        const a = yaw + rng() * Math.PI * 2;
        d.position.set(cx, cyy + 0.16 * p.s, cz);
        d.rotation.set(-0.95 - rng() * 0.25, a, 0, 'YXZ');
        d.scale.setScalar(p.s);
        d.updateMatrix();
        young.setMatrixAt(yi++, d.matrix);
      }
      for (let k = 0; k < 3; k++) {
        const a = yaw + k * 2.1;
        d.position.set(cx + Math.cos(a) * 0.22 * p.s, cyy - 0.24 * p.s, cz + Math.sin(a) * 0.22 * p.s);
        d.rotation.set(0, 0, 0);
        d.scale.setScalar(p.s);
        d.updateMatrix();
        nuts.setMatrixAt(ni++, d.matrix);
      }
      if (p.solid) this.colliders.push({ x: p.x, z: p.z, hx: 0.32, hz: 0.32, h: 5.4 * p.s });
    });

    this.trunks = trunks;
    this.fronds = fronds;
  }

  /* ---------------------------------------------------------------------------
     Iluminação pública
     ------------------------------------------------------------------------ */
  _lamps() {
    const d = this._d;
    const spots = [];
    for (let i = 0; i <= GRID; i += 2) {
      const L = lineAt(i);
      for (let s = -HALF + 20; s < HALF; s += 60) {
        const side = ((i + Math.floor(s / 60)) % 2) ? 1 : -1;
        spots.push({ x: L + side * (ROAD / 2 + 0.7), z: s, ax: -side, az: 0, horiz: false });
        spots.push({ x: s, z: L + side * (ROAD / 2 + 0.7), ax: 0, az: -side, horiz: true });
      }
    }
    this._lampCount = spots.length;
    if (!spots.length) return;

    const poleGeo = new THREE.CylinderGeometry(0.09, 0.13, 6.4, 6);
    poleGeo.translate(0, 3.2, 0);
    const poles = this._inst(poleGeo, this.M.steel, spots.length, true);
    const arms = this._inst(new THREE.BoxGeometry(1.8, 0.1, 0.1), this.M.steel, spots.length, false, true);
    this.heads = this._inst(new THREE.SphereGeometry(0.26, 8, 6), this.M.lampHead, spots.length);

    const poolGeo = new THREE.PlaneGeometry(1, 1);
    poolGeo.rotateX(-Math.PI / 2);
    this.poolMat = this.M.pool;
    this.poolMat.map = glowTexture();
    const pools = this._inst(poolGeo, this.poolMat, spots.length);

    spots.forEach((p, i) => {
      const hue = LAMP_HUE[districtAt(p.x, p.z).id] || 0xffc98a;
      const hx = p.x + p.ax * 1.6, hz = p.z + p.az * 1.6;

      d.position.set(p.x, 0, p.z); d.rotation.set(0, 0, 0); d.scale.setScalar(1);
      d.updateMatrix(); poles.setMatrixAt(i, d.matrix);

      d.position.set(p.x + p.ax * 0.9, 6.3, p.z + p.az * 0.9);
      d.rotation.set(0, p.horiz ? Math.PI / 2 : 0, 0);
      d.updateMatrix(); arms.setMatrixAt(i, d.matrix);

      d.position.set(hx, 6.16, hz); d.rotation.set(0, 0, 0);
      d.updateMatrix(); this.heads.setMatrixAt(i, d.matrix);
      this.heads.setColorAt(i, this._c.setHex(hue));

      d.position.set(hx, 0.055, hz);
      d.rotation.set(0, p.horiz ? Math.PI / 2 : 0, 0);
      d.scale.set(9, 1, 13);
      d.updateMatrix(); pools.setMatrixAt(i, d.matrix);
      pools.setColorAt(i, this._c.setHex(hue));
    });
    if (this.heads.instanceColor) this.heads.instanceColor.needsUpdate = true;
    if (pools.instanceColor) pools.instanceColor.needsUpdate = true;
    this.pools = pools;
  }

  /* ---------------------------------------------------------------------------
     Mobiliário: hidrantes, lixeiras, bancos, bollards, floreiras
     ------------------------------------------------------------------------ */
  _furniture() {
    const rng = this.rng, d = this._d;
    const bins = [], benches = [], bollards = [], planters = [], hydrants = [];

    for (let bi = 0; bi < GRID; bi++) {
      for (let bj = 0; bj < GRID; bj++) {
        const bx = -HALF + bi * CELL + CELL / 2;
        const bz = -HALF + bj * CELL + CELL / 2;
        const dist = districtAt(bx, bz);
        const busy = dist.id === 'centro' || dist.id === 'baia' || dist.id === 'vila';
        const n = busy ? 3 : 1;
        for (let k = 0; k < n; k++) {
          const horiz = rng() < 0.5, side = rng() < 0.5 ? -1 : 1;
          const along = (rng() - 0.5) * (CELL - ROAD - 12);
          const s = this._ringSpot(bi, bj, horiz, side, along);
          if (!this._onSidewalk(s.x, s.z)) continue;
          const roll = rng();
          if (roll < 0.26) {
            if (this._free(s.x, s.z, 0.32, 0.32, 0.3)) bins.push(s);
          } else if (roll < 0.52) {
            if (this._free(s.x, s.z, horiz ? 1.25 : 0.35, horiz ? 0.35 : 1.25, 0.3)) benches.push(s);
          } else if (roll < 0.78) {
            if (this._free(s.x, s.z, 0.18, 0.18, 0.25)) bollards.push(s);
          } else {
            if (this._free(s.x, s.z, 0.75, 0.75, 0.4)) planters.push(s);
          }
        }
        /* hidrante na borda do meio-fio, um por quarteirão sorteado */
        if (rng() < 0.35) {
          const s = this._ringSpot(bi, bj, rng() < 0.5, rng() < 0.5 ? -1 : 1, (rng() - 0.5) * 30);
          if (this._onSidewalk(s.x, s.z) && this._free(s.x, s.z, 0.22, 0.22, 0.2)) hydrants.push(s);
        }
      }
    }

    const place = (mesh, list, y, hx, hz, h, shadowScale) => {
      if (!mesh) return;
      list.forEach((s, i) => {
        d.position.set(s.x, y, s.z);
        d.rotation.set(0, s.rot + (rng() - 0.5) * 0.12, 0);
        d.scale.setScalar(shadowScale ? 0.94 + rng() * 0.12 : 1);
        d.updateMatrix();
        mesh.setMatrixAt(i, d.matrix);
        if (hx) this.colliders.push({ x: s.x, z: s.z, hx, hz, h });
      });
    };

    const binGeo = new THREE.CylinderGeometry(0.3, 0.26, 0.9, 9);
    binGeo.translate(0, 0.45, 0);
    place(this._inst(binGeo, this.M.bin, bins.length, true, true), bins, 0.15, 0.3, 0.3, 0.95, true);

    place(this._inst(benchGeometry(), this.M.wood, benches.length, true, true), benches, 0.15, 1.2, 0.34, 0.9, false);

    const bolGeo = new THREE.CylinderGeometry(0.13, 0.16, 0.95, 7);
    bolGeo.translate(0, 0.475, 0);
    place(this._inst(bolGeo, this.M.steelLight, bollards.length, false, true), bollards, 0.15, 0.16, 0.16, 0.95, true);

    place(this._inst(planterGeometry(), this.M.planter, planters.length, true, true), planters, 0.15, 0.72, 0.72, 1.4, true);

    const hyGeo = new THREE.CylinderGeometry(0.16, 0.21, 0.72, 7);
    hyGeo.translate(0, 0.36, 0);
    const hy = this._inst(hyGeo, this.M.hydrant, hydrants.length, true, true);
    place(hy, hydrants, 0.15, 0.2, 0.2, 0.75, true);
    this.hydrants = hy;
  }

  /* ---------------------------------------------------------------------------
     Abrigos de ônibus nos eixos principais
     ------------------------------------------------------------------------ */
  _shelters() {
    const d = this._d;
    const list = [];
    const avenues = [4, 8, 12, 16];
    for (const i of avenues) {
      for (const s of [-420, -140, 180, 460]) {
        const horiz = (i % 8) === 4;
        const L = lineAt(i);
        const x = horiz ? s : L + (ROAD / 2 + 1.9);
        const z = horiz ? L + (ROAD / 2 + 1.9) : s;
        if (!this._onSidewalk(x, z)) continue;
        if (!this._free(x, z, horiz ? 1.8 : 0.85, horiz ? 0.85 : 1.8, 0.5)) continue;
        list.push({ x, z, rot: horiz ? 0 : Math.PI / 2 });
      }
    }
    if (!list.length) return;
    const frame = this._inst(shelterFrameGeometry(), this.M.steelLight, list.length, true);
    const roof = this._inst(new THREE.BoxGeometry(3.8, 0.12, 1.8), this.M.steel, list.length, true);
    const glass = this._inst(new THREE.BoxGeometry(3.5, 1.9, 0.06), this.M.glass, list.length, false, true);
    list.forEach((s, i) => {
      d.position.set(s.x, 0.15, s.z); d.rotation.set(0, s.rot, 0); d.scale.setScalar(1);
      d.updateMatrix(); frame.setMatrixAt(i, d.matrix);
      d.position.set(s.x, 2.72, s.z); d.updateMatrix(); roof.setMatrixAt(i, d.matrix);
      d.position.set(s.x - Math.sin(s.rot) * 0.72, 1.35, s.z - Math.cos(s.rot) * 0.72);
      d.updateMatrix(); glass.setMatrixAt(i, d.matrix);
      this.colliders.push({ x: s.x, z: s.z, hx: 1.8, hz: 0.85, h: 2.6 });
    });
  }

  /* ---------------------------------------------------------------------------
     Placas de trânsito
     ------------------------------------------------------------------------ */
  _signs() {
    const rng = this.rng, d = this._d;
    const cross = [], speed = [];
    for (let i = 2; i < GRID; i += 3) {
      for (let j = 2; j < GRID; j += 3) {
        const x = lineAt(i) + ROAD / 2 + 1.1;
        const z = lineAt(j) + ROAD / 2 + 1.1;
        if (!this._onSidewalk(x, z)) continue;
        if (!this._free(x, z, 0.12, 0.12, 0.2)) continue;
        (rng() < 0.5 ? cross : speed).push({ x, z, rot: rng() * Math.PI * 2 });
      }
    }
    const all = cross.concat(speed);
    if (!all.length) return;
    const postGeo = new THREE.CylinderGeometry(0.05, 0.05, 2.6, 5);
    postGeo.translate(0, 1.3, 0);
    const posts = this._inst(postGeo, this.M.steelLight, all.length, false, true);
    all.forEach((s, i) => {
      d.position.set(s.x, 0.15, s.z); d.rotation.set(0, 0, 0); d.scale.setScalar(1);
      d.updateMatrix(); posts.setMatrixAt(i, d.matrix);
    });

    const plateGeo = new THREE.PlaneGeometry(0.78, 0.78);
    const mkPlates = (list, kind) => {
      if (!list.length) return;
      const mat = new THREE.MeshLambertMaterial({
        map: signTexture(kind), transparent: false, alphaTest: 0.4, side: THREE.DoubleSide
      });
      const m = this._inst(plateGeo, mat, list.length, false, true);
      list.forEach((s, i) => {
        d.position.set(s.x, 2.5, s.z); d.rotation.set(0, s.rot, 0); d.scale.setScalar(1);
        d.updateMatrix(); m.setMatrixAt(i, d.matrix);
      });
    };
    mkPlates(cross, 'cross');
    mkPlates(speed, 'speed');
  }

  /* ---------------------------------------------------------------------------
     Píer Aurora — retângulo de heightAt preservado ao milímetro
     ------------------------------------------------------------------------ */
  _pier() {
    const d = this._d;
    const deck = new THREE.Mesh(new THREE.BoxGeometry(60, 0.4, 10), this.M.wood);
    deck.position.set(WATER_X + 26, 0.6, 40);
    deck.castShadow = deck.receiveShadow = true;
    this._add(deck);
    this.pierDeck = deck;

    const posts = [];
    for (let i = 0; i < 6; i++) {
      posts.push([WATER_X + 2 + i * 11, 35.6], [WATER_X + 2 + i * 11, 44.4]);
    }
    const pm = this._inst(new THREE.CylinderGeometry(0.25, 0.32, 3.6, 6), this.M.woodDark, posts.length, true);
    posts.forEach(([x, z], i) => {
      d.position.set(x, -0.9, z); d.rotation.set(0, 0, 0); d.scale.setScalar(1);
      d.updateMatrix(); pm.setMatrixAt(i, d.matrix);
    });

    /* guarda-corpo nas duas bordas */
    for (const z of [35.2, 44.8]) {
      const rail = new THREE.Mesh(new THREE.BoxGeometry(60, 0.1, 0.12), this.M.steelLight);
      rail.position.set(WATER_X + 26, 1.72, z);
      this._add(rail);
    }
    const rp = [];
    for (let x = WATER_X - 2; x <= WATER_X + 54; x += 6) rp.push([x, 35.2], [x, 44.8]);
    const rm = this._inst(new THREE.BoxGeometry(0.1, 0.95, 0.1), this.M.steelLight, rp.length, false, true);
    rp.forEach(([x, z], i) => {
      d.position.set(x, 1.28, z); d.rotation.set(0, 0, 0); d.scale.setScalar(1);
      d.updateMatrix(); rm.setMatrixAt(i, d.matrix);
    });

    /* luminárias do píer */
    const lp = [[WATER_X + 6, 40], [WATER_X + 26, 40], [WATER_X + 48, 40]];
    const lpost = this._inst(new THREE.CylinderGeometry(0.07, 0.09, 3.4, 6), this.M.steel, lp.length, false, true);
    this.pierLampMat = new THREE.MeshBasicMaterial({ color: 0xffd9a0 });
    const lhead = this._inst(new THREE.SphereGeometry(0.22, 8, 6), this.pierLampMat, lp.length);
    lp.forEach(([x, z], i) => {
      d.position.set(x, 2.5, z); d.rotation.set(0, 0, 0); d.scale.setScalar(1);
      d.updateMatrix(); lpost.setMatrixAt(i, d.matrix);
      d.position.set(x, 4.3, z); d.updateMatrix(); lhead.setMatrixAt(i, d.matrix);
    });

    this.pier = { x0: WATER_X - 4, x1: WATER_X + 56, z0: 35, z1: 45, y: 0.8 };
  }

  /* ---------------------------------------------------------------------------
     Quiosques da orla — instanciados e assentados na areia
     ------------------------------------------------------------------------ */
  _kiosks() {
    const rng = this.rng, d = this._d;
    const list = [];
    for (let i = 0; i < 8; i++) {
      const x = HALF + 40, z = -300 + i * 80;
      list.push({ x, z, gy: beachY(x), uy: beachY(x + 6), c: i % 4 });
    }
    const body = this._inst(new THREE.BoxGeometry(4, 2.6, 3.4), this.M.kiosk, list.length, true);
    const counter = this._inst(new THREE.BoxGeometry(4.3, 0.16, 0.7), this.M.counter, list.length, false, true);
    const pole = this._inst(new THREE.CylinderGeometry(0.06, 0.06, 2.4, 5), this.M.steelLight, list.length, false, true);
    const canopies = [this.M.canopyA, this.M.canopyB, this.M.canopyC, this.M.canopyD];
    const umbrellas = canopies.map(mat => this._inst(new THREE.ConeGeometry(3.4, 1.4, 8), mat, list.length, true));
    const uCount = [0, 0, 0, 0];

    list.forEach((k, i) => {
      d.position.set(k.x, k.gy + 1.3, k.z); d.rotation.set(0, 0, 0); d.scale.setScalar(1);
      d.updateMatrix(); body.setMatrixAt(i, d.matrix);
      d.position.set(k.x, k.gy + 1.15, k.z + 2.0); d.updateMatrix(); counter.setMatrixAt(i, d.matrix);
      d.position.set(k.x + 6, k.uy + 1.2, k.z + 2); d.updateMatrix(); pole.setMatrixAt(i, d.matrix);
      const um = umbrellas[k.c];
      d.position.set(k.x + 6, k.uy + 2.6, k.z + 2);
      d.rotation.set(0, rng() * 0.6, 0);
      d.updateMatrix(); um.setMatrixAt(uCount[k.c]++, d.matrix);
      this.colliders.push({ x: k.x, z: k.z, hx: 2, hz: 1.7, h: k.gy + 2.6 });
    });
    umbrellas.forEach((m, i) => { if (m) m.count = uCount[i]; });
  }

  /* ---------------------------------------------------------------------------
     Torres de salva-vidas
     ------------------------------------------------------------------------ */
  _lifeguards() {
    const d = this._d;
    const list = [];
    for (const z of [-180, 120, 420]) {
      const x = HALF + 52;
      list.push({ x, z, gy: beachY(x) });
    }
    const tower = this._inst(lifeguardGeometry(), this.M.counter, list.length, true);
    const roof = this._inst(new THREE.ConeGeometry(2.1, 1.0, 4), this.M.canopyA, list.length, true);
    list.forEach((t, i) => {
      d.position.set(t.x, t.gy, t.z); d.rotation.set(0, Math.PI / 2, 0); d.scale.setScalar(1);
      d.updateMatrix(); tower.setMatrixAt(i, d.matrix);
      d.position.set(t.x, t.gy + 4.2, t.z - 0.2); d.rotation.set(0, Math.PI / 4, 0);
      d.updateMatrix(); roof.setMatrixAt(i, d.matrix);
      this.colliders.push({ x: t.x, z: t.z, hx: 1.2, hz: 1.2, h: t.gy + 3.8 });
    });
  }

  /* ---------------------------------------------------------------------------
     Grafite da Vila Sombra — colado na parede, não flutuando no lote
     ------------------------------------------------------------------------ */
  _graffiti() {
    const rng = this.rng, d = this._d;
    const walls = [];
    for (const b of this.colliders) {
      if (b.h < 4 || b.h > 16) continue;
      if (b.x < -780 || b.x > -260 || b.z < -235 || b.z > 235) continue;
      if (b.hx < 3 || b.hz < 3) continue;
      walls.push(b);
    }
    if (!walls.length) return;

    const groups = [[], [], [], []];
    const used = new Set();
    const want = Math.min(48, walls.length * 2);
    for (let i = 0; i < want; i++) {
      const b = walls[Math.floor(rng() * walls.length)];
      const face = Math.floor(rng() * 4);
      const key = b.x + ':' + b.z + ':' + face;
      if (used.has(key)) continue;
      used.add(key);
      const along = face < 2 ? b.hx * 2 : b.hz * 2;
      const w = Math.min(along * 0.72, 5.4);
      const h = w * 0.5;
      let x = b.x, z = b.z, rot = 0;
      if (face === 0) { z = b.z + b.hz + 0.07; rot = 0; }
      else if (face === 1) { z = b.z - b.hz - 0.07; rot = Math.PI; }
      else if (face === 2) { x = b.x + b.hx + 0.07; rot = Math.PI / 2; }
      else { x = b.x - b.hx - 0.07; rot = -Math.PI / 2; }
      groups[i % 4].push({ x, z, y: 1.1 + h / 2 + rng() * 0.5, w, h, rot });
    }

    this.graffitiMats = [];
    groups.forEach((list, gi) => {
      if (!list.length) return;
      const mat = new THREE.MeshLambertMaterial({
        map: graffitiTexture(rng, [0.92, 0.52, 0.12, 0.32][gi]),
        alphaTest: 0.35, side: THREE.FrontSide,
        emissive: 0xffffff, emissiveIntensity: 0.05,
        polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2
      });
      mat.emissiveMap = mat.map;
      this.graffitiMats.push(mat);
      const m = this._inst(new THREE.PlaneGeometry(1, 1), mat, list.length, false, true);
      list.forEach((s, i) => {
        d.position.set(s.x, s.y, s.z);
        d.rotation.set(0, s.rot, 0);
        d.scale.set(s.w, s.h, 1);
        d.updateMatrix();
        m.setMatrixAt(i, d.matrix);
      });
    });
  }

  /* ---------------------------------------------------------------------------
     Pântano: juncos e vaga-lumes
     ------------------------------------------------------------------------ */
  _swamp() {
    const rng = this.rng, d = this._d;
    const reeds = [];
    for (const w of WATER_BODIES) {
      if (w.id === 'canal') continue;
      const n = 90;
      for (let i = 0; i < n; i++) {
        const edge = Math.floor(rng() * 4);
        let x, z;
        if (edge === 0) { x = w.x0 - 1 - rng() * 5; z = w.z0 + rng() * (w.z1 - w.z0); }
        else if (edge === 1) { x = w.x1 + 1 + rng() * 5; z = w.z0 + rng() * (w.z1 - w.z0); }
        else if (edge === 2) { x = w.x0 + rng() * (w.x1 - w.x0); z = w.z0 - 1 - rng() * 5; }
        else { x = w.x0 + rng() * (w.x1 - w.x0); z = w.z1 + 1 + rng() * 5; }
        if (inWaterBody(x, z)) continue;
        reeds.push({ x, z, s: 0.7 + rng() * 0.8, tilt: (rng() - 0.5) * 0.3 });
      }
    }
    const reedGeo = new THREE.ConeGeometry(0.07, 1.5, 4);
    reedGeo.translate(0, 0.75, 0);
    const rm = this._inst(reedGeo, this.M.reed, reeds.length, false, true);
    if (rm) {
      reeds.forEach((r, i) => {
        d.position.set(r.x, 0, r.z);
        d.rotation.set(r.tilt, rng() * 6.28, r.tilt * 0.7);
        d.scale.setScalar(r.s);
        d.updateMatrix(); rm.setMatrixAt(i, d.matrix);
      });
    }

    /* vaga-lumes: pontos aditivos que só acendem à noite */
    const N = 90;
    this._flyBase = new Float32Array(N * 3);
    this._flyPhase = new Float32Array(N);
    const pos = new Float32Array(N * 3);
    for (let i = 0; i < N; i++) {
      const x = -760 + rng() * 460;
      const z = 300 + rng() * 440;
      const y = 0.6 + rng() * 2.4;
      this._flyBase[i * 3] = x; this._flyBase[i * 3 + 1] = y; this._flyBase[i * 3 + 2] = z;
      this._flyPhase[i] = rng() * 6.28;
      pos[i * 3] = x; pos[i * 3 + 1] = y; pos[i * 3 + 2] = z;
    }
    const fg = new THREE.BufferGeometry();
    fg.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    this.flyMat = new THREE.PointsMaterial({
      color: 0xc8ff7a, size: 0.34, transparent: true, opacity: 0,
      blending: THREE.AdditiveBlending, depthWrite: false, map: glowTexture()
    });
    this.fireflies = new THREE.Points(fg, this.flyMat);
    this.fireflies.frustumCulled = false;
    this.fireflies.visible = false;
    this._add(this.fireflies);
    this._flyCount = N;
  }

  /* ---------------------------------------------------------------------------
     Porto: paletes e pneus
     ------------------------------------------------------------------------ */
  _portClutter() {
    const rng = this.rng, d = this._d;
    const pallets = [], tires = [];
    for (let i = 0; i < 90; i++) {
      const x = 300 + rng() * 460;
      const z = 280 + rng() * 250;
      if (inWaterBody(x, z)) continue;
      if (!this._free(x, z, 0.7, 0.6, 0.4)) continue;
      if (rng() < 0.55) {
        const n = 1 + Math.floor(rng() * 3);
        for (let k = 0; k < n; k++) pallets.push({ x, y: 0.15 + k * 0.16, z, rot: rng() * 0.4 });
        this.colliders.push({ x, z, hx: 0.65, hz: 0.55, h: 0.15 + n * 0.16 });
      } else {
        const n = 1 + Math.floor(rng() * 3);
        for (let k = 0; k < n; k++) tires.push({ x, y: 0.32 + k * 0.3, z });
        this.colliders.push({ x, z, hx: 0.55, hz: 0.55, h: 0.3 + n * 0.3 });
      }
    }
    const pm = this._inst(new THREE.BoxGeometry(1.3, 0.14, 1.1), this.M.woodDark, pallets.length, true, true);
    if (pm) pallets.forEach((p, i) => {
      d.position.set(p.x, p.y, p.z); d.rotation.set(0, p.rot, 0); d.scale.setScalar(1);
      d.updateMatrix(); pm.setMatrixAt(i, d.matrix);
    });
    const tg = new THREE.TorusGeometry(0.42, 0.16, 6, 12);
    tg.rotateX(Math.PI / 2);
    const tm = this._inst(tg, this.M.tire, tires.length, true, true);
    if (tm) tires.forEach((t, i) => {
      d.position.set(t.x, t.y, t.z); d.rotation.set(0, rng() * 6.28, 0); d.scale.setScalar(1);
      d.updateMatrix(); tm.setMatrixAt(i, d.matrix);
    });
  }

  /* ---------------------------------------------------------------------------
     Qualidade e clima
     ------------------------------------------------------------------------ */
  setDetail(level) {
    this._detail = level;
    const on = level > 0.5;
    for (const m of this._small) m.visible = on;
    if (this.bulbs) this.bulbs.visible = level > 0.35;
    if (this.fireflies) this.fireflies.visible = level > 0.35 && this._night > 0.08;
  }

  setWet(w) { this._wet = clamp(w || 0, 0, 1); }

  /* ---------------------------------------------------------------------------
     Frame
     ------------------------------------------------------------------------ */
  update(night, wet) {
    const n = clamp(night || 0, 0, 1);
    if (wet !== undefined) this.setWet(wet);
    const w = this._wet;
    this._night = n;
    this._t += 0.016;

    /* postes e poças */
    this.M.lampHead.color.setScalar(0.32 + n * 1.75);
    this.poolMat.opacity = n * (0.72 + w * 0.35);
    if (this.pierLampMat) this.pierLampMat.color.setHex(0xffd9a0).multiplyScalar(0.3 + n * 1.8);
    if (this.bulbMat) {
      const flick = 0.9 + 0.1 * Math.sin(this._t * 2.3);
      this.bulbMat.color.setHex(0xffd9a0).multiplyScalar((0.18 + n * 1.9) * flick);
    }

    /* areia e madeira escurecem molhadas */
    this.M.sand.color.setScalar(1 - w * 0.34);
    this.M.wood.color.setHex(0x6b4a2f).multiplyScalar(1 - w * 0.28);
    this.M.board.color.setHex(0x3a4a56).multiplyScalar(1 - w * 0.22);

    /* grafite ainda lê no escuro */
    if (this.graffitiMats) for (const m of this.graffitiMats) m.emissiveIntensity = 0.04 + n * 0.22;

    /* vaga-lumes */
    if (this.fireflies) {
      const on = n > 0.08 && this._detail > 0.35;
      this.fireflies.visible = on;
      if (on) {
        this.flyMat.opacity = n * 0.85;
        const arr = this.fireflies.geometry.attributes.position.array;
        const base = this._flyBase, ph = this._flyPhase;
        for (let i = 0; i < this._flyCount; i++) {
          const t = this._t * 0.7 + ph[i];
          arr[i * 3] = base[i * 3] + Math.sin(t * 1.3) * 1.5;
          arr[i * 3 + 1] = base[i * 3 + 1] + Math.sin(t * 2.1) * 0.45;
          arr[i * 3 + 2] = base[i * 3 + 2] + Math.cos(t * 1.1) * 1.5;
        }
        this.fireflies.geometry.attributes.position.needsUpdate = true;
      }
    }
  }
}