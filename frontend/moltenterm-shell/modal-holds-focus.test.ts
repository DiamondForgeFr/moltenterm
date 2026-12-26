// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// No key goes to a block while a modal of ours holds the keyboard focus (#2899): a dialog's own button is no input, so
// the key model took its Enter for the focused panel's and a file opened behind the dialog.
//
// The focused element is found in the real markup of the dialogs (the suite's DialogFrame, Wave's Modal and FlexiModal),
// not in a stand-in of it: in Wave's modal the backdrop sits beside the dialog, so a selector that names the backdrop
// never matches a button of the dialog, which a faked ancestry could not tell. There is no DOM in these tests, so the
// ancestry is read from the markup and answers `closest` for the selector modalHoldsFocus really asks.

import { readFileSync } from "node:fs";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("react-dom", async (importOriginal) => {
    const actual = await importOriginal<typeof import("react-dom")>();
    const createPortal = (node: ReactNode) => node;
    return { ...actual, default: { ...actual, createPortal }, createPortal };
});

import { FlexiModal, Modal } from "@/app/modals/modal";
import { DialogFrame } from "./dialog-frame";
import { planRemoval } from "./file-select/file-remove";
import { FileRemoveQuestion } from "./file-select/file-remove-views";
import { modalHoldsFocus } from "./modal-open";

const KeyModel = readFileSync(new URL("../app/store/keymodel.ts", import.meta.url), "utf8");

const VoidTags = new Set([
    "area",
    "base",
    "br",
    "col",
    "embed",
    "hr",
    "img",
    "input",
    "link",
    "meta",
    "source",
    "track",
    "wbr",
]);
const TestId = "data-testid";

// The class lists of an element and of all it sits in, from the root down to it.
function ancestryOf(markup: string, testId: string): string[][] {
    const stack: string[][] = [];
    for (const tag of markup.matchAll(/<(\/?)([a-zA-Z][a-zA-Z0-9]*)([^>]*)>/g)) {
        const [, closing, name, attrs] = tag;
        if (closing) {
            stack.pop();
            continue;
        }
        const classes = (attrs.match(/\sclass="([^"]*)"/)?.[1] ?? "").split(/\s+/).filter((c) => c !== "");
        stack.push(classes);
        if (attrs.includes(`${TestId}="${testId}"`)) {
            return stack.slice();
        }
        if (VoidTags.has(name) || attrs.trimEnd().endsWith("/")) {
            stack.pop();
        }
    }
    return null;
}

// The focused element for modalHoldsFocus: `closest` takes the selector it is given (a list of `.class`), as a browser
// does, and matches an element of the ancestry that has one of the classes.
function focusOn(ancestry: string[][]) {
    vi.stubGlobal("document", {
        activeElement: {
            closest: (selector: string) => {
                const wanted = selector.split(",").map((s) => s.trim().replace(/^\./, ""));
                return ancestry.some((classes) => wanted.some((c) => classes.includes(c))) ? {} : null;
            },
        },
        // The portals of Wave's modals ask for the app's root, which the markup does not need.
        getElementById: () => ({}),
        body: {},
    });
}

function focusIn(node: ReactNode, wrapper = "div") {
    vi.stubGlobal("document", { body: {}, getElementById: () => ({}) });
    const markup = renderToStaticMarkup(createElement(wrapper, null, node));
    const ancestry = ancestryOf(markup, "inside");
    expect(ancestry, "the button is in the markup").not.toBeNull();
    focusOn(ancestry);
    return ancestry;
}

const Inside = createElement("button", { type: "button", [TestId]: "inside" }, "OK");

afterEach(() => {
    vi.unstubAllGlobals();
});

describe("the focus held by a modal, in the markup of each dialog", () => {
    it("is held by a button of the suite's DialogFrame, which stands in the scrim", () => {
        const ancestry = focusIn(
            createElement(DialogFrame, { role: "test-dialog", title: "Give", buttons: Inside, children: "Body" })
        );
        expect(ancestry.some((classes) => classes.includes("molten-scrim"))).toBe(true);
        expect(modalHoldsFocus()).toBe(true);
    });

    it("is held by a button of Wave's Modal, whose backdrop sits beside the dialog", () => {
        const ancestry = focusIn(createElement(Modal, { onClose: () => {} }, Inside));
        expect(ancestry.some((classes) => classes.includes("modal"))).toBe(true);
        expect(ancestry.some((classes) => classes.includes("modal-wrapper"))).toBe(true);
        expect(
            ancestry.some((classes) => classes.includes("modal-backdrop")),
            "the backdrop is not an ancestor of the dialog's button"
        ).toBe(false);
        expect(modalHoldsFocus()).toBe(true);
    });

    it("is held by a button of Wave's FlexiModal too", () => {
        const ancestry = focusIn(createElement(FlexiModal, null, Inside));
        expect(ancestry.some((classes) => classes.includes("modal-backdrop"))).toBe(false);
        expect(modalHoldsFocus()).toBe(true);
    });

    // The file panel's question of Move to trash is not a modal: it holds the listing inert and answers its own keys, and
    // the panel's handler reads the rest. A give dialog is the window's modal and holds the keys itself: the two are held
    // by different means, and neither is taken for the other.
    it("is not held by a button of the file panel's question, which holds the listing by other means", () => {
        vi.stubGlobal("document", { body: {}, getElementById: () => ({}) });
        const entries = [
            { path: "~/work/demo/api-notes.md", name: "api-notes.md", isDir: false },
            { path: "~/work/demo/changelog.md", name: "changelog.md", isDir: false },
        ];
        const markup = renderToStaticMarkup(
            createElement(FileRemoveQuestion, {
                plan: planRemoval("", entries),
                onCancel: () => {},
                onConfirm: () => {},
            })
        );
        const ancestry = ancestryOf(markup, "file-remove-cancel");
        expect(ancestry, "Cancel is in the markup").not.toBeNull();
        expect(ancestry.some((classes) => classes.includes("molten-scrim"))).toBe(false);
        expect(ancestry.some((classes) => classes.includes("modal-wrapper"))).toBe(false);
        focusOn(ancestry);
        expect(modalHoldsFocus()).toBe(false);
    });

    it("is not held by a button of the page, or by no focus at all", () => {
        const ancestry = focusIn(createElement("section", { className: "panel" }, Inside));
        expect(ancestry.some((classes) => classes.includes("panel"))).toBe(true);
        expect(modalHoldsFocus()).toBe(false);
        vi.stubGlobal("document", { activeElement: null });
        expect(modalHoldsFocus()).toBe(false);
    });

    it("is not held where there is no document", () => {
        vi.stubGlobal("document", undefined);
        expect(modalHoldsFocus()).toBe(false);
    });
});

describe("the key model", () => {
    // The function is not exported and keymodel loads the whole app, so the guard reads its source: the check must stand
    // in shouldDispatchToBlock, before the input test that let a button's key through.
    it("sends no key to a block while a modal holds the focus", () => {
        const start = KeyModel.indexOf("function shouldDispatchToBlock(");
        expect(start).toBeGreaterThan(0);
        const body = KeyModel.slice(start, KeyModel.indexOf("\n}\n", start));
        const held = body.indexOf("modalHoldsFocus()");
        expect(held, "shouldDispatchToBlock asks modalHoldsFocus").toBeGreaterThan(0);
        expect(body.slice(held - 40, held)).toContain("if (");
        expect(body.slice(held, body.indexOf("return false", held) + 12)).toContain("return false");
        expect(held, "before the input test").toBeLessThan(body.indexOf('tagName == "INPUT"'));
    });
});
