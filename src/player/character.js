import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { clamp, damp } from '../core/physics.js';

/* ============================================================================
   NEON HARBOR — player/character.js
   ----------------------------------------------------------------------------
   Mara Vex. Rig articulado de dois segmentos por membro, animação 100%
   procedural, cores por vértice.

   O que muda em relação à versão anterior:
     • ESQUELETO DE VERDADE. Antes eram quatro caixas girando no quadril e no
       ombro: pernas de pau, sem joelho nem cotovelo. Agora cada perna tem
       quadril→joelho→tornozelo e cada braço ombro→cotovelo, com o pé compensando
       a flexão para assentar no chão. É o que separa "boneco andando" de
       "pessoa andando".
     • CONTRA-ROTAÇÃO. Quadril e ombros giram em oposição, a coluna inclina e o
       corpo bob-eleva duas vezes por ciclo. Sem isso o andar parece robô.
     • CORES POR VÉRTICE. Jaqueta, camisa, gola, cinto, joelheira e tênis vivem
       na MESMA geometria com um atributo de cor. Trocar de roupa é reescrever
       faixas do buffer — um draw call por parte, não um material por cor.
     • POSES COM TRANSIÇÃO. Idle, andar, correr, sprint, ar, nado, agachar,
       rolar, mira, ferida e colapso são alvos numéricos amortecidos, não `if`
       trocando pose seca. Entrar na água ou aterrissar interpola sozinho.
     • ATERRISSAGEM COM PESO. Velocidade vertical vira compressão de mola nos
       joelhos e achatamento do corpo, que se recupera.
     • DETERMINISMO. O idle usava performance.now() e continuava respirando com
       o jogo pausado. Agora usa relógio acumulado do próprio update.
     • SOMBRA DE CONTATO. Disco que encolhe e esmaece conforme ela sobe — mantém
       o pé lido no chão mesmo com sombras desligadas no tier baixo.

   Contrato preservado: new Character(scene), .group, .visible, setVisible(v),
   update(dt, state) com { x, y, z, heading, speed, grounded, swimming }.
   Adições: setOutfit(), setHairStyle(), setCrouch(), setAim(), playRoll(),
   playHurt(), playDeath(), reset(), setDetail(), dispose().
   ========================================================================== */

const TAU = Math.PI * 2;

const DEFAULT_OUTFIT = {
  skin: 0xc98d6b,
  jacket: 0x0fd1b2,
  shirt: 0x0d141c,
  accent: 0xff2e88,
  pants: 0x16202a,
  knee: 0x22303a,
  shoes: 0xe8d5b5,
  sole: 0x2a3038,
  hair: 0x2a1c14,
  visor: 0x0a1016,
  belt: 0x3a2a20,
  buckle: 0xffb347,
  band: 0xff2e88
};

/* proporções: origem nos pés, topo da cabeça ~1,78 m */
const HIP_Y = 0.86;
const THIGH = 0.40;
const SHIN = 0.38;
const SPINE_Y = 0.06;
const SHOULDER_Y = 0.42;
const UPPER = 0.28;
const FORE = 0.26;
const NECK_Y = 0.52;

/* ---------------------------------------------------------------------------
   Construtor de partes com etiqueta de cor
   ------------------------------------------------------------------------ */
class PartBuilder {
  constructor() { this.geos = []; this.tags = []; }

  add(geo, tag, x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0) {
    if (rx) geo.rotateX(rx);
    if (ry) geo.rotateY(ry);
    if (rz) geo.rotateZ(rz);
    geo.translate(x, y, z);
    this.geos.push(geo);
    this.tags.push(tag);
    return this;
  }
  box(w, h, d, tag, x, y, z, rx, ry, rz) { return this.add(new THREE.BoxGeometry(w, h, d), tag, x, y, z, rx, ry, rz); }
  ball(r, tag, x, y, z, seg = 8) { return this.add(new THREE.SphereGeometry(r, seg, Math.max(4, seg - 2)), tag, x, y, z); }
  cyl(rt, rb, h, tag, x, y, z, seg = 7, rx = 0, rz = 0) { return this.add(new THREE.CylinderGeometry(rt, rb, h, seg), tag, x, y, z, rx, 0, rz); }

