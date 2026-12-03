/* ============================================================================
   NEON HARBOR — ui/touch.js
   ----------------------------------------------------------------------------
   A camada de controle para quem joga com o polegar. Não é um joystick e dois
   botões: é paridade real com o teclado, dentro do espaço de uma tela.

   Correções estruturais desta versão:
     • O JOYSTICK APARECIA NO LUGAR ERRADO. A base era posicionada com
       clientY puro dentro de uma zona que começa a 48% da altura — o anel
       nascia meia tela abaixo do dedo. Agora tudo é convertido para
       coordenadas locais da zona e limitado para nunca sair dela.
     • A ZONA DE CÂMERA ENGOLIA O HUD. #touch era appended depois do #hud, então
       o look-zone (top:0, right:0) cobria mapa, som e pausa: no celular esses
       botões eram inacançáveis. Agora a camada de toque fica abaixo do HUD na
       pilha, a zona de olhar começa abaixo da barra superior, e menus/mapa
       desligam o toque por completo.
     • setMode DEIXAVA BURACOS. gas/brake eram escondidos com visibility, então
       a pé sobravam dois slots invisíveis na grade. Agora o pad é reconstruído
       por contexto, com posição pensada para o polegar.

   O que passa a existir:
     • PARIDADE DE AÇÕES. A pé: pular, correr, agachar, rolar, entrar. No carro:
       acelerar, frear, deriva, buzina, sair. Na água os rótulos mudam. Nitro
       aparece só quando o carro tem o upgrade instalado.
     • MULTITOQUE DE VERDADE. Joystick, câmera e botão funcionam ao mesmo tempo,
       cada um com seu pointerId e captura própria.
     • PINÇA E TOQUE DUPLO. Pinçar na zona de olhar muda a distância da câmera;
       dois toques alternam primeira/terceira pessoa.
     • ERGONOMIA AJUSTÁVEL NA TELA. Espelhar para canhotos, três tamanhos de
       botão e vibração — chips sempre visíveis, um toque cada, persistidos.
     • DESCANSO VISUAL. Sem toque por alguns segundos o controle esmaece e
       devolve a tela para a cidade; qualquer contato traz de volta.
     • NADA FICA PRESO. Pausar, abrir o mapa, trocar de modo ou perder o foco
       solta acelerador, sprint, agachar e deriva.

   Contrato preservado: new Touch(root, input, game), .el, setMode(mode),
   .btnA / .btnEnter / .btnGas / .btnBrake.
   Adições: attach({rig, hud, settings}), setEnabled(v), destroy().
   ========================================================================== */

const CSS_ID = 'tc-extra-css';
const STORE = 'nh_touch_v1';
const SIZES = [56, 64, 72];
const BASE_R = 56;          /* raio do anel do joystick */
const NUB_R = 26;
const STICK_MAX = 44;
const DEAD = 0.12;
const IDLE_MS = 6000;

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

