import { useEffect, useMemo, useState } from 'react';
import { STEP_ARCHETYPES } from '@game/sim/missions/schema.js';
import { Flow } from './Canvas.jsx';
import {
    DialogueInspector,
    DialogueNodeInspector,
    EdgeInspector,
    EntryInspector,
    MissionInspector,
    StepInspector
} from './Inspector.jsx';
import { FactionsView, FlagsView, NpcsView } from './Registries.jsx';
import { FavorsView, WorldView } from './World.jsx';
import { ENTRY_ID, dialogueGraph, macroGraph, stepGraph } from './graph.js';
import { addNext, addRequirement, freshId, removeNext, removeRequirement } from './ops.js';
import { MapPanel } from './MapPanel.jsx';
import { useStudio } from './store.jsx';
import { useUi } from './ui.jsx';

// ---- jump from a validator JSON pointer to the thing it points at ---------------------------------------------------
function useJump() {
    const { setView, select } = useStudio();
    return (path) => {
        const p = path
            .split('/')
            .slice(1)
            .map((x) => x.replace(/~1/g, '/').replace(/~0/g, '~'));
        if (p[0] === 'missions') {
            const id = p[1];
            if (p[2] === 'steps' && p[3] === 'nodes') {
                setView({ mode: 'mission', missionId: id, tab: 'steps' });
                select({ kind: 'step', id: p[4] });
            } else if (p[2] === 'steps') {
                setView({ mode: 'mission', missionId: id, tab: 'steps' });
                select({ kind: 'entry' });
            } else if (p[2] === 'dialogues') {
                setView({ mode: 'mission', missionId: id, tab: 'dialogues', dialogueKey: p[3] });
                if (p[4] === 'nodes') select({ kind: 'dnode', id: p[5] });
            } else {
                setView({ mode: 'macro', missionId: null });
                select({ kind: 'mission', id });
            }
        } else if (['npcs', 'flags', 'factions'].includes(p[0])) {
            setView({ mode: p[0] });
            if (p[0] === 'npcs' && p[2]) select({ kind: 'npc', id: p[2] });
        }
    };
}

// ---- macro view -----------------------------------------------------------------------------------------------------
function MacroView() {
    const { draft, issues, view, edit, select, selection, setView } = useStudio();
    const g = useMemo(() => macroGraph(draft, issues, view.group), [draft, issues, view.group]);
    const [note, setNote] = useState('');
    return (
        <div className="canvas">
            <Flow
                nodes={g.nodes}
                edges={g.edges}
                selectedId={selection?.kind === 'mission' ? selection.id : null}
                onNodeClick={(n) => n.type === 'mission' && select({ kind: 'mission', id: n.id })}
                onPaneClick={() => select(null)}
                onNodeDoubleClick={(n) =>
                    n.type === 'mission' && setView({ mode: 'mission', missionId: n.id, tab: 'steps' })
                }
                onNodeDragStop={(n) =>
                    view.group === 'none' &&
                    n.type === 'mission' &&
                    edit((d) => (d.missions[n.id].ui = { x: Math.round(n.position.x), y: Math.round(n.position.y) }))
                }
                onConnect={(c) => c.source !== c.target && edit((d) => addRequirement(d.missions[c.target], c.source))}
                onEdgesDelete={(es) => {
                    const blocked = es.filter((e) => e.data.kind === 'chain' || e.data.kind === 'excl');
                    if (blocked.length)
                        setNote(
                            'Auto-chain and exclusion edges come from the start trigger / flags: edit them in the inspector.'
                        );
                    const rm = es.filter((e) => e.data.kind === 'req' || e.data.kind === 'any');
                    if (rm.length) edit((d) => rm.forEach((e) => removeRequirement(d.missions[e.target], e.source)));
                }}
            />
            <div className="overlay">
                Double-click a mission to edit its steps and dialogues · drag a handle to add an unlock requirement ·
                select an edge + Backspace removes it{note && <b> · {note}</b>}
            </div>
        </div>
    );
}

