// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// FR-REV-038: what the coordinator's captures and the independent review of the first delivery asked for (#3128), drawn
// on invented data through review-validate-kit.tsx. Each describe names the point it covers.

import { describe, expect, it, vi } from "vitest";

vi.mock("react-dom", async (importOriginal) => ({
    ...(await importOriginal<typeof import("react-dom")>()),
    createPortal: (node: React.ReactNode) => node,
}));

const Reads = vi.hoisted(() => ({ merge: vi.fn(), queue: vi.fn() }));
vi.mock("./review-client", async (importOriginal) => ({
    ...(await importOriginal<typeof import("./review-client")>()),
    reviewMerge: Reads.merge,
}));
vi.mock("../reviews/reviews-batch-client", async (importOriginal) => ({
    ...(await importOriginal<typeof import("../reviews/reviews-batch-client")>()),
    queueValidated: Reads.queue,
}));

vi.mock("./review-validate-prefs", () => ({
    ValidateTechKey: "moltenterm:validatetech",
    useValidateTech: () => ({ open: false, setOpen: () => {} }),
}));

import { globalStore } from "@/app/store/jotaiStore";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { phrase } from "../i18n/phrase";
import type { RebaseOutcome } from "../reviews/reviews-model";
import type { ReviewMergeCheck } from "./review-client";
import { headingTakesFocus, rebaseOffered } from "./review-validate-flow";
import { isRepeatedPress, pressProps } from "./review-press";
import { rebaseState, ReviewValidateState } from "./review-validate-model";
import {
    button,
    cleanup,
    ConflictChecks,
    conflictPlan,
    makeModel,
    plan,
    queueItem,
    queueRun,
    rebaseHost,
    record,
    render,
    stackedPlan,
    withQueue,
} from "./review-validate-kit";

