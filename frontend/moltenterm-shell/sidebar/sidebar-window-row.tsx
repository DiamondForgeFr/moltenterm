// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The window row at the top of the sidebar: the app menu, the sidebar toggle, the room for the system window
// buttons and the stand-ins that draw them while the sidebar is hidden.

import { atoms, getApi, getSettingsKeyAtom } from "@/app/store/global";
import { isMacOS, isMacOSTahoeOrLater } from "@/util/platformutil";
import { cn } from "@/util/util";
import { useAtomValue } from "jotai";
import { useEffect, useState } from "react";
import { ActivityIcon } from "../activity/activity-icon";
import { BrokkAvatarSlot } from "../boss/brokk-avatar";
import { useT } from "../i18n/i18n";
import { formatShortcutById } from "../shortcuts/format";
import { MoltenButton } from "../suite/button";
import { SidebarGlyph } from "./sidebar-icons";
import { SidebarModel } from "./sidebar-store";
import {
    frameSizes,
    macButtonDiscs,
    MacButtonHeightPx,
    MacButtonsLeftPx,
    StandInOverlapMs,
    windowButtonsInPeek,
    windowButtonsVisible,
    WindowRowPx,
} from "./window-corner-model";

const MacTrafficLightsWidth = 74;

const MacTahoeTrafficLightsWidth = 80;

// The window's top edge to the top field's top edge, in window points (windowRowHeightPt draws the same in main).
export const WindowRowHeight = `max(${WindowRowPx}px, calc(${WindowRowPx}px * var(--zoomfactor-inv)))`;

// The window buttons' height in window points, in page pixels: the floating panel's window row (#1293).
export const PeekWindowRowHeight = `calc(${MacButtonHeightPx}px * var(--zoomfactor-inv))`;

const NoDrag = { WebkitAppRegion: "no-drag" } as React.CSSProperties;

export const Drag = { WebkitAppRegion: "drag" } as React.CSSProperties;

function trafficLightsRoom(isFullScreen: boolean, zoomFactor: number): number {
    if (!isMacOS() || isFullScreen) {
        return 0;
    }
    const width = isMacOSTahoeOrLater() ? MacTahoeTrafficLightsWidth : MacTrafficLightsWidth;
    return zoomFactor > 0 ? width / zoomFactor : width;
}

export function AppMenuButton() {
    const t = useT();
    const ws = useAtomValue(atoms.workspace);
    const showMenuBar = useAtomValue(getSettingsKeyAtom("window:showmenubar"));
    if (isMacOS() || showMenuBar) {
        return null;
    }
    return (
        <MoltenButton
            type="button"
            variant="icon"
            className="relative h-7 w-7"
            style={NoDrag}
            aria-label={t("sidebar.appMenu")}
            data-tip={t("sidebar.appMenu")}
            onClick={() => getApi().showWorkspaceAppMenu(ws?.oid)}
        >
            <i className="fa fa-solid fa-ellipsis text-icon-14" aria-hidden />
        </MoltenButton>
    );
}

export function ToggleButton() {
    const t = useT();
    const hidden = useAtomValue(SidebarModel.getInstance().hiddenAtom);
    const keys = formatShortcutById("toggle-sidebar");
    const label = t(hidden ? "sidebar.show" : "sidebar.hide", { keys });
    return (
        <MoltenButton
            type="button"
            variant="icon"
            className="relative h-7 w-7"
            style={NoDrag}
            aria-label={label}
            data-tip={label}
            data-testid="sidebar-toggle"
            data-mt-shortcut="toggle-sidebar"
            onClick={() => SidebarModel.getInstance().toggleHidden()}
        >
            <SidebarGlyph name="sidebar" />
        </MoltenButton>
    );
}

// The window's own row: the room the window buttons take, then the toggle; the activity indicator and Brokk's avatar on
// the right (FR-BOSS-009, AC85): the bell and the keep-awake cup are in his panel (#2003). Docked, it spans the whole band from the window's top edge to the top field (#1279), no sidebar gap below it. In the
// floating panel (#1293) it is exactly as tall as the window buttons, which Electron main places at the panel's inner
// margin from its top and left edges (macButtonsPosition), so the row starts where they do and its icons share their
// centre line.
export function WindowRow({ peeked, standIns }: { peeked: boolean; standIns: boolean }) {
    const isFullScreen = useAtomValue(atoms.isFullScreen);
    const zoomFactor = useAtomValue(atoms.zoomFactorAtom);
    const leftInset = peeked ? MacButtonsLeftPx / (zoomFactor > 0 ? zoomFactor : 1) : 8;
    const room = Math.max(0, trafficLightsRoom(isFullScreen, zoomFactor) - leftInset);
    return (
        <div
            className={cn("mt-sb-window-row flex shrink-0 items-center gap-1.5", peeked && "is-peeked")}
            style={{ height: peeked ? PeekWindowRowHeight : WindowRowHeight, ...Drag }}
            data-testid="sidebar-window-row"
        >
            {room > 0 ? (
                <div className="relative h-full shrink-0" style={{ width: room }}>
                    {peeked ? <WindowButtonStandIns shown={standIns} /> : null}
                </div>
            ) : null}
            <AppMenuButton />
            <ToggleButton />
            <div className="h-full flex-1" />
            <ActivityIcon />
            <BrokkAvatarSlot />
        </div>
    );
}

