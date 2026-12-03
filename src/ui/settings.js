import { events } from '../core/events.js';

/* ============================================================================
   NEON HARBOR — ui/settings.js
   ----------------------------------------------------------------------------
   As preferências do jogador: persistidas, validadas, aplicadas ao vivo e
   transmitidas para quem quiser ouvir.

   Correção crítica desta versão:
     • O Quality lê `settings.quality`, mas a classe só expunha `settings.data`.
       O valor chegava undefined, `TIERS[undefined]` virava `{}` e o renderer
       recebia pixelRatio undefined — canvas com tamanho NaN. Agora cada chave
       tem accessor na própria instância, então `settings.quality`,
       `settings.sensitivity` etc. resolvem de verdade.

   O que passa a existir:
     • ESQUEMA VALIDADO. Cada chave tem tipo, faixa e domínio. Valor vindo de
       localStorage corrompido, velho ou de outra versão é coagido ao padrão em
       vez de quebrar o jogo.
     • PRESETS. Desempenho / Equilíbrio / Qualidade / Acessível aplicam um
       conjunto coerente de uma vez, e a interface inteira se ressincroniza.
     • ACESSIBILIDADE REAL. Modo daltônico remapeia os tokens semânticos da UI
       (verde/vermelho viram azul/laranja, que são distinguíveis nos três tipos),
       alto contraste engrossa bordas e sobe o texto, reduzir movimento desliga
       animações mesmo quando o sistema não pede.
     • CONTROLES AO VIVO. Vinheta, grão fílmico e tamanho do minimapa mudam na
       hora — nada de "aplicar e reiniciar".
     • GRAVAÇÃO INTELIGENTE. Slider arrastado não escreve em localStorage a cada
       pixel: as gravações são agrupadas e descarregadas no pagehide.
     • BARRAMENTO. Toda mudança emite 'settings' com chave e valor, para qualquer
       sistema reagir sem acoplamento.
     • PORTABILIDADE. Exportar/importar o perfil em JSON, útil para QA e para
       levar a configuração entre máquinas.

   Contrato preservado: new Settings(), .data (mesma referência, mutada no
   lugar), .get(k), .set(k,v), .save(), .buildRows(container, {audio,quality,engine}).
   Ordem do DOM preservada para o cockpit de debug: 1º select = qualidade;
   ranges 0..3 = master, música, efeitos, sensibilidade.
   Adições: accessors por chave, .reset(), .apply(patch), .exportJSON(),
   .importJSON(text), .applyAll(), .onChange(fn), .destroy().
   ========================================================================== */

const KEY = 'nh_settings_v1';
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

/* esquema: tipo, faixa/domínio e padrão — a fonte única de verdade */
const SCHEMA = {
  quality: { def: 'auto', enum: ['auto', 'low', 'med', 'high'] },
  master: { def: 0.9, min: 0, max: 1 },
  music: { def: 0.5, min: 0, max: 1 },
  sfx: { def: 0.9, min: 0, max: 1 },
  sensitivity: { def: 1, min: 0.3, max: 2.5 },
  invertY: { def: false, bool: true },
  reduceMotion: { def: false, bool: true },
  showFps: { def: false, bool: true },
  vignette: { def: true, bool: true },
  grain: { def: true, bool: true },
  colorblind: { def: 'off', enum: ['off', 'protan', 'deutan', 'tritan'] },
  highContrast: { def: false, bool: true },
  subtitles: { def: true, bool: true },
  minimapSize: { def: 184, min: 110, max: 220, int: true },
  gamepadDeadzone: { def: 0.16, min: 0.05, max: 0.35 },
  touchSensitivity: { def: 1, min: 0.4, max: 2.2 }
};
const KEYS = Object.keys(SCHEMA);

const DEFAULTS = {};
for (const k of KEYS) DEFAULTS[k] = SCHEMA[k].def;

const PRESETS = [
  { id: 'perf', label: 'DESEMPENHO', patch: { quality: 'low', grain: false, vignette: true, showFps: true, reduceMotion: false } },
  { id: 'bal', label: 'EQUILÍBRIO', patch: { quality: 'auto', grain: true, vignette: true, showFps: false, reduceMotion: false } },
  { id: 'qual', label: 'QUALIDADE', patch: { quality: 'high', grain: true, vignette: true, showFps: false, reduceMotion: false } },
  { id: 'acc', label: 'ACESSÍVEL', patch: { highContrast: true, reduceMotion: true, subtitles: true, grain: false, showFps: false } }
];

