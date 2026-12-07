// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

import { beforeEach, describe, expect, it } from "vitest";
import settingsSchema from "../schema/settings.json";
import {
    beginShowingTabView,
    BudgetTabView,
    chooseTabViewsToEvict,
    DefaultHiddenTabViews,
    DefaultHiddenTabViewsMb,
    endShowingTabView,
    enforceTabViewBudget,
    HiddenTabViewsMemorySetting,
    HiddenTabViewsSetting,
    hideParkedTabView,
    makeSerialBudgetRunner,
    MaxHiddenTabViews,
    MaxHiddenTabViewsMb,
    MinHiddenTabViews,
    MinHiddenTabViewsMb,
    noteTabViewBudgetSettings,
    noteTabViewLeftScreenForBudget,
    noteTabViewWorkspace,
    readTabViewBudgetConfig,
    resetTabViewBudgetForTests,
    revealTabView,
    TabViewBudgetDeps,
    tabViewWorkspace,
} from "./moltenterm-tabview-budget";

type FakeView = BudgetTabView & {
    visible: boolean;
    getVisible(): boolean;
    setVisible(v: boolean): void;
    calls: boolean[];
    pinned?: boolean;
    page?: boolean;
    mem?: number;
    unsaved?: boolean;
};

const Now = 1_000_000;

function makeView(tabId: string, lastUsedTs: number, extra: Partial<FakeView> = {}): FakeView {
    const view: FakeView = {
        waveTabId: tabId,
        isActiveTab: false,
        isDestroyed: false,
        isWaveReady: true,
        lastUsedTs,
        visible: true,
        calls: [],
        getVisible: () => view.visible,
        setVisible: (v: boolean) => {
            view.calls.push(v);
            view.visible = v;
        },
        ...extra,
    };
    return view;
}

function makeDeps(views: FakeView[], spare: FakeView = null) {
    const evicted: string[] = [];
    const deps: TabViewBudgetDeps<FakeView> = {
        tabViews: () => views.filter((v) => !v.isDestroyed),
        isHotSpare: (v) => v === spare,
        isPinned: (v) => !!v.pinned,
        keepsPage: (v) => !!v.page,
        hasUnsavedWork: async (v) => !!v.unsaved,
        memoryMb: (vs) => new Map(vs.map((v) => [v, v.mem ?? 50])),
        evict: (v) => {
            evicted.push(v.waveTabId);
            v.isDestroyed = true;
        },
        log: () => {},
        now: () => Now,
    };
    return { deps, evicted };
}

beforeEach(() => {
    resetTabViewBudgetForTests();
});

describe("tab view budget settings (#454)", () => {
    it("defaults to on, 3 hidden views", async () => {
        expect(readTabViewBudgetConfig(null)).toEqual({
            enabled: true,
            maxHidden: DefaultHiddenTabViews,
            maxHiddenMb: DefaultHiddenTabViewsMb,
        });
        expect(DefaultHiddenTabViews).toBe(3);
    });

    it("keeps the count within 1 to 10 and ignores invalid values", async () => {
        expect(readTabViewBudgetConfig({ "moltenterm:hiddentabviews": 0 }).maxHidden).toBe(1);
        expect(readTabViewBudgetConfig({ "moltenterm:hiddentabviews": 50 }).maxHidden).toBe(10);
        expect(readTabViewBudgetConfig({ "moltenterm:hiddentabviews": 4.4 }).maxHidden).toBe(4);
        expect(readTabViewBudgetConfig({ "moltenterm:hiddentabviews": "5" }).maxHidden).toBe(3);
        expect(readTabViewBudgetConfig({ "moltenterm:hiddentabviewsmb": 10 }).maxHiddenMb).toBe(200);
    });

    it("is turned off only by false", async () => {
        expect(readTabViewBudgetConfig({ "moltenterm:tabviewbudget": false }).enabled).toBe(false);
        expect(readTabViewBudgetConfig({ "moltenterm:tabviewbudget": true }).enabled).toBe(true);
    });
});

