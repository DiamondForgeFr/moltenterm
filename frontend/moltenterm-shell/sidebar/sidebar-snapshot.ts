// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The neighbour's exact sidebar for the workspace swipe (FR-SHELL-082, DS-SHELL-130, #1261). Each workspace lives in
// its own tab view, so the view on screen cannot draw another workspace's sidebar: its likeness (sidebar-ghost.tsx)
// differed from the real one (another header height, other rows), and the swipe jumped when the real view replaced
// it. Each view now captures its own sidebar's page at rest (the Electron API's captureBitmap, of its own view) and
// shares it through sidebar-snapshot-store.ts, which every view of the app reads. The swipe slides that capture in and
// lands on it; the view that appears shows the same pixels.
//
// A hidden view keeps capturing after each change (#2438: a hidden workspace's agents and statuses change, and the
// switch to it slides in this capture), but at most once every 5 s and at that pace even while its sidebar is covered
// (#2843): a view on screen retries every 700 ms until it can, a hidden one every 5 s. One whose capture is still
// behind fades its sidebar in on landing. A view takes the capture it is behind on just before it is left
// (flushSidebarCapture: the pointer rests on a workspace's dot, a switch is asked), so the capture the neighbours show
// is as current as the view was when it went. Only one capture runs at a time in a view. Electron main only reads the
// pixels back, which is about 19 ms of its thread less than encoding them as a PNG; the page takes the window's
// material out of them and encodes them in its idle time (sidebar-material.ts).

import { getApi } from "@/app/store/global";
import { useEffect, useState } from "react";
import { getSnapshotStore, type SidebarSnapshot } from "./sidebar-snapshot-store";

export type { SidebarSnapshot } from "./sidebar-snapshot-store";

// A view captures once its sidebar stayed still this long, and at most this often (a sidebar that keeps changing,
// an agent's status for one, costs a capture every few seconds, not one per change).
export const SnapshotSettleMs = 700;
export const SnapshotMinGapMs = 5000;

// A capture fits the neighbour's slot only when the sidebar has the same size: a window resized since shows the
// likeness instead of a stretched picture.
export function snapshotFits(snap: SidebarSnapshot, width: number, height: number): boolean {
    return snap != null && Math.abs(snap.width - width) <= 1 && Math.abs(snap.height - height) <= 1;
}

export function readSnapshot(workspaceId: string): SidebarSnapshot {
    return getSnapshotStore().read(workspaceId);
}

export function pruneSnapshots(workspaceIds: readonly string[]) {
    void getSnapshotStore().prune(workspaceIds);
}

// The capture of a workspace's sidebar, kept up to date as other views write it.
export function useSidebarSnapshot(workspaceId: string): SidebarSnapshot {
    const [snap, setSnap] = useState<SidebarSnapshot>(() => readSnapshot(workspaceId));
    useEffect(() => {
        setSnap(readSnapshot(workspaceId));
        if (!workspaceId) {
            return;
        }
        return getSnapshotStore().watch(workspaceId, setSnap);
    }, [workspaceId]);
    return snap;
}

export type SidebarRestFacts = {
    hidden: boolean;
    // A page drawn in the sidebar's place: a pin's draft, a project page, the new-workspace page.
    pageOver: boolean;
    libraryOpen: boolean;
    swiping: boolean;
    animating: boolean;
};

// The capture is of the screen's pixels, not of the sidebar's DOM: the library, a fixed layer over the whole window,
// would be captured as this workspace's sidebar and slide in on every swipe toward it (#1392).
export function sidebarAtRest(f: SidebarRestFacts): boolean {
    return !f.hidden && !f.pageOver && !f.libraryOpen && !f.swiping && !f.animating;
}

export type SnapshotSource = {
    // The sidebar's page area, captured whole.
    viewport(): HTMLElement;
    // The rows' page inside it, whose changes ask for a capture: the neighbours' captures parked beside it (the ghosts)
    // are other views' rows, and a change of theirs is none of this view's (#2438). The viewport when absent.
    rows?(): HTMLElement;
    // The page shows the workspace at rest: no swipe, no slide, no other page over it, the sidebar on screen.
    atRest(): boolean;
};

// What this view knows of its own sidebar's capture (#2438): when its rows last changed, and when the capture it last
// wrote was taken. A view starts with its rows just drawn and no capture of its own.
type CaptureClock = { changedAt: number; capturedAt: number };
const clocks = new Map<string, CaptureClock>();

function clockOf(workspaceId: string): CaptureClock {
    let c = clocks.get(workspaceId);
    if (c == null) {
        c = { changedAt: Date.now(), capturedAt: 0 };
        clocks.set(workspaceId, c);
    }
    return c;
}

export function noteSidebarChanged(workspaceId: string, at: number = Date.now()) {
    clockOf(workspaceId).changedAt = at;
}

