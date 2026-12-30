// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The sidebar's agents (FR-SHELL-084, FR-SHELL-163): one card per agent of the workspace, between the pinned views and the
// temporary ones. A card is a person's, not a view's: a medallion with the agent's initial, its first name, and what it
// does as a sentence on the heat scale; its fold opens what it works on, its sub-agents, the services it left running,
// the agents it is linked to, then the link to everything about it (sidebar-agent-card.tsx). Tools, MCP servers, pages and
// commands stay in that window, not in the card. An agent whose turn ended with only services left runs is not at work
// (#2583): its card shows its own state, a calm plug and what runs, and it is not among the active ones.
// Any of these rows can carry the developer's own short note (agent-note-ui.tsx, #2008).

import { ContextMenuModel } from "@/app/store/contextmenu";
import { getBlockMetaKeyAtom } from "@/app/store/global";
import { globalStore } from "@/app/store/jotaiStore";
import { cn, fireAndForget } from "@/util/util";
import { atom, useAtomValue } from "jotai";
import { Plug, Users } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import { agentFactsLine, agentRunFacts } from "../agent-facts";
import { goToAgent } from "../agent-info/agent-info-hooks";
import { AgentInfoModel } from "../agent-info/agent-info-store";
import { AgentNameLockMark } from "../agent-name-lock-mark";
import { AgentPortrait } from "../agent-portrait";
import { agentStateLabel, agentStateMark, agentStateMessage, type AgentStateInfo } from "../agent-state-model";
import { t, useT, useTCount } from "../i18n/i18n";
import { AgentAccountScope } from "../settings/agent-accounts-lazy";
import { MoltenButton } from "../suite/button";
import { CountBadge } from "../suite/labels";
import { noteKey } from "./agent-note-model";
import { AgentNotesModel } from "./agent-note-store";
import {
    AgentNoteField,
    agentNoteMenuItems,
    AgentNoteTag,
    useAgentNote,
    useNoteEditing,
    useNoteRefocus,
    type NoteSubject,
} from "./agent-note-ui";
import { projectIdOfAgent } from "./project-activity";
import { AgentAccountSlot, AgentCardBody, AgentStateLine, WorkingDominoes } from "./sidebar-agent-card";
import { agentCardSentence, initialOf } from "./sidebar-agent-card-model";
import { agentGroups } from "./sidebar-agents-group";
import {
    agentProjectLabel,
    agentRowLook,
    agentRowTarget,
    agentServiceLine,
    type AgentProjectLabel,
    type AgentTreeSection,
} from "./sidebar-agents-model";
import { arrivalOrder, canMove, orderAgents } from "./sidebar-agents-order";
import { AgentOrderModel } from "./sidebar-agents-order-store";
import "./sidebar-agents.css";
import { SidebarGlyph } from "./sidebar-icons";
import { projectLabel, type WorkspaceProjectEntry } from "./workspace-projects";

export { AgentGlyph, LinkedLeaf, SubagentLeaf, WorkingDominoes } from "./sidebar-agent-card";

// The same threshold as the views' drag (sidebar-drag.ts), without loading the views' store.
const AgentDragThresholdPx = 4;

// A lead whose sub-agents work (#2502, FR-SHELL-084): how many, on the people glyph, so the card says it at a glance. A
// lead that works only through its sub-agents (its own turn ended) also says it in the action colour on its second line.
export function SubagentsCount({ count }: { count: number }) {
    const tc = useTCount();
    const label = tc("sidebar.agents.atWork", count);
    return (
        <span
            className={cn("mt-sb-acard-subs", count >= 10 && "is-wide")}
            role="status"
            aria-label={label}
            data-tip={label}
            data-testid="sidebar-agent-subs-pill"
        >
            <Users aria-hidden="true" />
            <CountBadge state="running" aria-hidden>
                {count}
            </CountBadge>
        </span>
    );
}

// A service the agent left running (#2583, FR-SHELL-084): a calm plug where the dominoes would be, not animated. It says
// which services run and that they do not count as active.
export function ServiceMark({ label }: { label: string }) {
    const t = useT();
    return (
        <span
            className="mt-sb-agent-svc"
            role="img"
            aria-label={label}
            data-tip={t("sidebar.agents.serviceTitle")}
            data-testid="sidebar-agent-service"
        >
            <Plug size={13} strokeWidth={1.8} aria-hidden="true" />
        </span>
    );
}

