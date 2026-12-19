// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The panel header's lead and pill for every panel (FR-SHELL-052, DS-SHELL-093), drawn by Wave's blockframe-header:
// [16 px icon] Title (12/600), the muted context (a terminal's project and branch, once; the connection only when
// remote), then at most one Pill before the end buttons. A waiting agent's pill shows its question with Go; a
// working agent draws a segment along the header's bottom edge. The terminal's proposals (hooks, update, worktree
// link) are the command panel's suggestions (header-proposals.ts); the header only hosts their dialogs.

import { atoms, getConnStatusAtom, globalStore, refocusNode } from "@/app/store/global";
import { getWaveObjectAtom, makeORef } from "@/app/store/wos";
import { cn, isLocalConnName, makeIconClass, NullAtom, useAtomValueSafe } from "@/util/util";
import { Atom, PrimitiveAtom, useAtomValue } from "jotai";
import { CircleCheck, CircleX } from "lucide-react";
import type { ReactElement, RefObject } from "react";
import { useEffect } from "react";
import { AgentHookOfferHost } from "../agent-hooks-host";
import { AgentNameLockMark } from "../agent-name-lock-mark";
import {
    agentEffortPart,
    agentEffortTitle,
    agentModelPart,
    agentModelTitle,
    agentStateTitle,
    type AgentStateInfo,
} from "../agent-state-model";
import { useBlockAgentState } from "../agent-state-ui";
import { openCommandPanel } from "../command-panel/command-panel-store";
import { sessionTooltipLine } from "../companion/companion-model";
import { toggleCompanion } from "../companion/companion-open";
import { CompanionSessions } from "../companion/companion-session-store";
import { useContextOf } from "../contexts/context-store";
import { useT } from "../i18n/i18n";
import { usePaneStatus } from "../pane-status";
import { usePanelOrigin } from "../panel-cta";
import { HeaderAccount } from "../settings/agent-accounts-lazy";
import { hasMultiAccount, paneAccountView, type PaneAccountView } from "../settings/agent-accounts-model";
import { usePaneAccount } from "../settings/agent-accounts-pane";
import { useAccountsActive, useAgentAccounts } from "../settings/agent-accounts-store";
import { formatShortcutById } from "../shortcuts/format";
import { blockFolder, makePaneView } from "../status-bar-model";
import { Tag } from "../suite/labels";
import { DominoLoader } from "../suite/suite";
import { TermUpdateHost } from "../termupdate/termupdate-ui";
import { useWorkingBeat } from "../working-beat";
import { readWorktreeDismissed, readWorktreeLink, TreeMarker, treeMarker, worktreeOffer } from "../worktree-model";
import { unlinkWorktree } from "../worktree-store";
import { WorktreeChip } from "../worktree-ui";
import { runContextClick } from "./context-click";
import {
    agentErrorPill,
    durablePill,
    HeaderContextPart,
    HeaderPillSpec,
    missingWorktreePill,
    multiInputPill,
    pickHeaderPill,
    remotePill,
    termContextParts,
    termHeaderTitle,
    waitingPill,
} from "./header-model";
import { HeaderModelEffort } from "./header-model-effort";
import { HeaderProposals } from "./header-proposals";
import "./header.css";
import { Pill } from "./pill";

const NullStatusAtom = NullAtom as Atom<ConnStatus>;
const NullBlockAtom = NullAtom as Atom<Block>;

type TermViewModelLike = ViewModel & {
    tabModel?: { isTermMultiInput?: PrimitiveAtom<boolean> };
    termDurableStatus?: Atom<BlockJobStatusData>;
    termConfigedDurable?: Atom<boolean>;
};

export type MoltenHeaderInput = {
    blockId: string;
    viewModel: ViewModel;
    preview: boolean;
    // A terminal with MoltenTerm's terminal header (Wave's useTermHeader: not a command, not a Wave app).
    termHeader: boolean;
    manageConnection: boolean;
    connection: string;
    frameTitle: string;
    viewName: string;
    localHostName: string;
    changeConnModalAtom: PrimitiveAtom<boolean>;
};

