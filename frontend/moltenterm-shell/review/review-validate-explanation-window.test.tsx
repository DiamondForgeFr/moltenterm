// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// FR-REV-039: the states of the explanation in the Validate window, in the words of both locales, and the rule that
// nothing waits for it: Continue, Merge and Assisted review stay available in every one. The window is the product's own
// (ValidateSheet) over invented data; no agent is asked and no wavesrv answers.

import { describe, expect, it, vi } from "vitest";

vi.mock("react-dom", async (importOriginal) => ({
    ...(await importOriginal<typeof import("react-dom")>()),
    createPortal: (node: React.ReactNode) => node,
}));

vi.mock("./review-client", async (importOriginal) => ({
    ...(await importOriginal<typeof import("./review-client")>()),
    reviewMerge: vi.fn(),
    reviewMergePlan: vi.fn(),
    reviewExplainFacts: vi.fn(),
}));

vi.mock("./review-validate-prefs", () => ({
    ValidateTechKey: "moltenterm:validatetech",
    useValidateTech: () => ({ open: false, setOpen: () => {} }),
}));

// Whether the explanations write themselves, as the Settings switch shows it: a test turns them off.
const Writing = vi.hoisted(() => ({ on: true }));
vi.mock("./use-explanations-on", () => ({ useExplanationsOn: () => Writing.on }));

import { globalStore } from "@/app/store/jotaiStore";
import { atom, PrimitiveAtom, Provider } from "jotai";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { I18nModel } from "../i18n/i18n";
import type { ReviewMergePlan, ReviewPrInfo, ReviewState } from "./review-client";
import type { ExplainFacts } from "./review-explain-facts";
import type { PrExplanation, PrExplanationReason } from "./review-explanation";
import { setExplanationSource } from "./review-explanation-source";
import { ValidateSheet } from "./review-validate";
import { ReviewValidateModel } from "./review-validate-model";

const Head = "a".repeat(40);

const Pr: ReviewPrInfo = {
    dir: "/projects/atelier",
    repo: "exemple/atelier",
    number: 415,
    title: "Put the logo on the PDF",
    headref: "feature/414-pdf-logo",
    baseref: "develop",
    headoid: Head,
    ticket: 414,
};

const Plan: ReviewMergePlan = {
    id: "p1",
    repo: Pr.repo,
    number: 415,
    dir: Pr.dir,
    ticket: 414,
    headref: Pr.headref,
    baseref: "develop",
    headoid: Head,
    prstate: "OPEN",
    methods: ["merge", "squash", "rebase"],
    method: "rebase",
    checks: [
        { id: "open", state: "ok" },
        { id: "ci", state: "ok", code: "passed", count: 3 },
        { id: "conflict", state: "ok", base: "develop" },
    ],
    steps: [{ id: "merge" }],
    cleanup: [],
    canmerge: true,
    warnings: [],
    createdat: 1,
};

const Facts: ExplainFacts = {
    number: 415,
    title: "Put the logo on the PDF",
    state: "open",
    headoid: Head,
    headref: Pr.headref,
    baseref: "develop",
    files: 3,
    additions: 71,
    deletions: 6,
    top: [{ path: "server/invoices/invoice-pdf.ts", additions: 24, deletions: 5 }],
    closing: [414],
    ticket: 414,
    tickets: [
        {
            number: 414,
            title: "PDF logo",
            state: "open",
            type: "sf-task",
            closes: true,
            body: "The PDFs carry no logo yet.",
        },
    ],
    ticketsread: true,
};

const Written: PrExplanation = {
    state: "ready",
    lang: "en",
    title: "Your logo shows on the exported invoices",
    goal: "Give the invoices the image of your company.",
    done: "The logo is placed at the top of every page.",
};

