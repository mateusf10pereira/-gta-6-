import { Vehicle } from '../vehicles/vehicle.js';
import { TRAFFIC_MIX, PAINTS } from '../content/vehicles.js';
import { LAYOUT, lineAt, DIRS, rightOf, LANE, RING, RING_Y, RING_W } from './layout.js';
import { districtAt, inRunway } from './districts.js';
import { clamp } from '../core/physics.js';
import { events } from '../core/events.js';

/* ============================================================================
   NEON HARBOR — traffic.js
   ----------------------------------------------------------------------------
   O trânsito que faz a cidade parecer acordada.

   Correções estruturais desta versão:
     • ITERAÇÃO SEGURA. O laço percorría this.cars com for..of enquanto fazia
       splice() e spawn() lá dentro — pulava carros e processava o recém-criado
       no mesmo quadro. Agora percorre de trás para frente e recicla em lote.
     • VIZINHANÇA ESPACIAL. A checagem de "carro à frente" e a colisão varriam
       a frota inteira para cada carro (O(n²)), e ainda faziam
       cars.concat(playerVehicle) POR CARRO POR QUADRO — 26 arrays novos a cada
       frame. Agora existe um hash de células reutilizado, zero alocação.
     • DETERMINISMO. O cooldown da buzina usava Math.random() e furava a seed
       da cidade; agora usa o mesmo RNG do mundo.
     • RECUPERAÇÃO DE TRAVAMENTO. Carro preso em geometria tenta desvio, depois
       refaz a rota, depois é reciclado. Antes ele ficava lá para sempre.

   Comportamento novo:
     • LIMITE POR DISTRITO. Cruzeiro respeita districtAt().speedLimit — a Vila
       anda devagar, a Orbital voa.
     • TROCA DE FAIXA. Bloqueado por mais de 1,6 s, o motorista procura espaço
       no lado livre, desloca lateralmente e depois volta ao eixo.
     • CEDER À SIRENE. Viatura com sirene ligada faz o trânsito abrir e frear.
     • DUAS FAIXAS NO ANEL. Os carros da Orbital circulam em raios distintos,
       com velocidades próprias, em vez de um comboio sobreposto.

   Contrato preservado: new Traffic(world, spawner, count), .cars, .ring,
   .spawner, .t, update(dt, playerVehicle, playerOnFoot), spawn(), nearest(),
   take(), release().
   Adições: setDensity(n), all(), .stats.
   ========================================================================== */

const { GRID, HALF, CELL } = LAYOUT;
const Q = 26;                                     /* célula do hash de vizinhança */
const gkey = (cx, cz) => (cx + 512) * 1024 + (cz + 512);
const RECYCLE_R = 520;

export class Traffic {
  constructor(world, spawner, count) {
    this.world = world;
    this.spawner = spawner;
    this.cars = [];
    this.ring = [];
    this.t = 0;

    this._grid = new Map();
    this._near = [];
    this._sirens = [];
    this._focus = { x: world.city.spawn.x, z: world.city.spawn.z };
    this._allCache = [];
    this._allDirty = true;
    this._target = Math.max(0, count | 0);

    this.stats = { cars: 0, ring: 0, moving: 0, stopped: 0, recycled: 0, yielding: 0 };

    for (let i = 0; i < this._target; i++) this.spawn(false);

    /* Orbital: duas faixas concêntricas, velocidades distintas */
    const rng = world.city.rng;
    for (let i = 0; i < 6; i++) {
      const v = new Vehicle(i % 3 === 0 ? 'vela' : 'corvina', 0, 0, 0, PAINTS[i % PAINTS.length]);
      v.ai = null;
      v.ringT = i / 6;
      v.ringLane = (i % 2 ? 1 : -1) * (RING_W * 0.24);
      v.ringSpeed = 15 + rng() * 9;
      v.drift = 0;
      v.steerVis = 0;
      spawner.add(v);
      this.ring.push(v);
    }
    this._placeRing(0);
    this._allDirty = true;
  }

  /* ---------------------------------------------------------------------------
     Densidade adaptativa — o governor de qualidade pode chamar
     ------------------------------------------------------------------------ */
  setDensity(n) {
    const want = clamp(n | 0, 0, 60);
    this._target = want;
    while (this.cars.length > want) {
      const v = this.cars.pop();
      this._detach(v);
    }
    while (this.cars.length < want) this.spawn(true);
    this._allDirty = true;
  }

