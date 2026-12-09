// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The rail's dots at the foot of the sidebar (FR-MC-031): one per workspace, reordered by drag, and the pending
// dot of the workspace being created.

import { makeORef, useWaveObjectValue } from "@/app/store/wos";
import { isMacOS } from "@/util/platformutil";
import { cn, fireAndForget } from "@/util/util";
import { useAtomValue } from "jotai";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { agentCallName, agentStateMessage } from "../agent-state-model";
import { AgentStates } from "../agent-state-store";
import { useT, useTCount } from "../i18n/i18n";
import { coffeeCondition } from "../keepawake-model";
import { KeepAwakeModel } from "../keepawake-store";
import { usePlatform } from "../keepawake-ui";
import { unreadByWorkspace } from "../notifications-model";
import { MoltentermNotifications } from "../notifications-store";
import { formatKeys } from "../shortcuts/format";
import { TipOwnAttr } from "../suite/tips-model";
import { colourChoiceCss, colourChoiceForeground, colourStops } from "../workspace-colour";
import { openWorkspaceEditor } from "../workspace-edit";
import { moveWorkspace, neighbourMove, RailMove, slotMove } from "../workspace-order";
import { WorkspaceRailEntry } from "../workspace-rail-model";
import { CreateDraft, pendingLetter } from "./sidebar-create-model";
import { workspaceJumpKeys } from "./sidebar-keys";
import { dotDropSlot, dotMoveKey } from "./sidebar-model";
import { SidebarModel } from "./sidebar-store";
import { centredScroll, manyDots } from "./sidebar-swipe";
import { cancelSwitchIntent, notifySwitchIntent, switchDirection, switchFromSidebar } from "./sidebar-switch";
import { showMenuUnder, workspaceMenuFor } from "./sidebar-workspace-menus";
import type { SidebarWorkspaces } from "./sidebar-workspaces";
import { WorkspaceDotPopover } from "./workspace-dot-popover";
import {
    dotAttention,
    dotClaimsTip,
    DotPopoverHover,
    dotPopoverProject,
    dotShowsPopover,
} from "./workspace-dot-popover-model";
import { snapRipplesOf, workspaceDotLook } from "./workspace-dot-ripple";
import { filterEntries, WorkspaceLetterFilter } from "./workspace-letter-filter";

const DragThresholdPx = 4;

type DotDrag = {
    // How far the dragged dot is drawn from its slot; null when it is not dragged.
    offsetX: number;
    onPointerDown: (e: React.PointerEvent<HTMLButtonElement>) => void;
    takeClick: () => boolean;
    onMoveKey: (direction: -1 | 1) => void;
};

type DotHoverProps = {
    shown: boolean;
    // A dot of the row is being dragged: no popover.
    dragging: boolean;
    onEnter: () => void;
    onOut: () => void;
    onLeave: () => void;
};