// ---- mission view ---------------------------------------------------------------------------------------------------
const defaultStep = (type) => {
    const s = { type, objective: '', next: null };
    for (const [k, f] of Object.entries(STEP_ARCHETYPES[type].fields)) {
        if (f.default !== undefined)
            s[k] = structuredClone(f.default); // e.g. a cutscene's durationSec / camera / beats
        else if (f.kind === 'loc' && f.req) s[k] = { type: 'tile', tx: 48, ty: 48 };
        else if (f.kind === 'dialogueKey' && f.req) s[k] = '';
        else if (f.kind === 'str' && f.req) s[k] = '';
        else if (f.kind === 'int' && f.req) s[k] = f.min ?? 1;
        else if (f.kind === 'num' && f.req) s[k] = 0;
        else if (f.kind === 'hour' && f.req) s[k] = 0;
    }
    return s;
};

function StepsCanvas({ missionId }) {
    const { draft, issues, edit, select, selection } = useStudio();
    const m = draft.missions[missionId];
    const g = useMemo(() => stepGraph(m, issues), [m, issues]);
    const [type, setType] = useState('go_to');
    const selId = selection?.kind === 'step' ? selection.id : selection?.kind === 'entry' ? ENTRY_ID : null;
    return (
        <div className="canvas">
            <div className="toolbar2">
                <select value={type} onChange={(e) => setType(e.target.value)} aria-label="new step type">
                    {Object.entries(STEP_ARCHETYPES).map(([t, d]) => (
                        <option key={t} value={t}>
                            {d.implemented ? t : `${t} (Phase 4)`}
                        </option>
                    ))}
                </select>
                <button
                    onClick={() => {
                        const id = freshId('step', m.steps.nodes);
                        edit((d) => {
                            const mm = d.missions[missionId];
                            mm.steps.nodes[id] = defaultStep(type);
                            if (!mm.steps.entry) mm.steps.entry = id;
                        });
                        select({ kind: 'step', id });
                    }}
                >
                    + step
                </button>
            </div>
            <Flow
                nodes={g.nodes}
                edges={g.edges}
                selectedId={selId}
                selectedEdge={selection?.kind === 'edge' ? selection.id : null}
                onNodeClick={(n) => select(n.id === ENTRY_ID ? { kind: 'entry' } : { kind: 'step', id: n.id })}
                onEdgeClick={(e) => select({ kind: 'edge', id: e.id, edgeKind: e.data.kind, source: e.data.source })}
                onPaneClick={() => select(null)}
                onNodeDragStop={(n) =>
                    edit((d) => {
                        const ui = { x: Math.round(n.position.x), y: Math.round(n.position.y) };
                        if (n.id === ENTRY_ID) d.missions[missionId].steps.ui = ui;
                        else d.missions[missionId].steps.nodes[n.id].ui = ui;
                    })
                }
                onConnect={(c) => {
                    if (c.source === c.target) return;
                    const flagKey = Object.keys(draft.flags.flags)[0];
                    edit((d) => {
                        const mm = d.missions[missionId];
                        if (c.source === ENTRY_ID) mm.steps.entry = addNext(mm.steps.entry, c.target, flagKey);
                        else if (c.sourceHandle === 'fail') {
                            mm.steps.nodes[c.source].onFail = c.target;
                            mm.steps.nodes[c.source].optional = true;
                        } else
                            mm.steps.nodes[c.source].next = addNext(mm.steps.nodes[c.source].next, c.target, flagKey);
                    });
                }}
                onEdgesDelete={(es) =>
                    edit((d) => {
                        const mm = d.missions[missionId];
                        // delete high indexes first so earlier indexes stay valid
                        for (const e of [...es].sort((a, b) => b.data.index - a.data.index)) {
                            const { kind, source, index } = e.data;
                            if (kind === 'fail') mm.steps.nodes[source].onFail = null;
                            else if (kind === 'entry') mm.steps.entry = removeNext(mm.steps.entry, index);
                            else mm.steps.nodes[source].next = removeNext(mm.steps.nodes[source].next, index);
                        }
                    })
                }
            />
            <div className="overlay">
                Drag from ENTRY or a step's right handle to a step to route; the bottom handle is the on-fail edge
                (makes the step optional) · a step with no outgoing edge completes the mission
            </div>
        </div>
    );
}

