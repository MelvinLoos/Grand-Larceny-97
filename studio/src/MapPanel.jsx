import { useEffect, useRef, useState } from 'react';
import { useStudio } from './store.jsx';
import { useUi } from './ui.jsx';
import {
    applySimulation,
    loadWorld,
    missionFootprint,
    npcRefAt,
    previewAt,
    refTile,
    simCtx,
    simulateWorld
} from './world.js';

// --- MAP DRAWER: the baked game city + landmark / mission-footprint / NPC overlays, and the click-to-pick tool ---
const SNAP_TILES = 1.5;

export function MapPanel() {
    const { draft, view, selection } = useStudio();
    const ui = useUi();
    const [world, setWorld] = useState(null);
    const [err, setErr] = useState(null);
    const [zoom, setZoom] = useState(1); // 1 = the whole city fits the panel
    const [box, setBox] = useState(null); // size of the scroll area, to fit the city into it
    const scroller = useRef(null);
    const [hover, setHover] = useState(null);
    const [drag, setDrag] = useState(null); // { a:{tx,ty}, b:{tx,ty} } while shift-dragging a rect
    const cv = useRef(null);
    const [simEv, setSimEv] = useState(null); // the world rules for the simulated story state (null = simulation off)
    const [rev, setRev] = useState(0); // bumps when the simulation re-baked the map

    useEffect(() => {
        loadWorld().then(setWorld, (e) => setErr(String(e?.message ?? e)));
    }, []);

    // Simulate Flags: patch the Studio's own grid with what the world rules do in the picked story state, re-bake once.
    // Turning it off syncs with no patches, which puts every tile back and re-bakes the clean map.
    useEffect(() => {
        if (!world) return;
        const ev = ui.sim.on ? simulateWorld(world, draft, ui.sim, ui.hourOn ? ui.hour : 12) : null;
        if (applySimulation(world, draft, ev)) setRev((r) => r + 1);
        setSimEv(ev);
    }, [world, ui.sim, draft.world, draft.favors, ui.hour, ui.hourOn]);

    // keep the whole city inside the panel (never cropped) however the window is sized
    useEffect(() => {
        const el = scroller.current;
        if (!el) return undefined;
        const measure = () =>
            setBox((b) =>
                b && b.w === el.clientWidth && b.h === el.clientHeight ? b : { w: el.clientWidth, h: el.clientHeight }
            );
        measure();
        const ro = new ResizeObserver(measure);
        ro.observe(el);
        return () => ro.disconnect();
    });

    const npcs = draft?.npcs?.npcs;
    const mission = draft?.missions?.[view.missionId];
    const prints = (() => {
        if (!world || ui.footprint === 'off') return [];
        const list = ui.footprint === 'campaign' ? Object.values(draft.missions) : mission ? [mission] : [];
        return list.flatMap(missionFootprint);
    })();

    // the selected cutscene step at the scrubbed time: actors on their rails and the camera frame, from the game's own maths
    const selStep = selection?.kind === 'step' && mission ? mission.steps.nodes[selection.id] : null;
    const scrub = (() => {
        if (!world || ui.scrubT == null || selStep?.type !== 'cutscene') return null;
        const toPx = (ref) => {
            const t = refTile(ref, world, npcs);
            return t ? { x: t.tx * world.TILE, y: t.ty * world.TILE } : null;
        };
        return { ...previewAt(selStep, ui.scrubT, toPx), t: ui.scrubT };
    })();

    // paint
    useEffect(() => {
        if (!world || !cv.current) return;
        const { PX, base, MAP_SIZE, TILE } = world;
        const c = cv.current;
        c.width = c.height = MAP_SIZE * PX;
        const g = c.getContext('2d');
        g.drawImage(base, 0, 0);
        g.font = 'bold 11px sans-serif';
        for (const s of Object.values(world.spots)) {
            g.fillStyle = 'rgba(255,255,255,.85)';
            g.fillRect(s.tx * PX - 2, s.ty * PX - 2, 4, 4);
            if (zoom >= 0.9) {
                g.fillStyle = '#14130f';
                g.fillText(s.label, s.tx * PX + 4, s.ty * PX - 3);
            }
        }
        const lastCam = {};
        for (const p of prints) {
            if (p.kind === 'path') {
                drawPath(g, world, npcs, p);
                continue;
            }
            const t = refTile(p.ref, world, npcs);
            if (!t) continue;
            g.strokeStyle = p.color;
            g.fillStyle = `${p.color}55`;
            g.lineWidth = 2;
            if (p.kind === 'camera') {
                // a dashed line joins a scene's camera keyframes in time order
                const key = p.label.split(':')[0];
                const prev = lastCam[key];
                g.setLineDash([5, 4]);
                if (prev) {
                    g.beginPath();
                    g.moveTo(prev.tx * PX, prev.ty * PX);
                    g.lineTo(t.tx * PX, t.ty * PX);
                    g.stroke();
                }
                lastCam[key] = t;
            }
            if (p.ref.type === 'rect') {
                const r = p.ref;
                g.fillRect(r.x0 * PX, r.y0 * PX, (r.x1 - r.x0 + 1) * PX, (r.y1 - r.y0 + 1) * PX);
                g.strokeRect(r.x0 * PX, r.y0 * PX, (r.x1 - r.x0 + 1) * PX, (r.y1 - r.y0 + 1) * PX);
            } else {
                const rTiles = p.radiusPx ? p.radiusPx / TILE : (p.ref.radiusTiles ?? 0.5);
                g.beginPath();
                g.arc(t.tx * PX, t.ty * PX, Math.max(5, rTiles * PX), 0, Math.PI * 2);
                g.fill();
                g.stroke();
            }
            g.setLineDash([]);
            g.fillStyle = '#14130f';
            g.fillText(p.label, t.tx * PX + 7, t.ty * PX + 4);
        }
        if (scrub) drawScrub(g, world, npcs, scrub);
        if (simEv) drawBadges(g, world, draft, simEv);
        if (ui.hourOn || ui.sim.on) {
            const ctx = ui.sim.on ? simCtx(ui.sim, ui.hourOn ? ui.hour : 12) : null;
            for (const [id, n] of Object.entries(npcs ?? {})) {
                const { ref, activity } = npcRefAt(n, ui.hourOn ? ui.hour : 12, ctx);
                const t = refTile(ref, world, npcs);
                if (!t) continue;
                g.fillStyle = n.color || '#fff';
                g.strokeStyle = '#14130f';
                g.lineWidth = 2;
                g.beginPath();
                g.arc(t.tx * PX, t.ty * PX, 8, 0, Math.PI * 2);
                g.fill();
                g.stroke();
                g.fillStyle = '#14130f';
                g.fillText(`${n.name ?? id}${activity ? ` (${activity})` : ''}`, t.tx * PX + 11, t.ty * PX + 4);
            }
        }
        if (drag) {
            const x0 = Math.min(drag.a.tx, drag.b.tx);
            const y0 = Math.min(drag.a.ty, drag.b.ty);
            g.strokeStyle = '#ff2d95';
            g.lineWidth = 2;
            g.strokeRect(
                x0 * PX,
                y0 * PX,
                (Math.abs(drag.a.tx - drag.b.tx) + 1) * PX,
                (Math.abs(drag.a.ty - drag.b.ty) + 1) * PX
            );
        }
        if (hover) {
            g.strokeStyle = '#ff2d95';
            g.lineWidth = 2;
            g.strokeRect(hover.tx * PX, hover.ty * PX, PX, PX);
        }
    }, [
        world,
        ui.mapOpen,
        prints.length,
        JSON.stringify(prints),
        JSON.stringify(scrub),
        npcs,
        ui.hour,
        ui.hourOn,
        ui.sim,
        simEv,
        rev,
        hover,
        drag,
        zoom >= 0.9
    ]);

    const tileAt = (e) => {
        const r = cv.current.getBoundingClientRect();
        const { MAP_SIZE } = world;
        const tx = Math.min(MAP_SIZE - 1, Math.max(0, Math.floor(((e.clientX - r.left) / r.width) * MAP_SIZE)));
        const ty = Math.min(MAP_SIZE - 1, Math.max(0, Math.floor(((e.clientY - r.top) / r.height) * MAP_SIZE)));
        return { tx, ty };
    };

    const nearestSpot = (t) => {
        let best = null;
        for (const s of Object.values(world.spots)) {
            const d = Math.hypot(s.tx - (t.tx + 0.5), s.ty - (t.ty + 0.5));
            if (d <= SNAP_TILES && (!best || d < best.d)) best = { d, id: s.id };
        }
        return best?.id ?? null;
    };

    const onDown = (e) => {
        if (!world || !ui.picking || !e.shiftKey) return;
        const t = tileAt(e);
        setDrag({ a: t, b: t });
    };
    const onMove = (e) => {
        if (!world) return;
        const t = tileAt(e);
        setHover(t);
        if (drag) setDrag({ ...drag, b: t });
    };
    const onUp = (e) => {
        if (!world || !ui.picking) return;
        const t = tileAt(e);
        if (drag) {
            const { a, b } = drag;
            setDrag(null);
            ui.deliver({
                type: 'rect',
                x0: Math.min(a.tx, b.tx),
                y0: Math.min(a.ty, b.ty),
                x1: Math.max(a.tx, b.tx),
                y1: Math.max(a.ty, b.ty)
            });
            return;
        }
        // click: snap to a landmark unless Alt is held or the field wants a tile
        const id = e.altKey || ui.picking.want === 'tile' ? null : nearestSpot(t);
        ui.deliver(id ? { type: 'landmark', id } : { type: 'tile', tx: t.tx, ty: t.ty });
    };

    if (!ui.mapOpen) return null;
    const spotHere = hover && world ? nearestSpot(hover) : null;
    return (
        <section className="mapdrawer" data-testid="map-panel">
            <div className="map-bar">
                <b>MAP</b>
                <select value={ui.footprint} onChange={(e) => ui.setFootprint(e.target.value)} aria-label="footprint">
                    <option value="mission">this mission</option>
                    <option value="campaign">whole campaign</option>
                    <option value="off">no footprint</option>
                </select>
                <button onClick={() => setZoom((z) => Math.max(0.5, z / 1.25))}>-</button>
                <span>{Math.round(zoom * 100)}%</span>
                <button onClick={() => setZoom((z) => Math.min(4, z * 1.25))}>+</button>
                <span className="map-hint">
                    {ui.picking
                        ? `PICKING (${ui.picking.want}): click = landmark/tile, Alt = raw tile, Shift+drag = rect${ui.picking.many ? ' · each click adds a waypoint, Done ends' : ''}`
                        : hover
                          ? `tile ${hover.tx},${hover.ty}${spotHere ? ` · ${spotHere}` : ''}`
                          : 'hover the map'}
                </span>
                {ui.picking && (
                    <button data-testid="pick-done" onClick={ui.cancelPick}>
                        {ui.picking.many ? 'Done' : 'Cancel pick'}
                    </button>
                )}
                <button onClick={() => ui.setMapOpen(false)}>✕</button>
            </div>
            <div className="map-scroll" ref={scroller}>
                {err && <div className="boot">Could not build the map: {err}</div>}
                {!world && !err && <div className="boot">Building the city…</div>}
                {world && (
                    <canvas
                        ref={cv}
                        data-testid="map-canvas"
                        data-paths={prints.filter((p) => p.kind === 'path').length}
                        data-camera={prints.filter((p) => p.kind === 'camera').length}
                        className={ui.picking ? 'picking' : ''}
                        style={{ width: Math.floor(Math.min(box?.w ?? 600, box?.h ?? 600) * zoom) - 2 }}
                        onPointerDown={onDown}
                        onPointerMove={onMove}
                        onPointerUp={onUp}
                        onPointerLeave={() => {
                            setHover(null);
                            setDrag(null);
                        }}
                    />
                )}
            </div>
        </section>
    );
}

