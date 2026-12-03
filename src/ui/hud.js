import { Minimap } from '../world/minimap.js';
import { events } from '../core/events.js';

/* ============================================================================
   NEON HARBOR — ui/hud.js
   ----------------------------------------------------------------------------
   O painel do jogador. Tudo que ele precisa saber sem tirar o olho da rua.

   Correções estruturais:
     • QUERYSELECTOR POR QUADRO. O update chamava this.$() dez vezes por frame:
       600 buscas no DOM por segundo. Agora as referências são resolvidas uma vez
       e o texto só é escrito quando o valor realmente muda.
     • VELOCÍMETRO REDUNDANTE. O canvas era repintado inteiro a 60 fps mesmo com
       o carro parado. Agora existe uma assinatura de estado: só repinta quando
       velocidade, marcha, nitro, combustível ou dano mudam.
     • CONVENÇÃO DO MINIMAPA. O radar gira por -yaw, então passar o yaw cru faz
       o mundo girar o dobro da câmera e a seta do jogador mentir. O HUD entrega
       π − yaw, que é o ângulo que coloca a direção de visão para cima.

   O que passa a existir:
     • PROCURADO 1–5★ com escalada de cor (âmbar → magenta → vermelho) e pulso
       no cerco total. Ligado direto ao evento 'wanted' da Polícia.
     • VITAIS: vida, colete, fôlego e ar. As barras secundárias só aparecem
       quando importam — colete equipado, sprint gasto, mergulho.
     • VELOCÍMETRO COMPLETO: marcha, nitro, combustível, integridade do casco,
       ré e deriva, além do arco de velocidade.
     • DINHEIRO COM DELTA: cada ganho e perda flutua ao lado da carteira.
     • BANNER DE DISTRITO: cruzar a fronteira anuncia onde você chegou.
     • SETA DE OBJETIVO: quando o marcador sai do radar, uma seta na borda do
       minimapa continua apontando o caminho.
     • PRIMEIRA PESSOA: botão de vista, crosshair e chip de modo, ligados ao
       evento 'viewChange' da câmera.
     • DANO DIRECIONAL: a vinheta ganha uma seta apontando de onde veio o golpe.
     • MODO FOTO (F8): limpa a tela sem pausar o mundo.

   Contrato preservado: new HUD(root, settings), show(), setObjective(),
   prompt(), damageFlash(), update(dt, s), $(id), .minimap.
   Adições: attach({game, movement, police, rig, city}), setWanted(),
   setVitals(), setPhotoMode(), onViewBtn, destroy().
   ========================================================================== */

const CSS_ID = 'hud-extra-css';
const STARS = 5;

