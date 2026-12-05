import { defineDialogue, defineMission } from '../schema.js';

// --- ACT 1: THE HARBOR RUN ---
// Three vertical-slice jobs that exercise every stage primitive the campaign will use: a payphone briefing with
// branching effects, a car theft + timed delivery, a tow job against an armored van, and an elevated Streetbike
// stunt that proves level-aware markers. All three are data: the runner (../runner.js) knows how to play them, the
// graph checker (scripts/missions-graph.mjs) knows how to validate them, and neither is hardcoded here.

export const MISSIONS = [
    defineMission({
        id: 'act1.pinkslip',
        act: 1,
        title: 'PINK SLIP',
        giver: 'mama-volta',
        trigger: { kind: 'payphone', spot: 'payphone:central-park-north' },
        requires: { missions: [], flags: {} },
        unlocks: ['act1.hookline'],
        briefing: 'act1.pinkslip.intro',
        retry: { skipSeen: true, intro: 'act1.pinkslip.retry' },
        rewards: { cash: 10000, score: 10000, flags: { 'faction.volta': 1 } },
        stages: [
            {
                kind: 'acquire_car',
                entity: 'car',
                spawn: { type: 'hellcrab', spot: 'hub:velvet-lounge', color: '#e2559b', tag: 'pink-hellcrab' },
                objective: 'STEAL THE PINK HELLCRAB GTS IN MIDTOWN!',
                marker: 'goto',
                onStart: [
                    { type: 'banner', title: 'NEW JOB: STEAL THE PINK HELLCRAB', sub: 'FOLLOW THE GOLD ARROW' },
                    { type: 'pager', text: 'MAMA VOLTA: STEAL THE PINK HELLCRAB GTS & BRING IT TO THE HARBOR YARD!' }
                ]
            },
            {
                kind: 'deliver_car',
                entity: 'car',
                spot: 'harbor-drop',
                radius: 95,
                timeLimit: 180,
                marker: 'goto',
                objective: 'DELIVER CAR TO THE HARBOR YARD DROP-OFF!',
                failIf: { entityDestroyed: true },
                onStart: [
                    { type: 'heat', source: 'scripted', amount: 1 },
                    { type: 'banner', title: 'DELIVER IT', sub: 'FOLLOW THE GOLD ARROW TO THE HARBOR YARD' },
                    {
                        type: 'pager',
                        text: "CAR ALARM! NBPD IS SENDING A CRUISER - LOSE 'EM IN THE ALLEYS & DELIVER TO THE HARBOR YARD!"
                    }
                ]
            }
        ],
        failIf: { playerDeath: true }
    }),

    defineMission({
        id: 'act1.hookline',
        act: 1,
        title: 'HOOK, LINE & SINKER',
        giver: 'cousin-ricky',
        trigger: { kind: 'auto-chain', after: 'act1.pinkslip' },
        requires: { missions: ['act1.pinkslip'], flags: {} },
        unlocks: ['act1.skyrun'],
        briefing: 'act1.hookline.intro',
        retry: { skipSeen: true, intro: 'act1.hookline.retry' },
        rewards: { cash: 15000, score: 15000, flags: { 'faction.volta': 1 } },
        stages: [
            {
                kind: 'tow_deliver',
                entity: 'van',
                truck: 'truck',
                spawn: {
                    truck: { type: 'towtruck', spot: 'harbor-drop', tag: 'wrecker' },
                    target: { type: 'armored_van', spot: 'hub:pier-4', tag: 'strongbox', towable: true }
                },
                spot: 'harbor-drop',
                radius: 110,
                timeLimit: 240,
                marker: 'goto',
                objective: 'TOW THE STRONGBOX INTO THE HARBOR YARD!',
                onStart: [
                    {
                        type: 'bark',
                        speaker: 'cousin-ricky',
                        mood: 'smirk',
                        text: 'HOOK HER UP WITH T AND DRAG THE BOX INTO THE YARD.'
                    },
                    { type: 'banner', title: 'NEW JOB: HOOK THE STRONGBOX', sub: 'GRAB THE WRECKER IN THE YARD' }
                ]
            },
            {
                kind: 'survive_wanted',
                wanted: 2,
                seconds: 12,
                marker: 'kill',
                objective: 'SHAKE THE HEAT OFF THE YARD!',
                onStart: [
                    { type: 'heat', source: 'scripted', amount: 2 },
                    { type: 'pager', text: 'THE VAN CALLED IT IN! COPS ARE INBOUND - KEEP MOVING!' }
                ]
            }
        ],
        failIf: { playerDeath: true }
    }),
    defineMission({
        id: 'act1.skyrun',
        act: 1,
        title: 'SKY RUN',
        giver: 'the-dentist',
        trigger: { kind: 'contact', contact: 'the-dentist', spot: 'safehouse:sh-midtown' },
        requires: { missions: ['act1.hookline'], flags: {} },
        unlocks: [],
        briefing: 'act1.skyrun.intro',
        retry: { skipSeen: true, intro: 'act1.skyrun.retry' },
        rewards: { cash: 12000, score: 12000, flags: { 'faction.dentist': 1 } },
        stages: [
            {
                kind: 'acquire_car',
                entity: 'bike',
                spawn: { type: 'streetbike', spot: 'financial-plaza', color: '#22e5ff', tag: 'volt' },
                objective: 'TAKE THE VOLT RS-600 TO THE FINANCIAL GARAGE',
                marker: 'goto',
                onStart: [{ type: 'banner', title: 'NEW JOB: SKY RUN', sub: 'THE DENTIST LEFT A BIKE ON THE PLAZA' }]
            },
            {
                kind: 'go_to',
                spot: 'garage:financial:2',
                radius: 120,
                level: 2,
                inCar: true,
                marker: 'goto',
                objective: 'RIDE THE TOP DECK OF THE FINANCIAL GARAGE',
                onStart: [{ type: 'pager', text: 'THE DENTIST: TOP DECK. THEN SEND IT OFF THE KICKER.' }]
            },
            {
                kind: 'stunt_jump',
                spot: 'financial-plaza',
                radius: 420,
                fromDeck: true,
                minDist: 90,
                marker: 'goto',
                objective: 'SEND THE BIKE OFF THE ROOF!',
                onStart: [{ type: 'bark', speaker: 'the-dentist', mood: 'smirk', text: 'COMMIT. NO BRAKES.' }]
            },
            {
                kind: 'lose_heat',
                timeLimit: 120,
                marker: 'kill',
                objective: 'LOSE THE HEAT!',
                onStart: [{ type: 'heat', source: 'scripted', amount: 1.5 }]
            }
        ],
        failIf: { playerDeath: true }
    })
];

