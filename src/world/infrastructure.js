import * as THREE from 'three';
import { LAYOUT, RING, RING_Y, RING_W, lineAt } from './layout.js';
import { WATER_BODIES, RUNWAY, inRunway } from './districts.js';

/* ============================================================================
   NEON HARBOR — infrastructure.js
   ----------------------------------------------------------------------------
   A engenharia da cidade: o anel Orbital, o viaduto central, pontes sobre os
   corpos d'água, o túnel das Colinas, marina, aeroporto, porto, mangue e a
   feira da Vila Sombra.

   Correções estruturais desta versão:
     • Rampas com inclinação CORRETA. A versão anterior girava as rampas leste/
       oeste no eixo errado e invertia o sinal das rampas norte/sul: o mesh
       descia enquanto heightAt() subia. Agora o plano visual coincide com a
       superfície dirigível nos quatro acessos e no viaduto central.
     • Túnel é passagem, não bloco. Antes era uma caixa sólida de 6 m de altura
       sobre a pista — o carro atravessava por dentro do concreto. Agora são
       duas paredes laterais, laje de cobertura, portais nas bocas e taludes de
       terra ao lado, com o corredor de rolamento livre.
     • Contagem de instâncias calculada antes de alocar. Os pilares do anel
       estouravam o buffer (68 escritos em 64 slots) e os guarda-corpos tinham
       sobra cega. Todo InstancedMesh nasce com o número exato.
     • Contêineres e palafitas não nascem mais dentro d'água, e o colisor do
       contêiner respeita a rotação sorteada.
     • O anel e o viaduto são fatiados por distrito: o streaming esconde só o
       trecho distante, em vez de apagar a estrutura inteira ao trocar de zona.

   Contrato preservado: new Infrastructure(scene, rng, colliders),
   .decks [{x0,x1,z0,z1,y}], .ramps [{x0,x1,z0,z1,axis,y0,y1}],
   .groups, .groupList, heightAt(x,z), setDetail(activeIds).
   Adições: update(t, night), .stats, .points.
   ========================================================================== */

const { GRID, CELL, HALF, ROAD } = LAYOUT;
const RING_TOP = RING_Y + 0.25;
const VIA_TOP = 6.25;
const TUN_X = lineAt(2);
const TUN_Z0 = -480, TUN_Z1 = -320;
const TUN_ROOF = 5.6;
const GROUP_IDS = ['centro', 'baia', 'vila', 'porto', 'colinas', 'pantano', 'orbital', 'aero'];

const inWater = (x, z, m = 0) => {
  for (const w of WATER_BODIES) {
    if (x > w.x0 - m && x < w.x1 + m && z > w.z0 - m && z < w.z1 + m) return true;
  }
  return false;
};
const boxHit = (x, z, hx, hz, b, pad = 0) =>
  Math.abs(x - b.x) < hx + b.hx + pad && Math.abs(z - b.z) < hz + b.hz + pad;

function palette() {
  const L = (color, extra) => new THREE.MeshLambertMaterial(Object.assign({ color }, extra));
  return {
    deck: L(0x1c2630),
    ramp: L(0x22303a),
    concrete: L(0x2b3540),
    rail: L(0x3a4a56),
    bridge: L(0x3a4a56),
    earth: L(0x3a3226),
    wood: L(0x6b4a2f),
    steel: L(0x4a5560),
    crane: L(0xffb347),
    hangar: L(0x3a4a56),
    hut: L(0x5a4a32),
    hedge: L(0x2e6b3a),
    rock: L(0x39424a),
    canvasA: L(0xff2e88),
    canvasB: L(0xffb347),
    canvasC: L(0x0fd1b2),
    paint: L(0xcfd8dc),
    runway: L(0x22262c),
    hull: L(0xe8d5b5),
    hullDark: L(0x1a2430),
    glowWarm: new THREE.MeshBasicMaterial({ color: 0xffc98a }),
    glowCool: new THREE.MeshBasicMaterial({ color: 0x9fe8ff }),
    glowRed: new THREE.MeshBasicMaterial({ color: 0xff3040 }),
    glowGreen: new THREE.MeshBasicMaterial({ color: 0x3ddc84 }),
    glass: L(0x19e3ff, { emissive: 0x0a5a6a })
  };
}

export class Infrastructure {
  constructor(scene, rng, colliders) {
    this.scene = scene;
    this.rng = rng;
    this.colliders = colliders;
    this.decks = [];
    this.ramps = [];
    this.groups = {};
    for (const id of GROUP_IDS) this.groups[id] = [];

    this._d = new THREE.Object3D();
    this._c = new THREE.Color();
    this.M = palette();
    this._nightMats = [];
    this._counts = { meshes: 0, instances: 0 };

    this._orbital();
    this._centralViaduct();
    this._bridges();
    this._tunnel();
    this._airport();
    this._port();
    this._marina();
    this._swamp();
    this._hills();
    this._vila();
    this._helipad();

    this.groupList = Object.entries(this.groups).map(([id, meshes]) => ({ id, meshes }));
    this.points = {
      tunnelNorth: { x: TUN_X, z: TUN_Z0 },
      tunnelSouth: { x: TUN_X, z: TUN_Z1 },
      rampNorth: { x: 0, z: -RING - 45 },
      rampSouth: { x: 0, z: RING + 45 },
      rampWest: { x: -RING - 45, z: 0 },
      rampEast: { x: RING + 45, z: 0 },
      helipad: { x: -120, z: 170 },
      wharf: { x: 560, z: 628 },
      apron: { x: 0, z: 552 }
    };
    this.stats = {
      decks: this.decks.length,
      ramps: this.ramps.length,
      meshes: this._counts.meshes,
      instances: this._counts.instances,
      groups: this.groupList.length
    };
  }

