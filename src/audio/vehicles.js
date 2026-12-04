// --- PERSISTENT LOOPS: player engine, tire screech, doppler sirens, nearby traffic hum ---
// Nodes are built once at unlock; every frame only AudioParams are nudged with setTargetAtTime.
import { isRoadTileType, tileAtWorld } from '../city.js';
import { flatCount } from '../config.js';
import { camera, cars, player } from '../state.js';
import { clamp } from './core.js';

const SOUND_SPEED = 1800; // px/s, for doppler
const SIREN_RANGE = 1100;
const HUM_RANGE = 500;
const SHIFT_BAND = 0.02; // speed-ratio hysteresis so cruising on a shift point never yo-yos the pitch
const EXIT_MUFFLE = 0.3; // seconds the radio stays muffled after bailing out
const RADIO_OPEN = 5500;

// Siren voicings: wail (police), yelp (FBI), hi-lo two-tone (European ambulance), deep slow wail (fire engine)
const SIRENS = {
    wail: { type: 'square', base: 950, lfoType: 'triangle', rate: 0.33, near: 3.2, depth: 300 },
    yelp: { type: 'square', base: 1050, lfoType: 'triangle', rate: 4.2, near: 5.5, depth: 260 },
    hilo: { type: 'square', base: 800, lfoType: 'square', rate: 1.1, near: 1.1, depth: 170 },
    fire: { type: 'sawtooth', base: 560, lfoType: 'triangle', rate: 0.22, near: 0.5, depth: 200 }
};

// Warm, lowpassed voicings: triangle/sine bodies with a quiet octave harmonic so engines rumble
// under the mix instead of buzzing. c0 -> c1 is the lowpass cutoff from idle to full throttle.
const SEDAN = {
    t1: 'triangle',
    t2: 'sine',
    det: 0,
    r2: 2,
    g: [0.55, 0.15, 0.15],
    f0: 45,
    f1: 135,
    gears: 4,
    c0: 150,
    c1: 380,
    q: 1.2,
    lfo: 0,
    lfod: 0
};
// Diesel chug: the sine at f is the sub (a sub-octave would sit at an inaudible 14Hz)
const HEAVY = {
    t1: 'triangle',
    t2: 'sine',
    det: 0,
    r2: 1,
    g: [0.5, 0.45, 0],
    f0: 28,
    f1: 78,
    gears: 3,
    c0: 140,
    c1: 220,
    q: 1.4,
    lfo: 6,
    lfod: 0.55
};
const PROFILES = {
    sports: {
        t1: 'triangle',
        t2: 'sawtooth',
        det: 9,
        r2: 1,
        g: [0.55, 0.18, 0.25],
        f0: 52,
        f1: 185,
        gears: 4,
        c0: 180,
        c1: 620,
        q: 1.6,
        lfo: 0,
        lfod: 0
    },
    muscle: {
        t1: 'triangle',
        t2: 'sine',
        det: 0,
        r2: 2,
        g: [0.6, 0.12, 0.5],
        f0: 38,
        f1: 135,
        gears: 3,
        c0: 140,
        c1: 420,
        q: 2,
        lfo: 9,
        lfod: 0.35,
        wob: 2
    },
    sedan: SEDAN,
    taxi: SEDAN,
    police: SEDAN,
    truck: HEAVY,
    tank_hull: { ...HEAVY, lfo: 5, lfod: 0.6, tread: true },
    // PR 25: a high-revving four-cylinder, two heavies, and the trophy car shares the sports voice
    streetbike: {
        t1: 'sawtooth',
        t2: 'triangle',
        det: 14,
        r2: 2,
        g: [0.4, 0.2, 0.3],
        f0: 70,
        f1: 260,
        gears: 5,
        c0: 260,
        c1: 900,
        q: 1.8,
        lfo: 0,
        lfod: 0
    },
    armored_van: HEAVY,
    towtruck: { ...HEAVY, f1: 84 },
    unicorn: {
        t1: 'triangle',
        t2: 'sawtooth',
        det: 9,
        r2: 1,
        g: [0.55, 0.18, 0.25],
        f0: 56,
        f1: 200,
        gears: 5,
        c0: 200,
        c1: 700,
        q: 1.6,
        lfo: 0,
        lfod: 0
    }
};