// #2848: how many hidden views stay loaded and how much memory they may hold are to be set from the cost per view the
// phase 2 measurement gives (#2857); until it is done they stay at 3 views and 1200 MB. The numbers are stated in
// three places besides the constants of the budget, and the settings page and the schema must never disagree with what
// main enforces. This is what makes setting them a change of values: one edit in each place, and this test says which
// one is missing.
describe("the defaults of the hidden view budget are the ones the settings page and the schema state (#2848)", () => {
    const properties = (settingsSchema as any).$defs?.SettingsType?.properties;
    const countEntry = properties?.[HiddenTabViewsSetting];
    const memoryEntry = properties?.[HiddenTabViewsMemorySetting];

    it("finds both entries in the generated schema", () => {
        expect(countEntry).toBeDefined();
        expect(memoryEntry).toBeDefined();
    });

    it("gives the count's default and range to the settings page: pkg/molten/settingsmeta/settingsmeta.go", () => {
        expect(countEntry["x-moltenterm"].default).toBe(DefaultHiddenTabViews);
        expect(countEntry["x-moltenterm"].range.min).toBe(MinHiddenTabViews);
        expect(countEntry["x-moltenterm"].range.max).toBe(MaxHiddenTabViews);
    });

    it("gives the memory's default and range to the settings page: pkg/molten/settingsmeta/settingsmeta.go", () => {
        expect(memoryEntry["x-moltenterm"].default).toBe(DefaultHiddenTabViewsMb);
        expect(memoryEntry["x-moltenterm"].range.min).toBe(MinHiddenTabViewsMb);
        expect(memoryEntry["x-moltenterm"].range.max).toBe(MaxHiddenTabViewsMb);
    });

    it("states them in the schema's own words: pkg/wconfig/settingsconfig.go, then task generate", () => {
        expect(countEntry.minimum).toBe(MinHiddenTabViews);
        expect(countEntry.maximum).toBe(MaxHiddenTabViews);
        expect(countEntry.description).toContain(
            `${MinHiddenTabViews} to ${MaxHiddenTabViews}, default ${DefaultHiddenTabViews}`
        );
        expect(memoryEntry.minimum).toBe(MinHiddenTabViewsMb);
        expect(memoryEntry.maximum).toBe(MaxHiddenTabViewsMb);
        expect(memoryEntry.description).toContain(
            `${MinHiddenTabViewsMb} to ${MaxHiddenTabViewsMb}, default ${DefaultHiddenTabViewsMb}`
        );
    });

    it("applies the defaults to a user who set neither, and keeps a value inside the range as it is", () => {
        expect(readTabViewBudgetConfig({})).toEqual({
            enabled: true,
            maxHidden: DefaultHiddenTabViews,
            maxHiddenMb: DefaultHiddenTabViewsMb,
        });
        const inside = {
            [HiddenTabViewsSetting]: MinHiddenTabViews + 1,
            [HiddenTabViewsMemorySetting]: MinHiddenTabViewsMb + 100,
        };
        expect(readTabViewBudgetConfig(inside)).toMatchObject({
            maxHidden: MinHiddenTabViews + 1,
            maxHiddenMb: MinHiddenTabViewsMb + 100,
        });
    });
});

describe("real hiding (#454)", () => {
    it("hides a parked view once, and reveals it once", async () => {
        const v = makeView("a", Now);
        expect(hideParkedTabView(v)).toBe(true);
        expect(hideParkedTabView(v)).toBe(false);
        expect(revealTabView(v)).toBe(true);
        expect(revealTabView(v)).toBe(false);
        expect(v.calls).toEqual([false, true]);
    });

    it("never hides a view being shown", async () => {
        const v = makeView("a", Now);
        beginShowingTabView(v);
        expect(hideParkedTabView(v)).toBe(false);
        endShowingTabView(v);
        expect(hideParkedTabView(v)).toBe(true);
    });

    it("leaves views shown when the flag is off (previous behaviour), but still reveals a hidden one", async () => {
        const v = makeView("a", Now);
        hideParkedTabView(v);
        noteTabViewBudgetSettings({ "moltenterm:tabviewbudget": false });
        const w = makeView("b", Now);
        expect(hideParkedTabView(w)).toBe(false);
        expect(w.calls).toEqual([]);
        expect(revealTabView(v)).toBe(true);
    });

    it("does nothing to a destroyed view", async () => {
        const v = makeView("a", Now, { isDestroyed: true });
        expect(hideParkedTabView(v)).toBe(false);
        v.visible = false;
        expect(revealTabView(v)).toBe(false);
        expect(v.calls).toEqual([]);
    });
});

