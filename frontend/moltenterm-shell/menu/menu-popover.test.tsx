// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

type Recorded = { floating: Record<string, any>[]; dismiss: Record<string, any>[]; focus: Record<string, any>[] };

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
        // The real portal draws nothing on a server render, where it has no document to portal into.
        FloatingPortal: ({ children }: Record<string, any>) => children,
    };
});

import { MenuPopover } from "./menu-popover";

const pane = { nodeType: 1 } as unknown as Element;
const button = {
    nodeType: 1,
    closest: (selector: string) => (selector === "[data-blockid]" ? pane : null),
    getBoundingClientRect: () => ({ x: 0, y: 0, width: 10, height: 10, top: 0, left: 0, right: 10, bottom: 10 }),
} as unknown as Element;

const options = () => recorded.floating[recorded.floating.length - 1];
const dismissal = () => recorded.dismiss[recorded.dismiss.length - 1];

beforeEach(() => {
    recorded.floating.length = 0;
    recorded.dismiss.length = 0;
    recorded.focus.length = 0;
});

describe("the card the app opens under a button (#2646: moved out of mission/)", () => {
    it("opens under the button's start, fixed, in the order the menus place themselves", () => {
        renderToStaticMarkup(
            <MenuPopover anchor={button} onClose={() => {}}>
                x
            </MenuPopover>
        );
        expect(options()).toMatchObject({ placement: "bottom-start", strategy: "fixed", open: true, transform: false });
        expect(options().middleware.map((m: { name: string }) => m.name)).toEqual(["offset", "flip", "shift", "size"]);
        expect(options().elements).toEqual({ reference: button });
    });

    it("is the suite's card at the popover layer, with its caller's room and name", () => {
        const html = renderToStaticMarkup(
            <MenuPopover
                anchor={button}
                onClose={() => {}}
                className="flex w-80 flex-col"
                role="dialog"
                ariaLabel="Build"
            >
                x
            </MenuPopover>
        );
        expect(html).toContain('class="df-popover overflow-y-auto p-3 flex w-80 flex-col"');
        expect(html).toContain('data-elevation="raised"');
        expect(html).not.toContain("data-layer");
        expect(html).toContain('role="dialog"');
        expect(html).toContain('aria-label="Build"');
        expect(html).toContain('data-testid="menu-popover"');
    });

    it("opens where its caller says, the line map's details above their mark", () => {
        renderToStaticMarkup(
            <MenuPopover anchor={button} onClose={() => {}} placement="top">
                x
            </MenuPopover>
        );
        expect(options().placement).toBe("top");
    });

    it("closes on Escape and on a press outside, but a press in a menu it opened is not outside", () => {
        const onClose = vi.fn();
        renderToStaticMarkup(
            <MenuPopover anchor={button} onClose={onClose}>
                x
            </MenuPopover>
        );
        const { outsidePress, enabled } = dismissal();
        expect(enabled).toBe(true);
        const inMenu = { target: { closest: (selector: string) => (selector === ".molten-menu-layer" ? {} : null) } };
        const elsewhere = { target: { closest: () => null } };
        expect(outsidePress(inMenu)).toBe(false);
        expect(outsidePress(elsewhere)).toBe(true);
        options().onOpenChange(false);
        expect(onClose).toHaveBeenCalledTimes(1);
    });

    it("takes the keyboard focus and gives it back only when asked to (#2326)", () => {
        renderToStaticMarkup(
            <MenuPopover anchor={button} onClose={() => {}}>
                x
            </MenuPopover>
        );
        expect(recorded.focus).toEqual([]);
        renderToStaticMarkup(
            <MenuPopover anchor={button} onClose={() => {}} focusManaged>
                x
            </MenuPopover>
        );
        expect(recorded.focus).toEqual([{ modal: false, initialFocus: 0, returnFocus: true, context: undefined }]);
    });
});
