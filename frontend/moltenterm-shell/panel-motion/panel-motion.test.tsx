// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Panel motion (FR-SHELL-112, #1349): the view pour, a panel's arrival and a working agent's turning light, one
// moment at a time, transform and opacity only, each with its still state under reduced motion (NFR-SHELL-027).

import { globalStore } from "@/app/store/jotaiStore";
import { readFileSync } from "fs";
import { renderToStaticMarkup } from "react-dom/server";
import { fileURLToPath } from "url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AgentStateInfo } from "../agent-state-model";
import { ArrivalDeps, ArrivalShownGraceMs, PanelArrival } from "./panel-arrival-model";
import { markPour, notifyViewPour, onViewPour, pourWaitMs, resetPourMomentForTest } from "./pour-moment";
import {
    logPourEnd,
    parseCssTime,
    playPour,
    PourAnimationId,
    PourFromOpacity,
    pourKeyframes,
    PourShiftPx,
} from "./view-pour";
import {
    isAgentWorking,
    snapTurnToGrid,
    TileAgentMark,
    withWorkingTitle,
    WorkingLight,
    WorkingLightSteps,
} from "./working-light";

const dir = fileURLToPath(new URL(".", import.meta.url));
const css = readFileSync(`${dir}panel-motion.css`, "utf8");
const tokensCss = readFileSync(`${dir}../tokens.css`, "utf8");
const sidebarSrc = ["sidebar-tiles.tsx", "sidebar-top-row.tsx"]
    .map((file) => readFileSync(`${dir}../sidebar/${file}`, "utf8"))
    .join("\n");

