import * as THREE from 'three';
import { GRAVITY, circleVsAABB, clamp, damp, lerpAngle } from '../core/physics.js';
import { events } from '../core/events.js';

/* ============================================================================
   NEON HARBOR — player/movement.js
   ----------------------------------------------------------------------------
   O controller a pé da Mara. Continua devolvendo os mesmos campos que o main e
   o personagem já leem, mas o corpo passa a ter intenção, peso e limite.

   Correções estruturais:
     • COLISÃO LOCAL. resolveCircle() varria os ~1.100 colisores da cidade todo
       quadro para UMA pessoa. Agora usa o hash espacial (city.queryInto) e testa
       só a vizinhança; o array completo vira fallback.
     • QUEDA DETECTADA. `grounded` só era escrito quando o pé tocava o chão — ao
       sair de uma rampa ele ficava TRUE para sempre e a Mara corria no ar.
       Agora o estado é reconstruído a cada passo.
     • ZERO ALOCAÇÃO. O update devolvia um objeto novo por quadro; agora devolve
       um estado reutilizado.

   O que passa a existir:
     • AGACHAR. Velocidade baixa, raio de colisão menor, silhueta rebaixada.
     • ROLAR. Esquiva com impulso, janela de invulnerabilidade e custo de fôlego.
     • ESCALAR. Correndo contra um obstáculo baixo (mureta, banco, caixote) ela
       apoia e passa por cima em vez de travar — com arco vertical e checagem do
       lado de chegada.
     • MERGULHAR. Na água, segurar agachar afunda; soltar sobe. Fôlego drena
       embaixo e recupera na superfície; acabou o ar, começa o dano.
     • FÔLEGO. Sprint e rolagem gastam energia, que volta depois de um respiro.
     • COYOTE + BUFFER. Pular logo depois de sair da borda ainda funciona, e
       apertar pulo um pouco antes de aterrissar já fica engatilhado.
     • SUPERFÍCIE. Areia segura, deck de ponte escorrega menos, pista é lisa.
     • QUEDA COM CONSEQUÊNCIA. Aterrissar forte emite dano e evento de impacto.
     • CORPO COMO OBSTÁCULO. Viaturas e o próprio carro empurram a Mara em vez de
       atravessá-la.

   Contrato preservado: new Movement(world), .pos, .vel, .heading, .speed,
   .grounded, .swimming, update(dt, input, camYaw, audio).
   Adições: .crouching, .sprinting, .diving, .rolling, .vaulting, .invulnerable,
   .stamina, .breath, .surface, .state, requestRoll(), teleport(), reset(),
   attach({ character, traffic }).
   ========================================================================== */

const _scratch = [];
const _state = {
  x: 0, y: 0, z: 0, heading: 0, speed: 0,
  grounded: true, swimming: false, crouching: false, diving: false
};

const RADIUS_STAND = 0.42;
const RADIUS_CROUCH = 0.34;
const SPEED = { walk: 3.4, sprint: 7.2, crouch: 1.7, swim: 2.8, dive: 2.2 };
const SURFACE_MUL = { asphalt: 1, deck: 0.98, sidewalk: 1, runway: 1.02, sand: 0.72, water: 0.6 };

const COYOTE = 0.12;
const JUMP_BUFFER = 0.14;
const ROLL_TIME = 0.46;
const VAULT_TIME = 0.34;

export class Movement {
  constructor(world) {
    this.world = world;
    this.pos = new THREE.Vector3(world.city.spawn.x, 0.15, world.city.spawn.z);
    this.vel = new THREE.Vector3();
    this.heading = 0;
    this.speed = 0;
    this.grounded = true;
    this.swimming = false;

    this.crouching = false;
    this.sprinting = false;
    this.diving = false;
    this.rolling = false;
    this.vaulting = false;
    this.invulnerable = false;
    this.surface = 'sidewalk';
    this.state = 'ground';
    this.verticalSpeed = 0;

    this.stamina = 1;
    this.breath = 1;

    this._character = null;
    this._traffic = null;

    this._stepAcc = 0;
    this._wasSwim = false;
    this._wasGrounded = true;
    this._coyote = 0;
    this._buffer = 0;
    this._restT = 0;
    this._drownT = 0;
    this._qWas = false;
    this._padRollWas = false;
    this._roll = null;
    this._vault = null;
    this._rollDir = 1;
    this._landVy = 0;
    this._t = 0;
  }

