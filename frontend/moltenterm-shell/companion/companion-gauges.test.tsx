// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { I18nModel } from "../i18n/i18n";
import { UsageWeekGrid } from "../usage-week/usage-week";
import {
    dayFiguresText,
    legendColours,
    MinFigureBlockPx,
    MinUnitBlockPx,
    paceColour,
    paceRatio,
    UnusedBlueAt,
} from "../usage-week/usage-week-model";
import { PlanUsageBody } from "./companion-gauges";
import {
    CompanionUsageInfo,
    creditsText,
    experimentalView,
    gaugeLevel,
    gaugePercent,
    gaugeRows,
    gaugesView,
    resetText,
    sessionRing,
    usageFor,
    usageReadFor,
    usageReasonText,
    UsageSourceIds,
    usageSourceName,
    usageStale,
    UsageStaleMs,
    usageWindowShortLabel,
    withSessionRing,
} from "./companion-gauges-model";

vi.mock("@/app/store/wos", () => ({ makeORef: (t: string, id: string) => `${t}:${id}` }));
vi.mock("@/app/store/wps", () => ({ waveEventSubscribeSingle: () => () => {} }));
vi.mock("@/app/store/wshrpcutil", () => ({ TabRpcClient: { wshRpcCall: vi.fn() } }));

const Min = 60 * 1000;
const Hour = 60 * Min;
const now = new Date(2026, 9, 6, 10, 0, 0).getTime();

// What wavesrv sends for Claude Code once the relay reported (pkg/molten/companion/usage.go).
const enabled: CompanionUsageInfo = {
    blockid: "b1",
    agent: "claude",
    pageurl: "https://claude.ai/settings/usage",
    pagename: "Claude usage",
    hasgauges: true,
    gauges: "enabled",
    sourcename: "Claude Code status line",
    snapshot: {
        agent: "claude",
        source: "claude-statusline",
        readat: now - 3 * Min,
        windows: [
            {
                id: "session",
                label: "Current session",
                usedpercent: 23.5,
                resetsat: now + 2 * Hour + 14 * Min,
                windowmins: 300,
            },
            { id: "week", label: "This week", usedpercent: 82, resetsat: now + 3 * 24 * Hour, windowmins: 10080 },
        ],
    },
};

const noop = { onShow: () => {}, onHide: () => {}, onRefresh: () => {} };

function markup(info: CompanionUsageInfo, at = now): string {
    return renderToStaticMarkup(<PlanUsageBody view={gaugesView(info, at)} {...noop} />);
}

const RowStart = '<span class="mt-uw-row"';
const rowTag = (html: string, window: string): string =>
    [...html.matchAll(/<span class="mt-uw-row"[^>]*>/g)]
        .map((m) => m[0])
        .find((tag) => tag.includes(`data-window="${window}"`)) ?? "";
const rowHtml = (html: string, window: string): string => {
    const start = html.indexOf(rowTag(html, window));
    const next = html.indexOf(RowStart, start + 1);
    return html.slice(start, next < 0 ? html.length : next);
};
const windowsOf = (html: string): string[] =>
    [...html.matchAll(/<span class="mt-uw-row"[^>]*data-window="([^"]*)"/g)].map((m) => m[1]);
const labelsOf = (html: string): string[] =>
    [...html.matchAll(/data-testid="usage-week-label">([^<]*)</g)].map((m) => m[1]);
const percentsOf = (html: string): string[] =>
    [...html.matchAll(/data-testid="usage-week-percent">([^<]*)</g)].map((m) => m[1]);
// The reset icon of a row (#2458): the words its popover and its accessible name say.
const resetOf = (html: string, window: string): string =>
    /<span class="mt-uw-reset"[^>]*aria-label="([^"]*)"/.exec(rowHtml(html, window))?.[1] ?? "";
// A plain gauge's reset, at the end of its bar (#2451).
const gaugeResetOf = (html: string, window: string): string =>
    /data-testid="usage-week-gauge-reset">([^<]*)</.exec(rowHtml(html, window))?.[1] ?? "";
// The session's ring round today's letter (#2473): its opening tag, empty when there is none.
const ringTag = (html: string): string => /<span class="mt-uw-ring"[^>]*>/.exec(html)?.[0] ?? "";
// The day letters, the ringed one (#2473) holding its letter in a span of its own beside the ring.
const initialsOf = (html: string): string =>
    [...html.matchAll(/data-testid="usage-week-day"[^>]*>(?:<span aria-hidden="true">)?([^<]*)</g)]
        .map((m) => m[1])
        .join("");
// The seven day blocks of a row, Monday first: their fill and whether the reset ring stands on them.
const blocksOf = (html: string, window: string): { fill: number; reset: boolean }[] =>
    [...rowHtml(html, window).matchAll(/<span class="mt-uw-cell([^"]*)"[^>]*><i style="width:([0-9.]+)%"/g)].map(
        (m) => ({
            fill: Number(m[2]),
            reset: m[1].includes("is-reset"),
        })
    );

describe("plan usage reads", () => {
    it("may fetch only for a window that shows, so a hidden or minimised one pauses the automatic reads", () => {
        expect(usageReadFor("visible")).toEqual({ fetch: true });
        expect(usageReadFor("hidden")).toEqual({ fetch: false });
        expect(usageReadFor("prerender")).toEqual({ fetch: false });
    });
});

describe("plan usage rules", () => {
    it("says when each window resets", () => {
        expect(resetText(now + 2 * Hour + 14 * Min, now)).toBe("Resets in 2 h 14");
        expect(resetText(now + 3 * Hour, now)).toBe("Resets in 3 h");
        expect(resetText(now + 45 * Min, now)).toBe("Resets in 45 min");
        expect(resetText(now + 10 * 1000, now)).toBe("Resets in 1 min");
        expect(resetText(now + 3 * 24 * Hour, now)).toBe("Resets Fri 10:00");
        expect(resetText(new Date(2026, 9, 13, 9, 5).getTime(), now)).toBe("Resets Tue 13 Oct, 09:05");
        expect(resetText(now - 1, now)).toBe("");
        expect(resetText(0, now)).toBe("");
    });

    it("shows percents as given and clamps only the bar", () => {
        expect(gaugePercent(23.5)).toBe("23.5 % used");
        expect(gaugePercent(41.234)).toBe("41.2 % used");
        expect(gaugePercent(104)).toBe("104 % used");
        const rows = gaugeRows(
            {
                agent: "claude",
                source: "x",
                readat: now,
                windows: [
                    { id: "spend", label: "Spend limit", usedpercent: 104 },
                    { id: "session", label: "Current session", usedpercent: -3 },
                ],
            },
            now
        );
        expect(rows.map((r) => [r.bar, r.percent])).toEqual([
            [100, "104 % used"],
            [0, "-3 % used"],
        ]);
    });

    it("colours the bar from 80 % and 95 %", () => {
        expect(gaugeLevel(79.9)).toBe("normal");
        expect(gaugeLevel(80)).toBe("warning");
        expect(gaugeLevel(94.9)).toBe("warning");
        expect(gaugeLevel(95)).toBe("error");
    });

    it("drops a window past its reset, and the source's windows it does not give are absent", () => {
        const view = gaugesView(enabled, now + 2 * Hour + 15 * Min);
        expect(view.kind).toBe("enabled");
        expect(view.kind === "enabled" && view.rows.map((r) => r.id)).toEqual(["week"]);
        expect(gaugesView(enabled, now + 4 * 24 * Hour)).toEqual({
            kind: "unavailable",
            reason: usageReasonText("expired"),
        });
    });

    it("decides the section's state", () => {
        expect(gaugesView(null, now).kind).toBe("hidden");
        expect(gaugesView({ ...enabled, hasgauges: false }, now).kind).toBe("hidden");
        expect(gaugesView({ ...enabled, gauges: "off", snapshot: undefined }, now).kind).toBe("off");
        const setup = { source: "claude-statusline", file: "~/.claude/settings.json", language: "json", snippet: "{}" };
        expect(gaugesView({ ...enabled, gauges: "unavailable", reason: "notsetup", setup }, now)).toEqual({
            kind: "setup",
            setup,
        });
        expect(gaugesView({ ...enabled, gauges: "unavailable", reason: "noplan", snapshot: undefined }, now)).toEqual({
            kind: "unavailable",
            reason: "Not on a Pro or Max plan",
        });
        expect(gaugesView({ ...enabled, gauges: "unavailable", reason: "bogus" as any }, now)).toEqual({
            kind: "unavailable",
            reason: usageReasonText("failed"),
        });
        const view = gaugesView(enabled, now);
        expect(view.kind === "enabled" && [view.source, view.age]).toEqual([
            "Claude Code status line",
            "Updated 3 min ago",
        ]);
    });

    it("asks again once the values stopped coming", () => {
        expect(usageStale(enabled, now)).toBe(false);
        expect(usageStale(enabled, now - 3 * Min + UsageStaleMs + 1)).toBe(true);
        expect(usageStale({ ...enabled, gauges: "unavailable" }, now + Hour)).toBe(false);
        expect(usageStale(null, now)).toBe(false);
    });

    it("takes only this terminal's answers", () => {
        expect(usageFor(enabled, "b1", "claude")).toBe(true);
        expect(usageFor(enabled, "b2", "claude")).toBe(false);
        expect(usageFor(enabled, "b1", "codex")).toBe(false);
        expect(usageFor(null, "b1", "claude")).toBe(false);
    });
});

