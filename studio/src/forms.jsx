import {
    CONDITION_TYPES,
    EFFECT_TYPES,
    ENTITY_KINDS,
    LOCATION_TYPES,
    MARKERS,
    MOODS
} from '@game/sim/missions/schema.js';
import { VEHICLE_MODELS } from '@game/sim/consequences/schema.js';
import { createContext, useContext } from 'react';
import { spawnHandles } from './ops.js';
import { useStudio } from './store.jsx';
import { useUi } from './ui.jsx';

// Inspectors wrap their form in <IssueScope base="/missions/x/steps/nodes/y">; a <Field> whose label names a child of
// that pointer turns red and lists the validator messages, so an issue points at the field and not only at the node.
const ScopeCtx = createContext(null);
export function IssueScope({ base, children }) {
    return <ScopeCtx.Provider value={base}>{children}</ScopeCtx.Provider>;
}

// --- SCHEMA-DRIVEN FORM PIECES ---
// Every control is generated from the descriptor tables in src/sim/missions/schema.js, so a new field or archetype shows
// up here without touching the Studio. A field's `unit` / `hint` (pixels, tiles, seconds, heat points...) become part of
// its label, which is how the pixel/tile/star distinctions stay visible while authoring.

export function Field({ label, unit, hint, req, children, wide }) {
    const base = useContext(ScopeCtx);
    const { issues } = useStudio();
    let hits = [];
    if (base && /^[A-Za-z_][\w.]*$/.test(label)) {
        const p = `${base}/${label.replace(/\./g, '/')}`;
        hits = issues.filter((i) => i.path === p || i.path.startsWith(`${p}/`));
    }
    const worst = hits.some((i) => i.severity === 'error') ? 'err' : hits.length ? 'warn' : '';
    return (
        <label
            className={`field${wide ? ' wide' : ''}${worst ? ` has-${worst}` : ''}`}
            title={hits.map((i) => i.message).join('\n') || undefined}
        >
            <span className="field-label">
                {label}
                {req && <b className="req"> *</b>}
                {unit && <span className="unit"> [{unit}]</span>}
            </span>
            {children}
            {hint && <span className="hint">{hint}</span>}
            {hits.map((i, k) => (
                <span key={k} className={`issue-msg ${i.severity}`}>
                    {i.message}
                </span>
            ))}
        </label>
    );
}

export const ScopedPanel = ({ base, children }) => (
    <IssueScope base={base}>
        <div className="panel">{children}</div>
    </IssueScope>
);

export const TextInput = ({ value, onChange, ...p }) => (
    <input value={value ?? ''} onChange={(e) => onChange(e.target.value)} {...p} />
);

export function NumInput({ value, onChange, int, min, max }) {
    return (
        <input
            type="number"
            value={value ?? ''}
            min={min}
            max={max}
            step={int ? 1 : 'any'}
            onChange={(e) => onChange(e.target.value === '' ? undefined : Number(e.target.value))}
        />
    );
}

export function Select({ value, onChange, options, empty }) {
    const opts = options.map((o) => (typeof o === 'string' ? { value: o, label: o } : o));
    return (
        <select value={value ?? ''} onChange={(e) => onChange(e.target.value === '' ? undefined : e.target.value)}>
            {empty !== undefined && <option value="">{empty}</option>}
            {value && !opts.some((o) => o.value === value) && <option value={value}>{value} (unknown)</option>}
            {opts.map((o) => (
                <option key={o.value} value={o.value}>
                    {o.label}
                </option>
            ))}
        </select>
    );
}

export const Check = ({ value, onChange, label }) => (
    <label className="check">
        <input type="checkbox" checked={!!value} onChange={(e) => onChange(e.target.checked)} /> {label}
    </label>
);

/** Lookup lists the reference-kind fields pick from. */
export function useRefs(missionId) {
    const { draft } = useStudio();
    const mission = missionId ? draft.missions[missionId] : null;
    const handles = new Set(mission ? spawnHandles(mission) : []);
    return {
        npcIds: Object.keys(draft.npcs.npcs),
        flagKeys: Object.keys(draft.flags.flags),
        missionIds: Object.keys(draft.missions),
        dialogueKeys: Object.keys(mission?.dialogues ?? {}),
        handles: [...handles]
    };
}

