// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The Validate window as three steps (FR-REV-038) on invented data: the product's own window (ValidateSheet) over a model
// whose reads are answered here, so nothing merges and no backend is asked. Query parameters choose what shows:
// ?step=explain|merge|cleanup (the step the developer went to), ?shape=part|partial|fix|story|many|none|odd (the ticket shapes of
// the Explanation), ?state=plan|problem|conflict|stacked|queued|running|merged|needs|kept|notrun|running-cleanup,
// ?rebase=asking|asked|failed (what became of Rebase with the agent), ?written=1 (the explanation the agent wrote),
// ?theme=light, ?lang=fr, ?width=360 (a narrow window). The technical summary opens with a click: the preview has no
// settings to read its fold from. ?explanation=none|writing|ready|stale|stalehead|failed|failedfinal|capped|noagent shows
// one state of the explanation (FR-REV-039) with an agent that can write it, whose Explain asks answer "being written".

import { globalStore } from "@/app/store/jotaiStore";
import { atom, PrimitiveAtom } from "jotai";
import { I18nModel } from "../../moltenterm-shell/i18n/i18n";
import type { ReviewCleanupResult, ReviewCleanupStepResult } from "../../moltenterm-shell/review/review-cleanup";
import type {
    ReviewMergeCheck,
    ReviewMergePlan,
    ReviewMergeRecord,
    ReviewPrInfo,
    ReviewState,
} from "../../moltenterm-shell/review/review-client";
import type { ExplainFacts, ExplainParent, ExplainTicket } from "../../moltenterm-shell/review/review-explain-facts";
import type { PrExplanation } from "../../moltenterm-shell/review/review-explanation";
import { setExplanationSource } from "../../moltenterm-shell/review/review-explanation-source";
import { ValidateSheet } from "../../moltenterm-shell/review/review-validate";
import { ReviewValidateModel, type ReviewValidateState } from "../../moltenterm-shell/review/review-validate-model";
import { phrase } from "../../moltenterm-shell/i18n/phrase";

import "../../moltenterm-shell/molten-button.css";
import "../../moltenterm-shell/moltenterm-shell.css";
import "../../moltenterm-shell/suite/button.css";

const params = new URLSearchParams(globalThis.location?.search);
if (params.get("lang")) {
    I18nModel.getInstance().setLanguageSetting(params.get("lang"));
}
if (params.get("theme") === "light") {
    globalThis.document?.documentElement.classList.add("mt-light", "df-light");
}

const Shape = params.get("shape") ?? "part";
const State = params.get("state") ?? "plan";
const Written = params.get("written") === "1";
const Width = Number(params.get("width")) || 0;
const Head = "a".repeat(40);
const Branch = "feature/414-pdf-logo";

const Pr: ReviewPrInfo = {
    dir: "/projects/atelier",
    repo: "exemple/atelier",
    number: 415,
    title: "Put the logo on the PDF",
    headref: Branch,
    baseref: "develop",
};

const Parent: ExplainParent = {
    number: 410,
    title: "Export invoices to PDF",
    url: "https://example.invalid/exemple/atelier/issues/410",
    state: "open",
    type: "sf-story",
    parts: [
        { number: 413, state: "closed", type: "sf-task" },
        { number: 414, state: "open", type: "sf-task" },
        { number: 416, state: "open", type: "sf-task" },
    ],
};

function ticket(over: Partial<ExplainTicket> = {}): ExplainTicket {
    return {
        number: 414,
        title: "Put the company logo at the top of the exported invoices",
        body: "Customers want the exported invoices to carry the company's image: the logo chosen in the settings, placed at the top of every page.",
        state: "open",
        type: "sf-task",
        closes: true,
        ...over,
    };
}

function tickets(): ExplainTicket[] {
    switch (Shape) {
        case "fix":
            return [ticket({ type: "sf-issue", title: "The invoice total rounds the wrong way" })];
        case "story":
            return [ticket({ type: "sf-story", number: 410, title: "Export invoices to PDF" })];
        case "many":
            return [
                ticket({ number: 414 }),
                ticket({ number: 420, title: "Add the page number in the footer", type: "sf-task" }),
                ticket({ number: 421, title: "Keep the logo ratio", type: "sf-issue" }),
            ];
        case "none":
            return [];
        case "partial":
            return [ticket({ closes: false })];
        case "odd":
            return [ticket({ type: "Initiative" })];
    }
    return [ticket({ parent: Parent })];
}

const Facts: ExplainFacts = {
    number: 415,
    title: "Put the logo on the PDF",
    state: "open",
    headoid: Head,
    headref: Branch,
    baseref: "develop",
    files: 9,
    additions: 184,
    deletions: 31,
    top: [
        { path: "server/invoices/invoice-pdf.ts", additions: 64, deletions: 12 },
        { path: "server/invoices/template.html", additions: 38, deletions: 4 },
        { path: "server/settings/logo-upload.ts", additions: 30, deletions: 0 },
        { path: "server/invoices/invoice-pdf.test.ts", additions: 24, deletions: 3 },
    ],
    closing: Shape === "partial" ? [] : tickets().map((t) => t.number),
    ticket: tickets()[0]?.number,
    tickets: tickets(),
    ticketsread: true,
};

