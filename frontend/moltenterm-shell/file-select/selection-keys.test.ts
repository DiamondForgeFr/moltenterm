// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The keys of the file panel's selection (FR-FILE-006 AC-2, TC-FILE-006): what each key is on each platform, which keys
// the selection leaves alone, and that no key the selection takes is a key the window, the app or the panel already
// takes. The shortcut tables are read at collection (a scan of sources has no timeout), the checks run after.

import { adaptFromReactOrNativeKeyEvent, checkKeyPressed, setKeyUtilPlatform } from "@/util/keyutil";
import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { platformShortcuts, shortcutBindings } from "../shortcuts/registry";
import {
    isTextField,
    PageJumpSize,
    platformMod,
    selectionKey,
    targetIndex,
    type SelectionKeyEvent,
} from "./selection-keys";

type Press = { key: string; shift?: boolean; meta?: boolean; control?: boolean; alt?: boolean };

function event(p: Press): SelectionKeyEvent {
    return { key: p.key, shift: !!p.shift, meta: !!p.meta, control: !!p.control, alt: !!p.alt };
}

function key(p: Press, mac: boolean) {
    return selectionKey(event(p), mac);
}

describe("macOS keys", () => {
    it("arrows, Page Up, Page Down, Home and End move one entry; Shift extends the range", () => {
        for (const [name, to] of [
            ["ArrowUp", "up"],
            ["ArrowDown", "down"],
            ["PageUp", "pageup"],
            ["PageDown", "pagedown"],
            ["Home", "home"],
            ["End", "end"],
        ] as const) {
            expect(key({ key: name }, true)).toEqual({ kind: "move", to, how: "single" });
            expect(key({ key: name, shift: true }, true)).toEqual({ kind: "move", to, how: "extend" });
        }
    });

    it("Option with Up, Down, Home or End moves the cursor alone", () => {
        for (const [name, to] of [
            ["ArrowUp", "up"],
            ["ArrowDown", "down"],
            ["Home", "home"],
            ["End", "end"],
        ] as const) {
            expect(key({ key: name, alt: true }, true)).toEqual({ kind: "move", to, how: "cursor" });
        }
    });

    it("Command with Enter toggles the entry under the cursor and Command with A selects all", () => {
        expect(key({ key: "Enter", meta: true }, true)).toEqual({ kind: "toggle" });
        expect(key({ key: "a", meta: true }, true)).toEqual({ kind: "all" });
        expect(key({ key: "A", meta: true }, true)).toEqual({ kind: "all" });
    });

    it("leaves Command with the arrows to the panel (Parent folder, Back, Forward) and Ctrl to the terminal's habits", () => {
        for (const name of ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Home", "End"]) {
            expect(key({ key: name, meta: true }, true)).toBeNull();
        }
        expect(key({ key: "Enter", control: true }, true)).toBeNull();
        expect(key({ key: "a", control: true }, true)).toBeNull();
        expect(key({ key: "ArrowUp", control: true }, true)).toBeNull();
    });

    it("leaves a plain Enter, Space, Backspace and the letters to the panel", () => {
        for (const name of ["Enter", " ", "Backspace", "a", "f", "Tab"]) {
            expect(key({ key: name }, true)).toBeNull();
        }
    });
});

describe("keys off macOS", () => {
    it("the plain and Shift keys are the same", () => {
        expect(key({ key: "ArrowDown" }, false)).toEqual({ kind: "move", to: "down", how: "single" });
        expect(key({ key: "End", shift: true }, false)).toEqual({ kind: "move", to: "end", how: "extend" });
    });

    it("Ctrl with Up, Down, Home or End moves the cursor alone; Ctrl with Page Up or Page Down is the window's", () => {
        for (const [name, to] of [
            ["ArrowUp", "up"],
            ["ArrowDown", "down"],
            ["Home", "home"],
            ["End", "end"],
        ] as const) {
            expect(key({ key: name, control: true }, false)).toEqual({ kind: "move", to, how: "cursor" });
        }
        expect(key({ key: "PageUp", control: true }, false)).toBeNull();
        expect(key({ key: "PageDown", control: true }, false)).toBeNull();
    });

    it("Ctrl with Enter toggles and Ctrl with A selects all", () => {
        expect(key({ key: "Enter", control: true }, false)).toEqual({ kind: "toggle" });
        expect(key({ key: "a", control: true }, false)).toEqual({ kind: "all" });
    });

    it("never reads Alt, which is Wave's Command here (Alt with Up is Parent folder), nor the Windows or Super key", () => {
        for (const name of ["ArrowUp", "ArrowDown", "Home", "End", "Enter", "a"]) {
            expect(key({ key: name, alt: true }, false)).toBeNull();
            expect(key({ key: name, meta: true }, false)).toBeNull();
        }
        expect(key({ key: "Enter", control: true, alt: true }, false)).toBeNull();
    });

    it("Ctrl with Shift is the window's chord, not ours", () => {
        for (const name of ["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", "Enter", "a"]) {
            expect(key({ key: name, control: true, shift: true }, false)).toBeNull();
        }
    });
});

