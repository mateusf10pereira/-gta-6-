/* ============================================================================
   NEON HARBOR — core/physics.js
   ----------------------------------------------------------------------------
   A base de colisão e consulta espacial do jogo. Arcade, determinística e sem
   alocação no caminho quente.

   Correções estruturais desta versão:
     • CENTRO DENTRO DA CAIXA TRAVAVA PARA SEMPRE. Quando o círculo entrava no
       AABB, o ponto mais próximo era o próprio centro: dx=dz=0, normal (0,0) e
       push inútil. O carro ficava entalado no prédio sem saída. Agora o caso é
       detectado e resolvido pelo eixo de menor penetração, empurrando para fora
       de verdade.
     • RAYCAST POR AMOSTRAGEM FURAVA PAREDE. Oito amostras num braço de câmera
       de 10 m dão passos de 1,25 m: uma mureta de 30 cm era invisível, e a
       linha de visão da polícia atravessava geometria fina. Agora é interseção
       exata de raio com AABB por slabs — sem túnel, com fração de acerto real.
     • UMA PASSADA DEIXAVA RESÍDUO NO CANTO. Sair da caixa A podia empurrar para
       dentro da caixa B. resolveCircle agora relaxa em várias passadas com
       saída antecipada.
     • OBJETO NOVO POR TOQUE. circleVsAABB devolvia um objeto a cada contato:
       com dezenas de veículos e quatro substeps, milhares de alocações por
       quadro. Agora escreve num registro reutilizado.

   O que passa a existir:
     • VARREDURA CONTÍNUA. sweepCircle faz o teste de Minkowski (retângulo
       expandido + cantos arredondados) e devolve a fração exata do passo em que
       o disco encosta, com normal. É o fim do túnel a 200 km/h sem precisar
       subdividir o passo.
     • RAIO 3D EXATO. rayAABB com slabs e registro do eixo de entrada, base para
       câmera, mira e linha de visão.
     • MOLA CRÍTICA REUTILIZÁVEL. springStep num registro {value, velocity},
       para braço de câmera e suspensão sem reinventar a integração.
     • CONSULTA ESPAÇIAL OPCIONAL. resolveCircle aceita uma função de busca
       local, então quem tem hash de células deixa de varrer a cidade inteira.
     • UTILITÁRIOS ESCALARES. approach, moveTowards, angleDelta, smoothstep e
       interseção de AABB, todos sem alocação.

   Contrato preservado: GRAVITY, circleVsAABB(px,pz,r,box),
   resolveCircle(px,pz,r,colliders,out), raycastBoxes(ax,ay,az,bx,by,bz,colliders,samples),
   damp(a,b,k,dt), clamp(v,a,b), lerpAngle(a,b,t).
   Adições: TAU, lerp, approach, moveTowards, angleDelta, smoothstep, springStep,
   overlapAABB, pointInAABB, rayAABB, sweepCircle, sweepCircleAll.
   ========================================================================== */

export const GRAVITY = 22;
export const TAU = Math.PI * 2;
const EPS = 1e-9;

/* registros reutilizados: o caminho quente não cria lixo */
const _hit = { nx: 0, nz: 0, push: 0 };
const _res = { nx: 0, nz: 0, push: 0 };
const _resolveHit = { nx: 0, nz: 0, push: 0 };
const _sweep = { hit: false, t: 1, nx: 0, nz: 0 };
const _sweepBest = { hit: false, t: 1, nx: 0, nz: 0 };
const _ray = { hit: false, t: 1, nx: 0, ny: 0, nz: 0 };

/* ---------------------------------------------------------------------------
   Escalares
   ------------------------------------------------------------------------ */
export const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

export const lerp = (a, b, t) => a + (b - a) * t;

/* aproximação exponencial estável em qualquer dt (inclusive dt grande) */
export const damp = (a, b, k, dt) => {
  if (!(dt > 0)) return b;
  return a + (b - a) * (1 - Math.exp(-(k > 0 ? k : 0) * dt));
};

export const approach = damp;

/* passo linear com teto — para medidores, timers e barras */
export const moveTowards = (cur, target, maxDelta) => {
  const d = target - cur;
  if (Math.abs(d) <= maxDelta) return target;
  return cur + Math.sign(d) * maxDelta;
};

