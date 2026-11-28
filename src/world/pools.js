import { colorId } from './colors.js';

// Render-only pools: particles and floating texts as fixed typed arrays instead of an array of ever-new objects.
// Spawning writes into the next free slot and updating compacts survivors in place (stable, so draw order is the
// spawn order, exactly like the old push / splice arrays). Neither pool is saved.
//
// Timers (life / maxLife) are Float64 so they count down bit-for-bit like the old JS numbers; positions are f32.

export const PF = { SQUARE: 1, RING: 2 }; // particle flags

const PCAP = 2048;
export const particles = {
    cap: PCAP,
    count: 0,
    x: new Float32Array(PCAP),
    y: new Float32Array(PCAP),
    vx: new Float32Array(PCAP),
    vy: new Float32Array(PCAP),
    size: new Float32Array(PCAP),
    grow: new Float32Array(PCAP), // ring particles: how far the radius expands over the life
    drag: new Float32Array(PCAP), // > 0: air drag + sideways flutter (leaves, droplets)
    amp: new Float32Array(PCAP),
    phase: new Float32Array(PCAP),
    life: new Float64Array(PCAP),
    maxLife: new Float64Array(PCAP),
    color: new Uint8Array(PCAP), // ColorTable id
    flags: new Uint8Array(PCAP),
    dropped: 0, // spawns refused because the pool was full (cosmetic: they are simply not drawn)

    // Returns the slot, or -1 when the pool is full
    spawn(x, y, vx, vy, size, color, life, maxLife = life, flags = 0, grow = 0, drag = 0, amp = 0, phase = 0) {
        const i = this.count;
        if (i >= PCAP) {
            this.dropped++;
            return -1;
        }
        this.x[i] = x;
        this.y[i] = y;
        this.vx[i] = vx;
        this.vy[i] = vy;
        this.size[i] = size;
        this.color[i] = colorId(color);
        this.life[i] = life;
        this.maxLife[i] = maxLife;
        this.flags[i] = flags;
        this.grow[i] = grow;
        this.drag[i] = drag;
        this.amp[i] = amp;
        this.phase[i] = phase;
        this.count = i + 1;
        return i;
    },

    update(dt) {
        let w = 0;
        for (let r = 0; r < this.count; r++) {
            let vx = this.vx[r];
            let vy = this.vy[r];
            let x = this.x[r];
            const drag = this.drag[r];
            const life0 = this.life[r];
            if (drag) {
                // Leaves: air drag + sideways flutter while settling
                const k = Math.max(0, 1 - drag * dt);
                vx *= k;
                vy *= k;
                x += Math.sin(life0 * 9 + this.phase[r]) * this.amp[r] * dt;
            }
            const life = life0 - dt;
            if (life <= 0) continue; // dead: not copied forward
            if (w !== r) this.copy(w, r);
            this.x[w] = x + vx * dt;
            this.y[w] = this.y[r] + vy * dt;
            this.vx[w] = vx;
            this.vy[w] = vy;
            this.life[w] = life;
            w++;
        }
        this.count = w;
    },

    copy(to, from) {
        this.size[to] = this.size[from];
        this.grow[to] = this.grow[from];
        this.drag[to] = this.drag[from];
        this.amp[to] = this.amp[from];
        this.phase[to] = this.phase[from];
        this.maxLife[to] = this.maxLife[from];
        this.color[to] = this.color[from];
        this.flags[to] = this.flags[from];
        this.y[to] = this.y[from];
    },

    clear() {
        this.count = 0;
        this.dropped = 0;
    }
};

const TCAP = 64;
export const texts = {
    cap: TCAP,
    count: 0,
    x: new Float32Array(TCAP),
    y: new Float32Array(TCAP),
    vy: new Float32Array(TCAP),
    scale: new Float32Array(TCAP),
    life: new Float64Array(TCAP),
    maxLife: new Float64Array(TCAP),
    color: new Uint8Array(TCAP),
    text: new Array(TCAP).fill(''),

    // A full pool drops its oldest text to make room, so the newest feedback always shows
    spawn(text, x, y, vy, life, maxLife, color, scale) {
        if (this.count === TCAP) this.removeAt(0);
        const i = this.count++;
        this.text[i] = text;
        this.x[i] = x;
        this.y[i] = y;
        this.vy[i] = vy;
        this.life[i] = life;
        this.maxLife[i] = maxLife;
        this.color[i] = colorId(color);
        this.scale[i] = scale;
        return i;
    },

    removeAt(i) {
        const n = this.count - 1;
        for (let k = i; k < n; k++) this.move(k, k + 1);
        this.text[n] = '';
        this.count = n;
    },

    move(to, from) {
        this.text[to] = this.text[from];
        this.x[to] = this.x[from];
        this.y[to] = this.y[from];
        this.vy[to] = this.vy[from];
        this.scale[to] = this.scale[from];
        this.life[to] = this.life[from];
        this.maxLife[to] = this.maxLife[from];
        this.color[to] = this.color[from];
    },

    update(dt) {
        let w = 0;
        for (let r = 0; r < this.count; r++) {
            const life = this.life[r] - dt;
            if (life <= 0) continue;
            if (w !== r) this.move(w, r);
            this.y[w] = this.y[w] + this.vy[w] * dt;
            this.life[w] = life;
            w++;
        }
        for (let k = w; k < this.count; k++) this.text[k] = '';
        this.count = w;
    },

    clear() {
        for (let k = 0; k < this.count; k++) this.text[k] = '';
        this.count = 0;
    }
};
