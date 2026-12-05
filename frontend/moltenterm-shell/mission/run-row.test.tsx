// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The run row (#2694): folded, one thin bar of the run's steps and one line that names the one it is at or says why it
// stopped; compact for a run that ended or waits; unfolded, its steps as the suite's timeline with the log beside them. The
// band's own tests (project/running-band.test.tsx) read the same row through the Project overview.

import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { I18nModel } from "../i18n/i18n";
import { LogToggle, RunLogArea, RunRow, RunSteps, RunUnfolded } from "./run-row";
import type { BandRow, RowPhase } from "./run-row-model";

const Now = 1_000_000_000;

function phase(id: string, label: string, status: RowPhase["status"], progress = "", current = false): RowPhase {
    return { id, label, status, fill: 0, current, progress, says: status };
}

function row(over: Partial<BandRow> = {}): BandRow {
    return {
        id: "r1",
        kind: "work",
        tone: "working",
        name: "Local CI",
        context: "This computer · a1b2c3d",
        note: "",
        phases: [
            phase("a", "Ledger", "done"),
            phase("b", "Vitest", "running", "1 min 51", true),
            phase("c", "Build", "todo"),
        ],
        startedat: Now - 252_000,
        endedat: 0,
        estimateMs: 420_000,
        ...over,
    };
}

const render = (r: BandRow, props: Partial<Parameters<typeof RunRow>[0]> = {}) =>
    renderToStaticMarkup(<RunRow row={r} now={Now} phasesLabel="Steps of Local CI" actions={null} {...props} />);

