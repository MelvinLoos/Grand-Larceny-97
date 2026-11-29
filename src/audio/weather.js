import { weather } from '../sim/weather.js';
import { player } from '../state.js';

// Rain loop: filtered noise, a hiss (upper mids) over a soft low rumble, both following weather.rain01. In a car the
// roof muffles it. Pure mixing function first so it can be tested without an AudioContext.
export const RAIN_HISS = 0.045;
export const RAIN_RUMBLE = 0.016;
export const CUTOFF_OPEN = 5200;
export const CUTOFF_CAR = 1800;

const mix = { hiss: 0, rumble: 0, cutoff: CUTOFF_OPEN };
export function rainMix(rain, inCar) {
    const r = Math.min(1, Math.max(0, rain));
    mix.hiss = RAIN_HISS * Math.pow(r, 1.3) * (inCar ? 0.75 : 1);
    mix.rumble = RAIN_RUMBLE * r * (inCar ? 1.3 : 1);
    mix.cutoff = inCar ? CUTOFF_CAR : CUTOFF_OPEN;
    return mix;
}

export const rainSound = {
    buildRain(ctx) {
        const R = (this.rain = { on: false });
        const src = this.noiseSource(1.1);
        const hp = ctx.createBiquadFilter();
        hp.type = 'highpass';
        hp.frequency.value = 900;
        R.lp = ctx.createBiquadFilter();
        R.lp.type = 'lowpass';
        R.lp.frequency.value = CUTOFF_OPEN;
        R.hiss = this.gainTo(0, this.sfxGain);
        src.connect(hp);
        hp.connect(R.lp);
        R.lp.connect(R.hiss);
        src.start();
        const low = this.noiseSource(0.6);
        const lf = ctx.createBiquadFilter();
        lf.type = 'lowpass';
        lf.frequency.value = 320;
        R.rumble = this.gainTo(0, this.sfxGain);
        low.connect(lf);
        lf.connect(R.rumble);
        low.start();
    },

    // every frame the game is active, from updateWorld
    updateRain() {
        const R = this.rain;
        const rain = weather.rain01;
        if (!R || (rain < 0.003 && !R.on)) return;
        const m = rainMix(rain, !!player.inCar);
        const now = this.ctx.currentTime;
        R.hiss.gain.setTargetAtTime(m.hiss, now, 0.6);
        R.rumble.gain.setTargetAtTime(m.rumble, now, 0.8);
        R.lp.frequency.setTargetAtTime(m.cutoff, now, 0.15);
        R.on = rain >= 0.003; // once it has stopped and faded out, stay idle
    }
};
