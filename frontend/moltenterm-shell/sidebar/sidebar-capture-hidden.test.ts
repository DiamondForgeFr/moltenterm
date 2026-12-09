// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The side panel capture of a view (#2438, #2843, FR-SHELL-082): a hidden workspace's capture stays current, at most
// once every 5 s and at that pace even while something covers its sidebar; a view on screen is as it was; a view about
// to be left brings the capture up to date at once; one capture runs at a time; and a switch that lands on a capture
// still behind brings the real side panel in by a short fade instead of a row popping in. On the real module, a fake
// page, a fake clock and a fake store.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
    shots: [] as { x: number; y: number; width: number; height: number }[],
    // The fake clock's time of each capture, and how many ran at once.
    times: [] as number[],
    active: 0,
    maxActive: 0,
    rows: 2,
    // What the page holds while a capture is under way (a capture that takes a while).
    held: null as Promise<void>,
}));

vi.mock("@/app/store/global", () => ({
    getApi: () => ({
        captureBitmap: async (rect: { x: number; y: number; width: number; height: number }) => {
            api.shots.push(rect);
            api.times.push(Date.now());
            api.active++;
            api.maxActive = Math.max(api.maxActive, api.active);
            try {
                await api.held;
            } finally {
                api.active--;
            }
            return { width: rect.width * 2, height: rect.height * 2, order: "bgra", data: new Uint8Array(4) };
        },
    }),
}));
vi.mock("./sidebar-material", () => ({
    snapshotBlob: async () => Object.assign(new Blob(["png"], { type: "image/png" }), { tag: `rows${api.rows}` }),
}));

import {
    flushSidebarCapture,
    LandingPictureClass,
    landSidebar,
    readSnapshot,
    resetSidebarClocks,
    sidebarCaptureCurrent,
    SnapshotMinGapMs,
    SnapshotSettleMs,
    startSidebarCapture,
} from "./sidebar-snapshot";
import { memoryBackend, setSnapshotStore, SidebarSnapshotStore, type SnapshotNote } from "./sidebar-snapshot-store";

const Ws = "ws-andvari";
const Box = { left: 8, top: 80, width: 256, height: 900 };

// --- a small fake page: the sidebar's viewport, its rows' page (content) and the neighbours' ghosts beside it

type Record_ = { type: string; target: FakeEl; addedNodes: FakeEl[]; removedNodes: FakeEl[] };
const observers = new Set<FakeObserver>();

class FakeObserver {
    target: FakeEl = null;
    constructor(readonly cb: (records: Record_[]) => void) {
        observers.add(this);
    }
    observe(target: FakeEl) {
        this.target = target;
    }
    disconnect() {
        observers.delete(this);
    }
}

function notify(record: Record_) {
    for (const o of Array.from(observers)) {
        if (o.target != null && o.target.contains(record.target)) {
            o.cb([record]);
        }
    }
}

class FakeEl {
    className = "";
    style: Record<string, string> = {};
    children: FakeEl[] = [];
    parent: FakeEl = null;
    animations: { frames: any[]; onfinish?: () => void; oncancel?: () => void }[] = [];
    attrs: Record<string, string> = {};
    src = "";
    alt = "";
    draggable = true;
    scrollTop = 0;
    scrollLeft = 0;
    offsetTop = 0;
    offsetLeft = 0;
    get classList() {
        return { contains: (c: string) => this.className.split(/\s+/).includes(c) };
    }
    getBoundingClientRect() {
        return Box;
    }
    contains(other: FakeEl): boolean {
        for (let e = other; e != null; e = e.parent) {
            if (e === this) return true;
        }
        return false;
    }
    appendChild(c: FakeEl) {
        c.parent = this;
        this.children.push(c);
        notify({ type: "childList", target: this, addedNodes: [c], removedNodes: [] });
        return c;
    }
    remove() {
        const p = this.parent;
        if (p != null) {
            p.children = p.children.filter((c) => c !== this);
            this.parent = null;
            notify({ type: "childList", target: p, addedNodes: [], removedNodes: [this] });
        }
    }
    // A change of this element's own text or attributes.
    touch() {
        notify({ type: "attributes", target: this, addedNodes: [], removedNodes: [] });
    }
    querySelector(sel: string): FakeEl {
        const cls = sel.replace(/^\./, "");
        for (const c of this.children) {
            if (c.classList.contains(cls)) return c;
            const d = c.querySelector(sel);
            if (d != null) return d;
        }
        return null;
    }
    setAttribute(k: string, v: string) {
        this.attrs[k] = v;
    }
    animate(frames: any[]) {
        const a = { frames };
        this.animations.push(a);
        return a;
    }
}

