import { useState } from 'react';
import { Portrait } from './Portrait.jsx';
import { Check, ConditionEditor, Field, LocationEditor, NumInput, Select, TextInput } from './forms.jsx';
import { useStudio } from './store.jsx';
import { MOODS } from '@game/sim/missions/schema.js';

// --- REGISTRY EDITORS: npcs.json, flags.json, factions.json ---
// Each is a list on the left and a form on the right, writing straight into the same draft the graph editors use.

const ID = /^[a-z0-9][a-z0-9._-]*$/;

export function IdAdder({ label, taken, onAdd }) {
    const [v, setV] = useState('');
    const bad = !!v && (!ID.test(v) || taken.includes(v));
    return (
        <div className="row adder">
            <input
                value={v}
                onChange={(e) => setV(e.target.value)}
                placeholder={label}
                className={bad ? 'bad' : ''}
                aria-label={label}
            />
            <button
                className="mini"
                disabled={!v || bad}
                onClick={() => {
                    onAdd(v);
                    setV('');
                }}
            >
                + add
            </button>
        </div>
    );
}

/** Where a registry entry is still referenced (so a delete is an informed one). */
function usages(draft, kind, id) {
    const hits = [];
    const s = JSON.stringify;
    for (const m of Object.values(draft.missions)) if (s(m).includes(`"${id}"`)) hits.push(m.id);
    if (kind === 'faction')
        for (const [nid, n] of Object.entries(draft.npcs.npcs)) if (n.faction === id) hits.push(`npc:${nid}`);
    return hits;
}