function render(explanation: PrExplanation | undefined, lang: "en" | "fr", step?: "explain" | "merge"): string {
    I18nModel.getInstance().setLanguageSetting(lang);
    const state = atom({
        repo: Pr.repo,
        number: 415,
        viewed: {},
        rounds: [],
    } as ReviewState) as PrimitiveAtom<ReviewState>;
    const model = new ReviewValidateModel(atom(Pr), state, {
        inTab: false,
        reviewNewCommits: async () => {},
        assistedReview: async () => true,
        showFile: async () => {},
    });
    globalStore.set(model.validateAtom, {
        open: true,
        loading: false,
        override: false,
        plan: Plan,
        facts: Facts,
        explanation,
        step,
    });
    vi.stubGlobal("document", { body: {} });
    try {
        return renderToStaticMarkup(
            <Provider store={globalStore}>
                <ValidateSheet model={model} />
            </Provider>
        );
    } finally {
        vi.unstubAllGlobals();
    }
}

function buttonOf(html: string, id: string): string {
    return html.match(new RegExp(`<button[^>]*data-testid="${id}"[^>]*>`))?.[0] ?? "";
}

function words(markup: string): string {
    return markup
        .replace(/<[^>]+>/g, " ")
        .replace(/&#x27;/g, "'")
        .replace(/&amp;/g, "&")
        .replace(/\s+/g, " ")
        .trim();
}

function noteOf(html: string): string {
    return words(html.match(/<p[^>]*data-testid="validate-note"[^>]*>([\s\S]*?)<\/p>/)?.[1] ?? "");
}

function askOf(html: string): string {
    return words(html.match(/<button[^>]*data-testid="validate-explain-ask"[^>]*>([\s\S]*?)<\/button>/)?.[1] ?? "");
}

const fakeSource = { read: async () => null, ask: async () => null };

type Row = { name: string; explanation?: PrExplanation; note?: string; ask?: { en: string; fr: string } };

const Rows: Row[] = [
    {
        name: "none",
        explanation: undefined,
        note: "none",
        ask: { en: "Explain in English", fr: "Expliquer en français" },
    },
    { name: "writing", explanation: { state: "writing", lang: "en" }, note: "writing" },
    { name: "ready", explanation: Written, note: undefined },
    {
        name: "stale",
        explanation: { ...Written, stale: true },
        note: "stale",
        ask: { en: "Explain again in English", fr: "Expliquer à nouveau en français" },
    },
    {
        name: "failed that can be tried again",
        explanation: { state: "failed", lang: "en", reason: "timeout", retry: true },
        note: "failed",
        ask: { en: "Try again", fr: "Réessayer" },
    },
    {
        name: "failed for good: a click still tries again",
        explanation: { state: "failed", lang: "en", reason: "toolarge" },
        note: "failed",
        ask: { en: "Try again", fr: "Réessayer" },
    },
    {
        name: "written for another commit",
        explanation: { ...Written, head: "b".repeat(40) },
        note: "stale",
        ask: { en: "Explain again in English", fr: "Expliquer à nouveau en français" },
    },
    { name: "written for the commit shown", explanation: { ...Written, head: Head }, note: undefined },
    { name: "no agent", explanation: { state: "noagent", lang: "en", reason: "agent" }, note: "noagent" },
];

describe("the explanation's states, with an agent that can write it", () => {
    for (const lang of ["en", "fr"] as const) {
        describe(`in ${lang}`, () => {
            it.each(Rows)("$name: says what it is and offers only what can help", (row) => {
                setExplanationSource(fakeSource);
                const html = render(row.explanation, lang);
                const note = html.match(/data-note="([a-z]+)"/)?.[1];
                expect(note).toBe(row.note);
                expect(buttonOf(html, "validate-explain-ask") !== "").toBe(row.ask != null);
                if (row.ask != null) {
                    expect(askOf(html)).toBe(row.ask[lang]);
                }
                setExplanationSource(null);
            });
        });
    }

    it("tells a former text in one sentence and keeps the commit it was written for in the note's tip", () => {
        const tipOf = (html: string) =>
            html.match(/<p[^>]*data-testid="validate-note"[^>]*>/)?.[0].match(/data-tip="([^"]*)"/)?.[1];
        for (const [lang, said, tip] of [
            ["en", "The code or the ticket changed since this explanation.", "Written for commit bbbbbbb."],
            ["fr", "Le code ou le ticket a changé depuis cette explication.", "Écrite pour le commit bbbbbbb."],
        ] as const) {
            setExplanationSource(fakeSource);
            const other = render({ ...Written, head: "b".repeat(40) }, lang);
            expect(noteOf(other)).toContain(said);
            expect(tipOf(other)).toBe(tip);
            // A text marked stale says the same, and a text of the head shown says nothing.
            const stale = render({ ...Written, stale: true, head: "b".repeat(40) }, lang);
            expect(noteOf(stale)).toContain(said);
            expect(tipOf(stale)).toBe(tip);
            expect(render({ ...Written, head: Head }, lang)).not.toContain('data-testid="validate-note"');
            setExplanationSource(null);
        }
    });

    it("shows the written text in the place of the ticket's, and no note", () => {
        setExplanationSource(fakeSource);
        const html = render(Written, "en");
        expect(html).toContain("Your logo shows on the exported invoices");
        expect(html).toContain("The logo is placed at the top of every page.");
        expect(html).not.toContain('data-testid="validate-note"');
        setExplanationSource(null);
    });

    it("always says, quietly, that the coding agent wrote it, never MoltenTerm", () => {
        const Line = {
            en: "Written by your coding agent, from the ticket and the pull request",
            fr: "Écrit par votre agent, à partir du ticket et de la PR",
        };
        for (const lang of ["en", "fr"] as const) {
            setExplanationSource(fakeSource);
            for (const explanation of [Written, { ...Written, stale: true }]) {
                const html = render(explanation, lang);
                const byline = words(
                    html.match(/<p[^>]*data-testid="validate-byline"[^>]*>([\s\S]*?)<\/p>/)?.[1] ?? ""
                );
                expect(byline).toBe(Line[lang]);
            }
            for (const explanation of [
                undefined,
                { state: "writing" } as PrExplanation,
                { state: "failed", retry: true } as PrExplanation,
            ]) {
                expect(render(explanation, lang)).not.toContain("validate-byline");
            }
            setExplanationSource(null);
        }
    });

    // FR-REV-039 AC-5 (#3140): a text that was written already says, in the tip of its byline, what was sent to the agent
    // and where to turn that off, in the language the window shows.
    it("tells in the tip of the byline what was sent and where to turn it off", () => {
        const Tip = {
            en: [
                "Sent to your coding agent",
                "no tool",
                "the titles of the other parts of those tickets",
                "the files that usually hold secrets",
                "Settings \u203a Agents \u203a Code review",
            ],
            fr: [
                "Envoy\u00e9 \u00e0 votre agent de code",
                "sans aucun outil",
                "les titres des autres parties de ces tickets",
                "les fichiers qui en contiennent",
                "R\u00e9glages \u203a Agents \u203a Revue de code",
            ],
        };
        for (const lang of ["en", "fr"] as const) {
            setExplanationSource(fakeSource);
            for (const explanation of [Written, { ...Written, stale: true }]) {
                const html = render(explanation, lang);
                const tag = html.match(/<p[^>]*data-testid="validate-byline"[^>]*>/)?.[0] ?? "";
                const tip = tag.match(/data-tip="([^"]*)"/)?.[1] ?? "";
                for (const part of Tip[lang]) {
                    expect(tip).toContain(part);
                }
                if (lang === "fr") {
                    expect(tip).not.toMatch(/ :/);
                    expect(tip).toContain("\u00a0:");
                }
            }
            for (const explanation of [undefined, { state: "writing" } as PrExplanation]) {
                expect(render(explanation, lang)).not.toMatch(/data-testid="validate-byline"/);
            }
            setExplanationSource(null);
        }
    });

    // #3140 review finding 4: with the explanations turned off, the tip still says what was sent, and no longer tells to turn
    // them off.
    it("tells where to turn the writing off in the tip of the byline only while it is on", () => {
        const Off = {
            en: "Settings \u203a Agents \u203a Code review",
            fr: "R\u00e9glages \u203a Agents \u203a Revue de code",
        };
        const Sent = { en: "the files that usually hold secrets", fr: "les fichiers qui en contiennent" };
        try {
            for (const lang of ["en", "fr"] as const) {
                setExplanationSource(fakeSource);
                for (const on of [true, false]) {
                    Writing.on = on;
                    const tag = render(Written, lang).match(/<p[^>]*data-testid="validate-byline"[^>]*>/)?.[0] ?? "";
                    const tip = tag.match(/data-tip="([^"]*)"/)?.[1] ?? "";
                    expect(tip, `${lang} ${on}`).toContain(Sent[lang]);
                    expect(tip.includes(Off[lang]), `${lang} ${on}`).toBe(on);
                }
                setExplanationSource(null);
            }
        } finally {
            Writing.on = true;
        }
    });

    it("says what a click sends, to the coding agent, on every button that asks", () => {
        for (const lang of ["en", "fr"] as const) {
            setExplanationSource(fakeSource);
            for (const row of Rows.filter((r) => r.ask != null)) {
                const tip = buttonOf(render(row.explanation, lang), "validate-explain-ask").match(
                    /data-tip="([^"]*)"/
                )?.[1];
                expect(tip, `${lang} ${row.name}`).toBeTruthy();
                expect(tip).toContain(lang === "en" ? "commit messages" : "messages de commit");
                expect(tip).toContain(lang === "en" ? "branch names" : "noms de branches");
                expect(tip).toContain(lang === "en" ? "names of its changed files" : "noms de ses fichiers modifiés");
                expect(tip).toContain(lang === "en" ? "changed lines" : "lignes modifiées");
                expect(tip).toContain(
                    lang === "en"
                        ? "with what looks like a secret and the files that usually hold secrets left out"
                        : "sans ce qui ressemble à un secret ni les fichiers qui en contiennent"
                );
                expect(tip).toContain(
                    lang === "en" ? "the titles of their other parts" : "les titres de leurs autres parties"
                );
                expect(tip).not.toContain(lang === "en" ? "without secrets" : "sans secrets");
                expect(tip).toContain(lang === "en" ? "coding agent" : "agent de code");
                expect(tip).not.toContain("review.validate");
            }
            setExplanationSource(null);
        }
    });

    // Explain, Explain again and Try again are one button that gives way to another at the same place: a double click on
    // the one before must not ask the agent, so it goes through the window's one press (review-press.ts).
    it("asks the agent through the window's one press, never on a bare click", () => {
        const source = readFileSync(join(__dirname, "review-validate-explain.tsx"), "utf8");
        expect(source).toMatch(/\.\.\.pressProps\("explain", \(\) => onExplain\(\)\)/);
        const Bare = /onClick=\{onExplain\}|onClick=\{\(\) => onExplain\(\)\}/;
        expect(source).not.toMatch(Bare);
        expect("<MoltenButton onClick={onExplain}>").toMatch(Bare);
        expect('<MoltenButton {...pressProps("explain", () => onExplain())}>').not.toMatch(Bare);
    });

    it("tells that the explanations that write themselves are paused, apart from a failure", () => {
        for (const [lang, said] of [
            ["en", "the limit of explanations that write themselves is reached for now."],
            ["fr", "la limite des explications qui s'écrivent seules est atteinte pour le moment."],
        ] as const) {
            setExplanationSource(fakeSource);
            const html = render({ state: "none", lang, reason: "cap" }, lang);
            expect(noteOf(html)).toContain(said);
            expect(html).toContain('data-note="none"');
            expect(buttonOf(html, "validate-explain-ask")).not.toBe("");
            setExplanationSource(null);
        }
    });

    it("keeps the files and counts of GitHub, whatever the agent wrote", () => {
        setExplanationSource(fakeSource);
        const html = render({ ...Written, title: "Changed 99 files", tech: { changes: "12 files" } }, "en");
        expect(html).toContain("3 files");
        expect(html).toContain("+71");
        setExplanationSource(null);
    });
});

