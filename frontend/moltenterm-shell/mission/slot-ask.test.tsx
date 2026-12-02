// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The question a run of the developer's own asks when no heavy-work slot is free (#2768): the suite's inline confirm, the holders
// named, Cancel and the two answers. The answers' behaviour is the hook's (useStartRun, CiLaunchCard); here the card says what
// it should and wires each button to its answer.

import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { SlotAsk } from "./slot-ask";
import type { SlotBusy } from "./slot-ask-model";

const busy: SlotBusy = {
    holders: [
        { agent: "Hilda", ticket: 2758, kind: "vitest" },
        { agent: "Sven", ticket: 2761, kind: "gotest" },
    ],
    inuse: 2,
    ceiling: 2,
    open: true,
};

function card(over: Partial<Parameters<typeof SlotAsk>[0]> = {}) {
    return renderToStaticMarkup(<SlotAsk busy={busy} onAnswer={vi.fn()} onCancel={vi.fn()} {...over} />);
}

describe("the question of a run that would wait", () => {
    it("is an alert dialog named by its question, naming who holds the slots", () => {
        const html = card();
        expect(html).toContain('role="alertdialog"');
        expect(html).toContain('aria-label="All 2 heavy-work slots are taken."');
        expect(html).toContain("In use: Hilda #2758 tests (vitest), Sven #2761 tests (Go).");
        expect(html).toContain('data-tone="warning"');
    });

    it("offers Cancel and the two answers, each answer with what it does", () => {
        const html = card();
        expect(html).toContain('data-testid="slot-ask-cancel"');
        expect(html).toMatch(/data-tip="[^"]*ahead of the agents[^"]*"[^>]*data-testid="slot-ask-first"/);
        expect(html).toMatch(/data-tip="[^"]*one slot over[^"]*"[^>]*data-testid="slot-ask-anyway"/);
        expect(html).toContain("Go first in line");
        expect(html).toContain("Run anyway");
        expect(html.indexOf("slot-ask-first")).toBeLessThan(html.indexOf("slot-ask-anyway"));
    });

    it("cannot be answered twice while the run starts", () => {
        const html = card({ starting: true });
        expect((html.match(/disabled=""/g) ?? []).length).toBe(3);
        expect(html).toContain('aria-busy="true"');
    });

    it("says why an answer failed, under the question", () => {
        const html = card({ error: "the local CI could not start" });
        expect(html).toContain('role="alert"');
        expect(html).toContain("the local CI could not start");
    });

    it("says the computer is busy when it grants no slot", () => {
        const html = card({ busy: { ...busy, holders: [], inuse: 0, open: false } });
        expect(html).toContain("This computer is busy, so no heavy-work slot starts until it calms down.");
        expect(html).not.toContain("In use:");
    });
});
