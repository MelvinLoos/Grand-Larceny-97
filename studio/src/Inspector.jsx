import { useState } from 'react';
import {
    MARKERS,
    MISSION_STATUS,
    MOODS,
    STEP_ARCHETYPES,
    STEP_COMMON_FIELDS,
    STEP_MODIFIERS,
    ENTITY_KINDS,
    PED_AI_MODES,
    PED_ROLES
} from '@game/sim/missions/schema.js';
import {
    Check,
    ConditionEditor,
    EffectsEditor,
    Field,
    FieldsForm,
    ScopedPanel,
    LocationEditor,
    NumInput,
    Select,
    TextInput,
    useRefs
} from './forms.jsx';
import { addNext, deleteStep, freshId, removeNext, renameStep, spawnHandles, stepIds } from './ops.js';
import { ENTRY_ID } from './graph.js';
import { liveBlockers, useStudio } from './store.jsx';
import { CutsceneEditor } from './CutsceneEditor.jsx';

const SKIP_COMMON = ['spawn', 'next', 'onFail', 'failIf', 'target'];

// ---- next / entry edge lists ---------------------------------------------------------------------------------------
function NextEditor({ value, onChange, targets, label }) {
    const flagKey = Object.keys(useStudio().draft.flags.flags)[0];
    const opts = targets.map((t) => ({ value: t, label: t }));
    if (value == null || typeof value === 'string') {
        return (
            <div>
                <Select value={value ?? ''} onChange={(v) => onChange(v ?? null)} options={opts} empty={`(${label})`} />
                {value && targets.some((t) => t !== value) && (
                    <button
                        className="mini"
                        onClick={() =>
                            onChange(
                                addNext(
                                    value,
                                    targets.find((t) => t !== value),
                                    flagKey
                                )
                            )
                        }
                    >
                        + conditional edge
                    </button>
                )}
            </div>
        );
    }
    return (
        <div className="list">
            {value.map((e, i) => (
                <div className="effect" key={i}>
                    <div className="row">
                        <Select
                            value={e.to}
                            onChange={(to) => onChange(value.map((x, j) => (j === i ? { ...x, to } : x)))}
                            options={opts}
                        />
                        <button className="mini" onClick={() => onChange(removeNext(value, i))} title="remove edge">
                            ✕
                        </button>
                    </div>
                    {i < value.length - 1 ? (
                        <ConditionEditor
                            value={e.when ?? { type: 'all', of: [] }}
                            onChange={(when) => onChange(value.map((x, j) => (j === i ? { ...x, when } : x)))}
                        />
                    ) : (
                        <span className="hint">default (no condition): taken when nothing above matches</span>
                    )}
                </div>
            ))}
            {targets.some((t) => !value.some((e) => e.to === t)) && (
                <button
                    className="mini"
                    onClick={() =>
                        onChange(
                            addNext(
                                value,
                                targets.find((t) => !value.some((e) => e.to === t)),
                                flagKey
                            )
                        )
                    }
                >
                    + edge
                </button>
            )}
        </div>
    );
}

