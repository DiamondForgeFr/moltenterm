// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

import { globalStore } from "@/app/store/jotaiStore";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BatchItem, BatchRun } from "./reviews-batch-model";
import { reportActions } from "./reviews-merge-report";
import type { ReviewPr, ReviewsAnswer } from "./reviews-model";
import type { QueueMemory } from "./reviews-queue-model";
import { ReportLedger } from "./reviews-report-ledger";
import { DismissTries, JustHappenedMs, MergeReports } from "./reviews-report-store";

const fakes = vi.hoisted(() => ({
    runs: {} as Record<string, unknown>,
    dismiss: null as (run: unknown) => Promise<unknown>,
    askRebase: null as (...args: unknown[]) => Promise<unknown>,
    queueAsk: null as (...args: unknown[]) => void,
}));

vi.mock("./reviews-batch-client", () => ({
    BatchRuns: {
        getInstance: () => ({
            runOf: (dir: string, base: string) => fakes.runs[`${dir}|${base}`] ?? null,
            dismiss: (run: unknown) => fakes.dismiss(run),
        }),
    },
}));

vi.mock("./reviews-store", () => ({
    ReviewsModel: {
        getInstance: () => ({
            askRebase: (...args: unknown[]) => fakes.askRebase(...args),
            queueAsk: (...args: unknown[]) => fakes.queueAsk(...args),
        }),
    },
}));

const Dir = "/atelier";
const Now = 1_800_000_000_000;

function pr(number: number, extra: Partial<ReviewPr> = {}): ReviewPr {
    return { number, title: `PR ${number}`, merge: "clean", draft: false, ...extra } as ReviewPr;
}

