// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// A text of a permission request, whole, in a box that scrolls (#3221). It says when its beginning and its end were both on
// screen: the request is allowed only then. Each is a mark, before the first character and after the last, and it counts once
// the page shows it, whatever cuts the box (its own scroll, a panel, a short window). A box that changes size wraps the text
// again, so its end has to be seen again. A box belongs to one request: the next one has a box of its own, at its beginning.
// A box that holds its whole text, with nothing to scroll, and that is itself whole on screen, needs no mark.
//
// The text stands in the order it runs in: each run of letters that are written from right to left is set apart, so that it
// moves nothing around it.

import { useLayoutEffect, useRef } from "react";
import "./companion-permit.css";

// How much of the mark, which is one line high, has to show.
const EndShown = 0.5;
// How much of a box that holds its whole text has to: all of it, but for what a part of a pixel takes off.
const BoxShown = 0.99;

const holdsAll = (box: HTMLElement) =>
    box.clientHeight > 0 && box.scrollHeight <= box.clientHeight && box.scrollWidth <= box.clientWidth;

// told: whether the beginning and the end were on screen; null until the page drew the box, which takes a frame.
export function watchEnds(
    box: HTMLElement,
    start: HTMLElement,
    end: HTMLElement,
    told: (seen: boolean) => void
): () => void {
    let startSeen = false;
    let endSeen = false;
    let wholeSeen = false;
    let size = "";
    let over = false;
    const tell = (seen: boolean) => {
        if (!over) {
            told(seen);
        }
    };
    tell(null);
    if (typeof IntersectionObserver === "undefined" || typeof ResizeObserver === "undefined") {
        tell(false);
        return () => {};
    }
    const ends = new IntersectionObserver(
        (entries) => {
            if (wholeSeen || (startSeen && endSeen)) {
                return;
            }
            const shown = (part: HTMLElement, ratio: number) =>
                entries.some((e) => e.target === part && e.isIntersecting && e.intersectionRatio >= ratio);
            startSeen ||= shown(start, EndShown);
            endSeen ||= shown(end, EndShown);
            const marksSeen = startSeen && endSeen;
            wholeSeen = !marksSeen && shown(box, BoxShown) && holdsAll(box);
            tell(marksSeen || wholeSeen);
        },
        { threshold: [EndShown, BoxShown, 1] }
    );
    const sizes = new ResizeObserver(() => {
        const now = `${box.offsetWidth}x${box.offsetHeight}`;
        if (now === size) {
            return;
        }
        size = now;
        endSeen = false;
        wholeSeen = false;
        tell(null);
        // Observed anew, they say where they stand now; what was noted of the box before is dropped.
        const parts = [start, end, box];
        parts.forEach((part) => ends.unobserve(part));
        ends.takeRecords();
        parts.forEach((part) => ends.observe(part));
    });
    sizes.observe(box);
    return () => {
        over = true;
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

type PermitTextProps = {
    text: string;
    // What the box is, for who cannot see it: it takes the keyboard, so that the arrows and End scroll it.
    label: string;
    testId?: string;
    // In a row of the card, in the row's own type.
    inline?: boolean;
    onSeen?: (seen: boolean) => void;
};

// of: what the text is read for (permitKey). Another request starts again in another box, with the same text too: a box that
// stayed would keep the place it was scrolled to.
export function PermitText({ of, ...text }: PermitTextProps & { of: string }) {
    return <TextBox key={of} {...text} />;
}

export function TextBox({ text, label, testId, inline, onSeen }: PermitTextProps) {
    const box = useRef<HTMLElement>(null);
    const start = useRef<HTMLSpanElement>(null);
    const end = useRef<HTMLSpanElement>(null);
    const tell = useRef(onSeen);
    tell.current = onSeen;
    useLayoutEffect(() => watchEnds(box.current, start.current, end.current, (seen) => tell.current?.(seen)), [text]);
    const whole = (
        <>
            <span ref={start} className="mt-perm-mark" aria-hidden="true" />
            {inOrder(text)}
            <span ref={end} className="mt-perm-mark" aria-hidden="true" />
        </>
    );
    if (inline) {
        return (
            <code ref={box} tabIndex={0} dir="ltr" role="group" aria-label={label} data-testid={testId}>
                {whole}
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
            {whole}
        </pre>
    );
}
