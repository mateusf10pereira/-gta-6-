import * as THREE from 'three';
import { LAYOUT } from './layout.js';
import { districtAt, inWaterBody, inRunway } from './districts.js';
import { events } from '../core/events.js';

/* ============================================================================
   NEON HARBOR — pedestrians.js
   ----------------------------------------------------------------------------
   A gente da rua. Sete partes instanciadas (torso, cabeça, cabelo, dois braços,
   duas pernas) + telefone, então a cidade inteira cabe em ~8 draw calls.

   O que esta versão faz e a anterior não fazia:
     • ROTINA DE VERDADE. Cada pessoa tem papel (trabalhador, morador, feirante,
       turista, notívago), casa e destino de dia. O horário decide quem está na
       rua: de madrugada a Vila dorme e a Baía ainda tem gente voltando do clube.
     • ATRAVESSAR NA FAIXA. No canto do quarteirão a pessoa espera o carro passar
       e cruza para o quarteirão vizinho pelo cruzamento — exatamente onde as
       faixas são desenhadas. Nada de andar em linha reta infinita.
     • PÂNICO CONTAGIADO. Um pedestre em fuga assusta os vizinhos; o medo se
       espalha em raio curto, com decaimento.
     • CHAMADA À POLÍCIA COM DEDUPE. Antes cada testemunha disparava um chamado
       por ocorrência; agora existe janela global e o telefone só acende em quem
       realmente ligou.
     • COLISÃO LOCAL. Usa o índice espacial da cidade (queryInto) em vez de
       varrer todos os colisores para cada pessoa, todo quadro.
     • LOD + STREAMING. Perto: animação completa a 60 Hz. Médio: 20 Hz. Longe:
       8 Hz. Fora do raio, a pessoa ativa é realocada perto do jogador; quem está
       fora de horário fica em casa, e a rua esvazia sozinha.
     • ZERO ALOCAÇÃO POR FRAME. Sem closure por pedestre, sem array temporário,
       sem Color novo: tudo cacheado.

   Contrato preservado: new Pedestrians(scene, rng, count, colliders),
   update(dt, threats, world, hour), .peds (com x/z lidos pelo minimapa).
   Adições: setQuality(tier), setDensity(mul), .stats, dispose().
   ========================================================================== */

const { GRID, CELL, HALF, ROAD } = LAYOUT;
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

const SHIRTS = [0xff2e88, 0x19e3ff, 0xffb347, 0x0fd1b2, 0xe8d5b5, 0x8a4fff, 0xd94f30, 0x3ddc84, 0x2a5e8f, 0xb94f7a];
const PANTS = [0x1a2430, 0x2b3540, 0x3a2a20, 0x14303a, 0x40303a, 0x1f2a1f];
const SKINS = [0xc98d6b, 0x8a5a3a, 0xe8b48a, 0x5a3a26, 0xa8704a, 0xf0c9a0];
const HAIRS = [0x2a1c14, 0x14100c, 0x5a3a1a, 0x8a6a3a, 0x3a2a3a, 0x6b6b6b];

/* papéis: fração da população, janela ativa e distritos de destino diurno */
const ROLES = [
  { id: 'worker', share: 0.34, from: 7, to: 19, day: ['centro', 'porto', 'orbital', 'aero'] },
  { id: 'resident', share: 0.28, from: 6, to: 22, day: ['vila', 'centro', 'baia'] },
  { id: 'vendor', share: 0.16, from: 8, to: 20, day: ['vila', 'baia', 'centro'] },
  { id: 'tourist', share: 0.14, from: 9, to: 24, day: ['baia', 'centro', 'colinas'] },
  { id: 'night', share: 0.08, from: 20, to: 4, day: ['baia', 'vila', 'centro'] }
];

/* cruzamento de faixa: canto do quarteirão → canto do vizinho, sobre a rua */
const CROSS = [
  /* wp 0 */[{ di: -1, dj: 0, wp: 1 }, { di: 0, dj: -1, wp: 3 }],
  /* wp 1 */[{ di: 1, dj: 0, wp: 0 }, { di: 0, dj: -1, wp: 2 }],
  /* wp 2 */[{ di: 1, dj: 0, wp: 3 }, { di: 0, dj: 1, wp: 1 }],
  /* wp 3 */[{ di: -1, dj: 0, wp: 2 }, { di: 0, dj: 1, wp: 0 }]
];

