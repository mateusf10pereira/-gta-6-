import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

/* ============================================================================
   NEON HARBOR — vehicleSpawner.js
   ----------------------------------------------------------------------------
   Renderizador instanciado de TODOS os veículos: carros, motos, vans, caminhões,
   ônibus, lanchas e jets. Onze carrocerias, cada uma em UM draw call.

   A decisão que torna isso possível: em vez de separar pintura / vidro / acabamento
   em materiais (o que multiplicaria draw calls por grupo), cada vértice carrega
   `aPart` e cada instância carrega `aPaint` + `aState`. Um único materialresolve
   as três superfícies no fragment. Resultado: 11 draws de carroceria em vez de 33.

   O que passa a existir de verdade:
     • DEFORMAÇÃO PROGRESSIVA NA GPU. `aCrumple` marca as zonas de amassado
       (para-choques e extremidades) e o vertex shader desloca os vértices conforme
       v.deform. Batida de frente amassa a frente; o teto da cabine quase não cede.
       Custo de CPU: zero.
     • VIDRO QUE QUEBRA. v.glass vai a 0 e o vidro escurece, ganha estilhaço
       procedural e perde o brilho — por instância, sem material novo.
     • PNEU FURADO. Raio achatado, cambagem e oscilação na roda estourada, lendo
       v.tires[i].burst. O carro manca visualmente igual manca na física.
     • LUZES COM ESTADO. Farol (auto/alto), lanterna de freio, ré branca,
       pisca-alerta alternando, giroflex vermelho/azul e chama de nitro.
     • REPINTURA AO VIVO. v.paintDirty reescreve só o atributo de cor daquela
       instância — a garagem troca a pintura sem recriar o veículo.
     • ESTEIRA. Lancha e jet ganham uma faixa de espuma que cresce com v.wake.
     • SWAP O(1). A remoção usava list.find() para achar o último slot; agora há
       um índice slot→veículo por carroceria.

   Contrato preservado: new VehicleSpawner(scene), add(v), remove(v),
   update(vehicles, night, t), .list, .bodies.
   Adições: update(..., wet), setQuality(tier), .stats, dispose().
   ========================================================================== */

const MAX_PER_KIND = 48;
const WHEEL_MAX = 420;
const LIGHT_MAX = 640;
const FLAME_MAX = 96;
const WAKE_MAX = 12;

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

/* ---------------------------------------------------------------------------
   Especificação visual por carroceria.
   ride/clearance reproduzem a física para o carro assentar exatamente no chão.
   ------------------------------------------------------------------------ */
