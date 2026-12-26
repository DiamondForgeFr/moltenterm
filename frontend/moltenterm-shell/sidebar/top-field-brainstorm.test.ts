// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from "vitest";
import { brainstormCommandRow, fieldResults, FieldRow } from "./top-field-model";

const Focus = { onPage: false, viewName: "Main" };

const action: FieldRow = {
    id: "palette:action:brainstorm",
    group: "action",
    label: "Brainstorm with Brokk",
    keywords: ["brainstorm", "idea"],
    run: { kind: "palette", run: { kind: "brainstorm" } },
};

function results(query: string, name = "Brokk") {
    return fieldResults(query, [action], Focus, "Main", false, brainstormCommandRow(query, name, false));
}

// #3108 (AC-8): `/brainstorm` typed in the search field (Cmd or Ctrl+L) is a command, offered first, the same one his talk
// field reads; anything else that starts with those letters is a plain search.
describe("/brainstorm in the search field", () => {
    it("offers the command first, with no idea", () => {
        const found = results("/brainstorm");
        expect(found.flat[0].id).toBe("command:brainstorm");
        expect(found.flat[0].run).toEqual({ kind: "palette", run: { kind: "brainstorm", idea: "" } });
    });

    it("offers the command first with the idea that follows", () => {
        const found = results("/brainstorm a pet app");
        expect(found.flat[0].id).toBe("command:brainstorm");
        expect(found.flat[0].run).toEqual({ kind: "palette", run: { kind: "brainstorm", idea: "a pet app" } });
    });

    it("reads the command whatever its case, and keeps the idea as it was typed", () => {
        const found = results("  /BrainStorm   A Pet App  ");
        expect(found.flat[0].run).toEqual({ kind: "palette", run: { kind: "brainstorm", idea: "A Pet App" } });
    });

    it("reads spaces only after it as no idea", () => {
        const found = results("/brainstorm    ");
        expect(found.flat[0].id).toBe("command:brainstorm");
        expect(found.flat[0].run).toEqual({ kind: "palette", run: { kind: "brainstorm", idea: "" } });
    });

    it("keeps the web search one row away, after the command", () => {
        const ids = results("/brainstorm a pet app").flat.map((r) => r.id);
        expect(ids[0]).toBe("command:brainstorm");
        expect(ids[ids.length - 1]).toBe("search:web");
    });

    it("leaves /brainstormx as a plain search", () => {
        const found = results("/brainstormx");
        expect(found.flat.map((r) => r.id)).toEqual(["search:web"]);
    });

    it("leaves other words as a plain search, and brainstorm without the slash too", () => {
        expect(results("brainstorm").flat.some((r) => r.id === "command:brainstorm")).toBe(false);
        expect(results("a /brainstorm").flat.some((r) => r.id === "command:brainstorm")).toBe(false);
    });

    it("offers nothing where the brainstorm is not offered (no foreman's name: the gate is shut or he is hidden)", () => {
        expect(brainstormCommandRow("/brainstorm a pet app", "", false)).toBeNull();
        expect(results("/brainstorm a pet app", "").flat.map((r) => r.id)).toEqual(["search:web"]);
    });

    it("lists no command for an empty field", () => {
        expect(brainstormCommandRow("", "Brokk", false)).toBeNull();
        expect(brainstormCommandRow("   ", "Brokk", false)).toBeNull();
    });
});
