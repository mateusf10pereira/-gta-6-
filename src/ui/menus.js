import { save } from '../core/save.js';
import { districtAt } from '../world/districts.js';
import { events } from '../core/events.js';

/* ============================================================================
   NEON HARBOR — ui/menus.js
   ----------------------------------------------------------------------------
   Título, pausa, morte, créditos, controles e confirmação. A moldura fora do
   jogo — e o lugar onde o jogador decide arriscar o próprio progresso.

   Correções e ganhos desta versão:
     • "NOVO JOGO" NÃO APAGA MAIS SEM AVISAR. Antes, um clique chamava
       save.clear() e destruía a campanha. Agora existe diálogo de confirmação
       com o resumo do que será perdido, foco preso e Esc cancelando.
     • CONTINUAR MOSTRA O QUE VOCÊ ESTÁ CONTINUANDO. Dinheiro, hora, distrito e
       data do save aparecem no botão — ninguém entra no escuro.
     • PAUSA VIRA PAINEL DE ESTADO. Dinheiro, vida, distrito, hora, clima,
       procurado, tempo de sessão e FPS, lidos ao vivo, mais atalhos reais para
       mapa, visão e modo foto.
     • MORTE COM CAUSA E CONTAGEM. O painel mostra o que te derrubou (queda,
       afogamento, atropelamento) e uma barra que corre junto com o respawn.
     • NAVEGAÇÃO DE TECLADO. Foco automático ao abrir, Tab preso no painel,
       setas percorrem os botões, Esc fecha sub-telas no título.
     • CONTROLES EM ABAS. Teclado/mouse, gamepad e touch, cada um com sua
       lista completa — incluindo agachar, rolar, primeira pessoa e modo foto.
     • RESTAURAR PADRÕES. As configurações voltam ao padrão e são reaplicadas
       no áudio e na qualidade na hora, sem recarregar a página.

   Contrato preservado: new Menus(root, {settings, audio, quality, engine, game}),
   show(name), refreshContinue(enabled), #t-continue / #t-new / #t-settings /
   #t-credits / #p-resume / #p-save / #p-settings / #p-title / #c-back / #h-back.
   Adições: attach(refs), confirm(opts), setDeathCause(text), destroy().
   ========================================================================== */

const BUILD = 'BUILD 0.2 · FASE 2 · MUNDO VIVO';
const RESPAWN_MS = 2800;

/* espelha os padrões de settings.js para o botão "restaurar" */
const DEFAULTS = {
  quality: 'auto', master: 0.9, music: 0.5, sfx: 0.9,
  sensitivity: 1, invertY: false, reduceMotion: false, showFps: false
};

const TIPS = [
  'Segure Espaço na curva: o freio de mão solta a traseira e a Mara deriva.',
  'V alterna entre primeira e terceira pessoa. O carro tem hood-cam própria.',
  'Ctrl agacha, Q rola. Correndo contra uma mureta, ela apoia e passa por cima.',
  'A Rodovia Orbital liga os oito distritos sem um único semáforo.',
  'Chuva deixa o asfalto reflexivo — e a freada mais longa. Antecipe.',
  'Lanchas e jets ficam atracados na Marina Coral, a leste da Baía.',
  'M abre o mapa. Clique em qualquer ponto para marcar uma rota.',
  'Testemunha liga para a polícia. Trocar de carro confunde a descrição.',
  'F8 limpa a tela inteira para você enquadrar a cidade.',
  'O pôr do sol de Neon Harbor dura poucos minutos. Vale parar e olhar.'
];

