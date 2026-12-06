---
version: 1
slug: "index-html"
primary_target: "index.html"
related_targets: ["src/styles","src/pad/layout.js","src/cast/pedals.js"]
---

# Surface: the game (index.html)

Scope: the UI shell only: title screen, in-game HUD (status, wallet/clock, minimap frame, pager, radio, district sign, shout banners, barks, shop prompt), dialogue, pause menu/manual, foldout map frame and legend, TV & controllers / pairing / Cast menus, touch controls, Cast ghost pedals, and the ?pad= phone controller. Mode: Experience (the game leads).
Audience/job: public browser players, phone and desktop equally, plus TV/Cast with a phone pad; seconds to play, readable mid-chase.
Constraints: never alter pixel-art assets, sprites or city rendering; keep the large touch zones and eyes-free layout of the ?pad= controller and Cast ghost pedals; touch fully playable; HUD never covers the play centre; parody names only (PRODUCT.md). Anti-references: dark ground with bright/hazard-yellow accent, CRT scanlines, glow or glowing borders, backdrop blur, generic three-card SaaS modals.
Wink lands on: the title's frame-break, shout banners, pager, radio, pushbuttons.

## Direction contract
THESIS: The shell is arcade-cabinet side art: flat screen-printed spot inks on coloured laminate, every panel edged in rubber T-molding, every action a round pushbutton. The game screen is a window cut into the art, and the art breaks its frame. Refuses dark HUD glass over a neon arcade, and refuses retro CRT costume.

OWN-WORLD: Tangerine laminate ground (#ff6b2c) with a printed sunburst; cobalt (#2443c4) and mint (#63e2b4) spot inks; cream (#f5eedf) panels; ink (#16141c) outlines and kick plate. Flat fills, no gradients standing in for light, no glow. T-molding: a thick coloured rounded edge plus an ink keyline on every panel and the screen. Pushbuttons: round, ink-ringed, pressed = depressed and inverted. One monumental display face (Archivo, expanded, black) for all display work; Barlow Condensed with tabular numerals for labels and numbers. Getaway coupe, cop cruiser, tyre smoke and Neon Bay skyline drawn as flat silhouettes.

STORY: The player sees the live city through a cabinet screen, a getaway car bursting out of it with a cruiser on its tail, gets the genre and the joke at once, hits the 1P START pushbutton and is driving within seconds; in play the HUD pieces are small laminate panels at the edges that stay calm mid-chase.

FIRST VIEWPORT: Desktop: GRAND (ink) LARCENY (cream) across the top at display scale; the attract-mode city in a centred screen about 60% wide, cobalt T-molding with ink keyline; '97 as a mint pushbutton at the screen's upper-right; coupe breaking out over the lower-right edge with tyre smoke, cruiser lower-left; cobalt skyline behind; an ink kick plate along the bottom with the tagline, How to play and TV & pads pills, and the tangerine 1P START pushbutton at the right as the primary action. Phone portrait: logo stacked top, screen full width, one car breaking the frame, kick plate with START under the thumb. Phone landscape: one-line logo, screen fills the height, START on the right edge.

FORM: Side Art (cabinet side-art laminate), V2 "Break the Frame" composition; candidate 7 of the re-roll-1 grounded list, pinned by the user ("I love the Side Art one"), composition chosen from three. seed:d2180f4d0fffa07b. Signature interaction: pressing 1P START grows the screen to full bleed while the cars drive off the edges, so the cabinet opens into the game. Motion grammar: hard two-state presses; panels slide in once on cubic-bezier(.16,1,.3,1); meters move with weight and overshoot; nothing loops for decoration. Raises: states never colour-only; HUD slots repack in whole cells; one live element carries the hot ink; multi-step flows run as numbered stations.

FINISH: unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance
