import { events } from '../core/events.js';
import { LAYOUT, lineAt, DIRS, rightOf, LANE, mulberry32 } from './layout.js';
import { districtAt, inRunway } from './districts.js';
import { Vehicle } from '../vehicles/vehicle.js';
import { PAINTS } from '../content/vehicles.js';

/* ============================================================================
   NEON HARBOR — dynamicEvents.js
   ----------------------------------------------------------------------------
   O mundo reage sozinho. Este sistema planta situações vivas ao redor do
   jogador e as acompanha até resolverem ou expirarem:

     • delivery  — entrega em duas etapas (coleta → destino), paga por distância
     • accident  — dois carros parados bloqueiam um cruzamento; tráfego desvia
     • race      — comboio de corridas de rua; bônus se você colar neles
     • robbery   — ladrão em fuga, polícia despachada, carga recuperável
     • chase     — perseguição policial ativa na área

   Contrato preservado: new DynamicEvents(world, traffic, police, notes),
   update(dt, playerPos, game), .icons (lido pelo minimapa/mapa), .active.

   Novidades: RNG próprio (não consome o RNG da geração da cidade), pesos e
   cooldown por tipo, limpeza à prova de despawn do tráfego, eventos de barramento
   para áudio/debug, e API force()/clear() para o cockpit de desenvolvimento.
   ========================================================================== */

const { GRID, CELL, HALF } = LAYOUT;
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

const TYPES = {
  delivery: { icon: '📦', weight: 0.28, ttl: 80, cool: 34 },
  accident: { icon: '⚠️', weight: 0.22, ttl: 36, cool: 46 },
  race: { icon: '🏁', weight: 0.20, ttl: 48, cool: 52 },
  robbery: { icon: '💰', weight: 0.15, ttl: 42, cool: 58 },
  chase: { icon: '🚔', weight: 0.15, ttl: 42, cool: 58 }
};
const TYPE_KEYS = Object.keys(TYPES);

export class DynamicEvents {
  constructor(world, traffic, police, notes) {
    this.world = world;
    this.traffic = traffic;
    this.police = police;
    this.notes = notes;

    this.active = [];
    this.icons = [];
    this.maxActive = 3;
    this.stats = { spawned: 0, completed: 0, expired: 0 };

    this._id = 0;
    this._timer = 8;
    this._cool = {};
    /* RNG próprio: eventos não deslocam a seed que gerou a cidade */
    this.rng = mulberry32(((world.city && world.city.seed) || 1337) ^ 0x9e3779b9);
  }

  /* ---------------------------------------------------------------------------
     Frame
     ------------------------------------------------------------------------ */
  update(dt, playerPos, game) {
    for (const k of TYPE_KEYS) this._cool[k] = Math.max(0, (this._cool[k] || 0) - dt);

    this._timer -= dt;
    if (this._timer <= 0 && this.active.length < this.maxActive) {
      this._timer = 22 + this.rng() * 18;
      this.spawn(playerPos, game);
    }

    this.icons.length = 0;

    for (let i = this.active.length - 1; i >= 0; i--) {
      const e = this.active[i];
      e.age += dt;
      e.t -= dt;

      /* longe demais do jogador: encerra sem alarde */
      const d = Math.hypot(e.x - playerPos.x, e.z - playerPos.z);
      if (d > 760) { this._finish(e, 'far'); continue; }

      switch (e.type) {
        case 'delivery': this._tickDelivery(e, dt, playerPos, game); break;
        case 'accident': this._tickAccident(e, dt, playerPos); break;
        case 'race': this._tickRace(e, dt, playerPos, game); break;
        case 'robbery':
        case 'chase': this._tickPursuit(e, dt, playerPos, game); break;
      }

      if (e.done) { this._finish(e, e.reason || 'done'); continue; }
      if (e.t <= 0) { this._finish(e, 'expired'); continue; }

      this.icons.push({
        id: e.id, type: e.type, x: e.x, z: e.z,
        icon: e.icon, label: e.label, district: e.district
      });
    }
  }

  /* ---------------------------------------------------------------------------
     Spawn
     ------------------------------------------------------------------------ */
  spawn(p, game) {
    const type = this._pickType();
    if (!type) return null;
    return this.force(type, p, game);
  }

