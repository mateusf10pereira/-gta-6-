/* ============================================================================
   NEON HARBOR — core/debug.js
   ----------------------------------------------------------------------------
   Bancada de QA dentro do jogo. Só existe em debug.html ou ?debug=1.

   Correções estruturais desta versão:
     • DOIS querySelector + um getContext POR QUADRO. O update buscava o canvas
       e o nó de texto e pedia o contexto 2D a cada frame: ~180 consultas no DOM
       por segundo só para desenhar um gráfico. Tudo resolvido uma vez.
     • GRÁFICO BORRADO. O canvas era 210×36 em pixels de backing store num
       elemento esticado por CSS. Agora acompanha clientWidth e devicePixelRatio.
     • ESCRITA A 60 Hz NUM NÓ OBSERVADO. O cockpit externo escuta #dbg-stats com
       MutationObserver; escrever todo frame acordava ele 60×/s. O texto agora
       sai a 10 Hz e o gráfico continua amostrando a 60.

   O que passa a existir:
     • CINCO ABAS. Mundo, jogador, mundo vivo, render e ferramentas — o painel
       não vira uma coluna de 900 px.
     • MÉTRICAS REAIS. Média, pico e 1% low de frame-time, heap JS, draw calls,
       triângulos, entidades, seed, posição, distrito, superfície e altitude do sol.
     • CONTROLE DE MUNDO. Hora com presets, clima, qualidade, densidade de
       tráfego e pedestres, procurado de 0 a 5 estrelas.
     • DEZ TELEPORTES. Os oito distritos mais marina e píer.
     • ESTADO DO JOGADOR. Dinheiro, cura, invulnerável, morte forçada, reparo,
       combustível, nitro, e spawn de qualquer veículo do catálogo.
     • INTERRUPTORES DE RENDER. Wireframe, sombras, bloom, grão, vinheta e
       pixel ratio — aplicados na hora, sem recarregar.
     • FERRAMENTAS. Benchmark de 5 s, relatório JSON, diagnóstico copiado,
       limpar save, recarregar, e os últimos erros capturados pelo cockpit.

   Contrato preservado (o cockpit de debug.html depende disso):
   #dbg, #dbg-stats com o formato exato, #dbg-graph, #dbg-hour, #dbg-weather,
   botões [data-act="money|heal|god|tp-baia|tp-porto|tp-vila|tp-aero|tp-colinas|tp-pantano"],
   .god, .active, update(engine, renderer, counts).
   Adições: attach(refs), .stats, destroy().
   ========================================================================== */

const CSS_ID = 'dbg-extra-css';
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const HIST = 120;

const TELEPORTS = [
  ['tp-centro', 'Centro', 0, 0], ['tp-baia', 'Baía', 860, 40],
  ['tp-vila', 'Vila', -520, 0], ['tp-porto', 'Porto', 520, 520],
  ['tp-colinas', 'Colinas', -520, -520], ['tp-pantano', 'Pântano', -520, 520],
  ['tp-orbital', 'Orbital', 0, 690], ['tp-aero', 'Aeroporto', 0, 640],
  ['tp-marina', 'Marina', 860, 200], ['tp-pier', 'Píer', 928, 40]
];

