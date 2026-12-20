import { describe, expect, it } from 'vitest';
import { completeLine, createLine, tickLine, visibleText } from '../src/dialogue/typewriter.js';
import { mockFixtureCampaign } from './helpers/campaign-fixture.js';

mockFixtureCampaign(); // the walker tests drive the frozen act1.pinkslip briefing (tests/fixtures/campaign)

// The presentation rule players feel: press once and the line snaps to full, press again and it advances. The
// typewriter is a pure state machine so that rule is locked here rather than in a browser test.
describe('typewriter', () => {
    it('reveals at the line cps and finishes exactly at the end', () => {
        const line = createLine('ABCDEFGHIJ', 10); // 10 chars/s
        tickLine(line, 0.5);
        expect(visibleText(line)).toBe('ABCDE');
        expect(line.done).toBe(false);
        tickLine(line, 0.6);
        expect(visibleText(line)).toBe('ABCDEFGHIJ');
        expect(line.done).toBe(true);
    });

    it('completing early shows the whole line and marks it done', () => {
        const line = createLine('HELLO THERE');
        tickLine(line, 0.01);
        expect(line.done).toBe(false);
        completeLine(line);
        expect(line.done).toBe(true);
        expect(visibleText(line)).toBe('HELLO THERE');
    });

    it('treats an empty line as already done (no ghost caret / no second press)', () => {
        const line = createLine('');
        expect(line.done).toBe(true);
        expect(visibleText(line)).toBe('');
    });

    it('never reveals past the end, whatever dt arrives', () => {
        const line = createLine('AB', 1000);
        tickLine(line, 5);
        expect(visibleText(line)).toBe('AB');
        expect(line.shown).toBe(2);
    });
});

describe('dialogue walker (headless)', () => {
    it('walks choices, applies effects and reports completion', async () => {
        const { boot } = await import('./harness.js');
        const sim = await boot(1997, { populate: false });
        const missions = await import('../src/sim/missions/index.js');
        const state = sim.state;
        missions.startMission('act1.pinkslip');
        missions.dialogueClose();
        sim.tick(1); // leave the briefing
        // Re-open the graph directly: this is the same walker the shell drives.
        const { openDialogue } = await import('../src/sim/missions/dialogue.js');
        openDialogue('act1.pinkslip.intro');
        expect(missions.dialogueNode().choices).toHaveLength(3);
        missions.dialogueChoose(2); // WHERE EXACTLY? -> tip
        expect(missions.dialogueNode().id).toBe('tip');
        expect(state.mission.params.tip).toBe('hub:velvet-lounge');
        missions.dialogueAdvance();
        expect(missions.dialogueNode().id).toBe('go');
        missions.dialogueAdvance();
        expect(missions.dlg.active).toBe(false);
        expect(state.story.seenNodes['act1.pinkslip.intro']).toBe(1);
    });

    it('ignores an out-of-range choice and never re-applies effects', async () => {
        const { boot } = await import('./harness.js');
        const sim = await boot(1997, { populate: false });
        const missions = await import('../src/sim/missions/index.js');
        const { openDialogue } = await import('../src/sim/missions/dialogue.js');
        missions.startMission('act1.pinkslip');
        missions.dialogueClose();
        sim.tick(1);
        openDialogue('act1.pinkslip.intro');
        const before = { ...sim.state.mission.params };
        missions.dialogueChoose(9);
        expect(sim.state.mission.params).toEqual(before);
        missions.dialogueChoose(0); // CLEAN RUN
        expect(sim.state.mission.params.heat).toBe(0.5);
        missions.dialogueAdvance();
        expect(sim.state.mission.params.heat).toBe(0.5); // applied once
    });
});