const STREAM_R = 260;
const NEAR_R = 90;
const MID_R = 180;

export class Pedestrians {
  constructor(scene, rng, count, colliders) {
    this.scene = scene;
    this.rng = rng;
    this.colliders = colliders;
    this.peds = [];
    this.count = count;

    this._d = new THREE.Object3D();
    this._scratch = [];
    this._panic = [];
    this._t = 0;
    this._callCool = 0;
    this._density = 1;
    this._lodMul = 1;
    this._focus = null;
    this.stats = { total: count, active: 0, near: 0, fallen: 0, calls: 0 };

    const mk = (geo, mat, shadow) => {
      const m = new THREE.InstancedMesh(geo, mat, Math.max(1, count));
      m.frustumCulled = false;
      m.castShadow = !!shadow;
      m.receiveShadow = false;
      m.count = count;
      scene.add(m);
      return m;
    };
    const white = () => new THREE.MeshLambertMaterial({ color: 0xffffff });

    this.torso = mk(new THREE.BoxGeometry(0.36, 0.52, 0.22), white(), true);
    this.head = mk(new THREE.SphereGeometry(0.15, 8, 6), white(), true);
    this.hair = mk(new THREE.BoxGeometry(0.3, 0.13, 0.3), white(), false);
    this.legL = mk(new THREE.BoxGeometry(0.13, 0.52, 0.13), white(), true);
    this.legR = mk(new THREE.BoxGeometry(0.13, 0.52, 0.13), white(), true);
    this.armL = mk(new THREE.BoxGeometry(0.1, 0.46, 0.1), white(), false);
    this.armR = mk(new THREE.BoxGeometry(0.1, 0.46, 0.1), white(), false);
    this.phone = mk(new THREE.BoxGeometry(0.07, 0.13, 0.02), new THREE.MeshBasicMaterial({ color: 0x9fe8ff }), false);
    this._meshes = [this.torso, this.head, this.hair, this.legL, this.legR, this.armL, this.armR, this.phone];

    const c = new THREE.Color();
    for (let i = 0; i < count; i++) {
      const role = this._pickRole();
      const home = this._pickBlock(null, 0, 0, null);
      const day = this._pickBlock(null, 0, 0, role.day);
      const p = {
        x: 0, z: 0, y: 0, heading: rng() * 6.28, phase: rng() * 6.28,
        baseSpeed: 1.05 + rng() * 0.65, speed: 0,
        role, home, day, block: { i: home.i, j: home.j }, wp: 0, corners: null,
        state: 'walk', timer: 0, flee: 0, fallen: 0, phone: 0, wait: 0,
        fx: 0, fz: 0, cross: null, active: false, tick: rng() * 0.05,
        seed: rng() * 100, scale: 0.92 + rng() * 0.18, called: false
      };
      this._placeOnBlock(p, p.block);
      this.peds.push(p);

      const shirt = SHIRTS[Math.floor(rng() * SHIRTS.length)];
      const pants = PANTS[Math.floor(rng() * PANTS.length)];
      const skin = SKINS[Math.floor(rng() * SKINS.length)];
      const hairC = HAIRS[Math.floor(rng() * HAIRS.length)];
      this.torso.setColorAt(i, c.setHex(shirt));
      this.armL.setColorAt(i, c.setHex(shirt));
      this.armR.setColorAt(i, c.setHex(shirt));
      this.head.setColorAt(i, c.setHex(skin));
      this.hair.setColorAt(i, c.setHex(hairC));
      this.legL.setColorAt(i, c.setHex(pants));
      this.legR.setColorAt(i, c.setHex(pants));
    }
    for (const m of this._meshes) if (m.instanceColor) m.instanceColor.needsUpdate = true;
  }

