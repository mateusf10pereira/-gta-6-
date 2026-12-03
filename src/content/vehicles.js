/* ============================================================================
   NEON HARBOR — content/vehicles.js
   ----------------------------------------------------------------------------
   Catálogo da frota de Costa Serena. Tema: fauna costeira. Este arquivo é a
   fonte única de verdade sobre o que existe, como anda, quanto custa e onde
   se compra.

   O que muda em relação à versão anterior:
     • FROTA COMPLETA. Quinze veículos cobrindo as ONZE carrocerias que o motor
       realmente renderiza e simula (sport, sedan, hatch, muscle, suv, van,
       truck, bus, moto, boat, jet). Antes o catálogo tinha seis entradas e o
       spawner/física já esperavam onze — van, caminhão, ônibus, moto, lancha e
       jet caíam no fallback. Agora cada shell tem dono.
     • CONGELADO. Cada registro e o catálogo são Object.freeze. O Vehicle já
       copia a spec antes de aplicar upgrade/avaria; congelar garante que
       ninguém mais consiga contaminar o catálogo global por acidente.
     • FICHA DE LOJA. Preço, revenda, nível de liberação, raridade, categoria,
       massa e texto de vitrine — o que a concessionária e a garagem precisam.
     • BARRAS DERIVADAS. statBars() normaliza contra os extremos do MESMO grupo
       (terra/água), então a lancha não aparece com "aderência zero" só porque
       quilha não se compara a pneu.
     • CONSULTA O(1). byId/has em Map, sem find() por consulta.
     • ESTOQUE POR DISTRITO. DEALERS + dealershipStock() filtram por categoria,
       nível e raridade — a Colinas vende hypercar, o Porto vende pesado.
     • UPGRADES DESCRITOS. Os cinco eixos que Vehicle.applyUpgrade já aceita,
       com rótulo, teto e preço por nível.

   Contrato preservado: CATALOG (name, cls, body, top, accel, brake, grip,
   driftGrip, steer, color), TRAFFIC_MIX, PAINTS.
   ========================================================================== */

/* ---------------------------------------------------------------------------
   Frota. Stats em unidades arcade: m/s e m/s².
   grip/driftGrip são taxas de alinhamento do vetor de velocidade (1/s);
   driftGrip BAIXO = traseira solta = deriva mais longa.
   ------------------------------------------------------------------------ */
