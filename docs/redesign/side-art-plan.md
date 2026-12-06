# UI shell redesign: "Side Art", Break the Frame

## Context

Playtesters flag the current look (dark ground with a hazard-yellow accent) as AI slop. Surfaces added later (phone pad, TV and pairing menus, dialogue, map legend) ignore the system completely, and new HUD content no longer fits on phones. You chose to replace the visual world with **Side Art**: arcade-cabinet side art printed in flat spot inks on coloured laminate, panels edged in T-molding, round pushbuttons. Composition: **V2 "Break the Frame"**.

- Direction contract: `.impeccable/surfaces/index-html.md`.
- Chosen sketch: [side-art-v2-sketch.html](side-art-v2-sketch.html) (self-contained; open it in a browser). It is a first-viewport thumbnail at 1440x900. The build owes every other size and state.

**In scope:** the HTML/CSS UI shell only (title, HUD, dialogue, pause/manual, map frame and legend, TV/pairing/Cast menus, touch controls, Cast ghost pedals, the `?pad=` controller, DESIGN.md).
**Not touched:** pixel art, sprites, city rendering.
**Must keep:** the pad's and ghost pedals' zone geometry, so play stays eyes-free.

## Review findings (evidence: screenshots at 360x640, 390x844, 844x390, 1440x900, 1920x1080, Cast 1280x720)

**Slop**

- `src/styles/pad.css`: grey rounded rectangles with no brand at all.
- `src/styles/tv.css`: a Title Case black modal with ghost buttons.
- `src/styles/dialogue.css:16-48`: CRT scanlines, `backdrop-filter: blur`, and a side-tab border (detector warning at `:228`).
- Map legend: a dark glass panel.
- 70 font sizes, 48 colours and 11 radii off the design tokens.

**Fit failures**

- Phone landscape title: the logo takes half the screen and the tagline sits over the window.
- 360 wide: the PLAY sticker clips "TV & controllers".
- Portrait HUD: the pager wraps to 4 lines and the mission strip hides under the minimap.
- Landscape pause: four huge empty stat tiles.
- Landscape dialogue: covers about 90% of the screen.
- Pad in portrait: labels clip.

**Root causes**

- 15 media queries across 7 files with overlapping thresholds.
- Fixed pixel sizes.
- About 20 absolutely positioned HUD pieces, each guessing a corner, so every new piece collides with another.

## Phase 1: foundations (do first; everything else depends on it)

1. New `src/styles/tokens.css`, replacing `:root` in `base.css`:
    - Palette:
        - laminate `--tan #ff6b2c` (ground)
        - spot inks `--cob #2443c4` and `--mint #63e2b4`
        - panel `--cream #f5eedf`
        - keyline `--ink #16141c`
        - one dark tone of each ink, for pressed states
    - District inks, used by the district sign and the minimap frame.
    - Fluid type scale (`clamp()` steps: display, banner, title, body, label, numeral). Barlow Condensed uses `font-variant-numeric: tabular-nums`.
    - Spacing on a 4px grid.
    - Radii: panel, pill, round.
    - Remove `--hazard`, `--silver*`, `--paper*` and `--box`.
2. New `src/styles/primitives.css`, holding the world's only components:
    - `.panel`: cream fill, a coloured T-molding ring via `box-shadow` spread, ink keyline.
    - `.push`: the round pushbutton. Pressed sinks 6px and inverts; no fades.
    - `.pill`
    - `.screen-frame`
    - `.kick`: the ink kick plate.
    - Every state also changes shape or label, never colour alone.
3. One layout-tier system replacing the scattered queries:
    - `src/styles/responsive.css` defines four tiers once: `phone-p` (portrait), `phone-l` (height ≤ 500), `desk`, and `tv` (the existing `body.cast` plus a ≥1800px tier).
    - Every other file only reads tier tokens. Delete the per-file `@media` blocks.
4. HUD slot grid in `src/styles/hud.css`:
    - `#hud` becomes a full-viewport CSS grid with safe-area padding and named edge slots: `tl tc tr / l · r / bl bc br`. The centre cell stays empty (the clear-windscreen rule).
    - Each slot is a flex stack, so pieces queue instead of overlapping.
    - Give each piece a slot:
        - status → tl
        - wallet + clock (merged) → tr
        - minimap → tr, under the wallet
        - mission strip + pager → tc
        - district sign → bc
        - radio → bl
        - touch keys → bl/br
        - rotate hint and toasts → tc
    - New content only needs a slot, never coordinates.
    - Keep every element id: `src/ui.js`, `src/hud.js` and the e2e specs select by id.
5. Fold to stub (the phone-p and phone-l tiers):
    - The pager collapses to a one-line ticker with an unread pip; tap to expand.
    - The status panel drops labels.
    - The mission strip truncates with an ellipsis and opens on tap.
    - The work is in `src/hud.js` (a small toggle class) and CSS.

## Phase 2: title screen (V2), `index.html` `#box`, rewriting `src/styles/box.css`

- Laminate ground with a printed sunburst (flat `repeating-conic-gradient`, two tangerines, no light effects).
- Cobalt skyline silhouette.
- GRAND (ink) LARCENY (cream) in Archivo at 125% width, weight 900.
- `#box-window` becomes the screen with cobalt T-molding.
- '97 as a mint `.push`.
- Coupe breaking the lower-right frame, cruiser lower-left.
- Ink kick plate: tagline, `#btn-open-manual` "How to play", `#btn-tv` "TV & pads", records, and `#btn-start-game` as the tangerine 1P START `.push`.
- Silhouettes go in one inline SVG sprite, `src/assets/ui/side-art.svg` (coupe, cruiser, smoke, skyline), lifted from the sketch.
- Tiers:
    - phone-p: stacked logo, full-width screen, one car, kick plate with START at the thumb.
    - phone-l: one-line logo, screen at full height, START on the right edge, links in the kick plate.
    - tv: overscan-safe.
