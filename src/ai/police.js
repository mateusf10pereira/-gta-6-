import { Vehicle } from '../vehicles/vehicle.js';
import { events } from '../core/events.js';
import { clamp, raycastBoxes } from '../core/physics.js';
import { LAYOUT, lineAt, DIRS, rightOf, LANE } from '../world/layout.js';
import { districtAt } from '../world/districts.js';

/* ============================================================================
   NEON HARBOR — ai/police.js
   ----------------------------------------------------------------------------
   A resposta da cidade. Deixa de ser "uma viatura que anda em linha reta até o
   ponto" e passa a ser um sistema de procurado com escalada, busca e fuga.

   O que muda de verdade:
     • NAVEGAÇÃO EM GRAFO. A viatura antiga fazia seek direto e enterrava o capô
       no primeiro prédio. Agora existe BFS na malha viária (441 nós, arrays
       tipados reutilizados), respeitando os cruzamentos que o DynamicEvents
       fechou com acidente. A perseguição contorna o bloqueio em vez de bater nele.
     • CALOR E ESTRELAS. heat 0..100 vira 1..5 estrelas, ponderado pelo distrito
       (Colinas e Aeroporto respondem mais forte, Pântano quase não responde).
       Sobe com testemunha, atropelamento e batida em viatura; desce quando
       ninguém está te vendo.
     • LINHA DE VISÃO REAL. Cone de visão + raycast contra os colisores vizinhos.
       Sem LOS o calor cai rápido, as unidades entram em busca pelo último ponto
       conhecido e você despista de verdade — não é um timer mágico.
     • ESCALADA. 1★ investiga · 2★ persegue · 3★ bloqueio · 4★ interceptadores
       rápidos · 5★ cerco com pesado. Bloqueios são veículos reais atravessados
       na via, e entram em roads.blocked para o trânsito desviar.
     • FUGA POR IDENTIDADE. Trocar de carro ou repintar derruba o calor: a
       descrição que o rádio passou deixou de valer.
     • COLISÃO COM O JOGADOR. Como as unidades não estão em traffic.cars, o
       encontrão era fantasma. Agora a própria Polícia resolve o empurrão, o dano
       nos dois carros e emite 'crash'.

   Contrato preservado: new Police(world, spawner), dispatch(x, z), update(dt),
   .car (unidade líder, lida pelo minimapa e pelo main).
   Adições: .stars, .heat, .units, .icons, .searching, .lastKnown, .stats,
   addHeat(), evade(), reportCrime(), setMaxUnits(), setQuality(), reset(), dispose().
   ========================================================================== */

const { GRID, CELL, HALF } = LAYOUT;
const NSPAN = GRID + 1;
const NSIZE = NSPAN * NSPAN;
const nkey = (i, j) => i * NSPAN + j;

const STARS_AT = [6, 18, 36, 60, 88];
const PAINT = { patrol: 0x16283e, inter: 0x0d1a2c, tactical: 0x101c26, heavy: 0x1a2430, block: 0x22303a };

const KIND_BY_STAR = [
  null,
  { id: 'vigia', paint: PAINT.patrol, engine: 0 },
  { id: 'vigia', paint: PAINT.patrol, engine: 1 },
  { id: 'vigia', paint: PAINT.inter, engine: 2 },
  { id: 'cavala', paint: PAINT.inter, engine: 3 },
  { id: 'guara', paint: PAINT.tactical, engine: 3 }
];
const UNITS_BY_STAR = [0, 1, 2, 3, 4, 5];
const BLOCKS_BY_STAR = [0, 0, 0, 1, 2, 3];

const _scratch = [];
const _losScratch = [];

function dirBetween(a, b) {
  if (b.i > a.i) return 1;
  if (b.i < a.i) return 3;
  if (b.j > a.j) return 0;
  return 2;
}

