// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

import { readFileSync } from "fs";
import { join } from "path";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { InlineConfirm } from "./inline-confirm";
import { PaneOverlay } from "./pane-overlay";

const css = readFileSync(join(__dirname, "suite-surfaces.css"), "utf8");

function keyEvent(key: string) {
    return { key, preventDefault: vi.fn(), stopPropagation: vi.fn() } as any;
}

describe("the suite's inline confirm (#2646)", () => {
    it("is an alert dialog named by its question, a neutral stack unless it says otherwise", () => {
        const html = renderToStaticMarkup(
            <InlineConfirm label="Delete it?" data-testid="ask" actions={<button>Yes</button>}>
                <p>Sure?</p>
            </InlineConfirm>
        );
        expect(html).toBe(
            '<div role="alertdialog" aria-label="Delete it?" data-testid="ask" class="df-confirm" data-tone="neutral" data-layout="stack"><p>Sure?</p><div class="df-confirm-actions" data-align="end"><button>Yes</button></div></div>'
        );
    });

    it("sets the answers on the question's line in a row, an error after them", () => {
        const html = renderToStaticMarkup(
            <InlineConfirm
                label="Rerun?"
                tone="warning"
                layout="row"
                actions={<button>Go</button>}
                footer={<span role="alert">failed</span>}
            >
                Rerun it?
            </InlineConfirm>
        );
        expect(html).toContain('data-tone="warning" data-layout="row"');
        expect(html).toContain('<span class="df-confirm-body">Rerun it?</span>');
        expect(html.indexOf("df-confirm-actions")).toBeGreaterThan(html.indexOf("df-confirm-body"));
        expect(html.indexOf('role="alert"')).toBeGreaterThan(html.indexOf("df-confirm-actions"));
    });

    it("stands a lead mark at the left of the question and its answers", () => {
        const html = renderToStaticMarkup(
            <InlineConfirm
                label="Open it?"
                tone="warning"
                lead={<i data-testid="mark" />}
                actionsAlign="start"
                actions={<button>Open</button>}
            >
                Open anyway?
            </InlineConfirm>
        );
        expect(html).toContain("data-lead");
        expect(html.indexOf('data-testid="mark"')).toBeLessThan(html.indexOf("df-confirm-main"));
        expect(html).toContain(
            '<div class="df-confirm-main">Open anyway?<div class="df-confirm-actions" data-align="start">'
        );
    });

    it("lets a caller name another role, as a question that is a group", () => {
        expect(renderToStaticMarkup(<InlineConfirm label="Where?" role="group" />)).toContain('role="group"');
    });

    it("answers no on Escape, and the surface around it never sees the key", () => {
        const onEscape = vi.fn();
        const onKeyDown = vi.fn();
        const card = InlineConfirm({ label: "Sure?", onEscape, onKeyDown }) as ReactElement<any>;
        const escape = keyEvent("Escape");
        card.props.onKeyDown(escape);
        expect(onEscape).toHaveBeenCalledTimes(1);
        expect(escape.preventDefault).toHaveBeenCalled();
        expect(escape.stopPropagation).toHaveBeenCalled();
        const enter = keyEvent("Enter");
        card.props.onKeyDown(enter);
        expect(onEscape).toHaveBeenCalledTimes(1);
        expect(enter.stopPropagation).not.toHaveBeenCalled();
        expect(onKeyDown).toHaveBeenCalledTimes(2);
    });

    it("leaves Escape alone when the card cannot be left (it is busy)", () => {
        const card = InlineConfirm({ label: "Sure?", onEscape: undefined }) as ReactElement<any>;
        const escape = keyEvent("Escape");
        card.props.onKeyDown(escape);
        expect(escape.preventDefault).not.toHaveBeenCalled();
        expect(escape.stopPropagation).not.toHaveBeenCalled();
    });

    it("tints a warning and a danger card from the theme's slots, with no colour of its own", () => {
        expect(css).toMatch(/\[data-tone="warning"\]\s*\{[^}]*var\(--df-warning\)/);
        expect(css).toMatch(/\[data-tone="danger"\]\s*\{[^}]*var\(--df-danger\)/);
        const confirm = css.slice(css.indexOf("Inline confirm"));
        expect(confirm).not.toMatch(/#[0-9a-fA-F]{3,8}\b|rgba?\(|oklch\(/);
    });
});

describe("the suite's pane overlay (#2646)", () => {
    it("covers its pane with a page by default, and keeps its place in the pane's stack", () => {
        const html = renderToStaticMarkup(
            <PaneOverlay level={2} className="molten-browser-lookalike" role="alertdialog">
                x
            </PaneOverlay>
        );
        expect(html).toBe(
            '<div role="alertdialog" class="df-pane-overlay molten-browser-lookalike" data-tone="page" style="z-index:2">x</div>'
        );
    });

    it("sets no stack level of its own when it is not given one", () => {
        expect(renderToStaticMarkup(<PaneOverlay tone="veil" />)).toBe(
            '<div class="df-pane-overlay" data-tone="veil"></div>'
        );
    });

    it("fills its host, and the three tones read the theme's pane, deep ground and scrim", () => {
        expect(css).toMatch(/\.df-pane-overlay\s*\{\s*position: absolute;\s*inset: 0;/);
        expect(css).toMatch(/\[data-tone="page"\]\s*\{\s*background: var\(--df-pane\)/);
        expect(css).toMatch(/\[data-tone="dim"\][^}]*var\(--df-pane-deep\)/);
        expect(css).toMatch(/\[data-tone="veil"\][^}]*var\(--df-scrim\)/);
    });

    it("keeps the grounds the covers had: the page is surface 1, the dim is surface 0 at 70 %, the veil the scrim at 45 %", () => {
        const tokens = readFileSync(join(__dirname, "../tokens.css"), "utf8");
        expect(tokens).toContain("--df-pane: var(--mt-surface-1);");
        expect(tokens).toContain("--df-pane-deep: var(--mt-surface-0, #000);");
        expect(tokens).toContain("--df-scrim: var(--mt-scrim);");
        expect(css).toContain("color-mix(in srgb, var(--df-pane-deep) 70%, transparent)");
        expect(css).toContain("color-mix(in srgb, var(--df-scrim) 45%, transparent)");
    });
});
