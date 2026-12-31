// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The suite's tips (FR-SHELL-018, #2455, #2642): the one surface that says an element's words, in place of the system
// tooltip a `title` would have drawn. An element names its text with data-tip; a TipHost mounted once at the root of the
// app listens to the whole page for it. The tip opens after a pause on hover and on keyboard focus, closes on leaving, on
// blur, on a press and on Escape, flips and shifts to stay inside the page, and gives the element it describes an
// aria-describedby to it while it is open. It never takes the focus or a click, so the element keeps both.
//
// A surface that has more than words to say (the companion's pasted images) draws its own content on TipSurface with the
// same controller, and one whose tip holds a link or a button asks for an InteractiveTip, which stays open while the
// pointer crosses to it.

import {
    autoUpdate,
    flip,
    FloatingFocusManager,
    FloatingPortal,
    offset,
    safePolygon,
    shift,
    size,
    useDismiss,
    useFocus,
    useHover,
    useInteractions,
    useRole,
    type Placement,
    type UseFloatingOptions,
    type VirtualElement,
} from "@floating-ui/react";
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useFloatingInPlace } from "./floating-in-place";
import { TipController, watchTip, type TipControllerOptions, type TipSubject } from "./tips-controller";
import {
    CloseTipsEvent,
    contentsRect,
    tipClaimed,
    tipParts,
    tipTargetOf,
    type TextTip,
    type TipPlacement,
} from "./tips-model";
import "./tips.css";

const DefaultTipWidth = 300;

type TipControllerHookOptions<T extends TipSubject> = Pick<TipControllerOptions<T>, "resolve" | "claimed" | "onAsk">;

// The controller of a host, the tip it shows now and the id its surface takes. The controller is made once: its options
// are read when it needs them, so a host may change them at every render. The element a tip is open for names the surface
// as its description (aria-describedby) while it is open, and gives it back when it closes or the host unmounts.
export function useTipController<T extends TipSubject>(options: TipControllerHookOptions<T>) {
    const id = useId();
    const latest = useRef(options);
    latest.current = options;
    const [shown, setShown] = useState<T>(null);
    const [controller] = useState(
        () =>
            new TipController<T>({
                resolve: (node) => latest.current.resolve(node),
                claimed: (node) => latest.current.claimed?.(node) ?? false,
                onAsk: (target) => latest.current.onAsk?.(target),
                onChange: setShown,
                describedBy: id,
            })
    );
    useEffect(() => () => controller.close(), [controller]);
    return { controller, shown, id };
}

// What the tip is placed against when the element has no box of its own (display: contents): the boxes it holds.
// null for any other element, which is placed against itself.
function tipPlacement(element: HTMLElement): VirtualElement {
    if (getComputedStyle(element).display !== "contents") {
        return null;
    }
    return {
        contextElement: element,
        getBoundingClientRect: () => (contentsRect(element) ?? element.getBoundingClientRect()) as DOMRect,
    };
}

// The surface of a tip, in a portal above the page: its content is the host's.
export function TipSurface({
    element,
    id,
    kind = "text",
    placement = "top",
    maxWidth = DefaultTipWidth,
    boundary,
    children,
}: {
    element: HTMLElement;
    id: string;
    kind?: string;
    placement?: TipPlacement;
    maxWidth?: number;
    // What the tip stays inside: the page's edge by default.
    boundary?: HTMLElement;
    children: React.ReactNode;
}) {
    const detect = { boundary: boundary ?? undefined, padding: 6 };
    const stand = useMemo(() => tipPlacement(element), [element]);
    const options: Partial<UseFloatingOptions> = {
        open: true,
        placement,
        elements: { reference: element },
        middleware: [
            offset(6),
            flip(detect),
            shift(detect),
            size({
                ...detect,
                apply({ availableWidth, elements }) {
                    elements.floating.style.maxWidth = `${Math.max(120, Math.min(maxWidth, availableWidth))}px`;
                },
            }),
        ],
        whileElementsMounted: autoUpdate,
    };
    const { refs, floatingStyles } = useFloatingInPlace(options);
    useLayoutEffect(() => {
        refs.setPositionReference(stand);
    }, [refs, stand]);
    return (
        <FloatingPortal>
            <div ref={refs.setFloating} style={floatingStyles} className="df-tip-pos" data-testid="tip-pos">
                <div id={id} role="tooltip" className="df-tip" data-kind={kind} data-testid="tip">
                    {children}
                </div>
            </div>
        </FloatingPortal>
    );
}

// A text tip: its words, with the figure the element asked to colour (#2473) in its colour.
export function TipText({ tip }: { tip: Pick<TextTip, "text" | "accent"> }) {
    const [before, accent, after] = tipParts(tip.text, tip.accent);
    if (accent == null) {
        return <>{before}</>;
    }
    return (
        <>
            {before}
            <span className="df-tip-accent" style={{ color: tip.accent.colour }} data-testid="tip-accent">
                {accent}
            </span>
            {after}
        </>
    );
}