const CSS_ID = 'menus-extra-css';
const EXTRA_CSS = `
.panel.wide{width:min(640px,94vw)}
.panel:focus{outline:none}

/* ---- título ---- */
#title .mn-save{display:none;margin:0 0 10px;padding:9px 13px;border-radius:10px;text-align:left;
  background:rgba(4,12,19,.72);border:1px solid var(--line);border-left:3px solid var(--teal);
  backdrop-filter:blur(6px);-webkit-backdrop-filter:blur(6px)}
#title .mn-save.on{display:block}
#title .mn-save u{display:block;text-decoration:none;font:700 8.5px/1 var(--disp);letter-spacing:.2em;color:var(--teal);margin-bottom:5px}
#title .mn-save b{display:block;font:700 13px/1.2 var(--disp);letter-spacing:.04em;color:var(--text)}
#title .mn-save span{display:block;margin-top:3px;font:500 10px/1.4 var(--mono);color:var(--text2)}
#title .mn-tip{position:relative;z-index:3;margin:16px auto 0;max-width:min(430px,86vw);min-height:2.8em;
  font:400 11.5px/1.5 var(--body);color:rgba(234,246,251,.72);text-align:center;transition:opacity .35s}
#title .mn-tip.fade{opacity:0}
#title .mn-build{position:absolute;z-index:3;bottom:calc(30px + env(safe-area-inset-bottom));width:100%;text-align:center;
  font:600 9px/1 var(--mono);letter-spacing:.24em;color:rgba(159,184,200,.5)}
#title.on .title-btns .btn:nth-child(5){animation:btn-in .5s var(--ease-out) both;animation-delay:.48s}
.mn-flick{animation:mn-flick 3.6s steps(2) infinite}
.mn-flick:nth-child(3n){animation-delay:1.2s}
.mn-flick:nth-child(4n){animation-delay:2.3s}
@keyframes mn-flick{0%,74%{opacity:.9}75%,88%{opacity:.22}89%,100%{opacity:.9}}
.mn-boat{animation:mn-boat 54s linear infinite}
@keyframes mn-boat{from{transform:translateX(-140px)}to{transform:translateX(1340px)}}
.mn-plane{animation:mn-plane 38s linear infinite}
@keyframes mn-plane{from{transform:translate(1300px,0)}to{transform:translate(-160px,26px)}}
.mn-beacon{animation:mn-beacon 1.6s ease-in-out infinite}
@keyframes mn-beacon{0%,100%{opacity:1}50%{opacity:.15}}

/* ---- pausa ---- */
.mn-stats{display:grid;grid-template-columns:repeat(4,1fr);gap:6px;margin:4px 0 10px}
.mn-stat{background:rgba(14,34,49,.7);border:1px solid var(--line);border-radius:9px;padding:7px 8px}
.mn-stat u{display:block;text-decoration:none;font:700 8px/1 var(--disp);letter-spacing:.16em;color:var(--text2);margin-bottom:5px}
.mn-stat b{display:block;font:700 13px/1.1 var(--mono);color:var(--text);word-break:break-word}
.mn-stat.money b{color:var(--ok)} .mn-stat.hp b{color:var(--teal)}
.mn-stat.heat b{color:var(--amber)} .mn-stat.place b{color:var(--cyan);font-size:11px}
.mn-quick{display:grid;grid-template-columns:repeat(3,1fr);gap:6px;margin-bottom:4px}
.mn-quick .btn{margin:0;padding:10px 6px;font-size:11.5px;letter-spacing:.06em}
.mn-note{font:400 10.5px/1.5 var(--body);color:var(--text2);margin:8px 0 0;padding:7px 10px;
  border-radius:8px;background:rgba(14,34,49,.55);border-left:2px solid var(--line2)}
.mn-note b{color:var(--amber)}
.mn-reset{margin-top:8px}

/* ---- morte ---- */
#death .mn-cause{font:700 11px/1 var(--disp);letter-spacing:.18em;color:var(--amber);margin:2px 0 12px}
#death .mn-bar{height:5px;border-radius:999px;background:var(--surface2);border:1px solid var(--line);overflow:hidden;margin:16px 0 8px}
#death .mn-bar i{display:block;height:100%;width:100%;background:linear-gradient(90deg,var(--danger),var(--mag))}
#death.on .mn-bar i{animation:mn-respawn ${RESPAWN_MS}ms linear forwards}
@keyframes mn-respawn{from{width:100%}to{width:0%}}
#death .mn-respawn{font:600 9.5px/1 var(--mono);letter-spacing:.18em;color:var(--text2)}
#death .mn-tip{margin-top:14px;font:400 11.5px/1.5 var(--body);color:var(--text2);opacity:.85}

/* ---- créditos ---- */
.mn-sec{margin:0 0 14px}
.mn-sec h4{margin:0 0 5px;font:700 10px/1 var(--disp);letter-spacing:.2em;color:var(--teal)}
.mn-sec p{margin:0;font:400 12.5px/1.65 var(--body);color:var(--text2)}
.mn-sec p b{color:var(--sand)}
.mn-cast{display:flex;flex-wrap:wrap;gap:5px;margin-top:6px}
.mn-cast span{font:600 10.5px/1 var(--body);color:var(--sand);background:rgba(14,58,70,.6);
  border:1px solid var(--line);border-radius:999px;padding:5px 9px}
.mn-swatches{display:flex;gap:5px;margin-top:7px}
.mn-swatches i{width:26px;height:14px;border-radius:4px;border:1px solid rgba(0,0,0,.4)}

/* ---- controles ---- */
.mn-tabs{display:flex;gap:5px;margin-bottom:12px;flex-wrap:wrap}
.mn-tab{font:600 10px/1 var(--disp);letter-spacing:.12em;color:var(--text2);background:transparent;
  border:1px solid var(--line);border-radius:999px;padding:7px 12px;cursor:pointer;transition:.14s}
.mn-tab.on{color:#050d14;background:var(--sand);border-color:var(--sand)}
.mn-tab:hover{border-color:var(--cyan)}
.mn-pane{display:none} .mn-pane.on{display:block}

/* ---- confirmação ---- */
#confirm .panel{border-color:var(--danger);box-shadow:var(--lift),0 0 40px rgba(255,71,87,.24)}
#confirm .panel::before{background:linear-gradient(90deg,transparent,var(--danger),var(--mag),transparent)}
#confirm h2{color:var(--danger)} #confirm h2::after{background:linear-gradient(90deg,rgba(255,71,87,.5),transparent)}
#confirm .mn-warn{font:400 13px/1.65 var(--body);color:var(--text2);margin-bottom:12px}
#confirm .mn-lost{padding:10px 12px;border-radius:9px;background:rgba(60,10,22,.5);border:1px solid rgba(255,71,87,.35);
  font:600 11px/1.6 var(--mono);color:var(--sand);margin-bottom:14px}
#confirm .mn-row{display:grid;grid-template-columns:1fr 1fr;gap:8px}
#confirm .mn-row .btn{margin:0}
#confirm .btn.danger{background:linear-gradient(90deg,var(--danger),#a8202c);border-color:var(--danger);color:#fff}
#confirm .btn.danger:hover{color:#fff;box-shadow:0 0 26px rgba(255,71,87,.55)}

@media (max-width:760px){
  .mn-stats{grid-template-columns:repeat(2,1fr)}
  .mn-quick{grid-template-columns:1fr 1fr}
  #title .mn-build{bottom:calc(26px + env(safe-area-inset-bottom));font-size:8px;letter-spacing:.16em}
  #title .mn-tip{font-size:11px;margin-top:12px}
}
@media (prefers-reduced-motion:reduce){
  .mn-flick,.mn-boat,.mn-plane,.mn-beacon{animation:none}
  #death.on .mn-bar i{animation:none;width:0}
}
`;

