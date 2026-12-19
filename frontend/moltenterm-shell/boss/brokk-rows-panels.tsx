// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The Agents, Sessions and Téléchargements panels of Brokk's group (FR-BOSS-009, AC19, #2032). Agents and Sessions are
// the Sessions tab of #2003 split in two (brokk-rows-model.ts): the agents, and the terminals and SSH sessions the agents
// no longer crowd, each grouped by workspace, the current one first. Téléchargements is the #1992 section as it is, with
// its origin line. The group has no Usage panel any more (AC58, #2106).

import { atoms } from "@/app/store/global";
import { globalStore } from "@/app/store/jotaiStore";
import { cn, fireAndForget, makeIconClass } from "@/util/util";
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
import { lineOf, PendingKeepMs, pendingStarts, QueueLaunch, startedByBlock } from "../agent-queue/agent-queue-model";
import { WaitingCard } from "../agent-queue/waiting-launch";
import { agentStateMark } from "../agent-state-model";
import { DownloadsList } from "../downloads/downloads-view";
import { useLocale, useT } from "../i18n/i18n";
import { useFlipMove } from "../molten-motion";
import { workspaceLabel } from "../notification-workspace";
import { WorkspaceChip } from "../notification-workspace-chip";
import { ConnStateMarks } from "../sessions/sessions-model";
import { DurableSessions } from "../sessions/sessions-store";
import { StateMark } from "../state-mark";
import { MoltenButton } from "../suite/button";
import { GroupHeader } from "../suite/group-header";
import { Callout, Tag } from "../suite/labels";
import { DominoLoader } from "../suite/suite";
import { homeFolder, openSessionsView, startTerminal } from "./boss-card-actions";
import { CardGroup, cardGroups, CardRow } from "./boss-card-model";
import { EmptyLine, PanelFrame } from "./brokk-panel-frame";
import { agentGroups, rowCount, sessionGroups, taskOf } from "./brokk-rows-model";
import { goToWorkspace } from "./brokk-workspace-tag";
import { BrokkActions } from "./use-brokk-actions";

// The groups of the sessions the panels list, read from the Sessions view's own data.
export function useSessionGroups(now: number): { loaded: boolean; groups: CardGroup[] } {
    const data = useAtomValue(DurableSessions.getInstance().dataAtom, { store: globalStore });
    const workspace = useAtomValue(atoms.workspace, { store: globalStore });
    const locale = useLocale();
    const home = homeFolder();
    const groups = useMemo(
        () => cardGroups(data, workspace?.oid, home, now),
        // The words of a row follow the language.
        [data, workspace?.oid, home, now, locale]
    );
    return { loaded: data != null, groups };
}

function GroupHead({
    group,
    workspaces,
    currentId,
}: {
    group: CardGroup & { waiting?: QueueLaunch[] };
    workspaces: Map<string, Workspace>;
    currentId: string;
}) {
    const t = useT();
    const label = group.unplaced ? null : workspaceLabel(group.id, workspaces, currentId);
    const waiting = groupWaiting(group);
    return (
        <GroupHeader
            form="label"
            data-testid="boss-card-group"
            data-group={group.id}
            mark={
                group.unplaced ? (
                    <i className={cn(makeIconClass("link-slash", true), "text-11 text-warning")} aria-hidden />
                ) : null
            }
            title={label != null ? <WorkspaceChip dot label={label} onGo={() => goToWorkspace(label)} /> : group.title}
            count={
                waiting === 0
                    ? group.rows.length
                    : group.rows.length === 0
                      ? t("boss.group.waitingCount", { waiting })
                      : t("boss.group.agentsCount", { count: group.rows.length, waiting })
            }
            current={group.current ? t("sessions.view.thisWorkspace") : undefined}
        />
    );
}

function GoTo({ row, actions }: { row: CardRow; actions: BrokkActions }) {
    const t = useT();
    const label = row.shown ? t("boss.card.goTo") : t("boss.card.showIt");
    const aria = row.shown
        ? t("boss.card.goToName", { name: row.name })
        : t("boss.card.showItName", { name: row.name });
    const busy = actions.busyId === row.id;
    return (
        <MoltenButton
            type="button"
            variant="ghost"
            tone="accent"
            size="sm"
            className="rounded-6 whitespace-nowrap"
            disabled={busy || !row.canShow}
            data-tip={row.canShow ? undefined : row.blockedTitle}
            aria-label={aria}
            data-testid="boss-card-go"
            data-go
            onClick={() => row.canShow && actions.goToSession(row.id, row.id)}
        >
            {busy ? <DominoLoader className="mr-1" /> : null}
            {label}
        </MoltenButton>
    );
}

function HostChip({ row }: { row: CardRow }) {
    if (!row.host) {
        return null;
    }
    return (
        <Tag className="max-w-[10rem] min-w-0" data-tip={row.hostTitle} data-testid="boss-card-host">
            <StateMark kind={ConnStateMarks[row.hostState]} />
            <span className="truncate">{row.host}</span>
        </Tag>
    );
}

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