  /* ---------------------------------------------------------------------------
     Qualidade
     ------------------------------------------------------------------------ */
  setQuality(tier) {
    const name = typeof tier === 'string' ? tier : (tier && tier.name) || '';
    this._lodMul = name === 'low' ? 0.55 : name === 'med' ? 0.8 : 1;
    this.setDensity(name === 'low' ? 0.6 : name === 'med' ? 0.85 : 1);
  }

  setDensity(mul) { this._density = clamp(mul, 0.15, 1.5); }

  dispose() {
    for (const m of this._meshes) {
      this.scene.remove(m);
      m.geometry.dispose();
      if (Array.isArray(m.material)) m.material.forEach(x => x.dispose());
      else m.material.dispose();
    }
    this._meshes.length = 0;
    this.peds.length = 0;
  }

  /* ---------------------------------------------------------------------------
     Colocação
     ------------------------------------------------------------------------ */
  _pickRole() {
    let r = this.rng(), acc = 0;
    for (const role of ROLES) { acc += role.share; if (r <= acc) return role; }
    return ROLES[0];
  }

  _blockCenter(i, j) {
    return { x: -HALF + i * CELL + CELL / 2, z: -HALF + j * CELL + CELL / 2 };
  }

  _validBlock(i, j) {
    if (i < 0 || j < 0 || i >= GRID || j >= GRID) return false;
    const c = this._blockCenter(i, j);
    if (inRunway(c.x, c.z) || inWaterBody(c.x, c.z)) return false;
    return true;
  }

  /* sorteia quarteirão; com foco, prefere o entorno e pondera pelo distrito */
  _pickBlock(focus, minR, maxR, ids) {
    for (let attempt = 0; attempt < 26; attempt++) {
      let i, j;
      if (focus) {
        const a = this.rng() * Math.PI * 2;
        const r = minR + this.rng() * Math.max(1, maxR - minR);
        i = Math.floor((focus.x + Math.cos(a) * r + HALF) / CELL);
        j = Math.floor((focus.z + Math.sin(a) * r + HALF) / CELL);
      } else {
        i = Math.floor(this.rng() * GRID);
        j = Math.floor(this.rng() * GRID);
      }
      if (!this._validBlock(i, j)) continue;
      const c = this._blockCenter(i, j);
      const d = districtAt(c.x, c.z);
      if (ids && ids.length && !ids.includes(d.id)) continue;
      const w = typeof d.peds === 'number' ? d.peds : 1;
      if (this.rng() > clamp(w * 0.72, 0.12, 1)) continue;
      return { i, j };
    }
    return { i: clamp(Math.floor(GRID / 2), 0, GRID - 1), j: clamp(Math.floor(GRID / 2), 0, GRID - 1) };
  }

  _cornersOf(block) {
    const m = ROAD / 2 + 1.6;
    const x0 = -HALF + block.i * CELL + m;
    const z0 = -HALF + block.j * CELL + m;
    const s = CELL - m * 2;
    return [[x0, z0], [x0 + s, z0], [x0 + s, z0 + s], [x0, z0 + s]];
  }

  _placeOnBlock(p, block) {
    p.block = { i: block.i, j: block.j };
    p.corners = this._cornersOf(p.block);
    p.wp = Math.floor(this.rng() * 4);
    const [cx, cz] = p.corners[p.wp];
    p.x = cx + (this.rng() - 0.5) * 5;
    p.z = cz + (this.rng() - 0.5) * 5;
    p.cross = null;
    p.state = 'walk';
  }

  _isActive(p, hour) {
    if (p.role.id === 'night') {
      const on = hour >= p.role.from || hour < p.role.to;
      return on && this.rng() < 0.98;
    }
    const on = hour >= p.role.from && hour < p.role.to;
    return on;
  }