const EXTRA_CSS = `
#dbg{max-height:calc(100vh - 132px);overflow-y:auto;padding:0!important;
  font:400 10.5px/1.5 var(--mono,ui-monospace,monospace)!important}
#dbg::-webkit-scrollbar{width:8px}
#dbg::-webkit-scrollbar-track{background:var(--bg2,#081420)}
#dbg::-webkit-scrollbar-thumb{background:var(--line2,#28536b);border-radius:6px;border:2px solid var(--bg2,#081420)}
#dbg::-webkit-scrollbar-thumb:hover{background:var(--teal,#0fd1b2)}
#dbg{scrollbar-width:thin;scrollbar-color:var(--line2,#28536b) var(--bg2,#081420)}
#dbg .dbg-in{padding:9px}
#dbg .dbg-head{display:flex;align-items:center;gap:6px;padding:8px 9px;
  border-bottom:1px solid var(--line,#1c3a4d);background:linear-gradient(90deg,rgba(15,209,178,.14),transparent)}
#dbg .dbg-head b{flex:1;font:700 9px/1 var(--disp,"Chakra Petch",sans-serif);letter-spacing:.2em;color:var(--teal,#0fd1b2)}
#dbg .dbg-head i{width:7px;height:7px;border-radius:50%;background:var(--teal,#0fd1b2);box-shadow:0 0 8px var(--teal,#0fd1b2)}
#dbg .dbg-head button{width:auto!important;margin:0!important;padding:3px 7px!important;font-size:10px!important}
#dbg-stats{white-space:pre-wrap;color:var(--cyan,#7af0ff);font-size:10px;margin:0 0 5px}
#dbg-extra{white-space:pre-wrap;color:var(--text2,#9fb8c8);font-size:9.5px;opacity:.85;margin-bottom:6px}
#dbg-graph{width:100%;height:52px;display:block;background:#061019;border:1px solid var(--line,#1c3a4d);border-radius:6px}
#dbg .dbg-legend{display:flex;gap:8px;margin:4px 0 7px;font-size:8.5px;color:var(--text2,#9fb8c8)}
#dbg .dbg-legend i{display:inline-block;width:8px;height:2px;margin-right:3px;vertical-align:middle}
#dbg .dbg-tabs{display:flex;gap:3px;flex-wrap:wrap;margin-bottom:7px}
#dbg .dbg-tab{width:auto!important;flex:1;margin:0!important;padding:5px 2px!important;
  font:700 8px/1 var(--disp,"Chakra Petch",sans-serif)!important;letter-spacing:.08em}
#dbg .dbg-tab.on{background:var(--teal,#0fd1b2)!important;color:#04121a!important;border-color:var(--teal,#0fd1b2)!important}
#dbg .dbg-pane{display:none}
#dbg .dbg-pane.on{display:block}
#dbg .dbg-sec{font:700 8px/1 var(--disp,"Chakra Petch",sans-serif);letter-spacing:.18em;
  color:var(--sand,#e8d5b5);margin:9px 0 5px;padding-bottom:3px;border-bottom:1px solid var(--line,#1c3a4d)}
#dbg .dbg-sec:first-child{margin-top:0}
#dbg .row{margin:5px 0!important;font-size:9.5px!important;gap:6px}
#dbg .row label{color:var(--text2,#9fb8c8);font-size:9.5px}
#dbg .row output{color:var(--amber,#ffb347);font-size:9.5px;min-width:38px;text-align:right}
#dbg input[type=range]{width:96px!important}
#dbg select{max-width:112px;font-size:9.5px!important;padding:4px 6px!important}
#dbg button{font:600 9.5px/1.2 var(--mono,ui-monospace,monospace)!important;padding:5px 4px!important;margin:2px 0!important}
#dbg button:disabled{opacity:.35;cursor:not-allowed}
#dbg .dbg-grid{display:grid;grid-template-columns:1fr 1fr;gap:4px}
#dbg .dbg-grid.g3{grid-template-columns:repeat(3,1fr)}
#dbg .dbg-grid button{margin:0!important}
#dbg .dbg-on{border-color:var(--ok,#3ddc84)!important;color:var(--ok,#3ddc84)!important}
#dbg .dbg-off{border-color:var(--danger,#ff4757)!important;color:var(--danger,#ff4757)!important}
#dbg .dbg-out{white-space:pre-wrap;font-size:9px;color:var(--text2,#9fb8c8);
  background:#061019;border:1px solid var(--line,#1c3a4d);border-radius:6px;padding:6px;margin-top:5px;min-height:34px}
#dbg .dbg-out b{color:var(--sand,#e8d5b5)}
#dbg .dbg-out .g{color:var(--ok,#3ddc84)} #dbg .dbg-out .y{color:var(--amber,#ffb347)} #dbg .dbg-out .r{color:var(--danger,#ff4757)}
#dbg .dbg-log{max-height:86px;overflow-y:auto;font-size:9px}
#dbg .dbg-log div{padding:2px 0;border-bottom:1px solid rgba(28,58,77,.5);word-break:break-word}
#dbg .dbg-log .error{color:#ffb3ba} #dbg .dbg-log .warn{color:var(--amber,#ffb347)}
#dbg.collapsed .dbg-in{display:none}
`;

function injectCSS() {
  if (document.getElementById(CSS_ID)) return;
  const s = document.createElement('style');
  s.id = CSS_ID;
  s.textContent = EXTRA_CSS;
  document.head.appendChild(s);
}

function download(text, name) {
  const blob = new Blob([text], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1200);
}

