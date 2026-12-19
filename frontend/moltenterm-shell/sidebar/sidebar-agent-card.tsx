// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The pieces of the agent card of the side panel (FR-SHELL-163, DS-SHELL-160): the medallion portrait, and what the card
// shows once unfolded. A card is a person's, not a view's: its sections are flat rows headed by GroupHeader, with no frame
// inside the card, and the people around the agent (its sub-agents, the agents it is linked to) are small portraits with
// one line each. The head, the drag and the menu are the card's owner's (sidebar-agents.tsx); the rows keep every
// feature of today's tree: the notes, the counts, More and the finished ones, the services, the sections that fold.

import { cn, fireAndForget } from "@/util/util";
import { useAtomValue } from "jotai";
import { ArrowRight, Plug, RotateCcw, SquareTerminal } from "lucide-react";
import { useRef, useState, type ReactNode } from "react";
import {
    goToAgent,
    useLinkedAgents,
    useSubagentNow,
    useWorkspaceName,
    type LinkedAgentRow,
} from "../agent-info/agent-info-hooks";
import {
    MaxRunningSubRows,
    subagentGroups,
    subagentLeafTitle,
    subagentRows,
    type SubagentRow,
} from "../agent-info/agent-info-model";
import { AgentInfoModel } from "../agent-info/agent-info-store";
import { agentStateLabel, agentStateMark, agentToolName, type AgentStateInfo } from "../agent-state-model";
import { useCompanionFollow } from "../companion/companion-follow";
import type { CompanionView } from "../companion/companion-model";
import { useT, useTCount } from "../i18n/i18n";
import { useNow } from "../project/use-now";
import { ProviderMark } from "../provider-marks/provider-mark";
import { markOf } from "../provider-marks/provider-marks";
import { reopenOnAccount } from "../settings/agent-accounts-actions";
import { accountTagProps } from "../settings/agent-accounts-model";
import { useScopedAccount } from "../settings/agent-accounts-view";
import { StateMark } from "../state-mark";
import { MoltenButton } from "../suite/button";
import { GroupHeader } from "../suite/group-header";
import { AccountNamed, AccountOffMark, AccountTag, type StatusDotState } from "../suite/labels";
import { DominoLoader } from "../suite/suite";
import { noteKey } from "./agent-note-model";
import {
    AgentNoteField,
    AgentNoteFull,
    AgentNoteTag,
    showAgentNoteMenu,
    useAgentNote,
    useNoteEditing,
    useNoteRefocus,
    type NoteSubject,
} from "./agent-note-ui";
import { agentRuns, agentWorkingOn, initialOf, subagentCardLine, subagentStateMark } from "./sidebar-agent-card-model";
import type { AgentTreeSection } from "./sidebar-agents-model";
import { SidebarGlyph } from "./sidebar-icons";

const AgentPaths = {
    sub: (
        <>
            <circle cx="7" cy="6" r="2.5" />
            <path d="M7 8.5V15a3 3 0 0 0 3 3h5" />
            <circle cx="17.5" cy="18" r="2.5" />
        </>
    ),
    out: <path d="M5 12h13M13 7l5 5-5 5" />,
    in: <path d="M19 12H6M11 7l-5 5 5 5" />,
    arrow: <path d="M5 12h14M13 6l6 6-6 6" />,
};

export function AgentGlyph({ name, size = 13 }: { name: keyof typeof AgentPaths; size?: number }) {
    return (
        <svg
            width={size}
            height={size}
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
            className="shrink-0"
        >
            {AgentPaths[name]}
        </svg>
    );
}

// The suite's falling dominoes, the working state of an agent (never a ring).
export function WorkingDominoes({ label }: { label?: string }) {
    return <DominoLoader className="mt-sb-agent-dom" label={label} />;
}

// The provider's mark sits at the portrait's foot, 9 px: a provider whose own minimum height is taller than that (a mark
// is never drawn under it) and an agent with no mark take the generic agent glyph.
const PortraitMarkSlot = 9;
const MinuteMs = 60_000;

function ProviderGlyph({ agent }: { agent?: string }) {
    const mark = markOf(agent);
    if (mark != null && mark.minHeight <= PortraitMarkSlot) {
        return <ProviderMark agent={agent} slot={PortraitMarkSlot} />;
    }
    return <SidebarGlyph name="agents" size={PortraitMarkSlot} />;
}

