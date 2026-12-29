// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The Resources block's "To tune" band (#2983, FR-MC-052, DS-MC-035): a tag on the block's line and a Tune tool when something
// is to tune, the band between the meters and the heavy work, flat compact rows answered the way the CI/CD panel answers them,
// and a line that opens the CI/CD panel on the placements, which are the project's and apply nothing from here. The words of
// the proposals are the engine's, tested with the block of the panel (mission/ci-tune-block.test.tsx).

import { atom } from "jotai";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { I18nModel } from "../i18n/i18n";
import type { TuneProposal, TuneResult, TuneSettled } from "../mission/ci-tune-model";
import type { CiTuneState } from "../mission/ci-tune-state";
import { ResourcesBody, ResourcesSection } from "./companion-resources";
import { busyReading, ResourcesStates } from "./companion-resources-fixture";
import { resourcesBlock } from "./companion-resources-model";
import { TuneBand } from "./companion-tune";

// The agents' states the app keeps come over the event bus, which a test has none of: the block is given its states.
vi.mock("../agent-state-store", () => ({
    AgentStates: { getInstance: () => ({ dataAtom: atom({ states: {}, versions: {} }) }) },
}));

const Now = 1_760_000_000_000;

const slots: TuneProposal = {
    id: "slots",
    band: "budget",
    kind: "slots",
    title: "Lower the heavy-work slots to 1",
    titletext: { code: "resources.tune.title.slots", vars: { slots: "1" } },
    why: "memory was under pressure in 16 of the last 20 runs (80 %).",
    whytext: {
        code: "resources.tune.why.slotsSide",
        vars: { pressured: "16", runs: "20", percent: "80", side: "12" },
    },
    gain: "12 of those 16 runs had two or more heavy runs side by side: with at most 1 at a time, fewer can.",
    gaintext: { code: "resources.tune.gain.slots", vars: { side: "12", pressured: "16", slots: "1" } },
    cost: "a second run waits for the first: 12 of the last 20 runs had two side by side.",
    costtext: { code: "resources.tune.cost.slots", vars: { overlap: "12", runs: "20" } },
    setting: "slots",
    before: 2,
    after: 1,
    figures: "slots:2:1",
};

const devtools: TuneProposal = {
    id: "devtools",
    band: "system",
    kind: "devtools",
    title: "List MoltenTerm and your terminal as developer tools",
    titletext: { code: "resources.tune.title.devTools" },
    why: "the system's malware check was among the 10 heaviest processes in 14 of the last 20 heavy runs.",
    whytext: { code: "resources.tune.why.devTools", vars: { found: "14", runs: "20" } },
    gain: "the check stops scanning each program a test run starts.",
    gaintext: { code: "resources.tune.gain.devTools" },
    cost: "programs started by MoltenTerm and by your terminal are no longer checked by the system for malware.",
    costtext: { code: "resources.tune.cost.devTools" },
    pane: "devtools",
    figures: "devtools:14",
};

const place = (name: string): TuneProposal => ({
    id: `place:${name}`,
    band: "placement",
    kind: "place",
    title: `Move ${name} to GitHub`,
    why: "the repository is public.",
    gain: "about 9 min less per run on this computer.",
    job: name,
    from: "local",
    to: "remote",
    figures: `place:${name}:1`,
});

const applied: TuneSettled = {
    id: "cores",
    band: "budget",
    kind: "cores",
    state: "applied",
    at: Now - 2 * 60_000,
    title: "Keep 3 cores for you instead of 2",
    note: "Cores kept for you set to 3.",
    undo: true,
};

function reading(partial: Partial<TuneResult> = {}): TuneResult {
    return {
        dir: "/p",
        at: Now,
        read: {
            runs: 20,
            days: 7,
            runners: [],
            runnersknown: true,
            slots: 2,
            agents: 6,
            keptcores: 2,
            keptmem: 0,
            agentmem: 0,
            agentmemfrom: "",
        },
        proposals: [slots, devtools, place("gotest"), place("vitest")],
        settled: [],
        nothing: false,
        ...partial,
    };
}

const stateOf = (result: TuneResult): CiTuneState => ({
    result,
    error: null,
    reading: false,
    read: () => {},
    set: () => {},
});