export type MoltenHeaderState = {
    blockId: string;
    title: string;
    titleHint: string;
    agentTitle: boolean;
    // The agent's first name is locked for a project (#2324): the folder of that project, "" when it is not locked.
    lockedFor: string;
    lockedName: string;
    local: boolean;
    remoteConnection: string;
    remoteTitle: string;
    context: HeaderContextPart[];
    // The agent's model and effort ("Opus" and "high", #549), each its own click target (#573), "" when not reported.
    model: string;
    modelTitle: string;
    // #2076: the account cannot use model; the model is the way out.
    modelUnavailable: boolean;
    effort: string;
    effortTitle: string;
    // The account of the pane's agent, once that agent has two accounts or more (#2688); null otherwise. Set as it is by
    // the preview; a live header sets accountPart instead.
    account?: PaneAccountView;
    // A live pane whose header has an account part (#2702): set only while the setting gives an agent two accounts, and
    // carrying the pane's agent, which may be null (a terminal with no agent running).
    accountPart?: { agent: AgentStateInfo };
    pill: HeaderPillSpec;
    working: boolean;
    termHeader: boolean;
    preview: boolean;
    openConnection: () => void;
};

function companionShortcutLabel(): string {
    return formatShortcutById("companion");
}

// The terminal's tree, project and branch from the status bar's probe (DS-SHELL-010), one call shared with the bar.
function useTermTree(blockId: string) {
    const block = useAtomValue(blockId ? getWaveObjectAtom<Block>(makeORef("block", blockId)) : NullBlockAtom);
    const ws = useAtomValue(atoms.workspace);
    const meta = blockId ? block?.meta : null;
    const folder = blockFolder({ view: meta?.view, connection: meta?.connection, "cmd:cwd": meta?.["cmd:cwd"] });
    const link = readWorktreeLink(meta);
    const local = meta?.view === "term" && isLocalConnName(meta?.connection);
    const probeDir = folder || (local && link.startsWith("/") ? link : "");
    const state = usePaneStatus(probeDir, folder ? blockId : null, link);
    const marker: TreeMarker = probeDir ? treeMarker(state, link) : null;
    const pane = probeDir ? makePaneView(probeDir, state, ws) : null;
    const offer = local && probeDir ? worktreeOffer(state, link, readWorktreeDismissed(meta)) : "";
    useEffect(() => {
        if (!blockId) {
            return;
        }
        HeaderProposals.getInstance().setWorktreeOffer(blockId, offer);
    }, [blockId, offer]);
    return { folder: probeDir, pane, marker };
}

// The account of a pane's agent (#2688): asked of wavesrv only while an agent has two accounts or more, and read with the
// pane's own choices, its workspace's and its context's, which are all on the window already. It is its own component,
// mounted only while the setting gives an agent two accounts (#2702): with fewer, a header reads no list, no context and no
// pane, and a change of the client's data does not draw it again. The pane's account is asked again when its agent starts,
// not at each working and idle flip.
export function PaneHeaderAccount({ blockId, agent }: { blockId: string; agent: AgentStateInfo }) {
    const t = useT();
    const list = useAgentAccounts();
    const block = useAtomValue(blockId ? getWaveObjectAtom<Block>(makeORef("block", blockId)) : NullBlockAtom);
    const ws = useAtomValue(atoms.workspace);
    const context = useContextOf(ws);
    const multi = blockId != null && hasMultiAccount(list);
    const pane = usePaneAccount(blockId, multi && agent?.agent != null, `${agent?.agent}:${agent?.started}`);
    if (!multi) {
        return null;
    }
    const account = paneAccountView({
        list,
        runningAgent: agent?.agent ?? "",
        pane,
        blockMeta: block?.meta,
        workspaceMeta: ws?.meta,
        contextAccounts: context?.accounts,
        t,
    });
    return account == null ? null : <HeaderAccount blockId={blockId} account={account} />;
}