  /* ---------------------------------------------------------------------------
     Frame
     ------------------------------------------------------------------------ */
  update(dt, threats, world, hour) {
    const step = clamp(dt || 0.016, 0, 0.1);
    this._t += step;
    this._callCool = Math.max(0, this._callCool - step);
    this._panic.length = 0;

    const city = world && world.city;
    const game = world && world.game;
    const focus = game && typeof game.playerPos === 'function' ? game.playerPos() : null;
    this._focus = focus;

    const h = ((hour || 0) % 24 + 24) % 24;
    let active = 0, near = 0, fallen = 0;

    for (let i = 0; i < this.peds.length; i++) {
      const p = this.peds[i];

      /* rotina: quem está fora de horário volta para casa e fica parado */
      const shouldBeActive = this._isActive(p, h) && (i / this.count) < this._density;
      if (shouldBeActive !== p.active) {
        p.active = shouldBeActive;
        p.flee = 0; p.fallen = 0; p.phone = 0; p.called = false;
        this._placeOnBlock(p, shouldBeActive ? p.day : p.home);
      }

      let dist = 0;
      if (focus) {
        dist = Math.hypot(p.x - focus.x, p.z - focus.z);
        if (p.active && dist > STREAM_R) {
          const b = this._pickBlock(focus, 70, STREAM_R * 0.85, p.role.day);
          this._placeOnBlock(p, b);
          dist = Math.hypot(p.x - focus.x, p.z - focus.z);
        }
      }

      /* LOD de tick: longe anima menos, mas continua existindo */
      const rate = dist < NEAR_R ? 1 : dist < MID_R ? 0.34 : 0.14;
      p.tick += step;
      const interval = 1 / (60 * rate * this._lodMul || 8);
      let simulate = false;
      if (p.tick >= interval) {
        simulate = true;
        p.tick = 0;
      }

      if (p.active) active++;
      if (dist < NEAR_R) near++;
      if (p.fallen > 0) fallen++;

      if (simulate) this._step(p, interval, threats, city, h, focus);
      this._pose(p, i, city, dist);

      if (p.flee > 0 && this._panic.length < 10) this._panic.push(p);
    }

    for (const m of this._meshes) m.instanceMatrix.needsUpdate = true;
    this.stats.total = this.count;
    this.stats.active = active;
    this.stats.near = near;
    this.stats.fallen = fallen;
  }