function DialoguesCanvas({ missionId }) {
    const { draft, issues, edit, select, selection, view, setView } = useStudio();
    const m = draft.missions[missionId];
    const keys = Object.keys(m.dialogues ?? {});
    const key = keys.includes(view.dialogueKey) ? view.dialogueKey : keys[0];
    const g = useMemo(
        () => (key ? dialogueGraph(m, key, draft, issues) : { nodes: [], edges: [] }),
        [m, key, draft, issues]
    );
    const [name, setName] = useState('');
    const npc = Object.keys(draft.npcs.npcs)[0];
    return (
        <div className="canvas">
            <div className="toolbar2">
                {keys.map((k) => (
                    <button
                        key={k}
                        className={k === key ? 'tab on' : 'tab'}
                        onClick={() => {
                            setView({ dialogueKey: k });
                            select(null);
                        }}
                    >
                        {k}
                    </button>
                ))}
                <input
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="new dialogue key"
                    aria-label="new dialogue key"
                />
                <button
                    disabled={!name || keys.includes(name) || !/^[A-Za-z_][\w.-]*$/.test(name)}
                    onClick={() => {
                        edit(
                            (d) =>
                                ((d.missions[missionId].dialogues ??= {})[name] = {
                                    mode: 'modal',
                                    entry: 'open',
                                    nodes: { open: { speaker: npc, mood: 'neutral', lines: ['…'], completes: true } }
                                })
                        );
                        setView({ dialogueKey: name });
                        setName('');
                    }}
                >
                    + dialogue
                </button>
            </div>
            {key ? (
                <Flow
                    nodes={g.nodes}
                    edges={g.edges}
                    selectedId={selection?.kind === 'dnode' ? selection.id : null}
                    onNodeClick={(n) => select({ kind: 'dnode', id: n.id })}
                    onPaneClick={() => select(null)}
                    onNodeDragStop={(n) =>
                        edit(
                            (d) =>
                                (d.missions[missionId].dialogues[key].nodes[n.id].ui = {
                                    x: Math.round(n.position.x),
                                    y: Math.round(n.position.y)
                                })
                        )
                    }
                    onConnect={(c) =>
                        edit((d) => {
                            const node = d.missions[missionId].dialogues[key].nodes[c.source];
                            if (c.sourceHandle?.startsWith('c:')) {
                                const ch = node.choices.find((x) => `c:${x.id}` === c.sourceHandle);
                                if (ch) ch.next = c.target;
                            } else node.next = c.target;
                        })
                    }
                    onEdgesDelete={(es) =>
                        edit((d) => {
                            for (const e of es) {
                                const node = d.missions[missionId].dialogues[key].nodes[e.data.source];
                                if (e.data.kind === 'choice')
                                    delete node.choices.find((x) => x.id === e.data.choice).next;
                                else delete node.next;
                            }
                        })
                    }
                />
            ) : (
                <p className="empty">This mission has no dialogues yet.</p>
            )}
        </div>
    );
}