/* menor delta assinado entre dois ângulos, em (-π, π] */
export const angleDelta = (a, b) => {
  let d = (b - a) % TAU;
  if (d > Math.PI) d -= TAU;
  else if (d < -Math.PI) d += TAU;
  return d;
};

export const lerpAngle = (a, b, t) => a + angleDelta(a, b) * t;

export const smoothstep = (e0, e1, x) => {
  const t = clamp((x - e0) / (e1 - e0 || EPS), 0, 1);
  return t * t * (3 - 2 * t);
};

/* mola amortecida num registro { value, velocity } — zero alocação */
export const springStep = (state, target, stiffness, damping, dt) => {
  if (!(dt > 0)) return state.value;
  const k = stiffness > 0 ? stiffness : 1;
  const c = damping >= 0 ? damping : 2 * Math.sqrt(k);
  const a = (target - state.value) * k - state.velocity * c;
  state.velocity += a * dt;
  state.value += state.velocity * dt;
  return state.value;
};

/* ---------------------------------------------------------------------------
   AABB
   ------------------------------------------------------------------------ */
export const pointInAABB = (x, z, b, pad = 0) =>
  x > b.x - b.hx - pad && x < b.x + b.hx + pad && z > b.z - b.hz - pad && z < b.z + b.hz + pad;

export const overlapAABB = (ax, ahx, az, ahz, b, pad = 0) =>
  Math.abs(ax - b.x) < ahx + b.hx + pad && Math.abs(az - b.z) < ahz + b.hz + pad;

/* ---------------------------------------------------------------------------
   Disco vs AABB — com escape correto quando o centro está dentro
   Escreve em `out` (ou num registro compartilhado) e o devolve.
   ------------------------------------------------------------------------ */
export function circleVsAABB(px, pz, r, box, out) {
  const o = out || _hit;
  const minX = box.x - box.hx, maxX = box.x + box.hx;
  const minZ = box.z - box.hz, maxZ = box.z + box.hz;

  const cx = px < minX ? minX : px > maxX ? maxX : px;
  const cz = pz < minZ ? minZ : pz > maxZ ? maxZ : pz;
  const dx = px - cx, dz = pz - cz;
  const d2 = dx * dx + dz * dz;

  if (d2 > EPS) {
    if (d2 >= r * r) return null;
    const d = Math.sqrt(d2);
    o.nx = dx / d; o.nz = dz / d; o.push = r - d;
    return o;
  }

  /* centro dentro: escolhe o eixo de menor penetração e sai por ele */
  const dl = px - minX, dr = maxX - px, db = pz - minZ, df = maxZ - pz;
  const m = Math.min(dl, dr, db, df);
  if (m === dl) { o.nx = -1; o.nz = 0; o.push = dl + r; }
  else if (m === dr) { o.nx = 1; o.nz = 0; o.push = dr + r; }
  else if (m === db) { o.nx = 0; o.nz = -1; o.push = db + r; }
  else { o.nx = 0; o.nz = 1; o.push = df + r; }
  return o;
}

/* ---------------------------------------------------------------------------
   Resolução com relaxamento — aceita busca espacial opcional
   opts: { query(x,z,r) => lista, passes }
   ------------------------------------------------------------------------ */
export function resolveCircle(px, pz, r, colliders, out, opts) {
  const query = opts && opts.query;
  const passes = (opts && opts.passes) || 3;
  const list = query ? query(px, pz, r + 2) : colliders;
  let touched = false;

  for (let pass = 0; pass < passes; pass++) {
    let moved = false;
    for (let i = 0; i < list.length; i++) {
      const b = list[i];
      if (Math.abs(px - b.x) > b.hx + r || Math.abs(pz - b.z) > b.hz + r) continue;
      const h = circleVsAABB(px, pz, r, b, _res);
      if (!h) continue;
      px += h.nx * h.push;
      pz += h.nz * h.push;
      _resolveHit.nx = h.nx; _resolveHit.nz = h.nz; _resolveHit.push = h.push;
      touched = true;
      moved = true;
    }
    if (!moved) break;
  }

  out.x = px; out.z = pz;
  return touched ? _resolveHit : null;
}

/* ---------------------------------------------------------------------------
   Raio 3D vs AABB por slabs — exato, sem amostragem
   O colisor é tratado como y ∈ (-∞, h], mesma semântica do raycast antigo.
   ------------------------------------------------------------------------ */
