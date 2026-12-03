import { events } from './events.js';

/* ============================================================================
   NEON HARBOR — core/audio.js
   ----------------------------------------------------------------------------
   Som 100% procedural. Nenhum arquivo de áudio, nenhuma gravação de terceiros:
   osciladores, ruído filtrado e um sequenciador com lookahead.

   Correções estruturais desta versão:
     • AGENDAMENTO POR RELÓGIO DE ÁUDIO. pickup() e reward() disparavam notas
       com setTimeout: continuavam tocando com o jogo pausado e furavam o
       contexto suspenso. Agora tudo é agendado em ctx.currentTime.
     • CATCH-UP DO SEQUENCIADOR. Se o contexto dorme e volta, _nextNote ficava
       muito atrás do relógio e o while() despejava centenas de notas de uma vez.
       Agora existe ressincronização quando o atraso passa de meio segundo.
     • LIMITE DE VOZES. Cada batida e cada pickup criava nodes sem teto; uma
       colisão em engavetamento podia abrir dezenas. Agora há pool contado com
       decremento no onended.

   O que passa a existir:
     • MOTOR POR CARROCERIA. Esportivo brilha, muscle tem rumble sub-harmônico,
       caminhão é diesel filtrado, moto é aguda, lancha tem água no escape, jet
       assobia. Um único grafo persistente, timbre trocado por perfil.
     • SIRENE DE VERDADE. Dois osciladores detunados com LFO no pitch: wail
       lento na patrulha, yelp rápido na perseguição forte. Volume e panorama
       seguem a viatura mais próxima.
     • CLIMA SONORO. Chuva filtrada, rumble de tempestade e trovão com corpo
       grave — o evento 'thunder' que o Weather emite finalmente soa.
     • TRÊS RÁDIOS. Maré FM (synthwave), Coral Beats (percussão tropical) e
       Vento Sul (lo-fi bossa), cada uma com BPM, padrão e timbre próprios.
     • CAMADA DE PERSEGUIÇÃO. O nível de procurado engrossa o kick, dobra o
       baixo e acende um arp tenso por cima da estação.
     • ÁUDIO POSICIONAL. Buzina, batida e trovão ganham panorama estéreo, ganho
       por distância e corte de agudos conforme se afastam do ouvido.
     • DUCKING. Impacto forte abaixa a música por um instante e devolve.
     • PASSO POR SUPERFÍCIE. Areia, asfalto, madeira e água têm texturas diferentes.

   Contrato preservado: new AudioSys(), init/resume/suspend, setMuted, .muted,
   setVolumes, engine(rpm,load,active), skid, wind, waves, step, jump, splash,
   crash, horn, ui, pickup, reward, startRadio/stopRadio/toggleRadio/nextTrack,
   .track, .station, .radioOn, .ready.
   Adições: attach(refs), update(dt), setListener, setEngineProfile,
   setWeather, thunder, nitro, shift, nextStation, setStation, dispose().
   ========================================================================== */

const MAX_VOICES = 26;
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

/* ---------------------------------------------------------------------------
   Estações — padrões em MIDI, timbres e andamento próprios
   ------------------------------------------------------------------------ */
const STATIONS = [
  {
    name: 'Maré FM 88.7', style: 'synth', bpm: 100,
    bass: [45, 45, 52, 50, 45, 45, 55, 52],
    chords: [[57, 60, 64], [53, 57, 60], [55, 59, 62], [52, 55, 59]],
    pad: 'triangle', lead: 'square', bassType: 'sawtooth', hat: 0.05, kick: 0.30,
    tracks: ['Sal na Névoa', 'Maré de Neon', 'Faróis ao Luar', 'Asfalto Quente', 'Vento Sul 88', 'Contêiner Azul', 'Pôr do Sol Sintético', 'Rota Orbital']
  },
  {
    name: 'Coral Beats 92.3', style: 'tropical', bpm: 104,
    bass: [40, 40, 47, 43, 40, 45, 47, 38],
    chords: [[52, 55, 59], [50, 53, 57], [48, 52, 55], [50, 53, 57]],
    pad: 'sine', lead: 'triangle', bassType: 'square', hat: 0.035, kick: 0.34,
    tracks: ['Água de Coco', 'Feira da Sombra', 'Boto na Onda', 'Maré Alta 92', 'Cais de Ferro', 'Areia Quente', 'Guará ao Vivo']
  },
  {
    name: 'Vento Sul 101.5', style: 'lofi', bpm: 78,
    bass: [38, 38, 43, 41, 38, 36, 41, 43],
    chords: [[50, 53, 57], [48, 52, 55], [46, 50, 53], [48, 51, 55]],
    pad: 'sine', lead: 'sine', bassType: 'sine', hat: 0.022, kick: 0.20,
    tracks: ['Mangue Sereno', 'Chuva na Pista', 'Colinas ao Anoitecer', 'Última Balsa', 'Névoa das Seis', 'Píer Vazio']
  }
];