// ---- spawns --------------------------------------------------------------------------------------------------------
function SpawnEditor({ value, onChange }) {
    const [name, setName] = useState('');
    const spawn = value ?? {};
    const set = (h, spec) => onChange({ ...spawn, [h]: spec });
    return (
        <div className="list">
            {Object.entries(spawn).map(([h, spec]) => (
                <div className="effect" key={h}>
                    <div className="row">
                        <b>{h}</b>
                        <button
                            className="mini"
                            onClick={() => {
                                const n = { ...spawn };
                                delete n[h];
                                onChange(Object.keys(n).length ? n : undefined);
                            }}
                        >
                            ✕
                        </button>
                    </div>
                    <Field label="entity">
                        <Select
                            value={spec.entity}
                            onChange={(entity) => set(h, { ...spec, entity })}
                            options={ENTITY_KINDS}
                        />
                    </Field>
                    <Field label="model" req hint={spec.entity === 'ped' ? "A ped's model is its role" : undefined}>
                        {spec.entity === 'ped' ? (
                            <Select
                                value={spec.model}
                                onChange={(model) => set(h, { ...spec, model })}
                                options={PED_ROLES}
                            />
                        ) : (
                            <TextInput value={spec.model} onChange={(model) => set(h, { ...spec, model })} />
                        )}
                    </Field>
                    <Field label="at" req wide>
                        <LocationEditor value={spec.at} onChange={(at) => set(h, { ...spec, at })} />
                    </Field>
                    <Field label="color">
                        <TextInput
                            value={spec.color}
                            onChange={(color) => set(h, { ...spec, color: color || undefined })}
                        />
                    </Field>
                    <Check
                        value={spec.towable}
                        onChange={(towable) => set(h, { ...spec, towable: towable || undefined })}
                        label="towable"
                    />
                    <Field label="angle" unit="rad">
                        <NumInput value={spec.angle} onChange={(angle) => set(h, { ...spec, angle })} />
                    </Field>
                    <Field
                        label="aiMode"
                        hint={spec.entity === 'ped' ? 'route needs a route (follow_npc gives it one)' : undefined}
                    >
                        {spec.entity === 'ped' ? (
                            <Select
                                value={spec.aiMode}
                                onChange={(aiMode) => set(h, { ...spec, aiMode })}
                                options={PED_AI_MODES}
                                empty="(default)"
                            />
                        ) : (
                            <TextInput
                                value={spec.aiMode}
                                onChange={(aiMode) => set(h, { ...spec, aiMode: aiMode || undefined })}
                            />
                        )}
                    </Field>
                </div>
            ))}
            <div className="row">
                <TextInput value={name} onChange={setName} placeholder="new handle, e.g. car" />
                <button
                    className="mini"
                    disabled={!name || name in spawn}
                    onClick={() => {
                        set(name, { entity: 'vehicle', model: '', at: { type: 'landmark', id: '' } });
                        setName('');
                    }}
                >
                    + spawn
                </button>
            </div>
        </div>
    );
}

// ---- mission -------------------------------------------------------------------------------------------------------
export function StatusToggle({ missionId }) {
    const { draft, meta, edit } = useStudio();
    const m = draft.missions[missionId];
    const blockers = liveBlockers(draft, meta, missionId);
    const live = m.status !== 'draft';
    return (
        <div className={`status ${live ? 'live' : 'draft'}`}>
            <div className="seg">
                {MISSION_STATUS.map((s) => (
                    <button
                        key={s}
                        className={m.status === s || (!m.status && s === 'live') ? 'on' : ''}
                        disabled={s === 'live' && !live && blockers.length > 0}
                        onClick={() => edit((d) => (d.missions[missionId].status = s))}
                    >
                        {s}
                    </button>
                ))}
            </div>
            {!live && blockers.length > 0 && (
                <div className="blockers">
                    <b>Cannot go live yet:</b>
                    <ul>
                        {blockers.map((b, i) => (
                            <li key={i}>
                                {b.message} <code>{b.path.replace(`/missions/${missionId}/`, '')}</code>
                            </li>
                        ))}
                    </ul>
                    <span className="hint">
                        The runtime does not implement these yet; keep the mission a draft and the game will not load
                        it.
                    </span>
                </div>
            )}
            {!live && blockers.length === 0 && (
                <span className="hint">Draft: the game ignores it. Nothing blocks going live.</span>
            )}
            {live && (
                <span className="hint">Live: the game loads this mission; unimplemented archetypes are rejected.</span>
            )}
        </div>
    );
}

function StartTrigger({ value, onChange, refs }) {
    const t = value ?? { type: 'payphone' };
    const set = (n) => onChange(n);
    return (
        <div className="list">
            <Select
                value={t.type}
                onChange={(type) =>
                    set(
                        type === 'payphone'
                            ? { type, at: { type: 'landmark', id: '' } }
                            : type === 'auto_chain'
                              ? { type, after: '' }
                              : { type, npcId: '' }
                    )
                }
                options={['payphone', 'auto_chain', 'npc']}
            />
            {t.type === 'payphone' && <LocationEditor value={t.at} onChange={(at) => set({ ...t, at })} />}
            {t.type === 'auto_chain' && (
                <Select
                    value={t.after}
                    onChange={(after) => set({ ...t, after })}
                    options={refs.missionIds}
                    empty="(after which mission?)"
                />
            )}
            {t.type === 'npc' && (
                <>
                    <Select
                        value={t.npcId}
                        onChange={(npcId) => set({ ...t, npcId })}
                        options={refs.npcIds}
                        empty="(which NPC?)"
                    />
                    <Check
                        value={!!t.at}
                        onChange={(on) =>
                            set(on ? { ...t, at: { type: 'landmark', id: '' } } : { type: t.type, npcId: t.npcId })
                        }
                        label="pin a location (else the NPC's defaultLocation)"
                    />
                    {t.at && <LocationEditor value={t.at} onChange={(at) => set({ ...t, at })} />}
                </>
            )}
        </div>
    );
}