  /* ---------------------------------------------------------------------------
     Helpers de construção
     ------------------------------------------------------------------------ */
  _add(mesh, group) {
    (this.groups[group] || this.groups.centro).push(mesh);
    this.scene.add(mesh);
    this._counts.meshes++;
    return mesh;
  }

  _box(w, h, d, x, y, z, mat, group, shadow = true) {
    const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
    m.position.set(x, y, z);
    m.castShadow = shadow;
    m.receiveShadow = true;
    return this._add(m, group);
  }

  _inst(geo, mat, count, group, shadow = false) {
    if (count <= 0) return null;
    const m = new THREE.InstancedMesh(geo, mat, count);
    m.frustumCulled = false;
    m.castShadow = shadow;
    m.receiveShadow = true;
    this._counts.instances += count;
    return this._add(m, group);
  }

  _deck(x0, x1, z0, z1, y) { this.decks.push({ x0, x1, z0, z1, y }); }
  _ramp(x0, x1, z0, z1, axis, y0, y1) { this.ramps.push({ x0, x1, z0, z1, axis, y0, y1 }); }

  /* rampa visual coerente com heightAt: sobe de y0 em x0/z0 até y1 em x1/z1 */
  _rampMesh(x0, x1, z0, z1, axis, y0, y1, group) {
    const rise = y1 - y0;
    const run = axis === 'x' ? x1 - x0 : z1 - z0;
    const ang = Math.atan2(rise, run);
    const len = Math.hypot(run, rise);
    const cx = (x0 + x1) / 2, cz = (z0 + z1) / 2;
    const cy = (y0 + y1) / 2 - 0.2;
    const w = axis === 'x' ? len : (x1 - x0);
    const d = axis === 'x' ? (z1 - z0) : len;
    const m = new THREE.Mesh(new THREE.BoxGeometry(w, 0.4, d), this.M.ramp);
    m.position.set(cx, cy, cz);
    if (axis === 'x') m.rotation.z = ang;
    else m.rotation.x = -ang;
    m.receiveShadow = true;
    this._add(m, group);
  }

  _free(x, z, hx, hz, pad = 1) {
    if (inWater(x, z, 3) || inRunway(x, z)) return false;
    for (const b of this.colliders) if (boxHit(x, z, hx, hz, b, pad)) return false;
    return true;
  }