let viewport: FakeEl;
let content: FakeEl;
let row: FakeEl;
let ghost: FakeEl;
let atRest = true;
// How many times the view asked whether its sidebar is at rest: once per attempt at a capture.
let restAsked = 0;
let stop: () => void = null;
let doc: any;
let store: SidebarSnapshotStore;
let storageCalls: string[];
let notes: SnapshotNote[];
let revoked: string[];

function setVisibility(v: "visible" | "hidden") {
    doc.visibilityState = v;
    for (const fn of Array.from(doc.listeners as Set<() => void>)) {
        fn();
    }
}

beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    api.shots = [];
    api.times = [];
    api.active = 0;
    api.maxActive = 0;
    api.rows = 2;
    api.held = null;
    atRest = true;
    restAsked = 0;
    observers.clear();
    resetSidebarClocks();
    viewport = new FakeEl();
    content = viewport.appendChild(new FakeEl());
    content.className = "mt-sb-page";
    row = content.appendChild(new FakeEl());
    ghost = viewport.appendChild(new FakeEl());
    ghost.className = "mt-sb-ghost";
    const listeners = new Set<() => void>();
    doc = {
        visibilityState: "visible",
        listeners,
        documentElement: { classList: { contains: () => false } },
        createElement: () => new FakeEl(),
        addEventListener: (_: string, fn: () => void) => listeners.add(fn),
        removeEventListener: (_: string, fn: () => void) => listeners.delete(fn),
    };
    vi.stubGlobal("document", doc);
    const noop = () => {};
    storageCalls = [];
    const recordingStorage = new Proxy(
        {},
        {
            get: (_t, name) => {
                storageCalls.push(String(name));
                return () => null;
            },
        }
    );
    vi.stubGlobal("window", { localStorage: recordingStorage, addEventListener: noop, removeEventListener: noop });
    vi.stubGlobal("getComputedStyle", (el: FakeEl) => ({
        getPropertyValue: () => "",
        position: el?.style?.position || "static",
    }));
    vi.stubGlobal("MutationObserver", FakeObserver);
    notes = [];
    revoked = [];
    store = new SidebarSnapshotStore({
        backend: memoryBackend(),
        channel: { post: (n) => notes.push(n), listen: () => () => {} },
        createUrl: (blob) => "blob:" + (blob as any).tag,
        revokeUrl: (url) => revoked.push(url),
        later: () => {},
        visible: () => doc.visibilityState === "visible",
        onVisible: () => () => {},
    });
    setSnapshotStore(store);
});

afterEach(() => {
    stop?.();
    stop = null;
    setSnapshotStore(null);
    vi.useRealTimers();
    vi.unstubAllGlobals();
});

function start() {
    stop = startSidebarCapture(Ws, {
        viewport: () => viewport as any,
        rows: () => content as any,
        atRest: () => {
            restAsked++;
            return atRest;
        },
    });
}

