import { type KeyboardEvent, useRef, useState } from 'react';
import {
  type DeliveryNodeId,
  FAILURE_SCENARIOS,
  type FailureScenario,
  type PayoutNodeId,
  type ScenarioId,
} from './docs-data';

export function StateMachineExplorer() {
  const [selectedId, setSelectedId] = useState<ScenarioId>('happy');
  const tabRefs = useRef<(HTMLButtonElement | null)[]>([]);

  const scenario: FailureScenario =
    FAILURE_SCENARIOS.find((s) => s.id === selectedId) ?? FAILURE_SCENARIOS[0]!;

  const pActive = (id: PayoutNodeId) => scenario.activePayoutNodes.includes(id);
  const dActive = (id: DeliveryNodeId) => scenario.activeDeliveryNodes.includes(id);
  const eActive = (id: string) => scenario.activeEdgeIds.includes(id);

  const selectByIndex = (nextIdx: number) => {
    const normalized = (nextIdx + FAILURE_SCENARIOS.length) % FAILURE_SCENARIOS.length;
    const nextScenario = FAILURE_SCENARIOS[normalized]!;
    setSelectedId(nextScenario.id);
    const btn = tabRefs.current[normalized];
    btn?.focus();
    btn?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  };

  const handleTabKeyDown = (e: KeyboardEvent<HTMLButtonElement>, idx: number) => {
    if (e.key === 'ArrowRight') {
      e.preventDefault();
      selectByIndex(idx + 1);
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault();
      selectByIndex(idx - 1);
    } else if (e.key === 'Home') {
      e.preventDefault();
      selectByIndex(0);
    } else if (e.key === 'End') {
      e.preventDefault();
      selectByIndex(FAILURE_SCENARIOS.length - 1);
    }
  };

  return (
    <div className="docs-interactive-surface">
      <div className="docs-surface-toolbar docs-surface-toolbar-stack">
        <div>
          <h3 className="docs-surface-title">Claim State Machine &amp; Failure-Mode Explorer</h3>
          <p className="text-xs text-muted">
            Node labels mirror exact <code className="mono">db/schema.sql</code> CHECK constraints.
            Select a scenario to trace payout vs. delivery transitions and ledger effects.
          </p>
        </div>

        <div
          className="docs-scenario-tablist"
          role="tablist"
          aria-label="Claim failure and recovery scenarios"
        >
          {FAILURE_SCENARIOS.map((item, idx) => {
            const isSelected = item.id === scenario.id;
            return (
              <button
                key={item.id}
                ref={(el) => {
                  tabRefs.current[idx] = el;
                }}
                id={`scenario-tab-${item.id}`}
                type="button"
                role="tab"
                aria-selected={isSelected}
                tabIndex={isSelected ? 0 : -1}
                className="docs-scenario-tab"
                onClick={() => {
                  setSelectedId(item.id);
                  tabRefs.current[idx]?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
                }}
                onKeyDown={(e) => handleTabKeyDown(e, idx)}
              >
                {item.tabLabel}
              </button>
            );
          })}
        </div>
      </div>

      <div
        role="tabpanel"
        aria-labelledby={`scenario-tab-${scenario.id}`}
        className="state-explorer-body"
      >
        <div className="state-svg-stage" key={scenario.id}>
          {/* Desktop dual-lane SVG (>= 680px) */}
          <svg
            className="state-svg state-svg-desktop"
            viewBox="0 0 900 286"
            role="img"
            aria-label={`Claim state machine diagram highlighting ${scenario.title}`}
          >
            <defs>
              <marker
                id="sm-arrow-active"
                viewBox="0 0 10 10"
                refX="8"
                refY="5"
                markerWidth="5.5"
                markerHeight="5.5"
                orient="auto-start-reverse"
              >
                <path d="M 1 1.5 L 8.5 5 L 1 8.5 z" fill="var(--brand-blue)" />
              </marker>
              <marker
                id="sm-arrow-muted"
                viewBox="0 0 10 10"
                refX="8"
                refY="5"
                markerWidth="5"
                markerHeight="5"
                orient="auto-start-reverse"
              >
                <path d="M 1 1.5 L 8.5 5 L 1 8.5 z" fill="var(--border-strong)" />
              </marker>
            </defs>

            {/* Lane 1 Backdrop: payout_status */}
            <rect x="8" y="8" width="884" height="142" rx="12" className="sm-lane-bg" />
            <text x="22" y="29" className="sm-lane-label">
              LANE 1 · PAYOUT_STATUS (AT-MOST-ONCE FIBER SETTLEMENT)
            </text>

            {/* Lane 1 Edges */}
            {[
              { id: 'p-pending-dispatching', d: 'M 136 66 L 176 66' },
              { id: 'p-dispatching-inflight', d: 'M 304 66 L 348 66' },
              { id: 'p-dispatching-unknown', d: 'M 240 86 L 240 120 L 494 120' },
              { id: 'p-inflight-unknown', d: 'M 446 78 L 494 114' },
              { id: 'p-inflight-succeeded', d: 'M 454 66 L 692 66' },
              { id: 'p-unknown-succeeded', d: 'M 648 112 L 692 76' },
              { id: 'p-unknown-failed', d: 'M 648 124 L 692 124' },
            ].map((edge) => {
              const active = eActive(edge.id);
              return (
                <path
                  key={edge.id}
                  d={edge.d}
                  pathLength={100}
                  className={`sm-edge ${active ? 'sm-edge-active' : 'sm-edge-dim'}`}
                  markerEnd={active ? 'url(#sm-arrow-active)' : 'url(#sm-arrow-muted)'}
                />
              );
            })}

            {/* Lane 1 Nodes */}
            {(
              [
                { id: 'pending', x: 24, y: 46, w: 112, h: 40, label: 'pending' },
                { id: 'dispatching', x: 180, y: 46, w: 124, h: 40, label: 'dispatching' },
                { id: 'inflight', x: 352, y: 46, w: 102, h: 40, label: 'inflight' },
                {
                  id: 'unknown_outcome',
                  x: 498,
                  y: 100,
                  w: 150,
                  h: 40,
                  label: 'unknown_outcome',
                  warn: true,
                },
                { id: 'succeeded', x: 696, y: 46, w: 176, h: 40, label: 'succeeded', ok: true },
                { id: 'failed', x: 696, y: 100, w: 176, h: 40, label: 'failed (cap freed)', danger: true },
              ] as const
            ).map((n) => {
              const active = pActive(n.id);
              const variant = 'ok' in n && n.ok
                ? 'sm-node-ok'
                : 'warn' in n && n.warn
                  ? 'sm-node-warn'
                  : 'danger' in n && n.danger
                    ? 'sm-node-danger'
                    : 'sm-node-brand';
              return (
                <g key={n.id} className={active ? 'sm-node-active' : 'sm-node-dim'}>
                  <rect
                    x={n.x}
                    y={n.y}
                    width={n.w}
                    height={n.h}
                    rx="8"
                    className={`sm-node-rect ${active ? variant : ''}`}
                  />
                  <text x={n.x + n.w / 2} y={n.y + 24} textAnchor="middle" className="sm-node-text">
                    {n.label}
                  </text>
                </g>
              );
            })}

            {/* Lane 2 Backdrop: delivery_status */}
            <rect x="8" y="164" width="884" height="114" rx="12" className="sm-lane-bg" />
            <text x="22" y="185" className="sm-lane-label">
              LANE 2 · DELIVERY_STATUS (DECOUPLED ENCRYPTED BLOB LIFECYCLE · ZERO DOUBLE-PAY)
            </text>

            {/* Lane 2 Edges */}
            {[
              { id: 'd-locked-unlocked', d: 'M 164 218 L 266 218' },
              { id: 'd-unlocked-delivered', d: 'M 402 218 L 692 218' },
              { id: 'd-unlocked-repair', d: 'M 334 238 L 334 258 L 468 258' },
              { id: 'd-repair-unlocked', d: 'M 624 252 L 664 252 L 664 230 L 692 230' },
            ].map((edge) => {
              const active = eActive(edge.id);
              return (
                <path
                  key={edge.id}
                  d={edge.d}
                  pathLength={100}
                  className={`sm-edge ${active ? 'sm-edge-active' : 'sm-edge-dim'}`}
                  markerEnd={active ? 'url(#sm-arrow-active)' : 'url(#sm-arrow-muted)'}
                />
              );
            })}

            {/* Lane 2 Nodes */}
            {(
              [
                { id: 'locked', x: 24, y: 198, w: 140, h: 40, label: 'locked' },
                { id: 'unlocked', x: 270, y: 198, w: 132, h: 40, label: 'unlocked', ok: true },
                {
                  id: 'needs_repair',
                  x: 472,
                  y: 234,
                  w: 152,
                  h: 36,
                  label: 'needs_repair (503)',
                  warn: true,
                },
                {
                  id: 'delivered',
                  x: 696,
                  y: 198,
                  w: 176,
                  h: 40,
                  label: 'delivered (N x free)',
                  ok: true,
                },
              ] as const
            ).map((n) => {
              const active = dActive(n.id);
              const variant = 'ok' in n && n.ok
                ? 'sm-node-ok'
                : 'warn' in n && n.warn
                  ? 'sm-node-warn'
                  : 'sm-node-brand';
              return (
                <g key={n.id} className={active ? 'sm-node-active' : 'sm-node-dim'}>
                  <rect
                    x={n.x}
                    y={n.y}
                    width={n.w}
                    height={n.h}
                    rx="8"
                    className={`sm-node-rect ${active ? variant : ''}`}
                  />
                  <text
                    x={n.x + n.w / 2}
                    y={n.y + (n.h === 36 ? 22 : 24)}
                    textAnchor="middle"
                    className="sm-node-text"
                  >
                    {n.label}
                  </text>
                </g>
              );
            })}
          </svg>

          {/* Mobile vertical dual-lane SVG (< 680px) */}
          <svg
            className="state-svg state-svg-mobile"
            viewBox="0 0 344 432"
            role="img"
            aria-label={`Mobile claim state machine highlighting ${scenario.title}`}
          >
            <rect x="6" y="6" width="332" height="236" rx="12" className="sm-lane-bg" />
            <text x="18" y="25" className="sm-lane-label">
              PAYOUT_STATUS (AT-MOST-ONCE)
            </text>

            {[
              { id: 'p-pending-dispatching', d: 'M 140 52 L 176 52' },
              { id: 'p-dispatching-inflight', d: 'M 250 72 L 250 102' },
              { id: 'p-dispatching-unknown', d: 'M 200 72 L 98 102' },
              { id: 'p-inflight-unknown', d: 'M 186 122 L 160 122' },
              { id: 'p-inflight-succeeded', d: 'M 250 142 L 250 182' },
              { id: 'p-unknown-succeeded', d: 'M 122 142 L 214 182' },
              { id: 'p-unknown-failed', d: 'M 88 142 L 88 182' },
            ].map((edge) => {
              const active = eActive(edge.id);
              return (
                <path
                  key={edge.id}
                  d={edge.d}
                  pathLength={100}
                  className={`sm-edge ${active ? 'sm-edge-active' : 'sm-edge-dim'}`}
                />
              );
            })}

            {(
              [
                { id: 'pending', x: 18, y: 34, w: 122, h: 36, label: 'pending' },
                { id: 'dispatching', x: 180, y: 34, w: 146, h: 36, label: 'dispatching' },
                { id: 'unknown_outcome', x: 18, y: 104, w: 142, h: 36, label: 'unknown_outcome', warn: true },
                { id: 'inflight', x: 186, y: 104, w: 140, h: 36, label: 'inflight' },
                { id: 'failed', x: 18, y: 184, w: 142, h: 38, label: 'failed (freed)', danger: true },
                { id: 'succeeded', x: 186, y: 184, w: 140, h: 38, label: 'succeeded', ok: true },
              ] as const
            ).map((n) => {
              const active = pActive(n.id);
              const variant = 'ok' in n && n.ok
                ? 'sm-node-ok'
                : 'warn' in n && n.warn
                  ? 'sm-node-warn'
                  : 'danger' in n && n.danger
                    ? 'sm-node-danger'
                    : 'sm-node-brand';
              return (
                <g key={n.id} className={active ? 'sm-node-active' : 'sm-node-dim'}>
                  <rect
                    x={n.x}
                    y={n.y}
                    width={n.w}
                    height={n.h}
                    rx="8"
                    className={`sm-node-rect ${active ? variant : ''}`}
                  />
                  <text x={n.x + n.w / 2} y={n.y + 22} textAnchor="middle" className="sm-node-text">
                    {n.label}
                  </text>
                </g>
              );
            })}

            <rect x="6" y="256" width="332" height="170" rx="12" className="sm-lane-bg" />
            <text x="18" y="275" className="sm-lane-label">
              DELIVERY_STATUS (ZERO DOUBLE-PAY)
            </text>

            {[
              { id: 'd-locked-unlocked', d: 'M 146 306 L 182 306' },
              { id: 'd-unlocked-delivered', d: 'M 254 326 L 254 366' },
              { id: 'd-unlocked-repair', d: 'M 206 326 L 100 366' },
              { id: 'd-repair-unlocked', d: 'M 160 386 L 184 386' },
            ].map((edge) => {
              const active = eActive(edge.id);
              return (
                <path
                  key={edge.id}
                  d={edge.d}
                  pathLength={100}
                  className={`sm-edge ${active ? 'sm-edge-active' : 'sm-edge-dim'}`}
                />
              );
            })}

            {(
              [
                { id: 'locked', x: 18, y: 288, w: 128, h: 36, label: 'locked' },
                { id: 'unlocked', x: 186, y: 288, w: 140, h: 36, label: 'unlocked', ok: true },
                { id: 'needs_repair', x: 18, y: 368, w: 142, h: 38, label: 'needs_repair', warn: true },
                { id: 'delivered', x: 186, y: 368, w: 140, h: 38, label: 'delivered (free)', ok: true },
              ] as const
            ).map((n) => {
              const active = dActive(n.id);
              const variant = 'ok' in n && n.ok
                ? 'sm-node-ok'
                : 'warn' in n && n.warn
                  ? 'sm-node-warn'
                  : 'sm-node-brand';
              return (
                <g key={n.id} className={active ? 'sm-node-active' : 'sm-node-dim'}>
                  <rect
                    x={n.x}
                    y={n.y}
                    width={n.w}
                    height={n.h}
                    rx="8"
                    className={`sm-node-rect ${active ? variant : ''}`}
                  />
                  <text x={n.x + n.w / 2} y={n.y + 22} textAnchor="middle" className="sm-node-text">
                    {n.label}
                  </text>
                </g>
              );
            })}
          </svg>
        </div>

        <div className="state-scenario-summary">
          <div className="cluster-sm">
            <span className={`scenario-dot scenario-dot-${scenario.tone}`} aria-hidden="true" />
            <h4 className="state-scenario-title">{scenario.title}</h4>
          </div>
          <p className="text-sm text-secondary" style={{ lineHeight: 1.6 }}>
            {scenario.summary}
          </p>
        </div>

        <dl className="scenario-spec-table">
          <div className="scenario-spec-row">
            <dt>Trigger</dt>
            <dd>{scenario.rows.trigger}</dd>
          </div>
          <div className="scenario-spec-row">
            <dt>Code Path</dt>
            <dd className="mono">{scenario.rows.codePath}</dd>
          </div>
          <div className="scenario-spec-row">
            <dt>Budget Effect</dt>
            <dd>{scenario.rows.budgetEffect}</dd>
          </div>
          <div className="scenario-spec-row">
            <dt>Runner Sees (HTTP)</dt>
            <dd>{scenario.rows.runnerSees}</dd>
          </div>
          <div className="scenario-spec-row">
            <dt>Recorded Evidence</dt>
            <dd className="mono tnum">{scenario.rows.evidence}</dd>
          </div>
        </dl>
      </div>
    </div>
  );
}
