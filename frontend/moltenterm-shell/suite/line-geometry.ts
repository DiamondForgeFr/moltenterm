// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The geometry of a block's line gutter (#2629), kept apart from the DOM so that it is tested without a browser. A block
// measures its items in layout pixels (fractional, with any transform scale divided out), and this file turns those
// boxes into the holes cut in the block's surface and into the gaps cut in the line's own piece of the border. Every
// hole edge is snapped outward to a whole device pixel, so no anti-aliased edge of the hole leaves a border pixel showing.

// The block's border box in layout pixels, and where it sits on the screen (for the device-pixel grid).
export type Frame = { left: number; top: number; sx: number; sy: number; w: number; h: number };

// An item on the line: its box in the block's outer coordinates, its radius, and the clearance the gutter keeps round it
// (3 px for the tile, 4 px for the others).
export type Box = { x: number; y: number; w: number; h: number; r: number; clear: number };

export type Hole = { x0: number; y0: number; x1: number; y1: number; tl: number; tr: number; br: number; bl: number };

// A layout edge, moved outward to the device-pixel grid: a low edge goes down, a high edge up.
export function snapEdge(v: number, low: boolean, origin: number, scale: number, dpr: number): number {
    const screen = origin + v * scale;
    const grid = dpr > 0 ? dpr : 1;
    const snapped = low ? Math.floor(screen * grid) / grid : Math.ceil(screen * grid) / grid;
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

// The path of the block's surface with the holes cut out (evenodd: the outer rectangle, then each rounded hole).
export function holePath(frame: Frame, holes: Hole[]): string {
    const W = frame.w;
    const H = frame.h;
    const d: string[] = [`M0 0H${W}V${H}H0Z`];
    for (const h of holes) {
        const { x0, y0, x1, y1, tl, tr, br, bl } = h;
        d.push(
            `M${x0 + tl} ${y0}H${x1 - tr}A${tr} ${tr} 0 0 1 ${x1} ${y0 + tr}V${y1 - br}A${br} ${br} 0 0 1 ${x1 - br} ${y1}` +
                `H${x0 + bl}A${bl} ${bl} 0 0 1 ${x0} ${y1 - bl}V${y0 + tl}A${tl} ${tl} 0 0 1 ${x0 + tl} ${y0}Z`
        );
    }
    return d.join("");
}

// The block's surface mask: an SVG the size of the block's border box, opaque on the surface and empty in the holes.
export function blockMaskUrl(frame: Frame, holes: Hole[]): string {
    const W = frame.w;
    const H = frame.h;
    const svg =
        `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">` +
        `<path fill="#000" fill-rule="evenodd" d="${holePath(frame, holes)}"/></svg>`;
    return `url("data:image/svg+xml,${encodeURIComponent(svg)}")`;
}

// The gaps in the line's own piece of the border: each box cuts it from its left edge to its right edge, its clearance on
// each side, snapped outward. Overlapping gaps are merged; the result is a linear-gradient mask for the full width.
export function ruleMaskOf(frame: Frame, boxes: Box[], dpr: number): string {
    const gaps = boxes
        .map(
            (b) =>
                [
                    snapEdge(b.x - b.clear, true, frame.left, frame.sx, dpr),
                    snapEdge(b.x + b.w + b.clear, false, frame.left, frame.sx, dpr),
                ] as const
        )
        .filter(([, end]) => end > 0)
        .sort((p, q) => p[0] - q[0]);
    const stops: string[] = [];
    let at = 0;
    for (const [start, end] of gaps) {
        const from = Math.max(at, start);
        if (end <= from) {
            continue;
        }
        stops.push(`#000 ${at}px ${from}px`, `transparent ${from}px ${end}px`);
        at = end;
    }
    stops.push(`#000 ${at}px ${frame.w}px`);
    return `linear-gradient(to right, ${stops.join(", ")})`;
}