export class Police {
  constructor(world, spawner) {
    this.world = world;
    this.spawner = spawner;
    this.city = world.city;

    this.units = [];
    this.blocks = [];
    this.icons = [];
    this.car = null;
    this.target = null;
    this.timer = 0;

    this.heat = 0;
    this.stars = 0;
    this.searching = false;
    this.lastKnown = { x: 0, z: 0, valid: false };
    this.incident = null;

    this.maxUnits = 6;
    this._maxBlocks = 3;
    this._sight = 130;
    this._losT = 0;
    this._seenT = 99;
    this._notifyCool = 0;
    this._swapCool = 0;
    this._spawnCool = 0;
    this._blockCool = 0;
    this._clock = 0;

    /* buffers de busca — alocados uma vez, nunca por quadro */
    this._prev = new Int16Array(NSIZE);
    this._seen = new Uint8Array(NSIZE);
    this._queue = new Int16Array(NSIZE);
    this._blockedGrid = new Uint8Array(NSIZE);
    this._nodeBuf = [];
    this._blockNodes = new Map();

    this.stats = { units: 0, blocks: 0, dispatched: 0, escapes: 0, busted: 0 };

    /* o mundo passa a enxergar a polícia: tráfego, HUD e missões podem consultar */
    world.police = this;

    this._off = [
      events.on('policeCall', p => this._onWitness(p)),
      events.on('crime', p => this._onCrime(p)),
      events.on('crash', p => this._onCrash(p)),
      events.on('vehicleDestroyed', p => this._onDestroyed(p)),
      events.on('vehicleEnter', p => this._onSwap(p)),
      events.on('vehiclePaint', p => this._onRepaint(p))
    ];
  }

  /* ---------------------------------------------------------------------------
     Fontes de calor
     ------------------------------------------------------------------------ */
  _onWitness(p) {
    if (!p) return;
    this.addHeat(7, p.x, p.z, 'testemunha');
    this.dispatch(p.x, p.z);
  }

  _onCrime(p) {
    if (!p || p.type !== 'hit') return;
    this.addHeat(26, p.x, p.z, 'atropelamento');
    this.dispatch(p.x, p.z);
  }

  _onCrash(p) {
    if (!p || !p.vehicle) return;
    if (p.vehicle._police) this.addHeat(11 * clamp(p.intensity + 0.35, 0.35, 1), p.x, p.z, 'batida em viatura');
  }

  _onDestroyed(p) {
    if (!p || !p.vehicle || !p.vehicle._police) return;
    this.addHeat(30, p.x, p.z, 'viatura destruída');
  }

  _onSwap(p) {
    if (!p || p.who !== 'player' || this.stars <= 0 || this._swapCool > 0) return;
    this._swapCool = 12;
    this.evade(11, 'Trocar de carro confundiu a descrição do rádio.');
  }

  _onRepaint(p) {
    if (!p || !p.vehicle || !p.vehicle.isPlayer || this.stars <= 0 || this._swapCool > 0) return;
    this._swapCool = 12;
    this.evade(14, 'Pintura nova: a descrição não bate mais.');
  }

  addHeat(amount, x, z, reason) {
    const factor = (districtAt(x, z).heat) || 1;
    const before = this.stars;
    this.heat = clamp(this.heat + amount * factor, 0, 120);
    if (x !== undefined) { this.lastKnown.x = x; this.lastKnown.z = z; this.lastKnown.valid = true; }
    this._seenT = 0;
    this._syncStars(before, reason);
    return this.heat;
  }

  evade(amount, message) {
    const before = this.stars;
    this.heat = clamp(this.heat - amount, 0, 120);
    this._syncStars(before, null);
    if (message && this._notifyCool <= 0) {
      this._notifyCool = 3;
      events.emit('notify', { text: message, type: 'ok' });
    }
  }

  /* API para combate/missões: reportar um crime do jogador diretamente */
  reportCrime(kind, x, z) {
    const table = { shot: 9, explosion: 24, theft: 14, assault: 16, trespass: 12, hit: 26 };
    this.addHeat(table[kind] || 8, x, z, kind);
    this.dispatch(x, z);
  }

