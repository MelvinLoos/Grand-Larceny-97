// The frame's light sources as parallel typed arrays, rebuilt every frame: no allocation, capped. Positions are world
// px. kind picks the sprite frame (0 radial, 1 cone along `angle`); `radius` is the world px reach.
export const LIGHT_CAP = 256;
export const KIND = { RADIAL: 0, CONE: 1 };

export class LightTable {
    constructor(cap = LIGHT_CAP) {
        this.cap = cap;
        this.count = 0;
        this.kind = new Uint8Array(cap);
        this.x = new Float32Array(cap);
        this.y = new Float32Array(cap);
        this.angle = new Float32Array(cap);
        this.radius = new Float32Array(cap);
        this.tint = new Uint32Array(cap);
        this.intensity = new Float32Array(cap);
    }
    clear() {
        this.count = 0;
    }
    // returns false when the table is full (the light is dropped)
    add(kind, x, y, angle, radius, tint, intensity) {
        const i = this.count;
        if (i >= this.cap) return false;
        this.kind[i] = kind;
        this.x[i] = x;
        this.y[i] = y;
        this.angle[i] = angle;
        this.radius[i] = radius;
        this.tint[i] = tint;
        this.intensity[i] = intensity;
        this.count++;
        return true;
    }
}