const EXTRA_CSS = `
#hud-wanted{position:absolute;left:14px;top:calc(66px + env(safe-area-inset-top));display:flex;align-items:center;gap:5px;
  opacity:0;transform:translateY(-6px);transition:opacity .25s,transform .25s;pointer-events:none}
#hud-wanted.on{opacity:1;transform:none}
#hud-wanted .wstar{font-size:17px;line-height:1;color:#16303f;transition:color .2s,text-shadow .2s,transform .2s}
#hud-wanted .wstar.lit{color:var(--amber);text-shadow:0 0 10px rgba(255,179,71,.8)}
#hud-wanted[data-level="3"] .wstar.lit{color:var(--mag);text-shadow:0 0 12px rgba(255,46,136,.85)}
#hud-wanted[data-level="4"] .wstar.lit,#hud-wanted[data-level="5"] .wstar.lit{color:var(--danger);text-shadow:0 0 14px rgba(255,71,87,.9)}
#hud-wanted[data-level="5"] .wstar.lit{animation:wpanic .7s ease-in-out infinite}
@keyframes wpanic{50%{transform:scale(1.22)}}
#hud-wanted em{font:700 9px/1 var(--disp);letter-spacing:.18em;font-style:normal;color:var(--text2);margin-left:4px}

#hud-status{position:absolute;left:14px;top:calc(94px + env(safe-area-inset-top));display:flex;gap:5px;flex-wrap:wrap;max-width:220px;pointer-events:none}
.hud-tag{font:600 9px/1 var(--mono);letter-spacing:.1em;color:var(--sand);background:rgba(4,12,19,.8);
  border:1px solid var(--line);border-radius:999px;padding:4px 8px;backdrop-filter:blur(4px)}
.hud-tag.wet{color:var(--info);border-color:rgba(25,227,255,.45)}
.hud-tag.fog{color:var(--sand);border-color:rgba(232,213,181,.35)}
.hud-tag.view{color:var(--teal);border-color:rgba(15,209,178,.45)}

#hud-mmwrap{position:relative;width:var(--mm);height:var(--mm)}
#hud-marker-arrow{position:absolute;left:50%;top:50%;width:16px;height:16px;margin:-8px 0 0 -8px;
  font-size:13px;line-height:16px;text-align:center;color:var(--mag);text-shadow:0 0 8px rgba(255,46,136,.9);
  opacity:0;transition:opacity .2s;pointer-events:none}
#hud-marker-arrow.on{opacity:1}

#hud-bars{display:flex;flex-direction:column;gap:4px;width:var(--mm)}
.vbar{position:relative;height:6px;border-radius:999px;background:var(--surface2);border:1px solid var(--line);
  overflow:hidden;display:none}
.vbar.on{display:block}
.vbar i{display:block;height:100%;width:100%;transition:width .18s var(--ease,ease)}
#hud-armor i{background:linear-gradient(90deg,#1f7fa8,#7af0ff);box-shadow:0 0 8px rgba(122,240,255,.5)}
#hud-stamina i{background:linear-gradient(90deg,#c98a2a,#ffd23f);box-shadow:0 0 8px rgba(255,210,63,.45)}
#hud-breath i{background:linear-gradient(90deg,#0fd1b2,#9fe8ff);box-shadow:0 0 8px rgba(15,209,178,.5)}
#hud-breath.low i{background:linear-gradient(90deg,var(--danger),var(--mag));animation:hp-pulse .8s ease-in-out infinite}

#hud-banner{position:absolute;left:50%;top:32%;transform:translate(-50%,-50%) scale(.96);text-align:center;
  opacity:0;transition:opacity .4s,transform .4s;pointer-events:none}
#hud-banner.on{opacity:1;transform:translate(-50%,-50%) scale(1)}
#hud-banner b{display:block;font:700 clamp(22px,4.4vw,40px)/1 var(--disp);letter-spacing:.16em;color:var(--text);
  text-shadow:0 0 26px rgba(3,8,14,.9),0 2px 0 rgba(3,8,14,.7)}
#hud-banner span{display:block;margin-top:8px;font:600 10px/1 var(--disp);letter-spacing:.42em;color:var(--sand);opacity:.85}
#hud-banner::after{content:"";display:block;width:120px;height:2px;margin:12px auto 0;
  background:linear-gradient(90deg,transparent,var(--cyan),var(--mag),transparent)}

#hud-money-delta{position:absolute;right:14px;top:calc(58px + env(safe-area-inset-top));display:flex;flex-direction:column;
  align-items:flex-end;gap:3px;pointer-events:none}
.mdelta{font:700 13px/1 var(--disp);letter-spacing:.04em;padding:4px 9px;border-radius:999px;
  background:rgba(4,12,19,.86);border:1px solid var(--line);animation:mdin .28s var(--ease-out,ease-out)}
.mdelta.up{color:var(--ok);border-color:rgba(61,220,132,.5)}
.mdelta.down{color:var(--danger);border-color:rgba(255,71,87,.5)}
.mdelta.out{opacity:0;transform:translateY(-10px);transition:.4s}
@keyframes mdin{from{opacity:0;transform:translateX(14px)}to{opacity:1;transform:none}}

#hud-crosshair{position:absolute;left:50%;top:50%;width:26px;height:26px;margin:-13px 0 0 -13px;opacity:0;
  transition:opacity .2s;pointer-events:none}
#hud-crosshair.on{opacity:.85}
#hud-crosshair::before,#hud-crosshair::after{content:"";position:absolute;background:var(--cyan);box-shadow:0 0 6px rgba(25,227,255,.8)}
#hud-crosshair::before{left:50%;top:0;width:1.5px;height:100%;margin-left:-.75px;
  clip-path:polygon(0 0,100% 0,100% 32%,0 32%,0 68%,100% 68%,100% 100%,0 100%)}
#hud-crosshair::after{top:50%;left:0;height:1.5px;width:100%;margin-top:-.75px;
  clip-path:polygon(0 0,32% 0,32% 100%,0 100%,68% 0,100% 0,100% 100%,68% 100%)}

#hud-hitdir{position:absolute;left:50%;top:50%;width:0;height:0;opacity:0;transition:opacity .18s;pointer-events:none}
#hud-hitdir.on{opacity:1}
#hud-hitdir i{position:absolute;left:-9px;top:-96px;width:18px;height:26px;display:block;
  background:linear-gradient(180deg,var(--danger),rgba(255,71,87,0));clip-path:polygon(50% 0,100% 100%,0 100%)}

#hud.photo .hud-top,#hud.photo #hud-bottom-left,#hud.photo #hud-bottom-right,#hud.photo #hud-wanted,
#hud.photo #hud-status,#hud.photo #prompt,#hud.photo #objective,#hud.photo #hud-crosshair,
#hud.photo #hud-money-delta,#hud.photo #fps{opacity:0!important;transition:opacity .25s}

@media (max-width:760px){
  #hud-wanted{left:50%;transform:translate(-50%,-6px);top:calc(52px + env(safe-area-inset-top))}
  #hud-wanted.on{transform:translate(-50%,0)}
  #hud-status{left:50%;transform:translateX(-50%);top:calc(78px + env(safe-area-inset-top));max-width:88vw;justify-content:center}
  #hud-money-delta{top:calc(52px + env(safe-area-inset-top));right:10px}
  #hud-banner{top:28%}
  #hud-hitdir i{top:-74px}
}
@media (prefers-reduced-motion:reduce){
  #hud-wanted[data-level="5"] .wstar.lit,#hud-breath.low i{animation:none}
}
`;