describe("Escape", () => {
    it("a plain Escape is the selection's first, any modifier is not", () => {
        expect(key({ key: "Escape" }, true)).toEqual({ kind: "escape" });
        expect(key({ key: "Escape" }, false)).toEqual({ kind: "escape" });
        expect(key({ key: "Escape", shift: true }, true)).toBeNull();
        expect(key({ key: "Escape", meta: true }, true)).toBeNull();
        expect(key({ key: "Escape", control: true }, false)).toBeNull();
    });
});

describe("Move to trash", () => {
    it("is Command with Backspace on macOS, and nothing else is", () => {
        expect(key({ key: "Backspace", meta: true }, true)).toEqual({ kind: "trash" });
        for (const p of [
            { key: "Backspace" },
            { key: "Delete" },
            { key: "Delete", meta: true },
            { key: "Backspace", meta: true, shift: true },
            { key: "Backspace", meta: true, alt: true },
            { key: "Backspace", meta: true, control: true },
            { key: "Backspace", control: true },
            { key: "Backspace", alt: true },
        ]) {
            expect(key(p, true), describePress(p)).toBeNull();
        }
    });

    it("is Delete alone elsewhere, and a modified Delete or any Backspace is not", () => {
        expect(key({ key: "Delete" }, false)).toEqual({ kind: "trash" });
        for (const p of [
            { key: "Backspace" },
            { key: "Backspace", control: true },
            { key: "Backspace", meta: true },
            { key: "Delete", shift: true },
            { key: "Delete", control: true },
            { key: "Delete", alt: true },
            { key: "Delete", meta: true },
        ]) {
            expect(key(p, false), describePress(p)).toBeNull();
        }
    });
});

describe("Copy, Cut and Paste", () => {
    it("are the platform's modifier with C, X and V, in either case of the letter", () => {
        for (const [letter, kind] of [
            ["c", "copy"],
            ["x", "cut"],
            ["v", "paste"],
        ] as const) {
            expect(key({ key: letter, meta: true }, true)).toEqual({ kind });
            expect(key({ key: letter.toUpperCase(), meta: true }, true)).toEqual({ kind });
            expect(key({ key: letter, control: true }, false)).toEqual({ kind });
            expect(key({ key: letter.toUpperCase(), control: true }, false)).toEqual({ kind });
        }
    });

    it("are never the other platform's modifier: Ctrl with C on macOS is the terminal's interrupt, and the Windows key is not ours", () => {
        for (const letter of ["c", "x", "v"]) {
            expect(key({ key: letter, control: true }, true), `mac ctrl ${letter}`).toBeNull();
            expect(key({ key: letter, meta: true }, false), `other meta ${letter}`).toBeNull();
            expect(key({ key: letter, meta: true, control: true }, true), `mac both ${letter}`).toBeNull();
            expect(key({ key: letter, meta: true, control: true }, false), `other both ${letter}`).toBeNull();
        }
    });

    it("are not the chords that carry Shift or Alt: Ctrl with Shift and C is the terminal's copy, Alt is Wave's Command", () => {
        for (const letter of ["c", "x", "v"]) {
            for (const mac of [true, false]) {
                const mod = mac ? { meta: true } : { control: true };
                expect(key({ key: letter, shift: true, ...mod }, mac), `shift ${letter} ${mac}`).toBeNull();
                expect(key({ key: letter, alt: true, ...mod }, mac), `alt ${letter} ${mac}`).toBeNull();
            }
        }
    });

    it("are not a plain letter, which the panel types into its filter", () => {
        for (const letter of ["c", "x", "v", "C", "X", "V"]) {
            expect(key({ key: letter }, true)).toBeNull();
            expect(key({ key: letter }, false)).toBeNull();
        }
    });
});

