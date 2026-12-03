import * as THREE from 'three';
import { LAYOUT } from './layout.js';

/* ============================================================================
   NEON HARBOR — ocean.js
   ----------------------------------------------------------------------------
   O mar de Costa Serena. A superfície agora é resolvida na GPU: o deslocamento
   vertical roda no vertex shader e a normal é analítica no fragment, então o
   detalhe fino do brilho independe da tesselação. A CPU deixou de reescrever
   2.401 vértices e recalcular normais a cada quadro.

   A MESMA fórmula existe nos dois lados, gerada de uma fonte só: o que o olho
   vê é exatamente o que `surfaceAt()` amostra para lancha, jet e nado. Nada de
   barco flutuando meio metro fora da água.

   Além do mar aberto, este arquivo passa a desenhar os corpos d'água internos
   (lagoa, braço do mangue e canal do porto). Antes eles existiam na física e no
   minimapa, mas não tinham superfície: o jogador nadava no vazio. A descoberta
   é feita por import dinâmico no construtor — em tempo de execução, sem criar
   ciclo de avaliação com districts.js, que importa WATER_X daqui.

   Contrato preservado: WATER_X, waveY(x,z,t), new Ocean(scene),
   update(dt, sunColor), surfaceAt(x,z), .t, .mesh, .mat, .foam.
   Adições: update(dt, sunColor, sunDir), waveNormal(), addBodies(),
   setSun(), setDetail(), dispose().
   ========================================================================== */

export const WATER_X = LAYOUT.HALF + 88;

/* fonte única das ondas — daqui saem o GLSL e a função de CPU */
const WAVE = {
  base: -0.32,
  a: [0.24, 0.17, 0.09],
  k: [0.08, 0.11, 0.05],
  w: [1.1, 0.9, 0.6]
};

export function waveY(x, z, t) {
  return WAVE.base +
    WAVE.a[0] * Math.sin(x * WAVE.k[0] + t * WAVE.w[0]) +
    WAVE.a[1] * Math.sin(z * WAVE.k[1] + t * WAVE.w[1]) +
    WAVE.a[2] * Math.sin((x + z) * WAVE.k[2] + t * WAVE.w[2]);
}

/* inclinação da superfície — útil para inclinar embarcações e esteira */
export function waveSlope(x, z, t, out) {
  const c0 = Math.cos(x * WAVE.k[0] + t * WAVE.w[0]);
  const c1 = Math.cos(z * WAVE.k[1] + t * WAVE.w[1]);
  const c2 = Math.cos((x + z) * WAVE.k[2] + t * WAVE.w[2]);
  const dx = WAVE.a[0] * WAVE.k[0] * c0 + WAVE.a[2] * WAVE.k[2] * c2;
  const dz = WAVE.a[1] * WAVE.k[1] * c1 + WAVE.a[2] * WAVE.k[2] * c2;
  if (out) { out.x = dx; out.z = dz; return out; }
  return { x: dx, z: dz };
}

const f = n => n.toFixed(6);

const GLSL_WAVE = /* glsl */`
  float nhWave(vec2 p, float t) {
    return ${f(WAVE.base)}
      + ${f(WAVE.a[0])} * sin(p.x * ${f(WAVE.k[0])} + t * ${f(WAVE.w[0])})
      + ${f(WAVE.a[1])} * sin(p.y * ${f(WAVE.k[1])} + t * ${f(WAVE.w[1])})
      + ${f(WAVE.a[2])} * sin((p.x + p.y) * ${f(WAVE.k[2])} + t * ${f(WAVE.w[2])});
  }
  vec2 nhSlope(vec2 p, float t) {
    float c0 = cos(p.x * ${f(WAVE.k[0])} + t * ${f(WAVE.w[0])});
    float c1 = cos(p.y * ${f(WAVE.k[1])} + t * ${f(WAVE.w[1])});
    float c2 = cos((p.x + p.y) * ${f(WAVE.k[2])} + t * ${f(WAVE.w[2])});
    return vec2(
      ${f(WAVE.a[0] * WAVE.k[0])} * c0 + ${f(WAVE.a[2] * WAVE.k[2])} * c2,
      ${f(WAVE.a[1] * WAVE.k[1])} * c1 + ${f(WAVE.a[2] * WAVE.k[2])} * c2
    );
  }
`;

const GLSL_NOISE = /* glsl */`
  float nhHash(vec2 p) {
    return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
  }
  float nhNoise(vec2 p) {
    vec2 i = floor(p), fr = fract(p);
    vec2 u = fr * fr * (3.0 - 2.0 * fr);
    return mix(mix(nhHash(i), nhHash(i + vec2(1.0, 0.0)), u.x),
               mix(nhHash(i + vec2(0.0, 1.0)), nhHash(i + vec2(1.0, 1.0)), u.x), u.y);
  }
`;

