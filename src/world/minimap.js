import { LAYOUT, lineAt, RING, RING_W } from './layout.js';
import { WATER_X } from './ocean.js';
import { DISTRICTS, WATER_BODIES, RUNWAY, districtAt } from './districts.js';

/* ============================================================================
   NEON HARBOR — minimap.js
   ----------------------------------------------------------------------------
   Radar de porto em Canvas 2D. Giratório, com zoom, pan temporário e camada
   estática pré-renderizada.

   O que muda em relação à versão anterior:
     • CAMADA ESTÁTICA ASSADA. Quarteirões, ruas, distritos, água, anel, pista,
       túnel, viaduto, píer e marina são desenhados UMA vez num canvas offscreen
       em coordenadas de mundo. O frame custa um drawImage em vez de ~450
       fillRect/stroke por quadro.
     • TAMANHO REAL. O canvas media o próprio clientWidth e se re-escala via
       ResizeObserver: os breakpoints do CSS (184/156/126/108/104 px) deixam de
       esticar o desenho.
     • GEOGRAFIA VERDADEIRA. Retângulos reais dos distritos, corpos d'água,
       Orbital, pista, túnel e viaduto — não quadrados de 520 m centrados em
       pontos chumbados.
     • ZOOM + PAN. Roda do mouse, clique para alternar nível, arraste para
       olhar em volta com retorno automático ao jogador. Nível persistido.
     • LEITURA. Cone de visão, varredura de radar, rosa dos ventos, barra de
       escala, nome do distrito, ícones de evento e marcador pulsante.

   Contrato preservado: new Minimap(canvas) e
   draw(dt, px, pz, yaw, cars, marker, peds, icons).
   Adições opcionais: setWorld(city), setZoomLevel(i), recenter(), destroy().
   ========================================================================== */

const { GRID, CELL, HALF, ROAD } = LAYOUT;

/* extensão do mundo desenhada na camada assada */
const MAP = { x0: -HALF - 30, x1: WATER_X + 172, z0: -HALF - 30, z1: HALF + 30 };
const MAP_W = Math.round(MAP.x1 - MAP.x0);
const MAP_H = Math.round(MAP.z1 - MAP.z0);

const ZOOMS = [0.15, 0.22, 0.32, 0.46, 0.66];
const DEFAULT_ZOOM = 2;
const ZOOM_KEY = 'nh_minimap_zoom';

const C = {
  void: '#050d14',
  deep: '#081420',
  block: '#101f2a',
  blockEdge: '#16303f',
  road: '#2b4a5e',
  roadHi: '#3d7590',
  ocean: '#0a3d4a',
  oceanDeep: '#062a34',
  sand: '#8a6a4a',
  wood: '#6b4a2f',
  ring: '#8a4fff',
  runway: '#2a3038',
  paint: '#cfd8dc',
  cyan: '#19e3ff',
  mag: '#ff2e88',
  amber: '#ffb347',
  teal: '#0fd1b2',
  sand2: '#e8d5b5',
  slate: '#9fb8c8',
  slateDim: '#5a7a8a',
  danger: '#ff4757'
};

const EMOJI = '"Apple Color Emoji","Segoe UI Emoji","Noto Color Emoji",sans-serif';
const DISP = '"Chakra Petch",system-ui,sans-serif';
const MONO = 'ui-monospace,"SF Mono",Consolas,monospace';

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

function roundRectPath(g, x, y, w, h, r) {
  if (typeof g.roundRect === 'function') { g.beginPath(); g.roundRect(x, y, w, h, r); return; }
  const rr = Math.min(r, w / 2, h / 2);
  g.beginPath();
  g.moveTo(x + rr, y);
  g.lineTo(x + w - rr, y); g.arcTo(x + w, y, x + w, y + rr, rr);
  g.lineTo(x + w, y + h - rr); g.arcTo(x + w, y + h, x + w - rr, y + h, rr);
  g.lineTo(x + rr, y + h); g.arcTo(x, y + h, x, y + h - rr, rr);
  g.lineTo(x, y + rr); g.arcTo(x, y, x + rr, y, rr);
  g.closePath();
}

