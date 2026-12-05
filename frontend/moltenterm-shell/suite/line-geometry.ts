// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The geometry of a block's line gutter (#2629), kept apart from the DOM so that it is tested without a browser. A block
// measures its items in layout pixels (fractional, with any transform scale divided out), and this file turns those
// boxes into the holes cut in the block's surface and into the gaps cut in the line's own piece of the border. Every
// hole edge is snapped outward to a whole device pixel, so no anti-aliased edge of the hole leaves a border pixel showing.
// The cuts are clip paths in the layout's own coordinates, never an image: a mask image is painted into the box snapped to
// the pixel grid and scaled to fit it, which moves a hole's edge off the grid by up to a pixel at some widths and leaves a
// line of the border showing in the gutter.

// The block's border box in layout pixels, and where it sits on the screen (for the device-pixel grid).
export type Frame = { left: number; top: number; sx: number; sy: number; w: number; h: number };

// An item on the line: its box in the block's outer coordinates, its radius, and the clearance the gutter keeps round it
// (3 px for the tile, 4 px for the others).
export type Box = { x: number; y: number; w: number; h: number; r: number; clear: number };

export type Hole = { x0: number; y0: number; x1: number; y1: number; tl: number; tr: number; br: number; bl: number };

// How far a clip path reaches past the box it clips: the clip never meets the box's own edge, so its anti-aliasing never
// touches the surface's.
const Bleed = 2;

// Two holes closer than this are one: the strip of surface left between them would be a line of the border standing alone.
const SliverGap = 2;

// The numbers of a path, to a 1/64 px: the precision of layout, with no exponent in the text.
function n(v: number): string {
    return String(Math.round(v * 64) / 64);
}

// A layout edge, moved outward to the device-pixel grid: a low edge goes down, a high edge up.
export function snapEdge(v: number, low: boolean, origin: number, scale: number, dpr: number): number {
    const screen = origin + v * scale;
    const grid = dpr > 0 ? dpr : 1;
    const snapped = low ? Math.floor(screen * grid + 1e-6) / grid : Math.ceil(screen * grid - 1e-6) / grid;
    return (snapped - origin) / scale;
}

// The hole round an item, in the block's outer coordinates. A corner is rounded only where it lies inside the block: a
// corner beyond the block's edge (the tile's overhang, a bar on the right border) stays square, so the side border that
// runs under it is cut straight through and never left as a sliver at the corner.
export function holeOf(box: Box, frame: Frame, dpr: number): Hole {
    const W = frame.w;
    const H = frame.h;
    const x0 = snapEdge(box.x - box.clear, true, frame.left, frame.sx, dpr);
    const y0 = snapEdge(box.y - box.clear, true, frame.top, frame.sy, dpr);
    const x1 = snapEdge(box.x + box.w + box.clear, false, frame.left, frame.sx, dpr);
    const y1 = snapEdge(box.y + box.h + box.clear, false, frame.top, frame.sy, dpr);
    const reach = Math.min(box.r + box.clear, (x1 - x0) / 2, (y1 - y0) / 2);
    return {
        x0,
        y0,
        x1,
        y1,
        tl: x0 > 0 && y0 > 0 ? reach : 0,
        tr: x1 < W && y0 > 0 ? reach : 0,
        br: x1 < W && y1 < H ? reach : 0,
        bl: x0 > 0 && y1 < H ? reach : 0,
    };
}

function overlapsInY(a: { y0: number; y1: number }, b: { y0: number; y1: number }): boolean {
    return a.y0 < b.y1 && b.y0 < a.y1;
}

// The holes that meet are one shape: a path that cut each on its own would fill the part they share again (evenodd), and
// leave a sliver of surface where they almost touch. A chain is built left to right; a hole that starts within SliverGap
// of the chain's right end joins it, and the chain's right end is brought up to it, so no sliver is left.
export function chainHoles(holes: Hole[]): Hole[][] {
    const chains: Hole[][] = [];
    for (const hole of [...holes].sort((a, b) => a.x0 - b.x0)) {
        const chain = chains.find((c) => {
            const end = Math.max(...c.map((h) => h.x1));
            return hole.x0 - end < SliverGap && c.some((h) => overlapsInY(h, hole));
        });
        if (chain == null) {
            chains.push([hole]);
            continue;
        }
        const last = chain.reduce((a, b) => (b.x1 > a.x1 ? b : a));
        if (hole.x0 > last.x1) {
            chain[chain.indexOf(last)] = { ...last, x1: hole.x0 };
        }
        chain.push(hole);
    }
    return chains;
}