const Explanation: PrExplanation = {
    state: "ready",
    lang: "en",
    title: "Your logo shows on the exported invoices",
    goal: "Give the invoices your customers receive the image of your company, with the logo you chose in the settings.",
    done: "The logo is read once, kept at its ratio and placed at the top of every page of the exported PDF.",
    tech: {
        cause: "The template had no place for an image.",
        approach: "The logo is read once from the settings and drawn by the template.",
        changes: "A new block in the template; the settings page uploads the file.",
        tests: "3 tests added: no logo, a tall logo, a wide logo.",
        left: "Nothing.",
    },
};

const Lang = params.get("lang") ?? "en";

const States: Record<string, PrExplanation | undefined> = {
    none: undefined,
    writing: { state: "writing", lang: Lang },
    ready: { ...Explanation, lang: Lang },
    stale: { ...Explanation, lang: Lang, stale: true },
    failed: { state: "failed", lang: Lang, reason: "timeout", retry: true },
    failedfinal: { state: "failed", lang: Lang, reason: "toolarge" },
    stalehead: { ...Explanation, lang: Lang, head: "c".repeat(40) },
    capped: { state: "none", lang: Lang, reason: "cap" },
    noagent: { state: "noagent", lang: Lang, reason: "agent" },
};
const Chosen = params.get("explanation");
if (Chosen != null) {
    setExplanationSource({
        read: async () => States[Chosen] ?? null,
        ask: async () => ({ state: "writing", lang: Lang }),
    });
}

const okChecks: ReviewMergeCheck[] = [
    { id: "open", state: "ok" },
    { id: "ci", state: "ok", code: "passed", count: 3 },
    { id: "conflict", state: "ok", base: "develop" },
];

function checks(): ReviewMergeCheck[] {
    if (State === "problem") {
        return [
            { id: "open", state: "ok" },
            { id: "ci", state: "fail", code: "failed", count: 1, names: ["build"] },
            { id: "conflict", state: "fail", code: "conflicting", base: "develop" },
        ];
    }
    if (State === "conflict") {
        return [
            { id: "open", state: "ok" },
            { id: "ci", state: "ok", code: "passed", count: 3 },
            { id: "conflict", state: "fail", code: "conflicting", base: "develop" },
        ];
    }
    if (State === "stacked") {
        return [
            { id: "open", state: "ok" },
            { id: "stacked", state: "fail", code: "stacked", names: ["2939"], base: "develop" },
        ];
    }
    return okChecks;
}

const Blocked = ["problem", "conflict", "stacked"].includes(State);
const Ended = ["merged", "needs", "kept", "notrun"].includes(State);

const Plan: ReviewMergePlan = {
    id: "p1",
    repo: Pr.repo,
    number: 415,
    dir: Pr.dir,
    ticket: 414,
    headref: Branch,
    baseref: "develop",
    headoid: Head,
    prstate: "OPEN",
    methods: ["merge", "squash", "rebase"],
    method: "rebase",
    checks: checks(),
    stacked:
        State === "stacked"
            ? [
                  {
                      number: 2939,
                      title: "The invoice templates",
                      url: "https://example.invalid/exemple/atelier/pull/2939",
                      headref: "feature/2939-templates",
                      baseref: "develop",
                      headoid: "b".repeat(40),
                  },
              ]
            : undefined,
    steps: [{ id: "merge" }],
    cleanup: [
        { id: "pr", state: "planned" },
        { id: "ticket-close", state: "planned", ticket: 414 },
        { id: "ticket-done", state: "planned", ticket: 414 },
        { id: "review-worktree", state: "planned", code: "noreviewtree" },
        { id: "agent-worktree", state: "planned", code: "willremove", path: "/work/414", branch: Branch },
        { id: "local-branch", state: "planned", branch: Branch, base: "develop" },
        { id: "remote-branch", state: "planned", branch: Branch, base: "develop" },
        { id: "other-prs", state: "planned", base: "develop" },
    ],
    canmerge: !Blocked,
    blocking: State === "problem" || State === "conflict" ? "conflict" : State === "stacked" ? "stacked" : undefined,
    warnings: [],
    createdat: 1,
};

function record(): ReviewMergeRecord | undefined {
    if (State === "running") {
        return { planid: "p1", method: "rebase", planhead: Head, state: "waitingci", startedat: 1, minutes: 3 };
    }
    if (Ended || State === "running-cleanup") {
        return {
            planid: "p1",
            method: "rebase",
            planhead: Head,
            state: "merged",
            code: "merged",
            head: Head,
            startedat: 1,
            endedat: 2,
            cleanuprunning: State === "running-cleanup",
        };
    }
    return undefined;
}