const RAW = {
  tainha: {
    name: 'Tainha', cls: 'Hatch', body: 'hatch', category: 'compacto',
    top: 33, accel: 8.0, brake: 19, grip: 6.2, driftGrip: 2.1, steer: 2.20,
    mass: 980, color: 0xffb347, price: 3200, unlock: 1, rarity: 'comum',
    desc: 'Curto, leve e honesto. Cabe em qualquer vielas da Vila e não reclama de lombada.'
  },
  corvina: {
    name: 'Corvina S', cls: 'Sedan', body: 'sedan', category: 'sedan',
    top: 38, accel: 9.0, brake: 20, grip: 6.5, driftGrip: 2.0, steer: 2.00,
    mass: 1340, color: 0xb8c4cc, price: 6800, unlock: 1, rarity: 'comum',
    desc: 'O sedã que move Neon Harbor. Silencioso, previsível, invisível para a polícia.'
  },
  taxi: {
    name: 'Corvina Táxi', cls: 'Táxi', body: 'sedan', category: 'servico',
    top: 36, accel: 9.2, brake: 20.5, grip: 6.6, driftGrip: 2.0, steer: 2.05,
    mass: 1380, color: 0xffd23f, price: 7500, unlock: 3, rarity: 'comum',
    desc: 'Suspensão de batalhão e um motor que aguenta marcha lenta o dia inteiro.'
  },
  guara: {
    name: 'Guará', cls: 'SUV', body: 'suv', category: 'suv',
    top: 36, accel: 8.5, brake: 19, grip: 6.0, driftGrip: 2.0, steer: 1.80,
    mass: 1980, color: 0x2e8f6e, price: 14000, unlock: 4, rarity: 'comum',
    desc: 'Alto, macio e teimoso. Sobe calçada, encosta em coisa e continua andando.'
  },
  libelula: {
    name: 'Libélula', cls: 'Moto', body: 'moto', category: 'moto',
    top: 44, accel: 13.0, brake: 22, grip: 7.0, driftGrip: 2.4, steer: 2.60,
    mass: 190, color: 0x3ddc84, price: 16500, unlock: 5, rarity: 'incomum',
    desc: 'Some no corredor entre dois ônibus. Em contrapartida, qualquer batida te tira dela.'
  },
  cavala: {
    name: 'Cavala V8', cls: 'Muscle', body: 'muscle', category: 'muscle',
    top: 47, accel: 12.5, brake: 22, grip: 6.0, driftGrip: 1.7, steer: 1.90,
    mass: 1720, color: 0xff2e88, price: 26000, unlock: 7, rarity: 'incomum',
    desc: 'Traseira solta de propósito. Feita para sair de lado e fazer barulho na Orbital.'
  },
  vela: {
    name: 'Vela GT', cls: 'Esportivo', body: 'sport', category: 'esportivo',
    top: 52, accel: 14.0, brake: 26, grip: 7.5, driftGrip: 2.1, steer: 2.50,
    mass: 1280, color: 0x19e3ff, price: 48000, unlock: 8, rarity: 'raro',
    desc: 'O carro da Mara. Equilíbrio raro: morde a curva e ainda aceita o freio de mão.'
  },
  vortice: {
    name: 'Vórtice R', cls: 'Superesportivo', body: 'sport', category: 'hyper',
    top: 57, accel: 16.5, brake: 29, grip: 8.4, driftGrip: 2.3, steer: 2.60,
    mass: 1180, color: 0x8a4fff, price: 165000, unlock: 20, rarity: 'lendario',
    desc: 'Aerofólio, fibra e nenhuma paciência. Só a Colinas tem uma na vitrine.'
  },
  baleia: {
    name: 'Baleia', cls: 'Van', body: 'van', category: 'utilitario',
    top: 30, accel: 7.0, brake: 18, grip: 5.5, driftGrip: 1.8, steer: 1.60,
    mass: 2600, color: 0xb8c4cc, price: 11000, unlock: 3, rarity: 'comum',
    desc: 'Carga, gente ou o que precisar sumir do porto. Lenta, larga e discreta.'
  },
  leviata: {
    name: 'Leviatã', cls: 'Caminhão', body: 'truck', category: 'pesado',
    top: 26, accel: 6.0, brake: 16, grip: 5.0, driftGrip: 1.5, steer: 1.40,
    mass: 8200, color: 0x0e3a46, price: 32000, unlock: 9, rarity: 'incomum',
    desc: 'Não desvia de nada. Também não para por nada — planeje a freada com antecedência.'
  },
  cachalote: {
    name: 'Cachalote', cls: 'Ônibus', body: 'bus', category: 'pesado',
    top: 28, accel: 6.5, brake: 17, grip: 5.2, driftGrip: 1.6, steer: 1.50,
    mass: 11500, color: 0xffb347, price: 54000, unlock: 12, rarity: 'raro',
    desc: 'Doze assentos e uma massa que atravessa bloqueio. A polícia usa ele justamente por isso.'
  },
  cascudo: {
    name: 'Cascudo', cls: 'Blindado', body: 'truck', category: 'blindado',
    top: 24, accel: 5.5, brake: 17, grip: 5.4, driftGrip: 1.4, steer: 1.30,
    mass: 12800, color: 0x2a3340, price: 210000, unlock: 24, rarity: 'lendario',
    desc: 'Chassi pesado com casco de transporte de valores. Lento como um cofre, e igualmente difícil de abrir.'
  },
  vigia: {
    name: 'Vigia', cls: 'Viatura', body: 'sedan', category: 'emergencia',
    top: 46, accel: 12.5, brake: 24, grip: 7.2, driftGrip: 2.1, steer: 2.25,
    mass: 1520, color: 0x16283e, price: 0, unlock: 99, rarity: 'restrito',
    desc: 'Interceptor da Guarda Portuária. Motor de perseguição, freio de perseguição, giroflex.'
  },
  espadarte: {
    name: 'Espadarte', cls: 'Lancha', body: 'boat', category: 'aquatico',
    top: 30, accel: 10.0, brake: 8, grip: 2.0, driftGrip: 1.0, steer: 1.40,
    mass: 1450, color: 0xe8d5b5, price: 38000, unlock: 10, rarity: 'raro',
    desc: 'Casco em V, seis metros. Sai do buraco da onda e plana — se você tiver coragem de acelerar.'
  },
  boto: {
    name: 'Boto', cls: 'Jet ski', body: 'jet', category: 'aquatico',
    top: 26, accel: 12.0, brake: 8, grip: 2.0, driftGrip: 1.0, steer: 2.00,
    mass: 320, color: 0xff2e88, price: 12500, unlock: 6, rarity: 'incomum',
    desc: 'Jato vetorial: vira parado, derrapa sempre. A maneira mais rápida de sumir da marina.'
  }
};