const text = (markup: string) =>
    markup
        .replace(/<[^>]+>/g, " ")
        .replace(/&#x27;/g, "'")
        .replace(/\s+/g, " ")
        .trim();

const section = (tune?: TuneResult, open = false) =>
    renderToStaticMarkup(
        <ResourcesSection
            workspaceId="ws1"
            fixture={busyReading(Now)}
            states={ResourcesStates}
            dir="/p"
            tune={tune}
            tuneOpen={open}
        />
    );

function inLanguage<T>(language: string, run: () => T): T {
    const i18n = I18nModel.getInstance();
    try {
        i18n.setLanguageSetting(language);
        return run();
    } finally {
        i18n.setLanguageSetting("");
    }
}

describe("the block's line, with something to tune", () => {
    const html = section(reading());

    it("tags the block with how many proposals are open, in the warning tone", () => {
        expect(html).toContain(
            '<span data-testid="companion-resources-tune-tag" class="df-tag" data-tone="warning">4 to tune</span>'
        );
    });

    it("has a Tune tool before the Processes and the settings, named and tipped, closed until it is pressed", () => {
        expect(html).toContain('data-testid="companion-resources-tune"');
        expect(html).toContain('aria-label="Tune"');
        expect(html).toMatch(/data-tip="What could be tuned on this computer/);
        expect(html).toMatch(
            /aria-pressed="false"[^>]*data-testid="companion-resources-tune"|data-testid="companion-resources-tune"[^>]*aria-pressed="false"/
        );
        expect(html.indexOf('companion-resources-tune"')).toBeLessThan(html.indexOf("companion-resources-processes"));
        expect(html.match(/class="df-bar-btn mt-cb-tool"/g)).toHaveLength(3);
    });

    it("draws no band while the tool is closed: the block is the Resources block as it was", () => {
        expect(html).not.toContain('data-testid="companion-tune-band"');
    });
});

describe("the block's line, with nothing to tune", () => {
    it("has no tag and no Tune tool when there is nothing, and when no folder is known", () => {
        for (const html of [section(reading({ proposals: [], nothing: true })), section()]) {
            expect(html).not.toContain("companion-resources-tune");
            expect(html.match(/class="df-bar-btn mt-cb-tool"/g)).toHaveLength(2);
        }
    });

    it("keeps the tool, and no tag, while an answer is still listed to undo", () => {
        const html = section(reading({ proposals: [], settled: [applied] }));
        expect(html).toContain('data-testid="companion-resources-tune"');
        expect(html).not.toContain('data-testid="companion-resources-tune-tag"');
    });

    it("asks nothing of the tune for another folder than the one it was read for", () => {
        const html = renderToStaticMarkup(
            <ResourcesSection
                workspaceId="ws1"
                fixture={busyReading(Now)}
                states={ResourcesStates}
                dir="/other"
                tune={reading()}
            />
        );
        expect(html).not.toContain("companion-resources-tune");
    });
});

describe("the To tune band", () => {
    const band = renderToStaticMarkup(<TuneBand state={stateOf(reading())} dir="/p" blockId="b" />);
    const words = text(band);

    it("is a band of the suite with the number of proposals open, and flat rows under it", () => {
        expect(band).toContain('data-testid="companion-tune-band"');
        expect(band).toMatch(/data-form="band"/);
        expect(words).toContain("To tune · 4");
        expect(band).toContain("df-block-rows");
    });

    it("lists the budget and the system's proposals as compact rows, each reason on its own labelled line", () => {
        expect(words).toContain("Lower the heavy-work slots to 1");
        expect(words).toContain("List MoltenTerm and your terminal as developer tools");
        expect(band.match(/data-testid="tune-why"/g)).toHaveLength(2);
        expect(band.match(/data-testid="tune-gain"/g)).toHaveLength(2);
        expect(band.match(/data-testid="tune-cost"/g)).toHaveLength(2);
        expect(band).toContain('data-testid="tune-apply-slots"');
        expect(band).toContain('data-testid="tune-open-devtools"');
        expect(band).not.toContain('data-testid="tune-apply-devtools"');
    });

    it("counts the placements in one line that opens the CI/CD panel, and applies none from here", () => {
        expect(words).toContain("2 placements to tune in this project");
        expect(words).toContain("Open in CI/CD");
        expect(band).toContain('data-testid="companion-tune-open"');
        expect(band).not.toContain("tune-apply-place");
        expect(band).not.toContain("Move gotest to GitHub");
    });

    it("says a single placement in the singular", () => {
        const one = renderToStaticMarkup(
            <TuneBand state={stateOf(reading({ proposals: [place("gotest")] }))} dir="/p" blockId="b" />
        );
        expect(text(one)).toContain("1 placement to tune in this project");
    });

    it("keeps an answer listed with its Undo, and draws nothing when nothing is open or answered", () => {
        const answered = renderToStaticMarkup(
            <TuneBand state={stateOf(reading({ proposals: [], settled: [applied] }))} dir="/p" blockId="b" />
        );
        expect(answered).toContain('data-testid="tune-undo-cores"');
        expect(text(answered)).not.toContain("To tune ·");
        const none = renderToStaticMarkup(
            <TuneBand state={stateOf(reading({ proposals: [], nothing: true }))} dir="/p" blockId="b" />
        );
        expect(none).toBe("");
        expect(renderToStaticMarkup(<TuneBand state={stateOf(null)} dir="/p" blockId="b" />)).toBe("");
    });

    it("is worded in French", () => {
        const fr = inLanguage("fr", () =>
            text(renderToStaticMarkup(<TuneBand state={stateOf(reading())} dir="/p" blockId="b" />))
        );
        expect(fr).toContain("À régler");
        expect(fr).toContain("2 placements à régler dans ce projet");
        expect(fr).toContain("Ouvrir dans CI/CD");
    });
});

describe("the band in the block's body", () => {
    it("stands between the meters it answers and the heavy work", () => {
        const block = resourcesBlock(busyReading(Now), {
            locale: "en",
            now: Now,
            narrow: false,
            workspaceId: "ws1",
            elsewhere: new Set(),
        });
        const html = renderToStaticMarkup(
            <ResourcesBody block={block} tune={<TuneBand state={stateOf(reading())} dir="/p" blockId="b" />} />
        );
        const meters = html.lastIndexOf("companion-resources-meter-");
        const tune = html.indexOf("companion-tune-band");
        const heavy = html.indexOf(block.heavy.title);
        expect(meters).toBeGreaterThan(-1);
        expect(tune).toBeGreaterThan(meters);
        expect(heavy).toBeGreaterThan(tune);
    });
});
