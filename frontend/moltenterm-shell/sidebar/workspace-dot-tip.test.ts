// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// One floating thing over the workspace dots (#2896): the row's letter hint and a dot's popover are never shown
// together. The tips' own controller and lookup run over a fake row built the way WorkspaceDots draws it, with the
// popover's own hover model, on the test's clock.

import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TipController } from "../suite/tips-controller";
import { FakeNode } from "../suite/tips-fixture";
import { HoverDelayMs, TipAttr, tipClaimed, TipOwnAttr, tipTargetOf, type TextTip } from "../suite/tips-model";
import { dotClaimsTip, DotPopoverDelayMs, DotPopoverHover, dotShowsPopover } from "./workspace-dot-popover-model";

beforeEach(() => {
    vi.useFakeTimers();
});
afterEach(() => {
    vi.useRealTimers();
});

const LetterHint = "Hold a letter to filter";

type DotSpec = { id: string; current: boolean; attention: number };

function makeRow(dots: DotSpec[]) {
    const page = new FakeNode();
    const row = page.add(new FakeNode({ [TipAttr]: LetterHint }));
    const nodes = new Map<string, { dot: FakeNode; face: FakeNode; spec: DotSpec }>();
    for (const spec of dots) {
        const claim = dotClaimsTip({ current: spec.current, attention: spec.attention }) ? { [TipOwnAttr]: "" } : {};
        const dot = row.add(new FakeNode({ "data-workspace-id": spec.id, ...claim }));
        const face = dot.add(new FakeNode());
        nodes.set(spec.id, { dot, face, spec });
    }
    return { page, row, nodes };
}

function makeScene(dots: DotSpec[]) {
    const { page, row, nodes } = makeRow(dots);
    const tips = new TipController<TextTip>({
        resolve: (node) => tipTargetOf(node as EventTarget, () => true),
        claimed: (node) => tipClaimed(node as EventTarget),
        onChange: () => {},
        describedBy: "tip-1",
        isFocusVisible: () => true,
    });
    let hoverId: string = null;
    const hover = new DotPopoverHover((id) => (hoverId = id));
    const popoverShown = () => {
        const node = hoverId == null ? null : nodes.get(hoverId);
        return (
            node != null &&
            dotShowsPopover({
                hovered: true,
                dragging: false,
                current: node.spec.current,
                attention: node.spec.attention,
            })
        );
    };
    const rowTipShown = () => tips.shown?.text === LetterHint;
    const steps: string[] = [];
    // Walks the clock a millisecond at a time, past both delays, and records any moment where both float.
    const walk = (ms: number) => {
        for (let i = 0; i < ms; i++) {
            vi.advanceTimersByTime(1);
            if (popoverShown() && rowTipShown()) {
                steps.push(`both at +${i + 1} ms`);
            }
        }
    };
    // The pointer lands on a dot's face, the way pointerover and pointerenter reach the tip host and the dot.
    const overDot = (id: string) => {
        const { face } = nodes.get(id);
        tips.pointerOut({ relatedTarget: face as unknown as EventTarget });
        hover.out();
        tips.pointerOver({ target: face as unknown as EventTarget, pointerType: "mouse" });
        hover.enter(id);
    };
    const overGap = () => {
        hover.out();
        tips.pointerOver({ target: row as unknown as EventTarget, pointerType: "mouse" });
    };
    return { page, row, nodes, tips, hover, overDot, overGap, walk, steps, popoverShown, rowTipShown };
}

const Wait = Math.max(HoverDelayMs, DotPopoverDelayMs) * 3;

describe("the row's letter hint and a dot's popover (#2896)", () => {
    it("a dot that answers a hover with its popover claims the tip, in every case the popover shows", () => {
        for (const current of [false, true]) {
            for (const attention of [0, 1, 3]) {
                for (const dragging of [false, true]) {
                    const shows = dotShowsPopover({ hovered: true, dragging, current, attention });
                    if (shows) {
                        expect(dotClaimsTip({ current, attention })).toBe(true);
                    }
                }
            }
        }
        expect(dotClaimsTip({ current: true, attention: 0 })).toBe(false);
    });

    it("hovering a dot shows its popover and never the row's tip, before, during and after both delays", () => {
        const scene = makeScene([
            { id: "a", current: false, attention: 0 },
            { id: "b", current: true, attention: 2 },
        ]);
        scene.overDot("a");
        scene.walk(Wait);
        expect(scene.popoverShown()).toBe(true);
        expect(scene.rowTipShown()).toBe(false);
        scene.overDot("b");
        scene.walk(Wait);
        expect(scene.popoverShown()).toBe(true);
        expect(scene.rowTipShown()).toBe(false);
        expect(scene.steps).toEqual([]);
    });

    it("closes a letter hint already open on the row as the pointer reaches a dot", () => {
        const scene = makeScene([{ id: "a", current: false, attention: 0 }]);
        scene.overGap();
        scene.walk(Wait);
        expect(scene.rowTipShown()).toBe(true);
        scene.overDot("a");
        expect(scene.rowTipShown()).toBe(false);
        scene.walk(Wait);
        expect(scene.popoverShown()).toBe(true);
        expect(scene.rowTipShown()).toBe(false);
        expect(scene.steps).toEqual([]);
    });

    it("keeps the letter hint on the row's free space and on the current dot at rest, which shows no popover", () => {
        const scene = makeScene([
            { id: "a", current: false, attention: 0 },
            { id: "b", current: true, attention: 0 },
        ]);
        scene.overGap();
        scene.walk(Wait);
        expect(scene.rowTipShown()).toBe(true);
        scene.overDot("a");
        scene.walk(Wait);
        scene.overGap();
        scene.walk(Wait);
        expect(scene.popoverShown()).toBe(false);
        expect(scene.rowTipShown()).toBe(true);
        scene.overDot("b");
        scene.walk(Wait);
        expect(scene.popoverShown()).toBe(false);
        expect(scene.rowTipShown()).toBe(true);
        expect(scene.steps).toEqual([]);
    });

    it("the dot of the side panel carries the claim, and the row keeps the letter hint", () => {
        const source = fs.readFileSync(path.join(__dirname, "sidebar-workspace-dots.tsx"), "utf8");
        const start = source.indexOf("function WorkspaceDot(");
        const body = source.slice(start, source.indexOf("\nfunction ", start + 1));
        expect(body).toContain(
            'const tipClaim = dotClaimsTip({ current, attention: attention.length }) ? { [TipOwnAttr]: "" } : null;'
        );
        expect(body).toContain("{...tipClaim}");
        expect(body).not.toMatch(/\bdata-tip=/);
        expect(source).toContain('data-tip={t("rail.letterHint")}');
    });
});