  _syncStars(before, reason) {
    let s = 0;
    for (let i = 0; i < STARS_AT.length; i++) if (this.heat >= STARS_AT[i]) s = i + 1;
    if (s === this.stars) return;
    this.stars = s;
    events.emit('wanted', { stars: s, heat: this.heat, reason: reason || null });
    if (this._notifyCool > 0) return;
    this._notifyCool = 2.5;
    if (s > before) {
      const txt = s >= 5 ? '🚔🚔🚔 CERCO TOTAL — a cidade inteira atrás de você.'
        : s === 4 ? '🚔🚔 Interceptadores na pista.'
          : s === 3 ? '🚔🚔 Bloqueios sendo montados.'
            : s === 2 ? '🚔 Perseguição iniciada.'
              : '🚔 Uma patrulha foi avisada.';
      events.emit('notify', { text: txt, type: s >= 3 ? 'danger' : 'warn' });
    } else if (s === 0) {
      this.stats.escapes++;
      events.emit('notify', { text: 'Você despistou a polícia. Por enquanto.', type: 'ok' });
    } else {
      events.emit('notify', { text: 'A pressão baixou. Continue fora de vista.', type: 'info' });
    }
  }

  /* ---------------------------------------------------------------------------
     Despacho público — usado por DynamicEvents e por ocorrências do mundo
     ------------------------------------------------------------------------ */
  dispatch(x, z) {
    this.incident = { x, z, t: 26 };
    if (!this.lastKnown.valid) { this.lastKnown.x = x; this.lastKnown.z = z; this.lastKnown.valid = true; }
    this.stats.dispatched++;
    if (this.units.length === 0) this._spawnUnit(1, x, z);
    if (this._notifyCool <= 0 && this.stars === 0) {
      this._notifyCool = 6;
      events.emit('notify', { text: '🚔 Uma viatura foi despachada para a área.', type: 'warn' });
    }
  }

  /* ---------------------------------------------------------------------------
     Grafo viário
     ------------------------------------------------------------------------ */
  _refreshBlocked() {
    this._blockedGrid.fill(0);
    const set = this.city.roads.blocked;
    for (const key of set) {
      const c = key.indexOf(',');
      if (c < 0) continue;
      const i = parseInt(key.slice(0, c), 10);
      const j = parseInt(key.slice(c + 1), 10);
      if (i >= 0 && j >= 0 && i < NSPAN && j < NSPAN) this._blockedGrid[nkey(i, j)] = 1;
    }
  }

  _bfs(si, sj, gi, gj) {
    const prev = this._prev, seen = this._seen, q = this._queue, blocked = this._blockedGrid;
    seen.fill(0);
    const start = nkey(si, sj), goal = nkey(gi, gj);
    let head = 0, tail = 0;
    q[tail++] = start;
    seen[start] = 1;
    prev[start] = -1;
    let found = start === goal;

    while (head < tail && !found) {
      const cur = q[head++];
      const ci = (cur / NSPAN) | 0, cj = cur % NSPAN;
      for (let k = 0; k < 4; k++) {
        const ni = ci + (k === 1 ? 1 : k === 3 ? -1 : 0);
        const nj = cj + (k === 0 ? 1 : k === 2 ? -1 : 0);
        if (ni < 0 || nj < 0 || ni >= NSPAN || nj >= NSPAN) continue;
        const nk = nkey(ni, nj);
        if (seen[nk]) continue;
        if (blocked[nk] && nk !== goal) continue;
        seen[nk] = 1;
        prev[nk] = cur;
        if (nk === goal) { found = true; break; }
        q[tail++] = nk;
      }
    }
    if (!found && !seen[goal]) return null;

    const out = this._nodeBuf;
    out.length = 0;
    let cur = goal;
    let guard = 0;
    while (cur >= 0 && guard++ < NSIZE) {
      out.push({ i: (cur / NSPAN) | 0, j: cur % NSPAN });
      cur = prev[cur];
    }
    out.reverse();
    return out;
  }

