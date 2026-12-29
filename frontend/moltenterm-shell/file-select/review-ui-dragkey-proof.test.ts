// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// #2899 independent review of slices 3 and 4: the copy key read at a drop is the one of this drag, never the one the drag
// before left. React's three hooks are replaced by a minimal runner (one component, effects run at once), and the window is a
// bare EventTarget. The reviewer's proof asserted the stale value on 5f4fde18c; the expectations are turned round here.

import { afterEach, describe, expect, it, vi } from "vitest";

const hooks = vi.hoisted(() => ({
    refs: [] as { current: unknown }[],
    deps: [] as unknown[][],
    cleanups: [] as ((() => void) | undefined)[],
    ref: 0,
    effect: 0,
}));

vi.mock("react", () => ({
    useState: (value: unknown) => [value, () => {}],
    useRef: (value: unknown) => {
        const at = hooks.ref++;
        if (hooks.refs[at] == null) {
            hooks.refs[at] = { current: value };
        }
        return hooks.refs[at];
    },
    useEffect: (run: () => (() => void) | void, deps: unknown[]) => {
        const at = hooks.effect++;
        const before = hooks.deps[at];
        if (before != null && before.length === deps.length && before.every((value, i) => Object.is(value, deps[i]))) {
            return;
        }
        hooks.cleanups[at]?.();
        hooks.deps[at] = deps;
        const cleanup = run();
        hooks.cleanups[at] = typeof cleanup === "function" ? cleanup : undefined;
    },
}));

import { useDragCopyKey } from "./drag-copy-key";

function render(active: boolean, mac: boolean) {
    hooks.ref = 0;
    hooks.effect = 0;
    return useDragCopyKey(active, mac);
}

function dragEvent(type: string, keys: { altKey?: boolean; ctrlKey?: boolean }) {
    return Object.assign(new Event(type), keys);
}

afterEach(() => {
    vi.unstubAllGlobals();
});

describe("review: the copy key at the drop", () => {
    it("is not the previous drag's when a drop comes before the new drag's first drag event", () => {
        const win = new EventTarget();
        vi.stubGlobal("window", win);

        // Drag 1 over the panel, Option held: a copy, as it should be.
        render(true, true);
        win.dispatchEvent(dragEvent("dragover", { altKey: true }));
        expect(render(true, true).atDrop()).toBe(true);

        // Drag 1 ends: the listeners go, and the key they saw goes with them.
        render(false, true);

        // Drag 2 enters the panel, no key held, and is dropped before a drag event reaches the listener: a move.
        const second = render(true, true);
        expect(second.held).toBe(false);
        expect(second.atDrop()).toBe(false);
    });

    it("reads the key of the drag it is in, once its own first drag event has come", () => {
        const win = new EventTarget();
        vi.stubGlobal("window", win);

        render(true, true);
        win.dispatchEvent(dragEvent("dragover", { altKey: true }));
        render(false, true);

        render(true, true);
        win.dispatchEvent(dragEvent("dragover", { altKey: false }));
        expect(render(true, true).atDrop()).toBe(false);
        win.dispatchEvent(dragEvent("dragover", { altKey: true }));
        expect(render(true, true).atDrop()).toBe(true);
    });
});
