// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The Tune block of the Jobs tab (#2983, FR-MC-052, DS-MC-035): the states of the validated mockup (three bands, a row with its
// reason, its gain and its cost, the confirmation in its row, a refused placement, an applied and a dismissed proposal,
// nothing to tune, too few runs, a reading under way, runs that cannot be read) and the rules that hold on all of them:
// nothing is applied by the row's first button, a system setting is only opened, and the one orange button is the confirmation.
// The pixels are proven on the preview server (cicd-tune); these read the markup, which is what a later change breaks first.

import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { I18nModel } from "../i18n/i18n";
import { serverText } from "../i18n/server-text";
import { ProposalRow, SettledRow, TuneBlock, type TuneActions } from "./ci-tune-block";
import type { TuneProposal, TuneResult, TuneSettled } from "./ci-tune-model";
import type { CiTuneState } from "./ci-tune-state";

const Now = new Date(2026, 11, 20, 14, 30, 0).getTime();

const place: TuneProposal = {
    id: "place:gotest",
    band: "placement",
    kind: "place",
    title: "Move gotest to GitHub",
    titletext: { code: "resources.tune.title.placeRemote", vars: { job: "Go tests" } },
    why: "the repository is public, so GitHub runs it at no cost; Go tests took 9 min a run (last 20 runs).",
    whytext: {
        code: "resources.tune.why.placePublic",
        vars: { job: "Go tests", duration: "9", runs: "20" },
    },
    gain: "about 9 min less per run on this computer.",
    gaintext: { code: "resources.tune.gain.freed", vars: { minutes: "9" } },
    key: "-9 min a run",
    keytext: { code: "resources.tune.key.freed", vars: { minutes: "9" } },
    job: "gotest",
    from: "local",
    to: "remote",
    figures: "place:gotest:1",
};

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
    key: "80 % of runs under pressure",
    keytext: { code: "resources.tune.key.pressure", vars: { percent: "80" } },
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
    gain: "the check stops scanning each program a test run starts; the gain is not measured, only how often the check ran.",
    gaintext: { code: "resources.tune.gain.devTools" },
    cost: "programs started by MoltenTerm and by your terminal are no longer checked by the system for malware: a harmful program they start would not be caught.",
    costtext: { code: "resources.tune.cost.devTools" },
    pane: "devtools",
    figures: "devtools:14",
};

const applied: TuneSettled = {
    id: "cores",
    band: "budget",
    kind: "cores",
    state: "applied",
    at: Now - 2 * 60_000,
    title: "Keep 3 cores for you instead of 2",
    titletext: { code: "resources.tune.title.cores", vars: { cores: "3", before: "2" } },
    note: "Cores kept for you set to 3.",
    notetext: { code: "resources.tune.note.cores", vars: { value: "3" } },
    undo: true,
};

const dismissed: TuneSettled = {
    id: "indexing",
    band: "system",
    kind: "indexing",
    state: "dismissed",
    at: Now - 60_000,
    title: "Keep the worktrees out of search indexing",
    undo: false,
};

function reading(partial: Partial<TuneResult> = {}): TuneResult {
    return {
        dir: "/p",
        at: Now,
        read: {
            runs: 20,
            days: 7,
            visibility: "public",
            runners: [{ label: "vps-atelier", state: "online" }],
            runnersknown: true,
            slots: 2,
            agents: 6,
            keptcores: 2,
            keptmem: 0,
            agentmem: 0,
            agentmemfrom: "",
        },
        proposals: [place, slots, devtools],
        settled: [],
        nothing: false,
        ...partial,
    };
}

function stateOf(result: TuneResult, extra: Partial<CiTuneState> = {}): CiTuneState {
    return { result, error: null, reading: false, read: () => {}, set: () => {}, ...extra };
}

function render(state: CiTuneState): string {
    return renderToStaticMarkup(<TuneBlock state={state} dir="/p" blockId="b" now={Now} onClose={() => {}} />);
}

