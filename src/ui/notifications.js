/* ============================================================================
   NEON HARBOR — ui/notifications.js
   ----------------------------------------------------------------------------
   A voz da cidade. Tudo que o mundo precisa dizer ao jogador passa por aqui:
   pagamento, testemunha, clima, bloqueio, cerco.

   O que muda em relação à versão anterior:
     • RELÓGIO DE JOGO, NÃO setTimeout. Os avisos expiravam atrás do menu de
       pausa porque o timer continuava correndo. Agora o tempo restante é
       decrementado por um relógio que congela quando o jogo pausa — e a barra
       de progresso mostra exatamente quanto falta.
     • DEDUPLICAÇÃO. Dez mensagens iguais viravam dez caixas empilhadas. Agora
       a repetição incrementa um contador, reinicia o tempo e dá um pulso na
       caixa existente.
     • PRIORIDADE NA PILHA. Quando a pilha enche, quem sai é o aviso menos
       importante mais antigo — um "cerco total" nunca é empurrado para fora
       por um "+$25 encontrado".
     • DISPENSAR DE VERDADE. Clique, Enter, Delete ou o ✕ fecham o aviso. A
       saída colapsa a altura para os vizinhos deslizarem em vez de saltarem.
     • HISTÓRICO. Sino com contador de não lidos abre um registro das últimas
       60 ocorrências, com hora relativa, severidade e cópia por clique.
     • ACESSÍVEL. Região viva separada para leitor de tela (polite/assertive
       conforme a severidade), alvos focáveis, rótulos em português e respeito
       a prefers-reduced-motion.
     • SOM OPCIONAL. Com áudio ligado, cada severidade tem sua assinatura
       sonora, com limite de taxa para não virar metralhadora.

   Contrato preservado: new Notifications(root), push(text, type, dur), #toasts.
   Adições: push(text, opts), attach({audio, game}), update(dt), dismiss(el),
   clear(), toggleLog(v), getHistory(), destroy().
   ========================================================================== */

const CSS_ID = 'nt-extra-css';
const MAX_DESKTOP = 4;
const MAX_MOBILE = 3;
const HISTORY_MAX = 60;
const TICK = 0.1;

const SEVERITY = {
  ok: { icon: '✓', rank: 1, label: 'sucesso', assertive: false, mult: 1 },
  info: { icon: '◈', rank: 0, label: 'informação', assertive: false, mult: 1 },
  warn: { icon: '▲', rank: 2, label: 'atenção', assertive: true, mult: 1.2 },
  danger: { icon: '✕', rank: 3, label: 'crítico', assertive: true, mult: 1.5 }
};
const ALIAS = { success: 'ok', error: 'danger', warning: 'warn', crit: 'danger', critical: 'danger' };

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

