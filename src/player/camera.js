import * as THREE from 'three';
import { clamp, damp, lerpAngle } from '../core/physics.js';
import { events } from '../core/events.js';

/* ============================================================================
   NEON HARBOR — player/camera.js
   ----------------------------------------------------------------------------
   O olho do jogo. Terceira pessoa com braço de mola, primeira pessoa com bob
   de cabeça, e tudo no meio: colisão contra o mundo, lead de velocidade,
   banking em curva, kick de FOV e shake que decai.

   Correções estruturais:
     • AUTO-ALIGN DO CARRO ESTAVA NA FRENTE. `yaw = heading + π` colocava a
       câmera DIANTE do para-choque olhando para trás. Agora persegue de verdade.
     • OCLUSÃO POR HASH ESPACIAL. raycastBoxes varria os ~1.100 colisores × 8
       amostras por quadro. Agora consulta a vizinhança (city.queryInto) uma vez
       e amostra só contra ela.
     • SEM POP DE COLISÃO. A distância comprimida passa por uma mola própria:
       encostou num muro, encolhe macio; saiu, volta macio.

   Novo:
     • PRIMEIRA PESSOA (V). A pé: olho a 1,62 m, agachado a 1,05, nadando na
       linha d'água, com bob de passo, inclinação de tronco e respiração.
       No carro: hood-cam colada ao para-brisa com lag de guinada.
     • DISTÂNCIA CICLÁVEL (roda do mouse): perto / médio / longe, por modo.
     • LEAD DE VELOCIDADE: o alvo desliza para onde você está indo, então você
       vê a curva antes dela chegar.
     • BANKING: a câmera deita alguns graus na curva — leitura de velocidade
       sem enjoar.
     • MOLA CRÍTICA em vez de damp puro: peso controlado, sem flutuar.
     • AIM OFFSET pronto para o combate: ombro direito, FOV fechado.
     • SHAKE POR RUÍDO, não por Math.random: frequências separadas por eixo,
       decaindo, e silenciado por reduceMotion.

   Contrato preservado: new CameraRig(camera, world, settings), addShake(v),
   update(dt, focus, mode, vehicle, input), get viewYaw().
   Adições: attach({character, movement}), toggleView(), setViewMode(),
   cycleDistance(), setAim(), eyePosition(out), aimDirection(out), .firstPerson,
   .viewMode, .viewPitch, .distance, dispose().
   ========================================================================== */

const DIST_FOOT = [3.1, 4.4, 6.0];
const DIST_CAR = [5.6, 7.6, 10.4];
const EYE = { stand: 1.62, crouch: 1.06, swim: 0.34 };

const _target = new THREE.Vector3();
const _desired = new THREE.Vector3();
const _fwd = new THREE.Vector3();
const _right = new THREE.Vector3();
const _look = new THREE.Vector3();
const _scratch = [];

export class CameraRig {
  constructor(camera, world, settings) {
    this.camera = camera;
    this.world = world;
    this.settings = settings || {};

    this.yaw = Math.PI;
    this.pitch = 0.30;
    this.viewPitch = 0.30;
    this.shake = 0;
    this.bank = 0;
    this.fov = 62;
    this.distance = 4.4;

    this.viewMode = 'third';
    this.firstPerson = false;
    this._distIdx = 1;
    this._aim = false;

    this._lastLook = 0;
    this._vWas = false;
    this._t = 0;
    this._bob = 0;
    this._bobAmp = 0;
    this._distCur = 4.4;
    this._camVel = new THREE.Vector3();
    this._aimDir = new THREE.Vector3(0, 0, -1);
    this._character = null;
    this._movement = null;

    this._onWheel = e => {
      const t = e.target;
      if (t && t.closest && t.closest('#minimap, #fullmap, #dh-dock, .panel, #dbg, #touch')) return;
      this.cycleDistance(e.deltaY > 0 ? 1 : -1);
    };
    addEventListener('wheel', this._onWheel, { passive: true });
  }

  attach(refs) {
    if (!refs) return this;
    if (refs.character) this._character = refs.character;
    if (refs.movement) this._movement = refs.movement;
    return this;
  }