  _dirIndexOf(u) {
    const fx = Math.sin(u.heading), fz = Math.cos(u.heading);
    return Math.abs(fx) > Math.abs(fz) ? (fx > 0 ? 1 : 3) : (fz > 0 ? 0 : 2);
  }

  _nodeAhead(u) {
    const d = DIRS[this._dirIndexOf(u)];
    let i = Math.round((u.pos.x + HALF) / CELL);
    let j = Math.round((u.pos.z + HALF) / CELL);
    if (d.x > 0) i = Math.floor((u.pos.x + HALF) / CELL) + 1;
    if (d.x < 0) i = Math.ceil((u.pos.x + HALF) / CELL) - 1;
    if (d.z > 0) j = Math.floor((u.pos.z + HALF) / CELL) + 1;
    if (d.z < 0) j = Math.ceil((u.pos.z + HALF) / CELL) - 1;
    return { i: clamp(i, 0, GRID), j: clamp(j, 0, GRID) };
  }

  _buildRoute(u, tx, tz) {
    const from = this._nodeAhead(u);
    const gi = clamp(Math.round((tx + HALF) / CELL), 0, GRID);
    const gj = clamp(Math.round((tz + HALF) / CELL), 0, GRID);
    this._refreshBlocked();
    const nodes = this._bfs(from.i, from.j, gi, gj);
    const pts = u.route;
    pts.length = 0;
    u.routeI = 0;
    u.goalKey = nkey(gi, gj);

    if (!nodes || nodes.length === 0) { pts.push({ x: tx, z: tz }); return; }

    let prevDir = null;
    for (let k = 0; k < nodes.length; k++) {
      const n = nodes[k];
      const cx = lineAt(n.i), cz = lineAt(n.j);
      const next = nodes[k + 1];
      const di = next ? dirBetween(n, next) : (prevDir === null ? this._dirIndexOf(u) : prevDir);
      if (prevDir !== null && prevDir !== di) {
        const rp = rightOf(DIRS[prevDir]);
        pts.push({ x: cx + rp.x * LANE, z: cz + rp.z * LANE });
      }
      const r = rightOf(DIRS[di]);
      pts.push({ x: cx + r.x * LANE, z: cz + r.z * LANE });
      prevDir = di;
    }
    pts.push({ x: tx, z: tz });
  }

  /* ---------------------------------------------------------------------------
     Unidades
     ------------------------------------------------------------------------ */
  _spawnUnit(star, nearX, nearZ, role = 'pursue') {
    if (this.units.length >= this.maxUnits) return null;
    const cfg = KIND_BY_STAR[clamp(star, 1, 5)];
    const rng = this.city.rng;
    let x = 0, z = 0, dirI = 0, ok = false;

    for (let a = 0; a < 22 && !ok; a++) {
      const ang = rng() * Math.PI * 2;
      const dist = 150 + rng() * 190;
      const px = nearX + Math.cos(ang) * dist;
      const pz = nearZ + Math.sin(ang) * dist;
      dirI = Math.floor(rng() * 4);
      const d = DIRS[dirI], r = rightOf(d);
      const line = 1 + Math.floor(rng() * (GRID - 1));
      const along = clamp(d.x !== 0 ? px : pz, -HALF + 30, HALF - 30);
      if (d.x !== 0) { x = along; z = lineAt(line) + r.z * LANE; }
      else { x = lineAt(line) + r.x * LANE; z = along; }
      if (this.city.inWater(x, z)) continue;
      ok = true;
    }
    if (!ok) return null;

    const v = new Vehicle(cfg.id, x, z, Math.atan2(DIRS[dirI].x, DIRS[dirI].z), cfg.paint);
    v._police = true;
    v._role = role;
    v.route = [];
    v.routeI = 0;
    v.goalKey = -1;
    v.state = role;
    v.stateT = 0;
    v.searchT = 0;
    v.stuck = 0;
    v.headlightsAuto = false;
    v.headlights = true;
    if (cfg.engine > 0) v.applyUpgrade('engine', cfg.engine);
    v.applyUpgrade('brakes', 2);
    v.applyUpgrade('tires', 2);
    v.setSiren(true);
    if (!this.spawner.add(v)) return null;

    this.units.push(v);
    if (!this.car) this.car = v;
    this.stats.units = this.units.length;
    return v;
  }

