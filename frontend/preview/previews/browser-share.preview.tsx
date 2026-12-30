// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The browser's share menu with "Restart and share" and "Reconnect and share" (#2724) on invented data, to compare with
// the validated mockup (pr-assets/mockups/2724/mockup-2724.html) state by state. The rows are the ones the share menu
// builds (browser-share.ts) and the menu is the app's own (menu-surface.tsx); the states are the request states of
// browser-reconnect-store.ts, set by hand: nothing runs here, there is no backend.
//   ?surface=states     (default) every state of an agent's row, one card each
//   ?surface=overview   the share button's menu, its submenu open (&auto=submenu opens it)
// &lang=fr and &theme=light as everywhere.

import { ContextMenuModel } from "@/app/store/contextmenu";
import { globalStore } from "@/app/store/jotaiStore";
import { atom, type PrimitiveAtom } from "jotai";
import { Share2 } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { AgentIntegrationRun } from "../../moltenterm-shell/agent-integration-runs";
import type { AgentStateInfo } from "../../moltenterm-shell/agent-state-model";
import type { AgentTab } from "../../moltenterm-shell/browser/browser-agent";
import type { ReconnectRequestView } from "../../moltenterm-shell/browser/browser-reconnect";
import {
    shareAgents,
    shareMenuItems,
    type ReconnectLive,
    type ShareActions,
    type ShareIntegration,
} from "../../moltenterm-shell/browser/browser-share";
import { I18nModel } from "../../moltenterm-shell/i18n/i18n";
import { anchoredMenuEvent, buttonMenuAnchor } from "../../moltenterm-shell/menu/menu-anchor";
import { MenuHost } from "../../moltenterm-shell/menu/menu-host";
import { MenuSurface } from "../../moltenterm-shell/menu/menu-surface";
import "../../moltenterm-shell/molten-button.css";
import "../../moltenterm-shell/moltenterm-shell.css";
import { MoltenButton } from "../../moltenterm-shell/suite/button";
import "../../moltenterm-shell/suite/button.css";

const query = new URLSearchParams(globalThis.location?.search);
if (query.get("lang")) {
    I18nModel.getInstance().setLanguageSetting(query.get("lang"));
}
if (query.get("theme") === "light") {
    globalThis.document?.documentElement.classList.add("mt-light", "df-light");
}
const Surface = query.get("surface") ?? "states";
const Auto = query.get("auto") ?? "";

const Tab = { id: "t1", url: "https://docs.exemple.dev/guide/demarrage", title: "Guide de démarrage" };

type Who = "albane" | "gaspard" | "hector" | "ondine";

// Who runs in which pane, as which agent, called what and in which folder.
const People: Record<Who, { block: string; agent: string; firstname: string; pane: string }> = {
    albane: { block: "term-a", agent: "claude", firstname: "Albane", pane: "Atelier" },
    gaspard: { block: "term-b", agent: "claude", firstname: "Gaspard", pane: "API" },
    hector: { block: "term-c", agent: "codex", firstname: "Hector", pane: "Tests" },
    ondine: { block: "term-d", agent: "codex", firstname: "Ondine", pane: "Docs" },
};

// Every card has its own panes, so that no two cards share a request: the number is the card's.
const idOf = (n: number, who: Who) => `${People[who].block}-${n}`;
const paneOf = (blockId: string) => Object.values(People).find((p) => blockId.startsWith(p.block))?.pane ?? "";

type Situation = "without" | "lost" | "connected" | "hookupoff";

function integrationOf(n: number, situations: Partial<Record<Who, Situation>>): ShareIntegration {
    const runs: AgentIntegrationRun[] = [];
    const linkInfos: ShareIntegration["linkInfos"] = {};
    const settings: Record<string, unknown> = {};
    for (const [who, situation] of Object.entries(situations) as [Who, Situation][]) {
        const blockid = idOf(n, who);
        const agent = People[who].agent;
        runs.push({ blockid, agent, integration: "on", browser: situation === "without" ? "none" : "added" });
        if (situation === "lost") {
            linkInfos[blockid] = { key: `molten-browser:${n}`, state: "broken", clientversion: "2.1.333" };
        }
        if (situation === "hookupoff") {
            settings["agent:integrateoff"] = [agent];
        }
    }
    return { runs, linkInfos, settings };
}

