import { Container, Sprite } from 'pixi.js';
import { BARGE_L, BARGE_W, CONTAINER_DY, CONTAINER_L, CONTAINER_W, TILE } from '../config.js';
import { drawBridgeDeck, overlayTiles } from '../render-river.js';
import { isOnScreen } from '../city.js';
import { HAZARD, INK, WATER } from '../palette.js';
import { BARGE_SPEED, BRIDGES, barge } from '../sim/barge.js';
import { RIVER } from '../river.js';
import { worldClock } from '../sim/worldclock.js';
import { canvasTexture, drawRegion, makeCanvas } from './bake.js';

// --- RIVER BARGE & BASCULE BRIDGES, PIXEL-ART VIEW (PR 16) ---
// Every texture is baked once at boot; a frame only moves sprites and swaps two beacon frames. Nothing here touches
// the ground pages, so a lifting leaf never costs a re-bake. Pixi v8 leaf rules: one transform per moving group,
// pre-created children only, no per-frame add/remove, no filters.
const STEEL = '#8f9aa6';
const STEEL_HI = '#c3ccd5';
const DECK = '#55606a';
const HULL = '#3a4149';
const CONTAINERS = ['#b8412a', '#2b5a8a', '#c98a1f'];

// One sprite texture per rectangle, baked with the same Canvas routines the ground pages use
function bake(w, h, fn) {
    const c = makeCanvas(w, h);
    drawRegion(c, 0, 0, 1, fn);
    return canvasTexture(c, false);
}

// The flat cargo deck: hazard coaming, plank lines, a container stack at each end, mooring bitts, a stencil
function hullTexture(w, h) {
    return bake(w, h, (g) => {
        g.fillStyle = HULL;
        g.fillRect(0, 0, w, h);
        g.fillStyle = DECK;
        g.fillRect(4, 6, w - 8, h - 12);
        g.fillStyle = 'rgba(20, 19, 15, 0.22)';
        for (let y = 10; y < h - 8; y += 9) g.fillRect(5, y, w - 10, 1);
        // hazard coaming down both long sides and across both ends
        for (let i = 0, y = 6; y < h - 6; y += 12, i++) {
            g.fillStyle = i & 1 ? INK : HAZARD;
            g.fillRect(0, y, 4, 12);
            g.fillRect(w - 4, y, 4, 12);
        }
        for (let i = 0, x = 4; x < w - 4; x += 12, i++) {
            g.fillStyle = i & 1 ? INK : HAZARD;
            g.fillRect(x, 0, 12, 4);
            g.fillRect(x, h - 4, 12, 4);
        }
        // Two SOLID shipping containers fore and aft on the centreline (roofs ride at CONTAINER_Z in sim/barge.js);
        // the central 164 x 116 px Ro-Ro bay stays wide open for boarding, turning and bridge-jump landings.
        const box3d = (cx, cy, bw, bh, col) => {
            const x = cx - bw / 2;
            const y = cy - bh / 2;
            g.fillStyle = INK;
            g.fillRect(x - 1, y - 1, bw + 2, bh + 2);
            g.fillStyle = 'rgba(20, 19, 15, 0.45)'; // south side extrusion: reads as a raised box
            g.fillRect(x, y + 3, bw, bh);
            g.fillStyle = col;
            g.fillRect(x, y, bw, bh - 3);
            g.fillStyle = 'rgba(255, 255, 255, 0.18)'; // lit roof edge
            g.fillRect(x, y, bw, 3);
            g.fillStyle = 'rgba(20, 19, 15, 0.30)';
            for (let k = 9; k < bh - 5; k += 7) g.fillRect(x + 2, y + k, bw - 4, 1);
            g.fillStyle = 'rgba(20, 19, 15, 0.35)'; // corrugated end caps
            g.fillRect(x, y, 3, bh - 3);
            g.fillRect(x + bw - 3, y, 3, bh - 3);
        };
        box3d(w / 2, h / 2 - CONTAINER_DY, CONTAINER_W, CONTAINER_L, CONTAINERS[0]);
        box3d(w / 2, h / 2 + CONTAINER_DY, CONTAINER_W, CONTAINER_L, CONTAINERS[1]);
        // mooring bitts
        g.fillStyle = INK;
        for (const [bx, by] of [
            [7, 66],
            [w - 15, 66],
            [7, h - 76],
            [w - 15, h - 76]
        ])
            g.fillRect(bx, by, 8, 8);
        g.fillStyle = STEEL_HI;
        for (const [bx, by] of [
            [8, 67],
            [w - 14, 67],
            [8, h - 75],
            [w - 14, h - 75]
        ])
            g.fillRect(bx, by, 6, 3);
        // deck stencil in the parking bay
        g.fillStyle = 'rgba(236, 230, 210, 0.45)';
        g.font = '700 13px "Barlow Condensed", sans-serif';
        g.textAlign = 'center';
        g.fillText('RO-RO', w / 2, h / 2 + 4);
        g.fillStyle = 'rgba(236, 230, 210, 0.25)';
        g.fillRect(10, h / 2 - 18, w - 20, 1);
        g.fillRect(10, h / 2 + 20, w - 20, 1);
    });
}

