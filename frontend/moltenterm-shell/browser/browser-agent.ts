// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Agents in the browser panel (FR-BRW-008, DS-BRW-011): which tabs of this panel an agent controls, as wavesrv's
// sessions publish it (pkg/molten/browseragent), and what the control bar shows. Stop, takeover and Give back go to
// wavesrv, which cancels the agent's call in flight; the bar changes at once, without waiting for the answer. The site
// permission bar (FR-BRW-009, DS-BRW-013) asks before an agent uses a site, and before each sensitive action
// (FR-BRW-010, DS-BRW-016); its answer goes to wavesrv the same way.

import { globalStore } from "@/app/store/jotaiStore";
import { waveEventSubscribeSingle } from "@/app/store/wps";
import { TabRpcClient } from "@/app/store/wshrpcutil";
import { fireAndForget } from "@/util/util";
import { atom, PrimitiveAtom } from "jotai";
import { agentCallName } from "../agent-state-model";
import { t } from "../i18n/i18n";
import { ServerText, serverText } from "../i18n/server-text";

// must match pkg/molten/mcpbrowser/wire.go
export const BrowserAgentRouteId = "molten:browseragent";
export const BrowserAgentControlCommand = "moltenbrowseragentcontrol";
export const BrowserAgentStateCommand = "moltenbrowseragentstate";
export const BrowserAgentStateEvent = "molten:browseragent";
export const BrowserAgentAnswerCommand = "moltenbrowseragentanswer";
export const BrowserAgentSiteCommand = "moltenbrowseragentsite";
export const BrowserAgentListCommand = "moltenbrowseragentlist";
export const BrowserAgentShareCommand = "moltenbrowseragentshare";
export const BrowserAgentShareTellCommand = "moltenbrowseragentsharetell";

// must match TabStateActive, TabStateTakenOver and the Control* actions in pkg/molten/browseragent/env.go
export const AgentStateActive = "active";
export const AgentStateTakenOver = "takenover";
export type AgentControlAction = "stop" | "takeover" | "giveback";
// must match OriginShared in pkg/molten/browseragent/env.go
export const OriginShared = "shared";
// must match the Decision* constants in pkg/molten/browseragent/env.go
export type PermissionDecision = "once" | "always" | "block" | "dismiss" | "allow" | "deny";
// must match PromptSite and PromptAction in pkg/molten/browseragent/env.go
export const PromptKindAction = "action";
// must match SiteAllow and SiteBlock in pkg/molten/browseragent/sites.go
export type AgentSiteDecision = "allow" | "block";

const ControlTimeoutMs = 5000;
const SnapshotTimeoutMs = 5000;
const ShareTellTimeoutMs = 15000;
// The share menu waits this long for the connected agents before it opens without them.
const ListTimeoutMs = 1500;
// A cue shows where the agent just acted, then fades out.
export const ActionCueMs = 1500;
// How long the bar says how to take over after the user's click or key was held back (#971).
export const HeldHintMs = 4000;
// How long the bar says the agent is showing the page (#1994): long enough to read, short enough to give the bar back
// to the agent's last action.
export const ShownNoteMs = 6000;

// A request waiting on a tab: a site permission, or one sensitive action, whose words say what (must match
// PermissionPrompt in pkg/molten/browseragent/env.go).
export type AgentPermission = {
    requestid: string;
    site: string;
    framekey?: string;
    kind?: string;
    action?: string;
    actiontext?: ServerText;
};

// The viewport size the agent emulates (resize), shown on the control bar.
export type AgentViewport = { width: number; height: number };

// Where an action happens, in the page's CSS pixels.
export type AgentActionCue = { kind: string; x?: number; y?: number; width?: number; height?: number };

