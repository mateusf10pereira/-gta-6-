import { events } from './events.js';

/* ============================================================================
   NEON HARBOR — core/save.js
   ----------------------------------------------------------------------------
   Persistência da campanha em LocalStorage. O progresso do jogador é a única
   coisa do jogo que não pode ser regenerada por código — então é tratada com o
   cuidado que isso merece.

   Correções estruturais desta versão:
     • O BACKUP BOM ERA DESTRUÍDO. read() caía no backup quando o principal
       estava corrompido, mas não consertava o principal. O autosave seguinte
       fazia `setItem(BAK, old)` — copiando o arquivo corrompido por cima da
       única cópia boa. Um erro virava perda total. Agora o backup válido é
       promovido a principal antes de qualquer escrita.
     • exists() MENTIA. Bastava a chave existir, mesmo com JSON inválido. O
       botão Continuar ficava ativo, read() devolvia null e o jogo começava sem
       carro nem objetivo. Agora exists() significa "existe um save legível".
     • UM AUTOSAVE RUIM APAGAVA O BOM. Só havia uma cópia de segurança, e ela
       era sobrescrita a cada 30 s — inclusive por um estado salvo no meio da
       morte. Agora existe um anel de três gerações mais um marco permanente
       que o autosave nunca toca.
     • QUOTA ESTOURADA ERA SILÊNCIO. write() devolvia false e nada mais. Agora
       há poda das gerações antigas, nova tentativa e motivo registrado.
     • NADA ERA VALIDADO. `d.v === 1` era a única checagem: dinheiro NaN,
       posição undefined ou carro sem id passavam direto para o jogo. Agora
       cada campo é coagido ou rejeitado antes de chegar à simulação.

   O que passa a existir:
     • INTEGRIDADE. Hash FNV-1a do payload detecta escrita truncada; a
       serialização é gravada e relida numa chave temporária antes de tocar no
       arquivo principal.
     • MIGRAÇÃO VERSIONADA. Saves da Fase 1 (schema 1) são completados e
       saneados em vez de descartados.
     • CAMPOS FUTUROS PRESERVADOS. Missões, garagem e propriedades entram no
       envelope sem precisar mudar este arquivo.
     • MARCO MANUAL. Salvar pela pausa grava uma cópia que nenhum autosave
       sobrescreve — o ponto para onde voltar se tudo der errado.
     • PORTABILIDADE E DIAGNÓSTICO. export/import em JSON, inspeção das
       gerações e último erro legível para o cockpit.

   Contrato preservado: save.exists(), save.write(data) → boolean,
   save.read() → objeto|null, save.clear(), chaves nh_save_v1 e nh_save_v1_bak.
   Adições: write(data,{manual}), peek(), markMilestone(), export(), import(),
   inspect(), stats(), lastError.
   ========================================================================== */

const KEY = 'nh_save_v1';
const BAK = 'nh_save_v1_bak';
const TMP = 'nh_save_v1_tmp';
const MILESTONE = 'nh_save_v1_milestone';
const RING = ['nh_save_v1_r1', 'nh_save_v1_r2', 'nh_save_v1_r3'];
const ALL = [KEY, BAK, TMP, MILESTONE, ...RING];

const SCHEMA = 2;
const WEATHER = ['clear', 'rain', 'storm', 'fog'];
const RESERVED = new Set(['v', 'schema', 't', '_h']);

const num = (v, def, min, max) => {
  const n = typeof v === 'number' ? v : parseFloat(v);
  if (!Number.isFinite(n)) return def;
  return min !== undefined ? Math.max(min, Math.min(max, n)) : n;
};
const int = (v, def, min, max) => Math.round(num(v, def, min, max));

/* FNV-1a: barato e suficiente para detectar escrita truncada */
function hash(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(36);
}

function payloadString(obj) {
  const clean = {};
  for (const k in obj) if (k !== '_h') clean[k] = obj[k];
  return JSON.stringify(clean);
}

/* ---------------------------------------------------------------------------
   Saneamento: coage o que dá para salvar, rejeita o que não dá
   ------------------------------------------------------------------------ */