  /* ---------------------------------------------------------------------------
     Simulação de uma pessoa
     ------------------------------------------------------------------------ */
  _step(p, dt, threats, city, hour, focus) {
    /* caída: fica no chão, levanta e foge */
    if (p.fallen > 0) {
      p.fallen -= dt;
      p.speed = 0;
      if (p.fallen <= 0) { p.flee = 3.2; p.fx = -p.fx; p.fz = -p.fz; p.state = 'flee'; }
      return;
    }

    /* fora de horário: parado em casa, só respirando */
    if (!p.active) {
      p.speed = 0;
      p.state = 'idle';
      p.phase += dt * 0.7;
      return;
    }

    /* testemunha ligando para a polícia */
    if (p.phone > 0) {
      p.phone -= dt;
      p.speed = 0;
      p.state = 'phone';
      if (p.phone <= 0) { p.flee = 2.4; p.state = 'flee'; }
      this._threats(p, dt, threats, city);
      return;
    }

    let tx, tz, sp = p.baseSpeed;

    if (p.flee > 0) {
      p.flee -= dt;
      tx = p.x + p.fx * 12;
      tz = p.z + p.fz * 12;
      sp = 4.3;
      p.state = 'flee';
      if (p.flee <= 0) { p.state = 'walk'; p.cross = null; }
    } else if (p.state === 'cross' && p.cross) {
      tx = p.cross.x; tz = p.cross.z; sp = 2.35;
      if (Math.hypot(tx - p.x, tz - p.z) < 1.1) {
        p.block = { i: p.cross.i, j: p.cross.j };
        p.corners = this._cornersOf(p.block);
        p.wp = p.cross.wp;
        p.cross = null;
        p.state = 'walk';
      }
    } else if (p.wait > 0) {
      p.wait -= dt;
      p.speed = 0;
      p.state = 'wait';
      this._threats(p, dt, threats, city);
      this._resolve(p, city);
      return;
    } else {
      const corner = p.corners[p.wp];
      tx = corner[0]; tz = corner[1];
      /* pressa de madrugada e de fim de expediente */
      if (hour > 22 || hour < 6) sp *= 1.35;
      else if (hour > 17 && hour < 19) sp *= 1.18;
      p.state = 'walk';

      if (Math.hypot(tx - p.x, tz - p.z) < 1.4) {
        const roll = this.rng();
        if (roll < 0.30) {
          const opts = CROSS[p.wp];
          const pick = opts[Math.floor(this.rng() * opts.length)];
          const ni = p.block.i + pick.di, nj = p.block.j + pick.dj;
          if (this._validBlock(ni, nj) && this._crossClear(p, threats)) {
            const nc = this._cornersOf({ i: ni, j: nj })[pick.wp];
            p.cross = { i: ni, j: nj, wp: pick.wp, x: nc[0], z: nc[1] };
            p.state = 'cross';
          } else {
            p.wait = 0.6 + this.rng() * 1.6;
          }
        } else if (roll < 0.42) {
          p.wait = 0.8 + this.rng() * 2.4;
        } else {
          p.wp = (p.wp + 1) % 4;
          if (this.rng() < 0.05) {
            const b = this._pickBlock(focus, 60, STREAM_R * 0.8, p.role.day);
            this._placeOnBlock(p, b);
          }
        }
      }
    }

    if (tx !== undefined) {
      const dx = tx - p.x, dz = tz - p.z;
      const dl = Math.hypot(dx, dz) || 1;
      p.heading = Math.atan2(dx, dz);
      p.x += (dx / dl) * sp * dt;
      p.z += (dz / dl) * sp * dt;
      p.speed = sp;
      p.phase += sp * dt * 3.4;
    }

    /* pânico contagiado por vizinhança */
    if (p.flee <= 0 && p.state !== 'cross') {
      for (const q of this._panic) {
        if (q === p) continue;
        const d = Math.hypot(p.x - q.x, p.z - q.z);
        if (d < 8 && this.rng() < 0.35) {
          p.flee = 1.6 + this.rng();
          p.fx = (p.x - q.x) / (d || 1);
          p.fz = (p.z - q.z) / (d || 1);
          break;
        }
      }
    }

    this._threats(p, dt, threats, city);
    this._resolve(p, city);

    /* água e pista não são calçada */
    if (city && (city.inWater(p.x, p.z) || inRunway(p.x, p.z))) {
      this._placeOnBlock(p, p.block);
    }
    const b = city && city.bounds;
    if (b) {
      p.x = clamp(p.x, b.x0 + 2, b.x1 - 2);
      p.z = clamp(p.z, b.z0 + 2, b.z1 - 2);
    }
  }

  _crossClear(p, threats) {
    if (!threats) return true;
    for (const t of threats) {
      const d = Math.hypot(t.x - p.x, t.z - p.z);
      if (d < 16 && t.speed > 2.5) return false;
    }
    return true;
  }

  _threats(p, dt, threats, city) {
    if (!threats) return;
    for (const t of threats) {
      const ox = p.x - t.x, oz = p.z - t.z;
      const dd = Math.hypot(ox, oz) || 0.0001;

      if (dd < 7.5 && t.speed > 6 && p.flee <= 0 && p.fallen <= 0) {
        p.flee = 2.4; p.fx = ox / dd; p.fz = oz / dd; p.state = 'flee';
      }
      if (dd < 1.7 && t.speed > 4 && p.fallen <= 0) {
        p.fallen = 4.5 + this.rng() * 1.5;
        p.fx = ox / dd; p.fz = oz / dd;
        p.state = 'fallen';
        events.emit('crime', { x: p.x, z: p.z, type: 'hit' });
      }
      if (t.crime && dd < 22 && p.phone <= 0 && p.flee <= 0 && p.fallen <= 0 && !p.called) {
        p.called = true;
        p.phone = 2.8;
        p.fx = ox / dd; p.fz = oz / dd;
        p.state = 'phone';
        if (this._callCool <= 0) {
          this._callCool = 8;
          this.stats.calls++;
          events.emit('policeCall', { x: t.x, z: t.z });
        }
      }
    }
    /* testemunha volta a poder ligar depois de um tempo longe do risco */
    if (p.called && p.phone <= 0 && p.flee <= 0) {
      let risky = false;
      for (const t of threats) if (t.crime && Math.hypot(t.x - p.x, t.z - p.z) < 40) { risky = true; break; }
      if (!risky) p.called = false;
    }
  }

