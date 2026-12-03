import { clamp, damp, circleVsAABB, GRAVITY } from '../core/physics.js';
import { events } from '../core/events.js';

/* ============================================================================
   NEON HARBOR — boatPhysics.js
   ----------------------------------------------------------------------------
   Física náutica arcade. Lancha e jet não são "carros sem roda": eles apoiam-se
   numa superfície que se move, precisam de fluxo no leme para virar e saem do
   buraco da própria onda quando aceleram.

   Correções estruturais:
     • O clamp era `v.pos.x = clamp(v.pos.x, 380, …)`. O mar começa em 888 — 380
       é o meio do Centro Aurora. A lancha navegava pela cidade. Agora a
       restrição é física: o casco só existe onde city.inWater() é verdadeiro, e
       encalhar empurra de volta pelo gradiente real do terreno.
     • Nenhuma colisão: o barco atravessava píer, docas e estacas. Agora resolve
       contra os colisores vizinhos (hash espacial da cidade) e contra as docas,
       que são decks e portanto terra para uma quilha.
     • pitch era um seno artificial e roll só vinha do esterço. Agora a atitude
       do casco é lida da normal da onda — o barco deita na água de verdade.

   Comportamento novo:
     • FLUTUAÇÃO AMOSTRADA. Altura e normal vêm do oceano (waveNormal quando
       existe, diferenças finitas como fallback), então o casco acompanha a
       swell em vez de boiar num plano.
     • PLANEIO. Acima de ~45% da velocidade máxima o casco sobe, o arrasto cai e
       a proa empina: a aceleração náutica ganha aquele degrau característico.
     • LEME COM FLUXO. Barco parado não vira — precisa de água passando pelo
       leme. O jet tem vetor de jato e manobra parado, mas com menos autoridade.
     • DERIVA DE POPA. Em planeio a quilha perde bite e a traseira solta; o jet
       derrapa sempre. v.drift passa a significar algo.
     • SALTO DE ONDA. Cruzar a crista em planeio desacopla o casco e vira
       balística, com pranchada na reentrada.
     • ESTEIRA. Emite 'splash' na popa — o main já escuta esse evento e desenha
       as partículas, então a espuma aparece sem ligação nova.
     • Consome powerMul, nitro e combustível do Vehicle, como os carros.

   Contrato preservado: stepBoat(v, input, dt, world). Escreve speed, heading,
   vel, pos, pitch, roll, rpm, drift, brakeLight.
   Adições: v.plane, v.wake, v.beached, v.waterY, v.steerVis, v.reverseLight.
   ========================================================================== */

/* geometria e comportamento por casco */
const SPEC = {
  boat: { len: 5.6, beam: 2.1, radius: 2.2, ride: -0.52, drag: 0.42, quad: 0.0125, gripLat: 3.4, gripPlane: 1.25, rudder: 1.0, minFlow: 2.2, revMax: 6, lean: 0.10, bow: 0.075 },
  jet: { len: 2.5, beam: 1.0, radius: 1.1, ride: -0.50, drag: 0.30, quad: 0.0090, gripLat: 1.9, gripPlane: 0.85, rudder: 1.35, minFlow: 0.9, revMax: 4, lean: 0.30, bow: 0.045 }
};
const SPEC_DEFAULT = SPEC.boat;

/* alvo reutilizável para ocean.waveNormal — evita importar three só por um Vector3 */
const _n = { x: 0, y: 1, z: 0, set(a, b, c) { this.x = a; this.y = b; this.z = c; return this; } };
const _scratch = [];

function fallbackWave(x, z, t) {
  return -0.32 + 0.24 * Math.sin(x * 0.08 + t * 1.1) + 0.17 * Math.sin(z * 0.11 + t * 0.9) + 0.09 * Math.sin((x + z) * 0.05 + t * 0.6);
}

