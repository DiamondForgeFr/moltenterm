// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The connections icon of a terminal's header (FR-CONT-022). Every block header draws it, so it stays in the entry; the
// menu it opens (agent-links-menu.tsx, about 30 KB of rows and confirmations) loads with the first click, behind the
// button's own boundary (NFR-PERF-003, bundle.initialJsMB, #3022).

import { globalStore } from "@/app/store/jotaiStore";
import { useAtomValue } from "jotai";
import { memo, useEffect, useRef, useState } from "react";
import { AgentInfoModel } from "../agent-info/agent-info-store";
import { AgentStates } from "../agent-state-store";
import { useT } from "../i18n/i18n";
import { onDemandComponent } from "../lazy/component-lazy";
import { MoltentermNotifications } from "../notifications-store";
import { SidebarModel } from "../sidebar/sidebar-store";
import { StateMark } from "../state-mark";
import { headerBadge, linksToSee, openRequestFor, showLinksIcon, waitingHandoffs } from "./agent-links-model";
import { AgentLinks } from "./agent-links-store";

const LinksMenu = onDemandComponent<{ blockId: string; anchor: Element; onClose: () => void }>(() =>
    import("./agent-links-menu").then((m) => m.LinksMenu)
);

// The bar of an agent's panel (#3159) draws no plug: its Commands and options carries the row "Agent connections" and a dot
// while one asks for the developer. How many do.
export function useAgentLinksToSee(blockId: string): number {
    const links = useAtomValue(AgentLinks.getInstance().blockAtom(blockId));
    const notifications = useAtomValue(MoltentermNotifications.getInstance().entriesAtom);
    return linksToSee(links, waitingHandoffs(notifications, blockId));
}

// What the plug did for that bar without being drawn: it opens the connections' menu under `anchor` when a notification or
// the row asks for it (openRequestAtom).
export function AgentLinksHost({ blockId, anchor }: { blockId: string; anchor: () => Element }) {
    const store = AgentLinks.getInstance();
    const openRequest = useAtomValue(store.openRequestAtom);
    const [open, setOpen] = useState<Element>(null);
    useEffect(() => {
        if (!openRequestFor(openRequest, blockId, Date.now())) {
            return;
        }
        store.clearOpenRequest();
        setOpen(anchor());
    }, [openRequest, blockId]);
    return open == null ? null : <LinksMenu blockId={blockId} anchor={open} onClose={() => setOpen(null)} />;
}

// Where the plug's click led: everything about the agent under the workspace sidebar (FR-SHELL-084), the menu without it.
export function openAgentConnections(blockId: string) {
    if (globalStore.get(SidebarModel.getInstance().enabledAtom)) {
        AgentInfoModel.getInstance().open(blockId);
        return;
    }
    AgentLinks.getInstance().requestOpen({ blockid: blockId });
}

// The 4th header icon (beside the command panel trigger, magnify and close): on a terminal holding an agent or a
// MoltenTerm MCP link, with the worst state as its badge.
export const AgentLinksHeaderButton = memo(({ blockId, termHeader }: { blockId: string; termHeader: boolean }) => {
    const t = useT();
    const store = AgentLinks.getInstance();
    const links = useAtomValue(store.blockAtom(termHeader ? blockId : null));
    const agent = useAtomValue(AgentStates.getInstance().blockAtom(termHeader ? blockId : null));
    const notifications = useAtomValue(MoltentermNotifications.getInstance().entriesAtom);
    const openRequest = useAtomValue(store.openRequestAtom);
    const sidebarOn = useAtomValue(SidebarModel.getInstance().enabledAtom);
    const buttonRef = useRef<HTMLButtonElement>(null);
    const [open, setOpen] = useState(false);
    const visible = termHeader && showLinksIcon(agent != null, links);

    useEffect(() => {
        if (!visible || !openRequestFor(openRequest, blockId, Date.now())) {
            return;
        }
        store.clearOpenRequest();
        setOpen(true);
    }, [visible, openRequest, blockId]);

    if (!visible) {
        return null;
    }
    const badge = headerBadge(links, waitingHandoffs(notifications, blockId));
    const status = t(badge ? `agentLinks.icon.${badge}` : "agentLinks.icon.ok");
    const title =
        agent != null && sidebarOn
            ? `${t("agentInfo.plugTitle", { name: agent.firstname || agent.agentname || agent.agent })}\n${status}`
            : status;
    return (
        <>
            <button
                ref={buttonRef}
                type="button"
                className="wave-iconbutton relative cursor-pointer"
                data-tip={title}
                aria-label={title}
                aria-haspopup="dialog"
                aria-expanded={open}
                onMouseDown={(e) => e.stopPropagation()}
                onClick={(e) => {
                    e.stopPropagation();
                    // Under the workspace sidebar the plug opens everything about the agent (FR-SHELL-084), whose
                    // Connections keep this menu; a terminal without a detected agent keeps the menu itself.
                    if (agent != null && sidebarOn) {
                        AgentInfoModel.getInstance().open(blockId);
                        return;
                    }
                    setOpen(!open);
                }}
                data-testid="agent-links-button"
                data-badge={badge ?? "none"}
            >
                <i className="fa fa-solid fa-plug" />
                {badge ? (
                    <StateMark kind={badge === "broken" ? "blocked" : "waiting"} className="absolute top-0 right-0" />
                ) : null}
            </button>
            {open && buttonRef.current ? (
                <LinksMenu blockId={blockId} anchor={buttonRef.current} onClose={() => setOpen(false)} />
            ) : null}
        </>
    );
});
AgentLinksHeaderButton.displayName = "AgentLinksHeaderButton";
