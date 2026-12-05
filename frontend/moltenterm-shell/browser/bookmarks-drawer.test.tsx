// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

import { readFileSync } from "node:fs";
import { join } from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { BookButtonSelector, DrawerFrame, drawerKeyCloses, returnFocus } from "./bookmarks-drawer";
import { PageStripPx } from "./bookmarks-panel";

const here = join(process.cwd(), "frontend/moltenterm-shell/browser");
const read = (name: string) => readFileSync(join(here, name), "utf8");
const css = read("bookmarks.css");
const view = read("browser-view.tsx");

// A CSS rule's declarations, by its exact selector.
function rule(selector: string): Record<string, string> {
    const at = css.indexOf(`\n${selector} {`);
    expect(at, selector).toBeGreaterThan(-1);
    const body = css.slice(css.indexOf("{", at) + 1, css.indexOf("}", at));
    const out: Record<string, string> = {};
    for (const line of body.split(";")) {
        const m = line.replace(/\/\*[\s\S]*?\*\//g, "").match(/^\s*([a-z-]+)\s*:\s*([\s\S]+?)\s*$/);
        if (m != null) {
            out[m[1]] = m[2];
        }
    }
    return out;
}

// A fake element: what contains it, whether it is shown, and the focus calls it got.
function fakeEl(opts: { shown?: boolean; connected?: boolean; inside?: unknown[] } = {}) {
    const el = {
        focused: 0,
        isConnected: opts.connected ?? true,
        focus: () => {
            el.focused++;
        },
        getClientRects: () => ({ length: opts.shown === false ? 0 : 1 }),
        contains: (node: unknown) => node === el || (opts.inside ?? []).includes(node),
    };
    return el;
}

function blockWith(button: unknown) {
    return { querySelector: (selector: string) => (selector === BookButtonSelector ? button : null) };
}

describe("the bookmarks drawer leaves the page its size (#2612)", () => {
    it("mounts the manager over the page row, never as a place in it", () => {
        expect(view).not.toMatch(/<BookmarksPanel\b/);
        expect(view).toMatch(/lazy\(\(\) => import\("\.\/bookmarks-drawer"\)/);
        expect(view).not.toMatch(/^import [^;]*["']\.\/bookmarks-(drawer|panel)["']/m);
        const row = view.indexOf('data-testid="browser-page-row"');
        const drawer = view.indexOf("<BookmarksDrawer");
        expect(row).toBeGreaterThan(-1);
        expect(drawer).toBeGreaterThan(row);
        expect(view.slice(view.lastIndexOf("<div", row), row)).toMatch(/className="relative flex/);
    });

    it("takes the drawer and its panel out of the row's flow, so opening or closing it never resizes the page", () => {
        // The drawer and its scrim are pane overlays (#2646): the suite's one rule lays them over the row.
        const overlay = readFileSync(join(process.cwd(), "frontend/moltenterm-shell/suite/suite-surfaces.css"), "utf8");
        expect(overlay).toMatch(/\.df-pane-overlay\s*\{\s*position: absolute;\s*inset: 0;/);
        const html = renderToStaticMarkup(
            <DrawerFrame onClose={() => {}} onKeyDown={() => {}}>
                x
            </DrawerFrame>
        );
        expect(html).toContain('class="df-pane-overlay molten-bm-drawer overflow-hidden"');
        expect(html).toContain('class="df-pane-overlay molten-bm-scrim"');
        expect(rule(".molten-bm-drawer > .molten-bm-panel")).toMatchObject({
            position: "absolute",
            top: "0",
            right: "0",
            bottom: "0",
        });
        // Above the page's own layers: the annotate layer and its toolbars stop at z-index 40.
        expect(Number(/<div[^>]*molten-bm-drawer[^>]*style="z-index:(\d+)"/.exec(html)?.[1])).toBeGreaterThan(40);
    });

    it("keeps a strip of the page in sight, by CSS and while dragging", () => {
        expect(PageStripPx).toBe(120);
        expect(rule(".molten-bm-panel")["max-width"]).toBe(`calc(100% - ${PageStripPx}px)`);
        expect(read("bookmarks-panel.tsx")).toMatch(/room - PageStripPx\)/);
    });
});

describe("closing the drawer", () => {
    it("closes on a press on the scrim", () => {
        const onClose = vi.fn();
        const frame = DrawerFrame({ onClose, onKeyDown: () => {}, children: <span /> }) as React.ReactElement<any>;
        const scrim = React.Children.toArray(frame.props.children).find(
            (c: any) => c.props?.["data-testid"] === "bookmarks-scrim"
        ) as React.ReactElement<any>;
        expect(scrim).toBeDefined();
        expect(scrim.props["aria-hidden"]).toBe(true);
        scrim.props.onClick();
        expect(onClose).toHaveBeenCalledTimes(1);
    });

    it("puts the scrim under the manager, so a press on the manager never reaches it", () => {
        const child = <aside data-testid="bookmarks-panel" />;
        const frame = DrawerFrame({ onClose: () => {}, onKeyDown: () => {}, children: child }) as React.ReactElement<any>;
        const kids = React.Children.toArray(frame.props.children) as React.ReactElement<any>[];
        expect(kids.map((k) => k.props["data-testid"])).toEqual(["bookmarks-scrim", "bookmarks-panel"]);
    });

    it("closes on Escape pressed in the drawer", () => {
        const field = {};
        const drawer = fakeEl({ inside: [field] });
        expect(drawerKeyCloses({ key: "Escape", defaultPrevented: false, target: field }, drawer)).toBe(true);
        expect(drawerKeyCloses({ key: "Enter", defaultPrevented: false, target: field }, drawer)).toBe(false);
    });

    it("leaves an Escape that closed something of its own, or came from a popover in a portal", () => {
        const field = {};
        const portal = {};
        const drawer = fakeEl({ inside: [field] });
        expect(drawerKeyCloses({ key: "Escape", defaultPrevented: true, target: field }, drawer)).toBe(false);
        expect(drawerKeyCloses({ key: "Escape", defaultPrevented: false, target: portal }, drawer)).toBe(false);
        expect(drawerKeyCloses({ key: "Escape", defaultPrevented: false, target: field }, null)).toBe(false);
    });
});

describe("the focus when the drawer closes", () => {
    const body = {};

    it("goes back to the book button when it was in the drawer (Close, Escape)", () => {
        const button = fakeEl();
        const opener = fakeEl();
        const inner = {};
        const drawer = fakeEl({ inside: [inner] });
        returnFocus({ active: inner, body, drawer, block: blockWith(button), opener });
        expect(button.focused).toBe(1);
        expect(opener.focused).toBe(0);
    });

    it("goes back to the book button when the closing dropped it on the page's body (a press on the scrim)", () => {
        const button = fakeEl();
        returnFocus({ active: body, body, drawer: fakeEl(), block: blockWith(button), opener: fakeEl() });
        expect(button.focused).toBe(1);
    });

    it("goes back to the book button when the focused element was removed with the drawer", () => {
        const button = fakeEl();
        const gone = fakeEl({ connected: false });
        returnFocus({ active: gone, body, drawer: fakeEl(), block: blockWith(button), opener: null });
        expect(button.focused).toBe(1);
    });

    it("stays where the developer moved it out of the drawer", () => {
        const button = fakeEl();
        const address = fakeEl();
        returnFocus({ active: address, body, drawer: fakeEl(), block: blockWith(button), opener: fakeEl() });
        expect(button.focused).toBe(0);
        expect(address.focused).toBe(0);
    });

    it("goes back to what held it before when the book button is folded away", () => {
        const button = fakeEl({ shown: false });
        const opener = fakeEl();
        returnFocus({ active: body, body, drawer: fakeEl(), block: blockWith(button), opener });
        expect(button.focused).toBe(0);
        expect(opener.focused).toBe(1);
    });

    it("is given back while the drawer is still in the page, before the block's click focus request hands it to the webview", () => {
        const source = read("bookmarks-drawer.tsx");
        expect(source).toMatch(/useLayoutEffect\(\(\) => \{[\s\S]*return \(\) => returnFocus\(/);
        expect(source).not.toMatch(/\buseEffect\(/);
    });

    it("does nothing when neither the button nor the opener is there any more", () => {
        const opener = fakeEl({ connected: false });
        expect(() => returnFocus({ active: body, body, drawer: fakeEl(), block: blockWith(null), opener })).not.toThrow();
        expect(opener.focused).toBe(0);
    });
});