const CB_LABEL = { off: 'Desligado', protan: 'Protanopia', deutan: 'Deuteranopia', tritan: 'Tritanopia' };

const CSS_ID = 'st-extra-css';
const EXTRA_CSS = `
body.reduce-motion *,body.reduce-motion *::before,body.reduce-motion *::after{
  animation-duration:.01ms!important;animation-iteration-count:1!important;transition-duration:.01ms!important}

body.cb-protan{--ok:#4fc3ff;--danger:#ff9d2c;--warn:#ffd76a;--info:#8ab6ff;--mag:#b06bff;--teal:#4fc3ff}
body.cb-deutan{--ok:#4fc3ff;--danger:#ff9e2c;--warn:#ffd76a;--info:#8ab6ff;--mag:#b06bff;--teal:#57c8ff}
body.cb-tritan{--ok:#2fbf7a;--danger:#ff4d6d;--warn:#ff8f4d;--info:#e8d5b5;--mag:#ff3d6e;--teal:#2fbf7a}

body.hc{--text2:#cfe3ee;--line:#2f5f7a;--line2:#4b87a5;--overlay:rgba(3,8,14,.95);--scrim:rgba(2,6,10,.88)}
body.hc .hud-chip,body.hc .panel,body.hc .toast,body.hc #prompt,body.hc #objective{border-width:2px}
body.hc .hud-place span,body.hc .title-foot,body.hc .row label{color:var(--text)}
body.hc .btn{border-width:2px}

.st{display:block}
.st-sec{margin:0 0 4px}
.st-sec>h4{display:flex;align-items:center;gap:8px;margin:14px 0 6px;
  font:700 9.5px/1 var(--disp,"Chakra Petch",sans-serif);letter-spacing:.2em;color:var(--teal,#0fd1b2)}
.st-sec>h4::after{content:"";flex:1;height:1px;background:linear-gradient(90deg,var(--line,#1c3a4d),transparent)}
.st-sec:first-child>h4{margin-top:4px}
.st-presets{display:grid;grid-template-columns:repeat(2,1fr);gap:6px;margin:2px 0 4px}
.st-preset{font:600 10px/1 var(--disp,"Chakra Petch",sans-serif);letter-spacing:.1em;color:var(--text2,#9fb8c8);
  background:rgba(14,34,49,.6);border:1px solid var(--line,#1c3a4d);border-radius:8px;padding:9px 6px;cursor:pointer;transition:.14s}
.st-preset:hover{border-color:var(--cyan,#19e3ff);color:var(--cyan,#19e3ff);box-shadow:0 0 12px rgba(25,227,255,.22)}
.st-preset:active{transform:translateY(1px)}
.st .row output{font-variant-numeric:tabular-nums}
.st-hint{font:400 10px/1.5 var(--body,system-ui);color:var(--text2,#9fb8c8);opacity:.8;margin:2px 6px 0}
.st-foot{display:grid;grid-template-columns:1fr 1fr;gap:6px;margin-top:12px}
.st-foot button{font:600 10px/1 var(--disp,"Chakra Petch",sans-serif);letter-spacing:.1em;color:var(--text2,#9fb8c8);
  background:transparent;border:1px solid var(--line,#1c3a4d);border-radius:8px;padding:9px 6px;cursor:pointer;transition:.14s}
.st-foot button:hover{border-color:var(--amber,#ffb347);color:var(--amber,#ffb347)}
.st select{max-width:150px}
@media (max-width:760px){ .st-presets{grid-template-columns:1fr 1fr} .st select{max-width:130px} }
`;

function injectCSS() {
  if (document.getElementById(CSS_ID)) return;
  const s = document.createElement('style');
  s.id = CSS_ID;
  s.textContent = EXTRA_CSS;
  document.head.appendChild(s);
}

function coerce(key, value) {
  const s = SCHEMA[key];
  if (!s) return undefined;
  if (s.bool) return value === true || value === 'true' || value === 1;
  if (s.enum) return s.enum.indexOf(value) >= 0 ? value : s.def;
  const n = typeof value === 'number' ? value : parseFloat(value);
  if (!Number.isFinite(n)) return s.def;
  const c = clamp(n, s.min, s.max);
  return s.int ? Math.round(c) : c;
}