export class Debug {
  constructor(active, world) {
    this.active = !!active;
    this.world = world;
    this.god = false;
    this.el = null;
    this._refs = {};
    this.hist = new Array(HIST).fill(16.6);
    this.stats = { avg: 16.6, peak: 16.6, low: 60, samples: 0 };
    if (!this.active) return;

    injectCSS();
    this._renderer = null;
    this._engine = null;
    this._acc = 0;
    this._peak = 0;
    this._bench = null;
    this._wire = false;
    this._collapsed = false;
    this._lastStats = '';
    this._lastExtra = '';
    this._spawnId = 'vela';

    const el = this.el = document.createElement('div');
    el.id = 'dbg';
    el.className = 'on';
    el.innerHTML = `
      <div class="dbg-head"><i></i><b>DEV · QA</b><button type="button" data-act="collapse">—</button></div>
      <div class="dbg-in">
        <div id="dbg-stats">—</div>
        <div id="dbg-extra"></div>
        <canvas id="dbg-graph"></canvas>
        <div class="dbg-legend">
          <span><i style="background:#0fd1b2"></i>frame</span>
          <span><i style="background:#ff2e88"></i>16,6</span>
          <span><i style="background:#ffb347"></i>33,3</span>
        </div>
        <div class="dbg-tabs">
          <button class="dbg-tab on" data-p="world">MUNDO</button>
          <button class="dbg-tab" data-p="player">JOGADOR</button>
          <button class="dbg-tab" data-p="live">VIVO</button>
          <button class="dbg-tab" data-p="render">RENDER</button>
          <button class="dbg-tab" data-p="tools">TOOLS</button>
        </div>

        <div class="dbg-pane on" data-p="world">
          <div class="dbg-sec">RELÓGIO</div>
          <div class="row"><label>Hora</label><input type="range" id="dbg-hour" min="0" max="24" step="0.1" value="17.1"><output id="dbg-hour-o">17:06</output></div>
          <div class="dbg-grid g3">
            <button data-hour="6.4">Alvorada</button><button data-hour="12">Meio-dia</button><button data-hour="18.1">Poente</button>
          </div>
          <div class="dbg-grid" style="margin-top:4px"><button data-hour="21.5">Noite</button><button data-act="timepause">Pausar ciclo</button></div>
          <div class="dbg-sec">CLIMA</div>
          <div class="row"><label>Estado</label><select id="dbg-weather">
            <option value="clear">Limpo</option><option value="rain">Chuva</option>
            <option value="storm">Tempestade</option><option value="fog">Névoa</option></select></div>
          <div class="dbg-grid"><button data-act="bolt">Relâmpago</button><button data-act="dry">Secar chão</button></div>
          <div class="dbg-sec">QUALIDADE</div>
          <div class="row"><label>Tier</label><select id="dbg-quality">
            <option value="auto">Auto</option><option value="low">Baixa</option>
            <option value="med">Média</option><option value="high">Alta</option></select></div>
        </div>

        <div class="dbg-pane" data-p="player">
          <div class="dbg-sec">ESTADO</div>
          <div class="dbg-grid">
            <button data-act="money">+ $500</button><button data-act="heal">Curar</button>
            <button data-act="god">Invulnerável: OFF</button><button data-act="kill">Forçar morte</button>
          </div>
          <div class="dbg-sec">VEÍCULO ATUAL</div>
          <div class="dbg-grid g3">
            <button data-act="repair">Reparar</button><button data-act="refuel">Abastecer</button><button data-act="nitro">Nitro 3</button>
          </div>
          <div class="dbg-grid" style="margin-top:4px">
            <button data-act="burst">Furar pneu</button><button data-act="glass">Quebrar vidro</button>
          </div>
          <div class="dbg-sec">PROCURADO</div>
          <div class="dbg-grid g3">
            <button data-act="heat0">Limpar</button><button data-act="heat2">2★</button><button data-act="heat5">5★</button>
          </div>
          <div class="dbg-sec">TELEPORTE</div>
          <div class="dbg-grid" id="dbg-tp"></div>
        </div>

        <div class="dbg-pane" data-p="live">
          <div class="dbg-sec">DENSIDADE</div>
          <div class="row"><label>Tráfego</label><input type="range" id="dbg-traffic" min="0" max="48" step="1" value="26"><output id="dbg-traffic-o">26</output></div>
          <div class="row"><label>Pedestres</label><input type="range" id="dbg-peds" min="0" max="1" step="0.05" value="1"><output id="dbg-peds-o">100%</output></div>
          <div class="dbg-sec">SPAWN</div>
          <div class="row"><label>Veículo</label><select id="dbg-spawn"></select></div>
          <div class="dbg-grid"><button data-act="spawn">Spawnar</button><button data-act="view">1ª / 3ª pessoa</button></div>
          <div class="dbg-sec">EVENTOS</div>
          <div class="dbg-grid g3">
            <button data-ev="accident">Acidente</button><button data-ev="race">Corrida</button><button data-ev="delivery">Entrega</button>
          </div>
          <div class="dbg-grid" style="margin-top:4px"><button data-ev="robbery">Roubo</button><button data-act="clearev">Limpar eventos</button></div>
        </div>

        <div class="dbg-pane" data-p="render">
          <div class="dbg-sec">PIPELINE</div>
          <div class="dbg-grid">
            <button data-act="wire">Wireframe: OFF</button><button data-act="shadow">Sombras: ON</button>
            <button data-act="bloom">Bloom: ON</button><button data-act="grain">Grão: ON</button>
          </div>
          <div class="dbg-grid" style="margin-top:4px"><button data-act="vignette">Vinheta: ON</button><button data-act="freeze">Congelar cena</button></div>
          <div class="dbg-sec">RESOLUÇÃO</div>
          <div class="row"><label>Pixel ratio</label><input type="range" id="dbg-pr" min="0.5" max="2" step="0.05" value="1"><output id="dbg-pr-o">1.00</output></div>
          <div class="dbg-sec">CÂMERA</div>
          <div class="dbg-grid g3">
            <button data-act="dist-">Perto</button><button data-act="dist+">Longe</button><button data-act="shake">Tremor</button>
          </div>
        </div>

        <div class="dbg-pane" data-p="tools">
          <div class="dbg-sec">BENCHMARK</div>
          <div class="dbg-grid"><button data-act="bench">Rodar 5 s</button><button data-act="report">Relatório</button></div>
          <div class="dbg-out" id="dbg-bench">Sem medição.</div>
          <div class="dbg-sec">SESSÃO</div>
          <div class="dbg-grid">
            <button data-act="copy">Copiar diag</button><button data-act="clearsave">Limpar save</button>
          </div>
          <div class="dbg-grid" style="margin-top:4px"><button data-act="reload">Recarregar</button><button data-act="pause">Pausar jogo</button></div>
          <div class="dbg-sec">ERROS CAPTURADOS</div>
          <div class="dbg-out dbg-log" id="dbg-log">—</div>
        </div>
      </div>`;
    document.getElementById('ui').appendChild(el);

    /* refs resolvidas uma vez */
    this._e = {
      stats: el.querySelector('#dbg-stats'),
      extra: el.querySelector('#dbg-extra'),
      graph: el.querySelector('#dbg-graph'),
      hour: el.querySelector('#dbg-hour'),
      hourO: el.querySelector('#dbg-hour-o'),
      weather: el.querySelector('#dbg-weather'),
      quality: el.querySelector('#dbg-quality'),
      traffic: el.querySelector('#dbg-traffic'),
      trafficO: el.querySelector('#dbg-traffic-o'),
      peds: el.querySelector('#dbg-peds'),
      pedsO: el.querySelector('#dbg-peds-o'),
      spawn: el.querySelector('#dbg-spawn'),
      pr: el.querySelector('#dbg-pr'),
      prO: el.querySelector('#dbg-pr-o'),
      bench: el.querySelector('#dbg-bench'),
      log: el.querySelector('#dbg-log')
    };
    this._g = this._e.graph.getContext('2d');
    this._dpr = 0;

    /* teleportes */
    const tp = el.querySelector('#dbg-tp');
    tp.innerHTML = TELEPORTS.map(([act, label]) => `<button data-act="${act}">${label}</button>`).join('');

    /* catálogo de spawn */
    this._fillSpawn();

    /* abas */
    el.querySelector('.dbg-tabs').addEventListener('click', e => {
      const b = e.target.closest('[data-p]');
      if (!b) return;
      for (const t of el.querySelectorAll('.dbg-tab')) t.classList.toggle('on', t === b);
      for (const p of el.querySelectorAll('.dbg-pane')) p.classList.toggle('on', p.dataset.p === b.dataset.p);
    });

    /* ações */
    el.addEventListener('click', e => {
      const b = e.target.closest('button');
      if (!b) return;
      if (b.dataset.hour !== undefined) { this._setHour(parseFloat(b.dataset.hour)); return; }
      if (b.dataset.ev) { this._forceEvent(b.dataset.ev); return; }
      if (b.dataset.act) this._act(b.dataset.act, b);
    });

    this._e.hour.addEventListener('input', () => this._setHour(parseFloat(this._e.hour.value)));
    this._e.weather.addEventListener('change', () => {
      if (this.world.weather) this.world.weather.force(this._e.weather.value);
    });
    this._e.quality.addEventListener('change', () => this._setQuality(this._e.quality.value));
    this._e.traffic.addEventListener('input', () => {
      const n = parseInt(this._e.traffic.value, 10);
      this._e.trafficO.textContent = String(n);
      const t = this._refs.traffic;
      if (t && t.setDensity) t.setDensity(n);
    });
    this._e.peds.addEventListener('input', () => {
      const v = parseFloat(this._e.peds.value);
      this._e.pedsO.textContent = Math.round(v * 100) + '%';
      const p = this._refs.peds;
      if (p && p.setDensity) p.setDensity(v);
    });
    this._e.spawn.addEventListener('change', () => { this._spawnId = this._e.spawn.value; });
    this._e.pr.addEventListener('input', () => {
      const v = parseFloat(this._e.pr.value);
      this._e.prO.textContent = v.toFixed(2);
      if (this._renderer) { this._renderer.renderer.setPixelRatio(v); this._renderer._size(); }
    });

    this._onKey = e => {
      if (e.code === 'F9') { e.preventDefault(); this._act('collapse'); }
      else if (e.code === 'F10') { e.preventDefault(); this._act('god', el.querySelector('[data-act="god"]')); }
      else if (e.code === 'F11') { e.preventDefault(); this._act('spawn'); }
      else if (e.code === 'F12') { e.preventDefault(); this._act('bench'); }
    };
    addEventListener('keydown', this._onKey);

    this._syncToggles();
    this._logTimer = setInterval(() => this._renderLog(), 1500);
    this._renderLog();
  }

