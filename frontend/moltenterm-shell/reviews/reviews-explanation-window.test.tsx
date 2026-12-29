// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The window a click on a pull request's row opens (FR-REV-040), drawn on invented data: what it shows top to bottom (AC-2),
// the row's main action as its main button, run by the row's own code (AC-6), its two ways into the review (AC-5), what it
// says of a pull request that became ready or left the list (AC-8), and the words, the keys and the narrow window (AC-9).

import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("react-dom", async (importOriginal) => ({
    ...(await importOriginal<typeof import("react-dom")>()),
    createPortal: (node: React.ReactNode) => node,
}));

vi.mock("../review/review-validate-prefs", () => ({
    ValidateTechKey: "moltenterm:validatetech",
    useValidateTech: () => ({ open: false, setOpen: () => {} }),
}));

// Whether the explanations write themselves, as the Settings switch shows it: a test turns them off.
const Writing = vi.hoisted(() => ({ on: true }));
vi.mock("../review/use-explanations-on", () => ({ useExplanationsOn: () => Writing.on }));

const Reads = vi.hoisted(() => ({ facts: vi.fn() }));
vi.mock("../review/review-client", async (importOriginal) => ({
    ...(await importOriginal<typeof import("../review/review-client")>()),
    reviewExplainFacts: Reads.facts,
}));

