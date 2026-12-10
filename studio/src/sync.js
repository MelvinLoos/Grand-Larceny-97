// Pure helpers for external (on-disk) changes: what the Studio does when a file changes under it. No React, no fetch.
// The server (studio/server/plugin.js) pushes `{ key, etag | null }` over Vite's dev websocket whenever a file under
// src/data settles; `key` is `npcs` | `flags` | `factions` | `m:<missionId>`; a null etag means the file is gone.

export const text = (v) => JSON.stringify(v);
export const isMission = (key) => key.startsWith('m:');
export const pathOf = (key) => (isMission(key) ? `/missions/${key.slice(2)}` : `/${key}`);
export const getFile = (draft, key) => (isMission(key) ? draft.missions[key.slice(2)] : draft[key]);

/** Does the Studio hold unsaved edits to this file? */
export const isDirty = (s, key) => key in s.saved && s.saved[key] !== text(getFile(s.draft, key));

/**
 * What to do with an external change to `key`.
 *   ignore  it is our own save echoing back, or a file we never had that is already gone
 *   defer   a save of that file is in flight: wait for it to land, then classify again
 *   add     a mission file we do not know yet
 *   reload  the file is clean here: show what is on disk
 *   remove  a clean mission file was deleted
 *   notice  the file has unsaved edits (or a registry vanished): tell the user, change nothing
 * @param {{ draft: any, saved: Record<string,string>, etags: Record<string,string> }} s
 * @param {{ key: string, etag: string | null }} ev
 * @param {Set<string>} inFlight keys with a PUT / POST / DELETE outstanding
 */
export function classify(s, { key, etag }, inFlight = new Set()) {
    if (inFlight.has(key)) return 'defer';
    if (etag !== null && etag === s.etags[key]) return 'ignore';
    if (!(key in s.saved)) return etag === null || !isMission(key) ? 'ignore' : 'add';
    if (etag === null) return isMission(key) && !isDirty(s, key) ? 'remove' : 'notice';
    return isDirty(s, key) ? 'notice' : 'reload';
}

/** A selection / view that still points at something that exists after the draft changed under it. */
export function pruneUi(draft, view, selection) {
    const m = draft.missions[view.missionId];
    let nextView = view;
    if (view.missionId && !m) nextView = { ...view, mode: 'macro', missionId: null, dialogueKey: null };
    else if (view.dialogueKey && !m?.dialogues?.[view.dialogueKey]) nextView = { ...view, dialogueKey: null };
    let keep = !!selection;
    if (selection) {
        const d = m?.dialogues?.[view.dialogueKey];
        if (selection.kind === 'mission') keep = !!draft.missions[selection.id];
        else if (selection.kind === 'step') keep = !!m?.steps?.nodes?.[selection.id];
        else if (selection.kind === 'dnode') keep = !!d?.nodes?.[selection.id];
        else if (selection.kind === 'npc') keep = !!draft.npcs?.npcs?.[selection.id];
        else if (selection.kind === 'edge' || selection.kind === 'entry') keep = !!m;
    }
    return { view: nextView, selection: keep ? selection : null };
}

/**
 * Swap one file (`value`, or removed when `undefined`) in a draft snapshot. Undo history is made of snapshots, so the
 * same swap is applied to every one of them: undo can never bring back stale content of a file the user did not touch.
 */
export function swapFile(draft, key, value) {
    if (!isMission(key)) return { ...draft, [key]: value };
    const missions = { ...draft.missions };
    if (value === undefined) delete missions[key.slice(2)];
    else missions[key.slice(2)] = value;
    return { ...draft, missions };
}

/**
 * Rebase an undo (`past`, oldest first) or redo (`future`, nearest first) stack onto the new file, dropping the steps that
 * became no-ops: a step is a no-op when it equals its neighbour on the side of the current draft.
 */
export function rebase(stack, key, value, current, kind) {
    const swapped = stack.map((snap) => swapFile(snap, key, value));
    const order = kind === 'past' ? [...swapped].reverse() : swapped; // nearest to the current draft first
    const out = [];
    let prev = text(current);
    for (const snap of order) {
        const t = text(snap);
        if (t !== prev) out.push(snap);
        prev = t;
    }
    return kind === 'past' ? out.reverse() : out;
}
