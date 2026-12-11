import { patchTileVerdict } from '@game/sim/consequences/evaluate.js';
import * as cs from '@game/sim/consequences/schema.js';
import { useEffect, useState } from 'react';
import { Check, Field, FieldsForm, IssueScope, NumInput, Select } from './forms.jsx';
import { IdAdder } from './Registries.jsx';
import { useStudio } from './store.jsx';
import { useUi } from './ui.jsx';
import { loadWorld } from './world.js';

// --- WORLD CONSEQUENCES: world.json and favors.json ---
// Same shape as the other registry editors: a list on the left, a schema-driven form on the right. The fields that are
// shaped objects (a rect, a service target, a checkpoint location, a favor action) have small dedicated editors; the
// rest of the form is generated from src/sim/consequences/schema.js, so a new field shows up without touching the Studio.

const SECTIONS = [
    ['patches', 'Scars & cut-throughs'],
    ['boroughRules', 'Borough rules'],
    ['serviceRules', 'Service rules'],
    ['gates', 'Compound gates'],
    ['checkpoints', 'Checkpoints']
];

const TEMPLATES = {
    patches: (flag) => ({
        label: 'New scar',
        when: flag,
        rect: { x0: 3, y0: 20, x1: 5, y1: 20 },
        mode: 'rubble_alley'
    }),
    boroughRules: (flag) => ({ label: 'New borough rule', borough: 'all', when: flag, crimeDelaySec: 10 }),
    serviceRules: (flag) => ({
        label: 'New service rule',
        when: flag,
        target: { kind: 'spray', borough: 'all' },
        mode: 'extort',
        priceMul: 2
    }),
    gates: (flag) => ({
        label: 'New gate',
        compound: 'precinct-east',
        at: { x0: 52, y0: 75, x1: 52, y1: 75 },
        whenOpen: flag
    }),
    checkpoints: (flag) => ({
        label: 'New checkpoint',
        when: flag,
        at: { bridge: 'bridge:70', side: 'east' },
        scan: ['wanted'],
        heat: 1
    })
};

/** { x0, y0, x1, y1 } with a "pick on map" button; a plain click on the map makes a one-tile rect. */
export function RectField({ value, onChange, children }) {
    const ui = useUi();
    const v = value ?? { x0: 3, y0: 20, x1: 5, y1: 20 };
    const max = 95;
    return (
        <div className="loc">
            <div className="row">
                {['x0', 'y0', 'x1', 'y1'].map((k) => (
                    <Field key={k} label={k} unit="tile">
                        <NumInput int min={0} max={max} value={v[k]} onChange={(n) => onChange({ ...v, [k]: n })} />
                    </Field>
                ))}
            </div>
            <button
                type="button"
                className="pickbtn"
                data-testid="pick-rect"
                onClick={() =>
                    ui.requestPick('rect', (r) =>
                        onChange(
                            r.type === 'rect'
                                ? { x0: r.x0, y0: r.y0, x1: r.x1, y1: r.y1 }
                                : { x0: r.tx ?? v.x0, y0: r.ty ?? v.y0, x1: r.tx ?? v.x1, y1: r.ty ?? v.y1 }
                        )
                    )
                }
            >
                Pick on map (Shift+drag)
            </button>
            {children}
        </div>
    );
}

/** Is this rect a legal patch? Always judged against the unpatched city, even while Simulate Flags has patched the grid. */
function useVerdict(rect, mode) {
    const [world, setWorld] = useState(null);
    useEffect(() => {
        loadWorld().then(setWorld, () => {});
    }, []);
    if (!world || !rect || !['x0', 'y0', 'x1', 'y1'].every((k) => Number.isInteger(rect[k]))) return null;
    if (rect.x1 < rect.x0 || rect.y1 < rect.y0 || rect.x1 - rect.x0 > 23 || rect.y1 - rect.y0 > 23) return null;
    return patchTileVerdict(rect, mode, world.facts);
}