const EXTRA_CSS = `
#toasts{align-items:center}
#toasts.paused .toast{opacity:.5;filter:saturate(.6)}
#toasts .toast{position:relative;pointer-events:auto;cursor:pointer;overflow:hidden;max-width:100%;
  padding-right:28px;transition:opacity .28s,transform .28s}
#toasts .toast:focus-visible{outline:2px solid var(--cyan,#19e3ff);outline-offset:2px}
#toasts .toast::before{content:"";position:absolute;left:10px;top:50%;transform:translateY(-50%);
  font-size:11px;line-height:1}
#toasts .toast.ok::before{content:"✓"}
#toasts .toast.warn::before{content:"▲"}
#toasts .toast.danger::before{content:"✕"}
#toasts .toast.info::before{content:"◈"}
#toasts .toast.danger{box-shadow:var(--hud-shadow,0 2px 14px rgba(0,0,0,.55)),0 0 20px rgba(255,71,87,.22)}
#toasts .toast .nt-row{display:flex;align-items:baseline;gap:7px}
#toasts .toast .nt-text{flex:1;min-width:0;word-break:break-word;text-align:left}
#toasts .toast .nt-count{flex:none;font:700 9.5px/1 var(--mono,ui-monospace,monospace);
  padding:3px 6px;border-radius:999px;background:currentColor;color:#050d14;opacity:.9}
#toasts .toast .nt-count[hidden]{display:none}
#toasts .toast .nt-x{position:absolute;right:7px;top:50%;transform:translateY(-50%);
  font-size:10px;line-height:1;opacity:.35;transition:opacity .15s}
#toasts .toast:hover .nt-x,#toasts .toast:focus-visible .nt-x{opacity:.9}
#toasts .toast .nt-bar{position:absolute;left:0;bottom:0;height:2px;width:100%;
  background:currentColor;opacity:.5;transform-origin:left center;transform:scaleX(1);
  transition:transform .12s linear}
#toasts .toast.pulse{animation:nt-pulse .34s var(--ease-out,ease-out)}
@keyframes nt-pulse{0%{transform:scale(1)}40%{transform:scale(1.035)}100%{transform:scale(1)}}
#toasts .toast.out{opacity:0;transform:translateY(-8px);transition:.3s}
#toasts .toast.nt-gone{height:0!important;padding-top:0;padding-bottom:0;margin-top:-6px;
  opacity:0;transform:translateY(-6px);transition:height .26s ease,opacity .2s,transform .26s,padding .26s,margin .26s}

#nt-bell{pointer-events:auto;display:none;align-items:center;gap:6px;margin-top:2px;
  font:600 9.5px/1 var(--disp,"Chakra Petch",sans-serif);letter-spacing:.14em;color:var(--text2,#9fb8c8);
  background:rgba(4,12,19,.8);border:1px solid var(--line,#1c3a4d);border-radius:999px;
  padding:5px 10px;cursor:pointer;transition:.15s;backdrop-filter:blur(4px)}
#nt-bell.on{display:inline-flex}
#nt-bell:hover{border-color:var(--cyan,#19e3ff);color:var(--cyan,#19e3ff)}
#nt-bell b{font:700 9px/1 var(--mono,ui-monospace,monospace);color:#050d14;background:var(--amber,#ffb347);
  border-radius:999px;padding:3px 5px;min-width:16px;text-align:center}
#nt-bell b[hidden]{display:none}

#nt-log{position:absolute;left:50%;transform:translateX(-50%);
  top:calc(168px + env(safe-area-inset-top));width:min(440px,92vw);max-height:min(46vh,380px);
  display:none;flex-direction:column;pointer-events:auto;z-index:4;
  background:linear-gradient(165deg,rgba(14,34,49,.97),rgba(8,20,32,.98));
  border:1px solid var(--line2,#28536b);border-radius:14px;overflow:hidden;
  box-shadow:0 16px 50px rgba(0,0,0,.6),0 0 26px rgba(14,58,70,.4);backdrop-filter:blur(10px)}
#nt-log.on{display:flex}
#nt-log::before{content:"";position:absolute;inset:0 0 auto 0;height:2px;
  background:linear-gradient(90deg,transparent,var(--cyan,#19e3ff),var(--mag,#ff2e88),transparent)}
#nt-log .nt-head{display:flex;align-items:center;gap:8px;padding:11px 12px 9px;border-bottom:1px solid var(--line,#1c3a4d)}
#nt-log .nt-head b{flex:1;font:700 10.5px/1 var(--disp,"Chakra Petch",sans-serif);letter-spacing:.18em;color:var(--sand,#e8d5b5)}
#nt-log .nt-head button{font:600 9.5px/1 var(--disp,"Chakra Petch",sans-serif);letter-spacing:.1em;
  color:var(--text2,#9fb8c8);background:transparent;border:1px solid var(--line,#1c3a4d);
  border-radius:7px;padding:6px 9px;cursor:pointer;transition:.14s}
#nt-log .nt-head button:hover{border-color:var(--cyan,#19e3ff);color:var(--cyan,#19e3ff)}
#nt-log .nt-body{overflow-y:auto;padding:7px}
#nt-log .nt-body::-webkit-scrollbar{width:9px}
#nt-log .nt-body::-webkit-scrollbar-track{background:var(--bg2,#081420);border-radius:6px}
#nt-log .nt-body::-webkit-scrollbar-thumb{background:var(--line2,#28536b);border-radius:6px;border:2px solid var(--bg2,#081420)}
#nt-log .nt-body::-webkit-scrollbar-thumb:hover{background:linear-gradient(180deg,var(--cyan,#19e3ff),var(--mag,#ff2e88))}
#nt-log .nt-body{scrollbar-width:thin;scrollbar-color:var(--line2,#28536b) var(--bg2,#081420)}
#nt-log .nt-item{display:flex;gap:8px;align-items:baseline;padding:7px 8px;border-radius:8px;
  border-left:2px solid var(--line,#1c3a4d);cursor:pointer;transition:background .14s}
#nt-log .nt-item+.nt-item{margin-top:3px}
#nt-log .nt-item:hover{background:rgba(18,48,68,.6)}
#nt-log .nt-item.ok{border-left-color:var(--ok,#3ddc84)}
#nt-log .nt-item.warn{border-left-color:var(--warn,#ffb347)}
#nt-log .nt-item.danger{border-left-color:var(--danger,#ff4757)}
#nt-log .nt-item.info{border-left-color:var(--info,#19e3ff)}
#nt-log .nt-item time{flex:none;font:500 9px/1.5 var(--mono,ui-monospace,monospace);color:#4d6b7d;min-width:46px}
#nt-log .nt-item span{flex:1;font:400 11.5px/1.5 var(--body,system-ui);color:var(--text2,#9fb8c8);word-break:break-word}
#nt-log .nt-item.ok span{color:#9be8bd}
#nt-log .nt-item.warn span{color:#ffd39a}
#nt-log .nt-item.danger span{color:#ffb3ba}
#nt-log .nt-item em{flex:none;font:700 9px/1.5 var(--mono,ui-monospace,monospace);font-style:normal;color:var(--sand,#e8d5b5)}
#nt-log .nt-empty{padding:22px 12px;text-align:center;font:400 11.5px/1.6 var(--body,system-ui);color:var(--text2,#9fb8c8)}
#nt-log .nt-foot{padding:7px 12px 9px;border-top:1px solid var(--line,#1c3a4d);
  font:500 9px/1.4 var(--mono,ui-monospace,monospace);letter-spacing:.06em;color:#4d6b7d;text-align:center}

.nt-sr{position:absolute;width:1px;height:1px;margin:-1px;padding:0;overflow:hidden;
  clip:rect(0 0 0 0);clip-path:inset(50%);white-space:nowrap;border:0}

@media (max-width:760px){
  #nt-log{top:calc(300px + env(safe-area-inset-top));width:94vw;max-height:min(40vh,320px)}
  #toasts .toast{font-size:11.5px;padding-right:26px}
  #nt-bell{font-size:9px;padding:4px 9px}
}
@media (prefers-reduced-motion:reduce){
  #toasts .toast.pulse{animation:none}
  #toasts .toast .nt-bar{transition:none}
  #toasts .toast.nt-gone{transition:opacity .12s}
}
`;