function SessionRowView({ row, actions }: { row: CardRow; actions: BrokkActions }) {
    const t = useT();
    return (
        <li className="mt-brokk-row" data-testid="brokk-session-row" data-session={row.id}>
            <div className="mt-brokk-rh">
                {row.host ? (
                    <StateMark kind={ConnStateMarks[row.hostState]} />
                ) : (
                    <i className={cn(makeIconClass("terminal", true), "text-10 text-muted")} aria-hidden />
                )}
                <span className="mt-brokk-state font-mono" data-testid="boss-card-state">
                    {row.stateText}
                </span>
                {row.up ? (
                    <span className="mt-brokk-when" data-testid="boss-card-up">
                        {t("sessions.up", { age: row.up })}
                    </span>
                ) : null}
            </div>
            <div className="mt-brokk-rt" data-testid="boss-card-name">
                {row.name}
            </div>
            <div className="mt-brokk-rs flex flex-wrap items-center gap-x-2 gap-y-0.5">
                <HostChip row={row} />
                {row.project ? <span data-testid="boss-card-project">{row.project}</span> : null}
                {row.branch ? (
                    <span className="inline-flex min-w-0 items-center gap-1 font-mono" data-testid="boss-card-branch">
                        <i className={cn(makeIconClass("code-branch", true), "shrink-0 text-10")} aria-hidden />
                        <span className="truncate">{row.branch}</span>
                    </span>
                ) : null}
            </div>
            <div className="mt-brokk-ra">
                <GoTo row={row} actions={actions} />
                {row.canReconnect ? (
                    <MoltenButton
                        type="button"
                        variant="secondary"
                        size="sm"
                        className="rounded-6 whitespace-nowrap"
                        disabled={actions.busyId === `reconnect|${row.id}`}
                        data-testid="brokk-session-reconnect"
                        onClick={() => actions.reconnect(row.id)}
                    >
                        {actions.busyId === `reconnect|${row.id}` ? <DominoLoader className="mr-1" /> : null}
                        {t("sessions.view.reconnect")}
                    </MoltenButton>
                ) : null}
            </div>
        </li>
    );
}

function Groups({
    groups,
    workspaces,
    currentId,
    render,
    renderWaiting,
}: {
    groups: (CardGroup & { waiting?: QueueLaunch[] })[];
    workspaces: Map<string, Workspace>;
    currentId: string;
    render: (row: CardRow) => React.ReactElement;
    // The launches in line of a group, after its rows (#2995).
    renderWaiting?: (launch: QueueLaunch) => React.ReactElement;
}) {
    const t = useT();
    return (
        <>
            {groups.map((group) => (
                <section key={group.id} aria-label={group.title}>
                    <GroupHead group={group} workspaces={workspaces} currentId={currentId} />
                    {group.id === NoWorkspaceGroupId ? (
                        <p className="py-1 text-11 text-muted" data-testid="brokk-launches-link-hint">
                            {t("agentQueue.noWorkspaceHint")}
                        </p>
                    ) : null}
                    <ul className="flex flex-col">
                        {group.rows.map((row) => render(row))}
                        {renderWaiting ? (group.waiting ?? []).map((launch) => renderWaiting(launch)) : null}
                    </ul>
                </section>
            ))}
        </>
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
    return (
        <PanelFrame
            id="agents"
            title={t("boss.group.panels.agents")}
            count={rowCount(groups)}
            waiting={waiting}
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

export function SessionsPanel({
    now,
    workspaces,
    actions,
    onLeave,
    onClose,
}: {
    now: number;
    workspaces: Map<string, Workspace>;
    actions: BrokkActions;
    onLeave: () => void;
    onClose: () => void;
}) {
    const t = useT();
    const workspace = useAtomValue(atoms.workspace, { store: globalStore });
    const { loaded, groups: all } = useSessionGroups(now);
    const groups = useMemo(() => sessionGroups(all), [all]);
    return (
        <PanelFrame id="sessions" title={t("boss.group.panels.sessions")} count={rowCount(groups)} onClose={onClose}>
            {!loaded ? (
                <div className="flex items-center gap-2 py-3 text-12 text-secondary" data-testid="boss-card-loading">
                    <DominoLoader />
                    {t("sessions.view.loading")}
                </div>
            ) : groups.length === 0 ? (
                <div className="flex flex-col items-start gap-2.5 py-3" data-testid="boss-card-empty">
                    <div className="text-12 text-secondary">{t("boss.group.sessionsEmpty")}</div>
                    <MoltenButton
                        type="button"
                        variant="primary"
                        className="inline-flex h-row items-center gap-1.5 py-0 font-medium"
                        data-testid="boss-card-new-terminal"
                        onClick={() => {
                            onLeave();
                            fireAndForget(() => startTerminal());
                        }}
                    >
                        {t("boss.card.newTerminal")}
                    </MoltenButton>
                </div>
            ) : (
                <Groups
                    groups={groups}
                    workspaces={workspaces}
                    currentId={workspace?.oid}
                    render={(row) => <SessionRowView key={row.id} row={row} actions={actions} />}
                />
            )}
            <div className="flex items-center justify-end py-2">
                <MoltenButton
                    type="button"
                    variant="secondary"
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 whitespace-nowrap"
                    data-testid="boss-card-open-sessions"
                    onClick={() => {
                        onLeave();
                        fireAndForget(() => openSessionsView());
                    }}
                >
                    <i className={cn(makeIconClass("layer-group", true), "text-11")} aria-hidden />
                    {t("boss.card.openSessions")}
                </MoltenButton>
            </div>
            {actions.problem ? (
                <Callout tone="danger" compact role="status" data-tip={actions.problem} className="shrink-0">
                    <span className="block truncate">{actions.problem}</span>
                </Callout>
            ) : null}
        </PanelFrame>
    );
}

export function DownloadsPanel({
    count,
    onLeave,
    onClose,
}: {
    count: number;
    onLeave: () => void;
    onClose: () => void;
}) {
    const t = useT();
    return (
        <PanelFrame id="downloads" title={t("boss.group.panels.downloads")} count={count} onClose={onClose}>
            <div className="-mx-3">
                <DownloadsList onLeave={onLeave} />
            </div>
        </PanelFrame>
    );
}