export function noteSidebarCaptured(workspaceId: string, takenAt: number) {
    clockOf(workspaceId).capturedAt = takenAt;
}

// The capture the switch slid in shows what the sidebar shows now: one that fits, taken after its last change.
export function sidebarCaptureCurrent(workspaceId: string, width: number, height: number): boolean {
    if (!snapshotFits(readSnapshot(workspaceId), width, height)) {
        return false;
    }
    const c = clockOf(workspaceId);
    return c.capturedAt > 0 && c.capturedAt >= c.changedAt;
}

export function resetSidebarClocks() {
    clocks.clear();
}

const FallbackLandMs = 120;

function landMs(): number {
    const v = getComputedStyle(document.documentElement).getPropertyValue("--mt-duration-fast").trim();
    const m = /^([\d.]+)(ms|s)$/.exec(v);
    if (m == null) {
        return FallbackLandMs;
    }
    return m[2] === "s" ? parseFloat(m[1]) * 1000 : parseFloat(m[1]);
}

function reducedMotion(): boolean {
    return (
        document.documentElement.classList.contains("prefers-reduced-motion") ||
        (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false)
    );
}

export const LandingPictureClass = "mt-sb-landing-picture";

// A switch landed on this view (#2438): the side panel the switch slid in was its capture. When that capture is not
// what the sidebar shows now (missing, of another size, older than its last change), the real sidebar comes in by a
// short fade, from the capture when one fits, so no row pops in. The picture lies inside the rows' page (content), so
// it moves with the arrival's slide; it goes as soon as the view leaves the screen, never to be captured. Returns how
// it came in.
export function landSidebar(
    viewport: HTMLElement,
    content: HTMLElement,
    workspaceId: string
): "current" | "picture" | "fade" | "none" {
    if (viewport == null || content == null || !workspaceId) {
        return "none";
    }
    const r = viewport.getBoundingClientRect();
    const width = Math.round(r.width);
    const height = Math.round(r.height);
    if (sidebarCaptureCurrent(workspaceId, width, height)) {
        return "current";
    }
    if (reducedMotion()) {
        return "none";
    }
    const ms = landMs();
    const snap = readSnapshot(workspaceId);
    if (snapshotFits(snap, width, height)) {
        const img = document.createElement("img");
        img.className = LandingPictureClass;
        img.src = snap.url;
        img.alt = "";
        img.setAttribute("aria-hidden", "true");
        img.draggable = false;
        // The capture's corner is the viewport's: placed in the content's own coordinates (layout offsets, which the
        // slide's transform does not change), scrolled as the content is.
        Object.assign(img.style, {
            position: "absolute",
            top: `${content.scrollTop - content.offsetTop}px`,
            left: `${content.scrollLeft - content.offsetLeft}px`,
            width: `${snap.width}px`,
            height: `${snap.height}px`,
            maxWidth: "none",
            pointerEvents: "none",
            zIndex: "5",
        });
        const position = content.style.position;
        if (getComputedStyle(content).position === "static") {
            content.style.position = "relative";
        }
        content.appendChild(img);
        const done = () => {
            document.removeEventListener("visibilitychange", onHidden);
            img.remove();
            content.style.position = position;
        };
        const onHidden = () => {
            if (document.visibilityState === "hidden") {
                done();
            }
        };
        document.addEventListener("visibilitychange", onHidden);
        if (img.animate == null) {
            done();
            return "picture";
        }
        img.style.opacity = "0";
        const a = img.animate([{ opacity: 1 }, { opacity: 0 }], { duration: ms, easing: "linear" });
        a.onfinish = done;
        a.oncancel = done;
        return "picture";
    }
    content.animate?.([{ opacity: 0 }, { opacity: 1 }], { duration: ms, easing: "linear" });
    return "fade";
}

function isLandingPicture(n: Node): boolean {
    return (n as Element)?.classList?.contains(LandingPictureClass) ?? false;
}

// A change of the rows: the landing picture coming and going is none.
function rowsChanged(records: MutationRecord[]): boolean {
    return records.some(
        (r) =>
            !isLandingPicture(r.target) &&
            !(
                r.type === "childList" &&
                [...Array.from(r.addedNodes), ...Array.from(r.removedNodes)].every(isLandingPicture)
            )
    );
}

// Captures this view's sidebar once it stays still, after each change, also while the view is hidden (#2438). A change
// of restKey (something drawn over the sidebar outside it, like the library) asks for a capture too: what covered it
// is gone.
export function useSidebarCapture(workspaceId: string, source: SnapshotSource, restKey?: unknown) {
    useEffect(() => startSidebarCapture(workspaceId, source), [workspaceId, source, restKey]);
}

// The loops of the views that capture, by workspace, for flushSidebarCapture.
const flushers = new Map<string, () => void>();