/* congela: o Vehicle copia antes de mexer, ninguém mais escreve aqui */
for (const id in RAW) Object.freeze(RAW[id]);
export const CATALOG = Object.freeze(RAW);

export const VEHICLE_IDS = Object.freeze(Object.keys(CATALOG));
const BY_ID = new Map(VEHICLE_IDS.map(id => [id, CATALOG[id]]));

export const byId = id => BY_ID.get(id) || CATALOG.corvina;
export const has = id => BY_ID.has(id);
export const specOf = byId;

export const PLAYER_CAR = 'vela';
export const STARTER_CAR = 'tainha';

/* carrocerias que o spawner desenha e a física simula — mantenha em sincronia */
export const BODY_KINDS = Object.freeze([
  'sport', 'sedan', 'hatch', 'muscle', 'suv', 'van', 'truck', 'bus', 'moto', 'boat', 'jet'
]);

export const isWatercraft = id => { const v = BY_ID.get(id); return !!v && (v.body === 'boat' || v.body === 'jet'); };
export const isTwoWheeler = id => { const v = BY_ID.get(id); return !!v && v.body === 'moto'; };
export const isHeavy = id => { const v = BY_ID.get(id); return !!v && (v.body === 'truck' || v.body === 'bus'); };
export const isEmergency = id => { const v = BY_ID.get(id); return !!v && v.category === 'emergencia'; };
export const isForSale = id => { const v = BY_ID.get(id); return !!v && v.price > 0 && v.rarity !== 'restrito'; };

/* ---------------------------------------------------------------------------
   Trânsito — peso por repetição. Só civis: nada de viatura, blindado ou hyper
   aparecendo no fluxo normal da rua.
   ------------------------------------------------------------------------ */
export const TRAFFIC_MIX = Object.freeze([
  'corvina', 'corvina', 'corvina', 'corvina',
  'tainha', 'tainha', 'tainha', 'tainha',
  'taxi', 'taxi', 'taxi',
  'guara', 'guara',
  'cavala', 'cavala',
  'baleia', 'baleia',
  'libelula', 'libelula',
  'vela',
  'cachalote',
  'leviata'
]);

/* composição por distrito — para o spawner variar a frota por região */
export const TRAFFIC_BY_DISTRICT = Object.freeze({
  centro: ['corvina', 'corvina', 'taxi', 'taxi', 'tainha', 'cachalote', 'vela', 'libelula'],
  baia: ['tainha', 'corvina', 'taxi', 'guara', 'libelula', 'vela', 'baleia'],
  vila: ['tainha', 'tainha', 'tainha', 'corvina', 'libelula', 'baleia', 'taxi'],
  porto: ['leviata', 'leviata', 'baleia', 'baleia', 'corvina', 'cachalote', 'guara'],
  colinas: ['vela', 'vela', 'guara', 'corvina', 'vortice', 'cavala'],
  pantano: ['tainha', 'guara', 'baleia', 'leviata'],
  orbital: ['corvina', 'cavala', 'vela', 'libelula', 'leviata', 'guara', 'vortice'],
  aero: ['baleia', 'baleia', 'leviata', 'cachalote', 'corvina', 'taxi']
});

export const POLICE_IDS = Object.freeze(['vigia']);
export const BLOCKADE_IDS = Object.freeze(['cachalote', 'leviata']);
export const WATERCRAFT_IDS = Object.freeze(['espadarte', 'boto']);

