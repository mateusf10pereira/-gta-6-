import * as THREE from 'three';

/* ============================================================================
   NEON HARBOR — dayNight.js
   ----------------------------------------------------------------------------
   Céu, astro-rei, lua, estrelas, nuvens e o rig de luz da cidade.

   O que muda em relação à versão anterior:
     • Shader de céu com banda de névoa direcional (o brilho do poente se
       concentra no azimute do sol), disco solar com halo em duas escalas,
       escurecimento abaixo do horizonte e dither para matar banding.
     • Chunks de tone mapping / color space incluídos: o céu fica idêntico com
       bloom (composer) e sem bloom (render direto), sem dupla conversão.
     • Trajetória solar de verdade — o sol nasce no interior e se afoga no mar
       a leste, que é o plano-sequência que define a identidade da cidade.
     • Rig de três pontos: key solar com sombra, fill frio de recorte e lua.
       Sombra com texel snapping: acaba o shimmer ao dirigir.
     • Estrelas com cintilação por ponto (shader) e faixa de Via Láctea.
     • Duas camadas de nuvem que recebem a cor do sol baixo na barriga.
     • Zero alocação por frame: todas as cores e vetores são cacheados.

   Contrato preservado: new DayNight(scene, tier), applyTier(tier),
   update(hour, focus, dt), .night, .sunColor, .sun, .scene.
   ========================================================================== */

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const smooth = (e0, e1, x) => { const t = clamp((x - e0) / (e1 - e0), 0, 1); return t * t * (3 - 2 * t); };
const lerp = (a, b, t) => a + (b - a) * t;

/* ---------------------------------------------------------------------------
   Paleta do dia — 11 paradas cobrindo madrugada, alvorada, manhã tropical,
   meio-dia, tarde quente, hora dourada, poente, hora azul e noite fechada.
   ------------------------------------------------------------------------ */
