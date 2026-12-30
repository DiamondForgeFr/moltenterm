// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The bar of a panel that runs an agent (FR-CONV-001, #3159), the same over the terminal and over the conversation. It
// holds seven things at most: the agent's name, its model and effort, its state when it matters, the Terminal /
// Conversation switch, Commands and options, enlarge and close. What is unusual comes up in it: another account than the
// workspace's, a connection to another computer, a check that failed. Everything else moved: where the agent works and
// what it works on to its companion, the actions on the panel to Commands and options (command-panel/providers/
// agent-panel.ts). A terminal without an agent keeps the header it had (panel-header.tsx).

import { refocusNode } from "@/app/store/global";
import { uxCloseBlock } from "@/app/store/keymodel";
import type { NodeModel } from "@/layout/index";
import { cn } from "@/util/util";
import { useAtomValue } from "jotai";
import { ChevronDown, CirclePlus, Maximize, Minimize, SlidersHorizontal, X } from "lucide-react";
import { type ReactNode, type RefObject, useCallback, useRef, useState } from "react";
import { AgentLinksHost, useAgentLinksToSee } from "../agent-links/agent-links-button";
import { AgentNameLockMark } from "../agent-name-lock-mark";
import { agentCallName, type AgentStateInfo } from "../agent-state-model";
import { CommandPanelModel, openCommandPanelFromTrigger, optionsButtonOf } from "../command-panel/command-panel-store";
import { toggleCompanion } from "../companion/companion-open";
import { LookSwitch } from "../conversation/look-switch";
import { tCount, useT } from "../i18n/i18n";
import { onDemandComponent } from "../lazy/component-lazy";
import { formatShortcutById } from "../shortcuts/format";
import { MoltenButton } from "../suite/button";
import { CarpetChooserHost } from "../view360/view360-places";
import { agentBarModelPart, agentBarNameTip } from "./agent-bar-model";
import "./agent-bar.css";
import type { AgentModelMenuProps } from "./agent-model-menu";
import { useCloseGuard } from "./header-close-button";
import { HeaderProposals } from "./header-proposals";
import type { MoltenHeaderState } from "./panel-header";

const AgentModelMenu = onDemandComponent<AgentModelMenuProps>(() =>
    import("./agent-model-menu").then((m) => m.AgentModelMenu)
);

// The header is the panel's drag handle: its buttons keep the pointer to themselves.
function keepPointer(e: React.MouseEvent) {
    e.stopPropagation();
}

export function AgentBarName({ state }: { state: MoltenHeaderState }) {
    const agent = state.agent;
    return (
        <button
            type="button"
            className="mt-bar-name"
            data-tip={agentBarNameTip(agent, state.project, state.branch, formatShortcutById("companion"))}
            onMouseDown={keepPointer}
            onClick={(e) => {
                e.stopPropagation();
                toggleCompanion(state.blockId);
            }}
            data-testid="agent-header-label"
        >
            {agentCallName(agent)}
            {state.lockedFor ? (
                <AgentNameLockMark name={state.lockedName} folder={state.lockedFor} className="ml-1 align-middle" />
            ) : null}
        </button>
    );
}

// The model and the effort, one button: they are chosen here, without going to the terminal, when the CLI takes them.
export function AgentBarModel({ blockId, agent }: { blockId: string; agent: AgentStateInfo }) {
    const button = useRef<HTMLButtonElement>(null);
    const [open, setOpen] = useState(false);
    const close = useCallback(() => setOpen(false), []);
    const part = agentBarModelPart(agent);
    if (part == null) {
        return null;
    }
    const words = (
        <>
            <span className="mt-bar-model-name">{part.label}</span>
            {part.effort ? <span className="mt-bar-effort">· {part.effort}</span> : null}
        </>
    );
    if (!part.chooses) {
        return (
            <span className="mt-bar-model mt-focus-only" data-tip={part.tip} data-testid="molten-header-model">
                {words}
            </span>
        );
    }
    return (
        <>
            <button
                ref={button}
                type="button"
                className="mt-bar-model mt-focus-only"
                data-tip={part.tip}
                data-unavailable={part.unavailable || undefined}
                aria-haspopup="dialog"
                aria-expanded={open}
                onMouseDown={keepPointer}
                onClick={(e) => {
                    e.stopPropagation();
                    setOpen(!open);
                }}
                data-testid="molten-header-model"
            >
                {words}
                <ChevronDown size={12} aria-hidden />
            </button>
            {open ? <AgentModelMenu blockId={blockId} agent={agent} anchor={button.current} onClose={close} /> : null}
        </>
    );
}