  /* ---------------------------------------------------------------------------
     Ligações opcionais — o que já está em world funciona sem isto
     ------------------------------------------------------------------------ */
  attach(refs) {
    if (!refs || !this.active) return this;
    Object.assign(this._refs, refs);
    if (refs.traffic && refs.traffic.cars) {
      this._e.traffic.value = String(refs.traffic.cars.length);
      this._e.trafficO.textContent = String(refs.traffic.cars.length);
    }
    if (refs.quality) this._e.quality.value = refs.quality.tierName || 'auto';
    if (refs.renderer) this._renderer = refs.renderer;
    this._fillSpawn();
    this._syncToggles();
    return this;
  }

  _fillSpawn() {
    const sel = this._e && this._e.spawn;
    if (!sel) return;
    const cat = this._refs.catalog;
    const ids = cat ? Object.keys(cat) : ['vela', 'corvina', 'tainha', 'cavala', 'guara', 'taxi'];
    sel.innerHTML = ids.map(id => {
      const n = cat && cat[id] ? cat[id].name : id;
      return `<option value="${id}">${n}</option>`;
    }).join('');
    sel.value = this._spawnId;
  }

  /* ---------------------------------------------------------------------------
     Ações
     ------------------------------------------------------------------------ */
  _setHour(h) {
    if (this.world.time) this.world.time.set(h);
    this._e.hour.value = String(h);
    const hh = Math.floor(h), mm = Math.round((h - hh) * 60);
    this._e.hourO.textContent = String(hh).padStart(2, '0') + ':' + String(mm).padStart(2, '0');
  }

