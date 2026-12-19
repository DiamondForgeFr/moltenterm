// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Brokk's Agents panel (FR-BOSS-009, AC19; the launches in line of FR-MC-056, #2995): the agents grouped by workspace,
// the current one first, and under each group's agents the launches of its projects that wait for this computer to have
// room. It loads the first time the panel opens (brokk-group.tsx), outside the JavaScript every view loads up front
// (NFR-PERF-003, bundle.initialJsMB): the queue's rows, controls and store come with it.

import { atoms } from "@/app/store/global";
import { globalStore } from "@/app/store/jotaiStore";
import { cn, makeIconClass } from "@/util/util";
import { useAtomValue } from "jotai";
import { useMemo, useRef } from "react";
import { AgentMini } from "../agent-queue/agent-mini";
import {
    groupWaiting,
    launchesByGroup,
    NoWorkspaceGroupId,
    totalWaiting,
    withLaunches,
} from "../agent-queue/agent-queue-groups";
import { useArrival, useQueueClock, useQueueLaunches } from "../agent-queue/agent-queue-hooks";
import { lineOf, PendingKeepMs, pendingStarts, startedByBlock } from "../agent-queue/agent-queue-model";
import { NumberedText } from "../agent-queue/numbered-text";
import { WaitingCard } from "../agent-queue/waiting-launch";
import { agentStateMark } from "../agent-state-model";
import { useT } from "../i18n/i18n";
import { useFlipMove } from "../molten-motion";
import { StateMark } from "../state-mark";
import { Callout } from "../suite/labels";
import { DominoLoader } from "../suite/suite";
import { CardRow } from "./boss-card-model";
import { EmptyLine, PanelFrame } from "./brokk-panel-frame";
import { agentGroups, rowCount, taskOf } from "./brokk-rows-model";
import { GoTo, Groups, HostChip, useSessionGroups } from "./brokk-rows-panels";
import { BrokkActions } from "./use-brokk-actions";

// launchId: the queued launch this agent was started from (#2995): its row was the launch's a moment ago.
function AgentRowView({ row, actions, launchId }: { row: CardRow; actions: BrokkActions; launchId?: string }) {
    const t = useT();
    const task = taskOf(row);
    const arrival = useArrival(launchId);
    return (
        <li
            className={cn("mt-brokk-row mt-brokk-row-p", arrival && "mt-q-arrived")}
            style={{ paddingLeft: row.depth * 14 }}
            data-testid="brokk-agent-row"
            data-session={row.id}
            data-state={row.state}
            data-motion-key={launchId ?? row.id}
        >
            <AgentMini name={row.name} mark={agentStateMark(row.state)} arrival={arrival} />
            <div className="min-w-0">
                <div className="mt-brokk-rh">
                    <span className="mt-brokk-sd" data-testid="brokk-agent-mark" aria-hidden>
                        {row.state === "working" ? (
                            <DominoLoader className="mt-brokk-dom" />
                        ) : (
                            <StateMark kind={agentStateMark(row.state)} />
                        )}
                    </span>
                    <span className="mt-brokk-state" data-state={row.state} data-testid="boss-card-state">
                        {row.stateText}
                    </span>
                    {row.model ? <span className="mt-brokk-when">{row.model}</span> : null}
                </div>
                <div className="mt-brokk-rt" data-testid="boss-card-name">
                    {row.name}
                    {row.agentName ? <span className="font-normal text-secondary"> · {row.agentName}</span> : null}
                </div>
                <div className="mt-brokk-rs flex flex-wrap items-center gap-x-2 gap-y-0.5">
                    {task ? <span data-testid="boss-card-project">{task}</span> : null}
                    {row.branch ? (
                        <span
                            className="inline-flex min-w-0 items-center gap-1 font-mono"
                            data-testid="boss-card-branch"
                        >
                            <i className={cn(makeIconClass("code-branch", true), "shrink-0 text-10")} aria-hidden />
                            <span className="truncate">{row.branch}</span>
                        </span>
                    ) : null}
                    {row.up ? <span data-testid="boss-card-up">{t("sessions.up", { age: row.up })}</span> : null}
                    <HostChip row={row} />
                </div>
                <div className="mt-brokk-ra">
                    <GoTo row={row} actions={actions} />
                </div>
            </div>
        </li>
    );
}