describe("the side panel capture of a view on screen", () => {
    it("is taken once its rows settled", async () => {
        start();
        await vi.advanceTimersByTimeAsync(SnapshotSettleMs - 1);
        expect(api.shots).toHaveLength(0);
        await vi.advanceTimersByTimeAsync(1);
        expect(api.shots).toEqual([{ x: 8, y: 80, width: 256, height: 900 }]);
        expect(readSnapshot(Ws)?.url).toBe("blob:rows2");
        expect(sidebarCaptureCurrent(Ws, 256, 900)).toBe(true);
    });

    it("is refreshed when its rows change, within the throttle", async () => {
        start();
        await vi.advanceTimersByTimeAsync(SnapshotSettleMs);
        expect(api.shots).toHaveLength(1);
        await vi.advanceTimersByTimeAsync(1000);
        api.rows = 3;
        content.appendChild(new FakeEl());
        const changedAt = Date.now();
        expect(sidebarCaptureCurrent(Ws, 256, 900)).toBe(false);
        await vi.advanceTimersByTimeAsync(SnapshotMinGapMs + SnapshotSettleMs);
        expect(api.shots).toHaveLength(2);
        const snap = readSnapshot(Ws);
        expect(snap.url).toBe("blob:rows3");
        expect(snap.at - changedAt).toBeLessThanOrEqual(SnapshotMinGapMs + SnapshotSettleMs);
        expect(sidebarCaptureCurrent(Ws, 256, 900)).toBe(true);
    });

    it("never takes more than one capture per throttle, however often the rows change", async () => {
        start();
        for (let i = 0; i < 40; i++) {
            row.touch();
            await vi.advanceTimersByTimeAsync(250);
        }
        await vi.advanceTimersByTimeAsync(SnapshotMinGapMs + SnapshotSettleMs);
        expect(api.shots.length).toBeLessThanOrEqual(Math.ceil((40 * 250) / SnapshotMinGapMs) + 1);
        expect(sidebarCaptureCurrent(Ws, 256, 900)).toBe(true);
    });

    it("is not taken while something covers the sidebar, and stays behind until it is", async () => {
        atRest = false;
        start();
        await vi.advanceTimersByTimeAsync(SnapshotMinGapMs);
        expect(api.shots).toHaveLength(0);
        expect(sidebarCaptureCurrent(Ws, 256, 900)).toBe(false);
        atRest = true;
        await vi.advanceTimersByTimeAsync(SnapshotSettleMs);
        expect(api.shots).toHaveLength(1);
    });

    it("ignores a neighbour's new capture in its ghost: no capture loop between views", async () => {
        start();
        await vi.advanceTimersByTimeAsync(SnapshotSettleMs);
        expect(api.shots).toHaveLength(1);
        for (let i = 0; i < 5; i++) {
            ghost.touch();
            ghost.appendChild(new FakeEl());
            await vi.advanceTimersByTimeAsync(SnapshotMinGapMs + SnapshotSettleMs);
        }
        expect(api.shots).toHaveLength(1);
        expect(sidebarCaptureCurrent(Ws, 256, 900)).toBe(true);
    });

    it("counts a restart of the capture (a reinit in the same page) as freshly drawn rows", async () => {
        start();
        await vi.advanceTimersByTimeAsync(SnapshotSettleMs);
        expect(sidebarCaptureCurrent(Ws, 256, 900)).toBe(true);
        stop();
        vi.advanceTimersByTime(10);
        start();
        expect(sidebarCaptureCurrent(Ws, 256, 900)).toBe(false);
    });

    it("stops asking once it is current: no timer runs while nothing changes", async () => {
        start();
        await vi.advanceTimersByTimeAsync(SnapshotSettleMs);
        expect(vi.getTimerCount()).toBe(0);
        await vi.advanceTimersByTimeAsync(10 * SnapshotMinGapMs);
        expect(api.shots).toHaveLength(1);
    });

    it("writes nothing to localStorage, and announces the new capture to the other views once it is saved (#2843)", async () => {
        start();
        await vi.advanceTimersByTimeAsync(SnapshotSettleMs);
        await store.idle();
        expect(storageCalls).toEqual([]);
        expect(notes).toEqual([{ id: Ws, at: readSnapshot(Ws).at }]);
    });
});