export function agentInitial(info: AgentStateInfo): string {
    const name = (info?.firstname || info?.agentname || info?.agent || "?").trim();
    return (Array.from(name)[0] ?? "?").toUpperCase();
}

export function AgentAvatar({ info, large }: { info: AgentStateInfo; large?: boolean }) {
    const look = agentRowLook(info);
    return (
        <span className={cn("mt-sb-av", `is-${look}`, large && "is-large")} aria-hidden>
            {agentInitial(info)}
        </span>
    );
}

// The second line: what MoltenTerm or the agent says it is doing, else its state.
export function agentDoing(info: AgentStateInfo): string {
    return agentStateMessage(info) || agentStateLabel(info?.state ?? "idle");
}

export function agentDisplayName(info: AgentStateInfo): string {
    return (info?.firstname || info?.agentname || info?.agent || "").trim();
}

// The name line: the first name, then the agent's project as a label chip when the workspace holds several (#1746). The
// chip takes the ellipsis; the first name stays whole unless it alone outgrows the row.
export function AgentNameLine({
    name,
    label,
    lockedFor,
}: {
    name: string;
    label: AgentProjectLabel;
    // The project folder the first name is locked for (#2324): a small lock follows the name.
    lockedFor?: string;
}) {
    const t = useT();
    const lock = lockedFor ? <AgentNameLockMark name={name} folder={lockedFor} /> : null;
    if (label == null) {
        if (lock == null) {
            return <span className="mt-sb-agent-nm">{name}</span>;
        }
        return (
            <span className="mt-sb-agent-nm-line">
                <span className="mt-sb-agent-nm">{name}</span>
                {lock}
            </span>
        );
    }
    const title = label.outside
        ? t("sidebar.agents.outsideTitle", { folder: label.text })
        : t("sidebar.agents.projectTitle", { project: label.text });
    return (
        <span className="mt-sb-agent-nm-line">
            <span className="mt-sb-agent-nm">{name}</span>
            {lock}
            <span
                className={cn("mt-sb-agent-proj", label.outside && "is-outside")}
                data-tip={title}
                data-testid="sidebar-agent-project"
                data-outside={label.outside ? "true" : undefined}
            >
                {label.text}
            </span>
        </span>
    );
}

// Where an agent card stands in the developer's order (#2296): the ids of the list as shown and of its project group,
// the drop mark a drag puts on it, and the drag's hooks.
type AgentRowOrder = {
    shown: string[];
    group: string[];
    drop: "before" | "after" | null;
    dragged: boolean;
    startDrag: (e: React.MouseEvent, id: string, group: string[]) => void;
    takeClick: (id: string) => boolean;
};

// Move up and Move down first when the project holds other agents, then the note's items (#2008).
export function agentRowMenuItems(
    subject: NoteSubject,
    hasNote: boolean,
    order: { shown: string[]; group: string[] },
    blockId: string
): ContextMenuItem[] {
    const notes = agentNoteMenuItems(subject, hasNote);
    if ((order?.group?.length ?? 0) < 2) {
        return notes;
    }
    const model = AgentOrderModel.getInstance();
    const step = (delta: -1 | 1): ContextMenuItem => ({
        label: t(delta < 0 ? "sidebar.agents.order.up" : "sidebar.agents.order.down"),
        icon: delta < 0 ? "arrow-up" : "arrow-down",
        enabled: canMove(order.group, blockId, delta),
        click: () => model.moveStep(subject.workspaceId, order.shown, order.group, blockId, delta),
    });
    return [step(-1), step(1), { type: "separator" }, ...notes];
}

function showAgentRowMenu(e: React.MouseEvent, subject: NoteSubject, order: AgentRowOrder, blockId: string) {
    const hasNote = globalStore.get(AgentNotesModel.getInstance().noteAtom(subject.workspaceId, subject.key)) !== "";
    ContextMenuModel.getInstance().showContextMenu(agentRowMenuItems(subject, hasNote, order, blockId), e);
}

