// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The Queue view of Brokk's Agents panel (FR-MC-055, #2986): everything that waits for this computer's room, agents'
// launches and heavy runs, in the one order the developer's priorities give; what runs now, never stopped to make room; and
// the launches that wait for him. He drags a task to move it, edits his priorities in place, and Brokk says in one line what
// moved, with Undo. The ranking is wavesrv's (pkg/molten/scheduler): this draws it and writes the developer's choices.

import { globalStore } from "@/app/store/jotaiStore";
import { fireAndForget } from "@/util/util";
import { useAtomValue } from "jotai";
import { Cpu, Undo2 } from "lucide-react";
import { Fragment, ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { useQueueLaunches } from "../agent-queue/agent-queue-hooks";
import { useQueueManager } from "../agent-queue/queue-hooks";
import { entriesOf, Priorities, PriorityEntry } from "../agent-queue/queue-model";
import { QueueManager } from "../agent-queue/queue-store";
import { codingAgentName } from "../coding-agent/coding-agent";
import { useLocale, useT } from "../i18n/i18n";
import { PersonPortrait } from "../sidebar/sidebar-agent-card";
import { initialOf } from "../sidebar/sidebar-agent-card-model";
import { MoltenButton } from "../suite/button";
import { GroupHeader } from "../suite/group-header";
import { Callout } from "../suite/labels";
import { DominoLoader } from "../suite/suite";
import { readWorkspaceProject } from "../workspace-project";
import { BossBubbleModel } from "./boss-store";
import type { WorkspaceEntry } from "./brokk-agents-model";
import { PanelFrame } from "./brokk-panel-frame";
import { changeAfterDrop, changeAfterEdit, ChangeLine, dropHint, taskName } from "./brokk-queue-change";
import { gapOfKey, planDrop } from "./brokk-queue-drag";
import { candidatesOf, waitingFor } from "./brokk-queue-edit";
import {
    limitRows,
    placesMoved,
    proposedSnapshot,
    queueWords,
    roomLine,
    runningAgents,
    runningViews,
    ShownRows,
    titlesByTicket,
    viewRows,
    waitingCount,
    workspaceNames,
} from "./brokk-queue-model";
import { PrioritiesEditor, PrioritiesLine } from "./brokk-queue-priorities";
import { HeavyRunRow, HeldRow, NoDrag, QueueRowItem, RunningAgentRow } from "./brokk-queue-rows";
import "./brokk-queue.css";
import type { BrokkActions } from "./use-brokk-actions";
import { useRowDrag } from "./use-row-drag";

// More than this many things running folds the band: the list of what waits is what the view is for.
const FoldRunningOver = 5;

export function QueueView({
    now,
    workspaces,
    entries,
    actions,
    switcher,
    onClose,
    editAtOpen,
    aimDir,
}: {
    now: number;
    workspaces: Map<string, Workspace>;
    entries: readonly WorkspaceEntry[];
    actions: BrokkActions;
    switcher: ReactNode;
    onClose: () => void;
    // The view opens on the editor, filled with Brokk's draft (his question was answered with a click).
    editAtOpen?: boolean;
    // The project whose tasks the view scrolls to.
    aimDir?: string;
}) {
    const t = useT();
    const locale = useLocale();
    const manager = QueueManager.getInstance();
    const { snapshot: live, loaded, unreachable } = useQueueManager();
    const launches = useQueueLaunches();
    const proposal = useAtomValue(manager.proposedAtom, { store: globalStore });
    const bossName = useAtomValue(BossBubbleModel.getInstance().nameAtom, { store: globalStore });
    const names = useMemo(() => workspaceNames(workspaces), [workspaces]);
    const w = useMemo(() => queueWords(locale, codingAgentName), [locale]);
    const snap = useMemo(() => (proposal == null ? live : proposedSnapshot(live, proposal)), [live, proposal]);
    const moved = useMemo(() => (proposal == null ? new Map<string, number>() : placesMoved(proposal)), [proposal]);

    const [editing, setEditing] = useState(false);
    const [draft, setDraft] = useState<PriorityEntry[]>([]);
    const [problem, setProblem] = useState("");
    const [busy, setBusy] = useState(false);
    const [change, setChange] = useState<ChangeLine>(null);
    const [draftNote, setDraftNote] = useState(false);
    const [showAll, setShowAll] = useState(false);
    const [runningOpen, setRunningOpen] = useState<boolean>(null);
    const listRef = useRef<HTMLUListElement>(null);
    const focusId = useRef("");

    const views = useMemo(() => viewRows(snap.waiting, snap, names, w), [snap, names, w]);
    const yours = useMemo(() => viewRows(snap.yours, snap, names, w), [snap, names, w]);
    const runningAgentRows = useMemo(() => runningAgents([...entries]), [entries]);
    const runs = useMemo(() => runningViews(snap, names, w, now), [snap, names, w, now]);
    const runningCount = runningAgentRows.length + runs.length;
    const folded = runningOpen == null ? runningCount > FoldRunningOver : !runningOpen;
    const { shown, more } = limitRows(views, showAll);
    const waiting = waitingCount(snap);

    const knownProjects = useMemo(
        () =>
            Array.from(workspaces.values())
                .map((ws) => readWorkspaceProject(ws).dir)
                .filter((dir) => dir !== ""),
        [workspaces]
    );
    const titles = useMemo(() => titlesByTicket(live), [live]);
    const candidates = useMemo(
        () => candidatesOf(live, knownProjects, draft, names),
        [live, knownProjects, draft, names]
    );
    const detailOf = (entry: PriorityEntry): string => {
        if (entry.kind === "ticket") {
            return titles.get(`${entry.dir}#${entry.ticket}`) ?? "";
        }
        const count = waitingFor(entry, [...live.waiting, ...live.yours]);
        return count > 0 ? t("queue.editor.waiting", { count }) : "";
    };

    const openEditor = () => {
        setDraft(entriesOf(live.priorities));
        setProblem("");
        setDraftNote(false);
        setEditing(true);
    };
    const openDraft = () => {
        setProblem("");
        setDraft(entriesOf(live.priorities));
        setEditing(true);
        fireAndForget(async () => {
            const drafted = await manager.draft();
            if (drafted == null) {
                return;
            }
            setDraft(entriesOf(drafted.priorities));
            setDraftNote(true);
        });
    };
    const startedEditing = useRef(false);
    useEffect(() => {
        if (editAtOpen !== true || startedEditing.current || !loaded) {
            return;
        }
        startedEditing.current = true;
        if (live.priorities.entries.length === 0) {
            openDraft();
        } else {
            openEditor();
        }
    }, [editAtOpen, loaded]);

    useEffect(() => {
        if (aimDir == null || aimDir === "" || !loaded) {
            return;
        }
        const row = Array.from(listRef.current?.querySelectorAll<HTMLElement>("[data-qrow]") ?? []).find(
            (el) => el.getAttribute("data-dir") === aimDir
        );
        row?.scrollIntoView({ block: "nearest" });
    }, [aimDir, loaded]);

    const run = (work: () => Promise<void>) =>
        fireAndForget(async () => {
            setBusy(true);
            try {
                await work();
            } finally {
                setBusy(false);
            }
        });

    const apply = () =>
        run(async () => {
            const before = live;
            const answer = await manager.setPriorities({ ...before.priorities, entries: draft });
            if (answer == null) {
                setProblem(t("queue.answer.failed"));
                return;
            }
            if (answer.status === "saved") {
                setEditing(false);
                setDraftNote(false);
                setChange(changeAfterEdit(before, globalStore.get(manager.snapshotAtom), w));
                return;
            }
            if (answer.status === "conflict") {
                setDraft(entriesOf(answer.priorities));
            }
            setProblem(t(`queue.answer.${answer.status}`, { message: answer.message ?? "" }));
        });

    const undo = () =>
        run(async () => {
            const back = change?.undo;
            if (back == null) {
                return;
            }
            setChange(null);
            if (back.kind === "priorities") {
                await manager.setPriorities(back.priorities, live.priorities.updatedat);
                return;
            }
            await manager.pin(back.ids);
        });

    const dropAt = (from: number, gap: number) =>
        run(async () => {
            const dragged = live.waiting[from];
            if (dragged == null) {
                return;
            }
            const plan = planDrop(live.waiting, from, gap, live.priorities.entries);
            if (plan.kind === "none") {
                return;
            }
            if (plan.kind === "refused") {
                setChange({ text: dropHint(plan, dragged, live.priorities.entries, names, w), movedIds: [] });
                return;
            }
            const before = live;
            if (plan.kind === "order") {
                if ((await manager.pin(plan.ids)) < 0) {
                    setChange({ text: t("queue.answer.failed"), movedIds: [] });
                    return;
                }
            } else {
                const answer = await manager.setPriorities({ ...before.priorities, entries: plan.entries });
                if (answer?.status !== "saved") {
                    setChange({
                        text: t(`queue.answer.${answer?.status ?? "failed"}`, { message: answer?.message ?? "" }),
                        movedIds: [],
                    });
                    return;
                }
            }
            focusId.current = dragged.id;
            setChange(changeAfterDrop(plan, dragged, before, globalStore.get(manager.snapshotAtom), names, w));
        });

    const { drag, handle } = useRowDrag({
        container: listRef,
        rowSelector: "[data-qrow]",
        onDrop: (from, gap) => {
            if (proposal == null) {
                dropAt(from, gap);
            }
        },
    });
    const draggedRow = drag == null ? null : live.waiting[drag.from];
    const plan =
        drag == null || draggedRow == null || proposal != null
            ? null
            : planDrop(live.waiting, drag.from, drag.gap, live.priorities.entries);
    const showsDropLine = plan != null && (plan.kind === "order" || plan.kind === "priority");

    useEffect(() => {
        if (focusId.current === "") {
            return;
        }
        const id = focusId.current;
        focusId.current = "";
        listRef.current?.querySelector<HTMLElement>(`[data-grip-id="${CSS.escape(id)}"]`)?.focus();
    }, [live.at]);

    const onGripKey = (index: number) => (e: React.KeyboardEvent<HTMLElement>) => {
        if (!e.altKey || proposal != null || (e.key !== "ArrowUp" && e.key !== "ArrowDown")) {
            return;
        }
        e.preventDefault();
        const gap = gapOfKey(e.key, index, live.waiting.length);
        if (gap >= 0) {
            dropAt(index, gap);
        }
    };

    const flashed = useMemo(() => new Set(change?.movedIds ?? []), [change]);
    const noPriorities = snap.priorities.entries.length === 0;
    const heldLaunch = (id: string) => launches.find((l) => l.id === id);

    const tools = (
        <div className="mt-ag-tools mt-qv-tools" data-testid="queue-tools">
            {editing && proposal == null ? (
                <PrioritiesEditor
                    draft={draft}
                    saved={live.priorities as Priorities}
                    names={names}
                    candidates={candidates}
                    detailOf={detailOf}
                    problem={problem}
                    busy={busy}
                    onChange={(next) => {
                        setProblem("");
                        setDraft(next);
                    }}
                    onApply={apply}
                    onCancel={() => {
                        setEditing(false);
                        setDraftNote(false);
                        setProblem("");
                    }}
                />
            ) : (
                <>
                    <PrioritiesLine
                        entries={snap.priorities.entries}
                        names={names}
                        proposed={proposal != null}
                        onEdit={proposal == null ? (noPriorities ? openDraft : openEditor) : undefined}
                    />
                    {live.room.slots.max > 0 || live.room.agents.max > 0 ? (
                        <div className="mt-qv-room" data-testid="queue-room">
                            <Cpu size={12} aria-hidden />
                            <span>{roomLine(live, w)}</span>
                        </div>
                    ) : null}
                </>
            )}
        </div>
    );

    const brokkLine =
        draftNote && editing ? (
            <BrokkLine face={initialOf(bossName)} text={t("queue.draft")} />
        ) : change != null ? (
            <BrokkLine
                face={initialOf(bossName)}
                text={change.text}
                onUndo={change.undo != null ? undo : undefined}
                busy={busy}
            />
        ) : null;

    const note =
        proposal != null ? t("queue.note.proposed") : noPriorities ? t("queue.note.arrival") : t("queue.note.inLine");

    return (
        <PanelFrame
            id="agents"
            title={t("boss.group.panels.agents")}
            count={<span>{t("queue.waiting", { count: waiting })}</span>}
            beside={switcher}
            bleed
            onClose={onClose}
            tools={tools}
        >
            {!loaded && !unreachable ? (
                <div className="mt-qv-loading" data-testid="queue-loading">
                    <DominoLoader />
                    {t("queue.loading")}
                </div>
            ) : (
                <>
                    {unreachable ? (
                        <Callout
                            tone="danger"
                            compact
                            role="status"
                            className="mt-qv-unreachable"
                            data-testid="queue-unreachable"
                        >
                            <span className="mt-qv-link-row">
                                {t("queue.unreachable")}
                                <MoltenButton
                                    type="button"
                                    variant="link"
                                    tone="accent"
                                    size="sm"
                                    onClick={() => fireAndForget(() => manager.load())}
                                >
                                    {t("agentQueue.tryAgain")}
                                </MoltenButton>
                            </span>
                        </Callout>
                    ) : null}
                    {brokkLine}
                    {runningCount > 0 ? (
                        <>
                            <GroupHeader
                                form="band"
                                className="mt-qv-band"
                                title={t("queue.band.running")}
                                count={runningCount}
                                actions={
                                    <span className="mt-qv-band-note">
                                        {folded
                                            ? `${t("queue.note.folded")} · ${t("queue.note.show")}`
                                            : runningCount > FoldRunningOver
                                              ? t("queue.note.hide")
                                              : t("queue.note.running")}
                                    </span>
                                }
                                data-fold={runningCount > FoldRunningOver ? "" : undefined}
                                data-testid="queue-band-running"
                                role={runningCount > FoldRunningOver ? "button" : undefined}
                                tabIndex={runningCount > FoldRunningOver ? 0 : undefined}
                                aria-expanded={runningCount > FoldRunningOver ? !folded : undefined}
                                onClick={runningCount > FoldRunningOver ? () => setRunningOpen(folded) : undefined}
                                onKeyDown={(e) => {
                                    if (runningCount > FoldRunningOver && (e.key === "Enter" || e.key === " ")) {
                                        e.preventDefault();
                                        setRunningOpen(folded);
                                    }
                                }}
                            />
                            {folded ? null : (
                                <>
                                    {runningAgentRows.map((agent) => (
                                        <RunningAgentRow
                                            key={agent.key}
                                            agent={agent}
                                            onGo={() =>
                                                agent.canShow && actions.goToSession(agent.sessionId, agent.sessionId)
                                            }
                                        />
                                    ))}
                                    {runs.map((run_) => (
                                        <HeavyRunRow key={run_.id} run={run_} />
                                    ))}
                                </>
                            )}
                        </>
                    ) : null}
                    {views.length === 0 && yours.length === 0 ? (
                        <div className="mt-qv-empty" data-testid="queue-empty">
                            <b>{t("queue.empty.title")}</b>
                            <br />
                            {t("queue.empty.body")}
                        </div>
                    ) : null}
                    {views.length > 0 ? (
                        <>
                            <GroupHeader
                                form="band"
                                className="mt-qv-band"
                                title={t("queue.band.inLine")}
                                count={views.length}
                                actions={<span className="mt-qv-band-note">{note}</span>}
                                data-testid="queue-band-line"
                            />
                            <ul className="mt-qv-list" ref={listRef} data-testid="queue-list">
                                {shown.map((view, i) => {
                                    const here = drag?.from === i;
                                    return (
                                        <Fragment key={view.id}>
                                            {showsDropLine &&
                                            drag?.gap === i &&
                                            i !== drag.from &&
                                            i !== drag.from + 1 ? (
                                                <li
                                                    className="mt-qv-dropline"
                                                    aria-hidden
                                                    data-testid="queue-dropline"
                                                />
                                            ) : null}
                                            <li
                                                className="mt-qv-slot"
                                                data-qrow=""
                                                data-dir={view.row.dir ?? ""}
                                                data-hole={here ? "" : undefined}
                                            >
                                                <QueueRowItem
                                                    view={view}
                                                    name={taskName(view.row, w)}
                                                    flash={flashed.has(view.id)}
                                                    places={moved.get(view.id) ?? 0}
                                                    drag={
                                                        here && draggedRow != null && plan != null
                                                            ? {
                                                                  dragging: true,
                                                                  dy: drag.dy,
                                                                  hint: dropHint(
                                                                      plan,
                                                                      draggedRow,
                                                                      live.priorities.entries,
                                                                      names,
                                                                      w
                                                                  ),
                                                                  refused: plan.kind === "refused",
                                                              }
                                                            : NoDrag
                                                    }
                                                    handle={handle(i)}
                                                    movable={proposal == null && view.draggable}
                                                    onKey={onGripKey(i)}
                                                />
                                            </li>
                                        </Fragment>
                                    );
                                })}
                                {showsDropLine && drag?.gap === shown.length && shown.length !== drag.from + 1 ? (
                                    <li className="mt-qv-dropline" aria-hidden data-testid="queue-dropline" />
                                ) : null}
                            </ul>
                            {more > 0 ? (
                                <div className="mt-qv-more" data-testid="queue-more">
                                    <span>{t("queue.more", { count: more })}</span>
                                    <span>·</span>
                                    <MoltenButton
                                        type="button"
                                        variant="link"
                                        tone="accent"
                                        size="sm"
                                        onClick={() => setShowAll(true)}
                                    >
                                        {t("queue.showAll")}
                                    </MoltenButton>
                                </div>
                            ) : showAll && views.length > ShownRows ? (
                                <div className="mt-qv-more">
                                    <MoltenButton
                                        type="button"
                                        variant="link"
                                        tone="accent"
                                        size="sm"
                                        onClick={() => setShowAll(false)}
                                    >
                                        {t("queue.showFewer")}
                                    </MoltenButton>
                                </div>
                            ) : null}
                        </>
                    ) : null}
                    {yours.length > 0 ? (
                        <>
                            <GroupHeader
                                form="band"
                                className="mt-qv-band"
                                title={t("queue.band.yours")}
                                count={yours.length}
                                data-testid="queue-band-yours"
                            />
                            <ul className="mt-qv-list" data-testid="queue-yours">
                                {yours.map((view) => (
                                    <li className="mt-qv-slot" key={view.id}>
                                        <HeldRow view={view} launch={heldLaunch(view.id)} />
                                    </li>
                                ))}
                            </ul>
                        </>
                    ) : null}
                </>
            )}
        </PanelFrame>
    );
}

function BrokkLine({ face, text, onUndo, busy }: { face: string; text: string; onUndo?: () => void; busy?: boolean }) {
    const t = useT();
    return (
        <div className="mt-qv-line" role="status" data-testid="queue-brokk-line">
            <PersonPortrait initial={face} />
            <span className="mt-qv-line-text">{text}</span>
            {onUndo != null ? (
                <MoltenButton
                    type="button"
                    variant="link"
                    tone="accent"
                    size="sm"
                    disabled={busy}
                    data-testid="queue-undo"
                    onClick={onUndo}
                >
                    <Undo2 size={12} aria-hidden />
                    {t("queue.undo")}
                </MoltenButton>
            ) : null}
        </div>
    );
}
