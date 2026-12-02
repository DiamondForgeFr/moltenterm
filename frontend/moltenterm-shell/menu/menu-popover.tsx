// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The cards the app opens under a button (Build local, Release, a connection, a bookmark): the suite's popover, portalled
// out of the pane so no overflow hides them, placed under the button's start, flipped above or shifted sideways when they
// would leave the pane, and capped to the room left, scrolling inside. (It lived in mission/ until #2646: it serves
// panels of every directory.)

import { cn } from "@/util/util";
import type { Placement } from "@floating-ui/react";
import { Popover } from "../suite/popover";

const EdgePadding = 8;

// What a menu that opens under a button of its caller's gives it to draw: whether the card is open and the click that
// opens or closes it (#2697: the CI/CD panel's action bar and rows open the Build and Release cards under their own buttons).
export type MenuTrigger = (control: { open: boolean; toggle: () => void }) => React.ReactNode;

// The pane holding the button: the menu stays inside it, else inside the window.
function paneOf(el: Element): Element {
    return el?.closest("[data-blockid]") ?? document.body;
}

// The line map (FR-MC-022) opens its details the same way, on hover: anchored to an SVG mark, above it by default, and
// told when the pointer enters or leaves so the detail stays open while it is read.
export function MenuPopover({
    anchor,
    onClose,
    className,
    children,
    placement = "bottom-start",
    onPointerEnter,
    onPointerLeave,
    role,
    ariaLabel,
    focusManaged,
    initialFocus,
    onPlaced,
}: {
    anchor: Element;
    onClose: () => void;
    className?: string;
    children: React.ReactNode;
    placement?: Placement;
    onPointerEnter?: () => void;
    onPointerLeave?: () => void;
    role?: string;
    ariaLabel?: string;
    // The popover takes the keyboard focus when it opens and gives it back to its button when it closes (#2326): a
    // card of actions reached with the keyboard, not a hover detail.
    focusManaged?: boolean;
    // With focusManaged: -1 keeps the card from taking the focus when it opens, for one that moves it to a field of its own
    // (#2773); the default is the first tabbable element.
    initialFocus?: number;
    // Told once the card stands at its place (#2773): a hidden card cannot take the focus, so a card whose first field takes
    // it moves it there then, and the card itself is not what shows the focus ring.
    onPlaced?: (placed: boolean) => void;
}) {
    return (
        <Popover
            anchor={anchor}
            onClose={onClose}
            placement={placement}
            strategy="fixed"
            gap={4}
            edge={EdgePadding}
            slide
            flip={{ padding: EdgePadding, fallbackPlacements: ["bottom-end", "top-start", "top-end"] }}
            fit={{}}
            boundary={paneOf(anchor)}
            // A click in a menu this popover opened (the menu host's layer, outside the popover) is not a click outside it.
            dismiss={{ outsidePress: (event) => !(event.target as Element)?.closest?.(".molten-menu-layer") }}
            focus={focusManaged ? "managed" : undefined}
            initialFocus={initialFocus}
            onPlaced={onPlaced}
            elevation="raised"
            className={cn("overflow-y-auto p-3", className)}
            role={role}
            aria-label={ariaLabel}
            data-testid="menu-popover"
            onPointerEnter={onPointerEnter}
            onPointerLeave={onPointerLeave}
        >
            {children}
        </Popover>
    );
}