  _setQuality(v) {
    if (this._refs.quality) { this._refs.quality.set(v); return; }
    /* fallback real: o select do painel de configurações aplica o tier */
    const sel = document.querySelector('#p-settings select');
    if (sel) { sel.value = v; sel.dispatchEvent(new Event('change', { bubbles: true })); }
  }

  _forceEvent(type) {
    const dyn = this._refs.dyn;
    const g = this.world.game;
    if (!dyn || !dyn.force || !g) return;
    const p = g.playerPos();
    dyn.force(type, p, g);
  }

  _act(act, btn) {
    const w = this.world, g = w.game, car = g && g.playerCar;
    const tp = TELEPORTS.find(t => t[0] === act);
    if (tp && g) { g.teleport(tp[2], tp[3]); return; }

    switch (act) {
      case 'collapse':
        this._collapsed = !this._collapsed;
        this.el.classList.toggle('collapsed', this._collapsed);
        if (btn) btn.textContent = this._collapsed ? '+' : '—';
        break;
      case 'money': if (g) g.addMoney(500); break;
      case 'heal': if (g) g.health = 100; break;
      case 'god':
        this.god = !this.god;
        if (btn) { btn.textContent = 'Invulnerável: ' + (this.god ? 'ON' : 'OFF'); btn.classList.toggle('dbg-on', this.god); }
        break;
      case 'kill':
        if (g) { const was = this.god; this.god = false; g.health = 0; g.die(); this.god = was; }
        break;
      case 'repair': if (car && car.repair) car.repair(100); break;
      case 'refuel': if (car && car.refuel) { car.setFuelEnabled(true); car.refuel(1); } break;
      case 'nitro': if (car && car.applyUpgrade) car.applyUpgrade('nitro', 3); break;
      case 'burst': if (car && car.burstTire && car.tires.length) car.burstTire(0); break;
      case 'glass': if (car && car.breakGlass) car.breakGlass(); break;
      case 'heat0': if (w.police) { w.police.heat = 0; w.police._syncStars(w.police.stars, null); } break;
      case 'heat2': if (w.police && g) { const p = g.playerPos(); w.police.heat = 0; w.police.addHeat(24, p.x, p.z, 'debug'); } break;
      case 'heat5': if (w.police && g) { const p = g.playerPos(); w.police.heat = 0; w.police.addHeat(120, p.x, p.z, 'debug'); } break;
      case 'timepause':
        this._timePaused = !this._timePaused;
        if (w.time) { this._timeScale = w.time.scale; w.time.scale = this._timePaused ? 0 : (this._timeScale || 1 / 60); }
        if (btn) btn.classList.toggle('dbg-on', this._timePaused);
        break;
      case 'bolt':
        if (w.weather) { w.weather.force('storm'); w.weather._nextBolt = 0; }
        break;
      case 'dry': if (w.weather) { w.weather.force('clear'); w.weather.wet = 0; } break;
      case 'spawn': this._spawn(); break;
      case 'view':
        if (this._refs.rig) this._refs.rig.toggleView();
        else {
          dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyV' }));
          setTimeout(() => dispatchEvent(new KeyboardEvent('keyup', { code: 'KeyV' })), 80);
        }
        break;
      case 'clearev': if (this._refs.dyn && this._refs.dyn.clear) this._refs.dyn.clear(); break;
      case 'wire': this._toggleWire(btn); break;
      case 'shadow': this._toggleShadow(btn); break;
      case 'bloom': this._toggleBloom(btn); break;
      case 'grain': this._toggleEl('fx-grain', btn, 'Grão'); break;
      case 'vignette': this._toggleEl('vignette', btn, 'Vinheta'); break;
      case 'freeze':
        this._frozen = !this._frozen;
        if (g) { if (this._frozen) g.pause(); else g.resume(); }
        if (btn) btn.classList.toggle('dbg-on', this._frozen);
        break;
      case 'dist-': if (this._refs.rig) this._refs.rig.cycleDistance(-1); break;
      case 'dist+': if (this._refs.rig) this._refs.rig.cycleDistance(1); break;
      case 'shake': if (this._refs.rig) this._refs.rig.addShake(0.9); break;
      case 'bench': this._startBench(); break;
      case 'report': this._report(); break;
      case 'copy': this._copy(btn); break;
      case 'clearsave':
        try { localStorage.removeItem('nh_save_v1'); localStorage.removeItem('nh_save_v1_bak'); } catch (e) { /* ignora */ }
        if (btn) { btn.textContent = 'Save limpo ✓'; setTimeout(() => { btn.textContent = 'Limpar save'; }, 1400); }
        break;
      case 'reload': location.reload(); break;
      case 'pause': if (g) { if (g.state === 'playing') g.pause(); else g.resume(); } break;
      default: break;
    }
  }