  /* ---------------------------------------------------------------------------
     ORBITAL — anel fatiado por distrito para o streaming não apagar tudo
     ------------------------------------------------------------------------ */
  _orbital() {
    const d = this._d;
    const sides = [
      { g: 'colinas', axis: 'x', fixed: -RING, from: -RING, to: 0 },
      { g: 'baia', axis: 'x', fixed: -RING, from: 0, to: RING },
      { g: 'pantano', axis: 'x', fixed: RING, from: -RING, to: 0 },
      { g: 'porto', axis: 'x', fixed: RING, from: 0, to: RING },
      { g: 'colinas', axis: 'z', fixed: -RING, from: -RING, to: 0 },
      { g: 'baia', axis: 'z', fixed: RING, from: -RING, to: 0 },
      { g: 'pantano', axis: 'z', fixed: -RING, from: 0, to: RING },
      { g: 'porto', axis: 'z', fixed: RING, from: 0, to: RING }
    ];

    for (const s of sides) {
      const mid = (s.from + s.to) / 2;
      const span = s.to - s.from;
      if (s.axis === 'x') {
        this._box(span, 0.5, RING_W, mid, RING_Y, s.fixed, this.M.deck, s.g);
        this._deck(mid - span / 2, mid + span / 2, s.fixed - RING_W / 2, s.fixed + RING_W / 2, RING_TOP);
      } else {
        this._box(RING_W, 0.5, span, s.fixed, RING_Y, mid, this.M.deck, s.g);
        this._deck(s.fixed - RING_W / 2, s.fixed + RING_W / 2, mid - span / 2, mid + span / 2, RING_TOP);
      }

      /* pilares: 9 por trecho, contagem exata */
      const pilPts = [];
      for (let k = 0; k <= 8; k++) {
        const v = s.from + (span * k) / 8;
        pilPts.push(s.axis === 'x' ? [v, s.fixed] : [s.fixed, v]);
      }
      const pil = this._inst(new THREE.CylinderGeometry(0.8, 1, RING_Y, 8), this.M.concrete, pilPts.length, s.g, true);
      pilPts.forEach(([x, z], i) => {
        d.position.set(x, RING_Y / 2, z); d.rotation.set(0, 0, 0); d.scale.setScalar(1);
        d.updateMatrix(); pil.setMatrixAt(i, d.matrix);
      });

      /* guarda-corpo: 2 bordas × 32 segmentos de 20 m */
      const segs = [];
      for (let v = s.from + 10; v < s.to; v += 20) {
        if (s.axis === 'x') {
          segs.push([v, s.fixed - RING_W / 2, 0], [v, s.fixed + RING_W / 2, 0]);
        } else {
          segs.push([s.fixed - RING_W / 2, v, 1], [s.fixed + RING_W / 2, v, 1]);
        }
      }
      const rails = this._inst(new THREE.BoxGeometry(1, 0.8, 0.3), this.M.rail, segs.length, s.g);
      segs.forEach(([x, z, rot], i) => {
        d.position.set(x, RING_Y + 0.6, z);
        d.rotation.set(0, rot ? Math.PI / 2 : 0, 0);
        d.scale.set(20, 1, 1);
        d.updateMatrix(); rails.setMatrixAt(i, d.matrix);
      });
    }

    /* quatro acessos — inclinação agora concorda com heightAt */
    const access = [
      { x0: -8, x1: 8, z0: -RING - 90, z1: -RING, axis: 'z', y0: 0, y1: RING_TOP },
      { x0: -8, x1: 8, z0: RING, z1: RING + 90, axis: 'z', y0: RING_TOP, y1: 0 },
      { x0: -RING - 90, x1: -RING, z0: -8, z1: 8, axis: 'x', y0: 0, y1: RING_TOP },
      { x0: RING, x1: RING + 90, z0: -8, z1: 8, axis: 'x', y0: RING_TOP, y1: 0 }
    ];
    for (const a of access) {
      this._ramp(a.x0, a.x1, a.z0, a.z1, a.axis, a.y0, a.y1);
      this._rampMesh(a.x0, a.x1, a.z0, a.z1, a.axis, a.y0, a.y1, 'orbital');
    }

    /* balizas de acesso: leitura noturna do anel */
    const beaconPts = [];
    for (const a of access) {
      const cx = (a.x0 + a.x1) / 2, cz = (a.z0 + a.z1) / 2;
      beaconPts.push([cx - 7, cz], [cx + 7, cz]);
    }
    const bea = this._inst(new THREE.SphereGeometry(0.22, 6, 5), this.M.glowWarm, beaconPts.length, 'orbital');
    beaconPts.forEach(([x, z], i) => {
      d.position.set(x, 1.1, z); d.rotation.set(0, 0, 0); d.scale.setScalar(1);
      d.updateMatrix(); bea.setMatrixAt(i, d.matrix);
    });
    this._nightMats.push({ mat: this.M.glowWarm, base: 0xffc98a, day: 0.35, night: 1.7 });
  }

  /* ---------------------------------------------------------------------------
     Viaduto central — fatiado em vila / centro / baía
     ------------------------------------------------------------------------ */
  _centralViaduct() {
    const d = this._d;
    const spans = [
      { g: 'vila', x0: -320, x1: -240 },
      { g: 'centro', x0: -240, x1: 240 },
      { g: 'baia', x0: 240, x1: 320 }
    ];
    for (const s of spans) {
      const w = s.x1 - s.x0, cx = (s.x0 + s.x1) / 2;
      this._box(w, 0.5, 14, cx, 6, 0, this.M.deck, s.g);
      this._deck(s.x0, s.x1, -7, 7, VIA_TOP);
    }
    this._ramp(-400, -320, -7, 7, 'x', 0, VIA_TOP);
    this._ramp(320, 400, -7, 7, 'x', VIA_TOP, 0);
    this._rampMesh(-400, -320, -7, 7, 'x', 0, VIA_TOP, 'vila');
    this._rampMesh(320, 400, -7, 7, 'x', VIA_TOP, 0, 'baia');

    const pts = [];
    for (let i = 0; i < 16; i++) pts.push(-300 + i * 40);
    const pil = this._inst(new THREE.CylinderGeometry(0.7, 0.9, 6, 8), this.M.concrete, pts.length, 'centro', true);
    pts.forEach((x, i) => {
      d.position.set(x, 3, 0); d.rotation.set(0, 0, 0); d.scale.setScalar(1);
      d.updateMatrix(); pil.setMatrixAt(i, d.matrix);
    });

    const rails = this._inst(new THREE.BoxGeometry(1, 0.8, 0.3), this.M.rail, 64, 'centro');
    let ri = 0;
    for (let x = -310; x < 320; x += 20) {
      for (const z of [-7, 7]) {
        d.position.set(x, 6.6, z); d.rotation.set(0, 0, 0); d.scale.set(20, 1, 1);
        d.updateMatrix(); rails.setMatrixAt(ri++, d.matrix);
      }
    }
    rails.count = ri;
  }

