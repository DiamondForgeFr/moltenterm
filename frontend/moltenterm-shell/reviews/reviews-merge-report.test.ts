// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { I18nModel, t, tCount } from "../i18n/i18n";
import type { BatchItem, BatchRun } from "./reviews-batch-model";
import {
    answeredOf,
    joinReports,
    pruneReport,
    readOf,
    reportActions,
    reportIsEmpty,
    reportLeavesAlone,
    reportOfRead,
    reportOfRun,
    reportText,
    runAsks,
    sameReport,
    splitByRun,
    strongSegments,
    withoutRead,
    withoutTold,
    type MergeReport,
} from "./reviews-merge-report";
import type { ReviewPr, ReviewsAnswer } from "./reviews-model";
import type { QueueMemory } from "./reviews-queue-model";
import { ReportLedger } from "./reviews-report-ledger";

const Dir = "/atelier";
const Now = 1_800_000_000_000;
const words = { t, tc: tCount };

function pr(number: number, extra: Partial<ReviewPr> = {}): ReviewPr {
    return { number, title: `PR ${number}`, merge: "clean", draft: false, ...extra } as ReviewPr;
}

function item(number: number, extra: Partial<BatchItem> = {}): BatchItem {
    return {
        number,
        headref: `feature/${number}-x`,
        headoid: "h".repeat(40),
        title: `Title of ${number}`,
        ticket: number - 1000,
        state: "queued",
        ...extra,
    };
}

function run(items: BatchItem[], extra: Partial<BatchRun> = {}): BatchRun {
    return {
        id: "run-1",
        dir: Dir,
        repo: "acme/shop",
        base: "develop",
        state: "done",
        current: -1,
        items,
        ciruns: 0,
        startedat: Now - 600_000,
        endedat: Now - 1000,
        ...extra,
    };
}

const Group = (n: number, extra: Partial<BatchItem> = {}) => item(n, { source: "batch", ...extra });
const Merged = (n: number) => Group(n, { state: "merged" });

// The queue showed #4412, #4415 and #4417; #4412's merge puts #4416 (same lines) and the draft #4410 in conflict.
const Memory: QueueMemory = {
    numbers: [4412, 4415, 4417],
    impacts: {
        4412: [
            { number: 4416, paths: ["src/theme.ts"], pathcount: 1 },
            { number: 4410, paths: [], pathcount: 0 },
        ],
        4415: [],
        4417: [],
    },
    ids: { 4412: 3412, 4415: 3415, 4416: 3416, 4417: 3417, 4410: 3410 },
};

function answerOf(merged: number[], githubat = 42): ReviewsAnswer {
    return {
        dir: Dir,
        state: "ok",
        target: "develop",
        ready: [],
        drafts: [],
        merged: merged.map((number) => ({ number, title: `Merged ${number}`, url: "", mergedat: "" }) as never),
        githubat,
    };
}

const Listed = [pr(4416, { merge: "conflicts" }), pr(4410, { draft: true, merge: "conflicts" })];

function read(merged: number[], listed = Listed): MergeReport {
    return reportOfRead(Memory, answerOf(merged), listed);
}

function worded(report: MergeReport): string {
    return reportText(words, report).text;
}