export const loops = {
    buildLoops(ctx) {
        // Engine: 3 oscillators -> filter -> AM -> out
        const E = (this.eng = {});
        const osc = (type) => {
            const o = ctx.createOscillator();
            o.type = type;
            o.start();
            return o;
        };
        E.o = [osc('triangle'), osc('triangle'), osc('sine')];
        E.g = E.o.map((o) => {
            const g = ctx.createGain();
            g.gain.value = 0;
            o.connect(g);
            return g;
        });
        E.filter = ctx.createBiquadFilter();
        E.filter.type = 'lowpass';
        E.am = ctx.createGain();
        E.out = ctx.createGain();
        E.out.gain.value = 0;
        E.g.forEach((g) => g.connect(E.filter));
        E.filter.connect(E.am);
        E.am.connect(E.out);
        E.out.connect(this.engineGain);
        E.lfo = osc('triangle');
        E.lfoDepth = ctx.createGain();
        E.lfo.connect(E.lfoDepth);
        E.lfoDepth.connect(E.am.gain);
        // uneven pulse: a second LFO wobbles the first one's rate
        E.wob = osc('sine');
        E.wob.frequency.value = 7.3;
        E.wobDepth = ctx.createGain();
        E.wobDepth.gain.value = 0;
        E.wob.connect(E.wobDepth);
        E.wobDepth.connect(E.lfo.frequency);
        // Tank tread clatter
        E.tn = this.noiseSource();
        E.tn.start();
        const tf = ctx.createBiquadFilter();
        tf.type = 'bandpass';
        tf.frequency.value = 900;
        tf.Q.value = 2;
        E.tAm = ctx.createGain();
        E.tAm.gain.value = 0.5;
        E.tLfo = osc('square');
        E.tLfo.frequency.value = 4;
        const td = ctx.createGain();
        td.gain.value = 0.5;
        E.tLfo.connect(td);
        td.connect(E.tAm.gain);
        E.tg = ctx.createGain();
        E.tg.gain.value = 0;
        E.tn.connect(tf);
        tf.connect(E.tAm);
        E.tAm.connect(E.tg);
        E.tg.connect(this.engineGain);

        // Tire screech: resonant band-passed noise with a pitch wobble
        const S = (this.screech = {});
        S.src = this.noiseSource();
        S.src.start();
        S.bp = ctx.createBiquadFilter();
        S.bp.type = 'bandpass';
        S.bp.frequency.value = 1350;
        S.bp.Q.value = 9;
        S.lfo = osc('sine');
        S.lfo.frequency.value = 3.5;
        const sd = ctx.createGain();
        sd.gain.value = 120;
        S.sd = sd;
        S.lfo.connect(sd);
        sd.connect(S.bp.frequency);
        S.gain = ctx.createGain();
        S.gain.gain.value = 0;
        S.src.connect(S.bp);
        S.bp.connect(S.gain);
        S.gain.connect(this.engineGain);

        // Fire-engine water cannon: one persistent hiss loop, driven by whoever sprays this frame
        const H = (this.hose = {});
        H.src = this.noiseSource();
        H.src.start();
        H.bp = ctx.createBiquadFilter();
        H.bp.type = 'bandpass';
        H.bp.frequency.value = 2600;
        H.bp.Q.value = 0.6;
        H.gain = ctx.createGain();
        H.gain.gain.value = 0;
        H.pan = ctx.createStereoPanner();
        H.src.connect(H.bp);
        H.bp.connect(H.gain);
        H.gain.connect(H.pan);
        H.pan.connect(this.sfxGain);
        this._hoseAt = null;

        // Sirens (2 voices) and traffic hum (3 voices), each with its own panner
        const voice = (build) => {
            const g = ctx.createGain();
            g.gain.value = 0;
            const p = ctx.createStereoPanner();
            g.connect(p);
            p.connect(this.sfxGain);
            return { g, p, ...build(g) };
        };
        this.sirens = [0, 1].map(() =>
            voice((g) => {
                const o = osc('square');
                o.frequency.value = 950;
                const lp = ctx.createBiquadFilter();
                lp.frequency.value = 3000;
                o.connect(lp);
                lp.connect(g);
                const lfo = osc('triangle');
                lfo.frequency.value = 0.33;
                const d = ctx.createGain();
                d.gain.value = 300;
                lfo.connect(d);
                d.connect(o.frequency);
                return { o, lfo, d, mode: null };
            })
        );
        this.hums = [0, 1, 2].map(() =>
            voice((g) => {
                const o = osc('triangle');
                o.frequency.value = 50;
                const lp = ctx.createBiquadFilter();
                lp.frequency.value = 220;
                o.connect(lp);
                lp.connect(g);
                return { o };
            })
        );

        this.car = null;
        this.gear = 0;
        this.prof = SEDAN;
        this.exitAt = null;
        this._cands = [];
    },

    // Re-voice the engine for a vehicle class
    voiceEngine(car) {
        const P = (this.prof = PROFILES[car.spec.sprite] || SEDAN);
        const E = this.eng;
        E.o[0].type = P.t1;
        E.o[1].type = P.t2;
        E.o[1].detune.value = P.det;
        E.g.forEach((g, i) => (g.gain.value = P.g[i]));
        E.filter.Q.value = P.q;
        E.lfo.frequency.value = P.lfo || 1;
        E.lfoDepth.gain.value = (P.lfod || 0) / 2;
        E.am.gain.value = 1 - (P.lfod || 0) / 2;
        E.wobDepth.gain.value = P.wob || 0;
        this.gear = 0;
    },

    updateWorld() {
        const ctx = this.ctx;
        if (!ctx) return;
        // a sinking car is drowned out: engine and radio go with it
        const p =
            player.inCar && player.inCar.hp > 0 && player.deadTimer <= 0 && !(player.inCar.sink > 0)
                ? player.inCar
                : null;
        this.setListener(camera.x, camera.y, p ? p.vx : 0, p ? p.vy : 0);
        if (!this.gameActive) return;
        if (p !== this.car) this.carChanged(p);
        if (this.exitAt !== null && ctx.currentTime - this.exitAt >= EXIT_MUFFLE) {
            this.exitAt = null;
            this.setStation(null);
        }
        this.updateEngine(p);
        this.updateScreech(p);
        this.updateJoints(p);
        this.updateSirens();
        this.updateHums();
        this.updateHose();
        this.updateRain();
    },

    // Called every frame a fire cannon fires; the loop dies on its own a few frames later
    hoseAt(x, y) {
        this._hoseAt = { x, y, t: this.ctx ? this.ctx.currentTime : 0 };
    },

    updateHose() {
        const H = this.hose;
        const now = this.ctx.currentTime;
        const h = this._hoseAt;
        if (h && now - h.t < 0.12) {
            const s = this.spatialParams(h.x, h.y, 1000);
            H.pan.pan.setTargetAtTime(s.pan, now, 0.05);
            H.gain.gain.setTargetAtTime(0.16 * s.gain, now, 0.04);
        } else H.gain.gain.setTargetAtTime(0, now, 0.08);
    },

    carChanged(next) {
        const ctx = this.ctx;
        const now = ctx.currentTime;
        const prev = this.car;
        this.car = next;
        if (prev && !next) {
            this.eng.out.gain.setTargetAtTime(0, now, 0.08);
            this.eng.tg.gain.setTargetAtTime(0, now, 0.08);
            this.screech.gain.gain.setTargetAtTime(0, now, 0.05);
            if (prev.hp <= 0 || player.deadTimer > 0) this.setStation(null);
            else {
                // door still open: radio muffled for 0.3s of context time, then cut
                this.exitAt = now;
                this.radioFilter.frequency.setTargetAtTime(350, now, 0.05);
                this.radioCar.gain.setTargetAtTime(0.25, now, 0.05);
            }
        }
        if (next) {
            // new ride inside the muffle window: cancel the cut, open the radio back up
            this.exitAt = null;
            this.radioFilter.frequency.cancelScheduledValues(now);
            this.radioFilter.frequency.setValueAtTime(RADIO_OPEN, now);
            this.radioCar.gain.cancelScheduledValues(now);
            this.radioCar.gain.setValueAtTime(1, now);
            this.voiceEngine(next);
            this.tuneTo(next.radioStation);
        }
    },

    updateEngine(car) {
        if (!car) return;
        const E = this.eng;
        const P = this.prof;
        const now = this.ctx.currentTime;
        const spd = Math.abs(car.speed || 0);
        const s = clamp(spd / car.spec.maxSpeed, 0, 1.05);
        const G = P.gears;
        // gear with hysteresis band
        let g = this.gear;
        if (s > (g + 1) / G + SHIFT_BAND && g < G - 1) g++;
        else if (s < g / G - SHIFT_BAND && g > 0) g--;
        this.gear = g;
        const thr = clamp(car.throttle || 0, 0, 1);
        const rpm = clamp((s - g / G) * G, 0, 1);
        const r = (0.1 + 0.9 * (0.5 * (g / G) + 0.5 * rpm)) * (0.88 + 0.12 * thr);
        const f = P.f0 + (P.f1 - P.f0) * clamp(r, 0, 1);
        E.o[0].frequency.setTargetAtTime(f, now, 0.04);
        E.o[1].frequency.setTargetAtTime(f * P.r2, now, 0.04);
        E.o[2].frequency.setTargetAtTime(f * 0.5, now, 0.04);
        E.filter.frequency.setTargetAtTime(P.c0 + (P.c1 - P.c0) * clamp(0.5 * r + 0.5 * thr, 0, 1), now, 0.05);
        // parked and off the gas the engine is a faint tick-over: 25% of its coasting level
        const presence = Math.max(thr, clamp(spd / 80, 0, 1));
        E.out.gain.setTargetAtTime(0.04 + 0.12 * presence + 0.1 * thr, now, 0.06);
        E.tg.gain.setTargetAtTime(P.tread ? clamp(spd / 160, 0, 1) * 0.07 : 0, now, 0.08);
        if (P.tread) E.tLfo.frequency.setTargetAtTime(3 + spd / 12, now, 0.1);
    },

    updateScreech(car) {
        const S = this.screech;
        const now = this.ctx.currentTime;
        let target = 0;
        if (car && !car.airborne && isRoadTileType(tileAtWorld(car.x, car.y))) {
            const spd = car.speed || 0;
            if (car.handbrake && spd > 130) target = 0.7;
            else target = clamp(((car.slip || 0) - 70) / 220, 0, 1);
            S.bp.frequency.setTargetAtTime(1100 + 550 * clamp(spd / 400, 0, 1), now, 0.06);
        }
        // Blown tires: the same chain retuned into a gritty metallic rim scrape on any surface
        const rim =
            car && !car.airborne && flatCount(car) > 0 && (car.speed || 0) > 60 ? clamp(car.speed / 260, 0.3, 1) : 0;
        S.bp.Q.setTargetAtTime(rim ? 2.5 : 9, now, 0.08);
        S.sd.gain.setTargetAtTime(rim ? 600 : 120, now, 0.08);
        if (rim) {
            S.bp.frequency.setTargetAtTime(3000 + 900 * rim, now, 0.05);
            target = Math.max(target, 0.9 * rim);
        }
        S.gain.gain.setTargetAtTime(target * 0.22, now, 0.05); // engine bus is quieter now: same level as before
    },

    // Steel bridge deck: an expansion joint every half tile under the wheels
    updateJoints(car) {
        if (!car || !car.onBridge || car.airborne || (car.speed || 0) < 200) return;
        const j = Math.floor(car.x / 72);
        if (j !== this._joint) {
            this._joint = j;
            this.jointThud(car.x, car.y);
        }
    },

    // Pitch shift (cents) of a moving source heard by the moving listener
    dopplerCents(car, d) {
        if (d <= 1) return 0;
        const L = this.listener;
        const closing = ((car.vx - L.vx) * (L.x - car.x) + (car.vy - L.vy) * (L.y - car.y)) / d;
        return 1200 * Math.log2(clamp(SOUND_SPEED / (SOUND_SPEED - closing), 0.8, 1.25));
    },

    updateSirens() {
        const now = this.ctx.currentTime;
        const L = this.listener;
        const c = this._cands;
        c.length = 0;
        for (const car of cars) {
            if (!car.sirenOn || car.lightsOnly || car.hp <= 0 || car.sink > 0) continue;
            const d = Math.hypot(car.x - L.x, car.y - L.y);
            if (d < SIREN_RANGE) c.push({ car, d });
        }
        c.sort((a, b) => a.d - b.d);
        this.sirens.forEach((v, i) => {
            const e = c[i];
            if (!e) return v.g.gain.setTargetAtTime(0, now, 0.08);
            const own = e.car === this.car;
            const s = this.spatialParams(e.car.x, e.car.y, SIREN_RANGE);
            // wail normally, yelp once the cruiser is on top of you; each service has its own voicing
            const m = SIRENS[e.car.spec.siren] || SIRENS.wail;
            if (v.mode !== m) {
                v.mode = m;
                v.o.type = m.type;
                v.lfo.type = m.lfoType;
                v.o.frequency.setTargetAtTime(m.base, now, 0.02);
                v.d.gain.setTargetAtTime(m.depth, now, 0.02);
            }
            v.lfo.frequency.setTargetAtTime(!own && e.d < 350 ? m.near : m.rate, now, 0.1);
            v.o.detune.setTargetAtTime(own ? 0 : this.dopplerCents(e.car, e.d), now, 0.05);
            v.p.pan.setTargetAtTime(own ? 0 : s.pan, now, 0.05);
            v.g.gain.setTargetAtTime(own ? 0.05 : 0.09 * s.gain, now, 0.05);
        });
    },

    updateHums() {
        const now = this.ctx.currentTime;
        const L = this.listener;
        const c = this._cands;
        c.length = 0;
        for (const car of cars) {
            if (car === this.car || car.hp <= 0 || car.sink > 0 || (car.speed || 0) < 30) continue;
            const d = Math.hypot(car.x - L.x, car.y - L.y);
            if (d < HUM_RANGE) c.push({ car, d });
        }
        c.sort((a, b) => a.d - b.d);
        this.hums.forEach((v, i) => {
            const e = c[i];
            if (!e) return v.g.gain.setTargetAtTime(0, now, 0.1);
            const P = PROFILES[e.car.spec.sprite] || SEDAN;
            const s = this.spatialParams(e.car.x, e.car.y, HUM_RANGE);
            v.o.frequency.setTargetAtTime(
                P.f0 + (P.f1 - P.f0) * clamp(e.car.speed / e.car.spec.maxSpeed, 0, 1),
                now,
                0.1
            );
            v.o.detune.setTargetAtTime(this.dopplerCents(e.car, e.d), now, 0.08);
            v.p.pan.setTargetAtTime(s.pan, now, 0.08);
            v.g.gain.setTargetAtTime(0.045 * s.gain, now, 0.08);
        });
    }
};