  /* ---------------------------------------------------------------------------
     Pontes sobre lagos e canal
     ------------------------------------------------------------------------ */
  _bridges() {
    const d = this._d;
    const posts = [];
    for (const w of WATER_BODIES) {
      const group = w.id === 'canal' ? 'porto' : 'pantano';
      for (let i = 0; i <= GRID; i++) {
        const L = lineAt(i);
        if (L > w.x0 && L < w.x1) {
          const len = w.z1 - w.z0 + 8;
          this._box(ROAD, 0.4, len, L, 1.6, (w.z0 + w.z1) / 2, this.M.bridge, group);
          this._deck(L - ROAD / 2, L + ROAD / 2, w.z0 - 4, w.z1 + 4, 1.8);
          for (let z = w.z0; z <= w.z1; z += 24) posts.push([L - ROAD / 2 - 0.6, z], [L + ROAD / 2 + 0.6, z]);
        }
        if (L > w.z0 && L < w.z1) {
          const len = w.x1 - w.x0 + 8;
          this._box(len, 0.4, ROAD, (w.x0 + w.x1) / 2, 1.6, L, this.M.bridge, group);
          this._deck(w.x0 - 4, w.x1 + 4, L - ROAD / 2, L + ROAD / 2, 1.8);
          for (let x = w.x0; x <= w.x1; x += 24) posts.push([x, L - ROAD / 2 - 0.6], [x, L + ROAD / 2 + 0.6]);
        }
      }
    }
    const pil = this._inst(new THREE.CylinderGeometry(0.35, 0.45, 3.2, 6), this.M.concrete, posts.length, 'pantano');
    if (pil) {
      posts.forEach(([x, z], i) => {
        d.position.set(x, 0.2, z); d.rotation.set(0, 0, 0); d.scale.setScalar(1);
        d.updateMatrix(); pil.setMatrixAt(i, d.matrix);
      });
    }
  }

  /* ---------------------------------------------------------------------------
     Túnel das Colinas — corredor livre, paredes, laje e portais
     ------------------------------------------------------------------------ */
  _tunnel() {
    const d = this._d;
    const len = TUN_Z1 - TUN_Z0;
    const cz = (TUN_Z0 + TUN_Z1) / 2;
    const half = ROAD / 2;

    /* paredes laterais fora do corredor de rolamento */
    for (const s of [-1, 1]) {
      const wx = TUN_X + s * (half + 1.5);
      this._box(3, TUN_ROOF, len, wx, TUN_ROOF / 2, cz, this.M.concrete, 'colinas');
      this.colliders.push({ x: wx, z: cz, hx: 1.5, hz: len / 2, h: TUN_ROOF });
      /* talude de terra: o morro que o túnel atravessa */
      this._box(14, 4.4, len, TUN_X + s * (half + 10), 2.2, cz, this.M.earth, 'colinas');
      this.colliders.push({ x: TUN_X + s * (half + 10), z: cz, hx: 7, hz: len / 2, h: 4.4 });
    }
    /* laje de cobertura — sem colisor: o raycast da câmera usa y < h e não
       deve truncar a câmera dentro do túnel */
    this._box(ROAD + 6, 0.8, len, TUN_X, TUN_ROOF + 0.4, cz, this.M.concrete, 'colinas');
    this._deck(TUN_X - half, TUN_X + half, TUN_Z0, TUN_Z1, 0);

    /* portais nas duas bocas */
    for (const z of [TUN_Z0 - 1.5, TUN_Z1 + 1.5]) {
      this._box(ROAD + 10, 1.2, 2.4, TUN_X, TUN_ROOF + 1.4, z, this.M.concrete, 'colinas');
      for (const s of [-1, 1]) this._box(1.6, TUN_ROOF + 2, 2.4, TUN_X + s * (half + 4), (TUN_ROOF + 2) / 2, z, this.M.concrete, 'colinas');
    }

    /* luminárias internas */
    const lamps = [];
    for (let z = TUN_Z0 + 10; z < TUN_Z1; z += 20) lamps.push(z);
    const tl = this._inst(new THREE.SphereGeometry(0.2, 6, 5), this.M.glowWarm, lamps.length, 'colinas');
    lamps.forEach((z, i) => {
      d.position.set(TUN_X, TUN_ROOF - 0.3, z); d.rotation.set(0, 0, 0); d.scale.setScalar(1);
      d.updateMatrix(); tl.setMatrixAt(i, d.matrix);
    });
  }