// must match PanelAgentTab in pkg/molten/browseragent/env.go
export type AgentTab = {
    browsertabid: string;
    agentname: string;
    // The agent's terminal (FR-SHELL-084): the agent window finds the pages shared with an agent by it.
    agentblockid?: string;
    sessionid?: string;
    origin: string;
    state: string;
    action?: string;
    actiontext?: ServerText;
    actionts?: number;
    cue?: AgentActionCue;
    permission?: AgentPermission;
    viewport?: AgentViewport;
    // A tab the user shared shows its badge alone until the agent acts on it (FR-BRW-011).
    engaged?: boolean;
    // When the agent got the tab (Unix ms), for the library's Sent to AI (FR-SHELL-088).
    since?: number;
    // When the agent last put the page in front of the developer, by opening the tab or going to another page (Unix ms,
    // always increasing): a panel off-screen on the 360 carpet scrolls into view when it changes (#1812).
    shownts?: number;
};

// must match ShareResult, ShareTellResult and SessionEntry in pkg/molten/browseragent/share.go
export type ShareResult = { result: "shared" | "move"; agentname?: string; holder?: string };
export type ShareTellResult = { sent: boolean; message: string; messagetext?: ServerText };
export type AgentSession = { sessionid: string; blockid: string; agentname: string };

// An agent asking to use a page the user opened in this panel (#2333): the tab's bar asks, Allow hands it over as Share
// does. Must match PanelReuseAsk in pkg/molten/browseragent/env.go.
export type AgentReuseAsk = {
    browsertabid: string;
    requestid: string;
    agentname: string;
    agentblockid?: string;
    since?: number;
};

export type PanelAgentState = { blockid: string; tabs: AgentTab[]; asks?: AgentReuseAsk[] };

export type AgentTabs = Record<string, AgentTab>;

// The oldest question waiting on each tab, by tab id.
export type ReuseAsks = Record<string, AgentReuseAsk>;

export type ControlBarButton = { label: string; action: AgentControlAction; primary: boolean };

export type ControlBarView = {
    takenOver: boolean;
    // The user's click or key was just held back: the detail says how to take over (#971).
    held?: boolean;
    // The agent just put this page in front of the developer: the detail says so (#1994).
    shown?: boolean;
    title: string;
    detail: string;
    // The emulated viewport, e.g. "390 × 844", or "".
    viewport: string;
    buttons: ControlBarButton[];
};

export type PermissionBarButton = { label: string; decision: PermissionDecision; primary: boolean };

export type PermissionBarView = {
    requestId: string;
    site: string;
    title: string;
    detail: string;
    // What Escape answers: dismiss for a site, deny for an action or for a page the user opened.
    escape: PermissionDecision;
    // A question about using a page the user opened has words of its own for assistive technology.
    reuse?: boolean;
    buttons: PermissionBarButton[];
};

export function readPanelAgentState(state: PanelAgentState): AgentTabs {
    const rtn: AgentTabs = {};
    for (const tab of state?.tabs ?? []) {
        if (tab?.browsertabid && (tab.state === AgentStateActive || tab.state === AgentStateTakenOver)) {
            rtn[tab.browsertabid] = tab;
        }
    }
    return rtn;
}

export function readPanelReuseAsks(state: PanelAgentState): ReuseAsks {
    const rtn: ReuseAsks = {};
    for (const ask of state?.asks ?? []) {
        if (ask?.browsertabid && ask.requestid && rtn[ask.browsertabid] == null) {
            rtn[ask.browsertabid] = ask;
        }
    }
    return rtn;
}

// The questions in `asks` that `seen` has not held, the oldest first.
export function newReuseAsks(asks: ReuseAsks, seen: Set<string>): AgentReuseAsk[] {
    return Object.values(asks ?? {})
        .filter((ask) => !seen.has(ask.requestid))
        .sort((a, b) => (a.since ?? 0) - (b.since ?? 0));
}

// The stamp of each tab's last shown page, by tab id.
export type ShownStamps = Record<string, number>;

export function shownStamps(tabs: AgentTabs): ShownStamps {
    const rtn: ShownStamps = {};
    for (const tab of Object.values(tabs ?? {})) {
        rtn[tab.browsertabid] = tab.shownts ?? 0;
    }
    return rtn;
}