function Verdict({ rect, mode }) {
    const v = useVerdict(rect, mode);
    if (!v) return null;
    if (v.legal)
        return (
            <p className="hint" data-testid="verdict">
                legal:{' '}
                {Object.entries(v.breakdown)
                    .map(([k, n]) => `${n} ${k}`)
                    .join(', ')}
                {v.connects
                    ? ` · connects ${v.connects.axis === 'x' ? 'avenues x' : 'avenues y'}=${v.connects.from} and ${v.connects.to}`
                    : ''}
            </p>
        );
    return (
        <p className="issue-msg error" data-testid="verdict">
            {v.illegal[0].reason}
            {v.illegal.length > 1 ? ` (+${v.illegal.length - 1} more tiles)` : ''}
        </p>
    );
}

/** A free-form JSON object / list field: edited as text, applied when it parses. */
function JsonArea({ value, onChange, rows = 3 }) {
    const [text, setText] = useState(() => JSON.stringify(value ?? null, null, 2));
    const [bad, setBad] = useState(false);
    useEffect(() => {
        setText(JSON.stringify(value ?? null, null, 2));
        setBad(false);
    }, [value]);
    return (
        <textarea
            rows={rows}
            className={bad ? 'bad' : ''}
            value={text}
            spellCheck={false}
            onChange={(e) => setText(e.target.value)}
            onBlur={() => {
                try {
                    onChange(text.trim() === '' || text.trim() === 'null' ? undefined : JSON.parse(text));
                    setBad(false);
                } catch {
                    setBad(true);
                }
            }}
        />
    );
}

function Checks({ options, value, onChange }) {
    const have = new Set(value ?? []);
    return (
        <div className="row">
            {options.map((o) => (
                <Check
                    key={o}
                    label={o}
                    value={have.has(o)}
                    onChange={(on) => {
                        const next = options.filter((x) => (x === o ? on : have.has(x)));
                        onChange(next.length ? next : undefined);
                    }}
                />
            ))}
        </div>
    );
}

function TargetField({ value, onChange, services }) {
    const t = value ?? { kind: 'spray', borough: 'all' };
    const byId = t.id !== undefined;
    return (
        <div className="loc">
            <Select
                value={byId ? 'id' : 'kind'}
                onChange={(m) => onChange(m === 'id' ? { id: services[0]?.id } : { kind: 'spray', borough: 'all' })}
                options={[
                    { value: 'kind', label: 'all of a kind' },
                    { value: 'id', label: 'one service' }
                ]}
            />
            {byId ? (
                <Select
                    value={t.id}
                    onChange={(id) => onChange({ id })}
                    options={services.map((s) => ({ value: s.id, label: `${s.id} (${s.borough})` }))}
                />
            ) : (
                <div className="row">
                    <Select value={t.kind} onChange={(kind) => onChange({ ...t, kind })} options={cs.SERVICE_KINDS} />
                    <Select
                        value={t.borough ?? 'all'}
                        onChange={(borough) => onChange({ ...t, borough })}
                        options={[...cs.BOROUGHS, 'all']}
                    />
                </div>
            )}
        </div>
    );
}

function AtField({ value, onChange, bridges }) {
    const v = value ?? {};
    const bridge = v.bridge !== undefined;
    return (
        <div className="loc">
            <Select
                value={bridge ? 'bridge' : 'tile'}
                onChange={(m) =>
                    onChange(m === 'bridge' ? { bridge: bridges[0]?.id, side: 'east' } : { tx: 28, ty: 30 })
                }
                options={[
                    { value: 'bridge', label: 'a bridge head' },
                    { value: 'tile', label: 'a road tile' }
                ]}
            />
            {bridge ? (
                <div className="row">
                    <Select
                        value={v.bridge}
                        onChange={(b) => onChange({ ...v, bridge: b })}
                        options={bridges.map((b) => b.id)}
                    />
                    <Select value={v.side} onChange={(side) => onChange({ ...v, side })} options={['west', 'east']} />
                </div>
            ) : (
                <div className="row">
                    <Field label="tx" unit="tile">
                        <NumInput int min={0} max={95} value={v.tx} onChange={(tx) => onChange({ ...v, tx })} />
                    </Field>
                    <Field label="ty" unit="tile">
                        <NumInput int min={0} max={95} value={v.ty} onChange={(ty) => onChange({ ...v, ty })} />
                    </Field>
                </div>
            )}
        </div>
    );
}