import { globalStore } from "@/app/store/jotaiStore";
import { Provider } from "jotai";
import { readdirSync, readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { I18nModel } from "../i18n/i18n";
import { panelOf } from "../review/review-explanation-panel";
import { setExplanationSource } from "../review/review-explanation-source";
import { facts as kitFacts } from "../review/review-validate-kit";
import { openSheetExplanation } from "../review/review-validate-model";
import { ReviewsAnswers } from "./reviews-client";
import { ExplanationRow, ExplanationWindow } from "./reviews-explanation-window";
import { rebaseAskKey, type RebaseOutcome, type ReviewCheck, type ReviewPr, type ReviewsAnswer } from "./reviews-model";
import { SharedReviewsAnswersAtom } from "./reviews-state-atoms";
import { NoRowRun, reviewPrInfo, ReviewsExplainSheet, ReviewsModel, shownError, shownOutcome } from "./reviews-store";
import { ReviewRow } from "./reviews-view";

const Green: ReviewCheck[] = [
    { name: "Backend", state: "success" },
    { name: "Build", state: "success" },
];

function pr(number: number, extra: Partial<ReviewPr> = {}): ReviewPr {
    return {
        number,
        title: `PR ${number}`,
        url: `https://github.com/a/b/pull/${number}`,
        branch: `feature/${number}-x`,
        base: "develop",
        headoid: "a".repeat(40),
        createdat: "2026-10-10T10:00:00Z",
        updatedat: "2026-10-12T10:00:00Z",
        merge: "clean",
        ci: { state: "success", success: 2, failure: 0, pending: 0, checks: Green },
        report: { state: "present" },
        unpublished: 0,
        ticket: 414,
        tickettitle: "PDF logo",
        ...extra,
    };
}

const Failing = pr(5, {
    merge: "failing",
    ci: {
        state: "failure",
        success: 1,
        failure: 1,
        pending: 0,
        checks: [{ name: "Backend", state: "failure", runid: 3, jobid: 7 }, Green[1]],
    },
});
const Running = pr(8, {
    ci: {
        state: "pending",
        success: 1,
        failure: 0,
        pending: 1,
        checks: [{ name: "Backend", state: "pending" }, Green[1]],
    },
});
const Draft = pr(13, { draft: true });
const Ready = pr(12);
const Review = pr(7, { merge: "blocked", reviewdecision: "REVIEW_REQUIRED" });

function sheetOf(p: ReviewPr, host: Parameters<typeof openSheetExplanation>[1] = {}): ReviewsExplainSheet {
    I18nModel.getInstance().setLanguageSetting("en");
    Reads.facts.mockReset();
    Reads.facts.mockResolvedValue(kitFacts({ number: p.number, ticket: p.ticket }));
    const opened = openSheetExplanation(reviewPrInfo("/p", p, "a/b"), {
        panel: panelOf(p),
        assistedReview: async () => true,
        showFile: async () => {},
        openReview: async () => {},
        ...host,
    });
    globalStore.set(opened.model.validateAtom, (v) => ({
        ...v,
        facts: kitFacts({ number: p.number, ticket: p.ticket }),
    }));
    return { model: opened.model, dir: "/p", repo: "a/b", number: p.number, follow: opened.follow };
}

function rowOf(p: ReviewPr, over: Partial<ExplanationRow> = {}): ExplanationRow {
    return {
        pr: p,
        dir: "/p",
        repo: "a/b",
        rebaseAsk: null,
        onAskRebase: async () => null,
        onValidate: () => {},
        ...over,
    };
}

function windowHtml(
    p: ReviewPr | null,
    over: Partial<ExplanationRow> = {},
    gone: "merged" | "closed" = "closed",
    host = {}
) {
    const sheet = sheetOf(p ?? Ready, host);
    vi.stubGlobal("document", { body: {} });
    try {
        return renderToStaticMarkup(
            <Provider store={globalStore}>
                <ExplanationWindow
                    sheet={sheet}
                    row={p ? rowOf(p, over) : null}
                    gone={gone}
                    onClose={() => {}}
                    onLeave={() => {}}
                />
            </Provider>
        );
    } finally {
        vi.unstubAllGlobals();
    }
}

function rowHtml(p: ReviewPr): string {
    return renderToStaticMarkup(
        <Provider store={globalStore}>
            <ReviewRow
                pr={p}
                selected={false}
                marked={false}
                onSelect={() => {}}
                onOpen={() => {}}
                onValidate={() => {}}
                onAskRebase={async () => null}
                onInvestigate={async () => null}
                rebaseAsk={null}
                dir="/p"
                repo="a/b"
            />
        </Provider>
    );
}

const tag = (html: string, testId: string): string =>
    new RegExp(`<button[^>]*data-testid="${testId}"[^>]*>.*?</button>`).exec(html)?.[0] ?? "";

const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

const source = (file: string) => readFileSync(new URL(file, import.meta.url), "utf8");

describe("what the window shows, top to bottom (AC-2)", () => {
    const html = windowHtml(Failing);

    it("opens with the state of the row in full: its sentence, never cut", () => {
        expect(html).toContain('data-testid="explain-state"');
        const state = html.slice(
            html.indexOf('data-testid="explain-state"'),
            html.indexOf('data-testid="validate-place"')
        );
        expect(text(state)).toContain("CI failing: Backend");
        expect(state).not.toMatch(/truncate|line-clamp|text-ellipsis|whitespace-nowrap/);
        expect(state).toContain("break-words");
        expect(state).toContain('data-tone="broken"');
    });

    it("puts the place after the state, then the kind and the agent, the title, and the technical summary folded", () => {
        const at = (id: string) => html.indexOf(`data-testid="${id}"`);
        expect(at("explain-state")).toBeGreaterThan(-1);
        expect(at("explain-state")).toBeLessThan(at("validate-place"));
        expect(at("validate-place")).toBeLessThan(at("validate-kind"));
        expect(at("validate-kind")).toBeLessThan(at("validate-title"));
        expect(at("validate-title")).toBeLessThan(at("validate-tech-toggle"));
        expect(html).toContain('aria-expanded="false"');
        expect(html).not.toContain('id="validate-tech-body"');
    });

    it("has no stepper and nothing that merges", () => {
        expect(html).not.toMatch(/data-testid="validate-step-(merge|cleanup)"/);
        expect(html).not.toContain('data-testid="validate-stepper"');
        expect(html).not.toContain('data-testid="validate-go-merge"');
        expect(html).not.toContain('data-testid="validate-continue"');
        expect(html).toContain('data-role="review-explanation"');
    });

    it("shows the dominoes only while something runs on the pull request", () => {
        expect(html).not.toContain('data-testid="explain-working"');
        expect(windowHtml(Running)).toContain('data-testid="explain-working"');
    });

    it("tells the pull request in the window's title", () => {
        expect(html).toContain("PR #5");
    });
});

describe("the row's main action is the window's main button (AC-6)", () => {
    const cases: [string, ReviewPr][] = [
        ["a failed CI", Failing],
        ["a draft", Draft],
        ["a review that is required", Review],
        ["a pull request that is ready", Ready],
    ];

    it.each(cases)("%s: the same action and the same words as the row", (_name, p) => {
        const inRow = tag(rowHtml(p), "reviews-card-primary");
        const inWindow = tag(windowHtml(p), "explain-primary");
        expect(inRow).not.toBe("");
        expect(inWindow).not.toBe("");
        const action = (html: string) => /data-action="([^"]+)"/.exec(html)?.[1];
        const label = (html: string) => text(html).trim();
        expect(action(inWindow)).toBe(action(inRow));
        expect(label(inWindow)).toBe(label(inRow));
    });

    it("covers more than one action", () => {
        const ids = cases.map(([, p]) => /data-action="([^"]+)"/.exec(tag(windowHtml(p), "explain-primary"))?.[1]);
        expect(new Set(ids).size).toBeGreaterThan(2);
    });

    it("a row with no main action has none in the window", () => {
        expect(tag(rowHtml(Running), "reviews-card-primary")).toBe("");
        const html = windowHtml(Running);
        expect(html).not.toContain('data-testid="explain-primary"');
        expect(html).toContain('data-testid="explain-close"');
    });

    it("runs it through the row's own code, and writes no action of its own", () => {
        const window = source("./reviews-explanation-window.tsx");
        const own = /case "(resume|investigate|start-agent|relaunch|new-agent|assisted-review)"/;
        expect(window).toMatch(/useRowActions\(/);
        expect(window).toMatch(/RowActionLines/);
        expect(window).not.toMatch(own);
        const row = source("./reviews-card.tsx");
        expect(row).toMatch(/useRowActions\(/);
        expect(row).toMatch(/RowActionLines/);
        expect(row).not.toMatch(own);
        expect(source("./reviews-row-actions.tsx")).toMatch(own);
    });

    it("draws the confirmation, the outcome and the error of an action where the row draws them", () => {
        const lines = source("./reviews-row-actions.tsx");
        for (const id of [
            "reviews-card-confirm",
            "reviews-rebase-outcome",
            "reviews-card-error",
            "reviews-stale-line",
        ]) {
            expect(lines).toContain(`data-testid="${id}"`);
        }
        expect(source("./reviews-card.tsx")).not.toMatch(
            /data-testid="reviews-(card-confirm|rebase-outcome|card-error)"/
        );
    });
});