describe("plan usage section", () => {
    it("is one compact row offering Show plan usage when off, without saying it twice (#748)", () => {
        const html = markup({ ...enabled, gauges: "off", snapshot: undefined });
        expect(html).toContain('data-state="off"');
        expect(html).toContain("<span>Plan usage</span>");
        expect(html).toMatch(/aria-label="Show plan usage"[^>]*>Show<\/button>/);
        expect(html).toContain("molten-btn-ghost");
        expect(html).not.toContain("Experimental");
    });

    it("renders nothing for an agent without gauges", () => {
        expect(markup({ ...enabled, hasgauges: false })).toBe("");
    });

    it("shows each window as a week-grid row with its label, percent and reset, marked experimental with its source", () => {
        const html = markup(enabled);
        expect(html).toContain("Experimental");
        expect(html).toContain("From the Claude Code status line");
        expect(html).toContain("Updated 3 min ago");
        expect(labelsOf(html)).toEqual(["Consumption"]);
        // The 5-hour session is no row (#2473): a ring round today's letter, which says its use and its reset.
        expect(windowsOf(html)).toEqual(["week"]);
        expect(ringTag(html)).toContain('aria-label="Session used: 24 %. Resets in 2 h 14 (at 12:14)"');
        expect(ringTag(html)).toContain('data-tip="Session used: 24 %\nResets in 2 h 14 (at 12:14)"');
        // Its name is as it was, with how far it is from its pace in days at its end (#2532).
        expect(html).toMatch(/aria-label="This week, 82 %, resets Friday, [0-9.]+ d (late|ahead)"/);
        expect(resetOf(html, "week")).toBe("Resets Fri 10:00");
        expect(percentsOf(html)).toEqual(["82 %"]);
        expect(html).toContain('aria-label="Refresh plan usage"');
        expect(html).toContain(">Hide</button>");
    });

    it("is one week-grid row per limit in its compact form, the details a click away (#555)", () => {
        const onDetails = vi.fn();
        const html = renderToStaticMarkup(
            <PlanUsageBody view={gaugesView(enabled, now)} {...noop} compact onDetails={onDetails} />
        );
        expect(html).toContain('data-compact="true"');
        expect(windowsOf(html)).toEqual(["week"]);
        expect(percentsOf(html)).toEqual(["82 %"]);
        expect(ringTag(html)).toContain('data-percent="23.5"');
        expect(html).toMatch(
            /data-tip="This week: 82 % used\nResets Fri 10:00\nPer day: [^"\n]+\nFrom the Claude Code status line · Updated 3 min ago"/
        );
        expect(resetOf(html, "week")).toBe("Resets Fri 10:00");
        expect(html).toContain('aria-label="Plan usage details"');
        expect(html).not.toContain("Experimental");
        expect(html).not.toContain(">Hide</button>");
        const full = renderToStaticMarkup(
            <PlanUsageBody view={gaugesView(enabled, now)} {...noop} compact={false} onDetails={onDetails} />
        );
        expect(full).toContain('aria-label="Compact plan usage"');
        expect(full).toContain(">Hide</button>");
    });

    it("keeps the limits beyond two and the credits in the details", () => {
        const many: CompanionUsageInfo = {
            ...enabled,
            snapshot: {
                ...enabled.snapshot,
                windows: [
                    ...enabled.snapshot.windows,
                    { id: "opus", label: "Opus this week", usedpercent: 10, resetsat: now + 3 * 24 * Hour },
                    { id: "sonnet", label: "Sonnet this week", usedpercent: 5, resetsat: now + 3 * 24 * Hour },
                ],
                credits: { enabled: true, used: 5, limit: 50, unit: "USD" },
            },
        };
        const html = renderToStaticMarkup(
            <PlanUsageBody view={gaugesView(many, now)} {...noop} compact onDetails={() => {}} />
        );
        expect(windowsOf(html)).toEqual(["week", "opus"]);
        expect(html).not.toContain("Sonnet this week");
        expect(html).toContain(">+2<");
    });

    it("collapses to one muted line on failure, with the reason as tooltip and Hide kept", () => {
        const html = markup({ ...enabled, gauges: "unavailable", reason: "noplan", snapshot: undefined });
        expect(html).toContain('data-state="unavailable"');
        expect(html).toContain('data-tip="Not on a Pro or Max plan"');
        expect(html).toContain("Plan usage unavailable");
        expect(html).toMatch(/aria-label="Hide plan usage"[^>]*>Hide<\/button>/);
        expect(html).not.toContain('role="meter"');
    });

    it("shows the status line setup with the snippet and a Copy call to action", () => {
        const snippet = '{\n  "statusLine": {\n    "type": "command",\n    "command": "command -v molten"\n  }\n}';
        const html = markup({
            ...enabled,
            gauges: "unavailable",
            reason: "notsetup",
            snapshot: undefined,
            setup: {
                source: "claude-statusline",
                file: "~/.claude/settings.json",
                current: "jq .",
                language: "json",
                snippet,
            },
        });
        expect(html).toContain('data-state="setup"');
        expect(html).toContain("Replace the statusLine entry in ");
        expect(html).toContain("~/.claude/settings.json");
        expect(html).toContain("command -v molten");
        expect(html).toContain("MoltenTerm never edits");
        expect(html).toMatch(/class="molten-btn molten-btn-md[^"]*"[^>]*>.*Copy<i class="molten-btn-wave"/);
        expect(html).toContain(">Hide plan usage</button>");
        const fresh = markup({
            ...enabled,
            gauges: "unavailable",
            reason: "notsetup",
            snapshot: undefined,
            setup: { source: "claude-statusline", file: "~/.claude/settings.json", language: "json", snippet },
        });
        expect(fresh).toContain("Add this to ");
    });
});

// What wavesrv sends for Codex (pkg/molten/usage/codex.go): windows labelled from their length, credits as a balance.
const codex: CompanionUsageInfo = {
    blockid: "b2",
    agent: "codex",
    pageurl: "https://chatgpt.com/codex/settings/usage",
    pagename: "Codex usage",
    hasgauges: true,
    gauges: "enabled",
    sourcename: "Codex session log",
    snapshot: {
        agent: "codex",
        source: "codex-transcript",
        plan: "plus",
        readat: now - 3 * Min,
        windows: [
            { id: "session", label: "5-hour", usedpercent: 12.5, resetsat: now + 3 * Hour, windowmins: 300 },
            { id: "week", label: "This week", usedpercent: 96, resetsat: now + 4 * 24 * Hour, windowmins: 10080 },
        ],
        credits: { enabled: true, used: 0, limit: 0, balance: "17.5" },
    },
};