  _spawn() {
    const sp = this._refs.spawner, g = this.world.game;
    if (!sp || !g) return;
    const V = this._refs.Vehicle;
    if (!V) return;
    const p = g.playerPos();
    const v = new V(this._spawnId, p.x + 6, p.z + 6, 0);
    sp.add(v);
    if (this._refs.traffic) this._refs.traffic.release(v, 0);
  }

  _toggleWire(btn) {
    if (!this._renderer) return;
    this._wire = !this._wire;
    const seen = new Set();
    this._renderer.scene.traverse(o => {
      const m = o.material;
      if (!m) return;
      const list = Array.isArray(m) ? m : [m];
      for (const mm of list) { if (!seen.has(mm)) { seen.add(mm); mm.wireframe = this._wire; } }
    });
    if (btn) { btn.textContent = 'Wireframe: ' + (this._wire ? 'ON' : 'OFF'); btn.classList.toggle('dbg-on', this._wire); }
  }

  _toggleShadow(btn) {
    if (!this._renderer) return;
    const r = this._renderer.renderer;
    r.shadowMap.enabled = !r.shadowMap.enabled;
    this._renderer.scene.traverse(o => { if (o.material) { const l = Array.isArray(o.material) ? o.material : [o.material]; for (const m of l) m.needsUpdate = true; } });
    if (btn) { btn.textContent = 'Sombras: ' + (r.shadowMap.enabled ? 'ON' : 'OFF'); btn.classList.toggle('dbg-off', !r.shadowMap.enabled); }
  }

  _toggleBloom(btn) {
    if (!this._renderer) return;
    this._renderer.useComposer = !this._renderer.useComposer;
    if (btn) { btn.textContent = 'Bloom: ' + (this._renderer.useComposer ? 'ON' : 'OFF'); btn.classList.toggle('dbg-off', !this._renderer.useComposer); }
  }

  _toggleEl(id, btn, label) {
    const el = document.getElementById(id);
    if (!el) return;
    const on = el.style.display === 'none';
    el.style.display = on ? '' : 'none';
    if (btn) { btn.textContent = label + ': ' + (on ? 'ON' : 'OFF'); btn.classList.toggle('dbg-off', !on); }
  }

  _syncToggles() {
    const q = this._e.quality;
    q.disabled = false;
    const hasTraffic = !!this._refs.traffic;
    this._e.traffic.disabled = !hasTraffic;
    this._e.peds.disabled = !this._refs.peds;
    this._e.spawn.disabled = !(this._refs.spawner && this._refs.Vehicle);
  }

  /* ---------------------------------------------------------------------------
     Benchmark e relatório
     ------------------------------------------------------------------------ */
  _startBench() {
    if (this._bench) return;
    this._bench = { t: 0, samples: [] };
    this._e.bench.textContent = 'Medindo 5 s… dirija para estressar o streaming.';
  }

