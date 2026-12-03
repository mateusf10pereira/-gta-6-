// Relógio do mundo: 24 h do jogo = 24 min reais (1 s real = 1 min do jogo).
export class WorldTime {
  constructor(hour = 17.1) { this.hour = hour; this.day = 1; this.scale = 1 / 60; }
  update(dt) {
    this.hour += dt * this.scale * 60 / 60; // dt(s) * (24h/1440s)
    if (this.hour >= 24) { this.hour -= 24; this.day++; }
  }
  get clock() {
    const h = Math.floor(this.hour), m = Math.floor((this.hour - h) * 60);
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
  }
  get temperature() { return Math.round(24 + 6 * Math.sin((this.hour - 9) / 24 * Math.PI * 2)); }
  set(h) { this.hour = ((h % 24) + 24) % 24; }
}