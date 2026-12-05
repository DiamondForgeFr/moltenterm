// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// How the suite writes time: an age ("5 min ago"), a moment ("19 Sept, 14:03") and a length of time ("3 min 05"). Every
// function takes the environment (the language and the translate function) as its first argument and imports nothing, so
// the module knows no app, store or model and every DiamondForge app shares it; the app wires its own language in
// `time-format.ts`. The words come from the `time.*` keys of the dictionaries. The formatters are built once per language
// and style: building one per call costs more than everything else a long list computes.

export type TimeVars = Record<string, string | number>;
export type TimeEnv = { locale: string; t: (key: string, vars?: TimeVars) => string };
export type TimeInput = number | string | Date;

// relative: the language's own words ("5 minutes ago", "yesterday"); day: the same by whole days ("today", "yesterday",
// "3 days ago"); compact: "5 min ago"; short: "5 min", for a narrow column; live: "now", "12 s", "5 min", "2 h 10", for a
// list that ticks every second.
export type AgoStyle = "relative" | "day" | "compact" | "short" | "live";

// precise: "12 s", "3 min 05", "2 h 05", "3 d" (a running timer); coarse: "less than a minute", "5 min", "2 h 05", "3 d"
// (how long, at minute granularity); clock: "3:12", "1:03:12". A whole number of hours drops its minutes ("2 h").
export type DurationStyle = "precise" | "coarse" | "clock";

export type WhenStyle =
    | "full"
    | "fullNumeric"
    | "moment"
    | "date"
    | "dateLong"
    | "day"
    | "dayYear"
    | "dayLong"
    | "dayLongYear"
    | "weekday"
    | "weekdayShort"
    | "weekdayDay"
    | "dayClock"
    | "weekdayClock"
    | "weekdayDayClock"
    | "weekdayDayLongYear"
    | "weekdayLongDay"
    | "weekdayLongDayYear"
    | "monthShort"
    | "monthYearLong"
    | "clock";