function injectCSS() {
  if (document.getElementById(CSS_ID)) return;
  const s = document.createElement('style');
  s.id = CSS_ID;
  s.textContent = EXTRA_CSS;
  document.head.appendChild(s);
}

function ago(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 5) return 'agora';
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}min`;
  return `${Math.floor(m / 60)}h`;
}

export class Notifications {
  constructor(root, opts) {
    injectCSS();
    this.root = root;
    this._audio = (opts && opts.audio) || null;
    this._game = (opts && opts.game) || null;
    this._maxOverride = opts && opts.max ? clamp(opts.max | 0, 1, 8) : 0;

    this.el = document.createElement('div');
    this.el.id = 'toasts';
    this.el.setAttribute('role', 'region');
    this.el.setAttribute('aria-label', 'Avisos da cidade');
    root.appendChild(this.el);

    /* regiões vivas separadas: a pilha visual não é anunciada em dobro */
    this._srPolite = document.createElement('div');
    this._srPolite.className = 'nt-sr';
    this._srPolite.setAttribute('aria-live', 'polite');
    this._srPolite.setAttribute('aria-atomic', 'true');
    this._srAssert = document.createElement('div');
    this._srAssert.className = 'nt-sr';
    this._srAssert.setAttribute('aria-live', 'assertive');
    this._srAssert.setAttribute('aria-atomic', 'true');
    root.appendChild(this._srPolite);
    root.appendChild(this._srAssert);

    this.bell = document.createElement('button');
    this.bell.id = 'nt-bell';
    this.bell.type = 'button';
    this.bell.setAttribute('aria-label', 'Abrir histórico de avisos');
    this.bell.innerHTML = '🔔 HISTÓRICO <b hidden>0</b>';
    this.bell.addEventListener('click', () => this.toggleLog());
    this.el.appendChild(this.bell);

    this.log = document.createElement('div');
    this.log.id = 'nt-log';
    this.log.setAttribute('role', 'dialog');
    this.log.setAttribute('aria-label', 'Histórico de avisos');
    this.log.innerHTML = `
      <div class="nt-head"><b>HISTÓRICO DA CIDADE</b>
        <button type="button" data-a="clear">Limpar</button>
        <button type="button" data-a="close">Fechar</button></div>
      <div class="nt-body"></div>
      <div class="nt-foot">clique num aviso para copiar</div>`;
    root.appendChild(this.log);
    this._logBody = this.log.querySelector('.nt-body');
    this.log.querySelector('.nt-head').addEventListener('click', e => {
      const b = e.target.closest('[data-a]');
      if (!b) return;
      if (b.dataset.a === 'close') this.toggleLog(false);
      else { this._history.length = 0; this._unread = 0; this._syncBell(); this._renderLog(); }
    });
    this._logBody.addEventListener('click', e => {
      const row = e.target.closest('.nt-item');
      if (row) this._copy(row.dataset.text || '');
    });

    this._active = [];
    this._history = [];
    this._unread = 0;
    this._logOpen = false;
    this._lastStep = performance.now();
    this._lastExternal = 0;
    this._soundAt = 0;
    this._paused = false;
    this._logRefresh = 0;
    this._destroyed = false;

    this._onKey = e => {
      if (e.key === 'Escape' && this._logOpen) { e.preventDefault(); this.toggleLog(false); }
    };
    addEventListener('keydown', this._onKey);

    /* relógio de reserva: assume quando o loop do jogo não chama update() */
    this._timer = setInterval(() => {
      if (this._destroyed) return;
      const now = performance.now();
      if (now - this._lastExternal < 260) { this._lastStep = now; return; }
      const dt = Math.min((now - this._lastStep) / 1000, 0.4);
      this._lastStep = now;
      this._step(dt);
    }, 100);

    this._renderLog();
    this._syncBell();
  }

  /* ---------------------------------------------------------------------------
     Ligações opcionais
     ------------------------------------------------------------------------ */
  attach(refs) {
    if (!refs) return this;
    if (refs.audio) this._audio = refs.audio;
    if (refs.game) this._game = refs.game;
    return this;
  }

  get maxVisible() {
    if (this._maxOverride) return this._maxOverride;
    return matchMedia('(max-width:760px)').matches ? MAX_MOBILE : MAX_DESKTOP;
  }

  /* ---------------------------------------------------------------------------
     Publicar
     ------------------------------------------------------------------------ */
  push(text, type = 'info', dur = 4000) {
    if (this._destroyed || text === undefined || text === null) return null;
    let o = {};
    if (type && typeof type === 'object') o = type;
    else o.type = type;
    if (typeof o.dur !== 'number') o.dur = typeof dur === 'number' ? dur : 4000;

    const raw = String(o.type || 'info').toLowerCase();
    const kind = SEVERITY[raw] ? raw : (ALIAS[raw] || 'info');
    const sev = SEVERITY[kind];
    const body = String(text);
    const key = o.key || body;
    const total = Math.max(600, o.dur * sev.mult);

    /* repetição: conta, reinicia o tempo e pulsa em vez de empilhar */
    const existing = this._active.find(a => a.key === key);
    if (existing) {
      existing.count++;
      existing.left = total;
      existing.total = total;
      existing.at = Date.now();
      existing.countEl.hidden = false;
      existing.countEl.textContent = '×' + existing.count;
      existing.el.classList.remove('pulse');
      void existing.el.offsetWidth;
      existing.el.classList.add('pulse');
      const h = this._history.find(x => x.key === key);
      if (h) { h.count = existing.count; h.at = existing.at; }
      if (this._logOpen) this._renderLog();
      this._announce(body, sev.assertive);
      return existing.el;
    }

    const el = document.createElement('div');
    el.className = 'toast ' + kind;
    el.tabIndex = 0;
    el.setAttribute('role', 'button');
    el.setAttribute('aria-label', `${sev.label}: ${body}. Enter para dispensar.`);
    el.innerHTML = `<div class="nt-row"><span class="nt-text"></span><span class="nt-count" hidden>×2</span></div>
      <span class="nt-x" aria-hidden="true">✕</span><i class="nt-bar"></i>`;
    el.querySelector('.nt-text').textContent = body;

    const item = {
      el, key, kind, rank: sev.rank, count: 1,
      left: total, total, at: Date.now(),
      bar: el.querySelector('.nt-bar'),
      countEl: el.querySelector('.nt-count'),
      dead: false
    };

    const close = ev => { if (ev) ev.stopPropagation(); this.dismiss(el); };
    el.addEventListener('click', close);
    el.addEventListener('keydown', ev => {
      if (ev.key === 'Enter' || ev.key === ' ' || ev.key === 'Delete' || ev.key === 'Backspace') {
        ev.preventDefault(); close();
      }
    });

    this.el.insertBefore(el, this.bell);
    this._active.push(item);

    /* registro permanente */
    this._history.unshift({ key, kind, text: body, at: item.at, count: 1 });
    if (this._history.length > HISTORY_MAX) this._history.length = HISTORY_MAX;
    if (!this._logOpen) this._unread++;
    this._syncBell();
    if (this._logOpen) this._renderLog();

    this._announce(body, sev.assertive);
    this._cue(kind);
    this._enforceCap();
    return el;
  }

  /* ---------------------------------------------------------------------------
     Pilha
     ------------------------------------------------------------------------ */
  _enforceCap() {
    const max = this.maxVisible;
    while (this._active.length > max) {
      let worst = 0;
      for (let i = 1; i < this._active.length; i++) {
        const a = this._active[i], b = this._active[worst];
        if (a.rank < b.rank || (a.rank === b.rank && a.at < b.at)) worst = i;
      }
      this._remove(this._active[worst], false);
    }
  }

  dismiss(el) {
    const item = this._active.find(a => a.el === el);
    if (item) this._remove(item, true);
    return this;
  }

  clear() {
    for (let i = this._active.length - 1; i >= 0; i--) this._remove(this._active[i], true);
    return this;
  }

  _remove(item, focusNext) {
    if (!item || item.dead) return;
    item.dead = true;
    const i = this._active.indexOf(item);
    if (i >= 0) this._active.splice(i, 1);

    const el = item.el;
    const hadFocus = document.activeElement === el;
    el.style.height = el.offsetHeight + 'px';
    el.classList.add('out');
    void el.offsetWidth;
    el.classList.add('nt-gone');
    setTimeout(() => el.remove(), 320);

    if (focusNext && hadFocus) {
      const next = this._active[this._active.length - 1];
      if (next) next.el.focus({ preventScroll: true });
      else if (this.bell.classList.contains('on')) this.bell.focus({ preventScroll: true });
    }
  }

  /* ---------------------------------------------------------------------------
     Relógio
     ------------------------------------------------------------------------ */
  update(dt) {
    this._lastExternal = performance.now();
    this._lastStep = this._lastExternal;
    this._step(clamp(dt || 0.016, 0, 0.25));
    return this;
  }

  _step(dt) {
    const paused = !!(this._game && this._game.state && this._game.state !== 'playing' && this._game.state !== 'title');
    if (paused !== this._paused) {
      this._paused = paused;
      this.el.classList.toggle('paused', paused);
    }

    if (!paused) {
      for (let i = this._active.length - 1; i >= 0; i--) {
        const a = this._active[i];
        a.left -= dt * 1000;
        if (a.left <= 0) { this._remove(a, false); continue; }
        a.bar.style.transform = `scaleX(${(a.left / a.total).toFixed(3)})`;
      }
    }

    if (this._logOpen) {
      this._logRefresh += dt;
      if (this._logRefresh > 1) { this._logRefresh = 0; this._renderLog(); }
    }
  }

  /* ---------------------------------------------------------------------------
     Histórico
     ------------------------------------------------------------------------ */
  toggleLog(v) {
    this._logOpen = v === undefined ? !this._logOpen : !!v;
    this.log.classList.toggle('on', this._logOpen);
    this.bell.setAttribute('aria-expanded', String(this._logOpen));
    if (this._logOpen) {
      this._unread = 0;
      this._logRefresh = 0;
      this._renderLog();
      this._syncBell();
      const first = this._logBody.querySelector('.nt-item');
      if (first) first.focus?.({ preventScroll: true });
    }
    return this._logOpen;
  }

  getHistory() { return this._history.slice(); }

  _syncBell() {
    const has = this._history.length > 0;
    this.bell.classList.toggle('on', has);
    const badge = this.bell.querySelector('b');
    badge.hidden = this._unread === 0;
    badge.textContent = this._unread > 99 ? '99+' : String(this._unread);
    this.bell.setAttribute('aria-label',
      this._unread > 0 ? `Abrir histórico de avisos, ${this._unread} não lidos` : 'Abrir histórico de avisos');
  }

  _renderLog() {
    if (!this._history.length) {
      this._logBody.innerHTML = '<div class="nt-empty">Nada aconteceu ainda.<br>A cidade está quieta — por enquanto.</div>';
      return;
    }
    const now = Date.now();
    const frag = document.createDocumentFragment();
    for (const h of this._history) {
      const row = document.createElement('div');
      row.className = 'nt-item ' + h.kind;
      row.dataset.text = h.text;
      row.title = 'Clique para copiar';
      const t = document.createElement('time');
      t.textContent = ago(now - h.at);
      const s = document.createElement('span');
      s.textContent = h.text;
      row.append(t, s);
      if (h.count > 1) {
        const em = document.createElement('em');
        em.textContent = '×' + h.count;
        row.appendChild(em);
      }
      frag.appendChild(row);
    }
    this._logBody.textContent = '';
    this._logBody.appendChild(frag);
  }

  _copy(text) {
    if (!text) return;
    const done = () => {
      const foot = this.log.querySelector('.nt-foot');
      foot.textContent = 'copiado ✓';
      clearTimeout(this._copyTimer);
      this._copyTimer = setTimeout(() => { foot.textContent = 'clique num aviso para copiar'; }, 1400);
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
    try { document.execCommand('copy'); done(); } catch (e) { /* área de transferência bloqueada */ }
    ta.remove();
  }

  /* ---------------------------------------------------------------------------
     Feedback
     ------------------------------------------------------------------------ */
  _announce(text, assertive) {
    const node = assertive ? this._srAssert : this._srPolite;
    node.textContent = '';
    requestAnimationFrame(() => { if (!this._destroyed) node.textContent = text; });
  }

  _cue(kind) {
    const a = this._audio;
    if (!a || typeof a.ui !== 'function') return;
    const now = performance.now();
    if (now - this._soundAt < 130) return;
    this._soundAt = now;
    if (kind === 'ok' && typeof a.pickup === 'function') a.pickup();
    else if (kind === 'danger' && typeof a.crash === 'function') a.crash(0.06);
    else a.ui();
  }

  destroy() {
    this._destroyed = true;
    clearInterval(this._timer);
    clearTimeout(this._copyTimer);
    removeEventListener('keydown', this._onKey);
    for (const a of this._active) a.el.remove();
    this._active.length = 0;
    this.el.remove();
    this.log.remove();
    this._srPolite.remove();
    this._srAssert.remove();
  }
}