/* ---------------------------------------------------------------------------
   Perfis de motor por carroceria
   ------------------------------------------------------------------------ */
const PROFILES = {
  sport: { base: 62, span: 165, sub: 0.45, cut: 420, spanCut: 2100, noise: 0.012, nq: 1.4, nf: 900, saw: true },
  sedan: { base: 52, span: 120, sub: 0.55, cut: 340, spanCut: 1300, noise: 0.010, nq: 1.1, nf: 700, saw: true },
  hatch: { base: 58, span: 128, sub: 0.42, cut: 380, spanCut: 1400, noise: 0.012, nq: 1.2, nf: 820, saw: true },
  muscle: { base: 44, span: 104, sub: 0.85, cut: 300, spanCut: 1150, noise: 0.030, nq: 0.8, nf: 380, saw: true },
  suv: { base: 48, span: 110, sub: 0.62, cut: 320, spanCut: 1200, noise: 0.018, nq: 1.0, nf: 560, saw: true },
  van: { base: 46, span: 96, sub: 0.60, cut: 300, spanCut: 1000, noise: 0.022, nq: 1.0, nf: 520, saw: true },
  truck: { base: 32, span: 62, sub: 0.75, cut: 220, spanCut: 620, noise: 0.055, nq: 0.7, nf: 260, saw: false },
  bus: { base: 30, span: 58, sub: 0.72, cut: 210, spanCut: 580, noise: 0.050, nq: 0.7, nf: 240, saw: false },
  moto: { base: 92, span: 240, sub: 0.20, cut: 620, spanCut: 2900, noise: 0.020, nq: 2.2, nf: 1600, saw: true },
  boat: { base: 40, span: 88, sub: 0.55, cut: 300, spanCut: 900, noise: 0.060, nq: 0.6, nf: 480, saw: true },
  jet: { base: 78, span: 190, sub: 0.22, cut: 520, spanCut: 2200, noise: 0.048, nq: 1.6, nf: 1400, saw: true }
};
const PROFILE_DEFAULT = PROFILES.sedan;

const SURFACES = {
  asphalt: { f: 420, q: 1.0, g: 1.0 },
  sidewalk: { f: 470, q: 1.1, g: 0.95 },
  deck: { f: 300, q: 0.8, g: 1.1 },
  sand: { f: 900, q: 0.5, g: 0.7 },
  runway: { f: 440, q: 1.0, g: 1.0 },
  water: { f: 1400, q: 0.6, g: 0.8 }
};

export class AudioSys {
  constructor() {
    this.ready = false;
    this.muted = false;
    this.radioOn = true;
    this.stationIdx = 0;
    this.trackIdx = 0;
    this._seqTimer = 0;
    this._nextNote = 0;
    this._beat = 0;
    this._voices = 0;
    this._vol = { master: 0.9, music: 0.5, sfx: 0.9 };

    this._refs = {};
    this._profile = PROFILE_DEFAULT;
    this._profileName = 'sedan';
    this._surface = 'asphalt';
    this._lx = 0; this._lz = 0; this._lyaw = 0;
    this._chase = 0;
    this._rain = 0;
    this._storm = 0;
    this._sirenOn = false;
    this._sirenLevel = 0;
    this._nitro = false;
    this._gear = 0;
    this._lastLayer = 0;
    this._duckT = 0;
    this._destroyed = false;

    /* eventos que já existem no mundo: som sem precisar de ligação nova */
    this._off = [
      events.on('thunder', p => this.thunder(p && p.distance, p && p.intensity)),
      events.on('weather', s => this.setWeather(s)),
      events.on('wanted', p => { this._chase = clamp(((p && p.stars) || 0) / 5, 0, 1); }),
      events.on('footstep', p => { if (p && p.surface) this._surface = p.surface; }),
      events.on('siren', p => { if (p) this._sirenRequest(p.on); }),
      events.on('viewChange', () => this.ui())
    ];

    this._onVis = () => { if (document.hidden) this.suspend(); };
    addEventListener('visibilitychange', this._onVis);
  }

  get station() { return STATIONS[this.stationIdx].name; }
  get track() { const s = STATIONS[this.stationIdx]; return s.tracks[this.trackIdx % s.tracks.length]; }

  /* ---------------------------------------------------------------------------
     Ligações opcionais
     ------------------------------------------------------------------------ */
  attach(refs) {
    if (!refs) return this;
    Object.assign(this._refs, refs);
    return this;
  }

