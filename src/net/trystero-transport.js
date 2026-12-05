import { roomName } from '../platform/mode.js';

// WebRTC through Trystero (public Nostr relays for signalling, no server of ours). Loaded lazily: only a TV host
// or a ?pad= phone ever pays for this chunk.
//
// Two paths: Trystero's own reliable actions (hello / telemetry / haptics / ping) and a second *negotiated*
// RTCDataChannel {ordered:false, maxRetransmits:0} on the same RTCPeerConnection for the 60 Hz input. Both sides
// create it with the same id, so no renegotiation is needed. If the connection object is not reachable or the
// channel never opens, input falls back to a reliable Trystero action: slower, never broken.

const APP_ID = 'neonbay-v1';
const INPUT_CHANNEL_ID = 64;
const ICE_SERVERS = [{ urls: 'stun:stun.l.google.com:19302' }, { urls: 'stun:stun.cloudflare.com:3478' }];
const ICE_BAD_MS = 2000;

/** @param {string} code 4-letter room code  @param {'host'|'pad'} role */
export async function createTrysteroTransport(code) {
    const { joinRoom } = await import('trystero');
    const inputCbs = [];
    const relCbs = [];
    const statusCbs = [];
    let status = 'connecting';
    let channel = null;
    let peerId = null;
    let iceBadSince = 0;

    const setStatus = (s) => {
        if (s === status) return;
        status = s;
        statusCbs.forEach((cb) => cb(s));
    };

    const room = joinRoom(
        { appId: APP_ID, password: code, maxUsers: 2, rtcConfig: { iceServers: ICE_SERVERS } },
        roomName(code)
    );
    const rel = room.makeAction('rel');
    const bin = room.makeAction('inb');
    rel.onMessage((m) => relCbs.forEach((cb) => cb(m)));
    bin.onMessage((b) => inputCbs.forEach((cb) => cb(b instanceof Uint8Array ? b : new Uint8Array(b))));

    room.onPeerJoin(({ peerId: id }) => {
        peerId = id;
        try {
            const pc = room.getPeers()[id]?.connection;
            if (pc) {
                channel = pc.createDataChannel('in', {
                    negotiated: true,
                    id: INPUT_CHANNEL_ID,
                    ordered: false,
                    maxRetransmits: 0
                });
                channel.binaryType = 'arraybuffer';
                channel.onmessage = (e) => inputCbs.forEach((cb) => cb(new Uint8Array(e.data)));
            }
        } catch {
            channel = null; // fall back to the reliable action
        }
        iceBadSince = 0;
        setStatus('open');
    });
    room.onPeerLeave(({ peerId: id }) => {
        if (id !== peerId) return;
        channel = null;
        peerId = null;
        setStatus('closed');
    });
    room.onError((err) => {
        if (err.code === 'peer-connect-failed' || err.code === 'relay-failed' || err.code === 'room-full')
            setStatus('failed');
    });

    // ICE trouble that Trystero does not surface as a leave (Wi-Fi roam, phone wake): report 'failed' after ICE_BAD_MS
    const watch = setInterval(() => {
        const state = peerId && room.getPeers()[peerId]?.connection?.iceConnectionState;
        if (state === 'failed' || state === 'disconnected') {
            iceBadSince ||= performance.now();
            if (performance.now() - iceBadSince > ICE_BAD_MS) setStatus('failed');
        } else iceBadSince = 0;
    }, 500);

    return {
        get status() {
            return status;
        },
        sendInput(u8) {
            if (!peerId) return;
            if (channel?.readyState === 'open') channel.send(u8);
            else bin.send(u8, { target: peerId }).catch(() => {});
        },
        sendReliable(msg) {
            if (peerId) rel.send(msg, { target: peerId }).catch(() => {});
        },
        onInput: (cb) => inputCbs.push(cb),
        onReliable: (cb) => relCbs.push(cb),
        onStatus: (cb) => statusCbs.push(cb),
        close() {
            clearInterval(watch);
            setStatus('closed');
            room.leave().catch(() => {});
        }
    };
}