  /* ---------------------------------------------------------------------------
     Aeroporto — pista, sinalização, hangares, torre, windsock e aeronaves
     ------------------------------------------------------------------------ */
  _airport() {
    const d = this._d;
    const rw = RUNWAY;
    const cz = (rw.z0 + rw.z1) / 2;
    this._box(rw.x1 - rw.x0, 0.1, rw.z1 - rw.z0, 0, 0.05, cz, this.M.runway, 'aero', false);

    /* eixo central */
    const stripes = [];
    for (let i = 0; i < 12; i++) stripes.push(rw.z0 + 15 + i * 18);
    const st = this._inst(new THREE.BoxGeometry(2, 0.06, 10), this.M.paint, stripes.length, 'aero');
    stripes.forEach((z, i) => {
      d.position.set(0, 0.12, z); d.rotation.set(0, 0, 0); d.scale.setScalar(1);
      d.updateMatrix(); st.setMatrixAt(i, d.matrix);
    });

    /* cabeceiras */
    const bars = [];
    for (const z of [rw.z0 + 6, rw.z1 - 6]) for (let k = -3; k <= 3; k++) bars.push([k * 8, z]);
    const th = this._inst(new THREE.BoxGeometry(4, 0.06, 16), this.M.paint, bars.length, 'aero');
    bars.forEach(([x, z], i) => {
      d.position.set(x, 0.12, z); d.rotation.set(0, 0, 0); d.scale.setScalar(1);
      d.updateMatrix(); th.setMatrixAt(i, d.matrix);
    });

    /* luzes de borda */
    const edge = [];
    for (let z = rw.z0; z <= rw.z1; z += 20) edge.push([rw.x0 - 2, z], [rw.x1 + 2, z]);
    const el = this._inst(new THREE.SphereGeometry(0.24, 6, 5), this.M.glowCool, edge.length, 'aero');
    edge.forEach(([x, z], i) => {
      d.position.set(x, 0.3, z); d.rotation.set(0, 0, 0); d.scale.setScalar(1);
      d.updateMatrix(); el.setMatrixAt(i, d.matrix);
    });
    this._nightMats.push({ mat: this.M.glowCool, base: 0x9fe8ff, day: 0.4, night: 1.9 });

    /* hangares */
    for (const sx of [-1, 1]) {
      for (let i = 0; i < 3; i++) {
        const hx = sx * 220, hz = 600 + i * 70;
        this._box(50, 14, 40, hx, 7, hz, this.M.hangar, 'aero');
        this._box(52, 1.2, 42, hx, 14.4, hz, this.M.steel, 'aero');
        this.colliders.push({ x: hx, z: hz, hx: 25, hz: 20, h: 14 });
      }
    }

    /* torre de controle */
    this._box(10, 30, 10, 260, 15, 540, this.M.concrete, 'aero');
    this._box(16, 6, 16, 260, 32, 540, this.M.glass, 'aero');
    this._box(1.2, 6, 1.2, 260, 38, 540, this.M.steel, 'aero');
    const beacon = new THREE.Mesh(new THREE.SphereGeometry(0.4, 8, 6), this.M.glowRed);
    beacon.position.set(260, 41.4, 540);
    this._add(beacon, 'aero');
    this._nightMats.push({ mat: this.M.glowRed, base: 0xff3040, day: 0.5, night: 2.2, pulse: 1.6 });
    this.colliders.push({ x: 260, z: 540, hx: 8, hz: 8, h: 36 });

    /* biruta */
    this._box(0.3, 8, 0.3, -300, 4, 552, this.M.steel, 'aero');
    const sock = new THREE.Mesh(new THREE.ConeGeometry(1.1, 3.4, 8, 1, true), this.M.canvasB);
    sock.position.set(-298.4, 7.4, 552);
    sock.rotation.z = Math.PI / 2;
    this._add(sock, 'aero');

    /* duas aeronaves estacionadas no pátio */
    this._aircraft(-220, 552, 0);
    this._aircraft(220, 552, Math.PI);
  }

  _aircraft(x, z, rot) {
    const g = new THREE.Group();
    g.position.set(x, 0, z);
    g.rotation.y = rot;
    const add = (geo, mat, px, py, pz, rx = 0, ry = 0, rz = 0) => {
      const m = new THREE.Mesh(geo, mat);
      m.position.set(px, py, pz);
      m.rotation.set(rx, ry, rz);
      m.castShadow = true;
      g.add(m);
      return m;
    };
    add(new THREE.CylinderGeometry(1.5, 1.2, 20, 10), this.M.hull, 0, 2.6, 0, Math.PI / 2);
    add(new THREE.ConeGeometry(1.5, 3.4, 10), this.M.hull, 0, 2.6, 11.6, Math.PI / 2);
    add(new THREE.BoxGeometry(24, 0.5, 4.2), this.M.hull, 0, 2.4, -1);
    add(new THREE.BoxGeometry(8, 0.4, 2.6), this.M.hull, 0, 4.6, -9);
    add(new THREE.BoxGeometry(0.5, 4.2, 3), this.M.hull, 0, 5.4, -9.4);
    add(new THREE.BoxGeometry(2.2, 1.1, 1.1), this.M.hullDark, -6, 1.7, -1);
    add(new THREE.BoxGeometry(2.2, 1.1, 1.1), this.M.hullDark, 6, 1.7, -1);
    add(new THREE.BoxGeometry(1.6, 0.9, 0.6), this.M.hullDark, 0, 3.4, 8.6);
    this._add(g, 'aero');
    this.colliders.push({ x, z, hx: 3, hz: 11, h: 5 });
  }