  /* ---------------------------------------------------------------------------
     Boot do grafo
     ------------------------------------------------------------------------ */
  init() {
    if (this.ready || this._destroyed) return;
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    const C = this.ctx = new AC();

    /* master com limiter suave */
    this.master = C.createGain(); this.master.gain.value = this._vol.master;
    this.comp = C.createDynamicsCompressor();
    this.comp.threshold.value = -16; this.comp.knee.value = 12;
    this.comp.ratio.value = 6; this.comp.attack.value = 0.004; this.comp.release.value = 0.18;
    this.master.connect(this.comp); this.comp.connect(C.destination);

    this.sfx = C.createGain(); this.sfx.gain.value = this._vol.sfx; this.sfx.connect(this.master);
    this.amb = C.createGain(); this.amb.gain.value = 0.6; this.amb.connect(this.master);
    this.duck = C.createGain(); this.duck.gain.value = 1; this.duck.connect(this.master);
    this.music = C.createGain(); this.music.gain.value = this._vol.music; this.music.connect(this.duck);

    /* ruído compartilhado de 2 s */
    const len = Math.floor(C.sampleRate * 2);
    const buf = C.createBuffer(1, len, C.sampleRate);
    const d = buf.getChannelData(0);
    let seed = 0x9e3779b9;
    for (let i = 0; i < len; i++) {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      d[i] = (seed / 4294967296) * 2 - 1;
    }
    this.noiseBuf = buf;

    this._buildEngine();
    this._buildAmbience();
    this._buildSiren();

    this.ready = true;
    if (this.radioOn) this.startRadio();
  }

  _loop(dest, type, freq, q, gain) {
    const C = this.ctx;
    const s = C.createBufferSource(); s.buffer = this.noiseBuf; s.loop = true;
    const f = C.createBiquadFilter(); f.type = type; f.frequency.value = freq;
    if (q !== undefined) f.Q.value = q;
    const g = C.createGain(); g.gain.value = gain;
    s.connect(f); f.connect(g); g.connect(dest);
    s.start();
    return { src: s, filter: f, gain: g };
  }

  _buildEngine() {
    const C = this.ctx;
    this.engFilter = C.createBiquadFilter();
    this.engFilter.type = 'lowpass'; this.engFilter.frequency.value = 500; this.engFilter.Q.value = 3;
    this.engGain = C.createGain(); this.engGain.gain.value = 0;
    this.engFilter.connect(this.engGain); this.engGain.connect(this.sfx);

    this.engOsc = C.createOscillator(); this.engOsc.type = 'sawtooth';
    this.engOsc.connect(this.engFilter); this.engOsc.start();

    this.engSub = C.createOscillator(); this.engSub.type = 'square';
    this.engSubG = C.createGain(); this.engSubG.gain.value = 0.5;
    this.engSub.connect(this.engSubG); this.engSubG.connect(this.engFilter); this.engSub.start();

    /* componente de escape/diesel: ruído bandpass dentro do mesmo filtro */
    this.engNoise = this._loop(this.engFilter, 'bandpass', 700, 1.1, 0);

    /* nitro: sopro agudo separado */
    this.nitroLayer = this._loop(this.sfx, 'bandpass', 2200, 0.8, 0);
  }

  _buildAmbience() {
    /* vento */
    this.windLayer = this._loop(this.amb, 'lowpass', 320, undefined, 0.015);
    /* ondas com LFO no ganho */
    this.waveLayer = this._loop(this.amb, 'lowpass', 420, undefined, 0);
    const lfo = this.ctx.createOscillator(); lfo.frequency.value = 0.14;
    const lg = this.ctx.createGain(); lg.gain.value = 0.02;
    lfo.connect(lg); lg.connect(this.waveLayer.gain.gain); lfo.start();
    this._waveLfo = lfo;
    /* murmúrio urbano */
    this.cityLayer = this._loop(this.amb, 'lowpass', 190, undefined, 0.012);
    const clfo = this.ctx.createOscillator(); clfo.frequency.value = 0.07;
    const cg = this.ctx.createGain(); cg.gain.value = 0.006;
    clfo.connect(cg); cg.connect(this.cityLayer.gain.gain); clfo.start();
    this._cityLfo = clfo;
    /* chuva */
    this.rainLayer = this._loop(this.amb, 'bandpass', 2600, 0.5, 0);
    this.rainLow = this._loop(this.amb, 'lowpass', 180, undefined, 0);
  }