describe("a folded run row (#2694)", () => {
    it("draws one thin bar for its steps and one line under it for the step it is at, in the running colour", () => {
        const html = render(row());
        expect(html.match(/<ol class="df-step-bar"/g)).toHaveLength(1);
        expect(html).toContain('aria-label="Steps of Local CI"');
        expect(html).toMatch(
            /<span class="block min-w-0 truncate font-semibold text-\[var\(--mt-state-running\)\]"[^>]*data-testid="run-row-current">Vitest · 1 min 51<\/span>/
        );
    });

    it("keeps the phase's own description in the line's tip, as the mockup folds the note line into the one line", () => {
        const html = render(row({ note: "Runs the frontend tests as the project declares it" }));
        expect(html).toMatch(
            /data-tip="Runs the frontend tests as the project declares it"[^>]*data-testid="run-row-current">Vitest/
        );
        expect(html).not.toMatch(/>Runs the frontend tests/);
    });

    it("names no other step: the bar has a segment each and says their names to assistive technology only", () => {
        const html = render(row());
        expect(html).not.toMatch(/>Ledger</);
        expect(html).not.toMatch(/>Build</);
        expect(html).toContain('<span class="df-sr-only">Ledger: done</span>');
    });

    it("says why a failed run stopped, in the failure colour, and not the step", () => {
        const html = render(
            row({ tone: "failed", note: "Failed during Vitest", phases: [phase("b", "Vitest", "failed", "", true)] })
        );
        expect(html).toMatch(
            /class="block min-w-0 truncate text-danger"[^>]*data-testid="run-row-current">Failed during Vitest</
        );
        expect(html).not.toContain("run-row-failed-jobs");
    });

    it("names the job that failed first, with the blocked mark, when the run goes on past it, then the one that runs", () => {
        const html = render(
            row({
                phases: [
                    phase("a", "Ledger", "done"),
                    phase("b", "Lint", "failed", "", true),
                    phase("c", "Vitest", "running", "5 s", true),
                    phase("d", "Build", "todo"),
                ],
            })
        );
        expect(html).toMatch(
            /data-testid="run-row-failed-jobs"><span[^>]*aria-label="Failed" data-state="blocked"><\/span><span class="truncate">Lint<\/span>/
        );
        expect(html).toContain('data-tip="Lint"');
        expect(html).toMatch(/data-testid="run-row-current">Vitest · 5 s</);
        expect(html.indexOf("run-row-failed-jobs")).toBeLessThan(html.indexOf("run-row-current"));
        const two = render(
            row({
                phases: [
                    phase("a", "Lint", "failed", "", true),
                    phase("b", "Types", "failed", "", true),
                    phase("c", "Vitest", "running", "5 s", true),
                ],
            })
        );
        expect(two).toContain("Lint +1");
        expect(two).toContain('data-tip="Lint, Types"');
    });

    it("names no failed job beside the step when that step is the failed one, or when the run itself stopped", () => {
        expect(render(row({ phases: [phase("b", "Lint", "failed", "", true)] }))).not.toContain("run-row-failed-jobs");
        expect(
            render(
                row({
                    tone: "failed",
                    note: "Stopped",
                    phases: [phase("a", "Lint", "failed"), phase("b", "Build", "running", "", true)],
                })
            )
        ).not.toContain("run-row-failed-jobs");
    });

    it("draws a failed segment in the bar next to those that are not, so a failure shows in the shape too", () => {
        const html = render(
            row({ phases: [phase("a", "Lint", "failed", "", true), phase("b", "Vitest", "running", "", true)] })
        );
        expect(html).toContain('class="df-step-seg" data-state="failed"');
    });

    it("names the phase picked on the bar when it is not the one the run is at, and the current one in the tip", () => {
        const phases = [
            phase("a", "Prepare", "done"),
            phase("b", "Cut", "done"),
            phase("c", "Build", "running", "1/2", true),
        ];
        const picked = render(row({ phases }), { picked: "a", onPick: () => {} });
        expect(picked).toMatch(
            /class="block min-w-0 truncate font-semibold text-primary"[^>]*data-picked=""[^>]*>Prepare · done</
        );
        expect(picked).toMatch(/data-tip="Build · 1\/2"[^>]*data-picked=""/);
        expect(picked).not.toContain("run-row-failed-jobs");
        const same = render(row({ phases }), { picked: "c", onPick: () => {} });
        expect(same).toMatch(/data-testid="run-row-current">Build · 1\/2</);
        expect(same).not.toContain("data-picked");
        const none = render(row({ phases }), { onPick: () => {} });
        expect(none).not.toContain("data-picked");
    });

    it("keeps the build's verification as its own muted line under the step's", () => {
        const html = render(row({ verification: "Verified by GitHub run 9154" }));
        expect(html).toMatch(/data-testid="run-row-verification">Verified by GitHub run 9154</);
        expect(html.indexOf("run-row-current")).toBeLessThan(html.indexOf("run-row-verification"));
    });

    it("gives the bar the room the name and the time leave: a column of 9 rem and more from 56 rem", () => {
        expect(render(row())).toContain("@min-[56rem]:grid-cols-[minmax(0,13rem)_minmax(9rem,1fr)_auto_auto]");
    });

    it("puts the place tag right after the name, before the bar, and gives the first column 18 rem for it (#2747)", () => {
        const html = render(row(), { place: <span data-testid="place">GitHub</span> });
        expect(html).toMatch(
            /data-testid="run-row-name">Local CI<\/span><span class="inline-flex shrink-0" data-testid="run-row-place"><span data-testid="place">GitHub<\/span><\/span>/
        );
        expect(html.indexOf("run-row-place")).toBeLessThan(html.indexOf("run-row-phases"));
        expect(html.indexOf("run-row-place")).toBeLessThan(html.indexOf("This computer · a1b2c3d"));
        expect(html).toContain("@min-[56rem]:grid-cols-[minmax(0,18rem)_minmax(9rem,1fr)_auto_auto]");
        expect(html).not.toContain("minmax(0,13rem)");
    });

    it("gives the name its tip, since the tag takes room from it and a long name is cut (#2747)", () => {
        const html = render(row({ name: "Release candidate 1.0.0 of the orbit notes" }), { place: <i /> });
        expect(html).toMatch(
            /class="min-w-0 truncate text-15 font-semibold text-primary" data-tip="Release candidate 1.0.0 of the orbit notes" data-testid="run-row-name"/
        );
    });

    it("keeps its 13 rem column and draws no place without one, as the Project band's rows have it", () => {
        const html = render(row());
        expect(html).not.toContain("run-row-place");
        expect(html).toContain("@min-[56rem]:grid-cols-[minmax(0,13rem)_minmax(9rem,1fr)_auto_auto]");
        expect(html).not.toContain("minmax(0,18rem)");
    });

    it("lets the steps be picked, each a segment of the bar, with the chosen one pressed", () => {
        const html = render(row(), { picked: "b", onPick: () => {}, phaseTestIdPrefix: "step-" });
        expect(html.match(/<button/g)).toHaveLength(3);
        expect(html).toContain('data-testid="step-b"');
        expect(html).toMatch(/aria-current="step"[^>]*aria-pressed="true"[^>]*data-testid="step-b"/);
    });

    it("draws a run without steps with no bar, and its note alone", () => {
        const html = render(row({ phases: [], note: "Waiting for the runner" }));
        expect(html).not.toContain("df-step-bar");
        expect(html).toContain("Waiting for the runner");
    });
});

