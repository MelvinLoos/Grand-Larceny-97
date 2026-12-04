import { game, mission } from '../../state.js';
import { addCrime } from '../../heat.js';
import { OP, emit } from '../events.js';
import { contactById, dialogueById } from './registry.js';
import { resolveSpot, spotLabel } from './spots.js';
import { addRep, markSeen, setFlag } from './story.js';

// --- DIALOGUE WALKER (headless) ---
// The graph is data; this module walks it and applies effects. It never touches the DOM and never draws a random
// number: the shell (src/dialogue/) renders whatever `dialogueNode()` returns and calls back in.
export const dlg = {
    active: false,
    graphId: null,
    nodeId: null,
    lastCompleted: null, // graph id whose final node set `completes: true`
    ctx: null
};

export function dialogueNode() {
    if (!dlg.active) return null;
    const graph = dialogueById(dlg.graphId);
    return graph ? (graph.nodes[dlg.nodeId] ?? null) : null;
}

export function openDialogue(graphId, ctx = {}) {
    const graph = dialogueById(graphId);
    if (!graph || !graph.entry) return false;
    dlg.active = true;
    dlg.graphId = graphId;
    dlg.ctx = ctx;
    dlg.nodeId = null;
    enterNode(graph.entry);
    game.dialogue = { mode: graph.mode, graphId };
    emit(OP.dialogue, graphId, graph.mode);
    return true;
}

// Moves the walker to `id` and applies that node's own effects (a "map tip" node, a bark line, a flag stamp).
function enterNode(id) {
    dlg.nodeId = id;
    const node = dialogueNode();
    if (node && node.effects.length) applyEffects(node.effects);
    return node;
}

// Applies a list of effects. Used by dialogue choices and by a stage's `onStart`.
export function applyEffects(effects = []) {
    for (const e of effects) {
        switch (e.type) {
            case 'flag':
                setFlag(e.key, e.value ?? 1);
                break;
            case 'rep':
                addRep(e.contact, e.delta ?? 0);
                break;
            case 'mission_param':
                mission.params[e.key] = e.delta != null ? (mission.params[e.key] ?? 0) + e.delta : e.value;
                break;
            case 'objective':
                mission.params.objective = e.stage ?? null;
                break;
            case 'reward':
                mission.params.payout = (mission.params.payout ?? 0) + (e.cash ?? 0);
                break;
            case 'map_tip': {
                const spot = resolveSpot(e.spot);
                mission.params.tip = e.spot;
                if (spot) emit(OP.pager, `MAP TIP: ${spotLabel(e.spot)} MARKED`);
                break;
            }
            case 'bark':
                emit(OP.bark, e.speaker, e.mood || 'neutral', e.text);
                break;
            case 'unlock':
                setFlag(`unlocked:${e.id}`, 1);
                break;
            case 'heat': {
                const scale = e.scale ? (mission.params.heat ?? 1) : 1;
                addCrime(e.source || 'scripted', { amount: (e.amount ?? 1) * scale });
                break;
            }
            case 'banner':
                emit(OP.banner, e.title, e.sub || '', e.color || '#ffd400', e.variant || 'job');
                break;
            case 'pager':
                emit(OP.pager, e.text);
                break;
            default:
                break;
        }
    }
}

function closeOn(node) {
    if (node.completes) {
        dlg.lastCompleted = dlg.graphId;
        markSeen(dlg.graphId);
    }
    const graphId = dlg.graphId;
    dlg.active = false;
    dlg.graphId = null;
    dlg.nodeId = null;
    dlg.ctx = null;
    game.dialogue = null;
    emit(OP.dialogueClose, graphId);
    emit(OP.hudDirty);
}

// Moves past a line-less step: to `next`, or closes. A node with choices never auto-advances.
export function dialogueAdvance() {
    const node = dialogueNode();
    if (!node) return null;
    if (node.choices.length) return node;
    if (node.next) return enterNode(node.next);
    closeOn(node);
    return null;
}

export function dialogueChoose(index) {
    const node = dialogueNode();
    if (!node) return null;
    const choice = node.choices[index];
    if (!choice) return null;
    applyEffects(choice.effects);
    const target = choice.goto ?? choice.next ?? node.next ?? null;
    if (target) return enterNode(target);
    closeOn(node);
    return null;
}

export function dialogueClose() {
    const node = dialogueNode();
    if (node) closeOn(node);
}

// Convenience for the shell: the speaker record of the current node.
export function dialogueSpeaker() {
    const node = dialogueNode();
    return node ? contactById(node.speaker) : null;
}

export { contactById };
