import { useEffect } from 'react';
import {
    Background,
    Controls,
    Handle,
    MiniMap,
    Position,
    ReactFlow,
    ReactFlowProvider,
    useNodesState
} from '@xyflow/react';

import { Portrait } from './Portrait.jsx';
import { useUi } from './ui.jsx';
import { passesHour } from './world.js';

// --- NODE COMPONENTS + THE SHARED FLOW WRAPPER ---

const Badges = ({ errors, warnings }) => (
    <span className="badges">
        {errors > 0 && (
            <b className="badge err" title={`${errors} error(s)`}>
                {errors}
            </b>
        )}
        {warnings > 0 && (
            <b className="badge warn" title={`${warnings} warning(s)`}>
                {warnings}
            </b>
        )}
    </span>
);

function MissionNode({ data, selected }) {
    const m = data.mission;
    const draft = m.status === 'draft';
    const { hour, hourOn } = useUi();
    const closed = hourOn && !passesHour(m.unlockConditions, hour);
    return (
        <div
            className={`node mission${selected ? ' sel' : ''}${data.errors ? ' has-err' : ''}${draft ? ' is-draft' : ''}${closed ? ' dimmed' : ''}`}
            title={closed ? `Not available at ${String(hour).padStart(2, '0')}:00 (time_window)` : undefined}
        >
            <Handle type="target" position={Position.Left} />
            <div className="node-head">
                <span className="dot" style={{ background: data.npc?.color ?? '#888' }} />
                <b>{m.title}</b>
                <Badges errors={data.errors} warnings={data.warnings} />
            </div>
            <div className="node-sub">{m.id}</div>
            <div className="node-sub">
                <span className={`chip ${draft ? 'draft' : 'live'}`}>{draft ? 'draft' : 'live'}</span> act {m.act ?? 1}{' '}
                · {data.npc?.name ?? m.giverId} · {m.startTrigger?.type}
            </div>
            <Handle type="source" position={Position.Right} />
        </div>
    );
}

const LaneNode = ({ data }) => (
    <div className="lane">
        <span>{data.label}</span>
    </div>
);

function EntryNode({ data, selected }) {
    return (
        <div className={`node entry${selected ? ' sel' : ''}${data.errors ? ' has-err' : ''}`}>
            <b>ENTRY</b>
            <div className="node-sub">{data.conditional ? 'conditional (after briefing)' : 'before briefing'}</div>
            <Handle type="source" position={Position.Right} id="next" />
        </div>
    );
}

function StepNode({ data, selected }) {
    const s = data.step;
    return (
        <div className={`node step kind-${s.type}${selected ? ' sel' : ''}${data.errors ? ' has-err' : ''}`}>
            <Handle type="target" position={Position.Left} />
            <div className="node-head">
                <b>{data.id}</b>
                <Badges errors={data.errors} warnings={data.warnings} />
            </div>
            <div className="node-sub">
                <code>{s.type}</code>
                {s.type === 'cutscene' ? ` · ▶ ${s.durationSec ?? '?'}s · ${(s.beats ?? []).length} beats` : ''}
                {s.optional ? ' · optional' : ''}
                {s.timerSec ? ` · ${s.timerSec}s` : ''}
            </div>
            <div className="node-sub clip">{s.objective ?? ''}</div>
            {data.ends && <div className="end">→ END (mission complete)</div>}
            <Handle type="source" position={Position.Right} id="next" />
            <Handle type="source" position={Position.Bottom} id="fail" className="fail" title="on fail" />
        </div>
    );
}

const timeLeaves = (c) =>
    !c ? [] : c.type === 'time_window' ? [c] : [...(c.of ?? []).flatMap(timeLeaves), ...timeLeaves(c.cond)];

// A gated choice: a clock badge when the gate involves the time of day (open/shut at the scrubbed hour), else a flag gate.
function ChoiceGate({ when }) {
    const { hour, hourOn } = useUi();
    const t = timeLeaves(when);
    if (!t.length) return <span title="flag/respect gated">⚑ </span>;
    const label = t.map((w) => `${w.startHour}–${w.endHour}h`).join(', ');
    const open = hourOn ? passesHour(when, hour) : null;
    return (
        <span className={`clock${open === false ? ' shut' : ''}`} title={`Only at ${label}`}>
            ⏱ {label}{' '}
        </span>
    );
}

function DialogueNode({ data, selected }) {
    const n = data.node;
    return (
        <div className={`node dnode${selected ? ' sel' : ''}${data.errors ? ' has-err' : ''}`}>
            <Handle type="target" position={Position.Left} />
            <div className="node-head">
                <Portrait npc={data.npc} id={n.speaker} mood={n.mood ?? 'neutral'} size={36} />
                <b>{data.npc?.name ?? n.speaker}</b>
                <span className="mood">{n.mood ?? ''}</span>
                {data.isEntry && <span className="chip live">entry</span>}
                {n.completes && <span className="chip draft">completes</span>}
                <Badges errors={data.errors} warnings={data.warnings} />
            </div>
            <div className="node-sub clip">
                {data.id}: {(n.lines ?? [])[0] ?? ''}
            </div>
            {(n.choices ?? []).map((c) => (
                <div className="choice" key={c.id}>
                    {c.when && <ChoiceGate when={c.when} />}
                    {c.label}
                    <Handle type="source" position={Position.Right} id={`c:${c.id}`} />
                </div>
            ))}
            <Handle type="source" position={Position.Bottom} id="next" />
        </div>
    );
}

const nodeTypes = { mission: MissionNode, lane: LaneNode, entry: EntryNode, step: StepNode, dnode: DialogueNode };

function Inner({
    nodes: derived,
    edges,
    onConnect,
    onEdgesDelete,
    onNodeDragStop,
    onNodeClick,
    onEdgeClick,
    onNodeDoubleClick,
    onPaneClick,
    selectedId,
    selectedEdge
}) {
    const [nodes, setNodes, onNodesChange] = useNodesState(derived);
    useEffect(() => setNodes(derived), [derived, setNodes]);
    const shown = nodes.map((n) => ({ ...n, selected: n.id === selectedId }));
    const eds = edges.map((e) => ({ ...e, selected: e.id === selectedEdge, animated: e.data?.kind === 'chain' }));
    return (
        <ReactFlow
            nodes={shown}
            edges={eds}
            nodeTypes={nodeTypes}
            onNodesChange={(c) =>
                onNodesChange(Array.isArray(c) ? c.filter((x) => x.type === 'position' || x.type === 'dimensions') : c)
            }
            onConnect={onConnect}
            onEdgesDelete={onEdgesDelete}
            onBeforeDelete={async ({ edges: e }) => ({ nodes: [], edges: e })}
            onNodeDragStop={(_, n) => onNodeDragStop?.(n)}
            onNodeClick={(_, n) => onNodeClick?.(n)}
            onEdgeClick={(_, e) => onEdgeClick?.(e)}
            onNodeDoubleClick={(_, n) => onNodeDoubleClick?.(n)}
            onPaneClick={onPaneClick}
            fitView
            fitViewOptions={{ padding: 0.25 }}
            minZoom={0.2}
        >
            <Background gap={24} />
            <Controls showInteractive={false} />
            <MiniMap pannable zoomable nodeColor={() => '#556'} maskColor="rgba(0,0,0,.5)" />
        </ReactFlow>
    );
}

export const Flow = (props) => (
    <ReactFlowProvider>
        <Inner {...props} />
    </ReactFlowProvider>
);