/* ---------------------------------------------------------------------------
   Material da superfície — compartilhado pelo mar e pelos corpos internos
   ------------------------------------------------------------------------ */
function surfaceMaterial() {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: true,
    side: THREE.FrontSide,
    uniforms: {
      uTime: { value: 0 },
      uSunDir: { value: new THREE.Vector3(0.62, 0.2, 0.32).normalize() },
      uSunColor: { value: new THREE.Color(0xffd9a0) },
      uSkyColor: { value: new THREE.Color(0x7ec8e8) },
      uShallow: { value: new THREE.Color(0x1a8f9e) },
      uDeep: { value: new THREE.Color(0x062a34) },
      uShoreX: { value: WATER_X },
      uOpacity: { value: 0.94 },
      uDetail: { value: 1 },
      uFogColor: { value: new THREE.Color(0x0e3a46) },
      uFogNear: { value: 60 },
      uFogFar: { value: 520 },
      uCamera: { value: new THREE.Vector3() }
    },
    vertexShader: /* glsl */`
      uniform float uTime;
      varying vec3 vWorld;
      varying float vFogDepth;
      varying float vHeight;
      ${GLSL_WAVE}
      void main() {
        vec4 wp = modelMatrix * vec4(position, 1.0);
        float h = nhWave(wp.xz, uTime);
        wp.y += h;
        vHeight = h;
        vWorld = wp.xyz;
        vec4 mv = viewMatrix * wp;
        vFogDepth = -mv.z;
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: /* glsl */`
      precision highp float;
      uniform float uTime, uOpacity, uDetail, uShoreX, uFogNear, uFogFar;
      uniform vec3 uSunDir, uSunColor, uSkyColor, uShallow, uDeep, uFogColor, uCamera;
      varying vec3 vWorld;
      varying float vFogDepth;
      varying float vHeight;
      ${GLSL_WAVE}
      ${GLSL_NOISE}

      void main() {
        vec2 p = vWorld.xz;
        vec2 slope = nhSlope(p, uTime);

        /* ondulação fina: só inclina a normal, não desloca a superfície,
           então o empuxo amostrado na CPU continua exato */
        float d1 = nhNoise(p * 0.55 + vec2(uTime * 0.35, uTime * 0.21));
        float d2 = nhNoise(p * 1.30 - vec2(uTime * 0.27, uTime * 0.44));
        slope += (vec2(d1, d2) - 0.5) * 0.16 * uDetail;

        vec3 N = normalize(vec3(-slope.x, 1.0, -slope.y));
        vec3 V = normalize(uCamera - vWorld);
        vec3 L = normalize(uSunDir);
        vec3 H = normalize(L + V);

        /* profundidade aparente: rasa e turquesa perto da areia, petróleo adentro */
        float offshore = clamp((vWorld.x - uShoreX) / 190.0, 0.0, 1.0);
        float depth = mix(0.18, 1.0, offshore);
        vec3 body = mix(uShallow, uDeep, depth);

        /* fresnel de Schlick: o mar vira espelho no rasante */
        float fres = pow(1.0 - clamp(dot(N, V), 0.0, 1.0), 5.0);
        fres = mix(0.03, 1.0, fres);
        vec3 col = mix(body, uSkyColor, fres * 0.78);

        /* especular largo + glitter de micro-facetas */
        float spec = pow(max(dot(N, H), 0.0), 220.0);
        float glit = pow(max(dot(N, H), 0.0), 900.0);
        float sparkle = step(0.72, nhNoise(p * 3.1 + uTime * 1.7)) * uDetail;
        col += uSunColor * (spec * 1.5 + glit * sparkle * 3.4);

        /* caminho de sol na água, alinhado ao azimute */
        vec2 flatV = normalize(V.xz + vec2(1e-5));
        vec2 flatL = normalize(L.xz + vec2(1e-5));
        float path = pow(max(dot(flatV, flatL), 0.0), 6.0);
        col += uSunColor * path * 0.14 * max(L.y, 0.0);

        /* crista branca onde a onda empina */
        float crest = smoothstep(0.16, 0.34, vHeight) * (0.35 + 0.65 * d2);
        col += vec3(0.72, 0.86, 0.92) * crest * 0.22 * uDetail;

        /* névoa da cena, aplicada à mão para não depender de defines */
        float fogF = smoothstep(uFogNear, uFogFar, vFogDepth);
        col = mix(col, uFogColor, fogF);

        gl_FragColor = vec4(max(col, 0.0), uOpacity);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`
  });
}

/* ---------------------------------------------------------------------------
   Espuma da arrebentação
   ------------------------------------------------------------------------ */
function foamMaterial() {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    uniforms: {
      uTime: { value: 0 },
      uColor: { value: new THREE.Color(0xcfeef2) },
      uStrength: { value: 1 },
      uFogColor: { value: new THREE.Color(0x0e3a46) },
      uFogNear: { value: 60 },
      uFogFar: { value: 520 }
    },
    vertexShader: /* glsl */`
      varying vec2 vUv;
      varying float vFogDepth;
      varying vec3 vWorld;
      void main() {
        vUv = uv;
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorld = wp.xyz;
        vec4 mv = viewMatrix * wp;
        vFogDepth = -mv.z;
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: /* glsl */`
      precision highp float;
      uniform float uTime, uStrength, uFogNear, uFogFar;
      uniform vec3 uColor, uFogColor;
      varying vec2 vUv;
      varying float vFogDepth;
      varying vec3 vWorld;
      ${GLSL_NOISE}
      void main() {
        /* vUv.x atravessa a faixa: 0 = mar, 1 = areia */
        float across = vUv.x;
        float run = vWorld.z * 0.09;

        /* a linha de arrebentação respira e recua irregular ao longo da praia */
        float surge = 0.5 + 0.28 * sin(uTime * 0.55 + run * 1.7)
                        + 0.14 * nhNoise(vec2(run * 2.3, uTime * 0.4));
        float edge = smoothstep(surge + 0.30, surge - 0.06, across);
        float lip = smoothstep(surge - 0.34, surge - 0.02, across) *
                    (1.0 - smoothstep(surge - 0.02, surge + 0.10, across));

        float grain = nhNoise(vec2(vWorld.z * 0.7, across * 9.0 - uTime * 1.1));
        float bubbles = smoothstep(0.45, 0.95, grain);

        float a = edge * (0.30 + 0.55 * bubbles) + lip * 0.55;
        a *= uStrength;
        if (a < 0.01) discard;

        float fogF = smoothstep(uFogNear, uFogFar, vFogDepth);
        vec3 col = mix(uColor, uFogColor, fogF);
        gl_FragColor = vec4(col, a * (1.0 - fogF * 0.7));
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`
  });
}

