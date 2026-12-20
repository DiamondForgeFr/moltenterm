// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Brokk's Agents panel (FR-BOSS-009, AC19, AC121 to AC130, #2091; the launches in line of FR-MC-056, #2995): the agents by
// workspace, the window's own first, then the ones with something to look at, then the ones at rest, folded. Each main
// agent is two lines with its sub-agents folded under it, a search and a state filter stand above, and under each
// workspace's agents come the launches of its projects that wait for this computer to have room. It loads the first time the
// panel opens (brokk-group.tsx), outside the JavaScript every view loads up front (NFR-PERF-003, bundle.initialJsMB): the
// queue's rows, controls and store come with it, and so does everything of this ticket.

import { atoms } from "@/app/store/global";
import { globalStore } from "@/app/store/jotaiStore";
import { useAtomValue } from "jotai";
import { ListOrdered, Users } from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyEvent } from "react";
import { launchesByGroup, NoWorkspaceGroupId, totalWaiting, withLaunches } from "../agent-queue/agent-queue-groups";
import { useQueueClock, useQueueLaunches } from "../agent-queue/agent-queue-hooks";
import { lineOf, PendingKeepMs, pendingStarts, startedByBlock } from "../agent-queue/agent-queue-model";
import { NumberedText } from "../agent-queue/numbered-text";
import { useQueueManager } from "../agent-queue/queue-hooks";
import { WaitingCard } from "../agent-queue/waiting-launch";
import { useSharedAgents } from "../agent-state-reads";
import { useT } from "../i18n/i18n";
import { useFlipMove } from "../molten-motion";
import { MoltenButton } from "../suite/button";
import { SegmentedControl } from "../suite/controls";
import { Callout, CountBadge } from "../suite/labels";
import { DominoLoader } from "../suite/suite";
import { AgentsFoldModel, choiceOf, isOpen } from "./brokk-agents-fold";
import { agentKey, opensSearch, treeMove, wsKey } from "./brokk-agents-keys";
import {
    applyView,
    buildEntries,
    countText,
    isSearching,
    noMatchText,
    toggleBucket,
    totalOf,
    visibleItems,
    type Bucket,
    type ShownMain,
    type WorkspaceEntry,
} from "./brokk-agents-model";
import { CanShowAttr, GoAttr, ItemKeyAttr, MainRow, WorkspaceHead, type RowsCtx } from "./brokk-agents-rows";
import { AgentsTools } from "./brokk-agents-tools";
import { AgentsViewKind, AgentsViewModel } from "./brokk-agents-view";
import "./brokk-agents.css";
import { typingTarget } from "./brokk-group-model";
import { EmptyLine, PanelFrame } from "./brokk-panel-frame";
import { QueueView } from "./brokk-queue-view";
import { agentGroups } from "./brokk-rows-model";
import { useSessionGroups } from "./brokk-rows-panels";
import type { BrokkActions } from "./use-brokk-actions";

// What a test or a preview starts the panel with: the panel itself starts empty and remembers none of it (AC122).
export type AgentsInitial = {
    query?: string;
    filters?: Bucket[];
    // The agents whose sub-agents are open.
    open?: string[];
    // The line that holds the keyboard.
    focus?: string;
    // The view the panel opens on, and whether the Queue view opens on the priority editor.
    view?: AgentsViewKind;
    edit?: boolean;
};

function NoMatch({ text, onClear }: { text: string; onClear: () => void }) {
    const t = useT();
    return (
        <div className="mt-ag-nomatch" role="status" data-testid="brokk-agents-nomatch">
            <b>{text}</b>
            <br />
            {t("boss.agents.noMatchHint")}{" "}
            <MoltenButton
                type="button"
                variant="link"
                tone="accent"
                size="sm"
                data-testid="brokk-agents-clear-all"
                onClick={onClear}
            >
                {t("boss.agents.clearAll")}
            </MoltenButton>
        </div>
    );
}