describe("the two ways into the review (AC-5)", () => {
    it("offers Assisted review and See the changes on the left of the footer", () => {
        const html = windowHtml(Failing);
        const buttons = html.slice(html.indexOf('data-testid="explain-buttons"'));
        expect(text(tag(buttons, "explain-assist"))).toContain("Assisted review");
        expect(text(tag(buttons, "explain-changes"))).toContain("See the changes");
        expect(buttons.indexOf("explain-assist")).toBeLessThan(buttons.indexOf("explain-changes"));
        expect(buttons.indexOf("explain-changes")).toBeLessThan(buttons.indexOf("explain-close"));
        expect(buttons.indexOf("explain-close")).toBeLessThan(buttons.indexOf("explain-primary"));
    });

    it("offers no Assisted review where the host has none", () => {
        const html = windowHtml(Failing, {}, "closed", { assistedReview: undefined });
        expect(html).not.toContain('data-testid="explain-assist"');
        expect(html).toContain('data-testid="explain-changes"');
    });
});

describe("a pull request that became ready, or left the list (AC-8)", () => {
    it("offers Validate once it is ready to merge", () => {
        const html = windowHtml(Ready);
        const button = tag(html, "explain-primary");
        expect(button).toContain('data-action="validate"');
        expect(text(button)).toContain("Validate");
    });

    it("says a pull request merged elsewhere is merged, and asks nothing more of it", () => {
        const html = windowHtml(null, {}, "merged");
        expect(html).toContain('data-gone="merged"');
        expect(text(html)).toContain("This pull request was merged");
        expect(html).not.toContain('data-testid="explain-primary"');
        expect(html).not.toContain('data-testid="explain-assist"');
        expect(html).not.toContain('data-testid="explain-state"');
        expect(html).toContain('data-testid="explain-close"');
        expect(html).toContain('data-testid="explain-changes"');
    });

    it("says a pull request closed elsewhere is not open any more", () => {
        const html = windowHtml(null, {}, "closed");
        expect(html).toContain('data-gone="closed"');
        expect(text(html)).toContain("This pull request is not open any more");
        expect(text(html)).not.toContain("was merged");
    });

    it("keeps its explanation on show when it left the list", () => {
        expect(windowHtml(null, {}, "merged")).toContain('data-testid="validate-title"');
    });
});