// A bascule leaf: the plate tilts up from its bank hinge. `west` mirrors the hazard chevrons and the hinge band.
function leafTexture(west) {
    const T = TILE;
    return bake(T, T, (g) => {
        g.fillStyle = HAZARD;
        g.fillRect(0, 0, T, T);
        g.save();
        g.beginPath();
        g.rect(0, 0, T, T);
        g.clip();
        g.strokeStyle = INK;
        g.lineWidth = 14;
        g.beginPath();
        const dir = west ? 1 : -1;
        for (let a = -40; a < T + 40; a += 30) {
            const x0 = west ? a : T - a;
            g.moveTo(x0, 0);
            g.lineTo(x0 + dir * 36, T / 2);
            g.lineTo(x0, T);
        }
        g.stroke();
        g.restore();
        // the raised underside reads as a gradient: dark at the hinge, bright at the lip
        const grad = g.createLinearGradient(west ? 0 : T, 0, west ? T : 0, 0);
        grad.addColorStop(0, 'rgba(20, 19, 15, 0.45)');
        grad.addColorStop(1, 'rgba(255, 255, 255, 0.16)');
        g.fillStyle = grad;
        g.fillRect(0, 0, T, T);
        // hinge band on the bank side
        g.fillStyle = INK;
        g.fillRect(west ? 0 : T - 6, 0, 6, T);
        g.fillStyle = STEEL;
        g.fillRect(west ? 3 : T - 6, 0, 3, T);
        // deck guardrails baked into the leaf so they foreshorten WITH the leaf (the separate centre rail band hides)
        g.fillStyle = INK;
        g.fillRect(0, 0, T, 8);
        g.fillRect(0, T - 8, T, 8);
        g.fillStyle = STEEL;
        g.fillRect(0, 1, T, 6);
        g.fillRect(0, T - 7, T, 6);
        g.fillStyle = STEEL_HI;
        g.fillRect(0, 1, T, 2);
        g.fillRect(0, T - 7, T, 2);
        g.fillStyle = INK;
        for (let k = 6; k < T - 2; k += 36) {
            g.fillRect(k, 2, 4, 4);
            g.fillRect(k, T - 6, 4, 4);
        }
    });
}

// The open span between the leaves: a 288 px strip of river water (the channel 3960..4248) with the deck edges
function voidTexture() {
    const T = TILE;
    const W = 2 * T;
    return bake(W, T, (g) => {
        g.fillStyle = WATER;
        g.fillRect(0, 0, W, T);
        g.fillStyle = 'rgba(16, 96, 112, 0.30)';
        g.fillRect(0, 0, W, T);
        g.fillStyle = 'rgba(236, 244, 240, 0.10)';
        for (let k = 0; k < 6; k++) g.fillRect(0, 18 + k * 18, W, 2);
        g.fillStyle = INK;
        g.fillRect(0, 0, W, 7);
        g.fillRect(0, T - 7, W, 7);
        g.fillStyle = STEEL;
        g.fillRect(0, 2, W, 3);
        g.fillRect(0, T - 5, W, 3);
    });
}