describe("a failure says why in words, never a code", () => {
    const Reasons: PrExplanationReason[] = [
        "agent",
        "noforge",
        "network",
        "timeout",
        "run",
        "invalid",
        "toolarge",
        "busy",
        "unavailable",
    ];

    for (const lang of ["en", "fr"] as const) {
        it.each(Reasons)(`${lang}: %s is told in sentences`, (reason) => {
            setExplanationSource(fakeSource);
            const text = noteOf(render({ state: "failed", lang, reason, retry: true }, lang));
            setExplanationSource(null);
            expect(text).toContain(
                lang === "en" ? "The explanation could not be written:" : "L'explication n'a pas pu être écrite"
            );
            expect(text).not.toContain("review.validate");
            expect(text).not.toMatch(/\b(noforge|toolarge|unavailable|network|timeout|invalid)\b/);
        });
    }

    it("tells the sentence of the reason in the language of the window", () => {
        setExplanationSource(fakeSource);
        expect(noteOf(render({ state: "failed", reason: "timeout", retry: true }, "en"))).toContain(
            "it took too long."
        );
        expect(noteOf(render({ state: "failed", reason: "timeout", retry: true }, "fr"))).toContain(
            "cela a pris trop de temps."
        );
        setExplanationSource(null);
    });

    it("never shows a code for a pause that is not a failure", () => {
        setExplanationSource(fakeSource);
        const text = noteOf(render({ state: "failed", reason: "cap", retry: true }, "en"));
        setExplanationSource(null);
        expect(text).toBe("The explanation could not be written. Here is the ticket's text. Try again");
        expect(text).not.toContain("review.validate");
    });

    it("offers to try again after every failure: the click tries again, whatever it was", () => {
        for (const lang of ["en", "fr"] as const) {
            setExplanationSource(fakeSource);
            for (const reason of ["noforge", "toolarge", "invalid", "timeout", "unavailable"] as const) {
                for (const retry of [true, false]) {
                    const html = render({ state: "failed", lang, reason, retry }, lang);
                    expect(askOf(html), `${lang} ${reason} ${retry}`).toBe(lang === "en" ? "Try again" : "Réessayer");
                    expect(buttonOf(html, "validate-explain-ask")).toContain("data-tip");
                }
            }
            setExplanationSource(null);
        }
    });

    it("keeps the ticket's own text under a failure without a reason", () => {
        setExplanationSource(fakeSource);
        const html = render({ state: "failed" }, "en");
        expect(noteOf(html)).toBe("The explanation could not be written. Here is the ticket's text. Try again");
        expect(html).toContain("The PDFs carry no logo yet.");
        setExplanationSource(null);
    });
});