export function MissionInspector({ missionId }) {
    const { draft, edit, setView, deleteMission } = useStudio();
    const m = draft.missions[missionId];
    const refs = useRefs(missionId);
    const upd = (fn) => edit((d) => fn(d.missions[missionId]));
    if (!m) return null;
    return (
        <ScopedPanel base={`/missions/${missionId}`}>
            <h3>{m.id}</h3>
            <StatusToggle missionId={missionId} />
            <Field label="title" req>
                <TextInput value={m.title} onChange={(v) => upd((x) => (x.title = v))} />
            </Field>
            <div className="row">
                <Field label="act">
                    <NumInput int min={1} value={m.act} onChange={(v) => upd((x) => (x.act = v))} />
                </Field>
                <Field label="borough">
                    <TextInput value={m.borough} onChange={(v) => upd((x) => (x.borough = v || null))} />
                </Field>
            </div>
            <Field label="giverId" req>
                <Select value={m.giverId} onChange={(v) => upd((x) => (x.giverId = v))} options={refs.npcIds} />
            </Field>
            <Field label="startTrigger" req wide>
                <StartTrigger value={m.startTrigger} refs={refs} onChange={(v) => upd((x) => (x.startTrigger = v))} />
            </Field>
            <Field label="unlockConditions" wide>
                <ConditionEditor value={m.unlockConditions} onChange={(v) => upd((x) => (x.unlockConditions = v))} />
            </Field>
            <div className="row">
                <Field label="briefing">
                    <Select
                        value={m.briefing}
                        onChange={(v) => upd((x) => (x.briefing = v ?? null))}
                        options={refs.dialogueKeys}
                        empty="(none)"
                    />
                </Field>
                <Field label="retryIntro">
                    <Select
                        value={m.retryIntro}
                        onChange={(v) => upd((x) => (x.retryIntro = v ?? null))}
                        options={refs.dialogueKeys}
                        empty="(none)"
                    />
                </Field>
            </div>
            <div className="row">
                <Field label="rewards.cash" unit="$">
                    <NumInput
                        min={0}
                        value={m.rewards?.cash}
                        onChange={(v) => upd((x) => ((x.rewards ??= {}).cash = v))}
                    />
                </Field>
                <Field label="rewards.score" unit="pts">
                    <NumInput
                        min={0}
                        value={m.rewards?.score}
                        onChange={(v) => upd((x) => ((x.rewards ??= {}).score = v))}
                    />
                </Field>
            </div>
            <Field label="rewards.effects" wide>
                <EffectsEditor
                    value={m.rewards?.effects ?? []}
                    onChange={(v) => upd((x) => ((x.rewards ??= {}).effects = v))}
                />
            </Field>
            <div className="row">
                <button onClick={() => setView({ mode: 'mission', missionId, tab: 'steps' })}>
                    Open steps & dialogues
                </button>
                <button
                    className="danger"
                    onClick={() =>
                        window.confirm(`Delete ${missionId} from disk? This cannot be undone.`) &&
                        deleteMission(missionId)
                    }
                >
                    Delete mission
                </button>
            </div>
        </ScopedPanel>
    );
}

// ---- steps ---------------------------------------------------------------------------------------------------------
export function StepInspector({ missionId, stepId }) {
    const { draft, edit, select } = useStudio();
    const m = draft.missions[missionId];
    const s = m?.steps.nodes[stepId];
    const [idDraft, setIdDraft] = useState(stepId);
    const refs = useRefs(missionId);
    if (!s) return null;
    const desc = STEP_ARCHETYPES[s.type];
    const upd = (fn) => edit((d) => fn(d.missions[missionId].steps.nodes[stepId], d.missions[missionId]));
    const setStep = (next) =>
        upd((cur) => {
            for (const k of Object.keys(cur)) delete cur[k];
            Object.assign(cur, next);
        });
    const changeType = (type) => {
        const allowed = new Set([
            'type',
            'next',
            'onFail',
            'ui',
            ...Object.keys(STEP_COMMON_FIELDS),
            ...Object.keys(STEP_MODIFIERS),
            ...Object.keys(STEP_ARCHETYPES[type].fields)
        ]);
        const next = { type };
        for (const [k, v] of Object.entries(s)) if (k !== 'type' && allowed.has(k)) next[k] = v;
        setStep(next);
    };
    const commitId = () => {
        if (idDraft === stepId) return;
        const ok = !m.steps.nodes[idDraft] && /^[A-Za-z_][A-Za-z0-9_.-]*$/.test(idDraft);
        if (!ok) return setIdDraft(stepId);
        edit((d) => renameStep(d.missions[missionId], stepId, idDraft));
        select({ kind: 'step', id: idDraft });
    };
    return (
        <ScopedPanel base={`/missions/${missionId}/steps/nodes/${stepId}`}>
            <h3>step</h3>
            <Field label="id" hint="Renaming rewrites every edge that points here">
                <input value={idDraft} onChange={(e) => setIdDraft(e.target.value)} onBlur={commitId} />
            </Field>
            <Field label="type" req>
                <Select
                    value={s.type}
                    onChange={changeType}
                    options={Object.entries(STEP_ARCHETYPES).map(([t, d]) => ({
                        value: t,
                        label: d.implemented ? t : `${t} (Phase 4)`
                    }))}
                />
            </Field>
            {!desc?.implemented && (
                <div className="blockers">
                    This archetype is not implemented in the runtime yet: only a draft mission may use it.
                </div>
            )}
            <FieldsForm fields={desc?.fields ?? {}} value={s} onChange={setStep} missionId={missionId} />
            {s.type === 'cutscene' && <CutsceneEditor missionId={missionId} step={s} upd={upd} />}
            <Field label="objective" hint="HUD line">
                <TextInput
                    value={s.objective}
                    onChange={(v) => upd((x) => (v ? (x.objective = v) : delete x.objective))}
                />
            </Field>
            <Field label="marker">
                <Select
                    value={s.marker}
                    onChange={(v) => upd((x) => (v ? (x.marker = v) : delete x.marker))}
                    options={MARKERS}
                    empty="(none)"
                />
            </Field>
            <Field label="target" hint="Entity handle the marker follows and the step evaluates">
                <Select
                    value={s.target}
                    onChange={(v) => upd((x) => (v ? (x.target = v) : delete x.target))}
                    options={refs.handles}
                    empty="(archetype default)"
                />
            </Field>
            <h4>modifiers</h4>
            <FieldsForm fields={STEP_MODIFIERS} value={s} onChange={setStep} missionId={missionId} />
            <Check
                value={s.failIf?.targetDestroyed}
                onChange={(on) => upd((x) => (on ? (x.failIf = { targetDestroyed: true }) : delete x.failIf))}
                label="fail if the target is destroyed"
            />
            <h4>spawns</h4>
            <SpawnEditor value={s.spawn} onChange={(v) => upd((x) => (v ? (x.spawn = v) : delete x.spawn))} />
            <Field label="onStart" wide>
                <EffectsEditor value={s.onStart ?? []} onChange={(v) => upd((x) => (x.onStart = v))} />
            </Field>
            <h4>routing</h4>
            <Field label="next" hint="First matching edge wins; (end) completes the mission" wide>
                <NextEditor
                    value={s.next}
                    onChange={(v) => upd((x) => (x.next = v))}
                    targets={stepIds(m).filter((t) => t !== stepId)}
                    label="end"
                />
            </Field>
            <Field label="onFail" hint="Only followed when the step is optional">
                <Select
                    value={s.onFail}
                    onChange={(v) => upd((x) => (x.onFail = v ?? null))}
                    options={stepIds(m).filter((t) => t !== stepId)}
                    empty="(next)"
                />
            </Field>
            <button
                className="danger"
                onClick={() => {
                    edit((d) => deleteStep(d.missions[missionId], stepId));
                    select(null);
                }}
            >
                Delete step
            </button>
        </ScopedPanel>
    );
}

