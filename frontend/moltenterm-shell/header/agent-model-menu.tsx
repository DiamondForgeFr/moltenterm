// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The model and the effort of an agent, chosen under its bar (FR-CONV-001, #3159), in the terminal look and in the
// conversation alike. The choices are the command panel's (agent-commands.ts), typed by the same guarded call: what the CLI
// takes as a command is chosen here without going to the terminal; what it only takes from a list of its own says so and
// opens that list in the terminal. A refusal ("Claude Code is working") is said in the menu, with what to do. Loaded with
// the first click (agent-bar.tsx).

import { refocusNode } from "@/app/store/global";
import { globalStore } from "@/app/store/jotaiStore";
import { cn } from "@/util/util";
import { Check } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { agentCallName, type AgentStateInfo, agentToolName } from "../agent-state-model";
import {
    type AgentCommandHandlers,
    agentCommandTable,
    type AgentInputInfo,
    effortItem,
    effortStyleOf,
    ModelAction,
    modelItem,
} from "../command-panel/agent-commands";
import { AgentInputs } from "../command-panel/agent-input-store";
import { agentHandlers } from "../command-panel/agent-run";
import type { PanelActionResult, PanelChoiceOption, PanelFeedback } from "../command-panel/panel-types";
import { LookStore } from "../conversation/look-store";
import { chooseOnSwitch } from "../conversation/look-switch";
import { useT } from "../i18n/i18n";
import { MoltenButton } from "../suite/button";
import { Callout } from "../suite/labels";
import { Popover } from "../suite/popover";
import { DominoLoader } from "../suite/suite";
import { effortName } from "./agent-bar-model";
import "./agent-bar.css";

export type AgentModelMenuProps = {
    blockId: string;
    agent: AgentStateInfo;
    anchor: Element;
    onClose: () => void;
};

export type MenuChoice = {
    id: string;
    label: string;
    detail?: string;
    current: boolean;
    run?: PanelChoiceOption["run"];
};

export type MenuGroup = { id: "model" | "effort"; title: string; note: string; choices: MenuChoice[] };

// The agent's own list, the only way for a CLI whose model command takes no name.
const OwnListId = "model:picker";
const EffortListId = "effort:model";

// What most rows of a group say of themselves ("Saved as your default") is said once, beside its title; a row that says
// something else ("This session") keeps it.
function sharedNote(options: PanelChoiceOption[]): string {
    const counts = new Map<string, number>();
    for (const o of options) {
        if (o.run != null) {
            counts.set(o.detail ?? "", (counts.get(o.detail ?? "") ?? 0) + 1);
        }
    }
    let rtn = "";
    for (const [detail, count] of counts) {
        if (detail !== "" && count > 1 && count > (counts.get(rtn) ?? 0)) {
            rtn = detail;
        }
    }
    return rtn;
}

export function modelMenuGroups(
    agent: AgentStateInfo,
    info: AgentInputInfo,
    handlers: AgentCommandHandlers,
    t: (key: string, vars?: Record<string, string>) => string
): MenuGroup[] {
    const def = agentCommandTable(agent?.agent)?.find((c) => c.action === ModelAction);
    if (def == null) {
        return [];
    }
    const options = modelItem(agent, info, def, handlers).options;
    const named = options.filter((o) => o.id !== OwnListId);
    const note = sharedNote(named);
    const groups: MenuGroup[] = [
        {
            id: "model",
            title: t("cmdpanel.agent.model"),
            note,
            choices: [
                ...named.map((o) => ({
                    id: o.id,
                    label: o.label,
                    detail: o.run != null && o.detail !== note ? o.detail : undefined,
                    current: o.checked === true,
                    run: o.run,
                })),
                ...options
                    .filter((o) => o.id === OwnListId)
                    .map((o) => ({
                        id: o.id,
                        label: o.label,
                        detail: t("agentBar.model.inTheTerminal"),
                        current: false,
                        run: o.run,
                    })),
            ],
        },
    ];
    const style = effortStyleOf(agent?.agent);
    if (style == null) {
        return groups;
    }
    // Without a level MoltenTerm can set, the row would open the same list as the model's own: it is there once.
    const levels = effortItem(agent, info, style, handlers).options.filter((o) => o.id !== EffortListId);
    if (levels.length > 0) {
        const levelNote = sharedNote(levels);
        groups.push({
            id: "effort",
            title: t("cmdpanel.agent.effort"),
            note: levelNote,
            choices: levels.map((o) => ({
                id: o.id,
                label: effortName(o.label),
                detail: o.run != null && o.detail !== levelNote ? o.detail : undefined,
                current: o.checked === true,
                run: o.run,
            })),
        });
    }
    return groups;
}

