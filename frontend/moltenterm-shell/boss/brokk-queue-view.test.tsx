// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The Queue view of Brokk's Agents panel in each state the validated mockup draws (FR-MC-055, #2986): reading, unreachable,
// nothing waits, no priorities yet, the full queue with what runs and what waits for the developer, a long queue, Brokk's
// proposal, and the switch from the Agents view. Synthetic queues, rendered statically.

import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/app/store/jotaiStore", async () => ({ globalStore: (await import("jotai")).createStore() }));
vi.mock("@/app/store/global", async () => {
    const { atom } = await import("jotai");
    return {
        atoms: { workspace: atom({ oid: "wsA" }) },
        getApi: () => ({ switchWorkspace: vi.fn() }),
    };
});
vi.mock("@/app/store/wps", () => ({ waveEventSubscribeSingle: () => {} }));
vi.mock("@/app/store/wshrpcutil", () => ({
    TabRpcClient: { wshRpcCall: async () => ({}) },
}));
vi.mock("../ws-resubscribe", () => ({ onEventsResubscribed: () => {} }));
vi.mock("./boss-store", async () => {
    const { atom } = await import("jotai");
    const model = { showPanel: vi.fn(), openCard: vi.fn(), nameAtom: atom("Brokk") };
    return { BossBubbleModel: { getInstance: () => model } };
});
vi.mock("../sessions/sessions-store", async () => {
    const { atom } = await import("jotai");
    const dataAtom = atom(null);
    return { DurableSessions: { getInstance: () => ({ dataAtom }) } };
});
vi.mock("../project/project-tab", () => ({ showProjectTab: vi.fn() }));
vi.mock("./boss-card-actions", () => ({
    homeFolder: () => "/Users/me",
    openSessionsView: vi.fn(),
    startTerminal: vi.fn(),
}));
vi.mock("../agent-state-reads", () => ({ useSharedAgents: () => ({}) }));

import { globalStore } from "@/app/store/jotaiStore";
import { EmptyQueue } from "../agent-queue/agent-queue-model";
import { AgentQueue } from "../agent-queue/agent-queue-store";
import { EmptyManager, QueueManagerSnapshot } from "../agent-queue/queue-model";
import { QueueManager } from "../agent-queue/queue-store";
import { BossBubbleModel } from "./boss-store";
import { AgentsViewModel } from "./brokk-agents-view";
import {
    Atelier,
    Billing,
    mockupQueue,
    proposalOf,
    row,
    Site,
    slotRow,
    snapshot,
    withEntries,
} from "./brokk-queue-fixtures";
import { QueueView } from "./brokk-queue-view";
import type { BrokkActions } from "./use-brokk-actions";

const manager = QueueManager.getInstance();
const agentQueue = AgentQueue.getInstance();
const Now = 1_000 + 3 * 60_000;

const Actions: BrokkActions = {
    busyId: null,
    problem: "",
    goToSession: vi.fn(),
    runTodo: vi.fn(),
    openIntegration: vi.fn(),
    reconnect: vi.fn(),
    archive: vi.fn(() => async () => {}),
};

function workspaces(): Map<string, Workspace> {
    return new Map<string, Workspace>([
        ["wsA", { oid: "wsA", name: "Atelier", color: "#d9822b", meta: { "molten:project": Atelier } } as any],
        ["wsB", { oid: "wsB", name: "Billing", color: "#4c8fd9", meta: { "molten:project": Billing } } as any],
        ["wsC", { oid: "wsC", name: "Site", color: "#5fae6e", meta: { "molten:project": Site } } as any],
    ]);
}

function show(snap: QueueManagerSnapshot, state: { loaded?: boolean; unreachable?: boolean } = {}) {
    globalStore.set(manager.snapshotAtom, snap);
    globalStore.set(manager.loadedAtom, state.loaded ?? true);
    globalStore.set(manager.unreachableAtom, state.unreachable ?? false);
    return renderToStaticMarkup(
        <QueueView
            now={Now}
            workspaces={workspaces()}
            entries={[]}
            actions={Actions}
            switcher={<span data-testid="the-switch" />}
            onClose={() => {}}
        />
    );
}

const text = (html: string) => html.replace(/<[^>]*>/g, "");
const count = (html: string, testId: string) => html.split(`data-testid="${testId}"`).length - 1;

beforeEach(() => {
    globalStore.set(agentQueue.snapshotAtom, EmptyQueue);
});

afterEach(() => {
    globalStore.set(manager.snapshotAtom, EmptyManager);
});