// The card under the pointer a drag may land on: one of the dragged agent's own group, never another project's.
function agentDropAt(x: number, y: number, group: string[], dragged: string): { target: string; after: boolean } {
    const el = document.elementFromPoint(x, y)?.closest<HTMLElement>("[data-agent-drop]");
    const target = el?.getAttribute("data-block-id");
    if (target == null || target === dragged || !group.includes(target)) {
        return null;
    }
    const rect = el.getBoundingClientRect();
    return { target, after: y > rect.top + rect.height / 2 };
}

type AgentDrag = { id: string; target: string; after: boolean };

// Dragging an agent card within its project group: past a few pixels it follows the pointer; on release it moves the
// agent, and the click that ends the drag does not open its view.
function useAgentDrag(workspaceId: string, shown: string[]) {
    const [drag, setDrag] = useState<AgentDrag>(null);
    const ended = useRef<string>(null);
    const startDrag = (e: React.MouseEvent, id: string, group: string[]) => {
        if (e.button !== 0 || group.length < 2) {
            return;
        }
        const startX = e.clientX;
        const startY = e.clientY;
        let started = false;
        let hit: { target: string; after: boolean } = null;
        const onMove = (ev: MouseEvent) => {
            if (!started) {
                if (Math.hypot(ev.clientX - startX, ev.clientY - startY) < AgentDragThresholdPx) {
                    return;
                }
                started = true;
            }
            hit = agentDropAt(ev.clientX, ev.clientY, group, id);
            setDrag({ id, target: hit?.target ?? null, after: hit?.after ?? false });
        };
        const onUp = () => {
            document.removeEventListener("mousemove", onMove);
            document.removeEventListener("mouseup", onUp);
            setDrag(null);
            if (!started) {
                return;
            }
            ended.current = id;
            if (hit != null) {
                AgentOrderModel.getInstance().moveTo(workspaceId, shown, group, id, hit.target, hit.after);
            }
        };
        document.addEventListener("mousemove", onMove);
        document.addEventListener("mouseup", onUp);
    };
    const takeClick = (id: string) => {
        const taken = ended.current === id;
        ended.current = null;
        return taken;
    };
    return { drag, startDrag, takeClick };
}