  _removeUnit(v) {
    const i = this.units.indexOf(v);
    if (i >= 0) this.units.splice(i, 1);
    if (v.slot >= 0) this.spawner.remove(v);
    v._police = false;
    if (this.car === v) this.car = this.units.length ? this.units[0] : null;
    this.stats.units = this.units.length;
  }

  _spawnBlock(nearX, nearZ) {
    if (this.blocks.length >= this._maxBlocks) return;
    const rng = this.city.rng;
    const p = this.world.game && this.world.game.playerPos ? this.world.game.playerPos() : null;
    const ax = p ? p.x : nearX, az = p ? p.z : nearZ;
    for (let a = 0; a < 18; a++) {
      const ang = rng() * Math.PI * 2;
      const dist = 90 + rng() * 170;
      const i = clamp(Math.round((ax + Math.cos(ang) * dist + HALF) / CELL), 1, GRID - 1);
      const j = clamp(Math.round((az + Math.sin(ang) * dist + HALF) / CELL), 1, GRID - 1);
      const key = i + ',' + j;
      if (this._blockNodes.has(key)) continue;
      const cx = lineAt(i), cz = lineAt(j);
      if (this.city.inWater(cx, cz)) continue;

      const horiz = rng() < 0.5;
      const id = rng() < 0.5 ? 'cachalote' : 'leviata';
      const v = new Vehicle(id, cx, cz, horiz ? Math.PI / 2 : 0, PAINT.block);
      v._police = true;
      v._role = 'block';
      v.state = 'block';
      v.headlightsAuto = false;
      v.headlights = true;
      v.toggleHazard();
      v.stop();
      if (!this.spawner.add(v)) return;
      this.blocks.push({ v, key, i, j });
      this._blockNodes.set(key, (this._blockNodes.get(key) || 0) + 1);
      this.city.roads.blocked.add(key);
      this.stats.blocks = this.blocks.length;
      return;
    }
  }

  _removeBlock(b) {
    const i = this.blocks.indexOf(b);
    if (i >= 0) this.blocks.splice(i, 1);
    if (b.v.slot >= 0) this.spawner.remove(b.v);
    b.v._police = false;
    const n = (this._blockNodes.get(b.key) || 1) - 1;
    if (n <= 0) {
      this._blockNodes.delete(b.key);
      this.city.roads.blocked.delete(b.key);
    } else this._blockNodes.set(b.key, n);
    this.stats.blocks = this.blocks.length;
  }

  /* ---------------------------------------------------------------------------
     Percepção
     ------------------------------------------------------------------------ */
  _canSee(u, p) {
    const dx = p.x - u.pos.x, dz = p.z - u.pos.z;
    const d = Math.hypot(dx, dz);
    if (d > this._sight) return false;
    if (d < 14) return true;
    const fx = Math.sin(u.heading), fz = Math.cos(u.heading);
    if ((dx * fx + dz * fz) / d < 0.12) return false;
    const mx = (u.pos.x + p.x) * 0.5, mz = (u.pos.z + p.z) * 0.5;
    const list = this.city.queryInto
      ? this.city.queryInto(mx, mz, d * 0.5 + 6, _losScratch)
      : this.city.colliders;
    const t = raycastBoxes(u.pos.x, u.pos.y + 1.3, u.pos.z, p.x, (p.y || 0) + 1.3, p.z, list, 7);
    return t >= 0.999;
  }