  _buildSiren() {
    const C = this.ctx;
    this.sirFilter = C.createBiquadFilter();
    this.sirFilter.type = 'bandpass'; this.sirFilter.frequency.value = 1100; this.sirFilter.Q.value = 1.6;
    this.sirGain = C.createGain(); this.sirGain.gain.value = 0;
    this.sirPan = C.createStereoPanner ? C.createStereoPanner() : null;
    this.sirFilter.connect(this.sirGain);
    if (this.sirPan) { this.sirGain.connect(this.sirPan); this.sirPan.connect(this.sfx); }
    else this.sirGain.connect(this.sfx);

    this.sirA = C.createOscillator(); this.sirA.type = 'triangle'; this.sirA.frequency.value = 900;
    this.sirB = C.createOscillator(); this.sirB.type = 'square'; this.sirB.frequency.value = 903;
    const bg = C.createGain(); bg.gain.value = 0.35;
    this.sirA.connect(this.sirFilter); this.sirB.connect(bg); bg.connect(this.sirFilter);
    this.sirA.start(); this.sirB.start();

    /* LFO no pitch: wail lento, yelp rápido */
    this.sirLfo = C.createOscillator(); this.sirLfo.type = 'sine'; this.sirLfo.frequency.value = 0.8;
    this.sirLfoG = C.createGain(); this.sirLfoG.gain.value = 260;
    this.sirLfo.connect(this.sirLfoG);
    this.sirLfoG.connect(this.sirA.frequency); this.sirLfoG.connect(this.sirB.frequency);
    this.sirLfo.start();
  }

  /* ---------------------------------------------------------------------------
     Transporte
     ------------------------------------------------------------------------ */
  resume() {
    if (!this.ready) return;
    this.ctx.resume();
    /* ressincroniza o sequenciador depois de dormir */
    this._nextNote = Math.max(this._nextNote, this.ctx.currentTime + 0.08);
  }

  suspend() { if (this.ready) this.ctx.suspend(); }

  setMuted(m) {
    this.muted = !!m;
    if (this.ready) this.master.gain.setTargetAtTime(this.muted ? 0 : this._vol.master, this.ctx.currentTime, 0.05);
  }

  setVolumes({ master, music, sfx } = {}) {
    if (master !== undefined) this._vol.master = clamp(master, 0, 1);
    if (music !== undefined) this._vol.music = clamp(music, 0, 1);
    if (sfx !== undefined) this._vol.sfx = clamp(sfx, 0, 1);
    if (!this.ready) return;
    const t = this.ctx.currentTime;
    if (master !== undefined && !this.muted) this.master.gain.setTargetAtTime(this._vol.master, t, 0.05);
    if (music !== undefined) this.music.gain.setTargetAtTime(this._vol.music, t, 0.05);
    if (sfx !== undefined) this.sfx.gain.setTargetAtTime(this._vol.sfx, t, 0.05);
  }

  setListener(x, z, yaw) { this._lx = x; this._lz = z; this._lyaw = yaw || 0; }

  /* panorama + ganho + corte por distância */
  _place(x, z) {
    if (x === undefined || z === undefined) return null;
    const dx = x - this._lx, dz = z - this._lz;
    const d = Math.hypot(dx, dz);
    const rx = -Math.cos(this._lyaw), rz = Math.sin(this._lyaw);
    const pan = d > 0.5 ? clamp((dx * rx + dz * rz) / d, -1, 1) : 0;
    return { d, pan, gain: 1 / (1 + d / 34), cut: clamp(19000 / (1 + d / 55), 700, 19000) };
  }

  _chain(dest, place) {
    if (!place) return dest;
    const C = this.ctx;
    const f = C.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = place.cut;
    const g = C.createGain(); g.gain.value = place.gain;
    f.connect(g);
    if (C.createStereoPanner) {
      const p = C.createStereoPanner(); p.pan.value = place.pan;
      g.connect(p); p.connect(dest);
    } else g.connect(dest);
    return f;
  }

  _duck(amount, time) {
    if (!this.ready) return;
    const t = this.ctx.currentTime;
    const g = this.duck.gain;
    g.cancelScheduledValues(t);
    g.setTargetAtTime(clamp(1 - amount, 0.25, 1), t, 0.02);
    g.setTargetAtTime(1, t + 0.06, time || 0.35);
  }

  /* ---------------------------------------------------------------------------
     One-shots com teto de vozes
     ------------------------------------------------------------------------ */
  _slot() {
    if (this._voices >= MAX_VOICES) return false;
    this._voices++;
    return true;
  }

  _release(src) {
    src.onended = () => { this._voices = Math.max(0, this._voices - 1); };
  }

  _burst({ freq = 800, type = 'bandpass', q = 1, dur = 0.12, gain = 0.2, slide = 0, x, z, dest } = {}) {
    if (!this.ready || !this._slot()) return;
    const C = this.ctx, t = C.currentTime;
    const place = this._place(x, z);
    const out = this._chain(dest || this.sfx, place);
    const s = C.createBufferSource(); s.buffer = this.noiseBuf;
    s.playbackRate.value = 0.85 + Math.random() * 0.3;
    const f = C.createBiquadFilter(); f.type = type; f.frequency.value = freq; f.Q.value = q;
    if (slide) f.frequency.exponentialRampToValueAtTime(Math.max(40, freq + slide), t + dur);
    const g = C.createGain();
    g.gain.setValueAtTime(Math.max(0.0001, gain), t);
    g.gain.exponentialRampToValueAtTime(0.0008, t + dur);
    s.connect(f); f.connect(g); g.connect(out);
    s.start(t); s.stop(t + dur + 0.02);
    this._release(s);
  }

