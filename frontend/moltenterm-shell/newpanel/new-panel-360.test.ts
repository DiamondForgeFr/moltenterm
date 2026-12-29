// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// ⌘T then Web page under a 360 × N, beside a page an agent drives (#2935): the new page takes the visible place through
// the real LayoutModel, and the agent going on with its own page (each navigation shows it again, agent-show.ts) never
// takes that place back. Outside the 360 view the new page joins the focused panel's row as before.

import { globalStore } from "@/app/store/jotaiStore";
import { LayoutModel } from "@/layout/lib/layoutModel";
import { findNode, newLayoutNode } from "@/layout/lib/layoutNode";
import {
    FlexDirection,
    LayoutTreeActionType,
    type LayoutNode,
    type LayoutTreeReplaceNodeAction,
} from "@/layout/lib/types";
import { atom, type PrimitiveAtom } from "jotai";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { visibleCarpetColumnIds } from "../view360/carpet-model";
import { bringPanelIntoView } from "../view360/carpet-reveal";
import { View360MetaKey, View360PlacesMetaKey } from "../view360/view360-meta";
import { openNewPanel } from "./new-panel";

const env = vi.hoisted(() => ({
    layout: null as unknown,
    settingAtom: null as unknown,
    newIds: [] as string[],
}));

vi.mock("@/app/store/global", async () => {
    const { atom } = await import("jotai");
    env.settingAtom = atom<unknown>(undefined);
    const { globalStore } = await import("@/app/store/jotaiStore");
    const layout = () => env.layout as LayoutModel;
    return {
        globalStore,
        getSettingsKeyAtom: () => env.settingAtom,
        WOS: { makeORef: () => "", getObjectValue: () => null, getWaveObjectAtom: () => atom(null) },
        getFocusedBlockId: () => globalStore.get(layout().focusedNode)?.data?.blockId ?? null,
        getBlockComponentModel: () => null,
        // Wave's createBlock: the block, then an insert the layout places, focused.
        createBlock: async () => {
            const blockId = env.newIds.shift() ?? "b-new";
            const { LayoutTreeActionType } = await import("@/layout/lib/types");
            const { newLayoutNode } = await import("@/layout/lib/layoutNode");
            layout().treeReducer({
                type: LayoutTreeActionType.InsertNode,
                node: newLayoutNode(undefined, undefined, undefined, { blockId }),
                focused: true,
            } as never);
            return blockId;
        },
    };
});
vi.mock("@/layout/lib/layoutModelHooks", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/layout/lib/layoutModelHooks")>()),
    getLayoutModelForStaticTab: () => env.layout,
}));
vi.mock("@/app/store/focusManager", () => ({ FocusManager: { getInstance: () => ({ requestNodeFocus: vi.fn() }) } }));
vi.mock("@/app/store/services", () => ({
    BlockService: { CleanupOrphanedBlocks: vi.fn() },
    ObjectService: {
        CreateBlock: vi.fn(() => Promise.resolve(env.newIds.shift() ?? "b-new")),
        DeleteBlock: vi.fn(),
    },
}));
vi.mock("@/app/store/wos", () => ({
    makeORef: (type: string, id: string) => `${type}:${id}`,
    loadAndPinWaveObject: vi.fn(() => Promise.resolve(null)),
    getObjectValue: vi.fn(() => null),
    reloadWaveObject: vi.fn(() => Promise.resolve(null)),
    setObjectValue: vi.fn(),
}));
vi.mock("@/app/store/wshclientapi", () => ({ RpcApi: { SetMetaCommand: vi.fn(() => Promise.resolve()) } }));
vi.mock("@/app/store/wshrpcutil", () => ({ TabRpcClient: {} }));
vi.mock("@/layout/lib/layoutAtom", async () => {
    const { atom } = await import("jotai");
    return { getLayoutStateAtomFromTab: () => atom({ pendingbackendactions: [] }) };
});
vi.mock("../newview/new-view", () => ({ currentNewViewChoices: () => [] }));
vi.mock("../palette/palette-actions", () => ({ runPaletteEntry: vi.fn(), typeCommandWhenReady: vi.fn() }));
vi.mock("./pointer-tracker", () => ({ findPanelUnderPointer: () => null }));
vi.mock("../toast-store", () => ({ showToast: vi.fn(() => "toast:1") }));
vi.mock("../panel-motion/panel-arrival-model", () => ({ notePanelsArrived: vi.fn() }));
vi.mock("../panel-size/panel-size-store", () => ({
    cachedBlockView: (blockId: string) => (blockId === "b-c0" ? "term" : "molten-browser"),
    currentPanelSizes: () => ({}),
    currentFirstColumnFloorPx: () => null,
    clearFirstColumnFloor: vi.fn(),
    setFirstColumnFloor: vi.fn(),
    rememberPanelWidth: vi.fn(),
    applyRememberedPanelSizes: vi.fn(),
    recordDraggedPanelSizes: vi.fn(),
    addedBlockId: (action: { node?: LayoutNode; newNode?: LayoutNode }) =>
        action?.node?.data?.blockId ?? action?.newNode?.data?.blockId ?? null,
}));
vi.mock("../view360/screen-store", async () => {
    const { atom } = await import("jotai");
    const { makeFakeScreens } = await import("../view360/screen-store-fake");
    const threshold = atom(8);
    return { ScreenModel: { getInstance: () => makeFakeScreens(threshold) } };
});

const Wide = 3600;

