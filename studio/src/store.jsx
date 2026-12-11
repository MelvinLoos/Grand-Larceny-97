import { createContext, useCallback, useContext, useEffect, useMemo, useReducer, useRef } from 'react';
import { validateCampaign } from '@game/sim/missions/validate.js';
import { api } from './api.js';
import { classify, getFile, isDirty, isMission, pathOf, pruneUi, rebase, swapFile, text } from './sync.js';

// --- STUDIO STORE ---
// The whole campaign lives in one `draft` object. Every edit clones it, applies a mutation and pushes the previous draft
// on the undo stack, so undo/redo is just a pointer swap. A file is "dirty" when its JSON differs from the text we last
// loaded or saved; Save writes only dirty files, each guarded by the ETag we last saw (a 409 opens the conflict dialog).

const Ctx = createContext(null);
export const useStudio = () => useContext(Ctx);

const REGISTRY_KEYS = ['npcs', 'flags', 'factions', 'world', 'favors'];
export const fileKeys = (draft) => [...REGISTRY_KEYS, ...Object.keys(draft.missions).map((id) => `m:${id}`)];
const registryEtags = (tags) => Object.fromEntries(REGISTRY_KEYS.map((k) => [k, tags[k]]));
const HISTORY = 100;

export const initial = {
    status: 'loading',
    error: null,
    draft: null,
    saved: {},
    etags: {},
    meta: null,
    issues: [],
    past: [],
    future: [],
    view: { mode: 'macro', missionId: null, tab: 'steps', dialogueKey: null, group: 'none' },
    selection: null,
    conflict: null,
    saveIssues: [],
    externalChanges: {}, // key -> etag | null: files that changed on disk while the Studio holds unsaved edits to them
    busy: false,
    message: ''
};