export function stepBoat(v, input, dt, world) {
  const step = clamp(dt || 0.016, 0, 0.1);
  const cmd = input || {};
  const throttle = clamp(cmd.throttle || 0, 0, 1);
  const brake = clamp(cmd.brake || 0, 0, 1);
  const steerIn = clamp(cmd.steer || 0, -1, 1);
  const brakeHold = !!cmd.handbrake;

  const c = v.cat;
  const city = world && world.city;
  const ocean = city && city.ocean;
  const spec = SPEC[v.body] || SPEC_DEFAULT;
  const isJet = v.body === 'jet';

  if (cmd.nitro && v.upgrades && v.upgrades.nitro > 0 && typeof v.useNitro === 'function') v.useNitro(step);
  const nitroMul = v.nitroActive ? 1.30 + (v.upgrades ? v.upgrades.nitro : 0) * 0.06 : 1;
  const power = (v.powerMul === undefined ? 1 : v.powerMul) * nitroMul;

  const top = Math.max(1, c.top) * (v.nitroActive ? 1.06 : 1);
  const prevSpeed = v.speed;

  /* ---------------------------------------------------------------------------
     Longitudinal: empuxo, arrasto de casco e planeio
     ------------------------------------------------------------------------ */
  const ratio = clamp(Math.abs(v.speed) / top, 0, 1);
  /* acima de ~45% o casco sai do buraco: menos arrasto, mais velocidade final */
  const planeTarget = isJet ? clamp((ratio - 0.30) / 0.45, 0, 1) : clamp((ratio - 0.42) / 0.40, 0, 1);
  v.plane = damp(v.plane || 0, planeTarget, 3.2, step);

  v.speed += throttle * power * c.accel * (0.72 + v.plane * 0.55) * step;
  if (brake > 0) {
    if (v.speed > 0.4) v.speed -= c.brake * (0.55 + brake * 0.45) * step;
    else v.speed = Math.max(-spec.revMax, v.speed - c.accel * 0.35 * brake * step);
  }
  const dragK = spec.drag * (1 - v.plane * 0.42);
  const quadK = spec.quad * (1 - v.plane * 0.55);
  v.speed -= v.speed * dragK * step + Math.sign(v.speed) * v.speed * v.speed * quadK * step;
  if (brakeHold && Math.abs(v.speed) < 0.8) v.speed = 0;
  v.speed = clamp(v.speed, -spec.revMax, top);

  /* ---------------------------------------------------------------------------
     Leme: autoridade depende de fluxo de água
     ------------------------------------------------------------------------ */
  const flow = clamp(Math.abs(v.speed) / spec.minFlow, 0, 1);
  const authority = isJet ? (0.34 + flow * 0.66) : (0.10 + flow * 0.90);
  const highSpeedEase = 1 / (1 + Math.abs(v.speed) * 0.030);
  const dirSign = v.speed >= 0 ? 1 : -1;
  const steerEff = steerIn * c.steer * spec.rudder * authority * highSpeedEase * dirSign;
  v.heading -= steerEff * step;

  /* ---------------------------------------------------------------------------
     Deriva lateral: quilha morde em deslocamento, solta em planeio
     ------------------------------------------------------------------------ */
  const gripLat = (isJet ? spec.gripLat : spec.gripLat) * (1 - v.plane * (1 - spec.gripPlane / spec.gripLat));
  const dx = Math.sin(v.heading), dz = Math.cos(v.heading);
  const k = 1 - Math.exp(-Math.max(0.4, gripLat) * step);
  v.vel.x += (dx * v.speed - v.vel.x) * k;
  v.vel.z += (dz * v.speed - v.vel.z) * k;

  const vmag = Math.hypot(v.vel.x, v.vel.z);
  const fwdDot = vmag > 0.1 ? (v.vel.x * dx + v.vel.z * dz) / vmag : 1;
  v.drift = clamp((1 - Math.abs(fwdDot)) * vmag * 0.16, 0, 1);

  /* ---------------------------------------------------------------------------
     Integração + colisão náutica
     ------------------------------------------------------------------------ */
  const moveX = v.vel.x * step, moveZ = v.vel.z * step;
  const passes = Math.hypot(moveX, moveZ) > spec.radius ? 2 : 1;
  for (let s = 0; s < passes; s++) {
    v.pos.x += moveX / passes;
    v.pos.z += moveZ / passes;
    _collide(v, city, spec, s === passes - 1);
  }

  if (city) {
    const b = city.bounds;
    v.pos.x = clamp(v.pos.x, b.x0 + 4, b.x1 - 6);
    v.pos.z = clamp(v.pos.z, b.z0 + 4, b.z1 - 6);
    /* encalhe: o casco só existe onde há água. boatPhysics resolve aqui, então
       zera o contador do guard legado em vehiclePhysics para não haver dois
       sistemas empurrando o barco em direções diferentes. */
    v._beach = 0;
    const dry = typeof city.inWater === 'function' ? !city.inWater(v.pos.x, v.pos.z) : false;
    if (dry) _unbeach(v, city, step);
    v.beached = dry;
  }

  /* ---------------------------------------------------------------------------
     Vertical: flutuação, planeio e salto de onda
     ------------------------------------------------------------------------ */
  const t = ocean ? ocean.t : 0;
  const surf = ocean ? ocean.surfaceAt(v.pos.x, v.pos.z) : fallbackWave(v.pos.x, v.pos.z, t);
  v.waterY = surf;

  /* em planeio o casco sobe e passa por cima da própria onda */
  const ride = surf + spec.ride + v.plane * (isJet ? 0.20 : 0.30);

  if (!v._boatAir) {
    const surfVel = v._prevRide === undefined ? 0 : (ride - v._prevRide) / step;
    v._prevRide = ride;
    if (surfVel < -1.25 && (v.velY || 0) > 0.30 && v.plane > 0.45) {
      v._boatAir = true;
      v.velY = Math.max(0.4, v.velY || 0);
      v._pitchVel = -0.35;
      events.emit('boatLaunch', { vehicle: v, x: v.pos.x, z: v.pos.z });
    } else {
      v.velY = surfVel;
      v.pos.y = damp(v.pos.y, ride, 11, step);
    }
  } else {
    v.velY -= GRAVITY * 0.72 * step;
    v.pos.y += v.velY * step;
    v.pitch = clamp(v.pitch + (v._pitchVel || 0) * step, -0.7, 0.7);
    if (v.pos.y <= ride) {
      const impact = Math.abs(v.velY);
      v.pos.y = ride;
      v._boatAir = false;
      v.velY = 0;
      v._pitchVel = 0;
      v._slam = clamp(impact * 0.035, 0, 0.22);
      v.speed *= 1 - clamp(impact * 0.035, 0, 0.35);
      events.emit('splash', { x: v.pos.x, z: v.pos.z, intensity: clamp(impact / 9, 0.2, 1) });
      events.emit('boatLand', { vehicle: v, force: clamp(impact / 12, 0, 1) });
      if (impact > 9) v.health -= (impact - 9) * 1.2;
    }
  }

  /* ---------------------------------------------------------------------------
     Atitude: o casco deita na onda
     ------------------------------------------------------------------------ */
  let slopeAlong = 0, slopeSide = 0;
  const rx = Math.cos(v.heading), rz = -Math.sin(v.heading);
  if (ocean && typeof ocean.waveNormal === 'function') {
    ocean.waveNormal(v.pos.x, v.pos.z, _n);
    const ny = Math.max(0.2, _n.y);
    const sx = -_n.x / ny, sz = -_n.z / ny;
    slopeAlong = sx * dx + sz * dz;
    slopeSide = sx * rx + sz * rz;
  } else {
    const hl = spec.len * 0.5, hb = spec.beam * 0.5;
    const at = (x, z) => (ocean ? ocean.surfaceAt(x, z) : fallbackWave(x, z, t));
    slopeAlong = (at(v.pos.x + dx * hl, v.pos.z + dz * hl) - at(v.pos.x - dx * hl, v.pos.z - dz * hl)) / spec.len;
    slopeSide = (at(v.pos.x + rx * hb, v.pos.z + rz * hb) - at(v.pos.x - rx * hb, v.pos.z - rz * hb)) / spec.beam;
  }

  if (!v._boatAir) {
    const accel = (v.speed - prevSpeed) / step;
    const bowRise = v.plane * spec.bow + throttle * 0.035;
    const pitchT = clamp(-slopeAlong * 0.85 - bowRise - accel * 0.004 + (v._slam || 0), -0.34, 0.34);
    const rollT = clamp(slopeSide * 0.80 + steerIn * ratio * spec.lean, -0.42, 0.42);
    v.pitch = damp(v.pitch, pitchT, 6.5, step);
    v.roll = damp(v.roll, rollT, 5.5, step);
    v._slam = (v._slam || 0) * Math.exp(-7 * step);
  } else {
    v.roll = damp(v.roll, steerIn * 0.22, 2.5, step);
  }

  /* ---------------------------------------------------------------------------
     Esteira e pranchada — 'splash' já é renderizado pelo main
     ------------------------------------------------------------------------ */
  v.wake = clamp(v.plane * 0.7 + Math.abs(v.speed) / top * 0.5 + v.drift * 0.6, 0, 1);
  v._wakeT = (v._wakeT || 0) - step;
  if (v.wake > 0.22 && v._wakeT <= 0 && !v._boatAir) {
    v._wakeT = 0.11 + (1 - v.wake) * 0.14;
    const sternX = v.pos.x - dx * spec.len * 0.45;
    const sternZ = v.pos.z - dz * spec.len * 0.45;
    events.emit('splash', { x: sternX, z: sternZ, intensity: v.wake * 0.55 });
    events.emit('wake', { vehicle: v, x: sternX, z: sternZ, intensity: v.wake });
  }

  /* ---------------------------------------------------------------------------
     Painel
     ------------------------------------------------------------------------ */
  v.steerVis = damp(v.steerVis || 0, steerIn * 0.5, 9, step);
  v.rpm = clamp(0.16 + ratio * 0.66 + throttle * 0.20, 0, 1);
  v.reverseLight = v.speed < -0.4;
  v.brakeLight = brake > 0.1 || brakeHold || v.reverseLight;
  v.wheelSpin = 0;
  v.airborne = !!v._boatAir;
  v.grounded = !v._boatAir;
}

