// Global ColorTable: render-only pools and decals store a u8 index instead of a CSS colour string. Colours are
// interned on first use (the game uses well under 150 distinct ones); the table is append-only so ids are stable.
export const colorStr = ['#000000']; // id 0 = fallback
const ids = new Map([['#000000', 0]]);

export function colorId(str) {
    let id = ids.get(str);
    if (id === undefined) {
        if (colorStr.length > 255) {
            if (import.meta.env?.DEV) console.warn('ColorTable full, falling back for', str);
            return 0;
        }
        id = colorStr.length;
        colorStr.push(str);
        ids.set(str, id);
    }
    return id;
}