describe("while the queue is read", () => {
    it("shows the loader and nothing of the queue", () => {
        const html = show(EmptyManager, { loaded: false });
        expect(count(html, "queue-loading")).toBe(1);
        expect(text(html)).toContain("Reading the queue");
        expect(count(html, "queue-list")).toBe(0);
    });

    it("says the engine did not answer and keeps the last order on screen", () => {
        const html = show(mockupQueue(), { loaded: true, unreachable: true });
        expect(count(html, "queue-unreachable")).toBe(1);
        expect(text(html)).toContain("The queue did not answer. This is its last known order.");
        expect(count(html, "queue-row")).toBe(5);
    });

    it("says it when nothing was ever read and the engine does not answer", () => {
        const html = show(EmptyManager, { loaded: false, unreachable: true });
        expect(count(html, "queue-unreachable")).toBe(1);
        expect(count(html, "queue-loading")).toBe(0);
    });
});

describe("with nothing in line", () => {
    it("says nothing waits, with the room this computer gives", () => {
        const html = show(snapshot({ ask: "none" }));
        expect(count(html, "queue-empty")).toBe(1);
        expect(text(html)).toContain("Nothing waits.");
        expect(text(html)).toContain("0 waiting");
        expect(text(html)).toContain("2 of 2 heavy-work slots taken");
    });

    it("draws no bands at all", () => {
        const html = show(snapshot());
        expect(count(html, "queue-band-line")).toBe(0);
        expect(count(html, "queue-band-yours")).toBe(0);
        expect(count(html, "queue-band-running")).toBe(0);
    });
});

describe("with no priorities yet", () => {
    const queue = () =>
        snapshot({
            ask: "priorities",
            waiting: [
                row("a", { ticket: 5, title: "First", class: 0, by: "rest", position: 1, etams: 0 }),
                slotRow("b", "vitest", { ticket: 6, class: 0, by: "rest", position: 2, etams: -1 }),
            ],
        });

    it("says the order is the arrival order, and offers to set priorities", () => {
        const html = show(queue());
        const words = text(html);
        expect(words).toContain("none yet: arrival order");
        expect(words).toContain("arrival order, in turns between projects");
        expect(words).toContain("Set priorities");
        expect(count(html, "queue-edit")).toBe(1);
    });

    it("tells each task that no priority names it yet, while Brokk still has to ask", () => {
        const html = show(queue());
        expect(text(html).match(/No priority yet/g)).toHaveLength(2);
    });

    it("tags the tasks as arrival once nothing has to be asked", () => {
        const html = show({ ...queue(), ask: "none" });
        expect(text(html)).toContain("Arrival");
        expect(text(html)).not.toContain("No priority yet");
    });
});

describe("the queue of the mockup", () => {
    const html = () => show(mockupQueue());

    it("lists what runs, what waits and what waits for the developer, in that order", () => {
        const out = html();
        const running = out.indexOf('data-testid="queue-band-running"');
        const line = out.indexOf('data-testid="queue-band-line"');
        const yours = out.indexOf('data-testid="queue-band-yours"');
        expect(running).toBeGreaterThan(-1);
        expect(running).toBeLessThan(line);
        expect(line).toBeLessThan(yours);
        expect(text(out)).toContain("Running now");
        expect(text(out)).toContain("In line");
        expect(text(out)).toContain("Waits for you");
    });

    it("counts what waits beside the title and the view's switch", () => {
        const out = html();
        expect(text(out)).toContain("5 waiting");
        expect(count(out, "the-switch")).toBe(1);
    });

    it("lists each waiting task in its start order, with its place, project and priority", () => {
        const out = html();
        const rows = out.split('data-testid="queue-row"').slice(1);
        expect(rows).toHaveLength(5);
        const ids = rows.map((r) => r.match(/data-row-id="([^"]+)"/)?.[1]);
        expect(ids).toEqual(["w1", "w2", "w3", "w4", "w5"]);
        expect(text(rows[0])).toContain("Local CI");
        expect(text(rows[1])).toContain("Export the usage as CSV");
        expect(text(rows[1])).toContain("Atelier");
        expect(text(rows[1])).toContain("Agent · Claude Code");
        expect(text(rows[2])).toContain("Agent · Codex");
        expect(text(rows[4])).toContain("The rest");
    });

    it("keeps a job's name and its ticket as two parts of the title, so the ticket alone ends in an ellipsis", () => {
        const first = html().split('data-testid="queue-row"')[1];
        expect(first).toMatch(/<span class="mt-qv-job">Local CI ·<\/span><button[^>]*class="[^"]*mt-qv-link/);
        expect(html().split('data-testid="queue-row"')[2]).not.toContain("mt-qv-job");
    });

    it("links every task to its ticket, an agent's launch and a heavy run alike", () => {
        const rows = html().split('data-testid="queue-row"').slice(1);
        const link = (row: string) => row.match(/<button[^>]*data-link="ticket"[^>]*data-url="([^"]+)"/)?.[1];
        // w1 and w4 are heavy runs, w2, w3 and w5 launches of an agent.
        expect(rows.map(link)).toEqual([
            "https://example.test/atelier/issues/412",
            "https://example.test/atelier/issues/418",
            "https://example.test/billing/issues/93",
            "https://example.test/billing/issues/88",
            "https://example.test/site/issues/57",
        ]);
    });

    it("leaves a ticket plain only when the engine could not tell its page", () => {
        const snap = mockupQueue();
        const bare = { ...snap, waiting: snap.waiting.map((r) => ({ ...r, ticketurl: undefined })) };
        const rows = show(bare).split('data-testid="queue-row"').slice(1);
        expect(rows.every((r) => !r.includes('data-link="ticket"') && r.includes('class="mt-qv-link"'))).toBe(true);
    });

    it("says why a task is where it is, only when it is not obvious", () => {
        const out = html();
        expect(count(out, "queue-why")).toBe(2);
        expect(text(out)).toContain("Its pull request waits for review");
        expect(text(out)).toContain("Its turn: Atelier 2.4.0 takes 60 % of the starts, the others share the rest.");
    });

    it("says when each task should start", () => {
        const eta = html()
            .split('data-testid="queue-eta"')
            .slice(1)
            .map((part) => text(part.slice(0, part.indexOf("</span>") + 7)));
        expect(eta[0]).toContain("Next");
        expect(eta[1]).toContain("≈");
    });

    it("gives every task that can move a grip, named for assistive technology", () => {
        const out = html();
        expect(count(out, "queue-grip")).toBe(5);
        expect(out).toContain('aria-label="Move #412"');
        expect(out).toContain('aria-label="Move #418"');
    });

    it("lists the priorities, with a share, and a way to edit them", () => {
        const out = html();
        expect(count(out, "queue-priority")).toBe(2);
        expect(count(out, "queue-priority-rest")).toBe(1);
        expect(text(out)).toContain("Atelier 2.4.0");
        expect(text(out)).toContain("60 %");
        expect(count(out, "queue-edit")).toBe(1);
        expect(text(out)).toContain("Edit");
    });

    it("lists the runs that hold a slot, never stopped to make room", () => {
        const out = html();
        expect(count(out, "queue-running-run")).toBe(2);
        expect(text(out)).toContain("Tests (vitest)");
        expect(text(out)).toContain("slot 2 of 2");
        expect(text(out)).toContain("never stopped to make room");
    });

    it("lists a launch that waits for the developer apart from the order, with why", () => {
        const out = html();
        expect(count(out, "queue-held")).toBe(1);
        expect(text(out.slice(out.indexOf('data-testid="queue-band-yours"')))).toContain("Credit notes in the export");
        expect(count(out, "queue-held-reason")).toBe(1);
    });
});

