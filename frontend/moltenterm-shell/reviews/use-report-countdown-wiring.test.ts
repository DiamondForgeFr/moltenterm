// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The hook of the merge report's countdown (#3122) run for real, effects included, on fakes: React's hooks are a small
// runner of the test's own (state, ref, memo and effects with their cleanups), the observer says what it sees when the
// test says so, and time is vitest's fake clock. What it proves is the wiring the rule tests cannot see: the panel being
// the active one, the message being in view, the pointer and the focus holding the count, and the message leaving at the
// due time and nowhere else.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ActivityState } from "../tab-activity-model";
import { HeldMs, SeenMs } from "./reviews-report-countdown";
import { SeenRatio, useReportCountdown, type ReportCountdown } from "./use-report-countdown";

const Runner = vi.hoisted(() => {
    type Slot = { value?: unknown; deps?: unknown[]; cleanup?: () => void; current?: unknown };
    return {
        slots: [] as Slot[],
        cursor: 0,
        effects: [] as { slot: Slot; effect: () => void | (() => void) }[],
        dirty: false,
    };
});

function changed(before: unknown[], after: unknown[]): boolean {
    return (
        before == null ||
        after == null ||
        before.length !== after.length ||
        after.some((v, i) => !Object.is(v, before[i]))
    );
}

vi.mock("react", () => ({
    useState: (initial: unknown) => {
        const slot = (Runner.slots[Runner.cursor] ??= {
            value: typeof initial === "function" ? (initial as () => unknown)() : initial,
        });
        Runner.cursor++;
        const set = (next: unknown) => {
            const value = typeof next === "function" ? (next as (v: unknown) => unknown)(slot.value) : next;
            if (!Object.is(value, slot.value)) {
                slot.value = value;
                Runner.dirty = true;
            }
        };
        return [slot.value, set];
    },
    useRef: (initial: unknown) => {
        const slot = (Runner.slots[Runner.cursor] ??= { current: initial });
        Runner.cursor++;
        return slot;
    },
    useMemo: (factory: () => unknown, deps: unknown[]) => {
        const slot = (Runner.slots[Runner.cursor] ??= {});
        Runner.cursor++;
        if (changed(slot.deps, deps)) {
            slot.value = factory();
            slot.deps = deps;
        }
        return slot.value;
    },
    useEffect: (effect: () => void | (() => void), deps: unknown[]) => {
        const slot = (Runner.slots[Runner.cursor] ??= {});
        Runner.cursor++;
        if (changed(slot.deps, deps)) {
            slot.deps = deps;
            Runner.effects.push({ slot, effect });
        }
    },
}));

vi.mock("../molten-motion", () => ({ prefersReducedMotion: () => false }));

class FakeObserver {
    static all: FakeObserver[] = [];
    disconnected = false;

    constructor(public callback: (entries: { isIntersecting: boolean; intersectionRatio: number }[]) => void) {
        FakeObserver.all.push(this);
    }

    observe() {}

    disconnect() {
        this.disconnected = true;
    }

    see(intersectionRatio: number) {
        this.callback([{ isIntersecting: intersectionRatio > 0, intersectionRatio }]);
    }
}

type Props = { enabled: boolean; seq: number; activity: ActivityState; onDue: () => void };

// A window of the test: the hook rendered again after anything that changes what it holds, as React does.
function mount(initial: Partial<Props> = {}) {
    const onDue = vi.fn();
    const props: Props = { enabled: true, seq: 1, activity: "active", onDue, ...initial };
    const message = { contains: (node: unknown) => node === inside };
    const inside = {};
    let hook: ReportCountdown = null;
    const render = (next: Partial<Props> = {}) => {
        Object.assign(props, next);
        for (let pass = 0; pass < 20; pass++) {
            Runner.cursor = 0;
            Runner.dirty = false;
            hook = useReportCountdown(props);
            const pending = Runner.effects.splice(0);
            pending.forEach(({ slot }) => slot.cleanup?.());
            pending.forEach(({ slot, effect }) => {
                slot.cleanup = (effect() as () => void) ?? undefined;
            });
            if (!Runner.dirty) {
                return hook;
            }
        }
        throw new Error("the hook does not settle");
    };
    render();
    const observer = () => FakeObserver.all[FakeObserver.all.length - 1];
    return {
        onDue,
        render,
        message,
        inside,
        observer,
        hook: () => hook,
        attach: () => {
            hook.ref({} as HTMLElement);
            render();
        },
        see: (ratio: number) => {
            observer().see(ratio);
            render();
        },
        unmount: () => Runner.slots.forEach((slot) => slot.cleanup?.()),
    };
}

