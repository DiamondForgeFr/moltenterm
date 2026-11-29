// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The bookmarks manager as a drawer over the page (#2612): it slides in from the web page panel's right edge instead of
// taking a place in the row, so the page and its webview keep their size and never reflow when it opens or closes. A
// press on the scrim, Escape or Close shut it; the focus goes into it when it opens and back to the book button when it
// closes. It loads with the manager, never with the window (NFR-PERF-003).

import { useLayoutEffect, useRef } from "react";
import { PaneOverlay } from "../suite/pane-overlay";
import { BookmarksPanel, type BookmarksPanelHost, type PanelStart, type ShownPage } from "./bookmarks-panel";

export const BookButtonSelector = '[data-testid="browser-bookmarks-button"]';
const PanelSelector = '[data-testid="bookmarks-panel"]';
const BlockSelector = "[data-blockid]";

type KeyLike = { key: string; defaultPrevented: boolean; target: unknown };
type Container = { contains: (node: unknown) => boolean };

// Escape closes the drawer only when it was pressed in the drawer itself: a popover of the manager lives in a portal
// whose React events still bubble here, and its own Escape only closes the popover.
export function drawerKeyCloses(e: KeyLike, drawer: Container): boolean {
    return e.key === "Escape" && !e.defaultPrevented && drawer != null && drawer.contains(e.target);
}

type Focusable = { focus: () => void; isConnected?: boolean; getClientRects?: () => { length: number } };
type FocusReturn = {
    active: unknown;
    body: unknown;
    drawer: Container;
    block: { querySelector: (selector: string) => unknown };
    opener: Focusable;
};

// Where the focus goes when the drawer closes. A focus the developer moved out of the drawer stays where it is (the
// book button pressed again already holds it); else the book button takes it, or, when it is folded into the row's
// "⋯", whatever held the focus when the drawer opened.
export function returnFocus({ active, body, drawer, block, opener }: FocusReturn): void {
    const left = active != null && active !== body && (active as Focusable).isConnected !== false;
    if (left && !drawer?.contains(active)) {
        return;
    }
    const button = block?.querySelector(BookButtonSelector) as Focusable;
    if (button != null && (button.getClientRects == null || button.getClientRects().length > 0)) {
        button.focus();
        return;
    }
    if (opener != null && opener.isConnected !== false && opener !== body) {
        opener.focus();
    }
}

export function DrawerFrame({
    drawerRef,
    onClose,
    onKeyDown,
    children,
}: {
    drawerRef?: React.RefObject<HTMLDivElement>;
    onClose: () => void;
    onKeyDown: (e: React.KeyboardEvent<HTMLDivElement>) => void;
    children: React.ReactNode;
}) {
    return (
        <PaneOverlay
            ref={drawerRef}
            tone="clear"
            level={50}
            className="molten-bm-drawer overflow-hidden"
            data-testid="bookmarks-drawer"
            onKeyDown={onKeyDown}
        >
            <PaneOverlay
                tone="veil"
                className="molten-bm-scrim"
                data-testid="bookmarks-scrim"
                aria-hidden
                onClick={onClose}
            />
            {children}
        </PaneOverlay>
    );
}

export function BookmarksDrawer({ host, page, start }: { host: BookmarksPanelHost; page: ShownPage; start?: PanelStart }) {
    const drawerRef = useRef<HTMLDivElement>(null);
    // A layout effect: its cleanup runs while the drawer is still in the page, before the block's own click focus
    // request (block-focus-request.ts), which would otherwise find the focus nowhere and hand it to the webview.
    useLayoutEffect(() => {
        const drawer = drawerRef.current;
        if (drawer == null) {
            return;
        }
        const doc = drawer.ownerDocument;
        const opener = doc.activeElement as HTMLElement;
        const block = drawer.closest(BlockSelector);
        if (!drawer.contains(doc.activeElement)) {
            drawer.querySelector<HTMLElement>(PanelSelector)?.focus();
        }
        return () => returnFocus({ active: doc.activeElement, body: doc.body, drawer, block, opener });
    }, []);
    const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
        if (!drawerKeyCloses(e, drawerRef.current)) {
            return;
        }
        e.preventDefault();
        e.stopPropagation();
        host.close();
    };
    return (
        <DrawerFrame drawerRef={drawerRef} onClose={host.close} onKeyDown={onKeyDown}>
            <BookmarksPanel host={host} page={page} start={start} />
        </DrawerFrame>
    );
}