/* ---------------------------------------------------------------------------
   Pintura
   ------------------------------------------------------------------------ */
export const PAINTS = Object.freeze([
  0x19e3ff, 0xff2e88, 0xffb347, 0x0fd1b2, 0xb8c4cc,
  0x2e8f6e, 0xffd23f, 0x8a4fff, 0xd94f30, 0x1a2a3a
]);

export const PAINT_OPTIONS = Object.freeze([
  { id: 'ciano', name: 'Ciano Aurora', hex: 0x19e3ff, price: 400 },
  { id: 'magenta', name: 'Magenta Maré', hex: 0xff2e88, price: 400 },
  { id: 'ambar', name: 'Âmbar Píer', hex: 0xffb347, price: 400 },
  { id: 'teal', name: 'Verde-Petróleo', hex: 0x0fd1b2, price: 550 },
  { id: 'prata', name: 'Prata Salina', hex: 0xb8c4cc, price: 300 },
  { id: 'jade', name: 'Jade Colinas', hex: 0x2e8f6e, price: 550 },
  { id: 'ouro', name: 'Ouro Táxi', hex: 0xffd23f, price: 650 },
  { id: 'violeta', name: 'Violeta Orbital', hex: 0x8a4fff, price: 900 },
  { id: 'ferrugem', name: 'Ferrugem Porto', hex: 0xd94f30, price: 350 },
  { id: 'abissal', name: 'Abissal Fosco', hex: 0x1a2a3a, price: 1200 },
  { id: 'areia', name: 'Areia Coral', hex: 0xe8d5b5, price: 500 },
  { id: 'sangue', name: 'Sangue de Boi', hex: 0xff4757, price: 750 }
]);

/* ---------------------------------------------------------------------------
   Upgrades — os cinco eixos que Vehicle.applyUpgrade já aceita (teto 3).
   O preço é por nível; o efeito replica o que recomputeSpec aplica.
   ------------------------------------------------------------------------ */
export const UPGRADES = Object.freeze({
  engine: {
    label: 'Motor', max: 3, basePrice: 2400,
    effect: '+13% aceleração e +6,5% velocidade final por nível',
    desc: 'Comando, escape e injeção. O carro passa a responder antes de você terminar de pisar.'
  },
  brakes: {
    label: 'Freios', max: 3, basePrice: 1600,
    effect: '+16% força de frenagem por nível',
    desc: 'Discos ventilados e pinças maiores. Encurta a distância e salva a pintura.'
  },
  tires: {
    label: 'Pneus', max: 3, basePrice: 1900,
    effect: '+11% aderência e +7% controle de deriva por nível',
    desc: 'Composto macio. Morde mais seco e ainda avisa quando vai soltar.'
  },
  suspension: {
    label: 'Suspensão', max: 3, basePrice: 1400,
    effect: '+5% agilidade de direção por nível',
    desc: 'Molas curtas e amortecedores firmes. Menos rolagem, mais leitura de curva.'
  },
  nitro: {
    label: 'Nitro', max: 3, basePrice: 5200,
    effect: 'Habilita injeção; +7% empuxo e recarga mais rápida por nível',
    desc: 'Botão de emergência. Queima rápido, recarrega devagar, resolve a perseguição.'
  }
});

export function upgradePrice(key, level) {
  const u = UPGRADES[key];
  if (!u || level < 1 || level > u.max) return 0;
  return Math.round(u.basePrice * Math.pow(1.85, level - 1));
}

/* ---------------------------------------------------------------------------
   Economia
   ------------------------------------------------------------------------ */
export const RARITY_ORDER = Object.freeze(['comum', 'incomum', 'raro', 'lendario', 'restrito']);
export const RARITY_LABEL = Object.freeze({
  comum: 'Comum', incomum: 'Incomum', raro: 'Raro', lendario: 'Lendário', restrito: 'Restrito'
});

export const priceOf = id => byId(id).price;
export const sellPriceOf = id => Math.round(byId(id).price * 0.55);
export const repairPriceOf = (id, healthPct) => {
  const base = Math.max(120, byId(id).price * 0.012);
  return Math.round(base * (1 - Math.max(0, Math.min(1, healthPct))));
};

