#!/usr/bin/env node
// Mission Studio MCP server (dev only): stdio transport, launched by `.mcp.json` / `npm run studio:mcp`. It reads and
// writes src/data through studio/server/store.js, so it works whether or not `npm run studio` is open.
//   STUDIO_DATA_DIR   the data directory (default: <repo>/src/data)
//   STUDIO_DOCS_FILE  where sync_storyline_doc writes (default: <repo>/docs/storyline.md)

// stdout is the JSON-RPC channel: nothing else may ever write to it, so the game's own console.log goes to stderr.
for (const level of ['log', 'info', 'debug']) console[level] = (...args) => console.error(...args);

const { serveStdio } = await import('@modelcontextprotocol/server/stdio');
const { createMcpServer } = await import('./server.js');

serveStdio(
    () => createMcpServer({ dataDir: process.env.STUDIO_DATA_DIR, docsFile: process.env.STUDIO_DOCS_FILE }).server,
    {
        onerror: (e) => console.error('[mission-studio]', e)
    }
);