function stateOf(n: number, who: Who): AgentStateInfo {
    const p = People[who];
    return {
        blockid: idOf(n, who),
        agent: p.agent,
        agentname: p.agent === "claude" ? "Claude Code" : "Codex",
        firstname: p.firstname,
        state: "idle",
        version: 1,
    };
}

const LiveAtoms = new Map<string, PrimitiveAtom<ReconnectLive>>();

function liveAtom(blockId: string): PrimitiveAtom<ReconnectLive> {
    if (!LiveAtoms.has(blockId)) {
        LiveAtoms.set(blockId, atom<ReconnectLive>({}) as PrimitiveAtom<ReconnectLive>);
    }
    return LiveAtoms.get(blockId);
}

// A request in the state a card shows; the agent's own state is what Share and tell reads.
function request(blockId: string, over: Partial<ReconnectRequestView>, agentState = "idle"): void {
    globalStore.set(liveAtom(blockId), {
        request: { blockId, plan: "restart", state: "queued", targets: ["web-1/t1"], ...over },
        agentState,
    });
}

const Holder = atom<AgentTab>(null) as PrimitiveAtom<AgentTab>;

const Actions: ShareActions = {
    share: () => {},
    stopSharing: () => {},
    openAgentSettings: () => {},
    holder: Holder,
    reconnect: { start: () => {}, cancel: () => {}, accept: () => {}, tell: () => {}, live: liveAtom },
};

type Cast = {
    n: number;
    situations: Partial<Record<Who, Situation>>;
};

function menuOf({ n, situations }: Cast): ContextMenuItem[] {
    const who = Object.keys(situations) as Who[];
    const sessions = who
        .filter((w) => situations[w] === "connected")
        .map((w) => ({ blockid: idOf(n, w), sessionid: `s-${idOf(n, w)}`, agentname: stateOf(n, w).agentname }));
    const agents = shareAgents(
        who.map((w) => stateOf(n, w)),
        sessions,
        paneOf,
        integrationOf(n, situations)
    );
    return shareMenuItems(Tab as any, null, agents, "", Actions);
}

function entriesOf(cast: Cast): ContextMenuItem[] {
    return menuOf(cast).find((item) => item.type === "submenu").submenu;
}

type CardSpec = { n: number; title: string; why: string; cast: Cast; seed?: () => void };

const Cards: CardSpec[] = [
    {
        n: 1,
        title: "Démarrée sans le navigateur",
        why: "Lien without, ou skipped pour une raison qu'une relance corrige. Claude Code et Codex.",
        cast: { n: 1, situations: { albane: "without" } },
    },
    {
        n: 2,
        title: "Reconnexion possible sans relance",
        why: "Lien lost : /mcp reconnect molten-browser dans Claude Code au repos, ou la reconnexion de MoltenTerm.",
        cast: { n: 2, situations: { gaspard: "lost" } },
    },
    {
        n: 3,
        title: "Reconnexion en cours",
        why: "Relance de sa session, puis En attente de son navigateur ; une reconnexion à chaud dit Reconnexion.",
        cast: { n: 3, situations: { albane: "without", gaspard: "lost", hector: "without" } },
        seed: () => {
            request(idOf(3, "albane"), { state: "restarting" });
            request(idOf(3, "gaspard"), { state: "reconnecting", plan: "mcpreconnect" });
            request(idOf(3, "hector"), { state: "waitingsession" });
        },
    },
    {
        n: 4,
        title: "Agent occupé : relance à la fin de son tour",
        why: "Rien n'est tapé tant que l'agent travaille ou attend une réponse.",
        cast: { n: 4, situations: { albane: "without", ondine: "without" } },
        seed: () => {
            request(idOf(4, "albane"), { state: "queued", busy: "working" }, "working");
            request(idOf(4, "ondine"), { state: "queued", busy: "waiting" }, "waiting");
        },
    },
    {
        n: 5,
        title: "Partagé",
        why: "« Partager et prévenir » revient sous la ligne.",
        cast: { n: 5, situations: { albane: "without" } },
        seed: () => request(idOf(5, "albane"), { state: "shared", sessionId: "s-new" }),
    },
    {
        n: 6,
        title: "Échec, avec Réessayer",
        why: "La raison vient de wavesrv ou du délai dépassé. Rien n'est partagé en silence.",
        cast: { n: 6, situations: { albane: "without", gaspard: "lost" } },
        seed: () => {
            request(idOf(6, "albane"), { state: "failed", failure: { kind: "timeout", seconds: 60 } });
            request(idOf(6, "gaspard"), { state: "failed", plan: "mcpreconnect", failure: { kind: "draft" } });
        },
    },
    {
        n: 7,
        title: "Connexion de l'agent désactivée (inchangé)",
        why: "Liens offall et offagent : la relance n'aiderait pas, le chemin des réglages reste.",
        cast: { n: 7, situations: { hector: "hookupoff" } },
    },
];