function injectCSS() {
  if (document.getElementById(CSS_ID)) return;
  const s = document.createElement('style');
  s.id = CSS_ID;
  s.textContent = EXTRA_CSS;
  document.head.appendChild(s);
}

const SKYLINE = `
<svg class="skyline" viewBox="0 0 1200 400" preserveAspectRatio="xMidYMax slice" aria-hidden="true">
  <defs>
    <linearGradient id="mn-far" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#16303f"/><stop offset="1" stop-color="#0a1a26"/>
    </linearGradient>
    <linearGradient id="mn-near" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#0b1a26"/><stop offset="1" stop-color="#03080e"/>
    </linearGradient>
    <linearGradient id="mn-haze" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="rgba(255,138,80,0)"/><stop offset="1" stop-color="rgba(255,46,136,.22)"/>
    </linearGradient>
  </defs>
  <rect x="0" y="210" width="1200" height="190" fill="url(#mn-haze)"/>
  <g class="mn-plane" opacity=".7">
    <path d="M0 60 l14 3 l-4 4 l-12 -3 z" fill="#9fb8c8"/>
    <circle class="mn-beacon" cx="12" cy="63" r="1.8" fill="#ff4757"/>
  </g>
  <g fill="url(#mn-far)" opacity=".55">
    <rect x="30" y="196" width="52" height="204"/><rect x="120" y="164" width="40" height="236"/>
    <rect x="210" y="212" width="62" height="188"/><rect x="330" y="140" width="46" height="260"/>
    <rect x="430" y="186" width="54" height="214"/><rect x="540" y="120" width="50" height="280"/>
    <rect x="650" y="176" width="58" height="224"/><rect x="760" y="150" width="44" height="250"/>
    <rect x="860" y="200" width="60" height="200"/><rect x="970" y="132" width="48" height="268"/>
    <rect x="1070" y="182" width="56" height="218"/>
  </g>
  <g class="mn-boat" opacity=".55">
    <path d="M0 246 l26 0 l-4 7 l-18 0 z" fill="#0b1a26"/>
    <rect x="9" y="238" width="7" height="8" fill="#0b1a26"/>
    <circle class="mn-beacon" cx="13" cy="236" r="1.6" fill="#3ddc84"/>
  </g>
  <g fill="url(#mn-near)">
    <rect x="0" y="150" width="70" height="250"/><rect x="80" y="96" width="55" height="304"/>
    <rect x="145" y="170" width="80" height="230"/><rect x="235" y="60" width="60" height="340"/>
    <rect x="305" y="130" width="70" height="270"/><rect x="385" y="24" width="72" height="376"/>
    <rect x="467" y="112" width="58" height="288"/><rect x="535" y="70" width="80" height="330"/>
    <rect x="625" y="42" width="66" height="358"/><rect x="701" y="122" width="76" height="278"/>
    <rect x="787" y="80" width="60" height="320"/><rect x="857" y="150" width="80" height="250"/>
    <rect x="947" y="52" width="64" height="348"/><rect x="1021" y="122" width="70" height="278"/>
    <rect x="1101" y="88" width="99" height="312"/>
  </g>
  <g fill="#19e3ff">
    <rect class="mn-flick" x="397" y="44" width="7" height="7"/><rect class="mn-flick" x="417" y="76" width="7" height="7"/>
    <rect class="mn-flick" x="547" y="92" width="7" height="7"/><rect class="mn-flick" x="640" y="62" width="7" height="7"/>
    <rect class="mn-flick" x="960" y="72" width="7" height="7"/><rect class="mn-flick" x="250" y="80" width="7" height="7"/>
    <rect class="mn-flick" x="1035" y="140" width="7" height="7"/><rect class="mn-flick" x="95" y="116" width="7" height="7"/>
  </g>
  <g fill="#ff2e88">
    <rect class="mn-flick" x="427" y="112" width="7" height="7"/><rect class="mn-flick" x="580" y="120" width="7" height="7"/>
    <rect class="mn-flick" x="660" y="100" width="7" height="7"/><rect class="mn-flick" x="800" y="100" width="7" height="7"/>
    <rect class="mn-flick" x="320" y="150" width="7" height="7"/><rect class="mn-flick" x="1120" y="110" width="7" height="7"/>
  </g>
  <g fill="#ffb347" opacity=".8">
    <rect class="mn-flick" x="163" y="196" width="6" height="6"/><rect class="mn-flick" x="880" y="176" width="6" height="6"/>
    <rect class="mn-flick" x="482" y="140" width="6" height="6"/>
  </g>
  <g stroke="#03080e" stroke-width="7" fill="none" stroke-linecap="round">
    <path d="M100 400 Q104 320 96 290"/><path d="M96 290 Q60 270 40 282"/><path d="M96 290 Q130 268 152 280"/>
    <path d="M96 290 Q88 252 70 242"/><path d="M96 290 Q110 252 128 244"/>
    <path d="M1120 400 Q1116 310 1126 280"/><path d="M1126 280 Q1090 260 1070 272"/><path d="M1126 280 Q1160 258 1182 270"/>
    <path d="M1126 280 Q1118 242 1100 232"/><path d="M1126 280 Q1140 242 1158 234"/>
  </g>
</svg>`;

