import { Filter, Rectangle, defaultFilterVert } from 'pixi.js';
import { BLAST_CAP, BLAST_LIFE, blasts } from '../sim/blasts.js';
import { view } from '../state.js';

// Explosion shockwave: one GLSL ES 3.0 filter on the whole scene (world, buildings, light, rain; not the HUD) that
// pushes pixels outward along an expanding ring. Up to BLAST_CAP waves at once, driven by the sim's blast ring, no
// allocation per frame. The filter is attached only while a wave is alive, so there is no cost otherwise.
const FRAG = `
in vec2 vTextureCoord;
out vec4 finalColor;
uniform sampler2D uTexture;
uniform highp vec4 uInputSize;
uniform highp vec4 uOutputFrame;
uniform highp vec4 uInputClamp;
uniform vec4 uWaves[${BLAST_CAP}]; // x, y (0..1 over the view), ring radius (in view heights), strength (view heights)
uniform float uAspect;

void main() {
    highp vec2 local = vTextureCoord * uInputSize.xy / uOutputFrame.zw;
    highp vec2 shift = vec2(0.0);
    for (int i = 0; i < ${BLAST_CAP}; i++) {
        vec4 w = uWaves[i];
        if (w.w <= 0.0) continue;
        vec2 d = (local - w.xy) * vec2(uAspect, 1.0);
        float r = length(d);
        float band = 1.0 - smoothstep(0.0, 0.045, abs(r - w.z));
        shift += (d / max(r, 1e-4)) * band * w.w * vec2(1.0 / uAspect, 1.0);
    }
    vec2 uv = vTextureCoord - shift * uOutputFrame.zw / uInputSize.xy;
    finalColor = texture(uTexture, clamp(uv, uInputClamp.xy, uInputClamp.zw));
}`;

export class Shockwave {
    constructor(sceneRoot) {
        this.root = sceneRoot;
        this.filter = Filter.from({
            gl: { vertex: defaultFilterVert, fragment: FRAG },
            resources: {
                shock: {
                    uWaves: { value: new Float32Array(BLAST_CAP * 4), type: 'vec4<f32>', size: BLAST_CAP },
                    uAspect: { value: 1, type: 'f32' }
                }
            },
            resolution: 'inherit', // this filter only: crisp at 1.5x without touching Filter.defaultOptions
            antialias: 'off'
        });
        this.on = false;
        this.root.filterArea = new Rectangle(0, 0, view.w, view.h);
    }
    resize(w, h) {
        this.root.filterArea.width = w;
        this.root.filterArea.height = h;
    }
    // `world`: the camera container, to turn blast positions into view coordinates
    update(world) {
        const u = this.filter.resources.shock.uniforms;
        const waves = u.uWaves;
        let alive = 0;
        const zoom = world.scale.x;
        for (let i = 0; i < BLAST_CAP; i++) {
            const age = blasts.age(i);
            const o = i * 4;
            if (age < 0) {
                waves[o + 3] = 0;
                continue;
            }
            alive++;
            const f = age / BLAST_LIFE;
            const sx = world.x + (blasts.x[i] - world.pivot.x) * zoom;
            const sy = world.y + (blasts.y[i] - world.pivot.y) * zoom;
            const reach = blasts.radius[i] * 3.2 * zoom; // screen px the ring travels over its life
            waves[o] = sx / view.w;
            waves[o + 1] = sy / view.h;
            waves[o + 2] = (reach * (1 - (1 - f) * (1 - f))) / view.h; // fast out, slowing down
            waves[o + 3] = 0.016 * blasts.power[i] * (1 - f) * Math.min(1, reach / 160);
        }
        u.uAspect = view.w / view.h;
        const want = alive > 0;
        if (want !== this.on) {
            this.on = want;
            this.root.filters = want ? [this.filter] : null;
        }
    }
}