/* ---------------------------------------------------------------------------
   Concessionárias por distrito
   ------------------------------------------------------------------------ */
export const DEALERS = Object.freeze([
  { district: 'vila', name: 'Pátio da Sombra', categories: ['compacto', 'sedan', 'moto'], levelMin: 1 },
  { district: 'centro', name: 'Corvina Motors', categories: ['sedan', 'suv', 'esportivo', 'utilitario'], levelMin: 3 },
  { district: 'baia', name: 'Marina Coral Náutica', categories: ['aquatico'], levelMin: 5 },
  { district: 'porto', name: 'Ferro Pesados', categories: ['pesado', 'utilitario', 'blindado'], levelMin: 9 },
  { district: 'colinas', name: 'Verde-Ouro Prestige', categories: ['hyper', 'esportivo', 'muscle'], levelMin: 14 },
  { district: 'orbital', name: 'Box 44', categories: ['muscle', 'esportivo', 'moto'], levelMin: 7 }
]);

export function dealershipStock(districtId, level = 30) {
  const dealer = DEALERS.find(d => d.district === districtId);
  if (!dealer || level < dealer.levelMin) return [];
  return VEHICLE_IDS.filter(id => {
    const v = CATALOG[id];
    return isForSale(id) && v.unlock <= level && dealer.categories.indexOf(v.category) >= 0;
  });
}

/* ---------------------------------------------------------------------------
   Barras de vitrine — normalizadas dentro do mesmo grupo (terra/água),
   para a lancha não parecer quebrada por não ter pneu.
   ------------------------------------------------------------------------ */
const WATER = new Set(WATERCRAFT_IDS);
const METRICS = ['top', 'accel', 'brake', 'grip', 'driftGrip', 'steer', 'mass'];
const RANGE = { land: {}, water: {} };
for (const g of ['land', 'water']) {
  for (const m of METRICS) RANGE[g][m] = { min: Infinity, max: -Infinity };
}
for (const id of VEHICLE_IDS) {
  const v = CATALOG[id];
  const g = WATER.has(id) ? 'water' : 'land';
  for (const m of METRICS) {
    const r = RANGE[g][m];
    if (v[m] < r.min) r.min = v[m];
    if (v[m] > r.max) r.max = v[m];
  }
}
const norm = (v, r) => {
  const span = r.max - r.min;
  if (span <= 0.0001) return 60;
  return Math.round(8 + ((v - r.min) / span) * 92);
};

export function statBars(id) {
  const v = byId(id);
  const g = WATER.has(id) ? 'water' : 'land';
  const R = RANGE[g];
  return {
    velocidade: norm(v.top, R.top),
    aceleracao: norm(v.accel, R.accel),
    frenagem: norm(v.brake, R.brake),
    aderencia: norm(v.grip, R.grip),
    /* driftGrip baixo = traseira solta = barra de deriva alta */
    deriva: WATER.has(id) ? norm(v.steer, R.steer) : 100 - norm(v.driftGrip, R.driftGrip),
    peso: norm(v.mass, R.mass)
  };
}

export const kmhOf = id => Math.round(byId(id).top * 3.6);
export const zeroToHundred = id => {
  const v = byId(id);
  /* estimativa arcade: 27,8 m/s com arrasto médio do modelo */
  return +(27.8 / Math.max(1, v.accel * 0.78)).toFixed(1);
};

/* ---------------------------------------------------------------------------
   Sorteios determinísticos — recebem o RNG do mundo, nunca Math.random
   ------------------------------------------------------------------------ */
export function randomTrafficId(rng) {
  return TRAFFIC_MIX[Math.floor(rng() * TRAFFIC_MIX.length)];
}
export function randomDistrictTrafficId(rng, districtId) {
  const list = TRAFFIC_BY_DISTRICT[districtId] || TRAFFIC_MIX;
  return list[Math.floor(rng() * list.length)];
}
export function randomPaint(rng) {
  return PAINTS[Math.floor(rng() * PAINTS.length)];
}
export function trafficPaint(id, rng) {
  if (id === 'taxi') return CATALOG.taxi.color;
  if (id === 'cachalote') return CATALOG.cachalote.color;
  return randomPaint(rng);
}