export const DIALOGUES = [
    defineDialogue({
        id: 'act1.pinkslip.intro',
        mode: 'modal',
        entry: 'open',
        nodes: {
            open: {
                speaker: 'mama-volta',
                mood: 'smirk',
                lines: [
                    "HEY KID. THAT PINK HELLCRAB'S BEEN SITTING BEHIND THE VELVET LOUNGE ALL WEEK.",
                    'MY BUYER WANTS IT AT THE HARBOR YARD. TONIGHT.'
                ],
                choices: [
                    {
                        id: 'clean',
                        label: 'CLEAN RUN',
                        hint: 'HALF THE HEAT · $10,000',
                        effects: [{ type: 'mission_param', key: 'heat', value: 0.5 }],
                        next: 'go'
                    },
                    {
                        id: 'hot',
                        label: 'HOT WHEELS',
                        hint: '1 STAR · +$2,000',
                        effects: [
                            { type: 'mission_param', key: 'heat', value: 1 },
                            { type: 'mission_param', key: 'payout', delta: 2000 }
                        ],
                        next: 'go'
                    },
                    { id: 'tip', label: 'WHERE EXACTLY?', hint: 'MAP TIP', goto: 'tip', effects: [] }
                ]
            },
            tip: {
                speaker: 'mama-volta',
                mood: 'neutral',
                lines: ['THE VELVET LOUNGE, RED LIGHT MIDTOWN. ASK FOR THE BACK ALLEY. LOOK FOR THE PINK PAINT.'],
                effects: [{ type: 'map_tip', spot: 'hub:velvet-lounge' }],
                next: 'go'
            },
            go: {
                speaker: 'mama-volta',
                mood: 'smirk',
                lines: ['DON’T SCRATCH IT. AND DON’T BRING COPS TO MY YARD.'],
                completes: true
            }
        }
    }),

    defineDialogue({
        id: 'act1.pinkslip.retry',
        mode: 'modal',
        entry: 'open',
        nodes: {
            open: {
                speaker: 'mama-volta',
                mood: 'angry',
                lines: ['AGAIN? THE CAR IS STILL IN MIDTOWN. GO.'],
                completes: true
            }
        }
    }),

    defineDialogue({
        id: 'act1.hookline.intro',
        mode: 'modal',
        entry: 'open',
        nodes: {
            open: {
                speaker: 'cousin-ricky',
                mood: 'panicked',
                lines: [
                    'THE STRONGBOX BROKE DOWN IN THE PIER 4 YARD. ARMORED. HEAVY. MINE.',
                    'YOU TAKE THE WRECKER, YOU HOOK IT, YOU PARK IT IN THE YARD. EASY MONEY.'
                ],
                choices: [
                    {
                        id: 'take',
                        label: 'I’LL TAKE IT',
                        hint: 'YARD · 4 MINUTES',
                        effects: [{ type: 'mission_param', key: 'heat', value: 0.5 }],
                        next: 'go'
                    },
                    { id: 'ask', label: 'WHY IS IT STILL WARM?', hint: 'ASK QUESTIONS', goto: 'ask' }
                ]
            },
            ask: {
                speaker: 'cousin-ricky',
                mood: 'smirk',
                lines: ['BECAUSE THE GUARDS ARE STILL IN IT. DON’T LET ’EM OUT.'],
                next: 'go'
            },
            go: {
                speaker: 'cousin-ricky',
                mood: 'neutral',
                lines: ['T TO HOOK. H FOR THE HORN. TRY NOT TO NEED THE HORN.'],
                completes: true
            }
        }
    }),

    defineDialogue({
        id: 'act1.hookline.retry',
        mode: 'modal',
        entry: 'open',
        nodes: {
            open: {
                speaker: 'cousin-ricky',
                mood: 'angry',
                lines: ['THE WRECKER IS STILL IN THE YARD. HOOK. DRAG. PARK. GO.'],
                completes: true
            }
        }
    }),

    defineDialogue({
        id: 'act1.skyrun.intro',
        mode: 'modal',
        entry: 'open',
        nodes: {
            open: {
                speaker: 'the-dentist',
                mood: 'neutral',
                lines: [
                    'A CLIENT WANTS A VOLT RS-600 DELIVERED. NO TRAILER. NO WITNESSES.',
                    'THE GARAGE ROOF IS YOUR RUNWAY. I LEFT THE BIKE ON THE PLAZA.'
                ],
                choices: [
                    {
                        id: 'ride',
                        label: 'I CAN RIDE IT',
                        hint: 'TOP DECK · KICKER',
                        effects: [{ type: 'mission_param', key: 'heat', value: 1 }],
                        next: 'go'
                    },
                    {
                        id: 'nervous',
                        label: 'I DON’T DO ROOFS',
                        hint: 'LOWER PAYOUT',
                        effects: [{ type: 'mission_param', key: 'payout', delta: -2000 }],
                        next: 'go'
                    }
                ]
            },
            go: {
                speaker: 'the-dentist',
                mood: 'smirk',
                lines: ['THE KICKER IS THE NORTH LIP. LAND IT OR THE BIKE IS MINE.'],
                completes: true
            }
        }
    }),

    defineDialogue({
        id: 'act1.skyrun.retry',
        mode: 'modal',
        entry: 'open',
        nodes: {
            open: {
                speaker: 'the-dentist',
                mood: 'angry',
                lines: ['THE BIKE IS STILL ON THE PLAZA. THE ROOF IS STILL THERE. GO.'],
                completes: true
            }
        }
    })
];
