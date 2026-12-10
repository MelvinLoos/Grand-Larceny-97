import { TILE } from '../config.js';

// World-rule scars on the baked ground (src/sim/consequences/patches.js worldOverlay). Drawn in world coordinates over the
// tile's own ground art; deterministic (no random), so a re-bake of the page looks the same.
const hash = (n) => ((Math.imul(n ^ (n >>> 15), 0x2c1b3c6d) >>> 0) % 1000) / 1000;

export function drawScar(g, kind, x, y) {
    const seed = (x / TILE) * 131 + (y / TILE) * 977;
    if (kind === 'scorch') {
        g.fillStyle = 'rgba(24, 20, 18, 0.72)';
        g.beginPath();
        g.ellipse(x + TILE / 2, y + TILE / 2, TILE * 0.46, TILE * 0.4, hash(seed) * 3, 0, Math.PI * 2);
        g.fill();
        g.fillStyle = 'rgba(70, 56, 46, 0.5)';
        for (let i = 0; i < 9; i++) g.fillRect(x + hash(seed + i) * TILE, y + hash(seed + 40 + i) * TILE, 9, 6);
    } else if (kind === 'rubble') {
        g.fillStyle = 'rgba(140, 108, 84, 0.85)';
        g.fillRect(x, y, TILE, TILE);
        for (let i = 0; i < 24; i++) {
            g.fillStyle = hash(seed + i) > 0.5 ? '#a58968' : '#6e5a48';
            g.fillRect(
                x + hash(seed + 7 * i) * (TILE - 10),
                y + hash(seed + 11 * i) * (TILE - 10),
                6 + hash(i) * 10,
                5 + hash(i + 3) * 8
            );
        }
    } else if (kind === 'tape') {
        g.save();
        g.strokeStyle = '#ffd400';
        g.lineWidth = 6;
        g.setLineDash([14, 10]);
        g.strokeRect(x + 6, y + 6, TILE - 12, TILE - 12);
        g.restore();
    } else if (kind === 'hoarding') {
        g.fillStyle = 'rgba(96, 104, 112, 0.55)';
        g.fillRect(x, y, TILE, TILE);
        g.fillStyle = '#ffb02e';
        for (let k = 0; k < TILE; k += 24) g.fillRect(x + k, y, 10, 8);
    }
}