  /* API pública para o cockpit de debug e, futuramente, missões */
  force(type, p, game) {
    const def = TYPES[type];
    if (!def) return null;
    const e = {
      id: ++this._id, type, icon: def.icon,
      x: p.x, z: p.z, t: def.ttl, age: 0,
      cars: [], done: false, reason: null,
      district: districtAt(p.x, p.z).name
    };
    this._cool[type] = def.cool + this.rng() * 20;

    switch (type) {
      case 'delivery': this._setupDelivery(e, p); break;
      case 'accident': this._setupAccident(e, p); break;
      case 'race': this._setupRace(e, p); break;
      case 'robbery': this._setupPursuit(e, p, true); break;
      case 'chase': this._setupPursuit(e, p, false); break;
    }

    this.active.push(e);
    this.stats.spawned++;
    events.emit('dynamicEvent', { type, x: e.x, z: e.z, district: e.district, id: e.id });
    return e;
  }

  clear() {
    for (let i = this.active.length - 1; i >= 0; i--) this._finish(this.active[i], 'clear');
    this.icons.length = 0;
  }

  setMaxActive(n) { this.maxActive = clamp(n | 0, 0, 8); }

  _pickType() {
    const open = TYPE_KEYS.filter(k => (this._cool[k] || 0) <= 0);
    if (!open.length) return null;
    let total = 0;
    for (const k of open) total += TYPES[k].weight;
    let r = this.rng() * total;
    for (const k of open) { r -= TYPES[k].weight; if (r <= 0) return k; }
    return open[open.length - 1];
  }

  /* ---------------------------------------------------------------------------
     Entrega: coleta → destino, paga por distância
     ------------------------------------------------------------------------ */
  _setupDelivery(e, p) {
    const pickup = this._roadPointNear(p.x, p.z, 90, 200);
    const drop = this._roadPointNear(pickup.x, pickup.z, 180, 340);
    e.stage = 0;
    e.pickup = pickup;
    e.drop = drop;
    e.x = pickup.x; e.z = pickup.z;
    const dist = Math.hypot(drop.x - pickup.x, drop.z - pickup.z);
    e.reward = Math.round(70 + dist * 0.45);
    e.label = 'Coleta';
    this.notes.push(`📦 Entrega disponível: +$${e.reward}. Pegue a carga de carro.`, 'info', 5200);
  }

  _tickDelivery(e, dt, p, game) {
    const target = e.stage === 0 ? e.pickup : e.drop;
    e.x = target.x; e.z = target.z;
    e.icon = e.stage === 0 ? '📦' : '🎯';
    e.label = e.stage === 0 ? 'Coleta' : 'Destino';
    if (game.mode !== 'car') return;
    if (Math.hypot(p.x - target.x, p.z - target.z) > 6.5) return;

    if (e.stage === 0) {
      e.stage = 1;
      e.t = Math.max(e.t, 45);
      this.notes.push('📦 Carga no porta-malas. Leve ao destino marcado.', 'info', 4200);
      events.emit('deliveryPickup', { x: e.x, z: e.z, id: e.id });
    } else {
      game.addMoney(e.reward);
      this.notes.push(`+$${e.reward} — entrega concluída!`, 'ok', 4200);
      events.emit('reward', { amount: e.reward, source: 'delivery' });
      e.done = true; e.reason = 'completed';
    }
  }

  /* ---------------------------------------------------------------------------
     Acidente: bloqueia o cruzamento e planta dois carros parados
     ------------------------------------------------------------------------ */
  _setupAccident(e, p) {
    const node = this._nodeNear(p.x, p.z, 160);
    e.node = node.i + ',' + node.j;
    e.x = lineAt(node.i); e.z = lineAt(node.j);
    this.world.city.roads.blocked.add(e.node);

    /* carros parados no meio do quarteirão, antes do cruzamento */
    for (let k = 0; k < 2; k++) {
      const dirI = (node.i + node.j + k) % 4;
      const d = DIRS[dirI], r = rightOf(d);
      const back = 18 + k * 9;
      const x = e.x - d.x * back + r.x * LANE + (k ? 1.6 : -1.6);
      const z = e.z - d.z * back + r.z * LANE + (k ? -1.6 : 1.6);
      const v = this._parkedCar(x, z, Math.atan2(d.x, d.z), dirI);
      if (v) e.cars.push(v);
    }
    e.honk = 2 + this.rng() * 3;
    this.notes.push(`⚠️ Acidente em ${e.district} — cruzamento bloqueado.`, 'warn', 4600);
    events.emit('crash', { x: e.x, z: e.z, intensity: 0.35, vehicle: null });
  }

