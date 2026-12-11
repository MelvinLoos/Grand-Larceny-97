# Grand Larceny '97 — Engine Architecture & Complete Data Schema Specification

## Context

The game is a ~12k-line Canvas2D prototype. Its state lives in mutable object arrays (`cars`, `peds`, `bullets`, `particles`, `decals`, …) in `src/state.js`. Every system loops over every entity each frame, and the 60×60-tile city (8640 px square) is fully simulated. To grow the city 4–16× and add a living A-Life city, lighting and saves without rewrites, we move to:

- **`bitECS`** structure-of-arrays (SoA) stores plus fixed pools;
- a **3-tier simulation bubble** with chunk persistence;
- **PixiJS v8** for rendering.

This document is the blueprint. The migration follows §7, one PR at a time; each PR keeps the game buildable, tested and playable.

Conventions: `f32/i32/u32/u16/u8/i8` = TypedArray element types. **Color** = `u8` index into the global `ColorTable` (runtime-extensible, ≤256 entries). It replaces hex strings.

**Ref** = `u32` that replaces every object pointer (`p.cruiser`, `rescue.target`, `mission.targetEntity`, `bay.car`, …):

- `packRef(gen, eid) = ((gen << 20) | eid) >>> 0`. The `>>> 0` keeps bit 31 from producing a negative JS number in comparisons.
- `refEid(r) = r & 0xFFFFF`; `refGen(r) = r >>> 20`.
- `Gen` is a `Uint16Array(MAX_EID)` initialised to `1` and bumped on free with `Gen[eid] = ((Gen[eid] + 1) & 0xFFF) || 1`, so it stays in `1..4095`.
- `eid = 0` is therefore a valid entity, while `Ref === 0` is unambiguously null.
- `isLive(r) = r !== 0 && Gen[refEid(r)] === refGen(r)`.

### Findings from the audit that shape the design

1. **Wrecks never leave `cars[]`.** `update.js` skips `hp<=0` cars before the recycle branch, and `reapSunk` removes only `sunk`/`despawn`. Long sessions grow every O(n) loop. The new design fixes this with dehydration and decay (§4).
2. **`destroyCar` schedules its explosion with `setTimeout(60ms)`** (`combat.js:286`). It fires while paused and cannot be replayed deterministically. Replace it with a sim timer queue.
3. **Some decays are per-frame, not per-second**: `lateralSpeed *= 0.965` (handbrake), AI `lat *= 0.78/0.94`, `vx *= 0.82` on barrier break. Car handling therefore differs on 120/144 Hz screens. A fixed 60 Hz step makes 60 Hz the reference feel.
4. **GC hot spots:**
    - `flowHeap.push([cost, idx])` allocates at 4 Hz;
    - every rescue dispatch allocates 60 `Float32Array`s (`newField()`);
    - particles, bullets, texts and peds use `push`/`splice`;
    - `decals.shift()` is O(n) at its 420 cap;
    - `render()` allocates `cars.filter`, `[...fl]` and `props.concat().sort()` every frame;
    - `flowTarget`, `wheelPos` and `driverDoorPoint` return object literals.
5. **Sim code touches the DOM and audio directly**: `heat.js` toggles `#hud-wanted`, `stunts.showBreath`, `hud.*`, and `audio.*` everywhere. Headless tests need a sim→shell event bus.
6. **The sim uses wall-clock time**: `performance.now()` in `bump()/crashAt`, `mouse.movedAt` turret logic, and `Math.random` everywhere. Tests need an injected `simClock` and a seeded `rng`.
7. **`SharedArrayBuffer` needs COOP/COEP headers, and GitHub Pages (the deploy target per `vite.config.js`) cannot set them.** Worker hand-off must default to transferable snapshots (§4.4).
8. **Medics revive corpses** by removing the decal object (`emergency.js:248`). Corpses therefore cannot be baked into a texture until their casualty window (30 s) closes.
9. Dead fields: `emergency.medics` is unused. The casualty comment says `t`, but the field is `age`. `ped.drowned` is written but never read.

---

## 1. Complete audit and destination map

Destination legend:

- **C** = bitECS component
- **G** = chunk-grid TypedArray (static row-major S / dynamic chunk-major D)
- **R** = persistent dehydrated record
- **N** = road/sidewalk nav graph
- **P** = render-only pool (not ECS, not saved)
- **S** = singleton store (TypedArray-backed where numeric)
- **U** = UI/DOM shell (unchanged)
- **K** = static config/def table (unchanged JS objects, referenced by `u8` id)

### 1.1 `game` (state.js)

| Field                                   | Type → Dest               | Notes                                          |
| --------------------------------------- | ------------------------- | ---------------------------------------------- |
| state (`title/play/paused`)             | u8 enum → S `App`         | sim still runs on `title` (attract mode)       |
| manualFrom, mapFrom                     | u8 → S `App`              |                                                |
| lastFrameTime                           | f64 → S `App.loop`        | becomes fixed-step accumulator                 |
| attractWindow {x,y}                     | f32×2 → S `App`           | building vanishing point on title, `hMul*0.35` |
| lastWantedLevel                         | i8 → S `UiCache`          | HUD diff guard                                 |
| districtTimer, pagerTimeout, radioTimer | timer handles → U         | DOM-only, stay in hud.js                       |
| districtCooldown                        | f32 → S `UiCache`         |                                                |
| gangTimer                               | f32 → S `Factions.spawnT` |                                                |
| mapOpen                                 | u8 → S `App`              |                                                |
| policeFlowTimer                         | f32 → S `Nav.policeFlowT` | 4 Hz rebuild                                   |
| dprCap, frameEma, slowTime              | f32 → S `Quality`         | adaptQuality 2→1.5→1 maps to Pixi `resolution` |
| touchMode                               | u8 → S `Input`            | written by touch.js                            |

### 1.2 `player` (state.js) → one ECS entity tagged `Player` + `PlayerState` singleton

| Field                                           | Dest                                                              |
| ----------------------------------------------- | ----------------------------------------------------------------- |
| x, y, vx, vy, angle                             | C `Position`, `Velocity`, `Rotation`                              |
| hp, maxHp, armor, breath                        | C `Health`                                                        |
| hpSeen                                          | S `UiCache.hpSeen` (damage-flash tracker)                         |
| score                                           | S `Progression.cash` (u32)                                        |
| multiplier                                      | S `Progression.multiplier` (u8 1..9)                              |
| wanted, unseenTimer, probation, probationWanted | S `Heat`                                                          |
| inCar                                           | C `PlayerState.vehicleRef` (Ref) + `Crew.driverRef` on the car    |
| weaponIdx, ammo[8] (∞ = Infinity)               | C `Loadout.slot`, `ammo0..7` (i32, −1 = ∞)                        |
| fireTimer                                       | C `Loadout.fireT`                                                 |
| deadTimer, deadReason                           | S `PlayerState.deadT` f32, `deadReason` u8 (WASTED/BUSTED/FISHES) |
| walkCycle, _lastWC                              | C `Anim.phase` + `PrevPosition` (moving test)                     |
| currentDistrict                                 | S `PlayerState.district` i8                                       |
| swimming                                        | C `Elevation.flags.SWIMMING`                                      |
| carHitT                                         | C `Health.hurtCd`                                                 |
| exitGrace                                       | C `ArrestState.exitGrace`                                         |

### 1.3 `car` (entities.js `createCar` + late-added fields)

| Field                                                                                   | Dest                                                                                             |
| --------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| id (survives recycling)                                                                 | C `Identity.legacyId` u32; R `legacyId`                                                          |
| typeKey, spec                                                                           | C `Vehicle.archetype` u8 → K `CAR_TYPES` row                                                     |
| x, y, vx, vy, speed, angle                                                              | C `Position`, `Velocity`, `Rotation`, `Drive.speed`                                              |
| z, vz, spin                                                                             | C `Position.z`, `Velocity.vz`, `Rotation.angVel`                                                 |
| airborne, onBridge, onRamp, sink, sunk                                                  | C `Elevation` (flags + `sink` f32)                                                               |
| jump {sx,sy,maxH,rot,fromRamp,west}                                                     | C `Jump` (added only while airborne)                                                             |
| color, paletteID                                                                        | C `Vehicle.colorIdx` (single Color; mission pink/gold, wreck `#27272a` registered in ColorTable) |
| turretAngle, targetAngle                                                                | C `Turret.angle/targetAngle`                                                                     |
| doorT                                                                                   | C `VehicleDamage.doorT` (+ `doorMask` future)                                                    |
| hp, maxHp                                                                               | C `VehicleDamage.hp/maxHp` f32                                                                   |
| aiMode (`traffic/parked/police/player/target/rescue`)                                   | C `AgentAI.mode` u8                                                                              |
| sirenOn, lightsOnly                                                                     | C `Gadgets.flags`                                                                                |
| driver                                                                                  | C `Crew.flags.HAS_DRIVER` (later `driverRef`)                                                    |
| burnTimer (smoke accum), burnT (wreck fire)                                             | C `VehicleDamage.smokeT`, `fireT`                                                                |
| turnCooldown, roadDir, nextRoadDir, intersectKey, cruiseSpeed, stuckTimer, reverseTimer | C `TrafficNav`                                                                                   |
| honkCooldown                                                                            | C `Gadgets.hornCd`                                                                               |
| crewCount, deployed, deployT                                                            | C `Crew`                                                                                         |
| dismount {state,t}, pinT, stranded, pursuit, pursuitRole                                | C `Pursuit`                                                                                      |
| poppedTires (4-bit FL,FR,RL,RR)                                                         | C `VehicleDamage.tires` u8 (bits 4–7 reserved for rim-destroyed)                                 |
| medkitUsed, serviceLock, missionCar, despawn                                            | C `VehicleDamage.flags` u16                                                                      |
| roadblock                                                                               | C `Pursuit.roadblockRef`                                                                         |
| rescue {kind,state,targets/target,flow,flowT,age,t,medics,hornT}                        | C `Rescue` (flow → `flowSlot` u8 into FlowFieldPool)                                             |
| radioStation                                                                            | C `Gadgets.station` u8 (enum of `STATIONS`)                                                      |
| hasBomb, bombArmed, bombTimer, bombBeep                                                 | C `Gadgets.bombState` u8, `bombT`, `beepT`                                                       |
| slip, handbrake, throttle                                                               | C `Drive` (read by audio screech/engine)                                                         |
| crashAt (perf.now)                                                                      | C `VehicleDamage.crashCd` f32 (sim time)                                                         |
| scrapeT                                                                                 | C `VehicleDamage.scrapeT`                                                                        |
| _grime (canvas), _gs (seed)                                                             | `_gs` → C `Vehicle.grimeSeed` u32 (also in R); canvas → P atlas variant                          |