// The agent's own list opens in its terminal: the conversation gives way to it.
export function showTerminalOf(blockId: string) {
    const look = globalStore.get(LookStore.getInstance().stateAtom(blockId));
    if (look?.displayed === "conversation") {
        chooseOnSwitch(blockId, "terminal", false);
    }
}

function moveFocus(list: HTMLElement, key: string): boolean {
    const rows = Array.from(list?.querySelectorAll<HTMLElement>('[role="menuitemradio"], [role="menuitem"]') ?? []);
    if (rows.length === 0) {
        return false;
    }
    const at = rows.indexOf(document.activeElement as HTMLElement);
    const last = rows.length - 1;
    const next: Record<string, number> = {
        ArrowDown: at >= last ? 0 : at + 1,
        ArrowUp: at <= 0 ? last : at - 1,
        Home: 0,
        End: last,
    };
    if (next[key] == null) {
        return false;
    }
    rows[next[key]].focus();
    return true;
}

export function AgentModelMenu({ blockId, agent, anchor, onClose }: AgentModelMenuProps) {
    const t = useT();
    const inputs = AgentInputs.getInstance();
    const [info, setInfo] = useState<AgentInputInfo>(() => inputs.infos.get(blockId)?.info ?? null);
    const [read, setRead] = useState(false);
    const [busy, setBusy] = useState<string>(null);
    const [feedback, setFeedback] = useState<PanelFeedback>(null);
    const list = useRef<HTMLDivElement>(null);
    const alive = useRef(true);

    // The menu opens once its choices are read, so it does not grow under the pointer; it waits for a moment only.
    useEffect(() => {
        alive.current = true;
        const take = () => {
            if (alive.current) {
                setInfo(inputs.infos.get(blockId)?.info ?? null);
            }
        };
        void inputs.ready(blockId).then(() => {
            take();
            if (alive.current) {
                setRead(true);
            }
        });
        void inputs.refresh(blockId).then(take);
        return () => {
            alive.current = false;
        };
    }, [inputs, blockId]);

    const settle = (result: PanelActionResult) => {
        if (!alive.current) {
            return;
        }
        if (result != null && typeof result === "object") {
            setFeedback(result);
            return;
        }
        setFeedback(null);
        if (result === "dismiss") {
            return;
        }
        onClose();
        if (result !== "away") {
            // The keyboard goes back to the panel, not to the button the menu hangs from: the agent's own list waits for it
            // in the terminal, and the developer goes on writing after a choice.
            setTimeout(() => refocusNode(blockId), 50);
        }
    };
    const onChoose = async (id: string, run: PanelChoiceOption["run"]) => {
        if (run == null || busy != null) {
            return;
        }
        setBusy(id);
        const result = (await run()) as PanelActionResult;
        if (alive.current) {
            setBusy(null);
        }
        if (id === OwnListId && (result == null || result === "close")) {
            showTerminalOf(blockId);
        }
        settle(result);
    };

    const handlers = agentHandlers({ blockId, agent: agent.agent, reveal: () => showTerminalOf(blockId) });
    const groups = modelMenuGroups(agent, info, handlers, t);
    const ownListOnly = !groups.some((g) => g.choices.some((c) => c.run != null && c.id !== OwnListId));
    const onPlaced = useCallback((placed: boolean) => {
        if (placed && !list.current?.contains(document.activeElement)) {
            const current = list.current?.querySelector<HTMLElement>('[aria-checked="true"]');
            (current ?? list.current?.querySelector<HTMLElement>("button"))?.focus({ preventScroll: true });
        }
    }, []);
    const pane = anchor?.closest("[data-blockid]") ?? undefined;
    if (!read) {
        return null;
    }
    return (
        <Popover
            // At the panel's edge, whatever the length of the agent's name: the lead spans the bar's height from there.
            anchor={anchor?.closest(".mt-bar-lead") ?? anchor}
            onClose={onClose}
            placement="bottom-start"
            strategy="fixed"
            gap={5}
            edge={8}
            slide
            flip={false}
            fit={{}}
            boundary={pane}
            // The button closes it by its own click.
            dismiss={{ outsidePress: (event) => !anchor?.contains(event.target as Node) }}
            focus="managed"
            initialFocus={-1}
            onPlaced={onPlaced}
            elementRef={list}
            className="mt-bar-menu"
            role="dialog"
            aria-label={t("agentBar.model.choose", { name: agentCallName(agent) })}
            data-testid="agent-model-menu"
            onKeyDown={(e: React.KeyboardEvent) => {
                if (moveFocus(list.current, e.key)) {
                    e.preventDefault();
                    e.stopPropagation();
                }
            }}
        >
            {groups.map((group) => (
                <div key={group.id} role="group" aria-label={group.title} className="mt-bar-menu-group">
                    <div className="mt-bar-menu-head">
                        <span className="mt-bar-menu-title">{group.title}</span>
                        {group.note ? <span className="mt-bar-menu-meta">{group.note}</span> : null}
                    </div>
                    {group.choices.map((choice) => (
                        <button
                            key={choice.id}
                            type="button"
                            role={choice.id === OwnListId ? "menuitem" : "menuitemradio"}
                            aria-checked={choice.id === OwnListId ? undefined : choice.current}
                            aria-disabled={choice.run == null || undefined}
                            className={cn("mt-bar-menu-row", choice.run == null && "is-current")}
                            onClick={() => void onChoose(choice.id, choice.run)}
                            data-testid={`agent-choice-${choice.id}`}
                        >
                            <span className="mt-bar-menu-label">{choice.label}</span>
                            {choice.detail ? <span className="mt-bar-menu-meta">{choice.detail}</span> : null}
                            {busy === choice.id ? <DominoLoader /> : null}
                            {choice.current && busy !== choice.id ? (
                                <Check size={14} className="mt-bar-menu-tick" aria-hidden />
                            ) : null}
                        </button>
                    ))}
                </div>
            ))}
            {ownListOnly ? (
                <p className="mt-bar-menu-note">{t("agentBar.model.ownList", { agent: agentToolName(agent) })}</p>
            ) : null}
            {feedback != null ? (
                <Callout
                    tone={feedback.tone === "danger" ? "danger" : feedback.tone === "warning" ? "warning" : "info"}
                    role={feedback.role ?? "alert"}
                    className="mt-bar-menu-feedback"
                >
                    <span>{feedback.message}</span>
                    {feedback.actions?.length ? (
                        <span className="mt-bar-menu-actions">
                            {feedback.actions.map((action) => (
                                <MoltenButton
                                    key={action.id}
                                    type="button"
                                    size="sm"
                                    variant={action.primary ? "secondary" : "ghost"}
                                    onClick={() => void Promise.resolve(action.run()).then(settle)}
                                >
                                    {action.label}
                                </MoltenButton>
                            ))}
                        </span>
                    ) : null}
                </Callout>
            ) : null}
        </Popover>
    );
}
