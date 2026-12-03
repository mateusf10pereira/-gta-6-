import { LAYOUT, lineAt, RING, RING_W } from '../world/layout.js';
import { DISTRICTS, districtAt, WATER_BODIES, RUNWAY, LANDMARKS } from '../world/districts.js';
import { WATER_X } from '../world/ocean.js';
import { events } from '../core/events.js';

/* ============================================================================
   NEON HARBOR — ui/map.js
   ----------------------------------------------------------------------------
   O mapa completo de Costa Serena. Não é mais uma grade de quadrados com
   zoom por roda: é uma carta náutica viva da cidade.

   O que muda de verdade:
     • GEOGRAFIA REAL. Retângulos verdadeiros dos distritos, corpos d'água,
       Orbital com acessos, viaduto central, túnel, pontes, pista, píer, marina
       e heliponto — lidos dos módulos de mundo, não de pontos chumbados.
     • CAMADA ASSADA. A cartografia é pré-renderizada uma vez em canvas
       offscreen (2 px/m no desktop, 1 no touch). O frame custa um drawImage;
       rótulos e ícones são desenhados em espaço de tela, sempre nítidos.
     • NAVEGAÇÃO DE VERDADE. Roda com zoom no cursor, arraste, pinça no mobile,
       duplo clique aproxima, botões +/−, teclado (+ − C X setas), e "seguir"
       que recentraliza no jogador com voo suave.
     • ROTA DO JOGADOR. Clique no mapa marca um destino: linha tracejada
       animada até você, distância ao vivo, evento 'waypoint' para o mundo.
       Clique direito ou X limpa. O mapa lembra a rota entre aberturas.
     • FILTROS PERSISTENTES. Distritos, marcos, eventos, polícia, tráfego e
       malha viária — cada camada liga/desliga e a escolha sobrevive ao reload.
     • LEITURA. Tooltip de distrito com resposta policial e limite da via,
       régua de escala, coordenadas sob o cursor, rosa dos ventos e legenda
       clicável que voa até o distrito.

   Contrato preservado: new FullMap(root, game), toggle(v), .open, resize(),
   draw(), #fullmap / #map-cv / #map-legend / #map-close.
   Adições: attach({city, traffic, police, movement}), update(dt),
   flyTo(x,z,zoom), setWaypoint(x,z), clearWaypoint(), destroy().
   ========================================================================== */

const { GRID, HALF, ROAD } = LAYOUT;
const CELL = LAYOUT.CELL;
const STORE = 'nh_map_v1';
const ZMIN = 0.26, ZMAX = 2.4;
const BAKE_X0 = -HALF - 40, BAKE_X1 = WATER_X + 180;
const BAKE_Z0 = -HALF - 40, BAKE_Z1 = HALF + 40;
const BW = BAKE_X1 - BAKE_X0, BH = BAKE_Z1 - BAKE_Z0;
const EMOJI = '"Apple Color Emoji","Segoe UI Emoji","Noto Color Emoji",sans-serif';
const DISP = '"Chakra Petch",system-ui,sans-serif';
const MONO = 'ui-monospace,"SF Mono",Consolas,monospace';
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const ease = t => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);

const FILTERS = [
  ['districts', 'Distritos'], ['landmarks', 'Marcos'], ['events', 'Eventos'],
  ['police', 'Polícia'], ['traffic', 'Tráfego'], ['grid', 'Malha viária']
];

const CSS_ID = 'fm-extra-css';
const EXTRA_CSS = `
#fullmap .map-panel{width:min(880px,96vw)}
#fullmap .fm-head{display:flex;align-items:baseline;justify-content:space-between;gap:10px;margin-bottom:12px}
#fullmap .fm-head h2{margin:0}
#fullmap .fm-sub{font:600 9.5px/1 var(--mono);letter-spacing:.22em;color:var(--sand-dim,#b9a684);white-space:nowrap}
#fullmap .fm-wrap{position:relative}
#map-cv{cursor:crosshair}
#map-cv.dragging{cursor:grabbing}
#fm-tip{position:absolute;left:0;top:0;pointer-events:none;opacity:0;transition:opacity .12s;z-index:3;
  background:rgba(4,12,19,.92);border:1px solid var(--line2,#28536b);border-left:3px solid var(--c,#19e3ff);
  border-radius:8px;padding:7px 10px;max-width:230px;box-shadow:0 8px 24px rgba(0,0,0,.5)}
#fm-tip.on{opacity:1}
#fm-tip b{display:block;font:700 11.5px/1.2 var(--disp);letter-spacing:.06em;color:var(--text,#eaf6fb)}
#fm-tip span{display:block;margin-top:3px;font:500 9.5px/1.5 var(--mono);color:var(--text2,#9fb8c8)}
#fullmap .fm-toolbar{display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-top:10px}
#fullmap .fm-btn{font:600 11px/1 var(--disp);letter-spacing:.08em;color:var(--text,#eaf6fb);
  background:var(--surface2,#0e2231);border:1px solid var(--line2,#28536b);border-radius:8px;
  padding:8px 11px;cursor:pointer;transition:.14s}
#fullmap .fm-btn:hover{border-color:var(--cyan,#19e3ff);color:var(--cyan,#19e3ff);box-shadow:0 0 12px rgba(25,227,255,.25)}
#fullmap .fm-btn.on{border-color:var(--teal,#0fd1b2);color:var(--teal,#0fd1b2);box-shadow:0 0 10px rgba(15,209,178,.3)}
#fullmap .fm-filters{display:flex;gap:5px;flex-wrap:wrap;margin-left:auto}
#fullmap .fm-chip{font:600 9.5px/1 var(--disp);letter-spacing:.1em;color:var(--text2,#9fb8c8);
  background:transparent;border:1px solid var(--line,#1c3a4d);border-radius:999px;padding:6px 10px;cursor:pointer;transition:.14s}
#fullmap .fm-chip.on{color:#050d14;background:var(--sand,#e8d5b5);border-color:var(--sand,#e8d5b5)}
#fullmap .fm-chip:hover{border-color:var(--cyan,#19e3ff)}
#fullmap .map-legend span{cursor:pointer;transition:.14s;user-select:none}
#fullmap .map-legend span:hover{background:var(--surface3,#123044);color:var(--text,#eaf6fb)}
#fullmap .map-legend span.active{border-color:var(--c);color:var(--c);box-shadow:0 0 10px rgba(25,227,255,.15)}
#fullmap .fm-status{display:flex;align-items:center;gap:14px;margin-top:9px;font:600 10px/1 var(--mono);
  letter-spacing:.05em;color:var(--text2,#9fb8c8);flex-wrap:wrap}
#fullmap .fm-scale{display:flex;align-items:center;gap:7px}
#fullmap .fm-scale i{display:block;height:5px;border:1px solid var(--sand,#e8d5b5);border-top:0;width:80px}
#fullmap #fm-coords{color:var(--sand,#e8d5b5)}
#fullmap .fm-hint{margin-left:auto;opacity:.65}
#fullmap .fm-actions{display:flex;gap:8px;margin-top:12px}
#fullmap .fm-actions .btn{margin:0}
@media (max-width:760px){
  #fullmap .fm-filters{margin-left:0;width:100%}
  #fullmap .fm-hint{display:none}
  #fullmap .fm-sub{display:none}
}
`;

