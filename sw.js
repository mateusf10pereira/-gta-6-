/* ============================================================================
   NEON HARBOR: CRIME CITY — Service Worker
   ----------------------------------------------------------------------------
   Estratégia por tipo de recurso:
     • Navegação (index/debug)  → network-first + preload + fallback offline
     • Same-origin (src/, css)  → network-first (dev sempre fresco) + cópia offline
     • CDN pinado (three/addons)→ cache-first (imutável por versão)
     • Google Fonts CSS         → stale-while-revalidate (varia por UA)

   Diferencial: o precache é DESCOBERTO em runtime. O worker lê o index.html,
   extrai o pin do CDN, percorre o grafo de imports (locais + 'three' +
   'three/addons/') e aquece tudo — sem manifest gerado por build, sem lista
   hardcoded para apodrecer quando um arquivo novo entra no projeto.

   `npm run cache:bust` reescreve a linha `const V = '...'` abaixo.
   ========================================================================== */

const V = 'nh-v2';

const SHELL = `${V}-shell`;
const PAGES = `${V}-pages`;
const CDN = `${V}-cdn`;
const OURS = [SHELL, PAGES, CDN];

const SCOPE = self.registration.scope;
const abs = p => new URL(p, SCOPE).href;
const SCOPE_PATH = new URL(SCOPE).pathname;

const CORE = ['index.html', 'debug.html', 'style.css', 'src/main.js'];

const LIMITS = { [SHELL]: 180, [PAGES]: 12, [CDN]: 110 };
const MAX_FILES = 260;
const MAX_DEPTH = 14;
const NAV_TIMEOUT = 3500;
const ASSET_TIMEOUT = 4500;
const WARM_BUDGET = 16000;

const CDN_HOST = /(^|\.)unpkg\.com$|(^|\.)cdn\.jsdelivr\.net$|^fonts\.(googleapis|gstatic)\.com$/;
const isCdn = url => CDN_HOST.test(url.hostname);
const inScope = url => url.origin === location.origin && url.pathname.startsWith(SCOPE_PATH);

let puts = 0;

/* ---------------------------------------------------------------------------
   Infra de rede
   ------------------------------------------------------------------------ */
function timedFetch(request, ms, init) {
  if (!ms) return fetch(request, init);
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms);
  const opts = Object.assign({}, init, { signal: ctrl.signal });
  const req = request instanceof Request ? request : new Request(request, opts);
  return fetch(req, opts).finally(() => clearTimeout(timer));
}

async function putSafe(name, request, response) {
  if (!response) return;
  const storable = response.status === 200 || (response.type === 'opaque' && response.status === 0);
  if (!storable) return;
  if (response.headers.get('Vary') === '*') return;
  try {
    const cache = await caches.open(name);
    await cache.put(request, response);
    if (++puts % 12 === 0) trim(name);
  } catch (err) {
    /* quota estourada ou resposta não armazenável: segue sem cache */
  }
}

async function trim(name) {
  const max = LIMITS[name] || 120;
  try {
    const cache = await caches.open(name);
    const keys = await cache.keys();
    const excess = keys.length - max;
    if (excess <= 0) return;
    await Promise.all(keys.slice(0, excess).map(k => cache.delete(k)));
  } catch (err) {
    /* cache indisponível nesta sessão */
  }
}

/* ---------------------------------------------------------------------------
   Estratégias
   ------------------------------------------------------------------------ */
async function networkFirst(event, name) {
  const req = event.request;
  const cache = await caches.open(name).catch(() => null);
  const hit = cache ? await cache.match(req) : null;

  try {
    // com cópia em mãos podemos cortar a espera; sem cópia, esperamos a rede inteira
    const res = await timedFetch(req, hit ? ASSET_TIMEOUT : 0);
    if (res && (res.ok || res.type === 'opaque')) {
      event.waitUntil(putSafe(name, req, res.clone()));
      return res;
    }
    if (hit) return hit;
    return res || Response.error();
  } catch (err) {
    if (hit) return hit;
    return Response.error();
  }
}

async function cacheFirst(event, name) {
  const req = event.request;
  const cache = await caches.open(name).catch(() => null);
  const hit = cache ? await cache.match(req) : null;
  if (hit) return hit;

  try {
    const res = await fetch(req);
    if (res && (res.ok || res.type === 'opaque')) {
      event.waitUntil(putSafe(name, req, res.clone()));
    }
    return res || Response.error();
  } catch (err) {
    return Response.error();
  }
}

