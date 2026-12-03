/* ============================================================================
   NEON HARBOR — core/pool.js
   ----------------------------------------------------------------------------
   Reuso de objetos para o que nasce e morre o tempo todo: partículas, balas,
   faíscas, vozes, entidades temporárias. O objetivo é simples e absoluto:
   nenhuma alocação no caminho quente e nenhum crescimento sem teto.

   Correções estruturais desta versão:
     • get() ERA O(n). Cada aquisição varria o array inteiro procurando um item
       livre — e no pool cheio varria tudo antes de criar mais um. Emitir 14
       faíscas num pool de 512 custava até 7 mil comparações. Agora é uma pilha
       de índices livres: O(1) sempre, cheio ou vazio.
     • release() NÃO VALIDAVA NADA. Liberar duas vezes o mesmo objeto, ou um
       objeto de outro pool, corrompia o estado em silêncio e o item acabava
       entregue a dois consumidores. Agora há índice de posse, checagem de
       identidade e release idempotente.
     • CRESCIMENTO SEM LIMITE. O pool criava um item novo a cada estouro: um
       release esquecido virava vazamento crescente — exatamente o que um pool
       existe para impedir. Agora existe teto e política de estouro explícita.
     • forEach NÃO ERA SEGURO. O callback padrão é "atualiza e libera se morreu";
       liberar durante a varredura podia pular itens, e um get() dentro do
       callback podia entregar um objeto recém-nascido para o mesmo passe,
       dando dois passos de simulação nele. Agora cada aquisição carimba uma
       época e a varredura só visita quem nasceu antes dela.
     • ESTADO SUJO NO REUSO. A partícula nova nascia com a vida, a cor e a
       velocidade da anterior. Agora existe gancho de reset obrigatório na
       aquisição.

   O que passa a existir:
     • POLÍTICA DE ESTOURO. 'recycle' substitui o item ativo mais antigo (o
       comportamento certo para efeito visual), 'null' devolve nulo para quem
       precisa de exclusividade, 'grow' ainda permite crescer até o teto.
     • update(dt, fn). O laço de vida inteira num lugar só: retornar false
       libera o item, com a mesma proteção de época do forEach.
     • CICLO DE VIDA. prewarm, releaseAll, dispose com gancho por item.
     • TELEMETRIA. ativos, livres, capacidade, criados, reciclados, estouros e
       pico — o cockpit de QA consegue ver o pool saturando antes de virar bug.

   Contrato preservado: new Pool(factory, size), get(), release(o), forEach(fn),
   .items, .factory, marcação _poolActive.
   Adições: opts {max, reset, overflow, disposeItem, name}, update(dt, fn),
   has(o), prewarm(n), releaseAll(), dispose(), .active, .free, .capacity,
   .stats.
   ========================================================================== */

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

export class Pool {
  /**
   * @param {Function} factory  cria um item novo (só roda fora do caminho quente)
   * @param {number}   size     itens pré-criados no construtor
   * @param {Object}  [opts]
   *   max         teto de itens (padrão: size * 2, nunca menor que size)
   *   reset(o)    limpa o item a cada aquisição — evita estado da vida anterior
   *   overflow    'recycle' (padrão) | 'null' | 'grow'
   *   disposeItem(o) libera recursos do item no dispose()
   *   name        rótulo para telemetria
   */
  constructor(factory, size, opts) {
    if (typeof factory !== 'function') throw new TypeError('Pool precisa de uma factory.');
    const o = opts || {};
    const initial = Math.max(1, size | 0);

    this.factory = factory;
    this.name = o.name || 'pool';
    this.items = [];
    this.max = Math.max(initial, (o.max | 0) || initial * 2);
    this.overflow = o.overflow === 'null' || o.overflow === 'grow' ? o.overflow : 'recycle';
    this._reset = typeof o.reset === 'function' ? o.reset : null;
    this._disposeItem = typeof o.disposeItem === 'function' ? o.disposeItem : null;

    /* pilha de índices livres: get e release em O(1) */
    this._free = [];
    this._freeTop = 0;
    this._active = 0;
    this._seq = 0;
    this._disposed = false;

    this.stats = { created: 0, recycled: 0, overflow: 0, peak: 0 };

    this.prewarm(initial);
  }