const SPEC = {
  sport: { w: 1.90, h: 0.50, l: 4.40, y: 0.40, cabH: 0.40, cabL: 1.70, cabZ: -0.30, cabW: 0.80, ride: 0.30, clr: 0.20, wr: 0.33, ww: 0.28, wheels: [[-0.90, 1.42], [0.90, 1.42], [-0.90, -1.45], [0.90, -1.45]] },
  sedan: { w: 1.85, h: 0.58, l: 4.50, y: 0.46, cabH: 0.52, cabL: 2.10, cabZ: -0.10, cabW: 0.82, ride: 0.32, clr: 0.24, wr: 0.34, ww: 0.26, wheels: [[-0.86, 1.45], [0.86, 1.45], [-0.86, -1.45], [0.86, -1.45]] },
  hatch: { w: 1.75, h: 0.56, l: 3.70, y: 0.45, cabH: 0.54, cabL: 1.95, cabZ: -0.28, cabW: 0.84, ride: 0.32, clr: 0.24, wr: 0.33, ww: 0.25, wheels: [[-0.80, 1.18], [0.80, 1.18], [-0.80, -1.20], [0.80, -1.20]] },
  muscle: { w: 1.98, h: 0.60, l: 4.75, y: 0.48, cabH: 0.46, cabL: 1.75, cabZ: -0.45, cabW: 0.80, ride: 0.32, clr: 0.22, wr: 0.36, ww: 0.30, wheels: [[-0.92, 1.52], [0.92, 1.52], [-0.94, -1.48], [0.94, -1.48]] },
  suv: { w: 2.02, h: 0.82, l: 4.65, y: 0.60, cabH: 0.68, cabL: 2.60, cabZ: 0.00, cabW: 0.86, ride: 0.42, clr: 0.32, wr: 0.39, ww: 0.30, wheels: [[-0.94, 1.50], [0.94, 1.50], [-0.94, -1.50], [0.94, -1.50]] },
  van: { w: 2.00, h: 1.05, l: 5.10, y: 0.70, cabH: 0.78, cabL: 3.30, cabZ: 0.10, cabW: 0.88, ride: 0.45, clr: 0.30, wr: 0.38, ww: 0.28, wheels: [[-0.92, 1.75], [0.92, 1.75], [-0.92, -1.65], [0.92, -1.65]] },
  truck: { w: 2.24, h: 1.20, l: 7.20, y: 0.86, cabH: 0.95, cabL: 2.00, cabZ: 2.20, cabW: 0.86, ride: 0.60, clr: 0.34, wr: 0.46, ww: 0.34, wheels: [[-0.98, 2.40], [0.98, 2.40], [-0.98, -0.30], [0.98, -0.30], [-0.98, -2.10], [0.98, -2.10]] },
  bus: { w: 2.34, h: 1.60, l: 9.20, y: 1.00, cabH: 0.92, cabL: 7.60, cabZ: 0.00, cabW: 0.90, ride: 0.60, clr: 0.30, wr: 0.46, ww: 0.34, wheels: [[-1.02, 3.10], [1.02, 3.10], [-1.02, -2.30], [1.02, -2.30], [-1.02, -3.30], [1.02, -3.30]] },
  moto: { w: 0.58, h: 0.62, l: 2.10, y: 0.58, cabH: 0.30, cabL: 0.70, cabZ: -0.20, cabW: 0.60, ride: 0.34, clr: 0.22, wr: 0.30, ww: 0.16, wheels: [[0, 0.72], [0, -0.72]] },
  boat: { w: 2.20, h: 0.78, l: 6.10, y: 0.38, cabH: 0.52, cabL: 1.90, cabZ: -0.40, cabW: 0.74, ride: -0.52, clr: 0, wr: 0, ww: 0, wheels: [], lift: 0.27 },
  jet: { w: 1.02, h: 0.56, l: 2.70, y: 0.36, cabH: 0.34, cabL: 0.95, cabZ: -0.30, cabW: 0.66, ride: -0.50, clr: 0, wr: 0, ww: 0, wheels: [], lift: 0.30 }
};
const KINDS = Object.keys(SPEC);
const FALLBACK_KIND = 'sedan';

/* altura da carroceria e das rodas em relação a v.pos.y */
for (const k of KINDS) {
  const s = SPEC[k];
  s.half = s.l * 0.5;
  s.lift = s.lift !== undefined ? s.lift : (-s.ride + s.clr - s.y + s.h * 0.5);
  s.wheelLift = s.wr - s.ride;
  s.lightY = s.y + s.h * 0.08;
  s.lightX = s.w * 0.33;
  s.roofY = s.y + s.h * 0.5 + s.cabH;
}

/* ---------------------------------------------------------------------------
   Geometria: caixas etiquetadas por superfície e por zona de amassado
   ------------------------------------------------------------------------ */
function pushBox(list, w, h, d, x, y, z, part, cScale, halfLen) {
  const g = new THREE.BoxGeometry(w, h, d);
  g.translate(x, y, z);
  const pos = g.attributes.position;
  const n = pos.count;
  const pa = new Float32Array(n);
  const ca = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    pa[i] = part;
    const t = Math.abs(pos.getZ(i)) / halfLen;
    ca[i] = clamp((t - 0.30) / 0.70, 0, 1) * (part === 1 ? 0.18 : 1) * cScale;
  }
  g.setAttribute('aPart', new THREE.BufferAttribute(pa, 1));
  g.setAttribute('aCrumple', new THREE.BufferAttribute(ca, 1));
  list.push(g);
}

