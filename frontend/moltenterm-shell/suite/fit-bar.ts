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

// Fits the bar now, and again whenever its line or an item of the line changes size, or a font arrives. Nothing is watched
// when the bar has nothing to give up. Returns what stops it.
export function watchFitBar(bar: HTMLElement): () => void {
    if (bar.querySelector(FitSelector) == null) {
        return () => {};
    }
    fitBar(bar);
    const line = bar.parentElement;
    if (typeof ResizeObserver === "undefined" || line == null) {
        return () => {};
    }
    // The bar itself is not watched: it changes size by fitting, which would ask for the fit again.
    const observer = new ResizeObserver(() => fitBar(bar));
    observer.observe(line);
    for (const el of Array.from(line.children)) {
        if (el !== bar) {
            observer.observe(el);
        }
    }
    let live = true;
    void document.fonts?.ready.then(() => {
        if (live) {
            fitBar(bar);
        }
    });
    return () => {
        live = false;
        observer.disconnect();
    };
}
