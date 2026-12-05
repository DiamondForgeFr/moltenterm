// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The suite's meter (#2769): parts in order over a track with a ceiling marked on it, every part said in words under it. The
// kit says no word of its own and reads only the suite's slots.

import { readFileSync } from "fs";
import { Cpu } from "lucide-react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Meter, meterMarkAt, MeterPart, MeterTones, meterWidths } from "./meter";

const css = readFileSync(`${__dirname}/meter.css`, "utf8");

const parts: MeterPart[] = [
    { id: "heavy", tone: "running", value: 5.6, legend: "heavy work 5.6" },
    { id: "unqueued", tone: "warning", value: 1.6, legend: "unqueued 1.6" },
    { id: "other", tone: "neutral", value: 1.1, legend: "you and your apps 1.1" },
    { id: "free", tone: "free", value: 1.7, legend: "free 1.7" },
];

const draw = (more: Partial<React.ComponentProps<typeof Meter>> = {}) =>
    renderToStaticMarkup(
        <Meter
            name="Processor"
            icon={Cpu}
            summary="8.3 cores of 10"
            total={10}
            parts={parts}
            mark={{ at: 7, tip: "Heavy-work ceiling: 7 cores of 10" }}
            label="Processor: heavy work 5.6, unqueued 1.6, you and your apps 1.1, free 1.7"
            {...more}
        />
    );

describe("the widths of the parts", () => {
    it("shares the track out by value over the total, in the order given", () => {
        const rounded = (widths: number[]) => widths.map((w) => Math.round(w * 1e9) / 1e9);
        expect(rounded(meterWidths(10, parts))).toEqual([56, 16, 11, 17]);
        expect(rounded(meterWidths(64, [{ value: 8.4 }, { value: 32 }]))).toEqual([13.125, 50]);
    });

    it("never fills more than the track: a part that passes the total is scaled with the others", () => {
        const widths = meterWidths(10, [{ value: 8 }, { value: 6 }]);
        expect(widths.reduce((a, b) => a + b, 0)).toBeCloseTo(100, 10);
        expect(widths[0] / widths[1]).toBeCloseTo(8 / 6, 10);
    });

    it("reads a negative value or a missing total as nothing", () => {
        expect(meterWidths(10, [{ value: -3 }, { value: 5 }])).toEqual([0, 50]);
        expect(meterWidths(0, parts)).toEqual([0, 0, 0, 0]);
        expect(meterWidths(-4, parts)).toEqual([0, 0, 0, 0]);
        expect(meterWidths(10, [])).toEqual([]);
    });

    it("keeps the ceiling's mark on the track", () => {
        expect(meterMarkAt(10, 7)).toBe(70);
        expect(meterMarkAt(64, 51.2)).toBeCloseTo(80, 10);
        expect(meterMarkAt(10, 14)).toBe(100);
        expect(meterMarkAt(10, -1)).toBe(0);
        expect(meterMarkAt(0, 3)).toBe(0);
    });
});

describe("the meter's markup", () => {
    it("draws the head, the track and the legend, and says the parts in words to assistive technology", () => {
        const html = draw();
        expect(html).toContain('class="df-meter"');
        expect(html).toContain('<span class="df-meter-name">Processor</span>');
        expect(html).toContain('<span class="df-meter-sum">8.3 cores of 10</span>');
        expect(html).toContain('role="img"');
        expect(html).toContain('aria-label="Processor: heavy work 5.6, unqueued 1.6, you and your apps 1.1, free 1.7"');
        expect(html.match(/class="df-meter-legend-item"/g)).toHaveLength(4);
        for (const legend of parts.map((p) => p.legend)) {
            expect(html).toContain(legend);
        }
    });

    it("draws a part per tone with its share of the track, and the free part only in the legend", () => {
        const html = draw();
        expect(html).toContain('data-part="running" style="width:56.00%"');
        expect(html).toContain('data-part="warning" style="width:16.00%"');
        expect(html).toContain('data-part="neutral" style="width:11.00%"');
        expect(html.match(/class="df-meter-part"/g)).toHaveLength(3);
        expect(html.match(/class="df-meter-swatch" data-part="free"/g)).toHaveLength(1);
        expect(html).not.toContain('class="df-meter-part" data-part="free"');
    });

    it("marks the ceiling with its tip, and draws no mark without one", () => {
        expect(draw()).toContain(
            'class="df-meter-mark" style="left:70.00%" data-tip="Heavy-work ceiling: 7 cores of 10"'
        );
        expect(draw({ mark: undefined })).not.toContain("df-meter-mark");
    });

    it("draws no icon or summary that it was not given", () => {
        const html = draw({ icon: undefined, summary: undefined });
        expect(html).not.toContain("df-meter-icon");
        expect(html).not.toContain("df-meter-sum");
    });

    it("takes the caller's attributes and class", () => {
        const html = draw({ className: "mine", "data-testid": "cpu" } as never);
        expect(html).toContain('class="df-meter mine"');
        expect(html).toContain('data-testid="cpu"');
    });
});

describe("the meter's look", () => {
    it("gives every tone a part and a legend key, and the free one an outline only", () => {
        for (const tone of MeterTones.filter((t) => t !== "free")) {
            expect(css, tone).toContain(`.df-meter-part[data-part="${tone}"]`);
            expect(css, tone).toContain(`.df-meter-swatch[data-part="${tone}"]`);
        }
        expect(css).toContain('.df-meter-swatch[data-part="free"] {\n        box-shadow: inset 0 0 0 1px');
        expect(css).not.toContain('.df-meter-part[data-part="free"]');
    });

    it("reads only the suite's slots: the heat scale, the veil and the text slots, no colour of its own", () => {
        const body = css.replace(/\/\*[\s\S]*?\*\//g, "");
        expect(body).not.toMatch(/#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(|(?<![\w-])(?:white|black)(?![\w-])/);
        expect(body).not.toMatch(/var\(--mt-/);
        expect(body).toContain("var(--df-state-running)");
        expect(body).toContain("var(--df-state-warning)");
        expect(body).toContain("var(--df-veil)");
    });

    it("stands the legend in words, wrapped, and never lets a part rest on its colour alone", () => {
        expect(css).toMatch(/\.df-meter-legend \{[^}]*flex-wrap: wrap;/);
        expect(css).toContain(".df-meter-swatch {");
    });
});
