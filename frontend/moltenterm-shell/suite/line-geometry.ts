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

// The outline of a chain of holes: the union of their boxes, stepped where their heights differ, with the corners of the
// two ends rounded as their own holes rounded them. A step inside the chain is a plain corner.
export function unionPath(chain: Hole[]): string {
    const xs = [...new Set(chain.flatMap((h) => [h.x0, h.x1]))].sort((a, b) => a - b);
    const spans: { x0: number; x1: number; top: number; bottom: number }[] = [];
    for (let i = 0; i + 1 < xs.length; i++) {
        const mid = (xs[i] + xs[i + 1]) / 2;
        const cover = chain.filter((h) => h.x0 <= mid && mid <= h.x1);
        if (cover.length === 0) {
            continue;
        }
        spans.push({
            x0: xs[i],
            x1: xs[i + 1],
            top: Math.min(...cover.map((h) => h.y0)),
            bottom: Math.max(...cover.map((h) => h.y1)),
        });
    }
    if (spans.length === 0) {
        return "";
    }
    const first = spans[0];
    const last = spans[spans.length - 1];
    const left = chain.filter((h) => h.x0 === first.x0);
    const right = chain.filter((h) => h.x1 === last.x1);
    const fit = (r: number, span: { x0: number; x1: number; top: number; bottom: number }) =>
        Math.max(0, Math.min(r, (span.bottom - span.top) / 2, span.x1 - span.x0));
    const tl = fit(left.find((h) => h.y0 === first.top)?.tl ?? 0, first);
    const bl = fit(left.find((h) => h.y1 === first.bottom)?.bl ?? 0, first);
    const tr = fit(right.find((h) => h.y0 === last.top)?.tr ?? 0, last);
    const br = fit(right.find((h) => h.y1 === last.bottom)?.br ?? 0, last);
    const d: string[] = [`M${n(first.x0 + tl)} ${n(first.top)}`];
    spans.forEach((span, i) => {
        if (i < spans.length - 1) {
            d.push(`H${n(span.x1)}V${n(spans[i + 1].top)}`);
            return;
        }
        d.push(
            `H${n(span.x1 - tr)}A${n(tr)} ${n(tr)} 0 0 1 ${n(span.x1)} ${n(span.top + tr)}V${n(span.bottom - br)}` +
                `A${n(br)} ${n(br)} 0 0 1 ${n(span.x1 - br)} ${n(span.bottom)}`
        );
    });
    for (let i = spans.length - 1; i >= 0; i--) {
        const span = spans[i];
        if (i > 0) {
            d.push(`H${n(span.x0)}V${n(spans[i - 1].bottom)}`);
            continue;
        }
        d.push(
            `H${n(span.x0 + bl)}A${n(bl)} ${n(bl)} 0 0 1 ${n(span.x0)} ${n(span.bottom - bl)}V${n(span.top + tl)}` +
                `A${n(tl)} ${n(tl)} 0 0 1 ${n(span.x0 + tl)} ${n(span.top)}Z`
        );
    }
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
