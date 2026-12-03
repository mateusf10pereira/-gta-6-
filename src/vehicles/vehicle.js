import * as THREE from 'three';
import { CATALOG } from '../content/vehicles.js';
import { stepVehicle } from './vehiclePhysics.js';
import { events } from '../core/events.js';

/* ============================================================================
   NEON HARBOR — vehicle.js
   ----------------------------------------------------------------------------
   O modelo completo de um veículo. Antes era um saco de campos numéricos que a
   física escrevia e o renderizador lia. Agora é a fonte de verdade do estado:
   especificação viva, dano por zona, pneus, vidros, luzes, combustível, nitro,
   ocupantes e telemetria.

   A decisão de arquitetura que faz tudo isso funcionar SEM tocar na física:
   `this.cat` deixa de ser o registro compartilhado do catálogo e passa a ser
   uma CÓPIA POR INSTÂNCIA, recalculada a partir de (base + upgrades − danos).
   Como vehiclePhysics e boatPhysics já leem v.cat.top / accel / grip / steer,
   um motor avariado, um pneu furado ou um upgrade de garagem passam a mudar a
   direção do carro no mesmo instante — sem uma linha nova na física.

   O segundo truque: `health` virou accessor. A física continua escrevendo
   `v.health -= x` como sempre, e o setter intercepta a queda, distribui o dano
   nas zonas, marca deformação e emite evento. O dano que já existia ganhou
   consequências sem precisar ser reescrito.

   Contrato preservado: new Vehicle(id, x, z, heading, color), .cat, .pos, .vel,
   .heading, .speed, .health, .color, .pitch, .roll, .wheelSpin, .steerVis,
   .drift, .rpm, .brakeLight, .isPlayer, .slot, .body, .ai, .honkCool,
   step(input, dt, world), get kmh(), forward(out).

   Adições: applyDamage(), burstTire(), breakGlass(), honk(), setSiren(),
   toggleHeadlights(), setPaint(), applyUpgrade(), refuel(), useNitro(),
   enter()/exit(), reset(), toJSON()/Vehicle.from(), e telemetria.
   ========================================================================== */

const TAU = Math.PI * 2;
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const ZERO_INPUT = { throttle: 0, brake: 0, steer: 0, handbrake: false };

/* especificação de emergência: o jogo nunca quebra por um id inexistente */
const FALLBACK = {
  name: 'Corvina S', cls: 'Sedan', body: 'sedan',
  top: 38, accel: 9, brake: 20, grip: 6.5, driftGrip: 2, steer: 2, color: 0xb8c4cc
};
const SPEC_KEYS = ['top', 'accel', 'brake', 'grip', 'driftGrip', 'steer'];
const UPGRADE_MAX = 3;

function wheelCountOf(body) {
  if (body === 'boat' || body === 'jet') return 0;
  if (body === 'moto') return 2;
  if (body === 'truck' || body === 'bus') return 6;
  return 4;
}
function seatCountOf(body) {
  if (body === 'moto' || body === 'jet') return 2;
  if (body === 'bus') return 12;
  if (body === 'boat') return 4;
  if (body === 'truck') return 2;
  return 4;
}

let warnedIds = null;