  _tone(freq, dur, gain, type = 'sine', dest, at, x, z) {
    if (!this.ready || !this._slot()) return;
    const C = this.ctx;
    const t = at !== undefined ? at : C.currentTime;
    const place = this._place(x, z);
    const out = this._chain(dest || this.sfx, place);
    const o = C.createOscillator(); o.type = type; o.frequency.value = freq;
    const g = C.createGain();
    g.gain.setValueAtTime(Math.max(0.0001, gain), t);
    g.gain.exponentialRampToValueAtTime(0.0008, t + dur);
    o.connect(g); g.connect(out);
    o.start(t); o.stop(t + dur + 0.02);
    this._release(o);
  }

  /* ---------------------------------------------------------------------------
     Motor
     ------------------------------------------------------------------------ */
  setEngineProfile(body) {
    const p = PROFILES[body];
    if (!p || this._profileName === body) return;
    this._profileName = body;
    this._profile = p;
    if (!this.ready) return;
    this.engOsc.type = p.saw ? 'sawtooth' : 'square';
    this.engSubG.gain.setTargetAtTime(p.sub, this.ctx.currentTime, 0.1);
    this.engNoise.filter.frequency.setTargetAtTime(p.nf, this.ctx.currentTime, 0.1);
    this.engNoise.filter.Q.setTargetAtTime(p.nq, this.ctx.currentTime, 0.1);
  }

  engine(rpm, load, active, body) {
    if (!this.ready) return;
    if (body) this.setEngineProfile(body);
    else if (this._refs.game && this._refs.game.playerCar) this.setEngineProfile(this._refs.game.playerCar.body);

    const p = this._profile;
    const t = this.ctx.currentTime;
    const r = clamp(rpm, 0, 1);
    const f = p.base + r * p.span;
    this.engOsc.frequency.setTargetAtTime(f, t, 0.055);
    this.engSub.frequency.setTargetAtTime(f * 0.5, t, 0.055);
    this.engFilter.frequency.setTargetAtTime(p.cut + r * p.spanCut, t, 0.07);
    this.engGain.gain.setTargetAtTime(active ? 0.040 + load * 0.048 + r * 0.022 : 0, t, 0.09);
    this.engNoise.gain.gain.setTargetAtTime(active ? p.noise * (0.4 + load * 0.9) : 0, t, 0.1);
  }

  skid(amount) {
    if (!this.ready) return;
    if (!this._skid) this._skid = this._loop(this.sfx, 'bandpass', 900, 1.2, 0);
    this._skid.gain.gain.setTargetAtTime(Math.min(0.17, amount * 0.17), this.ctx.currentTime, 0.06);
  }

  wind(speed) {
    if (!this.ready) return;
    this.windLayer.gain.gain.setTargetAtTime(0.012 + Math.min(0.05, speed * 0.0012), this.ctx.currentTime, 0.2);
    this._layers();
  }

  waves(near) {
    if (!this.ready) return;
    this.waveLayer.gain.gain.setTargetAtTime(near * 0.05, this.ctx.currentTime, 0.4);
    this.cityLayer.gain.gain.setTargetAtTime(0.016 * (1 - near * 0.75), this.ctx.currentTime, 0.6);
  }

  nitro(on) {
    if (!this.ready) return;
    const next = !!on;
    if (next === this._nitro) return;
    this._nitro = next;
    const t = this.ctx.currentTime;
    this.nitroLayer.gain.gain.setTargetAtTime(next ? 0.075 : 0, t, next ? 0.03 : 0.18);
    this.nitroLayer.filter.frequency.setTargetAtTime(next ? 3200 : 1800, t, 0.12);
    if (next) this._burst({ freq: 1800, type: 'highpass', dur: 0.28, gain: 0.10, slide: 2200 });
  }

  shift() {
    if (!this.ready) return;
    this._burst({ freq: 1400, type: 'bandpass', q: 2.4, dur: 0.055, gain: 0.055 });
    const t = this.ctx.currentTime;
    const g = this.engGain.gain;
    g.cancelScheduledValues(t);
    g.setTargetAtTime(g.value * 0.45, t, 0.012);
    g.setTargetAtTime(0.05, t + 0.05, 0.06);
  }