  /* ---------------------------------------------------------------------------
     Spawn
     ------------------------------------------------------------------------ */
  spawn(nearPlayer = true) {
    const rng = this.world.city.rng;
    const city = this.world.city;
    let x = 0, z = 0, dirI = 0, ok = false;

    for (let attempt = 0; attempt < 24 && !ok; attempt++) {
      dirI = Math.floor(rng() * 4);
      const d = DIRS[dirI];
      const lineI = 1 + Math.floor(rng() * (GRID - 1));
      let along;
      if (nearPlayer && attempt < 16) {
        const axis = d.x !== 0 ? this._focus.x : this._focus.z;
        const sign = rng() < 0.5 ? -1 : 1;
        along = axis + sign * (140 + rng() * 260);
        if (along < -HALF + 24 || along > HALF - 24) continue;
      } else {
        along = -HALF + 24 + rng() * (HALF * 2 - 48);
      }
      const r = rightOf(d);
      if (d.x !== 0) { x = along; z = lineAt(lineI) + r.z * LANE; }
      else { x = lineAt(lineI) + r.x * LANE; z = along; }
      if (inRunway(x, z) || city.inWater(x, z)) continue;
      ok = true;
    }
    if (!ok) return null;

    const d = DIRS[dirI];
    const id = TRAFFIC_MIX[Math.floor(rng() * TRAFFIC_MIX.length)];
    const color = id === 'taxi' ? 0xffd23f : PAINTS[Math.floor(rng() * PAINTS.length)];
    const v = new Vehicle(id, x, z, Math.atan2(d.x, d.z), color);
    const limit = districtAt(x, z).speedLimit || 14;
    v.ai = {
      dirI, path: [], blocked: 0, stuck: 0,
      cruise: Math.min(limit, 9 + rng() * 5),
      nudge: 0, nudgeT: 0, yield: 0
    };
    this._extendPath(v, true);
    if (!this.spawner.add(v)) return null;
    this.cars.push(v);
    this._allDirty = true;
    return v;
  }

  _detach(v) {
    if (v.slot >= 0) this.spawner.remove(v);
    v.ai = null;
    this._allDirty = true;
  }

  /* ---------------------------------------------------------------------------
     Rotas
     ------------------------------------------------------------------------ */
  _nodeAhead(v) {
    const d = DIRS[v.ai.dirI];
    let ni = Math.round((v.pos.x + HALF) / CELL);
    let nj = Math.round((v.pos.z + HALF) / CELL);
    if (d.x > 0) ni = Math.floor((v.pos.x + HALF) / CELL) + 1;
    if (d.x < 0) ni = Math.ceil((v.pos.x + HALF) / CELL) - 1;
    if (d.z > 0) nj = Math.floor((v.pos.z + HALF) / CELL) + 1;
    if (d.z < 0) nj = Math.ceil((v.pos.z + HALF) / CELL) - 1;
    return { i: clamp(ni, 0, GRID), j: clamp(nj, 0, GRID) };
  }

  _extendPath(v, first = false) {
    const ai = v.ai;
    if (!ai) return;
    const d = DIRS[ai.dirI], r = rightOf(d);
    const node = this._nodeAhead(v);
    const cx = lineAt(node.i), cz = lineAt(node.j);
    const rng = this.world.city.rng;
    const roll = rng();
    let nd = ai.dirI;

    const blocked = this.world.city.roads.blocked.has(node.i + ',' + node.j);
    if (blocked) nd = (ai.dirI + (rng() < 0.5 ? 1 : 3)) % 4;
    else if (roll > 0.55) nd = (ai.dirI + (roll > 0.8 ? 3 : 1)) % 4;

    const d2 = DIRS[nd], r2 = rightOf(d2);
    const inX = cx + r.x * LANE, inZ = cz + r.z * LANE;

    if (nd === ai.dirI) {
      ai.path.push({ x: inX + d.x * 4, z: inZ + d.z * 4, turn: false });
      ai.path.push({ x: inX + d.x * 30, z: inZ + d.z * 30, turn: false });
    } else {
      const p1x = inX - d.x * 7, p1z = inZ - d.z * 7;
      const outX = cx + r2.x * LANE, outZ = cz + r2.z * LANE;
      const p2x = outX + d2.x * 7, p2z = outZ + d2.z * 7;
      const qx = d.x !== 0 ? outX : inX;
      const qz = d.z !== 0 ? outZ : inZ;
      for (let s = 1; s <= 5; s++) {
        const t = s / 5, a = (1 - t) * (1 - t), b = 2 * (1 - t) * t, c = t * t;
        ai.path.push({ x: a * p1x + b * qx + c * p2x, z: a * p1z + b * qz + c * p2z, turn: true });
      }
      ai.path.push({ x: outX + d2.x * 26, z: outZ + d2.z * 26, turn: false });
      ai.nextDir = nd;
    }
    ai.node = node;
    if (first) ai.path.unshift({ x: v.pos.x, z: v.pos.z, turn: false });
  }