describe("a task that cannot be moved", () => {
    it("has no grip, and its place stays what the engine says", () => {
        const snap = withEntries([], {
            waiting: [
                row("a", { ticket: 1, position: 1, locked: true }),
                row("b", { ticket: 2, position: 2 }),
                row("c", { ticket: 3, position: 3, developer: true, why: "developer" }),
            ],
        });
        const out = show(snap);
        expect(count(out, "queue-row")).toBe(3);
        expect(count(out, "queue-grip")).toBe(1);
        expect(text(out)).toContain("Your own run: it goes before everything else.");
    });
});

describe("a long queue", () => {
    const many = () =>
        withEntries([], {
            waiting: Array.from({ length: 20 }, (_, i) => row(`r${i}`, { ticket: 100 + i, position: i + 1 })),
        });

    it("lists a screenful and says how many more", () => {
        const out = show(many());
        expect(count(out, "queue-row")).toBe(12);
        expect(text(out)).toContain("and 8 more");
        expect(text(out)).toContain("Show all");
        expect(text(out)).toContain("20 waiting");
    });
});

describe("Brokk's proposal", () => {
    it("draws the queue as it would be if the developer confirms, with the places each task would move", () => {
        const snap = mockupQueue();
        const proposed = { ...proposalOf(snap, snap.priorities.entries), at: 1, base: snap.priorities.updatedat };
        const out = show({ ...snap, proposed });
        const ids = out
            .split('data-testid="queue-row"')
            .slice(1)
            .map((r) => r.match(/data-row-id="([^"]+)"/)?.[1]);
        expect(ids).toEqual(["w5", "w4", "w3", "w2", "w1"]);
        expect(text(out)).toContain("if you confirm");
        expect(count(out, "queue-move")).toBeGreaterThan(0);
        expect(count(out, "queue-grip")).toBe(0);
        expect(count(out, "queue-edit")).toBe(0);
    });
});

describe("the way into the view", () => {
    it("asks for the Queue view once, whoever asked", () => {
        const model = AgentsViewModel.getInstance();
        expect(model.take()).toBeNull();
        model.openQueue({ dir: Atelier, edit: true });
        expect(BossBubbleModel.getInstance().showPanel).toHaveBeenCalledWith("agents");
        expect(model.take()).toEqual(expect.objectContaining({ dir: Atelier, edit: true }));
        expect(model.take()).toBeNull();
    });
});
