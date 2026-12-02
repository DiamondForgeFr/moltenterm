// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The question a run of the developer's own asks when no heavy-work slot is free (#2768, FR-SHELL-161): who holds the slots, and
// the two answers. The words are the interface's (English here, French in the last test).

import { describe, expect, it } from "vitest";
import { I18nModel } from "../i18n/i18n";
import { slotAskView, slotHolderName, type SlotBusy } from "./slot-ask-model";

const Hilda = { id: "s7", agent: "Hilda", ticket: 2758, kind: "vitest" };
const Sven = { id: "s8", agent: "Sven", ticket: 2761, kind: "gotest" };

function busy(over: Partial<SlotBusy> = {}): SlotBusy {
    return { holders: [Hilda, Sven], inuse: 2, ceiling: 2, open: true, ...over };
}

describe("who holds the slots", () => {
    it("names an agent, its ticket and what it runs", () => {
        expect(slotHolderName(Hilda)).toBe("Hilda #2758 tests (vitest)");
        expect(slotHolderName(Sven)).toBe("Sven #2761 tests (Go)");
    });

    it("names what the run is when no agent holds it: the app's own local CI, a build", () => {
        expect(slotHolderName({ kind: "moltenci" })).toBe("local CI");
        expect(slotHolderName({ kind: "build" })).toBe("build");
        expect(slotHolderName({ ticket: 2768, kind: "moltenci" })).toBe("#2768 local CI");
    });

    it("says a run nobody named is a heavy run, and trusts no kind it does not know", () => {
        expect(slotHolderName({})).toBe("a heavy run");
        expect(slotHolderName({ kind: "unheard-of" })).toBe("a command");
    });
});

describe("the question", () => {
    it("says every slot is taken and names the holders", () => {
        const view = slotAskView(busy());
        expect(view.question).toBe("All 2 heavy-work slots are taken.");
        expect(view.holders).toBe("In use: Hilda #2758 tests (vitest), Sven #2761 tests (Go).");
    });

    it("says it in the singular for one slot", () => {
        expect(slotAskView(busy({ holders: [Hilda], inuse: 1, ceiling: 1 })).question).toBe(
            "The heavy-work slot is taken."
        );
    });

    it("says the computer is busy when it grants no slot, even a free one", () => {
        const view = slotAskView(busy({ holders: [], inuse: 0, open: false }));
        expect(view.question).toBe("This computer is busy, so no heavy-work slot starts until it calms down.");
        expect(view.holders).toBe("");
    });

    it("offers the two answers, in this order, each with what it does", () => {
        const choices = slotAskView(busy()).choices;
        expect(choices.map((choice) => choice.answer)).toEqual(["first", "anyway"]);
        expect(choices.map((choice) => choice.label)).toEqual(["Go first in line", "Run anyway"]);
        expect(choices[0].hint).toContain("ahead of the agents");
        expect(choices[1].hint).toContain("one slot over");
    });

    it("never gives a count below one", () => {
        expect(slotAskView({ holders: [], inuse: 0, ceiling: 0, open: true }).question).toBe(
            "The heavy-work slot is taken."
        );
    });

    it("is said in French too, and names no system", () => {
        const model = I18nModel.getInstance();
        model.setLanguageSetting("fr");
        try {
            const view = slotAskView(busy());
            expect(view.question).toBe("Les 2 places de travail lourd sont prises.");
            expect(view.holders).toBe("En cours : Hilda #2758 tests (vitest), Sven #2761 tests (Go).");
            expect(view.choices.map((choice) => choice.label)).toEqual(["Passer en tête de file", "Lancer quand même"]);
            expect(slotAskView(busy({ open: false })).question).toContain("Cet ordinateur est chargé");
            for (const text of [
                view.question,
                view.holders,
                ...view.choices.flatMap((choice) => [choice.label, choice.hint]),
            ]) {
                expect(text).not.toMatch(/\b(mac|macos|windows|linux|finder)\b/i);
            }
        } finally {
            model.setLanguageSetting("en");
        }
    });
});