  /* ---------------------------------------------------------------------------
     Vizinhança — hash reutilizado, zero alocação por quadro
     ------------------------------------------------------------------------ */
  _rebuildGrid(playerVehicle) {
    for (const arr of this._grid.values()) arr.length = 0;
    const put = v => {
      const k = gkey(Math.floor(v.pos.x / Q), Math.floor(v.pos.z / Q));
      let a = this._grid.get(k);
      if (!a) { a = []; this._grid.set(k, a); }
      a.push(v);
    };
    for (let i = 0; i < this.cars.length; i++) put(this.cars[i]);
    if (playerVehicle) put(playerVehicle);
  }

  _collect(v) {
    const near = this._near;
    near.length = 0;
    const cx = Math.floor(v.pos.x / Q), cz = Math.floor(v.pos.z / Q);
    for (let i = -1; i <= 1; i++) {
      for (let j = -1; j <= 1; j++) {
        const a = this._grid.get(gkey(cx + i, cz + j));
        if (!a) continue;
        for (let k = 0; k < a.length; k++) {
          const o = a[k];
          if (o !== v && o.slot >= 0) near.push(o);
        }
      }
    }
    return near;
  }

  _scanSirens() {
    const s = this._sirens;
    s.length = 0;
    const list = this.spawner.list;
    for (let i = 0; i < list.length; i++) if (list[i].siren) s.push(list[i]);
  }

  /* ---------------------------------------------------------------------------
     Frame
     ------------------------------------------------------------------------ */
  update(dt, playerVehicle, playerOnFoot) {
    const step = clamp(dt, 0, 0.1);
    this.t += step;
    const roads = this.world.city.roads;
    const city = this.world.city;

    const p = playerVehicle ? playerVehicle.pos : playerOnFoot;
    if (p) { this._focus.x = p.x; this._focus.z = p.z; }

    this._rebuildGrid(playerVehicle);
    this._scanSirens();

    let moving = 0, stopped = 0, yielding = 0, recycle = 0;

    /* de trás para frente: splice não pula ninguém e o spawn fica para o fim */
    for (let i = this.cars.length - 1; i >= 0; i--) {
      const v = this.cars[i];
      const ai = v.ai;
      if (!ai) { this.cars.splice(i, 1); this._detach(v); continue; }

      /* saiu do mundo ou caiu na água: recicla */
      const b = city.bounds;
      const out = v.pos.x < b.x0 + 1 || v.pos.x > b.x1 - 1 || v.pos.z < b.z0 + 1 || v.pos.z > b.z1 - 1;
      if (out || city.inWater(v.pos.x, v.pos.z)) {
        this.cars.splice(i, 1); this._detach(v); recycle++; continue;
      }
      /* longe do jogador: devolve a vaga para o pool perto de onde ele está */
      if (p && Math.hypot(v.pos.x - p.x, v.pos.z - p.z) > RECYCLE_R) {
        this.cars.splice(i, 1); this._detach(v); recycle++; continue;
      }

      this._drive(v, step, roads, playerOnFoot);

      if (Math.abs(v.speed) > 1) moving++; else stopped++;
      if (ai.yield > 0) yielding++;
    }

    for (let i = 0; i < recycle; i++) this.spawn(true);
    if (recycle) { this.stats.recycled += recycle; this._allDirty = true; }

    this._placeRing(step);

    this.stats.cars = this.cars.length;
    this.stats.ring = this.ring.length;
    this.stats.moving = moving;
    this.stats.stopped = stopped;
    this.stats.yielding = yielding;
  }