describe("Codex plan usage", () => {
    it("shows the windows with their age, and the credits balance", () => {
        const html = markup(codex);
        expect(html).toContain("From the Codex session log");
        expect(html).toContain("Updated 3 min ago");
        expect(labelsOf(html)).toEqual(["Consumption"]);
        expect(ringTag(html)).toContain('data-tip="Session used: 13 %\nResets in 3 h (at 13:00)"');
        expect(percentsOf(html)).toEqual(["96 %"]);
        expect(rowTag(html, "week")).toContain('data-pace="red"');
        expect(html).toContain("Credits: 17.5 left");
    });

    it("has no credits line without credits", () => {
        expect(markup({ ...codex, snapshot: { ...codex.snapshot, credits: undefined } })).not.toContain("Credits");
        expect(creditsText({ enabled: false, used: 0, limit: 0, balance: "3" })).toBe("");
        expect(creditsText({ enabled: true, used: 0, limit: 0, unlimited: true })).toBe("Credits: unlimited");
        expect(creditsText({ enabled: true, used: 0, limit: 0 })).toBe("Credits available");
        expect(creditsText({ enabled: true, used: 4, limit: 50, unit: "USD" })).toBe("Extra usage: $4.00 of $50.00");
    });

    it("names the merged sources", () => {
        const appServer = {
            ...codex,
            sourcename: "Codex app-server",
            snapshot: { ...codex.snapshot, source: "codex-appserver" },
        };
        expect(markup(appServer)).toContain("From the Codex app-server");
    });

    it("gives Codex's own reasons", () => {
        expect(usageReasonText("waiting", "codex")).toBe(
            "Waiting for the agent: the limits come with its next response"
        );
        expect(usageReasonText("noplan", "codex")).toBe("The agent reports no plan limits for this sign-in");
        expect(usageReasonText("format", "codex")).toBe(usageReasonText("format"));
        expect(usageReasonText("noplan", "claude")).toBe("Not on a Pro or Max plan");
        const html = markup({ ...codex, gauges: "unavailable", reason: "waiting", snapshot: undefined });
        expect(html).toContain('data-tip="Waiting for the agent: the limits come with its next response"');
        const expired = { ...codex, snapshot: { ...codex.snapshot, credits: undefined } };
        expect(gaugesView(expired, now + 5 * 24 * Hour)).toEqual({
            kind: "unavailable",
            reason: "The limits were reset: new values come with the agent's next response",
        });
    });

    it("shows the dominoes in place of the Refresh icon while a read runs (DS-SHELL-154)", () => {
        const html = renderToStaticMarkup(<PlanUsageBody view={gaugesView(codex, now)} refreshing {...noop} />);
        expect(html).toContain('aria-busy="true"');
        expect(html).toContain("df-domino-loader mt-dominos-icon");
        expect(html).not.toContain("fa-rotate-right");
        expect(markup(codex)).toContain("fa-rotate-right");
        expect(markup(codex)).not.toContain("df-domino-loader");
    });
});

