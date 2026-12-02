// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The suite's popover (#2646): the one surface of everything that floats at its anchor, a card of actions, a flyout, a
// hint above a dot, a chooser. usePopover places it (through floating-ui, by left/top so an entrance keyframe keeps
// `transform`), PopoverSurface is the card (.df-popover: the border, the page fill, the radius and the elevation of the
// theme, and its layer), and Popover joins the two with the dismissal and the focus a card of actions has. A theme
// changes the look through the slots of suite.css, never a surface of its own.

import {
    autoUpdate,
    flip,
    FloatingFocusManager,
    FloatingPortal,
    offset,
    shift,
    size,
    useDismiss,
    useInteractions,
    type OpenChangeReason,
    type Placement,
    type ReferenceType,
    type UseDismissProps,
    type UseFloatingReturn,
} from "@floating-ui/react";
import {
    forwardRef,
    useCallback,
    useEffect,
    type CSSProperties,
    type HTMLAttributes,
    type ReactNode,
    type Ref,
} from "react";
import { useFloatingInPlace } from "./floating-in-place";
import { joinClasses } from "./suite";
import "./suite-surfaces.css";

// popover: above the app's panes and under its dialogs. hint: a card that shows beside what it describes. flyout: a
// list that opens in a toolbar.
export type PopoverLayer = "popover" | "hint" | "flyout";

// popover: a card of actions or a chooser. raised: a small floating hint. dialog: a card as heavy as a dialog.
export type PopoverElevation = "popover" | "raised" | "dialog";

export type PopoverFlip = { padding?: number; fallbackPlacements?: Placement[]; boundary?: Element };

// Caps the surface to the room left inside the boundary, scrolling inside it.
export type PopoverFit = { boundary?: Element; padding?: number; minHeight?: number };

export type PopoverPlacement = {
    // The element the card opens at, or a virtual one (a point, a rectangle).
    anchor?: ReferenceType;
    open?: boolean;
    onOpenChange?: (open: boolean, event?: Event, reason?: OpenChangeReason) => void;
    placement?: Placement;
    strategy?: "fixed" | "absolute";
    // The distance from the anchor.
    gap?: number;
    // The distance the card keeps from the edge of the window (or of the boundary); false leaves it where it falls.
    edge?: number | false;
    // Whether the card slides along its anchor to stay in view on the cross axis.
    slide?: boolean;
    // Flips to the other side when it would leave the window; false never flips.
    flip?: boolean | PopoverFlip;
    fit?: PopoverFit | false;
    boundary?: Element;
};

export type PopoverHandle = UseFloatingReturn;

const DefaultEdge = 8;
const DefaultMinHeight = 160;

export function usePopover({
    anchor,
    open = true,
    onOpenChange,
    placement = "bottom-start",
    strategy,
    gap = 4,
    edge = DefaultEdge,
    slide,
    flip: flipOptions = false,
    fit = false,
    boundary,
}: PopoverPlacement): PopoverHandle {
    const flipping = flipOptions === false ? null : flipOptions === true ? {} : flipOptions;
    const middleware = [offset(gap)];
    if (flipping != null) {
        middleware.push(
            flip({
                boundary: flipping.boundary ?? boundary,
                padding: flipping.padding,
                fallbackPlacements: flipping.fallbackPlacements,
            })
        );
    }
    if (edge !== false) {
        middleware.push(shift({ boundary, padding: edge, crossAxis: slide }));
    }
    if (fit !== false) {
        const fitBoundary = fit.boundary ?? boundary;
        const fitPadding = fit.padding ?? (edge === false ? 0 : edge);
        const minHeight = fit.minHeight ?? DefaultMinHeight;
        middleware.push(
            size({
                boundary: fitBoundary,
                padding: fitPadding,
                apply({ availableWidth, availableHeight, elements }) {
                    elements.floating.style.maxWidth = `${Math.max(0, availableWidth)}px`;
                    elements.floating.style.maxHeight = `${Math.max(minHeight, availableHeight)}px`;
                },
            })
        );
    }
    const element = anchor != null && "nodeType" in anchor ? anchor : null;
    const virtual = anchor != null && element == null ? anchor : null;
    const handle = useFloatingInPlace({
        open,
        onOpenChange,
        placement,
        strategy,
        elements: element == null ? undefined : { reference: element },
        whileElementsMounted: autoUpdate,
        middleware,
    });
    const { setPositionReference } = handle.refs;
    useEffect(() => {
        if (virtual != null) {
            setPositionReference(virtual);
        }
    }, [virtual, setPositionReference]);
    return handle;
}