  _tickAccident(e, dt, p) {
    this.world.city.roads.blocked.add(e.node);
    e.honk -= dt;
    if (e.honk <= 0) {
      e.honk = 4 + this.rng() * 5;
      if (Math.hypot(p.x - e.x, p.z - e.z) < 70) events.emit('honk', { x: e.x, z: e.z });
    }
  }

  /* ---------------------------------------------------------------------------
     Corrida de rua: comboio rápido; bônus por colar neles
     ------------------------------------------------------------------------ */
  _setupRace(e, p) {
    const start = this._roadPointNear(p.x, p.z, 110, 240);
    const d = DIRS[start.dirI];
    e.cars = [];
    const ids = ['vela', 'cavala', 'libelula'];
    for (let k = 0; k < 3; k++) {
      const x = start.x - d.x * k * 9;
      const z = start.z - d.z * k * 9;
      const v = this._movingCar(ids[k % ids.length], x, z, start.dirI, 20 + this.rng() * 7);
      if (v) e.cars.push(v);
    }
    e.joinTime = 0;
    e.joined = false;
    e.x = start.x; e.z = start.z;
    this.notes.push(`🏁 Corrida de rua em ${e.district}. Cole neles para um bônus.`, 'info', 4600);
  }

  _tickRace(e, dt, p, game) {
    const live = e.cars.filter(v => v.slot >= 0);
    if (!live.length) { e.done = true; e.reason = 'expired'; return; }
    const lead = live[0];
    e.x = lead.pos.x; e.z = lead.pos.z;

    if (game.mode === 'car' && !e.joined) {
      let near = false;
      for (const v of live) {
        if (Math.hypot(p.x - v.pos.x, p.z - v.pos.z) < 20) { near = true; break; }
      }
      if (near) e.joinTime += dt;
      if (e.joinTime > 6) {
        e.joined = true;
        const bonus = 120;
        game.addMoney(bonus);
        this.notes.push(`+$${bonus} — você entrou na corrida!`, 'ok', 4200);
        events.emit('reward', { amount: bonus, source: 'race' });
      }
    }
  }

  /* ---------------------------------------------------------------------------
     Roubo / perseguição: fugitivo + polícia; carga recuperável
     ------------------------------------------------------------------------ */
  _setupPursuit(e, p, isRobbery) {
    const start = this._roadPointNear(p.x, p.z, 120, 260);
    const thief = this._movingCar(isRobbery ? 'cavala' : 'vela', start.x, start.z, start.dirI, 23 + this.rng() * 6);
    if (thief) e.cars.push(thief);
    e.thief = thief;
    e.x = start.x; e.z = start.z;
    e.recover = 0;
    this.police.dispatch(start.x, start.z);
    this.notes.push(
      isRobbery ? `💰 Roubo em andamento em ${e.district} — a polícia foi acionada.`
        : `🚔 Perseguição policial em ${e.district}.`,
      'warn', 4600
    );
  }

  _tickPursuit(e, dt, p, game) {
    const thief = e.thief;
    if (thief && thief.slot >= 0) { e.x = thief.pos.x; e.z = thief.pos.z; }
    else if (this.police.car) { e.x = this.police.car.pos.x; e.z = this.police.car.pos.z; }

    if (game.mode === 'car' && thief && thief.slot >= 0) {
      const d = Math.hypot(p.x - thief.pos.x, p.z - thief.pos.z);
      const speed = Math.abs(game.playerCar ? game.playerCar.speed : 0);
      if (d < 5.5 && speed > 3) e.recover += dt; else e.recover = Math.max(0, e.recover - dt);
      if (e.recover > 1.6) {
        const reward = e.type === 'robbery' ? 200 : 140;
        game.addMoney(reward);
        this.notes.push(`+$${reward} — carga recuperada!`, 'ok', 4200);
        events.emit('reward', { amount: reward, source: e.type });
        e.done = true; e.reason = 'completed';
      }
    }
  }