const EXTRA_CSS = `
#touch{--tb:64px;--gap:10px;--padw:calc(var(--tb)*3 + var(--gap)*2);
  pointer-events:none;touch-action:none;z-index:1}
#touch.on{display:block}
#touch.idle .tbtns,#touch.idle #stick-rest,#touch.idle .tc-chips{opacity:.34}
#hud{z-index:3}
#toasts{z-index:4}
#nt-log{z-index:5}
.screen{z-index:20}

/* ---- zona de olhar: abaixo do HUD, acima da banda de controle ---- */
#look-zone{position:absolute;left:0;right:0;
  top:calc(88px + env(safe-area-inset-top));
  bottom:calc(var(--tb)*2 + var(--gap) + 52px + env(safe-area-inset-bottom));
  width:auto;height:auto;pointer-events:auto;touch-action:none}
#tc-ripple{position:absolute;width:64px;height:64px;margin:-32px 0 0 -32px;border-radius:50%;
  border:2px solid rgba(25,227,255,.5);opacity:0;pointer-events:none;transition:opacity .3s,transform .3s}
#tc-ripple.on{opacity:1;transform:scale(1.35)}

/* ---- joystick ---- */
#stick-zone{position:absolute;left:0;bottom:0;
  width:calc(100% - var(--padw) - 26px);height:46%;pointer-events:auto;touch-action:none}
#stick-rest{position:absolute;left:calc(20px + env(safe-area-inset-left));
  bottom:calc(28px + env(safe-area-inset-bottom));width:112px;height:112px;border-radius:50%;
  border:2px dashed rgba(40,83,107,.75);opacity:.55;transition:opacity .3s;pointer-events:none}
#stick-rest::after{content:"MOVER";position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);
  font:700 9px/1 var(--disp,"Chakra Petch",sans-serif);letter-spacing:.18em;color:rgba(159,184,200,.6)}
#stick-base{position:absolute;width:112px;height:112px;border-radius:50%;display:block;
  border:2px solid rgba(40,83,107,.95);opacity:0;transform:scale(.9);
  background:radial-gradient(circle,rgba(15,209,178,.12),transparent 68%),rgba(8,20,32,.55);
  box-shadow:0 0 24px rgba(0,0,0,.5),inset 0 0 22px rgba(25,227,255,.1);
  backdrop-filter:blur(3px);-webkit-backdrop-filter:blur(3px);
  transition:opacity .14s,transform .14s;pointer-events:none}
#stick-base.on{opacity:1;transform:scale(1)}
#stick-base::before{content:"";position:absolute;inset:12px;border-radius:50%;
  border:1px dashed rgba(159,184,200,.22)}
#stick-nub{position:absolute;left:calc(50% - 26px);top:calc(50% - 26px);width:52px;height:52px;border-radius:50%;
  background:radial-gradient(circle at 34% 28%,#7af0ff,#19e3ff 42%,#0e3a46 100%);
  box-shadow:0 0 20px rgba(25,227,255,.6),inset 0 -3px 8px rgba(0,0,0,.45);
  transition:transform .09s ease-out;pointer-events:none}
#stick-base.on #stick-nub{transition:none}

/* ---- pad de ações ---- */
.tbtns{position:absolute;right:calc(12px + env(safe-area-inset-right));
  bottom:calc(16px + env(safe-area-inset-bottom));
  display:grid;grid-template-columns:repeat(3,var(--tb));grid-auto-rows:var(--tb);gap:var(--gap);
  pointer-events:none;transition:opacity .3s}
.tbtn{width:var(--tb);height:var(--tb);border-radius:50%;pointer-events:auto;direction:ltr;
  display:flex;align-items:center;justify-content:center;padding:0;
  font:700 clamp(8px,calc(var(--tb)*0.155),12px)/1.1 var(--disp,"Chakra Petch",sans-serif);
  letter-spacing:.04em;text-align:center;color:var(--text,#eaf6fb);
  background:radial-gradient(circle at 38% 30%,rgba(18,48,68,.86),rgba(5,13,20,.74));
  border:2px solid var(--line2,#28536b);
  box-shadow:0 6px 20px rgba(0,0,0,.5),inset 0 1px 0 rgba(122,240,255,.12);
  backdrop-filter:blur(4px);-webkit-backdrop-filter:blur(4px);
  user-select:none;touch-action:none;cursor:pointer;
  transition:transform .1s,border-color .12s,color .12s,box-shadow .12s}
.tbtn.primary{border-color:rgba(25,227,255,.8);color:var(--cyan,#19e3ff)}
.tbtn.gas{border-color:rgba(15,209,178,.85);color:var(--teal,#0fd1b2)}
.tbtn.warnb{border-color:rgba(255,179,71,.8);color:var(--amber,#ffb347)}
.tbtn.held,.tbtn:active{transform:scale(.93);border-color:var(--mag,#ff2e88);color:var(--mag,#ff2e88);
  box-shadow:0 0 22px rgba(255,46,136,.55),inset 0 0 18px rgba(255,46,136,.2)}
.tbtn.gas.held{border-color:var(--teal,#0fd1b2);color:var(--teal,#0fd1b2);
  box-shadow:0 0 24px rgba(15,209,178,.6),inset 0 0 18px rgba(15,209,178,.22)}
.tbtn.primary.held{border-color:var(--cyan,#19e3ff);color:var(--cyan,#19e3ff);
  box-shadow:0 0 24px rgba(25,227,255,.6),inset 0 0 18px rgba(25,227,255,.22)}

/* ---- chips de ergonomia ---- */
.tc-chips{position:absolute;right:calc(12px + env(safe-area-inset-right));
  bottom:calc(var(--tb)*2 + var(--gap) + 24px + env(safe-area-inset-bottom));
  display:flex;gap:6px;pointer-events:none;transition:opacity .3s}
.tc-chip{pointer-events:auto;width:30px;height:26px;border-radius:8px;padding:0;
  font:700 11px/1 var(--disp,"Chakra Petch",sans-serif);color:var(--text2,#9fb8c8);
  background:rgba(4,12,19,.8);border:1px solid var(--line,#1c3a4d);cursor:pointer;
  touch-action:none;transition:.14s;backdrop-filter:blur(4px)}
.tc-chip.on{border-color:var(--teal,#0fd1b2);color:var(--teal,#0fd1b2)}
.tc-chip:active{transform:scale(.92)}

/* ---- canhoto ---- */
body.tc-left #stick-zone{left:auto;right:0}
body.tc-left #stick-rest{left:auto;right:calc(20px + env(safe-area-inset-right))}
body.tc-left .tbtns{right:auto;left:calc(12px + env(safe-area-inset-left));direction:rtl}
body.tc-left .tc-chips{right:auto;left:calc(12px + env(safe-area-inset-left))}

@media (max-height:460px){
  #touch{--tb:54px}
  #look-zone{top:calc(64px + env(safe-area-inset-top))}
  #stick-rest{width:92px;height:92px}
}
@media (prefers-reduced-motion:reduce){
  #stick-nub,#stick-base,.tbtn,#tc-ripple{transition:none}
}
`;