export class Settings {
  constructor() {
    injectCSS();
    this.data = {};
    for (const k of KEYS) this.data[k] = SCHEMA[k].def;

    try {
      const raw = JSON.parse(localStorage.getItem(KEY) || '{}');
      if (raw && typeof raw === 'object') {
        for (const k of KEYS) if (k in raw) this.data[k] = coerce(k, raw[k]);
      }
    } catch (e) { /* storage indisponível ou corrompido: padrões */ }

    this._ctx = { audio: null, quality: null, engine: null };
    this._bound = [];
    this._listeners = new Set();
    this._saveTimer = 0;
    this._dirty = false;

    /* accessors na instância: Quality lê settings.quality, câmera lê .data */
    for (const k of KEYS) {
      Object.defineProperty(this, k, {
        enumerable: true, configurable: true,
        get: () => this.data[k],
        set: v => this.set(k, v)
      });
    }

    this._onResize = () => this._applyMinimap();
    addEventListener('resize', this._onResize);
    this._onHide = () => this._flush();
    addEventListener('pagehide', this._onHide);
    addEventListener('visibilitychange', () => { if (document.hidden) this._flush(); });

    this._off = events.on('settingsExternal', p => { if (p && p.key) this.set(p.key, p.value); });

    this.applyAll();
  }

  /* ---------------------------------------------------------------------------
     Leitura / escrita
     ------------------------------------------------------------------------ */
  get(k) { return this.data[k]; }

  set(k, v) {
    if (!(k in SCHEMA)) return false;
    const next = coerce(k, v);
    if (next === undefined || this.data[k] === next) return false;
    this.data[k] = next;
    this._apply(k, next);
    this._syncKey(k);
    this._queueSave();
    events.emit('settings', { key: k, value: next, all: this.data });
    for (const fn of this._listeners) { try { fn(k, next, this.data); } catch (e) { /* ouvinte falho não derruba o resto */ } }
    return true;
  }

  apply(patch) {
    if (!patch) return this;
    for (const k in patch) this.set(k, patch[k]);
    return this;
  }

  reset() {
    for (const k of KEYS) this.set(k, SCHEMA[k].def);
    this._syncAll();
    return this;
  }

  onChange(fn) { this._listeners.add(fn); return () => this._listeners.delete(fn); }

  save() { this._queueSave(); return this; }

  _queueSave() {
    this._dirty = true;
    clearTimeout(this._saveTimer);
    this._saveTimer = setTimeout(() => this._flush(), 260);
  }

  _flush() {
    clearTimeout(this._saveTimer);
    if (!this._dirty) return;
    this._dirty = false;
    try { localStorage.setItem(KEY, JSON.stringify(this.data)); } catch (e) { /* modo privado */ }
  }

  exportJSON() { return JSON.stringify(this.data, null, 2); }

  importJSON(text) {
    let raw;
    try { raw = JSON.parse(text); } catch (e) { return false; }
    if (!raw || typeof raw !== 'object') return false;
    let n = 0;
    for (const k of KEYS) if (k in raw && this.set(k, raw[k])) n++;
    this._syncAll();
    return n > 0;
  }

  /* ---------------------------------------------------------------------------
     Efeitos colaterais — o que dá para aplicar agora, aplica agora
     ------------------------------------------------------------------------ */
  applyAll() {
    for (const k of KEYS) this._apply(k, this.data[k]);
    return this;
  }

  _apply(k, v) {
    const body = document.body;
    switch (k) {
      case 'master': if (this._ctx.audio) this._ctx.audio.setVolumes({ master: v }); break;
      case 'music': if (this._ctx.audio) this._ctx.audio.setVolumes({ music: v }); break;
      case 'sfx': if (this._ctx.audio) this._ctx.audio.setVolumes({ sfx: v }); break;
      case 'quality': if (this._ctx.quality) this._ctx.quality.set(v); break;
      case 'showFps': { const el = document.getElementById('fps'); if (el) el.classList.toggle('on', !!v); break; }
      case 'vignette': { const el = document.getElementById('vignette'); if (el) el.style.display = v ? '' : 'none'; break; }
      case 'grain': { const el = document.getElementById('fx-grain'); if (el) el.style.display = v ? '' : 'none'; break; }
      case 'reduceMotion': if (body) body.classList.toggle('reduce-motion', !!v); break;
      case 'highContrast': if (body) body.classList.toggle('hc', !!v); break;
      case 'colorblind':
        if (body) {
          body.classList.remove('cb-protan', 'cb-deutan', 'cb-tritan');
          if (v !== 'off') body.classList.add('cb-' + v);
          body.dataset.cb = v;
        }
        break;
      case 'minimapSize': this._applyMinimap(); break;
      default: break; /* subtitles, gamepadDeadzone, touchSensitivity: consumidos via get()/evento */
    }
  }