export class Menus {
  constructor(root, { settings, audio, quality, engine, game }) {
    injectCSS();
    this.root = root;
    this.game = game;
    this.audio = audio;
    this.settings = settings;
    this.quality = quality;
    this.engine = engine || null;
    this._refs = {};
    this._fromTitle = false;
    this._confirmReturn = 'title';
    this._confirmFn = null;
    this._deathCause = '';
    this._startedAt = 0;
    this._tipIdx = 0;

    const mk = (id, html, wide) => {
      const d = document.createElement('div');
      d.id = id;
      d.className = 'screen';
      d.innerHTML = html;
      if (wide) d.querySelector('.panel')?.classList.add('wide');
      root.appendChild(d);
      return d;
    };

    /* ---------------- TÍTULO ---------------- */
    this.title = mk('title', `${SKYLINE}
      <div class="title-card">
        <div class="title-logo">NEON HARBOR</div>
        <div class="title-sub">CRIME CITY</div>
        <div class="title-tag">Costa Serena espera por você, Mara.</div>
      </div>
      <div class="title-btns">
        <div class="mn-save" id="t-save"><u>PROGRESSO SALVO</u><b id="t-save-main">—</b><span id="t-save-sub">—</span></div>
        <button class="btn primary" id="t-continue">Continuar</button>
        <button class="btn" id="t-new">Novo jogo</button>
        <button class="btn ghost" id="t-settings">Configurações</button>
        <button class="btn ghost" id="t-help">Controles</button>
        <button class="btn ghost" id="t-credits">Créditos</button>
      </div>
      <div class="mn-tip" id="t-tip"></div>
      <div class="title-foot">WASD mover · E entrar no carro · Espaço pular / freio de mão · V visão · M mapa · F1 controles</div>
      <div class="mn-build">${BUILD}</div>`);

    /* ---------------- PAUSA ---------------- */
    this.pause = mk('pause', `
      <div class="panel" role="dialog" aria-modal="true" aria-labelledby="p-h">
        <h2 id="p-h">PAUSA</h2>
        <div class="mn-stats" id="p-stats"></div>
        <button class="btn primary" id="p-resume">Voltar à cidade</button>
        <div class="mn-quick">
          <button class="btn" id="p-map">Mapa</button>
          <button class="btn" id="p-view">Visão</button>
          <button class="btn" id="p-photo">Modo foto</button>
        </div>
        <button class="btn" id="p-save">Salvar agora</button>
        <h3>CONFIGURAÇÕES</h3>
        <div id="p-settings"></div>
        <button class="btn ghost mn-reset" id="p-reset">Restaurar padrões</button>
        <h3>CONTROLES</h3>
        <div class="keys">
          <b>WASD</b><span>mover / dirigir</span>
          <b>Mouse</b><span>câmera</span>
          <b>E</b><span>entrar / sair do veículo</span>
          <b>Espaço</b><span>pular · freio de mão</span>
          <b>Ctrl</b><span>agachar · mergulhar</span>
          <b>Q</b><span>rolar / esquivar</span>
          <b>V</b><span>primeira / terceira pessoa</span>
          <b>M</b><span>mapa completo</span>
        </div>
        <button class="btn ghost" id="p-help" style="margin-top:10px">Todos os controles</button>
        <div class="mn-note">Seu progresso é <b>salvo automaticamente</b> ao sair para o título.</div>
        <button class="btn ghost" id="p-title" style="margin-top:8px">Voltar ao título</button>
      </div>`);

    /* ---------------- MORTE ---------------- */
    this.death = mk('death', `
      <div class="panel" role="alertdialog" aria-modal="true" aria-labelledby="d-h">
        <h2 id="d-h">A MARÉ TE DERRUBOU</h2>
        <div class="mn-cause" id="d-cause">CAUSA DESCONHECIDA</div>
        <p>Você acordou na Clínica Coral. Custo do atendimento: <b style="color:var(--danger)">$100</b>.<br>
        A cidade não esquece — mas te dá outra chance.</p>
        <div class="mn-bar"><i></i></div>
        <div class="mn-respawn">REANIMANDO…</div>
        <div class="mn-tip" id="d-tip"></div>
      </div>`);

    /* ---------------- CRÉDITOS ---------------- */
    this.credits = mk('credits', `
      <div class="panel credits wide" role="dialog" aria-modal="true" aria-labelledby="c-h">
        <h2 id="c-h">CRÉDITOS</h2>
        <div class="mn-sec"><h4>O MUNDO</h4>
          <p><b>NEON HARBOR: CRIME CITY</b> — action-adventure criminal em mundo aberto tropical, rodando inteiro no navegador.
          Oito distritos de Costa Serena: Centro Aurora, Baía Coral, Vila Sombra, Porto Ferro, Colinas Verde-Ouro,
          Rodovia Orbital, Pântano Sereno e Aeroporto Aurora.</p></div>
        <div class="mn-sec"><h4>TECNOLOGIA</h4>
          <p>Three.js r160 via importmap · ES modules nativos, <b>sem build e sem bundler</b> ·
          Web Audio para motor, ambiente, SFX e a rádio generativa · Canvas 2D para minimapa, mapa e texturas ·
          LocalStorage versionado para o save · Service Worker para offline · instancing, pooling e hash espacial para performance.</p></div>
        <div class="mn-sec"><h4>ELENCO</h4>
          <div class="mn-cast">
            <span>Mara Vex</span><span>Dante Rios</span><span>Vitor Salgueiro</span><span>Nara "Vé" Quirino</span>
            <span>Tomé "Bitola" Sanches</span><span>Delegada Célia Duarte</span><span>Selma Prata</span><span>DJ Ostra</span>
          </div></div>
        <div class="mn-sec"><h4>RÁDIO</h4>
          <p><b>Maré FM 88.7</b> — synthwave costeiro gerado por sequenciador lookahead: kick, baixo serrado, pads e arp,
          trocar de faixa a cada 64 tempos. Nenhuma gravação de terceiros.</p></div>
        <div class="mn-sec"><h4>DIREÇÃO DE ARTE</h4>
          <p>Abissal e petróleo como campo dominante; ciano elétrico, magenta e âmbar como acentos; areia quente e ardósia fria separando as superfícies.</p>
          <div class="mn-swatches">
            <i style="background:#050d14"></i><i style="background:#0e3a46"></i><i style="background:#19e3ff"></i>
            <i style="background:#ff2e88"></i><i style="background:#ffb347"></i><i style="background:#0fd1b2"></i>
            <i style="background:#e8d5b5"></i><i style="background:#9fb8c8"></i>
          </div></div>
        <div class="mn-sec"><h4>ORIGINALIDADE</h4>
          <p>Cidade, frota, personagens, letreiros, trilha e interface são criações originais deste projeto, geradas por código.
          Nenhum asset, marca, mapa ou elemento de franquias existentes é utilizado.</p></div>
        <div class="mn-sec"><h4>LICENÇA</h4><p>MIT · ${BUILD}</p></div>
        <button class="btn" id="c-back">Voltar</button>
      </div>`, true);

    /* ---------------- CONTROLES ---------------- */
    this.help = mk('help', `
      <div class="panel wide" role="dialog" aria-modal="true" aria-labelledby="h-h">
        <h2 id="h-h">CONTROLES</h2>
        <div class="mn-tabs" id="h-tabs">
          <button class="mn-tab on" data-p="kb">TECLADO &amp; MOUSE</button>
          <button class="mn-tab" data-p="pad">GAMEPAD</button>
          <button class="mn-tab" data-p="touch">TOUCH</button>
        </div>
        <div class="mn-pane on" data-p="kb"><div class="keys">
          <b>W A S D</b><span>mover · acelerar · dirigir</span>
          <b>Mouse</b><span>câmera (clique na tela para travar o cursor)</span>
          <b>Roda</b><span>distância da câmera em terceira pessoa</span>
          <b>E</b><span>entrar / sair de qualquer veículo</span>
          <b>Espaço</b><span>pular a pé · freio de mão no carro</span>
          <b>Shift</b><span>sprint (gasta fôlego)</span>
          <b>Ctrl / C</b><span>agachar · mergulhar na água</span>
          <b>Q</b><span>rolar / esquivar</span>
          <b>V</b><span>primeira / terceira pessoa</span>
          <b>N</b><span>nitro (se instalado na oficina)</span>
          <b>H</b><span>buzina</span>
          <b>R</b><span>rádio liga / desliga</span>
          <b>M</b><span>mapa completo · clique marca rota</span>
          <b>F8</b><span>modo foto (limpa a interface)</span>
          <b>F1</b><span>esta lista</span>
          <b>Esc</b><span>pausa</span>
        </div></div>
        <div class="mn-pane" data-p="pad"><div class="keys">
          <b>Analógico esq.</b><span>mover / dirigir</span>
          <b>Analógico dir.</b><span>câmera</span>
          <b>RT / LT</b><span>acelerar / frear</span>
          <b>A</b><span>pular</span>
          <b>X</b><span>entrar / sair do veículo</span>
          <b>B</b><span>freio de mão · rolar a pé</span>
          <b>RB</b><span>sprint</span>
          <b>Y</b><span>buzina</span>
          <b>Start</b><span>pausa</span>
        </div></div>
        <div class="mn-pane" data-p="touch"><div class="keys">
          <b>Joystick</b><span>metade inferior esquerda: mover / dirigir</span>
          <b>Arraste</b><span>metade direita: câmera</span>
          <b>PULAR</b><span>a pé: pulo · no carro: freio de mão</span>
          <b>ENTRAR</b><span>entra e sai do veículo mais próximo</span>
          <b>ACELERAR</b><span>aparece ao dirigir</span>
          <b>FREAR</b><span>aparece ao dirigir</span>
          <b>🗺️ / 👁️ / 🔊 / ☰</b><span>mapa, visão, som e pausa no topo</span>
        </div></div>
        <button class="btn" id="h-back" style="margin-top:16px">Fechar</button>
      </div>`, true);

    /* ---------------- CONFIRMAÇÃO ---------------- */
    this.confirmEl = mk('confirm', `
      <div class="panel" role="alertdialog" aria-modal="true" aria-labelledby="cf-title">
        <h2 id="cf-title">TEM CERTEZA?</h2>
        <div class="mn-warn" id="cf-body"></div>
        <div class="mn-lost" id="cf-lost"></div>
        <div class="mn-row">
          <button class="btn ghost" id="cf-cancel">Cancelar</button>
          <button class="btn danger" id="cf-ok">Apagar e começar</button>
        </div>
      </div>`);

    /* ---------------- configurações ---------------- */
    this._settingsHost = this.pause.querySelector('#p-settings');
    settings.buildRows(this._settingsHost, { audio, quality, engine });

    /* ---------------- wiring ---------------- */
    const on = (id, fn) => {
      const el = this.root.querySelector('#' + id);
      if (el) el.addEventListener('click', () => { this.audio.ui(); fn(); });
    };
    on('t-continue', () => game.start(true));
    on('t-new', () => this._newGame());
    on('t-settings', () => { this._fromTitle = true; this.show('pause'); });
    on('t-help', () => { this._fromTitle = true; this.show('help'); });
    on('t-credits', () => { this._fromTitle = true; this.show('credits'); });
    on('p-resume', () => game.resume());
    on('p-save', () => game.saveNow(true));
    on('p-map', () => this._openMap());
    on('p-view', () => this._toggleView());
    on('p-photo', () => this._photo());
    on('p-help', () => { this._fromTitle = false; this.show('help'); });
    on('p-reset', () => this._resetSettings());
    on('p-title', () => game.toTitle());
    on('c-back', () => this.show(this._fromTitle ? 'title' : 'pause'));
    on('h-back', () => { if (this._fromTitle) this.show('title'); else if (game.state === 'paused') this.show('pause'); else game.resume(); });
    on('cf-cancel', () => this._cancelConfirm());
    on('cf-ok', () => this._acceptConfirm());

    this.help.querySelector('#h-tabs').addEventListener('click', e => {
      const b = e.target.closest('[data-p]');
      if (!b) return;
      this.audio.ui();
      for (const t of this.help.querySelectorAll('.mn-tab')) t.classList.toggle('on', t === b);
      for (const p of this.help.querySelectorAll('.mn-pane')) p.classList.toggle('on', p.dataset.p === b.dataset.p);
    });

    /* morte registra a causa real emitida pelo controller */
    this._off = [events.on('playerDamage', p => { if (p && p.reason) this._deathCause = p.reason; })];

    this._onKey = e => this._keyNav(e);
    addEventListener('keydown', this._onKey);

    this._tipTimer = setInterval(() => this._cycleTip(), 6200);
    this._cycleTip();

    this.current = 'title';
    this.show('title');
    this.refreshContinue(save.exists());
  }