// One side of a hole's outline, as a function of x: its top edge (the two top corners' arcs and the straight run between
// them) or its bottom edge. `arc` names the corner whose arc covers x, so a piece of it is drawn as an arc.
type Side = "top" | "bottom";

function arcAt(h: Hole, side: Side, x: number): { r: number; cx: number; cy: number } | null {
    const [left, right] = side === "top" ? [h.tl, h.tr] : [h.bl, h.br];
    const cyOf = (r: number) => (side === "top" ? h.y0 + r : h.y1 - r);
    if (left > 0 && x < h.x0 + left) {
        return { r: left, cx: h.x0 + left, cy: cyOf(left) };
    }
    if (right > 0 && x > h.x1 - right) {
        return { r: right, cx: h.x1 - right, cy: cyOf(right) };
    }
    return null;
}

function edgeAt(h: Hole, side: Side, x: number): number {
    const arc = arcAt(h, side, x);
    if (arc == null) {
        return side === "top" ? h.y0 : h.y1;
    }
    const dx = x - arc.cx;
    const dy = Math.sqrt(Math.max(0, arc.r * arc.r - dx * dx));
    return side === "top" ? arc.cy - dy : arc.cy + dy;
}

// Which hole draws one side of the union at x: the highest top, the lowest bottom.
function ownerAt(chain: Hole[], side: Side, x: number): Hole | null {
    let best: Hole | null = null;
    let bestY = 0;
    for (const h of chain) {
        if (x < h.x0 || x > h.x1) {
            continue;
        }
        const y = edgeAt(h, side, x);
        if (best == null || (side === "top" ? y < bestY : y > bestY)) {
            best = h;
            bestY = y;
        }
    }
    return best;
}

// The pieces of one side of the union, left to right: on each piece one hole draws the side, with one smooth part of its
// outline (a straight run or a corner's arc). Pieces are cut at every hole's corners and ends, and where two holes' edges
// cross, found by bisection between samples.
function sidePieces(chain: Hole[], side: Side): { x0: number; x1: number; hole: Hole }[] {
    const marks = new Set<number>();
    for (const h of chain) {
        const [left, right] = side === "top" ? [h.tl, h.tr] : [h.bl, h.br];
        [h.x0, h.x0 + left, h.x1 - right, h.x1].forEach((x) => marks.add(x));
    }
    const xs = [...marks].sort((a, b) => a - b);
    const cuts: number[] = [xs[0]];
    const Samples = 16;
    for (let i = 0; i + 1 < xs.length; i++) {
        const a = xs[i];
        const b = xs[i + 1];
        if (b - a < 1e-9) {
            continue;
        }
        let prevX = a + (b - a) / (2 * Samples);
        let prev = ownerAt(chain, side, prevX);
        for (let k = 1; k < Samples; k++) {
            const x = a + ((k + 0.5) * (b - a)) / Samples;
            const owner = ownerAt(chain, side, x);
            if (owner !== prev && owner != null && prev != null) {
                let lo = prevX;
                let hi = x;
                for (let it = 0; it < 50; it++) {
                    const mid = (lo + hi) / 2;
                    if (ownerAt(chain, side, mid) === prev) {
                        lo = mid;
                    } else {
                        hi = mid;
                    }
                }
                cuts.push((lo + hi) / 2);
            }
            prevX = x;
            prev = owner;
        }
        cuts.push(b);
    }
    const pieces: { x0: number; x1: number; hole: Hole }[] = [];
    for (let i = 0; i + 1 < cuts.length; i++) {
        const hole = ownerAt(chain, side, (cuts[i] + cuts[i + 1]) / 2);
        if (hole == null || cuts[i + 1] - cuts[i] < 1e-9) {
            continue;
        }
        const back = pieces[pieces.length - 1];
        const sameArc =
            back != null &&
            back.hole === hole &&
            back.x1 === cuts[i] &&
            arcAt(hole, side, (back.x0 + back.x1) / 2)?.cx === arcAt(hole, side, (cuts[i] + cuts[i + 1]) / 2)?.cx;
        if (sameArc) {
            back.x1 = cuts[i + 1];
            continue;
        }
        pieces.push({ x0: cuts[i], x1: cuts[i + 1], hole });
    }
    return pieces;
}