function RuleForm({ col, id, rule, set }) {
    const { meta } = useStudio();
    const fields = cs.WORLD_FIELDS[col];
    const jsonOf = (name) => (
        <Field key={name} label={name} hint={fields[name].hint} wide>
            <JsonArea value={rule[name]} onChange={(v) => set({ ...rule, [name]: v })} />
        </Field>
    );
    return (
        <IssueScope base={`/world/${col}/${id}`}>
            <FieldsForm fields={fields} value={rule} onChange={set} />
            {col === 'patches' && (
                <>
                    <Field label="rect" hint={fields.rect.hint} wide>
                        <RectField value={rule.rect} onChange={(rect) => set({ ...rule, rect })}>
                            <Verdict rect={rule.rect} mode={rule.mode} />
                        </RectField>
                    </Field>
                    <Field label="decals" wide>
                        <Checks
                            options={cs.PATCH_DECALS}
                            value={rule.decals}
                            onChange={(d) => set({ ...rule, decals: d })}
                        />
                    </Field>
                </>
            )}
            {col === 'gates' && (
                <Field label="at" hint={fields.at.hint} wide>
                    <RectField value={rule.at} onChange={(at) => set({ ...rule, at })} />
                </Field>
            )}
            {col === 'checkpoints' && (
                <>
                    <Field label="at" hint={fields.at.hint} wide>
                        <AtField value={rule.at} onChange={(at) => set({ ...rule, at })} bridges={meta.bridges ?? []} />
                    </Field>
                    <Field label="scan" wide>
                        <Checks
                            options={cs.CHECKPOINT_SCANS}
                            value={rule.scan}
                            onChange={(scan) => set({ ...rule, scan })}
                        />
                    </Field>
                </>
            )}
            {col === 'serviceRules' && (
                <>
                    <Field label="target" hint={fields.target.hint} wide>
                        <TargetField
                            value={rule.target}
                            onChange={(target) => set({ ...rule, target })}
                            services={meta.services ?? []}
                        />
                    </Field>
                    {['lockedItems', 'unlockedItems'].map((k) => (
                        <Field key={k} label={k} hint={fields[k].hint} wide>
                            <Checks
                                options={cs.SHOP_ITEM_KEYS}
                                value={rule[k]}
                                onChange={(v) => set({ ...rule, [k]: v })}
                            />
                        </Field>
                    ))}
                    {jsonOf('bark')}
                </>
            )}
            {col === 'boroughRules' && jsonOf('curfew')}
        </IssueScope>
    );
}

export function WorldView() {
    const { draft, edit, meta } = useStudio();
    const world = draft.world;
    const [sel, setSel] = useState(null);
    const flag = { type: 'flag', key: Object.keys(draft.flags.flags)[0] ?? '' };
    const first = SECTIONS.map(([c]) => [c, Object.keys(world[c] ?? {})[0]]).find(([, id]) => id);
    const [col, id] = sel && world[sel.col]?.[sel.id] ? [sel.col, sel.id] : (first ?? [null, null]);
    const rule = col ? world[col][id] : null;
    const set = (v) => edit((d) => (d.world[col][id] = v));
    return (
        <div className="registry" data-testid="world-view">
            <aside>
                {SECTIONS.map(([c, label]) => (
                    <div key={c}>
                        <h3>{label}</h3>
                        {Object.keys(world[c] ?? {}).map((x) => (
                            <button
                                key={x}
                                className={c === col && x === id ? 'item on' : 'item'}
                                onClick={() => setSel({ col: c, id: x })}
                            >
                                {x}
                            </button>
                        ))}
                        <IdAdder
                            label={`new ${c} id`}
                            taken={Object.keys(world[c] ?? {})}
                            onAdd={(x) => {
                                edit((d) => ((d.world[c] ??= {})[x] = TEMPLATES[c](flag)));
                                setSel({ col: c, id: x });
                            }}
                        />
                    </div>
                ))}
            </aside>
            <section className="panel">
                {rule ? (
                    <>
                        <h3>
                            {col} / {id}
                        </h3>
                        <RuleForm col={col} id={id} rule={rule} set={set} />
                        <button
                            className="danger"
                            onClick={() => window.confirm(`Delete ${id}?`) && edit((d) => delete d.world[col][id])}
                        >
                            Delete {id}
                        </button>
                    </>
                ) : (
                    <p className="hint">
                        No world rules yet. A rule reads a story flag and changes the city: scars and cut-throughs,
                        compromised services, dispatch, gates and checkpoints. {meta.services?.length ?? 0} services can
                        be targeted.
                    </p>
                )}
            </section>
        </div>
    );
}

