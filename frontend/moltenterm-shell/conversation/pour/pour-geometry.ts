// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The shape and the timing of the lava that pours down a panel when its look changes (FR-CONV-008, #3171), without a canvas:
// where its edge is, what of the leaving view is still to be seen under it, and where each puff of the steam behind it is. The
// numbers are the ones of the mockup the developer validated. Lengths are CSS pixels, times milliseconds, and p is how far the
// lava has come, from 0 (above the panel) to 1 (out by the bottom), whichever view is asked for.

export const PourMs = 1500;
// How long the steam goes on once the lava has left.
export const SteamMs = 1250;

const Tongues = 0.34;
// The lava's body above its edge, and what it starts above the panel and ends below it by.
export const Body = 92;
const Over = 60;
const Columns = 96;
// The leaving view shows from this much above the edge, under the lava, so that no gap opens between them.
const Overlap = 14;

const PuffLifeMs = 1250;
const PuffRise = 165;
const PuffCount = 230;
const PuffLateMs = 110;

export type Point = [x: number, y: number];

// It starts slowly, then keeps nearly the same pace: lava is thick, it does not fall.
export function ease(t: number): number {
    return (t < 0.22 ? (t * t) / 0.44 : t - 0.11) / 0.89;
}

// When the lava has come this far, from 0 to 1 of its time: the inverse of ease.
export function timeOf(p: number): number {
    const x = p * 0.89;
    return x < 0.11 ? Math.sqrt(x * 0.44) : x + 0.11;
}

// How late a column is on the fastest one, from 0 to 1: wide tongues, rounded at their end. u goes across the panel.
export function lag(u: number): number {
    const wide = 0.5 + 0.5 * Math.sin(u * 8.4 + 0.6);
    const fine = 0.5 + 0.5 * Math.sin(u * 19 + 2.1);
    return Math.pow(wide, 1.5) * 0.74 + fine * 0.26;
}

function fall(h: number): number {
    return h + Over * 2 + Body;
}

export function edge(p: number, w: number, h: number): Point[] {
    const pts: Point[] = [];
    for (let i = 0; i <= Columns; i++) {
        const u = i / Columns;
        const own = p * (1 + Tongues) - Tongues * lag(u) * Math.min(1, p * 4);
        const y = -Over + Math.max(0, Math.min(1, own)) * fall(h) + 4 * Math.sin(u * 23 + p * 6);
        pts.push([u * w, y]);
    }
    return pts;
}

// What is still to be seen of the view that leaves, as a clip-path: everything under the edge. dx and dy are where the clipped
// element starts in the panel.
export function leavingClip(pts: Point[], h: number, dx = 0, dy = 0): string {
    const floor = h + Over * 4;
    const area: Point[] = [
        [pts[0][0], floor],
        [pts[pts.length - 1][0], floor],
        ...pts.map(([x, y]): Point => [x, y - Overlap]).reverse(),
    ];
    return `polygon(${area.map(([x, y]) => `${(x - dx).toFixed(1)}px ${(y - dy).toFixed(1)}px`).join(",")})`;
}

// The same numbers in the same order each time, so that every pour gives the same steam.
export function makeRandom(seed = 7): () => number {
    let state = seed;
    return () => (state = (state * 16807) % 2147483647) / 2147483647;
}

export type Puff = {
    u: number;
    v: number;
    late: number;
    size: number;
    drift: number;
    turn: number;
    // Which of the prepared clouds it is drawn with.
    cloud: number;
    life: number;
};

export const CloudCount = 3;

export function makePuffs(random: () => number): Puff[] {
    return Array.from({ length: PuffCount }, () => ({
        u: random(),
        v: random(),
        late: random(),
        size: random(),
        drift: random() * 2 - 1,
        turn: random() * 6.28,
        cloud: Math.floor(random() * CloudCount),
        life: 0.7 + random() * 0.5,
    }));
}

export type PuffNow = { x: number; y: number; size: number; angle: number; opacity: number };

// Where a puff is, at ms after the pour started: born where the lava has just passed, it rises, spreads and fades. Null before
// it is born and once it is gone.
export function puffAt(puff: Puff, at: number, w: number, h: number): PuffNow {
    const y0 = puff.v * (h + 30);
    const own = (y0 + 20 + Over) / fall(h);
    const p = (own + Tongues * lag(puff.u)) / (1 + Tongues);
    const age = (at - timeOf(p) * PourMs - puff.late * PuffLateMs) / (PuffLifeMs * puff.life);
    if (age <= 0 || age >= 1) {
        return null;
    }
    const up = 1 - Math.pow(1 - age, 1.7);
    return {
        x: puff.u * w + puff.drift * 26 * up + 7 * Math.sin(age * 5 + puff.turn),
        y: y0 - up * PuffRise * (0.7 + puff.size * 0.6),
        size: 70 + puff.size * 50 + up * (130 + puff.size * 110),
        angle: puff.drift * (0.35 + age * 0.5),
        opacity: Math.min(1, age * 7) * Math.pow(1 - age, 1.4),
    };
}

// The canvas holds at most this many pixels: beyond, it is drawn at a lower ratio, which its soft shapes do not show.
export const MaxCanvasPixels = 6_400_000;

export function canvasRatio(w: number, h: number, screen: number): number {
    const area = w * h;
    return area <= 0 ? 1 : Math.min(screen || 1, Math.sqrt(MaxCanvasPixels / area));
}