describe("choosing the views to evict (#454)", () => {
    const cfg = { enabled: true, maxHidden: 3, maxHiddenMb: 10000 };
    const cand = (name: string, ts: number, extra: Record<string, unknown> = {}) => ({
        view: name,
        lastUsedTs: ts,
        onScreen: false,
        pinned: false,
        busy: false,
        keepsPage: false,
        memoryMb: 50,
        ...extra,
    });

    it("evicts nothing within the budget", async () => {
        expect(chooseTabViewsToEvict([cand("a", 1), cand("b", 2), cand("c", 3)], cfg)).toEqual([]);
    });

    it("evicts the least recently used past the budget", async () => {
        const c = [cand("a", 5), cand("b", 1), cand("c", 3), cand("d", 4), cand("e", 2)];
        expect(chooseTabViewsToEvict(c, cfg)).toEqual(["b", "e"]);
    });

    it("never counts or evicts the views on screen", async () => {
        const c = [cand("on", 0, { onScreen: true }), cand("a", 1), cand("b", 2), cand("c", 3)];
        expect(chooseTabViewsToEvict(c, cfg)).toEqual([]);
    });

    it("counts pinned and busy views within the budget but never evicts them", async () => {
        const c = [cand("p", 0, { pinned: true }), cand("busy", 1, { busy: true }), cand("a", 2), cand("b", 3)];
        expect(chooseTabViewsToEvict(c, cfg)).toEqual(["a"]);
        const allPinned = [cand("p1", 0, { pinned: true }), cand("p2", 1, { pinned: true })];
        expect(
            chooseTabViewsToEvict([...allPinned, cand("p3", 2, { pinned: true }), cand("p4", 3, { pinned: true })], cfg)
        ).toEqual([]);
    });

    it("evicts views keeping a browser page after the others", async () => {
        const c = [cand("page", 0, { keepsPage: true }), cand("a", 1), cand("b", 2), cand("c", 3), cand("d", 4)];
        expect(chooseTabViewsToEvict(c, cfg)).toEqual(["a", "b"]);
    });

    it("evicts past the memory budget even within the count", async () => {
        const c = [cand("a", 1, { memoryMb: 300 }), cand("b", 2, { memoryMb: 300 })];
        expect(chooseTabViewsToEvict(c, { ...cfg, maxHiddenMb: 400 })).toEqual(["a"]);
    });

    it("evicts nothing when the budget is off", async () => {
        const c = [cand("a", 1), cand("b", 2), cand("c", 3), cand("d", 4), cand("e", 5)];
        expect(chooseTabViewsToEvict(c, { ...cfg, enabled: false })).toEqual([]);
    });
});