export function AgentsPanel({
    now,
    workspaces,
    actions,
    onClose,
    initial,
}: {
    now: number;
    workspaces: Map<string, Workspace>;
    actions: BrokkActions;
    onClose: () => void;
    initial?: AgentsInitial;
}) {
    const t = useT();
    const viewModel = AgentsViewModel.getInstance();
    const request = useAtomValue(viewModel.requestAtom, { store: globalStore });
    const [which, setWhich] = useState<AgentsViewKind>(initial?.view ?? "agents");
    const [queueAim, setQueueAim] = useState({ dir: "", edit: initial?.edit === true });
    // The panel opens on Agents; a "See the queue" link, Brokk's question or "show me the queue" asked for the other view.
    useLayoutEffect(() => {
        const asked = viewModel.take();
        if (asked == null) {
            return;
        }
        setWhich("queue");
        setQueueAim({ dir: asked.dir, edit: asked.edit });
    }, [request, viewModel]);
    const { snapshot: queue } = useQueueManager();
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
        const shownLaunches = [...pending, ...inLine];
        return {
            groups: withLaunches(agents, launchesByGroup(shownLaunches, workspaces), workspaces, workspace?.oid),
            line: inLine,
            byBlock: startedByBlock(launches),
        };
    }, [agents, launches, clock, workspaces, workspace?.oid]);
    const blockIds = useMemo(
        () => agents.flatMap((g) => g.rows.map((r) => r.blockId)).filter((b) => b !== ""),
        [agents]
    );
    const infos = useSharedAgents(blockIds);
    const entries = useMemo(() => buildEntries({ groups, infos, workspaces }), [groups, infos, workspaces]);

    const [query, setQuery] = useState(initial?.query ?? "");
    const [filters, setFilters] = useState<Bucket[]>(initial?.filters ?? []);
    // What the developer opened or shut by hand in this visit; none of it, nor the search, is kept (AC122).
    const [subsChoice, setSubsChoice] = useState<ReadonlyMap<string, boolean>>(
        () => new Map((initial?.open ?? []).map((key) => [key, true]))
    );
    const [focusKey, setFocusKey] = useState(initial?.focus ?? "");
    const overlay = useAtomValue(AgentsFoldModel.getInstance().overlayAtom, { store: globalStore });
    const view = useMemo(() => ({ query, filters }), [query, filters]);
    const shown = useMemo(() => applyView(entries, view), [entries, view]);
    const searching = isSearching(view);

    const wsOpen = (entry: WorkspaceEntry) => isOpen(choiceOf(overlay, entry.id, workspaces), entry.active);
    const subsOpen = (m: ShownMain) => subsChoice.get(m.main.key) ?? m.foundBelow;
    const items = visibleItems(shown, wsOpen, subsOpen);
    const tabKey = items.some((i) => i.key === focusKey) ? focusKey : (items[0]?.key ?? "");
    const hitKey = searching && shown.first !== "" ? agentKey(shown.first) : "";

    const searchRef = useRef<HTMLInputElement>(null);
    const listRef = useRef<HTMLDivElement>(null);
    useFlipMove(listRef, [
        entries
            .map(
                (e) =>
                    `${e.id}:${e.mains.map((m) => byBlock.get(m.row.blockId)?.id ?? m.row.id).join(",")}/${e.waiting.map((l) => l.id).join(",")}`
            )
            .join("|"),
    ]);

    useEffect(() => {
        const onKeyDown = (e: KeyboardEvent) => {
            const active = document.activeElement;
            if (!opensSearch(e, typingTarget(active))) {
                return;
            }
            const panel = searchRef.current?.closest(".mt-brokk-gpanel");
            if (active != null && active !== document.body && panel?.contains(active) !== true) {
                return;
            }
            e.preventDefault();
            searchRef.current?.focus();
        };
        document.addEventListener("keydown", onKeyDown);
        return () => document.removeEventListener("keydown", onKeyDown);
    }, []);

    const focusItem = (key: string) => {
        const selector = `[${ItemKeyAttr}="${key.replace(/["\\]/g, "\\$&")}"]`;
        listRef.current?.querySelector<HTMLElement>(selector)?.focus();
    };
    const toggleWs = (id: string, open: boolean) =>
        AgentsFoldModel.getInstance().set(id, open, workspaces?.has(id) === true);
    const toggleSubs = (key: string, open: boolean) => setSubsChoice((prev) => new Map(prev).set(key, open));
    const goTo = (id: string, canShow: boolean) => {
        if (canShow && actions.busyId == null) {
            actions.goToSession(id, id);
        }
    };
    const firstHit = () => {
        for (const ws of shown.workspaces) {
            const m = ws.mains.find((x) => x.main.key === shown.first);
            if (m != null) {
                goTo(m.main.row.id, m.main.row.canShow);
                return;
            }
        }
    };
    const clearAll = () => {
        setQuery("");
        setFilters([]);
    };
    const onTreeKeyDown = (e: ReactKeyEvent) => {
        const el = (e.target as Element).closest?.(`[${ItemKeyAttr}]`) as HTMLElement;
        if (el == null || e.target !== el || e.altKey || e.ctrlKey || e.metaKey) {
            return;
        }
        const key = el.getAttribute(ItemKeyAttr);
        const move = treeMove(items, key, e.key);
        if (move.kind === "none") {
            return;
        }
        e.preventDefault();
        if (move.kind === "focus") {
            focusItem(move.key);
        } else if (move.kind === "go") {
            goTo(el.getAttribute(GoAttr), el.getAttribute(CanShowAttr) === "true");
        } else if (move.key.startsWith("ws:")) {
            if (!searching) {
                toggleWs(move.key.slice(3), move.open);
            }
        } else {
            toggleSubs(move.key.slice(2), move.open);
        }
    };

    const total = totalOf(entries);
    const waiting = totalWaiting(groups);
    const countLine = countText(
        shown,
        waiting > 0 ? t("boss.group.agentsCount", { count: total, waiting }) : String(total)
    );
    const ctx: RowsCtx = { query, actions, tabKey, hitKey, onFocusItem: setFocusKey };
    const noMatch = searching && shown.workspaces.length === 0;
    const queued = queue.waiting.length;
    const switcher = (
        <SegmentedControl
            compact
            label={t("queue.view.label")}
            selected={which}
            onSelect={(value) => setWhich(value as AgentsViewKind)}
            data-testid="brokk-agents-view-switch"
            segments={[
                {
                    value: "agents",
                    label: t("queue.view.agents"),
                    mark: <Users size={12} aria-hidden />,
                    testId: "brokk-view-agents",
                },
                {
                    value: "queue",
                    label: (
                        <>
                            {t("queue.view.queue")}
                            {queued > 0 ? (
                                <CountBadge state="draft" inline data-testid="brokk-view-queue-count">
                                    {queued}
                                </CountBadge>
                            ) : null}
                        </>
                    ),
                    title: t("queue.view.queue"),
                    mark: <ListOrdered size={12} aria-hidden />,
                    testId: "brokk-view-queue",
                },
            ]}
        />
    );
    if (which === "queue") {
        return (
            <QueueView
                now={now}
                workspaces={workspaces}
                entries={entries}
                actions={actions}
                switcher={switcher}
                onClose={onClose}
                editAtOpen={queueAim.edit}
                aimDir={queueAim.dir}
            />
        );
    }
    return (
        <PanelFrame
            id="agents"
            title={t("boss.group.panels.agents")}
            count={<NumberedText text={countLine} />}
            beside={switcher}
            bleed
            onClose={onClose}
            tools={
                loaded && entries.length > 0 ? (
                    <AgentsTools
                        query={query}
                        filters={filters}
                        chips={shown.chips}
                        searchRef={searchRef}
                        onQuery={setQuery}
                        onToggle={(bucket) => setFilters((f) => toggleBucket(f, bucket))}
                        onClearFilters={() => setFilters([])}
                        onClearAll={clearAll}
                        onEnter={() => searching && firstHit()}
                        onDown={() => items[0] != null && focusItem(tabKey || items[0].key)}
                    />
                ) : undefined
            }
        >
            {!loaded ? (
                <div className="mt-ag-loading" data-testid="boss-card-loading">
                    <DominoLoader />
                    {t("sessions.view.loading")}
                </div>
            ) : entries.length === 0 ? (
                <EmptyLine text={t("boss.group.agentsEmpty")} testId="brokk-agents-empty" />
            ) : noMatch ? (
                <NoMatch text={noMatchText(view)} onClear={clearAll} />
            ) : (
                <div ref={listRef} onKeyDown={onTreeKeyDown}>
                    <ul
                        role="tree"
                        aria-label={t("boss.agents.treeLabel")}
                        className="mt-ag-list"
                        data-testid="brokk-agents-tree"
                    >
                        {shown.workspaces.map(({ entry, mains }) => {
                            const open = searching || wsOpen(entry);
                            return (
                                <li role="none" key={entry.id} className="mt-ag-ws" data-testid="brokk-agents-ws">
                                    <WorkspaceHead
                                        entry={entry}
                                        mains={mains}
                                        query={query}
                                        open={open}
                                        searching={searching}
                                        tabbable={tabKey === wsKey(entry.id)}
                                        ctx={ctx}
                                        onToggle={() => toggleWs(entry.id, !open)}
                                    />
                                    {open ? (
                                        <div className="mt-ag-wsb">
                                            {mains.length > 0 ? (
                                                <ul role="group" className="mt-ag-mains">
                                                    {mains.map((m) => (
                                                        <MainRow
                                                            key={byBlock.get(m.main.row.blockId)?.id ?? m.main.key}
                                                            shown={m}
                                                            open={subsOpen(m)}
                                                            launchId={byBlock.get(m.main.row.blockId)?.id}
                                                            ctx={ctx}
                                                            onToggle={() => toggleSubs(m.main.key, !subsOpen(m))}
                                                        />
                                                    ))}
                                                </ul>
                                            ) : null}
                                            {!searching && entry.waiting.length > 0 ? (
                                                <ul className="mt-ag-queue" data-testid="brokk-agents-queue">
                                                    {entry.waiting.map((launch) => (
                                                        <WaitingCard
                                                            key={launch.id}
                                                            launch={launch}
                                                            line={line}
                                                            all={launches}
                                                            now={clock}
                                                        />
                                                    ))}
                                                </ul>
                                            ) : null}
                                            {!searching && entry.id === NoWorkspaceGroupId ? (
                                                <p className="mt-ag-hint" data-testid="brokk-launches-link-hint">
                                                    {t("agentQueue.noWorkspaceHint")}
                                                </p>
                                            ) : null}
                                        </div>
                                    ) : null}
                                </li>
                            );
                        })}
                    </ul>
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