### 1.4 `ped` (all roles: civilian, cop, swat, fed, medic, gangster, hallelujah, boss, guard)

| Field                                        | Dest                                                       |
| -------------------------------------------- | ---------------------------------------------------------- |
| x, y, angle, speed                           | C `Position`, `Rotation`, `Character.speed`                |
| color, hair, skin                            | C `Character.shirt/hair/skin` (Color)                      |
| role                                         | C `Character.role` u8                                      |
| hp                                           | C `Health.hp`                                              |
| panicTimer, shootTimer, burst                | C `AgentAI.panicT`, `Loadout.fireT/burst`                  |
| leaderIdx, waypointIdx (conga)               | C `AgentAI.leaderRef`, `wpIdx`                             |
| turf, hostileTimer                           | C `Faction.turf`, `hostileT`                               |
| wp {x,y}, wpT                                | C `AgentAI.wpX/wpY/wpT`                                    |
| cruiser, retreat                             | C `LawOfficer.cruiserRef`, `AgentAI.flags.RETREAT`         |
| cover {x,y}, rb                              | C `LawOfficer.coverX/Y`, `flags.HAS_COVER`, `roadblockRef` |
| provoked, closeSeen, freezeT, arrestT, pullT | C `LawOfficer`                                             |
| job {target,state,t,ttl,car,done,zapped}     | C `Medic` (target = casualty slot u16, carRef)             |
| kbx, kby                                     | C `Knockback`                                              |
| drowned                                      | C `Health.flags.DROWNED`                                   |
| _px, _py, _ph (render walk phase)            | `PrevPosition` + C `Anim.phase`                            |

### 1.5 Other entities and lists

| Object / fields                                                                                                                                                                                                                                                       | Dest                                                                                                               |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| **bullet** x,y,vx,vy,damage,explosive,fromPlayer,life                                                                                                                                                                                                                 | C `Projectile` + `Position/Velocity/Lifetime` (pool 512)                                                           |
| **pickup** kind,color,x,y,timer,hintT,seed                                                                                                                                                                                                                            | C `Pickup` (static spawn anchors in G prop table)                                                                  |
| **payphone** x,y,ringPhase,wasRinging,label                                                                                                                                                                                                                           | Anchor in `BuildingRegistry` anchors + S `Payphones` SoA (ringPhase f32, flags u8)                                 |
| **bay** type,tx,ty,dir,x,y,ex,ey,shutter,roofAlpha,state,timer,cooldown,meta,car,chk                                                                                                                                                                                  | `BuildingRegistry` row (kind SPRAY/BOMB/EXPORT) + `BldgDyn` SoA; `roofAlpha` → P                                   |
| **roadblock** x,y,theta,expire,props[]                                                                                                                                                                                                                                | C `Roadblock` entity; props → C `Prop`(SAWHORSE) entities with `roadblockRef`                                      |
| **roadblock prop** x,y,angle,hit,life,vx,vy,spin                                                                                                                                                                                                                      | C `Prop` + `Velocity` + `Rotation.angVel` + `Lifetime`                                                             |
| **spikeStrip** x,y,angle,len,z,hit(Set),rb                                                                                                                                                                                                                            | C `Hazard`(SPIKE) with `hit0..7` Ref ring + `roadblockRef`                                                         |
| **particle** x,y,vx,vy,size,color,life,maxLife,square,ring,grow,drag,amp,phase                                                                                                                                                                                        | P `ParticlePool` SoA ring (2048)                                                                                   |
| **floatingText** text,x,y,vy,life,maxLife,color,scale                                                                                                                                                                                                                 | P `TextPool` (32; text in a JS string array, not hot)                                                              |
| **decal** type(skid/scrape/blood/crater/corpse),x,y,angle,size,color,head                                                                                                                                                                                             | D `DecalRing` per chunk (R) + live corpse sprite until casualty expires                                            |
| **foliage** type,x,y,img,shadow,size,canopyR,trunkR,h,seed,pal,shakeTimer,hitCd,alpha                                                                                                                                                                                 | G static `PropTable` (FOLIAGE) + dyn `PropDyn` (shakeT, hitCd); `alpha` → P                                        |
| **foliageGrid** Map tile→[]                                                                                                                                                                                                                                           | G CSR `propStart/propCount` per tile                                                                               |
| **lowBarriers** x0,y0,x1,y1,kind,top,tx,ty,d,breakable,climb,broken                                                                                                                                                                                                   | G `BarrierTable` SoA + per-tile CSR; `broken` → dyn bit                                                            |
| **bldgMeta** h,roof,wall,dark,win,winAlpha,neon,style,kind,fp,west                                                                                                                                                                                                    | `BuildingRegistry` + per-tile `buildingId`, `insetMask`                                                            |
| **mapGrid**                                                                                                                                                                                                                                                           | G `tileType` (row-major, `mapGrid[y]` = `subarray` view for legacy readers)                                        |
| **policeFlowDist** Array<Float32Array>                                                                                                                                                                                                                                | S `FlowFieldPool` slot 0 (flat Float32Array with row views)                                                        |
| **emergency** casualties[{x,y,age,decal,claimed}], ambulanceCd, fireCd, scanT                                                                                                                                                                                         | S `Emergency` (casualty SoA ring of 32)                                                                            |
| **exportBoard** {hellcrab,blitz,cabbie,bumbler}                                                                                                                                                                                                                       | S `Progression.exportMask` u8                                                                                      |
| **mission** active,stage,type,kind,title,targetX/Y,targetEntity,timer,alerted,completedCount                                                                                                                                                                          | S `MissionState` (+ `MissionGraph` defs, §5)                                                                       |
| **heat** cooldowns{},dispatchCd,fillTimer,lastLevel,cooling,losTimer,seen,roadblockCd; module `roleFlip`                                                                                                                                                              | S `Heat` (cooldowns = Float32Array[CRIME_COUNT])                                                                   |
| **camera** x,y,zoom,targetZoom,shake                                                                                                                                                                                                                                  | S `Camera` (+ prevX/prevY for interpolation)                                                                       |
| **view** w,h,dpr,fit,short,scale,insetTop,shiftY                                                                                                                                                                                                                      | S `View` (written by ui.js `handleResize/measureHud`)                                                              |
| **keys, mouse, stick**                                                                                                                                                                                                                                                | S `Input` (unchanged shape; keys keep virtual `Fire`,`Brake`,`KeyB`)                                               |
| **LANDMARKS** (playerSpawn, rects, parkLoop, parkedCars, tank, pickups, gangTurfs, missions.*, exportBoard, keepClear)                                                                                                                                                | `BuildingRegistry` anchors + S `WorldAnchors` (gen-time)                                                           |
| **RIVER** (x0,x1,bridges,broken,slips,star,gap)                                                                                                                                                                                                                       | Gen params → G tiles (`zProfile`) + anchors                                                                        |
| **Module state**: update.js `stickReverse`, `bombKeyHeld`; river.js `healTimer`, `breakables`; entities `nextCarId`; city `bayByTile`, `flowHeap`; render `navBlend`, `_brick`, `_bayFloor`, `render._paper`; minimap `bake`, `radarCtx`, `mapRaf`; stunts `breathEl` | Sim ones → S (`Input.stickReverse`, `Input.bombLatch`, `Barriers.healT`, `Identity.nextLegacyId`); render ones → P |

### 1.6 Static definitions (stay as JS tables, referenced by u8 id)

`config.js`: TILE_PROPS, WEAPONS, CAR_TYPES, WANTED_TIERS, STATIONS, CIVIL_STATIONS, all physics constants. `districts.js`: DISTRICTS. `palette.js`: palettes, street names. `heat.js` CRIMES. `shops.js` BAY_INFO and costs. `foliage.js` PALETTES. These become **K** tables with stable numeric ids (`ARCH_HELLCRAB=0…`). Ids are append-only, so saves never break.

### 1.7 Modules that stay unchanged (behind adapters)

- **`src/audio/*`**: untouched. It reads `state.cars`, `state.player`, `state.camera`, `tileAtWorld`, `isRoadTileType`, `flatCount`. It reads car fields: `x, y, vx, vy, speed, spec{maxSpeed,sprite,siren}, hp, sink, airborne, throttle, slip, handbrake, onBridge, sirenOn, lightsOnly, radioStation`. The **LegacyView** adapter (§7) keeps these exports with the same shapes.
- **`index.html`, `src/styles/*`, `touch.js`, `safe.js`, `haptics.js`, `public/sw-reload.js`, `main.js` SW update logic**: unchanged.
    - `touch.js` writes `keys[k]`, `stick.*`, and `hornCar.sirenOn` (siren hold). `ui.js` writes `car.sirenOn` (KeyH) and `car.radioStation` (R). The views expose write-through accessors for `sirenOn` and `radioStation`.
- **`minimap.js`**: keeps its own Canvas2D radar and map. It reads `mapGrid[ty][tx]` (row views keep this working), `bldgMeta[ty][tx].roof/.kind` (facade), `bays`, `payphones`, `mission`, `player`.
- **`hud.js`, `ui.js`**: DOM side unchanged. Sim calls into them become events (`EV_PAGER`, `EV_BANNER`, `EV_HUD_DIRTY`, `EV_FLOAT_TEXT`, `EV_BREATH`, `EV_WANTED_COOLING`).

---

## 2. Layer 1 — Chunked world grid, Z-elevation and topology

### 2.1 Dimensions

- `TILE = 144` px (unchanged). `CHUNK = 16` tiles = 2304 px, so chunk-local px coordinates fit a `u16`.
- The world is `W×H` tiles with `W,H` multiples of 16 for new maps. The current 60×60 map is covered by a 4×4 chunk grid; tiles ≥60 read as `T_WATER`, which `tileAtWorld` already returns out of bounds. **No city regeneration change.**
- Sim cells for tiering are 4×4 tiles (576 px), so tier rings stay close to today's radii (§4.1).

### 2.2 Static per-tile arrays (row-major `i = ty*W + tx`; regenerated from seed, never saved)