const ACTION_DEFAULT = {
    lift_bridge: { type: 'lift_bridge', bridge: 'nearest', durationSec: 45 },
    drop_clean_car: { type: 'drop_clean_car', model: 'blitz', lot: 'nearest' },
    clear_apb: { type: 'clear_apb' },
    bribe_dispatch: { type: 'bribe_dispatch', borough: 'all', freezeSec: 60, dropStars: 1 }
};

export function FavorsView() {
    const { draft, edit } = useStudio();
    const favors = draft.favors.favors;
    const ids = Object.keys(favors);
    const [sel, setSel] = useState(null);
    const id = sel && favors[sel] ? sel : ids[0];
    const f = favors[id];
    const flag = { type: 'flag', key: Object.keys(draft.flags.flags)[0] ?? '' };
    const set = (v) => edit((d) => (d.favors.favors[id] = v));
    return (
        <div className="registry" data-testid="favors-view">
            <aside>
                <h3>Rolodex favors</h3>
                {ids.map((x) => (
                    <button key={x} className={x === id ? 'item on' : 'item'} onClick={() => setSel(x)}>
                        {x}
                    </button>
                ))}
                <IdAdder
                    label="new favor id"
                    taken={ids}
                    onAdd={(x) => {
                        edit(
                            (d) =>
                                (d.favors.favors[x] = {
                                    title: 'New favor',
                                    contactId: Object.keys(d.npcs.npcs)[0] ?? '',
                                    description: '',
                                    unlockWhen: flag,
                                    cost: 500,
                                    cooldownSec: 120,
                                    action: ACTION_DEFAULT.clear_apb
                                })
                        );
                        setSel(x);
                    }}
                />
            </aside>
            <section className="panel">
                {f ? (
                    <IssueScope base={`/favors/favors/${id}`}>
                        <h3>{id}</h3>
                        <FieldsForm fields={cs.FAVOR_FIELDS} value={f} onChange={set} />
                        <Field label="action" wide>
                            <div className="loc">
                                <Select
                                    value={f.action?.type}
                                    onChange={(type) => set({ ...f, action: ACTION_DEFAULT[type] })}
                                    options={Object.keys(cs.FAVOR_ACTIONS)}
                                />
                                <JsonArea value={f.action} onChange={(action) => set({ ...f, action })} rows={4} />
                            </div>
                        </Field>
                        <Field label="phones" hint={cs.FAVOR_FIELDS.phones.hint} wide>
                            <JsonArea value={f.phones} onChange={(phones) => set({ ...f, phones })} />
                        </Field>
                        <Field label="onRevokedPassive" hint={cs.FAVOR_FIELDS.onRevokedPassive.hint} wide>
                            <JsonArea
                                value={f.onRevokedPassive}
                                onChange={(p) => set({ ...f, onRevokedPassive: p })}
                                rows={5}
                            />
                        </Field>
                        <button
                            className="danger"
                            onClick={() => window.confirm(`Delete ${id}?`) && edit((d) => delete d.favors.favors[id])}
                        >
                            Delete {id}
                        </button>
                    </IssueScope>
                ) : (
                    <p className="hint">
                        No favors yet. A favor appears on a payphone once its unlockWhen holds, and a betrayed contact
                        can turn on you (onRevokedPassive).
                    </p>
                )}
            </section>
        </div>
    );
}