  _applyMinimap() {
    const cap = Math.max(120, Math.min(SCHEMA.minimapSize.max, Math.round(innerWidth * 0.34)));
    const px = clamp(Math.round(this.data.minimapSize), SCHEMA.minimapSize.min, cap);
    document.documentElement.style.setProperty('--mm', px + 'px');
  }

  /* ---------------------------------------------------------------------------
     Interface
     ------------------------------------------------------------------------ */
  buildRows(container, ctx) {
    if (!container) return;
    this._ctx = Object.assign(this._ctx, ctx || {});
    this._bound.length = 0;

    const wrap = document.createElement('div');
    wrap.className = 'st';
    container.appendChild(wrap);

    const section = title => {
      const s = document.createElement('div');
      s.className = 'st-sec';
      const h = document.createElement('h4');
      h.textContent = title;
      s.appendChild(h);
      wrap.appendChild(s);
      return s;
    };
    const row = (host, label, input, out, hint) => {
      const r = document.createElement('div');
      r.className = 'row';
      const l = document.createElement('label');
      l.textContent = label;
      r.append(l, input);
      if (out) r.append(out);
      host.appendChild(r);
      if (hint) {
        const p = document.createElement('div');
        p.className = 'st-hint';
        p.textContent = hint;
        host.appendChild(p);
      }
      return input;
    };
    const bind = (key, el, out, fmt) => { this._bound.push({ key, el, out, fmt }); };

    const range = (key, label, host, fmt, step, hint) => {
      const s = SCHEMA[key];
      const i = document.createElement('input');
      i.type = 'range'; i.min = s.min; i.max = s.max; i.step = step;
      i.value = this.data[key];
      i.setAttribute('aria-label', label);
      const o = document.createElement('output');
      o.textContent = fmt(this.data[key]);
      i.addEventListener('input', () => this.set(key, parseFloat(i.value)));
      row(host, label, i, o, hint);
      bind(key, i, o, fmt);
      return i;
    };

    const toggle = (key, label, host, hint) => {
      const t = document.createElement('div');
      t.className = 'toggle' + (this.data[key] ? ' on' : '');
      t.setAttribute('role', 'switch');
      t.setAttribute('aria-checked', String(!!this.data[key]));
      t.setAttribute('aria-label', label);
      t.tabIndex = 0;
      const flip = () => this.set(key, !this.data[key]);
      t.addEventListener('click', flip);
      t.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); flip(); } });
      row(host, label, t, null, hint);
      bind(key, t, null, null);
      return t;
    };

    const select = (key, label, host, options, hint) => {
      const sel = document.createElement('select');
      sel.setAttribute('aria-label', label);
      for (const [v, n] of options) {
        const o = document.createElement('option');
        o.value = v; o.textContent = n;
        sel.appendChild(o);
      }
      sel.value = this.data[key];
      sel.addEventListener('change', () => this.set(key, sel.value));
      row(host, label, sel, null, hint);
      bind(key, sel, null, null);
      return sel;
    };

    /* ---- presets ---- */
    const pre = section('PERFIL RÁPIDO');
    const grid = document.createElement('div');
    grid.className = 'st-presets';
    for (const p of PRESETS) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'st-preset';
      b.textContent = p.label;
      b.addEventListener('click', () => { this.apply(p.patch); this._syncAll(); });
      grid.appendChild(b);
    }
    pre.appendChild(grid);

    /* ---- vídeo (1º select = qualidade; contrato do cockpit) ---- */
    const video = section('VÍDEO');
    select('quality', 'Qualidade gráfica', video,
      [['auto', 'Automática'], ['low', 'Baixa'], ['med', 'Média'], ['high', 'Alta']],
      'Automática mede o tempo de quadro e sobe ou desce o nível sozinha.');
    toggle('vignette', 'Vinheta cinematográfica', video);
    toggle('grain', 'Grão fílmico', video);
    toggle('reduceMotion', 'Reduzir movimento', video, 'Desliga tremor de câmera e animações da interface.');
    toggle('showFps', 'Mostrar FPS', video);

    /* ---- áudio (ranges 0,1,2) ---- */
    const aud = section('ÁUDIO');
    const pct = v => Math.round(v * 100) + '%';
    range('master', 'Volume geral', aud, pct, 0.05);
    range('music', 'Música / rádio', aud, pct, 0.05);
    range('sfx', 'Efeitos', aud, pct, 0.05);

    /* ---- câmera e controles (range 3 = sensibilidade) ---- */
    const cam = section('CÂMERA & CONTROLES');
    range('sensitivity', 'Sensibilidade da câmera', cam, v => v.toFixed(1) + '×', 0.1);
    toggle('invertY', 'Inverter eixo Y', cam);
    range('gamepadDeadzone', 'Zona morta do analógico', cam, v => Math.round(v * 100) + '%', 0.01,
      'Abaixo disso o analógico é ignorado — evita deriva em controle gasto.');
    range('touchSensitivity', 'Sensibilidade do toque', cam, v => v.toFixed(1) + '×', 0.1);

    /* ---- interface ---- */
    const ui = section('INTERFACE');
    range('minimapSize', 'Tamanho do minimapa', ui, v => Math.round(v) + ' px', 2);

    /* ---- acessibilidade ---- */
    const acc = section('ACESSIBILIDADE');
    select('colorblind', 'Modo daltônico', acc,
      Object.keys(CB_LABEL).map(k => [k, CB_LABEL[k]]),
      'Remapeia verde/vermelho para azul/laranja, distinguíveis nos três tipos.');
    toggle('highContrast', 'Alto contraste', acc);
    toggle('subtitles', 'Legendas e textos de diálogo', acc);

    /* ---- rodapé ---- */
    const foot = document.createElement('div');
    foot.className = 'st-foot';
    const reset = document.createElement('button');
    reset.type = 'button'; reset.textContent = 'RESTAURAR PADRÕES';
    reset.addEventListener('click', () => this.reset());
    const copy = document.createElement('button');
    copy.type = 'button'; copy.textContent = 'COPIAR PERFIL';
    copy.addEventListener('click', () => this._copy(copy));
    foot.append(reset, copy);
    wrap.appendChild(foot);

    /* o HUD já existe quando os menus constroem isto: reaplica o que depende dele */
    this.applyAll();
    this._syncAll();
  }

  _copy(btn) {
    const text = this.exportJSON();
    const done = () => {
      const old = btn.textContent;
      btn.textContent = 'COPIADO ✓';
      setTimeout(() => { btn.textContent = old; }, 1500);
    };
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(done, () => this._copyFallback(text, done));
    } else this._copyFallback(text, done);
  }

  _copyFallback(text, done) {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.cssText = 'position:fixed;opacity:0;pointer-events:none';
    document.body.appendChild(ta);
    ta.select();
    try { document.execCommand('copy'); done(); } catch (e) { /* bloqueado */ }
    ta.remove();
  }

  /* ---------------------------------------------------------------------------
     Sincronização da interface com o estado
     ------------------------------------------------------------------------ */
  _syncKey(key) {
    for (const b of this._bound) {
      if (b.key !== key) continue;
      this._syncOne(b);
    }
  }

  _syncAll() { for (const b of this._bound) this._syncOne(b); }

  _syncOne(b) {
    const v = this.data[b.key];
    const el = b.el;
    if (!el || !el.isConnected) return;
    if (el.classList.contains('toggle')) {
      el.classList.toggle('on', !!v);
      el.setAttribute('aria-checked', String(!!v));
    } else if (el.tagName === 'SELECT') {
      if (el.value !== String(v)) el.value = v;
    } else if (el.type === 'range') {
      if (parseFloat(el.value) !== v) el.value = v;
      if (b.out && b.fmt) b.out.textContent = b.fmt(v);
    }
  }

  destroy() {
    this._flush();
    removeEventListener('resize', this._onResize);
    removeEventListener('pagehide', this._onHide);
    if (typeof this._off === 'function') this._off();
    this._listeners.clear();
    this._bound.length = 0;
  }
}