for (const card of Cards) {
    card.seed?.();
}

// The menu of a card is drawn in place: its point is the card's own corner.
function CardMenu({ items }: { items: ContextMenuItem[] }) {
    const holder = useRef<HTMLDivElement>(null);
    const [point, setPoint] = useState<{ x: number; y: number }>(null);
    useLayoutEffect(() => {
        const rect = holder.current.getBoundingClientRect();
        setPoint({ x: rect.left, y: rect.top - 2 });
    }, []);
    return (
        <div ref={holder} className="relative" style={{ height: 150 }}>
            {point != null ? (
                <MenuSurface
                    items={items}
                    point={point}
                    portalRoot={holder.current}
                    onSelect={() => {}}
                    onCancel={() => {}}
                />
            ) : null}
        </div>
    );
}

function StatesSurface() {
    return (
        <div className="grid gap-x-10 gap-y-6 px-8 pb-8 pt-14" style={{ gridTemplateColumns: "repeat(2, 560px)" }}>
            {Cards.map((card) => (
                <div key={card.n} className="flex flex-col gap-2">
                    <div className="flex items-center gap-2 text-12 font-semibold">
                        <span className="inline-flex h-[18px] w-[18px] items-center justify-center rounded-4 bg-veil/10 text-11">
                            {card.n}
                        </span>
                        {card.title}
                    </div>
                    <CardMenu items={entriesOf(card.cast)} />
                    <div className="text-11 text-secondary">{card.why}</div>
                </div>
            ))}
        </div>
    );
}

// Clicks what the mockup shows open, once it is on the page: the menu is the app's own, drawn by the MenuHost.
function useAuto(selectors: string[]) {
    useEffect(() => {
        let cancelled = false;
        const wait = (selector: string) =>
            new Promise<Element>((resolve) => {
                const poll = () => {
                    const found = document.querySelector(selector);
                    if (found != null || cancelled) {
                        resolve(found);
                        return;
                    }
                    requestAnimationFrame(poll);
                };
                poll();
            });
        void (async () => {
            for (const selector of selectors) {
                const element = (await wait(selector)) as HTMLElement;
                if (element == null || cancelled) {
                    return;
                }
                element.click();
                await new Promise((resolve) => setTimeout(resolve, 300));
            }
        })();
        return () => {
            cancelled = true;
        };
    }, []);
}

const OverviewCast: Cast = { n: 0, situations: { albane: "without", gaspard: "lost", hector: "connected" } };

function OverviewSurface() {
    const open = (e: React.MouseEvent<HTMLButtonElement>) => {
        ContextMenuModel.getInstance().showContextMenu(
            menuOf(OverviewCast),
            anchoredMenuEvent(e, buttonMenuAnchor(e.currentTarget))
        );
    };
    useAuto(
        Auto === "submenu"
            ? [
                  '[data-testid="share-preview"]',
                  '[data-context-menu-item="Partager avec…"], [data-context-menu-item="Share with…"]',
              ]
            : []
    );
    return (
        <div className="px-8 pt-14">
            <div
                className="relative flex flex-col rounded-6 border border-border bg-[var(--mt-surface-1)]"
                style={{ width: 920, height: 330 }}
            >
                <div className="flex h-8 items-center justify-between gap-2 border-b border-border px-3 text-12 text-secondary">
                    <span>docs.exemple.dev/guide/demarrage</span>
                    <MoltenButton
                        variant="icon"
                        size="sm"
                        type="button"
                        aria-label="Share"
                        data-testid="share-preview"
                        onClick={open}
                    >
                        <Share2 size={13} aria-hidden="true" />
                    </MoltenButton>
                </div>
            </div>
        </div>
    );
}

export function BrowserSharePreview() {
    const [ready, setReady] = useState(false);
    useEffect(() => setReady(true), []);
    if (!ready) {
        return null;
    }
    return (
        <>
            <MenuHost />
            {Surface === "overview" ? <OverviewSurface /> : <StatesSurface />}
        </>
    );
}