  _finishBench() {
    const s = this._bench.samples.slice().sort((a, b) => a - b);
    this._bench = null;
    if (!s.length) { this._e.bench.textContent = 'Sem amostras — o jogo estava pausado?'; return; }
    const avg = s.reduce((a, b) => a + b, 0) / s.length;
    const low = s[Math.max(0, Math.floor(s.length * 0.01))];
    const grade = avg >= 55 ? ['EXCELENTE', 'g'] : avg >= 42 ? ['BOM', 'g'] : avg >= 28 ? ['ACEITÁVEL', 'y'] : ['ABAIXO DO ALVO', 'r'];
    this.stats.low = low;
    this._e.bench.innerHTML =
      `amostras <b>${s.length}</b>\nmédia <b>${avg.toFixed(1)} fps</b>\nmínima <b>${s[0].toFixed(1)} fps</b>\n1% low <b>${low.toFixed(1)} fps</b>\nveredito <span class="${grade[1]}">${grade[0]}</span>`;
  }

  _diag() {
    const w = this.world, g = w.game;
    const p = g ? g.playerPos() : { x: 0, z: 0 };
    return {
      gerado: new Date().toISOString(),
      build: '0.2 · fase 2 · debug',
      seed: w.city ? w.city.seed : null,
      pos: { x: +p.x.toFixed(1), z: +p.z.toFixed(1) },
      distrito: w.city ? w.city.districtAt(p.x, p.z) : null,
      hora: w.time ? w.time.clock : null,
      clima: w.weather ? w.weather.label : null,
      wet: w.weather ? +w.weather.wet.toFixed(2) : null,
      procurado: w.police ? w.police.stars : 0,
      dinheiro: g ? g.money : null,
      vida: g ? g.health : null,
      carro: g && g.playerCar ? g.playerCar.toJSON() : null,
      metricas: this.stats,
      render: this._renderer ? {
        calls: this._renderer.info.render.calls,
        tris: this._renderer.info.render.triangles,
        pixelRatio: this._renderer.renderer.getPixelRatio(),
        sombras: this._renderer.renderer.shadowMap.enabled,
        bloom: this._renderer.useComposer
      } : null,
      settings: (() => { try { return JSON.parse(localStorage.getItem('nh_settings_v1') || 'null'); } catch (e) { return null; } })(),
      save: (() => { try { return JSON.parse(localStorage.getItem('nh_save_v1') || 'null'); } catch (e) { return null; } })(),
      log: (window.__NH_LOG || []).slice(-120)
    };
  }

  _report() {
    download(JSON.stringify(this._diag(), null, 2), 'neon-harbor-report-' + Date.now() + '.json');
  }

  _copy(btn) {
    const text = JSON.stringify(this._diag(), null, 2);
    const done = () => { if (btn) { btn.textContent = 'Copiado ✓'; setTimeout(() => { btn.textContent = 'Copiar diag'; }, 1400); } };
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(done, done);
    else {
      const ta = document.createElement('textarea');
      ta.value = text; ta.style.cssText = 'position:fixed;opacity:0';
      document.body.appendChild(ta); ta.select();
      try { document.execCommand('copy'); done(); } catch (e) { /* bloqueado */ }
      ta.remove();
    }
  }

  _renderLog() {
    const log = window.__NH_LOG;
    if (!log || !log.length) { this._e.log.textContent = 'Nenhum erro capturado.'; return; }
    const bad = log.filter(e => e.level === 'error' || e.level === 'warn').slice(-8).reverse();
    if (!bad.length) { this._e.log.textContent = 'Console limpo ✓'; return; }
    this._e.log.innerHTML = bad.map(e =>
      `<div class="${e.level}">${e.level === 'error' ? '✕' : '▲'} ${String(e.text).slice(0, 120).replace(/[<>&]/g, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' }[c]))}</div>`
    ).join('');
  }

