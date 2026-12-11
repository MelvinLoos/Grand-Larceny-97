import { TILE } from '../../config.js';
import { cutscene, game, mission, player, story } from '../../state.js';
import { audio } from '../audio.js';
import { simClock } from '../clock.js';
import { OP, emit } from '../events.js';
import { dlg, openDialogue } from './dialogue.js';
import { dialogueGlobalId } from './load.js';
import { contactById, dialogueById } from './registry.js';

// --- QUEUED PHONE CALLS ---
// `queue_call` snapshots WHERE THE PLAYER STANDS (tile) and WHEN (sim clock) at the moment the effect runs - never the
// caller's position. The call rings once the player is `afterDistanceTiles` away from that origin, `minDelaySec` have passed
// and no dialogue is open; the call is then a `comms` conversation. Pending calls live in `story.pendingCalls` and are saved.

const tileOf = (v) => Math.floor(v / TILE);

/** Queues the call an effect describes ({ callerId, dialogueId, trigger: { afterDistanceTiles?, minDelaySec? } }). */
export function queueCall(e) {
    const local = mission.id ? dialogueGlobalId(mission.id, e.dialogueId) : null;
    story.pendingCalls.push({
        callerId: e.callerId,
        dialogueId: local && dialogueById(local) ? local : e.dialogueId,
        afterDistanceTiles: e.trigger?.afterDistanceTiles ?? 0,
        minDelaySec: e.trigger?.minDelaySec ?? 0,
        originTx: tileOf(player.x),
        originTy: tileOf(player.y),
        queuedAt: simClock.now
    });
    story.dirty = true;
}

/** Rings the first pending call that is due. One call per tick; none while any dialogue is open. */
export function updateCalls() {
    if (!story.pendingCalls.length || cutscene.active || game.dialogue || dlg.active || player.deadTimer > 0) return;
    const tx = tileOf(player.x);
    const ty = tileOf(player.y);
    const i = story.pendingCalls.findIndex(
        (c) =>
            Math.hypot(tx - c.originTx, ty - c.originTy) >= c.afterDistanceTiles &&
            simClock.now - c.queuedAt >= c.minDelaySec
    );
    if (i < 0) return;
    const [call] = story.pendingCalls.splice(i, 1);
    story.dirty = true;
    audio.phoneRing(player.x, player.y);
    emit(OP.pager, `INCOMING CALL: ${contactById(call.callerId)?.name ?? 'UNKNOWN'}`);
    openDialogue(call.dialogueId, { caller: call.callerId });
}