describe("Rebase with the agent from a conflict (#3128 point 1)", () => {
    it("is offered on a conflict, between Cancel and a disabled Merge, in both languages", () => {
        const html = render({ v: { step: "merge" }, plan: conflictPlan(), host: rebaseHost() });
        expect(html).toContain('data-testid="validate-rebase"');
        expect(html).toContain("Rebase with the agent");
        expect(html.indexOf("Cancel")).toBeLessThan(html.indexOf('data-testid="validate-rebase"'));
        expect(html.indexOf('data-testid="validate-rebase"')).toBeLessThan(html.indexOf('data-testid="validate-merge"'));
        expect(button(html, "validate-merge")).toContain('disabled=""');
        const french = render({ v: { step: "merge" }, plan: conflictPlan(), host: rebaseHost(), lang: "fr" });
        expect(french).toContain("Rebaser avec l&#x27;agent");
    });

    it("is offered when GitHub cannot rebase the branch and the method is a rebase, not for another method", () => {
        const cannot = plan({ cannotrebase: true });
        expect(render({ v: { step: "merge" }, plan: cannot, host: rebaseHost() })).toContain('data-testid="validate-rebase"');
        expect(render({ v: { step: "merge", method: "squash" }, plan: cannot, host: rebaseHost() })).not.toContain(
            'data-testid="validate-rebase"'
        );
    });

    it("never stands next to an enabled Merge", () => {
        const html = render({ v: { step: "merge" }, plan: plan(), host: rebaseHost() });
        expect(button(html, "validate-merge")).not.toContain('disabled=""');
        expect(html).not.toContain('data-testid="validate-rebase"');
        const waiting = render({ v: { step: "merge" }, plan: plan({ canmerge: false, canqueue: true }), host: rebaseHost() });
        expect(waiting).not.toContain('data-testid="validate-rebase"');
    });

    it("is not offered where the window has no panel row to ask from, on the Explanation, or once merged", () => {
        expect(render({ v: { step: "merge" }, plan: conflictPlan() })).not.toContain('data-testid="validate-rebase"');
        expect(render({ v: { step: "merge" }, plan: conflictPlan(), host: rebaseHost(null, false) })).not.toContain(
            'data-testid="validate-rebase"'
        );
        expect(render({ plan: conflictPlan(), host: rebaseHost() })).not.toContain('data-testid="validate-rebase"');
        expect(
            render({ merge: record("merged", { endedat: 2 }), cleanup: cleanup(), plan: conflictPlan(), host: rebaseHost() })
        ).not.toContain('data-testid="validate-rebase"');
    });

    it("is not offered for a PR an agent is rebasing already: the window says who has it", () => {
        const html = render({ v: { step: "merge" }, plan: conflictPlan(), host: rebaseHost({ name: "Ada" }) });
        expect(html).not.toContain('data-testid="validate-rebase"');
        expect(html).toContain('data-testid="validate-rebase-status"');
        expect(html).toContain("Rebase asked to Ada");
        const queued = render({ v: { step: "merge" }, plan: conflictPlan(), host: rebaseHost({ name: "Ada", queued: true }) });
        expect(queued).not.toContain('data-testid="validate-rebase"');
        expect(queued).toContain("Rebase handed to Ada, after its current task");
        const anonymous = render({ v: { step: "merge" }, plan: conflictPlan(), host: rebaseHost({}) });
        expect(anonymous).toContain("Rebase asked to an agent");
    });

    it("is not offered for a PR in the merge queue, in a group merge, or built on an open one", () => {
        withQueue(queueRun([queueItem()]), () => {
            expect(render({ v: { step: "merge" }, plan: conflictPlan(), host: rebaseHost() })).not.toContain(
                'data-testid="validate-rebase"'
            );
        });
        const group = queueRun([queueItem({ number: 500, source: "batch", state: "merging", headref: "fix/500-x" })]);
        withQueue(group, () => {
            expect(render({ v: { step: "merge" }, plan: conflictPlan(), host: rebaseHost() })).not.toContain(
                'data-testid="validate-rebase"'
            );
        });
        const stacked = { ...stackedPlan(), checks: [{ id: "conflict", state: "fail", code: "conflicting" } as ReviewMergeCheck] };
        expect(render({ v: { step: "merge" }, plan: stacked, host: rebaseHost() })).not.toContain(
            'data-testid="validate-rebase"'
        );
    });

    it("shows the outcome in the window: waiting, asked to whom, what failed", () => {
        const at = (rebase: ReviewValidateState["rebase"], lang: "en" | "fr" = "en") =>
            render({ v: { step: "merge", rebase }, plan: conflictPlan(), host: rebaseHost(), lang });
        const asking = at({ phase: "asking" });
        expect(asking).toContain('data-phase="asking"');
        expect(asking).toContain("Asking…");
        expect(asking).not.toContain('data-testid="validate-rebase"');
        const askedPhase = { phase: "asked", name: "Ada", text: phrase("reviews.rebase.asked", { name: "Ada" }) } as const;
        expect(at(askedPhase)).toContain("Rebase asked to Ada.");
        expect(at(askedPhase)).not.toContain('data-testid="validate-rebase"');
        expect(at(askedPhase, "fr")).toContain("Rebase demandé à Ada.");
        const failed = at({ phase: "failed", text: phrase("reviews.rebase.failed", { message: "no agent answered" }) });
        expect(failed).toContain("The rebase could not be asked: no agent answered");
        expect(failed).toContain('data-testid="validate-rebase"');
        expect(at({ phase: "info", text: phrase("reviews.rebase.treeInUse", { name: "Ada", folder: "w" }) })).toContain(
            'data-phase="info"'
        );
    });

    it("decides the offer in one pure function, each condition tested apart", () => {
        const base = {
            plan: conflictPlan(),
            method: "rebase" as const,
            override: false,
            record: null,
            locked: false,
            queued: false,
            held: false,
            asked: false,
            available: true,
        };
        expect(rebaseOffered(base)).toBe(true);
        expect(rebaseOffered({ ...base, plan: plan() })).toBe(false);
        const enabled = plan({ checks: ConflictChecks, canmerge: true, canqueue: true });
        expect(rebaseOffered({ ...base, plan: enabled })).toBe(false);
        expect(rebaseOffered({ ...base, plan: { ...enabled, canmerge: false, canqueue: false } })).toBe(true);
        expect(rebaseOffered({ ...base, plan: undefined })).toBe(false);
        expect(rebaseOffered({ ...base, record: record("merging") })).toBe(false);
        expect(rebaseOffered({ ...base, locked: true })).toBe(false);
        expect(rebaseOffered({ ...base, queued: true })).toBe(false);
        expect(rebaseOffered({ ...base, held: true })).toBe(false);
        expect(rebaseOffered({ ...base, asked: true })).toBe(false);
        expect(rebaseOffered({ ...base, available: false })).toBe(false);
    });
});