function injectCSS() {
  if (document.getElementById(CSS_ID)) return;
  const s = document.createElement('style');
  s.id = CSS_ID;
  s.textContent = EXTRA_CSS;
  document.head.appendChild(s);
}

const clamp01 = v => (v < 0 ? 0 : v > 1 ? 1 : v);

export class HUD {
  constructor(root, settings) {
    injectCSS();
    this.settings = settings;
    this._refs = {};
    this.onViewBtn = null;

    const el = this.el = document.createElement('div');
    el.id = 'hud';
    el.innerHTML = `
      <div id="vignette"></div>
      <div id="damage-flash"></div>
      <div id="hud-hitdir"><i></i></div>
      <div id="hud-crosshair"></div>

      <div class="hud-top">
        <div class="hud-chip hud-place">
          <b id="hud-district">CENTRO AURORA</b>
          <span id="hud-clock">17:06 · 29°C · Céu limpo</span>
        </div>
        <div class="hud-right">
          <div class="hud-chip" id="hud-money">$450</div>
          <button class="icon-btn clickable" id="btn-map" title="Mapa (M)" aria-label="Abrir mapa">🗺️</button>
          <button class="icon-btn clickable" id="btn-view" title="Alternar visão (V)" aria-label="Alternar primeira e terceira pessoa">👁️</button>
          <button class="icon-btn clickable" id="btn-mute" title="Som" aria-label="Silenciar áudio">🔊</button>
          <button class="icon-btn clickable" id="btn-pause" title="Pausa (Esc)" aria-label="Pausar">☰</button>
        </div>
      </div>

      <div id="hud-wanted" data-level="0" role="status" aria-live="polite" aria-label="Nível de procurado">
        <span class="wstar">★</span><span class="wstar">★</span><span class="wstar">★</span><span class="wstar">★</span><span class="wstar">★</span>
        <em id="hud-wanted-label"></em>
      </div>
      <div id="hud-status"></div>

      <div id="hud-banner"><b id="hud-banner-name"></b><span id="hud-banner-sub">COSTA SERENA</span></div>
      <div id="objective" role="status" aria-live="polite"></div>

      <div id="hud-bottom-left">
        <div id="hud-mmwrap">
          <canvas id="minimap" aria-label="Minimapa de Neon Harbor"></canvas>
          <div id="hud-marker-arrow">▲</div>
        </div>
        <div id="hud-bars">
          <div id="hud-health" role="progressbar" aria-label="Vida" aria-valuemin="0" aria-valuemax="100"><i></i></div>
          <div id="hud-armor" class="vbar" role="progressbar" aria-label="Colete"><i></i></div>
          <div id="hud-stamina" class="vbar" role="progressbar" aria-label="Fôlego"><i></i></div>
          <div id="hud-breath" class="vbar" role="progressbar" aria-label="Ar"><i></i></div>
        </div>
      </div>

      <div id="hud-bottom-right">
        <div class="hud-chip" id="radio-chip"><b>MARÉ FM</b><span id="radio-track">—</span></div>
        <canvas id="speedo" width="300" height="192" aria-label="Velocímetro"></canvas>
      </div>

      <div id="prompt"></div>
      <div id="hud-money-delta"></div>
      <div id="fps"></div>`;
    root.appendChild(el);

    /* referências resolvidas uma vez — o update não toca em querySelector */
    this._cache = new Map();
    this.$ = id => {
      let e = this._cache.get(id);
      if (!e) { e = el.querySelector('#' + id); if (e) this._cache.set(id, e); }
      return e;
    };
    const ids = ['hud-district', 'hud-clock', 'hud-money', 'objective', 'prompt', 'fps',
      'hud-health', 'hud-armor', 'hud-stamina', 'hud-breath', 'radio-chip', 'radio-track',
      'speedo', 'damage-flash', 'hud-wanted', 'hud-wanted-label', 'hud-status', 'hud-banner',
      'hud-banner-name', 'hud-money-delta', 'hud-marker-arrow', 'hud-crosshair', 'hud-hitdir', 'btn-view'];
    this._e = {};
    for (const id of ids) this._e[id] = this.$(id);

    this.minimap = new Minimap(this.$('minimap'));
    this.speedo = this._e.speedo.getContext('2d');
    this._stars = Array.from(this._e['hud-wanted'].querySelectorAll('.wstar'));

    this._flash = 0;
    this._objTimer = 0;
    this._bannerTimer = 0;
    this._hitTimer = 0;
    this._photo = false;
    this._last = { money: null, district: '', clock: '', weather: '', track: '', stars: -1, tags: '' };
    this._speedoKey = '';
    this._barKey = { health: -1, armor: -1, stamina: -1, breath: -1 };
    this._px = 0; this._pz = 0; this._yaw = 0;
    this._stamina = 1; this._breath = 1; this._armor = 0;
    this._wanted = 0;
    this._first = false;

    /* ligações diretas: o que já é emitido funciona sem tocar no main */
    this._off = [
      events.on('wanted', p => this.setWanted(p && p.stars)),
      events.on('viewChange', p => this._setView(p && p.firstPerson)),
      events.on('playerDamage', p => this._onDamage(p))
    ];

    this._e['btn-view'].addEventListener('click', () => {
      if (typeof this.onViewBtn === 'function') this.onViewBtn();
      else if (this._refs.rig) this._setView(this._refs.rig.toggleView());
    });

    this._onKey = e => {
      if (e.code === 'F8') { e.preventDefault(); this.setPhotoMode(!this._photo); }
    };
    addEventListener('keydown', this._onKey);
  }