// Called once by the header; both the lead and the pill draw from it.
export function useMoltenHeader(input: MoltenHeaderInput): MoltenHeaderState {
    const { blockId, viewModel, preview, termHeader, manageConnection, connection } = input;
    const t = useT();
    const termModel = viewModel as TermViewModelLike;
    const agent = useBlockAgentState(termHeader && !preview ? blockId : null);
    const tree = useTermTree(termHeader && !preview ? blockId : null);
    const companionSession = useAtomValue(CompanionSessions.getInstance().sessionAtom(blockId ?? ""));
    const local = isLocalConnName(connection);
    const connStatus = useAtomValue(manageConnection && !local ? getConnStatusAtom(connection) : NullStatusAtom);
    const multiInput = useAtomValueSafe(termHeader ? termModel?.tabModel?.isTermMultiInput : null);
    const durableConfigured = useAtomValueSafe(termHeader ? termModel?.termConfigedDurable : null);
    const durableStatus = useAtomValueSafe(termHeader ? termModel?.termDurableStatus : null);
    const accountsActive = useAccountsActive();

    const title = termHeader ? termHeaderTitle(agent, input.frameTitle, "") : input.frameTitle || input.viewName;
    const titleHint =
        agent != null
            ? [
                  agentStateTitle(agent),
                  sessionTooltipLine(companionSession, Date.now()),
                  tree.folder,
                  local && input.localHostName ? t("shell.header.onHost", { host: input.localHostName }) : "",
                  t("shell.header.clickForCompanion", { shortcut: companionShortcutLabel() }),
              ]
                  .filter((s) => !!s)
                  .join("\n")
            : "";
    const context =
        termHeader && tree.pane != null
            ? termContextParts({
                  folder: tree.folder,
                  projectName: tree.pane.projectName,
                  projectTitle: tree.pane.projectTitle,
                  branch: tree.pane.branch,
                  branchTitle: tree.pane.branchTitle,
                  marker: tree.marker,
                  sha: tree.pane.sha,
                  ahead: tree.pane.ahead,
                  dirty: tree.pane.dirty,
                  ci: tree.pane.ci,
                  pr: tree.pane.pr,
              })
            : [];
    const pill = pickHeaderPill([
        waitingPill(agent),
        agentErrorPill(agent),
        missingWorktreePill(tree.marker),
        multiInputPill(termHeader && !!multiInput),
        manageConnection ? remotePill(connection, local, connStatus) : null,
        termHeader ? durablePill(durableConfigured, durableStatus?.status) : null,
    ]);
    const openConnection = () => {
        if (!manageConnection) {
            return;
        }
        globalStore.set(input.changeConnModalAtom, true);
    };
    return {
        blockId,
        title,
        titleHint,
        agentTitle: agent != null,
        lockedFor: agent?.namelockedfor ?? "",
        lockedName: agent?.firstname ?? "",
        local,
        remoteConnection: manageConnection && !local ? connection : "",
        remoteTitle:
            manageConnection && !local
                ? pill?.kind === "remote"
                    ? pill.title
                    : t("shell.header.connectedTo", { connection })
                : "",
        context,
        model: agentModelPart(agent),
        modelTitle: agentModelTitle(agent),
        modelUnavailable: !!agent?.modelunavailable,
        effort: agentEffortPart(agent),
        effortTitle: agentEffortTitle(agent),
        accountPart: accountsActive && termHeader && !preview && blockId != null ? { agent } : null,
        pill,
        working: agent?.state === "working",
        termHeader,
        preview,
        openConnection,
    };
}

type LeadProps = {
    state: MoltenHeaderState;
    iconElem: ReactElement;
    iconName: string;
    iconColor: string;
    manageConnection: boolean;
    localHostName: string;
    connBtnRef: RefObject<HTMLDivElement>;
    preIcon: ReactElement;
};

// The CI verdict as the header's tag (#2740): the word CI with the state's mark, in the state's tone of the heat scale. A
// narrow header drops the word and keeps the mark, the tone and the frame (header.css); the button's name says the rest.
function CiTag({ status }: { status: string }) {
    const t = useT();
    const word = <span className="molten-header-ci-word">{t("shell.header.ci.tag")}</span>;
    if (status === "running") {
        return (
            <Tag tone="running" className="molten-header-ci-tag">
                <DominoLoader />
                {word}
            </Tag>
        );
    }
    const passed = status === "success";
    return (
        <Tag
            tone={passed ? "success" : "danger"}
            icon={passed ? CircleCheck : CircleX}
            className="molten-header-ci-tag"
        >
            {word}
        </Tag>
    );
}