export class Vehicle {
  constructor(id, x, z, heading, color) {
    const base = CATALOG[id] || CATALOG.corvina || FALLBACK;
    if (!CATALOG[id]) {
      if (!warnedIds) warnedIds = new Set();
      if (!warnedIds.has(id)) {
        warnedIds.add(id);
        events.emit('notify', { text: `Veículo "${id}" não existe no catálogo — usando Corvina S.`, type: 'warn' });
      }
    }

    this.id = CATALOG[id] ? id : 'corvina';
    this.base = base;
    /* CÓPIA por instância: upgrades e avarias não contaminam o catálogo global */
    this.cat = Object.assign({}, base);
    this.body = base.body;

    /* ---- cinematica (campos que a física escreve) ---- */
    this.pos = new THREE.Vector3(x, 0, z);
    this.vel = new THREE.Vector3();
    this.heading = heading || 0;
    this.speed = 0;
    this.pitch = 0;
    this.roll = 0;
    this.wheelSpin = 0;
    this.steerVis = 0;
    this.drift = 0;
    this.rpm = 0;
    this.brakeLight = false;

    /* ---- identidade / render ---- */
    this.color = color !== undefined && color !== null ? color : base.color;
    this.paint = this.color;
    this.paintDirty = false;
    this.wheelStyle = 0;
    this.spoiler = this.body === 'sport';
    this.suspension = 0;
    this.slot = -1;
    this.isPlayer = false;
    this.ai = null;
    this.honkCool = 0;

    /* ---- integridade ---- */
    this._health = 100;
    this.damage = { body: 0, engine: 0, glass: 0, frame: 0 };
    this.deform = 0;
    this.destroyed = false;
    this.glass = 1;
    const nw = wheelCountOf(this.body);
    this.tires = [];
    for (let i = 0; i < nw; i++) this.tires.push({ pressure: 1, burst: false, wear: 0 });

    /* ---- trem de força ---- */
    this.engineOn = true;
    this.gear = 1;
    this.temperature = 0.35;
    this.fuel = 1;
    this.fuelEnabled = false;
    this.fuelRate = 0.0022;
    this.nitro = 1;
    this.nitroActive = false;
    this.powerMul = 1;

    /* ---- luzes e sinalização ---- */
    this.headlightsAuto = true;
    this.headlights = false;
    this.highBeam = false;
    this.hazard = false;
    this.siren = false;
    this.sirenPhase = 0;
    this.hornT = 0;
    this.reverseLight = false;
    this.interiorLight = false;

    /* ---- ocupação ---- */
    this.seatCount = seatCountOf(this.body);
    this.occupants = new Array(this.seatCount).fill(null);
    this.seat = -1;

    /* ---- upgrades ---- */
    this.upgrades = { engine: 0, brakes: 0, tires: 0, suspension: 0, nitro: 0 };

    /* ---- estado dinâmico / telemetria ---- */
    this.airborne = false;
    this.grounded = true;
    this.rolled = false;
    this.skidTime = 0;
    this.airTime = 0;
    this.odo = 0;
    this.tripTime = 0;
    this.topSpeed = 0;
    this.jumps = 0;
    this.crashes = 0;
    this.lastImpact = 0;

    this._lastY = this.pos.y;
    this._vy = 0;
    this._specDirty = false;
    this._specCool = 0;
    this._clock = 0;
    this._tmp = new THREE.Vector3();

    this.recomputeSpec();
  }

  /* ---------------------------------------------------------------------------
     Saúde como accessor: a física escreve `v.health -= x` e o dano ganha
     consequências automaticamente, sem precisar reescrever vehiclePhysics.
     ------------------------------------------------------------------------ */
  get health() { return this._health; }
  set health(v) {
    const next = clamp(Number.isFinite(v) ? v : 0, 0, 100);
    const drop = this._health - next;
    this._health = next;
    if (drop > 0.05) this._registerDamage(drop);
    if (next > 0 && this.destroyed) { this.destroyed = false; events.emit('vehicleRevived', { vehicle: this }); }
  }

  _registerDamage(amount) {
    this.crashes++;
    this.lastImpact = amount;
    const k = clamp(amount / 45, 0, 1);

    this.damage.body = clamp(this.damage.body + k * 0.9, 0, 1);
    this.damage.frame = clamp(this.damage.frame + k * 0.45, 0, 1);
    if (amount > 6) this.damage.engine = clamp(this.damage.engine + k * 0.55, 0, 1);
    if (amount > 4) this.damage.glass = clamp(this.damage.glass + k * 0.8, 0, 1);
    this.deform = clamp(this.damage.body * 0.7 + this.damage.frame * 0.3, 0, 1);

    /* impacto forte estoura pneu do lado atingido e trinca o vidro */
    if (amount > 12 && this.tires.length) {
      const i = Math.floor(Math.random() * this.tires.length);
      this.tires[i].pressure = clamp(this.tires[i].pressure - k * 0.8, 0, 1);
      if (this.tires[i].pressure <= 0.08 && !this.tires[i].burst) this.burstTire(i);
    }
    if (this.damage.glass >= 0.999 && this.glass > 0) this.breakGlass();

    this._specDirty = true;
    events.emit('vehicleDamage', { vehicle: this, amount, deform: this.deform });

    if (this._health <= 0 && !this.destroyed) {
      this.destroyed = true;
      this.engineOn = false;
      events.emit('vehicleDestroyed', { vehicle: this, x: this.pos.x, z: this.pos.z });
    }
  }