function MissionView() {
    const { view, setView, draft, select } = useStudio();
    const m = draft.missions[view.missionId];
    if (!m) return null;
    return (
        <div className="mission-view">
            <div className="crumbs">
                <button
                    onClick={() => {
                        setView({ mode: 'macro', missionId: null });
                        select({ kind: 'mission', id: m.id });
                    }}
                >
                    ← campaign
                </button>
                <b>{m.title}</b> <code>{m.id}</code>{' '}
                <span className={`chip ${m.status === 'draft' ? 'draft' : 'live'}`}>{m.status ?? 'live'}</span>
                {['steps', 'dialogues'].map((t) => (
                    <button key={t} className={view.tab === t ? 'tab on' : 'tab'} onClick={() => setView({ tab: t })}>
                        {t}
                    </button>
                ))}
            </div>
            {view.tab === 'steps' ? <StepsCanvas missionId={m.id} /> : <DialoguesCanvas missionId={m.id} />}
        </div>
    );
}

// ---- right panel + problems -----------------------------------------------------------------------------------------
function RightPanel() {
    const { view, selection, draft } = useStudio();
    const id = view.missionId;
    const dkey = view.dialogueKey ?? Object.keys(draft.missions[id]?.dialogues ?? {})[0];
    if (view.mode === 'macro')
        return selection?.kind === 'mission' ? (
            <MissionInspector missionId={selection.id} />
        ) : (
            <div className="panel">
                <p className="hint">Select a mission to inspect it. Use “+ Mission” to author a new draft.</p>
            </div>
        );
    if (view.mode !== 'mission') return null;
    if (view.tab === 'steps') {
        if (selection?.kind === 'step')
            return <StepInspector key={`${id}/${selection.id}`} missionId={id} stepId={selection.id} />;
        if (selection?.kind === 'entry') return <EntryInspector missionId={id} />;
        if (selection?.kind === 'edge') return <EdgeInspector missionId={id} edge={selection} />;
        return <MissionInspector missionId={id} />;
    }
    if (selection?.kind === 'dnode')
        return (
            <DialogueNodeInspector
                key={`${id}/${view.dialogueKey}/${selection.id}`}
                missionId={id}
                dkey={dkey}
                nodeId={selection.id}
            />
        );
    return <DialogueInspector missionId={id} dkey={dkey} />;
}

function Problems() {
    const { issues, saveIssues, message } = useStudio();
    const jump = useJump();
    const [open, setOpen] = useState(true);
    const sorted = [...issues].sort((a, b) => (a.severity === b.severity ? 0 : a.severity === 'error' ? -1 : 1));
    const errors = issues.filter((i) => i.severity === 'error').length;
    return (
        <footer className={`problems${open ? '' : ' closed'}`}>
            <div className="problems-head" onClick={() => setOpen(!open)}>
                <b>Problems</b>
                <span className={`badge ${errors ? 'err' : 'ok'}`} data-testid="error-count">
                    {errors}
                </span>
                <span className="badge warn">{issues.length - errors}</span>
                <span className="msg" data-testid="message">
                    {message}
                </span>
            </div>
            {open && (
                <ul>
                    {saveIssues.map((i, k) => (
                        <li key={`s${k}`} className="err">
                            <b>save rejected</b> {i.message} <code>{i.path}</code>
                        </li>
                    ))}
                    {sorted.map((i, k) => (
                        <li key={k} className={i.severity === 'error' ? 'err' : 'warn'} onClick={() => jump(i.path)}>
                            <b>{i.code}</b> {i.message} <code>{i.path}</code>
                        </li>
                    ))}
                    {!issues.length && (
                        <li className="ok">
                            No problems: this is exactly what `npm run missions:graph:check` would report.
                        </li>
                    )}
                </ul>
            )}
        </footer>
    );
}

/** Files that changed on disk (an agent over MCP, an editor) while this tab holds unsaved edits to them. */
function ExternalChanges() {
    const { externalChanges, loadTheirs, dismissExternal } = useStudio();
    const keys = Object.keys(externalChanges);
    if (!keys.length) return null;
    return (
        <div className="external" data-testid="external-change" role="status">
            {keys.map((key) => (
                <div className="row" key={key}>
                    <span>
                        <b>{key.replace(/^m:/, '')}</b> {externalChanges[key] === null ? 'was deleted' : 'changed'} on
                        disk, and you have unsaved edits to it.
                    </span>
                    <span className="spacer" />
                    <button onClick={() => loadTheirs(key)}>Load theirs (discard my edits)</button>
                    <button onClick={() => dismissExternal(key)}>Keep mine</button>
                </div>
            ))}
        </div>
    );
}

