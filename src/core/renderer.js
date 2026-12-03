import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { FXAAShader } from 'three/addons/shaders/FXAAShader.js';
import { events } from './events.js';

/* ============================================================================
   NEON HARBOR — core/renderer.js
   ----------------------------------------------------------------------------
   WebGL, pilha de pós-processamento e o contrato de tamanho/qualidade da cena.

   Correções estruturais desta versão:
     • RECOMPILAÇÃO DE SHADER A CADA TROCA DE TIER. applyTier marcava
       material.needsUpdate em TODA a cena, sempre. Com a cidade instanciada são
       dezenas de materiais recompilados: centenas de milissegundos de travada
       justamente quando o governor estava tentando aliviar o quadro. Só
       ligar/desligar sombra exige isso — mudar pixel ratio e bloom, não. Agora a
       varredura acontece apenas quando o estado de sombra realmente muda.
     • CONTAGEM DE DRAW CALLS MENTIROSA. O three zera renderer.info a cada
       chamada de render. Com o composer são vários passes por quadro, então o
       painel mostrava só o último passe (1 call) em vez da cena inteira. Agora
       autoReset fica desligado e o reset é nosso, uma vez por quadro: o número
       passa a ser o custo real do frame.
     • ANTIALIAS QUE NÃO EXISTIA. antialias:true no renderer não alcança a imagem
       composta — o composer desenha em alvos próprios sem MSAA e o que chega na
       tela é um quad de tela cheia. Pagava-se MSAA e não havia AA nenhum no
       caminho com bloom. Agora existe um passe FXAA depois do tone mapping.
     • RESIZE SEM FREIO. Cada evento de resize realocava todos os render targets;
       arrastar a borda da janela disparava dezenas. Agora é agrupado num rAF.
     • PERDA DE CONTEXTO ERA TELA PRETA PARA SEMPRE. Comum em celular ao voltar
       do background. Agora há tratamento de lost/restored com reconstrução.
     • PRECISÃO DE PROFUNDIDADE. near 0.1 com far 3000 brigava com a pintura de
       rua a 4 cm do asfalto. near 0.2 devolve precisão sem cortar a câmera.

   O que passa a existir:
     • ORÇAMENTO DE PIXELS. O DPR pedido é limitado pela área real de desenho,
       então um 4K em DPR 2 não aloca centenas de megabytes de alvo.
     • HDR DE VERDADE. Alvos half-float: o néon acima de 1.0 chega inteiro no
       bloom em vez de ser cortado antes do brilho.
     • BLOOM QUE RESPIRA COM A NOITE. Com DayNight ligado, força e limiar
       acompanham o escurecer — o letreiro acende de verdade ao anoitecer.
     • EXPOSIÇÃO E BLOOM AJUSTÁVEIS ao vivo, e um dispose() que devolve a GPU.

   Contrato preservado: new Renderer(container), .renderer, .scene, .camera,
   .composer, .bloom, .useComposer, applyTier(t), _size(), render(), .info.
   Adições: attach({dayNight}), setPixelRatio(v), setExposure(v), setBloom(o),
   .stats, dispose().
   ========================================================================== */

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const COARSE = typeof matchMedia === 'function' && matchMedia('(pointer:coarse)').matches;
const PIXEL_BUDGET = COARSE ? 1.5e6 : 3.2e6;

