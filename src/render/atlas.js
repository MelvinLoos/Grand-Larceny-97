// Shelf packer for the texture atlas (spec §6.4): sprites are placed left to right on shelves, tallest first, with a
// 1 px gutter so linear sampling never bleeds a neighbour. Pure data in, rectangles out: the GPU upload is elsewhere.
export function packAtlas(items, size = 1024, gutter = 1) {
    const sorted = [...items].sort((a, b) => b.h - a.h || a.key.localeCompare(b.key));
    const rects = {};
    let x = 0;
    let y = 0;
    let shelf = 0;
    for (const it of sorted) {
        if (it.w + gutter > size) throw new Error(`sprite ${it.key} wider than the atlas`);
        if (x + it.w + gutter > size) {
            x = 0;
            y += shelf + gutter;
            shelf = 0;
        }
        if (y + it.h + gutter > size) throw new Error('atlas full');
        rects[it.key] = { x, y, w: it.w, h: it.h };
        x += it.w + gutter;
        shelf = Math.max(shelf, it.h);
    }
    return { size, rects, used: y + shelf };
}