function ConflictDialog() {
    const { conflict, resolveConflict } = useStudio();
    if (!conflict) return null;
    return (
        <div className="modal" role="dialog" aria-label="conflict">
            <div className="modal-box">
                <h3>{conflict.key} changed on disk</h3>
                <p>
                    Someone (probably your editor) changed this file after the Studio loaded it. Saving now would
                    overwrite that change.
                </p>
                <div className="row">
                    <button onClick={() => resolveConflict('reload')}>
                        Reload from disk (discard my edits to this file)
                    </button>
                    <button className="danger" onClick={() => resolveConflict('overwrite')}>
                        Overwrite the disk copy
                    </button>
                </div>
            </div>
        </div>
    );
}

function NewMission() {
    const { createMission, draft } = useStudio();
    const [open, setOpen] = useState(false);
    const [id, setId] = useState('');
    const bad = !!id && (!/^[a-z0-9][a-z0-9._-]*$/.test(id) || id.includes('..') || draft.missions[id]);
    if (!open) return <button onClick={() => setOpen(true)}>+ Mission</button>;
    return (
        <span className="row">
            <input
                autoFocus
                value={id}
                onChange={(e) => setId(e.target.value)}
                placeholder="act1.new_job"
                aria-label="new mission id"
                className={bad ? 'bad' : ''}
            />
            <button
                disabled={!id || bad}
                onClick={() => {
                    createMission(id);
                    setId('');
                    setOpen(false);
                }}
            >
                Create draft
            </button>
            <button onClick={() => setOpen(false)}>✕</button>
        </span>
    );
}

function MapToggle() {
    const ui = useUi();
    return (
        <button
            className={ui.mapOpen ? 'tab on' : 'tab'}
            data-testid="map-toggle"
            onClick={() => ui.setMapOpen(!ui.mapOpen)}
        >
            Map
        </button>
    );
}

// Simulate Flags: pick a story state (flags set, missions done) and the map previews what the world rules do with it.
function SimPicker() {
    const ui = useUi();
    const { draft } = useStudio();
    const [open, setOpen] = useState(false);
    const { sim } = ui;
    const flags = Object.keys(draft.flags.flags);
    const missions = Object.keys(draft.missions);
    const toggleFlag = (k, on) => ui.setSim({ ...sim, flags: { ...sim.flags, [k]: on ? 1 : 0 } });
    const toggleDone = (id, on) =>
        ui.setSim({ ...sim, completed: on ? [...sim.completed, id] : sim.completed.filter((x) => x !== id) });
    return (
        <span className="scrub" data-testid="sim-picker">
            <label>
                <input
                    type="checkbox"
                    data-testid="sim-on"
                    checked={sim.on}
                    onChange={(e) => ui.setSim({ ...sim, on: e.target.checked })}
                />{' '}
                simulate flags
            </label>
            <button className="mini" onClick={() => setOpen(!open)} aria-expanded={open}>
                {open ? 'hide' : 'pick'}
            </button>
            {open && (
                <div className="simpop" data-testid="sim-pop">
                    <b>flags</b>
                    {flags.map((k) => (
                        <label key={k} className="check">
                            <input
                                type="checkbox"
                                checked={!!sim.flags[k]}
                                onChange={(e) => toggleFlag(k, e.target.checked)}
                            />{' '}
                            {k}
                        </label>
                    ))}
                    <b>missions done</b>
                    {missions.map((id) => (
                        <label key={id} className="check">
                            <input
                                type="checkbox"
                                checked={sim.completed.includes(id)}
                                onChange={(e) => toggleDone(id, e.target.checked)}
                            />{' '}
                            {id}
                        </label>
                    ))}
                </div>
            )}
        </span>
    );
}