// The agent's medallion (AC-2): the brass tile's recipe (the --df-tile-* slots, no colour of its own), the first letter of
// its name, the provider's mark at its foot and its state on its edge, in the heat scale. Decorative: the card's text
// says the name and the state.
export function AgentPortrait({ initial, agent, mark }: { initial: string; agent?: string; mark: StatusDotState }) {
    return (
        <span className="mt-sb-portrait" aria-hidden data-testid="sidebar-agent-portrait" data-mark={mark}>
            {initial}
            <span className="mt-sb-portrait-pm" data-testid="sidebar-agent-provider">
                <ProviderGlyph agent={agent} />
            </span>
            <span className="mt-sb-portrait-state">
                <StateMark kind={mark} />
            </span>
        </span>
    );
}

// A person around the agent, small: a brass medallion with the initial, a dashed one with the glyph of a sub-agent or of
// a service. mark: its state, on its edge; none for a service, which is not at work.
export function PersonPortrait({
    initial,
    sub,
    mark,
    children,
}: {
    initial?: string;
    sub?: boolean;
    mark?: StatusDotState;
    children?: ReactNode;
}) {
    return (
        <span className={cn("mt-sb-mini", sub && "is-sub", mark != null && "has-mark")} aria-hidden>
            {children ?? (sub ? <AgentGlyph name="sub" size={11} /> : initial)}
            {mark != null ? (
                <span className="mt-sb-mini-state">
                    <StateMark kind={mark} />
                </span>
            ) : null}
        </span>
    );
}

// Where the account of the agent goes (FR-ACCT-015, #2906), read from the scope the card sits in (AgentAccountScope, which
// reads nothing while no agent has two accounts): the tag after its first name on the head ("tag", with the warning mark
// when the agent is not on its workspace's account), and its own row, "Account", among the facts of the unfolded card
// ("row"). An agent with fewer than two accounts has neither.
export function AgentAccountSlot({ place, name }: { place: "tag" | "row"; name: string }) {
    const t = useT();
    const view = useScopedAccount();
    if (view == null) {
        return null;
    }
    if (place === "row") {
        return (
            <dl className="mt-sb-acard-facts" data-testid="sidebar-agent-account">
                <dt>{t("accounts.card.account")}</dt>
                <dd>
                    {view.account ? <AccountNamed name={view.name} {...accountTagProps(view.account, t)} /> : view.name}
                </dd>
            </dl>
        );
    }
    return (
        <>
            {view.account ? (
                <AccountTag
                    {...accountTagProps(view.account, t)}
                    data-tip={t("accounts.card.tip", { name, agent: view.agentName, account: view.name })}
                    data-testid="sidebar-agent-account-tag"
                />
            ) : null}
            {view.framed ? <AccountOffMark aria-label={t("accounts.tag.off")} /> : null}
        </>
    );
}

// The card's state line (FR-ACCT-015, AC-7): the sentence of what the agent does, and, when the agent runs on another account
// than its workspace names, the words that say so, in the warning tone.
export function AgentStateLine({ sentence }: { sentence: string }) {
    const t = useT();
    const view = useScopedAccount();
    const off = view?.framed === true;
    return (
        <span className="mt-sb-acard-ss mt-sb-agent-ss" data-tone={off ? "warning" : undefined}>
            {off ? t("accounts.card.on", { name: view.name, space: view.spaceName }) : sentence}
        </span>
    );
}

// "Reopen on Personal", in the unfolded card's actions: the one way out of a mismatch, never done unasked.
function AgentReopenLink({ info }: { info: AgentStateInfo }) {
    const t = useT();
    const view = useScopedAccount();
    if (view?.framed !== true) {
        return null;
    }
    return (
        <MoltenButton
            variant="link"
            size="md"
            className="inline-flex items-center gap-1"
            data-testid="sidebar-agent-reopen"
            onClick={() =>
                reopenOnAccount(
                    info.blockid,
                    { id: view.agent, name: view.agentName },
                    { id: view.spaceAccountId, name: view.spaceName }
                )
            }
        >
            <RotateCcw className="h-3 w-3" aria-hidden="true" />
            {t("accounts.mismatch.reopen", { name: view.spaceName })}
        </MoltenButton>
    );
}

