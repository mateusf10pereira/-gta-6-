import { events } from './events.js';

/* ============================================================================
   NEON HARBOR — core/engine.js
   ----------------------------------------------------------------------------
   O coração do jogo: simulação em timestep fixo, render por rAF, e telemetria
   honesta sobre o que cada quadro custou.

   Correções estruturais desta versão:
     • UM ERRO NÃO DERRUBA MAIS O LOOP. Antes, qualquer exceção dentro de
       update() subia pela pilha a cada quadro: o console inundava, o
       acumulador nunca era decrementado e a mesma etapa era tentada para
       sempre. Agora o passo é debitado ANTES de executar, a falha é isolada por
       fase, reportada uma única vez por mensagem, e o loop se desliga sozinho
       se o erro for persistente — em vez de travar a aba.
     • VOLTA DO BACKGROUND SEM EXPLOSÃO. rAF pausa com a aba oculta; ao voltar,
       o primeiro dt era gigante e virava quatro substeps de golpe. Agora o
       relógio é rearmado no visibilitychange e o acumulador é zerado.
     • rAF CANCELADO DE VERDADE. stop() só levantava uma flag e deixava um frame
       pendurado. Agora o handle é guardado e cancelado.

   O que passa a existir:
     • TELEMETRIA SEPARADA. Tempo de simulação e de render medidos à parte —
       dá para saber se o gargalo é CPU ou GPU sem chute.
     • MÉTRICAS REAIS. frame-time cru, pior quadro, média e 1% low calculados
       sobre uma janela de 120 quadros, além de contador de spikes e de tempo
       descartado pelo guarda de espiral.
     • TETO DE RENDER. Em telas de 120 Hz o render pode ser limitado a 60 sem
       tocar na simulação: metade do trabalho de GPU, mesmo jogo.
     • ESCALA DE TEMPO. Slow-motion e congelamento para QA, com o render
       recebendo o dt escalado para a câmera acompanhar.
     • PASSO MANUAL. stepOnce() avança exatamente um quadro com o loop parado.
     • ALPHA DE INTERPOLAÇÃO. O render recebe o quanto sobrou do acumulador,
       para quem quiser interpolar entre estados fixos.

   Contrato preservado: STEP, new Engine(update, render), start(), stop(),
   .running, .fps, .frameMs, .simSteps, .acc, .last.
   Adições: .rawMs, .avgMs, .worstMs, .p1LowMs, .lowFps, .updateMs, .renderMs,
   .spikes, .dropped, .errors, .lastError, .frames, .simTime, .alpha,
   setMaxFps(n), setTimeScale(v), stepOnce(), resetMetrics(), dispose().
   ========================================================================== */

export const STEP = 1 / 60;
const MAX_STEPS = 4;              /* teto de substeps por quadro */
const MAX_DT = 0.25;              /* corte de dt após pausa longa */
const RING = 120;                 /* janela de telemetria (2 s a 60 fps) */
const SPIKE_MS = 33.3;            /* abaixo de 30 fps conta como spike */
const HALT_AFTER = 90;            /* falhas consecutivas antes de desligar */

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

export class Engine {
  constructor(update, render, opts) {
    if (typeof update !== 'function' || typeof render !== 'function') {
      throw new TypeError('Engine precisa de duas funções: update(dt) e render(dt, alpha).');
    }
    this.update = update;
    this.render = render;

    /* ---- estado do loop (contrato) ---- */
    this.acc = 0;
    this.last = 0;
    this.running = false;
    this.fps = 60;
    this.frameMs = 16.6;
    this.simSteps = 0;

    /* ---- configuração ---- */
    const o = opts || {};
    this.timeScale = clamp(o.timeScale === undefined ? 1 : o.timeScale, 0, 4);
    this.maxFps = o.maxFps > 0 ? o.maxFps : 0;   /* 0 = sem teto */

    /* ---- telemetria ---- */
    this.rawMs = 16.6;
    this.avgMs = 16.6;
    this.worstMs = 16.6;
    this.p1LowMs = 16.6;
    this.lowFps = 60;
    this.updateMs = 0;
    this.renderMs = 0;
    this.frames = 0;
    this.simTime = 0;
    this.spikes = 0;
    this.dropped = 0;
    this.errors = 0;
    this.lastError = null;
    this.alpha = 0;
    this.now = 0;

    this._raf = 0;
    this._ring = new Float32Array(RING);
    this._sorted = new Float32Array(RING);
    this._ri = 0;
    this._count = 0;
    this._perfT = 0;
    this._renderAcc = 0;
    this._failStreak = 0;
    this._seen = new Set();
    this._halted = false;
    this._disposed = false;

    this._loop = this._loop.bind(this);
    this._onVis = () => {
      if (!document.hidden) {
        /* rearma o relógio: nada de rajada de substeps ao voltar */
        this.last = performance.now();
        this.acc = 0;
        this._renderAcc = 0;
      }
    };
    document.addEventListener('visibilitychange', this._onVis);
  }

  /* ---------------------------------------------------------------------------
     Transporte
     ------------------------------------------------------------------------ */
  start() {
    if (this.running || this._disposed) return this;
    this.running = true;
    this._halted = false;
    this._failStreak = 0;
    this.last = performance.now();
    this.acc = 0;
    this._renderAcc = 0;
    this._raf = requestAnimationFrame(this._loop);
    return this;
  }

