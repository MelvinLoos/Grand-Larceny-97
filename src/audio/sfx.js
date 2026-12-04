// --- ONE-SHOT SOUND EFFECTS: every recipe is oscillators + the shared noise buffer ---
import { VOWELS, clamp } from './core.js';

// Mood -> pitch multiplier for dialogue voice blips. Fixed table: no jitter, no randomness.
const VOICE_PITCH = { neutral: 1, smirk: 1.04, angry: 0.88, panicked: 1.18 };

// Horn voicings per car class (two-tone chords; vans get an air horn, the tank a klaxon)
const HORNS = {
    hellcrab: { a: 659, b: 831, type: 'square', dur: 0.34, lp: 3400, gain: 0.05 },
    bumbler: { a: 340, b: 425, type: 'sawtooth', dur: 0.2, lp: 2200, gain: 0.06 },
    cabbie: { a: 400, b: 500, type: 'sawtooth', dur: 0.24, lp: 2400, gain: 0.06 },
    blitz: { a: 311, b: 392, type: 'sawtooth', dur: 0.3, lp: 1800, gain: 0.07 },
    van: { a: 185, b: 233, type: 'sawtooth', dur: 0.5, lp: 900, gain: 0.1 },
    hauler: { a: 156, b: 196, type: 'sawtooth', dur: 0.62, lp: 800, gain: 0.11 },
    tank: { a: 140, b: 175, type: 'square', dur: 0.6, lp: 700, gain: 0.08 },
    ambulance: { a: 520, b: 655, type: 'square', dur: 0.3, lp: 2600, gain: 0.07 },
    firetruck: { a: 104, b: 131, type: 'sawtooth', dur: 0.8, lp: 650, gain: 0.13 }
};