// One group of the unfolded card: its small-caps head, which folds the group (kept on the agent's block, #1763), with the
// group's name and what it counts. The head is the suite's GroupHeader; the chevron shows on hover and focus.
function CardGroup({
    blockId,
    section,
    label,
    count,
    shut,
    loader,
    countTestId,
}: {
    blockId: string;
    section: AgentTreeSection;
    label: string;
    count: string;
    shut: boolean;
    loader?: ReactNode;
    countTestId?: string;
}) {
    return (
        <GroupHeader
            form="label"
            className="mt-sb-acard-grp"
            title={
                <button
                    type="button"
                    className={cn("mt-sb-acard-grp-btn", shut && "is-shut")}
                    aria-expanded={!shut}
                    data-testid={`sidebar-agent-section-${section}`}
                    onClick={() => AgentInfoModel.getInstance().toggleSection(blockId, section)}
                >
                    <span className="mt-sb-acard-grp-name">{label}</span>
                    {loader}
                    <span className="mt-sb-acard-grp-n" data-testid={countTestId}>
                        {count}
                    </span>
                    <SidebarGlyph name="chev" size={10} />
                </button>
            }
        />
    );
}

// A sub-agent (FR-SHELL-104): a small dashed portrait with its state mark on its edge, its description and, under it, its
// kind and how long it has run, or how it ended. One loader only: the agent's own, which works while its sub-agents do
// (#1092); the group's head carries it only when the agent does not (it waits on a question while they run).
export function SubagentLeaf({
    row,
    cli,
    onOpen,
    workspaceId,
    blockId,
    now,
}: {
    row: SubagentRow;
    cli: string;
    onOpen: () => void;
    workspaceId: string;
    blockId: string;
    now?: number;
}) {
    const t = useT();
    const title = subagentLeafTitle(t, row, cli);
    const subject: NoteSubject = {
        kind: "sub",
        at: `sub:${noteKey(blockId, row.id)}`,
        workspaceId,
        key: noteKey(blockId, row.id),
        name: row.name,
    };
    const note = useAgentNote(workspaceId, subject.key);
    const editing = useNoteEditing(subject.at);
    const ref = useRef<HTMLButtonElement>(null);
    useNoteRefocus(subject.at, editing, ref);
    if (editing) {
        return (
            <div className="mt-sb-person is-noting">
                <PersonPortrait sub />
                <AgentNoteField at={subject.at} name={row.name} initial={note} />
            </div>
        );
    }
    return (
        <button
            ref={ref}
            type="button"
            className={cn("mt-sb-person", `is-sub-${row.state}`)}
            data-tip={title}
            data-testid="sidebar-agent-sub"
            data-state={row.state}
            onClick={onOpen}
            onContextMenu={(e) => showAgentNoteMenu(e, subject)}
        >
            <PersonPortrait sub mark={subagentStateMark(row.state)} />
            <span className="mt-sb-person-t">
                <span className="mt-sb-person-a">{row.name}</span>
                <span className="mt-sb-person-b">{subagentCardLine(t, row, now ?? Date.now())}</span>
            </span>
            {note !== "" ? <AgentNoteTag text={note} /> : null}
        </button>
    );
}

function SubagentsGroup({ info, companion }: { info: AgentStateInfo; companion: CompanionView }) {
    const t = useT();
    const tc = useTCount();
    const model = AgentInfoModel.getInstance();
    const seen = useAtomValue(model.seenAtom(info.blockid));
    const tree = useAtomValue(model.treeAtom(info.blockid));
    const [allRunning, setAllRunning] = useState(false);
    const rows = subagentRows(companion);
    const expiry = useSubagentNow(rows);
    // A working sub-agent's time is in whole minutes: the list is read again each minute while one works.
    const minute = useNow(
        rows.some((r) => r.state === "working"),
        MinuteMs
    );
    const groups = subagentGroups(rows, expiry, !!companion?.ended, seen);
    const doneCount = groups.lingering.length;
    if (groups.running.length + doneCount === 0) {
        return null;
    }
    const shut = !!tree.shut?.subs;
    const running = allRunning ? groups.running : groups.running.slice(0, MaxRunningSubRows);
    const more = groups.running.length - running.length;
    const open = (s: SubagentRow) => model.openSub(info.blockid, s.id);
    const cli = agentToolName(info);
    const counts = [
        groups.running.length > 0 ? tc("agentInfo.sub.running", groups.running.length) : "",
        doneCount > 0 ? tc("agentInfo.sub.done", doneCount) : "",
    ]
        .filter(Boolean)
        .join(" · ");
    const leaf = (s: SubagentRow) => (
        <SubagentLeaf
            key={s.id}
            row={s}
            cli={cli}
            onOpen={() => open(s)}
            workspaceId={info.workspaceid}
            blockId={info.blockid}
            now={minute}
        />
    );
    return (
        <>
            <CardGroup
                blockId={info.blockid}
                section="subs"
                label={t("agentInfo.subagents")}
                count={counts}
                shut={shut}
                countTestId="sidebar-agent-subs-count"
                loader={
                    groups.working > 0 && info.state !== "working" ? (
                        <WorkingDominoes label={agentStateLabel("working")} />
                    ) : null
                }
            />
            {shut ? null : (
                <>
                    {running.map(leaf)}
                    {more > 0 ? (
                        <button
                            type="button"
                            className="mt-sb-person mt-sb-more"
                            data-testid="sidebar-agent-subs-more"
                            onClick={() => setAllRunning(true)}
                        >
                            {t("agentInfo.sub.more", { count: more })}
                        </button>
                    ) : null}
                    {groups.lingering.map(leaf)}
                </>
            )}
        </>
    );
}