// A whole 3-tile span of steel guardrail (the deck layer, above the cars that pass under it)
function railTexture(w) {
    return bake(w, 8, (g) => {
        g.fillStyle = 'rgba(0, 0, 0, 0.22)';
        g.fillRect(0, 6, w, 3);
        g.fillStyle = INK;
        g.fillRect(0, 0, w, 8);
        g.fillStyle = STEEL;
        g.fillRect(0, 1, w, 6);
        g.fillStyle = STEEL_HI;
        g.fillRect(0, 1, w, 2);
        g.fillStyle = INK;
        for (let k = 6; k < w; k += 36) g.fillRect(k, 2, 4, 4);
    });
}

// Two frames of the warning beacon so the flash is a texture swap, never a Graphics rebuild
function beaconTexture(lit) {
    return bake(10, 10, (g) => {
        if (lit) {
            g.fillStyle = 'rgba(255, 176, 0, 0.35)';
            g.fillRect(-6, -6, 22, 22);
        }
        g.fillStyle = INK;
        g.fillRect(0, 0, 10, 10);
        g.fillStyle = lit ? HAZARD : '#5a3a00';
        g.fillRect(2, 2, 6, 6);
    });
}

// Foam crescent behind the stern
function wakeTexture() {
    return bake(36, 18, (g) => {
        g.fillStyle = 'rgba(242, 248, 246, 0.55)';
        g.beginPath();
        g.ellipse(18, 9, 16, 7, 0, 0, Math.PI * 2);
        g.fill();
        g.fillStyle = 'rgba(242, 248, 246, 0.35)';
        g.beginPath();
        g.ellipse(18, 9, 10, 4, 0, 0, Math.PI * 2);
        g.fill();
    });
}

// --- FIXED SPANS (high-clearance overpasses): the barge sails UNDER them ---
// Every non-bascule deck row is grouped into contiguous spans (the Beltway's three-lane crossings are one span each).
// The ground pages already paint the deck, but the hull sprite sits above the ground layer, so each span also gets a
// baked "cover" of the same deck art drawn ABOVE the hull (and the cars and walkers riding it) and BELOW everything else
// on the street. Water < hull < riders < cover < deck traffic < rails (layers.deck).
const COVER_RES = 0.75; // the ground pages' canvas-px-per-world-px, so the swap is seamless
const SHADE_H = 34; // dark band cast south of a span, as in render-river.drawWaterDecor
function fixedSpans() {
    const rows = [...RIVER.fixed, ...RIVER.passRows].sort((a, b) => a - b);
    const spans = [];
    for (const r of rows) {
        const last = spans[spans.length - 1];
        if (last && last.r1 === r - 1) last.r1 = r;
        else spans.push({ r0: r, r1: r });
    }
    return spans;
}

function coverTexture(span) {
    const x0 = RIVER.x0 * TILE;
    const y0 = span.r0 * TILE;
    const c = makeCanvas((SPAN_W_PX() * COVER_RES) | 0, (span.r1 - span.r0 + 1) * TILE * COVER_RES);
    const saved = overlayTiles.splice(0); // drawBridgeDeck queues rail tiles for the ground pages: not ours
    drawRegion(c, x0, y0, COVER_RES, (g) => {
        for (let ty = span.r0; ty <= span.r1; ty++)
            for (let tx = RIVER.x0; tx <= RIVER.x1; tx++) drawBridgeDeck(g, tx, ty, tx * TILE, ty * TILE);
    });
    overlayTiles.length = 0;
    overlayTiles.push(...saved);
    return canvasTexture(c, true);
}

function shadeTexture() {
    const w = SPAN_W_PX();
    return bake(w, SHADE_H + 14, (g) => {
        g.fillStyle = 'rgba(8, 28, 48, 0.30)';
        g.fillRect(0, 0, w, SHADE_H);
        g.fillStyle = 'rgba(8, 28, 48, 0.16)';
        g.fillRect(0, SHADE_H, w, 14);
    });
}