function item(number: number, extra: Partial<BatchItem> = {}): BatchItem {
    return {
        number,
        headref: `feature/${number}-x`,
        headoid: "h".repeat(40),
        title: `Title of ${number}`,
        source: "batch",
        state: "merged",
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

const Memory: QueueMemory = {
    numbers: [4412, 4415],
    impacts: { 4412: [{ number: 4416, paths: ["src/theme.ts"], pathcount: 1 }], 4415: [] },
    ids: { 4412: 3412, 4415: 3415, 4416: 3416 },
};

const Conflicting = [pr(4416, { merge: "conflicts" })];

function answer(merged: number[], githubat = 42): ReviewsAnswer {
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

class FakeStorage {
    items = new Map<string, string>();
    getItem(key: string): string {
        return this.items.get(key) ?? null;
    }
    setItem(key: string, value: string) {
        this.items.set(key, value);
    }
}

function openView(storage: FakeStorage, clock: { now: number } = { now: Now }): MergeReports {
    return MergeReports.make({
        ledger: new ReportLedger({ storage: () => storage as unknown as Storage, now: () => clock.now }),
        now: () => clock.now,
    });
}

function shown(reports: MergeReports, dir = Dir) {
    return globalStore.get(reports.reportsAtom)[dir] ?? null;
}

// What the view does after a read of GitHub's list where #4412 and #4415 merged.
function readMerged(reports: MergeReports, merged = [4412, 4415], inRun: (n: number) => boolean = () => false) {
    reports.memories[Dir] = Memory;
    reports.noteRead(Dir, answer(merged), Conflicting, null, null, () => false, inRun);
}

describe("the merge report store (#3122)", () => {
    let views: MergeReports[];
    let storage: FakeStorage;
    // A view of its own, with a page storage of its own (a window of another profile), or the one every view shares.
    const open = (shared = false, clock?: { now: number }) => {
        const view = openView(shared ? storage : new FakeStorage(), clock);
        views.push(view);
        return view;
    };

    beforeEach(() => {
        views = [];
        storage = new FakeStorage();
        fakes.runs = {};
        fakes.dismiss = vi.fn(async (r: unknown) => r);
        fakes.askRebase = vi.fn(async () => ({ kind: "asked" }));
        fakes.queueAsk = vi.fn();
    });

    afterEach(() => {
        views.forEach((v) => v.stop());
    });

    it("gives one message when GitHub's list and the queue's run both speak, in either order", () => {
        const items = [item(4412), item(4415)];
        const a = open();
        readMerged(a);
        a.noteRun(Dir, run(items));
        const b = open();
        b.noteRun(Dir, run(items));
        readMerged(b);
        for (const view of [a, b]) {
            const report = shown(view);
            expect(report.merged.sort()).toEqual([4412, 4415]);
            expect(report.run.id).toBe("run-1");
            expect(report.needs.map((n) => n.number)).toEqual([4416]);
            expect(Object.keys(globalStore.get(view.reportsAtom))).toEqual([Dir]);
        }
    });

    it("strikes the merged steps through even when the queue's end came first and the read adds nothing to the words", () => {
        const view = open();
        view.noteRun(Dir, run([item(4412), item(4415)]));
        expect(shown(view).ids).toBeUndefined();
        view.memories[Dir] = Memory;
        view.noteRead(
            Dir,
            answer([4412, 4415], 77),
            [pr(4416, { merge: "clean" })],
            null,
            null,
            () => false,
            () => false
        );
        const report = shown(view);
        expect(report.read).toBe(77);
        expect(report.ids[4412]).toBe(3412);
        expect(report.seq).toBe(1);
    });

    it("brings nothing back from a feed that comes late, after the message was read, with its needs", () => {
        const items = [item(4412), item(4415)];
        const a = open();
        readMerged(a);
        a.close(Dir);
        expect(shown(a)).toBeNull();
        readMerged(a);
        a.noteRun(Dir, run(items));
        expect(shown(a)).toBeNull();
    });

    it("brings back only the rebase need from a read that comes late, after the queue's message was read", () => {
        const items = [item(4412), item(4415)];
        const b = open();
        b.noteRun(Dir, run(items));
        expect(shown(b)).not.toBeNull();
        b.close(Dir);
        readMerged(b);
        expect(shown(b).merged).toEqual([]);
        expect(shown(b).needs.map((n) => n.number)).toEqual([4416]);
        b.close(Dir);
        readMerged(b);
        expect(shown(b)).toBeNull();
    });

    it("tells a rebase need that GitHub finds after the message was read, on its own, and without the merge again", () => {
        const items = [item(4412), item(4415)];
        const view = open();
        view.noteRun(Dir, run(items));
        expect(shown(view).merged.sort()).toEqual([4412, 4415]);
        view.close(Dir);
        expect(shown(view)).toBeNull();
        readMerged(view);
        const alone = shown(view);
        expect(alone.merged).toEqual([]);
        expect(alone.run).toBeUndefined();
        expect(alone.needs.map((n) => [n.number, n.after])).toEqual([[4416, 4412]]);
        expect(alone.drafts).toEqual([]);
    });

    it("tells that need once: Later, or a hand-over, is remembered for it in every view, and for that need only", async () => {
        const here = open(true);
        const there = open(true);
        for (const view of [here, there]) {
            view.noteRun(Dir, run([item(4412), item(4415)]));
            view.close(Dir);
        }
        readMerged(here);
        readMerged(there);
        expect(shown(here).needs).toHaveLength(1);
        expect(shown(there).needs).toHaveLength(1);
        here.close(Dir);
        there.dropRead();
        expect(shown(there)).toBeNull();
        readMerged(here);
        readMerged(there);
        expect(shown(here)).toBeNull();
        expect(shown(there)).toBeNull();

        const handing = open(true);
        const other = open(true);
        const another = "/autre";
        for (const view of [handing, other]) {
            view.memories[another] = Memory;
            view.noteRead(
                another,
                answer([4412, 4415]),
                Conflicting,
                null,
                null,
                () => false,
                () => false
            );
        }
        await handing.handOver(another, "acme/shop", Conflicting);
        other.dropRead();
        expect(shown(handing, another)).toBeNull();
        expect(shown(other, another)).toBeNull();
        other.memories[another] = Memory;
        other.noteRead(
            another,
            answer([4412, 4415]),
            Conflicting,
            null,
            null,
            () => false,
            () => false
        );
        expect(shown(other, another)).toBeNull();
        other.memories[another] = {
            ...Memory,
            impacts: { 4412: [], 4415: [{ number: 4416, paths: [], pathcount: 0 }] },
        };
        other.noteRead(
            another,
            answer([4412, 4415], 43),
            Conflicting,
            null,
            null,
            () => false,
            () => false
        );
        expect(shown(other, another).needs.map((n) => [n.number, n.after])).toEqual([[4416, 4415]]);
    });

    describe("an answer covers the merges made up to it", () => {
        const Group = {
            numbers: [4412, 4415],
            impacts: {
                4412: [{ number: 4416, paths: ["src/a.ts"], pathcount: 1 }],
                4415: [{ number: 4416, paths: ["src/b.ts"], pathcount: 1 }],
            },
            ids: { 4412: 3412, 4415: 3415, 4416: 3416 },
        } as QueueMemory;
        const Stays = [pr(4415), pr(4416, { merge: "conflicts" })];

        function answerAt(merged: Record<number, number>, githubat: number): ReviewsAnswer {
            return {
                ...answer([], githubat),
                merged: Object.entries(merged).map(
                    ([number, at]) =>
                        ({
                            number: Number(number),
                            title: `Merged ${number}`,
                            url: "",
                            mergedat: new Date(at).toISOString(),
                        }) as never
                ),
            };
        }

        // A group merge GitHub tells in two reads: #4412 first, #4415 a minute later, both merged before the developer answered.
        function twoReads(view: MergeReports, secondMergedAt: number) {
            view.memories[Dir] = Group;
            view.noteRead(
                Dir,
                answerAt({ 4412: Now - 90_000 }, 1),
                Stays,
                null,
                null,
                () => false,
                () => false
            );
            expect(shown(view).needs.map((n) => [n.number, n.after])).toEqual([[4416, 4412]]);
            view.later(Dir);
            expect(shown(view)).toBeNull();
            view.noteRead(
                Dir,
                answerAt({ 4412: Now - 90_000, 4415: secondMergedAt }, 2),
                [Stays[1]],
                null,
                null,
                () => false,
                () => false
            );
        }

        it("asks nothing again for a PR put off, because of a merge that had already happened when it was", () => {
            const view = open(true, { now: Now });
            twoReads(view, Now - 30_000);
            expect(shown(view).merged).toEqual([4415]);
            expect(shown(view).needs).toEqual([]);
            expect(reportActions(shown(view)).actions).toEqual([]);
            const other = open(true, { now: Now });
            other.memories[Dir] = { ...Group, numbers: [4415] };
            other.noteRead(
                Dir,
                answerAt({ 4415: Now - 30_000 }, 3),
                [Stays[1]],
                null,
                null,
                () => false,
                () => false
            );
            expect(shown(other).needs).toEqual([]);
        });

        it("asks again when a later merge puts it in conflict again", () => {
            const view = open(true, { now: Now });
            twoReads(view, Now + 30_000);
            expect(shown(view).needs.map((n) => [n.number, n.after])).toEqual([[4416, 4415]]);
        });

        it("covers a PR handed over the same way", async () => {
            const view = open(true, { now: Now });
            view.memories[Dir] = Group;
            view.noteRead(
                Dir,
                answerAt({ 4412: Now - 90_000 }, 1),
                Stays,
                null,
                null,
                () => false,
                () => false
            );
            await view.handOver(Dir, "acme/shop", [Stays[1]]);
            expect(shown(view)).toBeNull();
            view.noteRead(
                Dir,
                answerAt({ 4412: Now - 90_000, 4415: Now - 30_000 }, 2),
                [Stays[1]],
                null,
                null,
                () => false,
                () => false
            );
            expect(shown(view).needs).toEqual([]);
            expect(shown(view).merged).toEqual([4415]);
        });
    });

    it("says nothing of a draft found after the message was read, and no merge again", () => {
        const view = open();
        view.noteRun(Dir, run([item(4412), item(4415)]));
        view.close(Dir);
        view.memories[Dir] = Memory;
        view.noteRead(
            Dir,
            answer([4412, 4415]),
            [pr(4416, { merge: "clean" }), pr(4410, { draft: true, merge: "conflicts" })],
            null,
            null,
            () => false,
            () => false
        );
        expect(shown(view)).toBeNull();
    });

    it("drops a need that was found alone when its PR is rebased, and nothing is left of the message", () => {
        const view = open();
        view.noteRun(Dir, run([item(4412), item(4415)]));
        view.close(Dir);
        readMerged(view);
        expect(shown(view).needs).toHaveLength(1);
        view.noteRead(
            Dir,
            answer([4412, 4415], 43),
            [pr(4416, { merge: "clean" })],
            null,
            null,
            () => false,
            () => false
        );
        expect(shown(view)).toBeNull();
    });

    it("keeps reporting and reading apart: what one view showed and nobody read still shows in another", () => {
        const here = open(true);
        const there = open(true);
        readMerged(here);
        expect(shown(here)).not.toBeNull();
        readMerged(there);
        expect(shown(there)).not.toBeNull();
        here.close(Dir);
        expect(shown(here)).toBeNull();
        expect(shown(there)).not.toBeNull();
        there.dropRead();
        expect(shown(there)).toBeNull();
    });

    it("shows a queue that ended while no window was open, once, and not again after it was read", () => {
        const ended = run([item(4412), item(4415)]);
        fakes.runs[`${Dir}|develop`] = ended;
        const view = open();
        view.noteRun(Dir, ended);
        expect(shown(view).run.id).toBe("run-1");
        view.close(Dir);
        expect(fakes.dismiss).toHaveBeenCalledTimes(1);
        view.noteRun(Dir, ended);
        expect(shown(view)).toBeNull();
        view.noteRun(Dir, { ...ended, dismissed: true });
        expect(shown(view)).toBeNull();
        const restarted = open();
        restarted.noteRun(Dir, { ...ended, dismissed: true });
        expect(shown(restarted)).toBeNull();
    });

    it("tells no merge while the queue runs, and gives one message of the whole run once it ends", () => {
        const running = run([item(4412), item(4415, { state: "queued" })], { state: "running" });
        const view = open();
        view.noteRun(Dir, running);
        readMerged(view, [4412], (n) => running.items.some((it) => it.number === n));
        expect(shown(view).merged).toEqual([]);
        expect(view.held[Dir].merged).toEqual([4412]);
        expect(view.held[Dir].needs).toEqual([]);
        const ended = run([item(4412), item(4415)]);
        view.noteRun(Dir, ended);
        const report = shown(view);
        expect(report.merged.sort()).toEqual([4412, 4415]);
        expect(report.needs.map((n) => n.number)).toEqual([4416]);
        expect(view.held[Dir]).toBeUndefined();
    });

    it("tells a rebase need as soon as it is known, even while the queue that merged its cause still runs", () => {
        const running = run([item(4412), item(4415, { state: "failed", reason: "failing" })], { state: "running" });
        const view = open(true);
        view.noteRun(Dir, running);
        readMerged(view, [4412], (n) => running.items.some((it) => it.number === n));
        const alone = shown(view);
        expect(alone.merged).toEqual([]);
        expect(alone.needs.map((n) => [n.number, n.after])).toEqual([[4416, 4412]]);
        view.close(Dir);
        const later = open(true);
        later.noteRun(Dir, { ...running, state: "interrupted", endedat: Now });
        const account = shown(later);
        expect(account.merged).toEqual([4412]);
        expect(account.needs).toEqual([]);
        expect(account.run.state).toBe("interrupted");
    });

    it("says what a queue that ended did, once, without telling again what was read while it ran", () => {
        const running = run([item(4412), item(4415, { state: "queued" })], { state: "running" });
        const view = open();
        view.noteRun(Dir, running);
        readMerged(view, [4412], (n) => running.items.some((it) => it.number === n));
        view.close(Dir);
        view.noteRun(Dir, run([item(4412), item(4415)]));
        const report = shown(view);
        expect(report.merged.sort()).toEqual([4412, 4415]);
        expect(report.needs).toEqual([]);
        expect(report.run.id).toBe("run-1");
    });

    it("lets Brokk smile at a merge when the read tells it, not when the queue's message comes", () => {
        const clock = { now: Now };
        const running = run([item(4412), item(4415, { state: "queued" })], { state: "running" });
        const view = open(false, clock);
        const told = () => globalStore.get(view.happenedAtom)[Dir]?.merged ?? [];
        view.noteRun(Dir, running);
        readMerged(view, [4412], (n) => running.items.some((it) => it.number === n));
        expect(shown(view).merged).toEqual([]);
        expect(told()).toEqual([4412]);
        clock.now += 1000;
        view.noteRun(Dir, run([item(4412), item(4415)], { endedat: clock.now - 10 }));
        expect(told().sort()).toEqual([4412, 4415]);
        view.noteRun(Dir, run([item(4412), item(4415)], { endedat: clock.now - 10 }));
        expect(told()).toHaveLength(2);
    });

    it("lets Brokk smile at a queue that ended while the app was open, not at one that ended before", () => {
        const clock = { now: Now + 60_000 };
        const view = open(false, clock);
        const told = () => globalStore.get(view.happenedAtom)[Dir]?.merged ?? [];
        const asleep = run([item(4412)], { id: "before", endedat: Now - 1000 });
        view.noteRun(Dir, asleep);
        expect(shown(view).run.id).toBe("before");
        expect(told()).toEqual([]);
        view.close(Dir);
        clock.now += 1000;
        const justNow = run([item(4415)], { id: "now", endedat: clock.now - 500 });
        view.noteRun(Dir, justNow);
        expect(shown(view).run.id).toBe("now");
        expect(told()).toEqual([4415]);
    });

    it("lets Brokk smile only at the merges made while the app was open, in a queue resumed after a restart", () => {
        const clock = { now: Now + 60_000 };
        const view = open(false, clock);
        const told = () => globalStore.get(view.happenedAtom)[Dir]?.merged ?? [];
        clock.now += 1000;
        const resumed = run(
            [
                item(4412, { endedat: Now - 5000 }),
                item(4415, { endedat: clock.now - 300 }),
                item(4417, { state: "stopped", reason: "failing", endedat: clock.now - 200 }),
            ],
            { endedat: clock.now - 100, resumedat: Now + 1000 }
        );
        view.noteRun(Dir, resumed);
        expect(shown(view).run.merged.sort()).toEqual([4412, 4415]);
        expect(told()).toEqual([4415]);
        const old = run([item(4430, { endedat: Now - 5000 })], { id: "run-old", endedat: clock.now - 100 });
        view.noteRun(Dir, old);
        expect(told()).toEqual([4415]);
    });

    it("does not smile at a queue it only learns of long after it ended, though the app was already open", () => {
        const clock = { now: Now };
        const view = open(false, clock);
        const told = () => globalStore.get(view.happenedAtom)[Dir]?.merged ?? [];
        const ended = run([item(4412)], { endedat: Now + 1000 });
        clock.now = Now + 1000 + JustHappenedMs + 1;
        view.noteRun(Dir, ended);
        expect(shown(view).merged).toEqual([4412]);
        expect(told()).toEqual([]);
    });

    it("never smiles at what a read does not show: no merge, nothing told", () => {
        const view = open();
        view.noteRead(
            Dir,
            answer([]),
            Conflicting,
            null,
            null,
            () => false,
            () => false
        );
        expect(globalStore.get(view.happenedAtom)).toEqual({});
    });

    it("lets a merge outside the running queue through at once", () => {
        const running = run([item(4415, { state: "queued" })], { state: "running" });
        const view = open();
        readMerged(view, [4412], (n) => running.items.some((it) => it.number === n));
        expect(shown(view).merged).toEqual([4412]);
    });

    it("drops a rebase need once the PR no longer conflicts or is gone, and the message may leave", () => {
        const view = open();
        readMerged(view, [4412]);
        expect(shown(view).needs).toHaveLength(1);
        view.noteRead(
            Dir,
            answer([4412], 43),
            [pr(4416, { merge: "clean" })],
            null,
            null,
            () => false,
            () => false
        );
        expect(shown(view).needs).toEqual([]);
        expect(shown(view).merged).toEqual([4412]);
        const gone = open();
        readMerged(gone, [4412]);
        gone.noteRead(
            Dir,
            answer([4412], 43),
            [],
            null,
            null,
            () => false,
            () => false
        );
        expect(shown(gone).needs).toEqual([]);
    });

    it("dismisses the run it read, only while that run is still the project's current one", () => {
        const ended = run([item(4412)]);
        fakes.runs[`${Dir}|develop`] = ended;
        const view = open();
        view.noteRun(Dir, ended);
        fakes.runs[`${Dir}|develop`] = run([item(4430, { state: "queued" })], { id: "run-2", state: "running" });
        view.close(Dir);
        expect(fakes.dismiss).not.toHaveBeenCalled();
        expect(shown(view)).toBeNull();
        const other = open();
        const older = run([item(4440)], { id: "run-3" });
        other.noteRun(Dir, older);
        fakes.runs[`${Dir}|develop`] = run([item(4441)], { id: "run-4" });
        other.close(Dir);
        expect(fakes.dismiss).not.toHaveBeenCalled();
    });

    it("loses nothing and repeats nothing when the dismissal fails: the message stays gone, and it is asked again at most once more", async () => {
        const ended = run([item(4412), Object.assign(item(4415), { state: "stopped", reason: "failing" })]);
        fakes.runs[`${Dir}|develop`] = ended;
        fakes.dismiss = vi.fn(async () => {
            throw new Error("wavesrv is away");
        });
        const log = vi.spyOn(console, "log").mockImplementation(() => {});
        const view = open();
        view.noteRun(Dir, ended);
        expect(shown(view)).not.toBeNull();
        view.close(Dir);
        expect(shown(view)).toBeNull();
        expect(fakes.dismiss).toHaveBeenCalledTimes(1);
        await Promise.resolve();
        for (let i = 0; i < 6; i++) {
            view.noteRun(Dir, ended);
            expect(shown(view)).toBeNull();
        }
        expect(fakes.dismiss).toHaveBeenCalledTimes(DismissTries);
        await vi.waitFor(() => expect(log).toHaveBeenCalledTimes(DismissTries));
        log.mockRestore();
    });

    it("hands the rebases over and leaves with them, whether the agent took it or is busy and will after its task", async () => {
        const view = open();
        readMerged(view, [4412]);
        await view.handOver(Dir, "acme/shop", Conflicting);
        expect(fakes.askRebase).toHaveBeenCalledWith(Dir, Conflicting[0], "acme/shop", 4412);
        expect(shown(view)).toBeNull();
        readMerged(view, [4412]);
        expect(shown(view)).toBeNull();

        const busy = open();
        readMerged(busy, [4412]);
        const agent = { name: "Bruno" };
        fakes.askRebase = vi.fn(async () => ({ kind: "info", busy: agent }));
        await busy.handOver(Dir, "acme/shop", Conflicting);
        expect(fakes.queueAsk).toHaveBeenCalledWith(Dir, Conflicting[0], "acme/shop", "rebase", agent, 4412);
        expect(shown(busy)).toBeNull();
    });

    it("keeps a rebase that could not be asked, with the line that says why, and what was told with it", async () => {
        const view = open(true);
        readMerged(view, [4412]);
        fakes.askRebase = vi.fn(async () => ({ kind: "failed", text: { key: "reviews.mergeReport.close" } }));
        await view.handOver(Dir, "acme/shop", Conflicting);
        const kept = shown(view);
        expect(kept.needs.map((n) => n.number)).toEqual([4416]);
        expect(kept.merged).toEqual([4412]);
        expect(kept.failures).toHaveLength(1);
        const other = open(true);
        readMerged(other, [4412]);
        expect(shown(other).needs).toHaveLength(1);
    });

    it("says why a rebase did not go when nothing was sent without a failure, and keeps it too", async () => {
        const view = open();
        readMerged(view, [4412]);
        fakes.askRebase = vi.fn(async () => ({ kind: "info", text: { key: "reviews.mergeReport.later" } }));
        await view.handOver(Dir, "acme/shop", Conflicting);
        expect(shown(view).needs).toHaveLength(1);
        expect(shown(view).failures).toHaveLength(1);
        expect(fakes.queueAsk).not.toHaveBeenCalled();
    });

    it("sends nothing and takes nothing away when the developer gives up the choice of an agent", async () => {
        const view = open(true);
        readMerged(view, [4412]);
        const before = shown(view);
        fakes.askRebase = vi.fn(async () => null);
        await view.handOver(Dir, "acme/shop", Conflicting);
        expect(shown(view)).toBe(before);
        expect(shown(view).failures).toBeUndefined();
        expect(fakes.queueAsk).not.toHaveBeenCalled();
        const other = open(true);
        readMerged(other, [4412]);
        expect(shown(other).needs).toHaveLength(1);
        expect(shown(other).merged).toEqual([4412]);
    });

    it("stops asking at the first choice the developer gives up, and keeps the ones it did not reach", async () => {
        const view = open();
        const second = pr(4418, { merge: "conflicts" });
        view.memories[Dir] = {
            ...Memory,
            impacts: {
                4412: [
                    { number: 4416, paths: ["a"], pathcount: 1 },
                    { number: 4418, paths: ["b"], pathcount: 1 },
                ],
                4415: [],
            },
        };
        const listed = [...Conflicting, second];
        view.noteRead(
            Dir,
            answer([4412, 4415]),
            listed,
            null,
            null,
            () => false,
            () => false
        );
        expect(shown(view).needs.map((n) => n.number)).toEqual([4416, 4418]);
        fakes.askRebase = vi.fn(async (...args: unknown[]) =>
            (args[1] as ReviewPr).number === 4416 ? { kind: "asked" } : null
        );
        await view.handOver(Dir, "acme/shop", listed);
        expect(fakes.askRebase).toHaveBeenCalledTimes(2);
        expect(shown(view).needs.map((n) => n.number)).toEqual([4418]);
        expect(shown(view).merged.sort()).toEqual([4412, 4415]);
    });

    it("leaves what joined the message while an agent was being chosen unread, and does not dismiss its run", async () => {
        const view = open(true);
        readMerged(view, [4412]);
        const second = { ...Memory, numbers: [4417], impacts: { 4417: [] }, ids: { 4417: 3417 } };
        let choose: (outcome: unknown) => void;
        fakes.askRebase = vi.fn(() => new Promise((resolve) => (choose = resolve)));
        const ended = run([item(4417)], { id: "run-2" });
        fakes.runs[`${Dir}|develop`] = ended;
        const pending = view.handOver(Dir, "acme/shop", Conflicting);
        view.memories[Dir] = second;
        view.noteRead(
            Dir,
            answer([4412, 4417], 43),
            Conflicting,
            null,
            null,
            () => false,
            () => false
        );
        view.noteRun(Dir, ended);
        expect(shown(view).merged.sort()).toEqual([4412, 4417]);
        expect(shown(view).run.id).toBe("run-2");
        choose({ kind: "asked" });
        await pending;
        const rest = shown(view);
        expect(rest.merged).toEqual([4417]);
        expect(rest.needs).toEqual([]);
        expect(rest.run.id).toBe("run-2");
        expect(fakes.dismiss).not.toHaveBeenCalled();
        expect(view.ledger.view().mergedRead(Dir, 4412)).toBe(true);
        expect(view.ledger.view().mergedRead(Dir, 4417)).toBe(false);
        expect(view.ledger.view().runRead(Dir, "run-2")).toBe(false);
        view.close(Dir);
        expect(fakes.dismiss).toHaveBeenCalledTimes(1);
    });

    it("takes a run read in another view away, with what was held for it", () => {
        const running = run([item(4412)], { state: "running" });
        const view = open();
        readMerged(view, [4412], () => true);
        expect(view.held[Dir]).toBeDefined();
        view.noteRun(Dir, { ...running, state: "done", dismissed: true });
        expect(view.held[Dir]).toBeUndefined();
        const shownView = open();
        const ended = run([Object.assign(item(4415), { state: "stopped", reason: "blocked" })]);
        shownView.noteRun(Dir, ended);
        expect(shown(shownView)).not.toBeNull();
        shownView.noteRun(Dir, { ...ended, dismissed: true });
        expect(shown(shownView)).toBeNull();
    });

    describe("a rebase to hand over next to a queue that asks something", () => {
        const stop = (state: "done" | "cancelled" | "interrupted") =>
            run(
                [
                    item(4412),
                    item(4415),
                    state === "done"
                        ? item(4430, { state: "stopped", reason: "failing", names: ["e2e"] })
                        : item(4430, { state: "skipped", reason: state }),
                ],
                { state }
            );

        // The message of a read that found a rebase need and of a queue that merged the same PRs and stopped.
        function withStop(view: MergeReports, state: "done" | "cancelled" | "interrupted" = "done") {
            const ended = stop(state);
            fakes.runs[`${Dir}|develop`] = ended;
            readMerged(view);
            view.noteRun(Dir, ended);
            return ended;
        }

        it.each(["done", "cancelled", "interrupted"] as const)(
            "answers the rebase with Later and keeps the message of the queue that %s, unread and not dismissed",
            (state) => {
                const here = open(true);
                const there = open(true);
                withStop(there, state);
                const ended = withStop(here, state);
                const before = shown(here);
                expect(before.needs).toHaveLength(1);
                expect(reportActions(before).actions).toEqual(["handOver", "later"]);
                here.later(Dir);
                const stays = shown(here);
                expect(stays.run.id).toBe(ended.id);
                expect(stays.merged).toEqual([]);
                expect(stays.needs).toEqual([]);
                expect(stays.drafts).toEqual([]);
                expect(stays.seq).toBe(before.seq);
                expect(reportActions(stays, () => true)).toEqual({ actions: ["goTo", "close"], goTo: 4430 });
                expect(fakes.dismiss).not.toHaveBeenCalled();
                const read = here.ledger.view();
                expect(read.mergedRead(Dir, 4412)).toBe(true);
                expect(read.mergedRead(Dir, 4415)).toBe(true);
                expect(read.needRead(Dir, 4416, 4412)).toBe(true);
                expect(read.runRead(Dir, ended.id)).toBe(false);
                there.dropRead();
                expect(shown(there).run.id).toBe(ended.id);
                expect(shown(there).needs).toEqual([]);
                expect(shown(there).merged).toEqual([]);
            }
        );

        it("brings nothing back when the sources speak again, and Close then reads the stop and dismisses it", () => {
            const view = open();
            const ended = withStop(view);
            view.later(Dir);
            const stays = shown(view);
            view.noteRun(Dir, ended);
            readMerged(view);
            expect(shown(view)).toBe(stays);
            view.close(Dir);
            expect(shown(view)).toBeNull();
            expect(fakes.dismiss).toHaveBeenCalledTimes(1);
            expect(view.ledger.view().runRead(Dir, ended.id)).toBe(true);
            view.noteRun(Dir, ended);
            readMerged(view);
            expect(shown(view)).toBeNull();
        });

        it("closes the whole message on Later when the queue ended whole, as it does without a queue", () => {
            const view = open();
            const ended = run([item(4412), item(4415)]);
            fakes.runs[`${Dir}|develop`] = ended;
            readMerged(view);
            view.noteRun(Dir, ended);
            expect(shown(view).needs).toHaveLength(1);
            view.later(Dir);
            expect(shown(view)).toBeNull();
            expect(fakes.dismiss).toHaveBeenCalledTimes(1);
            expect(view.ledger.view().runRead(Dir, ended.id)).toBe(true);
            const alone = open();
            readMerged(alone);
            alone.later(Dir);
            expect(shown(alone)).toBeNull();
            expect(fakes.dismiss).toHaveBeenCalledTimes(1);
            alone.later(Dir);
            expect(shown(alone)).toBeNull();
        });

        it("hands the rebase over and keeps the stop, unread and not dismissed, with its own buttons", async () => {
            const view = open(true);
            const ended = withStop(view);
            const before = shown(view);
            await view.handOver(Dir, "acme/shop", Conflicting);
            expect(fakes.askRebase).toHaveBeenCalledTimes(1);
            const stays = shown(view);
            expect(stays.run.id).toBe(ended.id);
            expect(stays.needs).toEqual([]);
            expect(stays.merged).toEqual([]);
            expect(stays.seq).toBe(before.seq);
            expect(reportActions(stays, () => true).actions).toEqual(["goTo", "close"]);
            expect(fakes.dismiss).not.toHaveBeenCalled();
            expect(view.ledger.view().runRead(Dir, ended.id)).toBe(false);
            expect(view.ledger.view().needRead(Dir, 4416, 4412)).toBe(true);
            const other = open(true);
            other.noteRun(Dir, ended);
            readMerged(other);
            expect(shown(other).needs).toEqual([]);
            expect(shown(other).run.id).toBe(ended.id);
        });

        it("keeps the stop and tells again what joined while an agent was being chosen", async () => {
            const view = open(true);
            const ended = withStop(view);
            const second = { ...Memory, numbers: [4417], impacts: { 4417: [] }, ids: { 4417: 3417 } };
            let choose: (outcome: unknown) => void;
            fakes.askRebase = vi.fn(() => new Promise((resolve) => (choose = resolve)));
            const pending = view.handOver(Dir, "acme/shop", Conflicting);
            view.memories[Dir] = second;
            view.noteRead(
                Dir,
                answer([4412, 4415, 4417], 43),
                Conflicting,
                null,
                null,
                () => false,
                () => false
            );
            const joined = shown(view);
            expect(joined.merged).toContain(4417);
            choose({ kind: "asked" });
            await pending;
            const rest = shown(view);
            expect(rest.merged).toEqual([4417]);
            expect(rest.run.id).toBe(ended.id);
            expect(rest.seq).toBe(joined.seq + 1);
            expect(fakes.dismiss).not.toHaveBeenCalled();
            expect(view.ledger.view().mergedRead(Dir, 4417)).toBe(false);
        });

        it("keeps the stop and the rebase that could not be asked, with its line, and reads neither", async () => {
            const view = open(true);
            const ended = withStop(view);
            const before = shown(view);
            fakes.askRebase = vi.fn(async () => ({ kind: "failed", text: { key: "reviews.mergeReport.close" } }));
            await view.handOver(Dir, "acme/shop", Conflicting);
            const kept = shown(view);
            expect(kept.needs.map((n) => n.number)).toEqual([4416]);
            expect(kept.failures).toHaveLength(1);
            expect(kept.run).toBe(before.run);
            expect(kept.merged).toEqual(before.merged);
            expect(fakes.dismiss).not.toHaveBeenCalled();
            expect(view.ledger.view().runRead(Dir, ended.id)).toBe(false);
            expect(view.ledger.view().needRead(Dir, 4416, 4412)).toBe(false);
            view.later(Dir);
            const stays = shown(view);
            expect(stays.run.id).toBe(ended.id);
            expect(stays.needs).toEqual([]);
            expect(stays.failures).toBeUndefined();
            expect(fakes.dismiss).not.toHaveBeenCalled();
        });

        it("keeps the stop when the developer gives up the choice of an agent, and changes nothing", async () => {
            const view = open(true);
            withStop(view);
            const before = shown(view);
            fakes.askRebase = vi.fn(async () => null);
            await view.handOver(Dir, "acme/shop", Conflicting);
            expect(shown(view)).toBe(before);
            expect(fakes.dismiss).not.toHaveBeenCalled();
        });
    });
});
