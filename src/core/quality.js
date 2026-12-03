import { events } from './events.js';

/* ============================================================================
   NEON HARBOR — core/quality.js
   ----------------------------------------------------------------------------
   O governor de qualidade. Mede o custo do quadro e decide quanto mundo o
   jogador pode pagar — e, o mais importante, entrega essa decisão a todos os
   sistemas, não só ao renderer.

   Correções estruturais desta versão:
     • NUNCA SUBIA DE VOLTA. O limiar de subida era 13,5 ms absoluto. Num monitor
       de 60 Hz o quadro em repouso é 16,6 ms: a condição jamais era satisfeita.
       Bastava um engasgo para cair para Média e ficar lá para sempre. Agora os
       limiares são relativos à cadência real do display, detectada e encaixada
       em {120, 90, 60, 30} Hz — funciona igual em 60, 90 e 120.
     • O GOVERNOR SÓ MEXIA NO RENDERER. Trocar de tier ajustava pixel ratio e
       bloom, mas o mapa de sombra continuava 2048, o tráfego continuava com 34
       carros e a chuva com 900 gotas. Ou seja: quase nada de carga era
       devolvida. Agora a mudança é propagada para dia/noite, clima, tráfego,
       pedestres, spawner, polícia, streaming, cidade e oceano.
     • RECOMPILAÇÃO DE SHADER EM CASCATA. applyTier do renderer percorre a cena
       inteira marcando material.needsUpdate. Chamar isso sem necessidade custa
       centenas de milissegundos — justamente quando o jogo já está sofrendo.
       Agora o renderer só é tocado quando pixel, sombras ou bloom mudam de fato.
     • TIER INVÁLIDO VIRAVA CANVAS NaN. TIERS[nome] undefined resultava em {} e
       setPixelRatio(undefined). Agora todo nome é validado contra a tabela.
     • UM GC NÃO DERRUBA MAIS O NÍVEL. A decisão olha a média da janela e exige
       duas janelas ruins seguidas para descer, três boas para subir.
     • BOOT NÃO CONTA. Os primeiros segundos compilam shader e geram a cidade;
       eram lidos como "hardware fraco". Existe aquecimento antes de julgar.

   O que passa a existir:
     • PALPITE INICIAL INFORMADO. Ponteiro, núcleos e memória do dispositivo
       decidem o ponto de partida em vez de um chute único para todo touch.
     • MEMÓRIA DO AUTO. Voltar para "Automática" retoma o nível em que o governor
       tinha se estabilizado, em vez de recomeçar no Alto e degradar de novo.
     • TELEMETRIA. Orçamento de quadro, média da janela, contagem de trocas e
       histórico com motivo — o cockpit mostra por que o nível mudou.
     • EVENTO. Cada troca emite 'quality' para HUD e avisos.

   Contrato preservado: TIERS, new Quality(settings, renderer), .auto,
   .tierName, .tier, set(name), tick(dt, frameMs).
   Adições: attach(refs), apply(reason), .stats, dispose().
   ========================================================================== */

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const ORDER = ['low', 'med', 'high'];
const CADENCES = [6.94, 8.33, 11.11, 16.67, 33.33];   /* 144, 120, 90, 60, 30 Hz */
const LABEL = { low: 'Baixa', med: 'Média', high: 'Alta' };

export const TIERS = {
  low: {
    name: 'low', detail: 0.35, pixel: 0.7,
    shadows: false, shadowSize: 1024, bloom: false,
    traffic: 14, peds: 12, clouds: false, rain: 260
  },
  med: {
    name: 'med', detail: 0.7, pixel: 1,
    shadows: true, shadowSize: 1024, bloom: true,
    traffic: 24, peds: 20, clouds: true, rain: 550
  },
  high: {
    name: 'high', detail: 1, pixel: 2,
    shadows: true, shadowSize: 2048, bloom: true,
    traffic: 34, peds: 30, clouds: true, rain: 900
  }
};

const WARMUP = 3;          /* segundos ignorados no boot */
const WINDOW = 1.5;        /* segundos por avaliação */
const DOWN_HITS = 2;       /* janelas ruins seguidas para descer */
const UP_HITS = 3;         /* janelas boas seguidas para subir */
const COOL_DOWN = 5;       /* espera depois de descer */
const COOL_UP = 9;         /* espera depois de subir */

