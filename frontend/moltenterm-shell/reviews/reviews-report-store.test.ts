// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

import { globalStore } from "@/app/store/jotaiStore";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BatchItem, BatchRun } from "./reviews-batch-model";
import type { ReviewPr, ReviewsAnswer } from "./reviews-model";
import type { QueueMemory } from "./reviews-queue-model";
import { ReportLedger } from "./reviews-report-ledger";
import { DismissTries, MergeReports } from "./reviews-report-store";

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

function openView(storage: FakeStorage): MergeReports {
    return MergeReports.make({
        ledger: new ReportLedger({ storage: () => storage as unknown as Storage, now: () => Now }),
        now: () => Now,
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
    // A view of its own, with the page's storage of its own (a restart empties it), or the one every view shares.
    const open = (shared = false) => {
        const view = openView(shared ? storage : new FakeStorage());
        views.push(view);
        return view;
    };

    beforeEach(() => {
        views = [];
        storage = new FakeStorage();
        fakes.runs = {};
        fakes.dismiss = vi.fn(async (r: unknown) => r);
        fakes.askRebase = vi.fn(async () => ({ kind: "sent" }));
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

    it("brings nothing back from a feed that comes late, after the message was read", () => {
        const items = [item(4412), item(4415)];
        const a = open();
        readMerged(a);
        a.close(Dir);
        expect(shown(a)).toBeNull();
        readMerged(a);
        a.noteRun(Dir, run(items));
        expect(shown(a)).toBeNull();
        const b = open();
        b.noteRun(Dir, run(items));
        expect(shown(b)).not.toBeNull();
        b.close(Dir);
        readMerged(b);
        expect(shown(b)).toBeNull();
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

    it("tells nothing while the queue runs, and gives one message of the whole run once it ends", () => {
        const running = run([item(4412), item(4415, { state: "queued" })], { state: "running" });
        const view = open();
        view.noteRun(Dir, running);
        readMerged(view, [4412], (n) => running.items.some((it) => it.number === n));
        expect(shown(view)).toBeNull();
        expect(view.held[Dir].merged).toEqual([4412]);
        const ended = run([item(4412), item(4415)]);
        view.noteRun(Dir, ended);
        const report = shown(view);
        expect(report.merged.sort()).toEqual([4412, 4415]);
        expect(report.needs.map((n) => n.number)).toEqual([4416]);
        expect(view.held[Dir]).toBeUndefined();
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

    it("hands the rebases over, closes on success, and keeps what could not be asked", async () => {
        const view = open();
        readMerged(view, [4412]);
        await view.handOver(Dir, "acme/shop", Conflicting);
        expect(fakes.askRebase).toHaveBeenCalledWith(Dir, Conflicting[0], "acme/shop", 4412);
        expect(shown(view)).toBeNull();

        const failing = open();
        readMerged(failing, [4412]);
        fakes.askRebase = vi.fn(async () => ({ kind: "failed", text: { key: "reviews.mergeReport.close" } }));
        await failing.handOver(Dir, "acme/shop", Conflicting);
        const kept = shown(failing);
        expect(kept.needs).toEqual([]);
        expect(kept.failures).toHaveLength(1);

        const busy = open();
        readMerged(busy, [4412]);
        const agent = { name: "Bruno" };
        fakes.askRebase = vi.fn(async () => ({ busy: agent }));
        await busy.handOver(Dir, "acme/shop", Conflicting);
        expect(fakes.queueAsk).toHaveBeenCalledWith(Dir, Conflicting[0], "acme/shop", "rebase", agent, 4412);
        expect(shown(busy)).toBeNull();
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
});