function keyframeBlocks(src: string): Map<string, string> {
    const blocks = new Map<string, string>();
    const re = /@keyframes\s+([\w-]+)\s*{/g;
    let m: RegExpExecArray;
    while ((m = re.exec(src)) != null) {
        let depth = 1;
        let i = re.lastIndex;
        while (depth > 0 && i < src.length) {
            if (src[i] === "{") depth++;
            if (src[i] === "}") depth--;
            i++;
        }
        blocks.set(m[1], src.slice(re.lastIndex, i - 1));
    }
    return blocks;
}

function functionSource(src: string, name: string): string {
    const start = src.indexOf(`function ${name}(`);
    expect(start, name).toBeGreaterThanOrEqual(0);
    return src.slice(start, src.indexOf("\n}\n", start));
}

type FakeAnimation = { id: string; cancel: () => void };

function fakeEl(opts: { base?: string; reduced?: boolean; running?: FakeAnimation[] } = {}) {
    const animate = vi.fn((frames: Keyframe[], options: KeyframeAnimationOptions) => ({ frames, options }) as any);
    const doc = {
        querySelector: (sel: string) => (sel === ".prefers-reduced-motion" && opts.reduced ? {} : null),
        defaultView: {
            matchMedia: () => ({ matches: false }),
            getComputedStyle: () => ({
                getPropertyValue: (name: string) =>
                    name === "--mt-duration-base"
                        ? (opts.base ?? "180ms")
                        : name === "--mt-ease"
                          ? " cubic-bezier(0.2, 0, 0, 1)"
                          : "",
            }),
        },
    };
    const el = { ownerDocument: doc, animate, getAnimations: () => opts.running ?? [] } as unknown as HTMLElement;
    return { el, animate };
}

afterEach(() => {
    resetPourMomentForTest();
});

describe("the view pour (FR-SHELL-112)", () => {
    it("reads the token's time", () => {
        expect(parseCssTime("180ms")).toBe(180);
        expect(parseCssTime(" 0.18s ")).toBe(180);
        expect(parseCssTime("0ms")).toBe(0);
        expect(parseCssTime("")).toBeNaN();
    });

    it("slides 8 px from the tiles' side and eases in from a visible opacity, with transform and opacity only", () => {
        expect(PourShiftPx).toBe(8);
        expect(pourKeyframes("x")).toEqual([
            { opacity: PourFromOpacity, transform: "translateX(-8px)" },
            { opacity: 1, transform: "none" },
        ]);
        // a switch never shows an empty or a black frame (#2375): the panels never start from nothing
        expect(PourFromOpacity).toBeGreaterThanOrEqual(0.5);
        expect(pourKeyframes("y")[0].transform).toBe("translateY(-8px)");
        for (const frame of [...pourKeyframes("x"), ...pourKeyframes("y")]) {
            expect(Object.keys(frame).sort()).toEqual(["opacity", "transform"]);
        }
    });

    it("plays over --mt-duration-base with --mt-ease, and holds the view's moment meanwhile", () => {
        const { el, animate } = fakeEl();
        const before = globalThis.performance.now();
        expect(playPour(el, "x")).not.toBeNull();
        expect(animate).toHaveBeenCalledTimes(1);
        expect(animate.mock.calls[0][1]).toEqual({
            duration: 180,
            easing: "cubic-bezier(0.2, 0, 0, 1)",
            id: PourAnimationId,
        });
        expect(pourWaitMs(before)).toBeGreaterThanOrEqual(180);
    });

    it("follows the token when it is slowed down", () => {
        const { el, animate } = fakeEl({ base: "2s" });
        playPour(el, "x");
        expect(animate.mock.calls[0][1].duration).toBe(2000);
    });

    it("replaces a pour still running", () => {
        const old = { id: PourAnimationId, cancel: vi.fn() };
        const other = { id: "something-else", cancel: vi.fn() };
        const { el } = fakeEl({ running: [old, other] });
        playPour(el, "x");
        expect(old.cancel).toHaveBeenCalled();
        expect(other.cancel).not.toHaveBeenCalled();
    });

    it("moves nothing under reduced motion, nor with a 0 duration", () => {
        const reduced = fakeEl({ reduced: true });
        expect(playPour(reduced.el, "x")).toBeNull();
        expect(reduced.animate).not.toHaveBeenCalled();
        const instant = fakeEl({ base: "0ms" });
        expect(playPour(instant.el, "x")).toBeNull();
        expect(instant.animate).not.toHaveBeenCalled();
        expect(pourWaitMs()).toBe(0);
    });

    it("logs its end with the content's opacity, so a switch left invisible shows which side did not end (#2419)", async () => {
        const main = { id: "main" };
        const doc = {
            getElementById: (id: string) => (id === "main" ? main : null),
            defaultView: { getComputedStyle: () => ({ opacity: "0.25" }) },
        };
        (main as any).ownerDocument = doc;
        const el = { ownerDocument: doc } as unknown as HTMLElement;
        const sent: string[] = [];
        logPourEnd({ finished: Promise.resolve() } as unknown as Animation, el, (m) => sent.push(m));
        logPourEnd({ finished: Promise.reject(new Error("cancelled")) } as unknown as Animation, el, (m) =>
            sent.push(m)
        );
        logPourEnd(null, el, (m) => sent.push(m));
        await Promise.resolve();
        await Promise.resolve();
        expect(sent.sort()).toEqual([
            "[#2419] pour cancelled, content opacity 0.25",
            "[#2419] pour finished, content opacity 0.25",
            "[#2419] pour not played, content opacity 0.25",
        ]);
    });

    it("never goes below 70 % under the switch picture: its dissolve shows a view that is already there (#2375)", () => {
        const { el, animate } = fakeEl();
        playPour(el, "x");
        const frames = animate.mock.calls[0][0] as Keyframe[];
        expect(frames[0].opacity).toBe(PourFromOpacity);
        expect(Math.min(...frames.map((f) => Number(f.opacity)))).toBeGreaterThanOrEqual(0.7);
    });

    it("tells its listeners once it started", () => {
        const cb = vi.fn();
        const stop = onViewPour(cb);
        notifyViewPour();
        stop();
        notifyViewPour();
        expect(cb).toHaveBeenCalledTimes(1);
    });
});

function arrivalDeps(showing: boolean) {
    const state = { showing, wait: 0 };
    const activity = new Set<() => void>();
    const pours = new Set<() => void>();
    const timers: { cb: () => void; ms: number; cancelled: boolean }[] = [];
    const deps: ArrivalDeps = {
        showing: () => state.showing,
        onActivity: (cb) => {
            activity.add(cb);
            return () => activity.delete(cb);
        },
        onPour: (cb) => {
            pours.add(cb);
            return () => pours.delete(cb);
        },
        waitMs: () => state.wait,
        later: (cb, ms) => {
            const timer = { cb, ms, cancelled: false };
            timers.push(timer);
            return () => {
                timer.cancelled = true;
            };
        },
    };
    return { state, deps, activity, pours, timers };
}

describe("a panel's arrival (FR-SHELL-112)", () => {
    it("plays for a panel added beside others, not for the first panel of a new view", () => {
        const { deps } = arrivalDeps(true);
        const model = PanelArrival.makeForTest(deps);
        model.note(["only"], 1);
        expect(globalStore.get(model.seqAtom("only"))).toBe(0);
        model.note(["b"], 2);
        expect(globalStore.get(model.seqAtom("b"))).toBeGreaterThan(0);
    });

    it("waits for the view's pour (one moment at a time)", () => {
        const { state, deps } = arrivalDeps(true);
        state.wait = 140;
        const model = PanelArrival.makeForTest(deps);
        model.note(["b"], 2);
        expect(model.delayMs("b")).toBe(140);
    });

    it("ends once its edge has run, and only for its own run", () => {
        const { deps } = arrivalDeps(true);
        const model = PanelArrival.makeForTest(deps);
        model.note(["b"], 2);
        const first = globalStore.get(model.seqAtom("b"));
        model.note(["b"], 3);
        model.done("b", first);
        expect(globalStore.get(model.seqAtom("b"))).toBeGreaterThan(first);
        model.done("b", globalStore.get(model.seqAtom("b")));
        expect(globalStore.get(model.seqAtom("b"))).toBe(0);
    });

    it("keeps a panel added while the view is off screen for the switch back, after its pour", () => {
        const { state, deps, pours } = arrivalDeps(false);
        const model = PanelArrival.makeForTest(deps);
        model.note(["b"], 2);
        expect(globalStore.get(model.seqAtom("b"))).toBe(0);
        state.showing = true;
        state.wait = 180;
        pours.forEach((cb) => cb());
        expect(globalStore.get(model.seqAtom("b"))).toBeGreaterThan(0);
        expect(model.delayMs("b")).toBe(180);
        expect(pours.size).toBe(0);
    });

    it("plays after a grace when the view comes back without a switch (a restored window)", () => {
        const { state, deps, activity, timers } = arrivalDeps(false);
        const model = PanelArrival.makeForTest(deps);
        model.note(["b"], 2);
        state.showing = true;
        activity.forEach((cb) => cb());
        expect(timers).toHaveLength(1);
        expect(timers[0].ms).toBe(ArrivalShownGraceMs);
        expect(globalStore.get(model.seqAtom("b"))).toBe(0);
        timers[0].cb();
        expect(globalStore.get(model.seqAtom("b"))).toBeGreaterThan(0);
        expect(activity.size).toBe(0);
    });
});

const working: AgentStateInfo = { blockid: "b1", agent: "claude", firstname: "Olivia", state: "working", version: 1 };
const waiting: AgentStateInfo = { blockid: "b1", agent: "claude", firstname: "Olivia", state: "waiting", version: 1 };

describe("a working agent's turning light (FR-SHELL-112)", () => {
    it("shows on the tile only while the agent works", () => {
        expect(isAgentWorking(working)).toBe(true);
        expect(isAgentWorking(waiting)).toBe(false);
        expect(isAgentWorking(null)).toBe(false);
        expect(renderToStaticMarkup(<WorkingLight on={true} />)).toMatch(
            /<span class="df-glow mt-working-light" data-on=""[^>]*aria-hidden="true"/
        );
        expect(renderToStaticMarkup(<WorkingLight on={false} />)).toBe("");
    });

    it("replaces the corner dot, keeping the state for assistive technologies and in the tooltip", () => {
        const mark = renderToStaticMarkup(<TileAgentMark info={working} />);
        expect(mark).toContain('class="sr-only"');
        expect(mark).toContain('role="img"');
        expect(mark).not.toContain("molten-tab-dot");
        expect(renderToStaticMarkup(<TileAgentMark info={waiting} />)).toContain("molten-tab-dot");
        expect(withWorkingTitle("Build", working)).toMatch(/^Build\n.+/);
        expect(withWorkingTitle("Build", waiting)).toBe("Build");
    });

    it("lights the view tiles and the top row's blocks, and lights the clicked one at a switch", () => {
        for (const name of ["Tile", "TopRowBlock"]) {
            const src = functionSource(sidebarSrc, name);
            expect(src, name).toContain("<WorkingLight on=");
            expect(src, name).toContain("<PourLight active={active} />");
        }
        expect(functionSource(sidebarSrc, "Tile")).toContain("<TileAgentMark info={identity.agent} />");
        expect(functionSource(sidebarSrc, "TopRowAgentMark")).toContain("<TileAgentMark info={identity.agent} />");
    });

    // #1388: lights started apart change on the same frames once snapped onto the shared grid of steps.
    it("snaps a turn's start onto the shared grid of steps, so lights change on the same frames", () => {
        const step = 8000 / WorkingLightSteps;
        const turn = (startTime: number, animationName = "df-glow-turn") => ({
            animationName,
            startTime,
            ready: Promise.resolve(null),
            effect: { getComputedTiming: () => ({ duration: 8000 }) } as unknown as AnimationEffect,
        });
        const a = turn(1000.4);
        const b = turn(1517.9);
        snapTurnToGrid(a);
        snapTurnToGrid(b);
        for (const t of [a, b]) {
            expect(Math.abs(t.startTime / step - Math.round(t.startTime / step))).toBeLessThan(1e-6);
        }
        expect(Math.abs(a.startTime - 1000.4)).toBeLessThanOrEqual(step / 2);
        expect(Math.abs(b.startTime - 1517.9)).toBeLessThanOrEqual(step / 2);

        const other = turn(1000.4, "mt-light-cool");
        snapTurnToGrid(other);
        expect(other.startTime).toBe(1000.4);
        const held = turn(null);
        snapTurnToGrid(held);
        expect(held.startTime).toBeNull();
    });
});

describe("panel motion's stylesheet (FR-SHELL-112, NFR-SHELL-027)", () => {
    it("animates transform and opacity only", () => {
        const blocks = keyframeBlocks(css);
        expect([...blocks.keys()].sort()).toEqual(["mt-arrival-out", "mt-arrival-run", "mt-light-cool", "mt-pour-lit"]);
        for (const [name, body] of blocks) {
            const props = [...body.matchAll(/([\w-]+)\s*:/g)].map((m) => m[1]);
            expect(props.length, name).toBeGreaterThan(0);
            for (const p of props) {
                expect(["opacity", "transform"], `${name}: ${p}`).toContain(p);
            }
        }
    });

    it("lights the tile and pours on the base duration with the molten ease", () => {
        expect(css).toMatch(
            /\.mt-pour-lit \{[^}]*animation: mt-pour-lit var\(--mt-duration-base\) var\(--mt-ease\) both;/
        );
    });

    it("turns the light in incandescent, 30 frames a second over --mt-duration-turn, held still off the active view", () => {
        expect(css).toMatch(/\.mt-working-light \{[^}]*--df-accent: var\(--mt-state-running\);/);
        expect(css).toMatch(
            new RegExp(
                `\\.mt-working-light::before \\{\\s*animation: df-glow-turn var\\(--mt-duration-turn\\) steps\\(${WorkingLightSteps}\\) infinite;`
            )
        );
        expect(WorkingLightSteps / 8).toBe(30);
        expect(css).toMatch(
            /:root\[data-mt-motion="still"\] \.mt-working-light::before \{\s*animation-play-state: paused;/
        );
        expect(css).toMatch(
            /\.mt-working-light\[data-cooling\] \{\s*animation: mt-light-cool var\(--mt-duration-cool\) var\(--mt-ease-cool\) both;/
        );
    });

    it("runs no other loop than the working light", () => {
        const loops = [...css.matchAll(/animation:[^;]*infinite/g)].map((m) => m[0]);
        expect(loops).toEqual(["animation: df-glow-turn var(--mt-duration-turn) steps(240) infinite"]);
    });

    it("stills each moment under the system's preference and MoltenTerm's own setting", () => {
        const media = css.slice(css.indexOf("@media (prefers-reduced-motion: reduce)"));
        const own = css.slice(css.indexOf(".prefers-reduced-motion .mt-pour-lit"));
        for (const block of [media, own]) {
            expect(block).toMatch(/\.mt-pour-lit \{\s*display: none;/);
            expect(block).toMatch(/\.mt-panel-arrival > span \{\s*animation: none;\s*background: var\(--mt-action\);/);
            expect(block).toMatch(/\.mt-panel-arrival \{\s*animation: mt-fade-out var\(--mt-duration-fade\) linear/);
            expect(block).toMatch(/\.mt-working-light::before \{\s*animation: none;/);
        }
    });

    it("defines the turn and the cool-down tokens, the cool-down instant under reduced motion", () => {
        expect(tokensCss).toMatch(/--mt-duration-turn: 8s;/);
        expect(tokensCss).toMatch(/--mt-duration-cool: 1600ms;/);
        expect(tokensCss).toMatch(/--mt-ease-cool: cubic-bezier\(0\.3, 0, 0\.1, 1\);/);
        const media = tokensCss.slice(tokensCss.indexOf("@media (prefers-reduced-motion: reduce)"));
        expect(media.slice(0, media.indexOf("}\n}"))).toContain("--mt-duration-cool: 0ms;");
        const own = tokensCss.slice(tokensCss.indexOf("\n.prefers-reduced-motion {"));
        expect(own.slice(0, own.indexOf("}"))).toContain("--mt-duration-cool: 0ms;");
    });
});

describe("the pour's moment", () => {
    it("is over once its time has passed", () => {
        const before = globalThis.performance.now();
        markPour(100);
        expect(pourWaitMs(before)).toBeGreaterThanOrEqual(100);
        expect(pourWaitMs(before + 1e9)).toBe(0);
    });
});