  /* ligação opcional: dirige a pose e colide com o trânsito sem tocar no main */
  attach(refs) {
    if (!refs) return this;
    if (refs.character) this._character = refs.character;
    if (refs.traffic) this._traffic = refs.traffic;
    return this;
  }

  teleport(x, z) {
    const y = this.world.city.heightAt(x, z);
    this.pos.set(x, Math.max(y, -0.2), z);
    this.vel.set(0, 0, 0);
    this._roll = null; this._vault = null;
    this.rolling = false; this.vaulting = false;
    this.diving = false;
    this.grounded = true;
    return this;
  }

  reset() {
    const s = this.world.city.spawn;
    this.teleport(s.x, s.z);
    this.heading = 0;
    this.stamina = 1;
    this.breath = 1;
    this.crouching = false;
    this.sprinting = false;
    this.invulnerable = false;
    this._drownT = 0;
    if (this._character) this._character.reset();
    return this;
  }

  /* pedido externo de esquiva (touch/combate podem chamar) */
  requestRoll(dx = 0, dz = 0) {
    if (this.rolling || this.vaulting || this.swimming || this.stamina < 0.18) return false;
    let ax = dx, az = dz;
    if (!ax && !az) { ax = Math.sin(this.heading); az = Math.cos(this.heading); }
    const l = Math.hypot(ax, az) || 1;
    this._roll = { t: ROLL_TIME, dx: ax / l, dz: az / l };
    this.rolling = true;
    this.invulnerable = true;
    this.stamina = clamp(this.stamina - 0.18, 0, 1);
    this._rollDir = (ax * Math.cos(this.heading) - az * Math.sin(this.heading)) >= 0 ? 1 : -1;
    if (this._character) this._character.playRoll(this._rollDir);
    events.emit('playerRoll', { x: this.pos.x, z: this.pos.z, dir: this._rollDir });
    return true;
  }