  /* ---------------------------------------------------------------------------
     Sirene
     ------------------------------------------------------------------------ */
  _sirenRequest(on) {
    this._sirenOn = !!on;
    if (!this.ready) return;
    this.sirGain.gain.setTargetAtTime(on ? 0.05 : 0, this.ctx.currentTime, on ? 0.08 : 0.4);
  }

  _updateSiren() {
    if (!this.ready) return;
    const pol = this._refs.police;
    let nearest = null, nd = 1e9, count = 0;
    if (pol && pol.units) {
      for (const u of pol.units) {
        if (!u.siren) continue;
        count++;
        const d = Math.hypot(u.pos.x - this._lx, u.pos.z - this._lz);
        if (d < nd) { nd = d; nearest = u; }
      }
    }
    const on = count > 0 || this._sirenOn;
    const place = nearest ? this._place(nearest.pos.x, nearest.pos.z) : null;
    const g = on ? (place ? 0.075 * place.gain : 0.035) : 0;
    const t = this.ctx.currentTime;
    this.sirGain.gain.setTargetAtTime(g, t, on ? 0.1 : 0.5);
    if (this.sirPan && place) this.sirPan.pan.setTargetAtTime(place.pan, t, 0.12);
    /* yelp quando a coisa aperta */
    const yelp = this._chase > 0.5;
    this.sirLfo.frequency.setTargetAtTime(yelp ? 4.2 : 0.8, t, 0.2);
    this.sirLfoG.gain.setTargetAtTime(yelp ? 340 : 260, t, 0.2);
    this.sirFilter.frequency.setTargetAtTime(place ? clamp(place.cut * 0.35, 500, 2600) : 1100, t, 0.2);
  }

  /* ---------------------------------------------------------------------------
     Clima
     ------------------------------------------------------------------------ */
  setWeather(state, intensity) {
    const s = typeof state === 'string' ? state : (state && state.state) || 'clear';
    const i = intensity !== undefined ? intensity : (state && state.intensity) || 0.7;
    this._rain = s === 'rain' ? 0.4 + i * 0.5 : s === 'storm' ? 1 : 0;
    this._storm = s === 'storm' ? 0.5 + i * 0.5 : 0;
    if (!this.ready) return;
    const t = this.ctx.currentTime;
    this.rainLayer.gain.gain.setTargetAtTime(this._rain * 0.055, t, 1.2);
    this.rainLayer.filter.frequency.setTargetAtTime(2200 + this._rain * 1800, t, 1.2);
    this.rainLow.gain.gain.setTargetAtTime(this._storm * 0.05, t, 1.6);
  }

  thunder(distance, intensity) {
    if (!this.ready) return;
    const d = distance === undefined ? 220 : distance;
    const i = clamp(intensity === undefined ? 0.8 : intensity, 0.1, 1);
    const near = clamp(1 - d / 620, 0.12, 1);
    const a = (Math.random() - 0.5) * 400;
    const x = this._lx + a, z = this._lz + (Math.random() - 0.5) * 400;
    /* estalo inicial só de perto */
    if (near > 0.55) this._burst({ freq: 2600, type: 'highpass', dur: 0.16, gain: 0.16 * i * near, x, z });
    /* corpo grave e cauda longa */
    this._burst({ freq: 150 + near * 120, type: 'lowpass', q: 0.7, dur: 1.1 + near * 1.4, gain: 0.34 * i * near, slide: -110, x, z });
    this._tone(44 + near * 18, 1.6, 0.16 * i * near, 'sine', this.sfx, undefined, x, z);
    this._duck(0.3 * i * near, 0.6);
  }

  /* ---------------------------------------------------------------------------
     SFX de jogo
     ------------------------------------------------------------------------ */
  step(run, surface) {
    const s = SURFACES[surface || this._surface] || SURFACES.asphalt;
    this._burst({
      freq: s.f * (run ? 1.22 : 1), type: 'bandpass', q: s.q,
      dur: run ? 0.075 : 0.062, gain: (run ? 0.085 : 0.05) * s.g
    });
  }

  jump() { this._burst({ freq: 600, dur: 0.1, gain: 0.075, slide: 420 }); }

  splash() {
    this._burst({ freq: 1300, type: 'highpass', dur: 0.34, gain: 0.17, slide: -900 });
    this._burst({ freq: 420, type: 'lowpass', dur: 0.22, gain: 0.09 });
  }

  crash(i, x, z) {
    const k = clamp(i === undefined ? 0.5 : i, 0, 1);
    this._burst({ freq: 240, type: 'lowpass', q: 0.8, dur: 0.26 + k * 0.2, gain: Math.min(0.5, 0.13 + k * 0.32), x, z });
    this._burst({ freq: 3200, type: 'highpass', dur: 0.09 + k * 0.1, gain: 0.06 + k * 0.14, x, z });
    this._tone(66, 0.26, 0.22 * (0.4 + k), 'sine', this.sfx, undefined, x, z);
    if (k > 0.35) this._duck(0.28 * k, 0.4);
  }