// The tabs whose page the agent put in front of the developer since `seen` was read (#1812, #1994), the latest shown
// last: a tab opened, a tab gone to another page or a page shown again has a later stamp than the one last read.
export function tabsShownSince(tabs: AgentTabs, seen: ShownStamps): string[] {
    return Object.values(tabs ?? {})
        .filter((tab) => (tab.shownts ?? 0) > (seen?.[tab.browsertabid] ?? 0))
        .sort((a, b) => (a.shownts ?? 0) - (b.shownts ?? 0))
        .map((tab) => tab.browsertabid);
}

export function agentShowedPage(tabs: AgentTabs, seen: ShownStamps): boolean {
    return tabsShownSince(tabs, seen).length > 0;
}

// The bar of a controlled tab, or null when no agent controls it (DS-BRW-011). Taking over is the user's explicit act
// (#971): the bar offers Take over, and says so when emain just held back the user's click or key (held). For a few
// seconds after the agent put the page in front of the developer, the bar says why it came into view (shown, #1994);
// the hint about the held click comes first, since it answers something the developer just did. While the page waits for
// the developer's sign-in (signInHost names the host, #2726), the line says so: that is what the agent is waiting for.
export function controlBarView(tab: AgentTab, held = false, shown = false, signInHost = ""): ControlBarView {
    if (tab == null) {
        return null;
    }
    const name = agentCallName(tab, t("browser.agent.anAgent"));
    const viewport = viewportText(tab.viewport);
    if (tab.state === AgentStateTakenOver) {
        return {
            takenOver: true,
            title: t("browser.agent.tookOver"),
            detail: t("browser.agent.waitsGiveBack", { name }),
            viewport,
            buttons: [
                { label: t("browser.agent.giveBackTo", { name }), action: "giveback", primary: true },
                { label: t("browser.agent.stop"), action: "stop", primary: false },
            ],
        };
    }
    if (tab.state !== AgentStateActive || (tab.origin === OriginShared && !tab.engaged)) {
        return null;
    }
    const noted = shown && !held;
    return {
        takenOver: false,
        title: t("browser.agent.controlling", { name }),
        detail: held
            ? t("browser.agent.heldHint", { name })
            : signInHost !== ""
              ? t("browser.httpAuth.agentDetail", { host: signInHost })
              : noted
                ? t("browser.agent.showsYou", { name })
                : serverText(tab.actiontext, tab.action ?? ""),
        viewport,
        held,
        shown: noted,
        buttons: [
            { label: t("browser.agent.takeOver"), action: "takeover", primary: held },
            { label: t("browser.agent.stop"), action: "stop", primary: false },
        ],
    };
}

export function viewportText(viewport: AgentViewport): string {
    if (!Number.isInteger(viewport?.width) || !Number.isInteger(viewport?.height)) {
        return "";
    }
    if (viewport.width <= 0 || viewport.height <= 0) {
        return "";
    }
    return `${viewport.width} × ${viewport.height}`;
}

// The permission bar of a tab whose agent waits for the user's decision, or null. For a site (DS-BRW-013), Allow once
// is first so it is the first tab stop, and Always for this site is the primary action. For a sensitive action
// (DS-BRW-016), Deny is the first tab stop and Allow, for this one action, the primary; a sensitive frame also offers
// Always for this frame, which persists only for that frame.
export function permissionBarView(tab: AgentTab): PermissionBarView {
    if (tab?.permission?.requestid == null || tab.state !== AgentStateActive) {
        return null;
    }
    const anAgent = t("browser.agent.anAgent");
    if (tab.permission.kind === PromptKindAction) {
        if (!tab.permission.action?.trim()) {
            return null;
        }
        const what = serverText(tab.permission.actiontext, tab.permission.action.trim());
        const site = tab.permission.site ?? "";
        return {
            requestId: tab.permission.requestid,
            site,
            title: site
                ? t("browser.permission.actionOnSite", { name: agentCallName(tab, anAgent), action: what, site })
                : t("browser.permission.action", { name: agentCallName(tab, anAgent), action: what }),
            detail: t("browser.permission.actionDetail"),
            escape: "deny",
            buttons: [
                { label: t("browser.permission.deny"), decision: "deny", primary: false },
                { label: t("browser.permission.allow"), decision: "allow", primary: true },
                ...(tab.permission.framekey
                    ? [{ label: t("browser.permission.alwaysFrame"), decision: "always" as const, primary: false }]
                    : []),
            ],
        };
    }
    if (!tab.permission.site) {
        return null;
    }
    const site = tab.permission.site;
    return {
        requestId: tab.permission.requestid,
        site,
        title: t("browser.permission.siteTitle", { name: agentCallName(tab, anAgent), site }),
        detail: t("browser.permission.siteDetail"),
        escape: "dismiss",
        buttons: [
            { label: t("browser.permission.allowOnce"), decision: "once", primary: false },
            { label: t("browser.permission.always"), decision: "always", primary: true },
            { label: t("browser.permission.block"), decision: "block", primary: false },
        ],
    };
}