  /* ---------------------------------------------------------------------------
     Ligações opcionais
     ------------------------------------------------------------------------ */
  attach(refs) {
    if (!refs) return this;
    Object.assign(this._refs, refs);
    if (refs.city && this.minimap.setWorld) this.minimap.setWorld(refs.city);
    return this;
  }

  show(v) { this.el.classList.toggle('on', !!v); }

  setPhotoMode(v) {
    this._photo = !!v;
    this.el.classList.toggle('photo', this._photo);
    return this._photo;
  }

  setObjective(text, dur = 8) {
    const o = this._e.objective;
    o.textContent = text;
    o.classList.add('on');
    this._objTimer = dur;
  }

  prompt(html) {
    const p = this._e.prompt;
    if (html) { if (p.__h !== html) { p.innerHTML = html; p.__h = html; } p.classList.add('on'); }
    else { p.classList.remove('on'); p.__h = null; }
  }

  damageFlash() { this._flash = 1; }

  setWanted(stars) {
    const n = Math.max(0, Math.min(STARS, stars | 0));
    if (n === this._last.stars) return;
    this._last.stars = n;
    this._wanted = n;
    const w = this._e['hud-wanted'];
    w.dataset.level = String(n);
    w.classList.toggle('on', n > 0);
    for (let i = 0; i < STARS; i++) this._stars[i].classList.toggle('lit', i < n);
    this._e['hud-wanted-label'].textContent =
      n >= 5 ? 'CERCO TOTAL' : n === 4 ? 'CAÇADA' : n === 3 ? 'BLOQUEIOS' : n === 2 ? 'PERSEGUIÇÃO' : n === 1 ? 'AVISADA' : '';
  }