function leaf(id: string, size: number): LayoutNode {
    return { id, flexDirection: FlexDirection.Column, size, data: { blockId: `b-${id}` } };
}

// An agent (c0) in the fixed zone and the pages c1..c{count} in a 360 × n, `focused` in focus.
function layout360(n: number, count: number, focused: string, on360 = true): LayoutModel {
    const ids = Array.from({ length: count + 1 }, (_, i) => `c${i}`);
    const root: LayoutNode = {
        id: "root",
        flexDirection: FlexDirection.Row,
        size: 100,
        children: ids.map((id) => leaf(id, 100 / ids.length)),
    };
    const meta = on360 ? { [View360MetaKey]: true, [View360PlacesMetaKey]: n } : {};
    const tabAtom = atom({ oid: "tab-1", layoutstate: "layout-1", meta } as unknown as Tab) as PrimitiveAtom<Tab>;
    const model = new LayoutModel(tabAtom, globalStore.get, globalStore.set);
    model.treeState = { rootNode: root, focusedNodeId: focused } as typeof model.treeState;
    globalStore.set(model["localTreeStateAtom"], { ...model.treeState });
    model.displayContainerRef = {
        current: {
            getBoundingClientRect: () => ({ left: 0, top: 0, width: Wide, height: 900 }),
            contains: () => true,
        },
    } as never;
    model.updateTree();
    env.layout = model;
    return model;
}

function inView(model: LayoutModel): string[] {
    return visibleCarpetColumnIds(model.moltenView360.layout, model.moltenView360.scrollLeft);
}

function settle(model: LayoutModel) {
    for (let i = 0; i < 40; i++) {
        vi.advanceTimersByTime(50);
        model.updateTree();
    }
}

const TermDef = (): BlockDef => ({ meta: { view: "term" } });

beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => setTimeout(() => cb(performance.now()), 16));
    vi.stubGlobal("cancelAnimationFrame", (id: number) => clearTimeout(id));
    vi.stubGlobal("document", { activeElement: {}, getElementById: () => null });
    env.newIds = [];
});

afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
});

// ⌘T, then Web page in the chooser: the chooser's panel is replaced by the page in place (new-view.ts openInNewView).
async function newWebPage(model: LayoutModel): Promise<LayoutNode> {
    env.newIds = ["b-chooser"];
    await openNewPanel(TermDef);
    settle(model);
    const chooser = model.getNodeByBlockId("b-chooser");
    model.treeReducer({
        type: LayoutTreeActionType.ReplaceNode,
        targetNodeId: chooser.id,
        newNode: newLayoutNode(undefined, undefined, undefined, { blockId: "b-page" }),
        focused: true,
    } as LayoutTreeReplaceNodeAction);
    settle(model);
    return model.getNodeByBlockId("b-page");
}

describe("⌘T then Web page under a 360 × 1, beside a page an agent drives (#2935)", () => {
    for (const count of [1, 2]) {
        for (const focused of ["c0", "c1", null]) {
            const where = focused ?? "no panel";
            it(`${count} page(s), focus in ${where}: the new page takes the visible place, the agent's goes on the carpet`, async () => {
                const model = layout360(1, count, focused);
                const page = await newWebPage(model);
                expect(page).not.toBeNull();
                expect(globalStore.get(model.moltenView360.shownPlacesAtom)).toBe(1);
                expect(inView(model)).toEqual([page.id]);
                expect(globalStore.get(model.focusedNode)?.id).toBe(page.id);
                expect(findNode(model.treeState.rootNode, "c1")).not.toBeNull();
            });
        }
    }

    it("the agent going on with its page does not take the visible place back from the new page", async () => {
        for (const count of [1, 2]) {
            const model = layout360(1, count, "c1");
            const page = await newWebPage(model);
            // Each navigation of the agent shows its page again (markShown, agent-show.ts).
            for (let i = 0; i < 3; i++) {
                bringPanelIntoView("b-c1");
                settle(model);
            }
            expect(inView(model)).toEqual([page.id]);
            expect(globalStore.get(model.focusedNode)?.id).toBe(page.id);
        }
    });

    it("outside the 360 view, the new page still joins the focused panel's row, on its right", async () => {
        const model = layout360(1, 1, "c1", false);
        const page = await newWebPage(model);
        expect(model.moltenView360.layout).toBeNull();
        const row = model.treeState.rootNode.children.map((c) => c.data?.blockId ?? c.children?.[0]?.data?.blockId);
        expect(row).toEqual(["b-c0", "b-c1", "b-page"]);
        expect(globalStore.get(model.focusedNode)?.id).toBe(page.id);
    });

    it("with the focus in the agent's terminal, the page the agent shows still comes into view (#1812)", async () => {
        const model = layout360(1, 2, "c0");
        expect(inView(model)).toEqual(["c1"]);
        bringPanelIntoView("b-c2");
        settle(model);
        expect(inView(model)).toEqual(["c2"]);
    });

    it("under a 360 × 2, the page the agent shows comes into view when the developer's panel stays in view", async () => {
        const kept = layout360(2, 3, "c2");
        expect(inView(kept)).toEqual(["c1", "c2"]);
        bringPanelIntoView("b-c3");
        settle(kept);
        expect(inView(kept)).toEqual(["c2", "c3"]);
        const held = layout360(2, 3, "c1");
        bringPanelIntoView("b-c3");
        settle(held);
        expect(inView(held)).toEqual(["c1", "c2"]);
    });
});