/* ---------------------------------------------------------------------------
   Ocean
   ------------------------------------------------------------------------ */
export class Ocean {
  constructor(scene, bodies = null) {
    this.scene = scene;
    this.t = 0;
    this.bodies = [];
    this._detail = 1;
    this._slope = { x: 0, z: 0 };
    this._sunDir = new THREE.Vector3(0.62, 0.2, 0.32).normalize();
    this._sky = new THREE.Color();
    this._daySky = new THREE.Color(0x7ec8e8);
    this._tmp = new THREE.Color();

    this.mat = surfaceMaterial();
    this.foamMat = foamMaterial();

    /* mar aberto: tesselação suficiente para a silhueta das ondas grandes;
       o detalhe fino vem da normal analítica no fragment */
    const geo = new THREE.PlaneGeometry(1500, 3400, 56, 96);
    geo.rotateX(-Math.PI / 2);
    this.mesh = new THREE.Mesh(geo, this.mat);
    this.mesh.position.set(WATER_X + 740, 0, 0);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 1;
    scene.add(this.mesh);

    /* arrebentação: faixa larga com borda irregular, não um risco reto */
    const fg = new THREE.PlaneGeometry(11, 3400, 1, 220);
    fg.rotateX(-Math.PI / 2);
    this.foam = new THREE.Mesh(fg, this.foamMat);
    this.foam.position.set(WATER_X + 3.5, 0.05, 0);
    this.foam.frustumCulled = false;
    this.foam.renderOrder = 2;
    scene.add(this.foam);

    if (bodies && bodies.length) {
      this.addBodies(bodies);
    } else {
      /* descoberta em tempo de execução: sem ciclo de avaliação de módulos,
         porque districts.js importa WATER_X daqui no topo */
      import('./districts.js')
        .then(m => { if (m && m.WATER_BODIES) this.addBodies(m.WATER_BODIES); })
        .catch(() => { /* sem módulos dinâmicos: o mar aberto segue intacto */ });
    }
  }

