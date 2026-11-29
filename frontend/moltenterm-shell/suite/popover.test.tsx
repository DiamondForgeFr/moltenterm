// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

import { readFileSync } from "fs";
import { join } from "path";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Popover, PopoverSurface } from "./popover";

type Recorded = {
    floating: Record<string, any>[];
    dismiss: Record<string, any>[];
    focus: Record<string, any>[];
};

const recorded = vi.hoisted((): Recorded => ({ floating: [], dismiss: [], focus: [] }));

vi.mock("@floating-ui/react", async (importOriginal) => {
    const real = await importOriginal<typeof import("@floating-ui/react")>();
    return {
        ...real,
        useFloating: (options: Record<string, any>) => {
            recorded.floating.push(options);
            return real.useFloating(options);
        },
        useDismiss: (context: any, props: Record<string, any>) => {
            recorded.dismiss.push(props);
            return real.useDismiss(context, props);
        },
        FloatingFocusManager: ({ children, ...props }: Record<string, any>) => {
            recorded.focus.push({ ...props, context: undefined });
            return children;
        },
    };
});

const anchor = {
    nodeType: 1,
    getBoundingClientRect: () => ({ x: 0, y: 0, width: 10, height: 10, top: 0, left: 0, right: 10, bottom: 10 }),
} as unknown as Element;

const lastOptions = () => recorded.floating[recorded.floating.length - 1];
const lastDismiss = () => recorded.dismiss[recorded.dismiss.length - 1];
const middlewareNames = () => lastOptions().middleware.map((m: { name: string }) => m.name);

beforeEach(() => {
    recorded.floating.length = 0;
    recorded.dismiss.length = 0;
    recorded.focus.length = 0;
});

describe("the suite's popover surface (#2646)", () => {
    it("is the one card: the surface class, no layer or elevation by default, the caller's room", () => {
        const html = renderToStaticMarkup(
            <PopoverSurface portal={false} className="p-3" role="menu">
                x
            </PopoverSurface>
        );
        expect(html).toBe('<div role="menu" class="df-popover p-3">x</div>');
    });

    it("says its layer and its elevation when they are not the default", () => {
        const html = renderToStaticMarkup(
            <PopoverSurface portal={false} layer="hint" elevation="dialog">
                x
            </PopoverSurface>
        );
        expect(html).toContain('data-layer="hint"');
        expect(html).toContain('data-elevation="dialog"');
    });

    it("keeps the stacking each surface had: the layers are the slots of the theme, as the old z-indexes", () => {
        const css = readFileSync(join(__dirname, "suite-surfaces.css"), "utf8");
        expect(css).toContain("--df-z-popover: 9500;");
        expect(css).toContain("--df-z-hint: 1000;");
        expect(css).toContain("--df-z-flyout: 50;");
        expect(css).toMatch(/\.df-popover\[data-layer="hint"\]\s*\{\s*z-index: var\(--df-z-hint\)/);
        expect(css).toMatch(/\.df-popover\[data-layer="flyout"\]\s*\{\s*z-index: var\(--df-z-flyout\)/);
        expect(css).toMatch(/\.df-popover\s*\{\s*z-index: var\(--df-z-popover\)/);
    });
});

describe("the popover's placement (#2646)", () => {
    it("places by left and top and paints nothing before floating-ui measured it", () => {
        const html = renderToStaticMarkup(
            <Popover portal={false} anchor={anchor} strategy="fixed">
                x
            </Popover>
        );
        expect(html).toContain("visibility:hidden");
        expect(html).not.toMatch(/transform/);
        expect(lastOptions()).toMatchObject({ transform: false, strategy: "fixed", open: true });
    });

    it("offsets, then flips, shifts and caps to the room left, in the order of the menus", () => {
        renderToStaticMarkup(
            <Popover portal={false} anchor={anchor} flip={{ padding: 8 }} slide fit={{}}>
                x
            </Popover>
        );
        expect(middlewareNames()).toEqual(["offset", "flip", "shift", "size"]);
        expect(lastOptions().placement).toBe("bottom-start");
    });

    it("offsets and shifts only, unless it is told to flip or to cap", () => {
        renderToStaticMarkup(
            <Popover portal={false} anchor={anchor}>
                x
            </Popover>
        );
        expect(middlewareNames()).toEqual(["offset", "shift"]);
    });

    it("leaves a card where it falls when its edge is false", () => {
        renderToStaticMarkup(
            <Popover portal={false} anchor={anchor} edge={false}>
                x
            </Popover>
        );
        expect(middlewareNames()).toEqual(["offset"]);
    });

    it("takes an element as its reference and a virtual one as its position reference", () => {
        renderToStaticMarkup(
            <Popover portal={false} anchor={anchor}>
                x
            </Popover>
        );
        expect(lastOptions().elements).toEqual({ reference: anchor });
        const point = { getBoundingClientRect: () => new Object() as DOMRect };
        renderToStaticMarkup(
            <Popover portal={false} anchor={point}>
                x
            </Popover>
        );
        expect(lastOptions().elements).toBeUndefined();
    });
});

describe("the popover's dismissal and focus (#2646)", () => {
    it("closes on Escape and on a press outside, and asks its owner only when it closes", () => {
        const onClose = vi.fn();
        renderToStaticMarkup(
            <Popover portal={false} anchor={anchor} onClose={onClose}>
                x
            </Popover>
        );
        expect(lastDismiss()).toMatchObject({ enabled: true });
        const { onOpenChange } = lastOptions();
        onOpenChange(true);
        expect(onClose).not.toHaveBeenCalled();
        onOpenChange(false);
        expect(onClose).toHaveBeenCalledTimes(1);
    });

    it("leaves the dismissal to a card that owns it", () => {
        renderToStaticMarkup(
            <Popover portal={false} anchor={anchor} dismiss={false}>
                x
            </Popover>
        );
        expect(lastDismiss()).toMatchObject({ enabled: false });
    });

    it("hands the press rule of its owner to floating-ui", () => {
        const outsidePress = vi.fn();
        renderToStaticMarkup(
            <Popover portal={false} anchor={anchor} dismiss={{ outsidePress, capture: { escapeKey: true } }}>
                x
            </Popover>
        );
        expect(lastDismiss()).toMatchObject({ enabled: true, outsidePress, capture: { escapeKey: true } });
    });

    it("manages the focus only when asked: in on open, back to the button on close, never a modal", () => {
        renderToStaticMarkup(
            <Popover portal={false} anchor={anchor}>
                x
            </Popover>
        );
        expect(recorded.focus).toEqual([]);
        renderToStaticMarkup(
            <Popover portal={false} anchor={anchor} focus="managed">
                x
            </Popover>
        );
        expect(recorded.focus).toEqual([{ modal: false, initialFocus: 0, returnFocus: true, context: undefined }]);
    });
});