// The bar of a page the user opened that an agent asks to use (#2333), in the permission bar's slot and style: Open
// another tab first, so it is the first tab stop and what Escape answers, Allow, which hands the tab over as Share
// does, the primary.
export function reuseBarView(ask: AgentReuseAsk): PermissionBarView {
    if (ask?.requestid == null || ask.requestid === "") {
        return null;
    }
    const name = ask.agentname?.trim() || t("browser.agent.anAgent");
    return {
        requestId: ask.requestid,
        site: "",
        title: t("browser.permission.reuseTitle", { name }),
        detail: t("browser.permission.reuseDetail"),
        escape: "deny",
        reuse: true,
        buttons: [
            { label: t("browser.permission.reuseOther"), decision: "deny", primary: false },
            { label: t("browser.permission.allow"), decision: "allow", primary: true },
        ],
    };
}

// A click on a bar that appeared this recently is ignored: a double click meant for the previous question, or a click
// already on its way, must not answer the next one (the next request takes the same slot, its Allow under the cursor).
export const AnswerGuardMs = 400;

export function answerTooSoon(shownAt: number, now: number): boolean {
    return now - shownAt < AnswerGuardMs;
}

// The bar after the user answers, before wavesrv's event confirms it.
export function applyAnswer(tabs: AgentTabs, browserTabId: string, requestId: string): AgentTabs {
    const tab = tabs?.[browserTabId];
    if (tab?.permission?.requestid !== requestId) {
        return tabs;
    }
    const { permission: _answered, ...rest } = tab;
    return { ...tabs, [browserTabId]: rest };
}

// The questions after the user answers one, before wavesrv's event confirms it.
export function applyReuseAnswer(asks: ReuseAsks, browserTabId: string, requestId: string): ReuseAsks {
    if (asks?.[browserTabId]?.requestid !== requestId) {
        return asks;
    }
    const { [browserTabId]: _answered, ...rest } = asks;
    return rest;
}

function hostOf(url: string): { host: string; hostname: string } {
    try {
        const u = new URL(url);
        if ((u.protocol !== "http:" && u.protocol !== "https:") || !u.hostname) {
            return null;
        }
        return { host: u.host.toLowerCase(), hostname: u.hostname.toLowerCase().replace(/\.$/, "") };
    } catch {
        return null;
    }
}