// The outline of a chain of holes: the union of their rounded shapes (#2636), never their bounding box. The top runs
// left to right along the highest of the holes' top edges, the bottom back along the lowest of their bottom edges, each
// piece drawn as its own hole draws it: a corner stays the arc of its hole, centred on the hole's snapped box, and where
// two holes meet the outline turns in between their two curves instead of bridging them with a square corner.
export function unionPath(chain: Hole[]): string {
    if (chain.length === 0) {
        return "";
    }
    const top = sidePieces(chain, "top");
    const bottom = sidePieces(chain, "bottom").reverse();
    if (top.length === 0 || bottom.length === 0) {
        return "";
    }
    const d: string[] = [];
    let y = 0;
    const to = (hole: Hole, side: Side, from: number, x: number) => {
        const start = edgeAt(hole, side, from);
        if (Math.abs(start - y) > 1e-3) {
            d.push(`V${n(start)}`);
        }
        const end = edgeAt(hole, side, x);
        const arc = arcAt(hole, side, (from + x) / 2);
        d.push(arc == null ? `H${n(x)}` : `A${n(arc.r)} ${n(arc.r)} 0 0 1 ${n(x)} ${n(end)}`);
        y = end;
    };
    y = edgeAt(top[0].hole, "top", top[0].x0);
    d.push(`M${n(top[0].x0)} ${n(y)}`);
    for (const p of top) {
        to(p.hole, "top", p.x0, p.x1);
    }
    for (const p of bottom) {
        to(p.hole, "bottom", p.x1, p.x0);
    }
    d.push("Z");
    return d.join("");
}

// The block's surface and border with a rounded hole round each item: a clip path in the block's border-box coordinates
// (the box of its ::before). It reaches past the box by Bleed, and each cut is a closed shape of its own (evenodd).
export function surfaceClip(frame: Frame, holes: Hole[]): string {
    const outer = `M${-Bleed} ${-Bleed}H${n(frame.w + Bleed)}V${n(frame.h + Bleed)}H${-Bleed}Z`;
    return `path(evenodd, "${outer}${chainHoles(holes).map(unionPath).join("")}")`;
}

// The gaps in the line's own piece of the border: each box cuts it from its left edge to its right edge, its clearance on
// each side, snapped outward. Gaps that meet are one. The line is 1 px tall, and the clip is taller, so the clip never
// meets the line's edge, wherever the line falls on the pixel grid.
export function ruleClip(frame: Frame, boxes: Box[], dpr: number): string {
    const gaps = boxes
        .map(
            (b) =>
                [
                    snapEdge(b.x - b.clear, true, frame.left, frame.sx, dpr),
                    snapEdge(b.x + b.w + b.clear, false, frame.left, frame.sx, dpr),
                ] as [number, number]
        )
        .filter(([, end]) => end > 0)
        .sort((p, q) => p[0] - q[0]);
    const merged: [number, number][] = [];
    for (const gap of gaps) {
        const back = merged[merged.length - 1];
        if (back != null && gap[0] - back[1] < SliverGap) {
            back[1] = Math.max(back[1], gap[1]);
            continue;
        }
        merged.push([gap[0], gap[1]]);
    }
    const rects: string[] = [];
    let at = -Bleed;
    for (const [start, end] of merged) {
        if (start > at) {
            rects.push(`M${n(at)} -1H${n(start)}V2H${n(at)}Z`);
        }
        at = Math.max(at, end);
    }
    if (at < frame.w + Bleed) {
        rects.push(`M${n(at)} -1H${n(frame.w + Bleed)}V2H${n(at)}Z`);
    }
    return `path("${rects.length > 0 ? rects.join("") : "M0 0Z"}")`;
}
