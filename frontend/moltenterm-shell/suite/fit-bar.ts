// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// How a block's bar fits the room its line has (#2694). A bar of BarTools (bar-tool.tsx) marks what it can do without:
// its decorative marks (the place icons, `data-bar-place`) and the short label of each tool (`data-bar-label`). The line
// is measured, never a breakpoint, because what takes room on it is the label chip and the pill, whose words the app
// chooses and the language changes. The bar gives up its place icons first, then its labels from right to left, and only
// then is icons only; the names stay in the tips and the aria-labels. The line's start items must not be cut and the bar
// must not run past the line's end.

export const FitPlaceSelector = "[data-bar-place]";
export const FitLabelSelector = "[data-bar-label]";
export const FitSelector = `${FitPlaceSelector}, ${FitLabelSelector}`;
export const FitHiddenAttr = "data-fit-hidden";

// The order a bar gives things up: every place icon in its order, then the labels from the last to the first.
export function fitOrder<T>(places: readonly T[], labels: readonly T[]): T[] {
    return [...places, ...[...labels].reverse()];
}

// The fewest items to give up for the bar to fit, given `short(n)`: whether the line is still too short once the first n
// of the order are given up. It is asked in order, so the caller applies n before it measures. `total` when even giving
// up everything leaves it short, and the bar is then as small as it can be.
export function fitCount(total: number, short: (hidden: number) => boolean): number {
    for (let hidden = 0; hidden <= total; hidden++) {
        if (!short(hidden)) {
            return hidden;
        }
    }
    return total;
}

// An element that is cut shows less than it holds: its content is wider than its box. A box squeezed down to nothing (a
// label chip with no room left) is cut as well, so it is not skipped for being empty; a hidden element holds nothing.
function cut(el: HTMLElement): boolean {
    return [el, ...Array.from(el.querySelectorAll<HTMLElement>("*"))].some((e) => e.scrollWidth > e.clientWidth + 1);
}

// Whether the line is too short for its bar as it stands: an item of its start is cut (the label chip's text shows an
// ellipsis) or the bar runs past the line's end.
export function lineIsShort(line: HTMLElement, bar: HTMLElement): boolean {
    const starts = Array.from(line.children).filter((el) => el !== bar) as HTMLElement[];
    return starts.some(cut) || bar.getBoundingClientRect().right > line.getBoundingClientRect().right + 1;
}

// Fits one bar: shows everything it can give up, then gives up from the order until the line is no longer short. The
// bar's parent is its line. Returns how many items it gave up.
export function fitBar(bar: HTMLElement): number {
    const line = bar.parentElement;
    const places = Array.from(bar.querySelectorAll<HTMLElement>(FitPlaceSelector));
    const labels = Array.from(bar.querySelectorAll<HTMLElement>(FitLabelSelector));
    const order = fitOrder(places, labels);
    for (const el of order) {
        el.removeAttribute(FitHiddenAttr);
    }
    if (line == null || order.length === 0) {
        return 0;
    }
    return fitCount(order.length, (hidden) => {
        order.forEach((el, i) => el.toggleAttribute(FitHiddenAttr, i < hidden));
        return lineIsShort(line, bar);
    });
}

// What a bar has to give up, and the words of it: the number of its fit items and their label texts. A bar refits when
// this changes, whatever re-rendered it, and not otherwise.
export function fitKey(bar: HTMLElement): string {
    const items = Array.from(bar.querySelectorAll<HTMLElement>(FitSelector));
    return `${items.length}|${items.map((el) => el.textContent ?? "").join("|")}`;
}

// The measures a fit was made at: the line's width and each of its items' (the label chip, the pill, the bar), with the
// bar's key. The observer asks for a fit only when one of them moved since the last fit, which also keeps the fit's own
// change of the bar's size from asking for another.
function snapshot(bar: HTMLElement): string {
    const line = bar.parentElement;
    const widths = [line, ...Array.from(line?.children ?? [])].map((el) =>
        Math.round((el as HTMLElement).getBoundingClientRect().width * 10)
    );
    return `${widths.join(",")}|${fitKey(bar)}`;
}

export type FitBarController = {
    // Called after each render of the bar: fits again, before paint, when its items or their words changed.
    update: () => void;
    stop: () => void;
};

// Keeps one bar fitted: one ResizeObserver for the bar's whole life, on its line, on the line's other items and on the
// bar itself (a label whose text changes moves the bar's size), and `document.fonts.ready`. The first fit is made now, as
// the bar mounts, so nothing paints cut; a change seen later is fitted on the next animation frame, which keeps the
// observer from reporting a loop (the fit changes the bar's size inside the observer's own callback otherwise).
export function startFitBar(bar: HTMLElement): FitBarController {
    let live = true;
    let frame = 0;
    let lastKey = "";
    let seen = "";
    const fit = () => {
        lastKey = fitKey(bar);
        fitBar(bar);
        seen = snapshot(bar);
    };
    fit();
    let observer: ResizeObserver | null = null;
    const watched = new Set<Element>();
    const watch = () => {
        const line = bar.parentElement;
        if (observer == null || line == null) {
            return;
        }
        for (const el of [line, bar, ...Array.from(line.children)]) {
            if (!watched.has(el)) {
                watched.add(el);
                observer.observe(el);
            }
        }
    };
    const later = () => {
        if (frame !== 0 || !live) {
            return;
        }
        frame = requestAnimationFrame(() => {
            frame = 0;
            if (live) {
                fit();
            }
        });
    };
    if (typeof ResizeObserver !== "undefined") {
        observer = new ResizeObserver(() => {
            if (live && snapshot(bar) !== seen) {
                later();
            }
        });
        watch();
    }
    if (typeof document !== "undefined") {
        void document.fonts?.ready.then(later);
    }
    return {
        update: () => {
            if (!live) {
                return;
            }
            watch();
            if (fitKey(bar) !== lastKey) {
                fit();
            }
        },
        stop: () => {
            live = false;
            if (frame !== 0) {
                cancelAnimationFrame(frame);
                frame = 0;
            }
            observer?.disconnect();
            watched.clear();
        },
    };
}