describe("nothing waits for the explanation", () => {
    const States: [string, PrExplanation | undefined][] = [
        ["none", undefined],
        ["writing", { state: "writing", lang: "en" }],
        ["ready", Written],
        ["stale", { ...Written, stale: true }],
        ["failed", { state: "failed", lang: "en", reason: "network", retry: true }],
        ["failed for good", { state: "failed", lang: "en", reason: "toolarge" }],
        ["no agent", { state: "noagent", lang: "en", reason: "agent" }],
    ];

    it.each(States)("%s: Assisted review and Continue are there to click, and so is Merge", (_name, explanation) => {
        setExplanationSource(fakeSource);
        for (const lang of ["en", "fr"] as const) {
            const explain = render(explanation, lang, "explain");
            for (const id of ["validate-assist", "validate-continue"]) {
                const tag = buttonOf(explain, id);
                expect(tag, `${id} in ${lang}`).not.toBe("");
                expect(tag, `${id} in ${lang}`).not.toContain("disabled");
            }
            const merge = render(explanation, lang, "merge");
            const tag = buttonOf(merge, "validate-merge");
            expect(tag, `merge in ${lang}`).not.toBe("");
            expect(tag, `merge in ${lang}`).not.toContain("disabled");
        }
        setExplanationSource(null);
    });

    it("with no agent that can write it at all, the window is the same", () => {
        setExplanationSource(null);
        const html = render(undefined, "en", "explain");
        expect(buttonOf(html, "validate-continue")).not.toContain("disabled");
        expect(buttonOf(html, "validate-assist")).not.toContain("disabled");
        expect(html).not.toContain('data-testid="validate-explain-ask"');
    });
});