  /* ---------------------------------------------------------------------------
     Ligações opcionais para estatísticas e atalhos diretos
     ------------------------------------------------------------------------ */
  attach(refs) {
    if (!refs) return this;
    Object.assign(this._refs, refs);
    if (refs.engine) this.engine = refs.engine;
    return this;
  }

  /* ---------------------------------------------------------------------------
     Navegação
     ------------------------------------------------------------------------ */
  show(name) {
    for (const s of [this.title, this.pause, this.death, this.credits, this.help, this.confirmEl]) s.classList.remove('on');
    this.current = name;
    if (name === 'pause') this._refreshStats();
    if (name === 'title') { this._refreshSaveSummary(); this._fromTitle = false; }
    if (name === 'death') this._refreshDeath();
    if (name === null && !this._startedAt) this._startedAt = performance.now();

    const scr = name && this[name === 'confirm' ? 'confirmEl' : name];
    if (scr) {
      scr.classList.add('on');
      requestAnimationFrame(() => {
        const f = this._focusables(scr);
        if (f.length) f[0].focus({ preventScroll: true });
      });
    } else if (document.activeElement && document.activeElement.blur) {
      document.activeElement.blur();
    }
  }

  refreshContinue(enabled) {
    const b = this.root.querySelector('#t-continue');
    if (b) b.disabled = !enabled;
    this._refreshSaveSummary(enabled);
  }