/** An actor's waypoint path: numbered points joined by arrows. */
function drawPath(g, world, npcs, p) {
    const { PX } = world;
    const pts = (p.refs ?? []).map((r) => refTile(r, world, npcs)).filter(Boolean);
    if (pts.length < 1) return;
    g.strokeStyle = p.color;
    g.fillStyle = p.color;
    g.lineWidth = 3;
    g.setLineDash([]);
    g.beginPath();
    pts.forEach((t, i) => (i ? g.lineTo(t.tx * PX, t.ty * PX) : g.moveTo(t.tx * PX, t.ty * PX)));
    g.stroke();
    if (pts.length > 1) {
        const a = pts[pts.length - 2];
        const b = pts[pts.length - 1];
        const ang = Math.atan2(b.ty - a.ty, b.tx - a.tx);
        g.beginPath();
        g.moveTo(b.tx * PX, b.ty * PX);
        g.lineTo(b.tx * PX - Math.cos(ang - 0.5) * 12, b.ty * PX - Math.sin(ang - 0.5) * 12);
        g.lineTo(b.tx * PX - Math.cos(ang + 0.5) * 12, b.ty * PX - Math.sin(ang + 0.5) * 12);
        g.closePath();
        g.fill();
    }
    g.font = 'bold 10px sans-serif';
    pts.forEach((t, i) => {
        g.beginPath();
        g.arc(t.tx * PX, t.ty * PX, 6, 0, Math.PI * 2);
        g.fillStyle = '#14130f';
        g.fill();
        g.fillStyle = '#fff';
        g.fillText(String(i), t.tx * PX - 3, t.ty * PX + 3);
    });
    g.font = 'bold 11px sans-serif';
    g.fillStyle = '#14130f';
    g.fillText(p.label, pts[0].tx * PX + 8, pts[0].ty * PX - 8);
}