export class Renderer {
  constructor(container, opts) {
    const o = opts || {};
    this.container = container;
    this._lost = false;
    this._disposed = false;
    this._frames = 0;
    this._shadows = true;
    this._requestedPixel = Math.min(2, (typeof devicePixelRatio === 'number' ? devicePixelRatio : 1) || 1);
    this._appliedPixel = 0;
    this._sizeQueued = 0;
    this._dn = null;
    this._lastNight = -1;
    this._offs = [];

    this.renderer = new THREE.WebGLRenderer({
      antialias: true,                 /* alcança o caminho direto do tier baixo */
      powerPreference: 'high-performance',
      stencil: false,
      alpha: false,
      depth: true
    });
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.12;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.info.autoReset = false;   /* o custo do quadro inteiro, não do último passe */
    this.renderer.setClearColor(0x050d14, 1);
    container.appendChild(this.renderer.domElement);

    this.scene = new THREE.Scene();
    this.scene.fog = new THREE.Fog(0x0e3a46, 60, 520);

    this.camera = new THREE.PerspectiveCamera(62, 1, 0.2, 3000);
    this.camera.position.set(0, 30, 60);

    this.useComposer = true;
    this._buildComposer();
    this._size();

    const onResize = () => this._queueSize();
    addEventListener('resize', onResize);
    addEventListener('orientationchange', onResize);
    this._offs.push(() => removeEventListener('resize', onResize));
    this._offs.push(() => removeEventListener('orientationchange', onResize));

    const canvas = this.renderer.domElement;
    const onLost = e => {
      e.preventDefault();
      this._lost = true;
      events.emit('notify', { text: 'Contexto gráfico perdido. Recuperando…', type: 'warn' });
    };
    const onRestored = () => {
      this._lost = false;
      this._buildComposer();
      this._appliedPixel = 0;
      this._size();
      this._refreshMaterials();
      events.emit('notify', { text: 'Contexto gráfico restaurado.', type: 'ok' });
    };
    canvas.addEventListener('webglcontextlost', onLost, false);
    canvas.addEventListener('webglcontextrestored', onRestored, false);
    this._offs.push(() => canvas.removeEventListener('webglcontextlost', onLost));
    this._offs.push(() => canvas.removeEventListener('webglcontextrestored', onRestored));

    if (o.pixel) this._requestedPixel = clamp(o.pixel, 0.5, 3);
  }

  /* ---------------------------------------------------------------------------
     Pilha de pós: cena linear HDR → bloom → ACES/sRGB → FXAA
     ------------------------------------------------------------------------ */
  _buildComposer() {
    if (this.composer) { this.composer.dispose(); this.composer = null; }

    const w = Math.max(1, innerWidth), h = Math.max(1, innerHeight);
    const dpr = this._effectivePixel(w, h);
    const target = new THREE.WebGLRenderTarget(
      Math.max(1, Math.floor(w * dpr)), Math.max(1, Math.floor(h * dpr)),
      { type: THREE.HalfFloatType, depthBuffer: true, stencilBuffer: false }
    );
    target.texture.name = 'nh.scene';

    this.composer = new EffectComposer(this.renderer, target);
    this.composer.addPass(new RenderPass(this.scene, this.camera));

    this.bloom = new UnrealBloomPass(new THREE.Vector2(w, h), 0.55, 0.65, 0.78);
    this.composer.addPass(this.bloom);

    this.composer.addPass(new OutputPass());

    this.fxaa = new ShaderPass(FXAAShader);
    this.composer.addPass(this.fxaa);

    this._composerPixel = 0;
    this._syncFxaa(w, h, dpr);
  }

  _syncFxaa(w, h, dpr) {
    if (!this.fxaa) return;
    const u = this.fxaa.material.uniforms.resolution;
    u.value.set(1 / Math.max(1, w * dpr), 1 / Math.max(1, h * dpr));
  }

  /* DPR pedido, limitado pela área real de desenho */
  _effectivePixel(w, h) {
    const area = Math.max(1, w * h);
    const cap = Math.sqrt(PIXEL_BUDGET / area);
    return clamp(Math.min(this._requestedPixel, cap), 0.5, 3);
  }

  /* ---------------------------------------------------------------------------
     Qualidade
     ------------------------------------------------------------------------ */
  applyTier(t) {
    if (!t || this._disposed) return;
    const shadows = !!t.shadows;
    const bloom = !!t.bloom;
    const pixel = clamp(Number(t.pixel) || 1, 0.5, 3);

    /* só alternar sombra exige recompilar material; o resto não */
    if (shadows !== this._shadows) {
      this._shadows = shadows;
      this.renderer.shadowMap.enabled = shadows;
      this._refreshMaterials();
    }

    this.useComposer = bloom;
    if (this.bloom) this.bloom.enabled = bloom;

    if (pixel !== this._requestedPixel) {
      this._requestedPixel = pixel;
      this._appliedPixel = 0;
    }
    this._size();
  }

  _refreshMaterials() {
    const seen = new Set();
    this.scene.traverse(o => {
      const m = o.material;
      if (!m) return;
      const list = Array.isArray(m) ? m : [m];
      for (const mm of list) {
        if (seen.has(mm)) continue;
        seen.add(mm);
        mm.needsUpdate = true;
      }
    });
  }