export function NpcsView() {
    const { draft, edit, meta, select, selection } = useStudio();
    const ids = Object.keys(draft.npcs.npcs);
    const id = selection?.kind === 'npc' && draft.npcs.npcs[selection.id] ? selection.id : ids[0];
    const n = draft.npcs.npcs[id];
    const upd = (fn) => edit((d) => fn(d.npcs.npcs[id]));
    const art = n && meta.portraitKeys[n.portrait ?? id];
    return (
        <div className="registry">
            <aside>
                <h3>NPCs</h3>
                {ids.map((x) => (
                    <button
                        key={x}
                        className={x === id ? 'item on' : 'item'}
                        onClick={() => select({ kind: 'npc', id: x })}
                    >
                        <i style={{ background: draft.npcs.npcs[x].color }} /> {x}
                    </button>
                ))}
                <IdAdder
                    label="new npc id"
                    taken={ids}
                    onAdd={(x) => {
                        edit(
                            (d) =>
                                (d.npcs.npcs[x] = {
                                    name: x.toUpperCase(),
                                    role: '',
                                    color: '#ffffff',
                                    faction: null,
                                    portrait: null,
                                    moods: [...MOODS],
                                    voice: null,
                                    defaultLocation: null,
                                    schedule: []
                                })
                        );
                        select({ kind: 'npc', id: x });
                    }}
                />
            </aside>
            {n && (
                <section className="panel">
                    <h3>{id}</h3>
                    <div className="row">
                        <Field label="name" req>
                            <TextInput value={n.name} onChange={(v) => upd((x) => (x.name = v))} />
                        </Field>
                        <Field label="role">
                            <TextInput value={n.role} onChange={(v) => upd((x) => (x.role = v))} />
                        </Field>
                    </div>
                    <div className="row">
                        <Field label="color">
                            <input
                                type="color"
                                value={n.color ?? '#ffffff'}
                                onChange={(e) => upd((x) => (x.color = e.target.value))}
                            />
                        </Field>
                        <Field label="faction">
                            <Select
                                value={n.faction}
                                onChange={(v) => upd((x) => (x.faction = v ?? null))}
                                options={Object.keys(draft.factions.factions)}
                                empty="(none)"
                            />
                        </Field>
                    </div>
                    <Field
                        label="portrait"
                        hint={
                            art
                                ? `art on disk for moods: ${art.join(', ')}`
                                : 'no PNG art for this key: the procedural bust is drawn'
                        }
                    >
                        <Select
                            value={n.portrait}
                            onChange={(v) => upd((x) => (x.portrait = v ?? null))}
                            options={Object.keys(meta.portraitKeys)}
                            empty={`(use id “${id}”)`}
                        />
                    </Field>
                    <div className="portrait-pick" data-testid="portrait-picker">
                        <button
                            type="button"
                            className={!n.portrait ? 'on' : ''}
                            title={`Use the id “${id}” (procedural bust unless art exists for it)`}
                            onClick={() => upd((x) => (x.portrait = null))}
                        >
                            <Portrait npc={{ ...n, id, portrait: null }} mood="neutral" size={56} />
                            <span>default</span>
                        </button>
                        {Object.keys(meta.portraitKeys).map((k) => (
                            <button
                                type="button"
                                key={k}
                                className={n.portrait === k ? 'on' : ''}
                                onClick={() => upd((x) => (x.portrait = k))}
                            >
                                <Portrait npc={{ ...n, id, portrait: k }} mood="neutral" size={56} />
                                <span>{k}</span>
                            </button>
                        ))}
                    </div>
                    <div className="portrait-moods">
                        {MOODS.map((m) => (
                            <figure key={m}>
                                <Portrait npc={{ ...n, id }} mood={m} size={64} />
                                <figcaption>{m}</figcaption>
                            </figure>
                        ))}
                    </div>
                    <Field label="moods" wide>
                        <div className="row">
                            {MOODS.map((m) => (
                                <Check
                                    key={m}
                                    value={(n.moods ?? []).includes(m)}
                                    label={m}
                                    onChange={(on) =>
                                        upd(
                                            (x) =>
                                                (x.moods = MOODS.filter((k) =>
                                                    k === m ? on : (x.moods ?? []).includes(k)
                                                ))
                                        )
                                    }
                                />
                            ))}
                        </div>
                    </Field>
                    <h4>voice</h4>
                    {n.voice ? (
                        <div className="row wrap">
                            {['f0', 'f1', 'gain', 'every', 'rate'].map((k) => (
                                <Field
                                    key={k}
                                    label={k}
                                    unit={k === 'f0' || k === 'f1' ? 'Hz' : k === 'every' ? 'chars' : undefined}
                                >
                                    <NumInput value={n.voice[k]} onChange={(v) => upd((x) => (x.voice[k] = v))} />
                                </Field>
                            ))}
                            {[0, 1].map((i) => (
                                <Field key={i} label={`vowel ${i + 1}`} unit="Hz">
                                    <NumInput
                                        value={n.voice.vowel?.[i]}
                                        onChange={(v) => upd((x) => ((x.voice.vowel ??= [0, 0])[i] = v))}
                                    />
                                </Field>
                            ))}
                        </div>
                    ) : (
                        <p className="hint">No voice defined (the dialogue blips use a default).</p>
                    )}
                    <h4>defaultLocation</h4>
                    <Check
                        value={!!n.defaultLocation}
                        label="has a default location"
                        onChange={(on) =>
                            upd((x) => (x.defaultLocation = on ? { type: 'landmark', id: meta.spotIds[0] } : null))
                        }
                    />
                    {n.defaultLocation && (
                        <LocationEditor
                            value={n.defaultLocation}
                            onChange={(v) => upd((x) => (x.defaultLocation = v))}
                        />
                    )}
                    <h4>schedule</h4>
                    <p className="hint">
                        Daily; hours 0-23, start &gt; end wraps midnight. The first entry whose hours AND story
                        condition hold wins; an entry with a condition is a story branch (the club burned down, the
                        faction won).
                    </p>
                    {(n.schedule ?? []).map((s, i) => (
                        <div className="effect" key={i}>
                            <div className="row">
                                <Field label="startHour" unit="h">
                                    <NumInput
                                        int
                                        min={0}
                                        max={23}
                                        value={s.startHour}
                                        onChange={(v) => upd((x) => (x.schedule[i].startHour = v))}
                                    />
                                </Field>
                                <Field label="endHour" unit="h">
                                    <NumInput
                                        int
                                        min={0}
                                        max={23}
                                        value={s.endHour}
                                        onChange={(v) => upd((x) => (x.schedule[i].endHour = v))}
                                    />
                                </Field>
                                <Field label="activity">
                                    <TextInput
                                        value={s.activity}
                                        onChange={(v) => upd((x) => (x.schedule[i].activity = v))}
                                    />
                                </Field>
                                <button className="mini" onClick={() => upd((x) => x.schedule.splice(i, 1))}>
                                    ✕
                                </button>
                            </div>
                            <LocationEditor
                                value={s.location}
                                onChange={(v) => upd((x) => (x.schedule[i].location = v))}
                            />
                            {s.when ? (
                                <Field label="when" hint="story branch: only while this holds" wide>
                                    <ConditionEditor
                                        value={s.when}
                                        onChange={(v) => upd((x) => (x.schedule[i].when = v))}
                                        onRemove={() => upd((x) => delete x.schedule[i].when)}
                                    />
                                </Field>
                            ) : (
                                <button
                                    className="mini"
                                    data-testid="add-when"
                                    onClick={() =>
                                        upd(
                                            (x) =>
                                                (x.schedule[i].when = {
                                                    type: 'flag',
                                                    key: Object.keys(draft.flags.flags)[0] ?? ''
                                                })
                                        )
                                    }
                                >
                                    + story condition
                                </button>
                            )}
                        </div>
                    ))}
                    <button
                        className="mini"
                        onClick={() =>
                            upd((x) =>
                                (x.schedule ??= []).push({
                                    startHour: 9,
                                    endHour: 21,
                                    location: n.defaultLocation ?? { type: 'landmark', id: meta.spotIds[0] },
                                    activity: 'work'
                                })
                            )
                        }
                    >
                        + schedule entry
                    </button>
                    <button
                        className="danger"
                        onClick={() => {
                            const u = usages(draft, 'npc', id);
                            const msg = u.length
                                ? `${id} is referenced by ${u.join(', ')}. Delete anyway? (validation will flag them)`
                                : `Delete ${id}?`;
                            if (window.confirm(msg)) edit((d) => delete d.npcs.npcs[id]);
                        }}
                    >
                        Delete NPC
                    </button>
                </section>
            )}
        </div>
    );
}