  /* ---------------------------------------------------------------------------
     Corpos d'água internos — lagoa, mangue e canal
     ------------------------------------------------------------------------ */
  addBodies(bodies) {
    if (!bodies || !bodies.length) return;
    for (const b of bodies) {
      if (this.bodies.some(e => e.id === b.id && e.rect === b)) continue;
      const w = Math.max(2, b.x1 - b.x0);
      const h = Math.max(2, b.z1 - b.z0);
      const geo = new THREE.PlaneGeometry(w, h, Math.max(2, Math.round(w / 14)), Math.max(2, Math.round(h / 14)));
      geo.rotateX(-Math.PI / 2);
      const mesh = new THREE.Mesh(geo, this.mat);
      mesh.position.set((b.x0 + b.x1) / 2, 0, (b.z0 + b.z1) / 2);
      mesh.frustumCulled = false;
      mesh.renderOrder = 1;
      this.scene.add(mesh);

      /* margem de espuma parada: água rasa de mangue e canal */
      const rim = new THREE.Mesh(
        new THREE.RingGeometry(Math.min(w, h) * 0.42, Math.min(w, h) * 0.5, 24),
        this.foamMat
      );
      rim.rotation.x = -Math.PI / 2;
      rim.position.set(mesh.position.x, 0.04, mesh.position.z);
      rim.visible = false;
      this.bodies.push({ id: b.id || null, rect: b, mesh, rim });
    }
  }

  /* direção do sol para o caminho de brilho — city pode ligar depois */
  setSun(dir) {
    if (!dir) return;
    this._sunDir.copy(dir).normalize();
    this.mat.uniforms.uSunDir.value.copy(this._sunDir);
  }

  setDetail(level) {
    this._detail = level;
    this.mat.uniforms.uDetail.value = level;
    this.foamMat.uniforms.uStrength.value = 0.35 + level * 0.65;
    for (const b of this.bodies) b.mesh.visible = level > 0.2;
  }

  /* ---------------------------------------------------------------------------
     Frame — zero alocação, zero reescrita de vértices
     ------------------------------------------------------------------------ */
  update(dt, sunColor, sunDir) {
    const step = dt > 0 ? Math.min(dt, 0.1) : 0.016;
    this.t += step;

    const u = this.mat.uniforms;
    u.uTime.value = this.t;
    this.foamMat.uniforms.uTime.value = this.t;

    if (sunDir) this.setSun(sunDir);

    if (sunColor) {
      u.uSunColor.value.copy(sunColor);
      /* cor de céu refletida: puxa o matiz do sol e afunda junto com a noite */
      const luma = sunColor.r * 0.299 + sunColor.g * 0.587 + sunColor.b * 0.114;
      this._sky.copy(sunColor).lerp(this._daySky, 0.55).multiplyScalar(0.22 + Math.min(1, luma) * 0.9);
      u.uSkyColor.value.copy(this._sky);
      this.foamMat.uniforms.uColor.value.copy(this._tmp.setHex(0xcfeef2)).lerp(sunColor, 0.28);
    }

    /* névoa da cena sincronizada nos dois materiais */
    const fog = this.scene.fog;
    if (fog && fog.isFog) {
      u.uFogColor.value.copy(fog.color);
      u.uFogNear.value = fog.near;
      u.uFogFar.value = fog.far;
      const fu = this.foamMat.uniforms;
      fu.uFogColor.value.copy(fog.color);
      fu.uFogNear.value = fog.near;
      fu.uFogFar.value = fog.far;
    }

    /* posição do observador para o fresnel */
    const cam = this.scene.userData && this.scene.userData.nhCamera;
    if (cam) u.uCamera.value.copy(cam.position);
    else if (this._lastCam) u.uCamera.value.copy(this._lastCam);
  }

  /* a câmera é injetada sem acoplar o oceano ao renderer */
  setCamera(camera) {
    if (!camera) return;
    this._lastCam = camera.position;
    this.mat.uniforms.uCamera.value.copy(camera.position);
  }

  /* ---------------------------------------------------------------------------
     Amostragem para física, nado e áudio
     ------------------------------------------------------------------------ */
  surfaceAt(x, z) { return waveY(x, z, this.t); }

  waveNormal(x, z, out) {
    const s = waveSlope(x, z, this.t, this._slope);
    const inv = 1 / Math.hypot(s.x, 1, s.z);
    const target = out || new THREE.Vector3();
    return target.set(-s.x * inv, inv, -s.z * inv);
  }

  /* profundidade relativa à costa: 0 na areia, 1 em mar aberto */
  depthAt(x) {
    return Math.max(0, Math.min(1, (x - WATER_X) / 190));
  }

  dispose() {
    this.scene.remove(this.mesh);
    this.scene.remove(this.foam);
    this.mesh.geometry.dispose();
    this.foam.geometry.dispose();
    for (const b of this.bodies) {
      this.scene.remove(b.mesh);
      this.scene.remove(b.rim);
      b.mesh.geometry.dispose();
      b.rim.geometry.dispose();
    }
    this.bodies.length = 0;
    this.mat.dispose();
    this.foamMat.dispose();
  }
}