describe("platform modifier of a click", () => {
    it("is Command on macOS and Ctrl elsewhere, and never both", () => {
        expect(platformMod(true, { metaKey: true, ctrlKey: false })).toBe(true);
        expect(platformMod(true, { metaKey: false, ctrlKey: true })).toBe(false);
        expect(platformMod(true, { metaKey: true, ctrlKey: true })).toBe(false);
        expect(platformMod(false, { metaKey: false, ctrlKey: true })).toBe(true);
        expect(platformMod(false, { metaKey: true, ctrlKey: false })).toBe(false);
        expect(platformMod(false, { metaKey: false, ctrlKey: false })).toBe(false);
    });
});

describe("where a key goes", () => {
    it("moves by one, a page, or to either end, inside the listing", () => {
        expect(targetIndex("up", 3, 10)).toBe(2);
        expect(targetIndex("up", 0, 10)).toBe(0);
        expect(targetIndex("down", 3, 10)).toBe(4);
        expect(targetIndex("down", 9, 10)).toBe(9);
        expect(targetIndex("pagedown", 3, 100)).toBe(3 + PageJumpSize);
        expect(targetIndex("pagedown", 90, 100)).toBe(99);
        expect(targetIndex("pageup", 5, 100)).toBe(0);
        expect(targetIndex("pageup", 50, 100)).toBe(50 - PageJumpSize);
        expect(targetIndex("home", 7, 10)).toBe(0);
        expect(targetIndex("end", 2, 10)).toBe(9);
    });

    it("stays at 0 in an empty listing, and clamps a cursor that is past the end", () => {
        expect(targetIndex("down", 0, 0)).toBe(0);
        expect(targetIndex("end", 0, 0)).toBe(0);
        expect(targetIndex("up", 12, 5)).toBe(3);
    });
});

describe("a field the developer types into", () => {
    class FakeElement {
        tagName: string;
        isContentEditable = false;
        contentEditable = "inherit";
        classList: { contains: (name: string) => boolean };
        constructor(tagName: string, classes: string[] = []) {
            this.tagName = tagName;
            this.classList = { contains: (name) => classes.includes(name) };
        }
    }

    afterEach(() => {
        vi.unstubAllGlobals();
    });

    it("keeps Cmd/Ctrl+A for its text, and the block's own focus holder is not one", () => {
        vi.stubGlobal("HTMLElement", FakeElement);
        expect(isTextField(null)).toBe(false);
        expect(isTextField(new FakeElement("INPUT") as unknown as Element)).toBe(true);
        expect(isTextField(new FakeElement("TEXTAREA") as unknown as Element)).toBe(true);
        expect(isTextField(new FakeElement("INPUT", ["dummy-focus"]) as unknown as Element)).toBe(false);
        expect(isTextField(new FakeElement("INPUT", ["dummy"]) as unknown as Element)).toBe(false);
        expect(isTextField(new FakeElement("DIV") as unknown as Element)).toBe(false);
        const editable = new FakeElement("DIV");
        editable.isContentEditable = true;
        expect(isTextField(editable as unknown as Element)).toBe(true);
    });
});

// Every key the selection takes, on each platform, with each modifier set that makes it one.
const Names = [
    "ArrowUp",
    "ArrowDown",
    "PageUp",
    "PageDown",
    "Home",
    "End",
    "Enter",
    "a",
    "A",
    "c",
    "C",
    "x",
    "X",
    "v",
    "V",
    "Escape",
    "Backspace",
    "Delete",
];

function takenKeys(mac: boolean): Press[] {
    const taken: Press[] = [];
    for (const name of Names) {
        for (const shift of [false, true]) {
            for (const meta of [false, true]) {
                for (const control of [false, true]) {
                    for (const alt of [false, true]) {
                        const p = { key: name, shift, meta, control, alt };
                        if (key(p, mac) != null) {
                            taken.push(p);
                        }
                    }
                }
            }
        }
    }
    return taken;
}

