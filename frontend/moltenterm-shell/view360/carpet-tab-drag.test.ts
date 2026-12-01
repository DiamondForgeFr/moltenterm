// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Dragging a tab of the carpet's strip (#2730): the tab goes where it is drawn when it is let go, the selected one
// included, whatever point it was grabbed by and whatever the strip redrew during the drag; the order it gives the
// carpet then holds through a switch of tabs, the layout passes a refreshed panel brings, and a restart. The order is
// driven through the real LayoutModel, as view360-radar.tsx drives it.

import { globalStore } from "@/app/store/jotaiStore";
import { LayoutModel } from "@/layout/lib/layoutModel";
import { FlexDirection, type LayoutNode } from "@/layout/lib/types";
import { atom, type PrimitiveAtom } from "jotai";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { carpetMoveAction, stripDropAt, TabGapPx, type StripGeometry } from "./carpet-tabs-model";
import { View360MetaKey, View360PlacesMetaKey } from "./view360-meta";

const env = vi.hoisted(() => ({
    layout: null as unknown,
    settingAtom: null as unknown,
    // The layout state the backend holds: what the last persist wrote, read back by a model made after a restart.
    stored: null as Record<string, unknown>,
}));

vi.mock("@/app/store/global", async () => {
    const { atom } = await import("jotai");
    env.settingAtom = atom<string>("auto");
    const { globalStore } = await import("@/app/store/jotaiStore");
    const layout = () => env.layout as LayoutModel;
    return {
        globalStore,
        getSettingsKeyAtom: () => env.settingAtom,
        WOS: { makeORef: () => "", getObjectValue: () => null, getWaveObjectAtom: () => atom(null) },
        getFocusedBlockId: () => globalStore.get(layout().focusedNode)?.data?.blockId ?? null,
        getBlockComponentModel: () => null,
    };
});
vi.mock("@/layout/lib/layoutModelHooks", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/layout/lib/layoutModelHooks")>()),
    getLayoutModelForStaticTab: () => env.layout,
}));
vi.mock("@/app/store/focusManager", () => ({ FocusManager: { getInstance: () => ({ requestNodeFocus: vi.fn() }) } }));
vi.mock("@/app/store/services", () => ({
    BlockService: { CleanupOrphanedBlocks: vi.fn() },
    ObjectService: { CreateBlock: vi.fn(), DeleteBlock: vi.fn() },
}));
vi.mock("@/app/store/wos", () => ({
    makeORef: (type: string, id: string) => `${type}:${id}`,
    loadAndPinWaveObject: vi.fn(() => Promise.resolve(null)),
    getObjectValue: vi.fn(() => null),
    reloadWaveObject: vi.fn(() => Promise.resolve(null)),
    setObjectValue: vi.fn((value: Record<string, unknown>) => {
        env.stored = structuredClone(value);
    }),
}));
vi.mock("@/app/store/wshclientapi", () => ({ RpcApi: { SetMetaCommand: vi.fn(() => Promise.resolve()) } }));
vi.mock("@/app/store/wshrpcutil", () => ({ TabRpcClient: {} }));
vi.mock("@/layout/lib/layoutAtom", async () => {
    const { atom } = await import("jotai");
    return { getLayoutStateAtomFromTab: () => atom(env.stored ?? { pendingbackendactions: [] }) };
});
vi.mock("../toast-store", () => ({ showToast: vi.fn(() => "toast:1") }));
vi.mock("../panel-motion/panel-arrival-model", () => ({ notePanelsArrived: vi.fn() }));
vi.mock("../panel-size/panel-size-store", () => ({
    cachedBlockView: () => "web",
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
vi.mock("./screen-store", async () => {
    const { atom } = await import("jotai");
    const { makeFakeScreens } = await import("./screen-store-fake");
    const threshold = atom(8);
    return { ScreenModel: { getInstance: () => makeFakeScreens(threshold) } };
});

// ---- the strip -------------------------------------------------------------------------------------------------

const TabPx = 150;

// A strip of tabs of TabPx side by side from x = 100, the visible area around the tabs of the columns in view.
function strip(columnIds: string[], inView: string[], tabPx = TabPx): StripGeometry {
    const tabs = columnIds.map((columnId, i) => {
        const left = 100 + i * (tabPx + TabGapPx);
        return { columnId, left, right: left + tabPx };
    });
    const shown = tabs.filter((tab) => inView.includes(tab.columnId));
    const frame = shown.length ? { left: shown[0].left - 5, right: shown[shown.length - 1].right + 5 } : null;
    return { tabs, frame, listLeft: 100 };
}

function tabOf(geometry: StripGeometry, columnId: string) {
    return geometry.tabs.find((tab) => tab.columnId === columnId);
}

// The drag of view360-radar.tsx: pressed at grabPx from the tab's left edge, the pointer moved by dx.
function drop(geometry: StripGeometry, columnId: string, grabPx: number, dx: number) {
    const pointerX = tabOf(geometry, columnId).left + grabPx + dx;
    return stripDropAt(geometry, columnId, dx, pointerX);
}

const Slot = TabPx + TabGapPx;
const Columns = ["c1", "c2", "c3", "c4", "c5"];

describe("a tab of the carpet's strip goes where it is drawn when it is let go (#2730)", () => {
    // The developer's case: the selected tab, in the middle of the visible area, laid over its left neighbour.
    for (const grabPx of [10, TabPx / 2, TabPx - 10]) {
        it(`one place to the left, grabbed ${grabPx} px from its left edge`, () => {
            const geometry = strip(Columns, ["c2", "c3", "c4"]);
            expect(drop(geometry, "c3", grabPx, -Slot)).toMatchObject({ index: 1, beforeId: "c2", inFrame: true });
        });

        it(`one place to the right, grabbed ${grabPx} px from its left edge`, () => {
            const geometry = strip(Columns, ["c2", "c3", "c4"]);
            expect(drop(geometry, "c3", grabPx, Slot)).toMatchObject({ index: 4, beforeId: "c5" });
        });
    }

    it("moves once its edge passes the neighbour's centre, and stays put short of it", () => {
        const geometry = strip(Columns, ["c3"]);
        expect(drop(geometry, "c3", TabPx - 1, -(Slot - TabPx / 2) + 2).index).toBe(2);
        expect(drop(geometry, "c3", TabPx - 1, -(Slot - TabPx / 2) - 2).index).toBe(1);
        expect(drop(geometry, "c3", 1, Slot - TabPx / 2 - 2).index).toBe(2);
        expect(drop(geometry, "c3", 1, Slot - TabPx / 2 + 2).index).toBe(4);
    });

    it("goes to either end of the strip", () => {
        const geometry = strip(Columns, ["c3"]);
        expect(drop(geometry, "c3", TabPx - 1, -3 * Slot)).toMatchObject({ index: 0, beforeId: "c1" });
        expect(drop(geometry, "c3", 1, 3 * Slot)).toMatchObject({ index: 5, beforeId: null });
    });

    it("puts the drop mark between the tabs it lands between, and on its own slot when it stays", () => {
        const geometry = strip(Columns, ["c3"]);
        expect(drop(geometry, "c3", TabPx - 10, -Slot).markX).toBe(tabOf(geometry, "c2").left - TabGapPx / 2 - 100);
        expect(drop(geometry, "c3", TabPx / 2, 10).markX).toBe(tabOf(geometry, "c3").left - TabGapPx / 2 - 100);
        expect(drop(geometry, "c3", 1, 3 * Slot).markX).toBe(tabOf(geometry, "c5").right + TabGapPx / 2 - 100);
    });

    it("reads the strip as it is drawn at the drop: a tab added and the strip tightened during the drag", () => {
        // Pressed on c4 in a strip of five 150 px tabs; a page opened meanwhile adds c0 in front and the tabs shrink to
        // 120 px. Laid over c3 as the strip now draws it, the tab goes before c3.
        const now = strip(["c0", ...Columns], ["c3", "c4"], 120);
        const d = drop(now, "c4", 100, -(120 + TabGapPx));
        expect(d.beforeId).toBe("c3");
        expect(d.index).toBe(3);
    });

    it("says whether the pointer is in the visible area", () => {
        const geometry = strip(Columns, ["c2", "c3"]);
        expect(drop(geometry, "c3", 20, -Slot).inFrame).toBe(true);
        expect(drop(geometry, "c3", 20, -2 * Slot).inFrame).toBe(false);
        expect(drop(strip(Columns, []), "c3", 20, -Slot).inFrame).toBe(false);
    });

    it("drops nothing for a tab the strip no longer draws", () => {
        expect(stripDropAt(strip(Columns, ["c3"]), "gone", -Slot, 100).index).toBe(-1);
    });
});

// ---- the carpet's order ----------------------------------------------------------------------------------------

function leaf(id: string, size: number): LayoutNode {
    return { id, flexDirection: FlexDirection.Column, size, data: { blockId: `b-${id}` } };
}

function display(model: LayoutModel): LayoutModel {
    model.displayContainerRef = {
        current: { getBoundingClientRect: () => ({ left: 0, top: 0, width: 3600, height: 900 }), contains: () => true },
    } as never;
    model.updateTree();
    env.layout = model;
    return model;
}

const TabMeta = (places: number) => ({ [View360MetaKey]: true, [View360PlacesMetaKey]: places });

function tabAtom(places: number): PrimitiveAtom<Tab> {
    return atom({ oid: "tab-1", layoutstate: "layout-1", meta: TabMeta(places) } as unknown as Tab) as PrimitiveAtom<Tab>;
}

// The agent's column c0 in the fixed zone, then the carpet c1..c5, c3 (the companion) selected.
function carpet(places: number): LayoutModel {
    const ids = ["c0", ...Columns];
    const root: LayoutNode = {
        id: "root",
        flexDirection: FlexDirection.Row,
        size: 100,
        children: ids.map((id) => leaf(id, 100 / ids.length)),
    };
    const model = new LayoutModel(tabAtom(places), globalStore.get, globalStore.set);
    model.treeState = { rootNode: root, focusedNodeId: "c3" } as typeof model.treeState;
    globalStore.set(model["localTreeStateAtom"], { ...model.treeState });
    return display(model);
}

function settle(model: LayoutModel) {
    for (let i = 0; i < 40; i++) {
        vi.advanceTimersByTime(50);
        model.updateTree();
    }
}

function order(model: LayoutModel): string[] {
    return model.moltenView360.layout.columns.map((c) => c.nodeId);
}

// What view360-radar.tsx does when the tab is let go: the move, then the panel shown when dropped in the visible area.
function letGo(model: LayoutModel, columnId: string, dx: number, grabPx: number) {
    const columnIds = order(model);
    const geometry = strip(columnIds, [columnId]);
    const at = drop(geometry, columnId, grabPx, dx);
    const toIndex = at.beforeId == null ? columnIds.length : columnIds.indexOf(at.beforeId);
    const action = carpetMoveAction(model.treeState.rootNode, columnIds, columnId, toIndex);
    if (action != null) {
        model.treeReducer(action);
    }
    if (at.inFrame) {
        model.moltenView360.scrollToColumn(columnId);
        model.focusNode(columnId);
    }
}

beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => setTimeout(() => cb(performance.now()), 16));
    vi.stubGlobal("cancelAnimationFrame", (id: number) => clearTimeout(id));
    vi.stubGlobal("document", { activeElement: {}, getElementById: () => null });
    env.stored = null;
});

afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
});

describe("the order a drag gives the carpet holds (#2730)", () => {
    for (const places of [1, 2, 3]) {
        it(`360 × ${places}: the selected tab, grabbed by its right half and moved one place left`, () => {
            const model = carpet(places);
            settle(model);
            expect(order(model)).toEqual(Columns);
            letGo(model, "c3", -Slot, TabPx - 20);
            settle(model);
            const moved = ["c1", "c3", "c2", "c4", "c5"];
            expect(order(model)).toEqual(moved);

            // A switch of tabs, then the layout passes a panel refreshing brings.
            model.focusNode("c5");
            model.moltenView360.scrollToColumn("c5");
            settle(model);
            expect(order(model)).toEqual(moved);

            // A restart: a new model reads the layout the last persist stored.
            const stored = structuredClone(env.stored) as { rootnode: LayoutNode };
            expect(stored.rootnode.children.map((c) => c.id)).toEqual(["c0", ...moved]);
            const restarted = display(new LayoutModel(tabAtom(places), globalStore.get, globalStore.set));
            settle(restarted);
            expect(order(restarted)).toEqual(moved);
        });
    }
});
