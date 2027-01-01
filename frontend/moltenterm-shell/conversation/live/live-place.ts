// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Where the terminal's element goes for the rows of the agent's screen to stand in the message field's place (FR-CONV-011,
// #3221). The element keeps its size, so the agent hears of none: it is moved with a transform and cut to the rows that are
// shown, which also bounds what takes the mouse. It is never scaled, which would part the mouse from the cells. Pure, so the
// arithmetic is tested without a window; every length is a CSS pixel.

export const PadX = 14;
export const PadY = 12;
// What stays of the conversation over a tall screen, and the fewest rows a screen is given.
const PeekPx = 96;
const MinRows = 4;
// How high a screen whose start was not found may be: what is over it is not known to be the agent's.
const UnknownMaxPx = 300;

// Under this size of the panel, the head of the frame is one line: what the agent asks has the room.
const SlimWidth = 400;
const SlimHeight = 420;

export function slimHead(width: number, height: number): boolean {
    return width < SlimWidth || height < SlimHeight;
}

export type Cells = {
    // The top left corner of the first cell, from the terminal's element.
    left: number;
    top: number;
    width: number;
    height: number;
    cellWidth: number;
    cellHeight: number;
};

export type Box = { left: number; top: number; width: number; height: number };

// How wide the frame is: the column, or more, up to the stage, when the screen's words ask for it.
export function frameWidth(column: number, stage: number, cells: Cells, columns: number): number {
    const asked = Math.min(Math.ceil(columns * cells.cellWidth), cells.width) + 2 * PadX + 2;
    return Math.min(stage, Math.max(column, asked));
}

// The margin left and right of the cells: less than PadX where the panel is hardly wider than its terminal.
export function padOf(place: number, cells: Cells, columns: number): number {
    const words = Math.min(columns * cells.cellWidth, cells.width);
    return Math.max(0, Math.min(PadX, (place - words) / 2));
}

export function placeHeight(room: number, cells: Cells, rows: number, topKnown: boolean): number {
    const whole = Math.ceil(rows * cells.cellHeight) + 2 * PadY;
    const least = MinRows * cells.cellHeight + 2 * PadY;
    const most = Math.max(least, room - PeekPx);
    return Math.min(whole, topKnown ? most : Math.min(most, UnknownMaxPx));
}

export type Cut = { x: number; y: number; top: number; right: number; bottom: number; left: number };

// place: the box the rows show through. element: the terminal's, before it is moved. Both from the same corner.
export function cutOf(
    place: Box,
    scrollTop: number,
    element: Box,
    cells: Cells,
    rows: { first: number; count: number },
    pad: number,
    pixelRatio: number
): Cut {
    const first = cells.top + rows.first * cells.cellHeight;
    const over = Math.max(0, scrollTop - PadY);
    const shownTop = Math.max(0, PadY - scrollTop);
    const height = Math.max(0, Math.min(rows.count * cells.cellHeight - over, place.height - shownTop));
    const width = Math.min(cells.width, place.width - pad);
    // Between two pixels of the screen, every letter would blur.
    const whole = (v: number) => Math.round(v * pixelRatio) / pixelRatio;
    return {
        x: whole(place.left + pad - element.left - cells.left),
        y: whole(place.top + PadY - scrollTop - element.top - first),
        top: first + over,
        right: Math.max(0, element.width - cells.left - width),
        bottom: Math.max(0, element.height - first - over - height),
        left: cells.left,
    };
}

// The scroll that brings a row in view with its neighbours, the least there is.
export function scrollFor(row: number, scrollTop: number, height: number, cellHeight: number): number {
    const top = PadY + row * cellHeight;
    const lowest = top - cellHeight;
    const highest = top + 2 * cellHeight - height;
    return Math.max(0, Math.min(Math.max(scrollTop, highest), lowest));
}