export class Minimap {
  constructor(canvas) {
    this.cv = canvas;
    this.g = canvas.getContext('2d', { alpha: true });
    this.size = 0;
    this.dpr = 1;

    this.zoomIndex = DEFAULT_ZOOM;
    try {
      const v = parseInt(localStorage.getItem(ZOOM_KEY), 10);
      if (v >= 0 && v < ZOOMS.length) this.zoomIndex = v;
    } catch (e) { /* storage indisponível: usa padrão */ }
    this.scale = ZOOMS[this.zoomIndex];

    this.panX = 0; this.panZ = 0;
    this._panIdle = 0;
    this._drag = null;
    this._moved = false;

    this._pulse = 0;
    this._sweep = 0;
    this._world = null;
    this._layer = null;
    this._vignette = null;
    this._cone = null;
    this._lastDistrict = '';

    this._onWheel = e => {
      e.preventDefault();
      this.setZoomLevel(this.zoomIndex + (e.deltaY > 0 ? -1 : 1));
    };
    this._onDown = e => {
      this._drag = { x: e.clientX, y: e.clientY, id: e.pointerId };
      this._moved = false;
      try { this.cv.setPointerCapture(e.pointerId); } catch (err) { /* sem capture */ }
      this.cv.style.cursor = 'grabbing';
    };
    this._onMove = e => {
      if (!this._drag || e.pointerId !== this._drag.id) return;
      const dx = e.clientX - this._drag.x, dy = e.clientY - this._drag.y;
      if (Math.abs(dx) + Math.abs(dy) > 3) this._moved = true;
      const a = -this._yawNow;
      const ca = Math.cos(a), sa = Math.sin(a);
      /* movimento de tela → deslocamento de mundo (inverso da rotação) */
      const wx = (dx * ca + dy * sa) / this.scale;
      const wz = (-dx * sa + dy * ca) / this.scale;
      this.panX -= wx; this.panZ -= wz;
      const lim = 420;
      this.panX = clamp(this.panX, -lim, lim);
      this.panZ = clamp(this.panZ, -lim, lim);
      this._drag.x = e.clientX; this._drag.y = e.clientY;
      this._panIdle = 0;
    };
    this._onUp = e => {
      if (!this._drag || e.pointerId !== this._drag.id) return;
      this._drag = null;
      this.cv.style.cursor = 'grab';
      if (!this._moved) this.setZoomLevel((this.zoomIndex + 1) % ZOOMS.length);
      else this._panIdle = 0;
    };
    this._onDouble = () => this.recenter();

    this.cv.style.cursor = 'grab';
    this.cv.style.touchAction = 'none';
    this.cv.style.pointerEvents = 'auto';
    this.cv.addEventListener('wheel', this._onWheel, { passive: false });
    this.cv.addEventListener('pointerdown', this._onDown);
    this.cv.addEventListener('pointermove', this._onMove);
    this.cv.addEventListener('pointerup', this._onUp);
    this.cv.addEventListener('pointercancel', this._onUp);
    this.cv.addEventListener('dblclick', this._onDouble);

    this._ro = null;
    if (typeof ResizeObserver === 'function') {
      this._ro = new ResizeObserver(() => this._resize());
      this._ro.observe(this.cv);
    }
    this._yawNow = 0;
    this._bake();
    this._resize();
  }

  /* ---------------------------------------------------------------------------
     Enriquecimento opcional com a cidade viva
     ------------------------------------------------------------------------ */
  setWorld(city) {
    if (!city) return;
    this._world = city;
    this._bake();
  }

  setZoomLevel(i) {
    const n = clamp(i | 0, 0, ZOOMS.length - 1);
    if (n === this.zoomIndex) return;
    this.zoomIndex = n;
    this.scale = ZOOMS[n];
    try { localStorage.setItem(ZOOM_KEY, String(n)); } catch (e) { /* ignora */ }
  }

  recenter() { this.panX = 0; this.panZ = 0; this._panIdle = 0; }

  destroy() {
    if (this._ro) { this._ro.disconnect(); this._ro = null; }
    this.cv.removeEventListener('wheel', this._onWheel);
    this.cv.removeEventListener('pointerdown', this._onDown);
    this.cv.removeEventListener('pointermove', this._onMove);
    this.cv.removeEventListener('pointerup', this._onUp);
    this.cv.removeEventListener('pointercancel', this._onUp);
    this.cv.removeEventListener('dblclick', this._onDouble);
    this._layer = null;
  }