  dispose() { removeEventListener('wheel', this._onWheel); }

  /* ---------------------------------------------------------------------------
     Modos
     ------------------------------------------------------------------------ */
  toggleView() { return this.setViewMode(this.firstPerson ? 'third' : 'first'); }

  setViewMode(mode) {
    const next = mode === 'first';
    if (next === this.firstPerson) return this.firstPerson;
    this.firstPerson = next;
    this.viewMode = next ? 'first' : 'third';
    this._camVel.set(0, 0, 0);
    events.emit('viewChange', { mode: this.viewMode, firstPerson: next });
    return next;
  }

  cycleDistance(dir = 1) {
    const arr = this._carNow ? DIST_CAR : DIST_FOOT;
    this._distIdx = (this._distIdx + (dir > 0 ? 1 : arr.length - 1)) % arr.length;
    return this._distIdx;
  }

  setAim(active) {
    const next = !!active;
    if (next === this._aim) return this;
    this._aim = next;
    return this;
  }

  addShake(v) {
    if (this.settings.reduceMotion) return;
    this.shake = Math.min(1.4, this.shake + Math.abs(v));
  }

  /* origem e direção do tiro / raycast de mira */
  eyePosition(out) { return (out || new THREE.Vector3()).copy(this.camera.position); }
  aimDirection(out) { return (out || new THREE.Vector3()).copy(this._aimDir); }

  get viewYaw() { return this.yaw; }

  /* ---------------------------------------------------------------------------
     Ruído determinístico para o shake
     ------------------------------------------------------------------------ */
  _hash(i) {
    i = (i ^ 61) ^ (i >>> 16);
    i = (i + (i << 3)) | 0;
    i = i ^ (i >>> 4);
    i = Math.imul(i, 0x27d4eb2d);
    i = i ^ (i >>> 15);
    return ((i >>> 0) / 4294967296) * 2 - 1;
  }
  _noise(x) {
    const i = Math.floor(x), f = x - i;
    const u = f * f * (3 - 2 * f);
    return this._hash(i) + (this._hash(i + 1) - this._hash(i)) * u;
  }

  /* ---------------------------------------------------------------------------
     Oclusão contra o mundo (hash espacial)
     ------------------------------------------------------------------------ */
  _occlusion(from, to) {
    const city = this.world && this.world.city;
    if (!city) return 1;
    const dx = to.x - from.x, dy = to.y - from.y, dz = to.z - from.z;
    const len = Math.hypot(dx, dy, dz);
    if (len < 0.001) return 1;
    const list = city.queryInto
      ? city.queryInto(from.x + dx * 0.5, from.z + dz * 0.5, len * 0.5 + 2, _scratch)
      : city.colliders;
    const steps = 8;
    for (let i = 1; i <= steps; i++) {
      const t = i / steps;
      const px = from.x + dx * t, py = from.y + dy * t, pz = from.z + dz * t;
      for (let j = 0; j < list.length; j++) {
        const b = list[j];
        if (py < b.h && Math.abs(px - b.x) < b.hx + 0.25 && Math.abs(pz - b.z) < b.hz + 0.25) {
          return (i - 1) / steps;
        }
      }
    }
    return 1;
  }

