// Shared building blocks for the legacy-view wrappers (cars, peds): each field is a { get(eid), set(eid, v) } pair over
// a component array, installed as a property on the wrapper class so old code can keep saying `c.hp -= 5`.
export const num = (arr) => ({ kind: 'num', arr, get: (e) => arr[e], set: (e, v) => void (arr[e] = v) });
export const bool = (arr) => ({
    kind: 'bool',
    arr,
    get: (e) => arr[e] !== 0,
    set: (e, v) => void (arr[e] = v ? 1 : 0)
});
export const bit = (arr, m) => ({
    kind: 'bit',
    arr,
    m,
    get: (e) => (arr[e] & m) !== 0,
    set: (e, v) => void (v ? (arr[e] |= m) : (arr[e] &= ~m))
});
// A string drawn from a fixed list, stored as its index; unknown values fail loudly
export const en = (arr, list, name) => ({
    get: (e) => list[arr[e]],
    set: (e, v) => {
        const i = list.indexOf(v);
        if (i < 0) throw new Error(`unknown ${name}: ${v}`);
        arr[e] = i;
    }
});

// Plain numbers, bools and bits get direct getters / setters (no extra call); enums and derived fields go through
// their { get, set } pair.
export function installFields(Class, fields) {
    for (const [name, d] of Object.entries(fields)) {
        const arr = d.arr;
        const m = d.m;
        let get;
        let set;
        if (d.kind === 'num') {
            get = function () {
                return arr[this.eid];
            };
            set = function (v) {
                arr[this.eid] = v;
            };
        } else if (d.kind === 'bool') {
            get = function () {
                return arr[this.eid] !== 0;
            };
            set = function (v) {
                arr[this.eid] = v ? 1 : 0;
            };
        } else if (d.kind === 'bit') {
            get = function () {
                return (arr[this.eid] & m) !== 0;
            };
            set = function (v) {
                if (v) arr[this.eid] |= m;
                else arr[this.eid] &= ~m;
            };
        } else {
            get = function () {
                return d.get(this.eid);
            };
            set = function (v) {
                d.set(this.eid, v);
            };
        }
        Object.defineProperty(Class.prototype, name, { get, set, enumerable: true, configurable: true });
    }
}

// Turns a wrapper into a plain snapshot of its current values (own data properties shadow the accessors)
export function snapshotFields(obj, names) {
    const last = {};
    for (const name of names) last[name] = obj[name];
    for (const name of names)
        Object.defineProperty(obj, name, { value: last[name], writable: true, enumerable: true, configurable: true });
}