/* ---------------------------------------------------------------------------
   Colisão contra cenário (estacas, cascos atracados, quiosques de orla)
   ------------------------------------------------------------------------ */
function _collide(v, city, spec, allowDamage) {
  if (!city) return;
  const list = (typeof city.queryInto === 'function')
    ? city.queryInto(v.pos.x, v.pos.z, spec.radius + 1.4, _scratch)
    : city.colliders;

  let nx = 0, nz = 0, pen = 0;
  for (let i = 0; i < list.length; i++) {
    const h = circleVsAABB(v.pos.x, v.pos.z, spec.radius, list[i]);
    if (!h) continue;
    v.pos.x += h.nx * h.push;
    v.pos.z += h.nz * h.push;
    nx += h.nx * h.push; nz += h.nz * h.push; pen += h.push;
  }
  if (pen <= 0.0001) return;
  const nl = Math.hypot(nx, nz) || 1;
  nx /= nl; nz /= nl;
  const vn = v.vel.x * nx + v.vel.z * nz;
  if (vn >= 0) return;

  v.vel.x -= 1.30 * vn * nx;
  v.vel.z -= 1.30 * vn * nz;
  v.speed *= 0.42;

  const impact = Math.abs(vn);
  if (allowDamage && impact > 5) {
    v.health -= (impact - 5) * 1.5;
    events.emit('crash', { x: v.pos.x, z: v.pos.z, intensity: clamp(impact / 26, 0, 1), nx, nz, vehicle: v });
    events.emit('splash', { x: v.pos.x, z: v.pos.z, intensity: 0.7 });
  }
}