function AgentBlock({
    info,
    active,
    projects,
    grouped,
    order,
}: {
    info: AgentStateInfo;
    active: boolean;
    projects: WorkspaceProjectEntry[];
    grouped: boolean;
    order: AgentRowOrder;
}) {
    const t = useT();
    const tc = useTCount();
    const tree = useAtomValue(AgentInfoModel.getInstance().treeAtom(info.blockid));
    const folder = useAtomValue(getBlockMetaKeyAtom(info.blockid, "cmd:cwd")) ?? "";
    const open = !!tree?.open;
    const look = agentRowLook(info);
    const name = agentDisplayName(info);
    const serviceLine = agentServiceLine(t, tc, info);
    const doing = serviceLine || agentDoing(info);
    const subs = info.subagents ?? 0;
    const label = grouped ? null : agentProjectLabel(folder, projects);
    const go = () => fireAndForget(() => goToAgent(agentRowTarget(info)));
    const toggleLabel = t(open ? "sidebar.agents.collapse" : "sidebar.agents.expand", { name });
    const subject: NoteSubject = {
        kind: "agent",
        at: `row:${info.blockid}`,
        workspaceId: info.workspaceid,
        key: noteKey(info.blockid),
        name,
    };
    const note = useAgentNote(subject.workspaceId, subject.key);
    const editing = useNoteEditing(subject.at);
    const rowRef = useRef<HTMLDivElement>(null);
    useNoteRefocus(subject.at, editing, rowRef);
    return (
        <AgentAccountScope info={info}>
            <div
                data-testid="sidebar-agent"
                data-block-id={info.blockid}
                data-agent-drop=""
                data-state={look}
                data-folded={open ? undefined : ""}
                data-current={active ? "" : undefined}
                className={cn(
                    "mt-sb-agent mt-sb-acard",
                    `is-${look}`,
                    info.background === true && subs > 0 && "is-subs",
                    serviceLine !== "" && "is-service",
                    editing && "is-noting",
                    order.drop === "before" && "is-drop-before",
                    order.drop === "after" && "is-drop-after",
                    order.dragged && "mt-sb-dragged"
                )}
            >
                <div
                    className="mt-sb-acard-top"
                    onContextMenu={(e) => showAgentRowMenu(e, subject, order, info.blockid)}
                >
                    {/* The head is the one button: the fold beside it and the note's field are not inside it. */}
                    <div
                        ref={rowRef}
                        role={editing ? undefined : "button"}
                        tabIndex={editing ? undefined : 0}
                        className="mt-sb-acard-head"
                        aria-current={active ? "true" : undefined}
                        data-tip={[
                            t("sidebar.agents.goTo", { name }),
                            `${agentStateLabel(info.state)}${doing !== agentStateLabel(info.state) ? ` · ${doing}` : ""}`,
                            serviceLine !== "" ? t("sidebar.agents.serviceTitle") : "",
                            agentFactsLine(agentRunFacts(info)),
                        ]
                            .filter(Boolean)
                            .join("\n")}
                        data-testid="sidebar-agent-row"
                        data-state={look}
                        onMouseDown={editing ? undefined : (e) => order.startDrag(e, info.blockid, order.group)}
                        onClick={
                            editing
                                ? undefined
                                : () => {
                                      if (!order.takeClick(info.blockid)) {
                                          go();
                                      }
                                  }
                        }
                        onKeyDown={
                            editing
                                ? undefined
                                : (e) => {
                                      if ((e.key === "Enter" || e.key === " ") && e.target === e.currentTarget) {
                                          e.preventDefault();
                                          go();
                                      } else if (e.key === "ArrowRight" && !open) {
                                          AgentInfoModel.getInstance().toggleTree(info.blockid);
                                      } else if (e.key === "ArrowLeft" && open) {
                                          AgentInfoModel.getInstance().toggleTree(info.blockid);
                                      }
                                  }
                        }
                    >
                        <AgentPortrait initial={initialOf(name)} agent={info.agent} mark={agentStateMark(info.state)} />
                        {editing ? (
                            <AgentNoteField at={subject.at} name={name} initial={note} />
                        ) : (
                            <>
                                <span className="mt-sb-acard-tx mt-sb-agent-tx">
                                    <span className="mt-sb-acard-l1">
                                        <AgentNameLine name={name} label={label} lockedFor={info.namelockedfor} />
                                        <AgentAccountSlot place="tag" name={name} />
                                    </span>
                                    <AgentStateLine sentence={agentCardSentence(doing)} />
                                </span>
                                {note !== "" ? <AgentNoteTag text={note} /> : null}
                                <span className="mt-sb-acard-end">
                                    {look === "working" && subs > 0 ? <SubagentsCount count={subs} /> : null}
                                    {look === "working" ? <WorkingDominoes label={agentStateLabel("working")} /> : null}
                                    {serviceLine !== "" ? <ServiceMark label={serviceLine} /> : null}
                                </span>
                            </>
                        )}
                    </div>
                    <MoltenButton
                        variant="icon"
                        size="sm"
                        className="mt-sb-acard-fold"
                        aria-label={toggleLabel}
                        data-tip={toggleLabel}
                        aria-expanded={open}
                        data-testid="sidebar-agent-twisty"
                        onMouseDown={(e) => e.stopPropagation()}
                        onClick={(e) => {
                            e.stopPropagation();
                            AgentInfoModel.getInstance().toggleTree(info.blockid);
                        }}
                    >
                        <SidebarGlyph name="chev" size={13} />
                    </MoltenButton>
                </div>
                {open ? (
                    <AgentCardBody
                        info={info}
                        name={name}
                        shut={(tree?.shut ?? {}) as Partial<Record<AgentTreeSection, boolean>>}
                        onTerminal={go}
                    />
                ) : null}
            </div>
        </AgentAccountScope>
    );
}

