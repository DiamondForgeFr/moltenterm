// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

import { readFileSync } from "fs";
import { join } from "path";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { nextSegment, SegmentedControl, Switch, SwitchTrack } from "./controls";
import { SearchField, SelectField, TextArea, TextField } from "./fields";

const KitDir = __dirname;

describe("the suite's form fields (#2644)", () => {
    it("draws a text field with the one recipe, a size, a fill and a mono face on request", () => {
        const plain = renderToStaticMarkup(<TextField aria-label="Name" defaultValue="a" />);
        expect(plain).toContain('<input type="text" aria-label="Name" class="df-input"');
        expect(plain).not.toContain("data-");
        const lg = renderToStaticMarkup(<TextField size="lg" fill="sunk" mono className="w-full" />);
        expect(lg).toContain('class="df-input w-full"');
        expect(lg).toContain('data-size="lg"');
        expect(lg).toContain('data-fill="sunk"');
        expect(lg).toContain('data-mono=""');
        expect(renderToStaticMarkup(<TextField size="md" />)).not.toContain("data-size");
    });

    it("lets a field be another kind of input, the type the caller gives", () => {
        expect(renderToStaticMarkup(<TextField type="password" />)).toContain('type="password"');
    });

    it("draws a text area and a native select on the same recipe", () => {
        expect(renderToStaticMarkup(<TextArea rows={2} />)).toContain('class="df-input df-textarea"');
        const select = renderToStaticMarkup(
            <SelectField aria-label="Branch" value="b" onChange={() => {}}>
                <option value="a">A</option>
                <option value="b">B</option>
            </SelectField>
        );
        expect(select).toContain('<select aria-label="Branch" class="df-select">');
        expect(select.match(/<option/g)).toHaveLength(2);
    });

    it("draws a search field: the magnifier, a search input, and a clear button only while it holds text", () => {
        const empty = renderToStaticMarkup(
            <SearchField
                aria-label="Search"
                placeholder="Search"
                value=""
                onChange={() => {}}
                onClear={() => {}}
                clearLabel="Clear"
            />
        );
        expect(empty).toContain('class="df-search"');
        expect(empty).toContain("<svg");
        expect(empty).toContain('type="search"');
        expect(empty).toContain('class="df-search-input"');
        expect(empty).not.toContain("df-search-clear");
        const filled = renderToStaticMarkup(
            <SearchField aria-label="Search" value="ab" onChange={() => {}} onClear={() => {}} clearLabel="Clear" />
        );
        expect(filled).toContain('class="df-search-clear" aria-label="Clear"');
        const bare = renderToStaticMarkup(<SearchField aria-label="Search" value="ab" onChange={() => {}} />);
        expect(bare).not.toContain("df-search-clear");
    });

    it("holds labels between the magnifier and the input, and counts as filled while they hold the query (#3003)", () => {
        const labelled = renderToStaticMarkup(
            <SearchField
                aria-label="Search"
                value=""
                before={<span className="x-label">#2969</span>}
                filled
                onChange={() => {}}
                onClear={() => {}}
                clearLabel="Clear"
            />
        );
        expect(labelled).toContain('data-labelled=""');
        expect(labelled.indexOf("<svg")).toBeLessThan(labelled.indexOf("x-label"));
        expect(labelled.indexOf("x-label")).toBeLessThan(labelled.indexOf('class="df-search-input"'));
        expect(labelled).toContain('class="df-search-clear" aria-label="Clear"');
        const plain = renderToStaticMarkup(
            <SearchField aria-label="Search" value="" onChange={() => {}} onClear={() => {}} clearLabel="Clear" />
        );
        expect(plain).not.toContain("data-labelled");
        expect(plain).not.toContain("df-search-clear");
        const unfilled = renderToStaticMarkup(
            <SearchField aria-label="Search" value="ab" filled={false} onChange={() => {}} onClear={() => {}} />
        );
        expect(unfilled).not.toContain("df-search-clear");
    });

    it("reads its look from slots, with the field's line and focus drawn once", () => {
        const css = readFileSync(join(KitDir, "fields.css"), "utf8");
        expect(css).toMatch(
            /\.df-input,\s*\.df-select,\s*\.df-search \{[^}]*border: 1px solid var\(--df-field-line\);/
        );
        expect(css).toMatch(
            /\.df-search:focus-within \{[^}]*border-color: var\(--df-accent-ink, var\(--df-accent\)\);/
        );
        const code = css.replace(/\/\*[\s\S]*?\*\//g, "");
        expect(code).not.toMatch(/var\(--mt-|#[0-9a-f]{3,8}\b/i);
    });
});

describe("the suite's switch (#2644)", () => {
    it("draws the track alone, on or off", () => {
        expect(renderToStaticMarkup(<SwitchTrack on />)).toBe(
            '<span class="df-switch" data-on="" aria-hidden="true"></span>'
        );
        expect(renderToStaticMarkup(<SwitchTrack on={false} />)).toBe(
            '<span class="df-switch" aria-hidden="true"></span>'
        );
    });

    it("draws a switch button: role and state first, the caller's attributes after, the track then the label", () => {
        const alone = renderToStaticMarkup(
            <Switch on={false} onChange={() => {}} aria-label="Quiet hours" data-testid="q" />
        );
        expect(alone).toBe(
            '<button type="button" role="switch" aria-checked="false" aria-label="Quiet hours" data-testid="q" class="df-switch-btn" data-bare=""><span class="df-switch" aria-hidden="true"></span></button>'
        );
        const labelled = renderToStaticMarkup(
            <Switch on onChange={() => {}} disabled className="text-12">
                Blur
            </Switch>
        );
        expect(labelled).toContain('role="switch" aria-checked="true" disabled=""');
        expect(labelled).toContain('class="df-switch-btn text-12"');
        expect(labelled).not.toContain("data-bare");
        expect(labelled).toMatch(/<span class="df-switch" data-on="" aria-hidden="true"><\/span>Blur<\/button>$/);
    });

    it("draws one track: the knob, the accent when on, and a light theme's own knob", () => {
        const css = readFileSync(join(KitDir, "controls.css"), "utf8");
        expect(css).toMatch(/\.df-switch \{[^}]*width: 26px;\s*height: 16px;/);
        expect(css).toMatch(/\.df-switch\[data-on\] \{\s*background: var\(--df-accent-ink, var\(--df-accent\)\);/);
        expect(css).toContain("background: var(--df-switch-knob-on, var(--df-text));");
        const tokens = readFileSync(join(KitDir, "..", "tokens.css"), "utf8");
        expect(tokens).toContain("--df-switch-knob-on: var(--mt-surface-2);");
    });
});

describe("the suite's segmented control (#2644)", () => {
    const segments = [
        { value: "notify", label: "Notify" },
        { value: "quiet", label: "Quiet", title: "Only the bell" },
        { value: "off", label: "Off" },
    ];

    it("draws a radio group with one tab stop on the chosen segment", () => {
        const html = renderToStaticMarkup(
            <SegmentedControl
                label="Delivery"
                segments={segments}
                selected="quiet"
                onSelect={() => {}}
                className="ml-auto"
            />
        );
        expect(html).toContain('role="radiogroup" aria-label="Delivery" data-role="segmented"');
        expect(html).toContain('class="df-seg ml-auto"');
        expect(
            [...html.matchAll(/aria-checked="(true|false)"[^>]*tabindex="(-?\d)"/g)].map((m) => [m[1], m[2]])
        ).toEqual([
            ["false", "-1"],
            ["true", "0"],
            ["false", "-1"],
        ]);
        expect(html).toContain('data-tip="Only the bell"');
        expect(html).not.toContain("title=");
    });

    it("gives the first segment the tab stop while nothing is chosen", () => {
        const html = renderToStaticMarkup(
            <SegmentedControl label="Delivery" segments={segments} selected={"" as string} onSelect={() => {}} />
        );
        expect([...html.matchAll(/tabindex="(-?\d)"/g)].map((m) => m[1])).toEqual(["0", "-1", "-1"]);
    });

    it("draws the tabs of a panel as a tab list, the chosen tab selected", () => {
        const html = renderToStaticMarkup(
            <SegmentedControl variant="tabs" label="Pipeline" segments={segments} selected="off" onSelect={() => {}} />
        );
        expect(html).toContain('role="tablist" aria-label="Pipeline"');
        expect(html.match(/role="tab"/g)).toHaveLength(3);
        expect(html).toContain('role="tab" aria-selected="true"');
        expect(html).not.toContain("aria-checked");
    });

    it("says a segment's title in the suite's tip, and carries a segment's test id and data", () => {
        const html = renderToStaticMarkup(
            <SegmentedControl
                label="Kind"
                size="sm"
                numeric
                segments={[{ value: "a", label: "A", title: "Tip", testId: "seg-a", data: { "data-kind": "a" } }]}
                selected="a"
                onSelect={() => {}}
            />
        );
        expect(html).toContain('data-tip="Tip"');
        expect(html).not.toContain('title="Tip"');
        expect(html).toContain('data-testid="seg-a"');
        expect(html).toContain('data-kind="a"');
        expect(html).toContain('data-size="sm"');
        expect(html).toContain('data-numeric=""');
    });

    it("keeps the tab stop off a disabled segment, and on the first enabled one when the chosen one is disabled", () => {
        const html = renderToStaticMarkup(
            <SegmentedControl
                label="Size"
                segments={[
                    { value: "a", label: "A", disabled: true },
                    { value: "b", label: "B" },
                    { value: "c", label: "C" },
                ]}
                selected="a"
                onSelect={() => {}}
            />
        );
        expect([...html.matchAll(/tabindex="(-?\d)"/g)].map((m) => m[1])).toEqual(["-1", "0", "-1"]);
    });

    it("moves with the arrows, wrapping, jumps with Home and End, and skips a disabled segment", () => {
        expect(nextSegment("ArrowRight", 0, segments)).toBe(1);
        expect(nextSegment("ArrowRight", 2, segments)).toBe(0);
        expect(nextSegment("ArrowLeft", 0, segments)).toBe(2);
        expect(nextSegment("ArrowDown", 1, segments)).toBe(2);
        expect(nextSegment("ArrowUp", 1, segments)).toBe(0);
        expect(nextSegment("Home", 2, segments)).toBe(0);
        expect(nextSegment("End", 0, segments)).toBe(2);
        expect(nextSegment("Enter", 0, segments)).toBe(-1);
        const withGap = [segments[0], { ...segments[1], disabled: true }, segments[2]];
        expect(nextSegment("ArrowRight", 0, withGap)).toBe(2);
        expect(nextSegment("ArrowLeft", 2, withGap)).toBe(0);
        expect(nextSegment("End", 0, withGap)).toBe(2);
        expect(nextSegment("ArrowRight", 0, [])).toBe(-1);
    });

    it("draws the chosen segment's fill and the app's selected line, from one rule", () => {
        const css = readFileSync(join(KitDir, "controls.css"), "utf8");
        const chosen =
            /\.df-seg-btn\[aria-checked="true"\],\s*\.df-seg-btn\[aria-selected="true"\] \{([^}]*)\}/.exec(css)?.[1] ??
            "";
        expect(chosen).toContain("background: color-mix(in srgb, var(--df-text) 10%, transparent);");
        expect(chosen).toContain("box-shadow: var(--df-selected-line, none);");
        const tokens = readFileSync(join(KitDir, "..", "tokens.css"), "utf8");
        expect(tokens).toContain("--df-selected-line: var(--mt-selected-line-action);");
    });
});
