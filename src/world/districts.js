import { HALF, RING, RING_W, RING_Y } from './layout.js';
import { WATER_X } from './ocean.js';

/* ============================================================================
   NEON HARBOR — districts.js
   ----------------------------------------------------------------------------
   Fonte única de verdade sobre a geografia de Costa Serena.

   Antes este arquivo era uma lista de paletas + uma cadeia de `if`. Agora cada
   distrito é um registro completo: retângulo real, âncora de rótulo, marco,
   perfil de densidade, ritmo de vida, resposta policial, névoa própria e
   assinatura de ambiente sonoro. Os sistemas que consomem (city, buildings,
   props, weather, streaming, tráfego, pedestres, áudio, mapa) leem daqui em vez
   de reinventar números mágicos espalhados pelo código.

   Compatibilidade preservada ao pé da letra:
     • districtAt(x,z) devolve exatamente o mesmo distrito de antes em qualquer
       coordenada — a ordem de precedência original foi mantida.
     • inRunway / inWaterBody mantêm as mesmas margens e os mesmos retângulos.
     • WATER_BODIES continua expondo x0/x1/z0/z1 (só ganhou metadados).
     • RING / RING_W / RING_Y são reexportados: o import antigo de buildings.js
       (`{ RING, RING_W } from './districts.js'`) volta a resolver.

   Dependências: layout.js e ocean.js — ambos módulos-folha. Sem ciclos.
   ========================================================================== */

export { RING, RING_W, RING_Y };

/* ---------------------------------------------------------------------------
   Os 8 distritos.
   `rect`   → extensão real (usada por mapa, streaming e geração)
   `label`  → âncora do rótulo no mapa/minimapa
   `tint`   → [matiz, saturação, luminosidade] base das fachadas
   `traffic`/`peds`/`neon` → multiplicadores de densidade
   `heat`   → agressividade da resposta policial
   `haze`   → névoa local somada à do clima
   `speedLimit` → teto de cruzeiro do tráfego em m/s
   `curfew` → hora a partir da qual a rua esvazia
   `ambience` → mistura de camadas sonoras (0..1)
   ------------------------------------------------------------------------ */