function injectCSS() {
  if (document.getElementById(CSS_ID)) return;
  const s = document.createElement('style');
  s.id = CSS_ID;
  s.textContent = EXTRA_CSS;
  document.head.appendChild(s);
}

export class Touch {
  constructor(root, input, game) {
    injectCSS();
    this.input = input;
    this.game = game;
    this._refs = {};
    this._mode = 'foot';
    this._enabled = false;
    this._stickId = null;
    this._lookIds = new Map();
    this._pinchD = 0;
    this._lastTap = 0;
    this._lastAct = performance.now();
    this._held = new Set();
    this._timers = new Set();
    this._destroyed = false;

    this.prefs = { left: false, size: 1, haptics: true };
    try {
      const p = JSON.parse(localStorage.getItem(STORE) || 'null');
      if (p) {
        if (typeof p.left === 'boolean') this.prefs.left = p.left;
        if (Number.isInteger(p.size)) this.prefs.size = clamp(p.size, 0, SIZES.length - 1);
        if (typeof p.haptics === 'boolean') this.prefs.haptics = p.haptics;
      }
    } catch (e) { /* storage indisponível */ }

    const el = this.el = document.createElement('div');
    el.id = 'touch';
    el.innerHTML = `
      <div id="look-zone"><div id="tc-ripple"></div></div>
      <div id="stick-zone">
        <div id="stick-rest"></div>
        <div id="stick-base"><div id="stick-nub"></div></div>
      </div>
      <div class="tc-chips">
        <button class="tc-chip" id="tc-side" type="button" aria-label="Espelhar controles para canhotos">⇄</button>
        <button class="tc-chip" id="tc-size" type="button" aria-label="Tamanho dos botões">A</button>
        <button class="tc-chip" id="tc-hap" type="button" aria-label="Vibração ao tocar">◍</button>
      </div>
      <div class="tbtns" id="tc-pad"></div>`;
    root.appendChild(el);

    this.zone = el.querySelector('#stick-zone');
    this.base = el.querySelector('#stick-base');
    this.nub = el.querySelector('#stick-nub');
    this.rest = el.querySelector('#stick-rest');
    this.look = el.querySelector('#look-zone');
    this.ripple = el.querySelector('#tc-ripple');
    this.pad = el.querySelector('#tc-pad');
    this.chips = {
      side: el.querySelector('#tc-side'),
      size: el.querySelector('#tc-size'),
      hap: el.querySelector('#tc-hap')
    };

    this._applyPrefs();
    this._wireChips();
    this._wireStick();
    this._wireLook();

    this._onCtx = e => e.preventDefault();
    el.addEventListener('contextmenu', this._onCtx);
    this._onBlur = () => this._releaseAll();
    addEventListener('blur', this._onBlur);
    this._onVis = () => { if (document.hidden) this._releaseAll(); };
    addEventListener('visibilitychange', this._onVis);

    this.setMode('foot');
    if (input.isTouch) el.classList.add('on');

    /* porteiro: só joga com o mundo ativo e sem mapa/menu por cima */
    this._gate = setInterval(() => this._tick(), 200);
    this._tick();
  }