// Another computer than this one: said in full, a click switches the connection.
function AgentBarRemote({ state }: { state: MoltenHeaderState }) {
    const t = useT();
    if (!state.remoteConnection) {
        return null;
    }
    return (
        <button
            type="button"
            className="mt-bar-remote"
            data-tip={`${state.remoteTitle}\n${t("shell.header.clickToSwitch")}`}
            onMouseDown={keepPointer}
            onClick={(e) => {
                e.stopPropagation();
                state.openConnection();
            }}
            data-testid="molten-header-connection"
        >
            {state.remoteConnection}
        </button>
    );
}

// account, check and pill are drawn by the header (panel-header.tsx), which has them for a terminal without an agent too.
export function AgentBarLead({
    state,
    connBtnRef,
    account,
    check,
    pill,
}: {
    state: MoltenHeaderState;
    // The connection's chooser hangs from it, whether it was opened from the bar, the options or the keyboard.
    connBtnRef: RefObject<HTMLDivElement>;
    account?: ReactNode;
    check?: ReactNode;
    pill?: ReactNode;
}) {
    return (
        <div ref={connBtnRef} className="mt-bar-lead" data-role="agent-bar-lead">
            <AgentBarName state={state} />
            {account}
            <AgentBarModel blockId={state.blockId} agent={state.agent} />
            <AgentBarRemote state={state} />
            {check}
            {pill}
        </div>
    );
}

function BarIcon({
    label,
    className,
    children,
    ...rest
}: { label: string; children: ReactNode } & Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, "aria-label">) {
    return (
        <MoltenButton
            type="button"
            variant="icon"
            size="sm"
            className={cn("mt-bar-icon", className)}
            data-tip={label}
            aria-label={label}
            onMouseDown={keepPointer}
            {...rest}
        >
            {children}
        </MoltenButton>
    );
}

// Its dot says that something waits in the options: a proposal, or a connection of the agent to look at.
function OptionsButton({ blockId }: { blockId: string }) {
    const t = useT();
    const open = useAtomValue(CommandPanelModel.getInstance().openAtom);
    const hasProposal = useAtomValue(HeaderProposals.getInstance().hasProposalAtom(blockId));
    const toSee = useAgentLinksToSee(blockId);
    const shown = open?.blockId === blockId;
    const lines = [
        t(hasProposal ? "wave.block.suggestionsAndOptions" : "wave.block.commandsAndOptions", {
            shortcut: formatShortcutById("command-panel"),
        }),
    ];
    if (toSee > 0) {
        lines.push(tCount("agentBar.links", toSee));
    }
    return (
        <BarIcon
            label={lines.join("\n")}
            className={cn("block-frame-settings", (hasProposal || toSee > 0) && "molten-has-proposal")}
            aria-haspopup="dialog"
            aria-expanded={shown}
            onClick={(e) => {
                e.stopPropagation();
                openCommandPanelFromTrigger(blockId, e.currentTarget);
            }}
            data-testid="agent-bar-options"
        >
            <SlidersHorizontal size={14} aria-hidden />
        </BarIcon>
    );
}

export function AgentBarEnd({ blockId, nodeModel }: { blockId: string; nodeModel: NodeModel }) {
    const t = useT();
    const magnified = useAtomValue(nodeModel.isMagnified);
    const ephemeral = useAtomValue(nodeModel.isEphemeral);
    const numLeafs = useAtomValue(nodeModel.numLeafs);
    const guard = useCloseGuard(magnified, () => uxCloseBlock(blockId));
    const anchor = useCallback(() => optionsButtonOf(blockId), [blockId]);
    return (
        <div className="block-frame-end-icons mt-bar-end">
            <LookSwitch blockId={blockId} />
            <div className="mt-bar-icons">
                <OptionsButton blockId={blockId} />
                {ephemeral ? (
                    <BarIcon label={t("wave.block.addToLayout")} onClick={() => nodeModel.addEphemeralNodeToLayout()}>
                        <CirclePlus size={14} aria-hidden />
                    </BarIcon>
                ) : (
                    <BarIcon
                        label={t(magnified ? "wave.block.unmagnify" : "wave.block.magnify")}
                        className="block-frame-magnify"
                        disabled={numLeafs <= 1}
                        onClick={(e) => {
                            e.stopPropagation();
                            nodeModel.toggleMagnify();
                            setTimeout(() => refocusNode(blockId), 50);
                        }}
                    >
                        {magnified ? <Minimize size={14} aria-hidden /> : <Maximize size={14} aria-hidden />}
                    </BarIcon>
                )}
                {magnified ? null : (
                    <BarIcon
                        label={t("common.close")}
                        className="block-frame-default-close"
                        onPointerLeave={guard.onPointerLeave}
                        onClick={(e) => {
                            e.stopPropagation();
                            guard.onClick();
                        }}
                    >
                        <X size={14} aria-hidden />
                    </BarIcon>
                )}
            </div>
            <AgentLinksHost blockId={blockId} anchor={anchor} />
            <CarpetChooserHost blockId={blockId} />
        </div>
    );
}