  /* ---------------------------------------------------------------------------
     Dimensões
     ------------------------------------------------------------------------ */
  _resize() {
    const css = Math.round(this.cv.clientWidth || this.cv.getBoundingClientRect().width || 184);
    if (css < 8) return;
    const dpr = Math.min(2, (typeof devicePixelRatio === 'number' ? devicePixelRatio : 1));
    if (css === this.size && dpr === this.dpr) return;
    this.size = css;
    this.dpr = dpr;
    this.cv.width = Math.round(css * dpr);
    this.cv.height = Math.round(css * dpr);
    this.g.setTransform(dpr, 0, 0, dpr, 0, 0);

    const c = css / 2;
    const v = this.g.createRadialGradient(c, c, css * 0.30, c, c, css * 0.74);
    v.addColorStop(0, 'rgba(3,8,14,0)');
    v.addColorStop(0.72, 'rgba(3,8,14,0.18)');
    v.addColorStop(1, 'rgba(3,8,14,0.72)');
    this._vignette = v;

    const cone = this.g.createRadialGradient(c, c, 2, c, c, css * 0.42);
    cone.addColorStop(0, 'rgba(25,227,255,0.26)');
    cone.addColorStop(0.6, 'rgba(25,227,255,0.09)');
    cone.addColorStop(1, 'rgba(25,227,255,0)');
    this._cone = cone;
  }

