// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The kit pieces of the CI/CD redesign (#2694, epic #2638): BarTool and BarPlace, StepBar and StepTimeline, the band form of
// GroupHeader, the compact SegmentedControl and FactRow. The pixels are proven on the preview server; these read the markup
// and the stylesheets, which is what a later change breaks first.

import { readFileSync } from "fs";
import { Cloud, Rocket } from "lucide-react";
import { join } from "path";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { BarPlace, BarTool } from "./bar-tool";
import { SegmentedControl } from "./controls";
import { FactRow } from "./fact-row";
import { GroupHeader } from "./group-header";
import { StepBar, StepTimeline, type TimelineStep } from "./step-timeline";
import { BlockBar } from "./suite";

const css = (name: string) => readFileSync(join(__dirname, name), "utf8");
const Words = { done: "Done", current: "Step in progress", todo: "To do", folded: (n: number) => `${n} steps done` };

describe("BarTool (#2694)", () => {
    it("is a bar button named for assistive technology, whose tip is its name unless it says more", () => {
        const html = renderToStaticMarkup(<BarTool label="Search" onClick={() => {}} />);
        expect(html).toContain('class="df-bar-btn"');
        expect(html).toContain('aria-label="Search"');
        expect(html).toContain('data-tip="Search"');
        expect(renderToStaticMarkup(<BarTool label="Gold" tip="Gold build, running" />)).toContain(
            'data-tip="Gold build, running"'
        );
    });

    it("keeps the companion's tool: a free glyph as its child, the classes of the surface after the bar's own", () => {
        const html = renderToStaticMarkup(
            <BarTool label="Edit" className="mt-cb-tool" testId="edit" data-arrange="settings">
                <i className="fa fa-pen" />
            </BarTool>
        );
        expect(html).toContain('class="df-bar-btn mt-cb-tool"');
        expect(html).toContain('data-testid="edit"');
        expect(html).toContain('data-arrange="settings"');
        expect(html).toContain('<i class="fa fa-pen">');
    });

    it("says its states: pressed, opens a dialog (and whether open), expanded, busy", () => {
        expect(renderToStaticMarkup(<BarTool label="x" pressed />)).toContain('aria-pressed="true"');
        const opens = renderToStaticMarkup(<BarTool label="x" opens={{ open: true }} pressed />);
        expect(opens).toContain('aria-haspopup="dialog"');
        expect(opens).toContain('aria-expanded="true"');
        expect(opens).not.toContain("aria-pressed");
        expect(renderToStaticMarkup(<BarTool label="x" expanded={false} />)).toContain('aria-expanded="false"');
        expect(renderToStaticMarkup(<BarTool label="x" busy />)).toContain('aria-busy="true"');
        expect(renderToStaticMarkup(<BarTool label="x" />)).not.toMatch(/aria-(?:busy|pressed|expanded|haspopup)/);
    });

    it("draws an icon, a short label the bar may give up, and the state mark after it, which stays", () => {
        const html = renderToStaticMarkup(
            <BarTool label="Release, running" icon={Rocket} text="Release" mark={<span data-testid="dot" />} />
        );
        expect(html).toMatch(/<svg[^>]*class="[^"]*\bdf-bar-icon\b[^"]*"/);
        expect(html).toContain('<span data-bar-label="">Release</span>');
        expect(html).toContain('<span class="df-bar-mark"><span data-testid="dot"></span></span>');
        expect(html.indexOf("data-bar-label")).toBeLessThan(html.indexOf("df-bar-mark"));
        expect(renderToStaticMarkup(<BarTool label="x" icon={Rocket} />)).not.toContain("data-bar-label");
    });

    it("draws a place mark of its own that the bar gives up first, named for assistive technology", () => {
        const html = renderToStaticMarkup(<BarPlace icon={Cloud} label="On GitHub" />);
        expect(html).toContain('class="df-bar-place"');
        expect(html).toContain('data-bar-place=""');
        expect(html).toContain('role="img"');
        expect(html).toContain('aria-label="On GitHub"');
    });

    it("sits in a block's bar, which fits its line", () => {
        const html = renderToStaticMarkup(
            <BlockBar>
                <BarPlace icon={Cloud} label="On GitHub" />
                <BarTool label="Nightly" icon={Rocket} text="Nightly" />
            </BlockBar>
        );
        expect(html).toMatch(/^<span class="df-bar">/);
    });

    it("gives a label up by removing it (its tool keeps its aria-label) and a place mark by hiding it visually only", () => {
        const sheet = css("suite.css");
        expect(sheet).toMatch(/\.df-bar \[data-bar-label\]\[data-fit-hidden\]\s*\{\s*display: none;/);
        const place = /\.df-bar \[data-bar-place\]\[data-fit-hidden\]\s*\{([^}]*)\}/.exec(sheet)?.[1] ?? "";
        expect(place).not.toContain("display: none");
        expect(place).toContain("position: absolute");
        expect(place).toContain("clip-path: inset(50%)");
        expect(css("bar-tool.tsx")).not.toContain("its name stays for assistive technology");
    });
});

