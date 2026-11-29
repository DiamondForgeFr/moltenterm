// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The suite's time functions are pure: they run on a language and a translate function handed in, with no app behind.

import { describe, expect, it } from "vitest";
import { ago, dateLocale, dayAge, duration, TimeEnv, toMs, when, whenRange } from "./time-format";

const Words: Record<string, string> = {
    "time.justNow": "just now",
    "time.now": "now",
    "time.ago": "{age} ago",
    "time.lessThanMinute": "less than a minute",
    "time.second": "{count} s",
    "time.minute": "{count} min",
    "time.hour": "{count} h",
    "time.day": "{count} d",
    "time.minutesSeconds": "{minutes} min {seconds}",
    "time.hoursMinutes": "{hours} h {minutes}",
};

function envOf(locale = "en"): TimeEnv {
    return {
        locale,
        t: (key, vars = {}) => (Words[key] ?? key).replace(/\{(\w+)\}/g, (_, name) => String(vars[name])),
    };
}

const Second = 1000;
const Minute = 60 * Second;
const Hour = 60 * Minute;
const Day = 24 * Hour;
const Now = new Date(2026, 8, 19, 14, 3, 0).getTime();

describe("ago", () => {
    const env = envOf();

    it("says nothing for a missing or invalid time", () => {
        for (const style of ["relative", "compact", "short", "live"] as const) {
            expect(ago(env, 0, Now, style)).toBe("");
            expect(ago(env, NaN, Now, style)).toBe("");
            expect(ago(env, "not a date", Now, style)).toBe("");
        }
    });

    it("compact: just now, then minutes, hours and days", () => {
        expect(ago(env, Now - 20 * Second, Now, "compact")).toBe("just now");
        expect(ago(env, Now - 5 * Minute, Now, "compact")).toBe("5 min ago");
        expect(ago(env, Now - 59 * Minute, Now, "compact")).toBe("59 min ago");
        expect(ago(env, Now - 60 * Minute, Now, "compact")).toBe("1 h ago");
        expect(ago(env, Now - 23 * Hour, Now, "compact")).toBe("23 h ago");
        expect(ago(env, Now - 24 * Hour, Now, "compact")).toBe("1 d ago");
        expect(ago(env, Now - 3 * Day, Now, "compact")).toBe("3 d ago");
    });

    it("short: the same without the word ago, and now under a minute", () => {
        expect(ago(env, Now - 20 * Second, Now, "short")).toBe("now");
        expect(ago(env, Now - 5 * Minute, Now, "short")).toBe("5 min");
        expect(ago(env, Now - 2 * Hour, Now, "short")).toBe("2 h");
        expect(ago(env, Now - 2 * Day, Now, "short")).toBe("2 d");
    });

    it("live: seconds under a minute, hours with their minutes", () => {
        expect(ago(env, Now - 2 * Second, Now, "live")).toBe("now");
        expect(ago(env, Now - 12 * Second, Now, "live")).toBe("12 s");
        expect(ago(env, Now - 5 * Minute - 30 * Second, Now, "live")).toBe("5 min");
        expect(ago(env, Now - 2 * Hour, Now, "live")).toBe("2 h");
        expect(ago(env, Now - 2 * Hour - 10 * Minute, Now, "live")).toBe("2 h 10");
        expect(ago(env, Now - 3 * Day, Now, "live")).toBe("3 d");
    });

    it("relative: the language's own words, minute by minute then hour by hour then day by day", () => {
        expect(ago(env, Now - 10 * Second, Now)).toBe("just now");
        expect(ago(env, Now - 5 * Minute, Now)).toBe("5 minutes ago");
        expect(ago(env, Now - 3 * Hour, Now)).toBe("3 hours ago");
        expect(ago(env, Now - 47 * Hour, Now)).toBe("47 hours ago");
        expect(ago(env, Now - 3 * Day, Now)).toBe("3 days ago");
        expect(ago(env, Now + 5 * Minute, Now)).toBe("in 5 minutes");
        expect(ago(envOf("fr"), Now - 5 * Minute, Now)).toBe("il y a 5 minutes");
    });

    it("day: whole days, in the language's own words", () => {
        expect(ago(env, Now - 13 * Hour, Now, "day")).toBe("today");
        expect(ago(env, Now - 25 * Hour, Now, "day")).toBe("yesterday");
        expect(ago(env, Now - 3 * Day - Hour, Now, "day")).toBe("3 days ago");
        expect(ago(env, Now + Hour, Now, "day")).toBe("today");
        expect(ago(envOf("fr"), Now - 3 * Day, Now, "day")).toBe("il y a 3 jours");
    });

    it("takes an ISO string and a Date as well as milliseconds", () => {
        const at = new Date(Now - 5 * Minute);
        expect(ago(env, at, Now, "compact")).toBe("5 min ago");
        expect(ago(env, at.toISOString(), Now, "compact")).toBe("5 min ago");
    });

    it("never shows a time ahead as ago in the written styles", () => {
        expect(ago(env, Now + 5 * Minute, Now, "compact")).toBe("just now");
        expect(ago(env, Now + 5 * Minute, Now, "short")).toBe("now");
    });
});