// ---- LocationRef ---------------------------------------------------------------------------------------------------
export function LocationEditor({ value, onChange }) {
    const { meta } = useStudio();
    const { npcIds } = useRefs(null);
    const ui = useUi();
    const v = value ?? { type: 'landmark', id: '' };
    const set = (patch) => onChange({ ...v, ...patch });
    const switchType = (type) => {
        if (type === 'landmark') onChange({ type, id: meta.spotIds[0] });
        // (48, 48) is the river: a fresh location there warns loc-solid at once. (28, 30) is a plain avenue tile.
        else if (type === 'tile') onChange({ type, tx: 28, ty: 30 });
        else if (type === 'rect') onChange({ type, x0: 27, y0: 30, x1: 29, y1: 30 });
        else onChange({ type, id: npcIds[0] ?? '' });
    };
    const max = meta.mapSize - 1;
    return (
        <div className="loc">
            <Select
                value={v.type}
                onChange={switchType}
                options={Object.entries(LOCATION_TYPES).map(([t, d]) => ({
                    value: t,
                    label: d.implemented ? t : `${t} (not implemented yet)`
                }))}
            />
            {v.type === 'landmark' && (
                <Select value={v.id} onChange={(id) => set({ id })} options={meta.spotIds} empty="(pick a landmark)" />
            )}
            {v.type === 'tile' && (
                <div className="row">
                    <Field label="tx" unit="tile">
                        <NumInput int min={0} max={max} value={v.tx} onChange={(tx) => set({ tx })} />
                    </Field>
                    <Field label="ty" unit="tile">
                        <NumInput int min={0} max={max} value={v.ty} onChange={(ty) => set({ ty })} />
                    </Field>
                    <Field label="radiusTiles" unit="tiles">
                        <NumInput min={0} value={v.radiusTiles} onChange={(radiusTiles) => set({ radiusTiles })} />
                    </Field>
                </div>
            )}
            {v.type === 'rect' && (
                <div className="row">
                    {['x0', 'y0', 'x1', 'y1'].map((k) => (
                        <Field key={k} label={k} unit="tile">
                            <NumInput int min={0} max={max} value={v[k]} onChange={(n) => set({ [k]: n })} />
                        </Field>
                    ))}
                </div>
            )}
            {v.type === 'npc' && (
                <Select value={v.id} onChange={(id) => set({ id })} options={npcIds} empty="(pick an NPC)" />
            )}
            {v.type !== 'npc' && (
                <button
                    type="button"
                    className="pickbtn"
                    data-testid="pick-on-map"
                    onClick={() => ui.requestPick(v.type, onChange)}
                >
                    Pick on map
                </button>
            )}
        </div>
    );
}

// ---- cutscene pickers ----------------------------------------------------------------------------------------------
/** A cutscene anchor: "player", a spawned entity handle, or a LocationRef (with its own pick-on-map). */
export function AnchorPicker({ value, onChange, handles }) {
    const kind = value === 'player' ? 'player' : typeof value === 'string' ? 'handle' : 'loc';
    return (
        <div className="loc">
            <Select
                value={kind}
                onChange={(k) =>
                    onChange(
                        k === 'player'
                            ? 'player'
                            : k === 'handle'
                              ? (handles[0] ?? '')
                              : { type: 'tile', tx: 28, ty: 30 }
                    )
                }
                options={['player', 'handle', 'loc']}
            />
            {kind === 'handle' && (
                <Select value={value} onChange={onChange} options={handles} empty="(pick a handle)" />
            )}
            {kind === 'loc' && <LocationEditor value={value} onChange={onChange} />}
        </div>
    );
}

/** An ordered waypoint list: edit each LocationRef, reorder, or "Pick path on map" to click several in a row. */
export function PathEditor({ value, onChange }) {
    const ui = useUi();
    const list = value ?? [];
    const move = (i, d) => {
        const n = [...list];
        const [x] = n.splice(i, 1);
        n.splice(i + d, 0, x);
        onChange(n);
    };
    const picking = ui.picking?.many;
    return (
        <div className="list" data-testid="path-editor">
            {list.map((p, i) => (
                <div className="effect" key={i}>
                    <div className="row">
                        <b>#{i + 1}</b>
                        <button className="mini" disabled={i === 0} onClick={() => move(i, -1)}>
                            ↑
                        </button>
                        <button className="mini" disabled={i === list.length - 1} onClick={() => move(i, 1)}>
                            ↓
                        </button>
                        <button className="mini" onClick={() => onChange(list.filter((_, j) => j !== i))}>
                            ✕
                        </button>
                    </div>
                    <LocationEditor value={p} onChange={(v) => onChange(list.map((x, j) => (j === i ? v : x)))} />
                </div>
            ))}
            <div className="row">
                <button
                    type="button"
                    className="pickbtn"
                    data-testid="pick-path"
                    onClick={() => {
                        // each click appends a tile / landmark; the map stays armed until Done
                        let acc = [...list];
                        ui.requestPickMany('tile', (ref) => {
                            acc = [...acc, ref];
                            onChange(acc);
                        });
                    }}
                >
                    {picking ? 'Picking… (Done on the map)' : 'Pick path on map'}
                </button>
                <button className="mini" onClick={() => onChange([...list, { type: 'tile', tx: 28, ty: 30 }])}>
                    + point
                </button>
            </div>
        </div>
    );
}