// The view of this workspace is about to be left (the pointer rests on another workspace's dot, a switch is asked): it
// takes the capture it is behind on now, without waiting for the throttle, while it is still the view on screen.
// Nothing happens when its capture is current, when something covers its sidebar or when it is not on screen (a view
// that is not on screen is not about to be left).
export function flushSidebarCapture(workspaceId: string) {
    flushers.get(workspaceId)?.();
}

// settle: after a change, once the rows stayed still. refresh: the view was shown again, or resized, whether or not
// its rows changed. leave: just before the view is left.
type CaptureWhy = "settle" | "refresh" | "leave";

// The capture's loop, apart from React. Returns its stop.
export function startSidebarCapture(workspaceId: string, source: SnapshotSource): () => void {
    const viewport = source.viewport();
    if (!workspaceId || viewport == null || getApi()?.captureBitmap == null) {
        return undefined;
    }
    const store = getSnapshotStore();
    let timer: ReturnType<typeof setTimeout> = null;
    let lastAt = 0;
    let alive = true;
    let inFlight = false;
    const shown = () => document.visibilityState === "visible";
    // How long a capture that cannot run yet (a capture under way, something over the sidebar) waits to be asked again:
    // a hidden view asks once in the throttle, so it never captures more than once in it nor wakes more often.
    const pause = () => (shown() ? SnapshotSettleMs : SnapshotMinGapMs);
    const behind = () => {
        const c = clockOf(workspaceId);
        return c.capturedAt < c.changedAt;
    };
    // A landing's picture over the rows is no picture of them (a view hidden in the middle of its fade).
    const covered = () => viewport.querySelector("." + LandingPictureClass) != null;
    const capture = async (why: CaptureWhy) => {
        timer = null;
        if (!alive || (why !== "refresh" && !behind())) {
            return;
        }
        const wait = why === "leave" ? 0 : lastAt + SnapshotMinGapMs - Date.now();
        if (inFlight || wait > 0 || !source.atRest() || covered()) {
            // Waiting only makes sense for a capture that is behind: a refresh of a current one is let go.
            if (behind()) {
                schedule(Math.max(wait, pause()));
            }
            return;
        }
        const r = viewport.getBoundingClientRect();
        if (r.width < 1 || r.height < 1) {
            return;
        }
        const takenAt = Date.now();
        lastAt = takenAt;
        const rect = {
            x: Math.round(r.left),
            y: Math.round(r.top),
            width: Math.round(r.width),
            height: Math.round(r.height),
        };
        inFlight = true;
        try {
            const bitmap = await getApi().captureBitmap(rect);
            if (!bitmap) {
                return;
            }
            // The window's material goes out of the capture and the pixels are encoded (#2407, #2843,
            // sidebar-material.ts, loaded only here).
            const blob = await (await import("./sidebar-material")).snapshotBlob(bitmap, viewport);
            // The page moved while the capture ran: it may show a half-slid frame, so it waits for the next rest.
            if (!alive || !source.atRest() || covered()) {
                return;
            }
            if (store.publish(workspaceId, blob, rect.width, rect.height, Date.now())) {
                noteSidebarCaptured(workspaceId, takenAt);
            }
        } catch {
            // The likeness stays.
        } finally {
            inFlight = false;
        }
    };
    const schedule = (ms = SnapshotSettleMs, why: CaptureWhy = "settle") => {
        clearTimeout(timer);
        timer = setTimeout(() => void capture(why), ms);
    };
    const flush = () => {
        if (alive && !inFlight && shown() && behind()) {
            schedule(0, "leave");
        }
    };
    flushers.set(workspaceId, flush);
    // The rows were just drawn (a view's first render, or a reinit in the same page): a capture from before is behind.
    noteSidebarChanged(workspaceId);
    // What an earlier view of this workspace kept is what a landing here fades from, until this view captures its own.
    if (store.read(workspaceId) == null) {
        void store.load(workspaceId);
    }
    const observer = new MutationObserver((records) => {
        if (!rowsChanged(records)) {
            return;
        }
        noteSidebarChanged(workspaceId);
        schedule();
    });
    observer.observe(source.rows?.() ?? viewport, {
        subtree: true,
        childList: true,
        attributes: true,
        characterData: true,
    });
    const onVisibility = () => {
        if (shown()) {
            schedule(SnapshotSettleMs, "refresh");
        }
    };
    const onResize = () => {
        noteSidebarChanged(workspaceId);
        schedule();
    };
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("resize", onResize);
    schedule();
    return () => {
        alive = false;
        clearTimeout(timer);
        observer.disconnect();
        document.removeEventListener("visibilitychange", onVisibility);
        window.removeEventListener("resize", onResize);
        if (flushers.get(workspaceId) === flush) {
            flushers.delete(workspaceId);
        }
    };
}