describe("dayAge", () => {
    it("is today, yesterday, then a number of days, in the language", () => {
        expect(dayAge(envOf(), 0)).toBe("today");
        expect(dayAge(envOf(), 1)).toBe("yesterday");
        expect(dayAge(envOf(), 3)).toBe("3 days ago");
        expect(dayAge(envOf("fr"), 1)).toBe("hier");
    });
});

describe("duration", () => {
    const env = envOf();

    it("precise: seconds, minutes with two-digit seconds, hours with two-digit minutes, days", () => {
        expect(duration(env, 0)).toBe("0 s");
        expect(duration(env, 45 * Second)).toBe("45 s");
        expect(duration(env, 59.6 * Second)).toBe("1 min 00");
        expect(duration(env, 3 * Minute + 5 * Second)).toBe("3 min 05");
        expect(duration(env, 18 * Minute + 7 * Second)).toBe("18 min 07");
        expect(duration(env, 2 * Hour + 5 * Minute)).toBe("2 h 05");
        expect(duration(env, 2 * Day + 3 * Hour)).toBe("2 d");
    });

    it("coarse: less than a minute, then minutes", () => {
        expect(duration(env, 59 * Second, "coarse")).toBe("less than a minute");
        expect(duration(env, 5 * Minute + 59 * Second, "coarse")).toBe("5 min");
        expect(duration(env, 2 * Hour + 5 * Minute, "coarse")).toBe("2 h 05");
        expect(duration(env, 3 * Day, "coarse")).toBe("3 d");
    });

    it("clock: m:ss, with hours when there are some", () => {
        expect(duration(env, 0, "clock")).toBe("0:00");
        expect(duration(env, 2 * Minute + 5 * Second, "clock")).toBe("2:05");
        expect(duration(env, 42 * Minute + 5 * Second, "clock")).toBe("42:05");
        expect(duration(env, Hour + 3 * Minute + 12 * Second, "clock")).toBe("1:03:12");
    });

    it("never goes below zero, and says nothing for a length that is no number", () => {
        expect(duration(env, -5000)).toBe("0 s");
        expect(duration(env, NaN)).toBe("");
        expect(duration(env, Infinity)).toBe("");
    });
});

describe("when", () => {
    const env = envOf();
    const at = new Date(2026, 8, 19, 14, 3).getTime();

    it("writes English dates day first, on a 24-hour clock: the one locale of every surface", () => {
        expect(dateLocale("en")).toBe("en-GB");
        expect(dateLocale("fr")).toBe("fr");
        expect(when(env, at, "clock")).toBe("14:03");
        expect(when(env, at, "day")).toMatch(/^19\sSep/);
        expect(when(env, at, "dayYear")).toMatch(/^19\sSep\S*\s2026$/);
        expect(when(env, at, "full")).toMatch(/^19\sSep\S*\s2026,?\s14:03$/);
    });

    it("writes French the French way", () => {
        const fr = envOf("fr");
        expect(when(fr, at, "clock")).toBe("14:03");
        expect(when(fr, at, "dayLong")).toMatch(/^19\sseptembre$/);
        expect(when(fr, at, "weekday")).toBe("samedi");
    });

    it("moment: the clock today, the day and the clock before", () => {
        expect(when(env, at, "moment", { now: at + Hour })).toBe("14:03");
        expect(when(env, at, "moment", { now: at + 2 * Day })).toMatch(/^19\sSep\S*,?\s14:03$/);
    });

    it("says nothing for a missing or invalid time", () => {
        expect(when(env, 0)).toBe("");
        expect(when(env, "nope")).toBe("");
        expect(when(env, NaN, "clock")).toBe("");
    });

    it("keeps a pinned time zone", () => {
        const utc = Date.UTC(2026, 10, 4, 23, 30);
        expect(when(env, utc, "date", { timeZone: "UTC" })).toMatch(/^4\sNov\S*\s2026$/);
        expect(when(env, utc, "date", { timeZone: "Pacific/Auckland" })).toMatch(/^5\sNov\S*\s2026$/);
    });

    it("writes a range of days", () => {
        const from = new Date(2026, 0, 8).getTime();
        const to = new Date(2026, 0, 14).getTime();
        expect(whenRange(env, from, to)).toMatch(/^8\s*[–-]\s*14\sJan/);
        expect(whenRange(env, 0, to)).toBe("");
    });
});

describe("toMs", () => {
    it("reads milliseconds, ISO strings and dates", () => {
        expect(toMs(1234)).toBe(1234);
        expect(toMs("2026-09-19T12:00:00Z")).toBe(Date.UTC(2026, 8, 19, 12));
        expect(toMs(new Date(5))).toBe(5);
    });
});