export function EntryInspector({ missionId }) {
    const { draft, edit } = useStudio();
    const m = draft.missions[missionId];
    return (
        <div className="panel">
            <h3>ENTRY</h3>
            <p className="hint">
                Where the mission starts. A single step is prepared before the briefing; a conditional list is resolved
                after the briefing ends, so briefing choices (flags, mission_param) can pick the opening step.
            </p>
            <NextEditor
                value={m.steps.entry}
                onChange={(v) => edit((d) => (d.missions[missionId].steps.entry = v))}
                targets={stepIds(m)}
                label="no entry"
            />
        </div>
    );
}

export function EdgeInspector({ missionId, edge }) {
    const { draft, edit } = useStudio();
    const m = draft.missions[missionId];
    if (edge.edgeKind === 'fail')
        return (
            <div className="panel">
                <h3>on-fail edge</h3>
                <p className="hint">Followed when this optional step fails. Delete it to fall back to next.</p>
            </div>
        );
    const owner = edge.source === ENTRY_ID ? m.steps : m.steps.nodes[edge.source];
    const key = edge.source === ENTRY_ID ? 'entry' : 'next';
    const value = owner?.[key];
    return (
        <div className="panel">
            <h3>edge {edge.source === ENTRY_ID ? 'ENTRY' : edge.source}</h3>
            <NextEditor
                value={value}
                onChange={(v) =>
                    edit((d) => {
                        const o =
                            edge.source === ENTRY_ID
                                ? d.missions[missionId].steps
                                : d.missions[missionId].steps.nodes[edge.source];
                        o[key] = v;
                    })
                }
                targets={stepIds(m).filter((t) => t !== edge.source)}
                label="end"
            />
        </div>
    );
}

// ---- dialogues -----------------------------------------------------------------------------------------------------
export function DialogueInspector({ missionId, dkey }) {
    const { draft, edit } = useStudio();
    const d = draft.missions[missionId]?.dialogues?.[dkey];
    if (!d)
        return (
            <div className="panel">
                <p className="hint">Add a dialogue with “+ dialogue”.</p>
            </div>
        );
    const upd = (fn) => edit((x) => fn(x.missions[missionId].dialogues[dkey], x.missions[missionId]));
    const npc = Object.keys(draft.npcs.npcs)[0];
    return (
        <div className="panel">
            <h3>dialogue “{dkey}”</h3>
            <Field label="mode">
                <Select
                    value={d.mode ?? 'modal'}
                    onChange={(v) => upd((x) => (x.mode = v))}
                    options={['modal', 'comms']}
                />
            </Field>
            <Field label="entry">
                <Select
                    value={d.entry ?? Object.keys(d.nodes)[0]}
                    onChange={(v) => upd((x) => (x.entry = v))}
                    options={Object.keys(d.nodes)}
                />
            </Field>
            <button
                onClick={() =>
                    upd((x) => (x.nodes[freshId('node', x.nodes)] = { speaker: npc, mood: 'neutral', lines: ['…'] }))
                }
            >
                + node
            </button>
            <button
                className="danger"
                onClick={() =>
                    window.confirm(`Delete dialogue “${dkey}”?`) &&
                    edit((x) => {
                        const m = x.missions[missionId];
                        delete m.dialogues[dkey];
                        if (m.briefing === dkey) m.briefing = null;
                        if (m.retryIntro === dkey) m.retryIntro = null;
                    })
                }
            >
                Delete dialogue
            </button>
        </div>
    );
}