describe("StepBar (#2694)", () => {
    const steps = [
        { status: "completed" as const, label: "Lint: done", id: "lint" },
        { status: "in_progress" as const, label: "Vitest: running", id: "vitest", current: true },
        { status: "pending" as const, label: "Build: to come", id: "build" },
    ];

    it("is decorative when its steps carry no name: one segment each, in the state's own", () => {
        const html = renderToStaticMarkup(<StepBar steps={steps.map(({ status }) => ({ status }))} />);
        expect(html).toContain('class="df-step-bar"');
        expect(html).toContain('aria-hidden="true"');
        expect([...html.matchAll(/data-state="(\w+)"/g)].map((m) => m[1])).toEqual([
            "completed",
            "in_progress",
            "pending",
        ]);
    });

    it("is a named list when it has a label: each step's name is its tip and its screen-reader text, never drawn", () => {
        const html = renderToStaticMarkup(<StepBar steps={steps} label="Steps of CI" data-testid="bar" />);
        expect(html).toContain('<ol class="df-step-bar" aria-label="Steps of CI" data-testid="bar">');
        expect(html).toContain('data-tip="Vitest: running"');
        expect(html).toContain('<span class="df-sr-only">Vitest: running</span>');
        expect(html).toContain('data-current="true"');
        expect(html).not.toContain("<button");
    });

    it("turns its segments into buttons when they can be picked, the chosen one pressed and the one it is at current", () => {
        const html = renderToStaticMarkup(<StepBar steps={steps} label="Steps" picked="vitest" onPick={() => {}} />);
        expect(html.match(/<button/g)).toHaveLength(3);
        expect(html).toMatch(/class="df-step-pick"[^>]*aria-current="step"[^>]*aria-pressed="true"/);
        expect(html.match(/aria-pressed="false"/g)).toHaveLength(2);
    });

    it("is one tab stop among its picked segments, the chosen one's (the first when none is chosen), like a segmented control", () => {
        const stops = (picked?: string) =>
            [
                ...renderToStaticMarkup(
                    <StepBar steps={steps} label="Steps" picked={picked} onPick={() => {}} />
                ).matchAll(/tabindex="(-?\d)"/g),
            ].map((m) => m[1]);
        expect(stops("vitest")).toEqual(["-1", "0", "-1"]);
        expect(stops()).toEqual(["0", "-1", "-1"]);
        expect(stops("unknown")).toEqual(["0", "-1", "-1"]);
        expect(css("step-timeline.tsx")).toMatch(/onKeyDown=\{pickable \? onKeyDown : undefined\}/);
    });

    it("asks for the label that names the bar and its buttons when it can be picked: the types say it", () => {
        // @ts-expect-error a bar that takes onPick takes the label that names it
        const nameless = <StepBar steps={steps} onPick={() => {}} />;
        // @ts-expect-error a bar that is not named has nothing to pick
        const undecorated = <StepBar steps={steps} picked="lint" />;
        expect(nameless).toBeTruthy();
        expect(undecorated).toBeTruthy();
        const named = renderToStaticMarkup(
            <StepBar steps={[{ status: "completed", id: "a" }]} label="Steps" onPick={() => {}} />
        );
        expect(named).toContain('aria-label="a"');
    });

    it("carries the selected liseré on the chosen segment, and is 24 px tall to hit round the 4 px bar", () => {
        const sheet = css("step-timeline.css");
        expect(sheet).toMatch(
            /\.df-step-pick\[aria-pressed="true"\]\s*\{\s*box-shadow: var\(--df-selected-line, none\);/
        );
        const pick = /\.df-step-pick\s*\{([^}]*)\}/.exec(sheet)?.[1] ?? "";
        expect(pick).toMatch(/padding: 16px 0 4px/);
        expect(pick).toMatch(/margin: -16px 0 -4px/);
        expect(sheet).toMatch(/\.df-step-seg\s*\{[^}]*height: 4px/);
        // 16 + 4 + 4 = 24: the room is taken back as margin, so the bar is as tall as one that cannot be picked
        expect(sheet).toMatch(/\.df-step-pick:hover > \.df-step-seg\s*\{\s*filter: brightness/);
    });

    it("draws a failed segment in dashes, a shape the others do not have, besides its colour", () => {
        const failed = /\.df-step-seg\[data-state="failed"\]\s*\{([^}]*)\}/.exec(css("step-timeline.css"))?.[1] ?? "";
        expect(failed).toContain("repeating-linear-gradient");
        expect(failed).toContain("var(--df-state-blocked)");
        expect(failed).toContain("transparent");
    });

    it("colours a segment from the heat slots: done ready, running with its pulse, waiting, failed, and the rest dim", () => {
        const sheet = css("step-timeline.css");
        const rule = (state: string) =>
            new RegExp(`\\.df-step-seg\\[data-state="${state}"\\]\\s*\\{([^}]*)\\}`).exec(sheet)?.[1] ?? "";
        expect(rule("completed")).toContain("var(--df-state-ready)");
        expect(rule("in_progress")).toContain("var(--df-state-running)");
        expect(rule("in_progress")).toMatch(/animation: df-step-pulse/);
        expect(rule("waiting")).toContain("var(--df-state-waiting)");
        expect(rule("failed")).toContain("var(--df-state-blocked)");
        expect(sheet).toMatch(/\.df-step-seg\s*\{[^}]*color-mix\(in srgb, var\(--df-text\) 14%, transparent\)/);
    });

    it("stops its pulse under the system's reduced motion and the suite's", () => {
        const sheet = css("step-timeline.css");
        expect(sheet).toMatch(
            /@media \(prefers-reduced-motion: reduce\)\s*\{\s*\.df-step-seg\[data-state="in_progress"\]/
        );
        expect(sheet).toMatch(/\.df-reduced-motion \.df-step-seg\[data-state="in_progress"\]\s*\{\s*animation: none;/);
    });
});

describe("StepTimeline (#2694)", () => {
    const steps: TimelineStep[] = [
        { text: "Ledger", status: "completed", meta: "14:02" },
        { text: "Lockfile", status: "completed", meta: "14:03" },
        { text: "Vitest", status: "in_progress", meta: "1 min" },
        { text: "Go tests", status: "pending" },
    ];
    const render = (over: Partial<Parameters<typeof StepTimeline>[0]> = {}) =>
        renderToStaticMarkup(
            <StepTimeline title="CI" label="Steps of CI" steps={steps} words={Words} data-testid="timeline" {...over} />
        );

    it("writes the head with the app's own words when it has them, and with a plain default otherwise", () => {
        const words = {
            ...Words,
            head: (title: string, done: number, total: number) => `${title}: ${done} sur ${total}`,
        };
        expect(render({ words })).toContain('<span class="df-steps-title">CI: 2 sur 4</span>');
        expect(render()).toContain('<span class="df-steps-title">CI · 2 / 4</span>');
    });

    it("is headed by its title and how many steps are done, and named for assistive technology", () => {
        const html = render();
        expect(html).toContain('aria-label="Steps of CI"');
        expect(html).toContain('data-testid="timeline"');
        expect(html).toContain('<span class="df-steps-title">CI · 2 / 4</span>');
    });

    it("says on the right how long the step has gone, or quietly when it was last touched", () => {
        expect(render({ time: "in progress · 1 min", testIds: { time: "t" } })).toMatch(
            /<span class="df-steps-time" data-testid="t">in progress · 1 min<\/span>/
        );
        const quiet = render({ time: "updated 2 min ago", timeQuiet: true, timeTip: "2 min" });
        expect(quiet).toContain('data-quiet=""');
        expect(quiet).toContain('data-tip="2 min"');
        expect(render()).not.toContain("df-steps-time");
    });

    it("colours that time after the step it speaks of: running by default, waiting or failed on request", () => {
        expect(render({ time: "x" })).not.toContain("data-tone");
        expect(render({ time: "x", timeTone: "running" })).not.toContain("data-tone");
        expect(render({ time: "failed", timeTone: "failed" })).toContain('data-tone="failed"');
        expect(render({ time: "waiting", timeTone: "waiting" })).toContain('data-tone="waiting"');
        const sheet = css("step-timeline.css");
        expect(sheet).toMatch(/\.df-steps-time\[data-tone="waiting"\]\s*\{\s*color: var\(--df-state-waiting\)/);
        expect(sheet).toMatch(/\.df-steps-time\[data-tone="failed"\]\s*\{\s*color: var\(--df-state-blocked-text/);
    });

    it("folds the done steps into one line that opens, and lists the step that runs and those to come", () => {
        const html = render({ testIds: { fold: "fold", step: "step" } });
        expect(html).toContain('data-testid="fold"');
        expect(html).toContain("2 steps done");
        expect(html).toContain('aria-expanded="false"');
        expect(html.match(/data-testid="step"/g)).toHaveLength(2);
        expect(html).toContain('data-state="current"');
        expect(html).toContain('data-state="todo"');
        expect(html).not.toContain(">Ledger<");
    });

    it("lists the done steps still when it is told to keep some, and has no fold line when none is folded", () => {
        const html = render({ doneShown: 2, testIds: { fold: "fold" } });
        expect(html).not.toContain('data-testid="fold"');
        expect(html).toContain(">Ledger<");
        expect(html).toContain(">Lockfile<");
    });

    it("gives the step that runs its time at the right and a done step the one the caller formatted", () => {
        const html = render({ doneShown: 4 });
        expect(html).toContain('<span class="df-step-meta">14:02</span>');
        expect(html).toContain('<span class="df-step-meta">1 min</span>');
    });

    it("draws what the caller puts beside a step, and the attributes it reads", () => {
        const html = render({
            steps: [
                {
                    text: "Build",
                    status: "in_progress",
                    trail: <span data-testid="chip">→ macos-14</span>,
                    attrs: { "data-link-end": "todo:0" },
                },
            ],
        });
        expect(html).toContain('<span data-testid="chip">→ macos-14</span>');
        expect(html).toContain('data-link-end="todo:0"');
    });

    it("names a step that waits or failed with its own state, and its mark with the words the caller gives", () => {
        const html = render({
            steps: [
                { text: "Lint", status: "completed" },
                { text: "Full suites", status: "failed" },
                { text: "Publish", status: "waiting" },
            ],
            words: { ...Words, failed: "Failed", waiting: "Waiting" },
            doneShown: 3,
        });
        expect(html).toContain('data-state="failed"');
        expect(html).toContain('data-state="waiting"');
        expect(html).toContain('aria-label="Failed"');
        expect(html).toContain('aria-label="Waiting"');
        expect(html).toContain('aria-label="Done"');
        expect(html).toContain('data-state="blocked"');
    });

    it("takes the mark of the app when it has one, and draws the kit's otherwise", () => {
        expect(render({ doneShown: 4 })).toContain('class="df-step-check"');
        expect(render({ mark: (kind) => <b data-kind={kind} /> })).toContain('<b data-kind="current">');
    });

    it("shows nothing for a run without steps", () => {
        expect(render({ steps: [] })).toBe("");
    });

    it("reads only the suite's slots and draws no colour of its own", () => {
        const sheet = css("step-timeline.css").replace(/\/\*[^]*?\*\//g, "");
        expect(sheet).not.toMatch(/#[0-9a-fA-F]{3,8}\b|rgba?\(|oklch\(|--mt-/);
    });
});

describe("GroupHeader, the band form (#2694)", () => {
    it("is the group's name and count in capitals on a band, no mark and no tag", () => {
        const html = renderToStaticMarkup(<GroupHeader form="band" title="Waiting" count={2} mark={<i />} />);
        expect(html).toContain('data-form="band"');
        expect(html).toContain('<span class="df-group-title">Waiting<span class="df-group-count"> · 2</span></span>');
        expect(html).not.toContain("<i>");
        expect(html).not.toContain("df-tag");
    });

    it("keeps the group's own action on the right, and says no summary", () => {
        const html = renderToStaticMarkup(
            <GroupHeader
                form="band"
                title="Finished"
                count={4}
                actions={<button type="button">All the history</button>}
            />
        );
        expect(html).toContain('<span class="df-group-actions"><button type="button">All the history</button></span>');
        expect(css("group-header.tsx")).not.toContain("summary");
    });

    it("stands on the rows' text column, 16 px by default, and the first band sits flush under the line", () => {
        const placed = renderToStaticMarkup(<GroupHeader form="band" title="Waiting" inset={38} first />);
        expect(placed).toContain('style="--df-row-inset:38px"');
        expect(placed).toContain('data-first=""');
        expect(renderToStaticMarkup(<GroupHeader form="band" title="Waiting" />)).not.toContain("style=");
        const sheet = css("suite-surfaces.css");
        expect(sheet).toMatch(/padding: 7px 16px 7px var\(--df-row-inset, 16px\)/);
        expect(sheet).toMatch(
            /\[data-form="band"\]\[data-first\]\s*\{\s*margin-top: calc\(var\(--df-block-pad\) - var\(--df-block-pad-top\)\)/
        );
    });

    it("is raised across its block, flush with its edges like the rows, over the hover slot", () => {
        const rule = /\.df-group-header\[data-form="band"\]\s*\{([^}]*)\}/.exec(css("suite-surfaces.css"))?.[1] ?? "";
        expect(rule).toContain("background: var(--df-hover)");
        expect(rule).toMatch(/margin: 14px calc\(var\(--df-block-pad\) \* -1\) 0/);
    });

    it("leaves the other forms as they were", () => {
        const row = renderToStaticMarkup(<GroupHeader title="Group" count={3} mark={<i />} />);
        expect(row).toContain('data-form="row"');
        expect(row).toContain("<i>");
        expect(row).toContain("df-tag");
        expect(renderToStaticMarkup(<GroupHeader form="label" title="Group" count={3} />)).toContain(
            '<span class="df-group-count">3</span>'
        );
    });
});

describe("SegmentedControl, compact (#2694)", () => {
    const segments = [
        { value: "live", label: "Live", mark: <svg data-testid="live" /> },
        { value: "jobs", label: "Jobs", mark: <svg data-testid="jobs" />, title: "The jobs" },
        { value: "plain", label: "Plain" },
    ];
    const render = (compact?: true | "always") =>
        renderToStaticMarkup(
            compact === undefined ? (
                <SegmentedControl label="Tabs" variant="tabs" segments={segments} selected="live" onSelect={() => {}} />
            ) : (
                <SegmentedControl
                    label="Tabs"
                    variant="tabs"
                    segments={segments}
                    selected="live"
                    onSelect={() => {}}
                    compact={compact}
                />
            )
        );

    it("is untouched when it is not compact", () => {
        const html = render();
        expect(html).not.toContain("data-compact");
        expect(html).not.toContain("df-seg-label");
        expect(html).not.toContain("df-seg-host");
        expect(html).not.toContain('aria-label="Live"');
    });

    it("stands in a host of its own, the container its words are measured against, so no panel has to be one", () => {
        expect(render(true)).toMatch(/^<div class="df-seg-host"><div role="tablist"/);
        expect(render("always")).not.toContain("df-seg-host");
        const host = /\.df-seg-host\s*\{([^}]*)\}/.exec(css("controls.css"))?.[1] ?? "";
        expect(host).toContain("container-type: inline-size");
        expect(host).toContain("flex: 1 1 0");
        expect(host).toContain("min-width: 0");
        expect(host).toContain("justify-content: flex-end");
    });

    it("asks for text to name an icon-only segment by: a mark with no text label and no title is a type error", () => {
        const nameless = (
            // @ts-expect-error a segment with a mark needs a text label or a title in a compact control
            <SegmentedControl
                label="Tabs"
                compact
                selected="a"
                onSelect={() => {}}
                segments={[{ value: "a", label: <b>A</b>, mark: <svg /> }]}
            />
        );
        expect(nameless).toBeTruthy();
        const titled = renderToStaticMarkup(
            <SegmentedControl
                label="Tabs"
                compact
                selected="a"
                onSelect={() => {}}
                segments={[{ value: "a", label: <b>A</b>, title: "The A", mark: <svg /> }]}
            />
        );
        expect(titled).toContain('aria-label="The A"');
        expect(titled).toContain('data-tip="The A"');
        expect(titled).toContain('<span class="df-seg-label"><b>A</b></span>');
    });

    it("keeps the words of a segment that would have no name, and warns once in a dev build", () => {
        const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
        try {
            const render = () =>
                renderToStaticMarkup(
                    // @ts-expect-error a segment with a mark needs a text label or a title in a compact control
                    <SegmentedControl
                        label="Tabs"
                        compact
                        selected="nameless-a"
                        onSelect={() => {}}
                        segments={[{ value: "nameless-a", label: <b>Words</b>, mark: <svg /> }]}
                    />
                );
            const html = render();
            expect(html).toContain("<b>Words</b>");
            expect(html).not.toContain("df-seg-label");
            expect(html).not.toContain("data-mark");
            expect(html).not.toContain('aria-label=""');
            expect(warn).toHaveBeenCalledTimes(1);
            expect(String(warn.mock.calls[0][0])).toContain("nameless-a");
            render();
            expect(warn).toHaveBeenCalledTimes(1);
        } finally {
            warn.mockRestore();
        }
    });

    it("gives a segment with a mark its words as its name and its tip, and wraps them so the stylesheet can drop them", () => {
        const html = render(true);
        expect(html).toContain('data-compact=""');
        expect(html).toContain('aria-label="Live"');
        expect(html).toContain('data-tip="Live"');
        expect(html).toContain('<span class="df-seg-label">Live</span>');
        expect(html).toContain('data-tip="The jobs"');
        expect(html.match(/data-mark=""/g)).toHaveLength(2);
    });

    it("keeps the words of a segment that has no mark to stand for it", () => {
        const html = render(true);
        expect(html).toMatch(/<button[^>]*role="tab"[^>]*>Plain<\/button>/);
        expect(html).not.toMatch(/aria-label="Plain"/);
    });

    it("keeps the chosen segment's fill and its liseré: the control does not touch the selected rule", () => {
        expect(render(true)).toContain('aria-selected="true"');
        const sheet = css("controls.css");
        expect(sheet).toMatch(
            /\.df-seg-btn\[aria-selected="true"\]\s*\{[^}]*box-shadow: var\(--df-selected-line, none\)/
        );
    });

    it("drops the words when they do not fit the host's room (measured, #2699), or always when it is told to", () => {
        const sheet = css("controls.css");
        // No width of the kit's decides it: no container query, no constant (four French tab names need 375 px, a longer
        // language more). fit-seg.ts sets data-fit-icons, which the sheet reads.
        expect(sheet).not.toMatch(/@container \(max-width/);
        expect(sheet).toMatch(
            /\.df-seg\[data-compact="always"\] > \.df-seg-btn\[data-mark\] > \.df-seg-label,\s*\.df-seg\[data-compact\]\[data-fit-icons\] > \.df-seg-btn\[data-mark\] > \.df-seg-label\s*\{\s*display: none;/
        );
        expect(render("always")).toContain('data-compact="always"');
        expect(render(true)).toContain('data-compact=""');
        expect(render(true)).not.toContain("data-fit-icons");
    });
});

describe("FactRow (#2694)", () => {
    it("is a name, what it is for, its facts and relations, its state and its actions", () => {
        const html = renderToStaticMarkup(
            <FactRow
                title="Vitest"
                meta={<span data-testid="meta">front</span>}
                lead={<span data-testid="lead" />}
                description="Runs the frontend tests."
                facts={[{ icon: <svg data-testid="icon" />, text: "Usually 1 min 40", tip: "median of 3" }]}
                relations={<span data-testid="rel">after Lint</span>}
                status={<span data-testid="status">passed</span>}
                actions={<button type="button">Run</button>}
                data-testid="row"
            />
        );
        expect(html).toContain('class="df-fact-row"');
        expect(html).toContain('data-density="comfortable"');
        expect(html).toContain('<span class="df-fact-title">Vitest</span>');
        expect(html).toContain(
            '<div class="df-fact-desc" data-tip="Runs the frontend tests.">Runs the frontend tests.</div>'
        );
        expect(html).toContain('data-tip="median of 3"');
        expect(html).toContain('<span class="df-fact-relations"><span data-testid="rel">after Lint</span></span>');
        expect(html).toContain('<span class="df-fact-status"><span data-testid="status">passed</span></span>');
        expect(html).toContain('<span class="df-fact-actions"><button type="button">Run</button></span>');
        expect(html.indexOf("lead")).toBeLessThan(html.indexOf("df-fact-title"));
        expect(html.indexOf("df-fact-title")).toBeLessThan(html.indexOf('data-testid="meta"'));
    });

    it("keeps what it is for on one line that ends in an ellipsis, with the full text of a text in its tip", () => {
        const desc = /\.df-fact-desc\s*\{([^}]*)\}/.exec(css("suite-surfaces.css"))?.[1] ?? "";
        expect(desc).toContain("overflow: hidden");
        expect(desc).toContain("text-overflow: ellipsis");
        expect(desc).toContain("white-space: nowrap");
        const node = renderToStaticMarkup(<FactRow title="Build" description={<em>No description yet.</em>} />);
        expect(node).toContain('<div class="df-fact-desc"><em>No description yet.</em></div>');
        expect(css("fact-row.tsx")).not.toContain("the full text in the tip.");
    });

    it("draws only what it is given, and is compact for a long list", () => {
        const html = renderToStaticMarkup(<FactRow title="Gold" density="compact" />);
        expect(html).toContain('data-density="compact"');
        for (const part of ["df-fact-desc", "df-fact-facts", "df-fact-side", "df-fact-status"]) {
            expect(html, part).not.toContain(part);
        }
    });

    it("reads only the suite's slots: the text, its secondary and muted forms, the sizes and the weights", () => {
        const sheet = css("suite-surfaces.css");
        const from = sheet.indexOf(".df-fact-row {");
        const rules = sheet.slice(from, sheet.indexOf(".df-fact-actions"));
        expect(rules).toContain("var(--df-text)");
        expect(rules).toContain("var(--df-text-secondary)");
        expect(rules).toContain("var(--df-text-muted)");
        expect(rules).toContain("var(--df-weight-semibold)");
        expect(rules).not.toMatch(/--mt-|#[0-9a-fA-F]{3,8}\b|rgba?\(/);
    });
});
