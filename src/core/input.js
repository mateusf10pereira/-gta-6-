import { events } from './events.js';

/* ============================================================================
   NEON HARBOR — core/input.js
   ----------------------------------------------------------------------------
   Teclado, mouse, gamepad e toque alimentando o mesmo estado. Um único lugar
   decide o que o jogador está pedindo, não importa com o que esteja jogando.

   Correções estruturais desta versão:
     • AÇÕES FANTASMA DEPOIS DA PAUSA. O update do jogo retorna cedo quando não
       está jogando, e endFrame() nunca roda — então cada tecla apertada durante
       a pausa ficava em `pressed` para sempre. Ao voltar, um E velho entrava no
       carro sozinho. Agora `enabled = false` libera tudo e limpa as bordas.
     • POINTER LOCK SEM TRATAMENTO DE ERRO. requestPointerLock() rejeita quando
       chamado logo depois de sair (o navegador impõe espera) e a rejeição caía
       no console como promessa não tratada. Agora há try/catch, catch de
       promessa, escuta de pointerlockerror e uma nova tentativa agendada.
     • F1 ABRIA A AJUDA DO NAVEGADOR. A tecla de controles do jogo não era
       prevenida. Agora F1 e Tab são interceptados durante o jogo.
     • GAMEPAD SÓ NO ÍNDICE 0. Se o controle aparecesse como índice 1, nada
       funcionava. Agora procura o primeiro conectado e avisa quando entra ou sai.

   O que passa a existir:
     • ZONA MORTA RADIAL COM CURVA. A antiga cortava por eixo, o que dava
       resposta quadrada e deriva na diagonal. Agora corta pelo raio, reescala e
       aplica expoente — preciso no centro, total na borda, e configurável.
     • DETECÇÃO HÍBRIDA. Notebook com tela sensível não é obrigado a mostrar
       joystick: o modo troca conforme o dispositivo que o jogador realmente usa.
     • ESTADO DE MOUSE. Botões pressionados viram estado consultável, com mira e
       disparo prontos para o combate, em vez de só um evento de clique.
     • ZERO ALOCAÇÃO. move e look devolvem objetos reutilizados: nada de lixo por
       substep numa cena que roda a física quatro vezes por quadro.
     • LIBERAÇÃO TOTAL. Perder foco, esconder a aba ou desligar solta teclas,
       botões, gatilhos e o toque — nada de acelerador preso.
     • DESCARTE LIMPO. dispose() remove todas as escutas.

   Contrato preservado: new Input(canvas), .keys, .pressed, .touch, .pad, .locked,
   .enabled, .isTouch, .onPause, pollPad(), consume(action), getters move/look/
   throttle/brake/steer/sprint/handbrake, endFrame().
   Adições: attach({settings}), .mouse, getters aim/fire, consume('view'|'map'),
   requestLock(), exitLock(), releaseAll(), dispose().
   ========================================================================== */