// The folder of each agent's terminal, read from its block: the groups follow a terminal that changes folder (#1867).
function useAgentFolders(agents: AgentStateInfo[]): Record<string, string> {
    const ids = (agents ?? []).map((a) => a.blockid).join(",");
    const foldersAtom = useMemo(
        () =>
            atom((get) =>
                Object.fromEntries(
                    ids
                        .split(",")
                        .filter((id) => id !== "")
                        .map((id): [string, string] => [id, get(getBlockMetaKeyAtom(id, "cmd:cwd")) ?? ""])
                )
            ),
        [ids]
    );
    return useAtomValue(foldersAtom);
}

// The separator that opens a project's group (FR-SHELL-084, #1867): a thin rule, and the project's name where the
// temporary views' "Close all" row sits. Not a button.
function AgentGroupSeparator({ name }: { name: string }) {
    return (
        <div className="mt-sb-ag-sep" role="separator" aria-label={name} data-testid="sidebar-agent-group-sep">
            <span className="mt-sb-ag-line" />
            <span className="mt-sb-ag-name text-11 text-muted" data-testid="sidebar-agent-group-name">
                {name}
            </span>
        </div>
    );
}

export function AgentsSection({
    agents,
    activeTabId,
    projects,
    ws,
}: {
    agents: AgentStateInfo[];
    activeTabId: string;
    projects?: WorkspaceProjectEntry[];
    ws?: { meta?: Record<string, any> };
}) {
    const t = useT();
    const tc = useTCount();
    const folders = useAgentFolders(agents);
    const workspaceId = agents[0]?.workspaceid ?? "";
    const saved = useAtomValue(AgentOrderModel.getInstance().orderAtom(workspaceId));
    const arrival = useRef<string[]>([]);
    arrival.current = arrivalOrder(arrival.current, agents);
    const ordered = orderAgents(agents, saved, arrival.current);
    const groups = agentGroups(ordered, projects, (info) =>
        projectIdOfAgent(ws ?? {}, projects, info, folders[info.blockid] ?? "")
    );
    const shown =
        groups == null ? ordered.map((a) => a.blockid) : groups.flatMap((g) => g.agents.map((a) => a.blockid));
    const { drag, startDrag, takeClick } = useAgentDrag(workspaceId, shown);
    if (agents.length === 0) {
        return null;
    }
    const rowOrder = (id: string, group: string[]): AgentRowOrder => ({
        shown,
        group,
        drop: drag?.target === id ? (drag.after ? "after" : "before") : null,
        dragged: drag?.id === id,
        startDrag,
        takeClick,
    });
    const flatGroup = ordered.map((a) => a.blockid);
    const live = agents.filter((a) => {
        const look = agentRowLook(a);
        return look === "working" || look === "waiting" || look === "error";
    }).length;
    return (
        <div className="flex shrink-0 flex-col" data-testid="sidebar-agents">
            <div className="flex items-center gap-1.5 px-1 pt-1.5 pb-1 text-11 tracking-[0.07em] text-muted uppercase">
                <span>{t("sidebar.agents.title")}</span>
                <span className="ml-auto tracking-normal normal-case" data-testid="sidebar-agents-count">
                    {live > 0 ? tc("sidebar.agents.active", live) : t("sidebar.agents.resting")}
                </span>
            </div>
            {groups == null ? (
                <div className="flex flex-col gap-1.5">
                    {ordered.map((a) => (
                        <AgentBlock
                            key={a.blockid}
                            info={a}
                            active={a.tabid === activeTabId}
                            projects={projects}
                            grouped={false}
                            order={rowOrder(a.blockid, flatGroup)}
                        />
                    ))}
                </div>
            ) : (
                groups.map((g) => {
                    const group = g.agents.map((a) => a.blockid);
                    return (
                        <div
                            key={g.project?.id ?? "none"}
                            className="mt-sb-ag-group flex flex-col gap-1.5"
                            data-testid="sidebar-agent-group"
                            data-project={g.project?.id ?? undefined}
                        >
                            <AgentGroupSeparator
                                name={g.project ? projectLabel(g.project) : t("sidebar.agents.noProject")}
                            />
                            {g.agents.map((a) => (
                                <AgentBlock
                                    key={a.blockid}
                                    info={a}
                                    active={a.tabid === activeTabId}
                                    projects={projects}
                                    grouped
                                    order={rowOrder(a.blockid, group)}
                                />
                            ))}
                        </div>
                    );
                })
            )}
        </div>
    );
}