  horn(vol = 0.14, x, z) {
    this._tone(438, 0.30, vol, 'square', this.sfx, undefined, x, z);
    this._tone(552, 0.30, vol * 0.8, 'square', this.sfx, undefined, x, z);
  }

  ui() { this._tone(880, 0.065, 0.07, 'sine'); }

  pickup() {
    if (!this.ready) return;
    const t = this.ctx.currentTime;
    this._tone(660, 0.09, 0.11, 'triangle', this.sfx, t);
    this._tone(990, 0.13, 0.11, 'triangle', this.sfx, t + 0.07);
  }

  reward() {
    if (!this.ready) return;
    const t = this.ctx.currentTime;
    [523, 659, 784, 1046].forEach((f, i) => this._tone(f, 0.18, 0.11, 'triangle', this.sfx, t + i * 0.085));
  }

  /* ---------------------------------------------------------------------------
     Camadas contínuas — dirigidas por update() ou pelo wind() do loop
     ------------------------------------------------------------------------ */
  update(dt) { this._layers(dt); return this; }

  _layers(dt) {
    if (!this.ready || this._destroyed) return;
    const now = performance.now();
    if (dt === undefined && now - this._lastLayer < 40) return;
    this._lastLayer = now;

    const g = this._refs.game;
    if (g && typeof g.playerPos === 'function') {
      const p = g.playerPos();
      const yaw = this._refs.rig ? this._refs.rig.viewYaw : this._lyaw;
      this.setListener(p.x, p.z, yaw);
    }
    if (this._refs.weather) this.setWeather(this._refs.weather.state, this._refs.weather.intensity);
    if (this._refs.police) this._chase = clamp(this._refs.police.stars / 5, 0, 1);

    const car = g && g.playerCar;
    if (car) {
      this.nitro(!!car.nitroActive);
      if (car.gear !== this._gear) {
        if (this._gear !== 0 && car.gear > 0 && Math.abs(car.speed) > 4) this.shift();
        this._gear = car.gear;
      }
    } else {
      this.nitro(false);
      this._gear = 0;
    }
    this._updateSiren();
  }

  /* ---------------------------------------------------------------------------
     Rádio
     ------------------------------------------------------------------------ */
  startRadio() {
    if (!this.ready || this._seqTimer) return;
    this._nextNote = this.ctx.currentTime + 0.1;
    this._beat = 0;
    this._seqTimer = setInterval(() => this._schedule(), 30);
  }

  stopRadio() { clearInterval(this._seqTimer); this._seqTimer = 0; }

  toggleRadio() {
    this.radioOn = !this.radioOn;
    if (this.radioOn) this.startRadio(); else this.stopRadio();
    return this.radioOn;
  }

  setStation(i) {
    this.stationIdx = ((i | 0) % STATIONS.length + STATIONS.length) % STATIONS.length;
    this.trackIdx = 0;
    this._beat = 0;
    if (this.ready) this._nextNote = this.ctx.currentTime + 0.08;
    return this.station;
  }

  nextStation() { return this.setStation(this.stationIdx + 1); }

  nextTrack() {
    const s = STATIONS[this.stationIdx];
    this.trackIdx = (this.trackIdx + 1) % s.tracks.length;
    return this.track;
  }

  _schedule() {
    if (!this.radioOn || this._destroyed || this.ctx.state !== 'running') return;
    const st = STATIONS[this.stationIdx];
    const spb = 60 / st.bpm / 2;
    const now = this.ctx.currentTime;
    /* ressincroniza em vez de despejar centenas de notas atrasadas */
    if (this._nextNote < now - 0.5) this._nextNote = now + 0.05;
    let guard = 0;
    while (this._nextNote < now + 0.15 && guard++ < 32) {
      this._playBeat(st, this._beat, this._nextNote);
      this._nextNote += spb;
      this._beat++;
      if (this._beat % 64 === 0) this.trackIdx = (this.trackIdx + 1) % st.tracks.length;
    }
  }

