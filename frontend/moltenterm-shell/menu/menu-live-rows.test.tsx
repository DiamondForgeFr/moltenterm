// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The rows that change in place (#2724): a row that stays open, a row drawn from an atom, an action at a row's end, and a
// native menu, which takes them as they are when it opens. The surface is drawn on the server, so what is asserted is
// the markup of each state and the rules the clicks and keys follow.

import { globalStore } from "@/app/store/jotaiStore";
import { atom } from "jotai";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("@floating-ui/react", async (importOriginal) => {
    const real = await importOriginal<typeof import("@floating-ui/react")>();
    return {
        ...real,
        // The real portal and focus manager draw nothing on a server render, where there is no document.
        FloatingPortal: ({ children }: Record<string, any>) => children,
        FloatingFocusManager: ({ children }: Record<string, any>) => children,
    };
});

import { liveItem, liveItemsAtom, resolveLiveItems } from "./menu-live";
import { activateMenuItem, activatesRow, layoutMenuItems, layoutMenuTree } from "./menu-model";
import { MenuSurface } from "./menu-surface";

const Root = resolve(__dirname, "../../..");

function draw(items: ContextMenuItem[]): string {
    return renderToStaticMarkup(<MenuSurface items={items} onSelect={() => {}} onCancel={() => {}} />);
}

