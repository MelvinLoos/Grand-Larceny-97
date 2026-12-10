import { story } from '../../state.js';
import favorsJson from '../../data/favors.json';
import worldJson from '../../data/world.json';

// The shipped world rules. One mutable holder so a test (or the Studio's Simulate Flags preview) can swap in its own with
// `setWorldDefs` without touching the JSON; vitest gives every `boot()` a fresh module graph, so nothing leaks between runs.
export const defs = { world: worldJson, favors: favorsJson };

/** @param {any} world @param {any} favors */
export function setWorldDefs(world, favors = { schemaVersion: 1, favors: {} }) {
    defs.world = world;
    defs.favors = favors;
    story.rev++; // the cached evaluation is stale
}