// FR-REV-039 AC-5, in this window as in Validate's step: the tips tell what is sent whatever the switch says, and where to
// turn the writing off only while it is on.
describe("the tips of the explanation tell where to turn the writing off only while it is on (AC-7)", () => {
    const Off = {
        en: "Settings \u203a Agents \u203a Code review",
        fr: "R\u00e9glages \u203a Agents \u203a Revue de code",
    };
    const Sent = { en: "the files that usually hold secrets", fr: "les fichiers qui en contiennent" };

    function tipsOf(lang: "en" | "fr", written: boolean) {
        setExplanationSource({ read: async () => null, ask: async () => null });
        const sheet = sheetOf(Failing);
        I18nModel.getInstance().setLanguageSetting(lang);
        const explanation = written
            ? {
                  state: "ready" as const,
                  lang,
                  title: "A title",
                  goal: "A goal",
                  done: "What was done",
                  head: "a".repeat(40),
              }
            : { state: "none" as const };
        globalStore.set(sheet.model.validateAtom, (v) => ({ ...v, explanation }));
        vi.stubGlobal("document", { body: {} });
        try {
            const html = renderToStaticMarkup(
                <Provider store={globalStore}>
                    <ExplanationWindow
                        sheet={sheet}
                        row={rowOf(Failing)}
                        gone="closed"
                        onClose={() => {}}
                        onLeave={() => {}}
                    />
                </Provider>
            );
            const tipOf = (testId: string) => {
                const open = new RegExp(`<[a-z]+[^>]*data-testid="${testId}"[^>]*>`).exec(html)?.[0] ?? "";
                return /data-tip="([^"]*)"/.exec(open)?.[1] ?? "";
            };
            return { byline: tipOf("validate-byline"), ask: tipOf("validate-explain-ask") };
        } finally {
            setExplanationSource(null);
            vi.unstubAllGlobals();
            I18nModel.getInstance().setLanguageSetting("en");
        }
    }

    it("tells it in the tip of the byline while the explanations are on, and not once they are off", () => {
        try {
            for (const lang of ["en", "fr"] as const) {
                for (const on of [true, false]) {
                    Writing.on = on;
                    const { byline } = tipsOf(lang, true);
                    expect(byline, `${lang} ${on}`).toContain(Sent[lang]);
                    expect(byline.includes(Off[lang]), `${lang} ${on}`).toBe(on);
                }
            }
        } finally {
            Writing.on = true;
        }
    });

    it("tells it in the tip of the button that asks for a text, under the same rule", () => {
        try {
            for (const lang of ["en", "fr"] as const) {
                for (const on of [true, false]) {
                    Writing.on = on;
                    const { ask } = tipsOf(lang, false);
                    expect(ask, `${lang} ${on}`).not.toBe("");
                    expect(ask.includes(Off[lang]), `${lang} ${on}`).toBe(on);
                }
            }
        } finally {
            Writing.on = true;
        }
    });

    it("reads the switch with the hook Validate's step reads it with", () => {
        expect(source("./reviews-explanation-window.tsx")).toMatch(/useExplanationsOn\(\)/);
        expect(source("./reviews-explanation-window.tsx")).toMatch(/explainOn,\n/);
    });
});

describe("words, keys and a narrow window (AC-9)", () => {
    it("says its words in French", () => {
        I18nModel.getInstance().setLanguageSetting("fr");
        try {
            const sheet = sheetOf(Failing);
            I18nModel.getInstance().setLanguageSetting("fr");
            vi.stubGlobal("document", { body: {} });
            const html = renderToStaticMarkup(
                <Provider store={globalStore}>
                    <ExplanationWindow
                        sheet={sheet}
                        row={rowOf(Failing)}
                        gone="closed"
                        onClose={() => {}}
                        onLeave={() => {}}
                    />
                </Provider>
            );
            vi.unstubAllGlobals();
            expect(text(tag(html, "explain-changes"))).toContain("Voir les changements");
            expect(text(tag(html, "explain-close"))).toContain("Fermer");
            expect(text(tag(html, "explain-assist"))).toContain("Revue assistée");
        } finally {
            I18nModel.getInstance().setLanguageSetting("en");
        }
    });

    it("lays its body out for a narrow window: a container that wraps its words and scrolls nowhere sideways", () => {
        const html = windowHtml(Failing);
        const body = html.slice(
            html.indexOf('data-testid="explain-window"') - 200,
            html.indexOf('data-testid="explain-window"')
        );
        expect(body).toContain("@container");
        expect(html).not.toMatch(/overflow-x-(scroll|auto)/);
        expect(html).toContain("flex-wrap");
    });

    it("keeps its footer buttons whole", () => {
        const html = windowHtml(Failing);
        for (const id of ["explain-assist", "explain-changes", "explain-close", "explain-primary"]) {
            expect(tag(html, id)).toContain("whitespace-nowrap");
        }
    });
});