  _playBeat(st, b, t) {
    const C = this.ctx;
    const bar = Math.floor(b / 8) % 4;
    const step = b % 8;
    const out = this.music;
    const midi = n => 440 * Math.pow(2, (n - 69) / 12);
    const chase = this._chase;

    const note = (f, dur, gain, type, at, cut) => {
      if (!this._slot()) return;
      const o = C.createOscillator(); o.type = type; o.frequency.value = f;
      const g = C.createGain();
      g.gain.setValueAtTime(0.0001, at);
      g.gain.linearRampToValueAtTime(gain, at + 0.018);
      g.gain.exponentialRampToValueAtTime(0.0008, at + dur);
      const fl = C.createBiquadFilter(); fl.type = 'lowpass'; fl.frequency.value = cut || 1800;
      o.connect(fl); fl.connect(g); g.connect(out);
      o.start(at); o.stop(at + dur + 0.04);
      this._release(o);
    };
    const kick = (at, gain) => {
      if (!this._slot()) return;
      const o = C.createOscillator();
      o.frequency.setValueAtTime(126, at);
      o.frequency.exponentialRampToValueAtTime(42, at + 0.12);
      const g = C.createGain();
      g.gain.setValueAtTime(gain, at);
      g.gain.exponentialRampToValueAtTime(0.0008, at + 0.17);
      o.connect(g); g.connect(out);
      o.start(at); o.stop(at + 0.2);
      this._release(o);
    };
    const hat = (at, gain, hp) => {
      if (!this._slot()) return;
      const s = C.createBufferSource(); s.buffer = this.noiseBuf;
      const f = C.createBiquadFilter(); f.type = 'highpass'; f.frequency.value = hp || 7000;
      const g = C.createGain();
      g.gain.setValueAtTime(gain, at);
      g.gain.exponentialRampToValueAtTime(0.0006, at + 0.05);
      s.connect(f); f.connect(g); g.connect(out);
      s.start(at); s.stop(at + 0.06);
      this._release(s);
    };

    if (st.style === 'synth') {
      if (step % 2 === 0) kick(t, st.kick);
      if (step % 2 === 1) hat(t, st.hat);
      note(midi(st.bass[step] - 12), 0.22, 0.16, st.bassType, t, 900);
      if (step === 0) for (const n of st.chords[bar]) note(midi(n), 1.6, 0.045, st.pad, t, 2200);
      if (step % 2 === 0 && ((b * 7 + bar * 13) % 5 < 3)) note(midi(st.chords[bar][(b / 2) % 3] + 12), 0.14, 0.05, st.lead, t, 3200);
    } else if (st.style === 'tropical') {
      if (step === 0 || step === 3 || step === 6) kick(t, st.kick);
      if (step % 2 === 1) hat(t, st.hat, 5200);
      if (step === 2 || step === 5) hat(t, st.hat * 1.5, 3000);
      note(midi(st.bass[step] - 12), 0.20, 0.17, st.bassType, t, 700);
      if (step % 2 === 0) note(midi(st.chords[bar][(step / 2) % 3] + 12), 0.16, 0.055, st.lead, t, 4200);
      if (step === 0) for (const n of st.chords[bar]) note(midi(n), 0.9, 0.03, st.pad, t, 1600);
    } else {
      if (step === 0 || step === 4) kick(t, st.kick);
      if (step % 2 === 1) hat(t, st.hat, 4200);
      note(midi(st.bass[step] - 12), 0.34, 0.15, st.bassType, t, 520);
      if (step === 0 || step === 4) for (const n of st.chords[bar]) note(midi(n), 1.3, 0.038, st.pad, t, 1400);
      if (step === 6 && bar % 2 === 1) note(midi(st.chords[bar][2] + 12), 0.4, 0.035, st.lead, t, 2400);
    }

    /* camada de perseguição: dobra o baixo, engrossa o kick, acende o arp */
    if (chase > 0.18) {
      if (step % 2 === 1) kick(t, st.kick * chase * 0.8);
      note(midi(st.bass[step] - 24), 0.16, 0.13 * chase, 'square', t, 420);
      if (chase > 0.5 && step % 2 === 0) {
        const arp = st.chords[bar][step % 3] + 24;
        note(midi(arp), 0.10, 0.05 * chase, 'sawtooth', t, 5200);
      }
      if (chase > 0.75) hat(t, 0.05 * chase, 9000);
    }
  }

  /* ---------------------------------------------------------------------------
     Limpeza
     ------------------------------------------------------------------------ */
  dispose() {
    this._destroyed = true;
    this.stopRadio();
    removeEventListener('visibilitychange', this._onVis);
    for (const off of this._off) if (typeof off === 'function') off();
    this._off.length = 0;
    if (!this.ready) return;
    const stop = n => { try { if (n && n.stop) n.stop(); } catch (e) { /* já parado */ } };
    stop(this.engOsc); stop(this.engSub); stop(this.sirA); stop(this.sirB); stop(this.sirLfo);
    stop(this._waveLfo); stop(this._cityLfo);
    for (const l of [this.engNoise, this.nitroLayer, this.windLayer, this.waveLayer, this.cityLayer, this.rainLayer, this.rainLow, this._skid]) {
      if (l) stop(l.src);
    }
    try { this.ctx.close(); } catch (e) { /* contexto já fechado */ }
    this.ready = false;
  }
}