// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

import { readFileSync } from "fs";
import { join } from "path";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { StateMark } from "../state-mark";
import { SegmentedControl } from "./controls";
import { ToggleGroup } from "./suite";
import { InteractiveTip, TipHost, TipText, useInteractiveTip } from "./tips";

const Source = (file: string) => readFileSync(join(__dirname, file), "utf8");

describe("the suite's tips (#2642)", () => {
    it("draws nothing until an element asks for a tip", () => {
        expect(renderToStaticMarkup(<TipHost />)).toBe("");
    });

    it("says its words, with the figure an element asked to colour in its colour", () => {
        expect(renderToStaticMarkup(<TipText tip={{ text: "Copy the path" }} />)).toBe("Copy the path");
        const html = renderToStaticMarkup(
            <TipText tip={{ text: "Session used: 72 %\nResets in 1 h", accent: { text: "72 %", colour: "orange" } }} />
        );
        expect(html).toContain('<span class="df-tip-accent" style="color:orange" data-testid="tip-accent">72 %</span>');
        expect(html).toContain("Session used: ");
        expect(html).toContain("\nResets in 1 h");
        const absent = renderToStaticMarkup(<TipText tip={{ text: "Copy", accent: { text: "72 %", colour: "orange" } }} />);
        expect(absent).toBe("Copy");
    });

    it("is closed until a pause or the focus opens an interactive tip, which holds a link or a button", () => {
        const closed = {
            open: false,
            floating: null,
            getFloatingProps: () => ({}),
        } as unknown as Parameters<typeof InteractiveTip>[0]["tip"];
        expect(renderToStaticMarkup(<InteractiveTip tip={closed}>Report a problem</InteractiveTip>)).toBe("");
    });

    it("leaves an element that has nothing more to say alone: no focus opens its interactive tip (#3199)", () => {
        const heard = (enabled: boolean) => {
            let props: Record<string, unknown> = null;
            const Probe = () => {
                props = useInteractiveTip({ enabled }).getReferenceProps();
                return null;
            };
            renderToStaticMarkup(<Probe />);
            return Object.keys(props);
        };
        expect(heard(true)).toContain("onFocus");
        expect(heard(false)).not.toContain("onFocus");
        expect(heard(false)).not.toContain("aria-describedby");
    });

    it("stands a tip about an element with no box on the boxes it holds, and about any other on itself", () => {
        const source = Source("tips.tsx");
        expect(source).toContain('getComputedStyle(element).display !== "contents"');
        expect(source).toContain("refs.setPositionReference(stand)");
    });

    it("stands against the part that holds the element when the element asks for one (#2661)", () => {
        expect(Source("tips.tsx")).toContain("element={shown.anchor ?? shown.element}");
        expect(Source("tips-controller.ts")).toContain("TipAnchorAttr");
    });

    it("is drawn above every layer of the page, in the look of the command surfaces, from the kit's slots only", () => {
        const css = Source("tips.css").replace(/\/\*[\s\S]*?\*\//g, "");
        expect(css).toContain("z-index: var(--df-tip-z)");
        expect(css).toMatch(/--df-tip-z:\s*2147483647/);
        expect(css).toContain("pointer-events: none");
        expect(css).not.toMatch(/--mt-/);
        const tokens = readFileSync(join(__dirname, "..", "tokens.css"), "utf8");
        for (const slot of ["bg", "fg", "line", "shadow"]) {
            expect(tokens).toMatch(new RegExp(`--df-tip-${slot}:\\s*var\\(--mt-`));
        }
        expect(tokens).toMatch(/--df-text-tip:\s*var\(--mt-text-12\)/);
    });

    it("is served by one host at the root of every window that draws the shell", () => {
        const root = join(__dirname, "..", "..");
        for (const file of ["app/app.tsx", "builder/builder-app.tsx", "preview/preview.tsx"]) {
            const text = readFileSync(join(root, file), "utf8");
            expect(text.match(/<TipHost \/>/g), file).toHaveLength(1);
        }
    });
});

describe("the controls of the kit say their words in the suite's tip, never as the system tooltip (#2642)", () => {
    it("gives a segment, a toggle and a state mark their words as a tip", () => {
        const segmented = renderToStaticMarkup(
            <SegmentedControl
                label="Form"
                selected="full"
                segments={[
                    { value: "full", label: "Full", title: "Every row" },
                    { value: "minimal", label: "Minimal" },
                ]}
                onSelect={() => {}}
            />
        );
        expect(segmented).toContain('data-tip="Every row"');
        expect(segmented).not.toContain(" title=");

        const toggle = renderToStaticMarkup(
            <ToggleGroup
                label="Look"
                selected="a"
                options={[
                    { value: "a", label: "A", title: "The first look" },
                    { value: "b", label: "B" },
                ]}
                onSelect={() => {}}
            />
        );
        expect(toggle).toContain('data-tip="The first look"');
        expect(toggle).not.toContain(" title=");

        const mark = renderToStaticMarkup(<StateMark kind="running" label="Working" />);
        expect(mark).toContain('data-tip="Working"');
        expect(mark).toContain('aria-label="Working"');
        expect(mark).not.toContain(" title=");
        expect(renderToStaticMarkup(<StateMark kind="running" />)).not.toContain("data-tip");
    });
});