  build() {
    const geo = mergeGeometries(this.geos, false);
    const n = geo.attributes.position.count;
    geo.setAttribute('color', new THREE.BufferAttribute(new Float32Array(n * 3), 3));
    const ranges = [];
    let off = 0;
    for (let i = 0; i < this.geos.length; i++) {
      const c = this.geos[i].attributes.position.count;
      ranges.push({ tag: this.tags[i], start: off, count: c });
      off += c;
      this.geos[i].dispose();
    }
    this.geos.length = 0;
    this.tags.length = 0;
    return { geo, ranges };
  }
}

export class Character {
  constructor(scene) {
    this.scene = scene;
    this.outfit = Object.assign({}, DEFAULT_OUTFIT);
    this._c = new THREE.Color();
    this._parts = [];
    this._detail = 1;
    this._t = 0;
    this.phase = 0;
    this.visible = true;

    /* um material só: a cor vem do atributo por vértice */
    this.mat = new THREE.MeshLambertMaterial({ vertexColors: true });

    this.group = new THREE.Group();
    this.root = new THREE.Group();
    this.group.add(this.root);
    scene.add(this.group);

    this._buildRig();
    this._applyOutfit();

    /* sombra de contato vive fora do rig: não gira com o corpo */
    const sg = new THREE.CircleGeometry(0.34, 14);
    sg.rotateX(-Math.PI / 2);
    this.shadowMat = new THREE.MeshBasicMaterial({ color: 0x03080e, transparent: true, opacity: 0.34, depthWrite: false });
    this.shadow = new THREE.Mesh(sg, this.shadowMat);
    this.shadow.renderOrder = 1;
    scene.add(this.shadow);

    /* estado de animação */
    this._prevY = 0;
    this._prevHeading = 0;
    this._vy = 0;
    this._turn = 0;
    this._groundY = 0;
    this._wasGrounded = true;
    this._squash = 0;
    this._crouch = 0;
    this._crouchT = 0;
    this._roll = 0;
    this._rollDir = 1;
    this._hurt = 0;
    this._dead = false;
    this._deadT = 0;
    this._aim = false;
    this._aimYaw = 0;
    this._aimPitch = 0;
    this._hairStyle = 0;
  }

  /* ---------------------------------------------------------------------------
     Rig
     ------------------------------------------------------------------------ */
  _mesh(part, parent, x = 0, y = 0, z = 0, shadow = true) {
    const m = new THREE.Mesh(part.geo, this.mat);
    m.position.set(x, y, z);
    m.castShadow = shadow;
    m.receiveShadow = false;
    m.userData.ranges = part.ranges;
    parent.add(m);
    this._parts.push(m);
    return m;
  }

  _joint(parent, x, y, z) {
    const g = new THREE.Group();
    g.position.set(x, y, z);
    parent.add(g);
    return g;
  }