  applyDamage(amount, kind = 'impact') {
    if (!(amount > 0)) return this;
    if (kind === 'glass') { this.breakGlass(); return this; }
    if (kind === 'engine') {
      this.damage.engine = clamp(this.damage.engine + amount / 60, 0, 1);
      this._specDirty = true;
    }
    this.health = this._health - amount;
    return this;
  }

  repair(amount = 100) {
    this._health = clamp(this._health + amount, 0, 100);
    const k = clamp(amount / 100, 0, 1);
    this.damage.body = clamp(this.damage.body - k, 0, 1);
    this.damage.frame = clamp(this.damage.frame - k, 0, 1);
    this.damage.engine = clamp(this.damage.engine - k, 0, 1);
    this.damage.glass = clamp(this.damage.glass - k, 0, 1);
    this.deform = clamp(this.damage.body * 0.7 + this.damage.frame * 0.3, 0, 1);
    if (this.damage.glass < 0.5) this.glass = 1;
    for (const t of this.tires) { t.pressure = 1; t.burst = false; }
    this.destroyed = false;
    this.engineOn = true;
    this.recomputeSpec();
    events.emit('vehicleRepaired', { vehicle: this });
    return this;
  }

  burstTire(i) {
    const t = this.tires[i];
    if (!t || t.burst) return;
    t.burst = true;
    t.pressure = 0;
    this._specDirty = true;
    events.emit('tireBurst', { vehicle: this, index: i, x: this.pos.x, z: this.pos.z });
  }

  breakGlass() {
    if (this.glass <= 0) return;
    this.glass = 0;
    this.damage.glass = 1;
    events.emit('glassBreak', { vehicle: this, x: this.pos.x, z: this.pos.z });
  }

  /* ---------------------------------------------------------------------------
     Especificação viva: base + upgrades − avarias.
     A física lê v.cat, então isto muda a direção do carro imediatamente.
     ------------------------------------------------------------------------ */
  recomputeSpec() {
    const b = this.base, u = this.upgrades, c = this.cat;
    for (const k of SPEC_KEYS) c[k] = b[k];
    c.name = b.name; c.cls = b.cls; c.body = b.body; c.color = b.color;

    c.accel = b.accel * (1 + 0.13 * u.engine);
    c.top = b.top * (1 + 0.065 * u.engine);
    c.brake = b.brake * (1 + 0.16 * u.brakes);
    c.grip = b.grip * (1 + 0.11 * u.tires);
    c.driftGrip = b.driftGrip * (1 + 0.07 * u.tires);
    c.steer = b.steer * (1 + 0.05 * u.suspension);

    /* motor avariado perde fôlego; chassi torto perde aderência */
    const eng = 1 - this.damage.engine * 0.55;
    c.accel *= eng;
    c.top *= 1 - this.damage.engine * 0.32;
    c.grip *= 1 - this.damage.frame * 0.28;
    c.steer *= 1 - this.damage.frame * 0.22;

    /* pneus: pressão média e estouro pesam muito */
    if (this.tires.length) {
      let sum = 0, burst = 0;
      for (const t of this.tires) { sum += t.pressure; if (t.burst) burst++; }
      const avg = sum / this.tires.length;
      c.grip *= 0.45 + avg * 0.55;
      c.top *= 1 - burst * 0.14;
      c.steer *= 1 - burst * 0.10;
      this.steerPull = burst ? (burst % 2 ? 0.16 : -0.16) * burst : 0;
    } else {
      this.steerPull = 0;
    }

    if (this.destroyed) { c.accel = 0; c.top = 0; }
    this.powerMul = this.engineOn && this.fuel > 0 ? eng : 0;
    this._specDirty = false;
    return this;
  }

  applyUpgrade(key, level) {
    if (!(key in this.upgrades)) return false;
    const next = clamp(level | 0, 0, UPGRADE_MAX);
    if (next === this.upgrades[key]) return false;
    this.upgrades[key] = next;
    if (key === 'suspension') this.suspension = next;
    if (key === 'nitro') this.nitro = 1;
    this.recomputeSpec();
    events.emit('vehicleUpgrade', { vehicle: this, key, level: next });
    return true;
  }