function SPAN_W_PX() {
    return (RIVER.x1 - RIVER.x0 + 1) * TILE;
}

const SPAN_W = (RIVER.x1 - RIVER.x0 + 1) * TILE; // the channel's fixed deck rails only; hidden while a leaf is up
const RAIL_H = 8;
const HINGE_W = RIVER.hingeW; // west leaf hinge (the outer APPROACH_LEN px is fixed approach deck)
const HINGE_E = RIVER.hingeE; // east leaf hinge

export class RiverFx {
    // `layers.street` must be empty of walkers / cars when this runs: the barge draws under them
    constructor(layers) {
        this.base = layers.street.addChild(new Container({ label: 'riverBase' }));
        this.root = layers.street.addChild(new Container({ label: 'barge' }));
        // cars riding the hull draw here (above the hull, below the span covers) so an overpass hides them too
        this.riders = {
            shadows: layers.street.addChild(new Container({ label: 'bargeRiderShadows' })),
            bodies: layers.street.addChild(new Container({ label: 'bargeRiders' }))
        };
        this.over = layers.street.addChild(new Container({ label: 'overpassCovers' }));
        this.deck = layers.deck.addChild(new Container({ label: 'bridgeFx' }));

        // --- the hull and its furniture ---
        this.hull = new Sprite(hullTexture(BARGE_W, BARGE_L));
        this.hull.anchor.set(0.5);
        this.root.addChild(this.hull);
        const wakeTex = wakeTexture();
        this.wake = [];
        for (let i = 0; i < 3; i++) {
            const sp = new Sprite(wakeTex);
            sp.anchor.set(0.5);
            sp.alpha = 0;
            this.root.addChild(sp);
            this.wake.push(sp);
        }
        this.navR = this.root.addChild(new Sprite(beaconTexture(true)));
        this.navG = this.root.addChild(new Sprite(beaconTexture(true)));
        for (const sp of [this.navR, this.navG]) {
            sp.anchor.set(0.5);
            sp.blendMode = 'add';
            sp.scale.set(0.7);
            sp.alpha = 0;
        }
        this.navR.tint = 0xff3a2a;
        this.navG.tint = 0x36e07a;

        // --- fixed spans: a shadow band south of the span and the deck cover, both shown only while the hull is near ---
        const shade = shadeTexture();
        this.spans = fixedSpans().map((s) => {
            const y0 = s.r0 * TILE;
            const y1 = (s.r1 + 1) * TILE;
            const sh = new Sprite(shade);
            sh.position.set(RIVER.x0 * TILE, y1);
            sh.visible = false;
            this.over.addChild(sh);
            const cover = new Sprite(coverTexture(s));
            cover.scale.set(1 / COVER_RES);
            cover.position.set(RIVER.x0 * TILE, y0);
            cover.visible = false;
            this.over.addChild(cover);
            return { y0, y1, sh, cover };
        });

        // --- per bridge: one water quad over the channel (3960..4248), two deck rail bands and the two leaves ---
        this.voidTex = voidTexture();
        this.railTex = railTexture(SPAN_W);
        const leafW = leafTexture(true);
        const leafE = leafTexture(false);
        this.beaconOn = beaconTexture(true);
        this.beaconOff = beaconTexture(false);
        this.bridges = RIVER.bridges.map((row) => {
            const b = { row }; // initPixi builds before buildCity(): use the static rows, BRIDGES is still empty
            const quad = new Sprite(this.voidTex);
            quad.position.set(HINGE_W, b.row * TILE); // 288 px open-water channel
            quad.visible = false;
            this.base.addChild(quad);
            const rails = [0, 1].map((k) => {
                const sp = new Sprite(this.railTex);
                sp.position.set(RIVER.x0 * TILE, b.row * TILE + (k ? TILE - RAIL_H : 0));
                this.deck.addChild(sp);
                return sp;
            });
            // The leaves live on `layers.street` (below walkers / car shadows / car bodies, above the void water),
            // NOT on `layers.deck`: a deck leaf would draw over any grounded car sitting on it (invisible until close).
            const west = new Sprite(leafW);
            west.anchor.set(0, 0);
            west.position.set(HINGE_W, b.row * TILE);
            west.visible = false;
            this.base.addChild(west);
            const east = new Sprite(leafE);
            east.anchor.set(1, 0);
            east.position.set(HINGE_E, b.row * TILE);
            east.visible = false;
            this.base.addChild(east);
            const beacons = [];
            for (const [bx, by] of [
                [HINGE_W + 8, b.row * TILE + 9],
                [HINGE_E - 8, b.row * TILE + 9],
                [HINGE_W + 8, (b.row + 1) * TILE - 9],
                [HINGE_E - 8, (b.row + 1) * TILE - 9]
            ]) {
                const sp = new Sprite(this.beaconOff);
                sp.anchor.set(0.5);
                sp.position.set(bx, by);
                sp.visible = false;
                this.deck.addChild(sp);
                beacons.push(sp);
            }
            return { row: b.row, quad, rails, west, east, beacons, y: (b.row + 0.5) * TILE };
        });
    }