  /* ---------------------------------------------------------------------------
     Frame
     ------------------------------------------------------------------------ */
  update(dt) {
    const step = clamp(dt || 0.016, 0, 0.1);
    this._clock += step;
    this._notifyCool = Math.max(0, this._notifyCool - step);
    this._swapCool = Math.max(0, this._swapCool - step);
    this._spawnCool = Math.max(0, this._spawnCool - step);
    this._blockCool = Math.max(0, this._blockCool - step);

    const game = this.world.game;
    const p = game && typeof game.playerPos === 'function' ? game.playerPos() : null;
    const active = game && game.state === 'playing';

    if (this.incident) {
      this.incident.t -= step;
      if (this.incident.t <= 0) this.incident = null;
    }

    /* ---- percepção a 5 Hz ---- */
    this._losT -= step;
    let seen = false;
    if (p && active && this._losT <= 0) {
      this._losT = 0.2;
      for (let i = 0; i < this.units.length; i++) {
        if (this.units[i].state === 'block') continue;
        if (this._canSee(this.units[i], p)) { seen = true; break; }
      }
      this._lastSeen = seen;
      if (seen) {
        this.lastKnown.x = p.x; this.lastKnown.z = p.z; this.lastKnown.valid = true;
        this._seenT = 0;
      }
    } else if (p && active) {
      seen = !!this._lastSeen;
    }
    if (!seen) this._seenT += step;

    /* ---- calor ---- */
    if (this.heat > 0) {
      const before = this.stars;
      const rate = !active ? 6 : seen ? 0.22 : (this._seenT > 3 ? 3.6 : 1.1);
      this.heat = clamp(this.heat - rate * step, 0, 120);
      this._syncStars(before, null);
    }
    this.searching = this.stars > 0 && !seen && this._seenT > 1.5;

    /* ---- efetivo desejado ---- */
    const wantUnits = active ? UNITS_BY_STAR[this.stars] : 0;
    const wantBlocks = active ? BLOCKS_BY_STAR[this.stars] : 0;

    if (this.units.length < wantUnits && this._spawnCool <= 0 && p) {
      this._spawnCool = 1.4;
      this._spawnUnit(this.stars, p.x, p.z, this.stars >= 2 ? 'pursue' : 'respond');
    }
    while (this.units.length > wantUnits) this._removeUnit(this.units[this.units.length - 1]);

    if (this.blocks.length < wantBlocks && this._blockCool <= 0 && p) {
      this._blockCool = 3.5;
      this._spawnBlock(p.x, p.z);
    }
    while (this.blocks.length > wantBlocks) this._removeBlock(this.blocks[this.blocks.length - 1]);

    /* ---- unidades ---- */
    this.icons.length = 0;
    for (let i = this.units.length - 1; i >= 0; i--) {
      const u = this.units[i];
      if (u.destroyed || u.health <= 0) {
        u.stateT += step;
        u.setSiren(false);
        if (!u.hazard) u.toggleHazard();
        u.speed *= Math.max(0, 1 - 3 * step);
        if (u.stateT > 6) { this._removeUnit(u); continue; }
        this.icons.push({ x: u.pos.x, z: u.pos.z, icon: '💥', type: 'police' });
        continue;
      }
      u.stateT += step;

      /* longe demais e sem calor: recolhe */
      if (p && Math.hypot(u.pos.x - p.x, u.pos.z - p.z) > 620 && this.stars === 0) {
        this._removeUnit(u); continue;
      }

      this._chooseTarget(u, p, seen, active);
      this._drive(u, step, p);
      this._resolvePlayer(u, step);
      this.icons.push({ x: u.pos.x, z: u.pos.z, icon: '🚔', type: 'police' });
    }

    for (const b of this.blocks) {
      this.icons.push({ x: b.v.pos.x, z: b.v.pos.z, icon: '🚧', type: 'block' });
    }

    this.car = this.units.length ? this.units[0] : null;
    this.stats.units = this.units.length;
  }