function WorkspaceDot({
    entry,
    workspaces,
    unread,
    drag,
    place,
    current,
    hover,
}: {
    entry: WorkspaceRailEntry;
    workspaces: SidebarWorkspaces;
    unread: number;
    drag: DotDrag;
    hover: DotHoverProps;
    // Its place in the row (1 = first), for its ⌥N key.
    place: number;
    // Drawn as the current square: the workspace on screen, unless the new-workspace page holds the row's pending dot.
    current: boolean;
}) {
    const t = useT();
    const tc = useTCount();
    const platform = usePlatform();
    const [workspace] = useWaveObjectValue<Workspace>(makeORef("workspace", entry.id));
    const agent = useAtomValue(AgentStates.getInstance().workspaceAtom(entry.id));
    const working = useAtomValue(AgentStates.getInstance().workspaceWorkingAtom(entry.id));
    const coffee = useAtomValue(KeepAwakeModel.getInstance().coffeeAtom(entry.id));
    const [anchor, setAnchor] = useState<HTMLButtonElement>(null);
    const choice = workspace?.color ?? entry.color;
    const stops = colourStops(choice);
    const paint = stops.length > 0 ? colourChoiceCss(choice) : "var(--color-secondary)";
    const ringColour = stops[0] ?? "var(--color-secondary)";
    const letterColour = stops.length > 0 ? colourChoiceForeground(choice) : "black";
    const waiting = agent?.state === "waiting";
    const { ring, ripple } = workspaceDotLook({ active: entry.active, unread, waiting, working });
    const letter = (Array.from(entry.name ?? "")[0] ?? "").toUpperCase();
    const attention = dotAttention(
        {
            unread,
            waitingAgent: waiting ? agentCallName(agent, "") : null,
            waitingMessage: waiting ? agentStateMessage(agent) : "",
            working,
            keptAwake: coffee != null ? coffeeCondition() : null,
        },
        { t, tc }
    );
    const label = [entry.name, ...attention].join(" · ");
    const showPopover = dotShowsPopover({
        hovered: hover.shown,
        dragging: hover.dragging,
        current,
        attention: attention.length,
    });
    const tipClaim = dotClaimsTip({ current, attention: attention.length }) ? { [TipOwnAttr]: "" } : null;
    const onClick = (e: React.MouseEvent<HTMLButtonElement>) => {
        if (drag.takeClick()) {
            return;
        }
        if (!entry.active) {
            switchFromSidebar(
                entry.id,
                switchDirection(
                    workspaces.entries.map((w) => w.id),
                    workspaces.entries.find((w) => w.active)?.id,
                    entry.id
                )
            );
            return;
        }
        if (!current) {
            SidebarModel.getInstance().cancelCreate();
            return;
        }
        if (!entry.saved) {
            openWorkspaceEditor(entry.id, e.currentTarget);
        }
    };
    return (
        <button
            ref={setAnchor}
            type="button"
            role="tab"
            aria-selected={entry.active}
            aria-label={label}
            data-testid="sidebar-workspace-dot"
            data-workspace-id={entry.id}
            data-mt-shortcut={place <= 9 ? "workspace-jump" : undefined}
            data-mt-shortcut-n={place <= 9 ? place : undefined}
            {...tipClaim}
            className={cn(
                "mt-sb-dot relative flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center border-0 bg-transparent p-0",
                current && "is-on",
                ring && "has-ring",
                ripple && "is-working",
                drag.offsetX != null && "z-10"
            )}
            style={
                {
                    ["--mt-sb-dot-colour" as string]: ringColour,
                    transform: drag.offsetX != null ? `translateX(${drag.offsetX}px)` : undefined,
                } as React.CSSProperties
            }
            onClick={onClick}
            onPointerEnter={hover.onEnter}
            onPointerLeave={hover.onOut}
            onFocus={hover.onEnter}
            onBlur={(e) => {
                const next = e.relatedTarget as HTMLElement;
                if (next?.closest?.("[data-testid='sidebar-workspace-dots']") != null) {
                    return;
                }
                hover.onLeave();
            }}
            onPointerDown={(e) => {
                hover.onOut();
                if (entry.saved) {
                    drag.onPointerDown(e);
                }
            }}
            onKeyDown={(e) => {
                const direction = dotMoveKey(e);
                if (direction == null || !entry.saved) {
                    return;
                }
                e.preventDefault();
                e.stopPropagation();
                drag.onMoveKey(direction);
            }}
            onContextMenu={(e) => {
                e.preventDefault();
                if (!entry.saved) {
                    return;
                }
                const anchor = e.currentTarget;
                showMenuUnder(anchor, workspaceMenuFor(entry, workspaces.entries, anchor, platform, t));
            }}
        >
            <i className="font-semibold" style={{ background: paint, color: letterColour }}>
                {current ? letter : null}
            </i>
            {showPopover && anchor != null ? (
                <WorkspaceDotPopover
                    anchor={anchor}
                    name={entry.name}
                    stops={stops}
                    project={dotPopoverProject(workspace)}
                    attention={attention}
                    keys={place <= 9 ? formatKeys(workspaceJumpKeys(place, isMacOS())) : ""}
                />
            ) : null}
        </button>
    );
}