// The stored agent decision that applies to a page, and the entry it comes from: the host with its port, the host,
// then each parent domain; Block wins. Must match storedDecision in pkg/molten/browseragent/sites.go.
export function agentSiteDecision(
    sites: Record<string, string>,
    url: string
): { site: string; decision: AgentSiteDecision } {
    const parsed = hostOf(url);
    if (parsed == null || sites == null) {
        return null;
    }
    const lower: Record<string, string> = {};
    for (const [k, v] of Object.entries(sites)) {
        if (typeof v === "string") {
            lower[k.trim().toLowerCase()] = v.trim().toLowerCase();
        }
    }
    const candidates: string[] = [];
    if (parsed.host !== parsed.hostname) {
        candidates.push(parsed.host);
    }
    candidates.push(parsed.hostname);
    // localhost, IP addresses and single-label hosts are sites of their own; other hosts walk up their parent domains,
    // never to a bare top-level domain (wavesrv stops at the registrable domain).
    const ownSite =
        parsed.hostname === "localhost" ||
        parsed.hostname.endsWith(".localhost") ||
        /^[0-9.]+$/.test(parsed.hostname) ||
        parsed.hostname.startsWith("[") ||
        !parsed.hostname.includes(".");
    for (let host = parsed.hostname; !ownSite; ) {
        const dot = host.indexOf(".");
        host = host.slice(dot + 1);
        if (!host.includes(".")) {
            break;
        }
        candidates.push(host);
    }
    let allowed: string = null;
    for (const candidate of candidates) {
        if (lower[candidate] === "block") {
            return { site: candidate, decision: "block" };
        }
        if (lower[candidate] === "allow" && allowed == null) {
            allowed = candidate;
        }
    }
    return allowed == null ? null : { site: allowed, decision: "allow" };
}

// Forget (or set) the agents' decision for a site, from the panel's site menu.
export async function setAgentSite(site: string, decision: AgentSiteDecision | ""): Promise<void> {
    await TabRpcClient.wshRpcCall(
        BrowserAgentSiteCommand,
        { site, decision },
        { route: BrowserAgentRouteId, timeout: ControlTimeoutMs }
    );
}

// What the bar shows right after a click, before wavesrv's event confirms it.
export function applyControl(tabs: AgentTabs, browserTabId: string, action: AgentControlAction): AgentTabs {
    const tab = tabs?.[browserTabId];
    if (tab == null) {
        return tabs;
    }
    if (action === "stop") {
        const { [browserTabId]: _gone, ...rest } = tabs;
        return rest;
    }
    const state = action === "giveback" ? AgentStateActive : AgentStateTakenOver;
    return tab.state === state ? tabs : { ...tabs, [browserTabId]: { ...tab, state } };
}

// The cue to draw now, or null once it is old.
export function activeCue(tab: AgentTab, now: number): AgentActionCue {
    if (tab?.cue == null || tab.state !== AgentStateActive || tab.actionts == null) {
        return null;
    }
    return now - tab.actionts <= ActionCueMs ? tab.cue : null;
}

// The agent state of one browser panel: a snapshot at mount, then the panel's events.
export class BrowserAgentModel {
    blockId: string;
    tabsAtom = atom({}) as PrimitiveAtom<AgentTabs>;
    // The agents waiting for the user's Allow on a page of this panel (#2333), by tab id.
    asksAtom = atom({}) as PrimitiveAtom<ReuseAsks>;
    // Asked when a question arrives live, with the tabs it is about, so the panel comes into view where the user sees it.
    // The snapshot read when the panel mounts is where the questions start: an old one never moves the carpet.
    onAsk: (tabIds: string[]) => void = null;
    askSeen = new Set<string>();
    // The agents of the panel's tab connected to MoltenTerm's browser, as last listed (FR-BRW-011).
    sessionsAtom = atom([]) as PrimitiveAtom<AgentSession[]>;
    unsubscribe: () => void = null;
    // A snapshot must not overwrite an event or a user action that arrived while it was in flight.
    stateVersion = 0;
    // The tabs where emain just held back the user's click or key (#971), whose bar says how to take over.
    heldAtom = atom({}) as PrimitiveAtom<Record<string, true>>;
    heldTimers = new Map<string, ReturnType<typeof setTimeout>>();
    // Asked when the agent puts a page in front of the developer (#1812), with the tabs it showed, the latest last. Only
    // a state event can ask: the snapshot read when the panel mounts is where the stamps start, so an agent's old page
    // never moves the carpet nor raises the note.
    onShown: (tabIds: string[]) => void = null;
    shownSeen: ShownStamps = {};
    // The tabs whose bar says the agent is showing the page (#1994), for ShownNoteMs.
    shownAtom = atom({}) as PrimitiveAtom<Record<string, true>>;
    shownTimers = new Map<string, ReturnType<typeof setTimeout>>();