  setPaint(hex) {
    if (this.paint === hex) return this;
    this.paint = hex;
    this.color = hex;
    this.paintDirty = true;
    events.emit('vehiclePaint', { vehicle: this, color: hex });
    return this;
  }

  /* ---------------------------------------------------------------------------
     Sinalização
     ------------------------------------------------------------------------ */
  honk(duration = 0.32) {
    if (this.honkCool > 0) return false;
    this.hornT = duration;
    this.honkCool = 0.35;
    events.emit('honk', { x: this.pos.x, z: this.pos.z, vehicle: this });
    return true;
  }

  setSiren(on) {
    const next = !!on;
    if (this.siren === next) return this;
    this.siren = next;
    if (next) this.headlights = true;
    events.emit('siren', { vehicle: this, on: next, x: this.pos.x, z: this.pos.z });
    return this;
  }

  toggleHeadlights() {
    this.headlightsAuto = false;
    this.headlights = !this.headlights;
    return this.headlights;
  }

  toggleHighBeam() { this.highBeam = !this.highBeam; if (this.highBeam) this.headlights = true; return this.highBeam; }
  toggleHazard() { this.hazard = !this.hazard; return this.hazard; }

  /* ---------------------------------------------------------------------------
     Fluidos e energia
     ------------------------------------------------------------------------ */
  refuel(amount = 1) { this.fuel = clamp(this.fuel + amount, 0, 1); if (this.fuel > 0 && !this.destroyed) this.engineOn = true; this.recomputeSpec(); return this; }
  setFuelEnabled(on) { this.fuelEnabled = !!on; return this; }

  useNitro(dt) {
    if (this.upgrades.nitro <= 0 || this.nitro <= 0.02 || this.destroyed) { this.nitroActive = false; return false; }
    this.nitroActive = true;
    this.nitro = clamp(this.nitro - dt * (0.42 - this.upgrades.nitro * 0.05), 0, 1);
    return true;
  }

  start() { if (!this.destroyed && this.fuel > 0) { this.engineOn = true; this.recomputeSpec(); } return this.engineOn; }
  stop() { this.engineOn = false; this.recomputeSpec(); return this; }

  /* ---------------------------------------------------------------------------
     Ocupantes
     ------------------------------------------------------------------------ */
  enter(who = 'player', seatIndex = 0) {
    const i = clamp(seatIndex | 0, 0, this.seatCount - 1);
    if (this.occupants[i]) return -1;
    this.occupants[i] = who;
    this.seat = i;
    this.interiorLight = true;
    if (i === 0) this.start();
    events.emit('vehicleEnter', { vehicle: this, who, seat: i });
    return i;
  }

  exit(seatIndex = this.seat) {
    const i = clamp(seatIndex | 0, 0, this.seatCount - 1);
    const who = this.occupants[i];
    this.occupants[i] = null;
    if (i === this.seat) this.seat = -1;
    this.interiorLight = this.occupants.some(Boolean);
    events.emit('vehicleExit', { vehicle: this, who, seat: i });
    return who;
  }

  get occupied() { return this.occupants.some(Boolean); }
  get freeSeats() { let n = 0; for (const o of this.occupants) if (!o) n++; return n; }

  /* ---------------------------------------------------------------------------
     Frame
     ------------------------------------------------------------------------ */
  step(input, dt, world) {
    const step = clamp(dt || 0.016, 0, 0.1);
    const cmd = input || ZERO_INPUT;
    this._clock += step;

    /* spec suja por dano: recalcula no máximo 4×/s, não a cada batida */
    this._specCool -= step;
    if (this._specDirty && this._specCool <= 0) { this.recomputeSpec(); this._specCool = 0.25; }

    stepVehicle(this, cmd, step, world);

    this._postStep(step, cmd, world);
    return this;
  }

