import { clamp, damp, circleVsAABB, GRAVITY } from '../core/physics.js';
import { stepBoat } from './boatPhysics.js';
import { events } from '../core/events.js';

/* ============================================================================
   NEON HARBOR — vehiclePhysics.js
   ----------------------------------------------------------------------------
   A física arcade de chão (e de ar). Mantém o feeling de GTA-stylized —
   velocidade escalar + vetor de velocidade com grip interpolado — mas agora o
   carro sente o mundo em vez de deslizar sobre ele.

   Correções estruturais:
     • COLISÃO ESPACIAL. resolveCircle() varria os ~1.100 colisores da cidade
       para CADA veículo, CADA quadro (33 mil testes AABB/frame). Agora usa o
       hash de células da cidade (queryInto) e só testa a vizinhança; o array
       completo vira fallback se o índice não existir.
     • ÁGUA DE VERDADE. O clamp `v.pos.x > 400` ignorava que o mar começa em 888
       e que existem lagoas e canal no meio do mapa. Agora consulta
       city.inWater / surfaceAt: areia segura, água afoga o motor.
     • ANTI-TUNELING. A 200 km/h o carro anda 0,9 m por passo e atravessava
       mureta fina. A integração horizontal agora sub-passa quando o
       deslocamento do quadro excede o raio de colisão.

   Comportamento novo:
     • SUSPENSÃO E SALTO. Amostra o solo nas quatro rodas: pitch/roll vêm da
       inclinação real do terreno (rampa, ponte, calçada), não de um número
       mágico. No topo de uma rampa o carro desacopla e vira balística
       (velY integrado), com controle de atitude no ar, e aterrissa com
       compressão de suspensão.
     • CAPOTAMENTO. Roll excessivo no ar vira `rolled`; o carro para e se
       desvira sozinho depois de alguns segundos, para ninguém ficar preso.
     • DANO QUE DIRIGE. Consome v.powerMul (motor avariado / sem combustível /
       destruído), v.tireGrip e v.steerPull (pneu furado puxa), e v.nitroActive.
       Como vehicle.js recalcula v.cat a partir desses estados, avaria e upgrade
       mudam a direção sem uma linha nova aqui.
     • SUPERFÍCIE. Asfalto, deck de ponte, calçada, areia e pista têm aderência
       própria via city.surfaceAt.
     • IMPACTO ANGULAR. Batida de frente dói e quica; raspão lateral só esfrega
       e tira tinta. O evento 'crash' leva a normal para partículas/áudio.
     • MARCHA E RPM. RPM em dente-de-serra por marcha, pronto para o áudio de
       motor trocar de pitch de verdade.

   Contrato preservado: stepVehicle(v, input, dt, world); barcos continuam
   delegando a stepBoat. Campos escritos: speed, heading, vel, pos, drift,
   pitch, roll, wheelSpin, steerVis, brakeLight, rpm, health, airborne, grounded.
   ========================================================================== */

const _out = { x: 0, z: 0 };
const _scratch = [];

/* geometria por carroceria: entre-eixos, bitola, altura de rodagem, raio de roda,
   raio de colisão e tendência a inclinar */
const DIM = {
  sport: { wb: 2.6, tr: 1.60, ride: 0.30, wr: 0.32, cr: 1.4, lean: 1.0 },
  sedan: { wb: 2.7, tr: 1.60, ride: 0.32, wr: 0.34, cr: 1.5, lean: 1.0 },
  hatch: { wb: 2.4, tr: 1.55, ride: 0.32, wr: 0.33, cr: 1.4, lean: 1.1 },
  muscle: { wb: 2.8, tr: 1.70, ride: 0.32, wr: 0.35, cr: 1.5, lean: 1.0 },
  suv: { wb: 2.8, tr: 1.75, ride: 0.42, wr: 0.38, cr: 1.6, lean: 1.25 },
  van: { wb: 3.2, tr: 1.80, ride: 0.45, wr: 0.38, cr: 1.7, lean: 1.3 },
  truck: { wb: 4.2, tr: 1.90, ride: 0.60, wr: 0.45, cr: 1.9, lean: 1.1 },
  bus: { wb: 5.0, tr: 1.90, ride: 0.60, wr: 0.45, cr: 1.9, lean: 1.05 },
  moto: { wb: 1.4, tr: 0.60, ride: 0.34, wr: 0.30, cr: 0.8, lean: 2.4 }
};
const DIM_DEFAULT = DIM.sedan;
const dimOf = v => DIM[v.body] || DIM_DEFAULT;

const GRIP_SURFACE = {
  asphalt: 1.00, deck: 0.97, sidewalk: 0.92, runway: 1.03, sand: 0.55, water: 0.20
};

