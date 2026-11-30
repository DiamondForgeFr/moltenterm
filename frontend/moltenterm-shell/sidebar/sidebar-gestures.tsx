// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The sidebar's gestures: its width grip, the swipe from one workspace to the next (FR-SHELL-082), the layout a
// view remembers and the slide of the sidebar's page.

import { globalStore } from "@/app/store/global";
import { cn } from "@/util/util";
import { useEffect, useMemo, useRef, useState } from "react";
import { useT } from "../i18n/i18n";
import { motionMs, prefersReducedMotion } from "../molten-motion";
import { clearLeave, leaveProgress, prepareLeave, switchLayoutOn } from "../switch-layout/layout-frames";
import { WorkspaceRailEntry } from "../workspace-rail-model";
import { startCreateWorkspace } from "./sidebar-footer-buttons";
import { SidebarGlyph } from "./sidebar-icons";
import { SidebarDefaultWidth, SidebarMaxWidth, SidebarMinWidth } from "./sidebar-model";
import { SidebarModel } from "./sidebar-store";
import { SidebarSwipeController } from "./sidebar-swipe-view";
import { setAutoSwitcher, switchFromSidebar } from "./sidebar-switch";
import type { SidebarWorkspaces } from "./sidebar-workspaces";
import { ViewPins } from "./view-pins-store";

export function WidthGrip({ width }: { width: number }) {
    const t = useT();
    const model = SidebarModel.getInstance();
    const [on, setOn] = useState(false);
    const startRef = useRef<{ x: number; width: number }>(null);
    return (
        <div
            role="separator"
            aria-orientation="vertical"
            aria-label={t("sidebar.grip")}
            aria-valuemin={SidebarMinWidth}
            aria-valuemax={SidebarMaxWidth}
            aria-valuenow={width}
            tabIndex={0}
            data-tip={t("sidebar.gripTitle", { width: SidebarDefaultWidth })}
            data-testid="sidebar-grip"
            className={cn("mt-sb-grip", on && "is-on")}
            onPointerDown={(e) => {
                if (e.button !== 0) {
                    return;
                }
                e.preventDefault();
                e.currentTarget.setPointerCapture(e.pointerId);
                startRef.current = { x: e.clientX, width };
                setOn(true);
            }}
            onPointerMove={(e) => {
                const start = startRef.current;
                if (start == null) {
                    return;
                }
                model.dragWidth(start.width + e.clientX - start.x);
            }}
            onPointerUp={(e) => {
                const start = startRef.current;
                startRef.current = null;
                setOn(false);
                if (start == null || e.clientX === start.x) {
                    return;
                }
                model.commitWidth(start.width + e.clientX - start.x);
            }}
            onPointerCancel={() => {
                startRef.current = null;
                setOn(false);
                model.commitWidth(width);
            }}
            onDoubleClick={() => model.resetWidth()}
            onKeyDown={(e) => {
                const step = e.key === "ArrowLeft" ? -8 : e.key === "ArrowRight" ? 8 : 0;
                if (step === 0) {
                    return;
                }
                e.preventDefault();
                model.commitWidth(width + step);
            }}
        />
    );
}

// The layers the swipe moves (DS-SHELL-130), held by ref so a gesture never renders React.
export type SwipeRefs = {
    aside: React.RefObject<HTMLElement>;
    content: React.RefObject<HTMLDivElement>;
    ghostPrev: React.RefObject<HTMLDivElement>;
    ghostNext: React.RefObject<HTMLDivElement>;
    pullLeft: React.RefObject<HTMLDivElement>;
    pullRight: React.RefObject<HTMLDivElement>;
    shadowLeft: React.RefObject<HTMLDivElement>;
    shadowRight: React.RefObject<HTMLDivElement>;
};

// The new-workspace page left by a swipe already stands in place: it does not slide in again.
let skipNextPageSlide = false;

// The pull indicator at mid-height on its side: its glyph inside a ring that fills with the pull (two halves turned
// by transform only).
export function PullBadge({ side, pullRef }: { side: -1 | 1; pullRef: React.RefObject<HTMLDivElement> }) {
    return (
        <div
            ref={pullRef}
            className={cn("mt-sb-pull", side < 0 ? "is-left" : "is-right")}
            aria-hidden
            data-testid={side < 0 ? "sidebar-pull-left" : "sidebar-pull-right"}
        >
            <span className="mt-sb-ring">
                <span className="mt-sb-ring-half is-r">
                    <i />
                </span>
                <span className="mt-sb-ring-half is-l">
                    <i />
                </span>
            </span>
            <SidebarGlyph name={side < 0 ? "lib" : "plus"} size={18} />
        </div>
    );
}

