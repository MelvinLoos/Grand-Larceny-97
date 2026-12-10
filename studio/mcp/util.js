import { z } from 'zod';

// Shared plumbing for the MCP tools: result shapes and the zod fragments every tool reuses.

/** A tool result: compact JSON in `content` (what every client shows) and the same object as `structuredContent`. */
export const ok = (data) => ({ content: [{ type: 'text', text: JSON.stringify(data) }], structuredContent: data });
/** A failed tool call: `isError`, with a machine-readable `error` code the agent can branch on. */
export const fail = (error, extra = {}) => {
    const data = { ok: false, error, ...extra };
    return { content: [{ type: 'text', text: JSON.stringify(data) }], structuredContent: data, isError: true };
};

export const missionId = z
    .string()
    .min(1)
    .max(80)
    .regex(/^[a-z0-9][a-z0-9._-]*$/, 'lowercase letters, digits, "." "_" "-"; e.g. act1.pinkslip')
    .refine((s) => !s.includes('..'), 'no ".."');
export const graphId = z
    .string()
    .min(1)
    .max(80)
    .regex(/^[A-Za-z_][A-Za-z0-9_.-]*$/, 'a step / dialogue / node id: letters, digits, "_" "." "-"');
export const etagArg = z
    .string()
    .optional()
    .describe('The etag from get_mission or a previous write; stale -> conflict');
export const hour = z.number().int().min(0).max(23);
export const obj = z.record(z.string(), z.unknown());
export const tile = z.number().int().min(0).max(95);

/** A scoped issue list as the agent sees it: `{ errors, warnings }`, severity dropped (the bucket says it). */
export function bucket(issues) {
    const slim = ({ code, path, message }) => ({ code, path, message });
    return {
        errors: issues.filter((i) => i.severity === 'error').map(slim),
        warnings: issues.filter((i) => i.severity === 'warning').map(slim)
    };
}

export const issueKey = (i) => `${i.code}|${i.path}`;

/** What a write changed in the whole campaign's issue list: new problems (capped) and how many were resolved. */
export function delta(before, after, cap = 25) {
    const was = new Set(before.map(issueKey));
    const is = new Set(after.map(issueKey));
    const added = after.filter((i) => !was.has(issueKey(i)));
    return {
        newIssues: added.slice(0, cap).map(({ severity, code, path, message }) => ({ severity, code, path, message })),
        newCount: added.length,
        resolved: before.filter((i) => !is.has(issueKey(i))).length
    };
}