  /* ---------------------------------------------------------------------------
     Direção de um veículo
     ------------------------------------------------------------------------ */
  _drive(v, dt, roads, playerOnFoot) {
    const ai = v.ai;
    const rng = this.world.city.rng;
    if (!ai.path.length) this._extendPath(v);
    if (!ai.path.length) return;

    const target = ai.path[0];
    const r = rightOf(DIRS[ai.dirI]);

    /* desvio lateral temporário (troca de faixa / abrir para a sirene) */
    ai.nudgeT = Math.max(0, ai.nudgeT - dt);
    if (ai.nudgeT <= 0) ai.nudge += (0 - ai.nudge) * (1 - Math.exp(-3 * dt));
    const tx = target.x + r.x * ai.nudge;
    const tz = target.z + r.z * ai.nudge;

    const dx = tx - v.pos.x, dz = tz - v.pos.z;
    const dist = Math.hypot(dx, dz);
    if (dist < 2.2) {
      ai.path.shift();
      if (ai.nextDir !== undefined && !target.turn) {
        ai.dirI = ai.nextDir;
        ai.nextDir = undefined;
        const lim = districtAt(v.pos.x, v.pos.z).speedLimit || 14;
        ai.cruise = Math.min(lim, ai.cruise);
      }
      if (ai.path.length < 2) this._extendPath(v);
      return;
    }

    const desired = Math.atan2(dx, dz);
    const diff = ((desired - v.heading + Math.PI * 3) % (Math.PI * 2)) - Math.PI;
    const steer = clamp(-diff * 2.2, -1, 1);
    let targetSpeed = target.turn ? 7 : ai.cruise;

    /* semáforo */
    const node = ai.node;
    if (node) {
      const d = DIRS[ai.dirI];
      const toNode = (lineAt(node.i) - v.pos.x) * d.x + (lineAt(node.j) - v.pos.z) * d.z;
      if (toNode > 4 && toNode < 28) {
        const st = roads.lightFor(node.i, node.j, d.z !== 0 ? 'z' : 'x', this.t);
        if (st === 'r' || (st === 'y' && toNode > 10)) {
          targetSpeed = Math.min(targetSpeed, Math.max(0, (toNode - 11) * 0.9));
        }
      }
    }

    const fx = Math.sin(v.heading), fz = Math.cos(v.heading);
    const near = this._collect(v);
    let blocker = null, blockGap = 99;

    for (let k = 0; k < near.length; k++) {
      const o = near[k];
      const ox = o.pos.x - v.pos.x, oz = o.pos.z - v.pos.z;
      const ahead = ox * fx + oz * fz;
      if (ahead <= 0 || ahead > 15) continue;
      const lat = Math.abs(ox * fz - oz * fx);
      if (lat > 2.7) continue;
      targetSpeed = Math.min(targetSpeed, Math.max(0, (ahead - 5.5) * 1.1));
      if (ahead < blockGap) { blockGap = ahead; blocker = o; }
    }

    /* pedestre na frente: para */
    if (playerOnFoot) {
      const ox = playerOnFoot.x - v.pos.x, oz = playerOnFoot.z - v.pos.z;
      const ahead = ox * fx + oz * fz;
      if (ahead > 0 && ahead < 11 && Math.abs(ox * fz - oz * fx) < 2.6) targetSpeed = 0;
    }

    /* sirene: encosta e reduz */
    ai.yield = Math.max(0, ai.yield - dt);
    for (let k = 0; k < this._sirens.length; k++) {
      const s = this._sirens[k];
      const ox = s.pos.x - v.pos.x, oz = s.pos.z - v.pos.z;
      const dd = Math.hypot(ox, oz);
      if (dd > 30) continue;
      targetSpeed = Math.min(targetSpeed, dd < 14 ? 1.5 : 5);
      ai.yield = 0.6;
      if (ai.nudgeT <= 0) {
        const side = (ox * fz - oz * fx) > 0 ? -1 : 1;
        ai.nudge = side * LANE * 0.8;
        ai.nudgeT = 1.6;
      }
      break;
    }

    /* troca de faixa quando o bloqueio persiste */
    ai.blocked = (Math.abs(v.speed) < 1.2 && targetSpeed < 1.5) ? ai.blocked + dt : 0;
    if (ai.cruise > 1 && blocker && ai.blocked > 1.6 && ai.nudgeT <= 0 && !target.turn) {
      const side = rng() < 0.5 ? 1 : -1;
      const px = v.pos.x + r.x * side * LANE * 0.9;
      const pz = v.pos.z + r.z * side * LANE * 0.9;
      let clear = true;
      for (let k = 0; k < near.length; k++) {
        const o = near[k];
        if (Math.hypot(o.pos.x - px, o.pos.z - pz) < 6) { clear = false; break; }
      }
      if (clear) { ai.nudge = side * LANE * 0.85; ai.nudgeT = 3.2; ai.blocked = 0; }
    }

    /* travamento real: quer andar e não consegue */
    if (ai.cruise > 1 && Math.abs(v.speed) < 0.6 && targetSpeed > 1.5) ai.stuck += dt;
    else ai.stuck = Math.max(0, ai.stuck - dt * 2);
    if (ai.stuck > 6 && ai.nudgeT <= 0) { ai.nudge = (rng() < 0.5 ? 1 : -1) * LANE * 0.9; ai.nudgeT = 2.4; ai.stuck = 3; }
    if (ai.stuck > 14) { ai.path.length = 0; ai.nextDir = undefined; this._extendPath(v, true); ai.stuck = 4; }
    if (ai.stuck > 26) { v.pos.x = this._focus.x + 400; ai.stuck = 0; }

    const throttle = v.speed < targetSpeed - 0.5 ? 0.7 : 0;
    const brake = v.speed > targetSpeed + 1 ? 0.8 : 0;
    v.step({ throttle, brake, steer, handbrake: false }, dt, this.world);

    /* buzina */
    v.honkCool -= dt;
    if (ai.cruise > 1 && ai.blocked > 3 && v.honkCool <= 0) {
      ai.blocked = 0;
      v.honkCool = 6 + rng() * 6;
      events.emit('honk', { x: v.pos.x, z: v.pos.z });
    }

    /* colisão com vizinhos — o jogador é resolvido em main.js */
    for (let k = 0; k < near.length; k++) {
      const o = near[k];
      if (o.isPlayer || o.ai === null) continue;
      const ddx = v.pos.x - o.pos.x, ddz = v.pos.z - o.pos.z;
      const dd = Math.hypot(ddx, ddz);
      if (dd >= 3 || dd <= 0.01) continue;
      const push = (3 - dd) * 0.5;
      const nx = ddx / dd, nz = ddz / dd;
      v.pos.x += nx * push; v.pos.z += nz * push;
      o.pos.x -= nx * push; o.pos.z -= nz * push;
      v.speed *= 0.7; o.speed *= 0.7;
    }
  }