// What the row and the window run and said is the state of the pull request, kept in the store: the second button of an action
// that runs is busy too, and what an action said outlives the window that ran it (AC-6, #3141 review).
describe("the row and its window share what runs and what was said", () => {
    const model = ReviewsModel.getInstance();
    const key = rebaseAskKey("/p", Failing.number);
    const until = (check: () => unknown) => vi.waitFor(check, { timeout: 30_000 });
    const failed: RebaseOutcome = { kind: "failed", text: { error: "the agent did not answer" } };
    const inRow = (p: ReviewPr) => tag(rowHtml(p), "reviews-card-primary");
    const inWindow = (p: ReviewPr) => tag(windowHtml(p), "explain-primary");

    afterEach(() => globalStore.set(model.rowRunsAtom, {}));

    it("is busy on the window's button while the row's runs, and on the row's while the window's runs", () => {
        const id = /data-action="([^"]+)"/.exec(inWindow(Failing))?.[1];
        expect(id).toBeTruthy();
        expect(inRow(Failing)).not.toContain("aria-busy");
        expect(inWindow(Failing)).not.toContain("aria-busy");
        globalStore.set(model.rowRunsAtom, { [key]: { ...NoRowRun, busy: id } });
        expect(inRow(Failing)).toContain('aria-busy="true"');
        expect(inWindow(Failing)).toContain('aria-busy="true"');
    });

    it("holds the busy of marking ready while it is sent, on the row and on the window", () => {
        expect(model.holdRowRun("/p", Draft.number, "mark-ready")).toBe(true);
        expect(model.holdRowRun("/p", Draft.number, "mark-ready")).toBe(false);
        expect(inRow(Draft)).toContain('aria-busy="true"');
        expect(inWindow(Draft)).toContain('aria-busy="true"');
        model.releaseRowRun("/p", Draft.number, "mark-ready");
        expect(inRow(Draft)).not.toContain("aria-busy");
        expect(inWindow(Draft)).not.toContain("aria-busy");
    });

    it("keeps what an ask answered on the row once the window closed, and shows it in the window too", () => {
        globalStore.set(model.rowRunsAtom, {
            [key]: { ...NoRowRun, outcome: failed, task: "rebase", head: Failing.headoid },
        });
        const row = rowHtml(Failing);
        expect(row).toContain('data-testid="reviews-rebase-outcome"');
        expect(text(row)).toContain("the agent did not answer");
        expect(text(windowHtml(Failing))).toContain("the agent did not answer");
    });

    it("forgets it once the head moved, except the line that says the state changed", () => {
        const moved = "b".repeat(40);
        expect(shownOutcome({ ...NoRowRun, outcome: failed, head: moved }, Failing.headoid)).toBeNull();
        expect(shownOutcome({ ...NoRowRun, outcome: failed, head: Failing.headoid }, Failing.headoid)).toBe(failed);
        const stale: RebaseOutcome = { ...failed, stale: true };
        expect(shownOutcome({ ...NoRowRun, outcome: stale, head: moved }, Failing.headoid)).toBe(stale);
        globalStore.set(model.rowRunsAtom, { [key]: { ...NoRowRun, outcome: failed, task: "rebase", head: moved } });
        expect(rowHtml(Failing)).not.toContain('data-testid="reviews-rebase-outcome"');
        expect(windowHtml(Failing)).not.toContain('data-testid="reviews-rebase-outcome"');
    });

    it("runs one ask at a time for a pull request, busy on both while it does, its answer and task kept", async () => {
        let finish: (o: RebaseOutcome) => void;
        const first = vi.fn(() => new Promise<RebaseOutcome>((resolve) => (finish = resolve)));
        const second = vi.fn(async () => null as RebaseOutcome);
        expect(model.runRowAsk("/p", Failing, "investigate", "investigate", first)).toBe(true);
        expect(model.rowBusy("/p", Failing.number)).toBe("investigate");
        expect(model.runRowAsk("/p", Failing, "investigate", "investigate", second)).toBe(false);
        expect(model.runRowPhrase("/p", Failing, "settle", async () => null)).toBe(false);
        expect(second).not.toHaveBeenCalled();
        expect(inRow(Failing)).toContain('aria-busy="true"');
        expect(inWindow(Failing)).toContain('aria-busy="true"');
        finish(failed);
        await until(() => expect(model.rowBusy("/p", Failing.number)).toBeNull());
        expect(model.rowRun(key)).toMatchObject({ outcome: failed, task: "investigate", head: Failing.headoid });
        expect(model.runRowAsk("/p", Failing, "investigate", "investigate", second)).toBe(true);
        await until(() => expect(second).toHaveBeenCalledTimes(1));
        await until(() => expect(model.rowBusy("/p", Failing.number)).toBeNull());
        expect(model.rowRun(key).outcome).toBeNull();
    });

    it("tells on the row what a plain action could not do, thrown or said", async () => {
        const said = { error: "the terminal was closed" };
        expect(model.runRowPhrase("/p", Failing, "open-work", async () => said)).toBe(true);
        await until(() => expect(model.rowBusy("/p", Failing.number)).toBeNull());
        expect(text(rowHtml(Failing))).toContain("the terminal was closed");
        expect(model.runRowPhrase("/p", Failing, "open-work", async () => null)).toBe(true);
        await until(() => expect(model.rowBusy("/p", Failing.number)).toBeNull());
        expect(rowHtml(Failing)).not.toContain('data-testid="reviews-card-error"');
        expect(
            model.runRowPhrase("/p", Failing, "open-work", async () => {
                throw new Error("rpc refused");
            })
        ).toBe(true);
        await until(() => expect(model.rowBusy("/p", Failing.number)).toBeNull());
        expect(text(rowHtml(Failing))).toContain("rpc refused");
    });

    it("forgets what a pull request that left the list said, unless it still runs", () => {
        const other = rebaseAskKey("/p", 77);
        const away = rebaseAskKey("/p", 78);
        const elsewhere = rebaseAskKey("/q", 78);
        globalStore.set(model.rowRunsAtom, {
            [key]: { ...NoRowRun, outcome: failed },
            [other]: { ...NoRowRun, outcome: failed },
            [away]: { ...NoRowRun, busy: "rebase" },
            [elsewhere]: { ...NoRowRun, outcome: failed },
        });
        model.forgetLeftRowRuns("/p", [Failing]);
        expect(Object.keys(globalStore.get(model.rowRunsAtom)).sort()).toEqual([key, away, elsewhere].sort());
    });

    it("forgets by the whole list of the project, never by the one a filter or a search leaves", () => {
        const view = source("./reviews-view.tsx");
        expect(view).toMatch(/model\.forgetLeftRowRuns\(dir, listedAll\);/);
        expect(view).not.toMatch(/model\.forgetLeftRowRuns\(dir, listed\);/);
    });

    it("keeps no copy of it in the row's code, nor in the window's", () => {
        const actions = source("./reviews-row-actions.tsx");
        expect(actions).not.toMatch(/\b(setBusy|setOutcome|setOutcomeTask|setError|setLastHead)\b/);
        expect(actions).toMatch(/useAtomValue\(model\.rowRunsAtom\)/);
        for (const file of ["./reviews-mark-ready.tsx", "./reviews-ci-actions.tsx"]) {
            const hook = source(file);
            expect(hook, file).toMatch(/model\.holdRowRun\(dir, number, RowRunId\)/);
            expect(hook, file).toMatch(/finally \{\s*if \(held\) \{\s*model\.releaseRowRun\(dir, number, RowRunId\)/);
        }
    });
});

