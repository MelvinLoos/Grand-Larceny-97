Narrative, gameplay, and technical authoring doctrine for Grand Larceny '97 (Neon Bay 96x96 crime drama). Use whenever planning, pitching, writing, reviewing, or generating MCP prompts for acts, storylines, missions, branching dialogues, NPC schedules, payphone Rolodex favors, or persistent world.json consequences.

Instructions
GL97 Mission Doctrine
Design and review crime-drama storylines, missions, branching dialogues, and systemic world consequences for Grand Larceny '97 on the 96x96 Neon Bay grid while enforcing narrative best practices and schema invariants.

When to Use
Planning act structures, faction arcs, or campaign outlines for Grand Larceny '97
Pitching, authoring, or critiquing mission step graphs and dialogue trees
Designing persistent world consequences (world.json), NPC schedules (npcs.json), or payphone Rolodex perks (favors.json)
Writing prompts or tool workflows for the mission-studio MCP server
Auditing narrative pacing, faction balance, or map footprint coverage
Canonical Cast and Faction Web
Keep the speaking cast anchored to the 4 established gangs and their 8 portrait-backed characters (bishop, gavin, kowalski, sal, mama_velvet, candy, sterling, nick). Do not invent or replace characters unless the user explicitly approves a strong structural reason. Earlier placeholder data (act1.pinkslip, act1.hookline, act1.skyrun, mama-volta, ricky, the-dentist) is disposable scaffolding.

Street Gang (Leader: bishop, Lieutenant: nephew gavin): Neighborhood street crew with generational friction between veteran leadership and younger ambition.
Harbor Blue-Collar Crew (Leader: kowalski, Lieutenant: sal): Dockworkers, port muscle, container pier control, YARD export pull, and bascule bridge leverage (harbor).
Neon Ladies of the Night (Leader: mama_velvet, Lieutenant: candy): Nightlife fronts, vice intelligence, club turf, and chop/respray connections (midtown).
Corrupt Financial Organization (Leader: sterling, Lieutenant: nick): Bankers, money launderers, property seizures, Reserve Bank access, and crooked municipal/police pull (downtown).
Exploit the leader vs. lieutenant dynamic inside each gang. Use lieutenants for street-level hustles, quiet side-deals, and mid-mission queue_call counter-offers when internal loyalties strain.

Narrative and Gameplay Do's and Don'ts
1. Prevent Ludonarrative Dissonance
Do cast the protagonist as a criminal specialist (driver, fixer, logistics troubleshooter under hard leverage) whose daily actions fit the story tone.
Do build roughly 70% of mission steps around driving, boosting cars, tailing, timed drops, intimidation, evidence tampering, and clean getaways (maxWanted, minHealthPct, requiredVehicle), saving heavy gunfights for major escalations.
Don't turn routine early errands into 20-body massacres that cheapen high-stakes betrayals later.
2. Use Foldback Branching, Not Time Caves
Do use a Branch-and-Bottleneck (Foldback) act structure. Let players choose who to back and how to handle jobs within an act, then pull routes back together at inevitable city-wide crisis bottlenecks between acts.
Do carry divergence forward through persistent state: flags.json, world.json scars and service traps, conditional npcs.json schedule relocations, and unlocked or revoked favors.json perks.
Don't split the campaign into exponentially multiplying exclusive mission trees that cannot be polished or tested.
3. Keep All Four Factions Morally Gray and Mechanically Useful
Do give every gang a coherent worldview and a tangible free-roam perk (Rolodex favors, clean-car drops, bridge lifts, dispatch delays, safe respray bays, or shop supply pricing).
Do make betrayal hurt mechanically in free-roam (rigged Spray-B-Gone traps, hostile bridge lifts, checkpoints, seized or burned safehouses, or lost favors).
Don't write cartoon heroes versus cartoon villains, and never add a global good/evil karma meter.
4. Engineer Mid-Mission Twists and Systemic Loose Ends
Do subvert routine "drive to A, do B" errands mid-mission with unexpected complications: a compromised handoff, a fragile evidence car (minHealthPct), or a live queue_call ringing behind the wheel with a rival's counter-offer.
Do use optional: true (onFail: "<stepId>") for professional cleanup steps (torching a getaway car, silencing a bookkeeper, wiping a tape) so skipping cleanup triggers systemic fallout (add_apb, skimPct, checkpoints) instead of frustrating instant-fail screens.
Don't dump dense conspiracy lore into modal briefings. Keep briefings sharp, character-driven, and under 4 choices (MAX_CHOICES = 4), putting reactive flavour into comms calls and barks.
Outside-In Authoring Workflow
Audit Context and Footprint First: Check active flags, faction coverage, NPC schedules, and dead map zones (get_campaign_overview, analyze_campaign_footprint, studio://campaign/roster, studio://world/consequences).
Verify Map Geometry Before Picking Coordinates: Prefer semantic landmark spots. For raw tile or rect refs and building scars, verify walkability, drivability, and interior block legality with query_city_map (snap with walk|drive|road, and check_patch_rect).
Structure the Microstory: Define (a) the clean professional job pitched at briefing, (b) the mid-mission twist or live queue_call fork, and (c) the lasting street consequence (set_flag, add_respect, add_apb, schedule shift, or world.json rule).
Validate and Sync: Run validate_campaign (or npm run missions:graph:check), inspect simulate_world_state across affected flags, and run sync_storyline_doc so docs/storyline.md stays green.
Engine and Schema Gotchas
Zero rules active at baseline: Every world.json rule, patch, gate, and checkpoint must evaluate to inactive at default story state (active-at-start warning). Active baseline rules break golden.test.js determinism.
Never mutate the road graph: world.json patches may never touch T_ROAD, water, highways, map edges (<= 1 or >= 94), compounds, landmarks, or services. Only rubble_alley may touch block-edge setback (fp) tiles, and strictly at its two road-facing portal ends.
Story-only geometry conditions: patches[].when and gates[].whenOpen may only use persistent story conditions (flag, mission_completed, respect), never time_window, money, or mission_param.
Single-cursor step DAG: Only one step and one objective marker run at a time (no parallel objectives). Every path from steps.entry must be acyclic and terminate in next: null.
Pixel vs. tile units: radiusPx and minDistPx use world pixels (1 tile = 144 px), while LocationRef.radiusTiles uses tiles. Bare radius is rejected.
Heat points vs. stars: add_wanted.amount adds raw heat points, NOT stars. Use set_wanted.stars (0 to 4) for exact star levels.
Net step earnings: gather_money tracks net cash earned during that step, never existing wallet balance.
Scheduled NPCs required for world presence: startTrigger: { type: "npc" } and LocationRef: { type: "npc" } require the NPC to have a non-empty schedule in npcs.json, or no world ped will spawn.
queue_call distance origin: afterDistanceTiles measures distance from the player's snapped tile at the moment queue_call executes, not from the caller NPC's location.