export type PopoverSurfaceProps = Omit<HTMLAttributes<HTMLDivElement>, "style"> & {
    // What usePopover returned: the surface takes its ref and its place from it.
    handle?: PopoverHandle;
    layer?: PopoverLayer;
    elevation?: PopoverElevation;
    style?: CSSProperties;
    // The portal that takes the card out of any pane's overflow; false when the caller portals it already.
    portal?: boolean;
    children?: ReactNode;
};

// The card. It is the floating element itself, so a size cap and a scroll apply to it; the padding is the caller's.
export const PopoverSurface = forwardRef<HTMLDivElement, PopoverSurfaceProps>(function PopoverSurface(
    { handle, layer = "popover", elevation = "popover", style, portal = true, className, children, ...rest },
    ref
) {
    const setFloating = handle?.refs.setFloating;
    // One callback for as long as the handle and the ref stay the same: a new one on each render would take the element
    // away and give it back to floating-ui each time.
    const setElement = useCallback(
        (el: HTMLDivElement) => {
            setFloating?.(el);
            if (typeof ref === "function") {
                ref(el);
            } else if (ref != null) {
                ref.current = el;
            }
        },
        [setFloating, ref]
    );
    const card = (
        <div
            {...rest}
            ref={setElement}
            style={handle == null ? style : { ...handle.floatingStyles, ...style }}
            className={joinClasses("df-popover", className)}
            data-layer={layer === "popover" ? undefined : layer}
            data-elevation={elevation === "popover" ? undefined : elevation}
        >
            {children}
        </div>
    );
    return portal ? <FloatingPortal>{card}</FloatingPortal> : card;
});

export type PopoverProps = PopoverPlacement &
    Omit<PopoverSurfaceProps, "handle" | "onChange"> & {
        onClose?: () => void;
        // The dismissal of a card of actions: Escape and a press outside close it. A card that owns its dismissal says false.
        dismiss?: false | Pick<UseDismissProps, "outsidePress" | "escapeKey" | "capture">;
        // The card takes the keyboard focus when it opens and gives it back to its button when it closes.
        focus?: "managed";
        // With focus "managed": the tabbable element the focus goes to when the card opens (0, the first, by default), or -1
        // for none: a card that moves the focus to a field of its own once it stands at its place (onPlaced) keeps the card
        // itself from taking it, and from drawing the keyboard ring round itself.
        initialFocus?: number;
        // Told once the card stands at its place: a hidden element cannot take the focus.
        onPlaced?: (placed: boolean) => void;
        // The card's element, for a caller that moves the focus into it.
        elementRef?: Ref<HTMLDivElement>;
    };

export function Popover({
    anchor,
    placement,
    strategy,
    gap,
    edge,
    slide,
    flip: flipOptions,
    fit,
    boundary,
    onClose,
    dismiss = {},
    focus,
    initialFocus = 0,
    onPlaced,
    elementRef,
    layer,
    elevation,
    style,
    portal = true,
    children,
    ...rest
}: PopoverProps) {
    const popover = usePopover({
        anchor,
        open: true,
        onOpenChange: (open) => {
            if (!open) {
                onClose?.();
            }
        },
        placement,
        strategy,
        gap,
        edge,
        slide,
        flip: flipOptions,
        fit,
        boundary,
    });
    const dismissal = useDismiss(popover.context, { enabled: dismiss !== false, ...(dismiss || {}) });
    const { getFloatingProps } = useInteractions([dismissal]);
    const placed = popover.isPositioned;
    useEffect(() => {
        onPlaced?.(placed);
    }, [placed, onPlaced]);
    const card = (
        <PopoverSurface
            {...getFloatingProps(rest)}
            ref={elementRef}
            handle={popover}
            layer={layer}
            elevation={elevation}
            style={style}
            portal={false}
        >
            {children}
        </PopoverSurface>
    );
    const placedCard =
        focus === "managed" ? (
            <FloatingFocusManager context={popover.context} modal={false} initialFocus={initialFocus} returnFocus>
                {card}
            </FloatingFocusManager>
        ) : (
            card
        );
    return portal ? <FloatingPortal>{placedCard}</FloatingPortal> : placedCard;
}