  /* ---------------------------------------------------------------------------
     Porto Ferro — contêineres, guindastes, cais e refletores
     ------------------------------------------------------------------------ */
  _port() {
    const d = this._d;
    const rng = this.rng;
    const colors = [0xd94f30, 0x0e3a46, 0xffb347, 0x2e8f6e, 0x8a4fff];
    const placed = [];
    const boxes = [];

    for (let i = 0; i < 150 && boxes.length < 190; i++) {
      const cx = 420 + rng() * 340;
      const cz = 300 + rng() * 220;
      if (inWater(cx, cz, 8)) continue;
      if (!this._free(cx, cz, 6.5, 3.5, 1.5)) continue;
      const rot = rng() < 0.5 ? 0 : Math.PI / 2;
      const stack = 1 + Math.floor(rng() * 3);
      const hx = rot ? 2.5 : 6, hz = rot ? 6 : 2.5;
      for (let s = 0; s < stack; s++) {
        boxes.push({ x: cx, y: 2.5 + s * 5, z: cz, rot, color: colors[Math.floor(rng() * colors.length)] });
      }
      this.colliders.push({ x: cx, z: cz, hx, hz, h: stack * 5 });
      placed.push({ x: cx, z: cz });
    }

    const cont = this._inst(new THREE.BoxGeometry(12, 5, 5), new THREE.MeshLambertMaterial({ color: 0xffffff }), boxes.length, 'porto', true);
    boxes.forEach((b, i) => {
      d.position.set(b.x, b.y, b.z); d.rotation.set(0, b.rot, 0); d.scale.setScalar(1);
      d.updateMatrix(); cont.setMatrixAt(i, d.matrix);
      cont.setColorAt(i, this._c.setHex(b.color));
    });
    if (cont.instanceColor) cont.instanceColor.needsUpdate = true;

    /* guindastes pórtico */
    for (const [cx, cz] of [[760, 420], [760, 660]]) {
      this._box(6, 40, 6, cx, 20, cz, this.M.crane, 'porto');
      this._box(60, 3, 4, cx - 20, 40, cz, this.M.crane, 'porto');
      this._box(3, 8, 3, cx - 44, 35, cz, this.M.steel, 'porto');
      this._box(10, 2, 10, cx, 1, cz, this.M.concrete, 'porto');
      this.colliders.push({ x: cx, z: cz, hx: 3, hz: 3, h: 40 });
    }

    /* cais na margem sul do canal — plataforma caminhável */
    this._box(240, 0.4, 12, 560, 0.4, 628, this.M.wood, 'porto');
    this._deck(440, 680, 622, 634, 0.6);
    const bollards = [];
    for (let x = 452; x < 680; x += 24) bollards.push(x);
    const bo = this._inst(new THREE.CylinderGeometry(0.35, 0.45, 1, 8), this.M.steel, bollards.length, 'porto');
    bollards.forEach((x, i) => {
      d.position.set(x, 1.1, 623); d.rotation.set(0, 0, 0); d.scale.setScalar(1);
      d.updateMatrix(); bo.setMatrixAt(i, d.matrix);
    });

    /* mastros de refletor */
    const masts = [[430, 300], [700, 300], [430, 520], [700, 520]];
    for (const [mx, mz] of masts) this._box(0.6, 18, 0.6, mx, 9, mz, this.M.steel, 'porto');
    const heads = this._inst(new THREE.BoxGeometry(1.6, 0.6, 0.8), this.M.glowWarm, masts.length, 'porto');
    masts.forEach(([mx, mz], i) => {
      d.position.set(mx, 18.4, mz); d.rotation.set(0, 0, 0); d.scale.setScalar(1);
      d.updateMatrix(); heads.setMatrixAt(i, d.matrix);
    });
  }

  /* ---------------------------------------------------------------------------
     Marina Coral — espinha, dedos, quebra-mar
     ------------------------------------------------------------------------ */
  _marina() {
    const d = this._d;
    /* espinha de acesso */
    this._box(8, 0.4, 110, HALF + 42, 0.5, 240, this.M.wood, 'baia');
    this._deck(HALF + 38, HALF + 46, 185, 295, 0.7);

    /* quatro dedos avançando sobre a água */
    for (let i = 0; i < 4; i++) {
      const z = 200 + i * 24;
      this._box(68, 0.4, 4, HALF + 74, 0.5, z, this.M.wood, 'baia');
      this._deck(HALF + 40, HALF + 108, z - 2, z + 2, 0.7);
    }

    /* estacas */
    const posts = [];
    for (let i = 0; i < 4; i++) {
      const z = 200 + i * 24;
      for (let x = HALF + 46; x <= HALF + 106; x += 20) posts.push([x, z - 2.4], [x, z + 2.4]);
    }
    const pil = this._inst(new THREE.CylinderGeometry(0.28, 0.34, 3.6, 6), this.M.wood, posts.length, 'baia');
    posts.forEach(([x, z], i) => {
      d.position.set(x, -1, z); d.rotation.set(0, 0, 0); d.scale.setScalar(1);
      d.updateMatrix(); pil.setMatrixAt(i, d.matrix);
    });

    /* quebra-mar de pedra */
    const rocks = [];
    for (let i = 0; i < 26; i++) {
      const a = -0.5 + i * 0.09;
      rocks.push([HALF + 120 + Math.cos(a) * 26, 300 + Math.sin(a) * 40, 1.6 + this.rng() * 2.2]);
    }
    const rk = this._inst(new THREE.DodecahedronGeometry(1, 0), this.M.rock, rocks.length, 'baia', true);
    rocks.forEach(([x, z, s], i) => {
      d.position.set(x, -0.4, z);
      d.rotation.set(this.rng(), this.rng() * 6.28, this.rng());
      d.scale.setScalar(s);
      d.updateMatrix(); rk.setMatrixAt(i, d.matrix);
    });
  }