/** The scrub preview: each actor where its rail puts it at `t`, and the camera's view rectangle. */
function drawScrub(g, world, npcs, s) {
    const { PX, TILE } = world;
    for (const a of s.actors) {
        const x = (a.x / TILE) * PX;
        const y = (a.y / TILE) * PX;
        g.save();
        g.translate(x, y);
        g.rotate(a.angle);
        g.fillStyle = a.railed ? '#ff2d95' : '#ffffffcc';
        g.strokeStyle = '#14130f';
        g.lineWidth = 2;
        g.beginPath();
        g.moveTo(9, 0);
        g.lineTo(-7, 6);
        g.lineTo(-7, -6);
        g.closePath();
        g.fill();
        g.stroke();
        g.restore();
        g.fillStyle = '#14130f';
        g.font = 'bold 10px sans-serif';
        g.fillText(a.handle, x + 10, y - 8);
    }
    if (s.cam) {
        const w = (1280 / s.cam.zoom / TILE) * PX;
        const h = (720 / s.cam.zoom / TILE) * PX;
        const cx = (s.cam.x / TILE) * PX;
        const cy = (s.cam.y / TILE) * PX;
        g.setLineDash([]);
        g.strokeStyle = '#ffd400';
        g.lineWidth = 2;
        g.strokeRect(cx - w / 2, cy - h / 2, w, h);
        g.beginPath();
        g.moveTo(cx - 6, cy);
        g.lineTo(cx + 6, cy);
        g.moveTo(cx, cy - 6);
        g.lineTo(cx, cy + 6);
        g.stroke();
    }
}

