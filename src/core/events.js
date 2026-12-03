/* ============================================================================
   NEON HARBOR — core/events.js
   ----------------------------------------------------------------------------
   O barramento que desacopla os sistemas. Nenhum módulo importa outro só para
   avisar que algo aconteceu.

   Correções estruturais desta versão:
     • UM OUVINTE QUEBRADO NÃO DERRUBA MAIS O EMissor. O laço era
       `for (const fn of s) fn(data)`: uma exceção no HUD subia pela pilha até
       dentro do stepVehicle e matava o passo de física. Agora cada ouvinte roda
       isolado, o erro é registrado e os demais continuam recebendo.
     • MUTAÇÃO DURANTE O DISPARO. Assinar ou cancelar dentro de um handler
       alterava o Set sendo iterado: um ouvinte que se reassinava podia rodar de
       novo no mesmo emit, e um removido ainda era chamado. Agora o comprimento
       é capturado no início, remoções viram marcação e a compactação só roda
       quando ninguém está iterando.
     • REENTRÂNCIA COM TETO. emit dentro de handler dentro de emit podia estourar
       a pilha. Existe limite de profundidade com diagnóstico em vez de crash.

   O que passa a existir:
     • CANAIS DE ESTADO. 'wanted', 'weather', 'viewChange' e 'mapToggle' guardam
       o último valor e o entregam ao assinante tardio. É o fim do problema que
       obrigava todo sistema a expor attach() só para o HUD descobrir o estado
       atual — quem chega depois recebe na hora, em microtask, sem reentrância.
     • once() e waitFor(). Esperar um evento único sem escrever unsubscribe na
       mão, com timeout para promessa nunca ficar pendurada.
     • scope(). Agrupa assinaturas e cancela tudo de uma vez — o destroy() de
       Polícia, Áudio, HUD e Menus deixa de precisar de array de off.
     • tap(). Observador curinga para o cockpit de QA ver o tráfego inteiro do
       barramento sem remendar cada emit.
     • emitAsync(). Tira a reação da pilha da física: o DOM é tocado depois, não
       no meio de uma integração de colisão.
     • DIAGNÓSTICO. Contagem de canais/ouvintes, total disparado, profundidade
       máxima e um anel dos últimos erros com contagem por ouvinte.

   Contrato preservado: events.on(name, fn) → unsubscribe, events.emit(name, data),
   events.off(name, fn).
   Adições: once, waitFor, scope, tap, emitAsync, markSticky, count, names,
   stats, getErrors, prune, clear.
   ========================================================================== */

const MAX_DEPTH = 12;
const ERROR_RING = 24;

/* canais que carregam estado, não ação: o último valor é reentregue */
const STICKY_DEFAULT = ['wanted', 'weather', 'viewChange', 'mapToggle'];

const channels = new Map();
const taps = new Set();
const stickyNames = new Set(STICKY_DEFAULT);
const reported = new Set();
const errors = [];

let uid = 0;
let emitted = 0;
let depth = 0;
let maxDepth = 0;
let dropped = 0;

function makeChannel(name) {
  const c = {
    name,
    list: [],
    dirty: false,
    emitting: 0,
    sticky: stickyNames.has(name),
    has: false,
    last: undefined
  };
  channels.set(name, c);
  return c;
}

function compact(c) {
  const l = c.list;
  let w = 0;
  for (let i = 0; i < l.length; i++) if (!l[i].dead) l[w++] = l[i];
  l.length = w;
  c.dirty = false;
  if (w === 0 && !c.sticky && c.emitting === 0) channels.delete(c.name);
}

function report(name, tag, err) {
  const message = String((err && err.message) || err);
  const key = name + '|' + tag;
  const entry = { name, tag, message, at: Date.now(), count: 1 };
  const prev = errors.find(e => e.name === name && e.tag === tag && e.message === message);
  if (prev) { prev.count++; prev.at = entry.at; }
  else {
    errors.push(entry);
    if (errors.length > ERROR_RING) errors.shift();
  }
  /* um aviso por ouvinte/canal: o cockpit captura sem inundar o console */
  if (!reported.has(key)) {
    reported.add(key);
    console.error('[events] ouvinte falhou em "' + name + '":', err);
  }
}

function safeCall(fn, data, name, tag) {
  try { fn(data, name); }
  catch (err) { report(name, tag, err); }
}

