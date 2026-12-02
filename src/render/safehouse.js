import { TILE } from '../config.js';
import { INK } from '../palette.js';
import { SHELL, shopRectAW } from '../interiors.js';

// PR 23: the baked floor plan of a safehouse, clipped to one ground tile (so a 2x2 penthouse bakes correctly across
// 4x4 page boundaries). Drawn under the extruded mass and revealed when the owner walks in (cutA -> 0.06). The look
// scales with the district: bare concrete in Harbor up to a marble penthouse Downtown. Pure canvas: no state, no RNG.
const fillRect = (g, r, color) => {
    g.fillStyle = color;
    g.fillRect(r.x0, r.y0, r.x1 - r.x0, r.y1 - r.y0);
};
const outline = (g, r) => {
    g.strokeStyle = INK;
    g.lineWidth = 1.5;
    g.strokeRect(r.x0, r.y0, r.x1 - r.x0, r.y1 - r.y0);
};

function drawFloor(g, h, ix) {
    const pal = h.pal;
    fillRect(g, ix, pal.floor);
    g.fillStyle = pal.floorAlt;
    if (h.style === 'bungalow') {
        // wooden planks running along the frontage
        for (let yy = ix.y0; yy < ix.y1; yy += 12) g.fillRect(ix.x0, yy, ix.x1 - ix.x0, 1.5);
        return;
    }
    const ch = h.style === 'penthouse' ? 24 : h.style === 'loft' ? 32 : 16;
    for (let yy = ix.y0; yy < ix.y1; yy += ch)
        for (let xx = ix.x0; xx < ix.x1; xx += ch)
            if (((((xx - ix.x0) / ch) | 0) + (((yy - ix.y0) / ch) | 0)) & 1) g.fillRect(xx, yy, ch, ch);
}

function drawFurniture(g, h, f) {
    const pal = h.pal;
    const r = shopRectAW(h, f.a0, f.d0, f.a1, f.d1);
    const w = r.x1 - r.x0;
    const hh = r.y1 - r.y0;
    if (f.kind === 'bed') {
        fillRect(g, r, pal.bed);
        // pillow band against the back wall (the far side from the door), blanket over the rest
        const back = shopRectAW(h, f.a0 + 3, f.d1 - 11, f.a1 - 3, f.d1 - 3);
        fillRect(g, back, '#f2efe6');
        g.fillStyle = 'rgba(20, 19, 15, 0.22)';
        g.fillRect(r.x0 + 2, r.y0 + hh * 0.45, w - 4, hh * 0.5);
    } else if (f.kind === 'couch') {
        fillRect(g, r, pal.couch);
        g.fillStyle = 'rgba(255, 255, 255, 0.16)';
        g.fillRect(r.x0 + 2, r.y0 + 2, w - 4, Math.max(2, hh * 0.35));
    } else if (f.kind === 'table') {
        fillRect(g, r, h.style === 'penthouse' ? '#a9d2e0' : '#8a5a2b');
        g.fillStyle = 'rgba(255, 255, 255, 0.28)';
        g.fillRect(r.x0 + 2, r.y0 + 2, w - 4, 3);
    } else {
        fillRect(g, r, pal.accent);
        g.fillStyle = 'rgba(20, 19, 15, 0.3)';
        g.fillRect(r.x0 + 1, r.y1 - 3, w - 2, 2);
    }
    outline(g, r);
}

export function drawSafehouseFloor(g, h, tx, ty) {
    g.save();
    g.beginPath();
    g.rect(tx * TILE, ty * TILE, TILE, TILE);
    g.clip();
    const pal = h.pal;
    fillRect(g, h.rect, pal.shell);
    const ix = shopRectAW(h, SHELL, SHELL, h.L - SHELL, h.D - SHELL);
    drawFloor(g, h, ix);

    if (pal.rug) {
        // a rug under the living area (flooring only: walkable)
        const rug = shopRectAW(h, h.L * 0.28, h.D * 0.3, h.L * 0.72, h.D * 0.62);
        g.globalAlpha = 0.85;
        fillRect(g, rug, pal.rug);
        g.globalAlpha = 1;
        g.strokeStyle = pal.accent;
        g.lineWidth = 2;
        g.strokeRect(rug.x0 + 3, rug.y0 + 3, rug.x1 - rug.x0 - 6, rug.y1 - rug.y0 - 6);
    }
    for (const f of h.furniture) drawFurniture(g, h, f);

    // Front band: the pedestrian door (open for its owner, steel otherwise) and a roll-up garage door per slot.
    const dr = shopRectAW(h, h.door.a0, 0, h.door.a1, SHELL);
    if (h.owned && h.doorOpen) fillRect(g, dr, pal.floorAlt);
    else {
        fillRect(g, dr, '#3a3d43');
        g.fillStyle = 'rgba(20, 19, 15, 0.45)';
        for (let y = dr.y0 + 2; y < dr.y1 - 1; y += 4) g.fillRect(dr.x0 + 1, y, dr.x1 - dr.x0 - 2, 1.5);
    }
    for (const st of h.stalls) {
        const a0 = Math.max(h.door.a1 + 6, st.a - 20);
        const a1 = Math.min(h.L - SHELL, st.a + 20);
        const gd = shopRectAW(h, a0, 0, a1, SHELL);
        fillRect(g, gd, h.owned ? '#9aa3ad' : '#5a5e66');
        g.fillStyle = 'rgba(20, 19, 15, 0.4)';
        for (let y = gd.y0 + 2; y < gd.y1 - 1; y += 3) g.fillRect(gd.x0 + 1, y, gd.x1 - gd.x0 - 2, 1);
        const rec = h.garage[st.slot];
        if (rec) {
            // a stored car shows as its paint on the door's lintel
            g.fillStyle = rec.color;
            g.fillRect(gd.x0 + 2, gd.y0 + 1, gd.x1 - gd.x0 - 4, 2.5);
        }
        outline(g, gd);
    }
    // curtained window between the door and the first garage door, when the frontage is wide enough
    const first = h.stalls[0];
    const wa0 = h.door.a1 + 10;
    if (first && first.a - 20 - wa0 > 24) {
        const wr = shopRectAW(h, wa0, 3, wa0 + 22, SHELL - 3);
        fillRect(g, wr, pal.accent);
        outline(g, wr);
    }

    // doormat outside: "for sale" red until bought, then the district neon
    const mat = shopRectAW(h, h.door.a0, -16, h.door.a1, 0);
    g.fillStyle = 'rgba(20, 19, 15, 0.35)';
    g.fillRect(mat.x0 - 1, mat.y0 - 1, mat.x1 - mat.x0 + 2, mat.y1 - mat.y0 + 2);
    g.globalAlpha = 0.6;
    g.fillStyle = h.owned ? pal.neon : '#d23a2a';
    g.fillRect(mat.x0, mat.y0, mat.x1 - mat.x0, mat.y1 - mat.y0);
    g.globalAlpha = 1;
    if (!h.owned) {
        g.fillStyle = '#ffffff';
        g.font = '900 8px "Archivo", sans-serif';
        g.textAlign = 'center';
        g.textBaseline = 'middle';
        g.fillText('SALE', (mat.x0 + mat.x1) / 2, (mat.y0 + mat.y1) / 2 + 0.5);
    }
    g.restore();
}
