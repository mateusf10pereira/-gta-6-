import * as THREE from 'three';
import { Roads } from './roads.js';
import { Buildings } from './buildings.js';
import { Props } from './props.js';
import { Ocean, WATER_X } from './ocean.js';
import { Infrastructure } from './infrastructure.js';
import { LAYOUT, mulberry32, lineAt } from './layout.js';
import { districtAt as districtOf, inWaterBody, inRunway, WATER_BODIES } from './districts.js';

export { LAYOUT, mulberry32 };

/* ============================================================================
   NEON HARBOR — city.js
   ----------------------------------------------------------------------------
   Orquestrador do mundo. Além de montar os subsystems, este arquivo agora é
   dono de três coisas que antes não existiam em lugar nenhum:

     1. ÍNDICE ESPACIAL — hash de células para colisores e para decks/rampas.
        heightAt() era O(decks) por chamada e roda para jogador, cada veículo e
        cada pedestre, todo frame. Agora é O(poucos). `query()/queryInto()` ficam
        disponíveis para a física trocar a varredura linear por busca local.

     2. CAMADA MOLHADA — poças e reflexos de néon no asfalto, dirigidos pelo
        clima. É o que faz a chuva ler como chuva: streaks magenta/ciano/âmbar
        esticados ao longo da via, não um brilho genérico no chão inteiro.

     3. MARCOS E PONTOS — praça, clínica, marina, píer, torre, porto, orbital.
        Nomeados e indexados para mapa, teleporte e missões.

   Contrato preservado: construtor (scene, seed), colliders, rng, infra, roads,
   buildings, props, ocean, spawn/carSpawn/hospital/pierMarker/marina/bounds,
   heightAt, districtAt, inWater, update(t, night, dt, sunColor, wet).
   ========================================================================== */

const { GRID, CELL, HALF, ROAD } = LAYOUT;
const IDX = 32;                       // lado da célula do hash espacial
const key = (cx, cz) => (cx + 512) * 1024 + (cz + 512);
const cellOf = v => Math.floor(v / IDX);

const NEON = [0x19e3ff, 0xff2e88, 0xffb347, 0x0fd1b2, 0x8a4fff, 0xff4757];

/* ---------------------------------------------------------------------------
   Texturas procedurais da camada urbana
   ------------------------------------------------------------------------ */