describe("the merge report from GitHub's list (#3122)", () => {
    beforeEach(() => I18nModel.getInstance().setLanguageSetting("en"));

    it("tells the steps that left the list as merged, with the PRs their merge puts in conflict, drafts apart", () => {
        const report = read([4412]);
        expect(report.merged).toEqual([4412]);
        expect(report.needs).toEqual([{ number: 4416, after: 4412, paths: ["src/theme.ts"], pathcount: 1 }]);
        expect(report.drafts).toEqual([{ number: 4410, after: 4412, paths: [], pathcount: 0 }]);
        expect(report.read).toBe(42);
        expect(report.titles[4412]).toBe("Merged 4412");
        expect(worded(report)).toBe(
            "PR #4412 merged into develop. PR #4416 touches the same lines as PR #4412: it now needs a rebase. Draft now in conflict with develop: PR #4410."
        );
    });

    it("says nothing when no queued step merged, and never about a PR still listed", () => {
        expect(read([])).toBeNull();
        expect(reportOfRead(null, answerOf([4412]), Listed)).toBeNull();
        expect(read([4412], [pr(4412), ...Listed])).toBeNull();
    });

    it("keeps a PR that GitHub still computes, drops one it says is clean or only behind, and one the queue rebases", () => {
        expect(read([4412], [pr(4416, { merge: "unknown" }), Listed[1]]).needs.map((n) => n.number)).toEqual([4416]);
        expect(read([4412], [pr(4416, { merge: "clean" }), Listed[1]]).needs).toEqual([]);
        expect(read([4412], [pr(4416, { merge: "behind" }), Listed[1]]).needs).toEqual([]);
        expect(reportOfRead(Memory, answerOf([4412]), Listed, (n) => n === 4416).needs).toEqual([]);
    });

    it("carries the time of the merge on the need it left, when GitHub gives one, so that an answer covers the merges up to it", () => {
        const at = "2026-12-26T10:00:00Z";
        const answer = answerOf([4412]);
        answer.merged[0].mergedat = at;
        const report = reportOfRead(Memory, answer, Listed);
        expect(report.needs[0].mergedat).toBe(Date.parse(at));
        expect(read([4412]).needs[0].mergedat).toBeUndefined();
        const clock = { now: Date.parse(at) + 60_000 };
        const items = new Map<string, string>();
        const storage = {
            getItem: (key: string) => items.get(key) ?? null,
            setItem: (key: string, value: string) => void items.set(key, value),
        };
        const l = new ReportLedger({ storage: () => storage as unknown as Storage, now: () => clock.now });
        l.markRead(Dir, { merged: [4412], needs: [{ number: 4416, after: 4415 }] });
        expect(withoutRead(report, Dir, l.view())).toBeNull();
        const later: MergeReport = { ...report, needs: [{ ...report.needs[0], mergedat: clock.now + 1 }] };
        expect(withoutRead(later, Dir, l.view()).needs).toHaveLength(1);
    });

    it("never claims that nothing needs a rebase: a message without a need says only what merged", () => {
        const text = worded(read([4412], [pr(4416, { merge: "clean" })]));
        expect(text).toBe("PR #4412 merged into develop.");
        expect(text).not.toMatch(/rebase/);
    });

    it("words several merges in a list, with the PR's own number and never the ticket's", () => {
        const report = read([4412, 4415, 4417]);
        expect(report.ids[4412]).toBe(3412);
        const text = worded(report);
        expect(text.startsWith("PR #4412, PR #4415 and PR #4417 merged into develop.")).toBe(true);
        expect(text).not.toContain("3412");
        expect(text).not.toContain("3416");
        expect(worded(read([4412, 4415]))).toContain("PR #4412 and PR #4415 merged into develop.");
    });

    it("shows the merged PR's title only under a single merge", () => {
        expect(reportText(words, read([4412])).sub).toBe("Merged 4412");
        expect(reportText(words, read([4412, 4415])).sub).toBe("");
    });
});

