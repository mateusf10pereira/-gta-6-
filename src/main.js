import * as THREE from 'three';
import { Engine } from './core/engine.js';
import { Renderer } from './core/renderer.js';
import { Input } from './core/input.js';
import { WorldTime } from './core/time.js';
import { save } from './core/save.js';
import { AudioSys } from './core/audio.js';
import { events } from './core/events.js';
import { Quality } from './core/quality.js';
import { Debug } from './core/debug.js';
import { City } from './world/city.js';
import { DayNight } from './world/dayNight.js';
import { Traffic } from './world/traffic.js';
import { Pedestrians } from './world/pedestrians.js';
import { Weather } from './world/weather.js';
import { Streaming } from './world/streaming.js';
import { DynamicEvents } from './world/dynamicEvents.js';
import { VehicleSpawner } from './vehicles/vehicleSpawner.js';
import { Vehicle } from './vehicles/vehicle.js';
import { Character } from './player/character.js';
import { Movement } from './player/movement.js';
import { CameraRig } from './player/camera.js';
import { Police } from './ai/police.js';
import { HUD } from './ui/hud.js';
import { Menus } from './ui/menus.js';
import { Notifications } from './ui/notifications.js';
import { Settings } from './ui/settings.js';
import { Touch } from './ui/touch.js';
import { FullMap } from './ui/map.js';
import { clamp } from './core/physics.js';
const bootMsg = m => { const el = document.getElementById('boot-msg'); if (el) el.textContent = m; };
const bootFill = p => { const el = document.getElementById('boot-fill'); if (el) el.style.width = p + '%'; };
const nextFrame = () => new Promise(r => requestAnimationFrame(r));
class Particles {
  constructor(scene) {
    this.N = 240; this.pos = new Float32Array(this.N * 3); this.vel = new Float32Array(this.N * 3); this.life = new Float32Array(this.N); this.col = new Float32Array(this.N * 3);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(this.pos, 3)); geo.setAttribute('color', new THREE.BufferAttribute(this.col, 3));
    const c = document.createElement('canvas'); c.width = c.height = 32; const g = c.getContext('2d');
    const gr = g.createRadialGradient(16, 16, 1, 16, 16, 16); gr.addColorStop(0, 'rgba(255,255,255,1)'); gr.addColorStop(1, 'rgba(255,255,255,0)'); g.fillStyle = gr; g.fillRect(0, 0, 32, 32);
    this.mat = new THREE.PointsMaterial({ size: 0.55, map: new THREE.CanvasTexture(c), transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, vertexColors: true });
    this.points = new THREE.Points(geo, this.mat); this.points.frustumCulled = false; scene.add(this.points); this._i = 0;
  }
  emit(x, y, z, n, color, spread = 3, up = 3) { for (let k = 0; k < n; k++) { const i = this._i = (this._i + 1) % this.N; this.pos[i * 3] = x; this.pos[i * 3 + 1] = y; this.pos[i * 3 + 2] = z; this.vel[i * 3] = (Math.random() - 0.5) * spread; this.vel[i * 3 + 1] = Math.random() * up; this.vel[i * 3 + 2] = (Math.random() - 0.5) * spread; this.life[i] = 0.5 + Math.random() * 0.5; this.col[i * 3] = color[0]; this.col[i * 3 + 1] = color[1]; this.col[i * 3 + 2] = color[2]; } }
  update(dt) { for (let i = 0; i < this.N; i++) { if (this.life[i] <= 0) { this.pos[i * 3 + 1] = -100; continue; } this.life[i] -= dt; this.vel[i * 3 + 1] -= 9 * dt; this.pos[i * 3] += this.vel[i * 3] * dt; this.pos[i * 3 + 1] += this.vel[i * 3 + 1] * dt; this.pos[i * 3 + 2] += this.vel[i * 3 + 2] * dt; this.col[i * 3] *= 0.985; this.col[i * 3 + 1] *= 0.985; this.col[i * 3 + 2] *= 0.985; } this.points.geometry.attributes.position.needsUpdate = true; this.points.geometry.attributes.color.needsUpdate = true; }
}
async function boot() {
  bootMsg('Acordando o motor gráfico…'); bootFill(6);
  await Promise.race([document.fonts?.ready || Promise.resolve(), new Promise(r => setTimeout(r, 1500))]);
  const settings = new Settings();
  const renderer = new Renderer(document.getElementById('game'));
  const quality = new Quality(settings, renderer);
  renderer.applyTier(quality.tier);
  const input = new Input(renderer.renderer.domElement);
  const audio = new AudioSys();
  const time = new WorldTime(17.1);
  const uiRoot = document.getElementById('ui');
  bootMsg('Gerando os 8 distritos…'); bootFill(24); await nextFrame();
  const city = new City(renderer.scene, 1337);
  const dayNight = new DayNight(renderer.scene, quality.tier);
  dayNight.applyTier(quality.tier);
  const weather = new Weather(renderer.scene, quality.tier);
  const streaming = new Streaming(renderer.scene, city.infra);
  bootMsg('Abrindo marina e orbital…'); bootFill(48); await nextFrame();
  const spawner = new VehicleSpawner(renderer.scene);
  const world = { city, time, game: null, weather };
  const traffic = new Traffic(world, spawner, quality.tier.traffic);
  const peds = new Pedestrians(renderer.scene, city.rng, quality.tier.peds, city.colliders);
  const police = new Police(world, spawner);
  const character = new Character(renderer.scene);
  const movement = new Movement(world);
  const particles = new Particles(renderer.scene);
  // barcos da marina
  const boats = [];
  for (let i = 0; i < 3; i++) { const b = new Vehicle(i === 0 ? 'espadarte' : 'boto', 900 + i * 14, 200 + i * 24, Math.PI / 2); spawner.add(b); boats.push(b); }
  bootMsg('Sintonizando Maré FM…'); bootFill(70); await nextFrame();
  const hud = new HUD(uiRoot, settings);
  const notes = new Notifications(uiRoot);
  const rig = new CameraRig(renderer.camera, world, settings.data);
  const beacon = new THREE.Group();
  const bMat = new THREE.MeshBasicMaterial({ color: 0xff2e88, transparent: true, opacity: 0.5, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide });
  const bCyl = new THREE.Mesh(new THREE.CylinderGeometry(1.4, 1.4, 7, 16, 1, true), bMat); bCyl.position.y = 3.5;
  const bRing = new THREE.Mesh(new THREE.TorusGeometry(2, 0.12, 8, 32), new THREE.MeshBasicMaterial({ color: 0xff2e88 })); bRing.rotation.x = Math.PI / 2; bRing.position.y = 0.3;
  beacon.add(bCyl, bRing); beacon.visible = false; renderer.scene.add(beacon);
  const pickupGeo = new THREE.BoxGeometry(0.55, 0.04, 0.28);
  const pMesh = new THREE.InstancedMesh(pickupGeo, new THREE.MeshBasicMaterial({ color: 0x3ddc84 }), 16);
  pMesh.frustumCulled = false; const pd = new THREE.Object3D();
  const pickups = [];
  for (let i = 0; i < 16; i++) pickups.push({ x: -700 + city.rng() * 1500, z: -700 + city.rng() * 1400, taken: false, phase: city.rng() * 6 });
  renderer.scene.add(pMesh);
  const game = {
    state: 'title', mode: 'foot', money: 450, health: 100, playerCar: null, onboard: 0, _regen: 0, _autosave: 0, _deathTimer: 0, marker: null, _titleYaw: 0,
    addMoney(v) { this.money = Math.max(0, this.money + v); },
    playerPos() { return this.mode === 'car' && this.playerCar ? this.playerCar.pos : movement.pos; },
    mapIcons() { const ic = [{ x: city.hospital.x, z: city.hospital.z, icon: '🏥' }, { x: city.marina.x, z: city.marina.z, icon: '⚓' }, { x: 260, z: 540, icon: '✈️' }]; for (const e of dyn.icons) ic.push(e); if (police.car) ic.push({ x: police.car.pos.x, z: police.car.pos.z, icon: '🚔' }); return ic; },
    teleport(x, z) { if (this.mode === 'car' && this.playerCar) { this.playerCar.pos.set(x, 0, z); this.playerCar.speed = 0; this.playerCar.vel.set(0, 0, 0); } else movement.pos.set(x, city.heightAt(x, z), z); },
    saveNow(manual) { if (this.state === 'title') return; const ok = save.write({ hour: time.hour, money: this.money, health: this.health, onboard: this.onboard, weather: weather.state, player: { x: movement.pos.x, z: movement.pos.z, heading: movement.heading }, car: this.playerCar ? { x: this.playerCar.pos.x, z: this.playerCar.pos.z, heading: this.playerCar.heading, id: this.playerCar.id, color: this.playerCar.color } : null, pickups: pickups.map(p => p.taken) }); if (manual) notes.push(ok ? 'Progresso salvo no porto.' : 'Falha ao salvar.', ok ? 'ok' : 'danger'); },
    start(cont) {
      audio.init(); audio.resume(); audio.setVolumes({ master: settings.get('master'), music: settings.get('music'), sfx: settings.get('sfx') });
      if (cont) { const d = save.read(); if (d) { time.set(d.hour); this.money = d.money; this.health = d.health; this.onboard = d.onboard || 0; if (d.weather) weather.force(d.weather); movement.pos.set(d.player.x, city.heightAt(d.player.x, d.player.z), d.player.z); movement.heading = d.player.heading; if (d.car) { const v = new Vehicle(d.car.id, d.car.x, d.car.z, d.car.heading, d.car.color); spawner.add(v); this.playerCar = v; } d.pickups?.forEach((t, i) => { if (pickups[i]) pickups[i].taken = t; }); notes.push('Bem-vinda de volta a Neon Harbor.', 'info'); } }
      else { save.clear(); time.set(17.1); this.money = 450; this.health = 100; this.onboard = 0; movement.pos.set(city.spawn.x, 0.15, city.spawn.z); const v = new Vehicle('vela', city.carSpawn.x, city.carSpawn.z, city.carSpawn.heading); spawner.add(v); this.playerCar = v; pickups.forEach(p => p.taken = false); hud.setObjective('Seu Vela GT está na praça. Entre nele com E.', 12); notes.push('Neon Harbor, Costa Serena — 17:06. O sol está caindo.', 'info', 6000); }
      this.state = 'playing'; menus.show(null); hud.show(true); input.enabled = true;
      if (!input.isTouch) renderer.renderer.domElement.requestPointerLock?.();
      this.applyOnboard();
    },
    applyOnboard() { if (this.onboard === 0) this.marker = null; if (this.onboard === 1) { this.marker = city.pierMarker; beacon.visible = true; beacon.position.set(this.marker.x, city.heightAt(this.marker.x, this.marker.z), this.marker.z); hud.setObjective('Dirija até o mirante do píer, na Baía Coral.', 14); } if (this.onboard >= 2) { this.marker = null; beacon.visible = false; } },
    resume() { if (this.state === 'dead') return; this.state = 'playing'; menus.show(null); input.enabled = true; audio.resume(); if (!input.isTouch) renderer.renderer.domElement.requestPointerLock?.(); },
    pause() { if (this.state !== 'playing') return; this.state = 'paused'; menus.show('pause'); input.enabled = false; document.exitPointerLock?.(); audio.engine(0, 0, false); audio.skid(0); this.saveNow(false); },
    toTitle() { this.saveNow(false); this.state = 'title'; menus.show('title'); menus.refreshContinue(save.exists()); hud.show(false); input.enabled = false; document.exitPointerLock?.(); audio.engine(0, 0, false); audio.skid(0); },
    die() { if (this.state !== 'playing' || debug.god) return; this.state = 'dead'; this._deathTimer = 2.8; menus.show('death'); document.exitPointerLock?.(); audio.crash(1); audio.engine(0, 0, false); audio.skid(0); }
  };
  world.game = game;
  const menus = new Menus(uiRoot, { settings, audio, quality, engine: null, game });
  menus.refreshContinue(save.exists());
  const touch = new Touch(uiRoot, input, game); touch.setMode('foot');
  const fullmap = new FullMap(uiRoot, game);
  const dyn = new DynamicEvents(world, traffic, police, notes);
  const debug = new Debug(document.body.dataset.debug === '1' || location.search.includes('debug'), world);
  input.onPause = () => { if (fullmap.open) { fullmap.toggle(false); return; } if (game.state === 'playing') game.pause(); else if (game.state === 'paused') game.resume(); };
  hud.$('btn-pause').addEventListener('click', () => { audio.ui(); game.state === 'playing' ? game.pause() : game.resume(); });
  hud.$('btn-map').addEventListener('click', () => { audio.ui(); fullmap.toggle(); });
  hud.$('btn-mute').addEventListener('click', e => { audio.init(); audio.setMuted(!audio.muted); e.currentTarget.textContent = audio.muted ? '🔇' : '🔊'; e.currentTarget.classList.toggle('off', audio.muted); });
  addEventListener('keydown', e => { if (e.code === 'KeyM' && game.state === 'playing') { fullmap.toggle(); } });
  addEventListener('beforeunload', () => game.saveNow(false));
  document.addEventListener('visibilitychange', () => { if (document.hidden && game.state === 'playing') game.pause(); });
  events.on('crash', ({ x, z, intensity, vehicle }) => { particles.emit(x, 0.6, z, 14, [1, 0.7, 0.25], 6, 4); audio.crash(intensity); rig.addShake(intensity * 0.8); if (vehicle.isPlayer) { game.health -= intensity * 18; hud.damageFlash(); game._regen = 0; } });
  events.on('honk', ({ x, z }) => { const p = game.playerPos(); const d = Math.hypot(x - p.x, z - p.z); if (d < 60) audio.horn(0.1 * (1 - d / 60)); });
  events.on('splash', ({ x, z }) => particles.emit(x, 0, z, 16, [0.4, 0.9, 1], 3, 4));
  events.on('notify', ({ text, type }) => notes.push(text, type));
  events.on('reward', () => audio.reward());
  events.on('lightning', () => { audio.crash(0.3); rig.addShake(0.2); });
  events.on('weather', s => notes.push(s === 'rain' ? '🌧️ Chuva chegando — asfalto molhado.' : s === 'storm' ? '⛈️ Tempestade sobre a baía.' : s === 'fog' ? '🌫️ Névoa costeira densa.' : '🌤️ Céu limpando.', 'info', 3500));
  function tryEnterExit() {
    if (game.mode === 'foot') {
      let target = null;
      if (game.playerCar && Math.hypot(game.playerCar.pos.x - movement.pos.x, game.playerCar.pos.z - movement.pos.z) < 3.2) target = game.playerCar;
      else { for (const b of boats) if (Math.hypot(b.pos.x - movement.pos.x, b.pos.z - movement.pos.z) < 4) { target = b; boats.splice(boats.indexOf(b), 1); break; } }
      if (!target) { const t = traffic.nearest(movement.pos.x, movement.pos.z, 3.2); if (t) { target = traffic.take(t); notes.push(`${target.cat.name} "emprestado".`, 'warn'); } }
      if (target) { game.playerCar = target; game.mode = 'car'; target.isPlayer = true; character.setVisible(false); touch.setMode('car'); audio.ui(); if (game.onboard === 0) { game.onboard = 1; game.applyOnboard(); } if (audio.radioOn) audio.startRadio(); }
    } else {
      const v = game.playerCar;
      if (Math.abs(v.speed) > 8) { notes.push('Rápido demais para saltar!', 'warn'); return; }
      game.mode = 'foot'; v.isPlayer = false;
      const side = v.heading + Math.PI / 2;
      movement.pos.set(v.pos.x + Math.sin(side) * 2.2, city.heightAt(v.pos.x, v.pos.z), v.pos.z + Math.cos(side) * 2.2);
      movement.vel.set(0, 0, 0); character.setVisible(true); touch.setMode('foot');
      if (v.body === 'boat' || v.body === 'jet') boats.push(v); else traffic.release(v, Math.abs(Math.sin(v.heading)) > 0.7 ? (Math.sin(v.heading) > 0 ? 1 : 3) : (Math.cos(v.heading) > 0 ? 0 : 2));
      game.playerCar = null; audio.engine(0, 0, false); audio.skid(0); audio.ui();
    }
  }
  const focus = new THREE.Vector3(); let simT = 0;
  const engine = new Engine(
    dt => {
      if (game.state === 'dead') { game._deathTimer -= dt; if (game._deathTimer <= 0) { game.health = 100; game.addMoney(-100); game.teleport(city.hospital.x, city.hospital.z); if (game.mode === 'car') { game.mode = 'foot'; character.setVisible(true); touch.setMode('foot'); if (game.playerCar) { game.playerCar.isPlayer = false; traffic.release(game.playerCar, 0); game.playerCar = null; } } game.state = 'playing'; menus.show(null); if (!input.isTouch) renderer.renderer.domElement.requestPointerLock?.(); notes.push('Clínica Coral: -$100.', 'danger', 5000); } return; }
      if (game.state !== 'playing') return;
      simT += dt; time.update(dt); input.pollPad();
      if (input.consume('help')) { game.state = 'paused'; menus.show('help'); document.exitPointerLock?.(); return; }
      if (input.consume('enter')) tryEnterExit();
      if (input.consume('horn') && game.mode === 'car') audio.horn(0.16);
      if (input.consume('radio') && game.mode === 'car') { const on = audio.toggleRadio(); notes.push(on ? 'Maré FM 88.7 — ' + audio.track : 'Rádio desligada.', 'info', 2500); }
      if (game.mode === 'foot') {
        movement.update(dt, input, rig.viewYaw, audio);
        for (const v of traffic.cars) { const d = Math.hypot(v.pos.x - movement.pos.x, v.pos.z - movement.pos.z); if (d < 1.7 && Math.abs(v.speed) > 4 && game._regen <= 0.01) { game.health -= Math.abs(v.speed) * 2.2; hud.damageFlash(); rig.addShake(0.5); audio.crash(0.4); movement.vel.x += (movement.pos.x - v.pos.x) * 4; movement.vel.z += (movement.pos.z - v.pos.z) * 4; game._regen = -1.2; } }
      } else {
        const v = game.playerCar;
        v.step({ throttle: input.throttle, brake: input.brake, steer: input.steer, handbrake: input.handbrake }, dt, world);
        for (const o of traffic.cars) { const dx = v.pos.x - o.pos.x, dz = v.pos.z - o.pos.z, dd = Math.hypot(dx, dz); if (dd < 3 && dd > 0.01) { const impact = Math.abs(v.speed - o.speed); const push = (3 - dd) / 2; v.pos.x += dx / dd * push; v.pos.z += dz / dd * push; o.pos.x -= dx / dd * push; o.pos.z -= dz / dd * push; v.speed *= 0.55; o.speed *= 0.55; if (impact > 8) { events.emit('crash', { x: v.pos.x, z: v.pos.z, intensity: impact / 30, vehicle: v }); o.health -= impact; } } }
        if (v.drift > 0.3 && Math.abs(v.speed) > 8) particles.emit(v.pos.x, 0.2, v.pos.z, 2, [0.5, 0.45, 0.4], 2, 1.2);
        audio.engine(v.rpm, input.throttle, true); audio.skid(v.drift);
        if (v.health <= 0) { notes.push('Carro destruído!', 'danger'); v.health = 1; game.health -= 30; hud.damageFlash(); }
      }
      game._regen += dt;
      if (game._regen > 8 && game.health < 100 && game.health > 0) game.health = Math.min(100, game.health + 2.5 * dt);
      if (game.health <= 0) game.die();
      const pp = game.playerPos();
      pickups.forEach(p => { if (!p.taken && Math.hypot(p.x - pp.x, p.z - pp.z) < 1.6) { p.taken = true; const val = 25 + Math.floor(city.rng() * 55); game.addMoney(val); audio.pickup(); notes.push(`+$${val} encontrado.`, 'ok', 2500); particles.emit(p.x, 0.6, p.z, 10, [0.24, 0.86, 0.52], 2, 3); } });
      if (game.onboard === 1 && game.marker && Math.hypot(pp.x - game.marker.x, pp.z - game.marker.z) < 7) { game.onboard = 2; game.applyOnboard(); game.addMoney(150); audio.reward(); hud.setObjective('Mirante alcançado. Neon Harbor é sua — explore os 8 distritos.', 12); notes.push('+$150 · Bônus de boas-vindas.', 'ok', 5000); }
      const threats = traffic.cars.map(v => ({ x: v.pos.x, z: v.pos.z, speed: Math.abs(v.speed) }));
      if (game.mode === 'car') threats.push({ x: game.playerCar.pos.x, z: game.playerCar.pos.z, speed: Math.abs(game.playerCar.speed), crime: Math.abs(game.playerCar.speed) > 12 });
      traffic.update(dt, game.mode === 'car' ? game.playerCar : null, game.mode === 'foot' ? movement.pos : null);
      peds.update(dt, threats, world, time.hour);
      police.update(dt);
      dyn.update(dt, pp, game);
      const spd = game.mode === 'car' ? Math.abs(game.playerCar.speed) : movement.speed;
      audio.wind(spd); audio.waves(clamp(1 - Math.abs(pp.x - 888) / 90, 0, 1));
      if (game.mode === 'foot') { audio.engine(0, 0, false); audio.skid(0); }
      game._autosave += dt; if (game._autosave > 30) { game._autosave = 0; game.saveNow(false); }
      if (beacon.visible) { const s = 1 + Math.sin(simT * 3) * 0.12; bCyl.scale.set(s, 1, s); bRing.rotation.z += dt; }
      particles.update(dt);
      input.endFrame();
    },
    dt => {
      if (game.state === 'title') {
        game._titleYaw += dt * 0.05;
        renderer.camera.position.set(Math.sin(game._titleYaw) * 260, 120, Math.cos(game._titleYaw) * 260);
        renderer.camera.lookAt(40, 18, 0);
        focus.set(0, 0, 0);
        dayNight.update(17.9, focus, dt);
        weather.update(dt, focus, 17.9, dayNight);
        city.update(simT + dt, dayNight.night, dt, dayNight.sunColor, weather.wet);
        streaming.update(focus);
        traffic.update(dt, null, null); peds.update(dt, [], world, 17.9);
        spawner.update(traffic.cars.concat(traffic.ring, boats), dayNight.night, simT);
      } else {
        const p = game.playerPos();
        focus.set(p.x, p.y, p.z);
        rig.update(dt, focus, game.mode, game.playerCar, input);
        dayNight.update(time.hour, focus, dt);
        weather.update(dt, focus, time.hour, dayNight);
        city.update(simT, dayNight.night, dt, dayNight.sunColor, weather.wet);
        streaming.update(focus);
        const all = traffic.cars.concat(traffic.ring, boats);
        if (game.playerCar && game.mode === 'car') all.push(game.playerCar);
        if (police.car) all.push(police.car);
        spawner.update(all, dayNight.night, simT);
        character.update(dt, game.mode === 'foot' ? { x: movement.pos.x, y: movement.pos.y, z: movement.pos.z, heading: movement.heading, speed: movement.speed, grounded: movement.grounded, swimming: movement.swimming } : { x: 0, y: -100, z: 0, heading: 0, speed: 0, grounded: true, swimming: false });
        pickups.forEach((pk, i) => { pd.position.set(pk.x, city.heightAt(pk.x, pk.z) + 0.5 + Math.sin(simT * 2 + pk.phase) * 0.12, pk.z); pd.rotation.set(0, simT * 2 + pk.phase, 0); pd.scale.setScalar(pk.taken ? 0.0001 : 1); pd.updateMatrix(); pMesh.setMatrixAt(i, pd.matrix); });
        pMesh.instanceMatrix.needsUpdate = true;
        if (game.state === 'playing') {
          if (game.mode === 'foot') { const near = (game.playerCar && Math.hypot(game.playerCar.pos.x - movement.pos.x, game.playerCar.pos.z - movement.pos.z) < 3.2) ? game.playerCar : traffic.nearest(movement.pos.x, movement.pos.z, 3.2); hud.prompt(near ? `<b>E</b> — Entrar no ${near.cat.name}` : null); }
          else hud.prompt(Math.abs(game.playerCar.speed) < 8 ? '<b>E</b> — Sair do veículo' : null);
        } else hud.prompt(null);
        hud.update(dt, { money: game.money, health: game.health, district: city.districtAt(p.x, p.z), clock: time.clock, temp: time.temperature, weather: weather.label, driving: game.mode === 'car', kmh: game.mode === 'car' ? game.playerCar.kmh : 0, drift: game.mode === 'car' ? game.playerCar.drift : 0, radioOn: audio.radioOn, track: audio.track, px: p.x, pz: p.z, yaw: rig.viewYaw, cars: traffic.cars, peds: peds.peds, marker: game.marker, icons: dyn.icons, fps: engine.fps, showFps: settings.get('showFps') });
        if (fullmap.open) fullmap.draw();
      }
      quality.tick(dt, engine.frameMs);
      renderer.render();
      debug.update(engine, renderer, `${traffic.cars.length} carros · ${peds.peds.length} peds · ${time.clock} · ${weather.label} · tier ${quality.tierName}`);
    }
  );
  bootMsg('Pronta para zarpar.'); bootFill(100); await nextFrame();
  document.getElementById('boot').style.transition = 'opacity .6s';
  document.getElementById('boot').style.opacity = '0';
  setTimeout(() => document.getElementById('boot').remove(), 700);
  document.getElementById('boot-error')?.remove();
  window.__NH_BOOTED = true;
  engine.start();
}
boot().catch(err => { console.error(err); document.getElementById('boot').hidden = true; const be = document.getElementById('boot-error'); be.hidden = false; be.querySelector('p').textContent = 'Erro na inicialização: ' + (err?.message || err); });