function moveWorkspaceDot(move: RailMove, refocus: boolean) {
    if (move == null) {
        return;
    }
    fireAndForget(async () => {
        try {
            await moveWorkspace(move);
        } catch (err) {
            console.log("moving a workspace dot:", err);
        }
        if (refocus) {
            requestAnimationFrame(() =>
                document
                    .querySelector<HTMLElement>(
                        `[data-testid='sidebar-workspace-dot'][data-workspace-id="${CSS.escape(move.workspaceid)}"]`
                    )
                    ?.focus()
            );
        }
    });
}

// The rail's reorder, on the dots (FR-MC-031): drag a dot sideways, or ⌥⇧ and an arrow on the focused one. wavesrv keeps
// the order and sorts the list by it.
export function WorkspaceDots({ workspaces }: { workspaces: SidebarWorkspaces }) {
    const t = useT();
    const draft = useAtomValue(SidebarModel.getInstance().createDraftAtom);
    const letter = useAtomValue(WorkspaceLetterFilter.getInstance().letterAtom);
    const notifications = useAtomValue(MoltentermNotifications.getInstance().shownEntriesAtom);
    const unread = unreadByWorkspace(notifications);
    const rowRef = useRef<HTMLDivElement>(null);
    const [dragging, setDragging] = useState<{ id: string; offsetX: number }>(null);
    const [hoverId, setHoverId] = useState<string>(null);
    const hoverRef = useRef<DotPopoverHover>(null);
    if (hoverRef.current == null) {
        hoverRef.current = new DotPopoverHover(setHoverId);
    }
    useEffect(() => () => hoverRef.current.dispose(), []);
    const suppressClickRef = useRef<string>(null);
    const savedIdsRef = useRef(workspaces.savedIds);
    savedIdsRef.current = workspaces.savedIds;
    const startDrag = (id: string) => (e: React.PointerEvent<HTMLButtonElement>) => {
        if (e.button !== 0) {
            return;
        }
        const startX = e.clientX;
        let started = false;
        const centres = Array.from(
            rowRef.current?.querySelectorAll<HTMLElement>("[data-testid='sidebar-workspace-dot']") ?? []
        )
            .filter((el) => savedIdsRef.current.includes(el.dataset.workspaceId))
            .map((el) => {
                const r = el.getBoundingClientRect();
                return { id: el.dataset.workspaceId, x: r.left + r.width / 2 };
            });
        const onMove = (ev: PointerEvent) => {
            if (!started && Math.abs(ev.clientX - startX) < DragThresholdPx) {
                return;
            }
            started = true;
            setDragging({ id, offsetX: ev.clientX - startX });
        };
        const onUp = (ev: PointerEvent) => {
            document.removeEventListener("pointermove", onMove);
            document.removeEventListener("pointerup", onUp);
            setDragging(null);
            if (!started) {
                return;
            }
            suppressClickRef.current = id;
            const own = centres.find((c) => c.id === id);
            const slot = dotDropSlot(centres, id, (own?.x ?? startX) + ev.clientX - startX);
            moveWorkspaceDot(slotMove(savedIdsRef.current, id, slot), false);
        };
        document.addEventListener("pointermove", onMove);
        document.addEventListener("pointerup", onUp);
    };
    const dragOf = (id: string): DotDrag => ({
        offsetX: dragging?.id === id ? dragging.offsetX : null,
        onPointerDown: startDrag(id),
        takeClick: () => {
            const taken = suppressClickRef.current === id;
            suppressClickRef.current = null;
            return taken;
        },
        onMoveKey: (direction) => moveWorkspaceDot(neighbourMove(savedIdsRef.current, id, direction), true),
    });
    const hoverOf = (id: string): DotHoverProps => ({
        shown: hoverId === id,
        dragging: dragging != null,
        onEnter: () => {
            hoverRef.current.enter(id);
            notifySwitchIntent(id);
        },
        onOut: () => {
            hoverRef.current.out();
            cancelSwitchIntent();
        },
        onLeave: () => {
            hoverRef.current.leave();
            cancelSwitchIntent();
        },
    });
    const shown = filterEntries(workspaces.entries, (w) => w.name, letter);
    const pendingShown = draft != null && letter == null;
    const count = shown.length + (pendingShown ? 1 : 0);
    const many = manyDots(count);
    const activeId = workspaces.entries.find((e) => e.active)?.id;
    const centredOnceRef = useRef(false);
    // The current square (or the pending dot) stays in the middle of a row that scrolls. A filtered row starts at its
    // first match, so every match it keeps stays in view.
    useLayoutEffect(() => {
        const row = rowRef.current;
        if (row == null) {
            return;
        }
        if (letter != null) {
            row.scrollTo({ left: 0, behavior: "instant" });
            return;
        }
        if (!many) {
            return;
        }
        const on = row.querySelector<HTMLElement>(".mt-sb-dot.is-on");
        if (on == null) {
            return;
        }
        const rowRect = row.getBoundingClientRect();
        const onRect = on.getBoundingClientRect();
        const left = centredScroll(
            onRect.left - rowRect.left + row.scrollLeft,
            onRect.width,
            row.clientWidth,
            row.scrollWidth
        );
        // A tab view opens on its workspace already centred; the row glides only for a change made here (the pending
        // dot).
        row.scrollTo({ left, behavior: centredOnceRef.current ? "smooth" : "instant" });
        centredOnceRef.current = true;
    }, [many, activeId, count, draft != null, letter]);
    return (
        <div
            ref={rowRef}
            role="tablist"
            aria-label={t("rail.workspaces")}
            data-tip={t("rail.letterHint")}
            className={cn(
                "mt-sb-dots flex min-w-0 flex-1 items-center gap-0.5",
                many ? "is-many" : "justify-center overflow-hidden"
            )}
            data-testid="sidebar-workspace-dots"
            data-many={many ? "true" : undefined}
            onPointerLeave={() => hoverRef.current.leave()}
            onAnimationStart={snapRipplesOf}
        >
            {letter != null ? (
                <span
                    data-testid="sidebar-letter-chip"
                    data-tip={t("rail.letterChip", { letter: letter.toUpperCase() })}
                    className="shrink-0 rounded-4 border border-line px-1.5 text-11 leading-5 font-semibold text-primary"
                >
                    {letter.toUpperCase()}
                </span>
            ) : null}
            {letter != null && shown.length === 0 ? (
                <span data-testid="sidebar-letter-none" className="shrink-0 text-11 text-muted">
                    {t("rail.letterNone")}
                </span>
            ) : null}
            {shown.map((entry) => (
                <WorkspaceDot
                    key={entry.id}
                    entry={entry}
                    workspaces={workspaces}
                    unread={unread.get(entry.id) ?? 0}
                    drag={dragOf(entry.id)}
                    hover={hoverOf(entry.id)}
                    place={workspaces.entries.indexOf(entry) + 1}
                    current={entry.active && draft == null}
                />
            ))}
            {pendingShown ? <PendingDot draft={draft} /> : null}
        </div>
    );
}

// The workspace the new-workspace page is making: its slot at the end of the row, in the colour and with the letter
// typed so far. A press brings the focus back to the form.
function PendingDot({ draft }: { draft: CreateDraft }) {
    const t = useT();
    const label = t("sidebar.create.pending");
    return (
        <button
            type="button"
            role="tab"
            aria-selected
            aria-label={label}
            data-tip={label}
            data-testid="sidebar-pending-dot"
            className="mt-sb-dot is-on is-new relative flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center border-0 bg-transparent p-0"
            onClick={() => document.querySelector<HTMLInputElement>("[data-testid='sidebar-create-name']")?.focus()}
        >
            <i
                className="font-semibold"
                style={{ background: colourChoiceCss(draft.colour), color: colourChoiceForeground(draft.colour) }}
            >
                {pendingLetter(draft.name)}
            </i>
        </button>
    );
}