// The companion draws the gauges as Brokk's usage week grid (FR-SHELL-027, FR-BOSS-009 AC48 to AC51, #2102).
describe("the companion's usage week grid (#2102)", () => {
    const withModel: CompanionUsageInfo = {
        ...enabled,
        snapshot: {
            ...enabled.snapshot,
            windows: [
                enabled.snapshot.windows[1],
                {
                    id: "model:opus",
                    label: "This week (Opus)",
                    usedpercent: 70,
                    resetsat: now + 5 * 24 * Hour,
                    windowmins: 10080,
                },
            ],
        },
    };

    it("is the shared component: one row per window, labelled by its window in place of a logo", () => {
        const html = markup(enabled);
        expect(html).toContain('data-testid="usage-week"');
        expect(html).toContain('data-labelled="true"');
        expect(windowsOf(html)).toEqual(["week"]);
        expect(labelsOf(html)).toEqual(["Consumption"]);
        expect(html).not.toContain('data-testid="usage-week-logo"');
        expect(html).not.toContain('role="meter"');
        const source = readFileSync(join(__dirname, "companion-gauges.tsx"), "utf8");
        expect(source).toContain('from "../usage-week/usage-week"');
        expect(source).not.toContain('role="meter"');
    });

    it("draws the weekly and the per-model weekly window of the agent, the model's name in its label", () => {
        const html = markup(withModel);
        expect(windowsOf(html)).toEqual(["week", "model:opus"]);
        expect(labelsOf(html)).toEqual(["Consumption", "Opus"]);
        expect(rowTag(html, "model:opus")).toMatch(
            /aria-label="This week \(Opus\), 70 %, resets Sunday, [0-9.]+ d (late|ahead)"/
        );
    });

    // The reset day's block is 0 %: the fill starts on it and runs forward, past Sunday to Monday. Tuesday 6 October.
    it("starts each window's fill on the weekday it last reset, wrapping round the week", () => {
        const html = markup(withModel);
        // The week resets on Friday 9 October at 10:00: it last reset on Friday 2 October.
        expect(blocksOf(html, "week")).toEqual([
            { fill: 100, reset: false },
            { fill: 100, reset: false },
            { fill: 74, reset: false },
            { fill: 0, reset: false },
            { fill: 100, reset: true },
            { fill: 100, reset: false },
            { fill: 100, reset: false },
        ]);
        // Opus resets on Sunday 11 October: it last reset on Sunday 4 October, 70 % being 4.9 blocks from there.
        expect(blocksOf(html, "model:opus")).toEqual([
            { fill: 100, reset: false },
            { fill: 100, reset: false },
            { fill: 100, reset: false },
            { fill: 90, reset: false },
            { fill: 0, reset: false },
            { fill: 0, reset: false },
            { fill: 100, reset: true },
        ]);
        // The 5-hour session says nothing of the week's days, and it draws no row either: a ring round today's letter (#2473).
        expect(blocksOf(markup(enabled), "session")).toEqual([]);
        expect(rowTag(markup(enabled), "session")).toBe("");
    });

    it("follows Brokk's pace colours, a per-model week being paced against a week", () => {
        const html = markup(withModel);
        const colour = (window: string) => /--mt-uw-pace:([^"]*)"/.exec(rowTag(html, window))?.[1];
        // 82 % when 4 days of 7 allow 57 %.
        expect(colour("week")).toBe(paceColour(paceRatio(82, now + 3 * 24 * Hour, 10080, now)));
        expect(colour("week")).toBe("color-mix(in srgb, var(--color-error) 63%, var(--color-warning))");
        expect(rowTag(html, "week")).toContain('data-pace="above"');
        // 70 % when 2 days of 7 allow 28.5 %.
        expect(colour("model:opus")).toBe("var(--color-error)");
        expect(rowTag(html, "model:opus")).toContain('data-pace="red"');
        // 24 % (23.5 rounded) of a session that is 2 h 46 min old of 5 h: 55.3 % allowed, 31.3 points left unused,
        // nearly full blue (#2106). The session's ring takes that colour, the rows' own scale (#2473).
        const ring = ringTag(markup(enabled));
        expect(/--mt-uw-ring-colour:([^"]*)"/.exec(ring)?.[1]).toBe(
            "color-mix(in srgb, var(--mt-info) 85%, var(--color-success))"
        );
        expect(ring).toContain('data-tip-accent-colour="color-mix(in srgb, var(--mt-info) 85%, var(--color-success))"');
    });

    it("writes the initials Monday first in the interface language, today's emphasised, and follows a switch", () => {
        const i18n = I18nModel.getInstance();
        try {
            i18n.setLanguageSetting("fr");
            const html = markup(enabled);
            expect(initialsOf(html)).toBe("LMMJVSD");
            expect(labelsOf(html)).toEqual(["Consommation"]);
            expect(rowTag(html, "week")).toMatch(
                /aria-label="Cette semaine, 82\s%, remise à zéro vendredi, [0-9,]+\sj (de retard|d&#x27;avance)"/
            );
            i18n.setLanguageSetting("en");
            expect(initialsOf(markup(enabled))).toBe("MTWTFSS");
        } finally {
            i18n.setLanguageSetting("");
        }
        const days = [...markup(enabled).matchAll(/<span class="mt-uw-day"[^>]*>/g)].map((m) => m[0]);
        expect(days.map((d) => d.includes('data-today="true"'))).toEqual([
            false,
            true,
            false,
            false,
            false,
            false,
            false,
        ]);
    });

    it("tells the reset in the row's tooltip and by a small icon in every form, never as a line under the row (#2458)", () => {
        const compact = renderToStaticMarkup(
            <PlanUsageBody view={gaugesView(enabled, now)} {...noop} compact onDetails={() => {}} />
        );
        for (const html of [compact, markup(enabled)]) {
            expect(html).not.toContain('data-testid="usage-week-note"');
            expect(html).not.toContain("mt-uw-detail");
            expect(rowTag(html, "week")).toContain("Resets Fri 10:00");
            expect(resetOf(html, "week")).toBe("Resets Fri 10:00");
            expect(html.match(/data-testid="usage-week-reset"/g)).toHaveLength(1);
        }
    });

    it("makes the reset icon a keyboard-reachable image the companion's popover describes (#2458)", () => {
        const html = markup(enabled);
        expect(html).toContain(
            '<span class="mt-uw-reset" role="img" tabindex="0" aria-label="Resets Fri 10:00" data-tip="Resets Fri 10:00" data-testid="usage-week-reset"><i class="fa fa-solid fa-rotate-left" aria-hidden="true"></i></span>'
        );
        // It sits before the percent, inside the end of its own row, and the row holding a focusable child is a group.
        const week = rowHtml(html, "week");
        expect(week.indexOf("usage-week-reset")).toBeGreaterThan(week.indexOf("usage-week-block"));
        expect(week.indexOf("usage-week-reset")).toBeLessThan(week.indexOf("usage-week-percent"));
        expect(rowTag(html, "week")).toContain('role="group"');
        // Without a reset time there is nothing to say: no icon.
        const open: CompanionUsageInfo = {
            ...enabled,
            snapshot: { ...enabled.snapshot, windows: [{ id: "week", label: "This week", usedpercent: 40 }] },
        };
        expect(markup(open)).not.toContain("usage-week-reset");
    });

    it("says the reset in the interface language", () => {
        const i18n = I18nModel.getInstance();
        try {
            i18n.setLanguageSetting("fr");
            expect(resetOf(markup(enabled), "week")).toMatch(/^Remise à zéro ven\.? 10:00$/);
        } finally {
            i18n.setLanguageSetting("");
        }
    });

    // The browser sizes the column (fit-content: the widest label shown, up to the cap), which a markup test cannot
    // measure: it holds the rule and what the rule needs, and the screenshots of #2458 hold the measures.
    describe("the label column (#2458)", () => {
        const css = readFileSync(join(__dirname, "../usage-week/usage-week.css"), "utf8").replace(
            /\/\*[\s\S]*?\*\//g,
            ""
        );
        const only = (...windows: CompanionUsageInfo["snapshot"]["windows"]): CompanionUsageInfo => ({
            ...enabled,
            snapshot: { ...enabled.snapshot, windows },
        });
        const week = {
            id: "week",
            label: "This week",
            usedpercent: 40,
            resetsat: now + 3 * 24 * Hour,
            windowmins: 10080,
        };

        it("is as wide as the widest label shown, up to a cap, in every form: never a fixed width", () => {
            const labelled = /\n\.mt-uw\[data-labelled="true"\] \{([^}]*)\}/.exec(css)?.[1] ?? "";
            expect(labelled).toContain("--mt-uw-first: fit-content(calc(6.25rem + var(--mt-uw-label-gap)))");
            expect(labelled).not.toMatch(/--mt-uw-first:\s*(minmax|\d)/);
            expect(css).toMatch(
                /grid-template-columns:\s*var\(--mt-uw-first\) repeat\(7, minmax\(var\(--mt-uw-block-min\), 1fr\)\)/
            );
            // A grid of logos (Brokk's) keeps its 18 px column.
            expect(/\n\.mt-uw \{([^}]*)\}/.exec(css)?.[1]).toContain("--mt-uw-first: 18px");
        });

        it("holds one short label whole, and the row's popover says the full name", () => {
            const html = markup(only(week));
            expect(labelsOf(html)).toEqual(["Consumption"]);
            expect(html).toContain('data-labelled="true"');
            expect(rowTag(html, "week")).toContain('data-tip="This week: 40 % used');
        });

        it("keeps a long label whole in the markup, cut by the stylesheet, its full name in the row's popover", () => {
            const long = {
                id: "model:extended",
                label: "This week (Extended Opus limits)",
                usedpercent: 28,
                resetsat: now + 3 * 24 * Hour,
                windowmins: 10080,
            };
            const html = markup(only(week, long));
            expect(labelsOf(html)).toEqual(["Consumption", "Extended Opus limits"]);
            expect(rowTag(html, "model:extended")).toContain('data-tip="This week (Extended Opus limits): 28 % used');
            const label = /\n\.mt-uw-label \{([^}]*)\}/.exec(css)?.[1] ?? "";
            expect(label).toContain("overflow: hidden");
            expect(label).toContain("text-overflow: ellipsis");
            expect(label).toContain("white-space: nowrap");
            expect(label).toContain("min-width: 0");
        });

        it("serves several windows from one column: every label is a cell of the same grid, in every form", () => {
            const html = markup(enabled);
            expect(html.match(/data-testid="usage-week"/g)).toHaveLength(1);
            expect(labelsOf(html)).toEqual(["Consumption"]);
            const compact = renderToStaticMarkup(
                <PlanUsageBody view={gaugesView(enabled, now)} {...noop} compact onDetails={() => {}} />
            );
            expect(compact.match(/data-labelled="true"/g)).toHaveLength(1);
            expect(labelsOf(compact)).toEqual(["Consumption"]);
        });
    });

    it("names a window in a short form for a narrow column, and keeps the whole name for the row", () => {
        expect(usageWindowShortLabel("Current session")).toBe("Session");
        // The seven day letters already say it is a week (#2473): the week is "Consumption", a model's week its model.
        expect(usageWindowShortLabel("This week")).toBe("Consumption");
        expect(usageWindowShortLabel("This week (Opus)")).toBe("Opus");
        expect(usageWindowShortLabel("Spend limit")).toBe("Spend");
        expect(usageWindowShortLabel("5-hour")).toBe("5-hour");
        expect(usageWindowShortLabel("GPT-5 This week")).toBe("GPT-5");
        expect(usageWindowShortLabel("GPT-5 5-hour")).toBe("GPT-5 5-hour");
        expect(usageWindowShortLabel("Something else")).toBe("Something else");
        const rows = gaugeRows(withModel.snapshot, now);
        expect(rows.map((r) => [r.label, r.shortLabel])).toEqual([
            ["This week", "Consumption"],
            ["This week (Opus)", "Opus"],
        ]);
        expect(rows[1].line.start).toBe(6);
        expect(rows[1].line.windowMins).toBe(10080);
    });
});

// The expanded section says what the grid shows, and names its sources in the interface language (FR-SHELL-027,
// amended for #2123).
describe("the legend, the explanation and the source line (#2123)", () => {
    const plain = (s: string) => s.replace(/&#x27;/g, "'").replace(/&quot;/g, '"');
    const inFrench = <T,>(run: () => T): T => {
        const i18n = I18nModel.getInstance();
        try {
            i18n.setLanguageSetting("fr");
            return run();
        } finally {
            i18n.setLanguageSetting("");
        }
    };
    const keysOf = (html: string): [string, string][] =>
        [
            ...html.matchAll(
                /<span class="mt-uw-key"[^>]*data-key="(\w+)"[^>]*><span[^>]*>(?:<i><\/i>)?<\/span>([^<]*)<\/span>/g
            ),
        ].map((m) => [m[1], plain(m[2])]);
    const swatchesOf = (html: string) =>
        [
            ...html.matchAll(/<span class="(mt-uw-cell[^"]*)"([^>]*)data-testid="usage-week-key-swatch">(<i><\/i>)?/g),
        ].map((m) => ({
            classes: m[1],
            colour: /style="--mt-uw-pace:([^"]*)"/.exec(m[2])?.[1] ?? null,
            filled: m[3] != null,
        }));
    const fromOf = (html: string): string =>
        plain(/<div class="w-full text-11 text-muted">([^<]*)<\/div>/.exec(html)?.[1] ?? "");
    const explainOf = (html: string): string =>
        plain(/data-testid="companion-plan-usage-explain">([^<]*)</.exec(html)?.[1] ?? "");
    const fromSources = (source: string, sourcename: string): CompanionUsageInfo => ({
        ...enabled,
        sourcename,
        snapshot: { ...enabled.snapshot, source },
    });

    it("shows the legend under the rows of the expanded section, in the grid's order of marks", () => {
        const html = markup(enabled);
        expect(html).toContain('data-testid="usage-week-legend"');
        expect(html).toContain('role="group" aria-label="Colours and marks of the week grid"');
        expect(keysOf(html)).toEqual([
            ["today", "Today"],
            ["reset", "Reset day"],
            ["under", "Under pace"],
            ["on", "On pace"],
            ["above", "Above pace"],
        ]);
        expect(html.indexOf('data-testid="usage-week-legend"')).toBeGreaterThan(
            html.lastIndexOf('data-testid="usage-week-row"')
        );
        expect(html).toContain(
            'data-tip="More than the time gone allows, orange towards red. At this pace the window may run out before it resets"'
        );
    });

    it("is absent from the compact form and from every state without a grid", () => {
        const compact = renderToStaticMarkup(
            <PlanUsageBody view={gaugesView(enabled, now)} {...noop} compact onDetails={() => {}} />
        );
        expect(compact).toContain('data-testid="usage-week"');
        expect(compact).not.toContain("usage-week-legend");
        expect(compact).not.toContain("companion-plan-usage-explain");
        for (const info of [
            { ...enabled, gauges: "off" as const, snapshot: undefined },
            { ...enabled, gauges: "unavailable" as const, reason: "noplan" as const, snapshot: undefined },
            {
                ...enabled,
                snapshot: {
                    ...enabled.snapshot,
                    windows: [],
                    credits: { enabled: true, used: 5, limit: 50, unit: "USD" },
                },
            },
        ]) {
            const html = markup(info);
            expect(html).not.toContain("usage-week-legend");
            expect(html).not.toContain("companion-plan-usage-explain");
        }
    });

    it("leaves Brokk's usage block as it is: its grid asks for no legend", () => {
        expect(renderToStaticMarkup(<UsageWeekGrid rows={[]} now={now} />)).not.toContain("usage-week-legend");
        expect(renderToStaticMarkup(<UsageWeekGrid rows={[]} now={now} legend />)).toContain("usage-week-legend");
        const brokk = readFileSync(join(__dirname, "../boss/brokk-usage-block.tsx"), "utf8");
        expect(brokk).toContain("<UsageWeekGrid rows={weekRows} now={now} />");
        expect(brokk).not.toMatch(/\blegend\b/i);
    });

    it("draws the swatches with the grid's own blocks, ring and colours", () => {
        const html = markup(enabled);
        const colours = legendColours();
        expect(swatchesOf(html)).toEqual([
            { classes: "mt-uw-cell is-today", colour: null, filled: false },
            { classes: "mt-uw-cell is-reset", colour: null, filled: false },
            { classes: "mt-uw-cell", colour: colours.under, filled: true },
            { classes: "mt-uw-cell", colour: colours.on, filled: true },
            { classes: "mt-uw-cell", colour: colours.above, filled: true },
        ]);
        // The rows' blocks carry the same classes: a row far under its pace is full blue, a row on pace is green.
        expect(colours.under).toBe(paceColour(0, UnusedBlueAt));
        const onPace = gaugeRows(
            {
                ...enabled.snapshot,
                windows: [
                    {
                        id: "week",
                        label: "This week",
                        usedpercent: 28,
                        resetsat: now + 5 * 24 * Hour,
                        windowmins: 10080,
                    },
                ],
            },
            now
        );
        expect(onPace[0].line.pace).toBeLessThanOrEqual(1);
        expect(paceColour(onPace[0].line.pace, onPace[0].line.unused)).toBe(colours.on);
        expect(html).toContain('class="mt-uw-cell is-reset"');
    });

    it("explains a row, its blocks, the percentage, the reset icon and the day figures, in the interface language", () => {
        const rowsOnly = markup({
            ...enabled,
            snapshot: { ...enabled.snapshot, windows: enabled.snapshot.windows.filter((w) => w.id !== "session") },
        });
        const english = explainOf(rowsOnly);
        expect(english).toBe(
            "A row is one usage window of your plan, filled day by day from its reset day (one block a day). The percentage is the share already used; the reset icon before it says when the window starts again. The small figures under the blocks spread that total over the days from the reset, one seventh each, so they tell how many days' worth has been used."
        );
        expect(english.split(". ")).toHaveLength(3);
        // A session ring (#2473) adds a sentence on what the ring is.
        expect(explainOf(markup(enabled))).toBe(
            `${english} The ring round today's letter is the current session: it fills with the share used, and its popover says when it starts again.`
        );
        inFrench(() => {
            const html = markup(enabled);
            expect(explainOf(html)).toContain("Le cercle autour de la lettre du jour est la session en cours");
            expect(explainOf(markup({ ...enabled, snapshot: { ...enabled.snapshot, windows: [] } }))).toBe("");
            const fr = explainOf(
                markup({
                    ...enabled,
                    snapshot: {
                        ...enabled.snapshot,
                        windows: enabled.snapshot.windows.filter((w) => w.id !== "session"),
                    },
                })
            );
            expect(fr).toBe(
                "Une ligne est une fenêtre d'utilisation de votre abonnement, remplie jour après jour à partir de son jour de remise à zéro (un bloc par jour). Le pourcentage est la part déjà utilisée ; l'icône de remise à zéro qui le précède indique quand la fenêtre repart. Les petits chiffres sous les blocs répartissent ce total sur les jours depuis la remise à zéro, un septième chacun : ils disent combien de journées ont été utilisées."
            );
            expect(keysOf(html).map(([, label]) => label)).toEqual([
                "Aujourd'hui",
                "Jour de remise à zéro",
                "Sous le rythme",
                "Au rythme",
                "Au-dessus du rythme",
            ]);
        });
        expect(explainOf(rowsOnly)).toBe(english);
    });

    it("names the sources in the interface language, from their ids", () => {
        const both = fromSources(
            "claude-statusline,claude-oauth",
            "Claude Code status line and Anthropic usage endpoint"
        );
        expect(fromOf(markup(both))).toBe("From the Claude Code status line and Anthropic usage endpoint");
        expect(fromOf(markup(enabled))).toBe("From the Claude Code status line");
        inFrench(() => {
            expect(fromOf(markup(both))).toBe(
                "Depuis\u00a0: ligne d'état de Claude Code et service d'utilisation d'Anthropic"
            );
            expect(fromOf(markup(enabled))).toBe("Depuis\u00a0: ligne d'état de Claude Code");
            expect(fromOf(markup({ ...codex }))).toBe("Depuis\u00a0: journal de session de Codex");
            expect(
                fromOf(
                    markup(fromSources("codex-transcript,codex-appserver", "Codex session log and Codex app-server"))
                )
            ).toBe("Depuis\u00a0: journal de session de Codex et app-server de Codex");
            const compact = renderToStaticMarkup(
                <PlanUsageBody view={gaugesView(both, now)} {...noop} compact onDetails={() => {}} />
            );
            expect(plain(compact)).toContain(
                "Depuis\u00a0: ligne d'état de Claude Code et service d'utilisation d'Anthropic"
            );
        });
        expect(fromOf(markup(codex))).toBe("From the Codex session log");
    });

    it("keeps wavesrv's words for a source it does not know, whole rather than half translated", () => {
        const unknown = fromSources("claude-newsource", "Some new source");
        const mixed = fromSources("claude-statusline,claude-newsource", "Claude Code status line and Some new source");
        const unnamed = fromSources("", "Claude Code status line");
        for (const info of [unknown, mixed, unnamed]) {
            expect(fromOf(markup(info))).toBe(`From the ${info.sourcename}`);
            inFrench(() => expect(fromOf(markup(info))).toBe(`Depuis\u00a0: ${info.sourcename}`));
        }
        expect(usageSourceName("claude-newsource", "Some new source")).toBe("Some new source");
        expect(usageSourceName("claude-newsource")).toBe("");
    });

    it("lists three sources with commas and the last after 'and'", () => {
        const three = fromSources(
            "claude-statusline,claude-oauth,codex-transcript",
            "Claude Code status line and Anthropic usage endpoint and Codex session log"
        );
        const view = gaugesView(three, now);
        expect(view.kind === "enabled" && view.source).toBe(
            "Claude Code status line, Anthropic usage endpoint and Codex session log"
        );
    });

    it("names the experimental source in its confirmation in the interface language", () => {
        const off: CompanionUsageInfo = {
            ...enabled,
            experimental: {
                source: "claude-oauth",
                name: "Anthropic usage endpoint",
                on: false,
                store: "the keychain",
            },
        };
        const statement = (info: CompanionUsageInfo) => {
            const view = experimentalView(info);
            return view.kind === "off" ? plain(view.statement) : "";
        };
        expect(statement(off)).toContain("(source: Anthropic usage endpoint)");
        inFrench(() => expect(statement(off)).toMatch(/\(source\s: service d'utilisation d'Anthropic\)/));
        const unknown = { ...off, experimental: { ...off.experimental, source: "other", name: "Some endpoint" } };
        inFrench(() => expect(statement(unknown)).toMatch(/\(source\s: Some endpoint\)/));
    });

    it("knows every source id of wavesrv, and has a name for each in both languages", () => {
        const dir = join(__dirname, "../../../pkg/molten/usage");
        const goIds = ["claudeoauth.go", "claudestatusline.go", "codex.go", "kimioauth.go"].flatMap((file) =>
            [...readFileSync(join(dir, file), "utf8").matchAll(/SourceId\s*=\s*"([^"]+)"/g)].map((m) => m[1])
        );
        expect([...goIds].sort()).toEqual([...UsageSourceIds].sort());
        for (const id of UsageSourceIds) {
            expect(usageSourceName(id)).not.toContain("companion.gauges.source");
            inFrench(() => expect(usageSourceName(id)).not.toContain("companion.gauges.source"));
        }
    });
});