export const DISTRICTS = [
  {
    id: 'centro', name: 'Centro Aurora', short: 'Aurora', icon: '🏙️',
    color: '#19e3ff', map: '#0e3a46',
    mix: ['tower', 'tower', 'mid'], hScale: 1.25, tint: [0.55, 0.16, 0.42], dens: 0.95,
    rect: { x0: -240, x1: 240, z0: -240, z1: 240 },
    label: { x: 0, z: 0 },
    landmark: { name: 'Torre Aurora', icon: '🏙️', x: 0, z: -60 },
    traffic: 1.35, peds: 1.40, neon: 1.00, heat: 1.25, haze: 0.10,
    speedLimit: 14, curfew: 24,
    ambience: { waves: 0.05, wind: 0.20, city: 1.00, crowd: 0.85, industry: 0.10, birds: 0.10, insects: 0.00, planes: 0.15 },
    tags: ['urbano', 'vertical', 'comercio', 'metro']
  },
  {
    id: 'baia', name: 'Baía Coral', short: 'Baía', icon: '🏖️',
    color: '#ffb347', map: '#7a5a3a',
    mix: ['mid', 'low', 'low'], hScale: 0.8, tint: [0.09, 0.35, 0.55], dens: 0.7,
    rect: { x0: 240, x1: WATER_X, z0: -HALF, z1: 240 },
    label: { x: 520, z: 0 },
    landmark: { name: 'Píer Aurora', icon: '🌅', x: WATER_X + 40, z: 40 },
    traffic: 0.90, peds: 1.15, neon: 0.85, heat: 0.80, haze: 0.18,
    speedLimit: 16, curfew: 24,
    ambience: { waves: 0.90, wind: 0.55, city: 0.45, crowd: 0.70, industry: 0.05, birds: 0.45, insects: 0.10, planes: 0.05 },
    tags: ['praia', 'marina', 'noturno', 'turismo']
  },
  {
    id: 'vila', name: 'Vila Sombra', short: 'Sombra', icon: '🏘️',
    color: '#ff2e88', map: '#3a1030',
    mix: ['low', 'low', 'mid'], hScale: 0.55, tint: [0.90, 0.40, 0.40], dens: 1.0,
    rect: { x0: -HALF, x1: -240, z0: -240, z1: 240 },
    label: { x: -520, z: 0 },
    landmark: { name: 'Feira da Sombra', icon: '🏘️', x: -520, z: 0 },
    traffic: 0.75, peds: 1.50, neon: 0.70, heat: 0.90, haze: 0.12,
    speedLimit: 11, curfew: 23,
    ambience: { waves: 0.10, wind: 0.25, city: 0.60, crowd: 1.00, industry: 0.15, birds: 0.20, insects: 0.15, planes: 0.05 },
    tags: ['comunidade', 'vielas', 'feira', 'grafite']
  },
  {
    id: 'porto', name: 'Porto Ferro', short: 'Porto', icon: '🏗️',
    color: '#0fd1b2', map: '#0e3a34',
    mix: ['shed', 'shed', 'mid'], hScale: 0.6, tint: [0.45, 0.20, 0.35], dens: 0.8,
    rect: { x0: 240, x1: HALF, z0: 240, z1: HALF },
    label: { x: 520, z: 520 },
    landmark: { name: 'Cais de Ferro', icon: '🏗️', x: 760, z: 420 },
    traffic: 1.10, peds: 0.45, neon: 0.35, heat: 1.10, haze: 0.22,
    speedLimit: 13, curfew: 21,
    ambience: { waves: 0.35, wind: 0.45, city: 0.35, crowd: 0.20, industry: 1.00, birds: 0.15, insects: 0.05, planes: 0.10 },
    tags: ['industrial', 'contrabando', 'conteineres', 'guindastes']
  },
  {
    id: 'colinas', name: 'Colinas Verde-Ouro', short: 'Colinas', icon: '🌴',
    color: '#3ddc84', map: '#123a24',
    mix: ['mansion', 'mansion', 'low'], hScale: 0.45, tint: [0.35, 0.30, 0.50], dens: 0.45,
    rect: { x0: -HALF, x1: -240, z0: -HALF, z1: -240 },
    label: { x: -520, z: -520 },
    landmark: { name: 'Mirante Verde-Ouro', icon: '🌴', x: -520, z: -520 },
    traffic: 0.50, peds: 0.35, neon: 0.15, heat: 1.35, haze: 0.08,
    speedLimit: 20, curfew: 22,
    ambience: { waves: 0.20, wind: 0.60, city: 0.20, crowd: 0.10, industry: 0.00, birds: 0.70, insects: 0.35, planes: 0.05 },
    tags: ['elite', 'mansoes', 'curvas', 'assaltos']
  },
  {
    id: 'pantano', name: 'Pântano Sereno', short: 'Sereno', icon: '🌿',
    color: '#7a8a5a', map: '#1a2a1a',
    mix: ['hut', 'hut'], hScale: 0.4, tint: [0.25, 0.30, 0.30], dens: 0.3,
    rect: { x0: -HALF, x1: -240, z0: 240, z1: HALF },
    label: { x: -520, z: 520 },
    landmark: { name: 'Mangue Sereno', icon: '🌿', x: -520, z: 480 },
    traffic: 0.25, peds: 0.20, neon: 0.10, heat: 0.45, haze: 0.55,
    speedLimit: 12, curfew: 20,
    ambience: { waves: 0.15, wind: 0.50, city: 0.10, crowd: 0.05, industry: 0.00, birds: 0.55, insects: 1.00, planes: 0.05 },
    tags: ['rural', 'mangue', 'nevoa', 'esconderijo']
  },
  {
    id: 'orbital', name: 'Rodovia Orbital', short: 'Orbital', icon: '🛣️',
    color: '#8a4fff', map: '#241a3a',
    mix: ['shed', 'mid'], hScale: 0.7, tint: [0.70, 0.20, 0.40], dens: 0.6,
    rect: { x0: -240, x1: 240, z0: 240, z1: 480 },
    label: { x: 0, z: 360 },
    landmark: { name: 'Anel Orbital', icon: '🛣️', x: 0, z: 690 },
    traffic: 1.40, peds: 0.15, neon: 0.45, heat: 1.15, haze: 0.10,
    speedLimit: 40, curfew: 24,
    ambience: { waves: 0.10, wind: 0.70, city: 0.50, crowd: 0.10, industry: 0.30, birds: 0.05, insects: 0.05, planes: 0.20 },
    tags: ['expresso', 'corridas', 'perseguicao', 'viaduto']
  },
  {
    id: 'aero', name: 'Aeroporto Aurora', short: 'Aeroporto', icon: '✈️',
    color: '#e8d5b5', map: '#2a2a34',
    mix: ['hangar', 'hangar', 'shed'], hScale: 0.5, tint: [0.60, 0.10, 0.50], dens: 0.5,
    rect: { x0: -240, x1: 240, z0: 480, z1: HALF },
    label: { x: 0, z: 640 },
    landmark: { name: 'Torre Garça', icon: '✈️', x: 260, z: 540 },
    traffic: 0.60, peds: 0.30, neon: 0.20, heat: 1.40, haze: 0.12,
    speedLimit: 15, curfew: 24,
    ambience: { waves: 0.10, wind: 0.65, city: 0.25, crowd: 0.15, industry: 0.40, birds: 0.10, insects: 0.05, planes: 1.00 },
    tags: ['pista', 'hangares', 'carga', 'fuga']
  }
];