function buildKind(kind) {
  const s = SPEC[kind];
  const L = [];
  const P = 0, G = 1, T = 2;
  const { w, h, l, y, cabH, cabL, cabZ, cabW, half } = s;

  if (kind === 'boat' || kind === 'jet') {
    /* casco em V: fatias afinando para a proa */
    const steps = kind === 'boat' ? 5 : 4;
    for (let i = 0; i < steps; i++) {
      const t = i / (steps - 1);
      const z = -half + t * l;
      const taper = 1 - Math.pow(clamp((t - 0.55) / 0.45, 0, 1), 1.5) * 0.72;
      const seg = l / steps + 0.02;
      pushBox(L, w * taper, h * (0.75 + t * 0.25), seg, 0, y - h * 0.12, z + seg * 0.5 - l / steps * 0.5, P, 1.1, half);
    }
    pushBox(L, w * 0.86, 0.10, l * 0.62, 0, y + h * 0.34, -l * 0.06, T, 0.4, half);      // deck
    pushBox(L, w * cabW, cabH, cabL, 0, y + h * 0.34 + cabH * 0.5, cabZ, G, 0.3, half);  // para-brisa
    pushBox(L, w * 0.5, 0.26, 0.55, 0, y + h * 0.42, -half + 0.35, T, 0.8, half);        // motor de popa
    if (kind === 'jet') pushBox(L, 0.34, 0.30, 0.9, 0, y + h * 0.62, 0.25, T, 0.3, half); // guidão
  } else if (kind === 'moto') {
    pushBox(L, w, h * 0.55, l * 0.52, 0, y, 0.05, P, 0.7, half);
    pushBox(L, w * 0.72, 0.20, 0.85, 0, y + h * 0.42, -0.30, T, 0.3, half);   // assento
    pushBox(L, w * 0.60, 0.34, 0.55, 0, y + h * 0.30, 0.55, P, 0.8, half);    // tanque
    pushBox(L, 0.62, 0.08, 0.10, 0, y + h * 0.72, 0.78, T, 0.5, half);        // guidão
    pushBox(L, 0.26, 0.26, 0.34, 0, y + h * 0.52, half - 0.28, G, 0.4, half); // farolete
    pushBox(L, w * 0.5, 0.16, 0.6, 0, y - h * 0.30, -half + 0.4, T, 0.9, half);
  } else {
    pushBox(L, w, h, l, 0, y, 0, P, 1.0, half);                                   // corpo
    pushBox(L, w * 0.94, h * 0.46, l * 0.28, 0, y + h * 0.48, l * 0.30, P, 1.0, half); // capô
    pushBox(L, w * cabW, cabH, cabL, 0, y + h * 0.5 + cabH * 0.5 - 0.03, cabZ, G, 0.25, half); // cabine
    pushBox(L, w * 0.92, 0.16, l * 0.96, 0, y - h * 0.5 + 0.02, 0, T, 0.5, half); // saia
    pushBox(L, w * 0.96, 0.20, 0.22, 0, y - h * 0.20, half - 0.10, T, 1.3, half); // para-choque D
    pushBox(L, w * 0.96, 0.20, 0.22, 0, y - h * 0.20, -half + 0.10, T, 1.3, half); // para-choque T
    pushBox(L, w * 0.62, 0.16, 0.10, 0, y + h * 0.10, half - 0.02, T, 1.1, half); // grade
    pushBox(L, 0.10, 0.10, 0.26, -w * 0.52, y + h * 0.55, cabZ + cabL * 0.42, T, 0.6, half); // espelhos
    pushBox(L, 0.10, 0.10, 0.26, w * 0.52, y + h * 0.55, cabZ + cabL * 0.42, T, 0.6, half);

    if (kind === 'sport') {
      pushBox(L, w * 0.92, 0.07, 0.46, 0, y + h * 0.5 + cabH + 0.10, -half + 0.32, P, 0.9, half);
      pushBox(L, 0.09, 0.20, 0.10, -w * 0.38, y + h * 0.5 + cabH, -half + 0.34, T, 0.7, half);
      pushBox(L, 0.09, 0.20, 0.10, w * 0.38, y + h * 0.5 + cabH, -half + 0.34, T, 0.7, half);
    }
    if (kind === 'muscle') pushBox(L, 0.52, 0.17, 0.85, 0, y + h * 0.52, l * 0.26, P, 1.0, half);
    if (kind === 'suv' || kind === 'van') {
      pushBox(L, 0.08, 0.08, cabL * 0.9, -w * 0.34, y + h * 0.5 + cabH + 0.05, cabZ, T, 0.3, half);
      pushBox(L, 0.08, 0.08, cabL * 0.9, w * 0.34, y + h * 0.5 + cabH + 0.05, cabZ, T, 0.3, half);
    }
    if (kind === 'truck') {
      pushBox(L, w * 0.98, 0.14, l * 0.52, 0, y + h * 0.18, -l * 0.20, T, 0.6, half); // caçamba
      pushBox(L, w * 0.98, 0.42, 0.12, 0, y + h * 0.42, -l * 0.46, T, 0.8, half);
    }
    if (kind === 'bus') {
      pushBox(L, w * 0.99, 0.10, l * 0.94, 0, y + h * 0.5 + cabH + 0.04, 0, T, 0.2, half);
      pushBox(L, w * 0.30, 0.9, 0.10, w * 0.34, y + h * 0.1, l * 0.30, T, 0.4, half); // porta
    }
    if (kind === 'hatch') pushBox(L, w * 0.9, 0.10, 0.34, 0, y + h * 0.5 + cabH + 0.04, -half + 0.26, P, 0.8, half);
    /* escapamento */
    pushBox(L, 0.14, 0.12, 0.18, -w * 0.30, y - h * 0.42, -half + 0.06, T, 1.0, half);
  }

  const geo = mergeGeometries(L, false);
  for (const g of L) g.dispose();
  geo.computeBoundingSphere();
  return geo;
}

