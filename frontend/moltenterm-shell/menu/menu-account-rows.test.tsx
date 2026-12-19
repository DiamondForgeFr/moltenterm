// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The rows of an account in the app's menus (#2688): a state mark in the icon's place, a muted hint on the label's line, an
// action word at the row's end, and a row that only says something. Every other row is as it was.

import { readFileSync } from "fs";
import { join, resolve } from "path";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("@floating-ui/react", async (importOriginal) => {
    const real = await importOriginal<typeof import("@floating-ui/react")>();
    return {
        ...real,
        // The real portal and focus manager draw nothing on a server render, where there is no document.
        FloatingPortal: ({ children }: Record<string, any>) => children,
        FloatingFocusManager: ({ children }: Record<string, any>) => children,
    };
});

import { loadAccountSurfaces } from "../settings/agent-accounts-lazy";
import { MenuSurface } from "./menu-surface";

const Root = resolve(__dirname, "../../..");

// The tag of a row loads on demand: a render waits for it, as a menu does once the chunk has arrived.
beforeAll(async () => {
    await loadAccountSurfaces();
});

function draw(items: ContextMenuItem[]): string {
    return renderToStaticMarkup(<MenuSurface items={items} onSelect={() => {}} onCancel={() => {}} />);
}

describe("an account's row in the menu", () => {
    const html = draw([
        { label: "Perso", type: "checkbox", checked: false, dot: "ready", hint: "usual folder" },
        { label: "Orbe", type: "checkbox", checked: false, dot: "draft", hint: "Not connected", trail: "Sign in" },
        { label: "Pro", type: "checkbox", checked: true, dot: "ready", hint: "~/.claude-pro" },
    ]);
    const rows = html.split("<button").slice(1);

    it("draws the sign-in as the suite's state mark in the icon column", () => {
        expect(rows[0]).toContain('<span class="df-status-dot" aria-hidden="true" data-state="ready">');
        expect(rows[1]).toContain('data-state="draft"');
    });

    it("puts the chosen row's check where the mark is", () => {
        expect(rows[2]).toContain("✓");
        expect(rows[2]).not.toContain("df-status-dot");
    });

    it("keeps the hint on the label's line, muted, and the action at the row's end", () => {
        expect(rows[0]).toContain('class="molten-menu-label" data-inline=""');
        expect(rows[0]).toContain('<span class="molten-menu-hint">usual folder</span>');
        expect(rows[1]).toContain('<span class="molten-menu-trail">Sign in</span>');
        expect(rows[0]).not.toContain("molten-menu-trail");
    });

    it("stacks a sublabel as it always did, and draws no inline row for it", () => {
        const plain = draw([{ label: "Copy", sublabel: "the path" }]);
        expect(plain).toContain('<span class="molten-menu-sublabel">the path</span>');
        expect(plain).not.toContain("data-inline");
        expect(plain).not.toContain("df-status-dot");
    });
});

describe("a row that only says something", () => {
    it("is marked, disabled and out of the keyboard's way", () => {
        const html = draw([
            {
                label: "Default Claude Code account of this workspace: Pro",
                icon: "circle-info",
                enabled: false,
                note: true,
            },
        ]);
        expect(html).toContain('data-note="true"');
        expect(html).toContain("disabled");
    });

    it("is read in the secondary text, not dimmed like a disabled action", () => {
        const css = readFileSync(join(Root, "frontend/moltenterm-shell/menu/menu.css"), "utf8");
        expect(css).toMatch(
            /\.molten-menu-item\[data-note\]:disabled \{[^}]*opacity: 1;[^}]*color: var\(--mt-text-secondary\);/
        );
        expect(css).toMatch(/\.molten-menu-trail \{[^}]*color: var\(--mt-action-text\);/);
    });
});

describe("the tag of an account in a row (FR-ACCT-015, #2906)", () => {
    const tag = (over: Partial<NonNullable<ContextMenuItem["account"]>> = {}) => ({
        color: "2",
        label: "P",
        tag: "Account: Pro",
        ...over,
    });

    it("draws the tag before the account's name, named for assistive technology", () => {
        const html = draw([{ label: "Pro", type: "checkbox", checked: false, account: tag() }]);
        expect(html).toMatch(
            /<span class="df-acct-named"><span aria-label="Account: Pro" class="df-acct-tag" role="img" data-acct="2">P<\/span><span class="df-acct-name">Pro<\/span><\/span>/
        );
    });

    it("draws the icon the account chose in place of its label", () => {
        const html = draw([{ label: "Pro", account: tag({ icon: "briefcase" }) }]);
        expect(html).toContain("<svg");
        expect(html).not.toMatch(/data-acct="2"[^>]*>P</);
    });

    it("puts the tag and the name of a note's account after its words, on the same line", () => {
        const html = draw([
            {
                label: "Default account of this workspace:",
                icon: "circle-info",
                enabled: false,
                note: true,
                account: tag({ name: "Personal" }),
            },
        ]);
        expect(html).toContain('class="molten-menu-label" data-inline=""');
        expect(html).toMatch(/workspace:<\/span><span class="df-acct-named">.*<span class="df-acct-name">Personal</);
    });

    it("leaves a row with no account as it was", () => {
        expect(draw([{ label: "Copy" }])).not.toContain("df-acct");
    });
});

describe("a native menu", () => {
    it("folds the hint and the action into the sublabel, which it draws", async () => {
        // contextmenu.ts is Wave's, patched for this: the line is the whole of the patch.
        const code = readFileSync(join(Root, "frontend/app/store/contextmenu.ts"), "utf8");
        expect(code).toContain(
            '([item.hint, item.trail, item.account?.name].filter((s) => !!s).join(" · ") || undefined)'
        );
    });
});