async function staleWhileRevalidate(event, name) {
  const req = event.request;
  const cache = await caches.open(name).catch(() => null);
  const hit = cache ? await cache.match(req) : null;

  const network = fetch(req).then(res => {
    if (res && (res.ok || res.type === 'opaque')) {
      event.waitUntil(putSafe(name, req, res.clone()));
    }
    return res;
  }).catch(() => null);

  if (hit) { event.waitUntil(network); return hit; }
  const res = await network;
  return res || Response.error();
}

async function handleNavigate(event) {
  const req = event.request;
  try {
    const preloaded = await event.preloadResponse;
    const res = preloaded || await timedFetch(req, NAV_TIMEOUT);
    if (res && res.ok) {
      event.waitUntil(putSafe(PAGES, req, res.clone()));
      return res;
    }
    throw new Error('resposta de navegação inválida');
  } catch (err) {
    const cache = await caches.open(PAGES).catch(() => null);
    if (cache) {
      const exact = await cache.match(req);
      if (exact) return exact;
      const loose = await cache.match(req, { ignoreSearch: true });
      if (loose) return loose;
      const root = await cache.match(abs('index.html'));
      if (root) return root;
    }
    const shell = await caches.match(abs('index.html')).catch(() => null);
    if (shell) return shell;
    return offlinePage();
  }
}

/* ---------------------------------------------------------------------------
   Fallback offline — mesma linguagem visual do jogo
   ------------------------------------------------------------------------ */
function offlinePage() {
  const html = `<!DOCTYPE html>
<html lang="pt-BR"><head><meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<title>NEON HARBOR — sem sinal na maré</title>
<style>
  :root{--bg:#050d14;--surface:#0e2231;--line:#28536b;--cyan:#19e3ff;--mag:#ff2e88;--amber:#ffb347;--sand:#e8d5b5;--text:#eaf6fb;--text2:#9fb8c8}
  *{margin:0;padding:0;box-sizing:border-box}
  html,body{height:100%}
  body{display:flex;align-items:center;justify-content:center;padding:24px;background:radial-gradient(120% 90% at 50% 112%,#3a1140 0%,#12102e 40%,var(--bg) 80%);color:var(--text);font-family:"Inter",system-ui,sans-serif;text-align:center}
  .card{width:min(460px,94vw);padding:32px 28px;border-radius:16px;background:linear-gradient(165deg,var(--surface),#081420);border:1px solid var(--line);box-shadow:0 18px 70px rgba(0,0,0,.7),0 0 34px rgba(25,227,255,.14);position:relative;overflow:hidden}
  .card::before{content:"";position:absolute;inset:0 0 auto 0;height:2px;background:linear-gradient(90deg,transparent,var(--cyan) 20%,var(--mag) 55%,var(--amber) 85%,transparent)}
  h1{font-family:"Chakra Petch",system-ui,sans-serif;font-size:clamp(24px,6vw,34px);letter-spacing:.06em;line-height:1.05;background:linear-gradient(180deg,#7af0ff,var(--cyan) 32%,var(--mag) 78%,var(--amber));-webkit-background-clip:text;background-clip:text;color:transparent;margin-bottom:6px}
  .sub{font-family:"Chakra Petch",system-ui,sans-serif;letter-spacing:.5em;text-indent:.5em;font-size:11px;color:var(--sand);margin-bottom:18px}
  p{font-size:13.5px;line-height:1.65;color:var(--text2);margin-bottom:10px}
  b{color:var(--amber)}
  button{margin-top:16px;width:100%;padding:13px 18px;border:1px solid var(--mag);border-radius:11px;cursor:pointer;font:600 14px "Chakra Petch",system-ui,sans-serif;letter-spacing:.1em;color:#fff;background:linear-gradient(90deg,var(--mag),#c2186b);box-shadow:0 0 22px rgba(255,46,136,.35);transition:.15s}
  button:hover{box-shadow:0 0 32px rgba(255,46,136,.6);transform:translateY(-1px)}
  .led{display:inline-flex;align-items:center;gap:8px;margin-top:16px;font:600 10px "Chakra Petch",system-ui,sans-serif;letter-spacing:.16em;color:var(--text2);text-transform:uppercase}
  .led i{width:8px;height:8px;border-radius:50%;background:var(--amber);box-shadow:0 0 8px var(--amber);animation:p 1.1s ease-in-out infinite}
  .led.on i{background:#3ddc84;box-shadow:0 0 8px #3ddc84;animation:none}
  @keyframes p{50%{opacity:.35}}
  .ver{margin-top:14px;font:600 9.5px ui-monospace,monospace;letter-spacing:.14em;color:#4d6b7d}
</style></head>
<body><div class="card">
  <h1>SEM SINAL NA MARÉ</h1>
  <div class="sub">NEON HARBOR</div>
  <p>Você está offline e este endereço ainda não foi guardado no dispositivo.</p>
  <p>O jogo precisa de <b>uma primeira visita online</b> para gravar o mundo, o motor 3D e a trilha. Depois disso, ele abre sem conexão.</p>
  <button type="button" onclick="location.reload()">Tentar de novo</button>
  <div class="led" id="led"><i></i><span id="txt">aguardando conexão</span></div>
  <div class="ver">SERVICE WORKER ${V}</div>
</div>
<script>
  var led=document.getElementById('led'),txt=document.getElementById('txt');
  function up(){if(navigator.onLine){led.className='led on';txt.textContent='conexão de volta — recarregando';setTimeout(function(){location.reload()},600)}else{led.className='led';txt.textContent='aguardando conexão'}}
  addEventListener('online',up);addEventListener('offline',up);up();
<\/script>
</body></html>`;
  return new Response(html, { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } });
}