describe("an action that leaves the window closes it first (AC-6, #3141 review)", () => {
    const model = ReviewsModel.getInstance();
    const until = (check: () => unknown) => vi.waitFor(check, { timeout: 30_000 });

    afterEach(() => globalStore.set(model.rowRunsAtom, {}));

    it("closes the window, then runs the action, and tells on the row, with no window, what it could not do", async () => {
        const order: string[] = [];
        const close = vi.fn(() => void order.push("close"));
        const go = vi.fn(async () => {
            order.push("run");
            return { error: "its terminal was closed" };
        });
        expect(model.leaveRow("/p", Failing, "open-work", close, go)).toBe(true);
        await until(() => expect(model.rowBusy("/p", Failing.number)).toBeNull());
        expect(order).toEqual(["close", "run"]);
        const row = rowHtml(Failing);
        expect(row).toContain('data-testid="reviews-card-error"');
        expect(text(row)).toContain("its terminal was closed");
    });

    it("leaves the window open, and runs nothing, while another action of the pull request runs", () => {
        const close = vi.fn();
        const go = vi.fn(async () => null as never);
        model.holdRowRun("/p", Failing.number, "rebase");
        expect(model.leaveRow("/p", Failing, "open-work", close, go)).toBe(false);
        expect(close).not.toHaveBeenCalled();
        expect(go).not.toHaveBeenCalled();
        model.releaseRowRun("/p", Failing.number, "rebase");
    });
});

