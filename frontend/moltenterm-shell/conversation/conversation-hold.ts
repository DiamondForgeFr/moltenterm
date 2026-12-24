// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Keeping a reader where they are while turns are added above them (#3070, after #3069's list): the turns read before the
// first one arrive drawn with an estimated height and are measured once they are on screen, so the place of what the reader
// looks at moves again with each measure. The list pins that turn and its distance from the top of the view, and puts the
// scroll back from where the turn really is after every draw, until the reader scrolls themselves.

export type Pin = {
    key: string;
    // How far the turn's start is above the top of the view: the scroll position less the turn's start, when it was pinned.
    offset: number;
};

// A row that moved by less than this is left alone: the distance of a pin is rounded to the pixel when it is taken, and a list
// that settled must not be scrolled again, and again, by that rounding.
export const RoundingPx = 0.5;

// The scroll position that puts the pinned turn back where the reader saw it, given where its start is now (read from the
// row on screen, not from a height guessed); null when it already is there.
export function heldScrollTop(pin: Pin, startNow: number, scrollTop: number): number | null {
    const wanted = Math.max(0, startNow + pin.offset);
    return Math.abs(wanted - scrollTop) < RoundingPx ? null : wanted;
}
