// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Runs one component of the app in a test, which has no DOM: its own hooks, its own effects and its own handlers, on the tree
// of elements it returns. A test file asks for it with two mocks, which leave React as it is for everything else (a static
// drawing in the same file):
//
//     vi.mock("react", async (original) => (await import("./component-fixture")).withHooks(await original()));
//     vi.mock("jotai", async (original) => (await import("./component-fixture")).withAtoms(await original()));
//
// This file imports nothing of the app, since it is read while those two are being replaced.

import type { Atom, PrimitiveAtom } from "jotai";

type Store = { get: <T>(atom: Atom<T>) => T; set: (atom: PrimitiveAtom<unknown>, value: unknown) => void };

type Frame = { slots: unknown[]; at: number; store: Store; dirty: boolean; effects: (() => void)[] };

type EffectSlot = { deps: unknown[]; ran: boolean; cleanup: () => void };

type Hook = (...args: any[]) => any;

// The component being drawn, null outside of a drawing: the hooks are React's own then.
let frame: Frame = null;

function slot<T>(make: () => T): T {
    const at = frame.at++;
    if (!(at in frame.slots)) {
        frame.slots[at] = make();
    }
    return frame.slots[at] as T;
}

function sameDeps(a: unknown[], b: unknown[]): boolean {
    return a != null && b != null && a.length === b.length && a.every((dep, i) => Object.is(dep, b[i]));
}

function useEffectSlot(run: () => void | (() => void), deps?: unknown[]) {
    const held = slot<EffectSlot>(() => ({ deps: null, ran: false, cleanup: null }));
    if (held.ran && sameDeps(held.deps, deps)) {
        return;
    }
    frame.effects.push(() => {
        held.cleanup?.();
        held.ran = true;
        held.deps = deps;
        held.cleanup = run() || null;
    });
}

function useMemoSlot(compute: () => unknown, deps?: unknown[]) {
    const held = slot(() => ({ deps: null as unknown[], value: null as unknown }));
    if (!sameDeps(held.deps, deps)) {
        held.value = compute();
        held.deps = deps;
    }
    return held.value;
}

const Hooks: Record<string, Hook> = {
    useState: (initial) => {
        const own = frame;
        const held = slot(() => {
            const state = {
                value: typeof initial === "function" ? initial() : initial,
                set: (next: unknown) => {
                    const value = typeof next === "function" ? next(state.value) : next;
                    own.dirty ||= !Object.is(value, state.value);
                    state.value = value;
                },
            };
            return state;
        });
        return [held.value, held.set];
    },
    useRef: (initial) => slot(() => ({ current: initial })),
    useId: () => slot(() => ({ id: `id${frame.at}` })).id,
    useMemo: useMemoSlot,
    useCallback: (run, deps) => useMemoSlot(() => run, deps),
    useEffect: useEffectSlot,
    useLayoutEffect: useEffectSlot,
    // The tree is drawn afresh each time it is read, so what the store holds then is what shows.
    useSyncExternalStore: (_subscribe: unknown, read: () => unknown) => read(),
    // Nothing is above the component: it reads the context's default.
    useContext: (context: { _currentValue: unknown }) => context._currentValue,
};

export function withHooks<T extends object>(react: T): T {
    const own = react as Record<string, Hook>;
    const stand = Object.entries(Hooks).map(([name, hook]) => [
        name,
        (...args: unknown[]) => (frame == null ? own[name](...args) : hook(...args)),
    ]);
    return { ...react, ...Object.fromEntries(stand) };
}

export function withAtoms<T extends object>(jotai: T): T {
    const own = jotai as Record<string, Hook>;
    return {
        ...jotai,
        useAtomValue: (atom: Atom<unknown>, options?: unknown) =>
            frame == null ? own.useAtomValue(atom, options) : frame.store.get(atom),
        useAtom: (atom: PrimitiveAtom<unknown>, options?: unknown) => {
            if (frame == null) {
                return own.useAtom(atom, options);
            }
            const { store } = frame;
            return [store.get(atom), (value: unknown) => store.set(atom, value)];
        },
    };
}

type Element = { type: unknown; props: Record<string, any> };

export function findAll(node: unknown, matches: (element: Element) => boolean, found: Element[] = []): Element[] {
    if (node == null || typeof node !== "object") {
        return found;
    }
    if (Array.isArray(node)) {
        node.forEach((child) => findAll(child, matches, found));
        return found;
    }
    const element = node as Element;
    if (element.props == null) {
        return found;
    }
    if (matches(element)) {
        found.push(element);
    }
    Object.values(element.props).forEach((value) => findAll(value, matches, found));
    return found;
}

export function textOf(node: unknown): string {
    if (typeof node === "string" || typeof node === "number") {
        return String(node);
    }
    if (Array.isArray(node)) {
        return node.map(textOf).join("");
    }
    return node == null || typeof node !== "object" ? "" : textOf((node as Element).props?.children);
}

export type RunningComponent = {
    // What the component draws now, its effects run.
    tree: () => unknown;
    all: (matches: string | ((element: Element) => boolean)) => Element[];
    // The one element with this test id, or of this kind.
    one: (matches: string | ((element: Element) => boolean)) => Element;
    unmount: () => void;
};

// A component that sets its state while it is drawn over and over is a component that never settles.
const MaxDraws = 20;

export function runComponent<P>(component: (props: P) => unknown, props: P, store: Store): RunningComponent {
    const own: Frame = { slots: [], at: 0, store, dirty: false, effects: [] };
    const draw = () => {
        frame = own;
        own.at = 0;
        own.dirty = false;
        own.effects = [];
        try {
            return component(props);
        } finally {
            frame = null;
        }
    };
    const tree = () => {
        for (let draws = 0; draws < MaxDraws; draws++) {
            const drawn = draw();
            own.effects.forEach((run) => run());
            if (!own.dirty) {
                return drawn;
            }
        }
        throw new Error("the component never settles");
    };
    const all: RunningComponent["all"] = (matches) =>
        findAll(tree(), typeof matches === "string" ? (element) => element.props["data-testid"] === matches : matches);
    const one: RunningComponent["one"] = (matches) => {
        const found = all(matches);
        if (found.length !== 1) {
            throw new Error(`${found.length} elements for ${String(matches)}, not one`);
        }
        return found[0];
    };
    const unmount = () => own.slots.forEach((held) => (held as EffectSlot)?.cleanup?.());
    tree();
    return { tree, all, one, unmount };
}
