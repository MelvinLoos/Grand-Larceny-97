import { describe, expect, it } from 'vitest';
import { tierFor } from '../src/platform/tier.js';

describe('layout tier', () => {
    it('portrait phones', () => {
        expect(tierFor(390, 844)).toBe('phone-p');
        expect(tierFor(360, 640)).toBe('phone-p');
    });
    it('short landscape is phone-l, even when wider than a portrait phone', () => {
        expect(tierFor(844, 390)).toBe('phone-l');
        expect(tierFor(915, 412)).toBe('phone-l');
    });
    it('tablets and desktops are desk', () => {
        expect(tierFor(768, 1024)).toBe('desk');
        expect(tierFor(1440, 900)).toBe('desk');
        expect(tierFor(1280, 720)).toBe('desk');
    });
    it('a TV host is tv at any size', () => {
        expect(tierFor(1920, 1080, true)).toBe('tv');
        expect(tierFor(960, 540, true)).toBe('tv');
    });
});