    constructor(blockId: string) {
        this.blockId = blockId;
    }

    noteHeldInput(browserTabId: string): void {
        if (this.tabs()[browserTabId]?.state !== AgentStateActive) {
            return;
        }
        clearTimeout(this.heldTimers.get(browserTabId));
        globalStore.set(this.heldAtom, { ...globalStore.get(this.heldAtom), [browserTabId]: true });
        this.heldTimers.set(
            browserTabId,
            setTimeout(() => {
                this.heldTimers.delete(browserTabId);
                const { [browserTabId]: _gone, ...rest } = globalStore.get(this.heldAtom);
                globalStore.set(this.heldAtom, rest);
            }, HeldHintMs)
        );
    }

    tabs(): AgentTabs {
        return globalStore.get(this.tabsAtom);
    }

    start(): void {
        if (this.unsubscribe != null) {
            return;
        }
        try {
            this.unsubscribe = waveEventSubscribeSingle({
                eventType: BrowserAgentStateEvent as WaveEventName,
                scope: `block:${this.blockId}`,
                handler: (event) => {
                    this.apply(event.data as PanelAgentState, true);
                },
            });
        } catch (e) {
            // The preview server has no event bus.
            console.log("browser agents: no event bus", e);
            return;
        }
        fireAndForget(() => this.loadSnapshot(false));
    }

    // force: after a failed Stop or Give back, the bar shows wavesrv's state again, not what the click assumed.
    async loadSnapshot(force: boolean): Promise<void> {
        const version = this.stateVersion;
        try {
            const state: PanelAgentState = await TabRpcClient.wshRpcCall(
                BrowserAgentStateCommand,
                { blockid: this.blockId },
                { route: BrowserAgentRouteId, timeout: SnapshotTimeoutMs }
            );
            if (this.stateVersion === version && (force || version === 0)) {
                this.apply(state);
            }
        } catch {
            // wavesrv still starting: the events bring the state.
        }
    }

    apply(state: PanelAgentState, live = false): void {
        if (state?.blockid !== this.blockId) {
            return;
        }
        this.stateVersion++;
        const tabs = readPanelAgentState(state);
        const showed = live ? tabsShownSince(tabs, this.shownSeen) : [];
        this.shownSeen = shownStamps(tabs);
        globalStore.set(this.tabsAtom, tabs);
        const asks = readPanelReuseAsks(state);
        const asked = live ? newReuseAsks(asks, this.askSeen) : [];
        this.askSeen = new Set(Object.values(asks).map((ask) => ask.requestid));
        globalStore.set(this.asksAtom, asks);
        if (asked.length > 0) {
            this.onAsk?.(asked.map((ask) => ask.browsertabid));
        }
        if (showed.length === 0) {
            return;
        }
        this.noteShown(showed);
        this.onShown?.(showed);
    }

    noteShown(browserTabIds: string[]): void {
        const next = { ...globalStore.get(this.shownAtom) };
        for (const id of browserTabIds) {
            next[id] = true;
            clearTimeout(this.shownTimers.get(id));
            this.shownTimers.set(
                id,
                setTimeout(() => {
                    this.shownTimers.delete(id);
                    const { [id]: _gone, ...rest } = globalStore.get(this.shownAtom);
                    globalStore.set(this.shownAtom, rest);
                }, ShownNoteMs)
            );
        }
        globalStore.set(this.shownAtom, next);
    }

    control(browserTabId: string, action: AgentControlAction): void {
        fireAndForget(() => this.controlAndWait(browserTabId, action));
    }