  /* ---------------------------------------------------------------------------
     Camada estática assada em coordenadas de mundo (1 px = 1 m)
     ------------------------------------------------------------------------ */
  _bake() {
    const cv = this._layer || document.createElement('canvas');
    cv.width = MAP_W; cv.height = MAP_H;
    const g = cv.getContext('2d');
    g.setTransform(1, 0, 0, 1, -MAP.x0, -MAP.z0);
    g.clearRect(MAP.x0, MAP.z0, MAP_W, MAP_H);

    /* fundo */
    g.fillStyle = C.void;
    g.fillRect(MAP.x0, MAP.z0, MAP_W, MAP_H);

    /* mar aberto + plataforma costeira */
    g.fillStyle = C.oceanDeep;
    g.fillRect(WATER_X, MAP.z0, MAP.x1 - WATER_X, MAP_H);
    g.fillStyle = C.ocean;
    g.fillRect(WATER_X, MAP.z0, 90, MAP_H);
    g.fillStyle = C.sand;
    g.globalAlpha = 0.55;
    g.fillRect(HALF + 8, MAP.z0, WATER_X - HALF - 8, MAP_H);
    g.globalAlpha = 1;

    /* distritos: forma real + lavagem de cor */
    for (const d of DISTRICTS) {
      const r = d.rect;
      const x0 = Math.max(r.x0, MAP.x0), x1 = Math.min(r.x1, WATER_X);
      const z0 = Math.max(r.z0, MAP.z0), z1 = Math.min(r.z1, MAP.z1);
      if (x1 <= x0 || z1 <= z0) continue;
      g.fillStyle = d.map;
      g.globalAlpha = 0.5;
      g.fillRect(x0, z0, x1 - x0, z1 - z0);
      g.globalAlpha = 1;
    }

    /* quarteirões em um único path */
    g.beginPath();
    for (let i = 0; i < GRID; i++) {
      for (let j = 0; j < GRID; j++) {
        g.rect(-HALF + i * CELL + ROAD / 2, -HALF + j * CELL + ROAD / 2, CELL - ROAD, CELL - ROAD);
      }
    }
    g.fillStyle = C.block;
    g.globalAlpha = 0.82;
    g.fill();
    g.globalAlpha = 1;
    g.strokeStyle = C.blockEdge;
    g.lineWidth = 1;
    g.stroke();

    /* malha viária em um único stroke */
    g.beginPath();
    for (let i = 0; i <= GRID; i++) {
      const L = lineAt(i);
      g.moveTo(L, -HALF); g.lineTo(L, HALF);
      g.moveTo(-HALF, L); g.lineTo(HALF, L);
    }
    g.strokeStyle = C.road;
    g.lineWidth = ROAD * 0.72;
    g.lineCap = 'butt';
    g.stroke();

    /* eixos principais mais claros */
    g.beginPath();
    for (let i = 0; i <= GRID; i += 4) {
      const L = lineAt(i);
      g.moveTo(L, -HALF); g.lineTo(L, HALF);
      g.moveTo(-HALF, L); g.lineTo(HALF, L);
    }
    g.strokeStyle = C.roadHi;
    g.lineWidth = ROAD * 0.34;
    g.globalAlpha = 0.55;
    g.stroke();
    g.globalAlpha = 1;

    /* corpos d'água internos */
    for (const w of WATER_BODIES) {
      g.fillStyle = C.ocean;
      g.fillRect(w.x0, w.z0, w.x1 - w.x0, w.z1 - w.z0);
      g.strokeStyle = 'rgba(25,227,255,0.22)';
      g.lineWidth = 2;
      g.strokeRect(w.x0, w.z0, w.x1 - w.x0, w.z1 - w.z0);
    }

    /* pontes onde a malha cruza a água */
    g.strokeStyle = C.roadHi;
    g.lineWidth = ROAD * 0.6;
    g.beginPath();
    for (const w of WATER_BODIES) {
      for (let i = 0; i <= GRID; i++) {
        const L = lineAt(i);
        if (L > w.x0 && L < w.x1) { g.moveTo(L, w.z0 - 4); g.lineTo(L, w.z1 + 4); }
        if (L > w.z0 && L < w.z1) { g.moveTo(w.x0 - 4, L); g.lineTo(w.x1 + 4, L); }
      }
    }
    g.stroke();

    /* viaduto central */
    g.strokeStyle = 'rgba(61,117,144,0.85)';
    g.lineWidth = 12;
    g.beginPath(); g.moveTo(-400, 0); g.lineTo(400, 0); g.stroke();

    /* anel Orbital */
    g.strokeStyle = C.ring;
    g.lineWidth = RING_W * 0.85;
    g.globalAlpha = 0.9;
    g.strokeRect(-RING, -RING, RING * 2, RING * 2);
    g.globalAlpha = 1;
    g.strokeStyle = 'rgba(138,79,255,0.35)';
    g.lineWidth = RING_W * 2.1;
    g.strokeRect(-RING, -RING, RING * 2, RING * 2);

    /* acessos do anel */
    g.strokeStyle = C.ring;
    g.lineWidth = 10;
    g.globalAlpha = 0.75;
    g.beginPath();
    g.moveTo(0, -RING - 90); g.lineTo(0, -RING);
    g.moveTo(0, RING); g.lineTo(0, RING + 90);
    g.moveTo(-RING - 90, 0); g.lineTo(-RING, 0);
    g.moveTo(RING, 0); g.lineTo(RING + 90, 0);
    g.stroke();
    g.globalAlpha = 1;

    /* túnel das Colinas */
    g.strokeStyle = 'rgba(159,184,200,0.55)';
    g.lineWidth = ROAD * 0.55;
    g.setLineDash([9, 7]);
    g.beginPath(); g.moveTo(lineAt(2), -480); g.lineTo(lineAt(2), -320); g.stroke();
    g.setLineDash([]);

    /* aeroporto */
    g.fillStyle = C.runway;
    g.fillRect(RUNWAY.x0, RUNWAY.z0, RUNWAY.x1 - RUNWAY.x0, RUNWAY.z1 - RUNWAY.z0);
    g.strokeStyle = 'rgba(207,216,220,0.5)';
    g.lineWidth = 3;
    g.setLineDash([12, 12]);
    g.beginPath(); g.moveTo(0, RUNWAY.z0 + 10); g.lineTo(0, RUNWAY.z1 - 10); g.stroke();
    g.setLineDash([]);
    g.strokeStyle = 'rgba(232,213,181,0.35)';
    g.lineWidth = 2;
    g.strokeRect(RUNWAY.x0, RUNWAY.z0, RUNWAY.x1 - RUNWAY.x0, RUNWAY.z1 - RUNWAY.z0);

    /* píer */
    const pier = (this._world && this._world.props && this._world.props.pier) ||
      { x0: WATER_X - 4, x1: WATER_X + 56, z0: 35, z1: 45 };
    g.fillStyle = C.wood;
    g.fillRect(pier.x0, pier.z0, pier.x1 - pier.x0, pier.z1 - pier.z0);

    /* marina: espinha + dedos */
    g.fillStyle = C.wood;
    g.fillRect(HALF + 38, 185, 8, 110);
    for (let i = 0; i < 4; i++) g.fillRect(HALF + 40, 198 + i * 24, 68, 4);

    /* heliponto */
    g.strokeStyle = 'rgba(61,220,132,0.6)';
    g.lineWidth = 2;
    g.beginPath(); g.arc(-120, 170, 9, 0, Math.PI * 2); g.stroke();

    /* contornos dos distritos por cima */
    for (const d of DISTRICTS) {
      const r = d.rect;
      const x0 = Math.max(r.x0, MAP.x0), x1 = Math.min(r.x1, WATER_X);
      const z0 = Math.max(r.z0, MAP.z0), z1 = Math.min(r.z1, MAP.z1);
      if (x1 <= x0 || z1 <= z0) continue;
      g.strokeStyle = d.color;
      g.globalAlpha = 0.22;
      g.lineWidth = 2.5;
      g.strokeRect(x0, z0, x1 - x0, z1 - z0);
      g.globalAlpha = 1;
    }

    this._layer = cv;
  }