function sanitize(raw) {
  if (!raw || typeof raw !== 'object') return null;

  const out = {};
  /* campos desconhecidos sobrevivem: missões, garagem, propriedades da Fase 4 */
  for (const k in raw) if (!RESERVED.has(k)) out[k] = raw[k];

  const px = raw.player && typeof raw.player === 'object' ? raw.player : null;
  if (!px || !Number.isFinite(+px.x) || !Number.isFinite(+px.z)) return null;

  out.player = {
    x: num(px.x, 0),
    z: num(px.z, 0),
    heading: num(px.heading, 0)
  };
  out.money = int(raw.money, 450, 0, 999999999);
  out.health = num(raw.health, 100, 0, 100);
  out.hour = num(raw.hour, 17.1, 0, 24);
  out.onboard = int(raw.onboard, 0, 0, 99);
  out.weather = WEATHER.indexOf(raw.weather) >= 0 ? raw.weather : 'clear';
  out.pickups = Array.isArray(raw.pickups) ? raw.pickups.map(Boolean) : [];

  const c = raw.car;
  if (c && typeof c === 'object' && typeof c.id === 'string' &&
    Number.isFinite(+c.x) && Number.isFinite(+c.z)) {
    out.car = {
      id: c.id,
      x: num(c.x, 0),
      z: num(c.z, 0),
      heading: num(c.heading, 0),
      color: Number.isFinite(+c.color) ? (c.color >>> 0) : 0xb8c4cc
    };
    /* ficha completa do veículo, se vier, é preservada sem ser reinterpretada */
    if (c.upgrades && typeof c.upgrades === 'object') out.car.upgrades = c.upgrades;
    if (Array.isArray(c.tires)) out.car.tires = c.tires;
    if (Number.isFinite(+c.health)) out.car.health = num(c.health, 100, 0, 100);
    if (Number.isFinite(+c.fuel)) out.car.fuel = num(c.fuel, 1, 0, 1);
  } else {
    out.car = null;
  }

  out.v = 1;
  out.schema = SCHEMA;
  out.t = Date.now();
  return out;
}

/* ---------------------------------------------------------------------------
   Storage
   ------------------------------------------------------------------------ */
let available = null;
function storageOK() {
  if (available !== null) return available;
  try {
    const probe = '__nh_probe__';
    localStorage.setItem(probe, '1');
    localStorage.removeItem(probe);
    available = true;
  } catch (e) {
    available = false;
  }
  return available;
}

const isQuota = e => !!e && (
  e.name === 'QuotaExceededError' ||
  e.name === 'NS_ERROR_DOM_QUOTA_REACHED' ||
  e.code === 22 || e.code === 1014
);

function rawRead(key) {
  try {
    const s = localStorage.getItem(key);
    if (!s) return null;
    const d = JSON.parse(s);
    if (!d || typeof d !== 'object' || d.v !== 1) return null;
    if (typeof d._h === 'string' && hash(payloadString(d)) !== d._h) return null;
    return d;
  } catch (e) {
    return null;
  }
}

function rawWrite(key, obj) {
  localStorage.setItem(key, JSON.stringify(obj));
}

function remove(key) {
  try { localStorage.removeItem(key); } catch (e) { /* indisponível */ }
}

/* ---------------------------------------------------------------------------
   API
   ------------------------------------------------------------------------ */