function cleanup(): ReviewCleanupResult | undefined {
    if (!Ended) {
        return undefined;
    }
    if (State === "notrun") {
        const skipped = (id: string, extra: Partial<ReviewCleanupStepResult> = {}) =>
            ({ id, state: "skipped", code: "prunconfirmed", ...extra }) as ReviewCleanupStepResult;
        return {
            repo: Pr.repo,
            number: 415,
            branch: Branch,
            base: "develop",
            startedat: 3,
            endedat: 4,
            steps: [
                { id: "pr", state: "failed", code: "notmerged", error: "gh: the pull request is not shown as merged yet" },
                skipped("ticket-close", { ticket: 414 }),
                skipped("ticket-done", { ticket: 414 }),
                skipped("review-worktree"),
                skipped("agent-worktree"),
                skipped("local-branch"),
                skipped("remote-branch"),
                skipped("local-trunk"),
                skipped("other-prs"),
            ] as ReviewCleanupStepResult[],
        };
    }
    const pushed: ReviewCleanupStepResult = {
        id: "remote-branch",
        state: "skipped",
        code: "pushedafter",
        branch: Branch,
    } as ReviewCleanupStepResult;
    const kept: ReviewCleanupStepResult = {
        id: "agent-worktree",
        state: "skipped",
        code: "kept",
        path: "/work/414",
        confirm: { sha: "1111111111111111111111111111111111111111", changecount: 2, unpushed: 0, ignoredfilecount: 0 },
    } as ReviewCleanupStepResult;
    const steps: ReviewCleanupStepResult[] = [
        { id: "pr", state: "done", code: "merged", base: "develop" },
        { id: "ticket-close", state: "done", code: "closed", ticket: 414 },
        { id: "ticket-done", state: "done", code: "moveddone", ticket: 414 },
        { id: "review-worktree", state: "skipped", code: "noreviewtree" },
        State === "needs" ? kept : { id: "agent-worktree", state: "done", code: "removed", path: "/work/414" },
        // wavesrv keeps the branch of a folder it keeps (inkepttree): it never deletes it under a kept folder.
        State === "needs"
            ? ({ id: "local-branch", state: "skipped", code: "inkepttree", branch: Branch, base: "develop" } as ReviewCleanupStepResult)
            : { id: "local-branch", state: "done", code: "deleted", branch: Branch },
        State === "kept" ? pushed : { id: "remote-branch", state: "done", code: "deletedbymerge", branch: Branch },
        { id: "local-trunk", state: "done", code: "updated", base: "develop", count: 2 },
        {
            id: "other-prs",
            state: "done",
            code: "otherprs",
            base: "develop",
            unaffected: 4,
            conflicting: State === "needs" ? 1 : 0,
            prs:
                State === "needs"
                    ? [
                          {
                              number: 417,
                              branch: "feature/417-footer",
                              url: "https://example.invalid/exemple/atelier/pull/417",
                              title: "Add the page number",
                              state: "skipped",
                              flag: "needs-agent",
                          },
                      ]
                    : [],
        } as ReviewCleanupStepResult,
    ];
    return { repo: Pr.repo, number: 415, branch: Branch, base: "develop", startedat: 3, endedat: 4, steps };
}

const stateAtom = atom({
    repo: Pr.repo,
    number: 415,
    viewed: {},
    rounds: [],
    merge: record(),
    cleanup: cleanup(),
} as ReviewState) as PrimitiveAtom<ReviewState>;

const model = new ReviewValidateModel(atom(Pr), stateAtom, {
    inTab: false,
    reviewNewCommits: async () => {},
    assistedReview: async () => false,
    showFile: async () => {},
    panel: { agent: "Augustin", ticket: Shape === "none" ? undefined : { number: 414, title: tickets()[0]?.title } },
    rebase: {
        ask: async () => ({ kind: "asked", name: "Augustin", text: phrase("reviews.rebase.asked", { name: "Augustin" }) }),
        asked: () => null,
    },
});

const RebasePhase = params.get("rebase");
const RebaseState: ReviewValidateState["rebase"] =
    RebasePhase === "asking"
        ? { phase: "asking" }
        : RebasePhase === "asked"
          ? { phase: "asked", name: "Augustin", text: phrase("reviews.rebase.asked", { name: "Augustin" }) }
          : RebasePhase === "failed"
            ? { phase: "failed", text: phrase("reviews.rebase.failed", { message: "no agent answered" }) }
            : undefined;

const merged = Ended || State === "running-cleanup";
const step = params.get("step");

globalStore.set(model.validateAtom, {
    open: true,
    loading: false,
    override: false,
    plan: merged ? undefined : Plan,
    facts: Facts,
    explanation: Chosen != null ? States[Chosen] : Written ? Explanation : undefined,
    clicked: record()?.planid,
    rebase: RebaseState,
    result: merged ? true : undefined,
    step: step === "explain" || step === "merge" || step === "cleanup" ? step : undefined,
});

export function ValidateWindowPreview() {
    return (
        <>
            {Width > 0 ? <style>{`[data-role="review-validate"] > [role="dialog"] { width: ${Width}px !important; }`}</style> : null}
            <ValidateSheet model={model} />
        </>
    );
}