export class Quality {
  constructor(settings, renderer, opts) {
    this.settings = settings;
    this.renderer = renderer;
    this._refs = {};
    this._opts = opts || {};

    const requested = this._readSetting();
    this.auto = requested === 'auto';
    this._settled = null;                       /* último nível em que o auto parou */

    const start = this.auto ? this._guess() : (TIERS[requested] ? requested : 'high');
    this.tierName = start;
    this.tier = this._make(start);

    this._warm = 0;
    this._acc = 0;
    this._sum = 0;
    this._n = 0;
    this._bad = 0;
    this._good = 0;
    this._cool = 0;
    this._minMs = Infinity;
    this.budget = 16.67;
    this.avgMs = 16.67;

    this._lastRender = '';
    this.stats = { changes: 0, down: 0, up: 0, lastReason: 'boot', history: [] };

    /* aplica o nível inicial em tudo que já existir */
    this.apply('boot');
  }

  /* ---------------------------------------------------------------------------
     Ligações: é aqui que o governor ganha alcance de verdade
     ------------------------------------------------------------------------ */
  attach(refs) {
    if (!refs) return this;
    Object.assign(this._refs, refs);
    this.apply('attach');
    return this;
  }

  _readSetting() {
    const s = this.settings;
    if (!s) return 'auto';
    if (typeof s.get === 'function') {
      const v = s.get('quality');
      if (typeof v === 'string') return v;
    }
    if (typeof s.quality === 'string') return s.quality;
    if (s.data && typeof s.data.quality === 'string') return s.data.quality;
    return 'auto';
  }

  /* palpite inicial: ponteiro + núcleos + memória, não um chute único */
  _guess() {
    if (this._settled) return this._settled;
    const coarse = typeof matchMedia === 'function' && matchMedia('(pointer:coarse)').matches;
    const cores = navigator.hardwareConcurrency || (coarse ? 4 : 8);
    const mem = navigator.deviceMemory || (coarse ? 4 : 8);
    if (coarse) return (cores >= 8 && mem >= 6) ? 'med' : 'low';
    if (cores <= 4 || mem <= 4) return 'med';
    return 'high';
  }

  _make(name) {
    const base = TIERS[name] || TIERS.high;
    const t = Object.assign({}, base);
    if (name === 'high') t.pixel = Math.min(2, (typeof devicePixelRatio === 'number' ? devicePixelRatio : 1) || 1);
    return t;
  }

  /* ---------------------------------------------------------------------------
     Seleção
     ------------------------------------------------------------------------ */
  set(name) {
    const want = typeof name === 'string' ? name : 'auto';
    this.auto = want === 'auto';
    const next = this.auto ? this._guess() : (TIERS[want] ? want : 'high');
    this._bad = this._good = 0;
    this._cool = 0;
    this._warm = this.auto ? WARMUP * 0.5 : WARMUP;
    if (next === this.tierName) { this.apply('reafirmado'); return this.tierName; }
    this.tierName = next;
    this.tier = this._make(next);
    if (this.auto) this._settled = next;
    this._record(this.auto ? 'automática' : 'manual');
    this.apply(this.auto ? 'automática' : 'manual');
    return this.tierName;
  }

  /* ---------------------------------------------------------------------------
     Propagação — o renderer só é tocado quando o que ele usa mudou
     ------------------------------------------------------------------------ */
  apply(reason) {
    const t = this.tier;
    const r = this._refs;

    const sig = t.pixel + '|' + t.shadows + '|' + t.bloom;
    if (this.renderer && sig !== this._lastRender) {
      this._lastRender = sig;
      this.renderer.applyTier(t);
    }

    if (r.dayNight && r.dayNight.applyTier) r.dayNight.applyTier(t);
    if (r.weather && r.weather.setTier) r.weather.setTier(t);
    if (r.traffic && r.traffic.setDensity) r.traffic.setDensity(t.traffic);
    if (r.peds) {
      if (r.peds.setQuality) r.peds.setQuality(this.tierName);
      else if (r.peds.setDensity) r.peds.setDensity(t.peds / 30);
    }
    if (r.spawner && r.spawner.setQuality) r.spawner.setQuality(this.tierName);
    if (r.police && r.police.setQuality) r.police.setQuality(this.tierName);
    if (r.streaming && r.streaming.setQuality) r.streaming.setQuality(this.tierName);
    if (r.city && r.city.setQuality) r.city.setQuality(this.tierName);
    if (r.ocean && r.ocean.setDetail) r.ocean.setDetail(t.detail);
    if (r.buildings && r.buildings.setDetail) r.buildings.setDetail(t.detail);
    if (r.props && r.props.setDetail) r.props.setDetail(t.detail);
    if (r.roads && r.roads.setDetail) r.roads.setDetail(t.detail);

    this.stats.lastReason = reason || this.stats.lastReason;
    return this;
  }