  _buildRig() {
    /* ---- quadril: pelve + cinto + fivela ---- */
    this.hips = this._joint(this.root, 0, HIP_Y, 0);
    let b = new PartBuilder();
    b.box(0.30, 0.20, 0.22, 'pants', 0, -0.02, 0);
    b.box(0.32, 0.06, 0.24, 'belt', 0, 0.07, 0);
    b.box(0.07, 0.05, 0.03, 'buckle', 0, 0.07, 0.13);
    this._mesh(b.build(), this.hips);

    /* ---- coluna: jaqueta, camisa, gola, faixa de acento ---- */
    this.spine = this._joint(this.hips, 0, SPINE_Y, 0);
    b = new PartBuilder();
    b.box(0.38, 0.42, 0.24, 'jacket', 0, 0.24, 0);
    b.box(0.34, 0.16, 0.23, 'shirt', 0, 0.02, 0.005);
    b.box(0.30, 0.07, 0.25, 'jacket', 0, 0.46, 0);
    b.box(0.05, 0.34, 0.02, 'accent', -0.13, 0.24, 0.125);
    b.box(0.05, 0.34, 0.02, 'accent', 0.13, 0.24, 0.125);
    b.box(0.14, 0.10, 0.06, 'shirt', 0, 0.44, 0.11);
    this.torsoMesh = this._mesh(b.build(), this.spine);

    /* ---- pescoço + cabeça: pele, viseira, cabelo, orelhas ---- */
    this.neck = this._joint(this.spine, 0, NECK_Y, 0);
    b = new PartBuilder();
    b.cyl(0.055, 0.06, 0.08, 'skin', 0, 0.02, 0, 6);
    b.ball(0.155, 'skin', 0, 0.16, 0, 10);
    b.box(0.06, 0.05, 0.05, 'skin', 0, 0.14, 0.14);
    b.box(0.04, 0.06, 0.03, 'skin', -0.15, 0.16, 0);
    b.box(0.04, 0.06, 0.03, 'skin', 0.15, 0.16, 0);
    b.box(0.27, 0.055, 0.06, 'visor', 0, 0.19, 0.125);
    b.box(0.31, 0.10, 0.30, 'hair', 0, 0.27, -0.01);
    b.box(0.30, 0.14, 0.08, 'hair', 0, 0.19, -0.13);
    this.headMesh = this._mesh(b.build(), this.neck);

    /* ---- rabo de cavalo em dois elos: balanço secundário ---- */
    this.ponyA = this._joint(this.neck, 0, 0.20, -0.16);
    b = new PartBuilder();
    b.box(0.10, 0.20, 0.10, 'hair', 0, -0.10, 0);
    this._mesh(b.build(), this.ponyA, 0, 0, 0, false);
    this.ponyB = this._joint(this.ponyA, 0, -0.20, 0);
    b = new PartBuilder();
    b.box(0.085, 0.20, 0.085, 'hair', 0, -0.10, 0);
    b.box(0.10, 0.04, 0.10, 'band', 0, -0.01, 0);
    this._mesh(b.build(), this.ponyB, 0, 0, 0, false);

    /* ---- braços ---- */
    const arm = (side) => {
      const shoulder = this._joint(this.spine, side * 0.245, SHOULDER_Y, 0);
      let p = new PartBuilder();
      p.box(0.115, UPPER, 0.115, 'jacket', 0, -UPPER * 0.5, 0);
      p.box(0.135, 0.09, 0.135, 'jacket', 0, -0.02, 0);
      this._mesh(p.build(), shoulder);

      const elbow = this._joint(shoulder, 0, -UPPER, 0);
      p = new PartBuilder();
      p.box(0.098, FORE, 0.098, 'skin', 0, -FORE * 0.5, 0);
      p.box(0.108, 0.045, 0.108, 'band', 0, -FORE + 0.03, 0);
      p.box(0.095, 0.09, 0.10, 'skin', 0, -FORE - 0.045, 0.01);
      this._mesh(p.build(), elbow);
      return { shoulder, elbow };
    };
    const aL = arm(-1), aR = arm(1);
    this.armL = aL.shoulder; this.foreL = aL.elbow;
    this.armR = aR.shoulder; this.foreR = aR.elbow;

    /* ---- pernas ---- */
    const leg = (side) => {
      const hip = this._joint(this.hips, side * 0.105, -0.06, 0);
      let p = new PartBuilder();
      p.box(0.145, THIGH, 0.15, 'pants', 0, -THIGH * 0.5, 0);
      this._mesh(p.build(), hip);

      const knee = this._joint(hip, 0, -THIGH, 0);
      p = new PartBuilder();
      p.box(0.125, SHIN, 0.13, 'pants', 0, -SHIN * 0.5, 0);
      p.box(0.14, 0.09, 0.05, 'knee', 0, -0.03, 0.07);
      this._mesh(p.build(), knee);

      const ankle = this._joint(knee, 0, -SHIN, 0);
      p = new PartBuilder();
      p.box(0.14, 0.09, 0.25, 'shoes', 0, -0.035, 0.045);
      p.box(0.145, 0.03, 0.26, 'sole', 0, -0.075, 0.045);
      this._mesh(p.build(), ankle, 0, 0, 0, false);
      return { hip, knee, ankle };
    };
    const lL = leg(-1), lR = leg(1);
    this.legL = lL.hip; this.kneeL = lL.knee; this.footL = lL.ankle;
    this.legR = lR.hip; this.kneeR = lR.knee; this.footR = lR.ankle;
  }