describe("an action that only opens something runs whatever the pull request runs (AC-6, #3141 review)", () => {
    const model = ReviewsModel.getInstance();
    const until = (check: () => unknown) => vi.waitFor(check, { timeout: 30_000 });
    const idle = () => until(() => expect(model.openings.size).toBe(0));

    afterEach(() => globalStore.set(model.rowRunsAtom, {}));

    it("closes the window, then opens, though an ask of the pull request runs, and holds nothing of its busy state", async () => {
        const order: string[] = [];
        model.holdRowRun("/p", Failing.number, "investigate");
        const close = vi.fn(() => void order.push("close"));
        const go = vi.fn(async () => void order.push("open"));
        expect(model.openRow("/p", Failing, "github", close, go)).toBe(true);
        await idle();
        expect(order).toEqual(["close", "open"]);
        expect(model.rowBusy("/p", Failing.number)).toBe("investigate");
        model.releaseRowRun("/p", Failing.number, "investigate");
    });

    it("waits for nothing, and an ask can start while it is opening", async () => {
        let finish: () => void;
        const slow = vi.fn(() => new Promise<void>((resolve) => (finish = resolve)));
        expect(model.openRow("/p", Failing, "launch", vi.fn(), slow)).toBe(true);
        expect(model.rowBusy("/p", Failing.number)).toBeNull();
        const ask = vi.fn(async () => null as RebaseOutcome);
        expect(model.runRowAsk("/p", Failing, "rebase", "rebase", ask)).toBe(true);
        await until(() => expect(ask).toHaveBeenCalledTimes(1));
        await until(() => expect(model.rowBusy("/p", Failing.number)).toBeNull());
        finish();
        await idle();
    });

    it("refuses the same action twice at once, and runs it again once it ended", async () => {
        let finish: () => void;
        const close = vi.fn();
        const first = vi.fn(() => new Promise<void>((resolve) => (finish = resolve)));
        const second = vi.fn(async () => {});
        expect(model.openRow("/p", Failing, "github", close, first)).toBe(true);
        expect(model.openRow("/p", Failing, "github", close, second)).toBe(false);
        expect(model.openRow("/p", Ready, "github", close, second)).toBe(true);
        expect(model.openRow("/p", Failing, "launch", close, second)).toBe(true);
        await until(() => expect(second).toHaveBeenCalledTimes(2));
        expect(close).toHaveBeenCalledTimes(3);
        finish();
        await idle();
        expect(model.openRow("/p", Failing, "github", close, second)).toBe(true);
        await idle();
        expect(second).toHaveBeenCalledTimes(3);
    });

    it("tells on the row what it could not do, thrown or said, and says nothing when it went well", async () => {
        const close = vi.fn();
        model.openRow("/p", Failing, "go-to-pr", close, async () => {
            throw new Error("no such tab");
        });
        await idle();
        expect(text(rowHtml(Failing))).toContain("no such tab");
        model.openRow("/p", Failing, "github", close, async () => ({ error: "the page did not open" }));
        await idle();
        expect(text(rowHtml(Failing))).toContain("the page did not open");
        model.openRow("/p", Failing, "github", close, async () => true);
        await idle();
        expect(rowHtml(Failing)).not.toContain('data-testid="reviews-card-error"');
        expect(close).toHaveBeenCalledTimes(3);
    });
});

