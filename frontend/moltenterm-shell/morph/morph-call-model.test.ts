// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from "vitest";
import { setTestMatrix } from "../agent-info/agent-features-fixture";
import en from "../i18n/locales/en.json";
import fr from "../i18n/locales/fr.json";
import { morphCall, morphCallText, morphChoice, morphTarget, workspaceMorphTarget } from "./morph-call-model";

// The interface reads wavesrv's real compatibility matrix (FR-AGC-003).
setTestMatrix();

function lookup(dict: any, key: string): unknown {
    return key.split(".").reduce((o, k) => (o == null ? undefined : o[k]), dict);
}

const a = (blockid: string, extra: any) => ({ blockid, workspaceid: "w", version: 1, ...extra });

describe("morph call (#1653, #1672)", () => {
    it("types each agent's own morph call followed by a space, never Enter", () => {
        expect(morphCallText("claude")).toBe("/mt-morph ");
        expect(morphCallText("codex")).toBe("$mt-morph ");
        expect(morphCallText("kimi")).toBe("/skill:mt-morph ");
        expect(morphCallText("gemini")).toBe("/mt-morph ");
        expect(morphCallText(undefined)).toBe("/mt-morph ");
        expect(morphCall("codex")).toBe("$mt-morph");
    });

    it("calls /mt-morph in the subscription CLIs, and gives an unknown agent the plain request (#1680)", () => {
        for (const agent of ["antigravity", "copilot", "cursor", "grok", "vibe"]) {
            expect(morphCall(agent)).toBe("/mt-morph");
        }
        expect(morphCall("someagent")).toBe("");
        expect(morphCallText("someagent", " kanban\nboard ")).toBe("kanban board");
        for (const key of [
            "newView.morph.askPlain",
            "library.panels.morph.aboutPlain",
            "library.panels.morph.typePlain",
        ]) {
            expect(typeof lookup(en, key)).toBe("string");
            expect(typeof lookup(fr, key)).toBe("string");
        }
    });

    it("adds what was typed in the launcher, never anything that would send it", () => {
        expect(morphCallText("claude", "kanban board")).toBe("/mt-morph kanban board");
        expect(morphCallText("codex", "  kanban  ")).toBe("$mt-morph kanban");
        expect(morphCallText("kimi", "a\r\nb\tc\u0003d\u007f")).toBe("/skill:mt-morph a b c d");
        expect(morphCallText("claude", "board\r")).not.toMatch(/[\r\n]/);
    });
});

describe("morph target (#1653, #1672)", () => {
    it("picks the current view's agent, then a free prompt, then the latest", () => {
        const busyHere = a("b1", { tabid: "t1", state: "working", started: 1 });
        const freeThere = a("b2", { tabid: "t2", state: "idle", started: 2 });
        const freeLater = a("b3", { tabid: "t2", state: "done", started: 3 });
        const background = a("b4", { tabid: "t3", state: "working", background: true, started: 0 });
        expect(morphTarget([freeThere, busyHere], "t1").blockid).toBe("b1");
        expect(morphTarget([busyHere, freeThere, freeLater], "t9").blockid).toBe("b3");
        expect(morphTarget([busyHere, background], "t9").blockid).toBe("b4");
        expect(morphTarget([], "t1")).toBeNull();
        expect(morphTarget(null, "t1")).toBeNull();
    });

    it("only looks in the current workspace", () => {
        const here = a("b1", { tabid: "t1", state: "idle", started: 1 });
        const elsewhere = { ...a("b2", { tabid: "t2", state: "idle", started: 2 }), workspaceid: "other" };
        const data: any = { states: { b1: here, b2: elsewhere } };
        expect(workspaceMorphTarget(data, "w", "t9").blockid).toBe("b1");
        expect(workspaceMorphTarget(data, "none", "t9")).toBeNull();
        expect(workspaceMorphTarget(null, "w", "t9")).toBeNull();
    });
});

describe("morph choice (FR-AGC-005)", () => {
    const canMorph = (agent: string) => agent !== "opencode";

    it("sends the call only to an agent that runs MoltenTerm's guides, the current view's first", () => {
        const opencodeHere = a("b1", { tabid: "t1", agent: "opencode", state: "idle", started: 3 });
        const claudeThere = a("b2", { tabid: "t2", agent: "claude", state: "idle", started: 1 });
        expect(morphChoice([opencodeHere, claudeThere], "t1", canMorph)).toEqual({ agent: claudeThere, unable: null });
    });

    it("names the agent it would have gone to when none can take it, so the hint says why", () => {
        const opencode = a("b1", { tabid: "t1", agent: "opencode", state: "idle", started: 3 });
        expect(morphChoice([opencode], "t1", canMorph)).toEqual({ agent: null, unable: opencode });
        expect(morphChoice([], "t1", canMorph)).toEqual({ agent: null, unable: null });
        expect(morphChoice(null, "t1", canMorph)).toEqual({ agent: null, unable: null });
    });
});

describe("launcher hint texts (#1672)", () => {
    it("has its texts in both languages with the same placeholders", () => {
        for (const key of ["ask", "askTitle", "noAgent", "start", "startOther", "startTitle"]) {
            const e = lookup(en, `newView.morph.${key}`) as string;
            const f = lookup(fr, `newView.morph.${key}`) as string;
            expect(e, key).toBeTruthy();
            expect(f, key).toBeTruthy();
            const holes = (s: string) => (s.match(/\{\w+\}/g) ?? []).sort();
            expect(holes(f), key).toEqual(holes(e));
        }
    });
});
