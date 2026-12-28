// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// FR-REV-038: what the coordinator's captures and the independent review of the first delivery asked for (#3128), drawn
// on invented data through review-validate-kit.tsx. Each describe names the point it covers.

import { describe, expect, it, vi } from "vitest";

vi.mock("react-dom", async (importOriginal) => ({
    ...(await importOriginal<typeof import("react-dom")>()),
    createPortal: (node: React.ReactNode) => node,
}));

const Reads = vi.hoisted(() => ({ merge: vi.fn(), queue: vi.fn(), plan: vi.fn() }));
vi.mock("./review-client", async (importOriginal) => ({
    ...(await importOriginal<typeof import("./review-client")>()),
    reviewMerge: Reads.merge,
    reviewMergePlan: Reads.plan,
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
import type { ReviewCleanupStepResult } from "./review-cleanup";
import type { ReviewMergeCheck } from "./review-client";
import { mergedFooter, mergedFooterOfHeading } from "./review-done";
import { headingTakesFocus, rebaseOffered } from "./review-validate-flow";
import { isRepeatedPress, pressProps } from "./review-press";
import { setExplanationSource } from "./review-explanation-source";
import { rebaseAfterRead, rebaseState, ReviewValidateModel, ReviewValidateState } from "./review-validate-model";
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

    it("gives every step a heading the window can focus", () => {
        for (const [file, step] of [
            ["review-validate-merge.tsx", "merge"],
            ["review-validate-cleanup.tsx", "cleanup"],
            ["review-validate-explain.tsx", "explain"],
        ]) {
            const source = readFileSync(join(__dirname, file), "utf8");
            expect(source, step).toMatch(/ref=\{headingRef\}[^>]*tabIndex=\{-1\}|tabIndex=\{-1\}[^>]*ref=\{headingRef\}|ref=\{headingRef\}\s+tabIndex=\{-1\}/);
        }
    });

    // The ring is an unlayered rule and Tailwind's `outline-none` is a utility in a layer: the ring won over the class, and
    // the headings of Explanation and Cleanup drew an orange outline when the window put the keyboard there (the captures
    // of 48e6757c7). The headings' own rule is unlayered too, and names headings only: a button or a link keeps its ring.
    describe("a heading the window focuses draws no ring (the review of 48e6757c7, point 8)", () => {
        const css = readFileSync(join(__dirname, "../moltenterm-shell.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
        const rules = [...css.matchAll(/(?<=^|\})\s*([^{}@][^{}]*)\{([^{}]*)\}/g)].map((m) => ({
            selector: m[1].replace(/\s+/g, " ").trim(),
            body: m[2].replace(/\s+/g, " ").trim(),
        }));
        const ring = rules.find((r) => r.selector === ":where(:focus-visible)");
        const heading = rules.find((r) => /tabindex="-1"\]:focus-visible$/.test(r.selector));

        it("has a rule for a heading focused by script, which turns the ring off", () => {
            expect(ring?.body).toContain("outline: 2px solid");
            expect(heading?.selector).toBe(':is(h1, h2, h3, h4, h5, h6)[tabindex="-1"]:focus-visible');
            expect(heading?.body).toBe("outline: none;");
        });

        it("has more weight than the ring, and none that reaches a button, a link or an input", () => {
            expect(heading?.selector).not.toMatch(/button|\ba\b|input|select|textarea|summary|\[role/);
            expect(css.indexOf(heading?.selector ?? "?")).toBeGreaterThan(css.indexOf(ring?.selector ?? "?"));
            // Outside every block and layer: as many braces closed as opened before it.
            const upTo = css.slice(0, css.indexOf(heading?.selector ?? "?"));
            expect((upTo.match(/\{/g) ?? []).length - (upTo.match(/\}/g) ?? []).length).toBe(0);
        });
    });
});

// The drawing of the branch joining its base shrinks with the window, the names on it do not (the captures of 48e6757c7:
// at 360 px "develop" touched the line and its node). The free margins of the 584 x 112 box are in percent of the width,
// the names are 16 px tall: the room the stylesheet adds must keep a name 4 px from the line and from the nodes at every
// width the window takes.
describe("the names of the route keep their distance at every width (the review of 48e6757c7, point 10)", () => {
    const css = readFileSync(join(__dirname, "review-validate.css"), "utf8");
    const room = css.match(/\.mt-vroute-room\s*\{\s*padding-top:\s*max\(0px,\s*calc\((\d+)px - ([\d.]+)%\)\);\s*padding-bottom:\s*max\(0px,\s*calc\((\d+)px - ([\d.]+)%\)\);/);
    const Label = 16;
    const Gap = 4;
    const Box = { width: 584, height: 112, branchTop: 34 - 2, startBottom: 84 + 6 + 1.5, endBottom: 84 + 8 + 1.5 };

    function room_(width: number) {
        const top = Math.max(0, Number(room?.[1]) - (Number(room?.[2]) / 100) * width);
        const bottom = Math.max(0, Number(room?.[3]) - (Number(room?.[4]) / 100) * width);
        return { top, bottom };
    }

    it("is a rule of the stylesheet, on the wrapper the component draws", () => {
        expect(room).not.toBeNull();
        const source = readFileSync(join(__dirname, "review-validate-merge.tsx"), "utf8");
        expect(source).toMatch(/className="mt-vroute-room relative w-full"[\s\S]*aspect-\[584\/112\]/);
    });

    it.each([240, 260, 286, 300, 326, 360, 420, 480, 560, 584])("keeps %i px clear above the branch and under the start node", (width) => {
        const scale = width / Box.width;
        const { top, bottom } = room_(width);
        // The branch's name is the first 16 px of the wrapper; the line of the branch is under the room and its margin.
        expect(top + Box.branchTop * scale - Label).toBeGreaterThanOrEqual(Gap);
        // The base's name is the last 16 px; the start node is the lowest thing over it, above the room.
        const nodeBottom = top + Box.startBottom * scale;
        const wrapper = top + Box.height * scale + bottom;
        expect(wrapper - Label - nodeBottom).toBeGreaterThanOrEqual(Gap);
    });

    it("adds nothing where the drawing already has the room, so a wide window keeps its height", () => {
        expect(room_(584)).toEqual({ top: 0, bottom: 0 });
        expect(room_(240).top).toBeGreaterThan(0);
        expect(room_(240).bottom).toBeGreaterThan(0);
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
        ["review-validate.tsx", /\.\.\.pressProps\("rebase", \(\) => fireAndForget\(\(\) => model\.askRebase\(\)\)\)/],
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
        const Actions = /onClick=\{[^}]*(model\.merge\(|model\.queue\(|model\.askRebase\(|askGroupMerge|actions\.onRemove|removeKeptWorktree|removeLeftover|onRemoveLeftover)/;
        for (const file of names) {
            expect(readFileSync(join(dir, file), "utf8"), file).not.toMatch(Actions);
        }
    });

    it("fails the scan for a button that merges on a bare click (the guard is not blind)", () => {
        const Actions = /onClick=\{[^}]*(model\.merge\(|model\.askRebase\()/;
        expect('<MoltenButton onClick={() => model.merge()}>').toMatch(Actions);
        expect('<MoltenButton onClick={() => fireAndForget(() => model.askRebase())}>').toMatch(Actions);
        expect('<MoltenButton {...pressProps("merge", () => model.merge())}>').not.toMatch(Actions);
    });

    // An assistive technology may send mouse events and no pointer event: the press is armed by either.
    it("acts on a click whose press the mouse began, with no pointer event", () => {
        let acted = 0;
        const rebase = pressProps("rebase", () => acted++);
        rebase.onMouseDown({ button: 0 });
        rebase.onClick(press());
        expect(acted).toBe(1);
        const other = pressProps("merge", () => acted++);
        other.onMouseDown({ button: 0 });
        rebase.onClick(press());
        expect(acted).toBe(1);
    });

    // A press that ends elsewhere never stays armed: the next click, of another button, is judged on its own.
    it.each([
        ["a pointer that left the button", (p: ReturnType<typeof pressProps>) => p.onPointerLeave()],
        ["a mouse that left the button", (p: ReturnType<typeof pressProps>) => p.onMouseLeave()],
        ["a touch that became a scroll", (p: ReturnType<typeof pressProps>) => p.onPointerCancel()],
        ["a key that lost the focus", (p: ReturnType<typeof pressProps>) => p.onBlur()],
        ["a context menu", (p: ReturnType<typeof pressProps>) => p.onContextMenu()],
    ])("does not swallow the next click after %s", (_why, end) => {
        let acted = 0;
        const first = pressProps("merge", () => {});
        const next = pressProps("rebase", () => acted++);
        first.onPointerDown({ button: 0 });
        first.onMouseDown({ button: 0 });
        end(first);
        next.onClick({ detail: 0, nativeEvent: { detail: 0 } });
        expect(acted).toBe(1);
        first.onKeyDown({ key: " " });
        end(first);
        next.onClick({ detail: 0 });
        expect(acted).toBe(2);
    });

    it("does not arm on a right click or a middle click", () => {
        let acted = 0;
        const first = pressProps("merge", () => {});
        const next = pressProps("rebase", () => acted++);
        first.onPointerDown({ button: 2 });
        first.onMouseDown({ button: 2 });
        first.onMouseDown({ button: 1 });
        next.onClick({ detail: 0 });
        expect(acted).toBe(1);
    });

    it("still ignores a click whose press began on another button, while that press is held", () => {
        let acted = 0;
        const first = pressProps("continue", () => {});
        const next = pressProps("merge", () => acted++);
        first.onPointerDown({ button: 0 });
        next.onClick({ detail: 0 });
        expect(acted).toBe(0);
    });

    it("gives the button the handlers that take a press back, whichever way it ends", () => {
        const props = Object.keys(pressProps("merge", () => {})).sort();
        expect(props).toEqual(
            ["onBlur", "onClick", "onContextMenu", "onKeyDown", "onMouseDown", "onMouseLeave", "onPointerCancel", "onPointerDown", "onPointerLeave"].sort()
        );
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

describe("the footer says what the heading says (the review of 48e6757c7, point 4)", () => {
    const footerOf = (html: string) => html.match(/data-testid="review-merged-line" data-state="(\w+)">([^<]*)</);
    const heading = (html: string) => html.match(/data-heading="(\w+)"/)?.[1];

    const Leftover = {
        "agent-worktree": {
            id: "agent-worktree",
            state: "done",
            code: "leftover",
            path: "/w/414",
            error: "rm: /w/414/dist: directory not empty",
        } as ReviewCleanupStepResult,
    };

    it("is not 'cleaned up' under 'over to you' when a folder was removed with files left", () => {
        for (const lang of ["en", "fr"] as const) {
            const html = render({ lang, merge: record("merged", { endedat: 2 }), cleanup: cleanup(Leftover) });
            expect(heading(html)).toBe("needs");
            const footer = footerOf(html);
            expect(footer?.[1]).toBe("needs");
            expect(footer?.[2]).not.toMatch(/cleaned up|nettoyée/);
        }
        expect(mergedFooter(record("merged", { endedat: 2 }), cleanup(Leftover))).toBe("needs");
    });

    it("follows the heading when only a row of the Cleanup asks for the developer", () => {
        const others = {
            "other-prs": {
                id: "other-prs",
                state: "done",
                code: "otherprs",
                base: "develop",
                unaffected: 4,
                conflicting: 1,
                prs: [
                    {
                        number: 417,
                        branch: "feature/417-footer",
                        url: "https://example.invalid/exemple/atelier/pull/417",
                        title: "Add the page number",
                        state: "skipped",
                        flag: "needs-agent",
                    },
                ],
            } as ReviewCleanupStepResult,
        };
        const html = render({ merge: record("merged", { endedat: 2 }), cleanup: cleanup(others) });
        expect(heading(html)).toBe("needs");
        expect(footerOf(html)?.[1]).toBe("needs");
        expect(footerOf(html)?.[2]).not.toMatch(/cleaned up/);
    });

    it("keeps one footer for every heading", () => {
        expect(mergedFooterOfHeading("running")).toBe("cleaning");
        expect(mergedFooterOfHeading("needs")).toBe("needs");
        expect(mergedFooterOfHeading("failed")).toBe("failed");
        expect(mergedFooterOfHeading("notrun")).toBe("failed");
        expect(mergedFooterOfHeading("done")).toBe("done");
        const clean = render({ merge: record("merged", { endedat: 2 }), cleanup: cleanup() });
        expect(heading(clean)).toBe("done");
        expect(footerOf(clean)?.[1]).toBe("done");
    });
});

describe("a late answer lands only in the opening it was asked for (the review of 48e6757c7, point 5)", () => {
    function deferred<T>() {
        let resolve!: (value: T) => void;
        let reject!: (reason: unknown) => void;
        const promise = new Promise<T>((res, rej) => {
            resolve = res;
            reject = rej;
        });
        return { promise, resolve, reject };
    }

    // Closed and opened again: another opening, with a window of its own.
    function reopen(model: ReviewValidateModel, over: Partial<ReviewValidateState> = {}) {
        model.closeValidate();
        globalStore.set(model.validateAtom, { open: true, loading: false, override: false, ...over });
    }

    const Written = { state: "ready", lang: "en", title: "A title", goal: "A goal", done: "What was done" } as const;
    const state = (model: ReviewValidateModel) => globalStore.get(model.validateAtom);

    it("keeps the explanation a former opening read out of the next one", async () => {
        const read = deferred<typeof Written>();
        setExplanationSource({ read: () => read.promise, ask: async () => null });
        try {
            const model = makeModel();
            const loading = model.loadExplanation();
            reopen(model);
            read.resolve(Written);
            await loading;
            expect(state(model).explanation).toBeUndefined();
        } finally {
            setExplanationSource(null);
        }
    });

    it("keeps the explanation a former opening asked out of the next one, and its end too", async () => {
        const ask = deferred<typeof Written>();
        setExplanationSource({ read: async () => null, ask: () => ask.promise });
        try {
            const model = makeModel();
            const asking = model.askExplanation("en");
            reopen(model, { explaining: true });
            ask.resolve(Written);
            await asking;
            expect(state(model).explanation).toBeUndefined();
            expect(state(model).explaining).toBe(true);
        } finally {
            setExplanationSource(null);
        }
    });

    it("keeps the failure of a former opening's ask out of the next one", async () => {
        const ask = deferred<typeof Written>();
        setExplanationSource({ read: async () => null, ask: () => ask.promise });
        try {
            const model = makeModel();
            const asking = model.askExplanation("en");
            reopen(model, { explaining: true });
            ask.reject(new Error("the agent is gone"));
            await asking;
            expect(state(model).explanation).toBeUndefined();
            expect(state(model).explaining).toBe(true);
        } finally {
            setExplanationSource(null);
        }
    });

    it("still lands the answer, the failure and the end in the opening that asked", async () => {
        const ask = deferred<typeof Written>();
        setExplanationSource({ read: async () => null, ask: () => ask.promise });
        try {
            const model = makeModel();
            const asking = model.askExplanation("en");
            expect(state(model).explaining).toBe(true);
            ask.resolve(Written);
            await asking;
            expect(state(model).explanation).toMatchObject({ state: "ready" });
            expect(state(model).explaining).toBe(false);
            const failing = deferred<typeof Written>();
            setExplanationSource({ read: async () => null, ask: () => failing.promise });
            const again = model.askExplanation("en");
            failing.reject(new Error("no"));
            await again;
            expect(state(model).explanation).toMatchObject({ state: "failed", lang: "en" });
        } finally {
            setExplanationSource(null);
        }
    });

    it("keeps the outcome of a former opening's rebase out of the next one", async () => {
        const ask = deferred<RebaseOutcome>();
        const model = makeModel({
            plan: conflictPlan(),
            host: { rebase: { ask: () => ask.promise, asked: () => null } },
        });
        const asking = model.askRebase();
        reopen(model, { plan: conflictPlan() });
        ask.resolve({ kind: "asked", name: "Ada", text: phrase("reviews.rebase.asked", { name: "Ada" }) });
        await asking;
        expect(state(model).rebase).toBeUndefined();
    });

    it("still keeps the outcome of the rebase in the opening that asked it", async () => {
        const ask = deferred<RebaseOutcome>();
        const model = makeModel({
            plan: conflictPlan(),
            host: { rebase: { ask: () => ask.promise, asked: () => null } },
        });
        const asking = model.askRebase();
        ask.resolve({ kind: "asked", name: "Ada", text: phrase("reviews.rebase.asked", { name: "Ada" }) });
        await asking;
        expect(state(model).rebase).toMatchObject({ phase: "asked", name: "Ada" });
    });
});

describe("a re-check that reads another head leaves the rebase asked behind (the review of 48e6757c7, point 6)", () => {
    const Moved = "c".repeat(40);
    const asked = {
        rebase: { phase: "asked", name: "Ada", text: phrase("reviews.rebase.asked", { name: "Ada" }) },
        rebasehead: "a".repeat(40),
    } as Pick<ReviewValidateState, "rebase" | "rebasehead">;

    it("clears the ask for another head, and keeps it for the same one, a wait, or no known head", () => {
        expect(rebaseAfterRead(asked, plan({ headoid: Moved }))).toEqual({ rebase: undefined, rebasehead: undefined });
        expect(rebaseAfterRead(asked, plan())).toEqual(asked);
        const waiting = { rebase: { phase: "asking" }, rebasehead: "a".repeat(40) } as typeof asked;
        expect(rebaseAfterRead(waiting, plan({ headoid: Moved }))).toEqual(waiting);
        const unknown = { rebase: asked.rebase } as typeof asked;
        expect(rebaseAfterRead(unknown, plan({ headoid: Moved }))).toEqual({ rebase: asked.rebase, rebasehead: undefined });
        expect(rebaseAfterRead({}, plan())).toEqual({ rebase: undefined, rebasehead: undefined });
    });

    it("brings the button back when the agent's pushed head still conflicts", async () => {
        const model = makeModel({
            plan: conflictPlan(),
            host: {
                rebase: {
                    ask: async () => ({ kind: "asked", name: "Ada", text: phrase("reviews.rebase.asked", { name: "Ada" }) }),
                    asked: () => null,
                },
            },
        });
        model.rowHead = plan().headoid;
        await model.askRebase();
        expect(globalStore.get(model.validateAtom)).toMatchObject({ rebase: { phase: "asked" }, rebasehead: plan().headoid });
        Reads.plan.mockReset();
        Reads.plan.mockResolvedValue(conflictPlan({ headoid: Moved }));
        await model.loadPlan();
        const after = globalStore.get(model.validateAtom);
        expect(after.rebase).toBeUndefined();
        expect(after.plan.headoid).toBe(Moved);
        expect(
            rebaseOffered({
                plan: after.plan,
                method: "rebase",
                override: false,
                record: null,
                locked: false,
                queued: false,
                held: false,
                asked: after.rebase != null,
                available: true,
            })
        ).toBe(true);
    });

    it("keeps the ask while the plan is read again on the same head", async () => {
        const model = makeModel({
            plan: conflictPlan(),
            host: {
                rebase: {
                    ask: async () => ({ kind: "asked", name: "Ada", text: phrase("reviews.rebase.asked", { name: "Ada" }) }),
                    asked: () => null,
                },
            },
        });
        await model.askRebase();
        Reads.plan.mockReset();
        Reads.plan.mockResolvedValue(conflictPlan());
        await model.loadPlan();
        expect(globalStore.get(model.validateAtom).rebase).toMatchObject({ phase: "asked" });
    });
});

describe("a kept folder is not told deleted a line below (the review of 48e6757c7, point 11)", () => {
    const KeptTree = {
        "agent-worktree": {
            id: "agent-worktree",
            state: "skipped",
            code: "kept",
            path: "/w/414",
        } as ReviewCleanupStepResult,
        "local-branch": {
            id: "local-branch",
            state: "skipped",
            code: "inkepttree",
            branch: "feature/414-pdf-logo",
            base: "develop",
        } as ReviewCleanupStepResult,
    };
    const folders = (html: string) => html.match(/<li[^>]*data-testid="validate-row-folders"[\s\S]*?<\/li>/)?.[0] ?? "";

    it("says the branch is kept with the folder it is in, as wavesrv reports it, and never deleted", () => {
        const html = folders(render({ merge: record("merged", { endedat: 2 }), cleanup: cleanup(KeptTree) }));
        const text = html.replace(/<[^>]+>/g, "|");
        expect(html).toContain('data-state="needs"');
        expect(text).toContain("The working folder is kept");
        expect(text).toContain("Kept with the agent worktree.");
        expect(text).not.toMatch(/(?<!origin\/)feature\/414-pdf-logo (was )?(deleted|removed)/);
    });

    it("has a preview that reports the branch under a kept folder the way wavesrv does", () => {
        const source = readFileSync(join(__dirname, "../../preview/previews/validate-window.preview.tsx"), "utf8");
        expect(source).toMatch(/State === "needs"\s*\?\s*\(\{ id: "local-branch", state: "skipped", code: "inkepttree"/);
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