export function AgentsPanel({
    now,
    workspaces,
    actions,
    onClose,
}: {
    now: number;
    workspaces: Map<string, Workspace>;
    actions: BrokkActions;
    onClose: () => void;
}) {
    const t = useT();
    const workspace = useAtomValue(atoms.workspace, { store: globalStore });
    const { loaded, groups: all } = useSessionGroups(now);
    const agents = useMemo(() => agentGroups(all), [all]);
    const launches = useQueueLaunches();
    const clock = useQueueClock(launches);
    // The launches in line (and the started ones whose agent has not shown yet) go under the agents of their project's
    // workspace, in their start order; "In line · 3 of 5" counts them across every project of this computer.
    const { groups, line, byBlock } = useMemo(() => {
        const blocks = new Set(agents.flatMap((g) => g.rows.map((r) => r.blockId)).filter((b) => b !== ""));
        const pending = pendingStarts(launches, (blockId) => blocks.has(blockId)).filter(
            (l) => clock - (l.startedat ?? clock) < PendingKeepMs
        );
        const inLine = lineOf(launches);
        const shown = [...pending, ...inLine];
        return {
            groups: withLaunches(agents, launchesByGroup(shown, workspaces), workspaces, workspace?.oid),
            line: inLine,
            byBlock: startedByBlock(launches),
        };
    }, [agents, launches, clock, workspaces, workspace?.oid]);
    const waiting = totalWaiting(groups);
    const listRef = useRef<HTMLDivElement>(null);
    useFlipMove(listRef, [
        groups
            .map(
                (g) =>
                    `${g.id}:${g.rows.map((r) => byBlock.get(r.blockId)?.id ?? r.id).join(",")}/${g.waiting.map((l) => l.id).join(",")}`
            )
            .join("|"),
    ]);
    const groupCount = (group: (typeof groups)[number]) => {
        const waitingHere = groupWaiting(group);
        if (waitingHere === 0) {
            return group.rows.length;
        }
        return group.rows.length === 0
            ? t("boss.group.waitingCount", { waiting: waitingHere })
            : t("boss.group.agentsCount", { count: group.rows.length, waiting: waitingHere });
    };
    return (
        <PanelFrame
            id="agents"
            title={t("boss.group.panels.agents")}
            count={
                waiting > 0 ? (
                    <NumberedText text={t("boss.group.agentsCount", { count: rowCount(groups), waiting })} />
                ) : (
                    rowCount(groups)
                )
            }
            onClose={onClose}
        >
            {!loaded ? (
                <div className="flex items-center gap-2 py-3 text-12 text-secondary" data-testid="boss-card-loading">
                    <DominoLoader />
                    {t("sessions.view.loading")}
                </div>
            ) : groups.length === 0 ? (
                <EmptyLine text={t("boss.group.agentsEmpty")} testId="brokk-agents-empty" />
            ) : (
                <div ref={listRef} className="contents">
                    <Groups
                        groups={groups}
                        workspaces={workspaces}
                        currentId={workspace?.oid}
                        groupCount={groupCount}
                        groupHint={(group) =>
                            group.id === NoWorkspaceGroupId ? (
                                <p className="py-1 text-11 text-muted" data-testid="brokk-launches-link-hint">
                                    {t("agentQueue.noWorkspaceHint")}
                                </p>
                            ) : null
                        }
                        render={(row) => (
                            <AgentRowView
                                key={byBlock.get(row.blockId)?.id ?? row.id}
                                row={row}
                                actions={actions}
                                launchId={byBlock.get(row.blockId)?.id}
                            />
                        )}
                        renderWaiting={(launch) => (
                            <WaitingCard key={launch.id} launch={launch} line={line} all={launches} now={clock} />
                        )}
                    />
                </div>
            )}
            {actions.problem ? (
                <Callout tone="danger" compact role="status" data-tip={actions.problem} className="mt-1 shrink-0">
                    <span className="block truncate">{actions.problem}</span>
                </Callout>
            ) : null}
        </PanelFrame>
    );
}