- Signature interaction: extend the existing `box.classList.add('opening')` (`src/ui.js:222`). The screen grows to full bleed while the cars drive off the edges, once, with `cubic-bezier(.16,1,.3,1)`. Reduced motion gets a plain fade.

## Phase 3: in-game HUD pieces (`src/styles/hud.css`)

- **Status:** a cream panel. Health and armour bars move with weight and a little overshoot (transition easing only). Wanted icons are printed stars with a filled/outlined shape state.
- **Wallet and clock:** one panel, Barlow numerals, cash pop.
- **Minimap:** a T-molding frame in the current district's ink.
- **Pager:** a cream instruction card with an ink header, not a dark device.
- **Radio:** a cobalt panel with the frequency in monumental numerals.
- **District sign:** a speed-band stripe in the district ink.
- **Shout banner (`#big-banner`):** monumental display type with an ink stroke, slams in once. It is the one hot element on screen.
- **Barks, shop prompt, cash delta, damage flash:** recoloured to the inks. The damage flash vignette stays, retuned to the new tones and with no glow.

## Phase 4: dialogue, pause and map

- **Dialogue (`src/styles/dialogue.css`):**
    - Delete the scanlines, blur and side-tab.
    - Shade becomes a flat ink at 60%.
    - The frame is a `.panel` with mint T-molding.
    - The portrait is a plate on a fixed flat backdrop per contact, with a ruled name caption.
    - Choices are numbered `.push` rows.
    - phone-l: portrait column left, text and choices right, `max-height: 62dvh`.
    - phone-p: portrait shrinks to a 72px chip beside the name.
    - Portraits: the 256px art now lives in `src/assets/sprites/portraits/` (the folder was misspelled `portaits`, so the loader never saw it). Files are named per character (bishop, candy, gavin, kowalski, mama_velvet, nick, sal, sterling). The current four contacts stay on procedural busts by choice. Size the plate so 256px art shows at an integer scale (128px or 64px).
- **Pause and manual (`src/styles/manual.css`):**
    - Becomes the cabinet's instruction card.
    - GAME/GUIDE tabs are pushbuttons.
    - Stats are one numeral row instead of 4 tiles (fixes the empty landscape tiles).
    - Actions are a 2-column list of pills, with Back to the streets as the primary `.push`.
    - phone-l: two columns, scroll within the card.
    - Keycaps drawn as small pushbuttons.
- **Map:** `#map-legend-card` and `.map-head` become cream panels; the map buttons become `.push`. The map canvas is untouched.

## Phase 5: TV, pad and ghost pedals

- **`#tv-menu` (`src/styles/tv.css`):**
    - Rebuilt as numbered stations: 1 Choose, 2 Scan / enter code, 3 Start.
    - QR on a cream panel.
    - Code in monumental numerals.
    - Options are pills.
    - A thick mint focus ring for remote and gamepad navigation, since the spatial nav moves focus.
    - The tv tier sizes it at 10-foot.
- **`?pad=` (`src/styles/pad.css`, `src/pad/layout.js`):**
    - Restyle only: laminate ground, zones as cream panels / pushbuttons with display labels, pressed = invert.
    - Keep every zone's position and size.
    - Fix portrait clipping with container-query units (`cqi`) and no-wrap labels.
- **Ghost pedals (`src/cast/pedals.js`, `tv.css`):** inks only. The `--ghost` opacity mechanism and layout stay as they are.
- **Touch controls (`src/styles/touch.css`):** `.pad-btn` become pushbuttons; the stick base becomes a printed joystick gate. Sizes unchanged.

## Phase 6: verification and finish

1. New e2e spec `e2e/layout.spec.js` (reusing the boot steps in `e2e/smoke.spec.js` and the `__gl.missions.startMission` hook from `e2e/dialogue.spec.js`). At 360x640, 390x844, 844x390, 1280x720, 1440x900 and 1920x1080, with touch emulation on the phone sizes, it asserts:
    - (a) no two visible HUD pieces' rects intersect, on the title, the HUD, with the pager open, during the mission and in dialogue;
    - (b) no visible element overflows the viewport;
    - (c) pad zone rects match a stored geometry snapshot, which guards blind play.
2. Run the existing suites unchanged: `npm run test:e2e` (smoke, dialogue, tv, cast, gamepad), `npm run test:run`, `npm run lint`, `npm run typecheck`.
3. Recapture the screenshot matrix with `npm run ui:shots` (dev server running). Compare against the pre-redesign baseline: run `node scripts/ui-shots.mjs <url> .impeccable/review/before` on main to regenerate it. Then run `.agents/skills/impeccable/scripts/impeccable first-viewport` for the title, and `impeccable detect --json --changed`.
4. Finish review (the `impeccable-finish-reviewer` subagent) against the contract and the V2 sketch. Then the documenter rewrites DESIGN.md and `.impeccable/design.json` for the new world. Ask you first: refresh, overwrite or merge the existing DESIGN.md.

## Before the build

1. Doctor findings: refresh the stale `.impeccable/design.json` (`document`), and decide on `design-compact` for DESIGN.md. Both describe the outgoing world. The documenter rewrites them from the built world at the finish anyway.
2. Start Phase 1 on `feat/side-art-redesign`.

## Suggested PR slices

1. Foundations + HUD slot grid + layout spec (the fit fixes land here, still on the old colours).
2. Title.
3. HUD pieces.
4. Dialogue, pause, map.
5. TV, pad, ghost, touch.
6. DESIGN.md.