function injectCSS() {
  if (document.getElementById(CSS_ID)) return;
  const s = document.createElement('style');
  s.id = CSS_ID;
  s.textContent = EXTRA_CSS;
  document.head.appendChild(s);
}

export class FullMap {
  constructor(root, game) {
    injectCSS();
    this.game = game;
    this._refs = {};
    this.open = false;

    this.zoom = 0.42;
    this.ox = 0; this.oz = 0;
    this.follow = true;
    this.waypoint = null;
    this.filters = { districts: true, landmarks: true, events: true, police: true, traffic: true, grid: true };
    this._fly = null;
    this._pulse = 0;
    this._lastT = performance.now();
    this._hover = null;
    this._activeLegend = '';
    this._coordsCache = '';
    this._scaleCache = '';
    this._pointers = new Map();
    this._drag = null;
    this._pinch = null;
    this._moved = 0;

    this._load();

    const el = this.el = document.createElement('div');
    el.id = 'fullmap';
    el.className = 'screen';
    el.innerHTML = `
      <div class="panel map-panel">
        <div class="fm-head"><h2>NEON HARBOR — COSTA SERENA</h2><span class="fm-sub">CARTA URBANA · CLIQUE MARCA ROTA</span></div>
        <div class="fm-wrap">
          <canvas id="map-cv" aria-label="Mapa de Neon Harbor"></canvas>
          <div id="fm-tip"><b></b><span></span></div>
        </div>
        <div class="fm-toolbar">
          <button class="fm-btn" id="fm-zoomout" title="Afastar (−)" aria-label="Afastar">−</button>
          <button class="fm-btn" id="fm-zoomin" title="Aproximar (+)" aria-label="Aproximar">+</button>
          <button class="fm-btn" id="fm-center" title="Seguir jogador (C)">◎ Seguir</button>
          <button class="fm-btn" id="fm-clear" title="Limpar rota (X)">✕ Rota</button>
          <div class="fm-filters" id="fm-filters">${FILTERS.map(([k, label]) =>
      `<button class="fm-chip${this.filters[k] ? ' on' : ''}" data-f="${k}">${label}</button>`).join('')}</div>
        </div>
        <div class="map-legend" id="map-legend"></div>
        <div class="fm-status">
          <span class="fm-scale"><i id="fm-scalebar"></i><b id="fm-scalelabel">200 m</b></span>
          <span id="fm-coords">—</span>
          <span class="fm-hint">roda: zoom · arraste: mover · clique: rota · botão direito: limpar</span>
        </div>
        <div class="fm-actions"><button class="btn" id="map-close">Fechar (M)</button></div>
      </div>`;
    root.appendChild(el);

    this.cv = el.querySelector('#map-cv');
    this.g = this.cv.getContext('2d');
    this.tip = el.querySelector('#fm-tip');
    this._e = {
      center: el.querySelector('#fm-center'),
      coords: el.querySelector('#fm-coords'),
      scaleBar: el.querySelector('#fm-scalebar'),
      scaleLabel: el.querySelector('#fm-scalelabel'),
      legend: el.querySelector('#map-legend')
    };
    this._e.center.classList.toggle('on', this.follow);

    /* legenda clicável: voa até o distrito */
    this._e.legend.innerHTML = DISTRICTS.map(d =>
      `<span style="--c:${d.color}" data-d="${d.id}" role="button" tabindex="0">${d.icon} ${d.name}</span>`).join('');
    this._e.legend.addEventListener('click', e => {
      const s = e.target.closest('[data-d]');
      if (s) this._gotoDistrict(s.dataset.d);
    });
    this._e.legend.addEventListener('keydown', e => {
      if (e.key !== 'Enter') return;
      const s = e.target.closest('[data-d]');
      if (s) this._gotoDistrict(s.dataset.d);
    });

    el.querySelector('#map-close').addEventListener('click', () => this.toggle(false));
    el.querySelector('#fm-zoomin').addEventListener('click', () => this._zoomAt(this._lw / 2, this._lh / 2, 1.35));
    el.querySelector('#fm-zoomout').addEventListener('click', () => this._zoomAt(this._lw / 2, this._lh / 2, 1 / 1.35));
    this._e.center.addEventListener('click', () => this._centerOnPlayer(true));
    el.querySelector('#fm-clear').addEventListener('click', () => this.clearWaypoint());
    el.querySelector('#fm-filters').addEventListener('click', e => {
      const b = e.target.closest('[data-f]');
      if (!b) return;
      const k = b.dataset.f;
      this.filters[k] = !this.filters[k];
      b.classList.toggle('on', this.filters[k]);
      this._save();
      this.draw();
    });

    /* ---- ponteiros: arraste, pinça, clique-rota, hover ---- */
    this._onDown = e => {
      this.cv.setPointerCapture(e.pointerId);
      const p = this._toLogical(e);
      this._pointers.set(e.pointerId, p);
      if (this._pointers.size === 1) {
        this._drag = { x: p.x, y: p.y };
        this._moved = 0;
        this.cv.classList.add('dragging');
      } else if (this._pointers.size === 2) {
        const pts = Array.from(this._pointers.values());
        this._pinch = { d: Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y) };
        this._drag = null;
      }
    };
    this._onMove = e => {
      const p = this._toLogical(e);
      if (this._pointers.has(e.pointerId)) this._pointers.set(e.pointerId, p);

      if (this._pinch && this._pointers.size === 2) {
        const pts = Array.from(this._pointers.values());
        const d = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
        if (this._pinch.d > 4 && d > 4) {
          this._zoomAt((pts[0].x + pts[1].x) / 2, (pts[0].y + pts[1].y) / 2, d / this._pinch.d);
        }
        this._pinch.d = d;
        return;
      }
      if (this._drag && this._pointers.size === 1) {
        const dx = p.x - this._drag.x, dy = p.y - this._drag.y;
        this._moved += Math.abs(dx) + Math.abs(dy);
        this.ox -= dx / this.zoom;
        this.oz -= dy / this.zoom;
        this._drag.x = p.x; this._drag.y = p.y;
        if (this._moved > 6) { this._setFollow(false); this._fly = null; }
        this._hideTip();
        return;
      }
      if (e.pointerType === 'mouse') this._updateHover(e, p);
    };
    this._onUp = e => {
      const wasSingle = this._pointers.size === 1;
      this._pointers.delete(e.pointerId);
      if (this._pointers.size < 2) this._pinch = null;
      if (this._pointers.size === 0) {
        this.cv.classList.remove('dragging');
        if (wasSingle && this._moved < 6 && e.button === 0) {
          const p = this._toLogical(e);
          const w = this._toWorld(p.x, p.y);
          this.setWaypoint(w.x, w.z);
        }
        this._drag = null;
        this._save();
      }
    };
    this._onWheel = e => {
      e.preventDefault();
      const p = this._toLogical(e);
      this._zoomAt(p.x, p.y, e.deltaY > 0 ? 1 / 1.18 : 1.18);
      this._setFollow(false);
      this._save();
    };
    this._onDbl = e => {
      const p = this._toLogical(e);
      this._zoomAt(p.x, p.y, 1.6);
      this._setFollow(false);
    };
    this._onCtx = e => { e.preventDefault(); this.clearWaypoint(); };
    this._onLeave = () => { this._hover = null; this._hideTip(); };
    this._onKey = e => {
      if (!this.open) return;
      if (e.code === 'Equal' || e.code === 'NumpadAdd') { e.preventDefault(); this._zoomAt(this._lw / 2, this._lh / 2, 1.3); }
      else if (e.code === 'Minus' || e.code === 'NumpadSubtract') { e.preventDefault(); this._zoomAt(this._lw / 2, this._lh / 2, 1 / 1.3); }
      else if (e.code === 'KeyC') { this._centerOnPlayer(true); }
      else if (e.code === 'KeyX') { this.clearWaypoint(); }
      else if (e.code.startsWith('Arrow')) {
        e.preventDefault();
        const step = 60 / this.zoom;
        if (e.code === 'ArrowLeft') this.ox -= step;
        if (e.code === 'ArrowRight') this.ox += step;
        if (e.code === 'ArrowUp') this.oz -= step;
        if (e.code === 'ArrowDown') this.oz += step;
        this._setFollow(false);
      }
    };
    this._onResize = () => { if (this.open) { this.resize(); this.draw(); } };

