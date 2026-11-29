// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from "vitest";
import { milestoneState, MilestoneInfo, SoonDays, SoonShare } from "./companion-milestone-model";

// The state dot of a milestone (#2629): late, little time left, on time or no date. The day is the forge's (UTC).

const now = Date.UTC(2026, 10, 20, 12);

function milestone(over: Partial<MilestoneInfo> = {}): MilestoneInfo {
    return { number: 1, title: "1.0.0", open: 3, closed: 5, remaining: 3, tickets: [], ...over };
}

describe("a milestone's state (#2629)", () => {
    it("is late past its due date while work is left, the day it is due excluded", () => {
        expect(milestoneState(milestone({ due: Date.UTC(2026, 10, 18) }), now)).toBe("late");
        expect(milestoneState(milestone({ due: Date.UTC(2026, 10, 19, 23, 59) }), now)).toBe("late");
        expect(milestoneState(milestone({ due: Date.UTC(2026, 10, 20, 23, 59) }), now)).toBe("soon");
    });

    it("is on time when its due date is more than seven days away, whatever its span", () => {
        expect(milestoneState(milestone({ due: Date.UTC(2026, 11, 31) }), now)).toBe("ok");
        expect(milestoneState(milestone({ due: Date.UTC(2026, 11, 27), created: Date.UTC(2026, 8, 1) }), now)).toBe("ok");
    });

    it("has little time left at seven days or less, and under a fifth of its span", () => {
        // Opened 1 Oct, due 25 Nov: a 55-day span, a fifth of it is 11 days; 5 days are left.
        expect(milestoneState(milestone({ due: Date.UTC(2026, 10, 25), created: Date.UTC(2026, 9, 1) }), now)).toBe("soon");
        // Opened 10 Nov, due 25 Nov: a 15-day span, a fifth of it is 3 days; 5 days are left, more than that.
        expect(milestoneState(milestone({ due: Date.UTC(2026, 10, 25), created: Date.UTC(2026, 10, 10) }), now)).toBe("ok");
        // Due today, opened 1 Oct: nothing is left of the span but its last day.
        expect(milestoneState(milestone({ due: Date.UTC(2026, 10, 20), created: Date.UTC(2026, 9, 1) }), now)).toBe("soon");
    });

    it("keeps the seven days alone when the forge says nothing of its start", () => {
        expect(milestoneState(milestone({ due: Date.UTC(2026, 10, 25) }), now)).toBe("soon");
        expect(milestoneState(milestone({ due: Date.UTC(2026, 11, 10) }), now)).toBe("ok");
        // A start after the due date is no span at all: the seven days say it.
        expect(milestoneState(milestone({ due: Date.UTC(2026, 10, 25), created: Date.UTC(2026, 11, 1) }), now)).toBe("soon");
    });

    it("says the constants the dot is drawn from: seven days, a fifth", () => {
        expect(SoonDays).toBe(7);
        expect(SoonShare).toBe(0.2);
    });

    it("is on time when nothing is left, whatever its date, and shows no date as a grey ring", () => {
        expect(milestoneState(milestone({ open: 0, closed: 5, due: Date.UTC(2026, 10, 1) }), now)).toBe("ok");
        expect(milestoneState(milestone({ open: 0, closed: 0, due: Date.UTC(2026, 10, 1) }), now)).toBe("ok");
        expect(milestoneState(milestone({ due: undefined }), now)).toBe("none");
        expect(milestoneState(milestone({ due: 0 }), now)).toBe("none");
        expect(milestoneState(null, now)).toBe("none");
    });
});
