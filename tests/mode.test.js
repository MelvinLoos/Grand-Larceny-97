import { describe, expect, it } from 'vitest';
import { CAST_KEY, normalizeRoomCode, parseMode } from '../src/platform/mode.js';

const mem = (init = {}) => {
    const m = new Map(Object.entries(init));
    return {
        getItem: (k) => m.get(k) ?? null,
        setItem: (k, v) => m.set(k, String(v)),
        removeItem: (k) => m.delete(k),
        _m: m
    };
};

describe('room codes', () => {
    it('accepts 4 characters from the pairing alphabet, case-insensitively', () => {
        expect(normalizeRoomCode('abcd')).toBe('ABCD');
        expect(normalizeRoomCode(' k7m2 ')).toBe('K7M2');
    });
    it('rejects lookalikes, wrong lengths and junk', () => {
        for (const bad of ['ABC', 'ABCDE', 'AB0D', 'ABOD', 'AB1D', 'ABID', '', null, undefined, 'A B C'])
            expect(normalizeRoomCode(bad)).toBe(null);
    });
});

describe('parseMode', () => {
    it('reads ?pad= and #pad=, normalised; phone pad never also casts or lays out for TV', () => {
        expect(parseMode({ search: '?pad=k7m2' }).pad).toBe('K7M2');
        expect(parseMode({ hash: '#pad=K7M2' }).pad).toBe('K7M2');
        const m = parseMode({ search: '?pad=K7M2&cast=1&tv=1' });
        expect(m).toEqual({ pad: 'K7M2', cast: false, tv: false });
        expect(parseMode({ search: '?pad=nope' }).pad).toBe(null);
    });
    it('?cast=1 persists, ?cast=0 clears, otherwise the stored choice applies', () => {
        const s = mem();
        expect(parseMode({ search: '?cast=1', storage: s }).cast).toBe(true);
        expect(s.getItem(CAST_KEY)).toBe('1');
        expect(parseMode({ search: '', storage: s }).cast).toBe(true);
        expect(parseMode({ search: '?cast=0', storage: s }).cast).toBe(false);
        expect(s.getItem(CAST_KEY)).toBe(null);
        expect(parseMode({ search: '', storage: s }).cast).toBe(false);
    });
    it('survives blocked or missing storage', () => {
        const boom = () => {
            throw new Error('SecurityError');
        };
        const blocked = { getItem: boom, setItem: boom, removeItem: boom };
        expect(parseMode({ search: '?cast=1', storage: blocked }).cast).toBe(true);
        expect(parseMode({ search: '', storage: blocked }).cast).toBe(false);
        expect(parseMode({ search: '?cast=1' }).cast).toBe(true);
    });
    it('detects TV browsers from the user agent; ?tv= overrides; a TV never casts', () => {
        const tizen = 'Mozilla/5.0 (SMART-TV; Linux; Tizen 6.0) AppleWebKit/537.36 Chrome/76 TV Safari/537.36';
        expect(parseMode({ ua: tizen }).tv).toBe(true);
        expect(parseMode({ ua: 'Mozilla/5.0 (Web0S; Linux/SmartTV)' }).tv).toBe(true);
        expect(parseMode({ ua: 'Mozilla/5.0 (X11; Linux x86_64) Chrome/130' }).tv).toBe(false);
        expect(parseMode({ search: '?tv=1' }).tv).toBe(true);
        expect(parseMode({ search: '?tv=0', ua: tizen }).tv).toBe(false);
        expect(parseMode({ ua: tizen, storage: mem({ [CAST_KEY]: '1' }) }).cast).toBe(false);
    });
});
