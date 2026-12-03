// Geometria compartilhada — módulo-folha, sem ciclos.
export const GRID = 20, CELL = 80, HALF = 800, ROAD = 16;
export const lineAt = i => -HALF + i * CELL;
export const LAYOUT = { GRID, CELL, HALF, ROAD, lineAt };
export const DIRS = [{ x: 0, z: 1 }, { x: 1, z: 0 }, { x: 0, z: -1 }, { x: -1, z: 0 }];
export const rightOf = d => ({ x: d.z, z: -d.x });
export const LANE = 3.5;
export const RING = 640, RING_Y = 7, RING_W = 14;
export function mulberry32(seed) {
    let a = seed >>> 0;
    return () => { a |= 0; a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}