// ---- generic descriptor-driven fields ------------------------------------------------------------------------------
export function FieldInput({ name, desc, value, onChange, refs }) {
    switch (desc.kind) {
        case 'str':
            return <TextInput value={value} onChange={onChange} />;
        case 'num':
            return <NumInput value={value} min={desc.min} max={desc.max} onChange={onChange} />;
        case 'int':
            return <NumInput int value={value} min={desc.min} max={desc.max} onChange={onChange} />;
        case 'hour':
            return <NumInput int min={0} max={23} value={value} onChange={onChange} />;
        case 'bool':
            return <Check value={value} onChange={onChange} label="yes" />;
        case 'enum':
            return <Select value={value} onChange={onChange} options={desc.values} empty="(none)" />;
        case 'loc':
            return <LocationEditor value={value} onChange={onChange} />;
        case 'cond':
            return <ConditionEditor value={value} onChange={onChange} />;
        case 'cond[]':
            return <ConditionList value={value ?? []} onChange={onChange} />;
        case 'effects':
            return <EffectsEditor value={value ?? []} onChange={onChange} />;
        case 'npcId':
            return <Select value={value} onChange={onChange} options={refs.npcIds} empty="(pick an NPC)" />;
        case 'vehicle':
            return <Select value={value} onChange={onChange} options={VEHICLE_MODELS} empty="(pick a model)" />;
        case 'flagKey':
            return <Select value={value} onChange={onChange} options={refs.flagKeys} empty="(pick a flag)" />;
        case 'missionId':
            return <Select value={value} onChange={onChange} options={refs.missionIds} empty="(pick a mission)" />;
        case 'dialogueKey':
            return <Select value={value} onChange={onChange} options={refs.dialogueKeys} empty="(pick a dialogue)" />;
        case 'handle':
            return <Select value={value} onChange={onChange} options={refs.handles} empty="(default)" />;
        case 'anchor':
            return <AnchorPicker value={value} onChange={onChange} handles={refs.handles} />;
        case 'loc[]':
            return <PathEditor value={value ?? []} onChange={onChange} />;
        default:
            return <span className="hint">edited in its own panel</span>;
    }
}

/** Renders every descriptor field of `fields` (skipping the kinds that have their own panels). */
export function FieldsForm({ fields, value, onChange, missionId, skip = [] }) {
    const refs = useRefs(missionId);
    return (
        <>
            {Object.entries(fields)
                .filter(([name, d]) => !skip.includes(name) && d.kind !== 'json')
                .map(([name, d]) => (
                    <Field
                        key={name}
                        label={name}
                        unit={d.unit}
                        hint={d.hint}
                        req={d.req}
                        wide={['loc', 'cond', 'cond[]', 'effects', 'anchor', 'loc[]'].includes(d.kind)}
                    >
                        <FieldInput
                            name={name}
                            desc={d}
                            value={value[name]}
                            refs={refs}
                            onChange={(v) => {
                                const next = { ...value };
                                if (v === undefined) delete next[name];
                                else next[name] = v;
                                onChange(next);
                            }}
                        />
                    </Field>
                ))}
        </>
    );
}

// ---- conditions ----------------------------------------------------------------------------------------------------
const defaultCondition = (type) => {
    if (type === 'all' || type === 'any') return { type, of: [] };
    if (type === 'not') return { type, cond: { type: 'all', of: [] } };
    if (type === 'time_window') return { type, startHour: 22, endHour: 4 };
    if (type === 'money' || type === 'respect')
        return type === 'money' ? { type, min: 0 } : { type, npcId: '', min: 0 };
    return { type };
};