describe("enforcing the budget (#454)", () => {
    function sixWorkspaces() {
        const active = makeView("active", Now - 100, { isActiveTab: true });
        const hidden = [1, 2, 3, 4, 5].map((i) => makeView("h" + i, Now - 100000 + i * 1000));
        return { active, hidden, all: [active, ...hidden] };
    }

    it("destroys the least recently used hidden views down to 3", async () => {
        const { all } = sixWorkspaces();
        const { deps, evicted } = makeDeps(all);
        expect(await enforceTabViewBudget(deps)).toBe(2);
        expect(evicted).toEqual(["h1", "h2"]);
    });

    it("never destroys the view on screen, the spare, a view being shown, a recent or a loading view", async () => {
        const active = makeView("active", 0, { isActiveTab: true });
        const spare = makeView("spare", 0);
        const showing = makeView("showing", 0);
        const recent = makeView("recent", Now - 10);
        const loading = makeView("loading", 0, { isWaveReady: false });
        const old = [makeView("o1", 1), makeView("o2", 2)];
        beginShowingTabView(showing);
        const { deps, evicted } = makeDeps([active, spare, showing, recent, loading, ...old], spare);
        await enforceTabViewBudget(deps);
        expect(evicted).toEqual(["o1", "o2"]);
    });

    it("keeps a view pinned for a working agent", async () => {
        const { all, hidden } = sixWorkspaces();
        hidden[0].pinned = true;
        const { deps, evicted } = makeDeps(all);
        await enforceTabViewBudget(deps);
        expect(evicted).toEqual(["h2", "h3"]);
    });

    it("destroys nothing when the flag is off (previous behaviour)", async () => {
        noteTabViewBudgetSettings({ "moltenterm:tabviewbudget": false });
        const { all } = sixWorkspaces();
        const { deps, evicted } = makeDeps(all);
        expect(await enforceTabViewBudget(deps)).toBe(0);
        expect(evicted).toEqual([]);
    });

    it("follows a smaller budget from the settings", async () => {
        noteTabViewBudgetSettings({ "moltenterm:hiddentabviews": 1 });
        const { all } = sixWorkspaces();
        const { deps, evicted } = makeDeps(all);
        await enforceTabViewBudget(deps);
        expect(evicted).toEqual(["h1", "h2", "h3", "h4"]);
    });

    it("counts a view as used until it left the screen", async () => {
        const { all, hidden } = sixWorkspaces();
        const realNow = Date.now;
        Date.now = () => Now - 50000;
        try {
            noteTabViewLeftScreenForBudget(hidden[0]);
        } finally {
            Date.now = realNow;
        }
        const { deps, evicted } = makeDeps(all);
        await enforceTabViewBudget(deps);
        expect(evicted).toEqual(["h2", "h3"]);
    });

    it("keeps a view holding unsaved work and evicts the next least recently used instead", async () => {
        const { all, hidden } = sixWorkspaces();
        hidden[0].unsaved = true;
        const { deps, evicted } = makeDeps(all);
        expect(await enforceTabViewBudget(deps)).toBe(2);
        expect(evicted).toEqual(["h2", "h3"]);
        expect(hidden[0].isDestroyed).toBe(false);
    });

    it("keeps every view that holds unsaved work, even past the budget", async () => {
        const { all, hidden } = sixWorkspaces();
        hidden.forEach((v) => (v.unsaved = true));
        const { deps, evicted } = makeDeps(all);
        expect(await enforceTabViewBudget(deps)).toBe(0);
        expect(evicted).toEqual([]);
    });

    it("runs one enforcement at a time, and once more when asked meanwhile", async () => {
        let runs = 0;
        let release: () => void = null;
        const run = makeSerialBudgetRunner(async () => {
            runs++;
            await new Promise<void>((r) => (release = r));
            return 0;
        });
        run();
        run();
        run();
        expect(runs).toBe(1);
        release();
        await new Promise((r) => setTimeout(r, 0));
        expect(runs).toBe(2);
        release();
        await new Promise((r) => setTimeout(r, 0));
        expect(runs).toBe(2);
    });

    // #1760: a workspace's other project keeps its views out of sight, as hidden tab views. The budget knows tab views,
    // not projects: they are counted with the others, the least recently used go first, and an agent working in the
    // workspace keeps them (isPinned) so a switch back finds the page it left.
    it("treats the views of the project not shown as hidden views like any other", async () => {
        const shown = makeView("desktop-now", Now - 100, { isActiveTab: true });
        const otherProject = ["website-1", "website-2"].map((id, i) => makeView(id, Now - 90000 + i * 1000));
        const otherWorkspace = ["x1", "x2"].map((id, i) => makeView(id, Now - 80000 + i * 1000));
        otherProject.forEach((v) => noteTabViewWorkspace(v, "notulia"));
        noteTabViewWorkspace(shown, "notulia");
        const { deps, evicted } = makeDeps([shown, ...otherProject, ...otherWorkspace]);
        expect(await enforceTabViewBudget(deps)).toBe(1);
        expect(evicted).toEqual(["website-1"]);
    });

    it("keeps the hidden views of a workspace where an agent works, whichever project they belong to", async () => {
        const shown = makeView("desktop-now", Now - 100, { isActiveTab: true });
        const otherProject = ["website-1", "website-2", "website-3", "website-4"].map((id, i) =>
            makeView(id, Now - 90000 + i * 1000, { pinned: true })
        );
        const { deps, evicted } = makeDeps([shown, ...otherProject]);
        expect(await enforceTabViewBudget(deps)).toBe(0);
        expect(evicted).toEqual([]);
    });

    it("remembers the workspace a view was shown for", async () => {
        const v = makeView("a", Now);
        noteTabViewWorkspace(v, "ws1");
        expect(tabViewWorkspace(v)).toBe("ws1");
        expect(tabViewWorkspace(makeView("b", Now))).toBe(null);
    });
});