// A horizontal swipe on the sidebar moves to the previous or next workspace; past either end it pulls, and a long
// enough pull opens the library (left) or the new-workspace page (right) (FR-SHELL-082). The listener is not passive:
// the sidebar takes the horizontal gesture from the page behind.
export function useSidebarSwipe(refs: SwipeRefs, workspaces: SidebarWorkspaces): SidebarSwipeController {
    const latest = useRef(workspaces);
    latest.current = workspaces;
    const controller = useMemo(() => {
        const model = SidebarModel.getInstance();
        return new SidebarSwipeController(
            {
                page: () => refs.content.current,
                ghost: (side) => (side < 0 ? refs.ghostPrev : refs.ghostNext).current,
                leave: {
                    enabled: () => switchLayoutOn(),
                    prepare: (id) => prepareLeave(id),
                    progress: leaveProgress,
                    clear: clearLeave,
                },
                pull: (side) => (side < 0 ? refs.pullLeft : refs.pullRight).current,
                shadow: (side) => (side < 0 ? refs.shadowLeft : refs.shadowRight).current,
                library: () => document.querySelector<HTMLElement>(".mt-lib"),
                aside: () => refs.aside.current,
                position: () => {
                    const entries = latest.current.entries;
                    return {
                        ids: entries.map((w) => w.id),
                        activeId: entries.find((w) => w.active)?.id,
                        creating: globalStore.get(model.createDraftAtom) != null,
                        otherPage:
                            globalStore.get(ViewPins.getInstance().draftAtom) != null ||
                            globalStore.get(model.projectPageAtom) != null,
                    };
                },
                reduced: () => prefersReducedMotion(),
            },
            {
                switchTo: (id, side, swipe) => switchFromSidebar(id, side, swipe),
                openLibrary: () => model.openLibrary(),
                closeLibrary: () => model.closeLibrary(),
                startCreate: () => startCreateWorkspace(latest.current),
                leaveCreate: () => {
                    skipNextPageSlide = true;
                    model.cancelCreate();
                },
            }
        );
    }, [refs]);
    useEffect(() => {
        const aside = refs.aside.current;
        aside?.addEventListener("wheel", controller.onAsideWheel, { passive: false });
        window.addEventListener("wheel", controller.onWindowWheel, { passive: true });
        const onVisibility = () => {
            if (document.visibilityState === "hidden") {
                controller.reset();
            }
        };
        document.addEventListener("visibilitychange", onVisibility);
        setAutoSwitcher(controller);
        return () => {
            setAutoSwitcher(null);
            aside?.removeEventListener("wheel", controller.onAsideWheel);
            window.removeEventListener("wheel", controller.onWindowWheel);
            document.removeEventListener("visibilitychange", onVisibility);
            controller.reset();
        };
    }, [controller, refs]);
    return controller;
}

// The neighbours a swipe brings in: the workspaces on each side, or, from the new-workspace page, its own workspace on
// the left. Mounted once the sidebar is idle, so the first paint does not draw them.
export function useSwipeNeighbours(
    workspaces: SidebarWorkspaces,
    creating: boolean
): { prev: WorkspaceRailEntry; next: WorkspaceRailEntry } {
    const [ready, setReady] = useState(false);
    useEffect(() => {
        const idle = window.requestIdleCallback ?? ((fn: () => void) => setTimeout(fn, 200));
        const cancel = window.cancelIdleCallback ?? clearTimeout;
        const handle = idle(() => setReady(true));
        return () => cancel(handle as any);
    }, []);
    if (!ready) {
        return { prev: null, next: null };
    }
    const entries = workspaces.entries;
    const at = entries.findIndex((w) => w.active);
    if (creating) {
        return { prev: entries[at] ?? null, next: null };
    }
    return { prev: at > 0 ? entries[at - 1] : null, next: at >= 0 ? (entries[at + 1] ?? null) : null };
}

// The remembered layout of the view on screen (#2407), kept up to date by a module loaded once the sidebar is idle:
// the first paint does not carry it.
export function useRememberLayout(workspaceId: string, tabId: string) {
    useEffect(() => {
        if (!workspaceId || !tabId) {
            return;
        }
        let stop: () => void = null;
        let alive = true;
        const idle = window.requestIdleCallback ?? ((fn: () => void) => setTimeout(fn, 200));
        const cancel = window.cancelIdleCallback ?? clearTimeout;
        const handle = idle(() => {
            import("../switch-layout/layout-recorder")
                .then((m) => {
                    if (alive) {
                        stop = m.startRememberLayout(workspaceId, tabId);
                    }
                })
                .catch((): void => null);
        });
        return () => {
            alive = false;
            cancel(handle as any);
            stop?.();
        };
    }, [workspaceId, tabId]);
}

// The sidebar's page slides when the new-workspace page opens (from the right) or closes (back from the left).
export function usePageSlide(contentRef: React.RefObject<HTMLDivElement>, creating: boolean) {
    const firstRef = useRef(true);
    useEffect(() => {
        if (firstRef.current) {
            firstRef.current = false;
            return;
        }
        const el = contentRef.current;
        if (skipNextPageSlide) {
            skipNextPageSlide = false;
            return;
        }
        if (el?.animate == null) {
            return;
        }
        const direction = creating ? 1 : -1;
        const frames = prefersReducedMotion()
            ? [{ opacity: 0 }, { opacity: 1 }]
            : [
                  { transform: `translateX(${direction * 100}%)`, opacity: 0.2 },
                  { transform: "translateX(0)", opacity: 1 },
              ];
        el.animate(frames, { duration: motionMs(), easing: "cubic-bezier(0.2, 0, 0, 1)" });
    }, [creating, contentRef]);
}
