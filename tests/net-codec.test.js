import { describe, expect, it } from 'vitest';
import { COUNTERS, INPUT_LEN, decodeInput, edgeCount, encodeInput, seqNewer } from '../src/net/codec.js';

const base = {
    flags: 0,
    seq: 0,
    lx: 0,
    ly: 0,
    rx: 0,
    ry: 0,
    gas: 0,
    brake: 0,
    handbrake: false,
    fire: false,
    horn: false,
    counters: []
};

describe('input packet codec', () => {
    it('is exactly 16 bytes and round-trips every field (within quantisation)', () => {
        const buf = encodeInput({
            ...base,
            flags: 5,
            seq: 513,
            lx: -0.5,
            ly: 1,
            rx: 0.25,
            ry: -1,
            gas: 0.5,
            brake: 1,
            handbrake: true,
            horn: true,
            counters: [1, 2, 3, 4, 5, 6, 7, 15]
        });
        expect(buf.byteLength).toBe(INPUT_LEN);
        const p = decodeInput(buf);
        expect(p.flags).toBe(5);
        expect(p.seq).toBe(513);
        expect(p.lx).toBeCloseTo(-0.5, 2);
        expect(p.ly).toBe(1);
        expect(p.rx).toBeCloseTo(0.25, 2);
        expect(p.ry).toBe(-1);
        expect(p.gas).toBeCloseTo(0.5, 2);
        expect(p.brake).toBe(1);
        expect([p.handbrake, p.fire, p.horn]).toEqual([true, false, true]);
        expect(p.counters).toEqual([1, 2, 3, 4, 5, 6, 7, 15]);
        expect(COUNTERS).toHaveLength(8);
    });

    it('clamps out-of-range and non-finite values instead of wrapping', () => {
        const p = decodeInput(encodeInput({ ...base, lx: 9, ly: -9, rx: NaN, gas: 3, brake: -2, counters: [31, 16] }));
        expect([p.lx, p.ly, p.rx]).toEqual([1, -1, 0]);
        expect([p.gas, p.brake]).toEqual([1, 0]);
        expect(p.counters[0]).toBe(15); // counters are 4 bits: masked
        expect(p.counters[1]).toBe(0);
    });

    it('wraps the sequence number to 16 bits', () => {
        expect(decodeInput(encodeInput({ ...base, seq: 0x10005 })).seq).toBe(5);
    });

    it('rejects wrong length, wrong type and junk', () => {
        expect(decodeInput(new Uint8Array(15))).toBe(null);
        expect(decodeInput(new Uint8Array(17))).toBe(null);
        const bad = encodeInput(base);
        bad[0] = 0x02;
        expect(decodeInput(bad)).toBe(null);
        expect(decodeInput(null)).toBe(null);
        expect(decodeInput('hello')).toBe(null);
        expect(decodeInput(encodeInput(base).buffer)).not.toBe(null); // a raw ArrayBuffer is fine
    });

    it('seqNewer handles wraparound and duplicates', () => {
        expect(seqNewer(5, 4)).toBe(true);
        expect(seqNewer(4, 5)).toBe(false);
        expect(seqNewer(5, 5)).toBe(false);
        expect(seqNewer(0, 0xffff)).toBe(true); // wrapped forward
        expect(seqNewer(0xffff, 0)).toBe(false);
        expect(seqNewer(0x8000, 0)).toBe(false); // exactly half the range is "behind"
    });

    it('edgeCount counts presses across the 15 -> 0 wrap', () => {
        expect(edgeCount(3, 3)).toBe(0);
        expect(edgeCount(4, 3)).toBe(1);
        expect(edgeCount(0, 15)).toBe(1);
        expect(edgeCount(1, 15)).toBe(2);
        expect(edgeCount(15, 0)).toBe(15);
    });
});