// The share of each day under its block, in the expanded section and in the compact form, never Brokk's grid
// (FR-SHELL-027, amended for #2164 and #2186).
describe("the share of each day under its block (#2164)", () => {
    const sharesOf = (html: string, window: string): [number, string][] =>
        [
            ...rowHtml(html, window).matchAll(
                /<span class="mt-uw-share"[^>]*data-testid="usage-week-share" data-share="(\d+)"><span class="mt-uw-fig">(\d+)<span class="mt-uw-unit">([^<]*)<\/span>/g
            ),
        ].map((m) => [Number(m[1]), `${m[2]}${m[3]}`]);
    const compactOf = (info: CompanionUsageInfo): string =>
        renderToStaticMarkup(<PlanUsageBody view={gaugesView(info, now)} {...noop} compact onDetails={() => {}} />);
    const week = (usedpercent: number, resetsat?: number): CompanionUsageInfo => ({
        ...enabled,
        snapshot: {
            ...enabled.snapshot,
            windows: [{ id: "week", label: "This week", usedpercent, resetsat, windowmins: 10080 }],
        },
    });

    it("writes under every block of every row the share of its day, Monday first, 0 % included", () => {
        const html = markup(enabled);
        // The week last reset on Friday and is 82 % used: 5.74 days' worth, Friday to Tuesday full, Wednesday 74 %.
        expect(sharesOf(html, "week")).toEqual([
            [100, "100%"],
            [100, "100%"],
            [74, "74%"],
            [0, "0%"],
            [100, "100%"],
            [100, "100%"],
            [100, "100%"],
        ]);
        // The session is a plain gauge (#2451): no day, no figure.
        expect(sharesOf(html, "session")).toEqual([]);
        expect(html.match(/data-testid="usage-week-share"/g)).toHaveLength(7);
    });

    it("lines them up with the blocks: a figure is the fill of the block above it", () => {
        const html = markup(enabled);
        for (const window of ["week", "session"]) {
            expect(sharesOf(html, window).map(([share]) => share)).toEqual(
                blocksOf(html, window).map((block) => Math.round(block.fill))
            );
        }
    });

    it("fills the 67 % week of a Tuesday reset as Tuesday to Friday, then 69 % on Saturday", () => {
        // now is Tuesday 6 October 10:00; the week resets next Tuesday 13 October at 09:00, so it last reset today.
        const html = markup(week(67, new Date(2026, 9, 13, 9, 0).getTime()));
        expect(sharesOf(html, "week").map(([share]) => share)).toEqual([0, 100, 100, 100, 100, 69, 0]);
    });

    it("shows 0 % under every block of an unused week and 100 % under every block of a spent one", () => {
        const reset = new Date(2026, 9, 13, 9, 0).getTime();
        expect(sharesOf(markup(week(0, reset)), "week").map(([share]) => share)).toEqual([0, 0, 0, 0, 0, 0, 0]);
        expect(sharesOf(markup(week(0, reset)), "week").map(([, text]) => text)).toEqual(Array(7).fill("0%"));
        expect(sharesOf(markup(week(100, reset)), "week").map(([share]) => share)).toEqual(Array(7).fill(100));
    });

    it("starts on Monday when the reader gives no reset time", () => {
        const html = markup(week(50));
        expect(sharesOf(html, "week").map(([share]) => share)).toEqual([100, 100, 100, 50, 0, 0, 0]);
    });

    it("draws the model-specific week too", () => {
        const withModel: CompanionUsageInfo = {
            ...enabled,
            snapshot: {
                ...enabled.snapshot,
                windows: [
                    {
                        id: "model:opus",
                        label: "This week (Opus)",
                        usedpercent: 70,
                        resetsat: now + 5 * 24 * Hour,
                        windowmins: 10080,
                    },
                ],
            },
        };
        // Last reset on Sunday: 4.9 days' worth, Sunday to Wednesday full, Thursday 90 %.
        expect(sharesOf(markup(withModel), "model:opus").map(([share]) => share)).toEqual([
            100, 100, 100, 90, 0, 0, 100,
        ]);
    });

    it("keeps the figures calm: muted, never coloured by the pace, and hidden from assistive technology", () => {
        const html = markup(enabled);
        const tags = [...html.matchAll(/<span class="mt-uw-share"[^>]*>/g)].map((m) => m[0]);
        expect(tags).toHaveLength(7);
        for (const tag of tags) {
            expect(tag).not.toContain("style=");
            expect(tag).not.toContain("--mt-uw-pace");
            expect(tag).toContain('aria-hidden="true"');
        }
        const css = readFileSync(join(__dirname, "../usage-week/usage-week.css"), "utf8").replace(
            /\/\*[\s\S]*?\*\//g,
            ""
        );
        const rule = /\n\.mt-uw-share \{([^}]*)\}/.exec(css)?.[1] ?? "";
        expect(rule).toContain("color: var(--mt-text-3)");
        expect(rule).toContain("justify-content: center");
        expect(rule).not.toContain("--mt-uw-pace");
        expect(rowTag(html, "week")).not.toContain("share");
    });

    // A block is about 20 px wide in a narrow panel: "100%" would run into its neighbour's figure, the bare number fits.
    // Each figure is told by the width of its own block (#2458), so the label column and the percent's, which are as
    // wide as what they hold, never make the figures leave too early or stay too long.
    it("shows the unit and the figure by the width of their own block", () => {
        const css = readFileSync(join(__dirname, "../usage-week/usage-week.css"), "utf8").replace(
            /\/\*[\s\S]*?\*\//g,
            ""
        );
        expect(/\n\.mt-uw-share \{([^}]*)\}/.exec(css)?.[1]).toContain("container-type: inline-size");
        expect(/\n\.mt-uw\[data-figures="true"\] \{([^}]*)\}/.exec(css)?.[1]).not.toContain("container-type");
        expect(/\n\.mt-uw-unit \{([^}]*)\}/.exec(css)?.[1]).toContain("display: none");
        expect(
            new RegExp(`@container \\(min-width: ${MinUnitBlockPx}px\\) \\{\\s*\\.mt-uw-unit \\{([^}]*)\\}`).exec(
                css
            )?.[1]
        ).toContain("display: inline");
        expect(
            new RegExp(
                `@container \\(max-width: ${MinFigureBlockPx - 0.02}px\\) \\{\\s*\\.mt-uw-fig \\{([^}]*)\\}`
            ).exec(css)?.[1]
        ).toContain("display: none");
        // The unit needs a wider block than the figure, which needs one wider than its own neighbour's gap.
        expect(MinUnitBlockPx).toBeGreaterThan(MinFigureBlockPx);
        // A grid spaces its rows by margin, so a line of figures that leaves takes no gap with it; one with figures
        // draws more under each row, so its rows are a little closer than Brokk's (#2565).
        expect(/\n\.mt-uw \{([^}]*)\}/.exec(css)?.[1]).toContain("gap: 0 var(--mt-uw-col-gap)");
        expect(/\n\.mt-uw-row > \* \{([^}]*)\}/.exec(css)?.[1]).toContain("margin-top: var(--mt-uw-row-gap)");
        expect(/\n\.mt-uw\[data-figures="true"\] \{([^}]*)\}/.exec(css)?.[1]).toContain("--mt-uw-row-gap: 9px");
        expect(markup(enabled)).toContain('data-figures="true"');
        expect(compactOf(enabled)).toContain('data-figures="true"');
        const rows = [{ key: "week", agent: "claude", name: "Claude", line: gaugeRows(enabled.snapshot, now)[1].line }];
        expect(renderToStaticMarkup(<UsageWeekGrid rows={rows} now={now} />)).not.toContain("data-figures");
    });

    it("writes the figure in the interface language", () => {
        const i18n = I18nModel.getInstance();
        try {
            i18n.setLanguageSetting("fr");
            expect(sharesOf(markup(enabled), "week").map(([, text]) => text)).toEqual([
                "100 %",
                "100 %",
                "74 %",
                "0 %",
                "100 %",
                "100 %",
                "100 %",
            ]);
        } finally {
            i18n.setLanguageSetting("");
        }
    });

    it("shows the same figures in the compact form, and nothing else there (#2186)", () => {
        const compact = compactOf(enabled);
        expect(compact).toContain('data-testid="usage-week"');
        expect(compact.match(/data-testid="usage-week-share"/g)).toHaveLength(7);
        expect(sharesOf(compact, "week")).toEqual(sharesOf(markup(enabled), "week"));
        expect(sharesOf(compact, "session")).toEqual(sharesOf(markup(enabled), "session"));
        expect(compact).not.toContain("usage-week-legend");
        expect(compact).not.toContain("companion-plan-usage-explain");
        expect(compact).not.toContain("usage-week-note");
        expect(compact).not.toContain("companion-plan-usage-credits");
    });

    it("leaves Brokk's grid without any figure", () => {
        const rows = [{ key: "week", agent: "claude", name: "Claude", line: gaugeRows(enabled.snapshot, now)[1].line }];
        expect(renderToStaticMarkup(<UsageWeekGrid rows={rows} now={now} />)).not.toContain("usage-week-share");
        expect(renderToStaticMarkup(<UsageWeekGrid rows={rows} now={now} legend />)).not.toContain("usage-week-share");
        expect(renderToStaticMarkup(<UsageWeekGrid rows={rows} now={now} dayFigures />)).toContain("usage-week-share");
        const brokk = readFileSync(join(__dirname, "../boss/brokk-usage-block.tsx"), "utf8");
        expect(brokk).toContain("<UsageWeekGrid rows={weekRows} now={now} />");
        expect(brokk).not.toContain("dayFigures");
    });

    it("draws no figure for a row without a reading", () => {
        const html = renderToStaticMarkup(
            <UsageWeekGrid
                rows={[{ key: "week", agent: "claude", name: "Claude", unreadable: "failed" }]}
                now={now}
                dayFigures
            />
        );
        expect(html).toContain("usage-week-unreadable");
        expect(html).not.toContain("usage-week-share");
    });
});

