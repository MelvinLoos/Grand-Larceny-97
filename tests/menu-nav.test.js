import { describe, expect, it } from 'vitest';
import { normalizedCode } from '../src/input/remote-keys.js';
import { pickGrid, pickNext } from '../src/input/spatial-nav.js';

const box = (id, x, y, w = 100, h = 40) => ({ id, x, y, w, h });

describe('pickNext (D-pad focus)', () => {
    // a 2-column menu: a b / c d, plus a wide button e underneath
    const rects = [box('a', 0, 0), box('b', 200, 0), box('c', 0, 100), box('d', 200, 100), box('e', 0, 200, 300)];
    it('moves along the pressed axis', () => {
        expect(pickNext(rects, 'a', 'ArrowRight')).toBe('b');
        expect(pickNext(rects, 'a', 'ArrowDown')).toBe('c');
        expect(pickNext(rects, 'd', 'ArrowLeft')).toBe('c');
        expect(pickNext(rects, 'd', 'ArrowUp')).toBe('b');
    });
    it('prefers the aligned neighbour over a nearer off-axis one', () => {
        const r = [box('from', 0, 0), box('near-off', 150, 60), box('far-aligned', 250, 0)];
        expect(pickNext(r, 'from', 'ArrowRight')).toBe('far-aligned');
    });
    it('stays put at an edge and picks the first item when nothing is focused', () => {
        expect(pickNext(rects, 'a', 'ArrowLeft')).toBe('a');
        expect(pickNext(rects, 'a', 'ArrowUp')).toBe('a');
        expect(pickNext(rects, null, 'ArrowDown')).toBe('a');
        expect(pickNext([], null, 'ArrowDown')).toBe(null);
    });
});

describe('TV remote key normalisation', () => {
    it('maps vendor Back keys to Escape', () => {
        expect(normalizedCode({ key: 'GoBack', code: '' })).toBe('Escape');
        expect(normalizedCode({ key: 'XF86Back', code: '' })).toBe('Escape');
        expect(normalizedCode({ key: '', code: '', keyCode: 461 })).toBe('Escape'); // webOS
        expect(normalizedCode({ key: '', code: '', keyCode: 10009 })).toBe('Escape'); // Tizen
    });
    it('Backspace is Back only outside the game and outside text fields', () => {
        expect(normalizedCode({ key: 'Backspace', code: 'Backspace' }, { inPlay: false })).toBe('Escape');
        expect(normalizedCode({ key: 'Backspace', code: 'Backspace' }, { inPlay: true })).toBe(null);
        expect(normalizedCode({ key: 'Backspace', code: 'Backspace' }, { inField: true })).toBe(null);
    });
    it('fills in a missing code from key / keyCode', () => {
        expect(normalizedCode({ key: 'ArrowUp', code: '' })).toBe('ArrowUp');
        expect(normalizedCode({ key: 'Unidentified', code: '', keyCode: 13 })).toBe('Enter');
        expect(normalizedCode({ key: 'ArrowUp', code: 'ArrowUp' })).toBe(null);
        expect(normalizedCode({ key: 'a', code: 'KeyA' })).toBe(null);
    });
});

describe('pickGrid (row / column D-pad order)', () => {
    // pause menu: header row (title-side tabs + close) above a 2-column grid with an odd last row
    const rects = [
        box('game', 500, 10, 70, 30),
        box('guide', 580, 10, 70, 30),
        box('x', 660, 8, 34, 34),
        box('resume', 0, 100, 340),
        box('sound', 360, 100, 340),
        box('cast', 0, 160, 340),
        box('steer', 360, 160, 340),
        box('restart', 0, 220, 340)
    ];
    it('steps along a row and stops at its ends', () => {
        expect(pickGrid(rects, 'game', 'ArrowRight')).toBe('guide');
        expect(pickGrid(rects, 'guide', 'ArrowRight')).toBe('x');
        expect(pickGrid(rects, 'x', 'ArrowRight')).toBe('x');
        expect(pickGrid(rects, 'resume', 'ArrowLeft')).toBe('resume');
    });
    it('moves between rows keeping the column', () => {
        expect(pickGrid(rects, 'resume', 'ArrowDown')).toBe('cast');
        expect(pickGrid(rects, 'sound', 'ArrowDown')).toBe('steer');
        expect(pickGrid(rects, 'steer', 'ArrowDown')).toBe('restart');
        expect(pickGrid(rects, 'restart', 'ArrowDown')).toBe('restart');
        expect(pickGrid(rects, 'steer', 'ArrowUp')).toBe('sound');
    });
    it('reaches the header from the top row and back', () => {
        expect(pickGrid(rects, 'sound', 'ArrowUp')).toBe('game');
        expect(pickGrid(rects, 'x', 'ArrowDown')).toBe('sound');
        expect(pickGrid(rects, 'game', 'ArrowDown')).toBe('sound'); // the column right below it
    });
});