export function ConditionEditor({ value, onChange, onRemove }) {
    const refs = useRefs(null);
    const c = value ?? { type: 'all', of: [] };
    const d = CONDITION_TYPES[c.type];
    return (
        <div className="cond">
            <div className="row">
                <Select
                    value={c.type}
                    onChange={(t) => onChange(defaultCondition(t))}
                    options={Object.keys(CONDITION_TYPES)}
                />
                {onRemove && (
                    <button className="mini" onClick={onRemove} title="remove">
                        ✕
                    </button>
                )}
            </div>
            {d &&
                Object.entries(d.fields).map(([name, f]) => (
                    <Field key={name} label={name} unit={f.unit} hint={f.hint} req={f.req} wide>
                        <FieldInput
                            name={name}
                            desc={f}
                            value={c[name]}
                            refs={refs}
                            onChange={(v) => {
                                const n = { ...c };
                                if (v === undefined) delete n[name];
                                else n[name] = v;
                                onChange(n);
                            }}
                        />
                    </Field>
                ))}
        </div>
    );
}

export function ConditionList({ value, onChange }) {
    return (
        <div className="list">
            {value.map((c, i) => (
                <ConditionEditor
                    key={i}
                    value={c}
                    onChange={(n) => onChange(value.map((x, j) => (j === i ? n : x)))}
                    onRemove={() => onChange(value.filter((_, j) => j !== i))}
                />
            ))}
            <button className="mini" onClick={() => onChange([...value, { type: 'mission_completed', id: '' }])}>
                + condition
            </button>
        </div>
    );
}

// ---- effects -------------------------------------------------------------------------------------------------------
const defaultEffect = (type) => {
    const base = { type };
    for (const [k, f] of Object.entries(EFFECT_TYPES[type].fields)) {
        if (f.kind === 'num' && f.req) base[k] = 0;
        if (f.kind === 'str' && f.req) base[k] = '';
        if (f.kind === 'loc') base[k] = { type: 'landmark', id: '' };
        if (f.kind === 'json' && f.req) base[k] = {};
    }
    return base;
};

export function EffectsEditor({ value, onChange }) {
    const refs = useRefs(null);
    return (
        <div className="list">
            {value.map((e, i) => {
                const d = EFFECT_TYPES[e.type];
                const set = (n) => onChange(value.map((x, j) => (j === i ? n : x)));
                return (
                    <div className={`effect${d && !d.implemented ? ' unimpl' : ''}`} key={i}>
                        <div className="row">
                            <Select
                                value={e.type}
                                onChange={(t) => set(defaultEffect(t))}
                                options={Object.entries(EFFECT_TYPES).map(([t, x]) => ({
                                    value: t,
                                    label: x.implemented ? t : `${t} (Phase 4)`
                                }))}
                            />
                            <button
                                className="mini"
                                onClick={() => onChange(value.filter((_, j) => j !== i))}
                                title="remove"
                            >
                                ✕
                            </button>
                        </div>
                        {d &&
                            Object.entries(d.fields).map(([name, f]) =>
                                f.kind === 'json' ? (
                                    <Field key={name} label={name} hint="JSON" wide>
                                        <textarea
                                            rows={3}
                                            defaultValue={JSON.stringify(e[name] ?? {}, null, 1)}
                                            onBlur={(ev) => {
                                                try {
                                                    set({ ...e, [name]: JSON.parse(ev.target.value) });
                                                } catch {
                                                    ev.target.classList.add('bad');
                                                }
                                            }}
                                        />
                                    </Field>
                                ) : (
                                    <Field
                                        key={name}
                                        label={name}
                                        unit={f.unit}
                                        hint={f.hint}
                                        req={f.req}
                                        wide={f.kind === 'loc'}
                                    >
                                        <FieldInput
                                            name={name}
                                            desc={f}
                                            value={e[name]}
                                            refs={refs}
                                            onChange={(v) => {
                                                const n = { ...e };
                                                if (v === undefined) delete n[name];
                                                else n[name] = v;
                                                set(n);
                                            }}
                                        />
                                    </Field>
                                )
                            )}
                    </div>
                );
            })}
            <button className="mini" onClick={() => onChange([...value, defaultEffect('pager')])}>
                + effect
            </button>
        </div>
    );
}

export { ENTITY_KINDS, MARKERS, MOODS };