  _postStep(dt, cmd, world) {
    /* roda não pode acumular ângulo infinito e perder precisão de float */
    if (this.wheelSpin > 1e5 || this.wheelSpin < -1e5) this.wheelSpin %= TAU;

    const vx = this.vel.x, vz = this.vel.z;
    const planar = Math.hypot(vx, vz);
    this.odo += planar * dt;
    this.tripTime += dt;
    if (Math.abs(this.speed) > this.topSpeed) this.topSpeed = Math.abs(this.speed);

    /* salto / aterrissagem a partir da altura real do solo */
    const city = world && world.city;
    if (city && typeof city.heightAt === 'function') {
      const gy = city.heightAt(this.pos.x, this.pos.z);
      const clearance = this.pos.y - gy;
      this._vy = (this.pos.y - this._lastY) / dt;
      this._lastY = this.pos.y;
      const air = clearance > 0.42 && this.body !== 'boat' && this.body !== 'jet';
      if (air) {
        this.airTime += dt;
        if (!this.airborne) { this.airborne = true; this.jumps++; events.emit('vehicleJump', { vehicle: this }); }
      } else if (this.airborne) {
        this.airborne = false;
        const force = clamp(Math.abs(this._vy) / 14, 0, 1);
        events.emit('vehicleLand', { vehicle: this, force, airTime: this.airTime });
        if (force > 0.55) this.applyDamage(force * 9, 'landing');
        this.airTime = 0;
      }
      this.grounded = !air;
    }

    /* marcha derivada — pronta para o velocímetro e para o áudio por RPM */
    const top = Math.max(1, this.cat.top);
    if (this.speed < -0.6) this.gear = -1;
    else if (Math.abs(this.speed) < 0.5) this.gear = 0;
    else this.gear = clamp(Math.floor(Math.abs(this.speed) / (top / 6)) + 1, 1, 6);
    this.reverseLight = this.gear === -1;

    /* farol automático pelo relógio do mundo */
    if (this.headlightsAuto) {
      const hour = world && world.time ? world.time.hour : 12;
      this.headlights = hour < 6.4 || hour > 18.2;
    }

    /* lanternas: freio, ré, pisca-alerta e giroflex */
    const blink = Math.sin(this._clock * 9) > 0;
    this.hazardPhase = blink;
    if (this.siren) this.sirenPhase = (this._clock * 6) % 1;
    this.brakeLight = !!this.brakeLight || this.reverseLight || (this.hazard && blink);

    /* combustível e temperatura */
    if (this.fuelEnabled && this.engineOn) {
      const burn = this.fuelRate * (0.25 + cmd.throttle * 0.9 + Math.abs(this.speed) / top * 0.6);
      const before = this.fuel;
      this.fuel = clamp(this.fuel - burn * dt, 0, 1);
      if (before > 0 && this.fuel <= 0) {
        this.engineOn = false;
        this.recomputeSpec();
        events.emit('fuelEmpty', { vehicle: this, x: this.pos.x, z: this.pos.z });
      }
    }
    const load = cmd.throttle * (1 - Math.min(1, Math.abs(this.speed) / top));
    const cool = 0.10 + Math.min(1, Math.abs(this.speed) / top) * 0.22;
    this.temperature = clamp(this.temperature + (load * 0.16 - cool * 0.12) * dt, 0.2, 1.3);

    /* nitro recarrega quando não está em uso */
    if (!this.nitroActive && this.upgrades.nitro > 0) {
      this.nitro = clamp(this.nitro + dt * (0.05 + this.upgrades.nitro * 0.035), 0, 1);
    }
    this.nitroActive = false;

    /* derrapagem acumulada e desgaste de pneu */
    if (this.drift > 0.3 && Math.abs(this.speed) > 8) {
      this.skidTime += dt;
      for (const t of this.tires) if (!t.burst) t.wear = clamp(t.wear + dt * 0.004, 0, 1);
    }

    this.hornT = Math.max(0, this.hornT - dt);
    this.honkCool = Math.max(0, this.honkCool - dt);
    this.rolled = Math.abs(this.roll) > 1.05;
  }

  /* ---------------------------------------------------------------------------
     Consulta
     ------------------------------------------------------------------------ */
  get kmh() { return Math.abs(this.speed) * 3.6; }
  get mph() { return Math.abs(this.speed) * 2.23694; }
  get gearLabel() { return this.gear === -1 ? 'R' : this.gear === 0 ? 'N' : String(this.gear); }
  get isBoat() { return this.body === 'boat' || this.body === 'jet'; }
  get isBike() { return this.body === 'moto'; }
  get wheelCount() { return this.tires.length; }
  get healthPct() { return this._health / 100; }
  get tireGrip() {
    if (!this.tires.length) return 1;
    let s = 0; for (const t of this.tires) s += t.pressure;
    return s / this.tires.length;
  }