describe("Kimi managed plan usage", () => {
    const kimi: CompanionUsageInfo = {
        ...enabled,
        agent: "kimi",
        sourcename: "Kimi Code managed usage endpoint",
        snapshot: {
            agent: "kimi",
            source: "kimi-oauth",
            readat: now,
            windows: [
                { id: "session", label: "Current session", usedpercent: 20, resetsat: now + Hour, windowmins: 300 },
                { id: "week", label: "This week", usedpercent: 40, resetsat: now + 3 * 24 * Hour, windowmins: 10080 },
                { id: "month", label: "This month", usedpercent: 60, resetsat: new Date(2026, 10, 1, 0, 0).getTime() },
            ],
            credits: {
                enabled: true,
                used: 0,
                limit: 0,
                balance: "12.35",
                unit: "USD",
                monthly: { used: 5.43, limit: 20, limitenabled: true, unit: "USD" },
            },
        },
    };

    it("shows three windows, their resets, booster and monthly spending, with no fourth gauge", () => {
        const html = markup(kimi);
        expect(windowsOf(html)).toEqual(["week", "month"]);
        // The month is read like a week (#2532): "Consumption", and under it "over the month"; its reset is the small icon
        // of a week's, and it draws no plain bar any more.
        expect(labelsOf(html)).toEqual(["Consumption", "Consumption"]);
        expect(ringTag(html)).toContain('data-tip="Session used:');
        expect(resetOf(html, "month")).toBe("Resets Sun 1 Nov, 00:00");
        expect(rowTag(html, "month")).toContain("Monthly reset in");
        expect(rowTag(html, "month")).toContain('data-monthly="true"');
        expect(rowTag(html, "month")).not.toContain("data-plain");
        expect(rowTag(html, "week")).not.toContain("data-plain");
        expect(html).toContain("Booster balance: $12.35");
        expect(html).toContain("Monthly spending: $5.43 of $20.00");
        expect(html).not.toContain("month_code");
        const rows = gaugeRows(kimi.snapshot, now);
        expect(rows[2].line.windowMins).toBe(0);
        expect(rows[2].line.windowMins).not.toBe(43200);
    });

    it("uses Kimi-specific no-plan and unsupported explanations", () => {
        expect(usageReasonText("noplan", "kimi")).toContain("no managed plan limits or booster wallet");
        expect(usageReasonText("unsupported", "kimi")).toContain("official .com or .ai file-backed managed sign-in");
        expect(usageReasonText("unsupported", "claude")).toBe("This sign-in configuration is not supported");
    });
});

