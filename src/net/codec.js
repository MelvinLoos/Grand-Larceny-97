// Phone -> TV input packet: 16 bytes, little-endian, sent on the unordered / maxRetransmits:0 channel.
//
//  off  type   field
//   0   u8     0x01 packet type
//   1   u8     flags: b0 stick active, b1 from a bridged gamepad, b2 steer smoothing requested
//   2   u16    seq (monotonic, wraps); the host drops stale or reordered packets
//   4   i8     lx  \  move / steer, -127..127 = -1..1
//   5   i8     ly  /
//   6   i8     rx  \  aim (bridged gamepad right stick)
//   7   i8     ry  /
//   8   u8     gas    0..255 = 0..1
//   9   u8     brake  0..255
//  10   u16    held bits: 0 handbrake, 1 fire, 2 horn (level; the host edge-detects), 3 reserved
//  12   u32    edge press counters, 8 x 4 bits (see COUNTERS): the host fires (cur - last) & 0xF presses
//
// Edge buttons are counters, not events: a lost packet is repaired by the next one 16 ms later, so nothing
// ever needs a reliable (head-of-line blocking) channel on the input path.

export const INPUT_LEN = 16;
export const PACKET_INPUT = 0x01;
export const COUNTERS = ['enter', 'next', 'prev', 'map', 'pause', 'radio', 'accept', 'back'];
export const FLAG_STICK = 1;
export const FLAG_BRIDGED = 2;
export const FLAG_SMOOTH = 4;
const HELD = { handbrake: 1, fire: 2, horn: 4 };

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const axis = (v) => Math.round(clamp(Number.isFinite(v) ? v : 0, -1, 1) * 127);
const pedal = (v) => Math.round(clamp(Number.isFinite(v) ? v : 0, 0, 1) * 255);

/** @returns {Uint8Array} 16 bytes */
export function encodeInput(i, out = new Uint8Array(INPUT_LEN)) {
    const dv = new DataView(out.buffer, out.byteOffset, INPUT_LEN);
    dv.setUint8(0, PACKET_INPUT);
    dv.setUint8(1, i.flags & 7);
    dv.setUint16(2, i.seq & 0xffff, true);
    dv.setInt8(4, axis(i.lx));
    dv.setInt8(5, axis(i.ly));
    dv.setInt8(6, axis(i.rx));
    dv.setInt8(7, axis(i.ry));
    dv.setUint8(8, pedal(i.gas));
    dv.setUint8(9, pedal(i.brake));
    dv.setUint16(10, (i.handbrake ? HELD.handbrake : 0) | (i.fire ? HELD.fire : 0) | (i.horn ? HELD.horn : 0), true);
    let c = 0;
    for (let k = 0; k < COUNTERS.length; k++) c |= ((i.counters?.[k] ?? 0) & 0xf) << (4 * k);
    dv.setUint32(12, c >>> 0, true);
    return out;
}

/** Decodes a packet, or null when it is not a valid input packet (wrong length / type). */
export function decodeInput(buf) {
    const len = buf?.byteLength;
    if (len !== INPUT_LEN) return null;
    const u8 = buf instanceof ArrayBuffer ? new Uint8Array(buf) : new Uint8Array(buf.buffer, buf.byteOffset, len);
    const dv = new DataView(u8.buffer, u8.byteOffset, len);
    if (dv.getUint8(0) !== PACKET_INPUT) return null;
    const held = dv.getUint16(10, true);
    const packed = dv.getUint32(12, true);
    return {
        flags: dv.getUint8(1),
        seq: dv.getUint16(2, true),
        lx: Math.max(-1, dv.getInt8(4) / 127),
        ly: Math.max(-1, dv.getInt8(5) / 127),
        rx: Math.max(-1, dv.getInt8(6) / 127),
        ry: Math.max(-1, dv.getInt8(7) / 127),
        gas: dv.getUint8(8) / 255,
        brake: dv.getUint8(9) / 255,
        handbrake: !!(held & HELD.handbrake),
        fire: !!(held & HELD.fire),
        horn: !!(held & HELD.horn),
        counters: COUNTERS.map((_, k) => (packed >>> (4 * k)) & 0xf)
    };
}

/** Is sequence number `a` newer than `b` (16-bit wraparound)? */
export const seqNewer = (a, b) => a !== b && ((a - b) & 0xffff) < 0x8000;

/** Presses since `last` for one 4-bit counter (handles the 15 -> 0 wrap). */
export const edgeCount = (cur, last) => (cur - last) & 0xf;