/* ---------------------------------------------------------------------------
   Material único: resolve pintura, vidro e acabamento por instância
   ------------------------------------------------------------------------ */
function bodyMaterial() {
  const mat = new THREE.MeshLambertMaterial({ color: 0xffffff });
  mat.onBeforeCompile = shader => {
    shader.vertexShader = `
attribute float aPart;
attribute float aCrumple;
attribute vec3 aPaint;
attribute vec4 aState;
varying float vPart;
varying vec3 vPaint;
varying vec4 vState;
varying vec3 vLocalPos;
` + shader.vertexShader.replace('#include <begin_vertex>', `
#include <begin_vertex>
	vPart = aPart;
	vPaint = aPaint;
	vState = aState;
	vLocalPos = position;
	float nhCr = aCrumple * clamp(aState.x, 0.0, 1.0);
	if (nhCr > 0.001) {
		float nhN = sin(position.x * 8.1 + position.y * 6.3) * sin(position.z * 7.7 + position.y * 4.1);
		transformed += normalize(objectNormal) * nhCr * (0.05 + 0.14 * nhN);
		transformed.z -= sign(position.z) * nhCr * 0.17;
		transformed.y -= nhCr * 0.05 * step(0.0, position.y);
	}
`);

    shader.fragmentShader = `
varying float vPart;
varying vec3 vPaint;
varying vec4 vState;
varying vec3 vLocalPos;
float nhHash(vec3 p) { return fract(sin(dot(p, vec3(12.9898, 78.233, 37.719))) * 43758.5453); }
vec3 nhSurface() {
	float dmg = clamp(vState.x, 0.0, 1.0);
	float broken = clamp(vState.y, 0.0, 1.0);
	float wet = clamp(vState.z, 0.0, 1.0);
	float dirt = clamp(vState.w, 0.0, 1.0);
	if (vPart > 1.5) {
		vec3 t = vec3(0.030, 0.040, 0.052);
		return t * (1.0 - dirt * 0.30) + wet * 0.020;
	}
	if (vPart > 0.5) {
		vec3 g = mix(vec3(0.030, 0.070, 0.095), vec3(0.26, 0.30, 0.32), broken);
		float crack = step(0.86, nhHash(floor(vLocalPos * 26.0)));
		g += crack * broken * 0.38;
		return mix(g, g * 1.45 + 0.04, wet * 0.55);
	}
	vec3 p = vPaint;
	float scratch = step(0.90, nhHash(floor(vLocalPos * 34.0)));
	p = mix(p, vec3(0.30, 0.28, 0.26), scratch * dmg * 0.85);
	p *= 1.0 - dmg * 0.30;
	p = mix(p, p * 0.72 + vec3(0.02), dirt * 0.45);
	return p + wet * 0.030;
}
` + shader.fragmentShader.replace('#include <color_fragment>', `
#include <color_fragment>
	diffuseColor.rgb = nhSurface();
`);
    mat.userData.shader = shader;
  };
  return mat;
}

