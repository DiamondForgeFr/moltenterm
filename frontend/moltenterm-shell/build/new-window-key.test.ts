// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// New Window's key off macOS (#2727, review). Ctrl+Alt+N is AltGr+N on keyboards that have an AltGr key (it types a letter
// there), and Ctrl+Shift+N is the private page's, as in a browser: New Window takes Ctrl+Shift+Alt+N, the same everywhere it
// is bound, shown or documented. Read once, at collection: the files are small and few.

import { readFileSync } from "fs";
import { join, resolve } from "path";
import { describe, expect, it } from "vitest";
import { NewWindowMenuAccelerator, NewWindowWaveKey } from "../../../emain/moltenterm-new-window-keys";

const Root = resolve(__dirname, "../../..");
const read = (path: string) => readFileSync(join(Root, path), "utf8");

const Menu = read("emain/emain-menu.ts");
const TabView = read("emain/emain-tabview.ts");
const Docs = read("docs/docs/keybindings.mdx");
const Registry = read("frontend/moltenterm-shell/shortcuts/registry.ts");
const Upstream = read("UPSTREAM.md");

describe("New Window's key off macOS", () => {
    it("is Ctrl+Shift+Alt+N: no AltGr combination and not the private page's key", () => {
        expect(NewWindowMenuAccelerator(false)).toBe("Ctrl+Shift+Alt+N");
        expect(NewWindowWaveKey).toBe("Ctrl:Shift:Alt:n");
        for (const key of [NewWindowMenuAccelerator(false), NewWindowWaveKey]) {
            expect(key).toMatch(/Shift/);
            expect(key).not.toMatch(/^Ctrl[+:]Alt[+:]/);
        }
    });

    it("stays ⌥⌘N on macOS", () => {
        expect(NewWindowMenuAccelerator(true)).toBe("Command+Alt+N");
    });

    it("is the one the File menu and the Windows accelerators bind", () => {
        expect(Menu).toContain("NewWindowMenuAccelerator(");
        expect(Menu).not.toMatch(/CommandOrControl\+Alt\+N/);
        expect(TabView).toContain("NewWindowWaveKey");
        expect(TabView).not.toContain('"Ctrl:Alt:n"');
    });

    it("is the one the keybindings page, the registry's note and the ledger name", () => {
        expect(Docs).toContain("Ctrl+Shift+Alt+N on Linux and Windows");
        expect(Registry).toContain("Ctrl+Shift+Alt+N off macOS");
        expect(Upstream).toContain("Ctrl+Shift+Alt+N");
        for (const text of [Docs, Registry, Menu, TabView]) {
            expect(text).not.toMatch(/Ctrl\+Alt\+N/);
        }
    });
});