| Array                                 | Type | Content                                                                                                           |
| ------------------------------------- | ---- | ----------------------------------------------------------------------------------------------------------------- |
| `tileType`                            | u8   | T_WATER..T_RAMP (0–9); 10–31 reserved: T_DECK_ONLY, T_GARAGE_FLOOR, T_RAIL, T_DIRT, T_PUMP_APRON…                 |
| `surface`                             | u8   | material: asphalt, concrete, brick, grass, steel-deck, water, tile, dirt (friction/grime/audio key)               |
| `district`                            | u8   | district id (today `districtAtTile`, later a painted map)                                                         |
| `zProfile`                            | u8   | FLAT, DECK_SMOOTH_X (bridge smoothstep), RAMP_W, RAMP_E, GAP, RAMP_N/S, GARAGE_RAMP… — `surfaceAt` stays analytic |
| `baseZ`                               | u8   | ground height px (0 today)                                                                                        |
| `levels`                              | u8   | bitmask of walkable/drivable levels on this tile (bit0 ground, bit1 deck z1, bit2 deck z2)                        |
| `deckZ`                               | u8   | px height of the upper deck (DECK_Z=18 today; garages 18/36)                                                      |
| `wallMask0`, `wallMask1`              | u8   | per level: bit0–3 edge walls N/E/S/W, bit4 full-solid, bit5 guardrail, bit6 water-hazard                          |
| `insetMask`                           | u8   | building setback, 2 bits per side: 0 none, 1 = 32 px, 2 = 48 px (replaces `meta.fp`)                              |
| `buildingId`                          | u16  | 0 = none → BuildingRegistry                                                                                       |
| `barrierStart` u16, `barrierCount` u8 |      | CSR into BarrierTable (seawalls, ladders, bollards, rails, sawhorses)                                             |
| `propStart` u16, `propCount` u8       |      | CSR into static PropTable (foliage, hydrants, lamps, barrels, pumps)                                              |

≈18 B/tile. At 16× area (240×240 = 57,600 tiles): **1.04 MB**.

### 2.3 Dynamic per-tile arrays (chunk-major `i = chunk*256 + ly*16 + lx`, so one chunk is one contiguous slice to stream and save)

| Array       | Type | Content                                                                                              |
| ----------- | ---- | ---------------------------------------------------------------------------------------------------- |
| `wet`       | u8   | 0–255 wetness (rain, hydrant geysers, fire-engine jet) → friction multiplier                         |
| `scorch`    | u8   | blast scar level (drives the decal re-bake LOD)                                                      |
| `tileFlags` | u8   | bay shut, barrier broken (mirrors BarrierTable for fast flow-field tests), fire present, oil present |
| `crimeHeat` | u8   | decaying local crime memory (witness/Tier-3 police patrol bias)                                      |

4 B/tile → 230 KB at 16×. **Grid total at 16×: ≈1.3 MB (< 4 MB).**

### 2.4 Chunk table (SoA, one row per chunk)

`tier u8, residentCount u8, vehHead u16 (record list), decalHead u16, decalCount u16, dirty u8 (STATIC_BAKE, DECAL_BAKE, SAVE), ownerFaction u8, turfHeat f32, lastVisitMin u32, gpuPage i16 (−1 = no texture)`.

### 2.5 BarrierTable (SoA, replaces the `lowBarriers` Map)

`x0,y0,x1,y1 f32, kind u8 (WALL, LADDER, BOLLARD, RAIL, SAWHORSE, FENCE, GUARDRAIL), top u8 (px), dir u8, level u8, flags u8 (BREAKABLE, CLIMB, BROKEN)`. Barrier heal stays as before: broken barriers heal when the player is >1800 px away, swept at 1 Hz.

### 2.6 BuildingRegistry (SoA; one row per compound or generic building tile; ≤65,535)

| Static                          | Type                                                                                                                                                                                    |
| ------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| kind                            | u8: GENERIC, CONTAINER, BRIDGE, HOSPITAL, PRECINCT, FIREHOUSE, GAS_STATION, GUN_SHOP, STORE, BANK, GARAGE_MULTI, HARBOR_CRANE, GANG_HQ, BAY_SPRAY, BAY_BOMB, BAY_EXPORT, PAYPHONE_KIOSK |
| x0,y0,x1,y1                     | u16 tile rect                                                                                                                                                                           |
| heightPx (`meta.h`)             | f32                                                                                                                                                                                     |
| roof, wall, dark, win, neon     | Color ×5                                                                                                                                                                                |
| winAlpha                        | u8 (×255)                                                                                                                                                                               |
| style                           | i8 (−1..3 roof detail)                                                                                                                                                                  |
| district, faction               | u8                                                                                                                                                                                      |
| dir                             | u8 (bay/entrance side, `findBayEntrance`)                                                                                                                                               |
| anchorStart u16, anchorCount u8 | → AnchorTable                                                                                                                                                                           |
| flags                           | u16: ENTERABLE, ROOF_ACCESS, HAS_ALARM, EXPLOSIVE_PUMPS, IMPOUND, RESPAWN_WASTED, RESPAWN_BUSTED                                                                                        |

| Dynamic (`BldgDyn`)      | Type                                                                                    |
| ------------------------ | --------------------------------------------------------------------------------------- |
| state                    | u8 (bay: IDLE/REJECT/SERVICE/ROLLOUT; store: OPEN/ALARM/ROBBED; pump: OK/BURNING/BLOWN) |
| timer, cooldown, shutter | f32                                                                                     |
| serviceRef               | Ref (bay.car)                                                                           |
| chk                      | u8 (OK, OK_FREE, REJECT_xxx enum; `chk.msg` resolved from the enum)                     |
| alarmT, robCooldown      | f32                                                                                     |
| stockCash                | u32                                                                                     |
| impoundRec               | u32 (→ VehicleRecord index, precinct only)                                              |

**AnchorTable** SoA: `x,y f32, level u8, kind u8 (RESPAWN, ER_BAY, AMBULANCE_BAY, MOTOR_POOL, IMPOUND_SLOT, PUMP, CRANE_HOOK, RAMP_ENTRY, PAYPHONE, PICKUP_SPAWN, PARKED_CAR, PLAYER_SPAWN, MISSION_xxx, EXPORT_BOARD, KEEP_CLEAR), arg u16`. Today's LANDMARKS map onto anchors one-to-one:

- `keepClear` → KEEP_CLEAR flag;
- `parkedCars`/`tank` → PARKED_CAR + arg archetype;
- `pickups` → PICKUP_SPAWN + arg kind;
- `gangTurfs` → GANG_HQ rows with a rect + jacket Color.

Respawn rule: WASTED → nearest RESPAWN anchor of a HOSPITAL; BUSTED → PRECINCT. The fallback is today's `playerSpawn`, which keeps current behaviour until the hospital and precinct buildings exist.

### 2.7 Road and sidewalk graph (N)

Built from `tileType` after generation. A test asserts the result is equivalent to `validateRoadNetwork()`.

- **RoadNode** SoA: `tx,ty u16, level u8, flags u8 (SIGNAL, T_JUNCTION, BRIDGE_END, RAMP_LIP), signalOffset u8, signalPlan u8, edgeStart u16, edgeCount u8, chunk u16`.
- **RoadEdge** (directed, CSR) SoA: `from,to u16, lenPx f32, dir u8 (0–3, DIR_VECS), lanes u8, speedLimit u8 (×4 px/s), level u8, flags u8 (CIVILIAN_OK, BRIDGE, STUNT_RAMP, ONE_WAY, CLOSED), costMul u8`. Lane offset comes from `getLaneCoord` (`LANE_OFFSET=31`). The broken drawbridge is an edge with `STUNT_RAMP`, no `CIVILIAN_OK`, used by police only when the gap is jumpable (matches `hasDriveLine` gap rule).
- **WalkNode/WalkEdge**: block-face corners and sidewalk faces. Crosswalk edges exist only on `T_ROAD_X`, mirroring today's crossing rule; alley edges are flagged FOOT_ONLY.
- Signal phase (future) = `(clockSec + signalOffset) mod plan.period`. Until signals exist, the existing yield logic stays.
- Sizes: today ≈225 nodes; 16× ≈3,600 nodes / 7,200 edges ≈ 150 KB.

### 2.8 Spatial lookup

- `chunkOf(x,y)` and `tileOf(x,y)` are O(1) arithmetic.
- **Active spatial hash**: a 1-tile-cell grid over the Tier-1 window only (≤64×64 cells). It is rebuilt each tick by counting sort (`cellStart u16[cells+1]`, `cellItems u16[maxActive]`). It replaces the O(n²) car-car loop and the cars×peds dodge, crosswalk, sensor and bullet scans. No allocation.

### 2.9 Flow fields

`FlowFieldPool` holds N slots (default 6) of `Float32Array(win²)` over a bounded window (≤64×64 tiles around the target). Slot 0 is police, rebuilt at 4 Hz; the other slots serve rescue vehicles at 2 Hz and are leased and returned through `Rescue.flowSlot`. Dijkstra uses a typed binary heap (`Float32Array` costs + `Int32Array` idx). Legacy row views (`field[ty][tx]`) stay valid for `flowTarget`/`updateLawPed`. Pursuers outside the window fall back to road-graph A*.

---

## 3. Layer 2 — bitECS component schemas

Store pattern: every component is an object of TypedArrays sized `MAX_EID` (default 8192). This is compatible with the bitECS 0.4 "bring your own SoA" model; confirm the exact API at install. Hot components hold **no JS references**. Tags (zero data) are marked ●.