// 00-23: NPCs stand where their schedule puts them, missions whose time_window is shut dim, gated choices show a clock.
function HourScrubber() {
    const ui = useUi();
    return (
        <span className="scrub" data-testid="scrubber">
            <label>
                <input type="checkbox" checked={ui.hourOn} onChange={(e) => ui.setHourOn(e.target.checked)} /> hour
            </label>
            <input
                type="range"
                min={0}
                max={23}
                step={1}
                value={ui.hour}
                disabled={!ui.hourOn}
                onChange={(e) => ui.setHour(Number(e.target.value))}
                aria-label="hour of day"
            />
            <b>{String(ui.hour).padStart(2, '0')}:00</b>
        </span>
    );
}

export function App() {
    const s = useStudio();
    const { status, error, view, setView, dirtyKeys, saveAll, undo, redo, past, future, busy, reload } = s;
    useEffect(() => {
        const onKey = (e) => {
            const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName ?? '');
            if ((e.ctrlKey || e.metaKey) && e.key === 's') {
                e.preventDefault();
                saveAll();
            } else if ((e.ctrlKey || e.metaKey) && e.key === 'z' && !typing) {
                e.preventDefault();
                e.shiftKey ? redo() : undo();
            }
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, [saveAll, undo, redo]);

    if (status === 'loading') return <div className="boot">Loading campaign…</div>;
    if (status === 'error') return <div className="boot">Could not load the campaign: {error}</div>;
    const modes = [
        ['macro', 'Campaign'],
        ['npcs', 'NPCs'],
        ['flags', 'Flags'],
        ['factions', 'Factions'],
        ['world', 'World'],
        ['favors', 'Favors']
    ];
    return (
        <div className="app">
            <header>
                <b className="logo">MISSION STUDIO</b>
                {modes.map(([m, label]) => (
                    <button
                        key={m}
                        className={view.mode === m || (m === 'macro' && view.mode === 'mission') ? 'tab on' : 'tab'}
                        onClick={() => setView({ mode: m, missionId: null })}
                    >
                        {label}
                    </button>
                ))}
                {view.mode === 'macro' && (
                    <select
                        value={view.group}
                        onChange={(e) => setView({ group: e.target.value }, true)}
                        aria-label="swimlanes"
                    >
                        <option value="none">no lanes</option>
                        <option value="act">lanes: act</option>
                        <option value="faction">lanes: faction</option>
                    </select>
                )}
                <NewMission />
                <MapToggle />
                <HourScrubber />
                <SimPicker />
                <span className="spacer" />
                <button onClick={undo} disabled={!past.length} title="Ctrl+Z">
                    Undo
                </button>
                <button onClick={redo} disabled={!future.length} title="Ctrl+Shift+Z">
                    Redo
                </button>
                <button onClick={reload} title="Discard everything and reload from disk">
                    Reload
                </button>
                <button
                    className="primary"
                    data-testid="save"
                    onClick={saveAll}
                    disabled={busy || !dirtyKeys.length}
                    title="Ctrl+S"
                >
                    Save{dirtyKeys.length ? ` (${dirtyKeys.length})` : ''}
                </button>
            </header>
            <ExternalChanges />
            <main>
                <div className="stage">
                    {view.mode === 'macro' && <MacroView />}
                    {view.mode === 'mission' && <MissionView />}
                    {view.mode === 'npcs' && <NpcsView />}
                    {view.mode === 'flags' && <FlagsView />}
                    {view.mode === 'factions' && <FactionsView />}
                    {view.mode === 'world' && <WorldView />}
                    {view.mode === 'favors' && <FavorsView />}
                </div>
                {(view.mode === 'macro' || view.mode === 'mission') && (
                    <aside className="inspector">
                        <RightPanel />
                    </aside>
                )}
            </main>
            <MapPanel />
            <Problems />
            <ConflictDialog />
        </div>
    );
}
