// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The app's time module (#2643): the suite's pure functions read the interface's language and its `time.*` words, in
// English and in French.

import { describe, expect, it } from "vitest";
import { ago, dateLocale, dayAge, duration, unit, when, whenRange } from "./time-format";

const Second = 1000;
const Minute = 60 * Second;
const Hour = 60 * Minute;
const Day = 24 * Hour;
const Now = new Date(2026, 8, 19, 14, 3, 0).getTime();

describe("ago, in the interface language", () => {
    it("writes the written styles with the dictionary's words", () => {
        expect(ago(Now - 20 * Second, Now, "compact")).toBe("just now");
        expect(ago(Now - 5 * Minute, Now, "compact")).toBe("5 min ago");
        expect(ago(Now - 3 * Hour, Now, "short")).toBe("3 h");
        expect(ago(Now - 20 * Second, Now, "short")).toBe("now");
        expect(ago(Now - 74 * Minute, Now, "live")).toBe("1 h 14");
        expect(ago(Now - 3 * Day, Now, "live")).toBe("3 d");
    });

    it("writes French when asked, with the French way to say ago", () => {
        expect(ago(Now - 20 * Second, Now, "compact", "fr")).toBe("à l'instant");
        expect(ago(Now - 5 * Minute, Now, "compact", "fr")).toBe("il y a 5 min");
        expect(ago(Now - 3 * Day, Now, "compact", "fr")).toBe("il y a 3 j");
        expect(ago(Now - 20 * Second, Now, "short", "fr")).toBe("maintenant");
        expect(ago(Now - 5 * Minute, Now, "relative", "fr")).toBe("il y a 5 minutes");
        expect(ago(Now - 3 * Day, Now, "day", "fr")).toBe("il y a 3 jours");
    });

    it("takes the ISO strings the forges give", () => {
        expect(ago(new Date(Now - 5 * Minute).toISOString(), Now, "compact")).toBe("5 min ago");
        expect(ago("", Now, "compact")).toBe("");
    });
});

describe("dayAge", () => {
    it("says today, yesterday, then a count of days, in the language", () => {
        expect(dayAge(0)).toBe("today");
        expect(dayAge(1)).toBe("yesterday");
        expect(dayAge(1, "fr")).toBe("hier");
    });
});

describe("duration, in the interface language", () => {
    it("writes a timer, a length and a clock", () => {
        expect(duration(3 * Minute + 5 * Second)).toBe("3 min 05");
        expect(duration(2 * Hour + 5 * Minute, "coarse")).toBe("2 h 05");
        expect(duration(2 * Hour, "coarse")).toBe("2 h");
        expect(duration(30 * Second, "coarse")).toBe("less than a minute");
        expect(duration(Hour + 3 * Minute + 12 * Second, "clock")).toBe("1:03:12");
    });

    it("writes French when asked", () => {
        expect(duration(30 * Second, "coarse", "fr")).toBe("moins d'une minute");
        expect(duration(3 * Day, "coarse", "fr")).toBe("3 j");
    });

    it("never goes under zero", () => {
        expect(duration(-5)).toBe("0 s");
    });
});

describe("unit", () => {
    it("writes a whole count of one unit", () => {
        expect(unit(5, "hour")).toBe("5 h");
        expect(unit(29, "day")).toBe("29 d");
        expect(unit(45, "second")).toBe("45 s");
        expect(unit(12, "minute", "fr")).toBe("12 min");
    });
});

describe("when, in the one date locale", () => {
    const at = new Date(2026, 8, 19, 14, 3).getTime();

    it("writes English as en-GB: day first, 24-hour clock", () => {
        expect(dateLocale()).toBe("en-GB");
        expect(when(at, "clock")).toBe("14:03");
        expect(when(at, "dayClock")).toMatch(/^19\sSep\S*,?\s14:03$/);
        expect(when(at, "weekdayClock")).toMatch(/^Sat,?\s14:03$/);
        expect(when(at, "weekday")).toBe("Saturday");
    });

    it("writes the moment of a day, the clock alone today", () => {
        expect(when(at, "moment", { now: at + Hour })).toBe("14:03");
        expect(when(at, "moment", { now: at + 3 * Day })).toMatch(/^19\sSep\S*,?\s14:03$/);
    });

    it("writes French when asked", () => {
        expect(when(at, "dayLong", { locale: "fr" })).toMatch(/^19\sseptembre$/);
        expect(when(at, "weekdayClock", { locale: "fr" })).toMatch(/^sam\.?,?\s14:03$/);
    });

    it("keeps a day as it was set, whatever the time zone", () => {
        const due = Date.UTC(2026, 9, 13, 7);
        expect(when(due, "day", { timeZone: "UTC" })).toMatch(/^13\sOct$/);
    });

    it("writes a week as a range of days", () => {
        const monday = new Date(2026, 0, 5).getTime();
        const sunday = new Date(2026, 0, 11).getTime();
        expect(whenRange(monday, sunday)).toMatch(/^5\s*[–-]\s*11\sJan/);
    });
});