  forward(out) {
    const t = out || new THREE.Vector3();
    return t.set(Math.sin(this.heading), 0, Math.cos(this.heading));
  }

  right(out) {
    const t = out || new THREE.Vector3();
    return t.set(Math.cos(this.heading), 0, -Math.sin(this.heading));
  }

  /* posição de um assento no mundo — para entrada/saída e câmera */
  seatPosition(index, out) {
    const t = out || this._tmp;
    const side = index % 2 === 0 ? -0.75 : 0.75;
    const row = index < 2 ? 0.35 : -1.0;
    const c = Math.cos(this.heading), s = Math.sin(this.heading);
    return t.set(this.pos.x + side * c + row * s, this.pos.y, this.pos.z - side * s + row * c);
  }

  /* ponto de saída seguro ao lado do veículo */
  exitPoint(out) {
    const t = out || this._tmp;
    const side = this.heading + Math.PI / 2;
    return t.set(this.pos.x + Math.sin(side) * 2.2, this.pos.y, this.pos.z + Math.cos(side) * 2.2);
  }

  /* ---------------------------------------------------------------------------
     Ciclo de vida
     ------------------------------------------------------------------------ */
  reset(x, z, heading = 0) {
    this.pos.set(x, 0, z);
    this.vel.set(0, 0, 0);
    this.heading = heading;
    this.speed = 0;
    this.pitch = this.roll = this.wheelSpin = this.steerVis = 0;
    this.drift = this.rpm = 0;
    this.brakeLight = false;
    this._health = 100;
    this.damage.body = this.damage.engine = this.damage.glass = this.damage.frame = 0;
    this.deform = 0;
    this.destroyed = false;
    this.glass = 1;
    for (const t of this.tires) { t.pressure = 1; t.burst = false; t.wear = 0; }
    this.fuel = 1;
    this.nitro = 1;
    this.temperature = 0.35;
    this.engineOn = true;
    this.siren = false;
    this.hazard = false;
    this.ai = null;
    this.isPlayer = false;
    this.occupants.fill(null);
    this.seat = -1;
    this.airborne = false;
    this.airTime = 0;
    this.skidTime = 0;
    this._lastY = 0;
    this.recomputeSpec();
    return this;
  }

  dispose() {
    this.ai = null;
    this.isPlayer = false;
    this.occupants.fill(null);
    this.seat = -1;
    this.slot = -1;
  }

  /* ---------------------------------------------------------------------------
     Persistência — o save pode passar a usar isto em vez de montar o objeto
     ------------------------------------------------------------------------ */
  toJSON() {
    return {
      id: this.id,
      x: +this.pos.x.toFixed(2), z: +this.pos.z.toFixed(2),
      heading: +this.heading.toFixed(4),
      color: this.color,
      health: Math.round(this._health),
      fuel: +this.fuel.toFixed(3),
      glass: this.glass,
      upgrades: Object.assign({}, this.upgrades),
      tires: this.tires.map(t => (t.burst ? 0 : +t.pressure.toFixed(2))),
      odo: Math.round(this.odo),
      topSpeed: +this.topSpeed.toFixed(1)
    };
  }

  static from(data) {
    if (!data) return null;
    const v = new Vehicle(data.id, data.x || 0, data.z || 0, data.heading || 0, data.color);
    if (data.upgrades) for (const k in v.upgrades) if (k in data.upgrades) v.upgrades[k] = clamp(data.upgrades[k] | 0, 0, UPGRADE_MAX);
    if (Array.isArray(data.tires)) {
      data.tires.forEach((p, i) => {
        if (!v.tires[i]) return;
        v.tires[i].pressure = clamp(p, 0, 1);
        v.tires[i].burst = p <= 0.08;
      });
    }
    if (typeof data.glass === 'number') { v.glass = data.glass; v.damage.glass = 1 - data.glass; }
    if (typeof data.fuel === 'number') v.fuel = clamp(data.fuel, 0, 1);
    if (typeof data.odo === 'number') v.odo = data.odo;
    if (typeof data.topSpeed === 'number') v.topSpeed = data.topSpeed;
    if (typeof data.health === 'number') v.health = data.health;
    v.recomputeSpec();
    return v;
  }
}