describe("a hidden view captures at most once in 5 s (#2438, #2843)", () => {
    it("takes its capture once its rows settled, as a view on screen does", async () => {
        setVisibility("hidden");
        start();
        await vi.advanceTimersByTimeAsync(SnapshotSettleMs - 1);
        expect(api.shots).toHaveLength(0);
        await vi.advanceTimersByTimeAsync(1);
        expect(api.shots).toEqual([{ x: 8, y: 80, width: 256, height: 900 }]);
        expect(readSnapshot(Ws)?.url).toBe("blob:rows2");
        expect(sidebarCaptureCurrent(Ws, 256, 900)).toBe(true);
    });

    it("follows its rows, never twice within the throttle, however they change", async () => {
        setVisibility("hidden");
        start();
        // An agent of the hidden workspace changes a row every second for half a minute.
        for (let i = 0; i < 30; i++) {
            api.rows = 3 + i;
            row.touch();
            await vi.advanceTimersByTimeAsync(1000);
        }
        await vi.advanceTimersByTimeAsync(SnapshotMinGapMs + SnapshotSettleMs);
        expect(api.times.length).toBeGreaterThanOrEqual(4);
        for (let i = 1; i < api.times.length; i++) {
            expect(api.times[i] - api.times[i - 1]).toBeGreaterThanOrEqual(SnapshotMinGapMs);
        }
        expect(api.times.length).toBeLessThanOrEqual(Math.ceil(30000 / SnapshotMinGapMs) + 1);
        expect(sidebarCaptureCurrent(Ws, 256, 900)).toBe(true);
    });

    it("keeps its capture current for the neighbours that slide it in: a change while hidden is captured and announced", async () => {
        start();
        await vi.advanceTimersByTimeAsync(SnapshotSettleMs + 10);
        setVisibility("hidden");
        api.rows = 3;
        row.touch();
        expect(sidebarCaptureCurrent(Ws, 256, 900)).toBe(false);
        await vi.advanceTimersByTimeAsync(SnapshotMinGapMs + SnapshotSettleMs);
        await pageIdle();
        await store.idle();
        expect(api.shots).toHaveLength(2);
        expect(readSnapshot(Ws)?.url).toBe("blob:rows3");
        expect(sidebarCaptureCurrent(Ws, 256, 900)).toBe(true);
        expect(notes.map((n) => n.id)).toEqual([Ws, Ws]);
    });

    it("asks no more than once in the throttle while something covers its sidebar, where a view on screen asks every 700 ms", async () => {
        atRest = false;
        setVisibility("hidden");
        start();
        await vi.advanceTimersByTimeAsync(30000);
        const hiddenAsks = restAsked;
        expect(hiddenAsks).toBeLessThanOrEqual(Math.ceil(30000 / SnapshotMinGapMs));
        expect(api.shots).toHaveLength(0);
        stop();
        restAsked = 0;
        setVisibility("visible");
        start();
        await vi.advanceTimersByTimeAsync(30000);
        expect(restAsked).toBe(Math.floor(30000 / SnapshotSettleMs));
        expect(restAsked).toBeGreaterThan(hiddenAsks * 5);
    });

    it("is asked at the pace of a view on screen again once it is shown", async () => {
        atRest = false;
        setVisibility("hidden");
        start();
        await vi.advanceTimersByTimeAsync(SnapshotMinGapMs * 2);
        expect(api.shots).toHaveLength(0);
        atRest = true;
        setVisibility("visible");
        await vi.advanceTimersByTimeAsync(SnapshotSettleMs);
        expect(api.shots).toHaveLength(1);
    });

    it("takes no capture on a flush: a view that is not shown is not about to be left", async () => {
        setVisibility("hidden");
        start();
        await vi.advanceTimersByTimeAsync(SnapshotSettleMs);
        expect(api.shots).toHaveLength(1);
        await vi.advanceTimersByTimeAsync(10);
        row.touch();
        flushSidebarCapture(Ws);
        await vi.advanceTimersByTimeAsync(0);
        await pageIdle();
        expect(api.shots).toHaveLength(1);
        await vi.advanceTimersByTimeAsync(SnapshotMinGapMs + SnapshotSettleMs);
        expect(api.shots).toHaveLength(2);
    });

    it("starts nothing while its capture is under way, however its rows change", async () => {
        let release: () => void;
        api.held = new Promise<void>((resolve) => (release = resolve));
        setVisibility("hidden");
        start();
        await vi.advanceTimersByTimeAsync(SnapshotSettleMs);
        expect(api.shots).toHaveLength(1);
        for (let i = 0; i < 30; i++) {
            row.touch();
            await vi.advanceTimersByTimeAsync(1000);
        }
        expect(api.shots).toHaveLength(1);
        expect(api.maxActive).toBe(1);
        api.held = null;
        release();
        await vi.advanceTimersByTimeAsync(SnapshotMinGapMs + SnapshotSettleMs);
        await pageIdle();
        expect(api.shots).toHaveLength(2);
        expect(api.maxActive).toBe(1);
        expect(sidebarCaptureCurrent(Ws, 256, 900)).toBe(true);
    });

    it("goes on after it was shown, and after it was hidden again, without a second capture at once", async () => {
        start();
        await vi.advanceTimersByTimeAsync(SnapshotSettleMs);
        setVisibility("hidden");
        await vi.advanceTimersByTimeAsync(SnapshotMinGapMs);
        setVisibility("visible");
        await vi.advanceTimersByTimeAsync(SnapshotSettleMs);
        // Shown again: one refresh, whether or not its rows changed.
        expect(api.shots).toHaveLength(2);
        for (let i = 1; i < api.times.length; i++) {
            expect(api.times[i] - api.times[i - 1]).toBeGreaterThanOrEqual(SnapshotMinGapMs);
        }
        expect(api.maxActive).toBe(1);
    });
});

