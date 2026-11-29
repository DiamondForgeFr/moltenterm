// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// How MoltenTerm writes time: every age, moment and length of time on screen goes through here (FR-I18N-001), never a
// formatter of a surface's own. The functions are the suite's (`suite/time-format.ts`, pure) wired to the interface
// language. A caller that renders in a given language (a test, a component that holds `useLocale()`) passes it as
// `locale`; the default is the language on screen at the moment of the call.

import { getLocale, t } from "./i18n/i18n";
import { translate } from "./i18n/i18n-core";
import type { AgoStyle, DurationStyle, TimeEnv, TimeInput, TimeUnit, WhenParams, WhenStyle } from "./suite/time-format";
import * as suite from "./suite/time-format";

export { LiveNowMs } from "./suite/time-format";
export type { AgoStyle, DurationStyle, TimeInput, TimeUnit, WhenStyle };

export type TimeOptions = WhenParams & { locale?: string };

function envOf(locale?: string): TimeEnv {
    if (locale == null) {
        return { locale: getLocale(), t };
    }
    return { locale, t: (key, vars) => translate(locale, key, vars) };
}

export function dateLocale(locale?: string): string {
    return suite.dateLocale(locale ?? getLocale());
}

// "5 minutes ago", "5 min ago", "5 min", "12 s": "" when `at` is no time (0, a bad date).
export function ago(at: TimeInput, now: number = Date.now(), style: AgoStyle = "relative", locale?: string): string {
    return suite.ago(envOf(locale), at, now, style);
}

// "5 h", "29 d": a whole count of one unit.
export function unit(count: number, name: TimeUnit, locale?: string): string {
    return suite.unit(envOf(locale), count, name);
}

// "today", "yesterday", "3 days ago".
export function dayAge(daysAgo: number, locale?: string): string {
    return suite.dayAge(envOf(locale), daysAgo);
}

// "3 min 05", "2 h 05", "less than a minute", "03:12": how long, from milliseconds.
export function duration(ms: number, style: DurationStyle = "precise", locale?: string): string {
    return suite.duration(envOf(locale), ms, style);
}

// "19 Sept 2026, 14:03", "14:03", "Sunday": a moment, in the interface language.
export function when(at: TimeInput, style: WhenStyle = "full", options: TimeOptions = {}): string {
    return suite.when(envOf(options.locale), at, style, options);
}

// "8–14 Jan".
export function whenRange(from: TimeInput, to: TimeInput, style: WhenStyle = "day", locale?: string): string {
    return suite.whenRange(envOf(locale), from, to, style);
}