export const events = {
  /* -------------------------------------------------------------------------
     Assinatura
     ---------------------------------------------------------------------- */
  on(name, fn, opts) {
    if (typeof fn !== 'function' || !name) return () => { };
    const c = channels.get(name) || makeChannel(name);
    const rec = { fn, once: !!(opts && opts.once), dead: false, id: ++uid };
    c.list.push(rec);

    const off = () => {
      if (rec.dead) return;
      rec.dead = true;
      c.dirty = true;
      if (c.emitting === 0) compact(c);
    };
    rec.off = off;

    /* estado conhecido chega ao assinante tardio, fora da pilha de quem assinou */
    if (c.sticky && c.has) {
      const value = c.last;
      queueMicrotask(() => {
        if (rec.dead) return;
        if (rec.once) off();
        safeCall(fn, value, name, rec.id);
      });
    }
    return off;
  },

  once(name, fn) { return events.on(name, fn, { once: true }); },

  off(name, fn) {
    const c = channels.get(name);
    if (!c) return;
    if (fn === undefined) {
      for (const r of c.list) r.dead = true;
      c.dirty = true;
      if (c.emitting === 0) compact(c);
      return;
    }
    for (const r of c.list) if (r.fn === fn) { r.dead = true; c.dirty = true; }
    if (c.emitting === 0) compact(c);
  },

  /* -------------------------------------------------------------------------
     Disparo
     ---------------------------------------------------------------------- */
  emit(name, data) {
    if (!name) return;
    emitted++;

    if (depth >= MAX_DEPTH) {
      dropped++;
      report(name, 'depth', new Error('profundidade máxima de ' + MAX_DEPTH + ' atingida (ciclo de emit?)'));
      return;
    }

    const c = channels.get(name);
    if (c && c.sticky) { c.has = true; c.last = data; }

    depth++;
    if (depth > maxDepth) maxDepth = depth;

    /* observadores primeiro: o QA vê o evento mesmo se um assinante falhar */
    if (taps.size) for (const t of taps) safeCall(t, data, name, 'tap');

    if (c) {
      const list = c.list;
      const n = list.length;              /* quem assinar durante o emit espera a próxima */
      c.emitting++;
      for (let i = 0; i < n; i++) {
        const r = list[i];
        if (r.dead) continue;
        if (r.once) { r.dead = true; c.dirty = true; }
        safeCall(r.fn, data, name, r.id);
      }
      c.emitting--;
      if (c.dirty && c.emitting === 0) compact(c);
    }

    depth--;
  },

  /* reação fora da pilha atual — útil quando o emit nasce dentro da física */
  emitAsync(name, data) {
    queueMicrotask(() => events.emit(name, data));
  },

  /* -------------------------------------------------------------------------
     Estado e observação
     ---------------------------------------------------------------------- */
  markSticky(name) {
    stickyNames.add(name);
    const c = channels.get(name);
    if (c) c.sticky = true;
    return events;
  },

  /* último valor conhecido de um canal de estado, sem assinar */
  peek(name) {
    const c = channels.get(name);
    return c && c.has ? c.last : undefined;
  },

  tap(fn) {
    if (typeof fn !== 'function') return () => { };
    taps.add(fn);
    return () => taps.delete(fn);
  },

  /* -------------------------------------------------------------------------
     Espera
     ---------------------------------------------------------------------- */
  waitFor(name, predicate, timeout = 0) {
    return new Promise((resolve, reject) => {
      let done = false;
      let timer = 0;
      const off = events.on(name, data => {
        if (done) return;
        if (predicate && !predicate(data)) return;
        done = true;
        if (timer) clearTimeout(timer);
        off();
        resolve(data);
      });
      if (timeout > 0) {
        timer = setTimeout(() => {
          if (done) return;
          done = true;
          off();
          reject(new Error('timeout esperando "' + name + '"'));
        }, timeout);
      }
    });
  },

  /* -------------------------------------------------------------------------
     Escopo: agrupa assinaturas para cancelar tudo no destroy
     ---------------------------------------------------------------------- */
  scope() {
    const offs = [];
    return {
      on(name, fn, opts) { const o = events.on(name, fn, opts); offs.push(o); return o; },
      once(name, fn) { const o = events.once(name, fn); offs.push(o); return o; },
      tap(fn) { const o = events.tap(fn); offs.push(o); return o; },
      get size() { return offs.length; },
      dispose() {
        for (const o of offs) { try { o(); } catch (e) { /* já cancelado */ } }
        offs.length = 0;
      }
    };
  },

  /* -------------------------------------------------------------------------
     Diagnóstico
     ---------------------------------------------------------------------- */
  count(name) {
    const c = channels.get(name);
    if (!c) return 0;
    let n = 0;
    for (const r of c.list) if (!r.dead) n++;
    return n;
  },

  names() { return Array.from(channels.keys()); },

  stats() {
    let listeners = 0;
    for (const c of channels.values()) for (const r of c.list) if (!r.dead) listeners++;
    return {
      channels: channels.size,
      listeners,
      taps: taps.size,
      emitted,
      dropped,
      depth,
      maxDepth,
      errors: errors.length
    };
  },

  getErrors() { return errors.slice(); },

  /* remove canais vazios que não guardam estado */
  prune() {
    for (const c of Array.from(channels.values())) {
      if (c.emitting) continue;
      if (c.dirty) compact(c);
      if (c.list.length === 0 && !c.sticky) channels.delete(c.name);
    }
    return events;
  },

  clear() {
    for (const c of channels.values()) {
      for (const r of c.list) r.dead = true;
      c.list.length = 0;
      c.has = false;
      c.last = undefined;
      c.dirty = false;
    }
    channels.clear();
    taps.clear();
    reported.clear();
    errors.length = 0;
    emitted = 0; depth = 0; maxDepth = 0; dropped = 0;
    for (const n of STICKY_DEFAULT) stickyNames.add(n);
  }
};