describe("what lands on a row is kept for the head it lands on (AC-6, #3141 review)", () => {
    const model = ReviewsModel.getInstance();
    const key = rebaseAskKey("/p", Failing.number);
    const until = (check: () => unknown) => vi.waitFor(check, { timeout: 30_000 });
    const moved = { ...Failing, headoid: "b".repeat(40) };
    const failed: RebaseOutcome = { kind: "failed", text: { error: "the agent did not answer" } };
    const said = { error: "the agent was gone" };
    const listed = (...prs: ReviewPr[]) =>
        ReviewsAnswers.getInstance().store({
            dir: "/p",
            state: "ok",
            ready: prs,
            drafts: [],
            ticketparts: [],
            partsread: true,
        } as ReviewsAnswer);

    afterEach(() => {
        globalStore.set(model.rowRunsAtom, {});
        globalStore.set(SharedReviewsAnswersAtom, {});
    });

    it("records the head when an ask answers, not the one it was asked on", async () => {
        listed(Failing);
        let finish: (o: RebaseOutcome) => void;
        model.runRowAsk(
            "/p",
            Failing,
            "investigate",
            "investigate",
            () => new Promise((resolve) => (finish = resolve))
        );
        listed(moved);
        finish(failed);
        await until(() => expect(model.rowBusy("/p", Failing.number)).toBeNull());
        expect(model.rowRun(key).head).toBe(moved.headoid);
        expect(rowHtml(moved)).toContain('data-testid="reviews-rebase-outcome"');
        expect(rowHtml(Failing)).not.toContain('data-testid="reviews-rebase-outcome"');
    });

    it("records the head of an error when it lands, and shows it only for that head", async () => {
        listed(Failing);
        let finish: (p: typeof said) => void;
        model.runRowPhrase("/p", Failing, "settle", () => new Promise((resolve) => (finish = resolve)));
        listed(moved);
        finish(said);
        await until(() => expect(model.rowBusy("/p", Failing.number)).toBeNull());
        expect(model.rowRun(key).errorHead).toBe(moved.headoid);
        expect(text(rowHtml(moved))).toContain("the agent was gone");
        expect(rowHtml(Failing)).not.toContain('data-testid="reviews-card-error"');
        expect(shownError(model.rowRun(key), moved.headoid)).toBe(said);
        expect(shownError(model.rowRun(key), Failing.headoid)).toBeNull();
    });

    it("forgets an error, as an outcome, once the head moved, and keeps what it did not say", () => {
        globalStore.set(model.rowRunsAtom, {
            [key]: { ...NoRowRun, outcome: failed, head: Failing.headoid, error: said, errorHead: Failing.headoid },
        });
        model.forgetMovedRowRun("/p", Failing.number, Failing.headoid);
        expect(model.rowRun(key)).toMatchObject({ outcome: failed, error: said });
        model.forgetMovedRowRun("/p", Failing.number, moved.headoid);
        expect(globalStore.get(model.rowRunsAtom)[key]).toBeUndefined();
    });

    it("forgets the errors of a project when its panel opens again, and nothing else", () => {
        const other = rebaseAskKey("/p", 77);
        const elsewhere = rebaseAskKey("/q", 5);
        globalStore.set(model.rowRunsAtom, {
            [key]: { ...NoRowRun, error: said, errorHead: Failing.headoid },
            [other]: { ...NoRowRun, busy: "rebase", outcome: failed, error: said },
            [elsewhere]: { ...NoRowRun, error: said },
        });
        model.clearRowErrors("/p");
        const kept = globalStore.get(model.rowRunsAtom);
        expect(kept[key]).toBeUndefined();
        expect(kept[other]).toMatchObject({ busy: "rebase", outcome: failed, error: null });
        expect(kept[elsewhere]?.error).toBe(said);
        expect(source("./reviews-view.tsx")).toMatch(/model\.clearRowErrors\(dir\);/);
        expect(source("./reviews-row-actions.tsx")).toMatch(/model\.forgetMovedRowRun\(dir, pr\.number, pr\.headoid\)/);
    });
});

// Scanned while the file is collected: a scan of the whole tree is not a test's to pay for on a loaded computer.
const ShellDir = new URL("../", import.meta.url);
const Importers = readdirSync(ShellDir, { recursive: true, encoding: "utf8" })
    .filter((f) => /\.(ts|tsx)$/.test(f) && !/\.test\.tsx?$/.test(f))
    .filter((f) =>
        /from "[^"]*reviews-explanation-window"|import\("[^"]*reviews-explanation-window"\)/.test(
            readFileSync(new URL(f, ShellDir), "utf8")
        )
    )
    .map((f) => f.replace(/\\/g, "/"));

describe("it loads on demand (AC-1)", () => {
    it("is imported by the list as a lazy chunk, and by nothing else", () => {
        expect(Importers).toEqual(["reviews/reviews-view.tsx"]);
        const view = source("./reviews-view.tsx");
        expect(view).toMatch(/lazy\(\(\) =>\s*import\("\.\/reviews-explanation-window"\)/);
        expect(view).not.toMatch(/^import .* from "\.\/reviews-explanation-window"/m);
    });
});
