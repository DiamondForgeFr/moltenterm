// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// When Brokk's talk window has something about the queue to show (FR-MC-055, #2986): a proposal before the developer, the
// question about a project, or a line about the last answer, and nothing otherwise. Rendered statically.

import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/app/store/jotaiStore", async () => ({ globalStore: (await import("jotai")).createStore() }));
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

import { globalStore } from "@/app/store/jotaiStore";
import { EmptyManager } from "../agent-queue/queue-model";
import { QueueManager } from "../agent-queue/queue-store";
import { AgentsViewModel } from "./brokk-agents-view";
import { mockupQueue, Notes, proposalOf, snapshot } from "./brokk-queue-fixtures";
import { useQueueCardShown } from "./use-queue-card";

const manager = QueueManager.getInstance();
const view = AgentsViewModel.getInstance();

function Probe() {
    return <i data-shown={String(useQueueCardShown())} />;
}

const shown = () => renderToStaticMarkup(<Probe />).includes('data-shown="true"');

afterEach(() => {
    globalStore.set(manager.snapshotAtom, EmptyManager);
    globalStore.set(view.questionAtom, null);
    globalStore.set(view.noteAtom, null);
});

describe("the window's reason to load the queue card", () => {
    it("is none while nothing about the queue stands before the developer", () => {
        globalStore.set(manager.snapshotAtom, mockupQueue());
        expect(shown()).toBe(false);
    });

    it("is a proposal that stands", () => {
        const snap = mockupQueue();
        globalStore.set(manager.snapshotAtom, {
            ...snap,
            proposed: { ...proposalOf(snap, snap.priorities.entries), at: 1, base: snap.priorities.updatedat },
        });
        expect(shown()).toBe(true);
    });

    it("is the question about a project", () => {
        globalStore.set(view.questionAtom, { ask: `project:${Notes}`, dir: Notes, ticket: 12, projects: 1, tasks: 1 });
        expect(shown()).toBe(true);
    });

    it("is what Brokk said of the last answer", () => {
        globalStore.set(view.noteAtom, "Done");
        expect(shown()).toBe(true);
    });

    it("is not the question about the priorities, which opens the Queue view instead", () => {
        globalStore.set(manager.snapshotAtom, snapshot({ at: 3, ask: "priorities" }));
        expect(shown()).toBe(false);
    });
});