/* derivados pré-computados: nada de parseInt/ find() no caminho quente */
for (const d of DISTRICTS) {
  d.cx = (d.rect.x0 + d.rect.x1) / 2;
  d.cz = (d.rect.z0 + d.rect.z1) / 2;
  d.w = d.rect.x1 - d.rect.x0;
  d.h = d.rect.z1 - d.rect.z0;
  d.colorNum = parseInt(d.color.slice(1), 16);
  d.mapNum = parseInt(d.map.slice(1), 16);
}

const BY_ID = new Map(DISTRICTS.map(d => [d.id, d]));
export const byId = id => BY_ID.get(id) || DISTRICTS[0];
export const DISTRICT_IDS = DISTRICTS.map(d => d.id);
export const LANDMARKS = DISTRICTS.map(d => ({ district: d.id, ...d.landmark }));

/* ---------------------------------------------------------------------------
   Consulta de distrito — O(1), mesma precedência do contrato original.
   Coluna leste > coluna oeste > coluna central; dentro de cada uma, o eixo Z
   decide a faixa. `districtAt` continua devolvendo o registro inteiro.
   ------------------------------------------------------------------------ */
export function districtAt(x, z) {
  if (x > 240) return z < 240 ? DISTRICTS[1] : DISTRICTS[3];
  if (x < -240) {
    if (z < -240) return DISTRICTS[4];
    if (z > 240) return DISTRICTS[5];
    return DISTRICTS[2];
  }
  if (z > 480) return DISTRICTS[7];
  if (z > 240) return DISTRICTS[6];
  return DISTRICTS[0];
}

export const districtIdAt = (x, z) => districtAt(x, z).id;

/* broadphase para streaming, eventos dinâmicos e áudio ambiente */
export function districtsNear(x, z, r = 400, out = []) {
  out.length = 0;
  for (const d of DISTRICTS) {
    const nx = Math.max(d.rect.x0, Math.min(x, d.rect.x1));
    const nz = Math.max(d.rect.z0, Math.min(z, d.rect.z1));
    const dx = x - nx, dz = z - nz;
    if (dx * dx + dz * dz <= r * r) out.push(d);
  }
  return out;
}

/* ---------------------------------------------------------------------------
   Água
   ------------------------------------------------------------------------ */