  setVitals(stamina, breath) {
    this._stamina = clamp01(stamina);
    this._breath = clamp01(breath);
  }

  _setView(first) {
    this._first = !!first;
    this._e['btn-view'].textContent = this._first ? '🎥' : '👁️';
    this._e['btn-view'].classList.toggle('off', this._first);
    this._e['hud-crosshair'].classList.toggle('on', this._first);
  }

  _onDamage(p) {
    this.damageFlash();
    if (!p || typeof p.x !== 'number') return;
    const dx = p.x - this._px, dz = p.z - this._pz;
    if (Math.hypot(dx, dz) < 0.4) return;
    const a = this._yaw - Math.atan2(dx, dz);
    this._e['hud-hitdir'].style.transform = `rotate(${a}rad)`;
    this._e['hud-hitdir'].classList.add('on');
    this._hitTimer = 0.9;
  }

  _moneyDelta(d) {
    const box = this._e['hud-money-delta'];
    const t = document.createElement('div');
    t.className = 'mdelta ' + (d > 0 ? 'up' : 'down');
    t.textContent = (d > 0 ? '+' : '−') + '$' + Math.abs(Math.round(d)).toLocaleString('pt-BR');
    box.appendChild(t);
    while (box.children.length > 3) box.firstChild.remove();
    setTimeout(() => { t.classList.add('out'); setTimeout(() => t.remove(), 420); }, 1900);
  }

  _banner(name) {
    this._e['hud-banner-name'].textContent = name.toUpperCase();
    this._e['hud-banner'].classList.add('on');
    this._bannerTimer = 2.6;
  }

  /* ---------------------------------------------------------------------------
     Frame
     ------------------------------------------------------------------------ */
  update(dt, s) {
    const step = dt > 0 ? Math.min(dt, 0.1) : 0.016;
    const e = this._e;
    this._px = s.px; this._pz = s.pz; this._yaw = s.yaw;

    /* ---- referências vivas, quando ligadas ---- */
    const mv = this._refs.movement;
    if (mv) { this._stamina = clamp01(mv.stamina); this._breath = clamp01(mv.breath); }
    else { if (s.stamina !== undefined) this._stamina = clamp01(s.stamina); if (s.breath !== undefined) this._breath = clamp01(s.breath); }
    if (s.armor !== undefined) this._armor = clamp01(s.armor / 100);
    if (this._refs.police) this.setWanted(this._refs.police.stars);
    else if (s.wanted !== undefined) this.setWanted(s.wanted);
    if (this._refs.rig && this._refs.rig.firstPerson !== this._first) this._setView(this._refs.rig.firstPerson);

    /* ---- carteira ---- */
    const money = Math.floor(s.money);
    if (this._last.money !== money) {
      if (this._last.money !== null) {
        const d = money - this._last.money;
        if (Math.abs(d) >= 1) this._moneyDelta(d);
      }
      e['hud-money'].textContent = '$' + money.toLocaleString('pt-BR');
      this._last.money = money;
    }

    /* ---- distrito e relógio ---- */
    if (s.district !== this._last.district) {
      e['hud-district'].textContent = s.district.toUpperCase();
      if (this._last.district) this._banner(s.district);
      this._last.district = s.district;
    }
    const clock = `${s.clock} · ${s.temp}°C · ${s.weather || 'Céu limpo'}`;
    if (clock !== this._last.clock) { e['hud-clock'].textContent = clock; this._last.clock = clock; }

    /* ---- chips de estado ---- */
    const tags = (s.weather === 'Chuva' || s.weather === 'Tempestade' ? 'wet' : '')
      + (s.weather === 'Névoa' || s.weather === 'Névoa densa' ? '|fog' : '')
      + (this._first ? '|view' : '');
    if (tags !== this._last.tags) {
      this._last.tags = tags;
      const parts = [];
      if (tags.includes('wet')) parts.push('<span class="hud-tag wet">ASfalto molhado</span>'.replace('ASfalto', 'Asfalto'));
      if (tags.includes('fog')) parts.push('<span class="hud-tag fog">Visibilidade baixa</span>');
      if (tags.includes('view')) parts.push('<span class="hud-tag view">Primeira pessoa</span>');
      e['hud-status'].innerHTML = parts.join('');
    }

    /* ---- barras ---- */
    this._bar('hud-health', clamp01(s.health / 100), true);
    e['hud-health'].classList.toggle('low', s.health < 35);
    this._bar('hud-armor', this._armor, this._armor > 0.001);
    this._bar('hud-stamina', this._stamina, this._stamina < 0.995);
    this._bar('hud-breath', this._breath, this._breath < 0.995);
    e['hud-breath'].classList.toggle('low', this._breath < 0.25);

    /* ---- flashes e temporizadores ---- */
    this._flash = Math.max(0, this._flash - step * 2.5);
    e['damage-flash'].style.opacity = this._flash.toFixed(3);
    if (this._hitTimer > 0) {
      this._hitTimer -= step;
      if (this._hitTimer <= 0) e['hud-hitdir'].classList.remove('on');
    }
    if (this._objTimer > 0) {
      this._objTimer -= step;
      if (this._objTimer <= 0) e.objective.classList.remove('on');
    }
    if (this._bannerTimer > 0) {
      this._bannerTimer -= step;
      if (this._bannerTimer <= 0) e['hud-banner'].classList.remove('on');
    }

    /* ---- velocímetro ---- */
    const driving = !!s.driving;
    e.speedo.classList.toggle('on', driving);
    e['radio-chip'].classList.toggle('on', driving && s.radioOn);
    if (driving) {
      if (s.track !== this._last.track) { e['radio-track'].textContent = s.track; this._last.track = s.track; }
      this._drawSpeedo(s);
    }

    /* ---- radar ---- */
    /* o minimapa gira por -yaw; π − yaw é o que põe a visão para cima */
    this.minimap.draw(step, s.px, s.pz, Math.PI - s.yaw, s.cars, s.marker, s.peds, s.icons);
    this._markerArrow(s);

    if (s.showFps) e.fps.textContent = s.fps.toFixed(0) + ' fps';
  }