describe("Rebase with the agent through the model (#3128 point 1)", () => {
    function asking(outcome: RebaseOutcome | null | Error) {
        const seen: unknown[] = [];
        const model = makeModel({
            plan: conflictPlan(),
            host: {
                rebase: {
                    ask: async () => {
                        seen.push(globalStore.get(model.validateAtom).rebase);
                        if (outcome instanceof Error) {
                            throw outcome;
                        }
                        return outcome;
                    },
                    asked: () => null,
                },
            },
        });
        return { model, seen };
    }

    it("waits while it asks, then keeps what the agent was asked", async () => {
        const { model, seen } = asking({ kind: "asked", name: "Ada", text: phrase("reviews.rebase.asked", { name: "Ada" }) });
        await model.askRebase();
        expect(seen).toEqual([{ phase: "asking" }]);
        expect(globalStore.get(model.validateAtom).rebase).toMatchObject({ phase: "asked", name: "Ada" });
    });

    it("leaves the window as it was when the developer gives up the choice of how an agent starts", async () => {
        const { model } = asking(null);
        await model.askRebase();
        expect(globalStore.get(model.validateAtom).rebase).toBeUndefined();
        expect(rebaseState(null)).toBeUndefined();
    });

    it("keeps a failure as a line, and an error thrown too", async () => {
        const failed = asking({ kind: "failed", text: phrase("reviews.rebase.failed", { message: "x" }) });
        await failed.model.askRebase();
        expect(globalStore.get(failed.model.validateAtom).rebase?.phase).toBe("failed");
        const thrown = asking(new Error("wavesrv is gone"));
        await thrown.model.askRebase();
        expect(globalStore.get(thrown.model.validateAtom).rebase?.phase).toBe("failed");
    });

    it("asks once while it waits, and not at all where the window has no gesture", async () => {
        let calls = 0;
        const model = makeModel({
            plan: conflictPlan(),
            host: {
                rebase: {
                    ask: async () => {
                        calls++;
                        return null;
                    },
                    asked: () => null,
                },
            },
        });
        globalStore.set(model.validateAtom, (v) => ({ ...v, rebase: { phase: "asking" } }));
        await model.askRebase();
        expect(calls).toBe(0);
        const bare = makeModel({ plan: conflictPlan() });
        await bare.askRebase();
        expect(globalStore.get(bare.validateAtom).rebase).toBeUndefined();
    });
});