function text(markup: string): string {
    return markup
        .replace(/<[^>]+>/g, " ")
        .replace(/&#x27;/g, "'")
        .replace(/&amp;/g, "&")
        .replace(/&quot;/g, '"')
        .replace(/\s+/g, " ")
        .trim();
}

const idle: TuneActions = {
    confirming: null,
    applying: null,
    opened: new Set(),
    failure: null,
    confirm: () => {},
    cancel: () => {},
    apply: () => {},
    settle: () => {},
    undo: () => {},
    open: () => {},
    openFile: () => {},
};

function inLanguage<T>(language: string, run: () => T): T {
    const i18n = I18nModel.getInstance();
    try {
        i18n.setLanguageSetting(language);
        return run();
    } finally {
        i18n.setLanguageSetting("");
    }
}

describe("the Tune block with proposals in three bands", () => {
    const markup = render(stateOf(reading()));
    const words = text(markup);

    it("is the suite's block named Tune, with the number of open proposals", () => {
        expect(markup).toContain('data-testid="ci-tune"');
        expect(words).toContain("Tune");
        expect(markup).toContain("df-icon-tile");
    });

    it("says what was read in one line: the runs, the repository, the machines and this computer's budget", () => {
        expect(words).toContain("Read over the last 20 runs (");
        expect(words).toContain("repository public");
        expect(words).toContain("1 runner of its own (vps-atelier, online)");
        expect(words).toContain("this computer: 2 heavy-work slots, 6 agents at most");
    });

    it("has the three bands, in order, each headed by the suite's band header with its count", () => {
        const bands = [...markup.matchAll(/data-testid="tune-band-([a-z]+)"/g)].map((m) => m[1]);
        expect(bands).toEqual(["placement", "budget", "system"]);
        expect(markup.match(/class="df-group-header[^"]*"[^>]*data-form="band"/g)).toHaveLength(3);
        expect(words).toContain("Where the jobs run");
        expect(words).toContain("This computer's budget");
        expect(words).toContain("This computer's settings");
        expect(words).toContain("MoltenTerm opens them; you change them");
    });

    it("gives each row its reason, its gain and its cost, in the interface's words", () => {
        expect(words).toContain("Move Go tests to GitHub");
        expect(words).toContain(
            "Why: the repository is public, so GitHub runs it at no cost; Go tests took 9 min a run"
        );
        expect(words).toContain("Gain: about 9 min less per run on this computer.");
        expect(words).toContain("Cost: a second run waits for the first: 12 of the last 20 runs had two side by side.");
        expect(words).toContain("Lower the heavy-work slots to 1");
        expect(words).toContain("-9 min a run");
        expect(words).toContain("80 % of runs under pressure");
    });

    it("shows where a job goes: its place now, an arrow and its place after", () => {
        expect(words).toContain("This computer → GitHub");
    });

    it("offers Apply… and Not now on a placement and a budget, applies nothing and confirms nothing yet", () => {
        for (const id of ["place-gotest", "slots"]) {
            expect(markup).toContain(`data-testid="tune-apply-${id}"`);
            expect(markup).toContain(`data-testid="tune-dismiss-${id}"`);
        }
        expect(words).toContain("Apply…");
        expect(words).toContain("Not now");
        expect(markup).not.toContain('data-testid="tune-confirm"');
        expect(markup).not.toContain("tune-confirm-");
    });

    it("only opens a system setting, never applies it: Open the settings and Dismiss, no Apply", () => {
        expect(markup).toContain('data-testid="tune-open-devtools"');
        expect(markup).toContain('data-testid="tune-dismiss-devtools"');
        expect(markup).not.toContain('data-testid="tune-apply-devtools"');
        expect(words).toContain("Open the settings");
        expect(markup).not.toContain('data-testid="tune-done-devtools"');
    });

    it("draws no orange button until a confirmation is open", () => {
        expect(markup).not.toContain("molten-btn-wave");
    });

    it("has a read-again tool and a close tool in its bar", () => {
        expect(markup).toContain('data-testid="tune-read-again"');
        expect(markup).toContain('data-testid="tune-close"');
    });
});

describe("a proposal being confirmed", () => {
    const confirming: TuneActions = { ...idle, confirming: "slots" };

    it("asks in its own row, names what changes and says Undo puts it back", () => {
        const words = text(renderToStaticMarkup(<ProposalRow p={slots} act={confirming} />));
        expect(words).toContain("Set the heavy-work slots to 1 in the resources settings?");
        expect(words).toContain("Undo puts it back.");
        expect(words).toContain("Cancel");
        expect(words).toContain("Apply");
    });

    it("hides the row's own Apply… while it is open, so that the confirmation is the only way on, and orange", () => {
        const markup = renderToStaticMarkup(<ProposalRow p={slots} act={confirming} />);
        expect(markup.match(/molten-btn-wave/g)).toHaveLength(1);
        expect(markup).toContain('data-testid="tune-confirm-slots"');
        expect(markup).toContain('data-testid="tune-confirm"');
        expect(markup).toContain('data-testid="tune-cancel"');
        expect(markup).not.toContain('data-testid="tune-apply-slots"');
    });

    it("names the file and the placement a placement writes, and that the next run asks to trust again", () => {
        const words = text(renderToStaticMarkup(<ProposalRow p={place} act={{ ...idle, confirming: place.id }} />));
        expect(words).toContain('Set "placement": "remote" for gotest in .molten/project.json?');
        expect(words).toContain("The next run asks you to trust its commands again");
    });

    it("says it is applying while the call is under way and holds both buttons", () => {
        const markup = renderToStaticMarkup(<ProposalRow p={slots} act={{ ...confirming, applying: "slots" }} />);
        expect(text(markup)).toContain("Applying…");
        expect(markup.match(/disabled=""/g)).toHaveLength(2);
    });

    it("writes automatic back for the agents' number", () => {
        const agents: TuneProposal = { ...slots, id: "agents", kind: "agents", before: 6, after: 0 };
        const words = text(renderToStaticMarkup(<ProposalRow p={agents} act={{ ...idle, confirming: "agents" }} />));
        expect(words).toContain("Take away the number of agents you set");
    });
});

describe("a refused apply", () => {
    it("says why in the row, and a refused placement offers to open the file", () => {
        const failure = { id: place.id, error: "The pipeline file changed since it was read.", place: true };
        const markup = renderToStaticMarkup(<ProposalRow p={place} act={{ ...idle, failure }} />);
        expect(markup).toContain('data-testid="tune-failed-place-gotest"');
        expect(text(markup)).toContain("The pipeline file changed since it was read.");
        expect(markup).toContain('data-testid="tune-open-file"');
        expect(text(markup)).toContain("Open the file");
    });

    it("offers no file for a budget that failed", () => {
        const failure = { id: "slots", error: "Not written.", place: false };
        const markup = renderToStaticMarkup(<ProposalRow p={slots} act={{ ...idle, failure }} />);
        expect(markup).toContain('data-testid="tune-failed-slots"');
        expect(markup).not.toContain('data-testid="tune-open-file"');
    });
});

describe("a refused Undo", () => {
    const refusal = "This was changed since it was applied: nothing was put back, so your own choice stands.";

    it("says why under the applied row, which keeps its Undo", () => {
        const failure = { id: applied.id, error: refusal, place: false };
        const markup = renderToStaticMarkup(<SettledRow s={applied} now={Now} act={{ ...idle, failure }} />);
        expect(markup).toContain('data-testid="tune-failed-cores"');
        expect(text(markup)).toContain(refusal);
        expect(markup).toContain('data-testid="tune-undo-cores"');
        expect(markup).not.toContain('data-testid="tune-open-file"');
    });

    it("offers the file of a placement whose Undo was refused, in the block and in the companion's compact row alike", () => {
        const placed: TuneSettled = {
            ...applied,
            id: "place:gotest",
            band: "placement",
            kind: "place",
            job: "gotest",
            to: "remote",
        };
        const failure = { id: placed.id, error: refusal, place: true };
        for (const compact of [false, true]) {
            const markup = renderToStaticMarkup(
                <SettledRow s={placed} now={Now} act={{ ...idle, failure }} compact={compact} />
            );
            expect(markup).toContain('data-testid="tune-failed-place-gotest"');
            expect(markup).toContain('data-testid="tune-open-file"');
        }
    });

    it("says nothing under the rows it is not about", () => {
        const failure = { id: "another", error: refusal, place: false };
        const markup = renderToStaticMarkup(<SettledRow s={applied} now={Now} act={{ ...idle, failure }} />);
        expect(markup).not.toContain("tune-failed-");
    });

    it("has the server's refusal in both languages, under its own code", () => {
        const moved = { code: "resources.tune.undoMoved" };
        expect(serverText(moved, "")).toBe(refusal);
        const french = inLanguage("fr", () => serverText(moved, ""));
        expect(french).toContain("rien n'a été remis en place");
        expect(french).toContain("application\u00a0:");
    });
});

describe("the line that says what was read", () => {
    const runners = [
        { label: "vps-atelier", state: "online" },
        { label: "build-2", state: "busy" },
        { label: "old-box", state: "offline" },
        { label: "mystery", state: "somethingelse" },
    ];
    const withRunners = reading({ proposals: [], nothing: true, read: { ...reading().read, runners } });

    it("words each machine's state in English", () => {
        const words = text(render(stateOf(withRunners)));
        expect(words).toContain(
            "4 runners of its own (vps-atelier, online; build-2, busy; old-box, offline; mystery, state unknown)"
        );
    });

    it("words each machine's state in French, never the English word GitHub gave", () => {
        const markup = inLanguage("fr", () => render(stateOf(withRunners)));
        expect(text(markup)).toContain(
            "4 runners à lui (vps-atelier, en ligne ; build-2, occupé ; old-box, hors ligne ; mystery, état inconnu)"
        );
        expect(markup).toContain("en ligne\u00a0; build-2");
        expect(text(markup)).not.toMatch(/\b(online|offline|busy)\b/);
    });

    it("keeps one machine's line free of a separator", () => {
        const one = reading({ proposals: [], nothing: true, read: { ...reading().read, runners: [runners[0]] } });
        expect(text(render(stateOf(one)))).toContain("1 runner of its own (vps-atelier, online)");
    });
});

describe("a system setting", () => {
    it("says it cannot tell when the setting is done once the pane was opened, and offers It is done", () => {
        const markup = renderToStaticMarkup(
            <ProposalRow p={devtools} act={{ ...idle, opened: new Set([devtools.id]) }} />
        );
        const words = text(markup);
        expect(words).toContain("Open again");
        expect(words).toContain("It is done");
        expect(markup).toContain('data-testid="tune-done-devtools"');
        expect(markup).toContain('data-testid="tune-system-note"');
    });

    it("offers no It is done before the pane was opened", () => {
        const markup = renderToStaticMarkup(<ProposalRow p={devtools} act={idle} />);
        expect(markup).not.toContain('data-testid="tune-done-devtools"');
        expect(markup).not.toContain('data-testid="tune-system-note"');
    });
});

describe("the answers the block keeps listed", () => {
    const answered = render(stateOf(reading({ proposals: [place], settled: [applied, dismissed] })));
    const words = text(answered);

    it("lists an applied proposal with its note, its age and its Undo", () => {
        expect(answered).toContain('data-testid="tune-settled-cores"');
        expect(words).toContain("Keep 3 cores for you instead of 2");
        expect(words).toContain("Cores kept for you set to 3.");
        expect(words).toContain("applied 2 min ago");
        expect(answered).toContain('data-testid="tune-undo-cores"');
    });

    it("lists a dismissed proposal as not now, with no Undo, and says it is not proposed again", () => {
        expect(answered).toContain('data-testid="tune-settled-indexing"');
        expect(words).toContain("not now");
        expect(words).toContain("Not proposed again.");
        expect(answered).not.toContain('data-testid="tune-undo-indexing"');
    });

    it("keeps an answer in its own band, which still shows when its proposals are all answered", () => {
        expect(answered.match(/data-testid="tune-band-[a-z]+"/g)).toHaveLength(3);
        const row = renderToStaticMarkup(<SettledRow s={{ ...applied, state: "done" }} now={Now} act={idle} />);
        expect(text(row)).toContain("done");
        expect(text(row)).toContain("You said it is done: it is not proposed again.");
    });
});

describe("a block with nothing to propose", () => {
    it("says so in one line when the placements and the budget fit the runs", () => {
        const markup = render(stateOf(reading({ proposals: [], nothing: true })));
        expect(markup).toContain('data-testid="tune-nothing"');
        expect(text(markup)).toContain("Nothing to tune: the placements and the budget fit the last 20 runs.");
        expect(markup).not.toContain("tune-band-");
    });

    it("says there are too few runs, and how many a proposal needs, rather than that all is well", () => {
        const base = reading().read;
        const markup = render(stateOf(reading({ proposals: [], nothing: true, read: { ...base, runs: 3 } })));
        const words = text(markup);
        expect(words).toContain("Too few runs to tell: a proposal needs at least 5 runs, and 3 are kept.");
        expect(words).not.toContain("Nothing to tune");
    });

    it("says the runs could not be read and proposes nothing", () => {
        const markup = render(stateOf(reading({ proposals: [], unreadable: true })));
        expect(markup).toContain('data-testid="tune-unreadable"');
        expect(text(markup)).toContain("The runs could not be read");
        expect(markup).not.toContain('data-testid="tune-nothing"');
    });
});

describe("a block that has no reading yet", () => {
    it("says it reads while the first answer is awaited", () => {
        const markup = render(stateOf(null, { reading: true }));
        expect(markup).toContain('data-testid="tune-reading"');
        expect(text(markup)).toContain("Reading the last runs, the repository and this computer…");
    });

    it("says why when the read failed, and does not pretend to read", () => {
        const markup = render(stateOf(null, { error: "the backend is not there" }));
        expect(markup).toContain('data-testid="tune-error"');
        expect(text(markup)).toContain("The tune could not be read: the backend is not there");
        expect(markup).not.toContain('data-testid="tune-reading"');
    });
});

describe("the block in French", () => {
    it("words its own texts and the engine's by code, with the French band names", () => {
        const words = inLanguage("fr", () => text(render(stateOf(reading()))));
        expect(words).toContain("Où tournent les jobs");
        expect(words).toContain("Budget de cet ordinateur");
        expect(words).toContain("Réglages de cet ordinateur");
        expect(words).toContain("Appliquer…");
        expect(words).toContain("Pas maintenant");
        expect(words).toContain("Ouvrir les réglages");
    });
});
