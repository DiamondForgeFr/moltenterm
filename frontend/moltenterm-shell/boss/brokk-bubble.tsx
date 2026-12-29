// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Brokk's speech bubble (FR-BOSS-015, #2941, rules in brokk-bubble-model.ts): drawn over the page, so that the sidebar or
// the title row cannot clip it, and placed from the avatar it speaks from. A click on it sends it away. Its words are the
// caller's: this component is the shape, the tail, the place and the entry and leave.
//
// It is part of the avatar's up-front JavaScript: it imports nothing of the portrait.

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { prefersReducedMotion } from "../molten-motion";
import {
    BubbleGapPx,
    BubbleLeaveMs,
    BubblePhase,
    BubblePlace,
    BubblePresence,
    eyeOnScreen,
    placeBubble,
    transitionsRunning,
} from "./brokk-bubble-model";
import "./brokk-bubble.css";

type Stoppable = { stopPropagation: () => void };

function stop(e: Stoppable) {
    e.stopPropagation();
}

// The bubble is drawn in the body, but React sends its events up through the avatar's own ancestors: a click on it would
// unfold the collapsed sidebar, and a right click would open the workspace's menu. None of them leaves the bubble.
export function bubbleEventProps(onDismiss: () => void) {
    return {
        onClick: (e: Stoppable) => {
            e.stopPropagation();
            onDismiss();
        },
        onPointerDown: stop,
        onPointerMove: stop,
        onMouseDown: stop,
        onContextMenu: stop,
        onDoubleClick: stop,
    };
}

function ancestorsOf(element: Element): Element[] {
    const chain: Element[] = [];
    for (let node = element; node != null; node = node.parentElement) {
        chain.push(node);
    }
    return chain;
}

function usePresence(open: boolean): { drawn: boolean; leaving: boolean } {
    const [phase, setPhase] = useState<BubblePhase>("hidden");
    const presence = useRef<BubblePresence>(null);
    if (presence.current == null) {
        presence.current = new BubblePresence({
            leaveMs: () => (prefersReducedMotion() ? 0 : BubbleLeaveMs),
            onPhase: setPhase,
            setTimer: (run, ms) => setTimeout(run, ms),
            clearTimer: (timer) => clearTimeout(timer as ReturnType<typeof setTimeout>),
        });
    }
    useLayoutEffect(() => {
        presence.current.setOpen(open);
    }, [open]);
    useEffect(() => () => presence.current.dispose(), []);
    // The render that closes the bubble still draws it: the leave starts in the layout effect, before anything is painted.
    return { drawn: open || phase !== "hidden", leaving: !open && phase !== "hidden" };
}

export type BrokkBubbleProps = {
    open: boolean;
    // What the bubble holds now: it is placed again when this changes, since its words, and so its size, did.
    contentKey: string;
    anchor: React.RefObject<HTMLElement>;
    // The bubble's accessible name.
    label: string;
    onDismiss: () => void;
    children?: React.ReactNode;
    testId?: string;
};

export function BrokkBubble({ open, contentKey, anchor, label, onDismiss, children, testId }: BrokkBubbleProps) {
    const { drawn, leaving } = usePresence(open);
    const [spot, setSpot] = useState<BubblePlace>(null);
    const [settled, setSettled] = useState(false);
    const boxRef = useRef<HTMLDivElement>(null);
    // The last words stay while the bubble leaves.
    const kept = useRef<React.ReactNode>(null);
    if (open) {
        kept.current = children;
    }

    const place = useCallback(() => {
        const box = boxRef.current;
        const avatar = anchor.current;
        if (box == null || avatar == null) {
            return;
        }
        const eye = avatar.getBoundingClientRect();
        const next = placeBubble(
            "top-right",
            eye,
            { width: box.offsetWidth, height: box.offsetHeight },
            { width: window.innerWidth, height: window.innerHeight },
            BubbleGapPx
        );
        setSpot((before) =>
            before != null && before.left === next.left && before.top === next.top && before.side === next.side
                ? before
                : next
        );
        setSettled(eyeOnScreen(eye, window.innerWidth) && !transitionsRunning(ancestorsOf(avatar)));
    }, [anchor]);

    useLayoutEffect(() => {
        if (drawn) {
            place();
        }
    }, [drawn, contentKey, place]);

    useEffect(() => {
        if (!drawn) {
            return;
        }
        // The collapsed sidebar slides out under the avatar: the bubble is placed again when that, or any animation of
        // the avatar's ancestors, ends.
        const onEnd = (e: Event) => {
            if (e.target instanceof Node && e.target.contains(anchor.current)) {
                place();
            }
        };
        const again = () => place();
        window.addEventListener("resize", again);
        window.addEventListener("scroll", again, true);
        document.addEventListener("transitionend", onEnd, true);
        document.addEventListener("transitioncancel", onEnd, true);
        document.addEventListener("animationend", onEnd, true);
        return () => {
            window.removeEventListener("resize", again);
            window.removeEventListener("scroll", again, true);
            document.removeEventListener("transitionend", onEnd, true);
            document.removeEventListener("transitioncancel", onEnd, true);
            document.removeEventListener("animationend", onEnd, true);
        };
    }, [drawn, anchor, place]);

    if (typeof document === "undefined") {
        return null;
    }
    const shown = drawn && spot != null && settled;
    return createPortal(
        <div
            ref={boxRef}
            className="mt-brokk-bubble"
            role="status"
            aria-label={label}
            data-testid={testId}
            data-side={spot?.side ?? "bottom-right"}
            data-shown={shown ? "" : undefined}
            data-leaving={shown && leaving ? "" : undefined}
            hidden={!drawn}
            style={spot != null ? { left: spot.left, top: spot.top } : undefined}
            {...bubbleEventProps(onDismiss)}
        >
            {drawn ? (
                <>
                    <span className="mt-brokk-bubble-tail" aria-hidden>
                        <svg width="18" height="8" viewBox="0 0 18 8">
                            <path d="M7 -0.6 L7 0.5 C6 3.5 4 5.5 1 7 C6 6.5 11 4 15 0.5 L15 -0.6 Z" />
                            <path d="M7 0.5 C6 3.5 4 5.5 1 7 C6 6.5 11 4 15 0.5" />
                        </svg>
                    </span>
                    {kept.current}
                </>
            ) : null}
        </div>,
        document.body
    );
}