function ContextPartBody({ part }: { part: HeaderContextPart }) {
    const t = useT();
    if (part.ci != null) {
        return <CiTag status={part.ci.status} />;
    }
    return (
        <>
            {part.icon ? (
                <i className={cn(makeIconClass(part.icon, false), "text-11", part.iconClass)} aria-hidden />
            ) : null}
            {part.key === "branch" ? <i className="fa fa-solid fa-code-branch text-11" aria-hidden /> : null}
            <span className="truncate">{part.text}</span>
            {part.ahead > 0 ? <span className="shrink-0 text-muted">↑{part.ahead}</span> : null}
            {part.dirty ? (
                <span
                    className="shrink-0 text-warning"
                    role="img"
                    data-tip={t("shell.header.dirty")}
                    aria-label={t("shell.header.dirty")}
                >
                    ●
                </span>
            ) : null}
        </>
    );
}

function ContextPart({ part }: { part: HeaderContextPart }) {
    const origin = usePanelOrigin();
    if (part.marker != null) {
        return (
            <span className="molten-header-context-part" data-testid="molten-header-worktree">
                <WorktreeChip marker={part.marker} hideBranch={true} />
            </span>
        );
    }
    if (part.click != null) {
        return (
            <button
                type="button"
                className={cn(
                    "molten-header-context-part molten-header-link cursor-pointer",
                    part.ci != null ? "is-ci" : "px-1"
                )}
                data-tip={part.title}
                aria-label={part.ci != null ? part.title : undefined}
                data-testid={`molten-header-${part.key}`}
                onMouseDown={(e) => e.stopPropagation()}
                onClick={(e) => {
                    e.stopPropagation();
                    runContextClick(part, origin(e));
                }}
            >
                <ContextPartBody part={part} />
            </button>
        );
    }
    return (
        <span className="molten-header-context-part" data-tip={part.title}>
            <ContextPartBody part={part} />
        </span>
    );
}

// The icon, the title and the context. A local panel that can switch connection keeps its switch on the icon: the
// host name is in its tooltip, never a label (FR-SHELL-052-AC2).
export function MoltenHeaderLead({
    state,
    iconElem,
    iconName,
    iconColor,
    manageConnection,
    localHostName,
    connBtnRef,
    preIcon,
}: LeadProps) {
    const t = useT();
    const localSwitch = manageConnection && state.local && !state.preview && iconName != null;
    const icon = localSwitch ? (
        <div
            ref={connBtnRef}
            role="button"
            tabIndex={0}
            className="block-frame-view-icon molten-header-icon-switch cursor-pointer rounded-4 hover:bg-hover"
            data-tip={`${
                localHostName
                    ? t("shell.header.connectedLocalHost", { host: localHostName })
                    : t("shell.header.connectedLocal")
            }\n${t("shell.header.clickToSwitch")}`}
            aria-label={t("shell.header.switchConnection")}
            onMouseDown={(e) => e.stopPropagation()}
            onClick={(e) => {
                e.stopPropagation();
                state.openConnection();
            }}
            onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    state.openConnection();
                }
            }}
        >
            <i
                className={cn("block-frame-icon", makeIconClass(iconName, true))}
                style={iconColor ? { color: iconColor } : undefined}
            />
        </div>
    ) : (
        iconElem
    );
    const blockId = state.blockId;
    return (
        <>
            {/* In a narrow panel the context gives way first, then the pill: the title keeps its room. */}
            <div className="block-frame-default-header-iconview !max-w-[45%] !shrink-0 !overflow-hidden">
                {icon}
                {!state.title ? null : state.agentTitle && !state.preview ? (
                    <button
                        type="button"
                        className="block-frame-view-type molten-header-title px-1"
                        data-tip={state.titleHint}
                        onMouseDown={(e) => e.stopPropagation()}
                        onClick={(e) => {
                            e.stopPropagation();
                            toggleCompanion(blockId);
                        }}
                        data-testid="agent-header-label"
                    >
                        {state.title}
                        {state.lockedFor ? (
                            <AgentNameLockMark
                                name={state.lockedName}
                                folder={state.lockedFor}
                                className="ml-1 align-middle"
                            />
                        ) : null}
                    </button>
                ) : (
                    <div className="block-frame-view-type molten-header-title">{state.title}</div>
                )}
                {state.title && state.account != null && !state.preview ? (
                    <HeaderAccount blockId={blockId} account={state.account} />
                ) : null}
                {state.title && state.account == null && state.accountPart != null && !state.preview ? (
                    <PaneHeaderAccount blockId={blockId} agent={state.accountPart.agent} />
                ) : null}
            </div>
            {preIcon}
            {state.context.length > 0 || state.remoteConnection || (state.model && !state.preview) ? (
                <div className="molten-header-context" data-role="molten-header-context">
                    {!state.preview ? (
                        <HeaderModelEffort
                            blockId={blockId}
                            model={state.model}
                            modelTitle={state.modelTitle}
                            modelUnavailable={state.modelUnavailable}
                            effort={state.effort}
                            effortTitle={state.effortTitle}
                        />
                    ) : null}
                    {state.remoteConnection ? (
                        <div
                            ref={connBtnRef}
                            role="button"
                            tabIndex={0}
                            className="molten-header-context-part molten-header-link cursor-pointer px-1"
                            data-tip={`${state.remoteTitle}\n${t("shell.header.clickToSwitch")}`}
                            onMouseDown={(e) => e.stopPropagation()}
                            onClick={(e) => {
                                e.stopPropagation();
                                state.openConnection();
                            }}
                            data-testid="molten-header-connection"
                        >
                            <span className="truncate">{state.remoteConnection}</span>
                        </div>
                    ) : null}
                    {state.context.map((part) => (
                        <ContextPart key={part.key} part={part} />
                    ))}
                </div>
            ) : null}
            {state.termHeader && !state.preview ? (
                <>
                    <AgentHookOfferHost blockId={blockId} />
                    <TermUpdateHost blockId={blockId} />
                </>
            ) : null}
        </>
    );
}