    this.cv.addEventListener('pointerdown', this._onDown);
    this.cv.addEventListener('pointermove', this._onMove);
    this.cv.addEventListener('pointerup', this._onUp);
    this.cv.addEventListener('pointercancel', this._onUp);
    this.cv.addEventListener('pointerleave', this._onLeave);
    this.cv.addEventListener('wheel', this._onWheel, { passive: false });
    this.cv.addEventListener('dblclick', this._onDbl);
    this.cv.addEventListener('contextmenu', this._onCtx);
    addEventListener('keydown', this._onKey);
    addEventListener('resize', this._onResize);

    this._bake();
  }

  /* ---------------------------------------------------------------------------
     Ligações opcionais — tráfego, polícia, marcos e orientação do jogador
     ------------------------------------------------------------------------ */
  attach(refs) {
    if (!refs) return this;
    Object.assign(this._refs, refs);
    return this;
  }

  /* ---------------------------------------------------------------------------
     Persistência
     ------------------------------------------------------------------------ */
  _load() {
    try {
      const d = JSON.parse(localStorage.getItem(STORE) || 'null');
      if (!d) return;
      if (typeof d.zoom === 'number') this.zoom = clamp(d.zoom, ZMIN, ZMAX);
      if (typeof d.ox === 'number') this.ox = d.ox;
      if (typeof d.oz === 'number') this.oz = d.oz;
      if (typeof d.follow === 'boolean') this.follow = d.follow;
      if (d.filters) for (const k in this.filters) if (k in d.filters) this.filters[k] = !!d.filters[k];
      if (d.wp && typeof d.wp.x === 'number') this.waypoint = { x: d.wp.x, z: d.wp.z };
    } catch (e) { /* storage indisponível: padrões */ }
  }

  _save() {
    try {
      localStorage.setItem(STORE, JSON.stringify({
        zoom: this.zoom, ox: this.ox, oz: this.oz, follow: this.follow,
        filters: this.filters, wp: this.waypoint
      }));
    } catch (e) { /* ignora */ }
  }

  /* ---------------------------------------------------------------------------
     Camada cartográfica assada (base + malha viária separadas para o filtro)
     ------------------------------------------------------------------------ */
  _bake() {
    const S = matchMedia('(pointer:coarse)').matches ? 1 : 2;
    this._bakeS = S;
    const mk = () => {
      const c = document.createElement('canvas');
      c.width = BW * S; c.height = BH * S;
      const g = c.getContext('2d');
      g.setTransform(S, 0, 0, S, -BAKE_X0 * S, -BAKE_Z0 * S);
      return { c, g };
    };

    /* ---- base: território ---- */
    const base = mk();
    let g = base.g;
    g.fillStyle = '#050d14';
    g.fillRect(BAKE_X0, BAKE_Z0, BW, BH);

    for (const d of DISTRICTS) {
      const r = d.rect || { x0: (d.label ? d.label.x : 0) - 260, x1: (d.label ? d.label.x : 0) + 260, z0: (d.label ? d.label.z : 0) - 260, z1: (d.label ? d.label.z : 0) + 260 };
      const x0 = Math.max(r.x0, BAKE_X0), x1 = Math.min(r.x1, WATER_X);
      const z0 = Math.max(r.z0, BAKE_Z0), z1 = Math.min(r.z1, BAKE_Z1);
      if (x1 <= x0 || z1 <= z0) continue;
      g.fillStyle = d.map;
      g.globalAlpha = 0.55;
      g.fillRect(x0, z0, x1 - x0, z1 - z0);
      g.globalAlpha = 1;
      g.strokeStyle = d.color;
      g.globalAlpha = 0.28;
      g.lineWidth = 2.5;
      g.strokeRect(x0, z0, x1 - x0, z1 - z0);
      g.globalAlpha = 1;
    }

    /* mar e praia */
    g.fillStyle = '#062a34';
    g.fillRect(WATER_X, BAKE_Z0, BAKE_X1 - WATER_X, BH);
    g.fillStyle = '#0a3d4a';
    g.fillRect(WATER_X, BAKE_Z0, 110, BH);
    g.fillStyle = '#8a6a4a';
    g.globalAlpha = 0.6;
    g.fillRect(HALF + 8, BAKE_Z0, WATER_X - HALF - 8, BH);
    g.globalAlpha = 1;

    /* quarteirões */
    g.beginPath();
    for (let i = 0; i < GRID; i++) for (let j = 0; j < GRID; j++) {
      g.rect(-HALF + i * CELL + ROAD / 2, -HALF + j * CELL + ROAD / 2, CELL - ROAD, CELL - ROAD);
    }
    g.fillStyle = '#101f2a';
    g.globalAlpha = 0.85;
    g.fill();
    g.globalAlpha = 1;
    g.strokeStyle = '#16303f';
    g.lineWidth = 1;
    g.stroke();

    /* água interna */
    for (const w of WATER_BODIES) {
      g.fillStyle = '#0a3d4a';
      g.fillRect(w.x0, w.z0, w.x1 - w.x0, w.z1 - w.z0);
      g.strokeStyle = 'rgba(25,227,255,.25)';
      g.lineWidth = 2;
      g.strokeRect(w.x0, w.z0, w.x1 - w.x0, w.z1 - w.z0);
    }

    /* aeroporto */
    g.fillStyle = '#22262c';
    g.fillRect(RUNWAY.x0, RUNWAY.z0, RUNWAY.x1 - RUNWAY.x0, RUNWAY.z1 - RUNWAY.z0);
    g.strokeStyle = 'rgba(207,216,220,.55)';
    g.lineWidth = 3;
    g.setLineDash([12, 12]);
    g.beginPath(); g.moveTo(0, RUNWAY.z0 + 10); g.lineTo(0, RUNWAY.z1 - 10); g.stroke();
    g.setLineDash([]);
    g.strokeStyle = 'rgba(232,213,181,.4)';
    g.lineWidth = 2;
    g.strokeRect(RUNWAY.x0, RUNWAY.z0, RUNWAY.x1 - RUNWAY.x0, RUNWAY.z1 - RUNWAY.z0);

    /* píer, marina, heliponto */
    g.fillStyle = '#6b4a2f';
    g.fillRect(WATER_X - 4, 35, 60, 10);
    g.fillRect(HALF + 38, 185, 8, 110);
    for (let i = 0; i < 4; i++) g.fillRect(HALF + 40, 198 + i * 24, 68, 4);
    g.strokeStyle = 'rgba(61,220,132,.6)';
    g.lineWidth = 2;
    g.beginPath(); g.arc(-120, 170, 9, 0, Math.PI * 2); g.stroke();
    this._base = base.c;

    /* ---- malha viária (filtro próprio) ---- */
    const roads = mk();
    g = roads.g;
    g.beginPath();
    for (let i = 0; i <= GRID; i++) {
      const L = lineAt(i);
      g.moveTo(L, -HALF); g.lineTo(L, HALF);
      g.moveTo(-HALF, L); g.lineTo(HALF, L);
    }
    g.strokeStyle = '#2b4a5e';
    g.lineWidth = ROAD * 0.7;
    g.stroke();

    g.beginPath();
    for (let i = 0; i <= GRID; i += 4) {
      const L = lineAt(i);
      g.moveTo(L, -HALF); g.lineTo(L, HALF);
      g.moveTo(-HALF, L); g.lineTo(HALF, L);
    }
    g.strokeStyle = '#3d7590';
    g.lineWidth = ROAD * 0.32;
    g.globalAlpha = 0.6;
    g.stroke();
    g.globalAlpha = 1;

    /* pontes */
    g.strokeStyle = '#3d7590';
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

    /* viaduto central + túnel */
    g.strokeStyle = 'rgba(61,117,144,.9)';
    g.lineWidth = 12;
    g.beginPath(); g.moveTo(-400, 0); g.lineTo(400, 0); g.stroke();
    g.strokeStyle = 'rgba(159,184,200,.6)';
    g.lineWidth = ROAD * 0.55;
    g.setLineDash([9, 7]);
    g.beginPath(); g.moveTo(lineAt(2), -480); g.lineTo(lineAt(2), -320); g.stroke();
    g.setLineDash([]);

    /* Orbital + acessos */
    g.strokeStyle = 'rgba(138,79,255,.32)';
    g.lineWidth = RING_W * 2.1;
    g.strokeRect(-RING, -RING, RING * 2, RING * 2);
    g.strokeStyle = '#8a4fff';
    g.lineWidth = RING_W * 0.85;
    g.strokeRect(-RING, -RING, RING * 2, RING * 2);
    g.lineWidth = 10;
    g.globalAlpha = 0.8;
    g.beginPath();
    g.moveTo(0, -RING - 90); g.lineTo(0, -RING);
    g.moveTo(0, RING); g.lineTo(0, RING + 90);
    g.moveTo(-RING - 90, 0); g.lineTo(-RING, 0);
    g.moveTo(RING, 0); g.lineTo(RING + 90, 0);
    g.stroke();
    g.globalAlpha = 1;
    this._roads = roads.c;
  }

  /* ---------------------------------------------------------------------------
     Coordenadas
     ------------------------------------------------------------------------ */
  _toLogical(e) {
    const r = this.cv.getBoundingClientRect();
    return {
      x: (e.clientX - r.left) * (this._lw / Math.max(1, r.width)),
      y: (e.clientY - r.top) * (this._lh / Math.max(1, r.height))
    };
  }
  _toWorld(sx, sy) {
    return { x: this.ox + (sx - this._lw / 2) / this.zoom, z: this.oz + (sy - this._lh / 2) / this.zoom };
  }
  _zoomAt(sx, sy, f) {
    const w = this._toWorld(sx, sy);
    this.zoom = clamp(this.zoom * f, ZMIN, ZMAX);
    this.ox = w.x - (sx - this._lw / 2) / this.zoom;
    this.oz = w.z - (sy - this._lh / 2) / this.zoom;
    this._fly = null;
  }

  _setFollow(v) {
    this.follow = !!v;
    this._e.center.classList.toggle('on', this.follow);
    if (this.follow) this._activeLegend = '';
  }

  _centerOnPlayer(animate) {
    const p = this._playerPos();
    this._setFollow(true);
    if (animate) this.flyTo(p.x, p.z, Math.max(this.zoom, 0.6));
    else { this.ox = p.x; this.oz = p.z; }
  }

  flyTo(x, z, zoom) {
    this._fly = {
      t: 0, dur: 0.5,
      x0: this.ox, z0: this.oz, z1: this.zoom,
      x1: x, z1z: z, zoom1: clamp(zoom || this.zoom, ZMIN, ZMAX)
    };
  }

  _gotoDistrict(id) {
    const d = DISTRICTS.find(k => k.id === id);
    if (!d) return;
    const a = d.label || { x: d.cx || 0, z: d.cz || 0 };
    this._setFollow(false);
    this.flyTo(a.x, a.z, 0.9);
    this._activeLegend = id;
    for (const s of this._e.legend.children) s.classList.toggle('active', s.dataset.d === id);
    this._save();
  }

  /* ---------------------------------------------------------------------------
     Rota do jogador
     ------------------------------------------------------------------------ */
  setWaypoint(x, z) {
    this.waypoint = { x, z };
    const d = districtAt(x, z);
    events.emit('waypoint', { x, z, district: d.id });
    events.emit('notify', { text: `📍 Rota marcada: ${d.name}.`, type: 'info' });
    this._save();
    if (this.open) this.draw();
  }

  clearWaypoint() {
    if (!this.waypoint) return;
    this.waypoint = null;
    events.emit('waypoint', null);
    this._save();
    if (this.open) this.draw();
  }

  getWaypoint() { return this.waypoint; }

  /* ---------------------------------------------------------------------------
     Abrir / fechar
     ------------------------------------------------------------------------ */
  toggle(v) {
    this.open = v === undefined ? !this.open : !!v;
    this.el.classList.toggle('on', this.open);
    document.body.classList.toggle('map-open', this.open);
    if (this.open) {
      this.resize();
      if (this.follow) { const p = this._playerPos(); this.ox = p.x; this.oz = p.z; }
      this._lastT = performance.now();
      this.draw();
    } else {
      this._save();
      this._hideTip();
    }
    events.emit('mapToggle', { open: this.open });
    return this.open;
  }

  resize() {
    const panel = this.el.querySelector('.map-panel');
    const w = Math.max(260, (panel.clientWidth || Math.min(880, innerWidth * 0.96)) - 60);
    const h = clamp(innerHeight - 300, 240, 560);
    const dpr = Math.min(2, devicePixelRatio || 1);
    this._lw = w; this._lh = h; this._dpr = dpr;
    this.cv.width = Math.round(w * dpr);
    this.cv.height = Math.round(h * dpr);
    this.g.setTransform(dpr, 0, 0, dpr, 0, 0);
    this._vignette = null;
  }

  /* ---------------------------------------------------------------------------
     Tooltip de distrito
     ------------------------------------------------------------------------ */
  _updateHover(e, p) {
    const w = this._toWorld(p.x, p.y);
    this._hover = w;
    const d = districtAt(w.x, w.z);
    const r = this.cv.getBoundingClientRect();
    const wrap = this.cv.parentElement.getBoundingClientRect();
    const tx = clamp(e.clientX - wrap.left + 14, 4, wrap.width - 240);
    const ty = clamp(e.clientY - wrap.top + 14, 4, r.height - 60);
    this.tip.style.transform = `translate(${tx}px,${ty}px)`;
    this.tip.style.setProperty('--c', d.color);
    this.tip.querySelector('b').textContent = `${d.icon} ${d.name}`;
    const heat = d.heat !== undefined ? `${Math.round(d.heat * 100)}%` : '—';
    const limit = d.speedLimit !== undefined ? `${Math.round(d.speedLimit * 3.6)} km/h` : '—';
    this.tip.querySelector('span').textContent = `resposta ${heat} · via ${limit}`;
    this.tip.classList.add('on');
  }
  _hideTip() { this.tip.classList.remove('on'); }

  /* ---------------------------------------------------------------------------
     Fontes de estado
     ------------------------------------------------------------------------ */
  _playerPos() {
    try { return this.game.playerPos(); } catch (e) { return { x: 0, z: 0 }; }
  }
  _playerHeading() {
    const g = this.game;
    if (g.mode === 'car' && g.playerCar) return g.playerCar.heading;
    if (this._refs.movement) return this._refs.movement.heading;
    return 0;
  }
  _icons() {
    try { return this.game.mapIcons() || []; } catch (e) { return []; }
  }

  /* ---------------------------------------------------------------------------
     Tempo (chamado pelo main ou auto-avançado no draw)
     ------------------------------------------------------------------------ */
  update(dt) {
    const step = clamp(dt || 0.016, 0, 0.1);
    this._pulse += step;
    if (this._fly) {
      const f = this._fly;
      f.t += step;
      const k = ease(clamp(f.t / f.dur, 0, 1));
      this.ox = f.x0 + (f.x1 - f.x0) * k;
      this.oz = f.z0 + (f.z1z - f.z0) * k;
      this.zoom = f.z1 + (f.zoom1 - f.z1) * k;
      if (f.t >= f.dur) this._fly = null;
    }
    if (this.follow && !this._fly) {
      const p = this._playerPos();
      const k = 1 - Math.exp(-8 * step);
      this.ox += (p.x - this.ox) * k;
      this.oz += (p.z - this.oz) * k;
    }
    this._lastT = performance.now();
  }

  /* ---------------------------------------------------------------------------
     Frame
     ------------------------------------------------------------------------ */
  draw() {
    if (!this.open) return;
    if (!this._lw || Math.abs((this.el.querySelector('.map-panel').clientWidth - 60) - this._lw) > 8) this.resize();

    const now = performance.now();
    const dt = now - this._lastT;
    if (dt > 4) this.update(Math.min(dt / 1000, 0.1));

    const g = this.g, W = this._lw, H = this._lh, z = this.zoom;
    const px = size => size / z;                       /* tamanho de tela → mundo */
    const p = this._playerPos();
    const heading = this._playerHeading();

    g.clearRect(0, 0, W, H);
    g.fillStyle = '#050d14';
    g.fillRect(0, 0, W, H);

    g.save();
    g.translate(W / 2, H / 2);
    g.scale(z, z);
    g.translate(-this.ox, -this.oz);

    /* cartografia assada */
    g.imageSmoothingEnabled = true;
    g.imageSmoothingQuality = 'high';
    g.drawImage(this._base, BAKE_X0, BAKE_Z0, BW, BH);
    if (this.filters.grid) g.drawImage(this._roads, BAKE_X0, BAKE_Z0, BW, BH);

    /* limites de culling */
    const vx0 = this.ox - W / (2 * z) - 40, vx1 = this.ox + W / (2 * z) + 40;
    const vz0 = this.oz - H / (2 * z) - 40, vz1 = this.oz + H / (2 * z) + 40;
    const inView = (x, zz) => x > vx0 && x < vx1 && zz > vz0 && zz < vz1;

    /* tráfego */
    if (this.filters.traffic && this._refs.traffic && z > 0.45) {
      const cars = this._refs.traffic.cars;
      g.beginPath();
      const r = px(2.6);
      for (let i = 0; i < cars.length; i++) {
        const v = cars[i];
        if (!inView(v.pos.x, v.pos.z)) continue;
        g.moveTo(v.pos.x + r, v.pos.z);
        g.arc(v.pos.x, v.pos.z, r, 0, Math.PI * 2);
      }
      g.fillStyle = '#ffb347';
      g.globalAlpha = 0.85;
      g.fill();
      g.globalAlpha = 1;
    }

    /* objetivo do jogo */
    if (this.game.marker) {
      const m = this.game.marker;
      const r = px(9 + Math.sin(this._pulse * 4) * 3);
      g.strokeStyle = '#ff2e88';
      g.lineWidth = px(2.4);
      g.beginPath(); g.arc(m.x, m.z, r, 0, Math.PI * 2); g.stroke();
      g.fillStyle = '#ff2e88';
      g.beginPath(); g.arc(m.x, m.z, px(3), 0, Math.PI * 2); g.fill();
    }

    /* rota do jogador: linha viva + distância */
    if (this.waypoint) {
      const wp = this.waypoint;
      g.strokeStyle = 'rgba(255,46,136,.85)';
      g.lineWidth = px(2);
      g.setLineDash([px(9), px(7)]);
      g.lineDashOffset = -this._pulse * 40;
      g.beginPath(); g.moveTo(p.x, p.z); g.lineTo(wp.x, wp.z); g.stroke();
      g.setLineDash([]);
      g.lineDashOffset = 0;

      g.save();
      g.translate(wp.x, wp.z);
      g.rotate(Math.PI / 4);
      const s = px(7);
      g.fillStyle = '#ff2e88';
      g.shadowColor = '#ff2e88';
      g.shadowBlur = 12;
      g.fillRect(-s, -s, s * 2, s * 2);
      g.shadowBlur = 0;
      g.restore();
      const ring = px(11 + Math.sin(this._pulse * 5) * 3);
      g.strokeStyle = 'rgba(255,46,136,.5)';
      g.lineWidth = px(1.6);
      g.beginPath(); g.arc(wp.x, wp.z, ring, 0, Math.PI * 2); g.stroke();

      const dist = Math.hypot(wp.x - p.x, wp.z - p.z);
      const label = dist > 999 ? (dist / 1000).toFixed(1) + ' km' : Math.round(dist) + ' m';
      const mx = (p.x + wp.x) / 2, mz = (p.z + wp.z) / 2;
      g.font = `700 ${px(11)}px ${MONO}`;
      g.textAlign = 'center'; g.textBaseline = 'middle';
      const tw = g.measureText(label).width + px(12);
      g.fillStyle = 'rgba(4,12,19,.88)';
      g.fillRect(mx - tw / 2, mz - px(9), tw, px(18));
      g.strokeStyle = 'rgba(255,46,136,.5)';
      g.lineWidth = px(1);
      g.strokeRect(mx - tw / 2, mz - px(9), tw, px(18));
      g.fillStyle = '#ff9ec6';
      g.fillText(label, mx, mz + px(0.5));
    }

    /* marcos */
    if (this.filters.landmarks) {
      const marks = (this._refs.city && this._refs.city.landmarks) || LANDMARKS;
      g.textAlign = 'center'; g.textBaseline = 'middle';
      for (const l of marks) {
        if (!inView(l.x, l.z)) continue;
        g.font = `${px(15)}px ${EMOJI}`;
        g.fillText(l.icon, l.x, l.z);
        if (z > 0.62) {
          g.font = `600 ${px(10)}px ${DISP}`;
          g.lineWidth = px(3);
          g.strokeStyle = 'rgba(3,8,14,.85)';
          g.strokeText(l.name, l.x, l.z + px(15));
          g.fillStyle = '#e8d5b5';
          g.fillText(l.name, l.x, l.z + px(15));
        }
      }
    }

    /* eventos e ícones do mundo */
    if (this.filters.events) {
      const icons = this._icons();
      g.textAlign = 'center'; g.textBaseline = 'middle';
      g.font = `${px(16)}px ${EMOJI}`;
      for (const ic of icons) {
        if (!inView(ic.x, ic.z)) continue;
        if (ic.type === 'police' || ic.type === 'block') continue;
        g.fillText(ic.icon, ic.x, ic.z);
      }
    }

    /* polícia com pulso vermelho/azul */
    if (this.filters.police) {
      const pol = this._refs.police;
      const units = pol ? (pol.units || (pol.car ? [pol.car] : [])) : [];
      const hot = Math.floor(this._pulse * 6) % 2 === 0;
      for (const u of units) {
        if (!inView(u.pos.x, u.pos.z)) continue;
        g.fillStyle = hot ? 'rgba(255,48,64,.35)' : 'rgba(48,128,255,.35)';
        g.beginPath(); g.arc(u.pos.x, u.pos.z, px(11), 0, Math.PI * 2); g.fill();
        g.font = `${px(14)}px ${EMOJI}`;
        g.textAlign = 'center'; g.textBaseline = 'middle';
        g.fillText('🚔', u.pos.x, u.pos.z);
      }
      if (pol && pol.blocks) {
        g.font = `${px(13)}px ${EMOJI}`;
        for (const b of pol.blocks) {
          if (!inView(b.v.pos.x, b.v.pos.z)) continue;
          g.fillText('🚧', b.v.pos.x, b.v.pos.z);
        }
      }
    }

    /* rótulos de distrito */
    if (this.filters.districts) {
      g.textAlign = 'center'; g.textBaseline = 'middle';
      for (const d of DISTRICTS) {
        const a = d.label || { x: d.cx || 0, z: d.cz || 0 };
        if (!inView(a.x, a.z)) continue;
        g.font = `${px(20)}px ${EMOJI}`;
        g.fillText(d.icon, a.x, a.z - px(16));
        g.font = `700 ${px(13)}px ${DISP}`;
        g.lineWidth = px(4);
        g.strokeStyle = 'rgba(3,8,14,.9)';
        const name = d.name.toUpperCase();
        g.strokeText(name, a.x, a.z + px(6));
        g.fillStyle = d.color;
        g.fillText(name, a.x, a.z + px(6));
      }
    }

    /* jogador: anel + seta de orientação */
    const ring = px(12 + Math.sin(this._pulse * 3) * 2.5);
    g.strokeStyle = 'rgba(25,227,255,.4)';
    g.lineWidth = px(1.6);
    g.beginPath(); g.arc(p.x, p.z, ring, 0, Math.PI * 2); g.stroke();
    const fx = Math.sin(heading), fz = Math.cos(heading);
    const rx = Math.cos(heading), rz = -Math.sin(heading);
    const L = px(11), B = px(6.5), Wd = px(6);
    g.fillStyle = '#19e3ff';
    g.shadowColor = '#19e3ff';
    g.shadowBlur = 12;
    g.beginPath();
    g.moveTo(p.x + fx * L, p.z + fz * L);
    g.lineTo(p.x - fx * B + rx * Wd, p.z - fz * B + rz * Wd);
    g.lineTo(p.x - fx * B * 0.35, p.z - fz * B * 0.35);
    g.lineTo(p.x - fx * B - rx * Wd, p.z - fz * B - rz * Wd);
    g.closePath();
    g.fill();
    g.shadowBlur = 0;

    /* crosshair do cursor */
    if (this._hover && !this._drag) {
      g.strokeStyle = 'rgba(232,213,181,.35)';
      g.lineWidth = px(1);
      g.beginPath();
      g.moveTo(this._hover.x - px(10), this._hover.z); g.lineTo(this._hover.x + px(10), this._hover.z);
      g.moveTo(this._hover.x, this._hover.z - px(10)); g.lineTo(this._hover.x, this._hover.z + px(10));
      g.stroke();
    }

    g.restore();

    /* vinheta */
    if (!this._vignette) {
      const v = g.createRadialGradient(W / 2, H / 2, Math.min(W, H) * 0.36, W / 2, H / 2, Math.max(W, H) * 0.72);
      v.addColorStop(0, 'rgba(3,8,14,0)');
      v.addColorStop(1, 'rgba(3,8,14,.5)');
      this._vignette = v;
    }
    g.fillStyle = this._vignette;
    g.fillRect(0, 0, W, H);

    /* rosa dos ventos (norte = −z, sempre para cima) */
    g.save();
    g.translate(W - 26, 26);
    g.strokeStyle = 'rgba(232,213,181,.5)';
    g.lineWidth = 1.2;
    g.beginPath(); g.arc(0, 0, 14, 0, Math.PI * 2); g.stroke();
    g.fillStyle = '#e8d5b5';
    g.beginPath(); g.moveTo(0, -11); g.lineTo(4, 3); g.lineTo(0, 0); g.lineTo(-4, 3); g.closePath(); g.fill();
    g.font = '700 9px "Chakra Petch", sans-serif';
    g.textAlign = 'center';
    g.fillText('N', 0, -18);
    g.restore();

    this._updateStatus(p);
  }

  _updateStatus(p) {
    /* régua de escala */
    const cssScale = this.cv.getBoundingClientRect().width / Math.max(1, this._lw);
    const nice = [25, 50, 100, 200, 400, 800, 1600];
    let meters = nice[0];
    for (const n of nice) if (n * this.zoom * cssScale <= 150) meters = n;
    const barW = Math.max(20, meters * this.zoom * cssScale);
    const scaleKey = meters + '|' + Math.round(barW);
    if (scaleKey !== this._scaleCache) {
      this._scaleCache = scaleKey;
      this._e.scaleBar.style.width = barW + 'px';
      this._e.scaleLabel.textContent = meters >= 1000 ? (meters / 1000) + ' km' : meters + ' m';
    }
    /* coordenadas */
    const c = this._hover || p;
    const d = districtAt(c.x, c.z);
    const txt = `x ${Math.round(c.x)} · z ${Math.round(c.z)} — ${d.name}`;
    if (txt !== this._coordsCache) {
      this._coordsCache = txt;
      this._e.coords.textContent = txt;
    }
  }

  destroy() {
    this.cv.removeEventListener('pointerdown', this._onDown);
    this.cv.removeEventListener('pointermove', this._onMove);
    this.cv.removeEventListener('pointerup', this._onUp);
    this.cv.removeEventListener('pointercancel', this._onUp);
    this.cv.removeEventListener('pointerleave', this._onLeave);
    this.cv.removeEventListener('wheel', this._onWheel);
    this.cv.removeEventListener('dblclick', this._onDbl);
    this.cv.removeEventListener('contextmenu', this._onCtx);
    removeEventListener('keydown', this._onKey);
    removeEventListener('resize', this._onResize);
    this._save();
    this.el.remove();
    this._base = null;
    this._roads = null;
  }
}