export function rayAABB(ox, oy, oz, dx, dy, dz, box, pad = 0, out) {
  const o = out || _ray;
  o.hit = false; o.t = 1;

  let tmin = 0, tmax = 1;
  let axis = -1, sign = 0;

  /* eixo X */
  const minX = box.x - box.hx - pad, maxX = box.x + box.hx + pad;
  if (Math.abs(dx) < EPS) {
    if (ox < minX || ox > maxX) return o;
  } else {
    const inv = 1 / dx;
    let t1 = (minX - ox) * inv, t2 = (maxX - ox) * inv;
    let s = -1;
    if (t1 > t2) { const tt = t1; t1 = t2; t2 = tt; s = 1; }
    if (t1 > tmin) { tmin = t1; axis = 0; sign = s; }
    if (t2 < tmax) tmax = t2;
    if (tmin > tmax) return o;
  }

  /* eixo Z */
  const minZ = box.z - box.hz - pad, maxZ = box.z + box.hz + pad;
  if (Math.abs(dz) < EPS) {
    if (oz < minZ || oz > maxZ) return o;
  } else {
    const inv = 1 / dz;
    let t1 = (minZ - oz) * inv, t2 = (maxZ - oz) * inv;
    let s = -1;
    if (t1 > t2) { const tt = t1; t1 = t2; t2 = tt; s = 1; }
    if (t1 > tmin) { tmin = t1; axis = 1; sign = s; }
    if (t2 < tmax) tmax = t2;
    if (tmin > tmax) return o;
  }

  /* eixo Y: só teto, como no comportamento original */
  const maxY = (box.h || 0) + pad;
  if (Math.abs(dy) < EPS) {
    if (oy > maxY) return o;
  } else {
    const inv = 1 / dy;
    let t2 = (maxY - oy) * inv;
    let s = 1;
    let t1 = -Infinity;
    if (t2 < 0) { t2 = Infinity; t1 = (maxY - oy) * inv; s = -1; }
    if (t1 > tmin) { tmin = t1; axis = 2; sign = s; }
    if (t2 < tmax) tmax = t2;
    if (tmin > tmax) return o;
  }

  if (tmax < 0 || tmin > 1) return o;
  o.hit = true;
  o.t = tmin < 0 ? 0 : tmin;
  o.nx = axis === 0 ? sign : 0;
  o.ny = axis === 2 ? sign : 0;
  o.nz = axis === 1 ? sign : 0;
  return o;
}

/* ---------------------------------------------------------------------------
   raycastBoxes — fração livre até o primeiro obstáculo (1 = caminho limpo)
   `samples` é aceito por compatibilidade e ignorado: o teste agora é exato.
   ------------------------------------------------------------------------ */
export function raycastBoxes(ax, ay, az, bx, by, bz, colliders, samples = 8, pad = 0.25) {
  const dx = bx - ax, dy = by - ay, dz = bz - az;
  const len2 = dx * dx + dy * dy + dz * dz;
  if (len2 < EPS) return 1;

  /* rejeição ampla pelo retângulo envolvente do segmento no plano XZ */
  const sx0 = Math.min(ax, bx) - pad, sx1 = Math.max(ax, bx) + pad;
  const sz0 = Math.min(az, bz) - pad, sz1 = Math.max(az, bz) + pad;

  let best = 1;
  for (let i = 0; i < colliders.length; i++) {
    const b = colliders[i];
    if (b.x + b.hx + pad < sx0 || b.x - b.hx - pad > sx1) continue;
    if (b.z + b.hz + pad < sz0 || b.z - b.hz - pad > sz1) continue;
    const r = rayAABB(ax, ay, az, dx, dy, dz, b, pad, _ray);
    if (r.hit && r.t < best) {
      best = r.t;
      if (best <= 0) return 0;
    }
  }
  return best;
}

/* ---------------------------------------------------------------------------
   Varredura de disco vs AABB (Minkowski: retângulo expandido + cantos)
   dx/dz são o DESLOCAMENTO do passo; t ∈ [0,1] é a fração até o contato.
   ------------------------------------------------------------------------ */