// The page's tips. It listens to the document, so every element with a data-tip is served, wherever it is drawn, in a
// portal or not. Mount it once, at the root of a window.
export function TipHost() {
    const { controller, shown, id } = useTipController<TextTip>({ resolve: tipTargetOf, claimed: tipClaimed });
    useEffect(() => {
        const onOver = (e: PointerEvent) => controller.pointerOver(e);
        const onOut = (e: PointerEvent) => controller.pointerOut(e);
        const onPress = () => controller.close();
        const onFocus = (e: FocusEvent) => controller.focus(e);
        const onBlur = (e: FocusEvent) => controller.blur(e);
        const onKey = (e: KeyboardEvent) => {
            if (e.key === "Escape") {
                controller.escape();
            }
        };
        const onClose = () => controller.close();
        document.addEventListener("pointerover", onOver);
        document.addEventListener("pointerout", onOut);
        document.addEventListener("pointerdown", onPress, true);
        document.addEventListener("focusin", onFocus);
        document.addEventListener("focusout", onBlur);
        document.addEventListener("keydown", onKey, true);
        document.addEventListener(CloseTipsEvent, onClose);
        window.addEventListener("blur", onClose);
        return () => {
            document.removeEventListener("pointerover", onOver);
            document.removeEventListener("pointerout", onOut);
            document.removeEventListener("pointerdown", onPress, true);
            document.removeEventListener("focusin", onFocus);
            document.removeEventListener("focusout", onBlur);
            document.removeEventListener("keydown", onKey, true);
            document.removeEventListener(CloseTipsEvent, onClose);
            window.removeEventListener("blur", onClose);
        };
    }, [controller]);
    const element = shown?.element;
    useEffect(() => {
        if (element == null) {
            return;
        }
        return watchTip(element, { onGone: () => controller.close(), onChange: () => controller.refresh() });
    }, [element, controller]);
    if (shown == null) {
        return null;
    }
    return (
        <TipSurface
            element={shown.anchor ?? shown.element}
            id={id}
            placement={shown.placement}
            boundary={shown.boundary}
        >
            <TipText tip={shown} />
        </TipSurface>
    );
}

export type InteractiveTipOptions = {
    placement?: Placement;
    openDelayMs?: number;
    closeDelayMs?: number;
    // Off while the element has nothing more to say: neither the pointer nor the focus opens the tip (#3199).
    enabled?: boolean;
};

// A tip that holds a link or a button: it opens as a text tip does (a pause of the pointer, the keyboard's focus), stays
// open while the pointer crosses to it, and Tab goes on from the element into it. useInteractiveTip gives the element
// what it needs, and InteractiveTip draws the surface.
export function useInteractiveTip({
    placement = "bottom-start",
    openDelayMs = 150,
    closeDelayMs = 80,
    enabled = true,
}: InteractiveTipOptions = {}) {
    const [open, setOpen] = useState(false);
    const floating = useFloatingInPlace({
        open,
        onOpenChange: setOpen,
        placement,
        middleware: [offset(6), flip(), shift({ padding: 8 })],
        whileElementsMounted: autoUpdate,
    });
    const { context } = floating;
    // An open tip that loses its reason closes for good: it does not come back by itself once there is one again.
    useEffect(() => {
        if (!enabled) {
            setOpen(false);
        }
    }, [enabled]);
    const hover = useHover(context, {
        enabled,
        move: false,
        delay: { open: openDelayMs, close: closeDelayMs },
        handleClose: safePolygon(),
    });
    const focus = useFocus(context, { enabled });
    const dismiss = useDismiss(context);
    const role = useRole(context, { enabled, role: "tooltip" });
    const { getReferenceProps, getFloatingProps } = useInteractions([hover, focus, dismiss, role]);
    return { open, setReference: floating.refs.setReference, floating, getReferenceProps, getFloatingProps };
}

export type InteractiveTipHandle = ReturnType<typeof useInteractiveTip>;

export function InteractiveTip({
    tip,
    testId,
    children,
}: {
    tip: InteractiveTipHandle;
    testId?: string;
    children: React.ReactNode;
}) {
    if (!tip.open) {
        return null;
    }
    const { refs, floatingStyles, context } = tip.floating;
    return (
        <FloatingPortal>
            <FloatingFocusManager context={context} modal={false} initialFocus={-1} returnFocus={false}>
                <div
                    ref={refs.setFloating}
                    style={floatingStyles}
                    className="df-tip-pos df-tip-live"
                    {...tip.getFloatingProps()}
                >
                    <div className="df-tip" data-kind="live" data-testid={testId}>
                        {children}
                    </div>
                </div>
            </FloatingFocusManager>
        </FloatingPortal>
    );
}