  /* ---------------------------------------------------------------------------
     Estado
     ------------------------------------------------------------------------ */
  get active() { return this._active; }
  get free() { return this._freeTop; }
  get capacity() { return this.items.length; }
  get exhausted() { return this._freeTop === 0 && this.items.length >= this.max; }

  has(o) {
    if (!o) return false;
    const i = o._poolIdx;
    return i !== undefined && this.items[i] === o;
  }

  /* ---------------------------------------------------------------------------
     Criação e pré-aquecimento
     ------------------------------------------------------------------------ */
  _create() {
    const o = this.factory();
    if (!o || typeof o !== 'object') throw new TypeError('Pool: factory precisa devolver um objeto.');
    o._poolIdx = this.items.length;
    o._poolActive = false;
    o._born = 0;
    this.items.push(o);
    this.stats.created++;
    return o;
  }

  /* cria até n itens e deixa todos livres — rode no boot, nunca no jogo */
  prewarm(n) {
    const want = clamp(n | 0, 0, this.max);
    while (this.items.length < want) {
      const o = this._create();
      this._free[this._freeTop++] = o._poolIdx;
    }
    return this;
  }

  /* item ativo mais antigo: só é chamado no estouro, que é raro */
  _oldest() {
    let best = null, born = Infinity;
    const items = this.items;
    for (let i = 0; i < items.length; i++) {
      const o = items[i];
      if (o._poolActive && o._born < born) { born = o._born; best = o; }
    }
    return best;
  }

  /* ---------------------------------------------------------------------------
     Aquisição
     ------------------------------------------------------------------------ */
  get() {
    if (this._disposed) return null;
    let o;

    if (this._freeTop > 0) {
      o = this.items[this._free[--this._freeTop]];
      this._active++;
    } else if (this.items.length < this.max && this.overflow !== 'null') {
      o = this._create();
      this._active++;
    } else {
      this.stats.overflow++;
      if (this.overflow === 'null') return null;
      o = this._oldest();
      if (!o) return null;
      this.stats.recycled++;      /* continua ativo: só troca de dono */
    }

    o._poolActive = true;
    o._born = ++this._seq;
    if (this._reset) this._reset(o);
    if (this._active > this.stats.peak) this.stats.peak = this._active;
    return o;
  }

  /* ---------------------------------------------------------------------------
     Liberação — idempotente e com checagem de posse
     ------------------------------------------------------------------------ */
  release(o) {
    if (!o || !o._poolActive) return false;
    const i = o._poolIdx;
    if (i === undefined || this.items[i] !== o) return false;
    o._poolActive = false;
    this._free[this._freeTop++] = i;
    this._active--;
    return true;
  }

  releaseAll() {
    const items = this.items;
    this._freeTop = 0;
    for (let i = 0; i < items.length; i++) {
      items[i]._poolActive = false;
      this._free[this._freeTop++] = i;
    }
    this._active = 0;
    return this;
  }

  /* ---------------------------------------------------------------------------
     Varredura — imune a release/get dentro do callback
     ------------------------------------------------------------------------ */
  forEach(fn) {
    const born = this._seq;
    const items = this.items;
    const n = items.length;
    for (let i = 0; i < n; i++) {
      const o = items[i];
      if (o._poolActive && o._born <= born) fn(o);
    }
  }

  /* laço de vida: retornar false libera o item na hora, com a mesma proteção */
  update(dt, fn) {
    const born = this._seq;
    const items = this.items;
    const n = items.length;
    for (let i = 0; i < n; i++) {
      const o = items[i];
      if (!o._poolActive || o._born > born) continue;
      if (fn(o, dt) === false) this.release(o);
    }
  }

  /* ---------------------------------------------------------------------------
     Descarte
     ------------------------------------------------------------------------ */
  dispose() {
    if (this._disposed) return;
    this._disposed = true;
    if (this._disposeItem) {
      for (const o of this.items) {
        try { this._disposeItem(o); } catch (e) { /* item já liberado */ }
      }
    }
    this.items.length = 0;
    this._free.length = 0;
    this._freeTop = 0;
    this._active = 0;
  }
}