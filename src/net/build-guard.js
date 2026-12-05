// The TV and the phone load the same static site but may hold different precached builds (PWA). A `hello` carries each
// side's build stamp; on a mismatch the phone asks the service worker for the new release and offers ONE "Tap to Update"
// action. It never reloads on its own, and a reload is attempted at most once per remote build, so a stale precache
// can never turn into an infinite reload loop.

const KEY = 'gl97-update-tried';

/**
 * @returns {'same' | 'prompt' | 'stuck'}
 *  prompt - builds differ and we have not yet tried reloading for this remote build
 *  stuck  - we already reloaded for it and the builds still differ (cache not refreshed yet): do not offer another reload
 */
export function checkBuild(local, remote, storage) {
    if (!remote || !local || remote === local) return 'same';
    let tried = null;
    try {
        tried = storage?.getItem(KEY);
    } catch {
        // storage blocked: treat as never tried, the button still only reloads on a tap
    }
    return tried === remote ? 'stuck' : 'prompt';
}

/** Records the reload attempt for `remote`, asks the SW to update + activate, then reloads. Only called from a user tap. */
export async function updateNow(
    remote,
    { storage, sw = globalThis.navigator?.serviceWorker, reload = () => location.reload() } = {}
) {
    try {
        storage?.setItem(KEY, remote);
    } catch {
        // see above
    }
    try {
        const reg = await sw?.getRegistration?.();
        await reg?.update?.();
        reg?.waiting?.postMessage({ type: 'SKIP_WAITING' });
    } catch {
        // offline or unsupported: the reload below still picks up whatever the network has
    }
    reload();
}

/** Fire-and-forget: ask the service worker to look for the new release as soon as a mismatch is seen. */
export function checkForRelease(sw = globalThis.navigator?.serviceWorker) {
    try {
        sw?.getRegistration?.()
            .then((reg) => reg?.update?.())
            .catch(() => {});
    } catch {
        // unsupported
    }
}
