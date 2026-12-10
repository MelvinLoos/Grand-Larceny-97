import { DIALOGUE_BY_ID } from '../missions/registry.js';
import { openDialogue } from '../missions/dialogue.js';
import { defs } from './data.js';
import { favorsAtPhone } from './favors.js';

// --- THE ROLODEX ---
// A payphone with unlocked favors opens a menu. It is an ordinary dialogue graph built on the fly (so the keyboard, pad and
// touch handling, the typewriter and the portrait come for free): one node per page of up to four choices.
// "Answer briefing" does not start the mission directly (that would close its own briefing under it): it queues it in
// `rolodex.pending`, which the mission runner starts once this menu has closed.

export const rolodex = { pending: /** @type {string|null} */ (null) };

const PAGE = 4;

/**
 * @param {string} spotId payphone spot id
 * @param {{id:string, title:string}|null} job the mission this booth would hand out, or null
 */
export function openRolodex(spotId, job) {
    const favors = favorsAtPhone(spotId);
    if (!favors.length) return false;
    const items = [];
    if (job) items.push({ label: 'ANSWER BRIEFING', effects: [{ type: 'answer_briefing', missionId: job.id }] });
    for (const f of favors) {
        const price = f.favor.cost ? ` $${f.favor.cost.toLocaleString('en-US')}` : '';
        items.push({
            label: f.ready ? `${f.favor.title}${price}` : `${f.favor.title} - ${f.reason}`,
            effects: [{ type: 'use_favor', favorId: f.id }]
        });
    }
    const speaker = favors[0].favor.contactId ?? 'dispatcher';
    const id = `rolodex:${spotId}`;
    const nodes = {};
    const pages = [];
    for (let rest = items.slice(); rest.length || !pages.length;) {
        // 3 choices + a pager when more follow, otherwise up to 3 + hang up
        pages.push(rest.splice(0, rest.length > PAGE - 1 ? PAGE - 1 : PAGE - 1));
    }
    pages.forEach((page, i) => {
        const last = i === pages.length - 1;
        const choices = page.map((c) => ({ ...c, when: null, next: null }));
        choices.push(
            last
                ? { label: 'HANG UP', effects: [], when: null, next: null }
                : { label: 'MORE...', effects: [], when: null, next: `p${i + 1}` }
        );
        nodes[`p${i}`] = {
            id: `p${i}`,
            speaker,
            mood: 'neutral',
            lines: [i ? 'ANYTHING ELSE?' : 'WHAT DO YOU NEED?'],
            choices,
            effects: [],
            next: null,
            completes: false
        };
    });
    DIALOGUE_BY_ID.set(id, { id, missionId: null, mode: 'modal', entry: 'p0', nodes });
    return openDialogue(id);
}

export const phoneHasFavors = (/** @type {string|null} */ spotId) =>
    !!spotId && !!defs.favors.favors && favorsAtPhone(spotId).length > 0;
