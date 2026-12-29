// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The confirmation of "Abandon the RC" (FR-REL-010 AC-3): it says what goes and what stays before the click, shows the
// server's refusal as it comes (FR-REL-006) and calls the existing unfreeze route, nothing else. Invented data only.

import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
    unfreeze: vi.fn(),
    // What useState holds, by the order the dialog declares its states (busy, failure), and the setters it was given.
    values: {} as Record<number, unknown>,
    setters: [] as any[],
    calls: 0,
}));

vi.mock("react", async (original) => ({
    ...(await original<typeof import("react")>()),
    useState: (init: unknown) => {
        const at = m.calls++;
        const setter = vi.fn();
        m.setters[at] = setter;
        return [at in m.values ? m.values[at] : init, setter];
    },
}));
vi.mock("../i18n/i18n", async (original) => {
    const real = await original<typeof import("../i18n/i18n")>();
    return { ...real, useT: () => real.t, useTCount: () => real.tCount };
});
vi.mock("./mission-client", () => ({ missionUnfreezeLine: m.unfreeze }));
vi.mock("../dialog-frame", () => ({
    DialogFrame: ({ title, subtitle, children, buttons }: any) => (
        <section data-title={title} data-subtitle={subtitle}>
            {children}
            {buttons}
        </section>
    ),
}));

import { AbandonRcDialog } from "./abandon-rc-dialog";

const onClose = vi.fn();
const onDone = vi.fn();

function props(over: Partial<React.ComponentProps<typeof AbandonRcDialog>> = {}) {
    return { dir: "/p", version: "1.2.0", trunk: "develop", line: "rc-1.2.0", notOnTrunk: 0, onClose, onDone, ...over };
}

function render(over: Partial<React.ComponentProps<typeof AbandonRcDialog>> = {}): string {
    m.calls = 0;
    return renderToStaticMarkup(<AbandonRcDialog {...props(over)} />);
}

function findAll(node: any, predicate: (node: any) => boolean): any[] {
    if (node == null || typeof node !== "object") return [];
    if (Array.isArray(node)) return node.flatMap((child) => findAll(child, predicate));
    return [...(predicate(node) ? [node] : []), ...findAll(node.props?.children, predicate)];
}

function goButton() {
    m.calls = 0;
    const tree = AbandonRcDialog(props()) as any;
    const buttons = findAll(tree.props.buttons, (n) => n.props?.["data-testid"] === "abandon-rc-go");
    expect(buttons).toHaveLength(1);
    return buttons[0];
}

beforeEach(() => {
    m.values = {};
    m.setters = [];
    m.calls = 0;
    m.unfreeze.mockReset();
    onClose.mockReset();
    onDone.mockReset();
});

describe("abandoning the RC (AC-3)", () => {
    it("names the RC and says what goes and what stays before anything is deleted", () => {
        const html = render();
        expect(html).toContain('data-title="Abandon the RC 1.2.0"');
        expect(html).toContain("Deletes the RC&#x27;s branch; its fixes stay on the trunk.");
        expect(html).toContain("deletes its branch rc-1.2.0 and the record of its freeze");
        expect(html).toContain("Its fixes stay on develop");
        expect(html).toContain("Nothing is deleted before your click.");
        expect(html).toContain("Abandon the RC 1.2.0");
        expect(html).not.toContain("abandon-rc-unsafe");
        expect(html).not.toContain("abandon-rc-failure");
    });

    it("warns that the server will refuse while a fix of the RC is not on the trunk yet", () => {
        const one = render({ notOnTrunk: 1 });
        expect(one).toContain("abandon-rc-unsafe");
        expect(one).toContain(
            "1 fix of the RC is not on develop yet: abandoning is refused until its carry has merged."
        );
        expect(render({ notOnTrunk: 3 })).toContain("3 fixes of the RC are not on develop yet");
    });

    it("shows the refusal of the server as it is worded", () => {
        m.values = { 1: "the RC holds a fix the trunk lacks" };
        const html = render();
        expect(html).toContain("abandon-rc-failure");
        expect(html).toContain("the RC holds a fix the trunk lacks");
    });

    it("never names a machine or a system, and calls the line the RC", () => {
        const text = render().replace(/<[^>]*>/g, " ");
        expect(text).not.toMatch(/release line/i);
        expect(text).not.toMatch(/\b(mac|macos|windows|finder)\b/i);
    });
});

describe("the click that abandons", () => {
    it("calls the unfreeze route for the RC's version, then tells the panel", async () => {
        m.unfreeze.mockResolvedValue(undefined);
        goButton().props.onClick();
        await vi.waitFor(() => expect(onDone).toHaveBeenCalledTimes(1), { timeout: 30_000 });
        expect(m.unfreeze).toHaveBeenCalledWith("/p", "1.2.0");
        expect(m.setters[1]).toHaveBeenCalledWith("");
    });

    it("keeps the dialog open and says why when the route refuses", async () => {
        m.unfreeze.mockRejectedValue(new Error("the RC holds a fix the trunk lacks"));
        goButton().props.onClick();
        await vi.waitFor(() => expect(m.setters[1]).toHaveBeenCalledWith("the RC holds a fix the trunk lacks"), {
            timeout: 30_000,
        });
        expect(onDone).not.toHaveBeenCalled();
    });

    it("cannot be clicked while a fix of the RC is not on the trunk yet, and says why next to it", () => {
        m.calls = 0;
        const tree = AbandonRcDialog(props({ notOnTrunk: 2 })) as any;
        const buttons = findAll(tree.props.buttons, (n) => n.props?.["data-testid"] === "abandon-rc-go");
        expect(buttons[0].props.disabled).toBe(true);
        expect(render({ notOnTrunk: 2 })).toContain("abandon-rc-unsafe");
        expect(goButton().props.disabled).toBe(false);
    });

    it("cannot be clicked, nor closed, while it works", () => {
        m.values = { 0: true };
        m.calls = 0;
        const tree = AbandonRcDialog(props()) as any;
        const buttons = findAll(tree.props.buttons, (n) => n.props?.["data-testid"] === "abandon-rc-go");
        expect(buttons[0].props.disabled).toBe(true);
        expect(tree.props.onEscape).toBeUndefined();
        expect(tree.props.onBackdrop).toBeUndefined();
    });
});