// The first <div> or <button> row of the markup, from its opening tag to the next row.
function rows(html: string): string[] {
    return html.split(/(?=<(?:div|button) [^>]*class="molten-menu-item)/).slice(1);
}

describe("a row that stays open", () => {
    it("runs its own click and leaves the menu to the user; any other goes through the host's selection", () => {
        const click = vi.fn();
        const select = vi.fn();
        const stays: ContextMenuItem = { label: "Restart and share", stays: true, click };
        activateMenuItem(stays, select);
        expect(click).toHaveBeenCalledTimes(1);
        expect(select).not.toHaveBeenCalled();

        const closes: ContextMenuItem = { label: "Reload", click };
        activateMenuItem(closes, select);
        expect(select).toHaveBeenCalledWith(closes);
        expect(click).toHaveBeenCalledTimes(1);
        activateMenuItem({ label: "A row that stays and has no click", stays: true }, select);
        expect(select).toHaveBeenCalledTimes(1);
    });

    it("answers Enter and Space on a row that holds a button of its own, and no other key", () => {
        expect(activatesRow("Enter")).toBe(true);
        expect(activatesRow(" ")).toBe(true);
        expect(activatesRow("ArrowDown")).toBe(false);
        expect(activatesRow("a")).toBe(false);
    });
});

describe("a row drawn from an atom", () => {
    const state = atom<ContextMenuItem>({ label: "Albane", sublabel: "Started without the browser" });

    it("takes the atom's fields over its own, and is no longer live", () => {
        const base: ContextMenuItem = { label: "Albane", icon: "x", live: state };
        expect(liveItem(base, (source) => globalStore.get(source))).toEqual({
            label: "Albane",
            icon: "x",
            sublabel: "Started without the browser",
            live: undefined,
        });
        const plain: ContextMenuItem = { label: "Reload" };
        expect(liveItem(plain, (source) => globalStore.get(source))).toBe(plain);
    });

    it("is one static atom for a level without a live row, and a derived one for a level with", () => {
        const level = [{ label: "Reload" }];
        expect(globalStore.get(liveItemsAtom(level))).toBe(level);
        const live = liveItemsAtom([{ label: "Albane", live: state }, { label: "Reload" }]);
        expect(globalStore.get(live).map((i) => i.sublabel)).toEqual(["Started without the browser", undefined]);
    });

    it("draws the row as the atom says now, and draws it again with what the atom says next", () => {
        const request = atom<ContextMenuItem>({
            label: "Albane",
            sublabel: "Started without the browser",
            tone: "muted",
            action: { label: "Restart and share", kind: "primary", icon: "rotate" },
        });
        const items: ContextMenuItem[] = [{ label: "Albane", stays: true, live: request }];
        const before = rows(draw(items));
        expect(before).toHaveLength(1);
        expect(before[0]).toContain("Started without the browser");
        expect(before[0]).toContain("Restart and share");

        globalStore.set(request, {
            label: "Albane",
            sublabel: "Restarting its session…",
            tone: "muted",
            action: { label: "Restarting its session…", kind: "busy" },
        });
        const after = rows(draw(items));
        expect(after[0]).toContain("Restarting its session…");
        expect(after[0]).not.toContain("Restart and share");
        expect(after[0]).toContain("df-domino-loader");
    });

    it("hides a row its atom hides, and shows it again", () => {
        const tell = atom<ContextMenuItem>({ label: "Share and tell Albane", visible: false });
        const items: ContextMenuItem[] = [{ label: "Albane" }, { label: "Share and tell Albane", live: tell }];
        expect(rows(draw(items))).toHaveLength(1);
        globalStore.set(tell, { label: "Share and tell Albane", visible: true });
        expect(rows(draw(items))).toHaveLength(2);
    });

    it("lays a menu out before the atoms, so a row the atom will reveal must not be hidden in the item itself", () => {
        const items = [{ label: "A", visible: false }, { label: "B" }];
        expect(layoutMenuItems(items).map((i) => i.label)).toEqual(["B"]);
    });
});

describe("the action at a row's end", () => {
    const row = (action: ContextMenuItem["action"], more: Partial<ContextMenuItem> = {}) =>
        rows(draw([{ label: "Albane — Atelier", sublabel: "A state", tone: "muted", action, ...more }]))[0];

    it("is the suite's small primary button on a row that is a div, since a button cannot hold one", () => {
        const html = row({ label: "Restart and share", kind: "primary", icon: "rotate" });
        expect(html.startsWith("<div ")).toBe(true);
        expect(html).toContain('role="menuitem"');
        expect(html).toContain('class="molten-menu-action"');
        expect(html).toMatch(/<button[^>]*class="molten-btn molten-btn-sm inline-flex[^"]*"[^>]*tabindex="-1"/);
        expect(html).toContain("Restart and share");
        expect(html.match(/<button/g)).toHaveLength(1);
        expect(html).not.toContain("molten-menu-shortcut");
    });

    it("is the quiet button for Cancel", () => {
        const html = row({ label: "Cancel", kind: "secondary" });
        expect(html).toMatch(/<button[^>]*class="molten-btn-secondary molten-btn-sm inline-flex[^"]*"/);
    });

    it("is the domino of a wait, named for assistive technology", () => {
        const html = row({ label: "Reconnecting…", kind: "busy" });
        expect(html).toContain("df-domino-loader");
        expect(html).toContain('aria-label="Reconnecting…"');
        expect(html).not.toContain("<button");
    });

    it("is the done tag once the tab is shared", () => {
        const html = row({ label: "Shared", kind: "done" });
        expect(html).toContain('class="df-tag"');
        expect(html).toContain('data-tone="success"');
        expect(html).toContain("Shared");
        expect(html).not.toContain("<button");
    });

    it("leaves a row without an action as a button with its shortcut, as it always was", () => {
        const html = rows(draw([{ label: "Reload", accelerator: "CommandOrControl+R" }]))[0];
        expect(html.startsWith("<button ")).toBe(true);
        expect(html).toContain("molten-menu-shortcut");
        expect(html).not.toContain("molten-menu-action");
    });

    it("draws the sublabel in its tone, and a mark in the icon column for an agent that works or waits", () => {
        const html = row({ label: "Cancel", kind: "secondary" }, { dot: "waiting", tone: "danger" });
        expect(html).toContain('class="molten-menu-sublabel" data-tone="danger"');
        expect(html).toContain('data-state="waiting"');
    });

    it("is placed by a layout rule only, in the colours of the heat scale for a state", () => {
        const css = readFileSync(join(Root, "frontend/moltenterm-shell/menu/menu.css"), "utf8");
        expect(css).toMatch(/\.molten-menu-action \{[^}]*margin-left: 16px;[^}]*display: inline-flex;/);
        expect(css).toMatch(/\.molten-menu-sublabel\[data-tone="muted"\] \{[^}]*color: var\(--mt-text-2\);/);
        expect(css).toMatch(
            /\.molten-menu-sublabel\[data-tone="danger"\] \{[^}]*color: var\(--mt-state-blocked-text\);/
        );
    });
});

describe("a native menu", () => {
    it("folds the action's words into the sublabel, which it draws, and keeps a done mark out of it", () => {
        const tree = layoutMenuTree([
            {
                label: "Albane",
                sublabel: "Started without the browser",
                action: { label: "Restart and share", kind: "primary" },
            },
            { label: "Gaspard", sublabel: "Tab shared", action: { label: "Shared", kind: "done" } },
            { label: "Hector", action: { label: "Cancel", kind: "secondary" } },
            { label: "Reload" },
        ]);
        expect(tree.map((i) => [i.sublabel, i.action])).toEqual([
            ["Started without the browser · Restart and share", undefined],
            ["Tab shared", undefined],
            ["Cancel", undefined],
            [undefined, undefined],
        ]);
    });

    it("takes a live row as it is when it opens, at every depth, and never a hidden one", () => {
        const request = atom<ContextMenuItem>({
            label: "Albane",
            sublabel: "Waiting for its browser…",
            action: { label: "Waiting for its browser…", kind: "busy" },
        });
        const tell = atom<ContextMenuItem>({ label: "Share and tell Albane", visible: false });
        const menu: ContextMenuItem[] = [
            {
                type: "submenu",
                label: "Share with…",
                submenu: [
                    { label: "Albane", live: request },
                    { label: "Share and tell Albane", live: tell },
                ],
            },
        ];
        const resolved = resolveLiveItems(menu);
        expect(resolved[0].submenu.map((i) => i.live)).toEqual([undefined, undefined]);
        const native = layoutMenuTree(resolved);
        expect(native[0].submenu.map((i) => [i.label, i.sublabel])).toEqual([
            ["Albane", "Waiting for its browser… · Waiting for its browser…"],
        ]);
    });

    it("is given the resolved menu by the context menu store, which stays Wave's file with one patch line", () => {
        const code = readFileSync(join(Root, "frontend/app/store/contextmenu.ts"), "utf8");
        expect(code).toContain("layoutMenuTree(resolveLiveItems(menu)");
        expect(code).toContain("MOLTENTERM-PATCH (#2724)");
    });
});
