// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What the bar of an agent's panel no longer shows (FR-CONV-001, #3159), in its Commands and options: the agent's
// connections and its account with the agent's own commands, and "This panel", the connection, the splits, the carpet and
// the restart. Each row opens the same thing the button did, under the Commands and options button when it needs a place.

import { getBlockComponentModel, globalStore } from "@/app/store/global";
import { getLayoutModelForStaticTab } from "@/layout/index";
import { fireAndForget, isLocalConnName } from "@/util/util";
import type { Atom } from "jotai";
import { openAgentConnections } from "../../agent-links/agent-links-button";
import { linksToSee, waitingHandoffs } from "../../agent-links/agent-links-model";
import { AgentLinks } from "../../agent-links/agent-links-store";
import { agentCallName } from "../../agent-state-model";
import { wearsAgentBar } from "../../header/agent-ground";
import { t, tCount } from "../../i18n/i18n";
import { MoltentermNotifications } from "../../notifications-store";
import { multiAccountAgents } from "../../settings/agent-accounts-model";
import { requestAccountMenu } from "../../settings/agent-accounts-pane";
import { currentAccounts } from "../../settings/agent-accounts-store";
import { formatShortcutById } from "../../shortcuts/format";
import { splitPanel } from "../../split/split";
import { SplitDownIcon, splitDownLabel, SplitRightIcon, splitRightLabel } from "../../split/split-menu";
import { isPinned } from "../../view360/view360-pin";
import { headerPlacement, openCarpetChooser } from "../../view360/view360-places";
import { optionsButtonOf } from "../command-panel-store";
import { CommandProvider, PanelActionResult, PanelContext, PanelItem, PanelSection } from "../panel-types";

type TermModelLike = ViewModel & {
    useTermHeader?: Atom<boolean>;
    endIconButtons?: Atom<IconButtonDecl[]>;
    forceRestartController?: () => Promise<void>;
};

// The panel wears the agent's bar: the same rule as its header's.
export function hasAgentBar(ctx: PanelContext): boolean {
    const model = ctx.viewModel as TermModelLike;
    if (ctx.view !== "term" || model?.useTermHeader == null) {
        return false;
    }
    return wearsAgentBar(globalStore.get(model.useTermHeader) === true, ctx.agent, false);
}

// The action opens something of its own: the command panel closes and leaves the focus to it.
function opens(run: () => void): Pick<Extract<PanelItem, { type: "action" }>, "type" | "awaitResult" | "run"> {
    return {
        type: "action",
        awaitResult: true,
        run: (): PanelActionResult => {
            run();
            return "away";
        },
    };
}

export function agentConnectionItems(ctx: PanelContext): PanelItem[] {
    const blockId = ctx.blockId;
    const links = globalStore.get(AgentLinks.getInstance().blockAtom(blockId));
    const entries = globalStore.get(MoltentermNotifications.getInstance().entriesAtom);
    const toSee = linksToSee(links, waitingHandoffs(entries, blockId));
    const items: PanelItem[] = [
        {
            id: "agent:connections",
            label: t("cmdpanel.agentConnections.label"),
            icon: "plug",
            detail: toSee > 0 ? tCount("cmdpanel.agentConnections", toSee) : undefined,
            keywords: ["mcp", "links", "handoff", "sites"],
            ...opens(() => openAgentConnections(blockId)),
        },
    ];
    if (multiAccountAgents(currentAccounts()).some((a) => a.id === ctx.agent?.agent)) {
        items.push({
            id: "agent:account",
            label: t("cmdpanel.changeAccount"),
            icon: "user-gear",
            keywords: ["account", "sign in", "login"],
            ...opens(() => requestAccountMenu(blockId, optionsButtonOf(blockId))),
        });
    }
    return items;
}

function connectionItem(ctx: PanelContext): PanelItem {
    const connection = ctx.meta?.connection as string;
    const local = isLocalConnName(connection);
    return {
        id: "panel:connection",
        label: t("cmdpanel.thisPanel.connection"),
        icon: "display",
        detail: local ? t("cmdpanel.thisPanel.local") : connection,
        keywords: ["ssh", "remote", "host", "switch connection"],
        ...opens(() => getBlockComponentModel(ctx.blockId)?.openSwitchConnection?.()),
    };
}