describe("a compact run row (#2694)", () => {
    const compact = (r: BandRow = row({ phases: [] }), props: Partial<Parameters<typeof RunRow>[0]> = {}) =>
        render(r, { density: "compact", ...props });

    it("is one line: the mark, the name and what it ran on, where it ran, how long, when, and its action", () => {
        const html = compact(row({ phases: [], endedat: Now, startedat: Now - 360_000 }), {
            place: <span data-testid="place">GitHub</span>,
            age: "3 h ago",
            actions: <button type="button">Log</button>,
        });
        expect(html).toContain('data-density="compact"');
        expect(html).toContain('data-testid="run-row-name">Local CI<');
        expect(html).toContain("This computer · a1b2c3d");
        expect(html).toContain('data-testid="place"');
        expect(html).toMatch(/data-testid="run-row-time">6 min 00</);
        expect(html).toContain("3 h ago");
        expect(html).toContain('<button type="button">Log</button>');
        expect(html).not.toContain("df-step-bar");
    });

    it("puts the place tag in the name's line, before the time, and no longer in a column of its own (#2747)", () => {
        const html = compact(row({ phases: [], endedat: Now, startedat: Now - 360_000 }), {
            place: <span data-testid="place">GitHub</span>,
            age: "3 h ago",
        });
        expect(html).toMatch(
            /data-testid="run-row-name">Local CI<\/span><span class="inline-flex shrink-0" data-testid="run-row-place"><span data-testid="place">GitHub<\/span><\/span>/
        );
        expect(html.indexOf("run-row-place")).toBeLessThan(html.indexOf("This computer · a1b2c3d"));
        expect(html.indexOf("run-row-place")).toBeLessThan(html.indexOf('data-testid="run-row-time"'));
        expect(html.match(/data-testid="place"/g)).toHaveLength(1);
        expect(compact()).not.toContain("run-row-place");
    });

    it("takes the caller's mark for a run that finished, and the state's own otherwise", () => {
        expect(compact(undefined, { mark: <i data-testid="ready" /> })).toContain('<i data-testid="ready">');
        expect(compact(row({ phases: [], tone: "waiting" }))).toContain('data-state="waiting"');
    });

    it("says in words what it waits for when it has no time yet", () => {
        const html = compact(row({ phases: [], startedat: 0 }), { timeText: "2nd" });
        expect(html).toMatch(/data-testid="run-row-time">2nd</);
        expect(compact(row({ phases: [], startedat: 0 }))).not.toContain("run-row-time");
    });

    it("lets its time and its age give way under 40 rem of its container", () => {
        const html = compact(undefined, { age: "3 h ago", timeText: "6 min 00" });
        expect(html.match(/hidden [^"]*@min-\[40rem\]:inline/g)).toHaveLength(2);
    });

    it("unfolds what its action opens under the line, like the full row", () => {
        expect(compact(undefined, { children: <div data-testid="under" /> })).toContain('data-testid="under"');
    });
});

describe("what a run row unfolds (#2694)", () => {
    it("shows the steps as the suite's timeline: headed by the run's name and how far it is, with the step's progress", () => {
        const html = renderToStaticMarkup(<RunSteps row={row()} />);
        expect(html).toContain('data-testid="run-row-steps"');
        expect(html).toContain('aria-label="Steps of Local CI"');
        expect(html).toContain('<span class="df-steps-title">Local CI · 1 / 3</span>');
        expect(html).toContain('<span class="df-steps-time">in progress · 1 min 51</span>');
        expect(html).toContain("1 step done");
        expect(html).toContain('data-testid="run-row-step"');
        expect(html).toContain('<span class="df-step-meta">1 min 51</span>');
    });

    it("heads the timeline with a word of the caller's when it has one", () => {
        expect(renderToStaticMarkup(<RunSteps row={row()} title="CI locale" />)).toContain("CI locale · 1 / 3");
    });

    it("says a step that waits or failed with its own words in the head", () => {
        const failed = renderToStaticMarkup(
            <RunSteps row={row({ phases: [phase("a", "Ledger", "done"), phase("b", "Vitest", "failed", "", true)] })} />
        );
        expect(failed).toContain('<span class="df-steps-time" data-tone="failed">failed</span>');
        expect(failed).toContain('data-state="failed"');
        const waiting = renderToStaticMarkup(
            <RunSteps
                row={row({ phases: [phase("a", "Ledger", "done"), phase("b", "Cut", "waiting", "waiting", true)] })}
            />
        );
        expect(waiting).toContain('<span class="df-steps-time" data-tone="waiting">waiting</span>');
    });

    it("writes in French", () => {
        const i18n = I18nModel.getInstance();
        i18n.setLanguageSetting("fr");
        try {
            const html = renderToStaticMarkup(<RunSteps row={row()} />);
            expect(html).toContain("Étapes de Local CI");
            expect(html).toContain("en cours · 1 min 51");
            expect(html).toContain("1 étape faite");
        } finally {
            i18n.setLanguageSetting("");
        }
    });

    it("lays the steps and the log side by side from 72 rem of the container, the log under the steps below", () => {
        const html = renderToStaticMarkup(
            <RunUnfolded steps={<div data-testid="steps" />} log={<div data-testid="log" />} />
        );
        expect(html).toContain('data-testid="run-row-unfolded"');
        expect(html).toContain("grid-cols-1");
        expect(html).toContain("@min-[72rem]:grid-cols-2");
        expect(html.indexOf("steps")).toBeLessThan(html.indexOf('data-testid="log"'));
        expect(html).toContain("ml-[38px]");
    });

    it("keeps the log alone under the row, with its own place, when the run has no steps", () => {
        const html = renderToStaticMarkup(<RunUnfolded log={<RunLogArea log="a\nb" testId="log" />} />);
        expect(html).not.toContain("run-row-unfolded");
        expect(html).toMatch(/class="flex flex-col gap-2 mt-3 mr-4 ml-\[38px\]" data-testid="log"/);
    });

    it("leaves the log's place to the grid when it sits beside the steps", () => {
        const html = renderToStaticMarkup(<RunLogArea log="a\nb" testId="log" bare />);
        expect(html).toContain('<div class="flex flex-col gap-2" data-testid="log">');
    });

    it("opens and closes with the log button, as it did", () => {
        expect(renderToStaticMarkup(<LogToggle open={false} onToggle={() => {}} />)).toContain('aria-expanded="false"');
    });
});

describe("a row that unfolds its steps (#2696)", () => {
    it("gives its bar and its line to the timeline, and keeps its time and its actions", () => {
        const folded = render(row());
        expect(folded).toContain('data-testid="run-row-current"');
        const open = render(row(), { stepsUnfolded: true, actions: <button data-testid="act">Log</button> });
        expect(open).not.toContain("df-step-bar");
        expect(open).not.toContain("run-row-current");
        expect(open).toContain('data-testid="run-row-time"');
        expect(open).toContain('data-testid="act"');
        expect(open).toContain("@min-[56rem]:grid-cols-[minmax(0,13rem)_minmax(9rem,1fr)_auto_auto]");
    });

    it("keeps why a run stopped, which the timeline does not say, and draws no bar for it", () => {
        const red = render(row({ tone: "failed", note: "Full suites: 3 tests failed" }), { stepsUnfolded: true });
        expect(red).toContain("Full suites: 3 tests failed");
        expect(red).not.toContain("df-step-bar");
    });
});