  /* ---------------------------------------------------------------------------
     Orbital — duas faixas concêntricas
     ------------------------------------------------------------------------ */
  _placeRing(dt) {
    for (let i = 0; i < this.ring.length; i++) {
      const v = this.ring[i];
      const r = RING + v.ringLane;
      const per = r * 8;
      v.ringT = (v.ringT + (dt * v.ringSpeed) / per) % 1;
      const s = v.ringT * per;
      let x, z, h;
      if (s < r * 2) { x = -r + s; z = -r; h = Math.PI / 2; }
      else if (s < r * 4) { x = r; z = -r + (s - r * 2); h = 0; }
      else if (s < r * 6) { x = r - (s - r * 4); z = r; h = -Math.PI / 2; }
      else { x = -r; z = r - (s - r * 6); h = Math.PI; }
      v.pos.set(x, RING_Y + 0.25, z);
      v.heading = h;
      v.speed = v.ringSpeed;
      v.vel.set(Math.sin(h) * v.ringSpeed, 0, Math.cos(h) * v.ringSpeed);
      v.wheelSpin += v.ringSpeed * dt / 0.34;
      v.rpm = clamp(v.ringSpeed / v.cat.top, 0, 1) * 0.8;
      v.brakeLight = false;
      v.drift = 0;
    }
  }

  /* ---------------------------------------------------------------------------
     Interação
     ------------------------------------------------------------------------ */
  nearest(x, z, maxDist) {
    let best = null, bd = maxDist;
    for (let i = 0; i < this.cars.length; i++) {
      const v = this.cars[i];
      if (Math.abs(v.speed) > 18) continue;
      const d = Math.hypot(v.pos.x - x, v.pos.z - z);
      if (d < bd) { bd = d; best = v; }
    }
    return best;
  }

  take(v) {
    const i = this.cars.indexOf(v);
    if (i >= 0) this.cars.splice(i, 1);
    v.ai = null;
    this._allDirty = true;
    return v;
  }

  release(v, dirI = 0) {
    const lim = districtAt(v.pos.x, v.pos.z).speedLimit || 14;
    v.ai = {
      dirI, path: [], blocked: 0, stuck: 0,
      cruise: Math.min(lim, 10), nudge: 0, nudgeT: 0, yield: 0
    };
    v.isPlayer = false;
    this._extendPath(v, true);
    if (this.cars.indexOf(v) < 0) this.cars.push(v);
    this._allDirty = true;
  }

  /* lista combinada para render/colisão — cacheada, sem concat por quadro */
  all() {
    if (this._allDirty) {
      this._allCache.length = 0;
      for (let i = 0; i < this.cars.length; i++) this._allCache.push(this.cars[i]);
      for (let i = 0; i < this.ring.length; i++) this._allCache.push(this.ring[i]);
      this._allDirty = false;
    }
    return this._allCache;
  }
}