describe("the countdown hook of the merge report, run on fakes (#3122)", () => {
    beforeEach(() => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date(2026, 11, 20, 10, 0, 0));
        Runner.slots = [];
        Runner.effects = [];
        FakeObserver.all = [];
        vi.stubGlobal("IntersectionObserver", FakeObserver);
    });

    afterEach(() => {
        vi.unstubAllGlobals();
        vi.useRealTimers();
    });

    it("counts only while the panel is the active one and the message is in view, and leaves at the due time", () => {
        const w = mount({ activity: "visible" });
        w.attach();
        w.see(1);
        vi.advanceTimersByTime(10 * SeenMs);
        expect(w.onDue).not.toHaveBeenCalled();
        w.render({ activity: "active" });
        vi.advanceTimersByTime(SeenMs - 1);
        expect(w.onDue).not.toHaveBeenCalled();
        vi.advanceTimersByTime(1);
        expect(w.onDue).toHaveBeenCalledTimes(1);
        vi.advanceTimersByTime(10 * SeenMs);
        w.render();
        expect(w.onDue).toHaveBeenCalledTimes(1);
    });

    it("does not count a message that is not in view, nor one that is less than half in view", () => {
        const w = mount();
        w.attach();
        vi.advanceTimersByTime(10 * SeenMs);
        expect(w.onDue).not.toHaveBeenCalled();
        w.see(SeenRatio - 0.1);
        vi.advanceTimersByTime(10 * SeenMs);
        expect(w.onDue).not.toHaveBeenCalled();
        w.see(SeenRatio);
        vi.advanceTimersByTime(SeenMs);
        expect(w.onDue).toHaveBeenCalledTimes(1);
    });

    it("starts the count again when the message leaves the view and comes back", () => {
        const w = mount();
        w.attach();
        w.see(1);
        vi.advanceTimersByTime(SeenMs - 1000);
        w.see(0);
        vi.advanceTimersByTime(10 * SeenMs);
        expect(w.onDue).not.toHaveBeenCalled();
        w.see(1);
        vi.advanceTimersByTime(SeenMs - 1);
        expect(w.onDue).not.toHaveBeenCalled();
        vi.advanceTimersByTime(1);
        expect(w.onDue).toHaveBeenCalledTimes(1);
    });

    it("holds under the pointer and lets go with HeldMs at least left", () => {
        const w = mount();
        w.attach();
        w.see(1);
        vi.advanceTimersByTime(SeenMs - 2000);
        w.hook().hold.onPointerEnter();
        w.render();
        vi.advanceTimersByTime(10 * SeenMs);
        expect(w.onDue).not.toHaveBeenCalled();
        w.hook().hold.onPointerLeave();
        w.render();
        vi.advanceTimersByTime(HeldMs - 1);
        expect(w.onDue).not.toHaveBeenCalled();
        vi.advanceTimersByTime(1);
        expect(w.onDue).toHaveBeenCalledTimes(1);
    });

    it("holds while the focus is in the message, between its buttons too, and lets go when it leaves", () => {
        const w = mount();
        w.attach();
        w.see(1);
        w.hook().hold.onFocus();
        w.render();
        w.hook().hold.onBlur({ currentTarget: w.message, relatedTarget: w.inside } as never);
        w.render();
        vi.advanceTimersByTime(10 * SeenMs);
        expect(w.onDue).not.toHaveBeenCalled();
        w.hook().hold.onBlur({ currentTarget: w.message, relatedTarget: {} } as never);
        w.render();
        vi.advanceTimersByTime(SeenMs);
        expect(w.onDue).toHaveBeenCalledTimes(1);
    });

    it("starts again when the message gains something, and never counts a message that asks something", () => {
        const w = mount();
        w.attach();
        w.see(1);
        vi.advanceTimersByTime(SeenMs - 1000);
        w.render({ seq: 2 });
        vi.advanceTimersByTime(SeenMs - 1);
        expect(w.onDue).not.toHaveBeenCalled();
        vi.advanceTimersByTime(1);
        expect(w.onDue).toHaveBeenCalledTimes(1);

        const asking = mount({ enabled: false });
        asking.attach();
        asking.see(1);
        vi.advanceTimersByTime(10 * SeenMs);
        expect(asking.onDue).not.toHaveBeenCalled();
        expect(asking.hook().drain).toBeNull();
    });

    it("stops its timer and its observer when the message goes, so nothing leaves afterwards", () => {
        const w = mount();
        w.attach();
        w.see(1);
        vi.advanceTimersByTime(SeenMs - 1);
        w.unmount();
        expect(FakeObserver.all.every((o) => o.disconnected)).toBe(true);
        vi.advanceTimersByTime(10 * SeenMs);
        expect(w.onDue).not.toHaveBeenCalled();
        expect(vi.getTimerCount()).toBe(0);
    });
});
