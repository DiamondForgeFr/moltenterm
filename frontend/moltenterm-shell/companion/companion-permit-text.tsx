// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// A text of a permission request, whole, in a box that scrolls (#3221). It says when its end was on screen: the request is
// allowed only then. The end is a mark after the last character, and it counts once the page shows it, whatever cuts the box
// (its own scroll, a panel, a short window). A box that changes size wraps the text again, so its end has to be seen again.
//
// The text stands in the order it runs in: each run of letters that are written from right to left is set apart, so that it
// moves nothing around it.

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

// The letters and digits of the scripts written from right to left, with their marks.
const RightToLeft = /([\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufefe\u{10800}-\u{10fff}\u{1e800}-\u{1efff}]+)/u;

function inOrder(text: string): React.ReactNode {
    const parts = text.split(RightToLeft);
    return parts.length === 1 ? text : parts.map((part, i) => (i % 2 === 1 ? <bdi key={i}>{part}</bdi> : part));
}

export function PermitText({
    text,
    of,
    label,
    testId,
    inline,
    onSeen,
}: {
    text: string;
    // What the text is read for (permitKey): another request starts again, with the same text too.
    of: string;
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
    useLayoutEffect(() => watchEnd(box.current, end.current, (seen) => tell.current?.(seen)), [text, of]);
    const mark = <span ref={end} className="mt-perm-end" aria-hidden="true" />;
    if (inline) {
        return (
            <code ref={box} tabIndex={0} dir="ltr" role="group" aria-label={label} data-testid={testId}>
                {inOrder(text)}
                {mark}
            </code>
        );
    }
    return (
        <pre
            ref={box as React.RefObject<HTMLPreElement>}
            className="mt-cdash-perm-args mt-cdash-perm-text"
            dir="ltr"
            tabIndex={0}
            role="group"
            aria-label={label}
            data-testid={testId}
        >
            {inOrder(text)}
            {mark}
        </pre>
    );
}
