// Keeps the phone attached to the same room code across Wi-Fi blips and phone sleep. When the page becomes visible again,
// or the transport reports 'closed' / 'failed', the old transport is torn down and the same CODE is joined afresh
// (with backoff). The TV host keeps the room open while paused, so no new QR is ever needed.

const BACKOFF_MS = [300, 800, 1600, 3200, 5000];

/**
 * @param {{ factory: () => Promise<any>, onTransport: (t:any)=>void, onState?: (s:string)=>void,
 *           stale?: () => boolean, setTimer?: typeof setTimeout, clearTimer?: typeof clearTimeout }} o
 *  factory     creates a connected-or-connecting transport for the room
 *  onTransport called with every new transport (wire a fresh link onto it)
 *  stale       true when an 'open' transport has gone quiet (e.g. no telemetry for 2 s after a wake)
 */
export function createSession({
    factory,
    onTransport,
    onState = () => {},
    stale = () => false,
    setTimer = setTimeout,
    clearTimer = clearTimeout
}) {
    let transport = null;
    let attempt = 0;
    let timer = null;
    let stopped = false;
    let generation = 0;

    async function join() {
        timer = null;
        if (stopped) return;
        const mine = ++generation;
        transport?.close();
        onState('connecting');
        let t;
        try {
            t = await factory();
        } catch {
            if (mine === generation) retry();
            return;
        }
        if (stopped || mine !== generation) return t.close();
        transport = t;
        t.onStatus((s) => {
            if (mine !== generation) return;
            if (s === 'open') {
                attempt = 0;
                onState('open');
            } else if (s === 'closed' || s === 'failed') {
                onState('lost');
                retry();
            }
        });
        onTransport(t);
    }

    function retry() {
        if (stopped || timer) return;
        const wait = BACKOFF_MS[Math.min(attempt++, BACKOFF_MS.length - 1)];
        timer = setTimer(join, wait);
    }

    return {
        start: join,
        /** The page just became visible (phone woke): rejoin now unless the connection is demonstrably alive. */
        wake() {
            if (stopped) return;
            const alive = transport?.status === 'open' && !stale();
            if (alive) return;
            clearTimer(timer);
            timer = null;
            attempt = 0;
            join();
        },
        stop() {
            stopped = true;
            clearTimer(timer);
            transport?.close();
        }
    };
}
