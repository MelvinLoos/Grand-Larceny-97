import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// scripts/check-dist.mjs fails a production bundle that contains dev-only (Studio / MCP / editor library) code.
const ROOT = fileURLToPath(new URL('..', import.meta.url));
const check = (files) => {
    const dir = mkdtempSync(join(tmpdir(), 'gl97-dist-'));
    mkdirSync(join(dir, 'assets'));
    for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
    return spawnSync('node', ['scripts/check-dist.mjs', relative(ROOT, dir)], { cwd: ROOT, encoding: 'utf8' });
};

describe('check-dist', () => {
    it('passes a clean bundle, including unrelated words that merely contain "zod"', () => {
        const r = check({
            'assets/index.js': 'const lizodon = 1; const zodiac = "ok";',
            'index.html': '<html></html>'
        });
        expect(r.status).toBe(0);
        expect(r.stdout).toContain('check-dist: ok');
    });
    it.each([
        ['@modelcontextprotocol/server', '@modelcontextprotocol'],
        ['studio://schema', 'studio://'],
        ['/__studio/api', '__studio'],
        ['xyflow', 'xyflow'],
        ['dagre', 'dagre'],
        ['new ZodError', 'ZodError'],
        ['$zod', '$zod']
    ])('fails a bundle containing %s', (text, marker) => {
        const r = check({ 'assets/index.js': `console.log(${JSON.stringify(text)})` });
        expect(r.status).toBe(1);
        expect(r.stderr).toContain(`"${marker}"`);
    });
    it('fails (not passes) when there is nothing to scan', () => {
        const r = check({});
        expect(r.status).toBe(2);
    });
});