describe("a view about to be left brings its capture up to date (#2843)", () => {
    it("takes the capture it is behind on at once, without waiting for the throttle", async () => {
        start();
        await vi.advanceTimersByTimeAsync(SnapshotSettleMs);
        expect(api.shots).toHaveLength(1);
        // Rows change a second later: the capture is behind and the throttle would hold the next one for seconds.
        await vi.advanceTimersByTimeAsync(1000);
        api.rows = 3;
        row.touch();
        expect(sidebarCaptureCurrent(Ws, 256, 900)).toBe(false);
        flushSidebarCapture(Ws);
        await vi.advanceTimersByTimeAsync(0);
        await pageIdle();
        expect(api.shots).toHaveLength(2);
        expect(readSnapshot(Ws)?.url).toBe("blob:rows3");
        expect(sidebarCaptureCurrent(Ws, 256, 900)).toBe(true);
    });

    it("does nothing when the capture is current", async () => {
        start();
        await vi.advanceTimersByTimeAsync(SnapshotSettleMs);
        flushSidebarCapture(Ws);
        await vi.advanceTimersByTimeAsync(SnapshotMinGapMs);
        expect(api.shots).toHaveLength(1);
    });

    it("does nothing for another workspace, or once the view stopped", async () => {
        start();
        await vi.advanceTimersByTimeAsync(SnapshotSettleMs);
        row.touch();
        flushSidebarCapture("another-workspace");
        stop();
        stop = null;
        flushSidebarCapture(Ws);
        await vi.advanceTimersByTimeAsync(SnapshotMinGapMs);
        expect(api.shots).toHaveLength(1);
    });

    it("waits for the rest when something covers the sidebar, then takes it", async () => {
        start();
        await vi.advanceTimersByTimeAsync(SnapshotSettleMs);
        await vi.advanceTimersByTimeAsync(1000);
        row.touch();
        atRest = false;
        flushSidebarCapture(Ws);
        await vi.advanceTimersByTimeAsync(SnapshotMinGapMs);
        expect(api.shots).toHaveLength(1);
        atRest = true;
        await vi.advanceTimersByTimeAsync(SnapshotSettleMs);
        expect(api.shots).toHaveLength(2);
    });

    it("never runs two captures at once", async () => {
        let release: () => void;
        api.held = new Promise<void>((resolve) => (release = resolve));
        start();
        await vi.advanceTimersByTimeAsync(SnapshotSettleMs);
        expect(api.shots).toHaveLength(1);
        await vi.advanceTimersByTimeAsync(10);
        row.touch();
        flushSidebarCapture(Ws);
        await vi.advanceTimersByTimeAsync(0);
        expect(api.shots).toHaveLength(1);
        api.held = null;
        release();
        await vi.advanceTimersByTimeAsync(SnapshotMinGapMs + SnapshotSettleMs);
        await pageIdle();
        expect(api.shots).toHaveLength(2);
        expect(api.maxActive).toBe(1);
        expect(sidebarCaptureCurrent(Ws, 256, 900)).toBe(true);
    });
});