export const WATER_BODIES = [
  { id: 'lagoa', name: 'Lagoa do Mangue', kind: 'lake', depth: 1.2, x0: -700, x1: -560, z0: 420, z1: 560 },
  { id: 'sereno', name: 'Braço Sereno', kind: 'swamp', depth: 0.9, x0: -520, x1: -380, z0: 620, z1: 760 },
  { id: 'canal', name: 'Canal de Ferro', kind: 'canal', depth: 2.4, x0: 420, x1: 700, z0: 560, z1: 620 }
];
for (const w of WATER_BODIES) {
  w.cx = (w.x0 + w.x1) / 2;
  w.cz = (w.z0 + w.z1) / 2;
  w.w = w.x1 - w.x0;
  w.h = w.z1 - w.z0;
}

export const inRect = (x, z, r, m = 0) =>
  x > r.x0 - m && x < r.x1 + m && z > r.z0 - m && z < r.z1 + m;

export const inWaterBody = (x, z) =>
  inRect(x, z, WATER_BODIES[0]) || inRect(x, z, WATER_BODIES[1]) || inRect(x, z, WATER_BODIES[2]);

export function waterBodyAt(x, z) {
  for (const w of WATER_BODIES) if (inRect(x, z, w)) return w;
  return null;
}

export const WORLD = {
  x0: -HALF, x1: HALF, z0: -HALF, z1: HALF,
  shore: WATER_X,
  ocean: { x0: WATER_X, x1: WATER_X + 1200, z0: -1700, z1: 1700 }
};

/* distância positiva até a linha d'água — alimenta ondas, espuma e vento */
export const shoreDistance = x => WATER_X - x;

/* ---------------------------------------------------------------------------
   Aeroporto
   `inRunway` mantém a margem de 20 m do contrato original: a geração de
   quarteirões depende dela e não pode mudar de forma silenciosa.
   ------------------------------------------------------------------------ */
export const RUNWAY = { x0: -160, x1: 160, z0: 560, z1: 780 };
RUNWAY.cx = 0;
RUNWAY.cz = 670;
RUNWAY.length = RUNWAY.z1 - RUNWAY.z0;
RUNWAY.width = RUNWAY.x1 - RUNWAY.x0;
RUNWAY.heading = 0;

export const AIRPORT = {
  runway: RUNWAY,
  apron: { x0: -280, x1: 280, z0: 560, z1: 780 },
  tower: { x: 260, z: 540, h: 36 },
  thresholds: [{ x: 0, z: RUNWAY.z0 + 12 }, { x: 0, z: RUNWAY.z1 - 12 }],
  hangars: [
    { x: -220, z: 600 }, { x: -220, z: 670 }, { x: -220, z: 740 },
    { x: 220, z: 600 }, { x: 220, z: 670 }, { x: 220, z: 740 }
  ]
};

export const inRunway = (x, z) => inRect(x, z, RUNWAY, 20);
export const inApron = (x, z, m = 0) => inRect(x, z, AIRPORT.apron, m);

/* cone de aproximação: limite de altura para quem construir perto da pista */
export function airportHeightCap(x, z) {
  if (z < 380) return 140;
  const dx = Math.max(0, Math.abs(x) - 210);
  const dz = Math.max(0, z - 480);
  return 9 + Math.min(1, Math.hypot(dx, dz) / 320) * 120;
}

/* ---------------------------------------------------------------------------
   Anel Orbital — faixa do viaduto, com margem para afastamento de lotes
   ------------------------------------------------------------------------ */
export function inRingBand(x, z, margin = 0) {
  const band = RING_W / 2 + margin;
  const ax = Math.abs(x), az = Math.abs(z);
  const outer = RING + band;
  return (Math.abs(ax - RING) < band && az <= outer) ||
    (Math.abs(az - RING) < band && ax <= outer);
}

export const RING_RECT = {
  x0: -RING - RING_W / 2, x1: RING + RING_W / 2,
  z0: -RING - RING_W / 2, z1: RING + RING_W / 2
};