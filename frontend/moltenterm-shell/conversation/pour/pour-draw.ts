// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The drawing of the pour (FR-CONV-008, #3171), on a canvas laid over the panel: the lava along its edge and the steam behind
// it. What never changes from one frame to the next (the strokes of the lava, the clouds of the steam) is prepared once.

import { Glow, heatAt, paint, Rgb, Steam, Tip } from "./pour-colours";
import { Body, CloudCount, makePuffs, makeRandom, Point, puffAt } from "./pour-geometry";

type Stroke = { up: number; width: number; style: string };

function lavaStrokes(): Stroke[] {
    const strokes: Stroke[] = [];
    // The light it throws on what it is about to cover.
    for (let i = 0; i < 18; i++) {
        strokes.push({ up: 0, width: 60 - i * 3, style: paint(Glow, 0.008 + i * 0.0022) });
    }
    // Its body, from the coldest, at the top, to the hottest, at the edge.
    for (let d = Body; d >= 0; d--) {
        const alpha = d < 26 ? 1 : Math.pow(1 - (d - 26) / (Body - 26), 2) * 0.2;
        strokes.push({ up: d, width: 6, style: paint(heatAt(Math.pow(d / Body, 0.7)), alpha) });
    }
    strokes.push({ up: -1, width: 2, style: paint(Tip) });
    return strokes;
}

const Strokes = lavaStrokes();

export function drawLava(g: CanvasRenderingContext2D, pts: Point[], ratio: number) {
    const line = new Path2D();
    pts.forEach(([x, y], i) => (i === 0 ? line.moveTo(x, y) : line.lineTo(x, y)));
    g.lineJoin = "round";
    g.lineCap = "round";
    for (const stroke of Strokes) {
        g.setTransform(ratio, 0, 0, ratio, 0, -stroke.up * ratio);
        g.lineWidth = stroke.width;
        g.strokeStyle = stroke.style;
        g.stroke(line);
    }
    g.setTransform(ratio, 0, 0, ratio, 0, 0);
}

const random = makeRandom();
const Puffs = makePuffs(random);
const CloudPx = 128;

function makeCloud(doc: Document, colour: Rgb): HTMLCanvasElement {
    const canvas = doc.createElement("canvas");
    canvas.width = CloudPx;
    canvas.height = CloudPx;
    const g = canvas.getContext("2d");
    for (let i = 0; i < 26; i++) {
        const angle = random() * 6.28;
        const far = random() * 26;
        const r = 16 + random() * 22;
        const x = CloudPx / 2 + Math.cos(angle) * far;
        const y = CloudPx / 2 + Math.sin(angle) * far;
        const soft = g.createRadialGradient(x, y, 0, x, y, r);
        soft.addColorStop(0, paint(colour, 0.055));
        soft.addColorStop(1, paint(colour, 0));
        g.fillStyle = soft;
        g.fillRect(0, 0, CloudPx, CloudPx);
    }
    return canvas;
}

let clouds: Record<"dark" | "light", HTMLCanvasElement[]> = null;

export function prepareClouds(doc: Document) {
    const set = (colour: Rgb) => Array.from({ length: CloudCount }, () => makeCloud(doc, colour));
    clouds ??= { dark: set(Steam.dark.colour), light: set(Steam.light.colour) };
}

export function drawSteam(
    g: CanvasRenderingContext2D,
    at: number,
    w: number,
    h: number,
    ratio: number,
    ground: "dark" | "light"
) {
    const set = clouds[ground];
    const strength = Steam[ground].strength;
    for (const puff of Puffs) {
        const now = puffAt(puff, at, w, h);
        if (now == null) {
            continue;
        }
        g.setTransform(ratio, 0, 0, ratio, now.x * ratio, now.y * ratio);
        g.rotate(now.angle);
        g.scale(0.82, 1.45);
        g.globalAlpha = now.opacity * strength;
        g.drawImage(set[puff.cloud], -now.size / 2, -now.size / 2, now.size, now.size);
    }
    g.globalAlpha = 1;
    g.setTransform(ratio, 0, 0, ratio, 0, 0);
}