  /* ---------------------------------------------------------------------------
     Frame
     ------------------------------------------------------------------------ */
  update(dt, input, camYaw, audio) {
    const step = clamp(dt || 0.016, 0, 0.1);
    this._t += step;
    const city = this.world.city;

    /* ---- entrada ---- */
    const mv = input && input.move ? input.move : { x: 0, y: 0 };
    const sin = Math.sin(camYaw), cos = Math.cos(camYaw);
    let wx = sin * mv.y - cos * mv.x;
    let wz = cos * mv.y + sin * mv.x;
    const wl = Math.hypot(wx, wz);
    if (wl > 1) { wx /= wl; wz /= wl; }
    const wants = wl > 0.08;

    const crouchKey = !!(input && input.keys &&
      (input.keys.has('ControlLeft') || input.keys.has('ControlRight') || input.keys.has('KeyC')));
    const sprintKey = !!(input && input.sprint);

    /* rolagem: Q ou B do gamepad, com detecção de borda própria */
    const qNow = !!(input && input.keys && input.keys.has('KeyQ'));
    const padNow = !!(input && input.pad && input.pad.hbHeld);
    if ((qNow && !this._qWas) || (padNow && !this._padRollWas)) {
      this.requestRoll(wants ? wx : 0, wants ? wz : 0);
    }
    this._qWas = qNow;
    this._padRollWas = padNow;

    /* ---- água ---- */
    const inWater = city.inWater(this.pos.x, this.pos.z);
    const wasSwim = this.swimming;
    this.swimming = inWater;
    if (inWater && !wasSwim) {
      audio.splash();
      events.emit('splash', { x: this.pos.x, z: this.pos.z, intensity: 0.8 });
      this.diving = false;
      this._roll = null; this.rolling = false;
      this._vault = null; this.vaulting = false;
    } else if (!inWater && wasSwim) {
      audio.splash();
      events.emit('splash', { x: this.pos.x, z: this.pos.z, intensity: 0.5 });
      this.diving = false;
      this.breath = clamp(this.breath + 0.2, 0, 1);
    }

    /* superfície sob os pés */
    if (typeof city.surfaceAt === 'function') {
      const s = city.surfaceAt(this.pos.x, this.pos.z);
      this.surface = s.kind || 'asphalt';
    }
    const surfMul = SURFACE_MUL[this.surface] !== undefined ? SURFACE_MUL[this.surface] : 1;

    /* ---- estados com tempo próprio ---- */
    if (this._vault) {
      this._advanceVault(step);
    } else if (this._roll) {
      this._advanceRoll(step);
    } else if (inWater) {
      this._swim(step, wx, wz, wants, crouchKey, audio);
    } else {
      this._walk(step, input, wx, wz, wants, crouchKey, sprintKey, surfMul, audio);
    }

    /* ---- colisão com cenário ---- */
    if (!this._vault) this._collideWorld(city);
    /* ---- corpos de veículo ---- */
    this._collideVehicles(step);

    /* ---- limites ---- */
    const b = city.bounds;
    this.pos.x = clamp(this.pos.x, b.x0, b.x1);
    this.pos.z = clamp(this.pos.z, b.z0, b.z1);

    /* ---- vertical ---- */
    if (!this._vault && !this.swimming) this._vertical(step, city, input, audio);
    else if (this.swimming) this.grounded = false;

    /* ---- velocidade e orientação ---- */
    this.speed = Math.hypot(this.vel.x, this.vel.z);
    if (this.speed > 0.4 && !this.rolling) {
      this.heading = lerpAngle(this.heading, Math.atan2(this.vel.x, this.vel.z), 1 - Math.exp(-13 * step));
    }

    /* ---- fôlego ---- */
    if (this.sprinting && this.speed > 4.5) {
      this.stamina = clamp(this.stamina - 0.22 * step, 0, 1);
      this._restT = 0;
    } else {
      this._restT += step;
      if (this._restT > 0.7) this.stamina = clamp(this.stamina + 0.17 * step, 0, 1);
    }

    /* ---- ar ---- */
    if (this.diving) {
      this.breath = clamp(this.breath - 0.12 * step, 0, 1);
      if (this.breath <= 0) {
        this._drownT += step;
        if (this._drownT > 1.1) {
          this._drownT = 0;
          events.emit('playerDamage', { amount: 9, reason: 'afogamento', x: this.pos.x, z: this.pos.z });
        }
      }
    } else {
      this._drownT = 0;
      this.breath = clamp(this.breath + (this.swimming ? 0.35 : 0.8) * step, 0, 1);
    }

    /* ---- passos ---- */
    if (this.grounded && this.speed > 0.8 && !this.swimming && !this.rolling) {
      this._stepAcc += this.speed * step;
      const stride = this.crouching ? 1.5 : this.speed > 5 ? 2.4 : 2.1;
      if (this._stepAcc > stride) {
        this._stepAcc = 0;
        audio.step(this.speed > 5);
        events.emit('footstep', { x: this.pos.x, z: this.pos.z, surface: this.surface, run: this.speed > 5 });
      }
    }

    /* ---- pose ---- */
    if (this._character) {
      this._character.setCrouch(this.crouching ? 1 : 0);
    }

    this._wasSwim = inWater;
    this._wasGrounded = this.grounded;
    this.invulnerable = this.rolling || this.vaulting;

    this.state = this._vault ? 'vault'
      : this._roll ? 'roll'
        : this.swimming ? (this.diving ? 'dive' : 'swim')
          : !this.grounded ? 'air'
            : this.crouching ? 'crouch'
              : this.speed < 0.35 ? 'idle'
                : this.sprinting ? 'sprint' : 'walk';

    _state.x = this.pos.x; _state.y = this.pos.y; _state.z = this.pos.z;
    _state.heading = this.heading;
    _state.speed = this.speed;
    _state.grounded = this.grounded;
    _state.swimming = this.swimming;
    _state.crouching = this.crouching;
    _state.diving = this.diving;
    return _state;
  }

  /* ---------------------------------------------------------------------------
     Locomoção em terra / ar
     ------------------------------------------------------------------------ */
  _walk(dt, input, wx, wz, wants, crouchKey, sprintKey, surfMul, audio) {
    this.crouching = crouchKey && this.grounded;
    this.sprinting = sprintKey && wants && !this.crouching && this.stamina > 0.04;

    const target = (this.crouching ? SPEED.crouch : this.sprinting ? SPEED.sprint : SPEED.walk) * surfMul;
    const k = 1 - Math.exp(-(this.grounded ? 12 : 3.6) * dt);
    this.vel.x += (wx * target - this.vel.x) * k;
    this.vel.z += (wz * target - this.vel.z) * k;

    /* atrito extra quando não há comando */
    if (!wants && this.grounded) {
      const f = Math.exp(-9 * dt);
      this.vel.x *= f; this.vel.z *= f;
    }

    this.pos.x += this.vel.x * dt;
    this.pos.z += this.vel.z * dt;

    /* coyote e buffer de pulo */
    this._coyote = this.grounded ? COYOTE : Math.max(0, this._coyote - dt);
    if (input && input.consume('jump')) this._buffer = JUMP_BUFFER;
    else this._buffer = Math.max(0, this._buffer - dt);

    if (this._buffer > 0 && this._coyote > 0 && !this.crouching) {
      this._buffer = 0; this._coyote = 0;
      this.vel.y = 7.4;
      this.grounded = false;
      audio.jump();
      events.emit('playerJump', { x: this.pos.x, z: this.pos.z });
    }

    /* escalada automática contra obstáculo baixo */
    if (this.grounded && wants && this.speed > 2.4 && !this.crouching) this._tryVault(wx, wz);
  }