  _chooseTarget(u, p, seen, active) {
    let tx, tz, mode;
    if (active && this.stars >= 2 && p && (seen || this._seenT < 6)) {
      /* interceptação: mira à frente do jogador, não onde ele estava */
      const lead = clamp(Math.hypot(u.pos.x - p.x, u.pos.z - p.z) / 26, 0.2, 1.6);
      const pv = this.world.game.playerCar;
      tx = p.x + (pv ? pv.vel.x * lead : 0);
      tz = p.z + (pv ? pv.vel.z * lead : 0);
      mode = 'pursue';
      u.setSiren(true);
    } else if (active && this.stars >= 1 && this.lastKnown.valid) {
      /* busca: varre em torno do último ponto conhecido */
      u.searchT += 0.016;
      const a = u.searchT * 0.55 + u.pos.x * 0.01;
      const r = 40 + Math.min(90, u.searchT * 6);
      tx = this.lastKnown.x + Math.cos(a) * r;
      tz = this.lastKnown.z + Math.sin(a) * r;
      mode = 'search';
      if (u.siren) u.setSiren(false);
      u.headlights = true;
    } else if (this.incident) {
      tx = this.incident.x; tz = this.incident.z;
      mode = 'respond';
      u.setSiren(true);
    } else if (this.lastKnown.valid) {
      tx = this.lastKnown.x; tz = this.lastKnown.z;
      mode = 'respond';
      if (u.siren) u.setSiren(false);
    } else {
      tx = u.pos.x + Math.sin(u.heading) * 40;
      tz = u.pos.z + Math.cos(u.heading) * 40;
      mode = 'patrol';
      if (u.siren) u.setSiren(false);
    }

    const b = this.city.bounds;
    tx = clamp(tx, b.x0 + 12, b.x1 - 12);
    tz = clamp(tz, b.z0 + 12, b.z1 - 12);
    u.state = mode;
    u.tx = tx; u.tz = tz;

    const gk = nkey(clamp(Math.round((tx + HALF) / CELL), 0, GRID), clamp(Math.round((tz + HALF) / CELL), 0, GRID));
    if (gk !== u.goalKey || u.routeI >= u.route.length) this._buildRoute(u, tx, tz);
    else {
      const last = u.route[u.route.length - 1];
      if (last) { last.x = tx; last.z = tz; }
    }
  }

  _drive(u, dt, p) {
    if (u.routeI >= u.route.length) { u.step({ throttle: 0, brake: 0.6, steer: 0, handbrake: false }, dt, this.world); return; }
    const wp = u.route[u.routeI];
    const dx = wp.x - u.pos.x, dz = wp.z - u.pos.z;
    const dist = Math.hypot(dx, dz);
    const last = u.routeI === u.route.length - 1;

    if (dist < (last ? 5 : 6.5)) { u.routeI++; return; }

    const desired = Math.atan2(dx, dz);
    const diff = ((desired - u.heading + Math.PI * 3) % (Math.PI * 2)) - Math.PI;
    const steer = clamp(-diff * 2.4, -1, 1);

    let target = u.state === 'pursue' ? u.cat.top * 0.92
      : u.state === 'respond' ? u.cat.top * 0.72
        : u.state === 'search' ? 11 : 9;
    if (Math.abs(diff) > 0.5) target *= 0.55;
    if (last && dist < 22) target *= clamp(dist / 22, 0.15, 1);

    /* não empilhar nas outras viaturas nem no trânsito */
    const fx = Math.sin(u.heading), fz = Math.cos(u.heading);
    const list = this.spawner.list;
    for (let i = 0; i < list.length; i++) {
      const o = list[i];
      if (o === u || o._role === 'block') continue;
      const ox = o.pos.x - u.pos.x, oz = o.pos.z - u.pos.z;
      const ahead = ox * fx + oz * fz;
      if (ahead <= 0 || ahead > 13) continue;
      if (Math.abs(ox * fz - oz * fx) > 2.8) continue;
      target = Math.min(target, Math.max(0, (ahead - 5.5) * 1.2));
    }

    /* pedestre à frente */
    if (p && this.world.game.mode === 'foot') {
      const ox = p.x - u.pos.x, oz = p.z - u.pos.z;
      const ahead = ox * fx + oz * fz;
      if (ahead > 0 && ahead < 11 && Math.abs(ox * fz - oz * fx) < 2.6) target = 0;
    }

    const throttle = u.speed < target - 0.6 ? 0.9 : 0;
    const brake = u.speed > target + 1.2 ? 0.8 : 0;
    u.step({ throttle, brake, steer, handbrake: false }, dt, this.world);

    /* travou em geometria: refaz rota e, se persistir, recolhe */
    if (Math.abs(u.speed) < 0.7 && target > 2) u.stuck += dt; else u.stuck = Math.max(0, u.stuck - dt * 2);
    if (u.stuck > 4) { u.stuck = 0; u.goalKey = -1; u.routeI = 0; u.route.length = 0; }
    if (u.stuck > 14) this._removeUnit(u);
  }

