import { McpServer } from '@modelcontextprotocol/server';
import { createContext } from './context.js';
import { registerPrompts } from './prompts.js';
import { registerResources } from './resources.js';
import { registerAuthoringTools } from './tools/authoring.js';
import { registerCampaignTools } from './tools/campaign.js';
import { registerMapTools } from './tools/map.js';
import { registerRegistryTools } from './tools/registries.js';

const INSTRUCTIONS = `Mission Studio for Grand Larceny '97: author the JSON campaign (src/data) with the same guards as the Studio UI.
Workflow: read studio://schema once; get_campaign_overview; get_mission before editing; ground every place with query_city_map (snap to a valid tile) or a landmark id from studio://world/spots; prefer patch_mission_graph for edits; read the issues every write returns and fix them in the next call. Structural errors are rejected (nothing written); everything else saves as a draft. Run sync_storyline_doc after authoring.`;

/** The MCP server over a data dir. Shared by the stdio entry (index.mjs) and the tests, which pass a temp dir. */
export function createMcpServer(options = {}) {
    const ctx = createContext(options);
    const server = new McpServer({ name: 'mission-studio', version: '1.0.0' }, { instructions: INSTRUCTIONS });
    registerResources(server, ctx);
    registerCampaignTools(server, ctx);
    registerMapTools(server, ctx);
    registerAuthoringTools(server, ctx);
    registerRegistryTools(server, ctx);
    registerPrompts(server, ctx);
    return { server, ctx };
}