  _bar(id, v, visible) {
    const el = this._e[id];
    el.classList.toggle('on', !!visible);
    const pct = Math.round(v * 100);
    if (this._barKey[id] !== pct) {
      this._barKey[id] = pct;
      el.firstElementChild.style.width = pct + '%';
      el.setAttribute('aria-valuenow', String(pct));
    }
  }

  _markerArrow(s) {
    const a = this._e['hud-marker-arrow'];
    if (!s.marker) { a.classList.remove('on'); return; }
    const dx = s.marker.x - s.px, dz = s.marker.z - s.pz;
    const dist = Math.hypot(dx, dz);
    /* só aparece quando o alvo saiu do alcance do radar */
    const reach = (this.minimap.size || 184) * 0.42 / (this.minimap.scale || 0.32);
    if (dist < reach) { a.classList.remove('on'); return; }
    const ang = s.yaw - Math.atan2(dx, dz);
    const r = (this.minimap.size || 184) * 0.5 - 10;
    a.style.transform = `rotate(${ang}rad) translateY(${-r}px)`;
    a.classList.add('on');
  }

  /* ---------------------------------------------------------------------------
     Velocímetro — repinta só quando o estado muda
     ------------------------------------------------------------------------ */
  _drawSpeedo(s) {
    const v = this._refs.game && this._refs.game.playerCar ? this._refs.game.playerCar : s.vehicle;
    const kmh = Math.round(s.kmh);
    const gear = v ? v.gearLabel : (s.kmh < 1 ? 'N' : 'D');
    const nitro = v ? Math.round((v.nitro || 0) * 20) : 0;
    const hasNitro = v ? (v.upgrades && v.upgrades.nitro > 0) : false;
    const fuel = v && v.fuelEnabled ? Math.round((v.fuel || 0) * 20) : -1;
    const hull = v ? Math.round(v.health / 5) : 20;
    const drift = s.drift > 0.25 ? 1 : 0;
    const boost = v && v.nitroActive ? 1 : 0;
    const rev = v && v.gear === -1 ? 1 : 0;

    const key = `${kmh}|${gear}|${nitro}|${hasNitro}|${fuel}|${hull}|${drift}|${boost}|${rev}`;
    if (key === this._speedoKey) return;
    this._speedoKey = key;

    const g = this.speedo;
    g.clearRect(0, 0, 300, 192);
    const cx = 150, cy = 150, r = 104;
    const a0 = Math.PI * 0.85, a1 = Math.PI * 2.15;

    /* integridade do casco: arco externo */
    g.lineWidth = 4; g.lineCap = 'round';
    g.strokeStyle = 'rgba(28,58,77,.75)';
    g.beginPath(); g.arc(cx, cy, 120, a0, a1); g.stroke();
    if (hull < 20) {
      g.strokeStyle = hull < 8 ? '#ff4757' : '#ffb347';
      g.beginPath(); g.arc(cx, cy, 120, a0, a0 + (a1 - a0) * (hull / 20)); g.stroke();
    }

    /* trilho + velocidade */
    g.lineWidth = 12;
    g.strokeStyle = '#12242f';
    g.beginPath(); g.arc(cx, cy, r, a0, a1); g.stroke();
    const f = Math.min(1, s.kmh / 220);
    const grad = g.createLinearGradient(34, 0, 266, 0);
    grad.addColorStop(0, '#19e3ff');
    grad.addColorStop(0.55, '#ff2e88');
    grad.addColorStop(1, '#ffb347');
    g.strokeStyle = grad;
    g.beginPath(); g.arc(cx, cy, r, a0, a0 + (a1 - a0) * f); g.stroke();

    /* marcha */
    g.fillStyle = 'rgba(4,12,19,.82)';
    g.beginPath(); g.arc(cx, 84, 19, 0, Math.PI * 2); g.fill();
    g.strokeStyle = rev ? '#ffb347' : '#28536b'; g.lineWidth = 1.5;
    g.beginPath(); g.arc(cx, 84, 19, 0, Math.PI * 2); g.stroke();
    g.fillStyle = rev ? '#ffb347' : '#e8d5b5';
    g.font = '700 20px "Chakra Petch", sans-serif';
    g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText(gear, cx, 85);

    /* número */
    g.fillStyle = '#eaf6fb';
    g.font = '700 48px "Chakra Petch", sans-serif';
    g.fillText(String(kmh), cx, 136);
    g.fillStyle = '#9fb8c8';
    g.font = '600 14px "Chakra Petch", sans-serif';
    g.fillText('km/h', cx, 160);

    /* estado */
    if (boost) { g.fillStyle = '#7af0ff'; g.font = '700 13px "Chakra Petch", sans-serif'; g.fillText('NITRO', cx, 182); }
    else if (drift) { g.fillStyle = '#ffb347'; g.font = '700 13px "Chakra Petch", sans-serif'; g.fillText('DERIVA', cx, 182); }
    else if (rev) { g.fillStyle = '#ffb347'; g.font = '700 13px "Chakra Petch", sans-serif'; g.fillText('RÉ', cx, 182); }

    /* nitro */
    if (hasNitro) {
      g.fillStyle = '#12242f'; g.fillRect(28, 176, 58, 5);
      g.fillStyle = '#7af0ff'; g.fillRect(28, 176, 58 * (nitro / 20), 5);
      g.fillStyle = '#4d6b7d'; g.font = '600 9px ui-monospace, monospace';
      g.textAlign = 'left'; g.fillText('N2O', 28, 170);
    }
    /* combustível */
    if (fuel >= 0) {
      g.fillStyle = '#12242f'; g.fillRect(214, 176, 58, 5);
      g.fillStyle = fuel < 5 ? '#ff4757' : '#3ddc84';
      g.fillRect(214, 176, 58 * (fuel / 20), 5);
      g.fillStyle = '#4d6b7d'; g.font = '600 9px ui-monospace, monospace';
      g.textAlign = 'right'; g.fillText('FUEL', 272, 170);
    }
    g.textAlign = 'center'; g.textBaseline = 'alphabetic';
  }

  destroy() {
    for (const off of this._off) if (typeof off === 'function') off();
    this._off.length = 0;
    removeEventListener('keydown', this._onKey);
    if (this.minimap.destroy) this.minimap.destroy();
    this.el.remove();
  }
}