describe("the sentence of the method, under the picker (#3128 point 3)", () => {
    it.each([
        ["rebase", "The changes are added after develop, without a merge commit."],
        ["merge", "A merge commit keeps the trace of the branch."],
        ["squash", "All the commits become a single commit on develop."],
    ] as const)("says what %s does, then that it is the usual one for the repository", (method, says) => {
        const html = render({ v: { step: "merge", method }, plan: plan({ method }) });
        expect(html).toContain('data-testid="validate-method-says"');
        expect(html).toContain(says);
        expect(html).toContain("Usual for this repository.");
    });

    it("says it becomes the default when the method is not the repository's, and in French too", () => {
        const html = render({ v: { step: "merge", method: "squash" }, plan: plan({ method: "rebase" }) });
        expect(html).toContain("All the commits become a single commit on develop.");
        expect(html).toContain("Becomes the default for this repository.");
        const french = render({ v: { step: "merge" }, lang: "fr" });
        expect(french).toContain("Les changements sont ajoutés à la suite de develop, sans commit de fusion.");
        expect(french).toContain("Réglage habituel de ce dépôt.");
    });
});

describe("the keyboard follows the step (#3128 points 4 and 9)", () => {
    const at = (step: "explain" | "merge" | "cleanup", footer: "explain" | "plan" | "record" | "merged", busy = false) => ({
        step,
        footer,
        busy,
    });

    it("goes to the heading when the window opens and when the developer changes step", () => {
        expect(headingTakesFocus(null, at("explain", "explain"), false)).toBe(true);
        expect(headingTakesFocus(at("explain", "explain"), at("merge", "plan"), true)).toBe(true);
        expect(headingTakesFocus(at("merge", "record"), at("cleanup", "merged"), true)).toBe(true);
        expect(headingTakesFocus(at("merge", "plan"), at("explain", "explain"), false)).toBe(true);
    });

    it("goes there when the footer button that held the keyboard went away or waits, not otherwise", () => {
        expect(headingTakesFocus(at("merge", "plan"), at("merge", "record"), true)).toBe(true);
        expect(headingTakesFocus(at("merge", "plan"), at("merge", "plan", true), true)).toBe(true);
        expect(headingTakesFocus(at("merge", "plan"), at("merge", "record"), false)).toBe(false);
        expect(headingTakesFocus(at("merge", "plan"), at("merge", "plan"), true)).toBe(false);
    });

    const files = ["review-validate.tsx", "review-done-view.tsx", "review-validate-merge.tsx", "review-validate-cleanup.tsx"];

    it("is moved by the window in a layout effect that runs before the dialog picks a footer button", () => {
        const source = readFileSync(join(__dirname, "review-validate.tsx"), "utf8");
        expect(source).toMatch(/useLayoutEffect\(\(\) => \{[\s\S]*headingTakesFocus\([\s\S]*headingRef\.current\?\.focus\(/);
        expect(source).toContain("data-dialog-buttons");
    });

    it("never hands the keyboard to a button that merges, removes or stops something", () => {
        for (const file of files) {
            const source = readFileSync(join(__dirname, file), "utf8");
            expect(source, file).not.toMatch(/autoFocus/);
            expect(source, file).not.toMatch(/closeRef|footerRef|buttonRef/);
        }
    });

    it("gives every step a heading that takes the focus without a ring", () => {
        for (const [file, step] of [
            ["review-validate-merge.tsx", "merge"],
            ["review-validate-cleanup.tsx", "cleanup"],
            ["review-validate-explain.tsx", "explain"],
        ]) {
            const source = readFileSync(join(__dirname, file), "utf8");
            expect(source, step).toMatch(/ref=\{headingRef\}[^>]*tabIndex=\{-1\}|tabIndex=\{-1\}[^>]*ref=\{headingRef\}|ref=\{headingRef\}\s+tabIndex=\{-1\}/);
            expect(source, step).toContain("outline-none");
        }
    });
});

describe("one press that counts (#3128 review point 1)", () => {
    const press = (over: Record<string, unknown> = {}) => ({ detail: 1, nativeEvent: { detail: 1, repeat: false }, ...over });

    it("acts on a pointer click, a keyboard click, and a click made by a script", () => {
        let acted = 0;
        const { onClick, onPointerDown, onKeyDown } = pressProps("merge", () => acted++);
        onPointerDown();
        onClick(press());
        onKeyDown({ key: "Enter" });
        onClick({ detail: 0, nativeEvent: { detail: 0 } });
        onClick({});
        expect(acted).toBe(3);
    });

    it("ignores the second click of a double click and every click after it", () => {
        let acted = 0;
        const { onClick, onPointerDown } = pressProps("merge", () => acted++);
        onPointerDown();
        onClick(press({ detail: 2, nativeEvent: { detail: 2 } }));
        onPointerDown();
        onClick(press({ detail: 3, nativeEvent: { detail: 3 } }));
        expect(acted).toBe(0);
        expect(isRepeatedPress({ nativeEvent: { detail: 2 } })).toBe(true);
    });

    it("ignores a held key, and stops it from clicking", () => {
        let acted = 0;
        let prevented = 0;
        const { onClick, onKeyDown } = pressProps("merge", () => acted++);
        onClick({ repeat: true });
        onKeyDown({ key: "Enter", repeat: true, preventDefault: () => prevented++ });
        onKeyDown({ key: "Enter", repeat: false, preventDefault: () => prevented++ });
        expect(acted).toBe(0);
        expect(prevented).toBe(1);
    });

    // The double click on Continue: the Merge button takes the place of Continue in the same element, so the second
    // click of the pair is delivered to the handlers of Merge, whose press never began.
    it("does not act on a click whose press began on the button that stood there before", () => {
        let merged = 0;
        const merge = pressProps("merge", () => merged++);
        const before = pressProps("continue", () => {});
        before.onPointerDown();
        merge.onClick(press());
        expect(merged).toBe(0);
        merge.onClick({ detail: 0, nativeEvent: { detail: 0 } });
        expect(merged).toBe(1);
        before.onKeyDown({ key: "Enter" });
        merge.onClick({ detail: 0 });
        expect(merged).toBe(1);
    });

    it("acts on a click with no press before it only when it is not a pointer's, and forgets a press once answered", () => {
        let merged = 0;
        const merge = pressProps("merge", () => merged++);
        merge.onClick(press());
        expect(merged).toBe(0);
        merge.onKeyDown({ key: "Tab" });
        merge.onClick(press());
        expect(merged).toBe(0);
        merge.onPointerDown();
        merge.onClick(press());
        merge.onClick(press());
        expect(merged).toBe(1);
    });

    it("keeps Merge from running twice: a click while a merge is clicked already does nothing", async () => {
        Reads.merge.mockReset();
        Reads.merge.mockResolvedValue(record("merging"));
        const model = makeModel({ v: { step: "merge", clicked: undefined } });
        globalStore.set(model.validateAtom, (v) => ({ ...v, clicked: "p1" }));
        await model.merge();
        expect(Reads.merge).not.toHaveBeenCalled();
        globalStore.set(model.validateAtom, (v) => ({ ...v, clicked: undefined }));
        await model.merge();
        expect(Reads.merge).toHaveBeenCalledTimes(1);
    });

    // Every action of the window that merges, queues, confirms a warning or removes something goes through the one helper.
    const Guarded: [string, RegExp][] = [
        ["review-validate.tsx", /\.\.\.pressProps\("merge", \(\) => fireAndForget\(\(\) => model\.merge\(\)\)\)/],
        ["review-validate.tsx", /\.\.\.pressProps\("merge-both", \(e: React\.MouseEvent\) => \{[\s\S]*askGroupMerge/],
        ["review-stepper-view.tsx", /\.\.\.pressProps\(`remove-\$\{step\.id\}`, \(\) => actions\.onRemove\(step\)\)/],
        ["review-stepper-view.tsx", /\.\.\.pressProps\(`remove-leftover-\$\{step\.id\}`, \(\) => actions\.onRemoveLeftover\(step\)\)/],
    ];

    it.each(Guarded)("%s presses through pressProps: %s", (file, pattern) => {
        expect(readFileSync(join(__dirname, file), "utf8")).toMatch(pattern);
    });

    it("has no other button of the window that calls these actions on a bare click", () => {
        const dir = __dirname;
        const names = readdirSync(dir).filter((f) => /^review-(validate|stepper-view|done-view).*\.tsx$/.test(f) && !f.includes("test"));
        const Actions = /onClick=\{[^}]*(model\.merge\(|model\.queue\(|askGroupMerge|actions\.onRemove|removeKeptWorktree|removeLeftover|onRemoveLeftover)/;
        for (const file of names) {
            expect(readFileSync(join(dir, file), "utf8"), file).not.toMatch(Actions);
        }
    });

    it("fails the scan for a button that merges on a bare click (the guard is not blind)", () => {
        const Actions = /onClick=\{[^}]*(model\.merge\()/;
        expect('<MoltenButton onClick={() => model.merge()}>').toMatch(Actions);
        expect('<MoltenButton {...pressProps("merge", () => model.merge())}>').not.toMatch(Actions);
    });
});

describe("a number always has its word (#3128 point 6)", () => {
    it("names the PR and the ticket wherever a number stands in the window", () => {
        const html = render({ v: { step: "merge" }, plan: stackedPlan() });
        expect(html).toContain("Open PR #2939");
        expect(html).not.toMatch(/(?<!PR )#2939/);
        expect(html).toMatch(/PR #415 is built on PR #2939/);
        const merged = render({ merge: record("merged", { endedat: 2 }), cleanup: cleanup() });
        expect(merged).toContain("Ticket #");
    });
});

describe("a stacked warning says it once, flat (#3128 point 7)", () => {
    it("tells that the PR is built on an open one a single time", () => {
        const html = render({ v: { step: "merge" }, plan: stackedPlan() });
        expect(html.match(/is built on PR #2939/g)).toHaveLength(1);
        expect(html).not.toContain("Built on PR #2939, still open");
        expect(html).toContain("Built on another open pull request");
    });

    it("draws it as a flat row with a rail, with no box inside the dialog", () => {
        const html = render({ v: { step: "merge" }, plan: stackedPlan() });
        expect(html).toMatch(/<div[^>]*data-testid="validate-stacked"[^>]*data-flat=""|<div[^>]*data-flat=""[^>]*data-testid="validate-stacked"/);
    });

    const Windows = ["review-validate.tsx", "review-validate-merge.tsx", "review-stepper-view.tsx", "merge-method-picker.tsx"];

    function unflatCallouts(source: string): string[] {
        return (source.match(/<Callout\b[^>]*>/g) ?? []).filter((tag) => !/\bflat\b/.test(tag));
    }

    it("has no callout in the window's files that draws a box of its own", () => {
        for (const file of Windows) {
            expect(unflatCallouts(readFileSync(join(__dirname, file), "utf8")), file).toEqual([]);
        }
    });

    it("fails the guard for a callout without flat (the guard is not blind)", () => {
        expect(unflatCallouts('<Callout tone="danger" compact>x</Callout>')).toHaveLength(1);
        expect(unflatCallouts('<Callout tone="danger" compact flat>x</Callout>')).toEqual([]);
    });
});

describe("the footer's buttons never wrap inside themselves (#3128 point 5)", () => {
    const footers: [string, () => string][] = [
        ["explain", () => render()],
        ["plan", () => render({ v: { step: "merge" } })],
        ["plan with the rebase", () => render({ v: { step: "merge" }, plan: conflictPlan(), host: rebaseHost() })],
        ["stacked", () => render({ v: { step: "merge" }, plan: stackedPlan() })],
        ["running", () => render({ v: { step: "merge" }, merge: record("waitingci", { code: "waitingci", minutes: 2 }) })],
        ["failed", () => render({ v: { step: "merge" }, merge: record("failed", { code: "mergeerror" }) })],
        ["headmoved", () => render({ merge: record("refused", { refused: "headmoved" }), v: { step: "merge" } })],
        ["merged in a sheet", () => render({ merge: record("merged", { endedat: 2 }), cleanup: cleanup() })],
        ["merged in a tab", () => render({ merge: record("merged", { endedat: 2 }), cleanup: cleanup(), host: { inTab: true } })],
        ["Re-check in French", () => render({ v: { step: "merge" }, lang: "fr" })],
    ];

    const footerOf = (html: string) => html.slice(html.indexOf("data-dialog-buttons"));

    it.each(footers)("%s: every button keeps its icon beside its word", (_, make) => {
        const buttons = footerOf(make()).match(/<button[^>]*>/g) ?? [];
        expect(buttons.length).toBeGreaterThan(0);
        for (const b of buttons) {
            expect(b).toContain("whitespace-nowrap");
            expect(b).toContain("shrink-0");
        }
    });

    it("lays Re-check's icon and word in a row, not one above the other", () => {
        const html = render({ v: { step: "merge" } });
        const recheck = button(html, "validate-recheck");
        expect(recheck).toContain("flex");
        expect(recheck).toContain("items-center");
        expect(html).not.toContain("mr-1 inline h-3 w-3");
    });

    it("lets the footer wrap by whole buttons", () => {
        const frame = readFileSync(join(__dirname, "..", "dialog-frame.tsx"), "utf8");
        expect(frame).toMatch(/data-dialog-buttons\s+className="[^"]*\bflex-wrap\b/);
    });
});

describe("one live region speaks in the window (#3128 review point 11)", () => {
    const States: [string, () => string][] = [
        ["the explanation being written", () => render({ v: { explanation: { state: "writing", lang: "en" } } })],
        ["an explanation that failed", () => render({ v: { explanation: { state: "failed", lang: "en" } } })],
        ["plan", () => render({ v: { step: "merge" } })],
        ["a plan being read", () => render({ v: { step: "merge", plan: undefined } })],
        ["a merge that runs", () => render({ v: { step: "merge" }, merge: record("waitingci", { code: "waitingci", minutes: 2 }) })],
        ["a merge that ended", () => render({ v: { step: "merge" }, merge: record("failed", { code: "mergeerror" }) })],
        ["a cleanup that runs", () => render({ merge: { ...record("merged", { endedat: 2 }), cleanuprunning: true } })],
        ["a cleanup that ended", () => render({ merge: record("merged", { endedat: 2 }), cleanup: cleanup() })],
        [
            "a rebase asked",
            () => render({ v: { step: "merge", rebase: { phase: "asking" } }, plan: conflictPlan(), host: rebaseHost() }),
        ],
    ];

    it.each(States)("%s: one announce region, no other status or live region", (_, make) => {
        const html = make();
        expect(html.match(/data-testid="validate-announce"/g) ?? []).toHaveLength(1);
        expect(html.match(/aria-live="polite"/g) ?? []).toHaveLength(1);
        expect(html.match(/role="status"/g) ?? []).toHaveLength(1);
    });

    it("says in that region what changes: the explanation, the merge's state, the cleanup's heading, the rebase asked", () => {
        const writing = render({ v: { explanation: { state: "writing", lang: "en" } } });
        expect(writing).toMatch(/data-testid="validate-announce">[^<]*The explanation is being written/);
        expect(writing).toContain('data-note="writing"');
        const running = render({ v: { step: "merge" }, merge: record("waitingci", { code: "waitingci", minutes: 2 }) });
        expect(running).toMatch(/data-testid="validate-announce">[^<]*Waiting for/);
        const done = render({ merge: record("merged", { endedat: 2 }), cleanup: cleanup() });
        expect(done).toMatch(/data-testid="validate-announce">[^<]*Merged, and everything is put away/);
        const asking = render({ v: { step: "merge", rebase: { phase: "asking" } }, plan: conflictPlan(), host: rebaseHost() });
        expect(asking).toMatch(/data-testid="validate-announce">[^<]*Asking/);
    });
});
