import * as THREE from 'three';
import { DISTRICTS, districtAt, inRingBand } from './districts.js';
import { HALF, RING, RING_W, mulberry32 } from './layout.js';

/* ============================================================================
   NEON HARBOR — streaming.js
   ----------------------------------------------------------------------------
   O mundo é grande demais para desenhar inteiro o tempo todo. Este sistema
   decide o que existe em detalhe agora, com três cuidados que a versão
   anterior não tinha:

     • DISTÂNCIA AO RETÂNGULO, não ao centro. Um distrito de 1040 m de largura
       ficava "longe" quando o jogador estava dentro dele, perto da borda.
       Agora a métrica é a distância real até a área do distrito.
     • HISTERESE. Entra com 520 m, sai com 660 m. Sem isso, dirigir na fronteira
       ligava e desligava o grupo a cada quadro — o pior tipo de popping.
     • IMPOSTORES DE VERDADE. O horizonte ganha uma silhueta de skyline distante
       com névoa atmosférica, em vez de um método vazio com comentário.

   Além disso: reavaliação a 5 Hz (não por quadro), assinatura de estado para só
   tocar na cena quando algo muda, zero alocação no caminho quente, e ganchos
   opcionais para cidade/prédios/props/ruas receberem o nível de detalhe.

   Contrato preservado: new Streaming(scene, infra, buildings?), update(focus),
   .active (Set de ids).
   Adições: setWorld(city), attach(obj), setQuality(tier), setNight(n),
   .stats, dispose().
   ========================================================================== */

const ENTER = 520;
const EXIT = 660;
const TICK = 0.2;

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

/* distância de um ponto ao retângulo do distrito (0 quando dentro) */
function rectDistance(x, z, r) {
  const dx = Math.max(r.x0 - x, 0, x - r.x1);
  const dz = Math.max(r.z0 - z, 0, z - r.z1);
  return Math.hypot(dx, dz);
}

function fallbackRect(d) {
  const cx = d.label ? d.label.x : (d.cx || 0);
  const cz = d.label ? d.label.z : (d.cz || 0);
  return { x0: cx - 260, x1: cx + 260, z0: cz - 260, z1: cz + 260 };
}

export class Streaming {
  constructor(scene, infra, buildings = null) {
    this.scene = scene;
    this.infra = infra || null;
    this.buildings = buildings || null;
    this.props = null;
    this.roads = null;
    this.city = null;

    this.active = new Set();
    this._next = new Set();
    this._rects = new Map();
    this._sig = '';
    this._acc = TICK;
    this._enter = ENTER;
    this._exit = EXIT;
    this._detail = 1;
    this._night = 0;
    this._focus = new THREE.Vector3();

    this.stats = { groups: 0, active: 0, switches: 0, impostors: 0, evaluations: 0 };

    for (const d of DISTRICTS) this._rects.set(d.id, d.rect || fallbackRect(d));
    if (this.infra && this.infra.groupList) this.stats.groups = this.infra.groupList.length;

    this._buildImpostors();
    this.update(this._focus.set(0, 0, 0), 1);
  }

  /* ---------------------------------------------------------------------------
     Ligações opcionais — chamadas quando os subsistemas existirem
     ------------------------------------------------------------------------ */
  attach(obj) {
    if (!obj) return;
    if (obj.buildings) this.buildings = obj.buildings;
    if (obj.props) this.props = obj.props;
    if (obj.roads) this.roads = obj.roads;
    if (obj.city) this.city = obj.city;
    this._applyDetail();
  }

  setWorld(city) {
    if (!city) return;
    this.city = city;
    this.attach({
      buildings: city.buildings,
      props: city.props,
      roads: city.roads
    });
    if (city.infra) this.infra = city.infra;
  }

  setQuality(tier) {
    const name = typeof tier === 'string' ? tier : (tier && tier.name) || '';
    if (name === 'low') { this._detail = 0.35; this._enter = 380; this._exit = 500; }
    else if (name === 'med') { this._detail = 0.7; this._enter = 460; this._exit = 600; }
    else { this._detail = 1; this._enter = ENTER; this._exit = EXIT; }
    if (this.impostors) this.impostors.count = name === 'low' ? Math.floor(this._impostorTotal * 0.55) : this._impostorTotal;
    this._applyDetail();
    this._sig = '';
    this._acc = TICK;
  }

  setNight(n) {
    this._night = clamp(n || 0, 0, 1);
    if (this.impostorMat) {
      this.impostorMat.emissiveIntensity = this._night * 0.35;
    }
  }

