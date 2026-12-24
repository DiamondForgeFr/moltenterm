// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The MoltenTerm section of a terminal's command panel (FR-SHELL-049, DS-SHELL-089): MoltenTerm's own actions for
// this panel. An item registers only when its feature exists in the build, so an unshipped one is absent rather than
// disabled; the ticket that ships one adds it here:
// - Morph MoltenTerm… once the palette has a morph flow to open (#163);
// - Continue with another agent ▸ with #331 (FR-CONT-010), opening its agent list;
// - Auto-approve this terminal with #386: a toggle at This panel only, off by default, named by the header Pill;
// - Agent integration (per agent, Everywhere) with #322 (FR-SHELL-040): it writes agent:integrateoff;
// - Link to the workspace task once a terminal can be linked to its workspace's task checkpoint (FR-CONT).
// Shipped: Durable session (the terminal's durability, moved out of Wave's Advanced menu and, with FR-SHELL-052, out
// of the header, whose pill only names it) and Open the companion. The terminal's proposals are suggestions
// (proposals.ts).

import { getBlockTermDurableAtom, globalStore } from "@/app/store/global";
import { findCompanionBlock, toggleCompanion } from "../../companion/companion-open";
import { conversationToggleKeys, toggleFocusedLook } from "../../conversation/look-keys";
import { LookStore } from "../../conversation/look-store";
import { t } from "../../i18n/i18n";
import { formatShortcutById } from "../../shortcuts/format";
import { readSettings } from "../bindings";
import { CommandProvider, PanelContext, PanelItem, PanelSection } from "../panel-types";
import { CodingAgentProvider } from "./coding-agent";
import { MoltenWidgetProviders } from "./molten-widgets";
import { ProposalsProvider } from "./proposals";

type DurableTermModel = { restartSessionWithDurability?: (durable: boolean) => Promise<void> };

// A page rather than a toggle: either way the shell restarts, which ends what runs in it, so the panel says so first.
export function durableSessionItem(ctx: PanelContext, durable: boolean): PanelItem {
    const restart = (ctx.viewModel as DurableTermModel)?.restartSessionWithDurability;
    if (durable == null || typeof restart !== "function") {
        return null;
    }
    const model = ctx.viewModel as DurableTermModel;
    return {
        id: "molten:durable",
        type: "page",
        label: t("cmdpanel.durable.label"),
        icon: "shield",
        valueLabel: durable ? t("common.on") : t("common.off"),
        keywords: ["durability", "persist", "keep running"],
        items: [
            {
                id: "molten:durable:info",
                type: "info",
                label: durable ? t("cmdpanel.durable.infoOn") : t("cmdpanel.durable.infoOff"),
            },
            {
                id: durable ? "molten:durable:off" : "molten:durable:on",
                type: "action",
                label: durable ? t("cmdpanel.durable.restartStandard") : t("cmdpanel.durable.restartDurable"),
                detail: t("cmdpanel.durable.restartDetail"),
                icon: "rotate-right",
                destructive: true,
                run: () => model.restartSessionWithDurability(!durable),
            },
        ],
    };
}

export function companionItem(ctx: PanelContext, open: boolean): PanelItem {
    if (!ctx.capabilities.has("agent")) {
        return null;
    }
    return {
        id: "molten:companion",
        type: "action",
        label: open ? t("cmdpanel.companion.close") : t("cmdpanel.companion.open"),
        icon: "book-open",
        keywords: ["agent companion", "session", "transcript"],
        shortcut: formatShortcutById("companion"),
        run: () => toggleCompanion(ctx.blockId),
    };
}

// The conversation view is a preview (FR-CONV-002, #3069, #3068): it shows only with the conversation:preview setting on,
// for the Claude Code session of a local terminal, the one agent whose session it reads so far. It does what the switch
// of the terminal's header does: the conversation over the terminal, or the terminal back.
export function conversationItem(ctx: PanelContext): PanelItem {
    if (readSettings("conversation:preview") !== true) {
        return null;
    }
    if (!ctx.capabilities.has("terminal") || !ctx.capabilities.has("agent:claude") || ctx.capabilities.has("remote")) {
        return null;
    }
    const conversation = LookStore.getInstance().state(ctx.blockId).wanted === "conversation";
    return {
        id: "molten:conversation",
        type: "action",
        label: t(conversation ? "cmdpanel.conversation.close" : "cmdpanel.conversation.open"),
        icon: conversation ? "terminal" : "message",
        shortcut: conversationToggleKeys(),
        keywords: ["conversation", "chat", "messages", "session", "transcript", "terminal", "preview"],
        run: () => {
            toggleFocusedLook(ctx.blockId);
        },
    };
}

export function moltenSections(ctx: PanelContext): PanelSection[] {
    const durable = globalStore.get(getBlockTermDurableAtom(ctx.blockId));
    const items = [
        companionItem(ctx, findCompanionBlock(ctx.blockId) != null),
        conversationItem(ctx),
        durableSessionItem(ctx, durable),
    ].filter((i) => i != null);
    return [{ id: "molten", kind: "molten", title: "MoltenTerm", items }];
}

export const MoltenProvider: CommandProvider = {
    id: "molten",
    kind: "molten",
    needs: ["terminal"],
    sections: moltenSections,
};

// Everything MoltenTerm's own providers add, registered together by the panel host.
export const MoltenProviders: CommandProvider[] = [
    MoltenProvider,
    ProposalsProvider,
    ...MoltenWidgetProviders,
    CodingAgentProvider,
];
