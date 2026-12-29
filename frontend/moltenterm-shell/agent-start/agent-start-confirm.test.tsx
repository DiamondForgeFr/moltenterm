// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

import { globalStore } from "@/app/store/jotaiStore";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { AgentStartConfirm } from "./agent-start-confirm";
import { StartPrompt, StartQuestion } from "./agent-start-model";

// #2770: the question drawn in place is the suite's inline confirm, in the warning tone, with the reason and two answers.

function render(question: StartQuestion): string {
    const prompt = new StartPrompt(async () => null);
    globalStore.set(prompt.questionAtom, question);
    return renderToStaticMarkup(<AgentStartConfirm prompt={prompt} />);
}

describe("the question of a start past the budget, drawn in place", () => {
    it("draws nothing while there is no question", () => {
        expect(render(null)).toBe("");
    });

    it("is an alert dialog named by the question, in the warning tone", () => {
        const html = render({ kind: "limit", working: 6, max: 6 });
        expect(html).toContain('role="alertdialog"');
        expect(html).toContain('data-tone="warning"');
        expect(html).toContain(
            'aria-label="6 agents already work: that is the most this computer takes. Start it anyway?"'
        );
        expect(html).toContain('data-testid="agent-start-confirm"');
    });

    it("says why: the limit, more agents than the computer takes, and a computer under strain", () => {
        expect(render({ kind: "limit", working: 6, max: 6 })).toContain("that is the most this computer takes");
        expect(render({ kind: "over", working: 7, max: 6 })).toContain("more than the 6 this computer takes");
        expect(render({ kind: "busy", working: 2, max: 6 })).toContain("This computer is under heavy strain right now");
        expect(render({ kind: "busy", working: 2, max: 6, cause: "memory" })).toContain(
            "This computer is short of memory right now"
        );
        expect(render({ kind: "busy", working: 2, max: 6, cause: "load" })).toContain(
            "This computer is heavily loaded right now"
        );
    });

    it("offers two answers: Not now first, and Start anyway as the risky confirmation", () => {
        const html = render({ kind: "limit", working: 6, max: 6 });
        const notNow = html.indexOf('data-testid="agent-start-not-now"');
        const anyway = html.indexOf('data-testid="agent-start-anyway"');
        expect(notNow).toBeGreaterThan(-1);
        expect(anyway).toBeGreaterThan(notNow);
        expect(html).toContain("Not now");
        expect(html).toContain("Start anyway");
        const anywayTag = /<button[^>]*data-testid="agent-start-anyway"[^>]*>/.exec(html)?.[0] ?? "";
        expect(anywayTag).toContain("molten-btn-warning");
        expect(anywayTag).not.toContain("disabled");
    });
});