// Whether the floating panel has finished sliding in. The system draws the window buttons: they cannot slide or fade
// with the panel, so they show only once it has arrived and hide as soon as it leaves (#1301).
export function usePanelArrived(peek: boolean, panelRef: React.RefObject<HTMLElement>): boolean {
    const [arrived, setArrived] = useState(false);
    useEffect(() => {
        setArrived(false);
        if (!peek) {
            return;
        }
        let live = true;
        const panel = panelRef.current;
        // The slide's transition only exists once the peek class's style is computed, which a frame callback still
        // runs before (#1301: the buttons showed as the slide began). Reading the style computes it; reduced motion
        // has no transition, and the buttons show at once.
        if (panel != null) {
            void getComputedStyle(panel).transform;
        }
        const slides = panel?.getAnimations?.() ?? [];
        void Promise.allSettled(slides.map((a) => a.finished)).then(() => {
            if (live) {
                setArrived(true);
            }
        });
        return () => {
            live = false;
        };
    }, [peek]);
    return arrived;
}

// Whether the stand-ins show: while the floating panel slides in or out, and a moment after the real buttons show,
// which reach the screen through Electron main a few frames later (#1301).
export function useStandIns(hidden: boolean, arrived: boolean): boolean {
    const [overlap, setOverlap] = useState(false);
    useEffect(() => {
        if (!arrived) {
            return;
        }
        setOverlap(true);
        const timer = setTimeout(() => setOverlap(false), StandInOverlapMs);
        return () => clearTimeout(timer);
    }, [arrived]);
    return hidden && (!arrived || overlap);
}

function useWindowActive(): boolean {
    const [active, setActive] = useState(() => document.hasFocus());
    useEffect(() => {
        const update = () => setActive(document.hasFocus());
        window.addEventListener("focus", update);
        window.addEventListener("blur", update);
        return () => {
            window.removeEventListener("focus", update);
            window.removeEventListener("blur", update);
        };
    }, []);
    return active;
}

// Stand-ins for the window buttons (#1301): the system's buttons cannot fade, so these, drawn where the system draws
// them, fade and slide with the floating panel; the real ones show over them once it has arrived.
function WindowButtonStandIns({ shown }: { shown: boolean }) {
    const active = useWindowActive();
    const isFullScreen = useAtomValue(atoms.isFullScreen);
    if (!isMacOS() || isFullScreen) {
        return null;
    }
    const { sizePx, pitchPx } = macButtonDiscs(isMacOSTahoeOrLater());
    const size = `calc(${sizePx}px * var(--zoomfactor-inv))`;
    return (
        <span
            className={cn("mt-sb-lights", shown && "is-shown", !active && "is-inactive")}
            aria-hidden
            data-testid="sidebar-window-button-standins"
        >
            {["close", "minimize", "zoom"].map((kind, i) => (
                <span
                    key={kind}
                    className={`mt-sb-light is-${kind}`}
                    style={{ left: `calc(${i * pitchPx}px * var(--zoomfactor-inv))`, width: size, height: size }}
                />
            ))}
        </span>
    );
}

// Sends whether the window buttons show, and the zoom that sizes the window row they centre on. Each tab of the window
// has its own page: only the one shown speaks, and it speaks again when it comes to the front.
export function useWindowButtons(hidden: boolean, peek: boolean) {
    const fullScreen = useAtomValue(atoms.isFullScreen);
    const zoom = useAtomValue(atoms.zoomFactorAtom);
    const gap = frameSizes(useAtomValue(getSettingsKeyAtom("window:tilegapsize"))).marginPx;
    const state = { sidebarHidden: hidden, peek, fullScreen };
    const visible = windowButtonsVisible(state);
    const peekGap = windowButtonsInPeek(state) ? gap : null;
    useEffect(() => {
        const send = () => {
            if (document.visibilityState === "visible") {
                getApi()?.setWindowButtons?.(peekGap == null ? { visible, zoom } : { visible, zoom, peekGap });
            }
        };
        send();
        document.addEventListener("visibilitychange", send);
        return () => document.removeEventListener("visibilitychange", send);
    }, [visible, zoom, peekGap]);
    useEffect(() => {
        // Turning the sidebar off gives the window its own buttons back, where the tab bar expects them.
        return () => getApi()?.setWindowButtons?.(null);
    }, []);
}