export function sweepCircle(px, pz, dx, dz, r, box, out) {
  const o = out || _sweep;
  o.hit = false; o.t = 1; o.nx = 0; o.nz = 0;

  const ex = box.hx + r, ez = box.hz + r;
  const minX = box.x - ex, maxX = box.x + ex;
  const minZ = box.z - ez, maxZ = box.z + ez;

  /* já começa sobreposto: devolve contato imediato com normal de escape */
  if (px > minX && px < maxX && pz > minZ && pz < maxZ) {
    const h = circleVsAABB(px, pz, r, box, _res);
    o.hit = true; o.t = 0;
    o.nx = h ? h.nx : 0;
    o.nz = h ? h.nz : 1;
    return o;
  }

  let tmin = 0, tmax = 1, axis = -1, sign = 0;

  if (Math.abs(dx) < EPS) {
    if (px < minX || px > maxX) return o;
  } else {
    const inv = 1 / dx;
    let t1 = (minX - px) * inv, t2 = (maxX - px) * inv;
    let s = -1;
    if (t1 > t2) { const tt = t1; t1 = t2; t2 = tt; s = 1; }
    if (t1 > tmin) { tmin = t1; axis = 0; sign = s; }
    if (t2 < tmax) tmax = t2;
    if (tmin > tmax) return o;
  }

  if (Math.abs(dz) < EPS) {
    if (pz < minZ || pz > maxZ) return o;
  } else {
    const inv = 1 / dz;
    let t1 = (minZ - pz) * inv, t2 = (maxZ - pz) * inv;
    let s = -1;
    if (t1 > t2) { const tt = t1; t1 = t2; t2 = tt; s = 1; }
    if (t1 > tmin) { tmin = t1; axis = 1; sign = s; }
    if (t2 < tmax) tmax = t2;
    if (tmin > tmax) return o;
  }

  if (axis < 0 || tmin > 1 || tmax < 0) return o;

  const hx = px + dx * tmin, hz = pz + dz * tmin;
  const inX = hx > box.x - box.hx && hx < box.x + box.hx;
  const inZ = hz > box.z - box.hz && hz < box.z + box.hz;

  /* região de face: o retângulo expandido já é a resposta exata */
  if ((axis === 0 && inZ) || (axis === 1 && inX)) {
    o.hit = true; o.t = tmin;
    o.nx = axis === 0 ? sign : 0;
    o.nz = axis === 1 ? sign : 0;
    return o;
  }

  /* região de canto: raio contra o círculo do vértice mais próximo */
  const cx = hx < box.x ? box.x - box.hx : box.x + box.hx;
  const cz = hz < box.z ? box.z - box.hz : box.z + box.hz;
  const ox = px - cx, oz = pz - cz;
  const a = dx * dx + dz * dz;
  if (a < EPS) return o;
  const b = 2 * (ox * dx + oz * dz);
  const c = ox * ox + oz * oz - r * r;
  const disc = b * b - 4 * a * c;
  if (disc < 0) return o;
  const sq = Math.sqrt(disc);
  let t = (-b - sq) / (2 * a);
  if (t < 0) t = (-b + sq) / (2 * a);
  if (t < 0 || t > 1) return o;

  const nx = px + dx * t - cx, nz = pz + dz * t - cz;
  const nl = Math.hypot(nx, nz) || 1;
  o.hit = true; o.t = t;
  o.nx = nx / nl; o.nz = nz / nl;
  return o;
}

/* varredura contra uma lista: devolve o contato mais cedo do passo */
export function sweepCircleAll(px, pz, dx, dz, r, colliders, out) {
  const o = out || _sweepBest;
  o.hit = false; o.t = 1; o.nx = 0; o.nz = 0;

  const sx0 = Math.min(px, px + dx) - r, sx1 = Math.max(px, px + dx) + r;
  const sz0 = Math.min(pz, pz + dz) - r, sz1 = Math.max(pz, pz + dz) + r;

  for (let i = 0; i < colliders.length; i++) {
    const b = colliders[i];
    if (b.x + b.hx < sx0 || b.x - b.hx > sx1) continue;
    if (b.z + b.hz < sz0 || b.z - b.hz > sz1) continue;
    const s = sweepCircle(px, pz, dx, dz, r, b, _sweep);
    if (s.hit && s.t < o.t) {
      o.hit = true; o.t = s.t; o.nx = s.nx; o.nz = s.nz;
      if (o.t <= 0) break;
    }
  }
  return o;
}