export function reducer(s, a) {
    switch (a.type) {
        case 'loaded': {
            const { draft, etags, meta } = a;
            const saved = {};
            for (const k of fileKeys(draft)) saved[k] = text(getFile(draft, k));
            return {
                ...s,
                status: 'ready',
                draft,
                saved,
                etags,
                meta,
                past: [],
                future: [],
                selection: null,
                conflict: null,
                saveIssues: [],
                externalChanges: {}
            };
        }
        case 'error':
            return { ...s, status: 'error', error: a.error };
        case 'edit':
            return { ...s, draft: a.draft, past: [...s.past, s.draft].slice(-HISTORY), future: [], saveIssues: [] };
        case 'undo':
            return s.past.length
                ? { ...s, draft: s.past[s.past.length - 1], past: s.past.slice(0, -1), future: [s.draft, ...s.future] }
                : s;
        case 'redo':
            return s.future.length
                ? { ...s, draft: s.future[0], future: s.future.slice(1), past: [...s.past, s.draft] }
                : s;
        case 'view':
            return { ...s, view: { ...s.view, ...a.view }, selection: a.keepSelection ? s.selection : null };
        case 'select':
            return { ...s, selection: a.selection };
        case 'issues':
            return { ...s, issues: a.issues };
        case 'saved': {
            const saved = { ...s.saved };
            const etags = { ...s.etags };
            for (const [k, v] of Object.entries(a.files)) {
                saved[k] = v.text;
                etags[k] = v.etag;
            }
            for (const k of a.removed ?? []) {
                delete saved[k];
                delete etags[k];
            }
            // what we just wrote is the newest version of those files: a notice about an older one is moot (a newer
            // external write arrives as its own event and raises its own notice)
            const externalChanges = { ...s.externalChanges };
            for (const k of [...Object.keys(a.files), ...(a.removed ?? [])]) delete externalChanges[k];
            return {
                ...s,
                saved,
                etags,
                externalChanges,
                conflict: null,
                busy: false,
                saveIssues: a.saveIssues ?? [],
                message: a.message ?? ''
            };
        }
        case 'replaceFile': {
            // Reload one file from disk, discarding the local edits to it.
            const draft = structuredClone(s.draft);
            if (a.key.startsWith('m:')) draft.missions[a.key.slice(2)] = a.value;
            else draft[a.key] = a.value;
            return {
                ...s,
                draft,
                saved: { ...s.saved, [a.key]: text(a.value) },
                etags: { ...s.etags, [a.key]: a.etag },
                externalChanges: Object.fromEntries(Object.entries(s.externalChanges).filter(([k]) => k !== a.key)),
                conflict: null,
                busy: false,
                message: `Reloaded ${a.key} from disk`
            };
        }
        case 'conflict':
            return { ...s, conflict: a.conflict, busy: false };
        case 'busy':
            return { ...s, busy: a.busy, message: a.message ?? s.message };
        case 'fail':
            return { ...s, busy: false, message: a.message, saveIssues: a.issues ?? [] };
        case 'removeMission': {
            const draft = structuredClone(s.draft);
            delete draft.missions[a.id];
            const saved = { ...s.saved };
            const etags = { ...s.etags };
            delete saved[`m:${a.id}`];
            delete etags[`m:${a.id}`];
            return {
                ...s,
                draft,
                saved,
                etags,
                past: [],
                future: [],
                view: { ...s.view, mode: 'macro', missionId: null },
                selection: null,
                busy: false,
                message: `Deleted ${a.id}`
            };
        }
        case 'addMission': {
            const draft = structuredClone(s.draft);
            draft.missions[a.id] = a.value;
            return {
                ...s,
                draft,
                saved: { ...s.saved, [`m:${a.id}`]: text(a.value) },
                etags: { ...s.etags, [`m:${a.id}`]: a.etag },
                busy: false,
                message: `Created draft ${a.id}`
            };
        }
        case 'tick':
            return { ...s };
        case 'externalNotice':
            return { ...s, externalChanges: { ...s.externalChanges, [a.key]: a.etag } };
        case 'dismissExternal': {
            const externalChanges = { ...s.externalChanges };
            delete externalChanges[a.key];
            return { ...s, externalChanges };
        }
        case 'external': {
            // A file changed on disk (an agent over MCP, an editor). Clean here -> show it, rebasing undo history; dirty
            // here -> only tell the user, unless they chose to take the disk copy (`force`).
            const { key, value, etag, force } = a;
            if (!force && isDirty(s, key)) return { ...s, externalChanges: { ...s.externalChanges, [key]: etag } };
            const externalChanges = { ...s.externalChanges };
            delete externalChanges[key];
            const draft = swapFile(s.draft, key, value);
            return {
                ...s,
                draft,
                past: rebase(s.past, key, value, draft, 'past'),
                future: rebase(s.future, key, value, draft, 'future'),
                saved: { ...s.saved, [key]: text(value) },
                etags: { ...s.etags, [key]: etag },
                externalChanges,
                conflict: s.conflict?.key === key ? null : s.conflict,
                ...pruneUi(draft, s.view, s.selection),
                message: `${isMission(key) ? key.slice(2) : key} changed on disk: reloaded`
            };
        }
        case 'externalRemove': {
            const { key } = a;
            const draft = swapFile(s.draft, key, undefined);
            const saved = { ...s.saved };
            const etags = { ...s.etags };
            const externalChanges = { ...s.externalChanges };
            delete saved[key];
            delete etags[key];
            delete externalChanges[key];
            return {
                ...s,
                draft,
                past: rebase(s.past, key, undefined, draft, 'past'),
                future: rebase(s.future, key, undefined, draft, 'future'),
                saved,
                etags,
                externalChanges,
                conflict: s.conflict?.key === key ? null : s.conflict,
                ...pruneUi(draft, s.view, s.selection),
                message: `${key.slice(2)} was deleted on disk`
            };
        }
        default:
            return s;
    }
}