export function DialogueNodeInspector({ missionId, dkey, nodeId }) {
    const { draft, edit, select } = useStudio();
    const d = draft.missions[missionId]?.dialogues?.[dkey];
    const n = d?.nodes[nodeId];
    const refs = useRefs(missionId);
    if (!n) return null;
    const ids = Object.keys(d.nodes).filter((x) => x !== nodeId);
    const upd = (fn) =>
        edit((x) => fn(x.missions[missionId].dialogues[dkey].nodes[nodeId], x.missions[missionId].dialogues[dkey]));
    const setChoice = (i, patch) => upd((x) => (x.choices[i] = { ...x.choices[i], ...patch }));
    return (
        <ScopedPanel base={`/missions/${missionId}/dialogues/${dkey}/nodes/${nodeId}`}>
            <h3>node “{nodeId}”</h3>
            <div className="row">
                <Field label="speaker" req>
                    <Select value={n.speaker} onChange={(v) => upd((x) => (x.speaker = v))} options={refs.npcIds} />
                </Field>
                <Field label="mood">
                    <Select
                        value={n.mood}
                        onChange={(v) => upd((x) => (v ? (x.mood = v) : delete x.mood))}
                        options={MOODS}
                        empty="(none)"
                    />
                </Field>
            </div>
            <Field label="lines" hint="One line per row" wide>
                <textarea
                    rows={5}
                    value={(n.lines ?? []).join('\n')}
                    onChange={(e) => upd((x) => (x.lines = e.target.value.split('\n')))}
                />
            </Field>
            <h4>choices ({(n.choices ?? []).length}/4)</h4>
            {(n.choices ?? []).map((c, i) => (
                <div className="effect" key={i}>
                    <div className="row">
                        <Field label="id">
                            <TextInput value={c.id} onChange={(v) => setChoice(i, { id: v })} />
                        </Field>
                        <button className="mini" onClick={() => upd((x) => x.choices.splice(i, 1))}>
                            ✕
                        </button>
                    </div>
                    <Field label="label" req>
                        <TextInput value={c.label} onChange={(v) => setChoice(i, { label: v })} />
                    </Field>
                    <Field label="hint">
                        <TextInput value={c.hint} onChange={(v) => setChoice(i, { hint: v || undefined })} />
                    </Field>
                    <Field label="next">
                        <Select
                            value={c.next}
                            onChange={(v) => setChoice(i, { next: v })}
                            options={ids}
                            empty="(node default / end)"
                        />
                    </Field>
                    <Check
                        value={!!c.when}
                        onChange={(on) =>
                            upd((x) =>
                                on
                                    ? (x.choices[i].when = { type: 'time_window', startHour: 22, endHour: 4 })
                                    : delete x.choices[i].when
                            )
                        }
                        label="only show when…"
                    />
                    {c.when && <ConditionEditor value={c.when} onChange={(w) => setChoice(i, { when: w })} />}
                    <Field label="effects" wide>
                        <EffectsEditor value={c.effects ?? []} onChange={(v) => setChoice(i, { effects: v })} />
                    </Field>
                </div>
            ))}
            <button
                className="mini"
                disabled={(n.choices ?? []).length >= 4}
                onClick={() =>
                    upd((x) =>
                        (x.choices ??= []).push({
                            id: freshId('c', Object.fromEntries((x.choices ?? []).map((c) => [c.id, 1]))),
                            label: 'NEW CHOICE'
                        })
                    )
                }
            >
                + choice
            </button>
            <Field label="next" hint="Used when a choice has no target of its own">
                <Select
                    value={n.next}
                    onChange={(v) => upd((x) => (v ? (x.next = v) : delete x.next))}
                    options={ids}
                    empty="(end)"
                />
            </Field>
            <Field label="effects (on enter)" wide>
                <EffectsEditor
                    value={n.effects ?? []}
                    onChange={(v) => upd((x) => (v.length ? (x.effects = v) : delete x.effects))}
                />
            </Field>
            <Check
                value={n.completes}
                onChange={(on) => upd((x) => (on ? (x.completes = true) : delete x.completes))}
                label="completes (marks the briefing as seen)"
            />
            <div className="row">
                <button onClick={() => edit((x) => (x.missions[missionId].dialogues[dkey].entry = nodeId))}>
                    Set as entry
                </button>
                <button
                    className="danger"
                    onClick={() => {
                        edit((x) => {
                            const dd = x.missions[missionId].dialogues[dkey];
                            delete dd.nodes[nodeId];
                            for (const o of Object.values(dd.nodes)) {
                                if (o.next === nodeId) delete o.next;
                                for (const c of o.choices ?? []) if (c.next === nodeId) delete c.next;
                            }
                        });
                        select(null);
                    }}
                >
                    Delete node
                </button>
            </div>
        </ScopedPanel>
    );
}

export { spawnHandles };