const RAW = [
  { h: 0.0, top: 0x03060f, mid: 0x071228, bot: 0x0b1a33, haze: 0x102a44, hazeI: 0.26, sunI: 0.00, sunC: 0x9fc0ff, hemiI: 0.26, hemiSky: 0x1a2c4a, hemiGround: 0x07131a, fog: 0x061020, exposure: 1.28 },
  { h: 4.6, top: 0x061024, mid: 0x123055, bot: 0x2a4a6a, haze: 0x3a6a86, hazeI: 0.42, sunI: 0.06, sunC: 0xffb98a, hemiI: 0.34, hemiSky: 0x2a4a6e, hemiGround: 0x0d1c22, fog: 0x14283c, exposure: 1.22 },
  { h: 6.2, top: 0x243a72, mid: 0xb0567e, bot: 0xffb066, haze: 0xff9a5c, hazeI: 0.78, sunI: 1.05, sunC: 0xffab6a, hemiI: 0.55, hemiSky: 0x8fa8d8, hemiGround: 0x3a2a22, fog: 0xc98a72, exposure: 1.14 },
  { h: 7.6, top: 0x2a76c0, mid: 0x74c2e6, bot: 0xcfe6ee, haze: 0xd8ecf2, hazeI: 0.34, sunI: 2.50, sunC: 0xfff0d4, hemiI: 0.88, hemiSky: 0xbfd8e8, hemiGround: 0x2a3a2a, fog: 0xbcd6e0, exposure: 1.06 },
  { h: 12.0, top: 0x1f6fc4, mid: 0x6fc0e8, bot: 0xd6eef4, haze: 0xe6f4f8, hazeI: 0.26, sunI: 3.00, sunC: 0xfff6e2, hemiI: 1.00, hemiSky: 0xcfe4f2, hemiGround: 0x33402c, fog: 0xc6dde6, exposure: 1.00 },
  { h: 16.2, top: 0x2a72b8, mid: 0x86c4de, bot: 0xe4e2d4, haze: 0xf0e2c4, hazeI: 0.42, sunI: 2.60, sunC: 0xffe6b8, hemiI: 0.90, hemiSky: 0xc8dcea, hemiGround: 0x3a3a26, fog: 0xc8d6d8, exposure: 1.04 },
  { h: 17.4, top: 0x3a2a76, mid: 0xd85a8e, bot: 0xffb04a, haze: 0xffa04a, hazeI: 0.88, sunI: 2.00, sunC: 0xffa050, hemiI: 0.62, hemiSky: 0xa88ec0, hemiGround: 0x4a2e20, fog: 0xe09a6a, exposure: 1.10 },
  { h: 18.1, top: 0x2a1458, mid: 0xff2e88, bot: 0xff8a3c, haze: 0xff6a3c, hazeI: 1.00, sunI: 1.10, sunC: 0xff7a44, hemiI: 0.46, hemiSky: 0x8a5a9e, hemiGround: 0x3a1e1a, fog: 0xc06a58, exposure: 1.16 },
  { h: 18.8, top: 0x0e0c34, mid: 0x4a1a62, bot: 0xa83a68, haze: 0x8a3a62, hazeI: 0.62, sunI: 0.16, sunC: 0xff6a58, hemiI: 0.32, hemiSky: 0x4a3a72, hemiGround: 0x141a24, fog: 0x3a2448, exposure: 1.22 },
  { h: 19.6, top: 0x06091c, mid: 0x161038, bot: 0x3a1c48, haze: 0x2a2044, hazeI: 0.36, sunI: 0.00, sunC: 0x9fc0ff, hemiI: 0.28, hemiSky: 0x28304e, hemiGround: 0x0c1620, fog: 0x141830, exposure: 1.26 },
  { h: 24.0, top: 0x03060f, mid: 0x071228, bot: 0x0b1a33, haze: 0x102a44, hazeI: 0.26, sunI: 0.00, sunC: 0x9fc0ff, hemiI: 0.26, hemiSky: 0x1a2c4a, hemiGround: 0x07131a, fog: 0x061020, exposure: 1.28 }
];
const COLOR_KEYS = ['top', 'mid', 'bot', 'haze', 'sunC', 'hemiSky', 'hemiGround', 'fog'];
const NUM_KEYS = ['hazeI', 'sunI', 'hemiI', 'exposure'];
const KEYS = RAW.map(k => {
  const o = { h: k.h };
  for (const c of COLOR_KEYS) o[c] = new THREE.Color(k[c]);
  for (const n of NUM_KEYS) o[n] = k[n];
  return o;
});

const LABELS = [
  [0, 4.6, 'Madrugada'], [4.6, 6.2, 'Alvorada'], [6.2, 7.6, 'Amanhecer'],
  [7.6, 11, 'Manhã'], [11, 14, 'Meio-dia'], [14, 16.6, 'Tarde'],
  [16.6, 17.7, 'Hora dourada'], [17.7, 18.5, 'Pôr do sol'],
  [18.5, 19.6, 'Hora azul'], [19.6, 24, 'Noite']
];

/* ---------------------------------------------------------------------------
   Texturas procedurais
   ------------------------------------------------------------------------ */
