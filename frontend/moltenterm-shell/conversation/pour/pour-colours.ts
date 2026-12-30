// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The colours of the pour (FR-CONV-008, #3171): a lit scene painted on a canvas, which reads no CSS token. The lava is the same
// in both themes; the steam is light over a dark view and dark over a light one, so that it reads and the text under it too.

export type Rgb = [r: number, g: number, b: number];

// The lava from its edge up, as it cools.
export const Heat: Rgb[] = [
    [255, 226, 150],
    [255, 158, 45],
    [238, 84, 10],
    [150, 30, 6],
    [60, 14, 6],
];
export const Glow: Rgb = [255, 96, 10];
export const Tip: Rgb = [255, 243, 207];

export const Steam = {
    dark: { colour: [226, 219, 211] as Rgb, strength: 0.47 },
    light: { colour: [122, 112, 104] as Rgb, strength: 0.4 },
};

export function heatAt(k: number): Rgb {
    const x = k * (Heat.length - 1);
    const i = Math.min(Heat.length - 2, Math.floor(x));
    return Heat[i].map((from, c) => Math.round(from + (Heat[i + 1][c] - from) * (x - i))) as Rgb;
}

export function paint(colour: Rgb, alpha = 1): string {
    return `rgba(${colour.join(",")},${alpha})`;
}