  _tryVault(wx, wz) {
    const city = this.world.city;
    const list = city.queryInto
      ? city.queryInto(this.pos.x, this.pos.z, 2.2, _scratch)
      : city.colliders;
    const r = RADIUS_STAND;
    const ax = this.pos.x + wx * 0.55, az = this.pos.z + wz * 0.55;

    for (let i = 0; i < list.length; i++) {
      const b = list[i];
      if (b.h < 0.45 || b.h > 1.55) continue;
      if (Math.abs(ax - b.x) >= b.hx + r || Math.abs(az - b.z) >= b.hz + r) continue;

      /* profundidade do obstáculo na direção do movimento + margem de chegada */
      const depth = Math.abs(wx) > Math.abs(wz) ? b.hx * 2 : b.hz * 2;
      const dist = depth + 1.0;
      const tx = this.pos.x + wx * dist;
      const tz = this.pos.z + wz * dist;

      const topY = b.h + 0.02;
      const landY = city.heightAt(tx, tz);
      if (topY - landY > 2.2) continue;

      /* lado de chegada precisa estar livre */
      let blocked = false;
      for (let j = 0; j < list.length; j++) {
        const o = list[j];
        if (o === b) continue;
        if (Math.abs(tx - o.x) < o.hx + r && Math.abs(tz - o.z) < o.hz + r) { blocked = true; break; }
      }
      if (blocked) continue;

      this._vault = {
        t: VAULT_TIME,
        x0: this.pos.x, z0: this.pos.z, y0: this.pos.y,
        x1: tx, z1: tz, y1: Math.max(landY, topY - 0.05),
        peak: topY + 0.35
      };
      this.vaulting = true;
      this.vel.y = 0;
      this.stamina = clamp(this.stamina - 0.08, 0, 1);
      events.emit('playerVault', { x: this.pos.x, z: this.pos.z, height: b.h });
      return;
    }
  }

  _advanceVault(dt) {
    const v = this._vault;
    v.t -= dt;
    const p = clamp(1 - v.t / VAULT_TIME, 0, 1);
    const e = p * p * (3 - 2 * p);
    this.pos.x = v.x0 + (v.x1 - v.x0) * e;
    this.pos.z = v.z0 + (v.z1 - v.z0) * e;
    this.pos.y = v.y0 + (v.y1 - v.y0) * e + Math.sin(p * Math.PI) * Math.max(0.25, v.peak - Math.max(v.y0, v.y1));
    this.vel.x *= 0.9; this.vel.z *= 0.9;
    this.grounded = false;
    this.crouching = false;
    if (v.t <= 0) {
      this.pos.set(v.x1, v.y1, v.z1);
      this._vault = null;
      this.vaulting = false;
      this.grounded = true;
      this.vel.y = 0;
    }
  }

  _advanceRoll(dt) {
    const r = this._roll;
    r.t -= dt;
    const p = clamp(1 - r.t / ROLL_TIME, 0, 1);
    const burst = 9.2 * (1 - p * p);
    this.vel.x = r.dx * burst;
    this.vel.z = r.dz * burst;
    this.pos.x += this.vel.x * dt;
    this.pos.z += this.vel.z * dt;
    this.crouching = true;
    if (r.t <= 0) {
      this._roll = null;
      this.rolling = false;
      this.crouching = false;
    }
  }