function moonTexture() {
  const S = 128, c = document.createElement('canvas');
  c.width = c.height = S;
  const g = c.getContext('2d');
  const halo = g.createRadialGradient(64, 64, 22, 64, 64, 62);
  halo.addColorStop(0, 'rgba(190,214,255,.34)');
  halo.addColorStop(0.55, 'rgba(150,180,240,.10)');
  halo.addColorStop(1, 'rgba(150,180,240,0)');
  g.fillStyle = halo; g.fillRect(0, 0, S, S);

  const disc = g.createRadialGradient(56, 56, 3, 64, 64, 27);
  disc.addColorStop(0, '#ffffff');
  disc.addColorStop(0.62, '#e6eeff');
  disc.addColorStop(0.92, '#b9c8e8');
  disc.addColorStop(1, 'rgba(150,170,210,0)');
  g.fillStyle = disc;
  g.beginPath(); g.arc(64, 64, 27, 0, 7); g.fill();

  g.globalCompositeOperation = 'source-atop';
  const maria = [[56, 55, 9, 6], [72, 60, 7, 5], [62, 74, 11, 6], [76, 76, 5, 4], [52, 70, 5, 4]];
  for (const [x, y, rx, ry] of maria) {
    g.fillStyle = 'rgba(126,146,184,.42)';
    g.beginPath(); g.ellipse(x, y, rx, ry, 0.4, 0, 7); g.fill();
  }
  g.fillStyle = 'rgba(255,255,255,.30)';
  g.beginPath(); g.arc(70, 80, 2.4, 0, 7); g.fill();
  g.beginPath(); g.arc(58, 62, 1.6, 0, 7); g.fill();
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

function cloudTexture(seed) {
  const W = 256, H = 128;
  const c = document.createElement('canvas'); c.width = W; c.height = H;
  const g = c.getContext('2d');
  let s = seed;
  const rnd = () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
  for (let i = 0; i < 20; i++) {
    const x = 34 + rnd() * (W - 68);
    const y = 46 + rnd() * 40 - (i % 3) * 9;
    const r = 16 + rnd() * 30;
    const gr = g.createRadialGradient(x, y - r * 0.22, 2, x, y, r);
    gr.addColorStop(0, 'rgba(255,255,255,.62)');
    gr.addColorStop(0.6, 'rgba(226,236,246,.26)');
    gr.addColorStop(1, 'rgba(200,216,232,0)');
    g.fillStyle = gr;
    g.beginPath(); g.arc(x, y, r, 0, 7); g.fill();
  }
  /* barriga mais densa, topo iluminado */
  g.globalCompositeOperation = 'source-atop';
  const shade = g.createLinearGradient(0, 20, 0, H - 10);
  shade.addColorStop(0, 'rgba(255,255,255,.30)');
  shade.addColorStop(0.55, 'rgba(150,170,190,.10)');
  shade.addColorStop(1, 'rgba(70,92,116,.34)');
  g.fillStyle = shade; g.fillRect(0, 0, W, H);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

function cirrusTexture(seed) {
  const W = 256, H = 64;
  const c = document.createElement('canvas'); c.width = W; c.height = H;
  const g = c.getContext('2d');
  let s = seed;
  const rnd = () => { s = (s * 22695477 + 1) >>> 0; return s / 4294967296; };
  for (let i = 0; i < 16; i++) {
    const y = 16 + rnd() * 32;
    const x0 = rnd() * 60;
    const len = 90 + rnd() * 150;
    const gr = g.createLinearGradient(x0, y, x0 + len, y);
    gr.addColorStop(0, 'rgba(255,255,255,0)');
    gr.addColorStop(0.4, `rgba(255,255,255,${0.14 + rnd() * 0.16})`);
    gr.addColorStop(1, 'rgba(255,255,255,0)');
    g.strokeStyle = gr;
    g.lineWidth = 2 + rnd() * 5;
    g.beginPath();
    g.moveTo(x0, y);
    g.quadraticCurveTo(x0 + len * 0.5, y - 6 + rnd() * 12, x0 + len, y + (rnd() - 0.5) * 8);
    g.stroke();
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

/* ---------------------------------------------------------------------------
   DayNight
   ------------------------------------------------------------------------ */
export class DayNight {
  constructor(scene, tier) {
    this.scene = scene;
    this.tier = tier;

    /* ---- dome ---- */
    this.skyMat = new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      depthTest: false,
      fog: false,
      uniforms: {
        uTop: { value: new THREE.Color() },
        uMid: { value: new THREE.Color() },
        uBot: { value: new THREE.Color() },
        uHaze: { value: new THREE.Color() },
        uHazeI: { value: 0.3 },
        uSunDir: { value: new THREE.Vector3(0, 1, 0) },
        uSunC: { value: new THREE.Color() },
        uSunI: { value: 0 },
        uMoonDir: { value: new THREE.Vector3(0, -1, 0) },
        uMoonI: { value: 0 }
      },
      vertexShader: /* glsl */`
        varying vec3 vDir;
        void main() {
          vDir = normalize(position);
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }`,
      fragmentShader: /* glsl */`
        varying vec3 vDir;
        uniform vec3 uTop, uMid, uBot, uHaze, uSunC, uMoonDir;
        uniform vec3 uSunDir;
        uniform float uHazeI, uSunI, uMoonI;
        void main() {
          vec3 d = normalize(vDir);
          float y = d.y;
          vec3 col = mix(uBot, uMid, smoothstep(-0.02, 0.20, y));
          col = mix(col, uTop, smoothstep(0.16, 0.74, y));
          col = mix(col * 0.30, col, smoothstep(-0.20, 0.0, y));

          vec3 flatSun = normalize(vec3(uSunDir.x, 0.0, uSunDir.z) + vec3(1e-5));
          vec3 flatDir = normalize(vec3(d.x, 0.0, d.z) + vec3(1e-5));
          float az = max(dot(flatDir, flatSun), 0.0);
          float band = exp(-abs(y) * 8.5);
          col += uHaze * band * uHazeI * (0.40 + 0.60 * pow(az, 2.5));

          float sd = max(dot(d, normalize(uSunDir)), 0.0);
          float disc = smoothstep(0.99950, 0.99984, sd);
          float halo = pow(sd, 7.0) * 0.30 + pow(sd, 180.0) * 1.15;
          col += uSunC * (halo + disc * 5.5) * uSunI;

          float md = max(dot(d, normalize(uMoonDir)), 0.0);
          col += vec3(0.62, 0.74, 1.0) * pow(md, 260.0) * 0.35 * uMoonI;

          float n = fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453);
          col += (n - 0.5) * 0.0055;

          gl_FragColor = vec4(max(col, 0.0), 1.0);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }`
    });
    this.sky = new THREE.Mesh(new THREE.SphereGeometry(1500, 32, 20), this.skyMat);
    this.sky.renderOrder = -1000;
    this.sky.frustumCulled = false;
    scene.add(this.sky);

    /* ---- rig de luz: key + fill + lua + hemisférica ---- */
    this.sun = new THREE.DirectionalLight(0xffffff, 2.6);
    this.sun.castShadow = true;
    this.sun.shadow.bias = -0.0005;
    this.sun.shadow.normalBias = 0.028;
    scene.add(this.sun, this.sun.target);

    this.fill = new THREE.DirectionalLight(0x9fc8ff, 0.22);
    scene.add(this.fill, this.fill.target);

    this.moonLight = new THREE.DirectionalLight(0x8fb4ff, 0);
    scene.add(this.moonLight, this.moonLight.target);

    this.hemi = new THREE.HemisphereLight(0xbfd8e8, 0x2a3a2a, 0.9);
    scene.add(this.hemi);

    /* ---- estrelas: cintilação por ponto + faixa galáctica ---- */
    const FIELD = 420, BAND = 200, TOTAL = FIELD + BAND;
    const pos = new Float32Array(TOTAL * 3);
    const col = new Float32Array(TOTAL * 3);
    const size = new Float32Array(TOTAL);
    const phase = new Float32Array(TOTAL);
    const tint = new THREE.Color();
    let s = 20260724;
    const rnd = () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
    for (let i = 0; i < TOTAL; i++) {
      let a, e;
      if (i < FIELD) {
        a = rnd() * Math.PI * 2;
        e = Math.asin(rnd() * 0.96 + 0.03);
      } else {
        /* faixa inclinada, densa no plano galáctico */
        const t = rnd() * Math.PI * 2;
        const spread = (rnd() - 0.5) * 0.20;
        const gx = Math.cos(t), gy = Math.sin(t) * 0.42 + spread, gz = Math.sin(t) * 0.90;
        const l = Math.hypot(gx, gy, gz) || 1;
        a = Math.atan2(gz / l, gx / l);
        e = Math.asin(clamp(Math.abs(gy / l) + 0.05, 0.02, 0.99));
      }
      const ce = Math.cos(e), R = 1400;
      pos[i * 3] = Math.cos(a) * ce * R;
      pos[i * 3 + 1] = Math.sin(e) * R;
      pos[i * 3 + 2] = Math.sin(a) * ce * R;
      const warm = rnd();
      tint.setHSL(warm < 0.7 ? 0.58 : warm < 0.9 ? 0.10 : 0.02, 0.35, 0.82);
      col[i * 3] = tint.r; col[i * 3 + 1] = tint.g; col[i * 3 + 2] = tint.b;
      const bright = i < FIELD ? rnd() : rnd() * 0.5;
      size[i] = 1.0 + bright * bright * 3.4;
      phase[i] = rnd();
    }
    const starGeo = new THREE.BufferGeometry();
    starGeo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    starGeo.setAttribute('aColor', new THREE.BufferAttribute(col, 3));
    starGeo.setAttribute('aSize', new THREE.BufferAttribute(size, 1));
    starGeo.setAttribute('aPhase', new THREE.BufferAttribute(phase, 1));
    this.starMat = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, fog: false,
      blending: THREE.AdditiveBlending,
      uniforms: {
        uTime: { value: 0 },
        uOpacity: { value: 0 },
        uPR: { value: Math.min(2, (typeof devicePixelRatio === 'number' ? devicePixelRatio : 1)) }
      },
      vertexShader: /* glsl */`
        attribute vec3 aColor; attribute float aSize; attribute float aPhase;
        uniform float uTime, uOpacity, uPR;
        varying float vA; varying vec3 vC;
        void main() {
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          gl_Position = projectionMatrix * mv;
          float tw = 0.62 + 0.38 * sin(uTime * 1.9 + aPhase * 6.2831);
          gl_PointSize = aSize * uPR * tw;
          vA = uOpacity * tw;
          vC = aColor;
        }`,
      fragmentShader: /* glsl */`
        varying float vA; varying vec3 vC;
        void main() {
          float d = length(gl_PointCoord - 0.5);
          float a = smoothstep(0.5, 0.05, d);
          if (a < 0.01 || vA < 0.005) discard;
          gl_FragColor = vec4(vC, a * vA);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }`
    });
    this.stars = new THREE.Points(starGeo, this.starMat);
    this.stars.frustumCulled = false;
    this._starTotal = TOTAL;
    scene.add(this.stars);

    /* ---- lua ---- */
    this.moon = new THREE.Sprite(new THREE.SpriteMaterial({
      map: moonTexture(), transparent: true, depthWrite: false, fog: false, opacity: 0
    }));
    this.moon.scale.set(112, 112, 1);
    scene.add(this.moon);

    /* ---- nuvens: cumulus baixos + cirrus altos ---- */
    this.clouds = [];
    this.cirrus = [];
    const ct = [cloudTexture(11), cloudTexture(97), cloudTexture(451)];
    for (let i = 0; i < 9; i++) {
      const m = new THREE.SpriteMaterial({
        map: ct[i % 3], transparent: true, depthWrite: false, fog: false, opacity: 0.5
      });
      const sp = new THREE.Sprite(m);
      const a = (i / 9) * Math.PI * 2 + rnd() * 0.5;
      const r = 260 + rnd() * 620;
      sp.position.set(Math.cos(a) * r, 165 + rnd() * 130, Math.sin(a) * r);
      sp.scale.set(230 + rnd() * 210, 78 + rnd() * 62, 1);
      sp.userData = { drift: 2.4 + rnd() * 3.2, tint: 0.82 + rnd() * 0.3, base: 0.40 + rnd() * 0.22 };
      scene.add(sp);
      this.clouds.push(sp);
    }
    const cir = cirrusTexture(7331);
    for (let i = 0; i < 5; i++) {
      const m = new THREE.SpriteMaterial({
        map: cir, transparent: true, depthWrite: false, fog: false, opacity: 0.3
      });
      const sp = new THREE.Sprite(m);
      const a = (i / 5) * Math.PI * 2 + 0.7;
      const r = 420 + rnd() * 520;
      sp.position.set(Math.cos(a) * r, 330 + rnd() * 120, Math.sin(a) * r);
      sp.scale.set(420 + rnd() * 260, 70 + rnd() * 40, 1);
      sp.userData = { drift: 6 + rnd() * 5, base: 0.20 + rnd() * 0.14 };
      scene.add(sp);
      this.cirrus.push(sp);
    }

    /* ---- estado público + caches (zero alocação no update) ---- */
    this.sunDir = new THREE.Vector3(0, 1, 0);
    this.moonDir = new THREE.Vector3(0, -1, 0);
    this.sunColor = new THREE.Color(0xffffff);
    this.hazeColor = new THREE.Color();
    this.night = 0;
    this.exposure = 1.1;
    this.sunAltitude = 1;
    this.timeLabel = 'Meio-dia';
    this.fogNear = 60;
    this.fogFar = 520;

    this._lightDir = new THREE.Vector3();
    this._moonLightDir = new THREE.Vector3();
    this._right = new THREE.Vector3();
    this._up = new THREE.Vector3();
    this._snap = new THREE.Vector3();
    this._tmp = new THREE.Vector3();
    this._worldUp = new THREE.Vector3(0, 1, 0);
    this._axisX = new THREE.Vector3(1, 0, 0);
    this._cA = new THREE.Color();
    this._cB = new THREE.Color();
    this._clock = 0;
    this._flash = 0;
    this._shadowExtent = 95;

    this.applyTier(tier);
  }

  /* ---------------------------------------------------------------------------
     Qualidade
     ------------------------------------------------------------------------ */
  applyTier(tier) {
    this.tier = tier;
    const size = tier.shadowSize || 1024;
    this._shadowExtent = size >= 2048 ? 96 : size >= 1024 ? 78 : 60;

    this.sun.castShadow = !!tier.shadows;
    if (this.sun.shadow.mapSize.x !== size) {
      this.sun.shadow.mapSize.set(size, size);
      if (this.sun.shadow.map) { this.sun.shadow.map.dispose(); this.sun.shadow.map = null; }
    }
    const sc = this.sun.shadow.camera;
    const e = this._shadowExtent;
    sc.left = -e; sc.right = e; sc.top = e; sc.bottom = -e;
    sc.near = 8; sc.far = 460;
    sc.updateProjectionMatrix();

    const stars = tier.shadows ? this._starTotal : Math.min(this._starTotal, 300);
    this.stars.geometry.setDrawRange(0, stars);
    this.starMat.uniforms.uPR.value = Math.min(2, tier.pixel || 1);

    for (const c of this.clouds) c.visible = !!tier.clouds;
    for (const c of this.cirrus) c.visible = !!tier.clouds && size >= 1024;
  }

  /* pico de luz de relâmpago — decai sozinho, soma sobre o key solar */
  flash(amount = 1) {
    this._flash = Math.min(3.2, this._flash + Math.abs(amount));
  }

  /* ---------------------------------------------------------------------------
     Frame
     ------------------------------------------------------------------------ */
  update(hour, focus, dt = 0.016) {
    const h = ((hour % 24) + 24) % 24;
    const step = clamp(dt, 0, 0.1);
    this._clock += step;

    /* interpolação da paleta */
    let a = KEYS[0], b = KEYS[KEYS.length - 1];
    for (let i = 0; i < KEYS.length - 1; i++) {
      if (h >= KEYS[i].h && h <= KEYS[i + 1].h) { a = KEYS[i]; b = KEYS[i + 1]; break; }
    }
    const t = (h - a.h) / Math.max(0.0001, b.h - a.h);
    const U = this.skyMat.uniforms;
    U.uTop.value.copy(a.top).lerp(b.top, t);
    U.uMid.value.copy(a.mid).lerp(b.mid, t);
    U.uBot.value.copy(a.bot).lerp(b.bot, t);
    this.hazeColor.copy(a.haze).lerp(b.haze, t);
    U.uHaze.value.copy(this.hazeColor);
    U.uHazeI.value = lerp(a.hazeI, b.hazeI, t);
    this.sunColor.copy(a.sunC).lerp(b.sunC, t);
    U.uSunC.value.copy(this.sunColor);

    const sunI = lerp(a.sunI, b.sunI, t);
    const hemiI = lerp(a.hemiI, b.hemiI, t);
    this.exposure = lerp(a.exposure, b.exposure, t);

    /* trajetória: nasce no interior (-x), se afoga no mar (+x) */
    const dayT = (h - 6) / 12;
    const elev = Math.sin(dayT * Math.PI) * 1.30;
    const az = Math.PI * (1 - dayT);
    const ce = Math.cos(elev);
    this.sunDir.set(Math.cos(az) * ce, Math.sin(elev), 0.34 * ce).normalize();
    this.sunAltitude = this.sunDir.y;
    U.uSunDir.value.copy(this.sunDir);

    this.moonDir.set(-this.sunDir.x, -this.sunDir.y, -this.sunDir.z * 0.6 + 0.22).normalize();
    U.uMoonDir.value.copy(this.moonDir);

    /* noite acompanha o cruzamento real do horizonte */
    this.night = clamp((0.085 - this.sunAltitude) / 0.30, 0, 1);
    const above = smooth(-0.075, 0.045, this.sunAltitude);
    U.uSunI.value = Math.max(0, sunI) * 0.62 * above;
    U.uMoonI.value = this.night * smooth(-0.02, 0.16, this.moonDir.y);

    /* key solar com sombra estabilizada em texel */
    this._lightDir.copy(this.sunDir);
    if (this._lightDir.y < 0.035) this._lightDir.y = 0.035;
    this._lightDir.normalize();
    this._flash = Math.max(0, this._flash - step * 5.5);
    this.sun.intensity = Math.max(0, sunI) * above + this._flash;
    this.sun.color.copy(this.sunColor);
    if (this._flash > 0.02) this.sun.color.lerp(this._cA.setRGB(0.82, 0.90, 1.0), clamp(this._flash * 0.35, 0, 0.8));
    this._placeShadowed(this.sun, this._lightDir, focus, 190);

    /* fill frio de recorte, oposto ao sol */
    this.fill.intensity = 0.10 + (1 - this.night) * 0.16 + this.night * 0.10;
    this.fill.color.copy(this._cA.setHex(0x9fc8ff)).lerp(this.sunColor, (1 - this.night) * 0.35);
    this._tmp.copy(this._lightDir).multiplyScalar(-1);
    this._tmp.y = Math.abs(this._tmp.y) * 0.5 + 0.42;
    this._tmp.normalize();
    this.fill.position.copy(focus).addScaledVector(this._tmp, 150);
    this.fill.target.position.copy(focus);

    /* lua */
    this._moonLightDir.copy(this.moonDir);
    if (this._moonLightDir.y < 0.06) this._moonLightDir.y = 0.06;
    this._moonLightDir.normalize();
    this.moonLight.intensity = this.night * 0.42 * smooth(-0.02, 0.18, this.moonDir.y);
    this.moonLight.position.copy(focus).addScaledVector(this._moonLightDir, 170);
    this.moonLight.target.position.copy(focus);
    this.moon.position.copy(focus).addScaledVector(this.moonDir, 1250);
    this.moon.material.opacity = this.night * smooth(-0.04, 0.14, this.moonDir.y);
    this.moon.material.color.copy(this._cA.setHex(0xffffff)).lerp(this.sunColor, (1 - this.night) * 0.4);

    /* hemisférica: céu e反弹 do chão mudam com a hora */
    this.hemi.intensity = hemiI + this._flash * 0.25;
    this.hemi.color.copy(a.hemiSky).lerp(b.hemiSky, t);
    this.hemi.groundColor.copy(a.hemiGround).lerp(b.hemiGround, t);

    /* névoa base — o clima refina por cima depois */
    const fog = this.scene.fog;
    if (fog) {
      fog.color.copy(a.fog).lerp(b.fog, t);
      this.fogNear = 58 - this.night * 16;
      this.fogFar = 540 - this.night * 210;
      fog.near = this.fogNear;
      fog.far = this.fogFar;
    }

    /* dome e estrelas acompanham o observador */
    this.sky.position.copy(focus);
    this.stars.position.copy(focus);
    this.starMat.uniforms.uTime.value = this._clock;
    this.starMat.uniforms.uOpacity.value = this.night * 0.95;

    /* nuvens: deriva, wrap em torno do foco e barriga acesa no poente */
    const lowSun = clamp(1 - Math.abs(this.sunAltitude) * 3.2, 0, 1) * (1 - this.night * 0.55);
    const cloudBase = this._cA.setHex(0xffffff).lerp(this.sunColor, lowSun * 0.72);
    cloudBase.multiplyScalar(1 - this.night * 0.78);
    const R = 980;
    for (const c of this.clouds) {
      if (!c.visible) continue;
      c.position.x += c.userData.drift * step;
      this._wrap(c.position, focus, R);
      c.material.color.copy(cloudBase).multiplyScalar(c.userData.tint);
      c.material.opacity = c.userData.base * (1 - this.night * 0.55) + lowSun * 0.14;
    }
    for (const c of this.cirrus) {
      if (!c.visible) continue;
      c.position.x += c.userData.drift * step;
      this._wrap(c.position, focus, R);
      c.material.color.copy(cloudBase);
      c.material.opacity = c.userData.base * (1 - this.night * 0.7) + lowSun * 0.12;
    }

    for (const [from, to, label] of LABELS) {
      if (h >= from && h < to) { this.timeLabel = label; break; }
    }
  }

  /* posiciona o key com snapping na grade de texels da sombra */
  _placeShadowed(light, dir, focus, dist) {
    const texel = (this._shadowExtent * 2) / Math.max(256, light.shadow.mapSize.x);
    this._right.crossVectors(this._worldUp, dir);
    if (this._right.lengthSq() < 1e-6) this._right.crossVectors(this._axisX, dir);
    this._right.normalize();
    this._up.crossVectors(dir, this._right).normalize();

    const px = Math.floor(focus.dot(this._right) / texel) * texel;
    const py = Math.floor(focus.dot(this._up) / texel) * texel;
    const pz = focus.dot(dir);

    this._snap.set(0, 0, 0)
      .addScaledVector(this._right, px)
      .addScaledVector(this._up, py)
      .addScaledVector(dir, pz);

    light.position.copy(this._snap).addScaledVector(dir, dist);
    light.target.position.copy(this._snap);
    light.target.updateMatrixWorld();
  }

  _wrap(p, focus, R) {
    if (p.x - focus.x > R) p.x -= R * 2;
    else if (p.x - focus.x < -R) p.x += R * 2;
    if (p.z - focus.z > R) p.z -= R * 2;
    else if (p.z - focus.z < -R) p.z += R * 2;
  }
}