  attach(refs) {
    if (!refs) return this;
    Object.assign(this._refs, refs);
    return this;
  }

  /* ---------------------------------------------------------------------------
     Preferências de ergonomia
     ------------------------------------------------------------------------ */
  _savePrefs() {
    try { localStorage.setItem(STORE, JSON.stringify(this.prefs)); } catch (e) { /* ignora */ }
  }

  _applyPrefs() {
    document.body.classList.toggle('tc-left', this.prefs.left);
    this.el.style.setProperty('--tb', SIZES[this.prefs.size] + 'px');
    this.chips.side.classList.toggle('on', this.prefs.left);
    this.chips.hap.classList.toggle('on', this.prefs.haptics);
    this.chips.size.textContent = ['A−', 'A', 'A+'][this.prefs.size];
  }

  _wireChips() {
    const tap = (btn, fn) => {
      btn.addEventListener('pointerdown', e => {
        e.preventDefault(); e.stopPropagation();
        this._activity(); this._buzz(6);
        fn(); this._applyPrefs(); this._savePrefs();
      });
    };
    tap(this.chips.side, () => { this.prefs.left = !this.prefs.left; });
    tap(this.chips.size, () => { this.prefs.size = (this.prefs.size + 1) % SIZES.length; });
    tap(this.chips.hap, () => { this.prefs.haptics = !this.prefs.haptics; });
  }

  _buzz(ms) {
    if (!this.prefs.haptics) return;
    if (navigator.vibrate) { try { navigator.vibrate(ms); } catch (e) { /* sem suporte */ } }
  }

  _activity() {
    this._lastAct = performance.now();
    this.el.classList.remove('idle');
  }

  /* ---------------------------------------------------------------------------
     Teclas virtuais: o toque alimenta o mesmo conjunto que o teclado
     ------------------------------------------------------------------------ */
  _key(code, on) {
    if (!this.input.keys) return;
    if (on) { this.input.keys.add(code); this._held.add(code); }
    else { this.input.keys.delete(code); this._held.delete(code); }
  }

  _pulse(code, ms = 90) {
    this._key(code, true);
    const t = setTimeout(() => { this._key(code, false); this._timers.delete(t); }, ms);
    this._timers.add(t);
  }

  _flag(name, on) { this.input.touch[name] = !!on; }

  _releaseAll() {
    for (const code of Array.from(this._held)) this._key(code, false);
    for (const f of ['gas', 'brake', 'sprint', 'hb', 'nitro']) this._flag(f, false);
    this.input.touch.mx = 0;
    this.input.touch.my = 0;
    this._stickId = null;
    this._lookIds.clear();
    this._pinchD = 0;
    this.base.classList.remove('on');
    this.nub.style.transform = '';
    for (const b of this.pad.querySelectorAll('.tbtn')) b.classList.remove('held');
  }

  /* ---------------------------------------------------------------------------
     Joystick
     ------------------------------------------------------------------------ */
  _wireStick() {
    const zone = this.zone;

    zone.addEventListener('pointerdown', e => {
      if (this._stickId !== null) return;
      e.preventDefault();
      this._activity();
      this._stickId = e.pointerId;
      try { zone.setPointerCapture(e.pointerId); } catch (err) { /* sem captura */ }
      const r = zone.getBoundingClientRect();
      this._ox = clamp(e.clientX - r.left, BASE_R, Math.max(BASE_R, r.width - BASE_R));
      this._oy = clamp(e.clientY - r.top, BASE_R, Math.max(BASE_R, r.height - BASE_R));
      this.base.style.left = (this._ox - BASE_R) + 'px';
      this.base.style.top = (this._oy - BASE_R) + 'px';
      this.base.classList.add('on');
      this.rest.style.opacity = '0';
      this._buzz(5);
      this._stickMove(e, r);
    });

    zone.addEventListener('pointermove', e => {
      if (e.pointerId !== this._stickId) return;
      this._stickMove(e, zone.getBoundingClientRect());
    });

    const end = e => {
      if (e.pointerId !== this._stickId) return;
      this._stickId = null;
      this.input.touch.mx = 0;
      this.input.touch.my = 0;
      this.nub.style.transform = '';
      this.base.classList.remove('on');
      this.rest.style.opacity = '';
    };
    zone.addEventListener('pointerup', end);
    zone.addEventListener('pointercancel', end);
    zone.addEventListener('lostpointercapture', end);
  }

