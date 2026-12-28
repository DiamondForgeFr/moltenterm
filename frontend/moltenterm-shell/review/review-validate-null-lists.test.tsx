// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// #3137: a pull request that closes no ticket came with "closing": null, and the whole Integration panel fell. The facts
// go through the model's own read here, as wavesrv sends them, then each step is drawn.

import { describe, expect, it, vi } from "vitest";

vi.mock("react-dom", async (importOriginal) => ({
    ...(await importOriginal<typeof import("react-dom")>()),
    createPortal: (node: React.ReactNode) => node,
}));

const Reads = vi.hoisted(() => ({ facts: vi.fn() }));
vi.mock("./review-client", async (importOriginal) => ({
    ...(await importOriginal<typeof import("./review-client")>()),
    reviewExplainFacts: Reads.facts,
}));

vi.mock("./review-validate-prefs", () => ({
    ValidateTechKey: "moltenterm:validatetech",
    useValidateTech: () => ({ open: true, setOpen: () => {} }),
}));

import { globalStore } from "@/app/store/jotaiStore";
import { atom, PrimitiveAtom, Provider } from "jotai";
import { renderToStaticMarkup } from "react-dom/server";
import { I18nModel } from "../i18n/i18n";
import type { ReviewMergePlan, ReviewPrInfo, ReviewState } from "./review-client";
import { ValidateSheet } from "./review-validate";
import type { WindowStepId } from "./review-validate-flow";
import { ReviewValidateModel } from "./review-validate-model";

const Pr: ReviewPrInfo = {
    dir: "/projects/atelier",
    repo: "exemple/atelier",
    number: 415,
    title: "Put the logo on the PDF",
    headref: "feature/414-pdf-logo",
    baseref: "develop",
};

const Plan = {
    id: "p1",
    repo: Pr.repo,
    number: 415,
    dir: Pr.dir,
    headref: Pr.headref,
    baseref: "develop",
    headoid: "a".repeat(40),
    prstate: "OPEN",
    methods: ["rebase"],
    method: "rebase",
    checks: [{ id: "open", state: "ok" }],
    steps: [{ id: "merge" }],
    cleanup: [],
    canmerge: true,
    warnings: [],
    createdat: 1,
} as ReviewMergePlan;

const Bare = {
    number: 415,
    title: Pr.title,
    state: "open",
    headoid: Plan.headoid,
    headref: Pr.headref,
    baseref: "develop",
    files: 0,
    additions: 0,
    deletions: 0,
    top: null,
    closing: null,
};

const Parent = { number: 410, title: "Export invoices to PDF", state: "open", type: "sf-story", parts: null };
const Ticket = { number: 414, title: "PDF logo", state: "open", type: "sf-task" };

const Answers: Record<string, object> = {
    "a ticket named by the branch": { ...Bare, ticket: 414, tickets: [Ticket], ticketsread: true },
    "a ticket whose parent has no parts": {
        ...Bare,
        ticket: 414,
        tickets: [{ ...Ticket, parent: Parent }],
        ticketsread: true,
    },
    "no ticket": { ...Bare, tickets: null, ticketsread: false },
};

async function draw(answer: object, step: WindowStepId): Promise<string> {
    I18nModel.getInstance().setLanguageSetting("en");
    Reads.facts.mockResolvedValue(answer);
    const state = atom({ repo: Pr.repo, number: 415, viewed: {}, rounds: [] } as ReviewState);
    const model = new ReviewValidateModel(atom(Pr), state as PrimitiveAtom<ReviewState>, {
        inTab: false,
        reviewNewCommits: async () => {},
        assistedReview: async () => true,
        showFile: async () => {},
        panel: { ticket: { number: 414, title: "PDF logo" } },
    });
    globalStore.set(model.validateAtom, { open: true, loading: false, override: false, plan: Plan, step });
    await model.loadFacts();
    expect(globalStore.get(model.validateAtom).facts).toBeTruthy();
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

describe("a pull request whose lists come as null", () => {
    for (const [name, answer] of Object.entries(Answers)) {
        it(`draws the window with ${name}`, async () => {
            expect(await draw(answer, "explain")).toContain('data-testid="validate-step-explain"');
            expect(await draw(answer, "merge")).toContain('data-testid="validate-step-merge"');
        });
    }

    it("says the ticket it is a part of, and that it does not close it", async () => {
        const html = await draw(Answers["a ticket named by the branch"], "explain");
        expect(html).toContain("Ticket #414");
        expect(html).toContain('data-testid="validate-place"');
        expect(html).toContain("does not finish Ticket #414: it stays open after the merge.");
    });
});