// The services the agent left running (#2583), in every state: the head only gives a count, this says which. A row is
// static, there is nothing to open: the agent's own words, or "Service running" when it gave none.
function ServicesGroup({ info, shut }: { info: AgentStateInfo; shut: boolean }) {
    const t = useT();
    const services = info.services ?? [];
    if (services.length === 0) {
        return null;
    }
    return (
        <>
            <CardGroup
                blockId={info.blockid}
                section="services"
                label={t("agentInfo.services")}
                count={String(services.length)}
                shut={shut}
            />
            {shut
                ? null
                : services.map((words, i) => (
                      <div
                          key={i}
                          className="mt-sb-person is-static is-svc"
                          data-tip={t("sidebar.agents.serviceTitle")}
                          data-testid="sidebar-agent-service-leaf"
                      >
                          <PersonPortrait sub>
                              <Plug size={11} strokeWidth={1.8} aria-hidden="true" />
                          </PersonPortrait>
                          <span className="mt-sb-person-t">
                              <span className="mt-sb-person-a">
                                  {words.trim() !== "" ? words : t("sidebar.agents.serviceUnnamed")}
                              </span>
                          </span>
                      </div>
                  ))}
        </>
    );
}

// A linked agent (AC-4): the other agent's medallion with its state, its first name and, under it, which way the work
// went, its goal and the workspace when it is another one. It carries the linked agent's own note, the one its card shows.
export function LinkedLeaf({
    row,
    workspaceId,
    parentId,
}: {
    row: LinkedAgentRow;
    workspaceId: string;
    parentId: string;
}) {
    const t = useT();
    const otherWorkspace = row.workspaceId && row.workspaceId !== workspaceId ? row.workspaceId : "";
    const wsName = useWorkspaceName(otherWorkspace);
    const what = [t(row.dir === "out" ? "agentInfo.link.out" : "agentInfo.link.in"), row.goal, wsName]
        .filter(Boolean)
        .join(" · ");
    const title = t(row.dir === "out" ? "agentInfo.link.outTitle" : "agentInfo.link.inTitle", {
        name: row.name,
        count: row.count,
    });
    const reachable = row.info != null;
    const subject: NoteSubject = {
        kind: "linked",
        at: `link:${parentId}:${row.dir}:${row.blockId}`,
        workspaceId: row.workspaceId || workspaceId,
        key: noteKey(row.blockId),
        name: row.name,
    };
    const note = useAgentNote(subject.workspaceId, subject.key);
    const editing = useNoteEditing(subject.at);
    const ref = useRef<HTMLButtonElement>(null);
    useNoteRefocus(subject.at, editing, ref);
    const portrait = (
        <PersonPortrait initial={initialOf(row.name)} mark={reachable ? agentStateMark(row.info.state) : undefined} />
    );
    if (editing) {
        return (
            <div className="mt-sb-person is-noting">
                {portrait}
                <AgentNoteField at={subject.at} name={row.name} initial={note} />
            </div>
        );
    }
    return (
        <button
            ref={ref}
            type="button"
            className={cn("mt-sb-person", !reachable && "is-static")}
            data-tip={reachable ? `${title}\n${t("agentInfo.link.goTo", { name: row.name })}` : title}
            aria-disabled={!reachable || undefined}
            data-testid="sidebar-agent-link"
            onClick={() => reachable && fireAndForget(() => goToAgent(row.info))}
            onContextMenu={(e) => showAgentNoteMenu(e, subject)}
        >
            {portrait}
            <span className="mt-sb-person-t">
                <span className="mt-sb-person-a">{row.name}</span>
                <span className="mt-sb-person-b is-dir">
                    <AgentGlyph name={row.dir} size={11} />
                    <span className="mt-sb-person-w">{what}</span>
                </span>
            </span>
            {note !== "" ? <AgentNoteTag text={note} /> : null}
        </button>
    );
}