/* ---------------------------------------------------------------------------
   Descoberta do grafo de módulos (precache sem build)
   ------------------------------------------------------------------------ */
const IMPORT_RE = /\bfrom\s*['"]([^'"\n]+)['"]/g;
const BARE_IMPORT_RE = /\bimport\s*['"]([^'"\n]+)['"]/g;
const CDN_BASE_RE = /https:\/\/(?:unpkg\.com|cdn\.jsdelivr\.net\/npm)\/three@[\d.]+\//g;

function specsOf(text) {
  const out = [];
  let m;
  IMPORT_RE.lastIndex = 0;
  while ((m = IMPORT_RE.exec(text))) out.push(m[1]);
  BARE_IMPORT_RE.lastIndex = 0;
  while ((m = BARE_IMPORT_RE.exec(text))) out.push(m[1]);
  return out;
}

function resolveSpec(spec, fromUrl, base) {
  if (spec.startsWith('.') || spec.startsWith('/')) return new URL(spec, fromUrl).href;
  if (spec === 'three') return base + 'build/three.module.js';
  if (spec.startsWith('three/addons/')) return base + 'examples/jsm/' + spec.slice(13);
  if (spec.startsWith('three/')) return base + spec.slice(6);
  return null;
}

async function warmGraph() {
  const stats = { files: 0, failed: 0, bytes: 0 };
  const seen = new Set();
  let frontier = [];

  const seed = u => { if (u && !seen.has(u) && seen.size < MAX_FILES) { seen.add(u); frontier.push({ url: u, depth: 0 }); } };

  let base = null;
  try {
    const res = await timedFetch(abs('index.html'), 6000);
    if (res && res.ok) {
      const text = await res.clone().text();
      await putSafe(SHELL, abs('index.html'), res);
      stats.files++;
      const found = text.match(CDN_BASE_RE);
      if (found && found.length) base = found[0];
    }
  } catch (err) { /* sem index neste momento: aquecimento parcial */ }

  CORE.forEach(p => seed(abs(p)));

  while (frontier.length && seen.size <= MAX_FILES) {
    const batch = frontier.slice(0, 6);
    frontier = frontier.slice(6);
    const next = [];

    await Promise.all(batch.map(async item => {
      const { url, depth } = item;
      let parsed;
      try { parsed = new URL(url); } catch (err) { return; }
      const local = inScope(parsed);
      const remote = isCdn(parsed);
      if (!local && !remote) return;

      try {
        const res = await timedFetch(url, 8000);
        if (!res || (!res.ok && res.type !== 'opaque')) { stats.failed++; return; }
        const clone = res.clone();
        const isText = /\.(js|mjs|html|css)(\?|$)/i.test(parsed.pathname) || local;
        let text = '';
        if (isText && depth < MAX_DEPTH) {
          try { text = await clone.clone().text(); } catch (err) { text = ''; }
        }
        await putSafe(local ? SHELL : CDN, url, clone);
        stats.files++;
        try { stats.bytes += Number(res.headers.get('content-length')) || (text ? text.length : 0); } catch (err) { /* tamanho desconhecido */ }

        if (text && depth < MAX_DEPTH) {
          for (const spec of specsOf(text)) {
            const resolved = resolveSpec(spec, url, base);
            if (!resolved || seen.has(resolved) || seen.size >= MAX_FILES) continue;
            let ru;
            try { ru = new URL(resolved); } catch (err) { continue; }
            if (!inScope(ru) && !isCdn(ru)) continue;
            seen.add(resolved);
            next.push({ url: resolved, depth: depth + 1 });
          }
        }
      } catch (err) {
        stats.failed++;
      }
    }));

    frontier = next.concat(frontier);
  }

  await Promise.all(OURS.map(trim));
  return stats;
}

