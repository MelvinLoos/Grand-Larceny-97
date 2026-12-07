// --- CUSTOM STEP HANDLERS ---
// Escape hatch for one-off set pieces that no archetype covers: a `custom` step names a `handlerId` and the runner
// calls into this registry. Deterministic like everything under src/sim: no Math.random, no DOM.
//
//   start(ctx)        once, when the step becomes active
//   update(ctx, dt)   every tick; return 'done' to advance, 'fail' to fail the step, anything else to keep going
//
// ctx = the runner's step api { player, mission, now, dt, spot, entity }. Empty today: the act-1 jobs are all archetypes.
/** @type {Record<string, { start?: (ctx: any) => void, update: (ctx: any, dt: number) => 'done' | 'fail' | null | void }>} */
export const HANDLERS = {};