export function stepVehicle(v, input, dt, world) {
  if (v.body === 'boat' || v.body === 'jet') {
    stepBoat(v, input, dt, world);
    _boatGuard(v, dt, world);
    return;
  }

  const step = clamp(dt || 0.016, 0, 0.1);
  const cmd = input || {};
  const throttle = clamp(cmd.throttle || 0, 0, 1);
  const brake = clamp(cmd.brake || 0, 0, 1);
  const steerIn = clamp(cmd.steer || 0, -1, 1);
  const handbrake = !!cmd.handbrake;
  const nitroReq = !!cmd.nitro;

  const c = v.cat;
  const city = world && world.city;
  const dim = dimOf(v);

  /* nitro: aceita flag no input ou o estado ligado por main.js */
  if (nitroReq && v.upgrades && v.upgrades.nitro > 0) v.useNitro(step);
  const nitroMul = v.nitroActive ? 1.34 + (v.upgrades ? v.upgrades.nitro : 0) * 0.07 : 1;
  const power = (v.powerMul === undefined ? 1 : v.powerMul) * nitroMul;

  const prevSpeed = v.speed;
  const absPrev = Math.abs(prevSpeed);

  /* ---------------- longitudinal ---------------- */
  v.speed += throttle * power * c.accel * step;
  if (brake > 0) {
    if (v.speed > 0.5) v.speed -= c.brake * (0.6 + brake * 0.4) * step;
    else v.speed = Math.max(-8, v.speed - c.accel * 0.45 * brake * step);
  }
  /* arrasto quadrático + rolamento; freio de mão segura parado */
  v.speed -= v.speed * 0.26 * step + Math.sign(v.speed) * Math.min(Math.abs(v.speed), 1.5 * step);
  if (handbrake && Math.abs(v.speed) < 1.2) v.speed = 0;
  const topNow = c.top * (v.nitroActive ? 1.08 : 1);
  v.speed = clamp(v.speed, -8, topNow);

  /* ---------------- inclinação do terreno ---------------- */
  let slopeAcc = 0;
  let gY = 0, gFore = 0, gAft = 0, gLeft = 0, gRight = 0;
  let surface = 'asphalt';
  let inWater = false;
  if (city && typeof city.heightAt === 'function') {
    const fx = Math.sin(v.heading), fz = Math.cos(v.heading);
    const rx = Math.cos(v.heading), rz = -Math.sin(v.heading);
    const hw = dim.wb * 0.5, ht = dim.tr * 0.5;
    gY = city.heightAt(v.pos.x, v.pos.z);
    gFore = city.heightAt(v.pos.x + fx * hw, v.pos.z + fz * hw);
    gAft = city.heightAt(v.pos.x - fx * hw, v.pos.z - fz * hw);
    gLeft = city.heightAt(v.pos.x - rx * ht, v.pos.z - rz * ht);
    gRight = city.heightAt(v.pos.x + rx * ht, v.pos.z + rz * ht);
    slopeAcc = -GRAVITY * ((gFore - gAft) / dim.wb) * 0.55;
    if (typeof city.surfaceAt === 'function') {
      const s = city.surfaceAt(v.pos.x, v.pos.z);
      surface = s.kind || 'asphalt';
      inWater = !!s.water;
    }
    v.speed += slopeAcc * step * clamp(Math.abs(v.speed) / 6, 0, 1);
  }
  const surfGrip = GRIP_SURFACE[surface] !== undefined ? GRIP_SURFACE[surface] : 1;

  /* ---------------- direção ---------------- */
  const speedSign = v.speed >= 0 ? 1 : -1;
  const sf = clamp(Math.abs(v.speed) / 9, 0, 1) / (1 + Math.abs(v.speed) * 0.021);
  const steerEff = steerIn * c.steer * sf * (handbrake ? 1.45 : 1) * speedSign;
  const pull = (v.steerPull || 0) * clamp(Math.abs(v.speed) / 20, 0, 1);
  v.heading -= (steerEff + pull) * step;

  /* ---------------- aderência e vetor de velocidade ---------------- */
  const tireGrip = v.tireGrip === undefined ? 1 : v.tireGrip;
  const drifting = handbrake && Math.abs(v.speed) > 6;
  const grip = (drifting ? c.driftGrip : c.grip) * tireGrip * surfGrip * (inWater ? 0.25 : 1);
  const dx = Math.sin(v.heading), dz = Math.cos(v.heading);
  const k = 1 - Math.exp(-grip * step);
  v.vel.x += (dx * v.speed - v.vel.x) * k;
  v.vel.z += (dz * v.speed - v.vel.z) * k;

  const vmag = Math.hypot(v.vel.x, v.vel.z);
  const fwd = vmag > 0.1 ? (v.vel.x * dx + v.vel.z * dz) / vmag : 1;
  v.drift = clamp((1 - Math.abs(fwd)) * vmag * 0.14, 0, 1);

  /* ---------------- integração horizontal com sub-passos ---------------- */
  let moveX = v.vel.x * step;
  let moveZ = v.vel.z * step;
  const travel = Math.hypot(moveX, moveZ);
  const passes = travel > dim.cr ? 2 : 1;
  for (let s = 0; s < passes; s++) {
    v.pos.x += moveX / passes;
    v.pos.z += moveZ / passes;
    _collide(v, city, dim, s === passes - 1);
  }

  /* ---------------- limites e água ---------------- */
  if (city) {
    const b = city.bounds;
    if (v.pos.x < b.x0 + 2 || v.pos.x > b.x1 - 2 || v.pos.z < b.z0 + 2 || v.pos.z > b.z1 - 2) {
      v.pos.x = clamp(v.pos.x, b.x0 + 2, b.x1 - 2);
      v.pos.z = clamp(v.pos.z, b.z0 + 2, b.z1 - 2);
      v.speed *= 0.4; v.vel.multiplyScalar(0.4);
    }
    if (inWater) {
      v.speed *= Math.max(0, 1 - 2.6 * step);
      v.vel.multiplyScalar(Math.max(0, 1 - 2.6 * step));
      if (!v.flooded) {
        v.flooded = true;
        if (typeof v.stop === 'function') v.stop();
        events.emit('vehicleFlooded', { vehicle: v, x: v.pos.x, z: v.pos.z });
      }
      const surf = city.ocean ? city.ocean.surfaceAt(v.pos.x, v.pos.z) : -0.3;
      v.pos.y = damp(v.pos.y, surf - 0.35, 4, step);
      v._air = false;
      v.airborne = false; v.grounded = true;
      _finishVisual(v, step, cmd, throttle, dim, 0, 0, true);
      return;
    } else if (v.flooded) {
      v.flooded = false;
      if (typeof v.start === 'function') v.start();
    }
  }

  /* ---------------- vertical: suspensão, salto e balística ---------------- */
  const ride = gY + dim.ride;
  if (!v._air) {
    const terrVel = v._prevGY === undefined ? 0 : (ride - v._prevGY) / step;
    v._prevGY = ride;
    /* crista de rampa: o chão some mais rápido do que a gravidade puxaria */
    if (terrVel < -1.6 && v.velY > 0.4 && Math.abs(v.speed) > 5) {
      v._air = true;
      v.airborne = true;
      v.grounded = false;
      v._pitchVel = -throttle * 0.5 + (gFore - gAft) * 0.10;
      v._rollVel = steerIn * 0.9;
    } else {
      v.velY = terrVel;
      v.pos.y = ride;
      v.airborne = false;
      v.grounded = true;
    }
  } else {
    v.velY -= GRAVITY * step;
    v.pos.y += v.velY * step;
    v._pitchVel -= throttle * 0.55 * step;
    v._rollVel += steerIn * 1.1 * step;
    v.pitch = clamp(v.pitch + v._pitchVel * step, -0.9, 0.9);
    v.roll = clamp(v.roll + v._rollVel * step, -1.6, 1.6);
    if (Math.abs(v.roll) > 1.25) v.rolled = true;
    if (v.pos.y <= ride + 0.02) {
      v.pos.y = ride;
      v._air = false;
      v.airborne = false;
      v.grounded = true;
      v._pitchVel = 0; v._rollVel = 0;
      v._suspKick = clamp(-v.velY * 0.02, -0.16, 0.16);
      v.velY = 0;
    }
  }

  /* capotado: não anda e se desvira sozinho */
  if (v.rolled) {
    v.speed *= Math.max(0, 1 - 4 * step);
    v._rollTimer = (v._rollTimer || 0) + step;
    if (v._rollTimer > 2.6 && v.grounded) {
      v.rolled = false; v._rollTimer = 0;
      v.roll = 0; v._rollVel = 0;
    }
  } else {
    v._rollTimer = 0;
  }

  /* ---------------- visual de suspensão no chão ---------------- */
  let pitchT = 0, rollT = 0;
  if (!v._air) {
    const accel = (v.speed - prevSpeed) / step;
    const slopePitch = (gFore - gAft) / dim.wb;
    const slopeRoll = (gRight - gLeft) / dim.tr;
    pitchT = clamp(-accel * 0.006 - slopePitch * 0.55 + (v._suspKick || 0), -0.16, 0.16);
    rollT = clamp(steerIn * v.speed * 0.0045 * dim.lean + slopeRoll * 0.45, -0.2, 0.2);
    v._suspKick = (v._suspKick || 0) * Math.exp(-8 * step);
  }
  _finishVisual(v, step, cmd, throttle, dim, pitchT, rollT, false, absPrev);
}

