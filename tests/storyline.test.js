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
        const { MISSIONS, DIALOGUES } = await import('../src/sim/missions/data/act1.js');
        for (const m of MISSIONS) expect(doc).toContain(m.id);
        for (const d of DIALOGUES) expect(doc).toContain(d.id);
        expect(doc).toContain('```mermaid');
    });

    it('declares the faction branch schema (anyOf / notFlags) on every mission', async () => {
        const { MISSIONS } = await import('../src/sim/missions/data/act1.js');
        for (const m of MISSIONS) {
            expect(Array.isArray(m.requires.anyOf)).toBe(true);
            expect(typeof m.requires.notFlags).toBe('object');
            expect(Array.isArray(m.requires.missions)).toBe(true);
        }
    });
});