  /* ---------------------------------------------------------------------------
     Pântano Sereno — palafitas fora d'água
     ------------------------------------------------------------------------ */
  _swamp() {
    const rng = this.rng;
    let built = 0;
    for (let i = 0; i < 40 && built < 10; i++) {
      const hx = -760 + rng() * 480;
      const hz = 300 + rng() * 460;
      if (inWater(hx, hz, 6)) continue;
      if (!this._free(hx, hz, 3.4, 3.4, 1)) continue;
      this._box(6, 3, 6, hx, 2.2, hz, this.M.hut, 'pantano');
      this._box(7.4, 0.4, 7.4, hx, 3.9, hz, this.M.wood, 'pantano');
      for (const [ox, oz] of [[-2.5, -2.5], [2.5, -2.5], [-2.5, 2.5], [2.5, 2.5]]) {
        this._box(0.4, 2, 0.4, hx + ox, 1, hz + oz, this.M.hut, 'pantano');
      }
      this.colliders.push({ x: hx, z: hz, hx: 3, hz: 3, h: 4 });
      built++;
    }
  }

  /* ---------------------------------------------------------------------------
     Colinas Verde-Ouro — sebes alinhadas às calçadas
     ------------------------------------------------------------------------ */
  _hills() {
    const d = this._d;
    const rng = this.rng;
    const items = [];
    for (let bi = 0; bi < GRID && items.length < 90; bi++) {
      for (let bj = 0; bj < GRID && items.length < 90; bj++) {
        const bx = -HALF + bi * CELL + CELL / 2;
        const bz = -HALF + bj * CELL + CELL / 2;
        if (bx > -240 || bz > -240) continue;
        if (rng() < 0.45) continue;
        const edge = CELL / 2 - ROAD / 2 - 1.4;
        const horiz = rng() < 0.5;
        const s = rng() < 0.5 ? -1 : 1;
        const x = bx + (horiz ? (rng() - 0.5) * 30 : s * edge);
        const z = bz + (horiz ? s * edge : (rng() - 0.5) * 30);
        const len = 6 + rng() * 8;
        const hx = horiz ? len / 2 : 0.6, hz = horiz ? 0.6 : len / 2;
        if (!this._free(x, z, hx, hz, 0.5)) continue;
        items.push({ x, z, len, horiz });
      }
    }
    const hedge = this._inst(new THREE.BoxGeometry(1, 1.2, 1), this.M.hedge, items.length, 'colinas', true);
    items.forEach((it, i) => {
      d.position.set(it.x, 0.75, it.z);
      d.rotation.set(0, it.horiz ? 0 : Math.PI / 2, 0);
      d.scale.set(it.len, 1, 1.2);
      d.updateMatrix(); hedge.setMatrixAt(i, d.matrix);
    });
  }

