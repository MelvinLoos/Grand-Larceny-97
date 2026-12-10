import { join } from 'node:path';
import { createNodeDeps, portraitKeys, REPO_ROOT } from '../server/node-deps.js';
import { createStore } from '../server/store.js';
import { bucket, delta, fail, ok } from './util.js';

/**
 * Everything a tool needs: the storage core over `dataDir`, the validation world (with the real city grid) and the
 * write pipeline every authoring tool goes through. `deps` is injectable so tests can pin the validator or Prettier.
 */
export function createContext({ dataDir, docsFile, root = REPO_ROOT, deps } = {}) {
    const dir = dataDir ?? join(root, 'src', 'data');
    const d = deps ?? createNodeDeps({ root });
    const store = createStore({ dataDir: dir, ...d });
    const issuesNow = async () => store.validate((await store.readAll()).raw);
    return {
        root,
        dataDir: dir,
        docsFile: docsFile ?? join(root, 'docs', 'storyline.md'),
        store,
        issuesNow,
        portraitKeys: () => portraitKeys(root)
    };
}

const STORE_ERRORS = { 400: 'bad-body', 404: 'not-found', 409: 'conflict', 422: 'schema', 428: 'etag-required' };

/** A failed store result -> the tool error the agent can act on (the current etag rides along on a conflict). */
export function storeFailure(r, extra = {}) {
    const error = r.status === 409 && r.error === 'exists' ? 'exists' : (STORE_ERRORS[r.status] ?? 'write-failed');
    return fail(error, {
        message: r.error,
        ...(r.etag !== undefined && { etag: r.etag }),
        ...(r.issues && { issues: bucket(r.issues) }),
        ...(error === 'schema' && {
            hint: 'Structural errors are never saved. Fix them and resend; nothing was written.'
        }),
        ...extra
    });
}

/**
 * Run a write and report it the same way every time: the new etag, the issues scoped to the written file (so the agent
 * can self-correct in one turn) and what the write did to the rest of the campaign (`delta`).
 * @param {ReturnType<typeof createContext>} ctx
 * @param {() => Promise<any>} write resolves to a store result (`{ ok, etag, issues }` | `{ ok: false, status, ... }`)
 */
export async function committed(ctx, write, extra = {}) {
    const before = await ctx.issuesNow();
    const r = await write();
    if (!r.ok) return storeFailure(r);
    const after = await ctx.issuesNow();
    return ok({
        ok: true,
        ...(r.etag && { etag: r.etag }),
        ...extra,
        issues: bucket(r.issues ?? []),
        delta: delta(before, after)
    });
}