  _applyDetail() {
    const d = this._detail;
    if (this.buildings && typeof this.buildings.setDetail === 'function') this.buildings.setDetail(d);
    if (this.props && typeof this.props.setDetail === 'function') this.props.setDetail(d);
    if (this.roads && typeof this.roads.setDetail === 'function') this.roads.setDetail(d);
    if (this.city && typeof this.city.setDetail === 'function') this.city.setDetail(d);
  }

  /* ---------------------------------------------------------------------------
     Horizonte distante: silhueta de cidade além do mundo jogável
     ------------------------------------------------------------------------ */
  _buildImpostors() {
    const rng = mulberry32(0x51de7a);
    const items = [];
    const c = new THREE.Color();

    /* dois anéis de profundidade, sem cobrir o mar a leste */
    for (let ring = 0; ring < 2; ring++) {
      const radius = ring === 0 ? HALF + 210 : HALF + 430;
      const count = ring === 0 ? 74 : 52;
      for (let i = 0; i < count; i++) {
        const a = (i / count) * Math.PI * 2 + rng() * 0.05;
        const r = radius + (rng() - 0.5) * 90;
        const x = Math.cos(a) * r;
        const z = Math.sin(a) * r;
        if (x > HALF * 0.82) continue;                 /* leste é oceano */
        const w = 26 + rng() * 54;
        const dp = 26 + rng() * 54;
        const h = (ring === 0 ? 46 : 30) + rng() * (ring === 0 ? 130 : 90);
        const dist = districtAt(clamp(x, -HALF, HALF), clamp(z, -HALF, HALF));
        c.setHex(dist.mapNum !== undefined ? dist.mapNum : parseInt(dist.map.slice(1), 16));
        c.multiplyScalar(ring === 0 ? 0.55 : 0.38);
        items.push({ x, z, w, d: dp, h, r: c.r, g: c.g, b: c.b });
      }
    }

    this._impostorTotal = items.length;
    if (!items.length) return;

    const geo = new THREE.BoxGeometry(1, 1, 1);
    geo.translate(0, 0.5, 0);
    this.impostorMat = new THREE.MeshLambertMaterial({
      color: 0xffffff, fog: true, emissive: 0x0a1a26, emissiveIntensity: 0
    });
    const mesh = new THREE.InstancedMesh(geo, this.impostorMat, items.length);
    const d = new THREE.Object3D();
    items.forEach((it, i) => {
      d.position.set(it.x, -2, it.z);
      d.rotation.set(0, 0, 0);
      d.scale.set(it.w, it.h, it.d);
      d.updateMatrix();
      mesh.setMatrixAt(i, d.matrix);
      mesh.setColorAt(i, c.setRGB(it.r, it.g, it.b));
    });
    mesh.frustumCulled = false;
    mesh.castShadow = false;
    mesh.receiveShadow = false;
    mesh.renderOrder = -10;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    this.scene.add(mesh);
    this.impostors = mesh;
    this.stats.impostors = items.length;
  }

  /* ---------------------------------------------------------------------------
     Frame — reavalia a 5 Hz e só toca na cena quando o conjunto muda
     ------------------------------------------------------------------------ */
  update(focus, dt = 0.016) {
    if (!focus) return;
    this._acc += clamp(dt, 0, 0.25);
    if (this._acc < TICK) return;
    this._acc = 0;
    this.stats.evaluations++;

    const x = focus.x, z = focus.z;
    const next = this._next;
    next.clear();

    for (const d of DISTRICTS) {
      const r = this._rects.get(d.id);
      const dist = rectDistance(x, z, r);
      const was = this.active.has(d.id);
      if (was ? dist <= this._exit : dist <= this._enter) next.add(d.id);
    }

    /* o anel precisa existir mesmo quando o jogador está entre distritos */
    if (inRingBand(x, z, 140)) next.add('orbital');
    const here = districtAt(x, z);
    if (here) next.add(here.id);

    /* assinatura barata: evita setDetail quando nada mudou */
    let sig = '';
    for (const d of DISTRICTS) if (next.has(d.id)) sig += d.id + '|';
    if (sig === this._sig) return;
    this._sig = sig;

    this.active.clear();
    for (const id of next) this.active.add(id);
    this.stats.active = this.active.size;
    this.stats.switches++;

    if (this.infra && typeof this.infra.setDetail === 'function') {
      this.infra.setDetail(this.active);
    }
  }

  /*consulta usada por debug/cockpit: o grupo está ativo? */
  isActive(id) { return this.active.has(id); }

  dispose() {
    if (this.impostors) {
      this.scene.remove(this.impostors);
      this.impostors.geometry.dispose();
      this.impostorMat.dispose();
      this.impostors = null;
    }
    this.active.clear();
    this._next.clear();
    this._rects.clear();
  }
}