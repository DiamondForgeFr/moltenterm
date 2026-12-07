// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

import { beforeEach, describe, expect, it } from "vitest";
import {
    beginTabViewWork,
    endTabViewWork,
    isTabViewPriorityRaised,
    noteTabViewPrioritySetting,
    raiseSparePriority,
    raiseTabViewPriority,
    resetTabViewPriorityForTests,
    restoreTabViewPriority,
    settleTabViewPriority,
} from "./moltenterm-tabview-priority";

function makeView() {
    const calls: boolean[] = [];
    return {
        isDestroyed: false,
        calls,
        webContents: {
            setBackgroundThrottling: (allowed: boolean) => calls.push(allowed),
            isDestroyed: () => false,
        },
    };
}

beforeEach(() => {
    resetTabViewPriorityForTests();
});

describe("tab view priority (#450)", () => {
    it("raises a view once and restores it once", () => {
        const v = makeView();
        raiseTabViewPriority(v);
        raiseTabViewPriority(v);
        expect(isTabViewPriorityRaised(v)).toBe(true);
        restoreTabViewPriority(v);
        restoreTabViewPriority(v);
        expect(v.calls).toEqual([false, true]);
    });

    it("never touches a view it did not raise, nor a destroyed one", () => {
        const v = makeView();
        restoreTabViewPriority(v);
        const dead = makeView();
        dead.isDestroyed = true;
        raiseTabViewPriority(dead);
        expect(v.calls).toEqual([]);
        expect(dead.calls).toEqual([]);
    });

    it("raises the spare only once no view is being shown, whichever view is the spare by then", () => {
        const first = makeView();
        const second = makeView();
        let spare = first;
        beginTabViewWork();
        raiseSparePriority(() => spare);
        expect(first.calls).toEqual([]);
        spare = second;
        endTabViewWork();
        expect(first.calls).toEqual([]);
        expect(second.calls).toEqual([false]);
    });

    it("the setting false keeps Chromium's backgrounding; unset or true raises", () => {
        noteTabViewPrioritySetting({ settings: { "moltenterm:tabviewpriority": false } } as any);
        const v = makeView();
        raiseTabViewPriority(v);
        raiseSparePriority(() => v);
        expect(v.calls).toEqual([]);
        noteTabViewPrioritySetting({ settings: {} } as any);
        raiseTabViewPriority(v);
        expect(v.calls).toEqual([false]);
    });
});

describe("a spare whose page has loaded (#2848)", () => {
    it("gives its priority back, and whoever takes it raises it again at once", () => {
        const spare = makeView();
        raiseSparePriority(() => spare);
        settleTabViewPriority(spare);
        expect(isTabViewPriorityRaised(spare)).toBe(false);
        expect(spare.calls).toEqual([false, true]);
        raiseTabViewPriority(spare);
        expect(isTabViewPriorityRaised(spare)).toBe(true);
        expect(spare.calls).toEqual([false, true, false]);
        restoreTabViewPriority(spare);
        expect(spare.calls).toEqual([false, true, false, true]);
    });

    it("is not raised again when the work that held its raise back ends", () => {
        const spare = makeView();
        beginTabViewWork();
        raiseSparePriority(() => spare);
        settleTabViewPriority(spare);
        endTabViewWork();
        expect(spare.calls).toEqual([]);
        raiseSparePriority(() => spare);
        expect(spare.calls).toEqual([]);
    });

    it("is still raised by the end of the work while its page has not loaded", () => {
        const loading = makeView();
        beginTabViewWork();
        raiseSparePriority(() => loading);
        endTabViewWork();
        expect(loading.calls).toEqual([false]);
    });

    it("is not restored twice, nor when it was never raised or has gone", () => {
        const spare = makeView();
        raiseTabViewPriority(spare);
        settleTabViewPriority(spare);
        settleTabViewPriority(spare);
        expect(spare.calls).toEqual([false, true]);
        const neverRaised = makeView();
        settleTabViewPriority(neverRaised);
        const dead = makeView();
        raiseTabViewPriority(dead);
        dead.isDestroyed = true;
        settleTabViewPriority(dead);
        settleTabViewPriority(null);
        expect(neverRaised.calls).toEqual([]);
        expect(dead.calls).toEqual([false]);
    });

    it("gives nothing back, and takes nothing, under moltenterm:tabviewpriority false", () => {
        noteTabViewPrioritySetting({ settings: { "moltenterm:tabviewpriority": false } } as any);
        const spare = makeView();
        raiseSparePriority(() => spare);
        settleTabViewPriority(spare);
        raiseTabViewPriority(spare);
        restoreTabViewPriority(spare);
        expect(spare.calls).toEqual([]);
    });
});