  _record(reason) {
    this.stats.changes++;
    this.stats.history.unshift({
      to: this.tierName, reason, at: Date.now(),
      avg: +this.avgMs.toFixed(1), budget: +this.budget.toFixed(2)
    });
    if (this.stats.history.length > 8) this.stats.history.length = 8;
    events.emit('quality', { tier: this.tierName, label: LABEL[this.tierName], reason, auto: this.auto });
  }

  /* ---------------------------------------------------------------------------
     Cadência do display: encaixa o melhor quadro observado num refresh conhecido
     ------------------------------------------------------------------------ */
  _updateBudget(ms) {
    if (ms > 0 && ms < this._minMs) this._minMs = ms;
    if (!Number.isFinite(this._minMs)) return;
    let best = CADENCES[3], bd = Infinity;
    for (const c of CADENCES) {
      const d = Math.abs(c - this._minMs);
      if (d < bd) { bd = d; best = c; }
    }
    this.budget = best;
  }

  /* ---------------------------------------------------------------------------
     Avaliação
     ------------------------------------------------------------------------ */
  tick(dt, frameMs, rawMs) {
    const step = clamp(dt || 0.016, 0, 0.25);
    const ms = Number.isFinite(frameMs) ? frameMs : 16.6;

    if (this._warm < WARMUP) {
      this._warm += step;
      return this;
    }

    this._updateBudget(Number.isFinite(rawMs) ? rawMs : ms);

    this._acc += step;
    this._sum += ms;
    this._n++;
    this._cool = Math.max(0, this._cool - step);
    if (this._acc < WINDOW) return this;

    this.avgMs = this._sum / Math.max(1, this._n);
    this._acc = 0; this._sum = 0; this._n = 0;

    if (!this.auto || this._cool > 0) { this._bad = this._good = 0; return this; }

    const down = this.budget * 1.45;    /* 60 Hz: cai abaixo de ~41 fps */
    const up = this.budget * 1.12;      /* 60 Hz: sobe acima de ~53 fps */
    const i = ORDER.indexOf(this.tierName);

    if (this.avgMs > down && i > 0) {
      this._good = 0;
      if (++this._bad >= DOWN_HITS) {
        this._bad = 0;
        this.tierName = ORDER[i - 1];
        this.tier = this._make(this.tierName);
        this._settled = this.tierName;
        this._cool = COOL_DOWN;
        this.stats.down++;
        this._record('quadro caro');
        this.apply('quadro caro');
        events.emit('notify', { text: `Qualidade ajustada para ${LABEL[this.tierName]} para manter a fluidez.`, type: 'info' });
      }
    } else if (this.avgMs < up && i < ORDER.length - 1) {
      this._bad = 0;
      if (++this._good >= UP_HITS) {
        this._good = 0;
        this.tierName = ORDER[i + 1];
        this.tier = this._make(this.tierName);
        this._settled = this.tierName;
        this._cool = COOL_UP;
        this.stats.up++;
        this._record('folga de quadro');
        this.apply('folga de quadro');
      }
    } else {
      this._bad = 0;
      this._good = 0;
    }
    return this;
  }

  /* ---------------------------------------------------------------------------
     Diagnóstico
     ------------------------------------------------------------------------ */
  report() {
    return {
      tier: this.tierName,
      auto: this.auto,
      budget: +this.budget.toFixed(2),
      avg: +this.avgMs.toFixed(1),
      fps: +(1000 / Math.max(1, this.avgMs)).toFixed(1),
      minMs: Number.isFinite(this._minMs) ? +this._minMs.toFixed(2) : null,
      changes: this.stats.changes,
      down: this.stats.down,
      up: this.stats.up,
      history: this.stats.history.slice()
    };
  }

  dispose() {
    this._refs = {};
    this.renderer = null;
    this.settings = null;
  }
}