> **Implementation note (PR 5):** `Position`, `Velocity` and `Lifetime` are `Float64Array`s, not `f32`, while the legacy simulation is still being migrated: bullets and the golden tests must match the old JS-number maths bit for bit. They can be narrowed to `f32` in one pass once the last legacy entity kind is on the ECS and the golden snapshots are deliberately re-baselined. `PrevPosition` and render-only data are already `f32`. bitECS entity ids start at 1 (so `Ref === 0` stays null), and its query arrays reshuffle on removal, so order-sensitive systems sort by `Identity.seq`.
>
> **Implementation note (PR 6, cars):** the car `LegacyView` is a _write-through accessor wrapper_, not a synced copy. Each car is one stable object per entity whose properties read and write the component arrays directly (`c.hp -= 5` writes `VehicleDamage.hp[eid]`), so there is no sync step and old code cannot clobber ECS data; `Object.seal`/Proxy guards are therefore unnecessary for car fields. JS-reference fields with no typed-array form yet (`rescue`, `roadblock`, `dismount`, `jump`, the grime canvas) stay on the wrapper as cold data until their systems migrate. Freeing a car turns its wrapper into a plain snapshot of its last state (what anything still holding it, such as an officer's cruiser or a mission target, used to see), so recycled entity ids can never alias a stale holder. All car floats are `Float64` for now (see above).
>
> **Implementation note (PR 7, peds):** pedestrians use the same write-through wrapper (`ecs/accessors.js` holds the shared helpers). Hot scalars (position, role, looks, hp, panic/shoot/arrest/freeze/pull timers, knockback, conga and patrol state, provoked/retreat/drowned flags) live in `Character`, `Health`, `AgentAI`, `Loadout`, `LawOfficer`, `Knockback`, `FactionMember` and `Anim`. JS references (`cruiser`, `rb`, `cover`, `job`, `wp`) stay on the wrapper as cold data; `LawOfficer.cruiserRef`/`roadblockRef` and the `Medic` component arrive when officer and medic logic migrate to direct array access. Peds are created from the same object literals as before (`newPed(literal)`), so every RNG draw keeps its order.

### 3.1 Core and transform

| Component                                        | Fields                                                                                                                                                                                                                                                                |
| ------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Identity`                                       | legacyId u32, gen u16 (mirror of `Gen`), kind u8 (VEHICLE, PED, PLAYER, PROJECTILE, HAZARD, PROP, PICKUP, ROADBLOCK), tier u8, recordIdx u32 (→ R row, 0xFFFFFFFF none)                                                                                               |
| `Position`                                       | x f32, y f32, z f32 (continuous px height, as today)                                                                                                                                                                                                                  |
| `PrevPosition`                                   | x, y, z, angle f32 (written at the start of each fixed step; renderer lerps by `alpha`). The angle uses the shortest arc: `prevAngle + wrapPi(angle − prevAngle) * alpha`, with `wrapPi(a) = atan2(sin a, cos a)`, so crossing ±π never renders a one-frame 359° spin |
| `Velocity`                                       | vx, vy, vz f32                                                                                                                                                                                                                                                        |
| `Rotation`                                       | angle f32, angVel f32 (car `spin`, prop spin)                                                                                                                                                                                                                         |
| `Elevation`                                      | level u8 (0/1/2 deck index), flags u8 (AIRBORNE, ON_DECK, ON_RAMP, IN_WATER, SINKING, SUNK, SWIMMING), sink f32 (0→1), rampCd f32                                                                                                                                     |
| `Jump`                                           | sx, sy, maxH, rot f32, flags u8 (FROM_RAMP, WEST) — added at launch, removed on land                                                                                                                                                                                  |
| `Collider`                                       | radius f32 (`spec.w*0.52` / 8 / 11), halfL f32, halfW f32, mass f32, mask u8                                                                                                                                                                                          |
| `Lifetime`                                       | t f32                                                                                                                                                                                                                                                                 |
| `RenderSlot`                                     | slot u16 (Pixi sprite pool index), layer u8, flags u8                                                                                                                                                                                                                 |
| ● `Player`, ● `Tier1`, ● `Tier2Proxy`, ● `Dirty` |                                                                                                                                                                                                                                                                       |

### 3.2 Vehicles

| Component       | Fields                                                                                                                                                                                                                                                   |
| --------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Vehicle`       | archetype u8, colorIdx u8, livery u8, grimeSeed u32                                                                                                                                                                                                      |
| `Drive`         | speed, throttle, brake, steer, slip f32, handbrake u8, gear u8, cruiseSpeed f32                                                                                                                                                                          |
| `VehicleDamage` | hp, maxHp f32, tires u8 (bits0–3 popped FL/FR/RL/RR, bits4–7 rim-destroyed), doorMask u8 (open), doorDmg u8, doorT, smokeT, fireT, scrapeT, crashCd f32, flags u16 (WRECKED, MEDKIT_USED, SERVICE_LOCK, MISSION_CAR, DESPAWN, PLAYER_TOUCHED, IMPOUNDED) |
| `Gadgets`       | flags u8 (SIREN_ON, LIGHTS_ONLY, STROBE), station u8, hornCd f32, bombState u8 (NONE/FITTED/ARMED), bombT, beepT f32, oilCharges u8, mineCharges u8, gadgetCd f32                                                                                        |
| `Turret`        | angle, targetAngle f32, weapon u8 (CANNON, WATER_JET, FLAME), cd f32, slewRate f32 (2.5)                                                                                                                                                                 |
| `Crew`          | driverRef, pass0Ref, pass1Ref, pass2Ref (Ref), crewCount u8, deployed u8, deployT f32, ownerTag u8 (CIVIL, POLICE, PLAYER, FACTION_n, IMPOUND)                                                                                                           |
| `TrafficNav`    | roadDir u8, nextRoadDir u8, intersectKey i32, turnCd, stuckT, reverseT f32, edge u16, progress f32, lane u8                                                                                                                                              |
| `Pursuit`       | flags u8 (ACTIVE, STRANDED), role u8 (CHASE/CUTOFF), pinT f32, dismount u8 (NONE/BACKOFF/PARK), dismountT f32, roadblockRef                                                                                                                              |
| `Rescue`        | kind u8 (AMBULANCE/FIRE), state u8 (DRIVE/STOP/WORK/SPRAY), target0, target1 (casualty slot or wreck Ref) u32, flowSlot u8, flowT, age, t, hornT f32, medic0Ref, medic1Ref                                                                               |

### 3.3 Characters (player and NPCs)

| Component              | Fields                                                                                                                                                    |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Character`            | role u8, shirt u8, hair u8, skin u8, outfitSeed u16, speed f32                                                                                            |
| `Health`               | hp, maxHp, armor, breath, stamina, onFireT, knockdownT, hurtCd f32, flags u8 (DROWNED, INVULN)                                                            |
| `Loadout`              | weaponMask u16, slot u8, ammo0..ammo7 i32 (−1 = ∞), fireT f32, burst u8, frenzyWeapon u8 (0 = none, infinite-ammo override), bribeTokens u8, jailCards u8 |
| `Anim`                 | state u8 (IDLE, WALK, RUN, SWIM, DEAD, KNOCKDOWN, ARREST), phase f32, boilSalt u8                                                                         |
| `Knockback`            | kbx, kby f32                                                                                                                                              |
| `ArrestState` (player) | exitGrace f32, grabberRef                                                                                                                                 |
| `LawOfficer`           | cruiserRef, roadblockRef, coverX, coverY f32, flags u8 (HAS_COVER, PROVOKED, CLOSE_SEEN), freezeT, arrestT, pullT f32                                     |
| `Medic`                | casualtySlot u16, state u8 (WALK/WORK/RETURN), t, ttl f32, carRef, flags u8 (DONE, ZAPPED)                                                                |

### 3.4 AI, witnessing and factions

| Component       | Fields                                                                                                                                                                                                                                                                                                               |
| --------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `AgentAI`       | mode u8 (car: TRAFFIC, PARKED, POLICE, PLAYER, TARGET, RESCUE; ped: STROLL, PANIC, CONGA, GUARD, TURF_IDLE, HOSTILE, LAW, MEDIC, RETURN, FLEE_VIP), state u8, targetRef, targetX, targetY f32, vehicleRef, timer, panicT f32, wpX, wpY, wpT f32, wpIdx u8, leaderRef, aggression u8, reaction u8, flags u8 (RETREAT) |
| `CrimeWitness`  | losT f32, cooldown f32, lastCrime u8, flags u8 (WILL_CALL_911)                                                                                                                                                                                                                                                       |
| `FactionMember` | factionId u8, turf u8, hostileT f32, hostileMask u32                                                                                                                                                                                                                                                                 |

### 3.5 Projectiles, hazards, props and pickups

| Component    | Fields                                                                                                                                                                                                                                 |
| ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Projectile` | weapon u8 (FIST hitscan, PISTOL, SMG, ROCKET, FLAME, WATER, TANK_SHELL), damage f32, radius f32, ownerRef, flags u8 (EXPLOSIVE, FROM_PLAYER, PIERCE)                                                                                   |
| `Hazard`     | kind u8 (SPIKE, OIL, MINE, FIRE_PUDDLE, GEYSER, FLAME_JET), len, radius f32, armT, life f32, ownerRef, roadblockRef, hitCount u8, hit0..hit7 Ref                                                                                       |
| `Prop`       | kind u8 (HYDRANT, BARREL, GAS_PUMP, CRATE, BOLLARD, FENCE, STREETLIGHT, SAWHORSE, NEWSBOX), hp f32, state u8 (INTACT, BROKEN, BURNING, FLYING), respawnT f32, staticIdx u32 (→ PropTable row), lightIdx u16 (STREETLIGHT → LightTable) |
| `Pickup`     | kind u8 (UZI, ROCKET, ARMOR, HEALTH, BRIBE, FRENZY, JAIL_CARD, CASH…), respawnT, hintT, seed f32, colorIdx u8, arg u16 (frenzy def / amount)                                                                                           |
| `Roadblock`  | theta f32, flags u8 (EXPIRE, DECK), propCount u8                                                                                                                                                                                       |

Footprint ≈ 260 B per entity with all slots. 8,192 eids ≈ 2.1 MB worst case; components are sparse in practice.

### 3.6 Systems (fixed 60 Hz order, mirroring `update.js` exactly)

1. respawn and probation
2. police flow rebuild (4 Hz)
3. heat
4. roadblocks
5. spikes
6. emergency dispatch
7. input → player
8. bays
9. car bombs
10. gang spawner
11. vehicle loop: turret → AI → integrate in ≤6 sub-steps (NaN rollback) → vertical → foliage → car-car (spatial hash) → car-vs-walker → damage smoke/fire → destroy
12. reap
13. foliage
14. peds: drown → knockback → dodge → despawn/tier → role AI
15. ambient spawn
16. projectiles
17. pickups
18. particles, texts (P)
19. barrier heal
20. mission + district
21. HP tracker
22. camera
23. event-bus drain → audio/DOM

The order is part of the contract and is locked by golden tests.

---

## 4. Layer 3 — The 3-tier A-Life lifecycle

### 4.1 Tier rings (world px; hysteresis 256)

- **Tier 1 (60 Hz)**: the camera view rect expanded by 640 px, and at least a 1400 px radius around the player.
    - This matches today's radii: traffic spawn ring 820–1350, police spawn 580–920, pursuit lost >1700, foot-cop despawn >1800.
    - A "1 chunk" (2304 px) margin would roughly triple the 60 Hz population versus today, so membership is evaluated per 576 px sim cell.
- **Tier 2 (10 Hz, staggered 1/6 per frame)**: out to 3200 px, plus any entity flagged mission-relevant, pursuing, or on a rescue run, regardless of distance.
- **Tier 3 (0.5–1 Hz, sliced)**: everything else.
- **Invariant (today's `isOnScreen` rule):** nothing hydrates, dehydrates, spawns or despawns inside the view + 120 px. Transitions that would happen on screen are deferred.

### 4.2 Vehicle dehydration: `VehicleRecord`, 32 bytes, per-chunk slab of 16

| Offset | Field                                                                                                                                | Type  |
| ------ | ------------------------------------------------------------------------------------------------------------------------------------ | ----- |
| 0      | localX, localY (chunk px)                                                                                                            | u16×2 |
| 4      | angle (×65536/2π)                                                                                                                    | u16   |
| 6      | level u8, archetype u8                                                                                                               |       |
| 8      | colorIdx u8, station u8                                                                                                              |       |
| 10     | hp, maxHp (×10 fixed point, `Math.ceil(hp*10)`, so `0 < hp < 1` never truncates to a wreck; max 6553.5)                              | u16×2 |
| 14     | tires u8, crewCount u8                                                                                                               |       |
| 16     | flags u16 (WRECK, BURNING, HAS_BOMB, MISSION, PLAYER_TOUCHED, IMPOUNDED, STRANDED, LIGHTS_ONLY, MEDKIT_USED, DEPLOYED, CUSTOM_COLOR) |       |
| 18     | fireT (¼ s) u8, ownerTag u8                                                                                                          |       |
| 20     | legacyId                                                                                                                             | u32   |
| 24     | grimeSeed (same grime when it comes back)                                                                                            | u32   |
| 28     | lastTouchedMin (game minutes)                                                                                                        | u32   |

- **Dehydrate** (leaving Tier 1 when not driven, not pursuing, not on a rescue run): write the record → free the ECS eid (`Gen[eid]++`) → release the sprite slot to its pool.
- **Rehydrate** (chunk cell enters Tier 1 range, off screen): allocate an eid, restore the components, then `PrevPosition = Position` so nothing interpolates in.
- **Bombs**: `bombState === FITTED` dehydrates as the `HAS_BOMB` flag. `bombState === ARMED` pins the car in Tier 1 (never dehydrated) until it detonates.
- **Ambient traffic is not persisted.** It is regenerated from district mix (today's recycle semantics, `pickCarType`), and the `legacyId` is kept for audio identity.
- **Eviction:**
    - the last 8 `PLAYER_TOUCHED` cars never decay (global LRU list);
    - impounded cars never decay;
    - mission cars are cleared by the mission system (today's `clearMissionCars`);
    - wrecks decay 20 game-minutes after `fireT` reaches 0;
    - parked ambient cars decay after 60 game-minutes;
    - when a slab is full, evict the oldest non-protected record.
- **Roadblocks and stranded cruisers**: dehydrate as records (`STRANDED`, `LIGHTS_ONLY`). Roadblocks themselves are not persisted; today's expire/remove rules (>2400, or expire and >1000) stay.

### 4.3 `CitizenTable` (fixed 8,192 rows × 32 B = 256 KB)

`homeBldg u16, workBldg u16, hangoutBldg u16, factionId u8, role u8, cash u16, schedulePhase u8, flags u8 (ALIVE, VIP, NAMED, IN_VEHICLE, MISSION, HOSTILE), edge u16 (WalkEdge or RoadEdge), progress01 u16, vehicleType u8, shirt u8, hair u8, skin u8, hp u8, tier u8, eid u16 (when hydrated), missionTag u8, seed u32`.

- **Tier 3** tick: 1 Hz, sliced at ≈140 rows/frame. Each tick advances `progress01` along the schedule's path (home→work→hangout by `WorldClock.timeOfDay`) on the precomputed graph route; there are no physics. Cost ≪ 0.5 ms.
- **Tier 2 proxy**: when a row enters 3200 px or becomes mission-relevant (fleeing boss, VIP, gang patrol), it gets a `Tier2Proxy` entity with `Position`, `TrafficNav.edge/progress/lane` and `AgentAI` only. It moves along lane polylines at 10 Hz with no pixel collision.
- **Tier 1 hydrate**: the full `Character` + `Health` + `AgentAI` (+ `Vehicle` when `IN_VEHICLE`), placed on the lane or sidewalk position. Looks come from the row, so the same citizen looks the same every time.
- **Mapping to today's crowd:**
    - ambient civilians (cap 75, despawn >2600) become Tier 1 hydrations of citizens near the player;
    - joggers, gangsters, boss and guards become rows with VIP or faction flags;
    - cops and medics remain dispatch-spawned (not citizens).
- VIP names live in a small JSON side table (≤64 rows).

### 4.4 Worker readiness

- All Tier 3 and pathfinding state is flat ArrayBuffers: CitizenTable, graph, FlowFieldPool, VehicleRecord slabs.
- **Phase 1, main thread**: a `SliceScheduler` gives each frame a 0.5 ms budget (`performance.now` guard, resumable cursor).
- **Phase 2, worker**: double-buffered transferable snapshots. The main thread posts `{tick, buffers}` and the worker returns updated buffers. Transfer costs nothing; ownership alternates.
- `SharedArrayBuffer` is used only when `crossOriginIsolated` is true. It is **not available on GitHub Pages without COOP/COEP**, so it is not required.
- Commands between threads use a typed ring (`Int32Array` opcode + args), never structured objects.

---

## 5. Layer 4 — Progression, economy and world state (singletons)

| Store                                      | Fields                                                                                                                                                                                                                                                                                                                                                                                                    |
| ------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Progression`                              | cash u32 (today's `score`; HUD format unchanged), multiplier u8 (1–9; missions +1, death resets), chapter u8, chapterTarget u32 (1,000,000), exportMask u8 (bit per wanted model; bonus 25,000 then reset), frenzy {active u8, weapon u8, timer f32, kills u16, target u16, defIdx u16}, sideMode {kind u8 (NONE, CABBIE, VIGILANTE, PARAMEDIC, FIREFIGHTER), level u8, timer f32, count u16, payout u32} |
| `Heat`                                     | wanted f32, unseenT, probation, probationWanted f32, cooldowns Float32Array[CRIME_COUNT], dispatchCd, fillT, roadblockCd, losT f32, lastLevel i8, flags u8 (SEEN, COOLING, ROLE_FLIP)                                                                                                                                                                                                                     |
| `Factions`                                 | respect Int8Array[F] (−100..+100), districtHeat Float32Array[D], turfOwner per chunk (in Chunk table), spawnT f32                                                                                                                                                                                                                                                                                         |
| `MissionGraph` (K, JSON defs)              | nodes {id, giver, type (STEAL_DELIVER, ASSASSINATE, DESTROY_CAR, …), kind (GOTO/KILL), reward, heatScript, next[]} — today's 3 missions are chain 0 looping on `completedCount % 3`                                                                                                                                                                                                                       |
| `MissionState`                             | chain u8, node u16, stage u8, flags u32 (ACTIVE, ALERTED), timer f32, targetRef u32, targetX, targetY f32, completedCount u16, titleId u16                                                                                                                                                                                                                                                                |
| `Emergency`                                | ambulanceCd, fireCd, scanT f32, casualty SoA ring[32] {x, y, age f32, decalRef u32, flags u8 (CLAIMED)}                                                                                                                                                                                                                                                                                                   |
| `WorldClock`                               | timeOfDay f32 (0–24), day u32, minutesPerRealSec f32, paused u8                                                                                                                                                                                                                                                                                                                                           |
| `Weather`                                  | rain01, wet01, fog01, wind f32, windDir f32, nextChangeMin u32                                                                                                                                                                                                                                                                                                                                            |
| `Lighting` (derived each frame, not saved) | ambientRGB f32×3 (curve over timeOfDay), lampsOn u8 (threshold), neonGain f32, lightmapEnabled u8 (false at full day → zero cost)                                                                                                                                                                                                                                                                         |

### 5.1 Save and snapshot (IndexedDB)

- **Meta (JSON, < 4 KB)**: `{schema, build (__BUILD__), seed, savedAt, clock, weather, progression, missionState, factions, sideMode}`.
- **Blobs** (raw ArrayBuffers, stored directly; IndexedDB structured-clone keeps binary, no base64):
    - chunk dynamic grid (230 KB @16×);
    - DecalRings;
    - VehicleRecord slabs;
    - CitizenTable;
    - BldgDyn;
    - BarrierTable.broken bits;
    - PropDyn;
    - the player block (Health, Loadout, position, level).
- Static world is regenerated from `seed` (`buildCity` is seeded via `rngFor`). The remaining `Math.random` gen calls (payphone `ringPhase`, pickup `seed`) are moved to the seeded rng in PR0.
- **Flush before snapshot**: every active Tier-1 persistent vehicle (`PLAYER_TOUCHED`, mission, impounded, stranded, wreck) is first written into its chunk's `VehicleRecord` slab. This includes `player.inCar`. The player block records `playerVehicleLegacyId`, so loading rehydrates that car first and seats the player in it.
- **Timing**: snapshot = `buffer.slice()` per table (≈1–2 ms for ~1.5 MB). Writing to IndexedDB is async and off the frame (≈10–40 ms wall). Load is the reverse plus `buildCity(seed)`.
- **Save only at safe moments**: the same predicate as the SW reload (`state !== 'play'` or dead or tab hidden), plus wanted 0. Active pursuits are therefore never serialized.
- **Versioning**: `schema` integer plus a per-table migration function list. Enum ids are append-only.

---

## 6. Layer 5 — PixiJS v8 scene graph, decals and lighting

### 6.1 Renderer setup

- `Application.init({ preference: 'webgl', roundPixels: true, antialias: false, resolution: min(dpr, Quality.dprCap) })`. WebGPU is opt-in behind a flag until it is measured on older phones.
- Global `TextureSource.defaultOptions.scaleMode = 'nearest'`. The world container is positioned at integer screen px after `zoom` (preserves today's chunky look at every zoom).
- `adaptQuality` becomes `renderer.resolution` + `resize`.
- Web fonts (Archivo, Barlow Condensed) must finish loading (`document.fonts.ready`) before `BitmapFont.install`.

### 6.2 Layer hierarchy (bottom → top; reproduces `render.js` order exactly)

1. `waterLayer`: water tiles, animated ripple via a uv-offset sprite or tiny filter, seawall/pier/slip decor.
2. `groundLayer`: tile sprites from the atlas (base color + grime variant + markings), street-name BitmapText per chunk, bridge decks, ramps. Tile-sprite count at min zoom 0.36 on a 1920×1080 CSS view ≈ 800 tiles × ≤4 ≈ 3.2k batched quads.
3. `decalLayer`: decal-page RenderTextures (§6.3) + live corpse sprites (still revivable).
4. `groundPropsLayer`: foliage shadows and trunks, sawhorses, spike strips, payphones, export board, mission ring, pickups.
5. `streetLayer`: peds, player, swim overlay, vehicle shadows, ground vehicles (sorted by y within level 0).
6. `deckLayer` (level 1/2): garage and overpass decks, vehicles on decks, guardrails. Today this holds only the bridge rails drawn over deck cars (`overlayTiles`).
7. `projectileLayer`: bullets and rockets.
8. `particleLayer`: a `ParticleContainer` over the P pool (square, circle and ring textures).
9. `airLayer`: airborne vehicles with `applyAirScale` and a ground shadow offset by z.
10. `screenLayer` (screen space, not world):
    - building ground shadows;
    - building extrusions and tree canopies in painter's order by distance to the vanishing point (`vpS` = screen centre or the title `attractWindow`, `hMul`);
    - walls, roofs and tree-canopy quads share one dynamic `Mesh` with preallocated vertex buffers. Everything samples the single atlas, and quads are emitted in the sorted `vpS` painter's order, so this layer costs **one draw call**. Fallback is a `Graphics` rebuild; pick by measurement;
    - neon trims.
11. `lightLayer`: lightmap composite (§6.5).
12. `paperLayer`: paper-grain `TilingSprite`, alpha 0.9, screen-fixed offset `-(camera*zoom)%256`.
13. `uiWorldLayer`: floating texts (BitmapText pool), nav arrows (with handoff blend), danger chevrons, distance pill.

Radar and full map stay as DOM canvases (minimap.js).

### 6.3 Persistent decal pages

- A 16-tile chunk at 1 texel/px would be a 21 MB texture, so chunk-sized textures are not viable. Decals live in **pages of 512×512 world px** (≈3.5×3.5 tiles).
    - Hi-LOD: 256² RGBA (256 KB) when zoom ≥ 0.6.
    - Lo-LOD: 128² (64 KB) below 0.6.
- **LRU pools**:
    - Desktop: 24 hi + 64 lo ≈ **10 MB**.
    - Mobile: the CSS view is smaller, so 12 hi + 36 lo ≈ **5 MB**.
    - Configurable in `Quality`.
- **Source of truth**: a `DecalRing` per chunk of 256 × 8 B records — `lx u16, ly u16, type u8, angle u8, size u8, color u8` (corpses use 2 slots: shirt + head). That is 2 KB per chunk, ≈460 KB at 16×.
- **Baking**:
    - stamping a decal writes the record and, if its page is resident, renders one sprite into the RT with `clear:false`;
    - an evicted page is re-baked from records on demand, a few pages per frame;
    - FIFO-oldest overwrite replaces today's 420 global cap.
- **Corpse rule**: a live sprite while its casualty is in the 30 s ambulance window. On revive it is removed; otherwise it is baked on expiry.

### 6.4 Texture atlas and tinting

- One packed atlas (≤1024², 4 MB; budget ≤8 MB) built at startup from the existing sources: today's offscreen canvases are rendered once into the atlas instead of being kept as separate HTML canvases.
- **Vehicles (8 sprites, RES=2)**: split at bake time into an untinted _detail_ layer (outline, glass, lights, white stripes when `protect`) and a _body mask_ normalized to white.
    - Paint is `sprite.tint = Color`, which equals today's `recolor()` (luminance × paint).
    - Liveries are baked as their own body textures.
    - The shadow reuses the body texture with `tint 0x000000, alpha 0.35`.
    - The wreck adds a scorch overlay at 0.72.
    - Grime uses 4 pre-baked variants per sprite, picked by `grimeSeed`.
- **Peds (`npc_walk` key-color sheet)**: auto-split into shirt/hair/skin masks + an ink layer; 4 tinted sprites per ped, all batched. The player sheet stays pre-coloured. A palette-swap shader is an optional later optimisation.
- **Foliage**: one mask × 8 orientations × 3 tone layers tinted per palette (24 textures instead of today's 80 canvases), plus 9 groves.
- **Tiles**: GRIME road/concrete/walk/grass/roof/water variants, brick and bay floor, BitmapFont glyphs.

### 6.5 Dynamic lighting

- A lightmap RenderTexture at ¼ resolution. Each frame it is cleared to `Lighting.ambientRGB`; then additive radial and cone sprites are drawn into it, and it is composited over layers 1–10 with a multiply blend.
- Light sources (a `LightTable` P pool rebuilt per frame from ECS + static props):
    - headlights (today's `drawBeams` geometry);
    - light bars (police/SWAT/FBI/ambulance/fire phase colours from vehicle `lights`);
    - muzzle flashes;
    - burning wrecks and fire puddles;
    - neon (`BuildingRegistry.neon`);
    - streetlights (Prop STREETLIGHT, off when broken).
- Emissives (light bars, neon cores) are redrawn additively after the multiply so they stay saturated.
- At full day `lightmapEnabled = 0`: no RT pass at all.
- Rain: a screen-space streak `TilingSprite` + `Weather.wet01` darkening the road tint and boosting the specular sprite on headlights.

---

## 7. Strangler-fig migration roadmap (each PR builds, lints, tests and plays)

Adapter contracts (introduced early, deleted last):

- **`EventBus`** (sim → shell): a typed ring of `{op, a, b, c, d}`, drained once per frame into `audio.*` and `hud.*`/DOM. `audio/*` stays byte-identical.
- **`LegacyView`**: `state.cars`, `state.player`, `state.peds`, `state.camera` remain exported. Cars and peds become stable pooled plain objects, one per Tier-1 eid, synced from ECS after each step with zero allocation. Object identity is stable, so audio's `p !== this.car` keeps working. `sirenOn` and `radioStation` are write-through accessors (touch.js siren hold, ui.js KeyH/R stay unchanged).
- **Grid views**: `mapGrid[y]` = `tileType.subarray(...)` row views; `bldgMeta[ty][tx]` = a facade over BuildingRegistry (minimap and render-river unchanged).

| PR                     | Scope                                                                                                                                                                                                                                           | Vitest guardrails                                                                                                                                                                                                                                                                   |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **0 Harness**          | Add `vitest`. Introduce `sim/rng.js` (seeded, replaces sim `Math.random`), `sim/clock.js` (replaces sim `performance.now`), sim timer queue (replaces `destroyCar` setTimeout), EventBus for audio/DOM calls from the sim. No behaviour change. | `buildCity` seeded hash snapshot; `validateRoadNetwork().ok`; `surfaceAt` deck/ramp/gap profiles; `flatCount`/`flatSpeedMul`; heat `missionCurve` + cooldown curve; **600-tick scripted golden run** (spawn → steal car → crash → shoot → wanted 2) comparing counts and key fields |
| **1 Fixed step**       | 60 Hz accumulator (max 5 catch-up steps), `PrevPosition` interpolation in Canvas render (shortest-arc angle lerp).                                                                                                                              | golden run is identical across frame pacings (30/60/144 Hz render)                                                                                                                                                                                                                  |
| **2 Grid**             | Flat `tileType` etc. with row views; BuildingRegistry + facade; BarrierTable; typed heap + FlowFieldPool.                                                                                                                                       | old-vs-new grid equality per tile; flow field equality vs legacy Dijkstra; zero allocations in `buildFlowField` (heap-count probe)                                                                                                                                                  |
| **3 Topology**         | Chunk table, active spatial hash, RoadGraph/WalkGraph build.                                                                                                                                                                                    | graph connectivity ≡ `validateRoadNetwork`; lane coords ≡ `getLaneCoord`; spatial-hash query ≡ brute force                                                                                                                                                                          |
| **4 P pools**          | ParticlePool, TextPool, DecalRing (Canvas still draws them).                                                                                                                                                                                    | ring overwrite order; cap behaviour; corpse revive removes the right record                                                                                                                                                                                                         |
| **5 ECS: projectiles** | Install `bitECS`; bullets → ECS + `bullets` LegacyView.                                                                                                                                                                                         | hit tests (wall/ped/car/player) ≡ legacy on scripted shots                                                                                                                                                                                                                          |
| **6 ECS: vehicles**    | Cars → ECS (all §3.2 components); audio through LegacyView.                                                                                                                                                                                     | golden run; car-car push and mass share; sub-step NaN rollback; tank crush; bombs; bays (spray/bomb/export, probation, export bonus)                                                                                                                                                |
| **7 ECS: peds**        | Peds → ECS (all roles).                                                                                                                                                                                                                         | arrest timings (0.45/0.6 s, exitGrace 0.8); dismount/stranded/return; medic revive; hallelujah bonus; gang hostility                                                                                                                                                                |
| **8 ECS: player**      | Player entity + `PlayerState`; Input adapter (stick point-to-go hysteresis, touch BRAKE ≠ jet, Space semantics, aim assist).                                                                                                                    | input-script tests for keyboard and touch paths                                                                                                                                                                                                                                     |
| **9 Tiers**            | Tier rings, vehicle dehydrate/rehydrate, wreck decay (fixes wreck leak), recycle via tiers; on-screen invariant.                                                                                                                                | "never spawn/despawn in view" property test; record round-trip bit-exact; long-run entity count bounded                                                                                                                                                                             |
| **10 A-Life**          | CitizenTable, Tier 2 proxies, Tier 3 slicer, ambient peds from citizens.                                                                                                                                                                        | slice budget < 0.5 ms (bench); schedule progression deterministic; hydrate looks stable                                                                                                                                                                                             |
| **11 Pixi (flag)**     | `?renderer=pixi` draws the same state; atlas, decal pages, layers 1–13.                                                                                                                                                                         | headless: atlas packing, decal page LRU, layer order snapshot; Playwright screenshot parity vs Canvas at fixed seed/camera (desktop + 390×844 portrait + 844×390 landscape)                                                                                                         |
| **12 Pixi default**    | Delete the Canvas render path, grime/vehicle offscreen canvases, `ctx` export.                                                                                                                                                                  | same parity suite; bundle-size check in PR                                                                                                                                                                                                                                          |
| **13+ Features**       | WorldClock + lighting, weather, IndexedDB save/load, hospital/precinct respawn, impound, new buildings, factions, side modes.                                                                                                                   | save→load round-trip equality; schema migration tests                                                                                                                                                                                                                               |

**PR 6–8 boundary safety**: in `DEV` and test mode, `LegacyView` car and ped wrappers are `Object.seal`ed and guarded by a Proxy that throws on any write except the explicit write-through setters (`sirenOn`, `radioStation`). Any unmigrated legacy mutation then fails loudly in Vitest instead of being silently overwritten by the next ECS→view sync. Production uses bare objects, so the guard costs nothing there.

Each PR also runs a **manual mobile checklist**:

- `view.shiftY`/`insetTop` framing; dprCap 1.5 on coarse pointers and adaptQuality step-down;
- portrait rotate hint; fullscreen on start; siren hold 300 ms; fire-engine BRAKE;
- iOS audio recovery after backgrounding; pause on `visibilitychange`; SW "update-ready" deferred reload;
- title attract camera + window vanishing point; danger chevrons; nav arrow handoff; canopy fade under the player; bay roof fade.

> **Implementation note (PR 8, player + input):** the player is one `KIND.PLAYER` entity (`ecs/player.js`) behind the same write-through view; `state.player` keeps its shape. `Health` gained `maxHp/armor/breath/hurtCd` + `HF.SWIMMING`, `Loadout` gained `slot`; `PlayerState` (score, multiplier, wanted, unseen/probation timers, deadT, hpSeen, `deadReason` enum, district) and `ArrestState.exitGrace` are new. `ammo` is a stride-8 Float64 block (Infinity stored natively) exposed as a live 4-slot subarray; assigning an array copies it. `inCar` and render stamps stay cold. `sim/input.js` is the input adapter: it turns keys/mouse/stick/virtual Fire+Brake into an intent (`readIntent`), the drive command with stick point-to-go and its reverse hysteresis (`driveCommand`), the on-foot command (`footCommand`), the Space/touch-BRAKE/jet semantics, touch-FIRE aim assist and the once-per-press B latch (`bombPressed`). The old module-level `stickReverse`/`bombKeyHeld` now live in `inputState`. `update.js` reads intent only, so keyboard and touch paths can be scripted headless (`tests/player.test.js`).

> **Implementation note (PR 9, tiers):** `sim/tiers.js` runs a 2 Hz scan from `update()`. Chunks and cars get a tier (ACTIVE = view+640 px or 1400 px around the player; WARM to 3200 px; MACRO beyond; 256 px hysteresis; `Identity.tier`, `chunks.tier`). Parked ambient cars outside the active bubble, off screen and not referenced by anything (player car, mission target, bay, rescue target, mission/roadblock/pursuit/bomb cars, stranded cruisers) are shelved as `VehicleRecord` rows (SoA, per-chunk linked list via `chunks.vehHead`) and rebuilt as the same car (same `legacyId`, paint, grime seed, damage, tires, station) when the bubble reaches them, with no RNG draws. Records are Float64 for now so the round trip is bit-exact; the 32 B packed layout comes with saves (PR 13). Wrecks that are off screen and unpinned are removed after 90 s, which fixes the unbounded `cars[]` growth. Traffic is not persisted: it keeps the existing recycle onto nearby avenues. Nothing is shelved, woken or removed within the view + 120 px (property test with teleporting player). The golden snapshot is tier-agnostic: the harness counts live plus shelved cars in creation order.

> **Implementation note (PR 15, traffic safety + human attention):** car-on-ped damage is tiered in `update.js`. Below `CAR_NUDGE_SPEED` (70 px/s) a bumper tap only shoves the walker clear (`shovePed`: hull push-out plus a lateral kick out of the lane) and sets a short annoyance panic. Between 70 and `CAR_LETHAL_SPEED` (185) it is a survivable fender-bender: `impactDamage` 6..16 HP (never lethal to a healthy 25 HP civilian), `knockdownT = 1.1 s` (peds lie still, sprite toppled/squashed/tinted in `render/pixi.js`, zero new art) and `hurtCd = 0.65 s` per-ped impact immunity so one hull cannot re-hit on the next frame. At 185+ it is the classic plow, 28..150 HP with blood and a corpse. `damagePed` only stamps a ground blood decal on a killing blow or `amount >= 18`. `Health` gained `knockdownT` (peds) and `Character` gained `traitSeed`/`temper`; `Gadgets` gained `hornAt`, stamped by AI honks and by the player's KeyH/touch horn, so a horn within 180 px snaps distracted walkers awake. Traffic AI (`ai.js`) sizes its lookahead with `stoppingDist(speed, trac) = max(95, v²/(2·250·trac) + 48)` (dry 245 px/s ≈ 168 px, soaked road ≈ 266 px, soaked bridge ≈ 333 px), widens the lateral corridor to 30 px near `T_ROAD_X`, eases to 0.65x when a pedestrian is inside the junction it is approaching, and brakes with `HARD_BRAKE_RATE = 13.5·trac` (vs 6.5 for gentle cornering) whenever a hazard is inside its stopping distance. Pedestrians check Time-To-Collision (`curbClear`, corridor ±38 px, `fwd > -15`, TTC 2.5/1.9/1.25 s by temperament) instead of a fixed 135 px radius before stepping off a curb, hustle at 1.55x (or step back up when within 28 px of the kerb) when a car closes inside 1.3 s mid-crossing, and panic now tries every sidewalk heading across `PED_ESCAPE_FAN` before it will ever run onto asphalt. `sim/human.js` derives temperament (25/60/15 % cautious/average/reckless) and a 3.5 s distraction window every 90–140 s per individual from each entity's own seed with a pure hash: **zero `simRand()` draws**, so the golden RNG stream is untouched (proved in `tests/safety.test.js`). Cars seed from `c.id`, never `_gs` (the renderer fills that with `Math.random()`). Wisdom/decay: `emergency.singleCd` (45 s) lets an ambulance answer a lone street casualty when `player.wanted === 0`, casualty records live 120 s unclaimed in peacetime, and `populateWorld` resets all dispatch bookkeeping. `state.impact` counts nudges/knockdowns/plows/nearMisses for the soak test.

> **Implementation note (PR 10, A-Life):** `sim/citizens.js` holds the CitizenTable as SoA rows (cap 8192; the game seeds 1500: position, home/work/hangout walk nodes, looks as ColorTable ids, tier, flags, seed). Every row is a pure function of the run seed (private hash RNG, never the gameplay RNG). A fixed 137-row slice per tick covers the table once a second: it re-tiers rows (`tierOf`) and walks MACRO rows 1 s along the sidewalk graph toward the scheduled node (home, work, hangout, 20 s legs until a WorldClock exists); WARM rows move at 10 Hz. ACTIVE rows are real peds: `wakeCitizen()` replaces the old ambient spawn (rows 520..900 px away, off screen) and the ped wears the row's looks. When the ped later despawns, the row dehydrates where it stood; a killed citizen's row is empty for 60 s and then refilled by a new person. There is no separate Tier-2 proxy entity yet: WARM rows are table rows moving at 10 Hz. `life.enabled` is on in the browser (`main.js`); the golden harness leaves it off, so the old spawner and the golden snapshot are unchanged.

> **Implementation note (PR 11, Pixi behind a flag):** `?renderer=pixi` lazy-loads `render/pixi.js` (its own chunk; the default Canvas path is untouched) and draws the same state: the 13-layer stack (`render/layers.js`; world layers under a camera container, screen layers above), static per-chunk ground graphics, decals baked into 512 px pages held in an LRU `PageCache` (`render/decalpages.js`, re-baked when a chunk gets a new record), vehicles as sprites of the existing baked body canvases, peds/bullets/particles as vector shapes, and buildings extruded from the vanishing point in the screen layer. The Canvas element stays for input and the radar/map stay DOM canvases. Not yet: the packed atlas upload (`render/atlas.js` is the tested shelf packer), foliage canopies, lighting, water animation, bay/pickup/payphone props, nav arrows, door flaps, lights bars and the grime variants. Visual parity with Canvas is therefore partial and is the work of PR 12 before the Canvas path can be deleted.

> **PR 11 follow-up (perf + sweep):** the Pixi `Application` runs with `autoStart: false` (its ticker was drawing the stage a second time every frame); peds, bullets and particles are pooled tinted sprites instead of `Graphics` cleared and re-tessellated each frame; the world container is a render group; walls are fill-only. Peds draw below vehicles (Canvas order), evicted or invalidated decal pages free their GPU source, and resizes are detected against `app.screen`. Frame timing is exposed as `window.__pixiStats` (smoothed ms: build, buildings, draw). The PWA precache now includes the Pixi chunks (+~535 KiB), which PR 12 needs once Pixi is the default.

> **PR 11 art parity:** the Pixi backend reuses the Canvas art instead of redrawing it. `render.js` gained a swappable context (`withCtx`) and the extracted `drawGroundTile` / `drawRoofTop`, so `render/bake.js` can run the same routines onto offscreen canvases. Ground = 4x4-tile pages baked once at 0.75 px/px (street names, crosswalks, curbs, grime, water decor, ramps, trunks and tree shadows included; bridge rails get a deck-layer sprite); decals = 512 px pages drawn with the Canvas decal code; characters = one baked texture per look and walk frame; payphones, pickups, the export board and bay fronts = small canvases redrawn in place; spike strips/roadblock props and the nav arrows/danger chevrons = view-sized canvases, only while they exist/needed. Vehicles are per-car scene graphs (shadow, headlight beam, body, siren bars, grime, dents, bomb, door flap, turret, river tint). Buildings are textured quads (windows baked into the wall texture) plus a per-building roof sprite; canopies are sprites with a trunk; both share one far-to-near order in the screen layer. Floating text, the paper grain and the radar are covered. Still open: lighting (PR 13), water animation, the player's swim rings, and a pixel-diff parity test (only eyeballed at 800x450 so far).

> **Implementation note (PR 12, Pixi default):** Pixi is the only renderer; there is no `?renderer=` flag. The Canvas `render()` loop, the screen 2D context (`canvas.js` now exports only the input element) and the dead vehicle/character/wall draw routines are deleted, and boot shows a WebGL-required message if Pixi cannot start. What was _not_ deleted, on purpose: the offscreen-canvas art generators (`grime.js`, `vehicles.js` bakes, `foliage.js` canopies, and the remaining `render.js` draw routines). The Pixi renderer bakes them into textures, so removing them waits for the packed atlas upload (`render/atlas.js` is ready) and an art pipeline that no longer needs Canvas 2D. Bundle: main chunk 242 -> 197 kB (gzip 94 -> 77); the Pixi chunk is 114 kB gzip and is loaded at boot.

> **Implementation note (PR 13a, hospitals & police precincts):** the `AnchorTable` is real (`src/world/anchors.js`: `x,y f32, level u8, kind u8, arg u16, owner u16`, append-only, rebuilt by `buildCity`), and `BuildingRegistry` grew `BK.HOSPITAL`/`BK.PRECINCT`, the `BF` capability bits, `flags`, `anchorStart`/`anchorCount` and `impoundRec`-ready rows. Four compounds exist: **CITY GENERAL** (block 0,2), **NBPD MIDTOWN** (2,11), **NEON BAY GENERAL - PARKSIDE** (11,2) and **NBPD HARBOR** (12,10) — one hospital and one precinct per river bank. Each takes the 2x2 north-west corner of an otherwise empty block, so the remaining L of pavement is the ER / motor-pool apron; `stampCompounds()` draws no random numbers, and the blocks were chosen so that no tile `spawnRandomPed()` samples (nor its 8 px corner samples) is turned into a building, which keeps the ambient stream - and the 600-tick golden run - bit-identical. Anchors per compound: `RESPAWN` (arg = `BF.RESPAWN_WASTED` or `BF.RESPAWN_BUSTED`), `ER_BAY`/`MOTOR_POOL`, `PARKED_CAR`, `KEEP_CLEAR`, plus `PICKUP_SPAWN` (hospital health pickup, fixed bob phase so it costs the gameplay RNG nothing) or `IMPOUND_SLOT` (precinct). `src/respawn.js` owns the rules: `respawnAnchor(busted, x, y)` filters `AK.RESPAWN` by its flag (a hospital is never chosen for `BUSTED!` and vice versa; `LANDMARKS.playerSpawn` is the fallback), `applyRespawn()` teleports, clears `px0/py0/pa0` + `PrevPosition` and snaps the camera, charges `min(cash, 500)` at a hospital (weapons kept) or `min(cash, 1000)` at a precinct (weapons stripped to fists unless `Loadout.jailCards` pays with a bail card), and emits a single pager line - the big `WASTED!`/`BUSTED!` banner still belongs to `triggerWastedOrBusted()`. On `BUSTED!` the civilian/custom car the player was in (or just stepped out of, inside `exitGrace`) is parked on that precinct's `IMPOUND_SLOT` via `VehicleDamage.flags & VDF.IMPOUNDED`; the slot is cleared of any previous occupant first, `pinned()` keeps the car live (in the bay and during the death window) so tiers never shelve it, and taking the car releases the claim. Occlusion: roofs are still baked plates (`drawRoofTop` gained `emblem` = cross/helipad plus a hazard kerb band, and `drawGroundTile` paints `CURB.ER`/`CURB.POOL` on the apron), a compound's plate is baked once from its origin tile and `render/scene.js` deduplicates the 2x2 per frame by origin, so a compound stays drawn while any of its four tiles is on screen. Radar and the `M` map show a red-cross hospital icon and a gold-rimmed `P` precinct icon, with matching `.map-key` legend entries. Still open for 13b: `BldgDyn.impoundRec` (record-level impound for cars already shelved by tiers), bail-card sources, and ER/impound services behind the anchors.
> **Implementation note (PR 13b, compound silhouettes, lot art, fenced impound):** each hospital and precinct is now
> two architectural masses instead of one 2x2 cube — a 1x2 slab on the west column (`h` 0.42 hospital tower / 0.34
> precinct command block) plus a 1x1 wing on its north-east corner (`h` 0.16 ER intake / 0.18 booking wing). Every
> wing is its own `BuildingRegistry` meta with its own `rect` (render plate) and its own `compound.{tx,ty}` dedupe
> origin, so `Scene.update` still draws each mass once per frame and neither pops out at the screen edge; wings never
> get an `fp`, so a compound stays solid to its tile edges and `walkGraph` never grows a node inside it. The tile the L
> leaves out, and all four precinct impound-yard tiles, are `T_BAY`: `isSidewalkAt`/`walkable` reject them, so no
> ambient pedestrian spawns or paths into the locked yard, while the player can still drive over them. `APRON`/`apron`
> /`apronSide` (`world/grid.js`) describe the baked lot art (ER bay + drop-off lane, impound stalls, stencils, hazard
> hatching); `drawApronTile` paints it into the same 4x4-tile ground page as the rest of the tile, and edges shared by
> two tiles of the same lot group are painted seamlessly, so a 2x2 yard is one asphalt pad with a 16 px sidewalk rim
> only on true outer edges. Barriers gained `fence` and `gate` kinds, and `carveRiver()` no longer finalises the table:
> `sealBarriers()` does it after `stampCompoundBarriers()`, because `barriersAt` only sees barriers that exist when the
> per-tile CSR is built. The precinct yard is fenced on its three non-mouth sides with one `climb`-able pedestrian
> wicket, and its drive-out mouth is a two-tile breakable gate whose halves are linked (`linkBarriers`), so breaking
> either end opens (and heals) the whole gate. A gate/heal pushes its tile into `barrierDirty`, and the Pixi ground
> pass drops that baked page once — the only dynamic part of the lot art, and still zero per-frame draw calls.

## 8. Cutscenes (Phase 7): the `cutscene` step archetype

A mission step that takes over presentation and control for a fixed time, authored as pure JSON (`src/sim/missions/schema.js`:
`STEP_ARCHETYPES.cutscene`, `CUTSCENE_BEATS`, `EASINGS`). Two uses: a playable cold open that rolls into the next step at speed, and an
on-camera consequence reveal (an explosion plus a `set_flag` that swaps a `world.json` patch while the camera watches).

**Shape.** `durationSec`, `camera[]` keyframes (`{ atSec, target, zoom?, ease?, cut? }`; a target is a LocationRef, a spawn handle or
`"player"`), `beats[]` (`caption`, `drive`, `walk`, `seat_player`, `gunfire`, `explode`, `despawn`, `effects`), `suppress`
(`trafficRadiusPx`), `skippable`, and `handoff` (`player`, `rolling`, `effects`, `retry.tailSec`). A cutscene never fails: it may not
carry `timerSec`, `minHealthPct`, `maxWanted`, `requiredVehicle`, `optional`, `onFail`, `failIf`, `marker` or `target`.

**Runtime** (`src/sim/missions/cutscene.js`, pure maths in `cutscene-math.js`).

- Starts on the first tick the mission is active (a briefing never sits under it). Input is zeroed in `readIntent`, discrete actions
  are refused, the player and their car take no damage, and the camera is the scripted pose until release.
- Every actor pose is a closed-form function of cutscene time: a `drive`/`walk` beat is a _rail_ (accel ramp, then constant speed along the
  waypoint polyline; heading from a look-ahead sample). Railed cars skip physics, AI and collision in `update.js`. Rails chain: a later
  rail on the same handle starts where the earlier one stood at that moment.
- Zero `simRand` draws from the cutscene itself: scripted blasts and gunfire use `hash01` streams seeded from
  `<mission>:<step>:<beat>` (`triggerExplosion(..., rng, fxOnly)`), and ESLint bans importing `rng.js` in the cutscene modules. Ambient
  traffic inside `suppress.trafficRadiusPx` is _ghosted_ (hidden and held, never respawned) and returns once it is off screen.
- Inactive means invisible: no snapshot, golden run or event total changes when no cutscene runs.

**Hand-off.** At `t >= durationSec`: seat `handoff.player`, release the rails (a rolling hand-off keeps the car's velocity), run
`handoff.effects`, route `next`. The camera is released into the follow damper at gain `1/leadK`, easing to the normal rate over 0.8 s, so
the camera's own velocity is continuous. `handoff.effects` runs on **every** exit path (watched, skipped, retry tail), so anything that must
happen once per attempt (`set_wanted`, `lift_bridge`, `add_apb` ...) belongs there; `set_flag` and `spawn_entity` are safe in beats.

**Skip.** Space / Esc / Enter, pad A/B or a tap on the letterbox: the first press arms "PRESS AGAIN TO SKIP", the second starts a
_fast-forward_: the shell runs the remaining fixed ticks headless behind a black card (`src/cutscene-skip.js`), dropping only the sounds,
captions and banners of ticks nobody saw. The sim has no skip code, so a skipped scene and a watched one end in the same world: clock, RNG,
traffic, bridge phases, flags, poses (`tests/cutscene-skip.test.js` compares them at five skip times).

**Retry.** `story.retry` is unchanged (`{ id, step, path }`). When the failed step follows a cutscene, `startMission` resumes _inside_ it:
the last `handoff.retry.tailSec` (default 3 s) replays, skippable, with the state half of every earlier beat rebuilt (seat, spawns, wrecks,
rails at `railPose(fromSec)`); `tailSec: 0` snaps straight to the hand-off. Cutscenes earlier on the path have their end state rebuilt, never
replayed (their `onStart` spawns included). A bridge the mission raised (`lift_bridge`) is put back on fail / reset / retry, so the retry's
hand-off always gets a fresh WARNING → LIFTING cycle.

**Tooling.** The validator reports `cutscene-*` codes (times in range, camera order, handle existence and kind, waypoint drivability, a
stopped rolling hand-off, effects that belong in the hand-off). The Studio has a timeline strip, keyframe and beat editors, a path picker
that takes several map clicks, and a scrub preview that runs the game's own rail and camera maths; `studio://schema` carries a `cutscene`
block with the beat table, hand-off rules and a worked example; `analyze_campaign_footprint` counts camera and waypoint points.
