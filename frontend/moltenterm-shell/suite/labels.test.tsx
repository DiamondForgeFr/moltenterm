// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

import { readFileSync } from "fs";
import { join } from "path";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Callout, CalloutTones, CountBadge, StatusDot, StatusDotStates, Tag, TagTones } from "./labels";
import { suiteIcon } from "./suite-icons";

const labelsCss = readFileSync(join(__dirname, "labels.css"), "utf8");

function rule(selector: string): string {
    const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return (new RegExp(`\\n\\s*${escaped} \\{([^}]*)\\}`).exec(labelsCss)?.[1] ?? "").replace(/\s+/g, " ").trim();
}

describe("StatusDot (#2645)", () => {
    it.each(StatusDotStates)("draws %s with its state and hides from assistive technologies without a label", (s) => {
        expect(renderToStaticMarkup(<StatusDot state={s} />)).toBe(
            `<span class="df-status-dot" aria-hidden="true" data-state="${s}"></span>`
        );
    });

    it("names itself when it has a label, and passes the caller's attributes through", () => {
        const html = renderToStaticMarkup(
            <StatusDot state="blocked" label="Blocked" className="x" data-testid="d" data-tip="Blocked" />
        );
        expect(html).toContain('role="img"');
        expect(html).toContain('aria-label="Blocked"');
        expect(html).not.toContain("aria-hidden");
        expect(html).toContain('class="df-status-dot x"');
        expect(html).toContain('data-testid="d"');
    });

    it("keeps one shape per state and a minimum of 8 px", () => {
        expect(rule(".df-status-dot")).toContain("--df-dot: max(8px, var(--df-status-dot-size));");
        expect(rule('.df-status-dot[data-state="blocked"]')).toContain("rotate(45deg)");
        expect(rule('.df-status-dot[data-state="running"]')).toMatch(/border: [^;]+ solid var\(--df-state-running\)/);
        expect(rule('.df-status-dot[data-state="draft"]')).not.toContain("background");
        expect(rule('.df-status-dot[data-state="waiting"]')).toContain("box-shadow");
        expect(rule('.df-status-dot[data-state="ready"]')).toContain("background: var(--df-state-ready);");
    });

    it("never draws the straw warning as a dot", () => {
        expect(StatusDotStates).not.toContain("warning");
        expect(labelsCss).not.toMatch(/\.df-status-dot[^{]*\{[^}]*--df-state-warning/);
    });
});

describe("CountBadge (#2645)", () => {
    it("draws the count in its state, or a bare dot", () => {
        expect(renderToStaticMarkup(<CountBadge state="waiting">3</CountBadge>)).toBe(
            '<span class="df-count-badge" data-state="waiting">3</span>'
        );
        expect(
            renderToStaticMarkup(
                <CountBadge state="blocked" dot className="top-1" aria-label="Errors">
                    9
                </CountBadge>
            )
        ).toBe('<span aria-label="Errors" class="df-count-badge top-1" data-state="blocked" data-dot=""></span>');
    });

    it("has an inline form beside a title: in the flow, with no position and no ring (#2948)", () => {
        expect(
            renderToStaticMarkup(
                <CountBadge state="blocked" inline>
                    2
                </CountBadge>
            )
        ).toBe('<span class="df-count-badge" data-state="blocked" data-inline="">2</span>');
        expect(renderToStaticMarkup(<CountBadge state="ready">2</CountBadge>)).not.toContain("data-inline");
        const inline = rule(".df-count-badge[data-inline]");
        expect(inline).toContain("position: static;");
        expect(inline).toContain("box-shadow: none;");
        expect(inline).toContain("--df-badge-size: 16px;");
    });

    it("rings itself in the host's colour and reads the state's text colour on its fill", () => {
        expect(rule(".df-count-badge")).toContain("box-shadow: 0 0 0 2px var(--df-badge-ring);");
        expect(rule('.df-count-badge[data-state="blocked"]')).toContain("color: var(--df-state-blocked-fg);");
        expect(rule('.df-count-badge[data-state="running"]')).toContain("color: var(--df-state-running-fg);");
    });
});

describe("Tag (#2645)", () => {
    it("is neutral by default and carries its tone", () => {
        expect(renderToStaticMarkup(<Tag>release</Tag>)).toBe(
            '<span class="df-tag" data-tone="neutral">release</span>'
        );
        for (const tone of TagTones) {
            expect(renderToStaticMarkup(<Tag tone={tone} />)).toContain(`data-tone="${tone}"`);
        }
    });

    it("takes an icon before its text and the caller's class and attributes", () => {
        const html = renderToStaticMarkup(
            <Tag tone="warning" icon={suiteIcon("language")} className="ml-2" data-tip="Draft">
                draft
            </Tag>
        );
        expect(html).toMatch(
            /^<span data-tip="Draft" class="df-tag ml-2" data-tone="warning"><svg[^>]*aria-hidden="true"/
        );
        expect(html).toMatch(/<\/svg>draft<\/span>$/);
    });

    it("is pressed into the surface by the theme's sink, and dashed when it says not quite (#2727)", () => {
        expect(
            renderToStaticMarkup(
                <Tag tone="sunk" pattern="dashed">
                    x
                </Tag>
            )
        ).toBe('<span class="df-tag" data-tone="sunk" data-pattern="dashed">x</span>');
        expect(renderToStaticMarkup(<Tag pattern="solid">x</Tag>)).not.toContain("data-pattern");
        expect(rule('.df-tag[data-tone="sunk"]')).toContain("var(--df-sink)");
        expect(rule('.df-tag[data-pattern="dashed"]')).toContain("border-style: dashed;");
    });

    it("has a running tone for what goes on now: the running heat on its edge and wash, the word in the secondary text (#2740)", () => {
        expect(renderToStaticMarkup(<Tag tone="running">CI</Tag>)).toBe(
            '<span class="df-tag" data-tone="running">CI</span>'
        );
        const running = rule('.df-tag[data-tone="running"]');
        expect(running).toContain("--df-tag-edge: color-mix(in srgb, var(--df-state-running) 45%, transparent);");
        expect(running).toContain("--df-tag-fill: color-mix(in srgb, var(--df-state-running) 10%, transparent);");
        expect(running).toContain("--df-tag-fg: var(--df-text-secondary);");
        expect(rule('.df-tag[data-tone="running"] > .df-domino-loader')).toContain("color: var(--df-state-running);");
    });

    it("has one shape, 18 px with the control radius, and a rule for every tone", () => {
        const base = rule(".df-tag");
        expect(base).toContain("height: var(--df-tag-height);");
        expect(base).toContain("border-radius: var(--df-radius-lg);");
        for (const tone of TagTones.filter((t) => t !== "neutral")) {
            expect(rule(`.df-tag[data-tone="${tone}"]`), tone).toContain("--df-tag-fg:");
        }
        expect(rule('.df-tag[data-tone="danger"]')).toContain("--df-tag-fg: var(--df-state-blocked-text);");
    });
});

describe("Callout (#2645)", () => {
    it("is an info callout by default, with an icon and its message", () => {
        const html = renderToStaticMarkup(<Callout>No workflow yet.</Callout>);
        expect(html).toMatch(/^<div class="df-callout" data-tone="info"><svg[^>]*class="[^"]*df-callout-icon[^"]*"/);
        expect(html).toContain('aria-hidden="true"');
        expect(html).toMatch(/<div class="df-callout-body">No workflow yet\.<\/div><\/div>$/);
    });

    it.each(CalloutTones)("draws the %s tone, with an alert role when asked", (tone) => {
        const html = renderToStaticMarkup(
            <Callout tone={tone} role="alert" data-testid="c">
                text
            </Callout>
        );
        expect(html).toContain(`data-tone="${tone}"`);
        expect(html).toContain('role="alert"');
        expect(html).toContain('data-testid="c"');
    });

    it("sets the compact size and the plain text colour as attributes", () => {
        const html = renderToStaticMarkup(
            <Callout compact plain>
                x
            </Callout>
        );
        expect(html).toContain('data-compact=""');
        expect(html).toContain('data-plain=""');
    });

    it("puts the inline dominoes in place of the icon when busy", () => {
        const html = renderToStaticMarkup(<Callout busy>Reading…</Callout>);
        expect(html).toContain("df-domino-loader");
        expect(html).not.toContain("df-callout-icon");
    });

    it("is a flat row with its rail where the frame is a dialog's own, when asked for (#2899)", () => {
        const html = renderToStaticMarkup(<Callout flat>Typed without Enter.</Callout>);
        expect(html).toMatch(/^<div class="df-callout" data-tone="info" data-flat="">/);
        expect(renderToStaticMarkup(<Callout>Typed.</Callout>)).not.toContain("data-flat");
        const flat = rule(".df-callout[data-flat]");
        expect(flat).toContain("border: 0;");
        expect(flat).toContain("border-radius: 0;");
        expect(flat).toContain("background: none;");
        expect(rule(".df-callout[data-flat]::before")).toContain("background: var(--df-callout-icon);");
    });

    it("takes the tone's colour for a short message, the secondary text for a plain one", () => {
        expect(rule('.df-callout[data-tone="danger"]')).toContain("--df-callout-fg: var(--df-state-blocked-text);");
        expect(rule('.df-callout[data-tone="warning"]')).toContain("--df-callout-fg: var(--df-state-warning);");
        expect(rule(".df-callout[data-plain]")).toContain("color: var(--df-text-secondary);");
    });

    it("draws the success tone in the ready colour, with the check icon (#3122)", () => {
        const html = renderToStaticMarkup(<Callout tone="success">Merged.</Callout>);
        expect(html).toContain('data-tone="success"');
        expect(html).toContain("lucide-circle-check");
        const tone = rule('.df-callout[data-tone="success"]');
        expect(tone).toContain("--df-callout-edge: color-mix(in srgb, var(--df-state-ready) 40%, transparent);");
        expect(tone).toContain("--df-callout-fill: color-mix(in srgb, var(--df-state-ready) 8%, transparent);");
        expect(tone).toContain("--df-callout-icon: var(--df-state-ready);");
    });

    it("draws the drain line from the caller's start and time, dimmed and still when held, and draws no line without one (#3122)", () => {
        expect(renderToStaticMarkup(<Callout>Merged.</Callout>)).not.toContain("df-callout-drain");
        expect(renderToStaticMarkup(<Callout>Merged.</Callout>)).not.toContain("data-drain");
        const running = renderToStaticMarkup(
            <Callout tone="success" drain={{ id: 1, from: 0.5, ms: 3000 }}>
                Merged.
            </Callout>
        );
        expect(running).toContain('data-drain=""');
        expect(running).toContain("--df-drain-from:0.5");
        expect(running).toContain("--df-drain-ms:3000ms");
        expect(running).not.toContain("data-held");
        const held = renderToStaticMarkup(
            <Callout tone="success" drain={{ id: 2, from: 0.5, ms: 3000, held: true }}>
                Merged.
            </Callout>
        );
        expect(held).toContain('data-held=""');
        expect(rule(".df-callout-drain[data-held]")).toContain("animation: none;");
        expect(rule(".df-callout-drain")).toContain("animation: df-callout-drain var(--df-drain-ms, 0ms) linear forwards;");
        expect(labelsCss).toMatch(/prefers-reduced-motion: reduce\) \{\s*\.df-callout-drain \{\s*display: none;/);
    });
});
