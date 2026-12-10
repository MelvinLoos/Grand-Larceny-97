import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { initial, reducer } from '../studio/src/store.jsx';
import { classify, pruneUi, text } from '../studio/src/sync.js';

const read = (rel) => JSON.parse(readFileSync(new URL(`../src/data/${rel}`, import.meta.url), 'utf8'));
const campaign = () => ({
    npcs: read('npcs.json'),
    flags: read('flags.json'),
    factions: read('factions.json'),
    missions: Object.fromEntries(
        ['act1.pinkslip', 'act1.hookline', 'act1.skyrun'].map((id) => [id, read(`missions/${id}.json`)])
    )
});
const KEYS = (d) => ['npcs', 'flags', 'factions', ...Object.keys(d.missions).map((id) => `m:${id}`)];
const get = (d, k) => (k.startsWith('m:') ? d.missions[k.slice(2)] : d[k]);

function loaded() {
    const draft = campaign();
    const etags = Object.fromEntries(KEYS(draft).map((k) => [k, `"${k}-v1"`]));
    return reducer({ ...initial, status: 'ready' }, { type: 'loaded', draft, etags: etags, meta: {} });
}
// a local edit, the way the store's `edit` does it (clone, mutate, push the previous draft on the undo stack)
const edit = (s, fn) => {
    const draft = structuredClone(s.draft);
    fn(draft);
    return reducer(s, { type: 'edit', draft });
};
const PS = 'm:act1.pinkslip';
const external = (s, key, mutate, etag = '"ext"', force) => {
    const value = structuredClone(get(s.draft, key));
    mutate(value);
    return reducer(s, { type: 'external', key, value, etag, force });
};

describe('classify an external change', () => {
    const s = loaded();
    const dirty = edit(s, (d) => (d.missions['act1.pinkslip'].title = 'MINE'));
    it('ignores our own save echoing back, and a file we never had that is already gone', () => {
        expect(classify(s, { key: PS, etag: `"${PS}-v1"` })).toBe('ignore');
        expect(classify(s, { key: 'm:ghost', etag: null })).toBe('ignore');
    });
    it('reloads a clean file, adds an unknown mission, removes a deleted clean mission', () => {
        expect(classify(s, { key: PS, etag: '"new"' })).toBe('reload');
        expect(classify(s, { key: 'm:fresh', etag: '"new"' })).toBe('add');
        expect(classify(s, { key: PS, etag: null })).toBe('remove');
        expect(classify(s, { key: 'npcs', etag: null })).toBe('notice'); // a registry never silently vanishes
    });
    it('only notifies when the file has unsaved edits, and never touches it', () => {
        expect(classify(dirty, { key: PS, etag: '"new"' })).toBe('notice');
        expect(classify(dirty, { key: PS, etag: null })).toBe('notice');
        expect(classify(dirty, { key: 'm:act1.hookline', etag: '"new"' })).toBe('reload'); // other files are unaffected
    });
    it('defers while a save of that key is in flight (the watcher can beat the HTTP response)', () => {
        expect(classify(dirty, { key: PS, etag: '"mine"' }, new Set([PS]))).toBe('defer');
        // once the save is recorded, the echo carries the ETag we hold and is ignored
        const saved = reducer(dirty, {
            type: 'saved',
            files: { [PS]: { text: text(get(dirty.draft, PS)), etag: '"mine"' } }
        });
        expect(classify(saved, { key: PS, etag: '"mine"' }, new Set())).toBe('ignore');
    });
});

describe('external reducer', () => {
    it('shows the new file, records its ETag and rebases undo history so undo cannot resurrect stale content', () => {
        let s = loaded();
        s = edit(s, (d) => (d.missions['act1.hookline'].title = 'HOOK EDIT')); // dirty elsewhere
        s = edit(s, (d) => (d.missions['act1.pinkslip'].title = 'A')); // history that touches pinkslip...
        s = reducer(s, { type: 'saved', files: { [PS]: { text: text(get(s.draft, PS)), etag: '"s1"' } } }); // ...then saved
        s = external(s, PS, (m) => (m.title = 'AGENT'));
        expect(s.draft.missions['act1.pinkslip'].title).toBe('AGENT');
        expect(s.etags[PS]).toBe('"ext"');
        expect(s.saved[PS]).toBe(text(s.draft.missions['act1.pinkslip']));
        // the unsaved edit to the *other* file is untouched
        expect(s.draft.missions['act1.hookline'].title).toBe('HOOK EDIT');
        for (const snap of [...s.past, ...s.future]) expect(snap.missions['act1.pinkslip'].title).toBe('AGENT');
        // undo still works for the user's own edit, and never reverts the agent's text
        const undone = reducer(s, { type: 'undo' });
        expect(undone.draft.missions['act1.pinkslip'].title).toBe('AGENT');
        expect(undone.draft.missions['act1.hookline'].title).not.toBe('HOOK EDIT');
    });

    it('leaves a dirty file alone and raises a notice; Load theirs (force) discards only that file', () => {
        let s = edit(loaded(), (d) => (d.missions['act1.pinkslip'].title = 'MINE'));
        s = edit(s, (d) => (d.missions['act1.hookline'].title = 'KEEP ME'));
        const mine = s.draft;
        s = external(s, PS, (m) => (m.title = 'THEIRS'), '"ext2"');
        expect(s.draft).toBe(mine);
        expect(s.externalChanges).toEqual({ [PS]: '"ext2"' });
        expect(s.etags[PS]).toBe(`"${PS}-v1"`); // our save would 409: the conflict dialog stays the safety net
        s = external(s, PS, (m) => (m.title = 'THEIRS'), '"ext2"', true);
        expect(s.draft.missions['act1.pinkslip'].title).toBe('THEIRS');
        expect(s.draft.missions['act1.hookline'].title).toBe('KEEP ME');
        expect(s.externalChanges).toEqual({});
    });

    it('a save clears the notice for that file, and a mission deleted or added on disk follows through history', () => {
        let s = edit(loaded(), (d) => (d.missions['act1.pinkslip'].title = 'MINE'));
        s = external(s, PS, (m) => (m.title = 'THEIRS'));
        s = reducer(s, { type: 'saved', files: { [PS]: { text: text(get(s.draft, PS)), etag: '"w"' } } });
        expect(s.externalChanges).toEqual({});
        s = reducer(s, { type: 'view', view: { mode: 'mission', missionId: 'act1.skyrun' } });
        s = reducer(s, { type: 'externalRemove', key: 'm:act1.skyrun' });
        expect(s.draft.missions['act1.skyrun']).toBeUndefined();
        expect(s.view.mode).toBe('macro');
        for (const snap of s.past) expect(snap.missions['act1.skyrun']).toBeUndefined();
        const added = reducer(s, { type: 'external', key: 'm:new', value: { id: 'new' }, etag: '"n"' });
        expect(added.draft.missions.new).toEqual({ id: 'new' });
        expect(added.saved['m:new']).toBe(text({ id: 'new' }));
        expect(added.past.every((snap) => snap.missions.new)).toBe(true);
    });

    it('drops a selection that vanished with the reload', () => {
        const s = loaded();
        const view = { mode: 'mission', missionId: 'act1.pinkslip', tab: 'steps', dialogueKey: null };
        expect(pruneUi(s.draft, view, { kind: 'step', id: 'nope' }).selection).toBeNull();
        expect(pruneUi(s.draft, view, { kind: 'step', id: 'steal' }).selection).toEqual({ kind: 'step', id: 'steal' });
    });
});