/* ---------------------------------------------------------------------------
   Encalhe: desce pelo gradiente real do terreno até voltar a flutuar.
   É assim que a lancha sai da doca ou da areia sem teleporte.
   ------------------------------------------------------------------------ */
const DIRS8 = [
  [1, 0], [-1, 0], [0, 1], [0, -1],
  [0.7071, 0.7071], [0.7071, -0.7071], [-0.7071, 0.7071], [-0.7071, -0.7071]
];

function _unbeach(v, city, dt) {
  v.speed *= Math.max(0, 1 - 4.5 * dt);
  v.vel.multiplyScalar(Math.max(0, 1 - 4.5 * dt));

  let bestH = city.heightAt(v.pos.x, v.pos.z);
  let bx = 0, bz = 0;
  for (let i = 0; i < DIRS8.length; i++) {
    const dx = DIRS8[i][0], dz = DIRS8[i][1];
    const h = city.heightAt(v.pos.x + dx * 5, v.pos.z + dz * 5);
    if (h < bestH - 0.02) { bestH = h; bx = dx; bz = dz; }
  }
  if (bx === 0 && bz === 0) { bx = 1; bz = 0; }
  const push = 3.2 * dt;
  v.pos.x += bx * push;
  v.pos.z += bz * push;
  v._prevRide = undefined;
}