describe("a switch landing on the side panel (#2438)", () => {
    it("changes nothing when the capture it slid in is current", async () => {
        start();
        await vi.advanceTimersByTimeAsync(SnapshotSettleMs);
        expect(landSidebar(viewport as any, content as any, Ws)).toBe("current");
        expect(content.children).toEqual([row]);
        expect(content.animations).toHaveLength(0);
    });

    it("cross-fades from a capture older than the rows, inside the rows' page so it moves with the slide", async () => {
        start();
        await vi.advanceTimersByTimeAsync(SnapshotSettleMs + 10);
        // A row changed after the last capture, and the switch lands before the next one ran.
        api.rows = 3;
        row.touch();
        content.scrollTop = 40;
        content.offsetTop = 6;
        expect(landSidebar(viewport as any, content as any, Ws)).toBe("picture");
        const img = content.querySelector("." + LandingPictureClass);
        expect(img.parent).toBe(content);
        expect(viewport.children.includes(img)).toBe(false);
        expect([img.style.top, img.style.left, img.style.width]).toEqual(["34px", "0px", "256px"]);
        expect(content.style.position).toBe("relative");
        expect(img.src).toBe("blob:rows2");
        expect(img.style.pointerEvents).toBe("none");
        expect(img.animations[0].frames).toEqual([{ opacity: 1 }, { opacity: 0 }]);
        img.animations[0].onfinish();
        expect(content.querySelector("." + LandingPictureClass)).toBeNull();
        expect(content.style.position || "").toBe("");
    });

    it("never counts its own picture as a change of the rows", async () => {
        start();
        await vi.advanceTimersByTimeAsync(SnapshotSettleMs + 10);
        row.touch();
        landSidebar(viewport as any, content as any, Ws);
        await vi.advanceTimersByTimeAsync(SnapshotMinGapMs + SnapshotSettleMs);
        // The picture is still on (its fade never ended): no capture of it.
        expect(api.shots).toHaveLength(1);
        content.querySelector("." + LandingPictureClass).animations[0].onfinish();
        await vi.advanceTimersByTimeAsync(SnapshotSettleMs);
        expect(api.shots).toHaveLength(2);
        expect(sidebarCaptureCurrent(Ws, 256, 900)).toBe(true);
    });

    it("drops the picture when the view leaves the screen in the middle of its fade", async () => {
        start();
        await vi.advanceTimersByTimeAsync(SnapshotSettleMs + 10);
        row.touch();
        setVisibility("visible");
        landSidebar(viewport as any, content as any, Ws);
        expect(content.querySelector("." + LandingPictureClass)).not.toBeNull();
        setVisibility("hidden");
        expect(content.querySelector("." + LandingPictureClass)).toBeNull();
        expect(content.style.position || "").toBe("");
    });

    it("fades the real side panel in when no capture fits, never showing a loader", () => {
        store.publish(Ws, Object.assign(new Blob(["png"]), { tag: "old" }), 300, 900, 1);
        expect(landSidebar(viewport as any, content as any, Ws)).toBe("fade");
        expect(content.animations[0].frames).toEqual([{ opacity: 0 }, { opacity: 1 }]);
        expect(content.children).toEqual([row]);
    });

    it("starts from the capture an earlier view of the workspace kept, until it captures its own", async () => {
        // Written by a view that is gone: the database holds it, this view's cache does not.
        await store.deps.backend.put(Ws, {
            bytes: new Uint8Array([1, 2, 3]).buffer,
            mime: "image/png",
            width: 256,
            height: 900,
            at: 1,
        });
        // The fake page names a blob by its tag; one the store builds from a record has none.
        store.deps.createUrl = () => "blob:kept";
        atRest = false;
        start();
        await vi.advanceTimersByTimeAsync(0);
        await pageIdle();
        expect(readSnapshot(Ws)?.url).toBe("blob:kept");
        expect(landSidebar(viewport as any, content as any, Ws)).toBe("picture");
    });
});

// What the page does in the real event loop meanwhile (a blob's bytes, a module's load) is not a timer of the fake clock.
async function pageIdle() {
    for (let i = 0; i < 5; i++) {
        await new Promise<void>((resolve) => setImmediate(resolve));
    }
}