/* ---------------------------------------------------------------------------
   Colisão contra o cenário — vizinhança espacial, resposta angular
   ------------------------------------------------------------------------ */
function _collide(v, city, dim, allowDamage) {
  if (!city) return;
  const list = (typeof city.queryInto === 'function')
    ? city.queryInto(v.pos.x, v.pos.z, dim.cr + 1.2, _scratch)
    : city.colliders;

  let nx = 0, nz = 0, pen = 0;
  for (let i = 0; i < list.length; i++) {
    const b = list[i];
    const h = circleVsAABB(v.pos.x, v.pos.z, dim.cr, b);
    if (!h) continue;
    v.pos.x += h.nx * h.push;
    v.pos.z += h.nz * h.push;
    nx += h.nx * h.push; nz += h.nz * h.push; pen += h.push;
  }
  if (pen <= 0.0001) return;
  const nl = Math.hypot(nx, nz) || 1;
  nx /= nl; nz /= nl;

  const vn = v.vel.x * nx + v.vel.z * nz;
  if (vn >= 0) return;                       /* já afastando: só empurra */
  const speedAbs = Math.hypot(v.vel.x, v.vel.z);
  const headOn = speedAbs > 0.1 ? Math.abs(vn) / speedAbs : 0;

  const rest = 0.22 + headOn * 0.18;
  v.vel.x -= (1 + rest) * vn * nx;
  v.vel.z -= (1 + rest) * vn * nz;
  v.speed *= 1 - clamp(headOn * 0.75 + 0.15, 0, 0.85);

  const impact = Math.abs(vn);
  if (allowDamage && impact > 6) {
    const dmg = (impact - 6) * (0.9 + headOn * 1.5);
    v.health -= dmg;
    events.emit('crash', {
      x: v.pos.x, z: v.pos.z, intensity: clamp(impact / 30, 0, 1),
      nx, nz, vehicle: v
    });
  } else if (impact > 2.2) {
    events.emit('scrape', { x: v.pos.x, z: v.pos.z, intensity: clamp(impact / 14, 0, 1), vehicle: v });
  }
}