  _focusables(scr) {
    return Array.from(scr.querySelectorAll('button:not(:disabled), input, select, [tabindex="0"]'))
      .filter(el => el.offsetParent !== null);
  }

  _keyNav(e) {
    const scr = this.current && this[this.current === 'confirm' ? 'confirmEl' : this.current];
    if (!scr || !scr.classList.contains('on')) return;

    if (e.key === 'Escape' && this.game.state === 'title') {
      if (this.current === 'confirm') { e.preventDefault(); this._cancelConfirm(); }
      else if (this.current === 'credits' || this.current === 'help') { e.preventDefault(); this.show('title'); }
      return;
    }
    if (e.key === 'Tab') {
      const f = this._focusables(scr);
      if (!f.length) return;
      const i = f.indexOf(document.activeElement);
      e.preventDefault();
      const n = e.shiftKey ? (i <= 0 ? f.length - 1 : i - 1) : (i + 1) % f.length;
      f[n].focus({ preventScroll: true });
      return;
    }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      const f = this._focusables(scr).filter(el => el.tagName === 'BUTTON');
      if (!f.length) return;
      const i = f.indexOf(document.activeElement);
      e.preventDefault();
      const n = e.key === 'ArrowDown' ? (i + 1) % f.length : (i <= 0 ? f.length - 1 : i - 1);
      f[n].focus({ preventScroll: true });
    }
  }

  /* ---------------------------------------------------------------------------
     Novo jogo com guarda de progresso
     ------------------------------------------------------------------------ */
  _newGame() {
    const d = save.read();
    if (!d) { this.game.start(false); return; }
    const dist = d.player ? districtAt(d.player.x, d.player.z).name : '—';
    const money = '$' + Math.floor(d.money || 0).toLocaleString('pt-BR');
    const hour = typeof d.hour === 'number' ? this._hhmm(d.hour) : '—';
    this.confirm({
      title: 'COMEÇAR DO ZERO?',
      body: 'Existe uma campanha salva. Começar de novo apaga esse progresso permanentemente — não há como desfazer.',
      lost: `${money} · ${hour} · ${dist}`,
      okLabel: 'Apagar e começar',
      onConfirm: () => this.game.start(false)
    });
  }

  confirm(opts) {
    this._confirmReturn = this.current || 'title';
    this._confirmFn = opts.onConfirm || null;
    this.confirmEl.querySelector('#cf-title').textContent = opts.title || 'TEM CERTEZA?';
    this.confirmEl.querySelector('#cf-body').textContent = opts.body || '';
    const lost = this.confirmEl.querySelector('#cf-lost');
    lost.textContent = opts.lost || '';
    lost.style.display = opts.lost ? 'block' : 'none';
    this.confirmEl.querySelector('#cf-ok').textContent = opts.okLabel || 'Confirmar';
    this.show('confirm');
  }

  _cancelConfirm() {
    this._confirmFn = null;
    this.show(this._confirmReturn);
  }

  _acceptConfirm() {
    const fn = this._confirmFn;
    this._confirmFn = null;
    if (fn) fn(); else this.show(this._confirmReturn);
  }

  /* ---------------------------------------------------------------------------
     Atalhos da pausa — usam refs quando ligados, senão a tecla real
     ------------------------------------------------------------------------ */
  _key(code, hold = 60) {
    dispatchEvent(new KeyboardEvent('keydown', { code, bubbles: true }));
    setTimeout(() => dispatchEvent(new KeyboardEvent('keyup', { code, bubbles: true })), hold);
  }
  _openMap() {
    this.game.resume();
    if (this._refs.fullmap) this._refs.fullmap.toggle(true); else this._key('KeyM');
  }
  _toggleView() {
    if (this._refs.rig) { this._refs.rig.toggleView(); this.game.resume(); }
    else { this.game.resume(); this._key('KeyV'); }
  }
  _photo() {
    this.game.resume();
    if (this._refs.hud) this._refs.hud.setPhotoMode(true); else this._key('F8');
  }

  /* ---------------------------------------------------------------------------
     Configurações
     ------------------------------------------------------------------------ */
  _resetSettings() {
    for (const k in DEFAULTS) this.settings.set(k, DEFAULTS[k]);
    this.audio.setVolumes({ master: DEFAULTS.master, music: DEFAULTS.music, sfx: DEFAULTS.sfx });
    this.quality.set(DEFAULTS.quality);
    const fps = document.getElementById('fps');
    if (fps) fps.classList.toggle('on', DEFAULTS.showFps);
    this._settingsHost.textContent = '';
    this.settings.buildRows(this._settingsHost, { audio: this.audio, quality: this.quality, engine: this.engine });
    events.emit('notify', { text: 'Configurações restauradas ao padrão.', type: 'info' });
    this._refreshStats();
  }

  /* ---------------------------------------------------------------------------
     Resumo do save
     ------------------------------------------------------------------------ */
  _hhmm(h) {
    const hh = Math.floor(((h % 24) + 24) % 24);
    const mm = Math.floor((h - Math.floor(h)) * 60);
    return String(hh).padStart(2, '0') + ':' + String(mm).padStart(2, '0');
  }

  _refreshSaveSummary(enabled) {
    const box = this.root.querySelector('#t-save');
    if (!box) return;
    const d = save.read();
    const on = (enabled === undefined ? !!d : enabled) && !!d;
    box.classList.toggle('on', on);
    if (!on) return;
    const dist = d.player ? districtAt(d.player.x, d.player.z).name : 'Neon Harbor';
    this.root.querySelector('#t-save-main').textContent =
      '$' + Math.floor(d.money || 0).toLocaleString('pt-BR') + ' · ' + dist;
    const when = d.t ? new Date(d.t) : null;
    const stamp = when ? when.toLocaleDateString('pt-BR') + ' ' + when.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }) : '—';
    this.root.querySelector('#t-save-sub').textContent =
      `${this._hhmm(d.hour || 0)} · vida ${Math.round(d.health || 0)}% · ${stamp}`;
  }

  /* ---------------------------------------------------------------------------
     Estatísticas da pausa
     ------------------------------------------------------------------------ */
  _refreshStats() {
    const host = this.root.querySelector('#p-stats');
    if (!host) return;
    const g = this.game, r = this._refs;
    const d = save.read();
    let px = 0, pz = 0;
    try { const p = g.playerPos(); px = p.x; pz = p.z; } catch (e) { if (d && d.player) { px = d.player.x; pz = d.player.z; } }

    const place = r.city ? r.city.districtAt(px, pz) : districtAt(px, pz).name;
    const hour = r.time ? r.time.clock : (d ? this._hhmm(d.hour || 0) : '—');
    const weather = r.weather ? r.weather.label : '—';
    const stars = r.police ? r.police.stars : 0;
    const fps = this.engine ? Math.round(this.engine.fps) + ' fps' : '—';
    const sess = this._startedAt ? this._elapsed(performance.now() - this._startedAt) : '—';

    const tiles = [
      ['money', 'DINHEIRO', '$' + Math.floor(g.money || 0).toLocaleString('pt-BR')],
      ['hp', 'VIDA', Math.round(g.health || 0) + '%'],
      ['place', 'DISTRITO', place],
      ['', 'HORA', hour],
      ['', 'CLIMA', weather],
      ['heat', 'PROCURADO', stars > 0 ? '★'.repeat(stars) : 'limpa'],
      ['', 'SESSÃO', sess],
      ['', 'RENDER', fps]
    ];
    host.innerHTML = tiles.map(([cls, label, value]) =>
      `<div class="mn-stat ${cls}"><u>${label}</u><b>${value}</b></div>`).join('');
  }

  _elapsed(ms) {
    const s = Math.floor(ms / 1000);
    const m = Math.floor(s / 60);
    return m >= 60 ? `${Math.floor(m / 60)}h ${m % 60}min` : `${m}min ${s % 60}s`;
  }

  /* ---------------------------------------------------------------------------
     Morte
     ------------------------------------------------------------------------ */
  setDeathCause(text) { this._deathCause = text || ''; return this; }

  _refreshDeath() {
    const map = {
      queda: 'QUEDA DE ALTURA',
      afogamento: 'FÔLEGO ESGOTADO',
      atropelamento: 'ATROPELAMENTO',
      colisão: 'COLISÃO EM ALTA VELOCIDADE'
    };
    const c = this._deathCause;
    this.death.querySelector('#d-cause').textContent = map[c] || (c ? c.toUpperCase() : 'A CIDADE COBROU A CONTA');
    this.death.querySelector('#d-tip').textContent = TIPS[Math.floor(Math.random() * TIPS.length)];
    /* reinicia a animação da barra a cada morte */
    const bar = this.death.querySelector('.mn-bar i');
    bar.style.animation = 'none';
    void bar.offsetWidth;
    bar.style.animation = '';
    this._deathCause = '';
  }

  /* ---------------------------------------------------------------------------
     Dica rotativa do título
     ------------------------------------------------------------------------ */
  _cycleTip() {
    const el = this.root.querySelector('#t-tip');
    if (!el) return;
    if (this.current !== 'title') { el.textContent = TIPS[this._tipIdx]; return; }
    el.classList.add('fade');
    setTimeout(() => {
      this._tipIdx = (this._tipIdx + 1) % TIPS.length;
      el.textContent = TIPS[this._tipIdx];
      el.classList.remove('fade');
    }, 360);
  }

  destroy() {
    clearInterval(this._tipTimer);
    removeEventListener('keydown', this._onKey);
    for (const off of this._off) if (typeof off === 'function') off();
    this._off.length = 0;
    for (const s of [this.title, this.pause, this.death, this.credits, this.help, this.confirmEl]) s.remove();
  }
}