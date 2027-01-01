// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What brings the companion of a terminal in front of the developer (#3159): the click on the context in the message field
// opens it when it is closed and goes to it when it is there. The bar's name and the shortcut toggle it; this never closes it.

import { globalStore } from "@/app/store/jotaiStore";
import { atom } from "jotai";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { blockRequestAtom, forgetBlockRequest } from "./companion-block-request";
import { CompanionTargetMetaKey, MoltentermCompanionView } from "./companion-model";
import { showAgents, showCompanion, showContext, toggleCompanion } from "./companion-open";

const m = vi.hoisted(() => ({
    created: [] as { def: unknown; target: string; side: string }[],
    closed: [] as string[],
    focused: [] as string[],
    blocks: {} as Record<string, Record<string, unknown>>,
}));

vi.mock("@/app/store/global", () => ({
    createBlockSplitHorizontally: async (def: unknown, target: string, side: string) => {
        m.created.push({ def, target, side });
    },
}));
vi.mock("@/app/store/keymodel", () => ({ uxCloseBlock: (id: string) => m.closed.push(id) }));
vi.mock("@/app/store/tab-model", () => ({
    getActiveTabModel: () => ({ tabAtom: atom({ blockids: Object.keys(m.blocks) }) }),
}));
vi.mock("@/app/store/wos", () => ({
    getWaveObjectAtom: (oref: string) => atom({ meta: m.blocks[oref.slice("block:".length)] }),
    makeORef: (type: string, id: string) => `${type}:${id}`,
}));
vi.mock("@/layout/index", () => ({
    getLayoutModelForStaticTab: () => ({
        getNodeByBlockId: (id: string) => ({ id: `node-${id}` }),
        focusNode: (id: string) => m.focused.push(id),
    }),
}));
vi.mock("../term-copy/term-copy", () => ({ openFileInPreview: vi.fn() }));

const companionOf = (terminal: string) => ({ view: MoltentermCompanionView, [CompanionTargetMetaKey]: terminal });

beforeEach(() => {
    m.created.length = 0;
    m.closed.length = 0;
    m.focused.length = 0;
    forgetBlockRequest();
    m.blocks = { t1: { view: "term" }, t2: { view: "term" } };
});

describe("showing the companion of a terminal", () => {
    it("opens it at the right of the terminal when it is closed, and the terminal keeps the keyboard", async () => {
        m.blocks.c2 = companionOf("t2");
        await showCompanion("t1");
        expect(m.created).toHaveLength(1);
        expect(m.created[0]).toMatchObject({ target: "t1", side: "after", def: { meta: companionOf("t1") } });
        expect(m.focused).toEqual(["node-t1"]);
        expect(m.closed).toEqual([]);
    });

    it("goes to the one that is open, and never closes it", async () => {
        m.blocks.c1 = companionOf("t1");
        await showCompanion("t1");
        await showCompanion("t1");
        expect(m.focused).toEqual(["node-c1", "node-c1"]);
        expect(m.created).toEqual([]);
        expect(m.closed).toEqual([]);
        // The toggle does close it.
        await toggleCompanion("t1");
        expect(m.closed).toEqual(["c1"]);
    });
});

describe.each([
    { what: "what fills the context (#3041)", show: showContext, section: "context" },
    { what: "the agents at work (#3211)", show: showAgents, section: "agents" },
])("showing $what", ({ show, section }) => {
    const asked = () => globalStore.get(blockRequestAtom)?.blockid;

    it("opens the companion with its block asked for, and asks again on the one that is open", async () => {
        await show("t1");
        expect(m.created).toHaveLength(1);
        expect(m.created[0]).toMatchObject({ target: "t1", def: { meta: companionOf("t1") } });
        expect(globalStore.get(blockRequestAtom)).toMatchObject({ blockid: "t1", section });
        forgetBlockRequest();
        m.blocks.c1 = companionOf("t1");
        await show("t1");
        expect(m.focused).toEqual(["node-t1", "node-c1"]);
        expect(m.created).toHaveLength(1);
        expect(asked()).toBe("t1");
    });

    it("asks nothing for no terminal, and a request nobody answered is forgotten at the next opening", async () => {
        await show("");
        expect(asked()).toBeUndefined();
        expect(m.created).toEqual([]);
        await show("t1");
        await toggleCompanion("t2");
        expect(asked()).toBeUndefined();
    });
});
