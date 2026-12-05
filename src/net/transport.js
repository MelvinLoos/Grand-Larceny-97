// The seam between the game and the network. A transport carries two things:
//   input     : small binary packets on a lossy, unordered channel (Phone -> TV, 60 Hz)
//   reliable  : JSON messages (hello, telemetry, haptics, ping) in either direction
// plus lifecycle: onStatus('connecting' | 'open' | 'closed' | 'failed'). The real implementation is WebRTC through
// Trystero (trystero-transport.js, loaded lazily); the loopback pair below drives the same code in tests.

/**
 * An in-memory pair of connected transports. `dropInput(n)` returns true to drop the n-th input packet sent
 * from `a` (simulating Wi-Fi loss on the lossy channel). Input is delivered synchronously, reliable messages too.
 */
export function createLoopbackPair({ dropInput = () => false } = {}) {
    const mk = () => ({
        inputCbs: [],
        relCbs: [],
        statusCbs: [],
        status: 'connecting',
        sent: 0,
        peer: null,
        sendInput(u8) {
            const n = this.sent++;
            if (this.status !== 'open' || this.peer.status !== 'open') return;
            if (this === a && dropInput(n)) return;
            const copy = u8.slice();
            this.peer.inputCbs.forEach((cb) => cb(copy));
        },
        sendReliable(msg) {
            if (this.status !== 'open' || this.peer.status !== 'open') return;
            const copy = JSON.parse(JSON.stringify(msg));
            this.peer.relCbs.forEach((cb) => cb(copy));
        },
        onInput(cb) {
            this.inputCbs.push(cb);
        },
        onReliable(cb) {
            this.relCbs.push(cb);
        },
        onStatus(cb) {
            this.statusCbs.push(cb);
        },
        setStatus(s) {
            this.status = s;
            this.statusCbs.forEach((cb) => cb(s));
        },
        close() {
            this.setStatus('closed');
            if (this.peer.status === 'open') this.peer.setStatus('closed');
        }
    });
    const a = mk();
    const b = mk();
    a.peer = b;
    b.peer = a;
    return {
        a,
        b,
        open() {
            a.setStatus('open');
            b.setStatus('open');
        }
    };
}