  stop() {
    this.running = false;
    if (this._raf) cancelAnimationFrame(this._raf);
    this._raf = 0;
    return this;
  }

  setMaxFps(n) {
    this.maxFps = n > 0 ? clamp(n, 15, 240) : 0;
    this._renderAcc = 0;
    return this;
  }

  setTimeScale(v) {
    this.timeScale = clamp(v, 0, 4);
    return this;
  }

  /* um quadro exato com o loop parado — para inspecionar estado no QA */
  stepOnce() {
    if (this.running || this._disposed) return this;
    this._safeUpdate(STEP);
    this.simTime += STEP;
    this.simSteps = 1;
    this.alpha = 0;
    this._safeRender(STEP, 0);
    this.frames++;
    return this;
  }

  resetMetrics() {
    this._ri = 0; this._count = 0; this._perfT = 0;
    this.spikes = 0; this.dropped = 0; this.frames = 0;
    this.worstMs = this.frameMs; this.p1LowMs = this.frameMs;
    this.avgMs = this.frameMs; this.lowFps = this.fps;
    this.errors = 0; this.lastError = null;
    this._failStreak = 0; this._seen.clear();
    return this;
  }

  /* ---------------------------------------------------------------------------
     Isolamento de falha: reporta uma vez por mensagem, desliga se persistir
     ------------------------------------------------------------------------ */
  _fail(phase, err) {
    this.errors++;
    this._failStreak++;
    this.lastError = { phase, message: String(err && err.message || err), at: performance.now() };
    const key = phase + ':' + this.lastError.message;
    if (!this._seen.has(key)) {
      this._seen.add(key);
      /* vai para o console de propósito: o cockpit de debug captura e mostra */
      console.error('[Engine] falha em ' + phase + ':', err);
      events.emit('engineError', { phase, error: this.lastError });
    }
    if (this._failStreak >= HALT_AFTER && !this._halted) {
      this._halted = true;
      this.stop();
      console.error('[Engine] loop desligado após ' + HALT_AFTER + ' falhas consecutivas em ' + phase + '.');
      events.emit('engineHalt', { phase, error: this.lastError, errors: this.errors });
    }
  }

  _safeUpdate(dt) {
    try { this.update(dt); this._failStreak = 0; }
    catch (err) { this._fail('update', err); }
  }

  _safeRender(dt, alpha) {
    try { this.render(dt, alpha); this._failStreak = 0; }
    catch (err) { this._fail('render', err); }
  }

  /* ---------------------------------------------------------------------------
     Quadro
     ------------------------------------------------------------------------ */
  _loop(t) {
    if (!this.running) return;
    this._raf = requestAnimationFrame(this._loop);

    let dt = (t - this.last) / 1000;
    this.last = t;
    this.now = t;
    if (!(dt > 0)) dt = STEP;
    if (dt > MAX_DT) { this.dropped += dt - MAX_DT; dt = MAX_DT; }

    const raw = dt * 1000;
    this.rawMs = raw;
    this.frameMs = this.frameMs * 0.92 + raw * 0.08;
    this.fps = 1000 / Math.max(1, this.frameMs);
    if (raw > SPIKE_MS) this.spikes++;
    this._sample(raw, dt);

    /* ---- simulação em passo fixo ---- */
    const scaled = dt * this.timeScale;
    this.acc += scaled;
    let n = 0;
    const t0 = performance.now();
    while (this.acc >= STEP && n < MAX_STEPS && !this._halted) {
      this.acc -= STEP;            /* debita antes: erro não repete o passo */
      n++;
      this._safeUpdate(STEP);
      this.simTime += STEP;
    }
    if (n === MAX_STEPS && this.acc >= STEP) {
      this.dropped += this.acc;    /* espiral da morte: descarta o excesso */
      this.acc = 0;
    }
    this.simSteps = n;
    this.alpha = clamp(this.acc / STEP, 0, 1);
    this.updateMs = performance.now() - t0;

    /* ---- render, com teto opcional ---- */
    this._renderAcc += scaled;
    const budget = this.maxFps > 0 ? 1 / this.maxFps : 0;
    if (budget === 0 || this._renderAcc >= budget) {
      const rdt = this._renderAcc;
      this._renderAcc = 0;
      const t1 = performance.now();
      this._safeRender(rdt, this.alpha);
      this.renderMs = performance.now() - t1;
    }

    this.frames++;
  }

  /* janela circular + percentis recalculados a cada meio segundo */
  _sample(ms, dt) {
    this._ring[this._ri] = ms;
    this._ri = (this._ri + 1) % RING;
    if (this._count < RING) this._count++;

    this._perfT += dt;
    if (this._perfT < 0.5) return;
    this._perfT = 0;

    const n = this._count;
    if (n < 8) return;
    const view = this._sorted.subarray(0, n);
    let sum = 0;
    for (let i = 0; i < n; i++) { view[i] = this._ring[i]; sum += this._ring[i]; }
    view.sort();                    /* typed array ordena numericamente */
    this.avgMs = sum / n;
    this.worstMs = view[n - 1];
    this.p1LowMs = view[Math.min(n - 1, Math.floor(n * 0.99))];
    this.lowFps = 1000 / Math.max(1, this.p1LowMs);
  }

  dispose() {
    this._disposed = true;
    this.stop();
    document.removeEventListener('visibilitychange', this._onVis);
    this._seen.clear();
  }
}