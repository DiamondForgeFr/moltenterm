// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// One pour, from its first frame to its last (FR-CONV-008, #3171). The view asked for is whole under the one that leaves, which
// is cut along the lava's edge: only clip-path changes on it, so no view is resized or drawn again, and the one asked for has
// its clicks everywhere from the start (an element cut by a clip-path would miss those outside its cut). Loaded on demand
// (look-pour.ts).

import { drawLava, drawSteam, prepareClouds } from "./pour-draw";
import { canvasRatio, ease, edge, leavingClip, PourMs, SteamMs } from "./pour-geometry";

// must match the attribute conversation-layer.tsx puts on what leaves
const Leaving = ":scope > [data-pour-leaving]";
// A dark terminal that comes keeps its dark ground in the light theme (look-pour-view.tsx).
const DarkComing = ":scope > [data-mt-dark-surface]:not([data-pour-leaving])";
const Gone = "inset(100%)";

export type PlayingPour = {
    // The page no longer draws the view that left: its cut is taken off.
    uncover: () => void;
    // Ends the pour where it is, and leaves nothing of it.
    stop: () => void;
};

export function playPour({
    canvas,
    onPoured,
    onEnd,
    win = window,
}: {
    canvas: HTMLCanvasElement;
    // The lava has left the panel; the steam goes on.
    onPoured: () => void;
    // Nothing is left to draw, or nothing can be drawn.
    onEnd: () => void;
    win?: Pick<Window, "requestAnimationFrame" | "cancelAnimationFrame" | "devicePixelRatio"> & {
        ResizeObserver?: typeof ResizeObserver;
    };
}): PlayingPour {
    const doc = canvas.ownerDocument;
    const leaving = Array.from(canvas.parentElement.querySelectorAll<HTMLElement>(Leaving));
    const lightTheme = doc.documentElement.classList.contains("mt-light");
    const ground = lightTheme && canvas.parentElement.querySelector(DarkComing) == null ? "light" : "dark";
    let g: CanvasRenderingContext2D = null;
    let frame = 0;
    let start: number = null;
    let at = 0;
    let poured = false;
    let stopped = false;
    let w = 0;
    let h = 0;
    let ratio = 1;
    let starts: { el: HTMLElement; dx: number; dy: number }[] = [];
    let observer: ResizeObserver = null;

    const uncover = () => leaving.forEach((el) => el.style.removeProperty("clip-path"));
    const stop = () => {
        if (stopped) {
            return;
        }
        stopped = true;
        win.cancelAnimationFrame(frame);
        observer?.disconnect();
        canvas.removeEventListener("contextlost", finish);
        uncover();
        g?.setTransform(1, 0, 0, 1, 0, 0);
        g?.clearRect(0, 0, canvas.width, canvas.height);
    };
    function finish() {
        if (stopped) {
            return;
        }
        stop();
        onEnd();
    }
    const measure = () => {
        w = canvas.clientWidth;
        h = canvas.clientHeight;
        ratio = canvasRatio(w, h, win.devicePixelRatio);
        canvas.width = Math.round(w * ratio);
        canvas.height = Math.round(h * ratio);
        starts = leaving.map((el) => ({ el, dx: el.offsetLeft, dy: el.offsetTop }));
    };
    const draw = () => {
        g.setTransform(ratio, 0, 0, ratio, 0, 0);
        g.clearRect(0, 0, w, h);
        if (at < PourMs) {
            const pts = edge(ease(at / PourMs), w, h);
            starts.forEach(({ el, dx, dy }) => (el.style.clipPath = leavingClip(pts, h, dx, dy)));
            drawLava(g, pts, ratio);
        }
        drawSteam(g, at, w, h, ratio, ground);
    };
    // A pour that cannot go on gives the view asked for at once, rather than leave a half of each.
    const guarded = (step: () => void) => {
        try {
            step();
        } catch (e) {
            console.log("the pour of a look stopped", e);
            finish();
        }
    };
    const tick = (now: number) =>
        guarded(() => {
            // The first frame is the start: the time the page took to draw the view asked for is not cut from the pour.
            start ??= now;
            at = now - start;
            if (at >= PourMs + SteamMs) {
                finish();
                return;
            }
            if (at >= PourMs && !poured) {
                poured = true;
                leaving.forEach((el) => (el.style.clipPath = Gone));
                onPoured();
                if (stopped) {
                    return;
                }
            }
            draw();
            frame = win.requestAnimationFrame(tick);
        });

    guarded(() => {
        g = canvas.getContext("2d");
        if (g == null) {
            finish();
            return;
        }
        prepareClouds(doc);
        measure();
        canvas.addEventListener("contextlost", finish);
        if (win.ResizeObserver != null) {
            let first = true;
            observer = new win.ResizeObserver(() => {
                // An observer always speaks once when it starts, of the size just measured.
                if (first) {
                    first = false;
                    return;
                }
                guarded(() => {
                    measure();
                    draw();
                });
            });
            observer.observe(canvas);
        }
        frame = win.requestAnimationFrame(tick);
    });
    return { uncover, stop };
}
