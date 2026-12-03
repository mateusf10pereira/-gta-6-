import * as THREE from 'three';
import { LAYOUT, lineAt, DIRS, rightOf, LANE } from './layout.js';
import { inWaterBody, inRunway } from './districts.js';

export { lineAt, DIRS, rightOf, LANE };

/* ============================================================================
   NEON HARBOR — roads.js
   ----------------------------------------------------------------------------
   A malha viária: pintura, sinalização e o estado dos semáforos.

   Correções estruturais desta versão:
     • CELL era usado sem ser extraído de LAYOUT → ReferenceError no boot.
     • A faixa de pedestres nascia a 9,4 m do eixo, em cima da calçada (laje em
       y 0,15) e ficava enterrada sob o concreto. Agora toda a pintura vive
       dentro da caixa de rolamento e aparece de verdade.
     • Um único farol por cruzamento mostrava o estado do eixo Z para todo mundo:
       quem vinha pelo eixo X via verde na contramão. Agora cada aproximação tem
       sua cabeça, com o estado do SEU eixo, mais sinal de pedestre nos cruzamentos
       principais.
     • Pintura era BoxGeometry (12 triângulos por marca). Virou PlaneGeometry
       (2 triângulos): ~20 mil marcas custam ~40 mil triângulos, não 240 mil.
     • update() reescrevia 1.323 cores a cada meio segundo. Como o offset do
       semáforo só depende de (i+j)%2, existem DOIS horários na cidade inteira:
       agora só o paridade que mudou é repintado, e olhando o array de cores
       direto, sem alocar Color.

   Identidade viária: avenidas com faixa dupla amarela e borda branca; ruas
   locais com tracejado central; ciclovia em dois eixos; manchas de asfalto
   remendado; cones que brotam no cruzamento bloqueado por acidente.

   Contrato preservado: new Roads(scene, rng), .blocked (Set),
   lightFor(i, j, axis, t), update(t), .markMesh, .poles, .lamps.
   Adições: update(t, night, wet), setNight(), setWet(), setDetail(), .stats.
   ========================================================================== */

const { GRID, CELL, HALF, ROAD } = LAYOUT;
const EDGE = ROAD / 2;
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

const PAINT = {
  white: 0xcfd8dc,
  yellow: 0xffc23f,
  bike: 0x0fd1b2,
  faded: 0x8a949c
};
const LENS = {
  red: 0xff3040,
  amber: 0xffc23f,
  green: 0x35ff70,
  pedRed: 0xff5a3a,
  pedGreen: 0x6bff9a,
  off: 0x080d12
};

/* valores lineares pré-computados: escrever no buffer sem criar Color por lâmpada */
function linearPalette(map) {
  const out = {};
  const c = new THREE.Color();
  for (const k in map) { c.setHex(map[k]); out[k] = [c.r, c.g, c.b]; }
  return out;
}