export function FlagsView() {
    const { draft, edit } = useStudio();
    const flags = draft.flags.flags;
    return (
        <div className="registry single">
            <section className="panel">
                <h3>Story flags</h3>
                <p className="hint">
                    The registry every `flag` condition and `set_flag` effect is checked against. A typo in a flag key
                    is a validation error.
                </p>
                <table>
                    <thead>
                        <tr>
                            <th>key</th>
                            <th>type</th>
                            <th>default</th>
                            <th>description</th>
                            <th>used in</th>
                            <th />
                        </tr>
                    </thead>
                    <tbody>
                        {Object.entries(flags).map(([k, f]) => (
                            <tr key={k}>
                                <td>
                                    <code>{k}</code>
                                </td>
                                <td>{f.type}</td>
                                <td>
                                    <NumInput
                                        value={f.default}
                                        onChange={(v) => edit((d) => (d.flags.flags[k].default = v))}
                                    />
                                </td>
                                <td>
                                    <TextInput
                                        value={f.description}
                                        onChange={(v) => edit((d) => (d.flags.flags[k].description = v))}
                                    />
                                </td>
                                <td>{usages(draft, 'flag', k).join(', ') || '—'}</td>
                                <td>
                                    <button
                                        className="mini"
                                        onClick={() => {
                                            if (window.confirm(`Delete flag ${k}?`))
                                                edit((d) => delete d.flags.flags[k]);
                                        }}
                                    >
                                        ✕
                                    </button>
                                </td>
                            </tr>
                        ))}
                    </tbody>
                </table>
                <FlagAdder
                    taken={Object.keys(flags)}
                    onAdd={(k) => edit((d) => (d.flags.flags[k] = { type: 'number', default: 0, description: '' }))}
                />
            </section>
        </div>
    );
}

function FlagAdder({ taken, onAdd }) {
    const [v, setV] = useState('');
    const bad = !!v && (taken.includes(v) || !/^[a-zA-Z][\w.:-]*$/.test(v));
    return (
        <div className="row adder">
            <input
                value={v}
                onChange={(e) => setV(e.target.value)}
                placeholder="new flag key, e.g. faction.gulls"
                aria-label="new flag key"
                className={bad ? 'bad' : ''}
            />
            <button
                className="mini"
                disabled={!v || bad}
                onClick={() => {
                    onAdd(v);
                    setV('');
                }}
            >
                + add flag
            </button>
        </div>
    );
}

export function FactionsView() {
    const { draft, edit } = useStudio();
    const factions = draft.factions.factions;
    return (
        <div className="registry single">
            <section className="panel">
                <h3>Factions</h3>
                <table>
                    <thead>
                        <tr>
                            <th>id</th>
                            <th>name</th>
                            <th>color</th>
                            <th>used by</th>
                            <th />
                        </tr>
                    </thead>
                    <tbody>
                        {Object.entries(factions).map(([k, f]) => (
                            <tr key={k}>
                                <td>
                                    <code>{k}</code>
                                </td>
                                <td>
                                    <TextInput
                                        value={f.name}
                                        onChange={(v) => edit((d) => (d.factions.factions[k].name = v))}
                                    />
                                </td>
                                <td>
                                    <input
                                        type="color"
                                        value={f.color ?? '#ffffff'}
                                        onChange={(e) => edit((d) => (d.factions.factions[k].color = e.target.value))}
                                    />
                                </td>
                                <td>{usages(draft, 'faction', k).join(', ') || '—'}</td>
                                <td>
                                    <button
                                        className="mini"
                                        onClick={() => {
                                            if (window.confirm(`Delete faction ${k}?`))
                                                edit((d) => delete d.factions.factions[k]);
                                        }}
                                    >
                                        ✕
                                    </button>
                                </td>
                            </tr>
                        ))}
                    </tbody>
                </table>
                <IdAdder
                    label="new faction id"
                    taken={Object.keys(factions)}
                    onAdd={(k) => edit((d) => (d.factions.factions[k] = { name: k.toUpperCase(), color: '#888888' }))}
                />
            </section>
        </div>
    );
}