  _stickMove(e, r) {
    let dx = (e.clientX - r.left) - this._ox;
    let dy = (e.clientY - r.top) - this._oy;
    const l = Math.hypot(dx, dy);
    if (l > STICK_MAX) { dx *= STICK_MAX / l; dy *= STICK_MAX / l; }
    this.nub.style.transform = `translate(${dx.toFixed(1)}px,${dy.toFixed(1)}px)`;
    let nx = dx / STICK_MAX, ny = -dy / STICK_MAX;
    const m = Math.hypot(nx, ny);
    if (m < DEAD) { nx = 0; ny = 0; }
    this.input.touch.mx = nx;
    this.input.touch.my = ny;
  }

  /* ---------------------------------------------------------------------------
     Câmera por arraste, pinça e toque duplo
     ------------------------------------------------------------------------ */
  _wireLook() {
    const look = this.look;
    const sens = () => {
      const s = this._refs.settings;
      return 2.2 * (s && typeof s.get === 'function' ? s.get('touchSensitivity') : 1);
    };

    look.addEventListener('pointerdown', e => {
      e.preventDefault();
      this._activity();
      try { look.setPointerCapture(e.pointerId); } catch (err) { /* sem captura */ }
      this._lookIds.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (this._lookIds.size === 2) {
        const p = Array.from(this._lookIds.values());
        this._pinchD = Math.hypot(p[0].x - p[1].x, p[0].y - p[1].y);
      } else {
        const now = performance.now();
        if (now - this._lastTap < 280) { this._toggleView(); this._lastTap = 0; }
        else this._lastTap = now;
        const r = look.getBoundingClientRect();
        this.ripple.style.left = (e.clientX - r.left) + 'px';
        this.ripple.style.top = (e.clientY - r.top) + 'px';
        this.ripple.classList.add('on');
        const t = setTimeout(() => { this.ripple.classList.remove('on'); this._timers.delete(t); }, 260);
        this._timers.add(t);
      }
    });

    look.addEventListener('pointermove', e => {
      const prev = this._lookIds.get(e.pointerId);
      if (!prev) return;
      const dx = e.clientX - prev.x, dy = e.clientY - prev.y;
      prev.x = e.clientX; prev.y = e.clientY;

      if (this._lookIds.size >= 2) {
        const p = Array.from(this._lookIds.values());
        const d = Math.hypot(p[0].x - p[1].x, p[0].y - p[1].y);
        if (this._pinchD > 8 && Math.abs(d - this._pinchD) > 26) {
          this._cycleDistance(d > this._pinchD ? -1 : 1);
          this._pinchD = d;
        }
        return;
      }
      const k = sens();
      this.input.touch.ldx += dx * k;
      this.input.touch.ldy += dy * k;
    });

    const end = e => {
      this._lookIds.delete(e.pointerId);
      if (this._lookIds.size < 2) this._pinchD = 0;
    };
    look.addEventListener('pointerup', end);
    look.addEventListener('pointercancel', end);
    look.addEventListener('lostpointercapture', end);
  }

  _toggleView() {
    this._buzz(8);
    if (this._refs.rig) this._refs.rig.toggleView();
    else this._pulse('KeyV');
  }

  _cycleDistance(dir) {
    if (this._refs.rig) this._refs.rig.cycleDistance(dir);
  }