  /* ---------------------------------------------------------------------------
     Aparência
     ------------------------------------------------------------------------ */
  _applyOutfit() {
    const c = this._c;
    for (const m of this._parts) {
      const attr = m.geometry.attributes.color;
      const arr = attr.array;
      for (const r of m.userData.ranges) {
        c.setHex(this.outfit[r.tag] !== undefined ? this.outfit[r.tag] : 0xffffff);
        const end = r.start + r.count;
        for (let i = r.start; i < end; i++) {
          arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b;
        }
      }
      attr.needsUpdate = true;
    }
  }

  setOutfit(patch) {
    if (!patch) return this;
    let changed = false;
    for (const k in patch) {
      if (k in this.outfit && this.outfit[k] !== patch[k]) { this.outfit[k] = patch[k]; changed = true; }
    }
    if (changed) this._applyOutfit();
    return this;
  }

  setHairStyle(i) {
    this._hairStyle = clamp(i | 0, 0, 2);
    const pony = this._hairStyle !== 1;
    this.ponyA.visible = pony && this._detail > 0.4;
    this.ponyB.visible = this._hairStyle === 0 && this._detail > 0.4;
    this.ponyA.scale.setScalar(this._hairStyle === 2 ? 0.55 : 1);
    return this;
  }

  setDetail(level) {
    this._detail = clamp(level, 0, 1);
    this.setHairStyle(this._hairStyle);
    this.shadow.visible = this._detail > 0.3 && this.visible;
    return this;
  }

  setVisible(v) {
    this.visible = !!v;
    this.group.visible = this.visible;
    this.shadow.visible = this.visible && this._detail > 0.3;
    return this;
  }

  /* ---------------------------------------------------------------------------
     Intenções de animação (chamadas pelo controller/combate)
     ------------------------------------------------------------------------ */
  setCrouch(v) { this._crouchT = clamp(v, 0, 1); return this; }
  setAim(active, yaw = 0, pitch = 0) {
    this._aim = !!active;
    this._aimYaw = clamp(yaw, -1.2, 1.2);
    this._aimPitch = clamp(pitch, -0.9, 0.9);
    return this;
  }
  playRoll(dir = 1) {
    if (this._roll > 0 || this._dead) return false;
    this._roll = 0.52;
    this._rollDir = dir >= 0 ? 1 : -1;
    return true;
  }
  playHurt() { if (!this._dead) this._hurt = 0.32; return this; }
  playDeath() { this._dead = true; this._deadT = 0; return this; }

  reset() {
    this._dead = false; this._deadT = 0;
    this._hurt = 0; this._roll = 0; this._squash = 0;
    this._crouch = 0; this._crouchT = 0;
    this._aim = false;
    this.phase = 0;
    this.root.rotation.set(0, 0, 0);
    this.root.position.set(0, 0, 0);
    this.root.scale.setScalar(1);
    return this;
  }