/* ---------------------------------------------------------------------------
   Rodas, luzes, rpm e inclinações finais
   ------------------------------------------------------------------------ */
function _finishVisual(v, step, cmd, throttle, dim, pitchT, rollT, flooded, absPrev) {
  const brake = clamp(cmd.brake || 0, 0, 1);
  const handbrake = !!cmd.handbrake;

  if (!v._air) {
    v.pitch = damp(v.pitch, pitchT, 7, step);
    v.roll = damp(v.roll, v.rolled ? Math.sign(v.roll || 1) * 1.45 : rollT, 6, step);
  }

  v.wheelSpin += (v.speed * step) / dim.wr;
  if (v.wheelSpin > 1e5 || v.wheelSpin < -1e5) v.wheelSpin %= Math.PI * 2;
  v.steerVis = damp(v.steerVis, (cmd.steer || 0) * 0.42, 10, step);
  v.brakeLight = brake > 0.1 || handbrake || (throttle < 0.1 && Math.abs(v.speed) > 4);

  /* rpm em dente-de-serra por marcha — o áudio troca de pitch de verdade */
  const top = Math.max(1, v.cat.top);
  const g = v.gear === undefined ? 1 : v.gear;
  if (g <= 0) {
    v.rpm = clamp(0.18 + throttle * 0.5, 0, 1);
  } else {
    const bandTop = top / 6 * g, bandBot = top / 6 * (g - 1);
    const prog = clamp((Math.abs(v.speed) - bandBot) / Math.max(0.5, bandTop - bandBot), 0, 1);
    v.rpm = clamp(0.24 + prog * 0.62 + throttle * 0.14, 0, 1);
  }
  if (flooded) v.rpm = 0;
}

/* ---------------------------------------------------------------------------
   Barco fora d'água: empurra de volta para o mar/marina em vez de navegar na rua
   ------------------------------------------------------------------------ */
function _boatGuard(v, dt, world) {
  const city = world && world.city;
  if (!city || typeof city.inWater !== 'function') return;
  if (city.inWater(v.pos.x, v.pos.z)) { v._beach = 0; return; }
  v._beach = (v._beach || 0) + dt;
  v.speed *= Math.max(0, 1 - 3 * dt);
  if (v._beach > 0.6) {
    v.pos.x += 26 * dt;
    if (v.pos.x > city.bounds.x1 - 6) v.pos.x = city.bounds.x1 - 6;
  }
}