  /* ---------------------------------------------------------------------------
     Pad contextual
     ------------------------------------------------------------------------ */
  _specs(mode) {
    const boat = mode === 'car' && this.game.playerCar && this.game.playerCar.isBoat;
    if (mode === 'car') {
      const list = [
        { id: 'gas', label: boat ? 'MOTOR' : 'ACELERAR', cls: 'gas', row: 2, col: 3, hold: true, down: () => this._flag('gas', true), up: () => this._flag('gas', false) },
        { id: 'brake', label: boat ? 'RÉ' : 'FREAR', cls: '', row: 2, col: 2, hold: true, down: () => this._flag('brake', true), up: () => this._flag('brake', false) },
        { id: 'enter', label: 'SAIR', cls: '', row: 2, col: 1, down: () => this._flag('enter', true) },
        { id: 'hb', label: boat ? 'PARAR' : 'DERIVA', cls: 'warnb', row: 1, col: 3, hold: true, down: () => this._flag('hb', true), up: () => this._flag('hb', false) },
        { id: 'horn', label: 'BUZINA', cls: '', row: 1, col: 2, down: () => this._flag('horn', true) }
      ];
      const car = this.game.playerCar;
      if (car && car.upgrades && car.upgrades.nitro > 0) {
        list.push({
          id: 'nitro', label: 'NITRO', cls: 'primary', row: 1, col: 1, hold: true,
          down: () => { this._flag('nitro', true); this._key('KeyN', true); },
          up: () => { this._flag('nitro', false); this._key('KeyN', false); }
        });
      }
      return list;
    }
    return [
      { id: 'jump', label: 'PULAR', cls: 'primary', row: 2, col: 3, down: () => this._flag('jump', true) },
      { id: 'sprint', label: 'CORRER', cls: '', row: 2, col: 2, hold: true, down: () => this._flag('sprint', true), up: () => this._flag('sprint', false) },
      { id: 'enter', label: 'ENTRAR', cls: '', row: 2, col: 1, down: () => this._flag('enter', true) },
      { id: 'crouch', label: 'AGACHAR', cls: 'warnb', row: 1, col: 3, hold: true, down: () => this._key('KeyC', true), up: () => this._key('KeyC', false) },
      { id: 'roll', label: 'ROLAR', cls: '', row: 1, col: 2, down: () => this._pulse('KeyQ') }
    ];
  }

  setMode(mode) {
    this._releaseAll();
    this._mode = mode === 'car' ? 'car' : 'foot';
    const specs = this._specs(this._mode);
    this.pad.textContent = '';
    this._btn = {};

    for (const s of specs) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'tbtn' + (s.cls ? ' ' + s.cls : '');
      b.textContent = s.label;
      b.style.gridRow = String(s.row);
      b.style.gridColumn = String(s.col);
      b.setAttribute('aria-label', s.label);

      const down = e => {
        e.preventDefault(); e.stopPropagation();
        this._activity();
        try { b.setPointerCapture(e.pointerId); } catch (err) { /* sem captura */ }
        b.classList.add('held');
        this._buzz(s.hold ? 6 : 10);
        s.down();
      };
      const up = () => {
        if (!b.classList.contains('held')) return;
        b.classList.remove('held');
        if (s.up) s.up();
      };
      b.addEventListener('pointerdown', down);
      b.addEventListener('pointerup', up);
      b.addEventListener('pointercancel', up);
      b.addEventListener('lostpointercapture', up);

      this.pad.appendChild(b);
      this._btn[s.id] = b;
    }

    /* aliases preservados para quem consulta os botões antigos */
    this.btnA = this._btn.jump || this._btn.hb || null;
    this.btnEnter = this._btn.enter || null;
    this.btnGas = this._btn.gas || null;
    this.btnBrake = this._btn.brake || null;
    this.rest.querySelector;
    this.rest.style.setProperty('--label', this._mode === 'car' ? 'DIRIGIR' : 'MOVER');
    this.rest.setAttribute('data-label', this._mode === 'car' ? 'DIRIGIR' : 'MOVER');
    return this;
  }

  /* ---------------------------------------------------------------------------
     Porteiro e descanso
     ------------------------------------------------------------------------ */
  setEnabled(v) {
    const next = !!v && !!this.input.isTouch;
    if (next === this._enabled) return this;
    this._enabled = next;
    this.el.classList.toggle('on', next);
    if (!next) this._releaseAll();
    return this;
  }

  _tick() {
    if (this._destroyed) return;
    const mapOpen = !!document.getElementById('fullmap')?.classList.contains('on');
    const menuOpen = !!document.querySelector('.screen.on');
    const playing = this.game && this.game.state === 'playing';
    this.setEnabled(playing && !mapOpen && !menuOpen);
    if (this._enabled && performance.now() - this._lastAct > IDLE_MS) this.el.classList.add('idle');
  }

  destroy() {
    this._destroyed = true;
    clearInterval(this._gate);
    for (const t of this._timers) clearTimeout(t);
    this._timers.clear();
    this._releaseAll();
    removeEventListener('blur', this._onBlur);
    removeEventListener('visibilitychange', this._onVis);
    this.el.removeEventListener('contextmenu', this._onCtx);
    document.body.classList.remove('tc-left');
    this.el.remove();
  }
}