function wave(p: Press, mac: boolean): WaveKeyboardEvent {
    setKeyUtilPlatform(mac ? "darwin" : "linux");
    return adaptFromReactOrNativeKeyEvent({
        type: "keydown",
        key: p.key,
        code: p.key,
        metaKey: !!p.meta,
        altKey: !!p.alt,
        ctrlKey: !!p.control,
        shiftKey: !!p.shift,
        repeat: false,
        location: 0,
    } as unknown as KeyboardEvent);
}

function describePress(p: Press): string {
    return [p.control && "Ctrl", p.alt && "Alt", p.shift && "Shift", p.meta && "Meta", p.key].filter(Boolean).join("+");
}

const KeyModelSource = fs.readFileSync(path.resolve(__dirname, "../../app/store/keymodel.ts"), "utf8");
const PreviewModelSource = fs.readFileSync(path.resolve(__dirname, "../../app/view/preview/preview-model.tsx"), "utf8");

function quoted(source: string, pattern: RegExp): string[] {
    return [...source.matchAll(pattern)].map((match) => match[1]);
}

// The window's key model registers its own keys in keymodel.ts and the modules it calls (the registry lists them, and
// window-keys.test.ts checks the tables against it); the panel's own are the literals of PreviewModel.keyDownHandler.
const KeyModelLiterals = quoted(KeyModelSource, /globalKeyMap\.set\("([^"]+)"/g);
const PanelLiterals = quoted(PreviewModelSource, /checkKeyPressed\(e, "([^"]+)"\)/g);

// Escape closes a dialog or the search first, then falls to the panel: the selection's own Escape only runs when
// neither is open. The panel's Escape of #1624 is Stay while the panel asks, which runs before the listing's keys.
const EscapeFirst = new Set(["escape"]);

describe("no key of the selection is taken first by another shortcut", () => {
    for (const mac of [true, false]) {
        const platform = mac ? "macOS" : "Windows and Linux";
        const taken = takenKeys(mac);

        it(`${platform}: the selection takes keys to check`, () => {
            expect(taken.length).toBeGreaterThanOrEqual(20);
        });

        it(`${platform}: the registry's window and app shortcuts do not match any of them`, () => {
            const clashes: string[] = [];
            for (const shortcut of platformShortcuts(mac)) {
                if ((shortcut.scope !== "global" && shortcut.scope !== "app") || EscapeFirst.has(shortcut.id)) {
                    continue;
                }
                for (const binding of shortcutBindings(shortcut)) {
                    for (const p of taken) {
                        if (checkKeyPressed(wave(p, mac), binding)) {
                            clashes.push(`${shortcut.id} (${binding}) takes ${describePress(p)}`);
                        }
                    }
                }
            }
            expect(clashes).toEqual([]);
        });

        it(`${platform}: the key model's own literals and the panel's do not match any of them`, () => {
            const clashes: string[] = [];
            for (const binding of [...KeyModelLiterals, ...PanelLiterals]) {
                if (binding === "Escape") {
                    continue;
                }
                for (const p of taken) {
                    if (checkKeyPressed(wave(p, mac), binding)) {
                        clashes.push(`${binding} takes ${describePress(p)}`);
                    }
                }
            }
            expect(clashes).toEqual([]);
        });
    }

    it("the scans found the tables they read", () => {
        expect(KeyModelLiterals).toContain("Cmd:f");
        expect(KeyModelLiterals).toContain("Escape");
        expect(PanelLiterals).toEqual(expect.arrayContaining(["Cmd:ArrowUp", "Cmd:ArrowLeft", "Cmd:ArrowRight"]));
    });

    it("Escape is the registry's close-a-dialog-or-search, which gives the key back when none is open", () => {
        const escape = platformShortcuts(true).find((s) => EscapeFirst.has(s.id));
        expect(escape.keys).toBe("Escape");
        expect(KeyModelSource).toMatch(/globalKeyMap\.set\("Escape", \(\) => \{[\s\S]*?return false;\s*\}\);/);
    });
});