  /* ---------------------------------------------------------------------------
     Vila Sombra — feira de rua e muros baixos de vielas
     ------------------------------------------------------------------------ */
  _vila() {
    const d = this._d;
    const rng = this.rng;
    const canvases = [this.M.canvasA, this.M.canvasB, this.M.canvasC];
    const stalls = [];
    const walls = [];

    for (let bi = 0; bi < GRID; bi++) {
      for (let bj = 0; bj < GRID; bj++) {
        const bx = -HALF + bi * CELL + CELL / 2;
        const bz = -HALF + bj * CELL + CELL / 2;
        if (bx < -780 || bx > -260 || bz < -230 || bz > 230) continue;
        const edge = CELL / 2 - ROAD / 2 - 1.8;

        if (rng() < 0.55) {
          const horiz = rng() < 0.5;
          const s = rng() < 0.5 ? -1 : 1;
          const x = bx + (horiz ? (rng() - 0.5) * 34 : s * edge);
          const z = bz + (horiz ? s * edge : (rng() - 0.5) * 34);
          if (this._free(x, z, 1.7, 1.3, 0.6)) stalls.push({ x, z, c: Math.floor(rng() * 3), rot: horiz ? 0 : Math.PI / 2 });
        }
        if (rng() < 0.4) {
          const horiz = rng() < 0.5;
          const s = rng() < 0.5 ? -1 : 1;
          const x = bx + (horiz ? (rng() - 0.5) * 30 : s * (edge - 1.2));
          const z = bz + (horiz ? s * (edge - 1.2) : (rng() - 0.5) * 30);
          const len = 5 + rng() * 7;
          const hx = horiz ? len / 2 : 0.35, hz = horiz ? 0.35 : len / 2;
          if (this._free(x, z, hx, hz, 0.5)) walls.push({ x, z, len, horiz });
        }
      }
    }

    /* barracas: corpo + lona colorida */
    const body = this._inst(new THREE.BoxGeometry(3.2, 1.1, 2.2), this.M.wood, stalls.length, 'vila', true);
    stalls.forEach((s, i) => {
      d.position.set(s.x, 0.7, s.z); d.rotation.set(0, s.rot, 0); d.scale.setScalar(1);
      d.updateMatrix(); body.setMatrixAt(i, d.matrix);
      this.colliders.push({ x: s.x, z: s.z, hx: 1.7, hz: 1.3, h: 1.3 });
    });
    for (let c = 0; c < 3; c++) {
      const list = stalls.filter(s => s.c === c);
      const aw = this._inst(new THREE.BoxGeometry(3.8, 0.16, 2.8), canvases[c], list.length, 'vila', true);
      if (!aw) continue;
      list.forEach((s, i) => {
        d.position.set(s.x, 2.1, s.z); d.rotation.set(0, s.rot, 0); d.scale.setScalar(1);
        d.updateMatrix(); aw.setMatrixAt(i, d.matrix);
      });
    }

    const wl = this._inst(new THREE.BoxGeometry(1, 1.5, 0.7), this.M.concrete, walls.length, 'vila', true);
    walls.forEach((w, i) => {
      d.position.set(w.x, 0.9, w.z);
      d.rotation.set(0, w.horiz ? 0 : Math.PI / 2, 0);
      d.scale.set(w.len, 1, 1);
      d.updateMatrix(); wl.setMatrixAt(i, d.matrix);
      this.colliders.push({ x: w.x, z: w.z, hx: w.horiz ? w.len / 2 : 0.35, hz: w.horiz ? 0.35 : w.len / 2, h: 1.5 });
    });
  }

  /* ---------------------------------------------------------------------------
     Heliponto da Clínica Coral
     ------------------------------------------------------------------------ */
  _helipad() {
    const d = this._d;
    const x = -120, z = 170;
    const pad = new THREE.Mesh(new THREE.CylinderGeometry(9, 9, 0.3, 24), this.M.runway);
    pad.position.set(x, 0.2, z);
    pad.receiveShadow = true;
    this._add(pad, 'centro');
    this._deck(x - 9, x + 9, z - 9, z + 9, 0.35);

    this._box(1.2, 0.08, 6, x - 2.2, 0.37, z, this.M.paint, 'centro', false);
    this._box(1.2, 0.08, 6, x + 2.2, 0.37, z, this.M.paint, 'centro', false);
    this._box(3.4, 0.08, 1.2, x, 0.37, z, this.M.paint, 'centro', false);

    const pts = [];
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * Math.PI * 2;
      pts.push([x + Math.cos(a) * 8.4, z + Math.sin(a) * 8.4]);
    }
    const gl = this._inst(new THREE.SphereGeometry(0.22, 6, 5), this.M.glowGreen, pts.length, 'centro');
    pts.forEach(([px, pz], i) => {
      d.position.set(px, 0.45, pz); d.rotation.set(0, 0, 0); d.scale.setScalar(1);
      d.updateMatrix(); gl.setMatrixAt(i, d.matrix);
    });
    this._nightMats.push({ mat: this.M.glowGreen, base: 0x3ddc84, day: 0.4, night: 1.8, pulse: 0.9 });
  }

  /* ---------------------------------------------------------------------------
     Superfície — consulta linear preservada; city.js indexa por célula
     ------------------------------------------------------------------------ */
  heightAt(x, z) {
    for (const r of this.ramps) {
      if (x > r.x0 && x < r.x1 && z > r.z0 && z < r.z1) {
        const t = r.axis === 'x' ? (x - r.x0) / (r.x1 - r.x0) : (z - r.z0) / (r.z1 - r.z0);
        return r.y0 + (r.y1 - r.y0) * t;
      }
    }
    for (const dk of this.decks) {
      if (x > dk.x0 && x < dk.x1 && z > dk.z0 && z < dk.z1) return dk.y;
    }
    return null;
  }

  setDetail(activeIds) {
    for (const g of this.groupList) {
      const on = activeIds.has(g.id);
      for (const m of g.meshes) m.visible = on;
    }
  }

  /* sinalização viva: faróis de pista, balizas e luzes de túnel */
  update(t, night) {
    const n = Math.max(0, Math.min(1, night || 0));
    for (const e of this._nightMats) {
      const pulse = e.pulse ? 0.55 + 0.45 * Math.abs(Math.sin(t * e.pulse)) : 1;
      const k = (e.day + (e.night - e.day) * n) * pulse;
      e.mat.color.setHex(e.base).multiplyScalar(k);
    }
  }
}