const MODE_BADGE = {
    trap: 'TRAP',
    extort: 'EXTORT',
    seized: 'SEIZED',
    burned: 'BURNED',
    supply: 'SUPPLY',
    export: 'EXPORT'
};

function badge(g, text, x, y, color) {
    g.font = 'bold 10px sans-serif';
    const w = g.measureText(text).width + 8;
    g.fillStyle = color;
    g.fillRect(x - w / 2, y - 16, w, 14);
    g.fillStyle = '#fff';
    g.fillText(text, x - w / 2 + 4, y - 5);
}

/** What the simulated story state does to the services, gates, checkpoints and payphones, drawn on the map. */
function drawBadges(g, world, draft, ev) {
    const { PX, catalogue } = world;
    for (const [id, st] of Object.entries(ev.services)) {
        const s = catalogue.services.find((x) => x.id === id);
        if (!s) continue;
        const parts = st.modes.map((m) => MODE_BADGE[m] ?? m);
        if (st.stingEveryN) parts.push(`STING/${st.stingEveryN}`);
        badge(g, parts.join('+'), (s.tx + 0.5) * PX, s.ty * PX, '#c2410c');
    }
    for (const id of ev.checkpoints) {
        const at = draft.world.checkpoints[id]?.at;
        if (!at) continue;
        const row = at.bridge ? Number(String(at.bridge).split(':')[1]) : at.ty;
        const tx = at.bridge ? (at.side === 'west' ? 46 : 50) : at.tx;
        badge(g, 'CHECKPOINT', (tx + 0.5) * PX, row * PX, '#1d4ed8');
    }
    for (const [id, gate] of Object.entries(ev.gates)) {
        const at = draft.world.gates[id]?.at;
        if (at && (gate.open || gate.hostile))
            badge(
                g,
                gate.hostile ? 'GUARDS' : 'OPEN GATE',
                ((at.x0 + at.x1) / 2 + 0.5) * PX,
                at.y0 * PX,
                gate.hostile ? '#b91c1c' : '#15803d'
            );
    }
    for (const ph of catalogue.payphones) {
        const n = ev.favors.unlocked.filter((id) => {
            const p = draft.favors.favors[id]?.phones;
            return !p || p.includes(ph.id);
        }).length;
        if (n) badge(g, `PHONE x${n}`, (ph.tx + 0.5) * PX, ph.ty * PX, '#7c3aed');
    }
}
