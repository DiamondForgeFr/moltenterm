// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// A text of a permission request, whole, in a box that scrolls (#3221). It says when its end was on screen: the request is
// allowed only then. The end is a mark after the last character, and it counts once the page shows it, whatever cuts the box
// (its own scroll, a panel, a short window). A box that changes size wraps the text again, so its end has to be seen again.

import { useLayoutEffect, useRef } from "react";
import "./companion-permit.css";

// How much of the mark, which is one line high, has to show.
const EndShown = 0.5;

// tell: whether the end was on screen; null until the page drew the box, which takes a frame.
export function watchEnd(box: HTMLElement, end: HTMLElement, tell: (seen: boolean) => void): () => void {
    let seen = false;
    let size = "";
    tell(null);
    if (typeof IntersectionObserver === "undefined" || typeof ResizeObserver === "undefined") {
        tell(false);
        return () => {};
    }
    const ends = new IntersectionObserver(
        (entries) => {
            if (!seen) {
                seen = entries.some((e) => e.isIntersecting && e.intersectionRatio >= EndShown);
                tell(seen);
            }
        },
        { threshold: [EndShown, 1] }
    );
    const sizes = new ResizeObserver(() => {
        const now = `${box.offsetWidth}x${box.offsetHeight}`;
        if (now === size) {
            return;
        }
        size = now;
        seen = false;
        tell(null);
        // Observed anew, it says where the end stands now; what it noted of the box before is dropped.
        ends.unobserve(end);
        ends.takeRecords();
        ends.observe(end);
    });
    sizes.observe(box);
    return () => {
        sizes.disconnect();
        ends.disconnect();
    };
}

export function PermitText({
    text,
    label,
    testId,
    inline,
    onSeen,
}: {
    text: string;
    // What the box is, for who cannot see it: it takes the keyboard, so that the arrows and End scroll it.
    label: string;
    testId?: string;
    // In a row of the card, in the row's own type.
    inline?: boolean;
    onSeen?: (seen: boolean) => void;
}) {
    const box = useRef<HTMLElement>(null);
    const end = useRef<HTMLSpanElement>(null);
    const tell = useRef(onSeen);
    tell.current = onSeen;
    useLayoutEffect(() => watchEnd(box.current, end.current, (seen) => tell.current?.(seen)), [text]);
    const mark = <span ref={end} className="mt-perm-end" aria-hidden="true" />;
    if (inline) {
        return (
            <code ref={box} tabIndex={0} role="group" aria-label={label} data-testid={testId}>
                {text}
                {mark}
            </code>
        );
    }
    return (
        <pre
            ref={box as React.RefObject<HTMLPreElement>}
            className="mt-cdash-perm-args mt-cdash-perm-text"
            tabIndex={0}
            role="group"
            aria-label={label}
            data-testid={testId}
        >
            {text}
            {mark}
        </pre>
    );
}
