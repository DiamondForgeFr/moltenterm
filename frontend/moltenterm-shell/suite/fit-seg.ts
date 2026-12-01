// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// How a compact segmented control fits the room it has (#2699). The control (controls.tsx, `compact`) loses the words of the
// segments that have a mark, and keeps their icons, only when its words do not fit: it is measured, never a breakpoint,
// because what the words need is the app's to choose and the language's to change (four French tab names need 375 px, and
// a longer language needs more). The room is the control's own host (`.df-seg-host`), which takes what the row leaves it
// whatever the control holds (it is a size container), so measuring the control with its words against the host's width
// cannot feed back into it. The control carries `data-fit-icons` while it is icons only, which controls.css reads; the
// attribute is the controller's, set on the element and not rendered by React, so a render leaves it as it is.

export const FitSegIconsAttr = "data-fit-icons";

// One pixel of slack: widths are fractional and the host's box is read rounded the same way.
const Slack = 1;

// Whether a control that is `natural` wide with its words fits `room`. A control that cannot be measured (it is not
// shown, no box) is left with its words.
export function segFits(natural: number, room: number): boolean {
    return !(natural > 0) || natural <= room + Slack;
}

// Fits one control: shows its words, measures them against the host, and keeps only the icons when they do not fit.
// Returns whether the control is icons only.
export function fitSeg(control: HTMLElement, host: HTMLElement): boolean {
    control.removeAttribute(FitSegIconsAttr);
    const icons = !segFits(control.getBoundingClientRect().width, host.getBoundingClientRect().width);
    control.toggleAttribute(FitSegIconsAttr, icons);
    return icons;
}

// What the words of a control are: a fit is made again when they change (the language, a segment's label), whatever
// re-rendered the control, and not otherwise.
export function segKey(control: HTMLElement): string {
    return control.textContent ?? "";
}

export type FitSegController = {
    // Called after each render of the control: fits again, before paint, when its words changed.
    update: () => void;
    stop: () => void;
};

// Keeps one control fitted: one ResizeObserver for its whole life, on the host (the room the row leaves it), and
// `document.fonts.ready`, since a font that arrives changes the width of the words. The first fit is made now, as the
// control mounts, so nothing paints cut. The host's size does not depend on the control's, so a fit made in the observer's
// own callback cannot report a loop.
export function startFitSeg(control: HTMLElement, host: HTMLElement): FitSegController {
    let live = true;
    let lastKey = "";
    let lastRoom = -1;
    const fit = () => {
        lastKey = segKey(control);
        lastRoom = Math.round(host.getBoundingClientRect().width * 10);
        fitSeg(control, host);
    };
    fit();
    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined") {
        observer = new ResizeObserver(() => {
            if (live && Math.round(host.getBoundingClientRect().width * 10) !== lastRoom) {
                fit();
            }
        });
        observer.observe(host);
    }
    if (typeof document !== "undefined") {
        void document.fonts?.ready.then(() => {
            if (live) {
                fit();
            }
        });
    }
    return {
        update: () => {
            if (live && segKey(control) !== lastKey) {
                fit();
            }
        },
        stop: () => {
            live = false;
            observer?.disconnect();
        },
    };
}