  /* ---------------------------------------------------------------------------
     Nado e mergulho
     ------------------------------------------------------------------------ */
  _swim(dt, wx, wz, wants, crouchKey, audio) {
    const ocean = this.world.city.ocean;
    const surf = ocean ? ocean.surfaceAt(this.pos.x, this.pos.z) : -0.32;

    this.diving = crouchKey && this.breath > 0.02;
    this.crouching = false;
    this.sprinting = false;
    this.rolling = false;

    const target = (this.diving ? SPEED.dive : SPEED.swim) * (wants ? 1 : 0);
    const k = 1 - Math.exp(-5 * dt);
    this.vel.x += (wx * target - this.vel.x) * k;
    this.vel.z += (wz * target - this.vel.z) * k;
    this.pos.x += this.vel.x * dt;
    this.pos.z += this.vel.z * dt;

    const targetY = this.diving ? surf - 1.5 : surf - 0.14;
    this.pos.y = damp(this.pos.y, targetY, this.diving ? 3.2 : 7, dt);
    this.vel.y = 0;
    this.grounded = false;
    this._coyote = 0;

    /* bolhas ao mergulhar */
    if (this.diving && Math.random === undefined) { /* nunca: mantém determinismo */ }
    if (this.diving) {
      this._stepAcc += dt * 2;
      if (this._stepAcc > 1.4) {
        this._stepAcc = 0;
        events.emit('splash', { x: this.pos.x, z: this.pos.z, intensity: 0.25 });
      }
    }
    this._wasGrounded = false;
    if (audio && this.diving) audio.wind(0);
  }

  /* ---------------------------------------------------------------------------
     Vertical: gravidade, aterrissagem e dano de queda
     ------------------------------------------------------------------------ */
  _vertical(dt, city, input, audio) {
    const ground = city.heightAt(this.pos.x, this.pos.z);

    this.vel.y -= GRAVITY * dt;
    this.pos.y += this.vel.y * dt;
    this.verticalSpeed = this.vel.y;

    if (this.pos.y <= ground) {
      const impact = -this.vel.y;
      this.pos.y = ground;
      this.vel.y = 0;
      if (!this._wasGrounded) {
        this._landVy = impact;
        if (impact > 3) {
          audio.step(true);
          events.emit('playerLand', { x: this.pos.x, z: this.pos.z, force: clamp(impact / 16, 0, 1) });
        }
        if (impact > 13) {
          events.emit('playerDamage', { amount: (impact - 13) * 3.2, reason: 'queda', x: this.pos.x, z: this.pos.z });
        }
      }
      this.grounded = true;
      this._coyote = COYOTE;
    } else {
      /* saiu da borda: agora é queda de verdade */
      this.grounded = this.pos.y - ground < 0.03;
      if (!this.grounded) this.crouching = false;
    }
  }

  /* ---------------------------------------------------------------------------
     Colisão
     ------------------------------------------------------------------------ */
  _collideWorld(city) {
    const r = this.crouching || this.rolling ? RADIUS_CROUCH : RADIUS_STAND;
    const list = city.queryInto ? city.queryInto(this.pos.x, this.pos.z, r + 1.6, _scratch) : city.colliders;
    for (let i = 0; i < list.length; i++) {
      const b = list[i];
      /* obstáculos baixos já resolvidos por escalada não travam o corpo */
      if (this.vaulting) continue;
      const h = circleVsAABB(this.pos.x, this.pos.z, r, b);
      if (!h) continue;
      this.pos.x += h.nx * h.push;
      this.pos.z += h.nz * h.push;
      const dot = this.vel.x * h.nx + this.vel.z * h.nz;
      if (dot < 0) { this.vel.x -= h.nx * dot; this.vel.z -= h.nz * dot; }
    }
  }

  _collideVehicles(dt) {
    if (this.vaulting) return;
    const game = this.world.game;
    const police = this.world.police;
    const r = this.crouching ? RADIUS_CROUCH : RADIUS_STAND;

    const push = (v, damage) => {
      if (!v || v.slot < 0) return;
      const dx = this.pos.x - v.pos.x, dz = this.pos.z - v.pos.z;
      const d = Math.hypot(dx, dz);
      const R = 1.75 + r;
      if (d >= R || d <= 0.001) return;
      const nx = dx / d, nz = dz / d;
      const pen = R - d;
      this.pos.x += nx * pen;
      this.pos.z += nz * pen;
      const sp = Math.abs(v.speed);
      if (sp > 3) {
        this.vel.x += nx * sp * 0.35;
        this.vel.z += nz * sp * 0.35;
        if (damage && !this.invulnerable) {
          events.emit('playerDamage', { amount: sp * 1.6, reason: 'atropelamento', x: this.pos.x, z: this.pos.z });
        }
      }
    };

    if (game && game.mode === 'foot' && game.playerCar) push(game.playerCar, false);
    if (police && police.units) for (let i = 0; i < police.units.length; i++) push(police.units[i], true);
    if (this._traffic && this._traffic.cars) {
      const cars = this._traffic.cars;
      for (let i = 0; i < cars.length; i++) push(cars[i], false);
    }
  }
}