  /* ---------------------------------------------------------------------------
     Frame
     ------------------------------------------------------------------------ */
  update(dt, focus, mode, vehicle, input) {
    const step = clamp(dt || 0.016, 0, 0.1);
    this._t += step;
    const car = mode === 'car' && vehicle;
    this._carNow = !!car;

    /* ---- olhar ---- */
    const look = input && input.look ? input.look : { dx: 0, dy: 0 };
    if (Math.abs(look.dx) + Math.abs(look.dy) > 1.5) this._lastLook = 0;
    else this._lastLook += step;
    const sens = 0.0022 * (this.settings.sensitivity || 1) * (this.firstPerson ? 1.12 : 1);
    this.yaw -= look.dx * sens;
    this.pitch = clamp(
      this.pitch + look.dy * sens * (this.settings.invertY ? -1 : 1),
      this.firstPerson ? -1.25 : -0.30,
      this.firstPerson ? 1.25 : 1.18
    );
    this.viewPitch = this.pitch;

    /* ---- alternar primeira/terceira ---- */
    const vNow = !!(input && input.keys && input.keys.has('KeyV'));
    if (vNow && !this._vWas) this.toggleView();
    this._vWas = vNow;

    /* ---- velocidade do foco para o lead ---- */
    let vx = 0, vz = 0, speed = 0;
    if (car) { vx = vehicle.vel.x; vz = vehicle.vel.z; speed = Math.abs(vehicle.speed); }
    else if (this._movement) { vx = this._movement.vel.x; vz = this._movement.vel.z; speed = this._movement.speed; }

    _fwd.set(Math.sin(this.yaw), 0, Math.cos(this.yaw));
    _right.set(-Math.cos(this.yaw), 0, Math.sin(this.yaw));
    const fwdVel = vx * _fwd.x + vz * _fwd.z;
    const latVel = vx * _right.x + vz * _right.z;

    /* ---- personagem some na primeira pessoa a pé ---- */
    if (this._character) {
      if (this.firstPerson && !car) this._character.setVisible(false);
      else if (!car) this._character.setVisible(true);
    }

    let bankTarget = 0;
    let fovTarget = 62;

    if (this.firstPerson) {
      /* ================= PRIMEIRA PESSOA ================= */
      const crouch = this._movement ? this._movement.crouching : false;
      const swim = this._movement ? this._movement.swimming : false;
      const eyeBase = swim ? EYE.swim : crouch ? EYE.crouch : EYE.stand;

      /* bob de passo */
      this._bob += speed * step * (car ? 0 : 2.1);
      this._bobAmp = damp(this._bobAmp, clamp(speed / 7, 0, 1) * (car ? 0 : 1), 6, step);
      const bobY = Math.sin(this._bob * 2) * 0.035 * this._bobAmp;
      const bobX = Math.sin(this._bob) * 0.028 * this._bobAmp;
      const breath = Math.sin(this._t * 1.6) * 0.006 * (1 - this._bobAmp);

      _target.set(
        focus.x + _right.x * bobX,
        focus.y + eyeBase + bobY + breath,
        focus.z + _right.z * bobX
      );

      if (car) {
        /* hood-cam: colada ao para-brisa, com lag de guinada */
        const hx = Math.sin(vehicle.heading), hz = Math.cos(vehicle.heading);
        _target.set(
          vehicle.pos.x - hx * 0.35 + Math.cos(vehicle.heading) * 0.35,
          vehicle.pos.y + 1.16,
          vehicle.pos.z - hz * 0.35 - Math.sin(vehicle.heading) * 0.35
        );
        this.yaw = lerpAngle(this.yaw, vehicle.heading + (this._lastLook > 0.4 ? 0 : 0), 1 - Math.exp(-6 * step));
        fovTarget = 74 + speed * 0.22;
        bankTarget = -(vehicle.steerVis || 0) * speed * 0.0022;
      } else {
        fovTarget = 74 + speed * 0.30;
        bankTarget = -latVel * 0.006;
      }

      _desired.copy(_target);
      this._distCur = 0;
      this.distance = 0;
      this._placeCamera(_desired, _target, step, 220, bankTarget, fovTarget, car ? 0.5 : 0.35);
      return;
    }

    /* ================= TERCEIRA PESSOA ================= */
    const arr = car ? DIST_CAR : DIST_FOOT;
    let baseDist = arr[this._distIdx];
    let height = car ? 2.35 : 1.5;

    /* carro: afasta e sobe com a velocidade */
    if (car) {
      baseDist *= 1 + clamp(speed / 60, 0, 0.42);
      height += clamp(speed * 0.012, 0, 0.7);
      if (this._lastLook > 1.5 && speed > 3) {
        this.yaw = lerpAngle(this.yaw, vehicle.heading, 1 - Math.exp(-2.4 * step));
      }
    }
    if (this._aim) { baseDist *= 0.62; height += 0.06; }

    /* lead: o alvo desliza para onde o corpo vai */
    const leadF = car ? 0.16 : 0.10;
    _target.set(
      focus.x + _fwd.x * fwdVel * leadF + _right.x * latVel * 0.05,
      focus.y + height,
      focus.z + _fwd.z * fwdVel * leadF + _right.z * latVel * 0.05
    );
    if (this._aim) { _target.x += _right.x * -0.34; _target.z += _right.z * -0.34; }

    const cp = Math.cos(this.pitch), sp = Math.sin(this.pitch);
    _desired.set(
      _target.x - _fwd.x * cp * baseDist,
      _target.y + sp * baseDist,
      _target.z - _fwd.z * cp * baseDist
    );

    /* oclusão com mola: comprime macio, solta macio */
    const occ = this._occlusion(_target, _desired);
    const distEff = baseDist * clamp(occ - 0.05, 0.14, 1);
    this._distCur = damp(this._distCur, distEff, occ < 1 ? 22 : 7, step);
    this.distance = this._distCur;
    _desired.set(
      _target.x - _fwd.x * cp * this._distCur,
      _target.y + sp * this._distCur,
      _target.z - _fwd.z * cp * this._distCur
    );

    /* nunca abaixo do chão / deck */
    const city = this.world && this.world.city;
    if (city) {
      const gy = city.heightAt(_desired.x, _desired.z);
      if (_desired.y < gy + 0.42) _desired.y = gy + 0.42;
    }

    fovTarget = (car ? 66 : 62) + clamp(speed * (car ? 0.30 : 0.42), 0, car ? 18 : 12);
    if (this._aim) fovTarget -= 9;
    bankTarget = car
      ? -(vehicle.steerVis || 0) * speed * 0.0016
      : -latVel * 0.004;

    this._placeCamera(_desired, _target, step, car ? 150 : 96, bankTarget, fovTarget, car ? 0.5 : 0.4);
  }