  /* encontrão real: as unidades não estão em traffic.cars, então a Polícia
     resolve o empurrão e o dano dos dois lados */
  _resolvePlayer(u, dt) {
    const pv = this.world.game && this.world.game.playerCar;
    if (!pv || this.world.game.mode !== 'car' || pv.slot < 0) return;
    const dx = pv.pos.x - u.pos.x, dz = pv.pos.z - u.pos.z;
    const d = Math.hypot(dx, dz);
    const R = 3.1;
    if (d >= R || d <= 0.001) return;

    const nx = dx / d, nz = dz / d;
    const push = (R - d) * 0.5;
    pv.pos.x += nx * push; pv.pos.z += nz * push;
    u.pos.x -= nx * push; u.pos.z -= nz * push;

    const rel = Math.abs(pv.speed - u.speed);
    pv.speed *= 0.72; u.speed *= 0.72;
    if (rel > 7) {
      const dmg = (rel - 7) * 1.1;
      pv.health -= dmg * 0.6;
      u.health -= dmg;
      events.emit('crash', { x: (pv.pos.x + u.pos.x) * 0.5, z: (pv.pos.z + u.pos.z) * 0.5, intensity: clamp(rel / 30, 0, 1), nx, nz, vehicle: u });
      this.addHeat(4, u.pos.x, u.pos.z, 'contato com viatura');
    }
  }

  /* ---------------------------------------------------------------------------
     Controle externo
     ------------------------------------------------------------------------ */
  setMaxUnits(n) {
    this.maxUnits = clamp(n | 0, 0, 10);
    while (this.units.length > this.maxUnits) this._removeUnit(this.units[this.units.length - 1]);
  }

  setQuality(tier) {
    const name = typeof tier === 'string' ? tier : (tier && tier.name) || '';
    this.setMaxUnits(name === 'low' ? 3 : name === 'med' ? 5 : 6);
    this._maxBlocks = name === 'low' ? 1 : name === 'med' ? 2 : 3;
    this._sight = name === 'low' ? 105 : 130;
    while (this.blocks.length > this._maxBlocks) this._removeBlock(this.blocks[this.blocks.length - 1]);
  }

  reset() {
    while (this.units.length) this._removeUnit(this.units[this.units.length - 1]);
    while (this.blocks.length) this._removeBlock(this.blocks[this.blocks.length - 1]);
    this.heat = 0;
    this.stars = 0;
    this.searching = false;
    this.lastKnown.valid = false;
    this.incident = null;
    this.car = null;
    this.icons.length = 0;
    events.emit('wanted', { stars: 0, heat: 0, reason: 'reset' });
  }

  dispose() {
    this.reset();
    for (const off of this._off) if (typeof off === 'function') off();
    this._off.length = 0;
    if (this.world.police === this) this.world.police = null;
  }
}