function stopMultiInput(viewModel: ViewModel) {
    const flag = (viewModel as TermViewModelLike)?.tabModel?.isTermMultiInput;
    if (flag != null) {
        globalStore.set(flag, false);
    }
}

// The one pill, at the end of the context (before the end buttons), so it never moves the title or the context.
export function MoltenHeaderPill({ state, viewModel }: { state: MoltenHeaderState; viewModel: ViewModel }) {
    const t = useT();
    const pill = state.pill;
    if (pill == null || state.preview) {
        return null;
    }
    const blockId = state.blockId;
    let onClick: () => void = null;
    let onAction: () => void = null;
    let actionLabel: string = null;
    switch (pill.kind) {
        case "waiting":
            onAction = () => refocusNode(blockId);
            actionLabel = t("notif.goToTerminal");
            break;
        case "missingworktree":
            onAction = () => unlinkWorktree(blockId);
            actionLabel = t("shell.header.unlinkMissing");
            break;
        case "multiinput":
            onClick = () => stopMultiInput(viewModel);
            break;
        case "remote":
            onClick = state.openConnection;
            break;
        case "durable":
            onClick = () => openCommandPanel(blockId, "menu", "Durable session");
            break;
    }
    return (
        <div className="molten-header-pill" data-role="molten-header-pill">
            <Pill
                label={pill.label}
                tone={pill.tone}
                title={pill.title}
                dot={pill.dot}
                icon={pill.icon}
                action={pill.action}
                actionLabel={actionLabel}
                onAction={onAction}
                onClick={onClick}
                testId={`molten-pill-${pill.kind}`}
            />
        </div>
    );
}

export function MoltenHeaderWorking({ state }: { state: MoltenHeaderState }) {
    const shown = state.working && !state.preview;
    useWorkingBeat(shown);
    if (!shown) {
        return null;
    }
    return <span className="molten-header-working" aria-hidden data-role="molten-header-working" />;
}

// A dot on the command panel's trigger while the terminal has a proposal there.
export function useHeaderHasProposal(blockId: string, termHeader: boolean): boolean {
    return useAtomValue(
        termHeader && blockId ? HeaderProposals.getInstance().hasProposalAtom(blockId) : (NullAtom as Atom<boolean>)
    );
}

// A view's own pills (Wave's header elements of type "pill") give way to the header's most urgent state.
export function withoutHeaderPills(elems: HeaderElem[]): HeaderElem[] {
    return (elems ?? [])
        .filter((e) => e?.elemtype !== "pill")
        .map((e) => (e?.elemtype === "div" ? { ...e, children: withoutHeaderPills(e.children) } : e));
}