describe("the minimal week grid (#2450)", () => {
    const line = (percent: number, start: number) => ({
        percent,
        pace: 1,
        unused: 0,
        resetsAt: now + 3 * 24 * Hour,
        windowMins: 10080,
        start,
    });
    const rows = [
        {
            key: "week",
            agent: "claude",
            name: "This week",
            window: "week",
            label: "Week",
            line: line(67, 1),
            title: "tip",
        },
        { key: "month", agent: "claude", name: "This month", window: "month", label: "Month", line: line(3, 4) },
    ];
    const html = (props: { minimal?: boolean; legend?: boolean; dayFigures?: boolean }) =>
        renderToStaticMarkup(<UsageWeekGrid rows={rows} now={now} {...props} />);

    it("tells the figure of each day as a sentence, Monday first, from the blocks' own fills", () => {
        expect(dayFiguresText(67, 1)).toBe("Mon 0 %, Tue 100 %, Wed 100 %, Thu 100 %, Fri 100 %, Sat 69 %, Sun 0 %");
        expect(dayFiguresText(0, 0)).toBe("Mon 0 %, Tue 0 %, Wed 0 %, Thu 0 %, Fri 0 %, Sat 0 %, Sun 0 %");
        // Without a reset time the fill starts on Monday, as the blocks do.
        expect(dayFiguresText(20, -1)).toBe("Mon 100 %, Tue 40 %, Wed 0 %, Thu 0 %, Fri 0 %, Sat 0 %, Sun 0 %");
        const i18n = I18nModel.getInstance();
        try {
            i18n.setLanguageSetting("fr");
            expect(dayFiguresText(67, 1)).toMatch(/^lun\.? 0 %, mar\.? 100 %/);
        } finally {
            i18n.setLanguageSetting("");
        }
    });

    it("draws the rows with their days and no legend: a label, the day letters, seven blocks, the figures and a percent (#2458)", () => {
        const minimal = html({ minimal: true, legend: true, dayFigures: true });
        expect(minimal).toContain('data-minimal="true"');
        expect(labelsOf(minimal)).toEqual(["Week", "Month"]);
        expect(percentsOf(minimal)).toEqual(["67 %", "3 %"]);
        expect(blocksOf(minimal, "week")).toHaveLength(7);
        expect(blocksOf(minimal, "week").filter((b) => b.reset)).toHaveLength(1);
        expect(initialsOf(minimal)).toBe("MTWTFSS");
        expect(minimal.match(/data-testid="usage-week-share"/g)).toHaveLength(14);
        expect(minimal).toContain('data-figures="true"');
        expect(minimal).not.toContain('data-testid="usage-week-legend"');
        const full = html({ legend: true, dayFigures: true });
        expect(initialsOf(full)).toBe("MTWTFSS");
        expect(full).toContain('data-testid="usage-week-share"');
        expect(full).toContain('data-testid="usage-week-legend"');
        expect(full).not.toContain("data-minimal");
    });

    it("keeps the letters on a grid without figures, and the figures only where a surface asks for them", () => {
        for (const minimal of [true, false]) {
            const bare = html({ minimal });
            expect(initialsOf(bare)).toBe("MTWTFSS");
            expect(bare).not.toContain("usage-week-share");
            expect(bare).not.toContain("data-figures");
        }
    });

    it("keeps today's mark and the reset day's ring on the rows", () => {
        const minimal = html({ minimal: true });
        // Two rows and the day letters above them: today is marked on each.
        expect(minimal.match(/data-today="true"/g)).toHaveLength(3);
        expect(minimal.match(/data-testid="usage-week-block"[^>]*data-today="true"/g)).toHaveLength(2);
        expect(blocksOf(minimal, "week")[1].reset).toBe(true);
        expect(blocksOf(minimal, "month")[4].reset).toBe(true);
    });

    it("names each row with its percent, its reset day and the figure of each day, which a narrow grid does not draw", () => {
        const minimal = html({ minimal: true });
        expect(rowTag(minimal, "week")).toMatch(
            /aria-label="This week, 67 %, resets [A-Za-z]+, per day: Mon 0 %, Tue 100 %, Wed 100 %, Thu 100 %, Fri 100 %, Sat 69 %, Sun 0 %"/
        );
        expect(rowTag(minimal, "month")).toContain("per day: Mon 0 %, Tue 0 %, Wed 0 %, Thu 0 %, Fri 21 %, Sat 0 %");
        // The full grid draws the figures under its blocks, so a row's name does not repeat them.
        expect(rowTag(html({ dayFigures: true }), "week")).not.toContain("per day");
        // The surface's own tip is kept, in the suite's tip.
        expect(rowTag(minimal, "week")).toContain('data-tip="tip"');
        expect(rowTag(minimal, "week")).not.toContain("title=");
    });

    it("draws a reset icon before the percent when the surface gives a row its reset, and only then", () => {
        const withReset = rows.map((row) => ({ ...row, reset: "Resets Fri 10:00" }));
        const markup = renderToStaticMarkup(<UsageWeekGrid rows={withReset} now={now} minimal dayFigures />);
        expect(markup.match(/data-testid="usage-week-reset"/g)).toHaveLength(2);
        expect(rowTag(markup, "week")).toContain('role="group"');
        expect(rowTag(html({ minimal: true }), "week")).toContain('role="img"');
        expect(html({ minimal: true })).not.toContain("usage-week-reset");
        // Brokk's grid gives no reset: it keeps its rows as they are.
        const brokk = readFileSync(join(__dirname, "../boss/brokk-usage-block.tsx"), "utf8");
        expect(brokk).not.toContain("reset:");
        // The icon says its words in the suite's tip, on every surface that draws the grid.
        expect(markup).toContain('data-tip="Resets Fri 10:00"');
        expect(markup).not.toContain(" title=");
    });

    it("says a row's title and the legend's in the suite's tip, on every surface (#2455, #2642)", () => {
        const minimal = html({ minimal: true, legend: true });
        expect(rowTag(minimal, "week")).toContain('data-tip="tip"');
        expect(minimal).not.toContain(" title=");
        const full = html({ legend: true, dayFigures: true });
        expect(full).not.toContain(" title=");
        expect(full).toContain('data-tip="');
        expect(html({ legend: true })).not.toContain(" title=");
    });
});