    // True when a world point lies on a fixed span's deck footprint (a rider there is under the overpass)
    underSpan(wx, wy) {
        if (wx < RIVER.x0 * TILE || wx > (RIVER.x1 + 1) * TILE) return false;
        for (const s of this.spans) if (wy >= s.y0 && wy < s.y1) return true;
        return false;
    }

    update(nowSec) {
        const b = barge;
        for (const s of this.spans) {
            // the hull (380 px long) reaches into the band, or into the shadow strip just south of it
            const hit = Math.abs(b.y - (s.y0 + s.y1) / 2) < BARGE_L / 2 + (s.y1 - s.y0) / 2 + SHADE_H + 14;
            s.cover.visible = s.sh.visible = hit && isOnScreen(RIVER.center, (s.y0 + s.y1) / 2, 460 + BARGE_L);
        }
        const dir = b.dir || 1;
        const moving = b.speed / BARGE_SPEED;
        this.root.position.set(b.x, b.y);
        this.root.visible = isOnScreen(b.x, b.y, 420);
        for (let i = 0; i < 3; i++) {
            const sp = this.wake[i];
            sp.position.set((i - 1) * 6, -dir * (150 + i * 24));
            sp.alpha = moving > 0.05 ? 0.32 * moving * (1 - i * 0.28) : 0;
        }
        // deckhands' navigation lights only at night
        const glow = worldClock.glow01;
        this.navR.visible = this.navG.visible = glow > 0.02;
        if (glow > 0.02) {
            const pulse = 0.55 + 0.45 * Math.sin(nowSec * 2.2);
            this.navR.alpha = glow * pulse;
            this.navG.alpha = glow * pulse;
            this.navR.position.set(-52, 0);
            this.navG.position.set(52, 0);
        }

        const flash = Math.floor(nowSec * 2.5) % 2 === 0;
        for (let i = 0; i < this.bridges.length; i++) {
            const g = this.bridges[i];
            const bd = BRIDGES[i];
            if (!bd) continue; // initBarge() has not filled BRIDGES yet: the sprite is built from the static rows
            const u = bd.lift01;
            const near = isOnScreen(RIVER.center, g.y, 460);
            const open = near && u > 0.02;
            // The instant a leaf starts to rise the whole-span centre rail band is hidden; the leaves carry their own
            // rails (baked into the texture), so the water channel between the open leaves is 100% clear.
            g.quad.visible = open;
            g.rails[0].visible = g.rails[1].visible = near && !open;
            g.west.visible = g.east.visible = open;
            if (open) {
                // foreshorten each leaf toward its hinge: the lip rises out of frame (matches river.surfaceAt)
                g.west.scale.set(1 - 0.62 * u, 1);
                g.east.scale.set(1 - 0.62 * u, 1);
            }
            const warn = near && bd.phase !== 0; // 0 = CLOSED
            for (const sp of g.beacons) {
                sp.visible = warn;
                if (warn) sp.texture = flash ? this.beaconOn : this.beaconOff;
            }
        }
    }
}