  setPixelRatio(v) {
    const p = clamp(Number(v) || 1, 0.5, 3);
    if (p === this._requestedPixel) return;
    this._requestedPixel = p;
    this._appliedPixel = 0;
    this._size();
  }

  setExposure(v) {
    this.renderer.toneMappingExposure = clamp(Number(v) || 1, 0.3, 2.5);
  }

  setBloom(o) {
    if (!this.bloom || !o) return;
    if (o.strength !== undefined) this.bloom.strength = clamp(o.strength, 0, 3);
    if (o.radius !== undefined) this.bloom.radius = clamp(o.radius, 0, 2);
    if (o.threshold !== undefined) this.bloom.threshold = clamp(o.threshold, 0, 1.5);
  }

  /* bloom acompanhando o escurecer — opcional, uma linha de ligação */
  attach(refs) {
    if (refs && refs.dayNight) this._dn = refs.dayNight;
    return this;
  }

  /* ---------------------------------------------------------------------------
     Tamanho
     ------------------------------------------------------------------------ */
  _queueSize() {
    if (this._sizeQueued || this._disposed) return;
    this._sizeQueued = requestAnimationFrame(() => {
      this._sizeQueued = 0;
      this._size();
    });
  }

  _size() {
    if (this._disposed) return;
    const w = Math.max(1, innerWidth), h = Math.max(1, innerHeight);
    const dpr = this._effectivePixel(w, h);

    if (dpr !== this._appliedPixel) {
      this._appliedPixel = dpr;
      this.renderer.setPixelRatio(dpr);
    }
    this.renderer.setSize(w, h, false);   /* o CSS já dimensiona o canvas */

    if (this.composer) {
      if (this._composerPixel !== dpr) {
        this._composerPixel = dpr;
        this.composer.setPixelRatio(dpr);
      }
      this.composer.setSize(w, h);
      this._syncFxaa(w, h, dpr);
    }
    if (this.bloom) this.bloom.setSize(w, h);

    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  /* ---------------------------------------------------------------------------
     Quadro
     ------------------------------------------------------------------------ */
  render() {
    if (this._disposed || this._lost) return;
    const cv = this.renderer.domElement;
    if (!cv.width || !cv.height) return;

    /* bloom respira com a noite: o letreiro acende quando o sol cai */
    if (this._dn && this.bloom && this.bloom.enabled) {
      const n = clamp(this._dn.night || 0, 0, 1);
      if (Math.abs(n - this._lastNight) > 0.01) {
        this._lastNight = n;
        this.bloom.strength = 0.42 + n * 0.40;
        this.bloom.threshold = 0.84 - n * 0.16;
      }
    }

    this.renderer.info.reset();
    if (this.useComposer && this.composer) this.composer.render();
    else this.renderer.render(this.scene, this.camera);
    this._frames++;
  }

  get info() { return this.renderer.info; }

  get stats() {
    const r = this.renderer.info.render;
    return {
      calls: r.calls,
      triangles: r.triangles,
      frames: this._frames,
      pixelRatio: +this.renderer.getPixelRatio().toFixed(2),
      width: this.renderer.domElement.width,
      height: this.renderer.domElement.height,
      composer: this.useComposer,
      shadows: this._shadows,
      lost: this._lost
    };
  }

  dispose() {
    if (this._disposed) return;
    this._disposed = true;
    if (this._sizeQueued) cancelAnimationFrame(this._sizeQueued);
    for (const off of this._offs) { try { off(); } catch (e) { /* já removido */ } }
    this._offs.length = 0;
    if (this.composer) { this.composer.dispose(); this.composer = null; }
    this.scene.traverse(o => {
      if (o.geometry) o.geometry.dispose();
      const m = o.material;
      if (!m) return;
      const list = Array.isArray(m) ? m : [m];
      for (const mm of list) {
        for (const k in mm) {
          const v = mm[k];
          if (v && v.isTexture) v.dispose();
        }
        mm.dispose();
      }
    });
    this.renderer.dispose();
    if (this.renderer.domElement.parentNode) this.renderer.domElement.parentNode.removeChild(this.renderer.domElement);
  }
}