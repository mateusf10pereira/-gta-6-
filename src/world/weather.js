import * as THREE from 'three';
import { events } from '../core/events.js';
import { districtAt } from './districts.js';
// Máquina de estados: limpo → chuva → tempestade → névoa, com wetness, raios e vento.
export class Weather {
  constructor(scene, tier) {
    this.state = 'clear'; this.wet = 0; this.fog = 0; this.wind = 0; this._timer = 40; this._flash = 0; this._next = 0;
    this.N = tier.rain;
    this.pos = new Float32Array(this.N * 3); this.vel = new Float32Array(this.N);
    for (let i = 0; i < this.N; i++) { this.pos[i * 3] = (Math.random() - 0.5) * 120; this.pos[i * 3 + 1] = Math.random() * 40; this.pos[i * 3 + 2] = (Math.random() - 0.5) * 120; this.vel[i] = 22 + Math.random() * 10; }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(this.pos, 3));
    this.mat = new THREE.PointsMaterial({ color: 0x9fc8e8, size: 0.12, transparent: true, opacity: 0, depthWrite: false });
    this.points = new THREE.Points(geo, this.mat); this.points.frustumCulled = false;
    scene.add(this.points);
    this.label = 'Céu limpo';
  }
  setTier(t) { /* contagem fixa no boot; opacidade escala com tier */ this._tierRain = t.rain; }
  force(s) { this.state = s; this._timer = 60; }
  update(dt, focus, hour, dayNight) {
    this._timer -= dt;
    if (this._timer <= 0) {
      const order = ['clear', 'rain', 'storm', 'fog', 'clear'];
      const i = order.indexOf(this.state);
      this.state = order[(i + 1) % order.length];
      this._timer = this.state === 'storm' ? 35 : 60 + Math.random() * 40;
      events.emit('weather', this.state);
    }
    const targetWet = this.state === 'rain' ? 0.7 : this.state === 'storm' ? 1 : 0;
    const targetFog = this.state === 'fog' ? 1 : this.state === 'storm' ? 0.4 : 0;
    this.wet += (targetWet - this.wet) * (1 - Math.exp(-0.3 * dt));
    this.fog += (targetFog - this.fog) * (1 - Math.exp(-0.3 * dt));
    this.wind = this.state === 'storm' ? 1 : this.state === 'rain' ? 0.4 : 0.1;
    const swamp = districtAt(focus.x, focus.z).id === 'pantano' ? 0.5 : 0;
    dayNight.scene.fog.near = 60 - this.fog * 40 - swamp * 30;
    dayNight.scene.fog.far = (520 - dayNight.night * 220) * (1 - this.fog * 0.6 - swamp * 0.4);
    // chuva segue o jogador
    const raining = this.state === 'rain' || this.state === 'storm';
    this.mat.opacity = raining ? 0.5 : 0;
    if (raining) {
      const arr = this.pos;
      for (let i = 0; i < this.N; i++) {
        arr[i * 3 + 1] -= this.vel[i] * dt;
        arr[i * 3] += this.wind * 6 * dt;
        if (arr[i * 3 + 1] < 0) { arr[i * 3 + 1] = 35 + Math.random() * 5; arr[i * 3] = (Math.random() - 0.5) * 120; arr[i * 3 + 2] = (Math.random() - 0.5) * 120; }
      }
      this.points.geometry.attributes.position.needsUpdate = true;
      this.points.position.set(focus.x, 0, focus.z);
    }
    // raios
    this._flash = Math.max(0, this._flash - dt * 6);
    if (this.state === 'storm') {
      this._next -= dt;
      if (this._next <= 0) { this._flash = 1; this._next = 3 + Math.random() * 6; events.emit('lightning'); }
    }
    dayNight.sun.intensity += this._flash * 3;
    this.label = this.state === 'clear' ? 'Céu limpo' : this.state === 'rain' ? 'Chuva' : this.state === 'storm' ? 'Tempestade' : 'Névoa';
  }
}