/* ---------------------------------------------------------------------------
   Spawner
   ------------------------------------------------------------------------ */
export class VehicleSpawner {
  constructor(scene) {
    this.scene = scene;
    this.list = [];
    this.bodies = {};
    this._d = new THREE.Object3D();
    this._c = new THREE.Color();
    this._m = new THREE.Matrix4();
    this._detail = 1;
    this._wet = 0;
    this._clock = 0;

    this.bodyMat = bodyMaterial();

    for (const kind of KINDS) {
      const geo = buildKind(kind);
      const paint = new THREE.InstancedBufferAttribute(new Float32Array(MAX_PER_KIND * 3), 3);
      const state = new THREE.InstancedBufferAttribute(new Float32Array(MAX_PER_KIND * 4), 4);
      paint.setUsage(THREE.DynamicDrawUsage);
      state.setUsage(THREE.DynamicDrawUsage);
      geo.setAttribute('aPaint', paint);
      geo.setAttribute('aState', state);
      const mesh = new THREE.InstancedMesh(geo, this.bodyMat, MAX_PER_KIND);
      mesh.count = 0;
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      mesh.frustumCulled = false;
      scene.add(mesh);
      this.bodies[kind] = { mesh, geo, paint, state, used: 0, slots: [], paintDirty: false };
    }

    const wheelGeo = new THREE.CylinderGeometry(1, 1, 1, 12);
    wheelGeo.rotateZ(Math.PI / 2);
    this.wheels = new THREE.InstancedMesh(wheelGeo, new THREE.MeshLambertMaterial({ color: 0xffffff }), WHEEL_MAX);
    this.wheels.frustumCulled = false;
    this.wheels.count = 0;
    this.wheels.setColorAt(0, this._c.setRGB(1, 1, 1));
    scene.add(this.wheels);

    this.lights = new THREE.InstancedMesh(
      new THREE.BoxGeometry(0.32, 0.14, 0.08),
      new THREE.MeshBasicMaterial({ color: 0xffffff }),
      LIGHT_MAX
    );
    this.lights.frustumCulled = false;
    this.lights.count = 0;
    this.lights.setColorAt(0, this._c.setRGB(1, 1, 1));
    scene.add(this.lights);

    const flameGeo = new THREE.ConeGeometry(0.16, 0.7, 7);
    flameGeo.rotateX(Math.PI / 2);
    flameGeo.translate(0, 0, -0.35);
    this.flames = new THREE.InstancedMesh(
      flameGeo,
      new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.9, blending: THREE.AdditiveBlending, depthWrite: false }),
      FLAME_MAX
    );
    this.flames.frustumCulled = false;
    this.flames.count = 0;
    this.flames.setColorAt(0, this._c.setRGB(1, 1, 1));
    scene.add(this.flames);

    const wakeGeo = new THREE.PlaneGeometry(1, 1);
    wakeGeo.rotateX(-Math.PI / 2);
    this.wake = new THREE.InstancedMesh(
      wakeGeo,
      new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.5, blending: THREE.AdditiveBlending, depthWrite: false }),
      WAKE_MAX
    );
    this.wake.frustumCulled = false;
    this.wake.count = 0;
    this.wake.setColorAt(0, this._c.setRGB(1, 1, 1));
    scene.add(this.wake);

    this._wheelArr = this.wheels.instanceColor.array;
    this._lightArr = this.lights.instanceColor.array;
    this._flameArr = this.flames.instanceColor.array;
    this._wakeArr = this.wake.instanceColor.array;

    this.stats = { vehicles: 0, wheels: 0, lights: 0, flames: 0, draws: KINDS.length + 4 };
  }

  /* ---------------------------------------------------------------------------
     Pool
     ------------------------------------------------------------------------ */
  add(v) {
    const kind = this.bodies[v.body] ? v.body : FALLBACK_KIND;
    const b = this.bodies[kind];
    if (!b || b.used >= MAX_PER_KIND) return false;
    const slot = b.used++;
    b.slots[slot] = v;
    v.slot = slot;
    v._spawnerKind = kind;
    this._writePaint(b, slot, v.color);
    b.paintDirty = true;
    b.mesh.count = b.used;
    this.list.push(v);
    return true;
  }

  remove(v) {
    const kind = v._spawnerKind;
    const b = kind ? this.bodies[kind] : null;
    if (!b || v.slot < 0) {
      const i = this.list.indexOf(v);
      if (i >= 0) this.list.splice(i, 1);
      v.slot = -1;
      return;
    }
    const slot = v.slot;
    const last = b.used - 1;
    if (slot !== last) {
      const other = b.slots[last];
      b.mesh.getMatrixAt(last, this._m);
      b.mesh.setMatrixAt(slot, this._m);
      const p = b.paint.array, s = b.state.array;
      p[slot * 3] = p[last * 3]; p[slot * 3 + 1] = p[last * 3 + 1]; p[slot * 3 + 2] = p[last * 3 + 2];
      for (let k = 0; k < 4; k++) s[slot * 4 + k] = s[last * 4 + k];
      b.paintDirty = true;
      if (other) { other.slot = slot; b.slots[slot] = other; }
    }
    b.used--;
    b.slots.length = b.used;
    b.mesh.count = b.used;
    const i = this.list.indexOf(v);
    if (i >= 0) this.list.splice(i, 1);
    v.slot = -1;
    v._spawnerKind = null;
  }

  _writePaint(b, slot, hex) {
    this._c.setHex(hex >>> 0);
    const a = b.paint.array;
    a[slot * 3] = this._c.r;
    a[slot * 3 + 1] = this._c.g;
    a[slot * 3 + 2] = this._c.b;
  }

  setQuality(tier) {
    const name = typeof tier === 'string' ? tier : (tier && tier.name) || '';
    this._detail = name === 'low' ? 0.4 : name === 'med' ? 0.75 : 1;
    const shadows = name !== 'low';
    for (const k of KINDS) this.bodies[k].mesh.castShadow = shadows;
    this.flames.visible = this._detail > 0.5;
    this.wake.visible = this._detail > 0.35;
  }

  /* ---------------------------------------------------------------------------
     Frame — itera o pool interno (fonte de verdade), não a lista recebida
     ------------------------------------------------------------------------ */
  update(vehicles, night, t, wet) {
    const n = clamp(night || 0, 0, 1);
    this._clock = t || (this._clock + 0.016);
    if (wet !== undefined) this._wet = clamp(wet, 0, 1);
    const time = this._clock;
    const d = this._d;
    const lightArr = this._lightArr, wheelArr = this._wheelArr;
    const flameArr = this._flameArr, wakeArr = this._wakeArr;

    let wi = 0, li = 0, fi = 0, ki = 0;
    const blink = Math.sin(time * 9) > 0;
    const touched = new Set();

    for (let i = 0; i < this.list.length; i++) {
      const v = this.list[i];
      if (v.slot < 0) continue;
      const kind = v._spawnerKind || v.body;
      const b = this.bodies[kind];
      if (!b) continue;
      const s = SPEC[kind];
      const slot = v.slot;

      /* ---- carroceria ---- */
      const bodyY = v.pos.y + s.lift;
      d.position.set(v.pos.x, bodyY, v.pos.z);
      d.rotation.set(v.pitch || 0, v.heading, v.roll || 0, 'YXZ');
      d.scale.setScalar(1);
      d.updateMatrix();
      b.mesh.setMatrixAt(slot, d.matrix);

      const st = b.state.array;
      const o4 = slot * 4;
      st[o4] = v.deform || 0;
      st[o4 + 1] = 1 - (v.glass === undefined ? 1 : v.glass);
      st[o4 + 2] = this._wet;
      st[o4 + 3] = clamp((v.odo || 0) / 90000, 0, 0.6);
      touched.add(b);

      if (v.paintDirty) { this._writePaint(b, slot, v.color); v.paintDirty = false; b.paintDirty = true; }

      const cos = Math.cos(v.heading), sin = Math.sin(v.heading);
      const toWorldX = (lx, lz) => v.pos.x + lx * cos + lz * sin;
      const toWorldZ = (lx, lz) => v.pos.z - lx * sin + lz * cos;

      /* ---- rodas ---- */
      const tires = v.tires;
      for (let k = 0; k < s.wheels.length && wi < WHEEL_MAX; k++) {
        const off = s.wheels[k];
        const tire = tires && tires[k];
        const burst = tire ? tire.burst : false;
        const flat = burst ? 0.62 : 1;
        const wob = burst ? Math.sin(time * 22 + k) * 0.045 : 0;
        const steer = k < 2 ? -(v.steerVis || 0) : 0;
        d.position.set(
          toWorldX(off[0], off[1]),
          v.pos.y + s.wheelLift + wob + (burst ? -s.wr * 0.30 : 0),
          toWorldZ(off[0], off[1])
        );
        d.rotation.set(v.wheelSpin || 0, v.heading + steer, burst ? wob * 2.4 : 0, 'YXZ');
        d.scale.set(s.ww, s.wr * flat, s.wr * flat);
        d.updateMatrix();
        this.wheels.setMatrixAt(wi, d.matrix);
        const shade = burst ? 0.35 : 1;
        const w3 = wi * 3;
        wheelArr[w3] = 0.055 * shade; wheelArr[w3 + 1] = 0.062 * shade; wheelArr[w3 + 2] = 0.072 * shade;
        wi++;
      }

      /* ---- luzes ---- */
      const isSmall = kind === 'moto' || kind === 'boat' || kind === 'jet';
      const lamps = isSmall ? 2 : 4;
      const headOn = v.headlights === undefined ? n > 0.35 : v.headlights;
      const high = !!v.highBeam;
      const hazard = !!v.hazard;
      const rev = !!v.reverseLight;
      const braking = !!v.brakeLight;
      const headI = (headOn ? (high ? 3.4 : 2.1) : 0.16) * (hazard && blink ? 0.4 : 1);
      const tailI = braking ? 3.0 : (0.22 + n * 0.85);

      for (let k = 0; k < lamps && li < LIGHT_MAX; k++) {
        const front = k < lamps / 2;
        const lx = isSmall ? 0 : (k % 2 ? s.lightX : -s.lightX);
        const lz = front ? s.half - 0.05 : -s.half + 0.05;
        d.position.set(toWorldX(lx, lz), bodyY + s.lightY, toWorldZ(lx, lz));
        d.rotation.set(0, v.heading, 0);
        d.scale.set(isSmall ? 0.7 : 1, 1, 1);
        d.updateMatrix();
        this.lights.setMatrixAt(li, d.matrix);
        const o = li * 3;
        if (front) {
          if (hazard && blink) { lightArr[o] = 2.6; lightArr[o + 1] = 1.3; lightArr[o + 2] = 0.15; }
          else { lightArr[o] = headI; lightArr[o + 1] = headI * 0.93; lightArr[o + 2] = headI * (high ? 1.0 : 0.74); }
        } else if (rev) {
          lightArr[o] = 2.2; lightArr[o + 1] = 2.2; lightArr[o + 2] = 2.0;
        } else if (hazard && !blink) {
          lightArr[o] = 2.6; lightArr[o + 1] = 1.3; lightArr[o + 2] = 0.15;
        } else {
          lightArr[o] = tailI; lightArr[o + 1] = tailI * 0.07; lightArr[o + 2] = tailI * 0.10;
        }
        li++;
      }

      /* giroflex */
      if (v.siren && li + 1 < LIGHT_MAX) {
        const ph = Math.floor(time * 6) % 2;
        for (let k = 0; k < 2; k++) {
          const lx = k ? 0.24 : -0.24;
          d.position.set(toWorldX(lx, 0), bodyY + s.roofY + 0.10, toWorldZ(lx, 0));
          d.rotation.set(0, v.heading, 0);
          d.scale.set(1.1, 0.9, 1.6);
          d.updateMatrix();
          this.lights.setMatrixAt(li, d.matrix);
          const o = li * 3;
          const hot = (k === 0) === (ph === 0);
          lightArr[o] = hot ? 3.2 : 0.12;
          lightArr[o + 1] = 0.10;
          lightArr[o + 2] = hot ? 0.14 : 3.2;
          li++;
        }
      }

      /* ---- chama de nitro ---- */
      if (v.nitroActive && this._detail > 0.5) {
        for (let k = 0; k < 2 && fi < FLAME_MAX; k++) {
          const lx = isSmall ? 0 : (k ? 0.30 : -0.30);
          const flick = 0.75 + Math.sin(time * 40 + k * 2) * 0.25;
          d.position.set(toWorldX(lx, -s.half - 0.12), bodyY + s.y - s.h * 0.34, toWorldZ(lx, -s.half - 0.12));
          d.rotation.set(0, v.heading, 0);
          d.scale.set(flick, flick, 0.8 + flick * 0.9);
          d.updateMatrix();
          this.flames.setMatrixAt(fi, d.matrix);
          const o = fi * 3;
          flameArr[o] = 1.4 * flick; flameArr[o + 1] = 0.75 * flick; flameArr[o + 2] = 2.4 * flick;
          fi++;
          if (isSmall) break;
        }
      }

      /* ---- esteira de embarcação ---- */
      const wakeAmt = v.wake || 0;
      if ((kind === 'boat' || kind === 'jet') && wakeAmt > 0.05 && ki < WAKE_MAX && this._detail > 0.35) {
        const len = 3 + wakeAmt * 12;
        const back = s.half + len * 0.5;
        d.position.set(toWorldX(0, -back), (v.waterY !== undefined ? v.waterY : v.pos.y) + 0.06, toWorldZ(0, -back));
        d.rotation.set(0, v.heading, 0);
        d.scale.set(s.w * (1.1 + wakeAmt * 1.4), 1, len);
        d.updateMatrix();
        this.wake.setMatrixAt(ki, d.matrix);
        const o = ki * 3;
        const a = wakeAmt * 0.42;
        wakeArr[o] = a * 0.72; wakeArr[o + 1] = a * 0.90; wakeArr[o + 2] = a;
        ki++;
      }
    }

    /* ---- flush ---- */
    for (const b of touched) {
      b.mesh.instanceMatrix.needsUpdate = true;
      b.state.needsUpdate = true;
      if (b.paintDirty) { b.paint.needsUpdate = true; b.paintDirty = false; }
    }
    for (const k of KINDS) {
      const b = this.bodies[k];
      if (b.used === 0 && b.mesh.count !== 0) b.mesh.count = 0;
    }

    this.wheels.count = wi;
    this.lights.count = li;
    this.flames.count = fi;
    this.wake.count = ki;
    if (wi) { this.wheels.instanceMatrix.needsUpdate = true; this.wheels.instanceColor.needsUpdate = true; }
    if (li) { this.lights.instanceMatrix.needsUpdate = true; this.lights.instanceColor.needsUpdate = true; }
    if (fi) { this.flames.instanceMatrix.needsUpdate = true; this.flames.instanceColor.needsUpdate = true; }
    if (ki) { this.wake.instanceMatrix.needsUpdate = true; this.wake.instanceColor.needsUpdate = true; }

    this.stats.vehicles = this.list.length;
    this.stats.wheels = wi;
    this.stats.lights = li;
    this.stats.flames = fi;
  }

  dispose() {
    for (const k of KINDS) {
      const b = this.bodies[k];
      this.scene.remove(b.mesh);
      b.geo.dispose();
    }
    this.bodyMat.dispose();
    for (const m of [this.wheels, this.lights, this.flames, this.wake]) {
      this.scene.remove(m);
      m.geometry.dispose();
      m.material.dispose();
    }
    this.list.length = 0;
  }
}