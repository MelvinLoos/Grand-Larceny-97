import { createContext, useCallback, useContext, useEffect, useMemo, useReducer, useRef } from 'react';
import { validateCampaign } from '@game/sim/missions/validate.js';
import { api } from './api.js';

// --- STUDIO STORE ---
// The whole campaign lives in one `draft` object. Every edit clones it, applies a mutation and pushes the previous draft
// on the undo stack, so undo/redo is just a pointer swap. A file is "dirty" when its JSON differs from the text we last
// loaded or saved; Save writes only dirty files, each guarded by the ETag we last saw (a 409 opens the conflict dialog).

const Ctx = createContext(null);
export const useStudio = () => useContext(Ctx);

export const fileKeys = (draft) => ['npcs', 'flags', 'factions', ...Object.keys(draft.missions).map((id) => `m:${id}`)];
const getFile = (draft, key) => (key.startsWith('m:') ? draft.missions[key.slice(2)] : draft[key]);
const pathOf = (key) => (key.startsWith('m:') ? `/missions/${key.slice(2)}` : `/${key}`);
const text = (v) => JSON.stringify(v);
const HISTORY = 100;

const initial = {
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
    busy: false,
    message: ''
};

function reducer(s, a) {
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
                saveIssues: []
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
            return {
                ...s,
                saved,
                etags,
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
        const etags = { npcs: tags.npcs, flags: tags.flags, factions: tags.factions };
        for (const [id, e] of Object.entries(tags.missions)) etags[`m:${id}`] = e;
        dispatch({ type: 'loaded', draft, etags, meta: world });
    }, []);
    useEffect(() => {
        load();
    }, [load]);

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

    const saveAll = useCallback(async () => {
        const s = ref.current;
        dispatch({ type: 'busy', busy: true, message: 'Saving…' });
        const files = {};
        for (const k of fileKeys(s.draft)) {
            if (s.saved[k] === text(getFile(s.draft, k))) continue;
            const value = getFile(s.draft, k);
            const r = await api.put(pathOf(k), value, s.etags[k]);
            if (r.status === 409)
                return dispatch({ type: 'conflict', conflict: { key: k, serverEtag: r.data?.etag ?? null, value } });
            if (r.status === 422)
                return dispatch({
                    type: 'fail',
                    message: `${k} was rejected: the schema is wrong`,
                    issues: r.data.issues
                });
            if (!r.ok) return dispatch({ type: 'fail', message: `${k}: ${r.data?.error ?? r.status}` });
            files[k] = { text: text(value), etag: r.etag };
        }
        dispatch({
            type: 'saved',
            files,
            message: Object.keys(files).length ? `Saved ${Object.keys(files).length} file(s)` : 'Nothing to save'
        });
    }, []);

    const resolveConflict = useCallback(async (choice) => {
        const { key, serverEtag, value } = ref.current.conflict;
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
        else dispatch({ type: 'fail', message: `${key}: ${r.data?.error ?? r.status}`, issues: r.data?.issues });
    }, []);

    const createMission = useCallback(async (id, title) => {
        dispatch({ type: 'busy', busy: true });
        const r = await api.create(id, title);
        if (!r.ok) return dispatch({ type: 'fail', message: `create failed: ${r.data?.error ?? r.status}` });
        const g = await api.file(`/missions/${id}`);
        dispatch({ type: 'addMission', id, value: g.data, etag: g.etag });
        dispatch({ type: 'view', view: { mode: 'mission', missionId: id, tab: 'steps' } });
    }, []);

    const deleteMission = useCallback(async (id) => {
        dispatch({ type: 'busy', busy: true });
        const r = await api.remove(id, ref.current.etags[`m:${id}`]);
        if (r.ok) dispatch({ type: 'removeMission', id });
        else if (r.status === 409) dispatch({ type: 'fail', message: `${id} changed on disk: reload before deleting` });
        else dispatch({ type: 'fail', message: `delete failed: ${r.data?.error ?? r.status}` });
    }, []);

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
            undo: () => dispatch({ type: 'undo' }),
            redo: () => dispatch({ type: 'redo' }),
            setView: (view, keepSelection) => dispatch({ type: 'view', view, keepSelection }),
            select: (selection) => dispatch({ type: 'select', selection })
        }),
        [state, dirtyKeys, edit, saveAll, resolveConflict, createMission, deleteMission, load]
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
