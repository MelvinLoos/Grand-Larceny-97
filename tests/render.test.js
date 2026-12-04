import { describe, expect, it } from 'vitest';
import { packAtlas } from '../src/render/atlas.js';
import { PAGE_PX, PageCache, pageKey, pageOrigin, pagesFor } from '../src/render/decalpages.js';
import { LAYERS, createLayers } from '../src/render/layers.js';

describe('layer order', () => {
    it('is the 16-layer stack from the spec, bottom to top', () => {
        expect(LAYERS).toMatchInlineSnapshot(`
          [
            "water",
            "ground",
            "decals",
            "wet",
            "groundProps",
            "street",
            "deck",
            "upper",
            "projectiles",
            "particles",
            "air",
            "screen",
            "light",
            "weather",
            "paper",
            "uiWorld",
          ]
        `);
    });
    it('createLayers adds one container per layer in that order', () => {
        class C {
            constructor() {
                this.children = [];
            }
            addChild(c) {
                this.children.push(c);
                return c;
            }
        }
        const parent = new C();
        const l = createLayers(C, parent);
        expect(parent.children.map((c) => c.label)).toEqual(LAYERS);
        expect(Object.keys(l)).toEqual(LAYERS);
    });
});

describe('atlas packer', () => {
    const items = Array.from({ length: 60 }, (_, i) => ({ key: `s${i}`, w: 20 + (i % 7) * 9, h: 18 + (i % 5) * 11 }));
    it('places every sprite inside the atlas, with no overlaps', () => {
        const { rects, size } = packAtlas(items, 512);
        expect(Object.keys(rects)).toHaveLength(60);
        const r = Object.values(rects);
        for (const a of r) {
            expect(a.x).toBeGreaterThanOrEqual(0);
            expect(a.x + a.w).toBeLessThanOrEqual(size);
            expect(a.y + a.h).toBeLessThanOrEqual(size);
        }
        for (let i = 0; i < r.length; i++)
            for (let j = i + 1; j < r.length; j++) {
                const a = r[i];
                const b = r[j];
                const apart = a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y;
                expect(apart).toBe(true);
            }
    });
    it('is deterministic and refuses overflow', () => {
        expect(packAtlas(items, 512)).toEqual(packAtlas([...items].reverse(), 512));
        expect(() => packAtlas(items, 64)).toThrow(/full|wider/);
    });
});

describe('decal page cache', () => {
    it('keys 512 px pages and maps them back to their origin', () => {
        const k = pageKey(1030, 2100);
        expect(pageOrigin(k)).toEqual({ x: 1024, y: 2048 });
        expect(PAGE_PX).toBe(512);
        expect(pagesFor(510, 510, 10).length).toBe(4); // a decal on a corner touches four pages
        expect(pagesFor(100, 100, 10).length).toBe(1);
    });
    it('evicts least recently used pages and destroys their textures', () => {
        const destroyed = [];
        const cache = new PageCache(3);
        const make = (k) => ({ k, destroy: () => destroyed.push(k) });
        for (const k of [1, 2, 3]) cache.touch(k, make);
        cache.touch(1, make); // 1 is fresh again
        cache.touch(4, make); // evicts 2
        expect(cache.has(2)).toBe(false);
        expect(destroyed).toEqual([2]);
        expect([...cache.map.keys()]).toEqual([3, 1, 4]);
        expect(cache.size).toBe(3);
    });
    it('re-bakes an evicted page on demand', () => {
        const cache = new PageCache(1);
        let bakes = 0;
        const make = () => ({ n: ++bakes });
        cache.touch(1, make);
        cache.touch(2, make);
        cache.touch(1, make);
        expect(bakes).toBe(3);
    });
    it('drops a single page on demand so a broken barrier re-bakes it', () => {
        const destroyed = [];
        const cache = new PageCache(4);
        const make = (k) => ({ k, destroy: () => destroyed.push(k) });
        for (const k of [1, 2, 3]) cache.touch(k, make);
        expect(cache.delete(2)).toBe(true);
        expect(cache.delete(2)).toBe(false);
        expect(destroyed).toEqual([2]);
        expect([...cache.map.keys()]).toEqual([1, 3]);
        let bakes = 0;
        cache.touch(2, () => ({ n: ++bakes }));
        expect(bakes).toBe(1);
    });
});
