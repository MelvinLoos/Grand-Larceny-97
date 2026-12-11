import { CUTSCENE_BEATS, CUTSCENE_BEAT_TYPES, EASINGS } from '@game/sim/missions/schema.js';
import {
    AnchorPicker,
    Check,
    EffectsEditor,
    Field,
    FieldsForm,
    NumInput,
    PathEditor,
    Select,
    TextInput,
    useRefs
} from './forms.jsx';
import { useUi } from './ui.jsx';

// --- CUTSCENE EDITOR (Inspector, step type `cutscene`) ---
// A timeline strip over the whole step, then three lists: camera keyframes, beats and the hand-off.
// Dedicated pickers (map click-to-pick): every LocationRef inside an anchor, every waypoint path.
// Compact sub-editors: a beat's scalar fields come from CUTSCENE_BEATS through the same schema-driven FieldsForm as a step.
const BEAT_COLORS = {
    caption: '#4dabf7',
    drive: '#69db7c',
    walk: '#38d9a9',
    seat_player: '#ffd43b',
    gunfire: '#ffa94d',
    explode: '#ff6b6b',
    despawn: '#868e96',
    effects: '#9775fa'
};

/** A fresh beat of `type` with every required field present, so it validates structurally at once. */
export function defaultBeat(type, atSec = 0) {
    const b = { atSec, type };
    for (const [k, f] of Object.entries(CUTSCENE_BEATS[type].fields)) {
        if (!f.req) continue;
        if (f.kind === 'loc[]' || f.kind === 'effects') b[k] = [];
        else if (f.kind === 'anchor') b[k] = 'player';
        else if (f.kind === 'num') b[k] = f.min ?? 1;
        else b[k] = '';
    }
    return b;
}

const round = (n) => Math.round(n * 100) / 100;

function Timeline({ step }) {
    const ui = useUi();
    const dur = step.durationSec || 1;
    const pct = (t) => `${Math.max(0, Math.min(100, (t / dur) * 100))}%`;
    return (
        <div className="cut-timeline" data-testid="cut-timeline">
            <div className="cut-track">
                {(step.camera ?? []).map((k, i) => (
                    <button
                        key={`k${i}`}
                        className="cut-mark cam"
                        style={{ left: pct(k.atSec) }}
                        title={`camera @ ${k.atSec}s`}
                        onClick={() => ui.setScrubT(k.atSec)}
                    >
                        ◆
                    </button>
                ))}
                {(step.beats ?? []).map((b, i) => (
                    <button
                        key={`b${i}`}
                        className="cut-mark beat"
                        style={{ left: pct(b.atSec), background: BEAT_COLORS[b.type] ?? '#aaa' }}
                        title={`${b.type} @ ${b.atSec}s`}
                        onClick={() => ui.setScrubT(b.atSec)}
                    />
                ))}
                {ui.scrubT != null && <div className="cut-head" style={{ left: pct(ui.scrubT) }} />}
            </div>
            <div className="row">
                <input
                    type="range"
                    aria-label="scrub the map preview"
                    data-testid="cut-scrub"
                    min={0}
                    max={dur}
                    step={0.1}
                    value={ui.scrubT ?? 0}
                    onChange={(e) => {
                        ui.setScrubT(Number(e.target.value));
                        ui.setMapOpen(true);
                    }}
                />
                <span className="hint">
                    {ui.scrubT == null ? 'drag to preview on the map' : `${round(ui.scrubT)}s / ${dur}s`}
                </span>
                {ui.scrubT != null && (
                    <button className="mini" onClick={() => ui.setScrubT(null)}>
                        clear
                    </button>
                )}
            </div>
        </div>
    );
}