  /* ---------------------------------------------------------------------------
     Frame
     ------------------------------------------------------------------------ */
  update(engine, renderer, counts) {
    if (!this.active) return;
    this._engine = engine;
    if (!this._renderer && renderer) {
      this._renderer = renderer;
      this._e.pr.value = String(renderer.renderer.getPixelRatio());
      this._e.prO.textContent = renderer.renderer.getPixelRatio().toFixed(2);
      this._syncToggles();
    }

    const ms = engine.frameMs;
    this.hist.push(ms); this.hist.shift();
    if (ms > this._peak) this._peak = ms;
    if (this._bench) {
      this._bench.t += 1 / 60;
      this._bench.samples.push(engine.fps);
      if (this._bench.t >= 5) this._finishBench();
    }

    this._drawGraph();

    /* texto a 10 Hz: o cockpit observa este nó e não precisa de 60 escritas/s */
    this._acc += ms / 1000;
    if (this._acc < 0.1) return;
    this._acc = 0;

    const info = renderer ? renderer.info.render : { calls: 0, triangles: 0 };
    const line = `${engine.fps.toFixed(0)} fps · ${ms.toFixed(1)} ms · ${info.calls} calls · ${(info.triangles / 1000).toFixed(0)}k tris\n${counts || this._fallbackCounts()}`;
    if (line !== this._lastStats) { this._e.stats.textContent = line; this._lastStats = line; }

    let sum = 0;
    for (let i = 0; i < HIST; i++) sum += this.hist[i];
    this.stats.avg = sum / HIST;
    this.stats.peak = this._peak;
    this.stats.samples++;

    const extra = this._extra();
    if (extra !== this._lastExtra) { this._e.extra.textContent = extra; this._lastExtra = extra; }
    this._peak = 0;
  }

  _fallbackCounts() {
    const w = this.world;
    const t = this._refs.traffic, p = this._refs.peds;
    const cars = t ? t.cars.length : 0;
    const peds = p ? p.peds.length : 0;
    const clock = w.time ? w.time.clock : '00:00';
    const wx = w.weather ? w.weather.label : 'Céu limpo';
    const tier = this._refs.quality ? this._refs.quality.tierName : 'auto';
    return `${cars} carros · ${peds} peds · ${clock} · ${wx} · tier ${tier}`;
  }

  _extra() {
    const w = this.world, g = w.game;
    const p = g ? g.playerPos() : { x: 0, z: 0 };
    const dist = w.city ? w.city.districtAt(p.x, p.z) : '—';
    const surf = w.city && w.city.surfaceAt ? w.city.surfaceAt(p.x, p.z).kind : '—';
    const heap = performance.memory ? (performance.memory.usedJSHeapSize / 1048576).toFixed(0) + ' MB' : 'n/d';
    const pol = w.police;
    const heat = pol ? `${pol.stars}★ (${pol.heat.toFixed(0)})` : '0★';
    const car = g && g.playerCar;
    const veh = car ? `${car.id} ${car.kmh.toFixed(0)}km/h ${car.gearLabel} hp${Math.round(car.health)}` : 'a pé';
    return `avg ${this.stats.avg.toFixed(1)}ms · pico ${this.stats.peak.toFixed(1)}ms · heap ${heap}\n`
      + `${dist} · ${surf} · x${p.x.toFixed(0)} z${p.z.toFixed(0)}\n`
      + `${veh} · ${heat} · seed ${w.city ? w.city.seed : '—'}`;
  }

  _drawGraph() {
    const cv = this._e.graph, g = this._g;
    const dpr = Math.min(2, devicePixelRatio || 1);
    const w = cv.clientWidth || 210, h = 52;
    if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) {
      cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr);
      this._dpr = dpr;
    }
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, w, h);
    g.fillStyle = '#061019'; g.fillRect(0, 0, w, h);

    const max = 42;
    const yOf = v => h - Math.min(h - 2, (v / max) * h);

    g.strokeStyle = 'rgba(28,58,77,.8)'; g.lineWidth = 1;
    for (let k = 1; k < 4; k++) { const y = (h / 4) * k; g.beginPath(); g.moveTo(0, y); g.lineTo(w, y); g.stroke(); }

    const step = w / (HIST - 1);
    g.beginPath(); g.moveTo(0, h);
    for (let i = 0; i < HIST; i++) g.lineTo(i * step, yOf(this.hist[i]));
    g.lineTo(w, h); g.closePath();
    const grad = g.createLinearGradient(0, 0, 0, h);
    grad.addColorStop(0, 'rgba(15,209,178,.5)'); grad.addColorStop(1, 'rgba(15,209,178,.03)');
    g.fillStyle = grad; g.fill();

    g.beginPath();
    for (let i = 0; i < HIST; i++) { const y = yOf(this.hist[i]); i ? g.lineTo(i * step, y) : g.moveTo(0, y); }
    g.strokeStyle = '#0fd1b2'; g.lineWidth = 1.4; g.stroke();

    g.setLineDash([3, 3]);
    g.strokeStyle = 'rgba(255,46,136,.8)';
    g.beginPath(); g.moveTo(0, yOf(16.6)); g.lineTo(w, yOf(16.6)); g.stroke();
    g.strokeStyle = 'rgba(255,179,71,.55)';
    g.beginPath(); g.moveTo(0, yOf(33.3)); g.lineTo(w, yOf(33.3)); g.stroke();
    g.setLineDash([]);
  }

  destroy() {
    if (!this.active) return;
    clearInterval(this._logTimer);
    removeEventListener('keydown', this._onKey);
    if (this._wire && this._renderer) this._toggleWire(null);
    this.el.remove();
    this.active = false;
  }
}