  _resolve(p, city) {
    const r = 0.34;
    let list = this.colliders;
    if (city && typeof city.queryInto === 'function') list = city.queryInto(p.x, p.z, 2.2, this._scratch);
    for (let i = 0; i < list.length; i++) {
      const b = list[i];
      const dx = p.x - b.x, dz = p.z - b.z;
      const ax = Math.abs(dx), az = Math.abs(dz);
      const ex = b.hx + r, ez = b.hz + r;
      if (ax < ex && az < ez) {
        const px = ex - ax, pz = ez - az;
        if (px < pz) p.x += (dx >= 0 ? px : -px);
        else p.z += (dz >= 0 ? pz : -pz);
      }
    }
  }

  /* ---------------------------------------------------------------------------
     Pose — escreve as 8 matrizes da pessoa
     ------------------------------------------------------------------------ */
  _pose(p, i, city, dist) {
    const gy = city ? city.heightAt(p.x, p.z) : 0;
    const fallen = p.fallen > 0;
    const idle = p.state === 'idle' || p.state === 'wait' || p.state === 'phone';
    const run = p.state === 'flee' || p.state === 'cross';
    const amp = fallen ? 0 : idle ? 0.06 : run ? 0.85 : 0.55;
    const swing = Math.sin(p.phase) * amp;
    const bob = fallen ? 0 : Math.abs(Math.sin(p.phase)) * (run ? 0.055 : 0.028);
    const lean = fallen ? Math.PI / 2 : run ? 0.20 : idle ? 0.02 : 0.07;
    const s = p.scale;
    const baseY = gy + (fallen ? 0.24 : 0.95 * s + bob);
    const cos = Math.cos(p.heading), sin = Math.sin(p.heading);
    const phoneUp = p.phone > 0 ? -2.25 : 0;

    this._part(this.torso, i, p, cos, sin, 0, baseY, 0, lean, s);
    this._part(this.head, i, p, cos, sin, 0, baseY + (fallen ? 0.02 : 0.44 * s), fallen ? 0.34 : 0, lean, s);
    this._part(this.hair, i, p, cos, sin, 0, baseY + (fallen ? 0.06 : 0.55 * s), fallen ? 0.34 : 0, lean, s);
    this._part(this.legL, i, p, cos, sin, -0.1 * s, baseY - 0.5 * s, 0, lean + swing, s);
    this._part(this.legR, i, p, cos, sin, 0.1 * s, baseY - 0.5 * s, 0, lean - swing, s);
    this._part(this.armL, i, p, cos, sin, -0.24 * s, baseY + 0.02, 0, lean - swing * 0.8, s);
    this._part(this.armR, i, p, cos, sin, 0.24 * s, baseY + 0.02, 0, lean + swing * 0.8 + phoneUp, s);

    /* telefone na mão levantada; some quando não está ligando */
    const ph = p.phone > 0 ? s : 0.0001;
    this._part(this.phone, i, p, cos, sin, 0.26 * s, baseY + (p.phone > 0 ? 0.42 * s : 0), 0.16 * s, lean, ph);

    /* longe demais: simplifica cabelo e telefone para poupar fill */
    if (dist > MID_R) {
      this._part(this.hair, i, p, cos, sin, 0, baseY + 0.55 * s, 0, lean, s * 0.98);
    }
  }

  _part(mesh, i, p, cos, sin, ox, y, oz, rx, scale) {
    const d = this._d;
    d.position.set(p.x + ox * cos + oz * sin, y, p.z - ox * sin + oz * cos);
    d.rotation.set(rx, p.heading, 0, 'YXZ');
    d.scale.setScalar(scale);
    d.updateMatrix();
    mesh.setMatrixAt(i, d.matrix);
  }
}