  /* ---------------------------------------------------------------------------
     Helpers de mundo
     ------------------------------------------------------------------------ */
  _valid(x, z) {
    const c = this.world.city;
    const b = c.bounds;
    if (x < b.x0 + 12 || x > b.x1 - 12 || z < b.z0 + 12 || z > b.z1 - 12) return false;
    if (inRunway(x, z)) return false;
    if (c.inWater(x, z)) return false;
    return c.heightAt(x, z) > -0.3;
  }

  _roadPointNear(cx, cz, minR, maxR) {
    for (let attempt = 0; attempt < 28; attempt++) {
      const a = this.rng() * Math.PI * 2;
      const r = minR + this.rng() * (maxR - minR);
      const px = cx + Math.cos(a) * r;
      const pz = cz + Math.sin(a) * r;
      const horiz = this.rng() < 0.5;
      const dirI = horiz ? (this.rng() < 0.5 ? 1 : 3) : (this.rng() < 0.5 ? 0 : 2);
      const d = DIRS[dirI], rr = rightOf(d);
      let x, z;
      if (horiz) {
        const j = clamp(Math.round((pz + HALF) / CELL), 1, GRID - 1);
        x = clamp(px, -HALF + 24, HALF - 24);
        z = lineAt(j) + rr.z * LANE;
      } else {
        const i = clamp(Math.round((px + HALF) / CELL), 1, GRID - 1);
        x = lineAt(i) + rr.x * LANE;
        z = clamp(pz, -HALF + 24, HALF - 24);
      }
      if (this._valid(x, z)) return { x, z, dirI };
    }
    const s = this.world.city.spawn;
    return { x: s.x, z: s.z, dirI: 1 };
  }

  _nodeNear(cx, cz, radius) {
    for (let attempt = 0; attempt < 20; attempt++) {
      const a = this.rng() * Math.PI * 2;
      const r = this.rng() * radius;
      const i = clamp(Math.round((cx + Math.cos(a) * r + HALF) / CELL), 1, GRID - 1);
      const j = clamp(Math.round((cz + Math.sin(a) * r + HALF) / CELL), 1, GRID - 1);
      const x = lineAt(i), z = lineAt(j);
      if (inRunway(x, z)) continue;
      const key = i + ',' + j;
      if (this.world.city.roads.blocked.has(key)) continue;
      if (this.active.some(e => e.node === key)) continue;
      return { i, j };
    }
    return { i: clamp(Math.round((cx + HALF) / CELL), 1, GRID - 1), j: clamp(Math.round((cz + HALF) / CELL), 1, GRID - 1) };
  }

  _movingCar(id, x, z, dirI, cruise) {
    const color = PAINTS[Math.floor(this.rng() * PAINTS.length)];
    const v = new Vehicle(id, x, z, Math.atan2(DIRS[dirI].x, DIRS[dirI].z), color);
    if (!this.traffic.spawner.add(v)) return null;
    this.traffic.release(v, dirI);
    v.ai.cruise = cruise;
    return v;
  }

  _parkedCar(x, z, heading, dirI) {
    const id = this.rng() < 0.5 ? 'corvina' : 'tainha';
    const color = PAINTS[Math.floor(this.rng() * PAINTS.length)];
    const v = new Vehicle(id, x, z, heading, color);
    if (!this.traffic.spawner.add(v)) return null;
    this.traffic.release(v, dirI);
    v.ai.cruise = 0;
    v.speed = 0;
    return v;
  }

  /* ---------------------------------------------------------------------------
     Encerramento e limpeza — à prova de despawn já feito pelo tráfego
     ------------------------------------------------------------------------ */
  _finish(e, reason) {
    if (e.type === 'accident' && e.node) this.world.city.roads.blocked.delete(e.node);
    for (const v of e.cars) this._removeCar(v);
    e.cars.length = 0;

    const idx = this.active.indexOf(e);
    if (idx >= 0) this.active.splice(idx, 1);

    if (reason === 'completed') this.stats.completed++;
    else if (reason !== 'clear') this.stats.expired++;

    events.emit('dynamicEventEnd', { type: e.type, id: e.id, reason });
  }

  _removeCar(v) {
    if (!v) return;
    if (v.slot >= 0) this.traffic.spawner.remove(v);
    const idx = this.traffic.cars.indexOf(v);
    if (idx >= 0) this.traffic.cars.splice(idx, 1);
  }
}