const PREVENT = new Set(['Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'F1', 'Tab']);
const ACTIONS = {
  enter: ['KeyE', 'Pad_enter'],
  jump: ['Space', 'Pad_jump'],
  horn: ['KeyH', 'Pad_horn'],
  radio: ['KeyR', 'Pad_radio'],
  help: ['F1'],
  hb: ['Space', 'Pad_hb'],
  view: ['KeyV', 'Pad_view'],
  map: ['KeyM', 'Pad_map'],
  nitro: ['KeyN', 'Pad_nitro']
};

/* botões do gamepad padrão → ação; 6 e 7 são gatilhos analógicos */
const PAD_BUTTONS = {
  0: 'jump', 1: 'hb', 2: 'enter', 3: 'horn',
  4: 'view', 5: 'sprint', 8: 'map', 9: 'pause', 10: 'nitro'
};

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

export class Input {
  constructor(canvas, opts) {
    this.canvas = canvas;
    const o = opts || {};
    this._settings = o.settings || null;

    this.keys = new Set();
    this.pressed = new Set();
    this.mouse = new Set();

    this.lookDX = 0;
    this.lookDY = 0;

    this.touch = {
      mx: 0, my: 0, ldx: 0, ldy: 0,
      gas: false, brake: false, jump: false, enter: false,
      sprint: false, hb: false, horn: false, nitro: false
    };
    this.pad = { mx: 0, my: 0, lx: 0, ly: 0, gas: 0, brake: 0, btn: {}, sprintHeld: false, hbHeld: false, aimHeld: false, index: -1, id: '' };

    this.locked = false;
    this._enabled = false;
    this.onPause = null;
    this.device = 'keyboard';
    this.lockFailed = false;

    /* detecção híbrida: começa pelo ponteiro principal e corrige no uso real */
    this.isTouch = matchMedia('(pointer:coarse)').matches;
    this._touchSeen = false;
    this._mouseSeen = false;

    this._moveOut = { x: 0, y: 0 };
    this._lookOut = { dx: 0, dy: 0 };
    this._lockRetryTimer = 0;
    this._lastExit = 0;
    this._disposed = false;
    this._offs = [];

    const on = (target, type, fn, opt) => {
      target.addEventListener(type, fn, opt);
      this._offs.push(() => target.removeEventListener(type, fn, opt));
    };

    on(window, 'keydown', e => {
      if (e.repeat) return;
      const k = e.code;
      if (k === 'Escape') { this.onPause?.(); return; }
      if (this._enabled && PREVENT.has(k)) e.preventDefault();
      this.keys.add(k);
      this.pressed.add(k);
      this._markDevice('keyboard');
    });

    on(window, 'keyup', e => { this.keys.delete(e.code); });

    on(window, 'blur', () => this.releaseAll());
    on(document, 'visibilitychange', () => { if (document.hidden) this.releaseAll(); });

    on(canvas, 'click', () => { if (this._enabled && !this.isTouch && !this.locked) this.requestLock(); });

    on(document, 'pointerlockchange', () => {
      this.locked = document.pointerLockElement === canvas;
      if (this.locked) { this.lockFailed = false; return; }
      this._lastExit = performance.now();
      if (this._enabled && !this.isTouch) this.onPause?.();
    });

    on(document, 'pointerlockerror', () => { this.lockFailed = true; this._scheduleLockRetry(); });

    on(window, 'mousemove', e => {
      if (this.locked) {
        this.lookDX += e.movementX;
        this.lookDY += e.movementY;
        this._markDevice('mouse');
      }
    });

    on(window, 'mousedown', e => {
      if (!this.locked) return;
      const code = 'Mouse' + e.button;
      this.mouse.add(code);
      this.pressed.add(code);
    });
    on(window, 'mouseup', e => { this.mouse.delete('Mouse' + e.button); });
    on(canvas, 'contextmenu', e => { if (this.locked || this._enabled) e.preventDefault(); });

    /* primeiro toque real liga a interface de toque, mesmo em híbrido */
    on(window, 'touchstart', () => {
      this._touchSeen = true;
      if (!this.isTouch) { this.isTouch = true; events.emit('inputDevice', { device: 'touch' }); }
      this._markDevice('touch');
    }, { passive: true });

    on(window, 'gamepadconnected', e => {
      this.pad.id = (e.gamepad && e.gamepad.id) || 'gamepad';
      events.emit('gamepad', { connected: true, id: this.pad.id });
      events.emit('notify', { text: '🎮 Controle conectado.', type: 'info' });
    });
    on(window, 'gamepaddisconnected', () => {
      this.pad.index = -1;
      this.pad.mx = this.pad.my = this.pad.lx = this.pad.ly = 0;
      this.pad.gas = this.pad.brake = 0;
      this.pad.sprintHeld = this.pad.hbHeld = this.pad.aimHeld = false;
      this.pad.btn = {};
      events.emit('gamepad', { connected: false });
      events.emit('notify', { text: '🎮 Controle desconectado.', type: 'warn' });
    });
  }

  /* `enabled` como porta: desligar libera tudo e mata as bordas pendentes */
  get enabled() { return this._enabled; }
  set enabled(v) {
    const next = !!v;
    if (next === this._enabled) return;
    this._enabled = next;
    if (!next) { this.releaseAll(); this.pressed.clear(); }
  }

  attach(refs) {
    if (refs && refs.settings) this._settings = refs.settings;
    return this;
  }

  _cfg(key, fallback) {
    const s = this._settings;
    if (s && typeof s.get === 'function') {
      const v = s.get(key);
      if (typeof v === 'number' && Number.isFinite(v)) return v;
    }
    return fallback;
  }

  _markDevice(d) {
    if (this.device === d) return;
    this.device = d;
    events.emit('inputDevice', { device: d });
  }

  /* ---------------------------------------------------------------------------
     Pointer lock
     ------------------------------------------------------------------------ */
  requestLock() {
    if (this.isTouch || !this._enabled || this.locked || this._disposed) return;
    const el = this.canvas;
    if (!el || typeof el.requestPointerLock !== 'function') return;
    /* o navegador impõe espera depois de sair: respeita antes de tentar */
    const wait = 1100 - (performance.now() - this._lastExit);
    if (wait > 0) { this._scheduleLockRetry(wait); return; }
    this._attemptLock(true);
  }

  _attemptLock(allowRaw) {
    const el = this.canvas;
    try {
      const p = allowRaw ? el.requestPointerLock({ unadjustedMovement: true }) : el.requestPointerLock();
      if (p && typeof p.catch === 'function') {
        p.catch(() => {
          if (allowRaw) this._attemptLock(false);
          else { this.lockFailed = true; this._scheduleLockRetry(); }
        });
      }
    } catch (err) {
      if (allowRaw) { this._attemptLock(false); return; }
      this.lockFailed = true;
      this._scheduleLockRetry();
    }
  }

  _scheduleLockRetry(delay = 1100) {
    clearTimeout(this._lockRetryTimer);
    this._lockRetryTimer = setTimeout(() => {
      this._lockRetryTimer = 0;
      if (this._disposed || !this._enabled || this.locked || this.isTouch) return;
      this._lastExit = 0;
      this._attemptLock(false);
    }, Math.max(120, delay));
  }

  exitLock() {
    clearTimeout(this._lockRetryTimer);
    this._lockRetryTimer = 0;
    if (document.pointerLockElement) document.exitPointerLock?.();
  }

  /* ---------------------------------------------------------------------------
     Gamepad
     ------------------------------------------------------------------------ */
  pollPad() {
    const pads = navigator.getGamepads ? navigator.getGamepads() : null;
    let gp = null, index = -1;
    if (pads) {
      for (let i = 0; i < pads.length; i++) {
        if (pads[i] && pads[i].connected) { gp = pads[i]; index = i; break; }
      }
    }
    this.pad.index = index;
    if (!gp) {
      this.pad.mx = this.pad.my = this.pad.lx = this.pad.ly = 0;
      this.pad.gas = this.pad.brake = 0;
      this.pad.sprintHeld = this.pad.hbHeld = this.pad.aimHeld = false;
      return;
    }

    const dz = clamp(this._cfg('gamepadDeadzone', 0.16), 0.02, 0.45);
    const stick = (ax, ay) => {
      const x = gp.axes[ax] || 0, y = gp.axes[ay] || 0;
      const m = Math.hypot(x, y);
      if (m < dz) return [0, 0];
      const scaled = clamp((m - dz) / (1 - dz), 0, 1);
      const k = Math.pow(scaled, 1.6);          /* preciso no centro, pleno na borda */
      return [(x / m) * k, (y / m) * k];
    };

    const [lx, ly] = stick(0, 1);
    const [rx, ry] = stick(2, 3);
    this.pad.mx = lx; this.pad.my = -ly;
    this.pad.lx = rx; this.pad.ly = ry;

    const trig = v => { const n = v || 0; return n < 0.05 ? 0 : clamp((n - 0.05) / 0.95, 0, 1); };
    this.pad.gas = trig(gp.buttons[7]?.value);
    this.pad.brake = trig(gp.buttons[6]?.value);

    if (Math.abs(lx) + Math.abs(ly) + Math.abs(rx) + Math.abs(ry) > 0.08 || this.pad.gas > 0.1) this._markDevice('gamepad');

    for (const i in PAD_BUTTONS) {
      const action = PAD_BUTTONS[i];
      const now = !!gp.buttons[i]?.pressed;
      const was = this.pad.btn[i];
      if (now && !was) {
        if (action === 'pause') this.onPause?.();
        else {
          this.pressed.add('Pad_' + action);
          /* espelha a tecla que os sistemas já consultam por estado */
          if (action === 'view') this._pulseKey('KeyV');
          if (action === 'nitro') this.keys.add('KeyN');
        }
      }
      if (!now && was && action === 'nitro') this.keys.delete('KeyN');
      this.pad.btn[i] = now;
    }
    this.pad.sprintHeld = !!gp.buttons[5]?.pressed;
    this.pad.hbHeld = !!gp.buttons[1]?.pressed;
    this.pad.aimHeld = !!gp.buttons[6]?.pressed;
  }

  _pulseKey(code) {
    this.keys.add(code);
    setTimeout(() => this.keys.delete(code), 90);
  }

  /* ---------------------------------------------------------------------------
     Consulta
     ------------------------------------------------------------------------ */
  consume(action) {
    const codes = ACTIONS[action];
    if (codes) {
      for (const c of codes) {
        if (this.pressed.has(c)) { this.pressed.delete(c); return true; }
      }
    }
    if (this.touch[action]) { this.touch[action] = false; return true; }
    return false;
  }

  get move() {
    let x = (this.keys.has('KeyD') || this.keys.has('ArrowRight') ? 1 : 0) - (this.keys.has('KeyA') || this.keys.has('ArrowLeft') ? 1 : 0);
    let y = (this.keys.has('KeyW') || this.keys.has('ArrowUp') ? 1 : 0) - (this.keys.has('KeyS') || this.keys.has('ArrowDown') ? 1 : 0);
    x += this.pad.mx + this.touch.mx;
    y += this.pad.my + this.touch.my;
    const l = Math.hypot(x, y);
    if (l > 1) { x /= l; y /= l; }
    this._moveOut.x = x; this._moveOut.y = y;
    return this._moveOut;
  }

  get look() {
    const k = this._cfg('touchSensitivity', 1);
    const dx = this.lookDX + this.touch.ldx * k + this.pad.lx * 14;
    const dy = this.lookDY + this.touch.ldy * k + this.pad.ly * 10;
    this.lookDX = this.lookDY = this.touch.ldx = this.touch.ldy = 0;
    this._lookOut.dx = dx; this._lookOut.dy = dy;
    return this._lookOut;
  }

  get throttle() {
    return Math.max(this.keys.has('KeyW') || this.keys.has('ArrowUp') ? 1 : 0, this.pad.gas, this.touch.gas ? 1 : 0);
  }

  get brake() {
    return Math.max(this.keys.has('KeyS') || this.keys.has('ArrowDown') ? 1 : 0, this.pad.brake, this.touch.brake ? 1 : 0);
  }

  get steer() {
    const kb = (this.keys.has('KeyD') || this.keys.has('ArrowRight') ? 1 : 0) - (this.keys.has('KeyA') || this.keys.has('ArrowLeft') ? 1 : 0);
    return clamp(kb + this.pad.mx + this.touch.mx, -1, 1);
  }

  get sprint() {
    return this.keys.has('ShiftLeft') || this.keys.has('ShiftRight') || this.pad.sprintHeld || this.touch.sprint;
  }

  get handbrake() {
    return this.keys.has('Space') || this.pad.hbHeld || this.touch.hb;
  }

  /* prontos para o combate: o jogo decide quando faz sentido */
  get aim() { return this.mouse.has('Mouse2') || this.pad.aimHeld; }
  get fire() { return this.mouse.has('Mouse0') || this.pad.gas > 0.5; }

  /* ---------------------------------------------------------------------------
     Liberação e descarte
     ------------------------------------------------------------------------ */
  releaseAll() {
    this.keys.clear();
    this.mouse.clear();
    this.lookDX = this.lookDY = 0;
    const t = this.touch;
    t.mx = t.my = t.ldx = t.ldy = 0;
    t.gas = t.brake = t.jump = t.enter = t.sprint = t.hb = t.horn = t.nitro = false;
    this.pad.mx = this.pad.my = this.pad.lx = this.pad.ly = 0;
    this.pad.gas = this.pad.brake = 0;
    this.pad.sprintHeld = this.pad.hbHeld = this.pad.aimHeld = false;
  }

  endFrame() { this.pressed.clear(); }

  dispose() {
    this._disposed = true;
    clearTimeout(this._lockRetryTimer);
    this.exitLock();
    this.releaseAll();
    this.pressed.clear();
    for (const off of this._offs) { try { off(); } catch (e) { /* já removido */ } }
    this._offs.length = 0;
    this.onPause = null;
  }
}