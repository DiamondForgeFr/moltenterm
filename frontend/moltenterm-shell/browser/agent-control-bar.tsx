// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The control bar of a tab an agent drives (FR-BRW-008, DS-BRW-011): above the page, in the engine choice's slot and
// style, calm (no warning colour, no modal). "<Agent> is controlling this tab", the last action on one line, Take over
// and Stop; the user's click or key in the page is held back and the line says how to take over (#971). After Take
// over, "You took over" with "Give back to <Agent>". When the agent puts the page in front of the developer, the line
// reads "<Agent> is showing you this page" for a few seconds (#1994).

import { Button } from "@/app/element/button";
import { cn } from "@/util/util";
import { atom, PrimitiveAtom, useAtomValue } from "jotai";
import { useEffect, useState } from "react";
import { useT } from "../i18n/i18n";
import { MoltenButton } from "../suite/button";
import { InfoBar } from "../suite/info-bar";
import { Tag } from "../suite/labels";
import { ActionCueMs, activeCue, BrowserAgentModel, controlBarView, permissionBarView } from "./browser-agent";
import type { HttpAuthAsk } from "./http-auth";
import type { HttpAuthModel } from "./http-auth-store";

// A bar without a model of sign-ins reads none.
const NoAsksAtom = atom({}) as PrimitiveAtom<Record<string, HttpAuthAsk[]>>;

export function AgentControlBar({
    agents,
    tabId,
    signIns,
}: {
    agents: BrowserAgentModel;
    tabId: string;
    // The tab's sign-in questions: while one is open, the line says the agent waits for it (#2726).
    signIns?: HttpAuthModel;
}) {
    const t = useT();
    const tabs = useAtomValue(agents.tabsAtom);
    const held = useAtomValue(agents.heldAtom);
    const shown = useAtomValue(agents.shownAtom);
    const asks = useAtomValue(signIns?.asksAtom ?? NoAsksAtom);
    const view = controlBarView(tabs[tabId], held[tabId] === true, shown[tabId] === true, asks[tabId]?.[0]?.host ?? "");
    // The site permission bar takes this slot while the agent waits for the user's answer.
    if (view == null || permissionBarView(tabs[tabId]) != null) {
        return null;
    }
    return (
        <InfoBar role="region" aria-label={t("browser.agent.controlAria")} className="molten-browser-agentbar">
            <i
                aria-hidden="true"
                className={cn(
                    "fa fa-solid shrink-0 text-11",
                    view.takenOver ? "fa-hand text-secondary" : "fa-robot text-[var(--mt-state-running)]"
                )}
            />
            <div aria-live="polite" className="flex min-w-[150px] flex-1 items-baseline gap-2 truncate">
                <span className="truncate text-primary">{view.title}</span>
                {view.detail ? (
                    <span className={cn("min-w-0 truncate", view.shown ? "text-primary" : "text-secondary")}>
                        {view.detail}
                    </span>
                ) : null}
            </div>
            {view.viewport ? (
                <Tag data-tip={t("browser.agent.viewportTitle")} className="font-mono">
                    {view.viewport}
                </Tag>
            ) : null}
            <div className="flex shrink-0 items-center gap-2">
                {view.buttons.map((b) =>
                    b.primary ? (
                        <Button
                            key={b.action}
                            className="!h-6 !px-2.5 !text-12"
                            onClick={() => agents.control(tabId, b.action)}
                        >
                            {b.label}
                        </Button>
                    ) : (
                        <MoltenButton
                            key={b.action}
                            type="button"
                            onClick={() => agents.control(tabId, b.action)}
                            className="h-6 px-2.5 py-0"
                        >
                            {b.label}
                        </MoltenButton>
                    )
                )}
            </div>
        </InfoBar>
    );
}

// Where the agent just acted, drawn over the page (not injected in it): a pointer at the click point, an outline on the
// element. The input tools send the cue with each action.
export function AgentActionCueOverlay({ agents, tabId }: { agents: BrowserAgentModel; tabId: string }) {
    const tabs = useAtomValue(agents.tabsAtom);
    const tab = tabs[tabId];
    const [now, setNow] = useState(() => Date.now());
    useEffect(() => {
        if (tab?.cue == null || tab.actionts == null) {
            return;
        }
        setNow(Date.now());
        const timer = setTimeout(() => setNow(Date.now()), ActionCueMs + 50);
        return () => clearTimeout(timer);
    }, [tab?.actionts, tab?.cue]);
    const cue = activeCue(tab, now);
    if (cue == null) {
        return null;
    }
    const hasBox = cue.width > 0 && cue.height > 0;
    return (
        <div
            aria-hidden="true"
            className="molten-browser-agentcue pointer-events-none absolute inset-0 z-10 overflow-hidden"
        >
            {hasBox ? (
                <div
                    className="absolute rounded-4 border-2 border-accent"
                    style={{ left: cue.x, top: cue.y, width: cue.width, height: cue.height }}
                />
            ) : null}
            {!hasBox && cue.x != null && cue.y != null ? (
                <div
                    className="absolute h-3.5 w-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white bg-accent shadow-e2"
                    style={{ left: cue.x, top: cue.y }}
                />
            ) : null}
        </div>
    );
}
