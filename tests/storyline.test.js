import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const ROOT = new URL('..', import.meta.url);

describe('storyline graph', () => {
    it('validates and docs/storyline.md is up to date', () => {
        // The same check CI runs: exit code 1 on a broken graph or a stale document.
        const out = execFileSync('node', ['scripts/missions-graph.mjs', '--check'], {
            cwd: ROOT,
            encoding: 'utf8'
        });
        expect(out).toContain('storyline: ok');
    }, 20000);

    it('documents every mission and every dialogue graph', async () => {
        const doc = readFileSync(new URL('../docs/storyline.md', import.meta.url), 'utf8');
        const { CAMPAIGN } = await import('../src/sim/missions/campaign.js');
        for (const m of CAMPAIGN.missions) expect(doc).toContain(m.id);
        for (const d of CAMPAIGN.dialogues) expect(doc).toContain(d.id);
        expect(doc).toContain('```mermaid');
    });

    it('declares unlock conditions and a start trigger on every mission', async () => {
        const { CAMPAIGN } = await import('../src/sim/missions/campaign.js');
        for (const m of CAMPAIGN.missions) {
            expect(typeof m.unlockConditions.type).toBe('string');
            expect(['payphone', 'auto_chain', 'npc']).toContain(m.startTrigger.type);
        }
    });
});