  /* ---------------------------------------------------------------------------
     Frame
     ------------------------------------------------------------------------ */
  update(dt, state) {
    if (!this.visible || !state) return;
    const step = clamp(dt || 0.016, 0, 0.1);
    this._t += step;

    const x = state.x || 0, y = state.y || 0, z = state.z || 0;
    const heading = state.heading || 0;
    const speed = Math.abs(state.speed || 0);
    const grounded = state.grounded !== false;
    const swimming = !!state.swimming;

    this.group.position.set(x, y, z);
    this.group.rotation.y = heading;

    /* velocidade vertical e guinada para aterrissagem e inclinação de curva */
    this._vy = (y - this._prevY) / step;
    this._prevY = y;
    let dh = heading - this._prevHeading;
    if (dh > Math.PI) dh -= TAU; else if (dh < -Math.PI) dh += TAU;
    this._prevHeading = heading;
    this._turn = damp(this._turn, clamp(dh / step, -6, 6), 8, step);

    if (grounded || swimming) this._groundY = y;
    if (grounded && !this._wasGrounded && this._vy < -2.5) {
      this._squash = clamp(-this._vy * 0.035, 0, 0.34);
    }
    this._wasGrounded = grounded;
    this._squash = damp(this._squash, 0, 9, step);
    this._crouch = damp(this._crouch, this._crouchT, 10, step);
    this._hurt = Math.max(0, this._hurt - step);
    if (this._roll > 0) this._roll = Math.max(0, this._roll - step);
    if (this._dead) this._deadT += step;

    /* frequência de passada acompanha a velocidade */
    this.phase += speed * step * 2.4;
    if (this.phase > 1e6) this.phase %= TAU;

    const f = clamp(speed / 7.2, 0, 1);
    const run = clamp((speed - 3.6) / 3.6, 0, 1);
    const moving = speed > 0.35 && grounded && !swimming;
    const p = this.phase;
    const s = Math.sin(p), s2 = Math.sin(p * 2);

    /* ---- alvos ---- */
    let rootY = 0, rootRX = 0, rootRZ = 0;
    let hipY = 0, hipRX = 0, spineY = 0, spineRX = 0, spineRZ = 0;
    let neckRX = 0, neckRY = 0;
    let thL = 0, thR = 0, knL = 0, knR = 0, ftL = 0, ftR = 0;
    let arL = 0, arR = 0, arLZ = 0, arRZ = 0, foL = 0, foR = 0;
    let ponyRX = 0.30, ponyRZ = 0, ponyB = 0.18;
    let k = 12;

    if (this._dead) {
      const t = clamp(this._deadT / 0.7, 0, 1);
      rootRX = 1.48 * t;
      rootY = -0.72 * t;
      thL = 0.35; thR = -0.2; knL = 0.5; knR = 0.25;
      arL = -0.5; arR = -0.9; arLZ = 0.6; arRZ = -0.6;
      foL = 0.3; foR = 0.2;
      neckRX = -0.3; ponyRX = 1.2;
      k = 6;
    } else if (this._roll > 0) {
      const prog = 1 - this._roll / 0.52;
      rootRX = prog * TAU * this._rollDir;
      rootY = -0.30 - Math.sin(prog * Math.PI) * 0.22;
      thL = 1.5; thR = 1.3; knL = 1.9; knR = 1.7;
      arL = -1.5; arR = -1.4; foL = 1.6; foR = 1.5;
      spineRX = 0.45; neckRX = 0.35; ponyRX = 0.9;
      k = 22;
    } else if (swimming) {
      rootRX = 1.22;
      rootY = -0.46;
      const sp = this.phase * 1.5;
      arL = Math.sin(sp) * 1.5 - 0.5;
      arR = -Math.sin(sp) * 1.5 - 0.5;
      foL = 0.35 + Math.max(0, Math.sin(sp)) * 0.5;
      foR = 0.35 + Math.max(0, -Math.sin(sp)) * 0.5;
      arLZ = 0.25; arRZ = -0.25;
      thL = Math.sin(this.phase * 2.6) * 0.34;
      thR = -Math.sin(this.phase * 2.6) * 0.34;
      knL = 0.22; knR = 0.22;
      spineRZ = Math.sin(sp) * 0.16;
      neckRX = -0.55;
      ponyRX = 0.9 + Math.sin(this._t * 3) * 0.16;
      k = 9;
    } else if (!grounded) {
      const up = clamp(this._vy / 8, -1, 1);
      thL = 0.55 - up * 0.2; thR = -0.28 - up * 0.15;
      knL = 0.75; knR = 0.42;
      ftL = -0.25; ftR = -0.15;
      arL = -0.95; arR = -0.85; arLZ = 0.30; arRZ = -0.30;
      foL = 0.55; foR = 0.5;
      spineRX = 0.10 + up * 0.06;
      ponyRX = 0.75; ponyB = 0.4;
      k = 10;
    } else {
      /* caminhada / corrida / parado */
      const hipAmp = (0.40 + run * 0.34) * f;
      const kneeAmp = (0.52 + run * 0.72) * f;
      const armAmp = (0.32 + run * 0.52) * f;

      thL = s * hipAmp;
      thR = -s * hipAmp;
      knL = Math.max(0, -Math.sin(p - 0.9)) * kneeAmp;
      knR = Math.max(0, -Math.sin(p - 0.9 + Math.PI)) * kneeAmp;
      /* tornozelo compensa para o pé assentar em vez de apontar para baixo */
      ftL = clamp(-(thL + knL) * 0.55, -0.5, 0.35);
      ftR = clamp(-(thR + knR) * 0.55, -0.5, 0.35);

      arL = -s * armAmp;
      arR = s * armAmp;
      foL = 0.16 + run * 0.55 + Math.max(0, -s) * 0.35 * f;
      foR = 0.16 + run * 0.55 + Math.max(0, s) * 0.35 * f;
      arLZ = 0.06 + run * 0.06;
      arRZ = -0.06 - run * 0.06;

      hipY = s * (0.07 + run * 0.06) * f;
      spineY = -s * (0.09 + run * 0.08) * f;
      spineRZ = s * 0.035 * f;
      hipRX = -0.02 - run * 0.05;
      spineRX = 0.04 + run * 0.20 + f * 0.05;

      rootY = Math.abs(s2) * (0.020 + run * 0.040) * f;
      rootRZ = -this._turn * 0.045 * f;

      ponyRX = 0.30 + f * 0.35 + Math.abs(s2) * 0.10 * f;
      ponyRZ = -s * 0.14 * f;
      ponyB = 0.18 + f * 0.30;

      if (!moving) {
        /* respiração: usa relógio do update, então congela junto com o jogo */
        const br = Math.sin(this._t * 1.9);
        rootY = br * 0.010;
        spineRX = 0.03 + br * 0.014;
        arL = br * 0.035; arR = -br * 0.035;
        foL = 0.14; foR = 0.14;
        ponyRX = 0.30 + br * 0.03;
        neckRY = Math.sin(this._t * 0.31) * 0.14;
        k = 7;
      }

      /* agachar soma por cima da locomoção */
      if (this._crouch > 0.01) {
        const c = this._crouch;
        rootY -= 0.30 * c;
        thL += 0.95 * c; thR += 0.95 * c;
        knL += 1.55 * c; knR += 1.55 * c;
        ftL -= 0.55 * c; ftR -= 0.55 * c;
        spineRX += 0.34 * c;
        hipRX -= 0.18 * c;
        foL += 0.35 * c; foR += 0.35 * c;
      }

      /* mira: braço direito estende, esquerdo apoia, tronco acompanha */
      if (this._aim) {
        const a = 1;
        arR = -1.45 - this._aimPitch * a;
        arRZ = -0.18;
        foR = 0.10;
        arL = -1.15 - this._aimPitch * 0.8;
        arLZ = 0.55;
        foL = 0.85;
        spineY += this._aimYaw * 0.55;
        neckRY = this._aimYaw * 0.45;
        neckRX = -this._aimPitch * 0.5;
        k = 16;
      }

      if (this._hurt > 0) {
        const h = this._hurt / 0.32;
        spineRX -= 0.30 * h;
        neckRX -= 0.25 * h;
        arL -= 0.5 * h; arR -= 0.5 * h;
        foL += 0.7 * h; foR += 0.7 * h;
      }
    }

    /* compressão de aterrissagem */
    if (this._squash > 0.001) {
      const q = this._squash;
      rootY -= q * 0.55;
      thL += q * 1.6; thR += q * 1.6;
      knL += q * 2.4; knR += q * 2.4;
      ftL -= q * 0.9; ftR -= q * 0.9;
      spineRX += q * 0.5;
    }

    /* ---- aplica com amortecimento ---- */
    this.root.position.y = damp(this.root.position.y, rootY, k, step);
    this.root.rotation.x = this._roll > 0 ? rootRX : damp(this.root.rotation.x, rootRX, k, step);
    this.root.rotation.z = damp(this.root.rotation.z, rootRZ, k, step);
    const sq = 1 - this._squash * 0.30;
    this.root.scale.set(1 + this._squash * 0.16, sq, 1 + this._squash * 0.16);

    this.hips.rotation.y = damp(this.hips.rotation.y, hipY, k, step);
    this.hips.rotation.x = damp(this.hips.rotation.x, hipRX, k, step);
    this.spine.rotation.y = damp(this.spine.rotation.y, spineY, k, step);
    this.spine.rotation.x = damp(this.spine.rotation.x, spineRX, k, step);
    this.spine.rotation.z = damp(this.spine.rotation.z, spineRZ, k, step);
    this.neck.rotation.x = damp(this.neck.rotation.x, neckRX, k, step);
    this.neck.rotation.y = damp(this.neck.rotation.y, neckRY, k, step);

    this.legL.rotation.x = damp(this.legL.rotation.x, thL, k, step);
    this.legR.rotation.x = damp(this.legR.rotation.x, thR, k, step);
    this.kneeL.rotation.x = damp(this.kneeL.rotation.x, knL, k, step);
    this.kneeR.rotation.x = damp(this.kneeR.rotation.x, knR, k, step);
    this.footL.rotation.x = damp(this.footL.rotation.x, ftL, k, step);
    this.footR.rotation.x = damp(this.footR.rotation.x, ftR, k, step);

    this.armL.rotation.x = damp(this.armL.rotation.x, arL, k, step);
    this.armR.rotation.x = damp(this.armR.rotation.x, arR, k, step);
    this.armL.rotation.z = damp(this.armL.rotation.z, arLZ, k, step);
    this.armR.rotation.z = damp(this.armR.rotation.z, arRZ, k, step);
    this.foreL.rotation.x = damp(this.foreL.rotation.x, foL, k, step);
    this.foreR.rotation.x = damp(this.foreR.rotation.x, foR, k, step);

    if (this.ponyA.visible) {
      this.ponyA.rotation.x = damp(this.ponyA.rotation.x, ponyRX, 8, step);
      this.ponyA.rotation.z = damp(this.ponyA.rotation.z, ponyRZ, 8, step);
      this.ponyB.rotation.x = damp(this.ponyB.rotation.x, ponyB, 6, step);
    }

    /* ---- sombra de contato ---- */
    if (this.shadow.visible) {
      const air = clamp((y - this._groundY) / 2.2, 0, 1);
      this.shadow.position.set(x, this._groundY + 0.022, z);
      const sc = (1 - air * 0.45) * (swimming ? 0.4 : 1) * (1 + this._crouch * 0.18);
      this.shadow.scale.set(sc, 1, sc);
      this.shadowMat.opacity = (0.34 - air * 0.24) * (swimming ? 0.3 : 1);
    }
  }

  /* ---------------------------------------------------------------------------
     Limpeza
     ------------------------------------------------------------------------ */
  dispose() {
    const seen = new Set();
    this.group.traverse(o => {
      if (o.geometry && !seen.has(o.geometry)) { seen.add(o.geometry); o.geometry.dispose(); }
    });
    this.shadow.geometry.dispose();
    this.shadowMat.dispose();
    this.mat.dispose();
    this.scene.remove(this.group);
    this.scene.remove(this.shadow);
    this._parts.length = 0;
  }
}