// The session is no row but a ring round today's letter (#2473, FR-SHELL-018).
describe("the session ring (#2473)", () => {
    const sessionOf = (usedpercent: number, extra: object = {}): CompanionUsageInfo => ({
        ...enabled,
        snapshot: {
            ...enabled.snapshot,
            windows: [
                {
                    id: "session",
                    label: "Current session",
                    usedpercent,
                    resetsat: now + 2 * Hour + 14 * Min,
                    windowmins: 300,
                    ...extra,
                },
                enabled.snapshot.windows[1],
            ],
        },
    });
    const ringOf = (info: CompanionUsageInfo) => {
        const view = withSessionRing(gaugesView(info, now));
        return view.kind === "enabled" ? view.session : undefined;
    };

    it("fills by the share used, clamped to the ring, and says it to the word in its popover and its name", () => {
        const ring = ringOf(sessionOf(23.5));
        expect(ring.percent).toBe(23.5);
        expect(ring.figure).toBe("24 %");
        expect(ring.tip).toBe("Session used: 24 %\nResets in 2 h 14 (at 12:14)");
        expect(ring.name).toBe("Session used: 24 %. Resets in 2 h 14 (at 12:14)");
        expect(ringOf(sessionOf(0)).percent).toBe(0);
        expect(ringOf(sessionOf(104)).percent).toBe(100);
        expect(ringOf(sessionOf(104)).figure).toBe("100 %");
        expect(ringOf(sessionOf(-3)).percent).toBe(0);
        expect(ringOf(sessionOf(0.15)).figure).toBe("< 1 %");
    });

    it("counts the time left in hours and minutes, or minutes alone, and the time it ends at", () => {
        expect(ringOf(sessionOf(40, { resetsat: now + 3 * Hour })).tip).toBe(
            "Session used: 40 %\nResets in 3 h (at 13:00)"
        );
        expect(ringOf(sessionOf(40, { resetsat: now + 45 * Min })).tip).toBe(
            "Session used: 40 %\nResets in 45 min (at 10:45)"
        );
        expect(ringOf(sessionOf(40, { resetsat: now + 10 * 1000 })).tip).toBe(
            "Session used: 40 %\nResets in 1 min (at 10:00)"
        );
    });

    it("says the use alone when the provider gives no reset time", () => {
        const ring = ringOf(sessionOf(40, { resetsat: undefined }));
        expect(ring.tip).toBe("Session used: 40 %");
        expect(ring.name).toBe("Session used: 40 %");
    });

    it("takes the colour the rows take for the same pace, from the row's own line", () => {
        for (const used of [10, 55, 60, 95]) {
            const row = gaugeRows(sessionOf(used).snapshot, now)[0];
            expect(sessionRing(row, now).colour).toBe(paceColour(row.line.pace, row.line.unused));
        }
        // 5 h window, 2 h 46 min gone: 55.3 % of it is allowed. On pace is green, far above it red, far under it blue.
        expect(ringOf(sessionOf(55)).colour).toBe("var(--color-success)");
        expect(ringOf(sessionOf(95)).colour).toBe("var(--color-error)");
        expect(ringOf(sessionOf(10)).colour).toBe("var(--mt-info)");
    });

    it("takes the session out of the rows, whatever the window's label", () => {
        const view = withSessionRing(gaugesView(sessionOf(23.5), now));
        expect(view.kind === "enabled" && view.rows.map((r) => r.id)).toEqual(["week"]);
        expect(withSessionRing(view)).toBe(view);
        const relabelled = withSessionRing(gaugesView(sessionOf(23.5, { label: "5-hour" }), now));
        expect(relabelled.kind === "enabled" && relabelled.rows.map((r) => r.id)).toEqual(["week"]);
    });

    it("has no ring without a session window, and leaves the other states as they are", () => {
        const none = withSessionRing(
            gaugesView({ ...enabled, snapshot: { ...enabled.snapshot, windows: [enabled.snapshot.windows[1]] } }, now)
        );
        expect(none.kind === "enabled" && none.session).toBeUndefined();
        const off: ReturnType<typeof gaugesView> = { kind: "off" };
        expect(withSessionRing(off)).toBe(off);
        // A window past its reset is no window: no ring either.
        expect(ringOf(sessionOf(40, { resetsat: now - 1 }))).toBeUndefined();
    });

    it("words the popover in the interface language", () => {
        const i18n = I18nModel.getInstance();
        try {
            i18n.setLanguageSetting("fr");
            const ring = ringOf(sessionOf(72, { resetsat: now + 108 * Min }));
            expect(ring.tip).toMatch(/^Session consommée à 72\s%\nRemise à zéro dans 1 h 48 \(à 11:48\)$/);
            expect(ring.tip).toContain(ring.figure);
        } finally {
            i18n.setLanguageSetting("");
        }
    });

    it("draws the ring on today's letter, reachable by the keyboard and named, the letter itself hidden from assistive technology", () => {
        const html = markup(sessionOf(72));
        const days = [...html.matchAll(/<span class="mt-uw-day"[^>]*>/g)].map((m) => m[0]);
        expect(days).toHaveLength(7);
        expect(days.filter((d) => d.includes('data-ringed="true"'))).toHaveLength(1);
        expect(days.filter((d) => d.includes('data-today="true"'))).toHaveLength(1);
        const ringed = days.find((d) => d.includes('data-ringed="true"'));
        expect(ringed).toContain('data-today="true"');
        expect(ringed).not.toContain("aria-hidden");
        expect(days.filter((d) => d.includes('aria-hidden="true"'))).toHaveLength(6);
        const ring = ringTag(html);
        expect(ring).toContain('role="img" tabindex="0"');
        expect(ring).toContain('aria-label="Session used: 72 %. Resets in 2 h 14 (at 12:14)"');
        expect(ring).toContain('data-tip-accent="72 %"');
        expect(ring).not.toContain(" title=");
        expect(html).toContain('<span aria-hidden="true">T</span><span class="mt-uw-ring"');
        // The circle starts at 12 o'clock through the stylesheet and fills by a dash of the ring's length.
        expect(html).toContain('pathLength="100" style="stroke-dasharray:72 100"');
    });

    it("draws no ring, and keeps today's letter as it was, without a session window", () => {
        const html = markup({ ...enabled, snapshot: { ...enabled.snapshot, windows: [enabled.snapshot.windows[1]] } });
        expect(ringTag(html)).toBe("");
        expect(html).not.toContain("data-ringed");
        expect(html).not.toContain("usage-week-session");
        const days = [...html.matchAll(/<span class="mt-uw-day"[^>]*>/g)].map((m) => m[0]);
        expect(days.every((d) => d.includes('aria-hidden="true"'))).toBe(true);
        expect(days.filter((d) => d.includes('data-today="true"'))).toHaveLength(1);
    });

    it("says the ring's words in the suite's tip, the figure in the colour it asks for", () => {
        const session = { percent: 40, colour: "red", tip: "a\nb", figure: "a", name: "a. b" };
        const html = renderToStaticMarkup(<UsageWeekGrid rows={[]} now={now} session={session} />);
        expect(ringTag(html)).toContain('data-tip="a\nb"');
        expect(ringTag(html)).toContain('data-tip-accent="a"');
        expect(ringTag(html)).toContain('data-tip-accent-colour="red"');
        expect(ringTag(html)).not.toContain("title=");
        expect(html).toContain('data-percent="40"');
    });
});