function withBudget(promise, ms, fallback) {
  return Promise.race([
    promise,
    new Promise(resolve => setTimeout(() => resolve(fallback), ms))
  ]);
}

async function broadcast(message) {
  const all = await self.clients.matchAll({ includeUncontrolled: true, type: 'window' });
  all.forEach(c => c.postMessage(message));
}

async function status() {
  const names = await caches.keys();
  const ours = names.filter(n => n.startsWith(V));
  const detail = await Promise.all(ours.map(async n => {
    try { return { name: n, entries: (await (await caches.open(n)).keys()).length }; }
    catch (err) { return { name: n, entries: -1 }; }
  }));
  let estimate = null;
  try {
    if (self.navigator && self.navigator.storage && self.navigator.storage.estimate) {
      const e = await self.navigator.storage.estimate();
      estimate = { usage: e.usage || 0, quota: e.quota || 0 };
    }
  } catch (err) { /* API indisponível */ }
  return { type: 'NH_SW_STATUS', version: V, scope: SCOPE, caches: detail, storage: estimate };
}

/* ---------------------------------------------------------------------------
   Ciclo de vida
   ------------------------------------------------------------------------ */
self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(SHELL).catch(() => null);
    if (cache) {
      await Promise.allSettled(CORE.map(async p => {
        const url = abs(p);
        const res = await timedFetch(url, 8000, { cache: 'reload' });
        if (res && res.ok) await cache.put(url, res.clone());
      }));
    }
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const names = await caches.keys();
    await Promise.all(names.filter(n => !n.startsWith(V)).map(n => caches.delete(n)));

    if (self.registration.navigationPreload) {
      try { await self.registration.navigationPreload.enable(); } catch (err) { /* sem suporte */ }
    }

    await self.clients.claim();
    broadcast({ type: 'NH_SW_READY', version: V });

    const stats = await withBudget(warmGraph(), WARM_BUDGET, { files: 0, failed: 0, bytes: 0, partial: true });
    broadcast({ type: 'NH_SW_WARMED', version: V, stats });
  })());
});

self.addEventListener('fetch', event => {
  const req = event.request;
  if (req.method !== 'GET') return;
  if (req.cache === 'no-store') return;
  if (req.headers.has('range')) return;

  let url;
  try { url = new URL(req.url); } catch (err) { return; }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return;
  if (url.searchParams.has('nh-nosw')) return;

  if (req.mode === 'navigate') { event.respondWith(handleNavigate(event)); return; }

  if (url.origin === location.origin) {
    if (!inScope(url)) return;
    event.respondWith(networkFirst(event, SHELL));
    return;
  }

  if (isCdn(url)) {
    const mutable = url.hostname === 'fonts.googleapis.com';
    event.respondWith(mutable ? staleWhileRevalidate(event, CDN) : cacheFirst(event, CDN));
  }
});

self.addEventListener('message', event => {
  const data = event.data || {};
  const reply = payload => {
    if (event.ports && event.ports[0]) event.ports[0].postMessage(payload);
    else if (event.source) event.source.postMessage(payload);
    else broadcast(payload);
  };

  switch (data.type) {
    case 'SKIP_WAITING':
      event.waitUntil(self.skipWaiting().then(() => reply({ type: 'NH_SW_SKIPPED', version: V })));
      break;

    case 'STATUS':
      event.waitUntil(status().then(reply));
      break;

    case 'WARM':
      event.waitUntil(
        withBudget(warmGraph(), WARM_BUDGET, { files: 0, failed: 0, bytes: 0, partial: true })
          .then(stats => reply({ type: 'NH_SW_WARMED', version: V, stats }))
      );
      break;

    case 'CLEAR_CACHES':
      event.waitUntil((async () => {
        const names = (await caches.keys()).filter(n => n.startsWith(V));
        await Promise.all(names.map(n => caches.delete(n)));
        reply({ type: 'NH_SW_CLEARED', version: V, removed: names.length });
      })());
      break;

    case 'PURGE_ALL':
      event.waitUntil((async () => {
        const names = await caches.keys();
        await Promise.all(names.map(n => caches.delete(n)));
        reply({ type: 'NH_SW_CLEARED', version: V, removed: names.length });
      })());
      break;

    default:
      reply({ type: 'NH_SW_UNKNOWN', version: V, received: data.type || null });
  }
});