  /* ---------------------------------------------------------------------------
     Frame
     ------------------------------------------------------------------------ */
  draw(dt, px, pz, yaw, cars, marker, peds, icons) {
    const css = Math.round(this.cv.clientWidth || 0);
    if (css < 8) return;
    if (css !== this.size) this._resize();
    if (this.size < 8) return;

    const step = clamp(dt || 0.016, 0, 0.1);
    this._pulse += step;
    this._sweep = (this._sweep + step * 0.62) % (Math.PI * 2);
    this._yawNow = yaw || 0;

    /* pan volta ao jogador depois de um respiro */
    if (!this._drag && (this.panX || this.panZ)) {
      this._panIdle += step;
      if (this._panIdle > 3.5) {
        const k = 1 - Math.exp(-3.2 * step);
        this.panX += (0 - this.panX) * k;
        this.panZ += (0 - this.panZ) * k;
        if (Math.abs(this.panX) < 0.4 && Math.abs(this.panZ) < 0.4) { this.panX = 0; this.panZ = 0; }
      }
    }

    const g = this.g, S = this.size, c = S / 2, sc = this.scale;
    const cxw = px + this.panX, czw = pz + this.panZ;
    const a = -this._yawNow, ca = Math.cos(a), sa = Math.sin(a);
    const toScreen = (x, z) => {
      const dx = x - cxw, dz = z - czw;
      return [c + (dx * ca - dz * sa) * sc, c + (dx * sa + dz * ca) * sc];
    };
    const reach = (S * 0.78) / sc;

    g.clearRect(0, 0, S, S);
    g.save();
    roundRectPath(g, 0, 0, S, S, Math.max(8, S * 0.075));
    g.clip();

    g.fillStyle = C.deep;
    g.fillRect(0, 0, S, S);

    /* mundo assado */
    g.save();
    g.translate(c, c); g.rotate(a); g.scale(sc, sc); g.translate(-cxw, -czw);
    g.imageSmoothingEnabled = true;
    g.imageSmoothingQuality = 'high';
    if (this._layer) g.drawImage(this._layer, MAP.x0, MAP.z0);

    /* marcador de objetivo */
    if (marker) {
      const r = (7 + Math.sin(this._pulse * 4) * 2.6) / sc;
      g.strokeStyle = C.mag;
      g.lineWidth = 3.2 / sc;
      g.beginPath(); g.arc(marker.x, marker.z, r, 0, Math.PI * 2); g.stroke();
      g.fillStyle = C.mag;
      g.beginPath(); g.arc(marker.x, marker.z, 3 / sc, 0, Math.PI * 2); g.fill();
    }

    /* pedestres: um path, um fill */
    if (peds && peds.length) {
      const s = 2.4 / sc;
      g.beginPath();
      for (let i = 0; i < peds.length; i++) {
        const p = peds[i];
        if (Math.abs(p.x - cxw) > reach || Math.abs(p.z - czw) > reach) continue;
        g.rect(p.x - s / 2, p.z - s / 2, s, s);
      }
      g.fillStyle = C.slateDim;
      g.fill();
    }

    /* tráfego: um path, um fill */
    if (cars && cars.length) {
      const r = 3.1 / sc;
      g.beginPath();
      for (let i = 0; i < cars.length; i++) {
        const v = cars[i];
        const x = v.pos ? v.pos.x : v.x, z = v.pos ? v.pos.z : v.z;
        if (Math.abs(x - cxw) > reach || Math.abs(z - czw) > reach) continue;
        g.moveTo(x + r, z);
        g.arc(x, z, r, 0, Math.PI * 2);
      }
      g.fillStyle = C.amber;
      g.fill();
    }
    g.restore();

    /* cone de visão */
    if (this._cone) {
      g.save();
      g.translate(c, c);
      g.fillStyle = this._cone;
      g.beginPath();
      g.moveTo(0, 0);
      g.arc(0, 0, S * 0.42, -Math.PI / 2 - 0.52, -Math.PI / 2 + 0.52);
      g.closePath();
      g.fill();
      g.restore();
    }

    /* varredura de radar */
    g.save();
    g.translate(c, c);
    g.rotate(this._sweep);
    g.strokeStyle = 'rgba(15,209,178,0.16)';
    g.lineWidth = 1.5;
    g.beginPath(); g.moveTo(0, 0); g.lineTo(0, -c * 1.05); g.stroke();
    g.strokeStyle = 'rgba(15,209,178,0.07)';
    g.lineWidth = 6;
    g.beginPath(); g.moveTo(0, 0); g.lineTo(0, -c * 1.05); g.stroke();
    g.restore();

    /* ícones de evento e marcos, sempre na vertical */
    const marks = [];
    if (icons && icons.length) {
      for (const ic of icons) {
        if (Math.abs(ic.x - cxw) > reach || Math.abs(ic.z - czw) > reach) continue;
        marks.push(ic);
      }
    }
    if (this._world && this._world.landmarks && sc < 0.3) {
      for (const l of this._world.landmarks) {
        if (Math.abs(l.x - cxw) > reach || Math.abs(l.z - czw) > reach) continue;
        marks.push(l);
      }
    }
    if (marks.length) {
      const fs = Math.max(10, Math.round(S * 0.075));
      g.font = `${fs}px ${EMOJI}`;
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      const limit = Math.min(marks.length, 16);
      for (let i = 0; i < limit; i++) {
        const m = marks[i];
        const [sx, sy] = toScreen(m.x, m.z);
        if (sx < -12 || sx > S + 12 || sy < -12 || sy > S + 12) continue;
        g.globalAlpha = 0.94;
        g.fillText(m.icon, sx, sy);
        g.globalAlpha = 1;
      }
    }

    /* rótulos de distrito quando afastado */
    if (sc <= 0.24) {
      g.font = `700 ${Math.max(8, Math.round(S * 0.052))}px ${DISP}`;
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      for (const d of DISTRICTS) {
        const [sx, sy] = toScreen(d.label.x, d.label.z);
        if (sx < 6 || sx > S - 6 || sy < 14 || sy > S - 20) continue;
        g.fillStyle = 'rgba(3,8,14,0.7)';
        const w = g.measureText(d.short).width + 8;
        g.fillRect(sx - w / 2, sy - 7, w, 13);
        g.fillStyle = d.color;
        g.fillText(d.short, sx, sy);
      }
    }

    /* vinheta */
    if (this._vignette) { g.fillStyle = this._vignette; g.fillRect(0, 0, S, S); }

    /* jogador */
    g.save();
    g.translate(c, c);
    g.fillStyle = C.cyan;
    g.shadowColor = C.cyan;
    g.shadowBlur = 9;
    const k = S / 184;
    g.beginPath();
    g.moveTo(0, -8.5 * k); g.lineTo(5.8 * k, 6.2 * k); g.lineTo(0, 3.2 * k); g.lineTo(-5.8 * k, 6.2 * k);
    g.closePath(); g.fill();
    g.shadowBlur = 0;
    g.restore();

    /* rosa dos ventos */
    const card = [['N', -Math.PI / 2], ['L', 0], ['S', Math.PI / 2], ['O', Math.PI]];
    g.font = `700 ${Math.max(8, Math.round(S * 0.055))}px ${DISP}`;
    g.textAlign = 'center'; g.textBaseline = 'middle';
    for (const [label, ang] of card) {
      const t = ang + a;
      const rr = c - Math.max(9, S * 0.055);
      g.fillStyle = label === 'N' ? C.sand2 : 'rgba(159,184,200,0.55)';
      g.fillText(label, c + Math.cos(t) * rr, c + Math.sin(t) * rr);
    }

    /* barra de escala */
    const nice = [25, 50, 100, 200, 400, 800];
    let meters = nice[0];
    for (const n of nice) { if (n * sc <= S * 0.34) meters = n; }
    const barW = meters * sc;
    const bx = 10, by = 12;
    g.strokeStyle = 'rgba(232,213,181,0.75)';
    g.lineWidth = 1.5;
    g.beginPath();
    g.moveTo(bx, by - 3); g.lineTo(bx, by); g.lineTo(bx + barW, by); g.lineTo(bx + barW, by - 3);
    g.stroke();
    g.font = `600 ${Math.max(7, Math.round(S * 0.045))}px ${MONO}`;
    g.textAlign = 'left'; g.textBaseline = 'top';
    g.fillStyle = 'rgba(232,213,181,0.8)';
    g.fillText(`${meters} m`, bx, by + 2);

    /* nível de zoom */
    const dotR = Math.max(1.6, S * 0.011);
    for (let i = 0; i < ZOOMS.length; i++) {
      const dx = S - 10 - (ZOOMS.length - 1 - i) * (dotR * 3.2);
      g.beginPath(); g.arc(dx, 12, dotR, 0, Math.PI * 2);
      g.fillStyle = i === this.zoomIndex ? C.cyan : 'rgba(159,184,200,0.32)';
      g.fill();
    }

    /* distrito atual */
    const dist = districtAt(px, pz);
    this._lastDistrict = dist.name;
    const label = dist.name.toUpperCase();
    const fs2 = Math.max(8, Math.round(S * 0.055));
    g.font = `700 ${fs2}px ${DISP}`;
    g.textAlign = 'center'; g.textBaseline = 'middle';
    const tw = Math.min(S - 16, g.measureText(label).width + 16);
    const bh = fs2 + 8;
    const byy = S - bh - 8;
    roundRectPath(g, c - tw / 2, byy, tw, bh, bh / 2);
    g.fillStyle = 'rgba(4,12,19,0.82)';
    g.fill();
    g.strokeStyle = 'rgba(40,83,107,0.9)';
    g.lineWidth = 1;
    g.stroke();
    g.fillStyle = dist.color;
    g.fillText(label, c, byy + bh / 2 + 0.5);

    /* aviso de pan */
    if (this.panX || this.panZ) {
      g.font = `600 ${Math.max(7, Math.round(S * 0.045))}px ${MONO}`;
      g.fillStyle = 'rgba(255,179,71,0.9)';
      g.textAlign = 'center'; g.textBaseline = 'top';
      g.fillText('duplo clique centraliza', c, 24);
    }

    g.restore();

    /* moldura + cantos */
    const rad = Math.max(8, S * 0.075);
    roundRectPath(g, 0.5, 0.5, S - 1, S - 1, rad);
    g.strokeStyle = 'rgba(40,83,107,0.95)';
    g.lineWidth = 1;
    g.stroke();

    const L = Math.max(10, S * 0.085), o = 3;
    g.lineWidth = 2;
    g.strokeStyle = 'rgba(25,227,255,0.55)';
    g.beginPath();
    g.moveTo(o, o + L); g.lineTo(o, o); g.lineTo(o + L, o);
    g.moveTo(S - o - L, S - o); g.lineTo(S - o, S - o); g.lineTo(S - o, S - o - L);
    g.stroke();
    g.strokeStyle = 'rgba(255,46,136,0.55)';
    g.beginPath();
    g.moveTo(S - o - L, o); g.lineTo(S - o, o); g.lineTo(S - o, o + L);
    g.moveTo(o + L, S - o); g.lineTo(o, S - o); g.lineTo(o, S - o - L);
    g.stroke();
  }
}