function lensTexture() {
  const S = 64;
  const cv = document.createElement('canvas'); cv.width = cv.height = S;
  const g = cv.getContext('2d');
  g.clearRect(0, 0, S, S);
  const gr = g.createRadialGradient(32, 30, 2, 32, 32, 30);
  gr.addColorStop(0, 'rgba(255,255,255,1)');
  gr.addColorStop(0.62, 'rgba(255,255,255,0.98)');
  gr.addColorStop(0.86, 'rgba(255,255,255,0.55)');
  gr.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = gr;
  g.beginPath(); g.arc(32, 32, 30, 0, Math.PI * 2); g.fill();
  const t = new THREE.CanvasTexture(cv);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

function patchTexture(rng) {
  const S = 128;
  const cv = document.createElement('canvas'); cv.width = cv.height = S;
  const g = cv.getContext('2d');
  g.clearRect(0, 0, S, S);
  g.fillStyle = 'rgba(10,14,19,0.55)';
  g.beginPath();
  const n = 9;
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2;
    const r = 34 + rng() * 22;
    const x = 64 + Math.cos(a) * r, y = 64 + Math.sin(a) * r;
    i ? g.lineTo(x, y) : g.moveTo(x, y);
  }
  g.closePath(); g.fill();
  g.strokeStyle = 'rgba(30,38,46,0.5)'; g.lineWidth = 4; g.stroke();
  const t = new THREE.CanvasTexture(cv);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

export class Roads {
  constructor(scene, rng) {
    this.scene = scene;
    this.rng = rng;
    this.blocked = new Set();

    this._d = new THREE.Object3D();
    this._night = 0;
    this._wet = 0;
    this._detail = 1;
    this._parity = [null, null];
    this._coneSig = '';
    this._lin = linearPalette(LENS);
    this._paintLin = linearPalette(PAINT);

    this._buildPaint(rng);
    this._buildPatches(rng);
    this._buildSignals();
    this._buildCones();

    this.stats = {
      paint: this._paintCount,
      intersections: (GRID + 1) * (GRID + 1),
      heads: this._headCount,
      lenses: this._lensCount,
      patches: this._patchCount
    };
  }

  /* ---------------------------------------------------------------------------
     Pintura viária
     ------------------------------------------------------------------------ */
  _usable(x, z) {
    return !inWaterBody(x, z) && !inRunway(x, z);
  }

  _buildPaint(rng) {
    const marks = [];
    const push = (x, z, w, d, color) => {
      if (!this._usable(x, z)) return;
      marks.push({ x, z, w, d, color });
    };

    const major = i => i % 4 === 0;
    const bikeLine = i => i === 8 || i === 12;

    /* trechos entre cruzamentos: nada de tinta dentro da caixa de conflito */
    for (let i = 0; i <= GRID; i++) {
      const L = lineAt(i);
      for (let j = 0; j < GRID; j++) {
        const a = lineAt(j) + EDGE + 1.5;
        const b = lineAt(j + 1) - EDGE - 1.5;
        const mid = (a + b) / 2;
        const len = b - a;
        if (len <= 2) continue;

        if (major(i)) {
          /* avenida: dupla amarela contínua + borda branca */
          push(L - 0.38, mid, 0.22, len, PAINT.yellow);
          push(L + 0.38, mid, 0.22, len, PAINT.yellow);
          push(L - EDGE + 0.7, mid, 0.2, len, PAINT.white);
          push(L + EDGE - 0.7, mid, 0.2, len, PAINT.white);
          push(mid, L - 0.38, len, 0.22, PAINT.yellow);
          push(mid, L + 0.38, len, 0.22, PAINT.yellow);
          push(mid, L - EDGE + 0.7, len, 0.2, PAINT.white);
          push(mid, L + EDGE - 0.7, len, 0.2, PAINT.white);
        } else {
          /* rua local: tracejado central desgastado */
          const step = 9;
          for (let s = a + 2; s < b - 2; s += step) {
            const c = rng() < 0.12 ? PAINT.faded : PAINT.white;
            push(L, s + 1.7, 0.3, 3.4, c);
            push(s + 1.7, L, 3.4, 0.3, c);
          }
        }

        /* ciclofaixa em dois eixos estruturais */
        if (bikeLine(i)) {
          push(L - EDGE + 1.9, mid, 1.5, len, PAINT.bike);
          push(mid, L - EDGE + 1.9, len, 1.5, PAINT.bike);
        }
      }
    }

    /* faixas de pedestre e linha de retenção em todo cruzamento */
    for (let i = 0; i <= GRID; i++) {
      for (let j = 0; j <= GRID; j++) {
        const X = lineAt(i), Z = lineAt(j);
        if (!this._usable(X, Z)) continue;

        for (const s of [-1, 1]) {
          /* atravessando a via norte-sul */
          for (let k = -3; k <= 3; k++) push(X + k * 1.8, Z + s * 6.6, 0.7, 2.4, PAINT.white);
          /* atravessando a via leste-oeste */
          for (let k = -3; k <= 3; k++) push(X + s * 6.6, Z + k * 1.8, 2.4, 0.7, PAINT.white);

          /* retenção: só na metade de quem chega */
          push(X + s * -3.9, Z + s * -9.0, 6.2, 0.5, PAINT.white);
          push(X + s * -9.0, Z + s * -3.9, 0.5, 6.2, PAINT.white);
        }
      }
    }

    this._paintCount = marks.length;
    const geo = new THREE.PlaneGeometry(1, 1);
    geo.rotateX(-Math.PI / 2);
    this.paintMat = new THREE.MeshLambertMaterial({
      color: 0xffffff,
      emissive: 0xffffff,
      emissiveIntensity: 0.06,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1
    });
    const mesh = new THREE.InstancedMesh(geo, this.paintMat, Math.max(1, marks.length));
    const d = this._d, c = new THREE.Color();
    marks.forEach((m, i) => {
      d.position.set(m.x, 0.025, m.z);
      d.rotation.set(0, 0, 0);
      d.scale.set(m.w, 1, m.d);
      d.updateMatrix();
      mesh.setMatrixAt(i, d.matrix);
      mesh.setColorAt(i, c.setHex(m.color));
    });
    mesh.count = marks.length;
    mesh.receiveShadow = true;
    mesh.frustumCulled = false;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    this.scene.add(mesh);
    this.markMesh = mesh;
  }

  /* ---------------------------------------------------------------------------
     Remendos de asfalto
     ------------------------------------------------------------------------ */
  _buildPatches(rng) {
    const N = 170;
    const geo = new THREE.PlaneGeometry(1, 1);
    geo.rotateX(-Math.PI / 2);
    this.patchMat = new THREE.MeshLambertMaterial({
      map: patchTexture(rng), transparent: true, opacity: 0.85, depthWrite: false
    });
    const mesh = new THREE.InstancedMesh(geo, this.patchMat, N);
    const d = this._d;
    let n = 0;
    for (let i = 0; i < N * 2 && n < N; i++) {
      const along = -HALF + 20 + rng() * (HALF * 2 - 40);
      const L = lineAt(Math.floor(rng() * (GRID + 1)));
      const off = (rng() - 0.5) * (ROAD - 5);
      const horiz = rng() < 0.5;
      const x = horiz ? along : L + off;
      const z = horiz ? L + off : along;
      if (!this._usable(x, z)) continue;
      d.position.set(x, 0.018, z);
      d.rotation.set(0, rng() * Math.PI * 2, 0);
      d.scale.set(2.4 + rng() * 4.2, 1, 2.0 + rng() * 3.4);
      d.updateMatrix();
      mesh.setMatrixAt(n++, d.matrix);
    }
    mesh.count = n;
    this._patchCount = n;
    mesh.frustumCulled = false;
    mesh.renderOrder = 0;
    this.scene.add(mesh);
    this.patches = mesh;
  }

  /* ---------------------------------------------------------------------------
     Semáforos: uma cabeça por aproximação + pedestre nos principais
     ------------------------------------------------------------------------ */
  _buildSignals() {
    const d = this._d;
    const poles = [], housings = [], lenses = [];
    this._nodes = [];
    const O = EDGE + 0.9;

    for (let i = 0; i <= GRID; i++) {
      for (let j = 0; j <= GRID; j++) {
        const X = lineAt(i), Z = lineAt(j);
        const parity = (i + j) % 2;
        const isMajor = i % 2 === 0 && j % 2 === 0;
        const node = { i, j, parity, lamps: [] };
        const skip = !this._usable(X, Z);

        /* aproximações: ±z e ±x; nos secundários, uma cabeça por eixo */
        const approaches = isMajor
          ? [{ ax: 'z', dir: 1 }, { ax: 'z', dir: -1 }, { ax: 'x', dir: 1 }, { ax: 'x', dir: -1 }]
          : [{ ax: 'z', dir: 1 }, { ax: 'x', dir: 1 }];

        for (const ap of approaches) {
          let px, pz, rot;
          if (ap.ax === 'z') {
            px = X + ap.dir * O; pz = Z - ap.dir * O;
            rot = ap.dir > 0 ? Math.PI : 0;
          } else {
            px = X - ap.dir * O; pz = Z - ap.dir * O;
            rot = ap.dir > 0 ? -Math.PI / 2 : Math.PI / 2;
          }
          if (skip) continue;

          poles.push({ x: px, z: pz, h: 4.4, y: 2.2 });
          housings.push({ x: px, z: pz, y: 3.95, rot, w: 0.44, h: 1.24, dp: 0.3 });

          const nx = Math.sin(rot), nz = Math.cos(rot);
          for (let s = 0; s < 3; s++) {
            const idx = lenses.length;
            lenses.push({
              x: px + nx * 0.17, y: 4.36 - s * 0.4, z: pz + nz * 0.17,
              rot, size: 0.3
            });
            node.lamps.push({ idx, axis: ap.ax, slot: s, ped: false });
          }
        }

        if (isMajor && !skip) {
          /* sinal de pedestre: verde quando o eixo atravessado está vermelho */
          const peds = [
            { x: X + O, z: Z + O, rot: Math.PI * 0.75, cross: 'z' },
            { x: X - O, z: Z - O, rot: -Math.PI * 0.25, cross: 'x' }
          ];
          for (const p of peds) {
            poles.push({ x: p.x, z: p.z, h: 2.9, y: 1.45 });
            housings.push({ x: p.x, z: p.z, y: 2.62, rot: p.rot, w: 0.34, h: 0.72, dp: 0.24 });
            const nx = Math.sin(p.rot), nz = Math.cos(p.rot);
            for (let s = 0; s < 2; s++) {
              const idx = lenses.length;
              lenses.push({
                x: p.x + nx * 0.14, y: 2.82 - s * 0.36, z: p.z + nz * 0.14,
                rot: p.rot, size: 0.24
              });
              node.lamps.push({ idx, axis: p.cross, slot: s, ped: true });
            }
          }
        }

        this._nodes.push(node);
      }
    }

    this._headCount = housings.length;
    this._lensCount = lenses.length;

    const poleGeo = new THREE.CylinderGeometry(0.09, 0.12, 1, 6);
    const pm = new THREE.InstancedMesh(poleGeo, new THREE.MeshLambertMaterial({ color: 0x22303a }), Math.max(1, poles.length));
    poles.forEach((p, i) => {
      d.position.set(p.x, p.y, p.z); d.rotation.set(0, 0, 0); d.scale.set(1, p.h, 1);
      d.updateMatrix(); pm.setMatrixAt(i, d.matrix);
    });
    pm.count = poles.length;
    pm.castShadow = true; pm.frustumCulled = false;
    this.scene.add(pm);
    this.poles = pm;

    const hm = new THREE.InstancedMesh(
      new THREE.BoxGeometry(1, 1, 1),
      new THREE.MeshLambertMaterial({ color: 0x161e26 }),
      Math.max(1, housings.length)
    );
    housings.forEach((h, i) => {
      d.position.set(h.x, h.y, h.z);
      d.rotation.set(0, h.rot, 0);
      d.scale.set(h.w, h.h, h.dp);
      d.updateMatrix(); hm.setMatrixAt(i, d.matrix);
    });
    hm.count = housings.length;
    hm.castShadow = true; hm.frustumCulled = false;
    this.scene.add(hm);
    this.housings = hm;

    const lensGeo = new THREE.PlaneGeometry(1, 1);
    this.lensMat = new THREE.MeshBasicMaterial({
      map: lensTexture(), alphaTest: 0.42, side: THREE.DoubleSide, color: 0xffffff
    });
    const lm = new THREE.InstancedMesh(lensGeo, this.lensMat, Math.max(1, lenses.length));
    lenses.forEach((l, i) => {
      d.position.set(l.x, l.y, l.z);
      d.rotation.set(0, l.rot, 0);
      d.scale.set(l.size, l.size, 1);
      d.updateMatrix(); lm.setMatrixAt(i, d.matrix);
      lm.setColorAt(i, new THREE.Color(LENS.off));
    });
    lm.count = lenses.length;
    lm.frustumCulled = false;
    this.scene.add(lm);
    this.lamps = lm;
    this._lensArr = lm.instanceColor ? lm.instanceColor.array : null;
  }

  /* ---------------------------------------------------------------------------
     Cones de bloqueio — aparecem onde o DynamicEvents fechou o cruzamento
     ------------------------------------------------------------------------ */
  _buildCones() {
    this._coneMax = 96;
    const geo = new THREE.ConeGeometry(0.26, 0.66, 8);
    geo.translate(0, 0.33, 0);
    this.coneMat = new THREE.MeshLambertMaterial({ color: 0xff6a1a, emissive: 0x5a1a00, emissiveIntensity: 0.4 });
    const m = new THREE.InstancedMesh(geo, this.coneMat, this._coneMax);
    const d = this._d;
    d.position.set(0, -50, 0); d.scale.setScalar(0.0001); d.rotation.set(0, 0, 0); d.updateMatrix();
    for (let i = 0; i < this._coneMax; i++) m.setMatrixAt(i, d.matrix);
    m.count = this._coneMax;
    m.frustumCulled = false;
    m.castShadow = true;
    this.scene.add(m);
    this.cones = m;
  }

  _refreshCones() {
    const sig = Array.from(this.blocked).sort().join('|');
    if (sig === this._coneSig) return;
    this._coneSig = sig;

    const d = this._d;
    let n = 0;
    for (const key of this.blocked) {
      const parts = key.split(',');
      const i = parseInt(parts[0], 10), j = parseInt(parts[1], 10);
      if (!Number.isFinite(i) || !Number.isFinite(j)) continue;
      const X = lineAt(clamp(i, 0, GRID)), Z = lineAt(clamp(j, 0, GRID));
      for (let k = 0; k < 8 && n < this._coneMax; k++) {
        const a = (k / 8) * Math.PI * 2;
        d.position.set(X + Math.cos(a) * 7.2, 0.02, Z + Math.sin(a) * 7.2);
        d.rotation.set(0, a, 0);
        d.scale.setScalar(1);
        d.updateMatrix();
        this.cones.setMatrixAt(n++, d.matrix);
      }
    }
    d.position.set(0, -50, 0); d.scale.setScalar(0.0001); d.rotation.set(0, 0, 0); d.updateMatrix();
    for (let i = n; i < this._coneMax; i++) this.cones.setMatrixAt(i, d.matrix);
    this.cones.instanceMatrix.needsUpdate = true;
  }

  /* ---------------------------------------------------------------------------
     Estado do semáforo — FÓRMULA INTOCADA: o tráfego decide parar por aqui
     ------------------------------------------------------------------------ */
  lightFor(i, j, axis, t) {
    const p = (t + ((i + j) % 2) * 8) % 16;
    const g = axis === 'z' ? p < 6.5 : (p >= 8 && p < 14.5);
    const y = axis === 'z' ? (p >= 6.5 && p < 8) : (p >= 14.5);
    return g ? 'g' : y ? 'y' : 'r';
  }

  /* repinta só as lâmpadas de uma paridade, direto no buffer linear */
  _paintParity(parity, zState, xState) {
    const arr = this._lensArr;
    if (!arr) return;
    const L = this._lin;
    const veh = [L.red, L.amber, L.green];
    const ped = [L.pedRed, L.pedGreen];

    for (const node of this._nodes) {
      if (node.parity !== parity) continue;
      for (const lamp of node.lamps) {
        const st = lamp.axis === 'z' ? zState : xState;
        let rgb, k;
        if (lamp.ped) {
          const go = st === 'r';
          const on = go ? lamp.slot === 1 : lamp.slot === 0;
          rgb = ped[lamp.slot];
          k = on ? 1.9 : 0.10;
        } else {
          const on = (st === 'r' && lamp.slot === 0) ||
            (st === 'y' && lamp.slot === 1) ||
            (st === 'g' && lamp.slot === 2);
          rgb = on ? veh[lamp.slot] : L.off;
          k = on ? 2.1 : 1;
        }
        const o = lamp.idx * 3;
        arr[o] = rgb[0] * k;
        arr[o + 1] = rgb[1] * k;
        arr[o + 2] = rgb[2] * k;
      }
    }
    this.lamps.instanceColor.needsUpdate = true;
  }

  /* ---------------------------------------------------------------------------
     Qualidade e clima
     ------------------------------------------------------------------------ */
  setNight(n) { this._night = clamp(n || 0, 0, 1); }
  setWet(w) { this._wet = clamp(w || 0, 0, 1); }

  setDetail(level) {
    this._detail = level;
    if (this.patches) this.patches.visible = level > 0.5;
    if (this.housings) this.housings.visible = level > 0.3;
  }

  /* ---------------------------------------------------------------------------
     Frame
     ------------------------------------------------------------------------ */
  update(t, night, wet) {
    if (night !== undefined) this.setNight(night);
    if (wet !== undefined) this.setWet(wet);

    /* dois horários na cidade inteira: só repinta o que virou */
    for (let parity = 0; parity < 2; parity++) {
      const z = this.lightFor(parity, 0, 'z', t);
      const x = this.lightFor(parity, 0, 'x', t);
      const sig = z + x;
      if (this._parity[parity] !== sig) {
        this._parity[parity] = sig;
        this._paintParity(parity, z, x);
      }
    }

    this._refreshCones();

    /* retrorreflexão: a tinta responde ao farol à noite e brilha molhada */
    if (this.paintMat) {
      this.paintMat.emissiveIntensity = 0.05 + this._night * 0.30 + this._wet * 0.16;
      this.paintMat.color.setScalar(1 - this._wet * 0.12);
    }
    if (this.patchMat) this.patchMat.opacity = 0.85 - this._wet * 0.45;
    if (this.lensMat) this.lensMat.color.setScalar(0.72 + this._night * 0.5);
    if (this.coneMat) this.coneMat.emissiveIntensity = 0.25 + this._night * 0.75;
  }
}