function LinkedGroup({ info, shut }: { info: AgentStateInfo; shut: boolean }) {
    const t = useT();
    const links = useLinkedAgents(info.blockid);
    if (links.length === 0) {
        return null;
    }
    return (
        <>
            <CardGroup
                blockId={info.blockid}
                section="links"
                label={t("agentInfo.linked")}
                count={String(links.length)}
                shut={shut}
            />
            {shut
                ? null
                : links.map((l) => (
                      <LinkedLeaf
                          key={`${l.dir}:${l.blockId}`}
                          row={l}
                          workspaceId={info.workspaceid}
                          parentId={info.blockid}
                      />
                  ))}
        </>
    );
}

// What an unfolded card shows under its head, in flat rows with no frame: the developer's note, what the agent works on and
// what it runs, then the people around it, and its two actions in the last row (AC-4, AC-5): its terminal, and everything
// about it. The card's context menu, drag and keyboard are its head's.
export function AgentCardBody({
    info,
    name,
    shut,
    onTerminal,
}: {
    info: AgentStateInfo;
    name: string;
    shut: Partial<Record<AgentTreeSection, boolean>>;
    onTerminal: () => void;
}) {
    const t = useT();
    const companion = useCompanionFollow(info.blockid);
    const workingOn = agentWorkingOn(companion);
    const runs = agentRuns(info);
    const note: NoteSubject = {
        kind: "agent",
        at: `tree:${info.blockid}`,
        workspaceId: info.workspaceid,
        key: noteKey(info.blockid),
        name,
    };
    return (
        <div className="mt-sb-acard-body" data-testid="sidebar-agent-tree">
            <div className="mt-sb-acard-rule" aria-hidden />
            <AgentNoteFull subject={note} />
            {workingOn !== "" || runs !== "" ? (
                <dl className="mt-sb-acard-facts" data-testid="sidebar-agent-facts">
                    {workingOn !== "" ? (
                        <>
                            <dt>{t("sidebar.agents.card.workingOn")}</dt>
                            <dd data-tip={workingOn} data-testid="sidebar-agent-working-on">
                                {workingOn}
                            </dd>
                        </>
                    ) : null}
                    {runs !== "" ? (
                        <>
                            <dt>{t("sidebar.agents.card.runs")}</dt>
                            <dd data-tip={runs} data-testid="sidebar-agent-runs">
                                {runs}
                            </dd>
                        </>
                    ) : null}
                </dl>
            ) : null}
            <AgentAccountSlot place="row" name={name} />
            <SubagentsGroup info={info} companion={companion} />
            <ServicesGroup info={info} shut={!!shut?.services} />
            <LinkedGroup info={info} shut={!!shut?.links} />
            <div className="mt-sb-acard-acts">
                <MoltenButton
                    variant="icon"
                    size="md"
                    aria-label={t("sidebar.agents.card.terminal", { name })}
                    data-tip={t("sidebar.agents.card.terminal", { name })}
                    data-testid="sidebar-agent-terminal"
                    onClick={onTerminal}
                >
                    <SquareTerminal className="h-3.5 w-3.5" aria-hidden="true" />
                </MoltenButton>
                <AgentReopenLink info={info} />
                <MoltenButton
                    variant="link"
                    size="md"
                    tone="accent"
                    className="inline-flex items-center gap-1"
                    data-testid="sidebar-agent-everything"
                    onClick={() => AgentInfoModel.getInstance().open(info.blockid)}
                >
                    {t("agentInfo.everything", { name })}
                    <ArrowRight className="h-3 w-3" aria-hidden="true" />
                </MoltenButton>
            </div>
        </div>
    );
}