describe("the merge report from the merge queue's run (#3122)", () => {
    beforeEach(() => I18nModel.getInstance().setLanguageSetting("en"));

    it("tells a group merge that merged everything, and leaves by itself", () => {
        const report = reportOfRun(run([Merged(4412), Merged(4415), Merged(4417)]), Now);
        expect(report.merged).toEqual([4412, 4415, 4417]);
        expect(worded(report)).toBe("Group merge finished: PR #4412, PR #4415 and PR #4417 merged into develop.");
        expect(reportLeavesAlone(report)).toBe(true);
        expect(reportActions(report).actions).toEqual([]);
    });

    it("calls a queue of validated PRs a merge queue, and counts a PR merged elsewhere as merged", () => {
        const items = [item(4412, { state: "merged" }), item(4415, { state: "skipped", reason: "mergedaway" })];
        const report = reportOfRun(run(items), Now);
        expect(worded(report)).toBe("Merge queue finished: PR #4412 and PR #4415 merged into develop.");
        expect(reportLeavesAlone(report)).toBe(true);
    });

    it("says what a stopped queue merged, why a PR was set aside, and what it left unmerged, and stays", () => {
        const items = [
            Merged(4412),
            Group(4415, { state: "stopped", reason: "failing", names: ["e2e", "lint"] }),
            Group(4417, { state: "withdrawn", reason: "notreached" }),
        ];
        const report = reportOfRun(run(items), Now);
        expect(worded(report)).toBe(
            "Group merge stopped: PR #4412 merged into develop. PR #4415 is not merged: checks failing (e2e, lint). PR #4417 was not merged."
        );
        expect(reportLeavesAlone(report)).toBe(false);
        expect(reportActions(report)).toEqual({ actions: ["goTo", "close"], goTo: 4415 });
    });

    it("words a reason with no short clause as the queue words it everywhere else", () => {
        const items = [Merged(4412), Group(4415, { state: "stopped", reason: "agentexited" })];
        expect(worded(reportOfRun(run(items), Now))).toBe(
            "Group merge stopped: PR #4412 merged into develop. PR #4415 is not merged. The agent's session ended before it pushed."
        );
    });

    it("tells a single PR the queue could not merge, with the rule that blocks it", () => {
        const report = reportOfRun(run([item(4415, { source: "validate", state: "skipped", reason: "blocked" })]), Now);
        expect(worded(report)).toBe("PR #4415 was not merged: GitHub blocks the merge (a review or a rule).");
        expect(reportActions(report)).toEqual({ actions: ["goTo", "close"], goTo: 4415 });
        const twice = reportOfRun(
            run([
                item(4415, { source: "validate", state: "skipped", reason: "blocked" }),
                item(4417, { source: "validate", state: "stopped", reason: "closed" }),
            ]),
            Now
        );
        expect(worded(twice)).toBe(
            "Merge queue stopped: no PR merged. PR #4415 is not merged: GitHub blocks the merge (a review or a rule). PR #4417 is not merged: it was closed."
        );
    });

    it("stays when cancelled or interrupted, whatever merged, and says only what holds: not merged", () => {
        const left = [
            Group(4415, { state: "withdrawn", reason: "cancelled" }),
            Group(4417, { state: "withdrawn", reason: "cancelled" }),
        ];
        const cancelled = reportOfRun(run([Merged(4412), ...left], { state: "cancelled" }), Now);
        expect(worded(cancelled)).toBe(
            "Group merge cancelled: PR #4412 merged into develop. PR #4415 and PR #4417 were not merged."
        );
        expect(reportLeavesAlone(cancelled)).toBe(false);
        expect(reportActions(cancelled)).toEqual({ actions: ["goTo", "close"], goTo: 4415 });
        const none = reportOfRun(run(left, { state: "cancelled" }), Now);
        expect(worded(none)).toBe("Group merge cancelled: no PR merged. PR #4415 and PR #4417 were not merged.");
        const interrupted = reportOfRun(
            run([Merged(4412), Group(4415, { state: "queued", reason: "interrupted" })], { state: "interrupted" }),
            Now
        );
        expect(worded(interrupted)).toBe(
            "Group merge interrupted when MoltenTerm restarted: PR #4412 merged into develop. PR #4415 was not merged."
        );
        expect(reportLeavesAlone(interrupted)).toBe(false);
    });

    it("never says a PR was not reached, which is false for one the queue tried and failed before a cancel or a restart", () => {
        const tried = [
            Merged(4412),
            Group(4415, { state: "withdrawn", reason: "cancelled" }),
            Group(4417, { state: "skipped", reason: "interrupted" }),
            Group(4418, { state: "withdrawn", reason: "notreached" }),
        ];
        for (const state of ["cancelled", "interrupted"] as const) {
            const text = worded(reportOfRun(run(tried, { state }), Now));
            expect(text).not.toMatch(/reach/i);
            expect(text).toContain("PR #4415, PR #4417 and PR #4418 were not merged.");
        }
    });

    it("asks nothing for a stop another agent took over since, and says nothing of it", () => {
        const stopped = Group(4415, { state: "stopped", reason: "failing", names: ["e2e"] });
        const asking = reportOfRun(run([Merged(4412), stopped]), Now);
        expect(reportLeavesAlone(asking)).toBe(false);
        const taken = reportOfRun(run([Merged(4412), { ...stopped, superseded: true }]), Now);
        expect(reportLeavesAlone(taken)).toBe(true);
        expect(reportActions(taken).actions).toEqual([]);
        expect(worded(taken)).toBe("Group merge finished: PR #4412 merged into develop.");
        expect(reportOfRun(run([{ ...stopped, superseded: true }], { state: "cancelled" }), Now)).toBeNull();
    });

    it("says nothing while the queue runs, once the developer dismissed it, long after it ended, or of what they took out", () => {
        expect(reportOfRun(run([Merged(4412)], { state: "running" }), Now)).toBeNull();
        expect(reportOfRun(run([Merged(4412)], { state: "cancelling" }), Now)).toBeNull();
        expect(reportOfRun(run([Merged(4412)], { dismissed: true }), Now)).toBeNull();
        expect(reportOfRun(run([Merged(4412)], { endedat: Now - 8 * 24 * 60 * 60 * 1000 }), Now)).toBeNull();
        const withdrawn = [Group(4415, { state: "withdrawn", reason: "withdrawn", byyou: true })];
        expect(reportOfRun(run(withdrawn, { state: "cancelled" }), Now)).toBeNull();
        const mixed = reportOfRun(run([Merged(4412), ...withdrawn]), Now);
        expect(worded(mixed)).toBe("Group merge finished: PR #4412 merged into develop.");
        expect(reportLeavesAlone(mixed)).toBe(true);
    });

    it("carries the PR's number, never the ticket's, in every sentence", () => {
        const items = [
            Merged(4412),
            Group(4415, { state: "stopped", reason: "closed" }),
            Group(4417, { state: "withdrawn", reason: "notreached" }),
        ];
        const text = worded(reportOfRun(run(items), Now));
        expect(text).toContain("PR #4412");
        expect(text).toContain("PR #4415");
        expect(text).not.toMatch(/#3\d\d\d|#1\d\d\d/);
    });
});

describe("joining the two sources (#3122)", () => {
    const fromRun = () => reportOfRun(run([Merged(4412), Merged(4415)]), Now);
    const fromRead = () => read([4412, 4415]);

    it("gives one message with both sources in either order, and the same one", () => {
        const a = joinReports(fromRead(), fromRun());
        const b = joinReports(fromRun(), fromRead());
        for (const joined of [a, b]) {
            expect(joined.merged.sort()).toEqual([4412, 4415]);
            expect(joined.needs.map((n) => n.number)).toEqual([4416]);
            expect(joined.drafts.map((n) => n.number)).toEqual([4410]);
            expect(joined.run.id).toBe("run-1");
        }
        expect(worded(a)).toBe(worded(b));
    });

    it("is the shown message itself when a source says again what it said, so nothing starts again", () => {
        const first = joinReports(null, fromRead());
        expect(joinReports(first, fromRead())).toBe(first);
        const joined = joinReports(first, fromRun());
        expect(joined).not.toBe(first);
        expect(joined.seq).toBe(first.seq + 1);
        expect(joinReports(joined, fromRun())).toBe(joined);
        expect(joinReports(joined, null)).toBe(joined);
        expect(joinReports(null, null)).toBeNull();
    });

    it("gains a second merge, and drops a need that merged meanwhile", () => {
        const first = read([4412]);
        const second: MergeReport = {
            ...read([4415]),
            needs: [{ number: 4412, after: 4415, paths: [], pathcount: 0 }],
        };
        const joined = joinReports(first, second);
        expect(joined.merged).toEqual([4412, 4415]);
        expect(joined.needs.map((n) => n.number)).toEqual([4416]);
        expect(joined.seq).toBe(first.seq + 1);
    });

    it("keeps its buttons when a second merge joins a queue that stopped, or a rebase to hand over", () => {
        const stopped = reportOfRun(run([Merged(4412), Group(4415, { state: "stopped", reason: "failing" })]), Now);
        const joined = joinReports(stopped, read([4417]));
        expect(reportLeavesAlone(joined)).toBe(false);
        expect(reportActions(joined)).toEqual({ actions: ["goTo", "close"], goTo: 4415 });
        expect(worded(joined)).toContain("PR #4417 merged into develop.");
        const withNeed = joinReports(read([4412]), read([4415]));
        expect(reportActions(withNeed).actions).toEqual(["handOver", "later"]);
        const failed: MergeReport = { ...read([4412]), needs: [], failures: [{ key: "reviews.mergeReport.close" }] };
        expect(reportActions(joinReports(failed, read([4415])))).toEqual({ actions: ["close"] });
        expect(joinReports(failed, read([4415])).failures).toHaveLength(1);
    });

    it("takes the newer run when another one ended on the same message", () => {
        const older = reportOfRun(run([Merged(4412)], { id: "a", endedat: Now - 5000 }), Now);
        const newer = reportOfRun(run([Merged(4415)], { id: "b", endedat: Now - 1000 }), Now);
        expect(joinReports(older, newer).run.id).toBe("b");
        expect(joinReports(newer, older).run.id).toBe("b");
    });

    it("holds a read's merges of a queue that still runs, and lets the rest through, and every rebase need with it", () => {
        const report = read([4412, 4415]);
        const { free, held } = splitByRun(report, (n) => n === 4412);
        expect(free.merged).toEqual([4415]);
        expect(free.needs.map((n) => n.number)).toEqual([4416]);
        expect(free.drafts).toEqual([]);
        expect(held.merged).toEqual([4412]);
        expect(held.needs).toEqual([]);
        expect(held.drafts.map((n) => n.number)).toEqual([4410]);
        expect(splitByRun(report, () => false).held).toBeNull();
        expect(splitByRun(null, () => true)).toEqual({ free: null, held: null });
    });

    it("holds a run's merges alone when nothing asks anything of the developer, and says its need at once when one does", () => {
        const quiet = read([4412], [pr(4416, { merge: "clean" })]);
        expect(splitByRun(quiet, () => true).free).toBeNull();
        expect(splitByRun(quiet, () => true).held.merged).toEqual([4412]);
        const asking = splitByRun(read([4412]), () => true);
        expect(asking.free.merged).toEqual([]);
        expect(asking.free.needs.map((n) => n.number)).toEqual([4416]);
        expect(asking.held.merged).toEqual([4412]);
        expect(worded(asking.free)).toBe("PR #4416 touches the same lines as PR #4412: it now needs a rebase.");
    });

    it("learns the read that struck its steps through when the run's end came first, whatever else it says", () => {
        const fromRun = reportOfRun(run([Merged(4412), Merged(4415)]), Now);
        const fromRead = read([4412, 4415], [pr(4416, { merge: "clean" })]);
        expect(fromRun.ids).toBeUndefined();
        const joined = joinReports(fromRun, fromRead);
        expect(joined.ids[4412]).toBe(3412);
        expect(joined.read).toBe(42);
        expect(joined.seq).toBe(fromRun.seq);
        expect(joinReports(joined, fromRead)).toBe(joined);
        const first = joinReports(null, fromRead);
        expect(joinReports(first, fromRun)).not.toBe(first);
        expect(joinReports(first, fromRun).ids).toEqual(first.ids);
    });

    it("sees what the developer reads, and nothing else, as a difference", () => {
        expect(sameReport(read([4412]), read([4412]))).toBe(true);
        expect(sameReport(read([4412]), read([4412, 4415]))).toBe(false);
        expect(sameReport(null, null)).toBe(true);
        expect(sameReport(read([4412]), null)).toBe(false);
    });
});

describe("what was read is spent (#3122)", () => {
    function ledger() {
        const clock = { now: Now };
        const items = new Map<string, string>();
        const storage = {
            getItem: (key: string) => items.get(key) ?? null,
            setItem: (key: string, value: string) => void items.set(key, value),
        };
        return new ReportLedger({ storage: () => storage as unknown as Storage, now: () => clock.now });
    }

    it("brings nothing back from a source that speaks late, once the message was read", () => {
        const l = ledger();
        const joined = joinReports(read([4412, 4415]), reportOfRun(run([Merged(4412), Merged(4415)]), Now));
        expect(withoutRead(joined, Dir, l.view())).not.toBeNull();
        l.markRead(Dir, readOf(joined));
        expect(withoutRead(joined, Dir, l.view())).toBeNull();
        expect(withoutRead(reportOfRun(run([Merged(4412), Merged(4415)]), Now), Dir, l.view())).toBeNull();
        expect(withoutRead(read([4412, 4415]), Dir, l.view())).toBeNull();
    });

    it("keeps what is new: a second merge after the first was read, with the need of the first that nobody read", () => {
        const l = ledger();
        l.markRead(Dir, { merged: [4412] });
        const later = withoutRead(read([4412, 4415]), Dir, l.view());
        expect(later.merged).toEqual([4415]);
        expect(later.needs.map((n) => n.number)).toEqual([4416]);
        expect(later.drafts).toEqual([]);
    });

    it("shows a queue that asks something even when its merges were read, and never one that asks nothing", () => {
        const l = ledger();
        l.markRead(Dir, { merged: [4412] });
        const stopped = reportOfRun(run([Merged(4412), Group(4415, { state: "stopped", reason: "failing" })]), Now);
        expect(withoutRead(stopped, Dir, l.view()).run.id).toBe("run-1");
        const done = reportOfRun(run([Merged(4412)]), Now);
        expect(withoutRead(done, Dir, l.view())).toBeNull();
        l.markRead(Dir, { run: "run-1" });
        expect(withoutRead(stopped, Dir, l.view())).toBeNull();
    });

    it("tells one view that another read: a run read elsewhere takes its message away there", () => {
        const l = ledger();
        const stopped = reportOfRun(run([Group(4415, { state: "stopped", reason: "failing" })]), Now);
        expect(withoutRead(stopped, Dir, l.view())).not.toBeNull();
        l.markRead(Dir, { run: "run-1" });
        expect(withoutRead(stopped, Dir, l.view())).toBeNull();
    });
});

describe("a rebase need found after its merge was read is a message of its own (#3122)", () => {
    beforeEach(() => I18nModel.getInstance().setLanguageSetting("en"));
    afterEach(() => I18nModel.getInstance().setLanguageSetting("en"));

    function ledger() {
        const items = new Map<string, string>();
        const storage = {
            getItem: (key: string) => items.get(key) ?? null,
            setItem: (key: string, value: string) => void items.set(key, value),
        };
        return new ReportLedger({ storage: () => storage as unknown as Storage, now: () => Now });
    }

    const need = { number: 4416, after: 4412 };

    it("says that need alone: which PR, because of which merged one, and not the merge again", () => {
        const l = ledger();
        l.markRead(Dir, { merged: [4412, 4415], run: "run-1" });
        const alone = withoutRead(read([4412, 4415]), Dir, l.view());
        expect(alone.merged).toEqual([]);
        expect(alone.needs.map((n) => [n.number, n.after])).toEqual([[4416, 4412]]);
        expect(worded(alone)).toBe("PR #4416 touches the same lines as PR #4412: it now needs a rebase.");
        expect(reportText(words, alone).sub).toBe("");
        expect(reportText(words, alone).text).not.toMatch(/merged/);
        expect(reportActions(alone).actions).toEqual(["handOver", "later"]);
        expect(reportLeavesAlone(alone)).toBe(false);
    });

    it("shows that need once: read as Later or handed over, it is spent, and only that one", () => {
        const l = ledger();
        l.markRead(Dir, { merged: [4412] });
        expect(withoutRead(read([4412]), Dir, l.view()).needs).toHaveLength(1);
        l.markRead(Dir, { needs: [need] });
        expect(withoutRead(read([4412]), Dir, l.view())).toBeNull();
        const afterAnother: MergeReport = {
            ...read([4412]),
            needs: [{ number: 4416, after: 4415, paths: [], pathcount: 0 }],
        };
        expect(withoutRead(afterAnother, Dir, l.view()).needs).toHaveLength(1);
    });

    it("says nothing of a draft found late: nothing is asked of it, and its card carries the conflict", () => {
        const l = ledger();
        l.markRead(Dir, { merged: [4412], needs: [need] });
        expect(withoutRead(read([4412]), Dir, l.view())).toBeNull();
        const draftsOnly = read([4412], [Listed[1]]);
        expect(draftsOnly.drafts).toHaveLength(1);
        expect(withoutRead(draftsOnly, Dir, l.view())).toBeNull();
        const fresh = ledger();
        expect(withoutRead(draftsOnly, Dir, fresh.view()).drafts).toHaveLength(1);
    });

    it("goes when the PR is no longer a need, and leaves nothing of the message", () => {
        const alone = withoutRead(read([4412]), Dir, ledger().view());
        const first = { ...alone, merged: [] as number[], drafts: [] as typeof alone.drafts };
        expect(reportIsEmpty(first)).toBe(false);
        const rebased = pruneReport(first, [pr(4416, { merge: "clean" })]);
        expect(rebased.needs).toEqual([]);
        expect(reportIsEmpty(rebased)).toBe(true);
        expect(reportIsEmpty(null)).toBe(true);
        expect(reportIsEmpty(read([4412]))).toBe(false);
    });

    it("keeps the lines of a hand-over only while a need is left to try again", () => {
        const report: MergeReport = { ...read([4412]), failures: [{ key: "reviews.mergeReport.close" }] };
        expect(pruneReport(report, [pr(4416, { merge: "conflicts" }), Listed[1]]).failures).toHaveLength(1);
        expect(pruneReport(report, [pr(4416, { merge: "clean" }), Listed[1]]).failures).toBeUndefined();
    });

    it("says a merge a queue run reports, once, even when its need was read before", () => {
        const l = ledger();
        l.markRead(Dir, { needs: [need] });
        const joined = joinReports(
            read([4412], [pr(4416, { merge: "conflicts" })]),
            reportOfRun(run([Merged(4412)]), Now)
        );
        const rest = withoutRead(joined, Dir, l.view());
        expect(rest.merged).toEqual([4412]);
        expect(rest.needs).toEqual([]);
        expect(worded(rest)).toBe("Group merge finished: PR #4412 merged into develop.");
    });
});

describe("answering the rebase needs does not read a stop (#3122)", () => {
    beforeEach(() => I18nModel.getInstance().setLanguageSetting("en"));

    const stop = (extra: Partial<BatchItem> = {}) =>
        Group(4430, { state: "stopped", reason: "failing", names: ["e2e"], ...extra });
    const withStop = (state: "done" | "cancelled" | "interrupted" = "done") =>
        joinReports(
            read([4412, 4415]),
            reportOfRun(
                run(
                    [Merged(4412), Merged(4415), state === "done" ? stop() : stop({ state: "skipped", reason: state })],
                    { state }
                ),
                Now
            )
        );
    const clean = () => joinReports(read([4412, 4415]), reportOfRun(run([Merged(4412), Merged(4415)]), Now));
    const need = { number: 4416, after: 4412 };
    const ledger = () => {
        const items = new Map<string, string>();
        const storage = {
            getItem: (key: string) => items.get(key) ?? null,
            setItem: (key: string, value: string) => void items.set(key, value),
        };
        return new ReportLedger({ storage: () => storage as unknown as Storage, now: () => Now });
    };

    it("asks something of the developer when the queue stopped, was cancelled or interrupted, and nothing when it ended whole", () => {
        expect(runAsks(withStop("done"))).toBe(true);
        expect(runAsks(withStop("cancelled"))).toBe(true);
        expect(runAsks(withStop("interrupted"))).toBe(true);
        expect(runAsks(clean())).toBe(false);
        expect(runAsks(read([4412]))).toBe(false);
        expect(runAsks(null)).toBe(false);
    });

    it("reads the merges and the needs it answered, and the run only when it asks nothing", () => {
        const stopped = answeredOf(withStop());
        expect(stopped.run).toBeUndefined();
        expect(stopped.merged).toEqual([4412, 4415]);
        expect(stopped.needs).toEqual([{ number: 4416, after: 4412 }]);
        expect(readOf(withStop()).run).toBe("run-1");
        expect(answeredOf(clean()).run).toBe("run-1");
    });

    it("leaves the stop alone once the needs and the merges were answered, with its own buttons and the same words", () => {
        const told = withStop();
        const rest = withoutTold(told, told);
        expect(rest.run.id).toBe("run-1");
        expect(rest.merged).toEqual([]);
        expect(rest.needs).toEqual([]);
        expect(rest.drafts).toEqual([]);
        expect(rest.seq).toBe(told.seq);
        expect(reportActions(rest)).toEqual({ actions: ["goTo", "close"], goTo: 4430 });
        expect(worded(rest)).toBe(
            "Group merge stopped: PR #4412 and PR #4415 merged into develop. PR #4430 is not merged: checks failing (e2e)."
        );
        expect(reportLeavesAlone(rest)).toBe(false);
    });

    it("keeps the stop of a cancelled or an interrupted queue the same way", () => {
        for (const state of ["cancelled", "interrupted"] as const) {
            const told = withStop(state);
            const rest = withoutTold(told, told);
            expect(rest.run.state).toBe(state);
            expect(reportActions(rest).actions).toEqual(["goTo", "close"]);
        }
    });

    it("leaves nothing of a queue that ended whole, as before", () => {
        const told = clean();
        expect(withoutTold(told, told)).toBeNull();
        expect(withoutTold(read([4412]), read([4412]))).toBeNull();
    });

    it("tells again only what joined while the answer was waited for, and keeps it unread", () => {
        const told = withStop();
        const joined: MergeReport = { ...told, merged: [...told.merged, 4417], seq: told.seq + 1 };
        const rest = withoutTold(joined, told);
        expect(rest.merged).toEqual([4417]);
        expect(rest.run.id).toBe("run-1");
        expect(rest.seq).toBe(joined.seq + 1);
        const newer = { ...told.run, id: "run-2", endedat: Now };
        const replaced = withoutTold({ ...told, run: newer }, told);
        expect(replaced.run.id).toBe("run-2");
        expect(replaced.seq).toBe(told.seq + 1);
    });

    it("drops the lines of a hand-over once another view read the needs, and keeps the stop", () => {
        const l = ledger();
        const failed: MergeReport = { ...withStop(), failures: [{ key: "reviews.mergeReport.close" }] };
        l.markRead(Dir, { merged: [4412, 4415], needs: [need] });
        const rest = withoutRead(failed, Dir, l.view());
        expect(rest.needs).toEqual([]);
        expect(rest.failures).toBeUndefined();
        expect(rest.run.id).toBe("run-1");
    });
});

describe("the button that goes to a PR (#3122)", () => {
    const stopped = () =>
        reportOfRun(
            run([
                Merged(4412),
                Group(4415, { state: "stopped", reason: "failing" }),
                Group(4417, { state: "withdrawn", reason: "cancelled" }),
            ]),
            Now
        );

    it("goes to the PR that was set aside, or else to one that was left, and only to one that has a card", () => {
        expect(reportActions(stopped())).toEqual({ actions: ["goTo", "close"], goTo: 4415 });
        expect(reportActions(stopped(), () => true)).toEqual({ actions: ["goTo", "close"], goTo: 4415 });
        expect(reportActions(stopped(), (n) => n === 4417)).toEqual({ actions: ["goTo", "close"], goTo: 4417 });
    });

    it("has no such button when no PR the queue left has a card to go to (closed, or hidden by the filter)", () => {
        expect(reportActions(stopped(), () => false)).toEqual({ actions: ["close"] });
        expect(reportActions(stopped(), (n) => n === 4412)).toEqual({ actions: ["close"] });
    });
});

describe("a rebase need goes once it is no longer one (#3122)", () => {
    it("keeps a PR that conflicts or is still computed, drops the one that is gone, rebased, or a draft now", () => {
        const report = read([4412]);
        const keep = pruneReport(report, [pr(4416, { merge: "conflicts" }), Listed[1]]);
        expect(keep).toBe(report);
        expect(pruneReport(report, [pr(4416, { merge: "unknown" }), Listed[1]])).toBe(report);
        const gone = pruneReport(report, [Listed[1]]);
        expect(gone.needs).toEqual([]);
        expect(gone.drafts).toHaveLength(1);
        expect(pruneReport(report, [pr(4416, { merge: "clean" }), Listed[1]]).needs).toEqual([]);
        expect(pruneReport(report, [pr(4416, { merge: "behind" }), Listed[1]]).needs).toEqual([]);
        expect(pruneReport(report, [pr(4416, { merge: "blocked" }), Listed[1]]).needs).toEqual([]);
        expect(pruneReport(report, [pr(4416, { draft: true, merge: "conflicts" }), Listed[1]]).needs).toEqual([]);
        expect(pruneReport(report, [Listed[0], pr(4410, { draft: true, merge: "clean" })]).drafts).toEqual([]);
        expect(pruneReport(null, [])).toBeNull();
    });

    it("lets a message that only held that need leave by itself", () => {
        const report = read([4412], [pr(4416, { merge: "conflicts" })]);
        expect(reportLeavesAlone(report)).toBe(false);
        const pruned = pruneReport(report, [pr(4416, { merge: "clean" })]);
        expect(reportLeavesAlone(pruned)).toBe(true);
        expect(worded(pruned)).toBe("PR #4412 merged into develop.");
    });

    it("leaves a draft alone: it is said apart and holds nothing back", () => {
        const report = read([4412], [pr(4416, { merge: "clean" }), Listed[1]]);
        expect(report.drafts).toHaveLength(1);
        expect(reportLeavesAlone(report)).toBe(true);
        expect(worded(report)).toBe("PR #4412 merged into develop. Draft now in conflict with develop: PR #4410.");
    });
});

describe("the words in French (#3122)", () => {
    beforeEach(() => I18nModel.getInstance().setLanguageSetting("fr"));
    afterEach(() => I18nModel.getInstance().setLanguageSetting("en"));

    it("reads the message with a no-break space before each colon", () => {
        expect(worded(read([4412], [pr(4416, { merge: "conflicts" })]))).toBe(
            "PR #4412 fusionnée dans develop. PR #4416 touche les mêmes lignes que PR #4412\u00a0: elle doit maintenant être rebasée."
        );
        expect(worded(read([4412, 4415, 4417], []))).toBe("PR #4412, PR #4415 et PR #4417 fusionnées dans develop.");
        const items = [
            Merged(4412),
            Group(4415, { state: "stopped", reason: "failing", names: ["e2e"] }),
            Group(4417, { state: "withdrawn", reason: "notreached" }),
        ];
        expect(worded(reportOfRun(run(items), Now))).toBe(
            "Fusion groupée arrêtée\u00a0: PR #4412 fusionnée dans develop. PR #4415 n'est pas fusionnée\u00a0: checks en échec (e2e). PR #4417 n'a pas été fusionnée."
        );
        expect(worded(read([4412], [Listed[1]]))).toBe(
            "PR #4412 fusionnée dans develop. Brouillon désormais en conflit avec develop\u00a0: PR #4410."
        );
    });
});

describe("strengthening the PRs named in a message (#3122)", () => {
    it("cuts the text where it names a PR, longest first, and never inside a longer number", () => {
        expect(strongSegments("PR #4412 and PR #44123 merged.", ["PR #4412", "PR #44123"])).toEqual([
            { text: "PR #4412", strong: true },
            { text: " and ", strong: false },
            { text: "PR #44123", strong: true },
            { text: " merged.", strong: false },
        ]);
        expect(strongSegments("PR #44123 merged.", ["PR #4412"])).toEqual([
            { text: "PR #44123 merged.", strong: false },
        ]);
        expect(strongSegments("Nothing to name.", [])).toEqual([{ text: "Nothing to name.", strong: false }]);
        expect(strongSegments("", ["PR #1"])).toEqual([{ text: "", strong: false }]);
    });

    it("names exactly the PRs the text names", () => {
        const text = reportText(words, read([4412]));
        expect(text.prs).toEqual(["PR #4412", "PR #4416", "PR #4410"]);
        for (const word of text.prs) {
            expect(text.text).toContain(word);
        }
    });
});