function blobTexture() {
  const c = document.createElement('canvas'); c.width = c.height = 64;
  const g = c.getContext('2d');
  const gr = g.createRadialGradient(32, 32, 1, 32, 32, 31);
  gr.addColorStop(0, 'rgba(255,255,255,.85)');
  gr.addColorStop(0.55, 'rgba(255,255,255,.32)');
  gr.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = gr; g.fillRect(0, 0, 64, 64);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

function streakTexture() {
  const c = document.createElement('canvas'); c.width = 32; c.height = 128;
  const g = c.getContext('2d');
  const gr = g.createLinearGradient(0, 0, 0, 128);
  gr.addColorStop(0, 'rgba(255,255,255,0)');
  gr.addColorStop(0.18, 'rgba(255,255,255,.55)');
  gr.addColorStop(0.5, 'rgba(255,255,255,1)');
  gr.addColorStop(0.82, 'rgba(255,255,255,.55)');
  gr.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = gr; g.fillRect(0, 0, 32, 128);
  const side = g.createLinearGradient(0, 0, 32, 0);
  side.addColorStop(0, 'rgba(0,0,0,1)');
  side.addColorStop(0.5, 'rgba(0,0,0,0)');
  side.addColorStop(1, 'rgba(0,0,0,1)');
  g.globalCompositeOperation = 'destination-out';
  g.fillStyle = side; g.fillRect(0, 0, 32, 128);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

function manholeTexture() {
  const c = document.createElement('canvas'); c.width = c.height = 64;
  const g = c.getContext('2d');
  g.fillStyle = '#191f26'; g.beginPath(); g.arc(32, 32, 30, 0, 7); g.fill();
  g.strokeStyle = '#2b343d'; g.lineWidth = 3;
  g.beginPath(); g.arc(32, 32, 25, 0, 7); g.stroke();
  g.beginPath(); g.arc(32, 32, 15, 0, 7); g.stroke();
  g.strokeStyle = '#232b33'; g.lineWidth = 2;
  for (let i = 0; i < 8; i++) {
    const a = i / 8 * Math.PI * 2;
    g.beginPath();
    g.moveTo(32 + Math.cos(a) * 16, 32 + Math.sin(a) * 16);
    g.lineTo(32 + Math.cos(a) * 24, 32 + Math.sin(a) * 24);
    g.stroke();
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

function pavingTexture() {
  const S = 256;
  const c = document.createElement('canvas'); c.width = c.height = S;
  const g = c.getContext('2d');
  g.fillStyle = '#26333d'; g.fillRect(0, 0, S, S);
  g.strokeStyle = 'rgba(232,213,181,.10)'; g.lineWidth = 2;
  for (let r = 16; r < 130; r += 16) { g.beginPath(); g.arc(128, 128, r, 0, 7); g.stroke(); }
  g.strokeStyle = 'rgba(25,227,255,.09)'; g.lineWidth = 1.5;
  for (let i = 0; i < 16; i++) {
    const a = i / 16 * Math.PI * 2;
    g.beginPath(); g.moveTo(128, 128);
    g.lineTo(128 + Math.cos(a) * 128, 128 + Math.sin(a) * 128); g.stroke();
  }
  g.strokeStyle = 'rgba(255,46,136,.22)'; g.lineWidth = 5;
  g.beginPath(); g.arc(128, 128, 120, 0, 7); g.stroke();
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

/* ---------------------------------------------------------------------------
   City
   ------------------------------------------------------------------------ */
export class City {
  constructor(scene, seed = 1337) {
    this.scene = scene;
    this.seed = seed;
    const rng = mulberry32(seed);
    this.rng = rng;
    this.colliders = [];
    this.plaza = new Set(['9,9', '10,10', '8,11']);

    this._wet = 0;
    this._detail = 1;
    this._qstamp = 0;
    this._scratch = [];
    this._dummy = new THREE.Object3D();
    this._col = new THREE.Color();
    this._specBase = new THREE.Color(0x223038);
    this._specWet = new THREE.Color(0x8ab4c8);
    this._groundBase = new THREE.Color(0x141a22);

    this._ground();
    this._blocks(rng);

    /* ordem de construção preservada: o RNG é compartilhado e determinístico */
    this.infra = new Infrastructure(scene, rng, this.colliders);
    this.roads = new Roads(scene, rng);
    this.buildings = new Buildings(scene, rng, this.colliders, this.plaza);
    this.props = new Props(scene, rng, this.colliders);
    this.ocean = new Ocean(scene);

    this._landmarkPlaza(rng);
    this._roadDecals(rng);
    this._wetLayer(rng);
    this._points();
    this.rebuildIndex();

    this.stats = {
      blocks: GRID * GRID,
      colliders: this.colliders.length,
      decks: this.infra.decks.length,
      ramps: this.infra.ramps.length,
      puddles: this._puddleCount || 0,
      streaks: this._streakCount || 0,
      landmarks: this.landmarks.length,
      buildings: this.buildings.count || 0
    };
  }

  /* ---- asfalto base ---- */
  _ground() {
    const mat = new THREE.MeshPhongMaterial({ color: 0x141a22, shininess: 8, specular: 0x223038 });
    const ground = new THREE.Mesh(new THREE.PlaneGeometry(3400, 3400), mat);
    ground.rotation.x = -Math.PI / 2;
    ground.position.y = -0.02;
    ground.receiveShadow = true;
    this.scene.add(ground);
    this.ground = ground;
    this.groundMat = mat;
  }

  /* ---- calçadas + meio-fio por quarteirão ---- */
  _blocks(rng) {
    const d = this._dummy;
    const inner = CELL - ROAD;

    const curbGeo = new THREE.BoxGeometry(inner + 1.3, 0.18, inner + 1.3);
    const curbMat = new THREE.MeshLambertMaterial({ color: 0x1b242c });
    const curbs = new THREE.InstancedMesh(curbGeo, curbMat, GRID * GRID);

    const slabGeo = new THREE.BoxGeometry(inner, 0.3, inner);
    this.slabMat = new THREE.MeshLambertMaterial({ color: 0xffffff });
    const slabs = new THREE.InstancedMesh(slabGeo, this.slabMat, GRID * GRID);

    let i = 0;
    for (let bi = 0; bi < GRID; bi++) {
      for (let bj = 0; bj < GRID; bj++) {
        const x = -HALF + bi * CELL + CELL / 2;
        const z = -HALF + bj * CELL + CELL / 2;
        const park = this.plaza.has(bi + ',' + bj);
        const dist = districtOf(x, z);

        d.position.set(x, -0.02, z); d.rotation.set(0, 0, 0); d.scale.setScalar(1);
        d.updateMatrix(); curbs.setMatrixAt(i, d.matrix);

        d.position.set(x, 0, z); d.updateMatrix(); slabs.setMatrixAt(i, d.matrix);

        if (park) this._col.setHex(0x2a5e3a).multiplyScalar(0.9 + rng() * 0.18);
        else if (dist.id === 'pantano') this._col.setHex(0x24301f).multiplyScalar(0.8 + rng() * 0.3);
        else if (dist.id === 'aero') this._col.setHex(0x2a3038).multiplyScalar(0.85 + rng() * 0.25);
        else this._col.setHex(parseInt(dist.map.slice(1), 16)).multiplyScalar(0.5 + rng() * 0.22);
        slabs.setColorAt(i, this._col);
        i++;
      }
    }
    curbs.receiveShadow = true; curbs.frustumCulled = false;
    slabs.receiveShadow = true; slabs.frustumCulled = false;
    if (slabs.instanceColor) slabs.instanceColor.needsUpdate = true;
    this.scene.add(curbs, slabs);
    this.curbs = curbs;
    this.slabs = slabs;
  }

  /* ---- Praça da Maré: o marco de nascimento do jogador ---- */
  _landmarkPlaza(rng) {
    const fx = -HALF + 9.5 * CELL;
    const fz = -HALF + 9.5 * CELL;
    this._plazaCenter = { x: fx, z: fz };

    const paving = new THREE.Mesh(
      new THREE.CircleGeometry(19, 40),
      new THREE.MeshLambertMaterial({ map: pavingTexture(), color: 0xffffff })
    );
    paving.rotation.x = -Math.PI / 2;
    paving.position.set(fx, 0.16, fz);
    paving.receiveShadow = true;
    this.scene.add(paving);
    this.plazaPaving = paving;

    const basin = new THREE.Mesh(
      new THREE.CylinderGeometry(4, 4.4, 0.8, 20),
      new THREE.MeshLambertMaterial({ color: 0x3a4a56 })
    );
    basin.position.set(fx, 0.55, fz);
    basin.castShadow = basin.receiveShadow = true;
    this.scene.add(basin);

    this.fountainMat = new THREE.MeshPhongMaterial({ color: 0x19e3ff, emissive: 0x0a5a6a, shininess: 130, specular: 0xbdf5ff });
    const water = new THREE.Mesh(new THREE.CylinderGeometry(3.6, 3.6, 0.2, 20), this.fountainMat);
    water.position.set(fx, 0.92, fz);
    this.scene.add(water);
    this.fountainWater = water;

    const spire = new THREE.Mesh(
      new THREE.ConeGeometry(0.6, 3.4, 10),
      new THREE.MeshLambertMaterial({ color: 0xffb347, emissive: 0x6a4a10 })
    );
    spire.position.set(fx, 2.4, fz);
    spire.castShadow = true;
    this.scene.add(spire);

    this.plazaBeaconMat = new THREE.MeshBasicMaterial({ color: 0xff2e88 });
    const beacon = new THREE.Mesh(new THREE.SphereGeometry(0.32, 10, 8), this.plazaBeaconMat);
    beacon.position.set(fx, 4.3, fz);
    this.scene.add(beacon);

    /* bancos em anel — instanciados, com colisor baixo */
    const N = 8;
    const benchGeo = new THREE.BoxGeometry(2.6, 0.42, 0.7);
    const benches = new THREE.InstancedMesh(benchGeo, new THREE.MeshLambertMaterial({ color: 0x5b4a38 }), N);
    const d = this._dummy;
    for (let i = 0; i < N; i++) {
      const a = i / N * Math.PI * 2 + 0.2;
      const bx = fx + Math.cos(a) * 11.5;
      const bz = fz + Math.sin(a) * 11.5;
      d.position.set(bx, 0.36, bz);
      d.rotation.set(0, -a + Math.PI / 2, 0);
      d.scale.setScalar(1);
      d.updateMatrix();
      benches.setMatrixAt(i, d.matrix);
      this.colliders.push({ x: bx, z: bz, hx: 1.3, hz: 0.45, h: 0.55 });
    }
    benches.castShadow = true; benches.frustumCulled = false;
    this.scene.add(benches);
    this.plazaBenches = benches;

    this.colliders.push({ x: fx, z: fz, hx: 4.4, hz: 4.4, h: 1 });
  }

  /* ---- tampões e remendos: textura de asfalto sem custo de geometria ---- */
  _roadDecals(rng) {
    const N = 110;
    const geo = new THREE.CircleGeometry(0.62, 12);
    geo.rotateX(-Math.PI / 2);
    const mat = new THREE.MeshLambertMaterial({ map: manholeTexture(), transparent: true, opacity: 0.95 });
    const m = new THREE.InstancedMesh(geo, mat, N);
    const d = this._dummy;
    for (let i = 0; i < N; i++) {
      const along = -HALF + 24 + rng() * (HALF * 2 - 48);
      const line = lineAt(1 + Math.floor(rng() * (GRID - 1)));
      const off = (rng() - 0.5) * (ROAD - 5);
      const horiz = rng() < 0.5;
      d.position.set(horiz ? along : line + off, 0.028, horiz ? line + off : along);
      d.rotation.set(0, rng() * 6.28, 0);
      d.scale.setScalar(0.85 + rng() * 0.5);
      d.updateMatrix();
      m.setMatrixAt(i, d.matrix);
    }
    m.frustumCulled = false;
    m.renderOrder = 1;
    this.scene.add(m);
    this.manholes = m;
  }

  /* ---- camada molhada: poças + reflexo de néon esticado na via ---- */
  _wetLayer(rng) {
    const blob = blobTexture();
    const streak = streakTexture();
    const d = this._dummy;

    const puddles = [];
    for (let i = 1; i < GRID; i += 3) {
      const L = lineAt(i);
      for (let s = -HALF + 30; s < HALF - 30; s += 58) {
        if (rng() < 0.35) continue;
        const off = (rng() - 0.5) * (ROAD - 4);
        const horiz = rng() < 0.5;
        puddles.push({
          x: horiz ? s + rng() * 20 : L + off,
          z: horiz ? L + off : s + rng() * 20,
          sx: 4 + rng() * 7, sz: 3 + rng() * 6, rot: rng() * 6.28
        });
      }
    }
    this._puddleCount = puddles.length;
    const pGeo = new THREE.PlaneGeometry(1, 1); pGeo.rotateX(-Math.PI / 2);
    this.puddleMat = new THREE.MeshBasicMaterial({
      map: blob, transparent: true, opacity: 0, depthWrite: false,
      blending: THREE.AdditiveBlending, color: 0x6fb6d8
    });
    const pm = new THREE.InstancedMesh(pGeo, this.puddleMat, Math.max(1, puddles.length));
    puddles.forEach((p, i) => {
      d.position.set(p.x, 0.042, p.z);
      d.rotation.set(0, p.rot, 0);
      d.scale.set(p.sx, 1, p.sz);
      d.updateMatrix(); pm.setMatrixAt(i, d.matrix);
    });
    pm.count = puddles.length;
    pm.frustumCulled = false; pm.visible = false; pm.renderOrder = 2;
    this.scene.add(pm);
    this.puddles = pm;

    const streaks = [];
    for (let i = 1; i < GRID; i += 2) {
      for (let j = 1; j < GRID; j += 2) {
        const cx = lineAt(i), cz = lineAt(j);
        for (let k = 0; k < 2; k++) {
          const horiz = k === 0;
          const len = 9 + rng() * 13;
          const off = (rng() - 0.5) * (ROAD - 5);
          streaks.push({
            x: cx + (horiz ? (rng() - 0.5) * 40 : off),
            z: cz + (horiz ? off : (rng() - 0.5) * 40),
            len, w: 1.1 + rng() * 1.6,
            rot: horiz ? Math.PI / 2 : 0,
            color: NEON[Math.floor(rng() * NEON.length)]
          });
        }
      }
    }
    this._streakCount = streaks.length;
    const sGeo = new THREE.PlaneGeometry(1, 1); sGeo.rotateX(-Math.PI / 2);
    this.streakMat = new THREE.MeshBasicMaterial({
      map: streak, transparent: true, opacity: 0, depthWrite: false,
      blending: THREE.AdditiveBlending, color: 0xffffff
    });
    const sm = new THREE.InstancedMesh(sGeo, this.streakMat, Math.max(1, streaks.length));
    streaks.forEach((s, i) => {
      d.position.set(s.x, 0.048, s.z);
      d.rotation.set(0, s.rot, 0);
      d.scale.set(s.w, 1, s.len);
      d.updateMatrix(); sm.setMatrixAt(i, d.matrix);
      sm.setColorAt(i, this._col.setHex(s.color));
    });
    sm.count = streaks.length;
    sm.frustumCulled = false; sm.visible = false; sm.renderOrder = 3;
    if (sm.instanceColor) sm.instanceColor.needsUpdate = true;
    this.scene.add(sm);
    this.neonStreaks = sm;
  }

  /* ---- pontos nomeados e marcos ---- */
  _points() {
    const c = this._plazaCenter;
    this.spawn = { x: c.x + 9, z: c.z + 9 };
    this.carSpawn = { x: c.x + 13, z: c.z - 6, heading: Math.PI / 2 };
    this.hospital = { x: -HALF + 8.5 * CELL, z: -HALF + 11.5 * CELL + 10 };
    this.pierMarker = { x: WATER_X + 40, z: 40 };
    this.marina = { x: HALF + 60, z: 200 };
    this.bounds = { x0: -HALF - 8, x1: WATER_X + 120, z0: -HALF - 8, z1: HALF + 8 };

    this.points = {
      centro: { x: c.x + 9, z: c.z + 9 },
      baia: { x: HALF + 30, z: 40 },
      vila: { x: -520, z: 0 },
      porto: { x: 560, z: 420 },
      colinas: { x: -520, z: -520 },
      pantano: { x: -520, z: 400 },
      orbital: { x: 0, z: 690 },
      aero: { x: 0, z: 620 },
      marina: { x: this.marina.x, z: this.marina.z },
      pier: { x: this.pierMarker.x, z: this.pierMarker.z },
      hospital: { x: this.hospital.x, z: this.hospital.z }
    };

    this.landmarks = [
      { id: 'praca', name: 'Praça da Maré', icon: '⛲', x: c.x, z: c.z },
      { id: 'clinica', name: 'Clínica Coral', icon: '🏥', x: this.hospital.x, z: this.hospital.z },
      { id: 'marina', name: 'Marina Coral', icon: '⚓', x: this.marina.x, z: this.marina.z },
      { id: 'pier', name: 'Píer Aurora', icon: '🌅', x: this.pierMarker.x, z: this.pierMarker.z },
      { id: 'torre', name: 'Torre Garça', icon: '✈️', x: 260, z: 540 },
      { id: 'porto', name: 'Cais de Ferro', icon: '🏗️', x: 760, z: 420 },
      { id: 'orbital', name: 'Anel Orbital', icon: '🛣️', x: 0, z: 690 },
      { id: 'colinas', name: 'Mirante Verde-Ouro', icon: '🌴', x: -520, z: -520 },
      { id: 'pantano', name: 'Mangue Sereno', icon: '🌿', x: -520, z: 480 },
      { id: 'vila', name: 'Feira da Sombra', icon: '🏘️', x: -520, z: 0 }
    ];
  }

  /* ---------------------------------------------------------------------------
     Índice espacial — colisores e superfícies elevadas
     ------------------------------------------------------------------------ */
  rebuildIndex() {
    this._colGrid = new Map();
    for (const b of this.colliders) {
      const x0 = cellOf(b.x - b.hx), x1 = cellOf(b.x + b.hx);
      const z0 = cellOf(b.z - b.hz), z1 = cellOf(b.z + b.hz);
      for (let cx = x0; cx <= x1; cx++) {
        for (let cz = z0; cz <= z1; cz++) {
          const k = key(cx, cz);
          let list = this._colGrid.get(k);
          if (!list) { list = []; this._colGrid.set(k, list); }
          list.push(b);
        }
      }
    }

    this._rampGrid = new Map();
    this._deckGrid = new Map();
    const insert = (grid, r) => {
      const x0 = cellOf(r.x0), x1 = cellOf(r.x1);
      const z0 = cellOf(r.z0), z1 = cellOf(r.z1);
      for (let cx = x0; cx <= x1; cx++) {
        for (let cz = z0; cz <= z1; cz++) {
          const k = key(cx, cz);
          let list = grid.get(k);
          if (!list) { list = []; grid.set(k, list); }
          list.push(r);
        }
      }
    };
    for (const r of this.infra.ramps) insert(this._rampGrid, r);
    for (const dk of this.infra.decks) insert(this._deckGrid, dk);
    this._indexedDecks = this.infra.decks.length;
    this._indexedRamps = this.infra.ramps.length;
    this._indexedColliders = this.colliders.length;
  }

  /* Busca local de colisores. `out` é reutilizado: zero alocação por frame. */
  queryInto(x, z, r, out) {
    out.length = 0;
    if (this._indexedColliders !== this.colliders.length) this.rebuildIndex();
    const st = ++this._qstamp;
    const x0 = cellOf(x - r), x1 = cellOf(x + r);
    const z0 = cellOf(z - r), z1 = cellOf(z + r);
    for (let cx = x0; cx <= x1; cx++) {
      for (let cz = z0; cz <= z1; cz++) {
        const list = this._colGrid.get(key(cx, cz));
        if (!list) continue;
        for (let i = 0; i < list.length; i++) {
          const b = list[i];
          if (b._q === st) continue;
          b._q = st;
          out.push(b);
        }
      }
    }
    return out;
  }

  query(x, z, r = 6) { return this.queryInto(x, z, r, this._scratch); }

  /* ---------------------------------------------------------------------------
     Superfície
     ------------------------------------------------------------------------ */
  heightAt(x, z) {
    if (this._indexedDecks !== this.infra.decks.length ||
      this._indexedRamps !== this.infra.ramps.length) this.rebuildIndex();

    const k = key(cellOf(x), cellOf(z));

    const ramps = this._rampGrid.get(k);
    if (ramps) {
      for (let i = 0; i < ramps.length; i++) {
        const r = ramps[i];
        if (x > r.x0 && x < r.x1 && z > r.z0 && z < r.z1) {
          const t = r.axis === 'x' ? (x - r.x0) / (r.x1 - r.x0) : (z - r.z0) / (r.z1 - r.z0);
          return r.y0 + (r.y1 - r.y0) * t;
        }
      }
    }
    const decks = this._deckGrid.get(k);
    if (decks) {
      for (let i = 0; i < decks.length; i++) {
        const dk = decks[i];
        if (x > dk.x0 && x < dk.x1 && z > dk.z0 && z < dk.z1) return dk.y;
      }
    }

    const p = this.props.pier;
    if (x > p.x0 && x < p.x1 && z > p.z0 && z < p.z1) return p.y;

    if (inRunway(x, z)) return 0.05;

    if (x > HALF + 22) {
      if (x < HALF + 30) return 0.14;
      return Math.max(-1.6, 0.14 - (x - HALF - 24) * 0.045);
    }
    if (x > HALF + 8) return 0.15;
    if (Math.abs(x) > HALF || Math.abs(z) > HALF) return 0;
    if (inWaterBody(x, z)) return -1.2;

    const lx = (x + HALF) % CELL, lz = (z + HALF) % CELL;
    return (lx > ROAD / 2 && lx < CELL - ROAD / 2 && lz > ROAD / 2 && lz < CELL - ROAD / 2) ? 0.15 : 0;
  }

  inWater(x, z) {
    return (x > WATER_X || inWaterBody(x, z)) && this.heightAt(x, z) < -0.4;
  }

  /* Superfície unificada: útil para IA, áudio de passos e efeitos de impacto. */
  surfaceAt(x, z) {
    const y = this.heightAt(x, z);
    if (this.inWater(x, z)) return { y, kind: 'water', water: true };
    if (inRunway(x, z)) return { y, kind: 'runway', water: false };
    if (x > HALF + 22) return { y, kind: 'sand', water: false };
    if (y > 1.2) return { y, kind: 'deck', water: false };
    const lx = (x + HALF) % CELL, lz = (z + HALF) % CELL;
    const inside = lx > ROAD / 2 && lx < CELL - ROAD / 2 && lz > ROAD / 2 && lz < CELL - ROAD / 2;
    return { y, kind: inside ? 'sidewalk' : 'asphalt', water: false };
  }

  districtAt(x, z) { return districtOf(x, z).name; }
  districtInfo(x, z) { return districtOf(x, z); }
  get waterBodies() { return WATER_BODIES; }

  nearestLandmark(x, z) {
    let best = null, bd = Infinity;
    for (const l of this.landmarks) {
      const d = (l.x - x) * (l.x - x) + (l.z - z) * (l.z - z);
      if (d < bd) { bd = d; best = l; }
    }
    return best;
  }

  /* ---------------------------------------------------------------------------
     Qualidade
     ------------------------------------------------------------------------ */
  setDetail(level) {
    this._detail = level;
    if (this.buildings.setDetail) this.buildings.setDetail(level);
    if (this.manholes) this.manholes.visible = level > 0.5;
    if (this.plazaBenches) this.plazaBenches.visible = level > 0.25;
    if (this.plazaPaving) this.plazaPaving.visible = level > 0.25;
    if (this.puddles) this.puddles.visible = level > 0.5 && this._wet > 0.02;
    if (this.neonStreaks) this.neonStreaks.visible = level > 0.25 && this._wet > 0.02;
  }

  setQuality(tierName) {
    this.setDetail(tierName === 'low' ? 0.35 : tierName === 'med' ? 0.7 : 1);
  }

  /* ---------------------------------------------------------------------------
     Frame
     ------------------------------------------------------------------------ */
  update(t, night, dt, sunColor, wet) {
    const step = dt > 0 ? Math.min(dt, 0.1) : 0.016;
    const target = Math.max(0, Math.min(1, wet || 0));
    this._wet += (target - this._wet) * (1 - Math.exp(-1.7 * step));
    const w = this._wet;

    this.roads.update(t);
    this.buildings.update(t, night);
    this.props.update(night);
    this.ocean.update(step, sunColor);

    /* asfalto: brilho especular sobe, cor afunda, reflexo puxa a cor do céu */
    this.groundMat.shininess = 8 + w * 132;
    this.groundMat.specular.copy(this._specBase).lerp(this._specWet, w);
    if (sunColor) this.groundMat.specular.lerp(sunColor, w * 0.32);
    this.groundMat.color.copy(this._groundBase).multiplyScalar(1 - w * 0.42);
    this.slabMat.color.setScalar(1 - w * 0.3);

    const showWet = w > 0.02;
    if (this.puddles) {
      this.puddles.visible = showWet && this._detail > 0.5;
      this.puddleMat.opacity = w * 0.2;
    }
    if (this.neonStreaks) {
      this.neonStreaks.visible = showWet && this._detail > 0.25;
      this.streakMat.opacity = w * (0.3 + night * 0.55);
    }

    /* praça viva: água em ripple e baliza pulsando */
    if (this.fountainWater) {
      const s = 1 + Math.sin(t * 1.9) * 0.012;
      this.fountainWater.scale.set(s, 1, s);
      this.fountainMat.emissiveIntensity = 0.35 + night * 1.1 + Math.sin(t * 2.6) * 0.08;
    }
    if (this.plazaBeaconMat) {
      const pulse = 0.4 + 0.6 * Math.abs(Math.sin(t * 1.25));
      const k = pulse * (0.45 + night * 1.5);
      this.plazaBeaconMat.color.setRGB(1.9 * k, 0.22 * k, 0.62 * k);
    }
  }
}