  /* ---------------------------------------------------------------------------
     Mola crítica + shake + banking + FOV
     ------------------------------------------------------------------------ */
  _placeCamera(desired, target, step, stiffness, bankTarget, fovTarget, shakeMul) {
    /* mola criticamente amortecida: peso sem flutuar */
    const omega = Math.sqrt(stiffness);
    const c = 2 * omega * 0.92;
    const ax = (desired.x - this.camera.position.x) * stiffness - this._camVel.x * c;
    const ay = (desired.y - this.camera.position.y) * stiffness - this._camVel.y * c;
    const az = (desired.z - this.camera.position.z) * stiffness - this._camVel.z * c;
    this._camVel.x += ax * step;
    this._camVel.y += ay * step;
    this._camVel.z += az * step;
    this.camera.position.x += this._camVel.x * step;
    this.camera.position.y += this._camVel.y * step;
    this.camera.position.z += this._camVel.z * step;

    /* shake por ruído, eixos em frequências distintas */
    if (this.shake > 0.001 && !this.settings.reduceMotion) {
      const t = this._t;
      const a = this.shake * shakeMul;
      this.camera.position.x += this._noise(t * 41.0) * a * 0.34;
      this.camera.position.y += this._noise(t * 47.0 + 13.7) * a * 0.26;
      this.camera.position.z += this._noise(t * 37.0 + 71.3) * a * 0.34;
      this.shake *= Math.exp(-5.2 * step);
    } else {
      this.shake = 0;
    }

    /* banking */
    this.bank = damp(this.bank, clamp(bankTarget, -0.16, 0.16), 5, step);

    /* olhar */
    _look.copy(target);
    this.camera.lookAt(_look);
    if (Math.abs(this.bank) > 0.0005) this.camera.rotateZ(this.bank);

    /* direção de mira para combate / raycast */
    this._aimDir.copy(_look).sub(this.camera.position).normalize();

    /* FOV */
    this.fov = damp(this.fov, fovTarget, 4, step);
    if (Math.abs(this.camera.fov - this.fov) > 0.04) {
      this.camera.fov = this.fov;
      this.camera.updateProjectionMatrix();
    }
  }
}