export const save = {
  lastError: '',
  lastWrite: 0,
  _ring: 0,

  /* existe um save LEGÍVEL — não apenas uma chave no storage */
  exists() {
    if (!storageOK()) return false;
    for (const k of [KEY, BAK, ...RING, MILESTONE]) if (rawRead(k)) return true;
    return false;
  },

  write(data, opts) {
    this.lastError = '';
    if (!storageOK()) { this.lastError = 'LocalStorage indisponível (modo privado?).'; return false; }

    const clean = sanitize(data);
    if (!clean) { this.lastError = 'Save inválido: posição do jogador ausente ou não numérica.'; return false; }

    let body;
    try {
      body = payloadString(clean);
    } catch (e) {
      this.lastError = 'Save não serializável (referência circular?).';
      return false;
    }
    clean._h = hash(body);

    const manual = !!(opts && opts.manual);

    /* grava e relê num temporário antes de tocar no arquivo principal */
    try {
      rawWrite(TMP, clean);
      if (!rawRead(TMP)) { remove(TMP); this.lastError = 'Verificação de escrita falhou.'; return false; }
      remove(TMP);
    } catch (e) {
      remove(TMP);
      if (!isQuota(e)) { this.lastError = 'Falha ao gravar: ' + (e.message || e); return false; }
      this._prune();
    }

    /* roda o anel: o principal atual vira histórico antes de ser substituído */
    const prev = rawRead(KEY);
    if (prev) {
      try {
        rawWrite(BAK, prev);
        rawWrite(RING[this._ring], prev);
        this._ring = (this._ring + 1) % RING.length;
      } catch (e) {
        if (isQuota(e)) this._prune();
      }
    }

    try {
      rawWrite(KEY, clean);
    } catch (e) {
      if (isQuota(e)) {
        this._prune();
        try { rawWrite(KEY, clean); }
        catch (e2) { this.lastError = 'Sem espaço no navegador para salvar.'; return false; }
      } else {
        this.lastError = 'Falha ao gravar: ' + (e.message || e);
        return false;
      }
    }

    if (manual) {
      try { rawWrite(MILESTONE, clean); }
      catch (e) { this.lastError = 'Marco não gravado (sem espaço), save principal ok.'; }
    }

    this.lastWrite = clean.t;
    events.emit('save', { ok: true, manual, bytes: body.length, t: clean.t });
    return true;
  },

  /* lê a melhor cópia disponível e cura o principal se ele estiver ruim */
  read() {
    if (!storageOK()) return null;

    const primary = rawRead(KEY);
    if (primary) return this._finish(primary);

    const order = [BAK, ...RING.slice().reverse(), MILESTONE];
    for (const k of order) {
      const d = rawRead(k);
      if (!d) continue;
      /* promove a cópia boa ANTES de qualquer escrita futura */
      try { rawWrite(KEY, d); } catch (e) { /* segue mesmo sem curar */ }
      this.lastError = 'Save principal corrompido; recuperado de ' + k + '.';
      events.emit('saveRecovered', { from: k, t: d.t });
      return this._finish(d);
    }
    return null;
  },

  /* leitura sem efeito colateral — para resumos de menu */
  peek() {
    if (!storageOK()) return null;
    for (const k of [KEY, BAK, ...RING, MILESTONE]) {
      const d = rawRead(k);
      if (d) return this._finish(d);
    }
    return null;
  },

  _finish(d) {
    const clean = sanitize(d);
    if (!clean) return null;
    clean.t = d.t || clean.t;
    return clean;
  },

  /* cópia permanente que o autosave nunca sobrescreve */
  markMilestone() {
    if (!storageOK()) return false;
    const d = rawRead(KEY) || rawRead(BAK);
    if (!d) return false;
    try { rawWrite(MILESTONE, d); return true; }
    catch (e) { this.lastError = 'Sem espaço para o marco.'; return false; }
  },

  _prune() {
    /* libera espaço do mais descartável para o mais precioso */
    for (let i = 0; i < RING.length; i++) {
      remove(RING[(this._ring + i) % RING.length]);
    }
    remove(TMP);
    remove(BAK);
  },

  clear() {
    if (!storageOK()) return;
    for (const k of ALL) remove(k);
    this._ring = 0;
    this.lastError = '';
    this.lastWrite = 0;
    events.emit('save', { ok: true, cleared: true });
  },

  /* ---------------------------------------------------------------------------
     Portabilidade
     ------------------------------------------------------------------------ */
  export() {
    const d = this.peek();
    return d ? JSON.stringify(d, null, 2) : '';
  },

  import(text) {
    let raw;
    try { raw = JSON.parse(text); }
    catch (e) { this.lastError = 'JSON inválido.'; return false; }
    if (!raw || raw.v !== 1) { this.lastError = 'Arquivo não é um save do Neon Harbor (v1).'; return false; }
    return this.write(raw, { manual: true });
  },

  /* ---------------------------------------------------------------------------
     Diagnóstico
     ------------------------------------------------------------------------ */
  inspect() {
    if (!storageOK()) return { available: false, slots: [] };
    const slots = [];
    for (const k of [KEY, BAK, ...RING, MILESTONE]) {
      let bytes = 0;
      try { bytes = (localStorage.getItem(k) || '').length; } catch (e) { bytes = 0; }
      const d = rawRead(k);
      slots.push({
        key: k,
        bytes,
        ok: !!d,
        t: d ? d.t : null,
        when: d ? new Date(d.t).toLocaleString('pt-BR') : null,
        money: d ? d.money : null,
        schema: d ? (d.schema || 1) : null
      });
    }
    return { available: true, slots };
  },

  stats() {
    const info = this.inspect();
    const bytes = info.slots.reduce((a, s) => a + s.bytes, 0);
    return {
      available: info.available,
      bytes,
      valid: info.slots.filter(s => s.ok).length,
      schema: SCHEMA,
      lastWrite: this.lastWrite,
      lastError: this.lastError
    };
  }
};