export function StudioProvider({ children }) {
    const [state, dispatch] = useReducer(reducer, initial);
    const ref = useRef(state);
    ref.current = state;

    const load = useCallback(async () => {
        const r = await api.campaign();
        if (!r.ok) return dispatch({ type: 'error', error: r.data?.error ?? `HTTP ${r.status}` });
        const { meta, ...draft } = r.data;
        const { etags: tags, ...world } = meta;
        const etags = registryEtags(tags);
        for (const [id, e] of Object.entries(tags.missions)) etags[`m:${id}`] = e;
        dispatch({ type: 'loaded', draft, etags, meta: world });
    }, []);
    useEffect(() => {
        load();
    }, [load]);

    // ---- live sync with the disk -----------------------------------------------------------------------------------
    // `inFlight`: keys with a write outstanding. A file watcher can push its event before our own HTTP response lands, so
    // events for those keys wait (`deferred`) and are classified again once the save has been recorded.
    const inFlight = useRef(new Set());
    const deferred = useRef(new Map());
    const guarded = useCallback(async (keys, fn) => {
        for (const k of keys) inFlight.current.add(k);
        try {
            return await fn();
        } finally {
            for (const k of keys) inFlight.current.delete(k);
            dispatch({ type: 'tick' }); // re-render, so the replay below sees the saved ETags
        }
    }, []);

    const handleExternal = useCallback(async (ev) => {
        const s = ref.current;
        if (s.status !== 'ready') return;
        const what = classify(s, ev, inFlight.current);
        if (what === 'defer') return void deferred.current.set(ev.key, ev);
        if (what === 'ignore') return;
        if (what === 'remove') return dispatch({ type: 'externalRemove', key: ev.key });
        if (what === 'notice') return dispatch({ type: 'externalNotice', key: ev.key, etag: ev.etag });
        const r = await api.file(pathOf(ev.key)); // reload | add
        if (r.ok) dispatch({ type: 'external', key: ev.key, value: r.data, etag: r.etag });
    }, []);

    useEffect(() => {
        // replay what arrived during a save, once nothing is in flight for that key
        for (const [key, ev] of [...deferred.current]) {
            if (inFlight.current.has(key)) continue;
            deferred.current.delete(key);
            handleExternal(ev);
        }
    });

    useEffect(() => {
        const hot = import.meta.hot;
        if (!hot) return undefined;
        const onFile = (ev) => handleExternal(ev);
        // after a dropped connection nothing was pushed: compare every file against the server
        const onConnect = async () => {
            const s = ref.current;
            if (s.status !== 'ready') return;
            const r = await api.campaign();
            if (!r.ok) return;
            const tags = r.data.meta.etags;
            const now = registryEtags(tags);
            for (const [id, e] of Object.entries(tags.missions)) now[`m:${id}`] = e;
            for (const key of new Set([...Object.keys(now), ...Object.keys(ref.current.etags)])) {
                handleExternal({ key, etag: now[key] ?? null });
            }
        };
        hot.on('studio:file', onFile);
        hot.on('vite:ws:connect', onConnect);
        return () => {
            hot.off('studio:file', onFile);
            hot.off('vite:ws:connect', onConnect);
        };
    }, [handleExternal]);

    const loadTheirs = useCallback(async (key) => {
        if (ref.current.externalChanges[key] === null) return dispatch({ type: 'externalRemove', key });
        const r = await api.file(pathOf(key));
        if (r.ok) dispatch({ type: 'external', key, value: r.data, etag: r.etag, force: true });
        else dispatch({ type: 'fail', message: `could not reload ${key}` });
    }, []);

    // Live validation: the server runs the very same validateCampaign that `npm run missions:graph:check` runs.
    useEffect(() => {
        if (!state.draft) return undefined;
        const t = setTimeout(async () => {
            const r = await api.validate(state.draft);
            if (r.ok) dispatch({ type: 'issues', issues: r.data.issues });
        }, 300);
        return () => clearTimeout(t);
    }, [state.draft]);

    const edit = useCallback((fn) => {
        const draft = structuredClone(ref.current.draft);
        fn(draft);
        dispatch({ type: 'edit', draft });
    }, []);

    const dirtyKeys = useMemo(() => {
        if (!state.draft) return [];
        return fileKeys(state.draft).filter((k) => state.saved[k] !== text(getFile(state.draft, k)));
    }, [state.draft, state.saved]);

    const saveAll = useCallback(() => {
        const s = ref.current;
        const keys = fileKeys(s.draft).filter((k) => s.saved[k] !== text(getFile(s.draft, k)));
        return guarded(keys, () => saveFiles(s, keys));
    }, [guarded]);

    // Writes `keys` one by one, each guarded by the ETag we last saw. All of them stay in flight until the result is
    // recorded: the watcher's echo of an early file must not look like an outside edit while a later one is still saving.
    const saveFiles = async (s, keys) => {
        dispatch({ type: 'busy', busy: true, message: 'Saving…' });
        const files = {};
        // whatever was written before a failure is still on disk: record it, or the next save would 409 on it
        const stop = (action) => {
            if (Object.keys(files).length) dispatch({ type: 'saved', files, message: '' });
            return dispatch(action);
        };
        for (const k of keys) {
            const value = getFile(s.draft, k);
            const r = await api.put(pathOf(k), value, s.etags[k]);
            if (r.status === 409)
                return stop({ type: 'conflict', conflict: { key: k, serverEtag: r.data?.etag ?? null, value } });
            if (r.status === 422)
                return stop({
                    type: 'fail',
                    message: `${k} was rejected: the schema is wrong`,
                    issues: r.data.issues
                });
            if (!r.ok) return stop({ type: 'fail', message: `${k}: ${r.data?.error ?? r.status}` });
            files[k] = { text: text(value), etag: r.etag };
        }
        dispatch({
            type: 'saved',
            files,
            message: Object.keys(files).length ? `Saved ${Object.keys(files).length} file(s)` : 'Nothing to save'
        });
    };

    const resolveConflict = useCallback(
        (choice) => {
            const { key, serverEtag, value } = ref.current.conflict;
            return guarded([key], async () => {
                dispatch({ type: 'busy', busy: true });
                if (choice === 'reload') {
                    const r = await api.file(pathOf(key));
                    if (r.ok) dispatch({ type: 'replaceFile', key, value: r.data, etag: r.etag });
                    else dispatch({ type: 'fail', message: `could not reload ${key}` });
                    return;
                }
                const r = await api.put(pathOf(key), value, serverEtag);
                if (r.ok)
                    dispatch({
                        type: 'saved',
                        files: { [key]: { text: text(value), etag: r.etag } },
                        message: `Overwrote ${key} on disk`
                    });
                else
                    dispatch({ type: 'fail', message: `${key}: ${r.data?.error ?? r.status}`, issues: r.data?.issues });
            });
        },
        [guarded]
    );

    const createMission = useCallback(
        (id, title) =>
            guarded([`m:${id}`], async () => {
                dispatch({ type: 'busy', busy: true });
                const r = await api.create(id, title);
                if (!r.ok) return dispatch({ type: 'fail', message: `create failed: ${r.data?.error ?? r.status}` });
                const g = await api.file(`/missions/${id}`);
                dispatch({ type: 'addMission', id, value: g.data, etag: g.etag });
                dispatch({ type: 'view', view: { mode: 'mission', missionId: id, tab: 'steps' } });
            }),
        [guarded]
    );

    const deleteMission = useCallback(
        (id) =>
            guarded([`m:${id}`], async () => {
                dispatch({ type: 'busy', busy: true });
                const r = await api.remove(id, ref.current.etags[`m:${id}`]);
                if (r.ok) dispatch({ type: 'removeMission', id });
                else if (r.status === 409)
                    dispatch({ type: 'fail', message: `${id} changed on disk: reload before deleting` });
                else dispatch({ type: 'fail', message: `delete failed: ${r.data?.error ?? r.status}` });
            }),
        [guarded]
    );

    const value = useMemo(
        () => ({
            ...state,
            dirtyKeys,
            edit,
            saveAll,
            resolveConflict,
            createMission,
            deleteMission,
            reload: load,
            loadTheirs,
            dismissExternal: (key) => dispatch({ type: 'dismissExternal', key }),
            undo: () => dispatch({ type: 'undo' }),
            redo: () => dispatch({ type: 'redo' }),
            setView: (view, keepSelection) => dispatch({ type: 'view', view, keepSelection }),
            select: (selection) => dispatch({ type: 'select', selection })
        }),
        [state, dirtyKeys, edit, saveAll, resolveConflict, createMission, deleteMission, load, loadTheirs]
    );
    return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

/**
 * Why `missionId` cannot be flipped to live right now: the errors the validator reports under it once it is live and
 * that come from the runtime not implementing something yet (a Phase 4 archetype, effect or location).
 */
export function liveBlockers(draft, meta, missionId) {
    const probe = structuredClone(draft);
    probe.missions[missionId].status = 'live';
    const base = `/missions/${missionId}`;
    return validateCampaign(probe, meta).filter(
        (i) =>
            i.severity === 'error' &&
            i.code.startsWith('unimplemented-') &&
            (i.path === base || i.path.startsWith(`${base}/`))
    );
}
