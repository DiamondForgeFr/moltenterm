// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The clock of the merge report's message (#3122), in the window: reviews-report-countdown.ts holds the rules and
// reviews-report-clock.ts runs them; this hook tells the clock what the window sees. The message counts only while it is
// seen (its panel is the active one and half of it at least is in the visible part of the list), and the pointer on it or
// the focus in it holds the count. Everything it starts (the timer, the observer) is stopped when the message goes.

import { useEffect, useMemo, useRef, useState } from "react";
import { prefersReducedMotion } from "../molten-motion";
import type { CalloutDrain } from "../suite/labels";
import type { ActivityState } from "../tab-activity-model";
import { ReportClock } from "./reviews-report-clock";

// The share of the message that must be in the visible part of the list for it to be seen.
export const SeenRatio = 0.5;

type ObserverFactory = new (
    callback: (entries: Pick<IntersectionObserverEntry, "isIntersecting" | "intersectionRatio">[]) => void,
    options: { threshold: number[] }
) => { observe: (el: Element) => void; disconnect: () => void };

// observeSeen: tells whether `el` is in view, now and as it changes; returns what stops the watch. Without an observer
// (a window that has none) the message counts as in view: it is never kept for ever.
export function observeSeen(
    el: Element,
    onChange: (inView: boolean) => void,
    Observer: ObserverFactory = globalThis.IntersectionObserver as unknown as ObserverFactory
): () => void {
    if (el == null) {
        onChange(false);
        return () => {};
    }
    if (Observer == null) {
        onChange(true);
        return () => {};
    }
    const observer = new Observer(
        (entries) => {
            const last = entries[entries.length - 1];
            onChange(last != null && last.isIntersecting && last.intersectionRatio >= SeenRatio);
        },
        { threshold: [SeenRatio] }
    );
    observer.observe(el);
    return () => observer.disconnect();
}

// focusLeft: the focus left the message for good, not for a button inside it.
export function focusLeft(message: { contains: (node: any) => boolean }, next: unknown): boolean {
    return next == null || !message.contains(next);
}

export type ReportCountdownOptions = {
    // The message leaves by itself: false while it asks something of the developer, or while it leaves already.
    enabled: boolean;
    // Grows when the message gains something: the count starts again.
    seq: number;
    // The panel's: only an active one counts, a hidden or unfocused one waits.
    activity: ActivityState;
    onDue: () => void;
};

export type ReportCountdown = {
    ref: (el: HTMLElement) => void;
    hold: {
        onPointerEnter: () => void;
        onPointerLeave: () => void;
        onFocus: () => void;
        onBlur: (e: React.FocusEvent) => void;
    };
    drain: CalloutDrain;
};

const WindowEnv = {
    now: () => Date.now(),
    setTimer: (run: () => void, ms: number) => setTimeout(run, ms),
    clearTimer: (timer: unknown) => clearTimeout(timer as ReturnType<typeof setTimeout>),
};

export function useReportCountdown({ enabled, seq, activity, onDue }: ReportCountdownOptions): ReportCountdown {
    const [el, setEl] = useState<HTMLElement>(null);
    const [inView, setInView] = useState(false);
    const [hover, setHover] = useState(false);
    const [focused, setFocused] = useState(false);
    const [drain, setDrain] = useState<CalloutDrain>(null);
    const onDueRef = useRef(onDue);
    onDueRef.current = onDue;
    const clock = useMemo(
        () => new ReportClock(WindowEnv, () => onDueRef.current(), setDrain, !prefersReducedMotion()),
        []
    );

    useEffect(() => observeSeen(el, setInView), [el]);

    const seen = activity === "active" && inView;
    const held = hover || focused;
    useEffect(() => {
        clock.update({ enabled, seq, seen, held });
    }, [clock, enabled, seq, seen, held]);
    useEffect(() => () => clock.stop(), [clock]);

    const hold = useMemo(
        () => ({
            onPointerEnter: () => setHover(true),
            onPointerLeave: () => setHover(false),
            onFocus: () => setFocused(true),
            onBlur: (e: React.FocusEvent) => {
                if (focusLeft(e.currentTarget, e.relatedTarget)) {
                    setFocused(false);
                }
            },
        }),
        []
    );

    return { ref: setEl, hold, drain };
}