export const sfx = {
    door(car) {
        const v = this.voice(car.x, car.y, 700);
        this.noise(v, { freq: 320, dur: 0.14, gain: 0.35 });
        this.tone(v, { type: 'square', f0: 2400, dur: 0.02, at: 0.06, gain: 0.05 });
        this.tone(v, { type: 'square', f0: 1500, dur: 0.03, at: 0.085, gain: 0.04 });
    },

    yelp(x, y) {
        const v = this.voice(x, y, 700);
        this.formant(v, { f0: 380, f1: 620, dur: 0.14, gain: 0.09, vowel: VOWELS[2] });
        this.formant(v, { f0: 640, f1: 400, dur: 0.17, gain: 0.09, vowel: VOWELS[0], at: 0.15 });
    },

    horn(car) {
        const x = car?.x;
        const y = car?.y;
        const v = this.voice(x, y, 1000);
        if (car?.spec.isPolice) {
            this.tone(v, { type: 'sawtooth', f0: 680, f1: 960, dur: 0.24, gain: 0.07, freq: 3000 });
            return;
        }
        const h = HORNS[car?.typeKey] || HORNS.bumbler;
        for (const f of [h.a, h.b]) {
            this.tone(v, {
                type: h.type,
                f0: f,
                dur: h.dur,
                hold: h.dur * 0.6,
                gain: h.gain,
                freq: h.lp,
                attack: 0.01
            });
        }
    },

    crash(x, y, force = 200) {
        const k = clamp((force - 100) / 400, 0.25, 1);
        const v = this.voice(x, y, 1100);
        this.noise(v, { ftype: 'bandpass', freq: 1800, Q: 1.2, dur: 0.18 + 0.2 * k, gain: 0.28 * k });
        this.tone(v, { type: 'square', f0: 95, f1: 38, dur: 0.14 + 0.14 * k, gain: 0.22 * k });
        this.tone(v, { type: 'triangle', f0: 620, f1: 240, dur: 0.1, at: 0.02, gain: 0.07 * k, freq: 2400 });
    },

    thump(x, y) {
        const v = this.voice(x, y, 700);
        this.tone(v, { type: 'sine', f0: 120, f1: 50, dur: 0.12, gain: 0.22 });
        this.noise(v, { freq: 420, dur: 0.09, gain: 0.12 });
    },

    // Dashboard click for a switch (headlights): dry, tiny, no tail off into the world
    click() {
        const v = this.voice();
        this.tone(v, { type: 'square', f0: 2200, f1: 1300, dur: 0.035, gain: 0.045 });
    },

    // Storm thunder: a sub sweep under a long lowpassed noise roll, far enough away to feel wide
    thunder(x, y) {
        const v = this.voice(x, y, 2400);
        this.tone(v, { type: 'sine', f0: 72, f1: 26, dur: 1.05, gain: 0.18 });
        this.noise(v, { ftype: 'lowpass', freq: 220, dur: 1.25, gain: 0.16, attack: 0.02 });
        this.noise(v, { ftype: 'lowpass', freq: 900, dur: 0.5, at: 0.06, gain: 0.07 });
    },

    // Deep river foghorn: a slow two-note barge horn that carries a long way over the water
    foghorn(x, y) {
        const v = this.voice(x, y, 2600);
        this.tone(v, { type: 'sine', f0: 92, f1: 86, dur: 1.5, hold: 1.1, gain: 0.16, attack: 0.08, freq: 420 });
        this.tone(v, { type: 'triangle', f0: 138, f1: 129, dur: 1.4, hold: 1, gain: 0.07, attack: 0.1, freq: 700 });
        this.noise(v, { ftype: 'lowpass', freq: 260, dur: 1.3, gain: 0.05, attack: 0.1 });
    },

    // Crossing bell: three dry metallic clangs as the bascule arms drop
    bridgeBell(x, y) {
        const v = this.voice(x, y, 1100);
        for (let i = 0; i < 3; i++) {
            const at = i * 0.36;
            this.tone(v, { type: 'square', f0: 1240, f1: 1180, dur: 0.09, at, gain: 0.05, freq: 3200 });
            this.tone(v, { type: 'triangle', f0: 790, f1: 760, dur: 0.14, at, gain: 0.05 });
            this.noise(v, { ftype: 'bandpass', freq: 2600, Q: 3, dur: 0.05, at, gain: 0.04 });
        }
    },

    // Puddle splash: a crisp bandpassed slap plus a soft low wash as the water lands
    puddleSplash(x, y) {
        const v = this.voice(x, y, 900);
        this.noise(v, { ftype: 'bandpass', freq: 1500, Q: 1.1, dur: 0.16, gain: 0.13, attack: 0.005 });
        this.noise(v, { ftype: 'lowpass', freq: 500, dur: 0.22, at: 0.03, gain: 0.06 });
    },

    rustle(x, y) {
        const v = this.voice(x, y, 650);
        this.noise(v, { ftype: 'highpass', freq: 3000, dur: 0.18, gain: 0.06, attack: 0.02 });
        this.noise(v, { ftype: 'highpass', freq: 4500, dur: 0.1, at: 0.06, gain: 0.04 });
    },

    snap(x, y) {
        const v = this.voice(x, y, 650);
        this.noise(v, { ftype: 'bandpass', freq: 1200, Q: 4, dur: 0.06, gain: 0.16 });
        this.tone(v, { type: 'triangle', f0: 140, f1: 60, dur: 0.1, gain: 0.1 });
    },

    shoot(idx, x, y) {
        const v = this.voice(x, y, 1100);
        if (idx === 0) {
            this.noise(v, { ftype: 'bandpass', freq: 900, dur: 0.08, gain: 0.1 });
            this.tone(v, { type: 'sine', f0: 140, f1: 60, dur: 0.08, gain: 0.15 });
        } else if (idx === 1) {
            this.noise(v, { ftype: 'highpass', freq: 1800, dur: 0.07, gain: 0.2 });
            this.tone(v, { type: 'sine', f0: 900, f1: 120, dur: 0.1, gain: 0.2 });
        } else if (idx === 2) {
            // Pump shotgun: a booming low-mid blast, then the dry rack clack of the slide
            this.noise(v, {
                ftype: 'lowpass',
                freq: 1600,
                freq1: 260,
                fdur: 0.18,
                dur: 0.34,
                gain: 0.4,
                attack: 0.002
            });
            this.tone(v, { type: 'sine', f0: 130, f1: 34, dur: 0.3, gain: 0.4 });
            this.noise(v, { ftype: 'bandpass', freq: 2200, Q: 1.4, dur: 0.06, at: 0.02, gain: 0.16 });
            this.noise(v, { ftype: 'bandpass', freq: 900, Q: 3, dur: 0.05, at: 0.22, gain: 0.12 });
            this.tone(v, { type: 'square', f0: 260, f1: 180, dur: 0.04, at: 0.24, gain: 0.05 });
        } else if (idx === 3) {
            this.noise(v, { ftype: 'highpass', freq: 2600, dur: 0.05, gain: 0.14 });
            this.tone(v, { type: 'sine', f0: 1100, f1: 180, dur: 0.07, gain: 0.12 });
        } else if (idx === 4 || idx === 5) {
            // Thrown weapon: a short airy whoosh off the hand
            this.noise(v, { ftype: 'bandpass', freq: 900, freq1: 1600, fdur: 0.2, dur: 0.24, gain: 0.1 });
        } else if (idx === 6) {
            // Flamethrower: filtered noise whoosh, a little darker each packet
            this.noise(v, {
                ftype: 'lowpass',
                freq: 2400,
                freq1: 700,
                fdur: 0.14,
                dur: 0.16,
                gain: 0.16,
                attack: 0.01
            });
            this.tone(v, { type: 'triangle', f0: 190, f1: 90, dur: 0.12, gain: 0.05, freq: 900 });
        } else {
            this.noise(v, { freq: 1400, freq1: 200, dur: 0.4, gain: 0.2 });
            this.tone(v, { type: 'sawtooth', f0: 220, f1: 50, dur: 0.3, gain: 0.12, freq: 900 });
            this.tone(v, { type: 'sine', f0: 110, f1: 30, dur: 0.4, gain: 0.3 });
        }
    },

    // Molotov bursting: a glass crack under a petrol whoomph
    molotov(x, y) {
        const v = this.voice(x, y, 1200);
        this.noise(v, { ftype: 'highpass', freq: 3200, dur: 0.05, gain: 0.22, attack: 0.002 });
        this.noise(v, { ftype: 'lowpass', freq: 1500, freq1: 260, fdur: 0.5, dur: 0.55, gain: 0.3, attack: 0.01 });
        this.tone(v, { type: 'sine', f0: 150, f1: 48, dur: 0.3, gain: 0.18 });
    },

    // Grenade bouncing off concrete / steel: a bright metallic clink
    grenadeBounce(x, y) {
        const v = this.voice(x, y, 900);
        this.tone(v, { type: 'square', f0: 1450, f1: 980, dur: 0.045, gain: 0.05, freq: 3600 });
        this.tone(v, { type: 'triangle', f0: 2100, f1: 1500, dur: 0.035, gain: 0.04 });
        this.noise(v, { ftype: 'bandpass', freq: 3000, Q: 4, dur: 0.03, gain: 0.05 });
    },

    impact(x, y, kind) {
        const v = this.voice(x, y, 600);
        if (kind === 'flesh') this.noise(v, { freq: 500, dur: 0.07, gain: 0.1 });
        else if (kind === 'metal') {
            this.tone(v, { type: 'square', f0: 700, f1: 500, dur: 0.06, gain: 0.05, freq: 3000 });
            this.noise(v, { ftype: 'bandpass', freq: 2500, dur: 0.04, gain: 0.08 });
        } else {
            this.tone(v, { type: 'triangle', f0: 1800, f1: 900, dur: 0.05, gain: 0.04 });
            this.noise(v, { ftype: 'bandpass', freq: 3000, dur: 0.04, gain: 0.07 });
        }
    },

    explosion(x, y, big = false) {
        const m = big ? 1.4 : 1;
        const v = this.voice(x, y, 1700, m);
        this.tone(v, { type: 'sine', f0: 110, f1: 22, dur: 1.0 * m, glide: 0.9 * m, gain: 0.55 });
        this.noise(v, { drive: true, freq: 500, freq1: 120, fdur: 1.1 * m, dur: 1.3 * m, gain: 0.45, attack: 0.01 });
        for (let i = 0; i < 6; i++) {
            this.noise(v, {
                ftype: 'highpass',
                freq: 4500,
                dur: 0.03,
                at: 0.1 + Math.random() * 0.6 * m,
                gain: 0.07 + Math.random() * 0.06
            });
        }
    },

    // Heavy retro splash: low thud, lowpass plunge, bandpassed spray, then rising bubble blips
    splash(x, y, heavy = true) {
        const m = heavy ? 1 : 0.55;
        const v = this.voice(x, y, 1200, m);
        this.tone(v, { type: 'sine', f0: 140, f1: 38, dur: 0.28 * (0.6 + m * 0.4), gain: 0.4 });
        this.noise(v, { ftype: 'lowpass', freq: 1600, freq1: 220, fdur: 0.5, dur: 0.55, gain: 0.34, attack: 0.012 });
        this.noise(v, { ftype: 'bandpass', freq: 3200, freq1: 1400, Q: 0.9, dur: 0.4, at: 0.04, gain: 0.16 });
        for (let i = 0; i < (heavy ? 5 : 3); i++) {
            const f = 380 + Math.random() * 260;
            this.tone(v, {
                type: 'sine',
                f0: f,
                f1: f * 2.1,
                dur: 0.07,
                at: 0.3 + i * 0.075 + Math.random() * 0.03,
                gain: 0.05,
                freq: 2400,
                Q: 6
            });
        }
    },

    // Pressurised tire blowout: sharp crack, thump of the rim dropping, long hiss
    tirePop(x, y) {
        const v = this.voice(x, y, 1000);
        this.noise(v, { ftype: 'highpass', freq: 2400, dur: 0.05, gain: 0.32, attack: 0.002 });
        this.tone(v, { type: 'sine', f0: 150, f1: 48, dur: 0.14, gain: 0.3 });
        this.noise(v, {
            ftype: 'highpass',
            freq: 5200,
            freq1: 2600,
            fdur: 0.9,
            dur: 0.9,
            at: 0.04,
            gain: 0.14,
            attack: 0.01
        });
        this.tone(v, { type: 'square', f0: 90, f1: 55, dur: 0.18, at: 0.05, gain: 0.07, freq: 500 });
    },

    // Defibrillator: rising charge whine, then the zap
    defib(x, y) {
        const v = this.voice(x, y, 800);
        this.tone(v, { type: 'sawtooth', f0: 400, f1: 2400, dur: 0.55, gain: 0.05, freq: 3600 });
        this.noise(v, { ftype: 'highpass', freq: 3500, dur: 0.12, at: 0.56, gain: 0.22 });
        this.tone(v, { type: 'square', f0: 140, f1: 60, dur: 0.14, at: 0.56, gain: 0.14, freq: 900 });
    },

    // Fire engine air horn: deep two-note blast, twice
    airHorn(x, y) {
        const v = this.voice(x, y, 1500);
        for (const at of [0, 0.62]) {
            for (const f of [104, 131]) {
                this.tone(v, {
                    type: 'sawtooth',
                    f0: f,
                    dur: 0.5,
                    hold: 0.36,
                    at,
                    gain: 0.12,
                    freq: 650,
                    attack: 0.02
                });
            }
        }
    },

    // Scanner chatter on the SFX bus so escalation is audible outside a cop car: longer and more urgent at level 4
    scanner(urgent = false) {
        if (!this.ctx || this.ctx.state !== 'running') return;
        const now = this.ctx.currentTime;
        if (now - (this._lastScan || -9) < 1.5) return;
        this._lastScan = now;
        const v = this.voice();
        const n = urgent ? 9 : 6;
        this.noise(v, { ftype: 'bandpass', freq: 2000, Q: 1, dur: 0.04, gain: 0.07 });
        for (let i = 0; i < n; i++) {
            const f = (urgent ? 150 : 115) * (0.9 + Math.random() * 0.4);
            this.formant(v, {
                f0: f,
                f1: f * (0.8 + Math.random() * 0.4),
                dur: 0.1,
                at: 0.08 + i * 0.13,
                gain: 0.06,
                vowel: VOWELS[Math.floor(Math.random() * VOWELS.length)]
            });
        }
        this.noise(v, { ftype: 'bandpass', freq: 1800, Q: 1, dur: 0.05, at: 0.1 + n * 0.13, gain: 0.07 });
        if (urgent) this.tone(v, { type: 'square', f0: 1700, dur: 0.07, at: 0.1 + n * 0.13 + 0.12, gain: 0.03 });
    },

    // Suspension compression thud + brief tire chirp
    landing(x, y, force = 300) {
        const k = clamp((force - 120) / 360, 0.3, 1);
        const v = this.voice(x, y, 1100);
        this.tone(v, { type: 'sine', f0: 95, f1: 32, dur: 0.22, gain: 0.5 * k });
        this.noise(v, { ftype: 'bandpass', freq: 900, dur: 0.16, gain: 0.3 * k });
        this.tone(v, { type: 'square', f0: 70, f1: 40, dur: 0.12, gain: 0.12 * k, freq: 500 });
        this.noise(v, { ftype: 'bandpass', freq: 1700, Q: 7, dur: 0.12, at: 0.05, gain: 0.1 * k });
    },

    // Steel expansion joint under the tires: thud-thud
    jointThud(x, y) {
        const v = this.voice(x, y, 500);
        this.tone(v, { type: 'sine', f0: 62, f1: 40, dur: 0.1, gain: 0.16 });
        this.tone(v, { type: 'sine', f0: 56, f1: 36, dur: 0.1, at: 0.085, gain: 0.12 });
        this.noise(v, { ftype: 'lowpass', freq: 320, dur: 0.06, gain: 0.08 });
    },

    // 90s arcade stab: power chord, then a rising arpeggio
    stuntFanfare() {
        const v = this.voice();
        for (const f of [262, 330, 392]) {
            this.tone(v, { type: 'sawtooth', f0: f, dur: 0.34, hold: 0.18, gain: 0.05, freq: 2600 });
            this.tone(v, { type: 'square', f0: f * 2, dur: 0.3, hold: 0.14, gain: 0.025, freq: 3200 });
        }
        [523, 659, 784, 1047, 1319].forEach((f, i) =>
            this.tone(v, { type: 'square', f0: f, dur: 0.14, at: 0.3 + i * 0.075, gain: 0.05, freq: 3600 })
        );
        this.tone(v, { type: 'sawtooth', f0: 1568, dur: 0.5, at: 0.72, hold: 0.2, gain: 0.05, freq: 3600 });
        this.tone(v, { type: 'triangle', f0: 131, dur: 0.9, at: 0.3, hold: 0.4, gain: 0.12 });
    },

    bombBeep(x, y) {
        this.tone(this.voice(x, y, 900), { type: 'square', f0: 1200, dur: 0.07, gain: 0.07 });
    },

    shutter(x, y) {
        const v = this.voice(x, y, 800);
        this.noise(v, { freq: 900, dur: 0.9, hold: 0.6, gain: 0.14, am: { rate: 18, depth: 0.8 } });
        this.tone(v, { type: 'sawtooth', f0: 70, f1: 92, dur: 0.9, gain: 0.05, freq: 220 });
    },

    spray(x, y) {
        const v = this.voice(x, y, 800);
        for (const at of [0, 0.45, 0.9]) {
            this.noise(v, { ftype: 'highpass', freq: 6000, dur: 0.3, at, gain: 0.07, attack: 0.02 });
        }
    },

    ratchet(x, y) {
        const v = this.voice(x, y, 800);
        for (let i = 0; i < 7; i++)
            this.tone(v, { type: 'square', f0: 190, f1: 120, dur: 0.04, at: i * 0.08, gain: 0.05 });
    },

    // cheerful "all fixed" arpeggio
    chime() {
        const v = this.voice();
        [1047, 1319, 1568, 2093].forEach((f, i) =>
            this.tone(v, { type: 'triangle', f0: f, dur: 0.16, at: i * 0.07, gain: 0.07 })
        );
    },

    // noise "cha", bell, then a rising coin arpeggio
    cashRegister() {
        const v = this.voice();
        this.noise(v, { ftype: 'highpass', freq: 3000, dur: 0.07, gain: 0.1 });
        this.tone(v, { type: 'sine', f0: 1568, dur: 0.45, at: 0.05, gain: 0.08 });
        this.tone(v, { type: 'sine', f0: 2093, dur: 0.45, at: 0.05, gain: 0.05 });
        [1319, 1760, 2349].forEach((f, i) =>
            this.tone(v, { type: 'square', f0: f, dur: 0.12, at: 0.14 + i * 0.06, gain: 0.04 })
        );
    },

    cash() {
        this.cashRegister();
    },

    pickup() {
        const v = this.voice();
        this.tone(v, { type: 'square', f0: 880, f1: 1320, dur: 0.09, gain: 0.06 });
        this.tone(v, { type: 'square', f0: 1320, f1: 1760, dur: 0.12, at: 0.065, gain: 0.06 });
    },

    buzzer(x, y) {
        const v = this.voice(x, y, 800);
        this.tone(v, { type: 'square', f0: 130, dur: 0.22, gain: 0.08, freq: 900 });
        this.tone(v, { type: 'square', f0: 130, dur: 0.22, at: 0.3, gain: 0.08, freq: 900 });
    },

    pager() {
        const v = this.voice();
        this.tone(v, { type: 'square', f0: 2400, dur: 0.06, gain: 0.035 });
        this.tone(v, { type: 'square', f0: 2400, dur: 0.06, at: 0.12, gain: 0.035 });
    },

    // Soft retro double-ring: two mellow bell tones with a gentle tremolo, then a breath, then again
    phoneRing(x, y) {
        const v = this.voice(x, y, 360);
        if (!v) return;
        const am = { rate: 14, depth: 0.7, type: 'sine' };
        for (const at of [0, 0.5]) {
            const o = { dur: 0.35, hold: 0.24, attack: 0.03, at, freq: 1800, am };
            this.tone(v, { ...o, type: 'sine', f0: 680, gain: 0.033 });
            this.tone(v, { ...o, type: 'triangle', f0: 860, gain: 0.0275 });
        }
        // remember it so accepting a job can hush it mid-ring
        this._rings = (this._rings || []).filter((r) => r.pending > 0);
        this._rings.push(v);
    },

    hushPhones() {
        if (!this.ctx || !this._rings) return;
        const now = this.ctx.currentTime;
        for (const v of this._rings) if (v.pending > 0) v.in.gain.setTargetAtTime(0, now, 0.02);
        this._rings = [];
    },

    // Player took damage: body thud + a short vocal grunt, so a hit is heard even if the HUD is missed
    playerHurt(dmg = 5) {
        if (!this.ctx || this.ctx.state !== 'running') return;
        const now = this.ctx.currentTime;
        if (now - (this._lastHurt ?? -9) < 0.16) return;
        this._lastHurt = now;
        const v = this.voice();
        const heavy = dmg >= 20;
        this.tone(v, { type: 'sine', f0: 165, f1: 48, dur: 0.11, gain: heavy ? 0.4 : 0.32 });
        this.noise(v, { ftype: 'bandpass', freq: 450, Q: 1.2, dur: 0.07, gain: 0.2 });
        this.formant(v, {
            f0: heavy ? 119 : 145,
            f1: heavy ? 78 : 95,
            dur: 0.14,
            at: 0.015,
            gain: 0.16,
            vowel: [600, 1150]
        });
    },

    // Storefront plate glass: crisp high-pass crack + twinkling pitched shards
    glassBreak(x, y) {
        const v = this.voice(x, y, 1000);
        this.noise(v, { ftype: 'highpass', freq: 3200, dur: 0.08, gain: 0.26, attack: 0.001 });
        this.noise(v, { ftype: 'bandpass', freq: 5200, Q: 2, dur: 0.22, at: 0.02, gain: 0.14 });
        [2600, 3300, 2100, 3900, 1800].forEach((f, i) =>
            this.tone(v, { type: 'triangle', f0: f, f1: f * 0.8, dur: 0.09, at: 0.03 + i * 0.03, gain: 0.05 })
        );
    },

    // Urgent metallic store burglar bell: two clanging strikes with a fast AM trill
    alarmBell(x, y) {
        const v = this.voice(x, y, 1500);
        for (let i = 0; i < 2; i++) {
            const at = i * 0.18;
            this.tone(v, {
                type: 'square',
                f0: 1180,
                f1: 1120,
                dur: 0.16,
                at,
                gain: 0.06,
                freq: 3600,
                am: { rate: 22, depth: 0.7 }
            });
            this.tone(v, { type: 'triangle', f0: 760, f1: 720, dur: 0.2, at, gain: 0.05 });
            this.noise(v, { ftype: 'bandpass', freq: 2800, Q: 4, dur: 0.05, at, gain: 0.05 });
        }
    },

    // Cash register "cha-ching" (shorter than cashRegister, used for a rack purchase)
    registerBell(x, y) {
        const v = this.voice(x, y, 900);
        this.noise(v, { ftype: 'highpass', freq: 3200, dur: 0.06, gain: 0.08 });
        this.tone(v, { type: 'sine', f0: 1568, dur: 0.3, at: 0.04, gain: 0.06 });
        this.tone(v, { type: 'square', f0: 2093, dur: 0.1, at: 0.1, gain: 0.035 });
    },

    // Dry metallic rack clack when a weapon is handed over the counter
    equip(x, y) {
        const v = this.voice(x, y, 700);
        this.noise(v, { ftype: 'bandpass', freq: 1800, Q: 3, dur: 0.05, gain: 0.12 });
        this.tone(v, { type: 'square', f0: 320, f1: 160, dur: 0.06, gain: 0.05, freq: 1200 });
    },

    // --- PR 19: MALL / BANK SET-PIECE SFX ---
    // Bank klaxon: a slow, low, urgent two-tone "bwoo-BWOO" — deeper and more mechanical than a store's alarmBell
    klaxon(x, y) {
        const v = this.voice(x, y, 1700);
        for (let i = 0; i < 2; i++) {
            const at = i * 0.42;
            this.tone(v, { type: 'sawtooth', f0: 300, f1: 212, dur: 0.36, at, gain: 0.09, freq: 900, attack: 0.02 });
            this.tone(v, { type: 'square', f0: 150, f1: 106, dur: 0.36, at, gain: 0.06, freq: 600 });
        }
    },

    // Vault bolt: a huge steel thud, then the door grinding open on its hinges
    vaultOpen(x, y) {
        const v = this.voice(x, y, 1500);
        this.tone(v, { type: 'sine', f0: 96, f1: 30, dur: 0.5, gain: 0.42 });
        this.noise(v, { ftype: 'lowpass', freq: 320, dur: 0.4, gain: 0.24 });
        this.noise(v, { ftype: 'bandpass', freq: 900, Q: 1.4, dur: 0.7, at: 0.12, gain: 0.12, attack: 0.04 });
        this.tone(v, { type: 'triangle', f0: 210, f1: 130, dur: 0.6, at: 0.18, gain: 0.08, freq: 1200 });
    },

    // Thermal lance: a tight welding hiss with a hot tick, one per drill step
    weld(x, y) {
        const v = this.voice(x, y, 900);
        this.noise(v, { ftype: 'highpass', freq: 5200, dur: 0.16, gain: 0.1, attack: 0.005 });
        this.tone(v, { type: 'sawtooth', f0: 2400, f1: 1800, dur: 0.12, gain: 0.03, freq: 3600 });
    },

    // Food-court snack: a crisp bite, then a fizzy slurp
    snack(x, y) {
        const v = this.voice(x, y, 700);
        this.noise(v, { ftype: 'bandpass', freq: 2600, Q: 2, dur: 0.05, gain: 0.16 });
        this.noise(v, { ftype: 'bandpass', freq: 1900, Q: 2, dur: 0.05, at: 0.07, gain: 0.12 });
        this.noise(v, { ftype: 'highpass', freq: 3800, dur: 0.18, at: 0.16, gain: 0.07, attack: 0.02 });
        this.tone(v, { type: 'sine', f0: 520, f1: 760, dur: 0.16, at: 0.16, gain: 0.04 });
    },

    // --- DIALOGUE VOICE ---
    // One syllable of synthesized speech per typed character (the caller rate-limits: `contact.voice.every`).
    // Pitch comes from the contact table and the mood, the vowel from the character index: identical every session,
    // and it runs on the un-ducked UI bus so a briefing's voices stay crisp.
    voiceBlip(contact, ch = 0, mood = 'neutral') {
        if (!this.ctx || !this.ready() || !contact?.voice) return;
        const v = contact.voice;
        const pitch = VOICE_PITCH[mood] ?? 1;
        const voice = this.voiceOn(this.uiGain, this.ctx.currentTime);
        const vowel = VOWELS[ch % VOWELS.length];
        this.formant(voice, {
            at: 0,
            dur: 0.055,
            f0: v.f0 * pitch,
            f1: v.f1 * pitch,
            vowel,
            gain: v.gain * 0.9
        });
        this.tone(voice, { type: 'square', f0: 1800 + (ch % 5) * 60, dur: 0.012, gain: 0.012 });
    },

    // A short synth "console" tick for a choice moving under the highlight (no voice, no randomness)
    choiceTick() {
        if (!this.ctx || !this.ready()) return;
        const v = this.voiceOn(this.uiGain, this.ctx.currentTime);
        this.tone(v, { type: 'square', f0: 2100, dur: 0.018, gain: 0.014 });
    }
};