function carpetItem(blockId: string): PanelItem {
    const view360 = getLayoutModelForStaticTab()?.moltenView360 ?? null;
    if (view360 == null) {
        return null;
    }
    const placement = headerPlacement(
        globalStore.get(view360.activeAtom),
        globalStore.get(view360.placementsAtom),
        globalStore.get(view360.rolesAtom),
        blockId
    );
    if (placement == null || placement === "first") {
        return null;
    }
    const shared = { icon: "layer-group", keywords: ["360", "carpet", "visible panels", "pin"] };
    if (isPinned(placement)) {
        return {
            id: "panel:unpin",
            type: "action",
            label: t("view360.places.unpin"),
            detail: t("cmdpanel.thisPanel.pinned"),
            shortcut: formatShortcutById("pin-panel"),
            run: () => {
                view360.unpin(blockId);
            },
            ...shared,
        };
    }
    return {
        id: "panel:carpet",
        label: t("cmdpanel.thisPanel.carpet"),
        ...shared,
        ...opens(() => openCarpetChooser(blockId, optionsButtonOf(blockId))),
    };
}

// Restarting the terminal ends the agent that runs in it: said and confirmed first.
function relaunchItem(ctx: PanelContext): PanelItem {
    const model = ctx.viewModel as TermModelLike;
    if (typeof model?.forceRestartController !== "function") {
        return null;
    }
    const name = agentCallName(ctx.agent);
    return {
        id: "panel:relaunch",
        type: "action",
        label: t("cmdpanel.thisPanel.relaunch"),
        icon: "rotate-right",
        detail: t("cmdpanel.thisPanel.relaunchDetail", { name }),
        keywords: ["restart", "reload", "shell"],
        awaitResult: true,
        run: (): PanelActionResult => ({
            id: "panel:relaunch:ask",
            tone: "warning",
            role: "alertdialog",
            message: t("cmdpanel.thisPanel.relaunchAsk", { name }),
            actions: [
                { id: "cancel", label: t("common.cancel"), run: () => "dismiss" },
                {
                    id: "confirm",
                    label: t("cmdpanel.thisPanel.relaunchDo"),
                    primary: true,
                    destructive: true,
                    run: () => {
                        fireAndForget(() => model.forceRestartController());
                        return "close";
                    },
                },
            ],
        }),
    };
}

// The terminal's own rare buttons (the shell integration's while the AI panel is open, the WebGL debug one): rows here,
// under the title each had.
function viewButtonItems(ctx: PanelContext): PanelItem[] {
    const buttons = (ctx.viewModel as TermModelLike)?.endIconButtons;
    const decls = buttons == null ? [] : (globalStore.get(buttons) ?? []);
    return decls
        .filter((decl) => typeof decl.title === "string" && decl.title.trim() !== "")
        .map((decl, i) => ({
            id: `panel:view:${i}`,
            type: "action" as const,
            label: decl.title,
            icon: typeof decl.icon === "string" ? decl.icon : undefined,
            disabled: decl.disabled || decl.noAction || decl.click == null,
            run: () => decl.click?.(null),
        }));
}

export function thisPanelSection(ctx: PanelContext): PanelSection {
    const blockId = ctx.blockId;
    const items: PanelItem[] = [
        connectionItem(ctx),
        {
            id: "panel:split-right",
            label: splitRightLabel(),
            icon: SplitRightIcon,
            shortcut: formatShortcutById("split-right"),
            keywords: ["new panel", "beside"],
            ...opens(() => fireAndForget(() => splitPanel(blockId, "right"))),
        },
        {
            id: "panel:split-down",
            label: splitDownLabel(),
            icon: SplitDownIcon,
            shortcut: formatShortcutById("split-down"),
            keywords: ["new panel", "below"],
            ...opens(() => fireAndForget(() => splitPanel(blockId, "down"))),
        },
        carpetItem(blockId),
        relaunchItem(ctx),
        ...viewButtonItems(ctx),
    ];
    return {
        id: "panel",
        kind: "molten",
        title: t("cmdpanel.thisPanel.title"),
        items: items.filter((i) => i != null),
    };
}

export const AgentConnectionsProvider: CommandProvider = {
    id: "agent-connections",
    kind: "agent",
    order: 10,
    needs: ["terminal", "agent:*"],
    when: hasAgentBar,
    sections: (ctx) => [
        {
            id: "agent",
            kind: "agent",
            title: t("cmdpanel.agent.sectionTitle", { agent: agentCallName(ctx.agent) }),
            items: agentConnectionItems(ctx),
        },
    ],
};

export const ThisPanelProvider: CommandProvider = {
    id: "this-panel",
    kind: "molten",
    order: -10,
    needs: ["terminal", "agent:*"],
    when: hasAgentBar,
    sections: (ctx) => [thisPanelSection(ctx)],
};
