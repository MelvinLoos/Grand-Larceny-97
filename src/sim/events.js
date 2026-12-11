// Sim -> shell event bus. Simulation code never touches audio or the DOM: it emits ops here and the shell
// (src/shell.js) drains them once per frame into the existing audio.* / hud.* handlers.
// Each op is 'target:signature' where signature chars are n = number, b = boolean, o = object / string / null.
export const OPS = {
    // audio one-shots
    init: 'audio.init:',
    airHorn: 'audio.airHorn:nn',
    bombBeep: 'audio.bombBeep:nn',
    buzzer: 'audio.buzzer:nn',
    cash: 'audio.cash:',
    chime: 'audio.chime:',
    crash: 'audio.crash:nnn',
    defib: 'audio.defib:nn',
    dispatch: 'audio.dispatch:',
    door: 'audio.door:o',
    explosion: 'audio.explosion:nnb',
    hoseAt: 'audio.hoseAt:nn',
    horn: 'audio.horn:o',
    hushPhones: 'audio.hushPhones:',
    impact: 'audio.impact:nno',
    landing: 'audio.landing:nnn',
    phoneRing: 'audio.phoneRing:nn',
    pickup: 'audio.pickup:',
    ratchet: 'audio.ratchet:nn',
    rustle: 'audio.rustle:nn',
    scanner: 'audio.scanner:b',
    shoot: 'audio.shoot:nnn',
    molotov: 'audio.molotov:nn', // PR 21: molotov bursts (glass + petrol whoomph)
    grenadeBounce: 'audio.grenadeBounce:nn', // PR 21: a lobbed grenade clinks off a wall / the road
    shutter: 'audio.shutter:nn',
    snap: 'audio.snap:nn',
    splash: 'audio.splash:nnb',
    spray: 'audio.spray:nn',
    stuntFanfare: 'audio.stuntFanfare:',
    thump: 'audio.thump:nn',
    tirePop: 'audio.tirePop:nn',
    yelp: 'audio.yelp:nn',
    thunder: 'audio.thunder:nn',
    foghorn: 'audio.foghorn:nn', // the barge holding for a bridge lift
    bridgeBell: 'audio.bridgeBell:nn', // the crossing bell under a dropping bascule arm
    puddleSplash: 'audio.puddleSplash:nn', // a player car hammering a gutter puddle
    click: 'audio.click:',
    // PR 18 (cutaway interiors): storefront glass, burglar alarm, register chime, rack clack
    glassBreak: 'audio.glassBreak:nn',
    alarmBell: 'audio.alarmBell:nn',
    registerBell: 'audio.registerBell:nn',
    equip: 'audio.equip:nn',
    // PR 19 (Mall / Bank set-pieces): bank klaxon, vault bolt, thermal-lance sizzle, snack crunch
    klaxon: 'audio.klaxon:nn',
    vaultOpen: 'audio.vaultOpen:nn',
    weld: 'audio.weld:nn',
    snack: 'audio.snack:nn',
    // DOM / HUD
    pager: 'pager:o',
    banner: 'banner:oooo',
    shopPrompt: 'shopPrompt:o',
    radioShow: 'radioShow:o',
    radioHide: 'radioHide:',
    hudDirty: 'hudDirty:',
    buzz: 'buzz:o',
    breath: 'breath:n', // 0..1, or -1 to hide the bar
    wantedCooling: 'wantedCooling:b',
    hpLoss: 'hpLoss:n',
    district: 'district:n',
    // Story / dialogue: open a graph (id, mode), close it, or push a mid-mission bark (speaker, mood, text)
    dialogue: 'dialogue:oo',
    dialogueClose: 'dialogueClose:o',
    bark: 'bark:ooo',
    // Phase 7 cutscene captions: sim-timed, appended last so earlier op indices never move
    caption: 'caption:ooo', // speaker, mood, text
    captionHide: 'captionHide:'
};

export const OP_NAMES = Object.keys(OPS);
export const OP = Object.fromEntries(OP_NAMES.map((k, i) => [k, i]));
const SIGS = OP_NAMES.map((k) => OPS[k].split(':')[1]);

// Growable parallel arrays: nothing is ever dropped, capacity doubles instead
let cap = 256;
let ops = new Uint8Array(cap);
let nums = new Float64Array(cap * 4);
let objs = new Array(cap * 4);
let len = 0;
let dirty = false; // hudDirty is coalesced to one op per drain
const counts = new Uint32Array(OP_NAMES.length);

function grow() {
    cap *= 2;
    const o = new Uint8Array(cap);
    o.set(ops);
    ops = o;
    const n = new Float64Array(cap * 4);
    n.set(nums);
    nums = n;
    objs.length = cap * 4;
}

// Arguments are stored in signature order: numbers and booleans in nums, everything else in objs
export function emit(op, a, b, c, d) {
    if (op === OP.hudDirty) {
        if (dirty) return;
        dirty = true;
    }
    if (len === cap) grow();
    const sig = SIGS[op];
    const i4 = len * 4;
    for (let k = 0; k < sig.length; k++) {
        const v = k === 0 ? a : k === 1 ? b : k === 2 ? c : d;
        if (sig[k] === 'o') objs[i4 + k] = v;
        else nums[i4 + k] = +v;
    }
    ops[len++] = op;
    counts[op]++;
}

// fn(name, args[]) once per queued event, in emission order; the queue is empty afterwards
export function drain(fn) {
    for (let i = 0; i < len; i++) {
        const op = ops[i];
        const sig = SIGS[op];
        const args = new Array(sig.length);
        for (let k = 0; k < sig.length; k++) {
            if (sig[k] === 'o') {
                args[k] = objs[i * 4 + k];
                objs[i * 4 + k] = undefined;
            } else args[k] = sig[k] === 'b' ? !!nums[i * 4 + k] : nums[i * 4 + k];
        }
        fn(OP_NAMES[op], args);
    }
    clear();
}

export function clear() {
    len = 0;
    dirty = false;
}

export function count(name) {
    return counts[OP[name]];
}
export function resetCounts() {
    counts.fill(0);
}
export function totals() {
    const out = {};
    OP_NAMES.forEach((k, i) => {
        if (counts[i]) out[k] = counts[i];
    });
    return out;
}