export function CutsceneEditor({ missionId, step, upd }) {
    const refs = useRefs(missionId);
    const camera = step.camera ?? [];
    const beats = step.beats ?? [];
    const setCam = (i, patch) => upd((x) => (x.camera[i] = { ...x.camera[i], ...patch }));
    const setBeat = (i, next) => upd((x) => (x.beats[i] = next));
    const handoff = step.handoff ?? {};
    const setHandoff = (patch) =>
        upd((x) => {
            const next = { ...(x.handoff ?? {}), ...patch };
            for (const k of Object.keys(next)) if (next[k] === undefined) delete next[k];
            if (Object.keys(next).length) x.handoff = next;
            else delete x.handoff;
        });
    return (
        <div className="cutscene" data-testid="cutscene-editor">
            <h4>timeline</h4>
            <Timeline step={step} />

            <h4>camera</h4>
            <div className="list">
                {camera.map((k, i) => (
                    <div className="effect" key={i} data-testid="cam-key">
                        <div className="row">
                            <b>◆</b>
                            <Field label="atSec" unit="sec">
                                <NumInput min={0} value={k.atSec} onChange={(atSec) => setCam(i, { atSec })} />
                            </Field>
                            <Field label="zoom" hint='a number, or "auto" (the live gameplay zoom)'>
                                <TextInput
                                    value={k.zoom === undefined ? '' : String(k.zoom)}
                                    onChange={(v) => {
                                        const n = Number(v);
                                        setCam(i, {
                                            zoom:
                                                v === ''
                                                    ? undefined
                                                    : v === 'auto'
                                                      ? 'auto'
                                                      : Number.isFinite(n) && n > 0
                                                        ? n
                                                        : v
                                        });
                                    }}
                                />
                            </Field>
                            <Field label="ease">
                                <Select
                                    value={k.ease}
                                    onChange={(ease) => setCam(i, { ease })}
                                    options={EASINGS}
                                    empty="(inOut)"
                                />
                            </Field>
                            <Check value={k.cut} onChange={(cut) => setCam(i, { cut: cut || undefined })} label="cut" />
                            <button className="mini" onClick={() => upd((x) => x.camera.splice(i, 1))}>
                                ✕
                            </button>
                        </div>
                        <Field label="target" wide>
                            <AnchorPicker
                                value={k.target}
                                handles={refs.handles}
                                onChange={(target) => setCam(i, { target })}
                            />
                        </Field>
                    </div>
                ))}
                <button
                    className="mini"
                    onClick={() =>
                        upd((x) => {
                            x.camera ??= [];
                            const last = x.camera[x.camera.length - 1];
                            x.camera.push({
                                atSec: last ? Math.min(x.durationSec ?? 0, last.atSec + 2) : 0,
                                target: 'player'
                            });
                        })
                    }
                >
                    + keyframe
                </button>
            </div>

            <h4>beats</h4>
            <div className="list">
                {beats.map((b, i) => (
                    <div className="effect" key={i} data-testid="cut-beat">
                        <div className="row">
                            <span className="dot" style={{ background: BEAT_COLORS[b.type] ?? '#aaa' }} />
                            <Select
                                value={b.type}
                                onChange={(type) => setBeat(i, defaultBeat(type, b.atSec))}
                                options={CUTSCENE_BEAT_TYPES.map((t) => ({
                                    value: t,
                                    label: `${t} (${CUTSCENE_BEATS[t].replay})`
                                }))}
                            />
                            <Field label="atSec" unit="sec">
                                <NumInput min={0} value={b.atSec} onChange={(atSec) => setBeat(i, { ...b, atSec })} />
                            </Field>
                            <button className="mini" onClick={() => upd((x) => x.beats.splice(i, 1))}>
                                ✕
                            </button>
                        </div>
                        {CUTSCENE_BEATS[b.type] && (
                            <FieldsForm
                                fields={CUTSCENE_BEATS[b.type].fields}
                                value={b}
                                onChange={(next) => setBeat(i, next)}
                                missionId={missionId}
                            />
                        )}
                    </div>
                ))}
                <button
                    className="mini"
                    data-testid="add-beat"
                    onClick={() => upd((x) => ((x.beats ??= []), x.beats.push(defaultBeat('caption', 0))))}
                >
                    + beat
                </button>
                <span className="hint">
                    S = state (rebuilt on a retry), P = presentation (dropped on skip), O = once
                </span>
            </div>

            <h4>traffic &amp; hand-off</h4>
            <Field
                label="suppress.trafficRadiusPx"
                unit="px"
                hint="Ambient traffic inside this radius is hidden for the scene"
            >
                <NumInput
                    min={0}
                    value={step.suppress?.trafficRadiusPx}
                    onChange={(v) =>
                        upd((x) => (v ? (x.suppress = { ...x.suppress, trafficRadiusPx: v }) : delete x.suppress))
                    }
                />
            </Field>
            <Field label="handoff.player" hint="Vehicle the player is seated in when the scene ends">
                <Select
                    value={handoff.player}
                    onChange={(player) => setHandoff({ player })}
                    options={refs.handles}
                    empty="(stay as is)"
                />
            </Field>
            <Check
                value={handoff.rolling !== false}
                onChange={(on) => setHandoff({ rolling: on ? undefined : false })}
                label="rolling hand-off (keep the car's speed)"
            />
            <Field
                label="handoff.retry.tailSec"
                unit="sec"
                hint="A retry replays this much of the scene (0 = snap to the hand-off)"
            >
                <NumInput
                    min={0}
                    max={30}
                    value={handoff.retry?.tailSec}
                    onChange={(tailSec) => setHandoff({ retry: tailSec === undefined ? undefined : { tailSec } })}
                />
            </Field>
            <Field label="handoff.effects" hint="Runs on every exit path: watched, skipped and a retry tail" wide>
                <EffectsEditor
                    value={handoff.effects ?? []}
                    onChange={(effects) => setHandoff({ effects: effects.length ? effects : undefined })}
                />
            </Field>
        </div>
    );
}

export { PathEditor };