    // Whether wavesrv applied the action: the bar shows its state again when it did not.
    async controlAndWait(browserTabId: string, action: AgentControlAction): Promise<boolean> {
        this.stateVersion++;
        globalStore.set(this.tabsAtom, applyControl(this.tabs(), browserTabId, action));
        try {
            await TabRpcClient.wshRpcCall(
                BrowserAgentControlCommand,
                { blockid: this.blockId, browsertabid: browserTabId, action },
                { route: BrowserAgentRouteId, timeout: ControlTimeoutMs }
            );
            return true;
        } catch (e) {
            console.log("browser agents: control failed", action, e);
            await this.loadSnapshot(true);
            return false;
        }
    }

    // Takes the tab from the agent that holds it, whatever the way it got it, and says whether wavesrv did (#2727: a page
    // that turns private or discreet is released first, and the conversion goes on only when it was).
    stop(browserTabId: string): Promise<boolean> {
        return this.controlAndWait(browserTabId, "stop");
    }

    answer(browserTabId: string, requestId: string, decision: PermissionDecision): void {
        this.stateVersion++;
        globalStore.set(this.tabsAtom, applyAnswer(this.tabs(), browserTabId, requestId));
        globalStore.set(this.asksAtom, applyReuseAnswer(globalStore.get(this.asksAtom), browserTabId, requestId));
        fireAndForget(async () => {
            try {
                await TabRpcClient.wshRpcCall(
                    BrowserAgentAnswerCommand,
                    { blockid: this.blockId, browsertabid: browserTabId, requestid: requestId, decision },
                    { route: BrowserAgentRouteId, timeout: ControlTimeoutMs }
                );
            } catch (e) {
                console.log("browser agents: answer failed", decision, e);
                await this.loadSnapshot(true);
            }
        });
    }

    // The agents of the panel's tab connected to MoltenTerm's browser (FR-BRW-011, #594).
    async listSessions(): Promise<AgentSession[]> {
        const res: { sessions: AgentSession[] } = await TabRpcClient.wshRpcCall(
            BrowserAgentListCommand,
            { blockid: this.blockId },
            { route: BrowserAgentRouteId, timeout: ListTimeoutMs }
        );
        const sessions = res?.sessions ?? [];
        globalStore.set(this.sessionsAtom, sessions);
        return sessions;
    }

    // The toolbar button reads the last list; a session has no event of its own, so the list is read again when the
    // agent states change and when the pointer reaches the button.
    refreshSessions(): void {
        fireAndForget(async () => {
            try {
                await this.listSessions();
            } catch {
                // wavesrv still starting: the next refresh brings them.
            }
        });
    }

    // privateConfirmed: the developer confirmed in the window that this agent may read this private or discreet page
    // (#2727); wavesrv refuses a private page without it.
    async share(
        browserTabId: string,
        sessionId: string,
        move: boolean,
        privateConfirmed?: boolean
    ): Promise<ShareResult> {
        return await TabRpcClient.wshRpcCall(
            BrowserAgentShareCommand,
            {
                blockid: this.blockId,
                browsertabid: browserTabId,
                sessionid: sessionId,
                move,
                ...(privateConfirmed ? { privateconfirmed: true } : {}),
            },
            { route: BrowserAgentRouteId, timeout: ControlTimeoutMs }
        );
    }

    // wavesrv builds the line from the panel's tab and types it: the window sends no text, except for a private page,
    // whose saved tab holds no address (#2727).
    async shareTell(browserTabId: string, page?: { url: string; title?: string }): Promise<ShareTellResult> {
        return await TabRpcClient.wshRpcCall(
            BrowserAgentShareTellCommand,
            {
                blockid: this.blockId,
                browsertabid: browserTabId,
                ...(page != null ? { pageurl: page.url, pagetitle: page.title ?? "" } : {}),
            },
            { route: BrowserAgentRouteId, timeout: ShareTellTimeoutMs }
        );
    }

    dispose(): void {
        this.unsubscribe?.();
        this.unsubscribe = null;
        for (const timer of this.heldTimers.values()) {
            clearTimeout(timer);
        }
        this.heldTimers.clear();
        for (const timer of this.shownTimers.values()) {
            clearTimeout(timer);
        }
        this.shownTimers.clear();
    }
}