// The recipes of a moment, written once. `moment` is the clock time today and the day and the clock time before; the
// others are Intl options.
const WhenOptions: Record<Exclude<WhenStyle, "moment">, Intl.DateTimeFormatOptions> = {
    full: { dateStyle: "medium", timeStyle: "short" },
    fullNumeric: { dateStyle: "short", timeStyle: "short" },
    date: { dateStyle: "medium" },
    dateLong: { dateStyle: "long" },
    day: { day: "numeric", month: "short" },
    dayYear: { day: "numeric", month: "short", year: "numeric" },
    dayLong: { day: "numeric", month: "long" },
    dayLongYear: { day: "numeric", month: "long", year: "numeric" },
    weekday: { weekday: "long" },
    weekdayShort: { weekday: "short" },
    weekdayDay: { weekday: "short", day: "numeric", month: "short" },
    dayClock: { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" },
    weekdayClock: { weekday: "short", hour: "2-digit", minute: "2-digit" },
    weekdayDayClock: { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" },
    weekdayDayLongYear: { weekday: "short", day: "numeric", month: "long", year: "numeric" },
    weekdayLongDay: { weekday: "long", day: "numeric", month: "long" },
    weekdayLongDayYear: { weekday: "long", day: "numeric", month: "long", year: "numeric" },
    monthShort: { month: "short" },
    monthYearLong: { month: "long", year: "numeric" },
    clock: { hour: "2-digit", minute: "2-digit" },
};

const SecondMs = 1000;
const MinuteMs = 60_000;
const DayMs = 86_400_000;
const MinutesPerHour = 60;
const HoursPerDay = 24;
// A relative age speaks in hours up to two days, then in days ("yesterday" starts at the second day).
const RelativeHoursLimit = 48;
// A live age says "now" under 5 seconds; a list that words "just now" itself (an output that just came) reads the same.
export const LiveNowMs = 5 * SecondMs;

const RelativeFormats = new Map<string, Intl.RelativeTimeFormat>();
const DateFormats = new Map<string, Intl.DateTimeFormat>();

// English keeps the day-month order and the 24-hour clock of en-GB ("19 Sept, 14:03"), as the French interface does:
// every surface writes a date in the one locale, never en-US here and en-GB there.
export function dateLocale(locale: string): string {
    return locale === "en" ? "en-GB" : locale;
}

export function toMs(at: TimeInput): number {
    if (at instanceof Date) {
        return at.getTime();
    }
    if (typeof at === "string") {
        return Date.parse(at);
    }
    return at;
}

// A language pack may name a language the engine does not know: Intl throws on it, and the interface falls back to
// English rather than lose the date.
const FallbackLocale = "en";

function relativeFormat(locale: string): Intl.RelativeTimeFormat {
    let format = RelativeFormats.get(locale);
    if (format == null) {
        try {
            format = new Intl.RelativeTimeFormat(locale, { numeric: "auto" });
        } catch {
            format = new Intl.RelativeTimeFormat(FallbackLocale, { numeric: "auto" });
        }
        RelativeFormats.set(locale, format);
    }
    return format;
}

function dateFormat(locale: string, style: Exclude<WhenStyle, "moment">, timeZone?: string): Intl.DateTimeFormat {
    const key = `${locale}|${style}|${timeZone ?? ""}`;
    let format = DateFormats.get(key);
    if (format == null) {
        const options = timeZone ? { ...WhenOptions[style], timeZone } : WhenOptions[style];
        try {
            format = new Intl.DateTimeFormat(dateLocale(locale), options);
        } catch {
            format = new Intl.DateTimeFormat(dateLocale(FallbackLocale), options);
        }
        DateFormats.set(key, format);
    }
    return format;
}

function seconds(env: TimeEnv, count: number): string {
    return env.t("time.second", { count });
}

function minutes(env: TimeEnv, count: number): string {
    return env.t("time.minute", { count });
}

function hours(env: TimeEnv, count: number): string {
    return env.t("time.hour", { count });
}

function days(env: TimeEnv, count: number): string {
    return env.t("time.day", { count });
}

export type TimeUnit = "second" | "minute" | "hour" | "day";

// A whole count of one unit, with the language's own abbreviation: "5 h", "29 d".
export function unit(env: TimeEnv, count: number, name: TimeUnit): string {
    switch (name) {
        case "second":
            return seconds(env, count);
        case "minute":
            return minutes(env, count);
        case "hour":
            return hours(env, count);
    }
    return days(env, count);
}

function twoDigits(n: number): string {
    return String(n).padStart(2, "0");
}

function hoursMinutes(env: TimeEnv, hourCount: number, minuteCount: number): string {
    if (minuteCount === 0) {
        return hours(env, hourCount);
    }
    return env.t("time.hoursMinutes", { hours: hourCount, minutes: twoDigits(minuteCount) });
}

function relativeAge(env: TimeEnv, diffMs: number): string {
    if (Math.abs(diffMs) < MinuteMs) {
        return env.t("time.justNow");
    }
    const minuteCount = Math.round(diffMs / MinuteMs);
    const format = relativeFormat(env.locale);
    if (Math.abs(minuteCount) < MinutesPerHour) {
        return format.format(minuteCount, "minute");
    }
    const hourCount = Math.round(minuteCount / MinutesPerHour);
    if (Math.abs(hourCount) < RelativeHoursLimit) {
        return format.format(hourCount, "hour");
    }
    return format.format(Math.round(hourCount / HoursPerDay), "day");
}

function roundedAge(env: TimeEnv, minuteCount: number): string {
    if (minuteCount < MinutesPerHour) {
        return minutes(env, minuteCount);
    }
    const hourCount = Math.round(minuteCount / MinutesPerHour);
    if (hourCount < HoursPerDay) {
        return hours(env, hourCount);
    }
    return days(env, Math.round(hourCount / HoursPerDay));
}

function liveAge(env: TimeEnv, ageMs: number): string {
    if (ageMs < LiveNowMs) {
        return env.t("time.now");
    }
    const secondCount = Math.floor(ageMs / SecondMs);
    if (secondCount < 60) {
        return seconds(env, secondCount);
    }
    const minuteCount = Math.floor(secondCount / 60);
    if (minuteCount < MinutesPerHour) {
        return minutes(env, minuteCount);
    }
    const hourCount = Math.floor(minuteCount / MinutesPerHour);
    if (hourCount < HoursPerDay) {
        return hoursMinutes(env, hourCount, minuteCount % MinutesPerHour);
    }
    return days(env, Math.floor(hourCount / HoursPerDay));
}

// How long ago `at` was, at `now`: "" when there is no time. A time ahead of now reads as "in 5 minutes" in the relative
// style and as now in the others.
export function ago(env: TimeEnv, at: TimeInput, now: number, style: AgoStyle = "relative"): string {
    const time = toMs(at);
    if (!(time > 0)) {
        return "";
    }
    if (style === "relative") {
        return relativeAge(env, time - now);
    }
    if (style === "day") {
        return dayAge(env, Math.max(0, Math.floor((now - time) / DayMs)));
    }
    const age = Math.max(0, now - time);
    if (style === "live") {
        return liveAge(env, age);
    }
    if (age < MinuteMs) {
        return env.t(style === "short" ? "time.now" : "time.justNow");
    }
    const text = roundedAge(env, Math.round(age / MinuteMs));
    return style === "short" ? text : env.t("time.ago", { age: text });
}

// A number of days ago in the language's own words: "today", "yesterday", "3 days ago".
export function dayAge(env: TimeEnv, daysAgo: number): string {
    return relativeFormat(env.locale).format(-daysAgo, "day");
}

function clockText(totalSeconds: number): string {
    const hourCount = Math.floor(totalSeconds / 3600);
    const minuteCount = Math.floor((totalSeconds % 3600) / 60);
    const secondCount = twoDigits(totalSeconds % 60);
    return hourCount > 0 ? `${hourCount}:${twoDigits(minuteCount)}:${secondCount}` : `${minuteCount}:${secondCount}`;
}

// How long something lasted or has lasted so far: "" for a length that is not a number.
export function duration(env: TimeEnv, ms: number, style: DurationStyle = "precise"): string {
    if (!Number.isFinite(ms)) {
        return "";
    }
    const total = Math.max(0, ms);
    if (style === "clock") {
        return clockText(Math.floor(total / SecondMs));
    }
    if (style === "coarse") {
        const minuteCount = Math.floor(total / MinuteMs);
        if (minuteCount < 1) {
            return env.t("time.lessThanMinute");
        }
        return lengthText(env, minuteCount);
    }
    const secondCount = Math.round(total / SecondMs);
    if (secondCount < 60) {
        return seconds(env, secondCount);
    }
    const minuteCount = Math.floor(secondCount / 60);
    if (minuteCount < MinutesPerHour) {
        return env.t("time.minutesSeconds", { minutes: minuteCount, seconds: twoDigits(secondCount % 60) });
    }
    return lengthText(env, minuteCount);
}

// A length of one minute or more: "5 min", "2 h 05", "3 d".
function lengthText(env: TimeEnv, minuteCount: number): string {
    if (minuteCount < MinutesPerHour) {
        return minutes(env, minuteCount);
    }
    const hourCount = Math.floor(minuteCount / MinutesPerHour);
    if (hourCount < HoursPerDay) {
        return hoursMinutes(env, hourCount, minuteCount % MinutesPerHour);
    }
    return days(env, Math.floor(hourCount / HoursPerDay));
}

function sameDay(a: Date, b: Date): boolean {
    return a.toDateString() === b.toDateString();
}

export type WhenParams = { now?: number; timeZone?: string };

// A moment, written in the language: "" when there is no time. `moment` needs `now` to know today.
export function when(env: TimeEnv, at: TimeInput, style: WhenStyle = "full", options: WhenParams = {}): string {
    const time = toMs(at);
    if (!(time > 0)) {
        return "";
    }
    const date = new Date(time);
    if (style !== "moment") {
        return dateFormat(env.locale, style, options.timeZone).format(date);
    }
    const clock = dateFormat(env.locale, "clock").format(date);
    if (sameDay(date, new Date(options.now ?? Date.now()))) {
        return clock;
    }
    return `${dateFormat(env.locale, "day").format(date)} ${clock}`;
}

// The TypeScript library this project builds with predates formatRange, which Electron's engine has.
type RangeFormat = Intl.DateTimeFormat & { formatRange(from: Date, to: Date): string };

// Two days as one range: "8–14 Jan".
export function whenRange(env: TimeEnv, from: TimeInput, to: TimeInput, style: WhenStyle = "day"): string {
    const start = toMs(from);
    const end = toMs(to);
    if (!(start > 0) || !(end > 0) || style === "moment") {
        return "";
    }
    return (dateFormat(env.locale, style) as RangeFormat).formatRange(new Date(start), new Date(end));
}
