#!/usr/bin/env node
// --- DIST ISOLATION CHECK ---
// The Mission Studio, its MCP server and the editor libraries are dev-only. A production bundle that contains any of their
// markers means a game module started importing studio code. Run after `npm run build` (CI does).
//
// The markers are specific on purpose: a bare "zod" substring would match unrelated words in minified game code.
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const DIST = join(ROOT, process.argv[2] ?? 'dist');
export const MARKERS = ['@modelcontextprotocol', 'studio://', '__studio', 'xyflow', 'dagre', 'ZodError', '$zod'];
const TEXT = /\.(js|mjs|css|html|json|map|webmanifest)$/;

function* files(dir) {
    for (const name of readdirSync(dir)) {
        const p = join(dir, name);
        if (statSync(p).isDirectory()) yield* files(p);
        else if (TEXT.test(name)) yield p;
    }
}

let scanned = 0;
const hits = [];
try {
    for (const f of files(DIST)) {
        scanned++;
        const text = readFileSync(f, 'utf8');
        for (const m of MARKERS) if (text.includes(m)) hits.push(`${relative(ROOT, f)}: "${m}"`);
    }
} catch (e) {
    console.error(
        `check-dist: cannot read ${relative(ROOT, DIST)} (${e.code ?? e.message}). Run \`npm run build\` first.`
    );
    process.exit(2);
}
if (!scanned) {
    console.error('check-dist: no files found in dist/');
    process.exit(2);
}
if (hits.length) {
    console.error(`check-dist: studio / dev-only code leaked into the production bundle:\n  ${hits.join('\n  ')}`);
    process.exit(1);
}
console.log(`check-dist: ok (${scanned} files, none of ${MARKERS.length} dev-only markers)`);
