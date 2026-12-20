// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from "vitest";
import { buildLineMap, lineFingerprint } from "./line-map-build";
import type { LocalBuild } from "./line-map-builds";
import { layoutLine, layoutLineMap, lineMapVertical, terminusText } from "./line-map-geometry";
import { canSetUpRelease } from "./line-map-model";
import type { MissionGit, RawCommit } from "./mission-model";
import type { LineFacts, LineFix } from "./release-line-facts";

const NOW = new Date("2026-12-15T12:00:00Z").getTime();
const Day = 86_400_000;

function c(sha: string, date: string, subject: string, extra: Partial<RawCommit> = {}): RawCommit {
    return { sha, date, subject, parents: ["p" + sha], authordate: date, ...extra };
}

// develop newest first, and main with the last public release.
const Trunk = [
    c("d5555555aaaa", "2026-12-14T10:00:00Z", "feat(#2995): after the freeze"),
    c("d3333333aaaa", "2026-12-12T10:00:00Z", "fix(#3012): carried from the RC"),
    c("d2222222aaaa", "2026-12-10T09:00:00Z", "feat(#2979): the freeze commit"),
    c("d1111111aaaa", "2026-12-04T10:00:00Z", "feat(#2977): before the freeze"),
];

function makeGit(over: Partial<MissionGit> = {}): MissionGit {
    return {
        trunk: "develop",
        release: "main",
        remoteurl: "https://github.com/acme/app",
        branches: [
            { name: "main", sha: "m1", date: "2026-12-01T00:00:00Z", commits: [], fork: null },
            { name: "develop", sha: "d5555555aaaa", date: "2026-12-14T10:00:00Z", commits: Trunk, fork: null },
        ],
        tags: [
            { name: "v1.1.0", sha: "t110", date: "2026-12-03T00:00:00Z" },
            { name: "v1.2.0-1", sha: "d2222222aaaa", date: "2026-12-11T00:00:00Z" },
        ],
        merges: [],
        ahead: [],
        sincepublic: [],
        tagprefix: "v",
        ...over,
    };
}

function fix(over: Partial<LineFix> = {}): LineFix {
    return {
        ticket: 3012,
        title: "The gold reads a manifest with no branch",
        source: "pr",
        pr: 3013,
        prurl: "https://github.com/acme/app/pull/3013",
        sha: "f3012aaaaaaa",
        at: "2026-12-11T10:00:00Z",
        state: "carried",
        ref: "refs/pull/3013",
        ...over,
    };
}

function line(over: Partial<LineFacts> = {}): LineFacts {
    return {
        name: "rc-1.2.0",
        version: "1.2.0",
        trunk: "develop",
        commit: "f3024aaaaaaa",
        cut: "d2222222aaaa",
        cutdate: "2026-12-10T09:00:00Z",
        tickets: 16,
        fixes: [
            fix(),
            fix({ ticket: 3018, sha: "f3018aaaaaaa", at: "2026-12-13T10:00:00Z", state: "carrying", pr: 3019 }),
            fix({
                ticket: 3024,
                sha: "f3024aaaaaaa",
                at: "2026-12-15T08:00:00Z",
                state: "conflict",
                conflict: { files: ["list.ts"], branch: "fix/3024-carry", commits: ["f3024aaaaaaa"] },
            }),
        ],
        notontrunk: 2,
        toline: [],
        waiting: 1,
        waitingkinds: { feat: 1, fix: 0, other: 0 },
        ...over,
    };
}

describe("the RC's lane on the line map (FR-REL-010 AC-1)", () => {
    const model = buildLineMap({ git: makeGit(), line: line(), now: NOW, days: 14 });

    it("is the lane of the open RC, forked at the freeze commit, with each fix as a tick of its carry state", () => {
        expect(model.line).toMatchObject({
            name: "rc-1.2.0",
            version: "1.2.0",
            tag: "v1.2.0",
            closed: false,
            cut: "d2222222aaaa",
            forkAt: Date.parse("2026-12-10T09:00:00Z"),
        });
        expect(model.line.fixes.map((f) => [f.ticket, f.state])).toEqual([
            [3012, "carried"],
            [3018, "carrying"],
            [3024, "conflict"],
        ]);
        expect(model.line.fixes[0].url).toBe("https://github.com/acme/app/pull/3013");
        expect(model.line.fixes[2].conflict.files).toEqual(["list.ts"]);
    });

    it("takes the candidate tags of the RC off main and puts them on the lane, as stations", () => {
        expect(model.line.stations.map((s) => s.name)).toEqual(["v1.2.0-1"]);
        expect(model.stations.map((s) => s.name)).toEqual(["v1.1.0"]);
    });

    it("sends the route to the public release out of the RC, and offers no release set-up from it", () => {
        expect(model.terminus).toMatchObject({ fromLine: "1.2.0", tag: "v1.2.0" });
        expect(canSetUpRelease(model.terminus, null)).toBe(false);
        expect(terminusText(model).status).toBe("from RC 1.2.0");
    });

    it("changes its fingerprint when a fix changes state, and not when the facts the lane does not draw change", () => {
        const base = lineFingerprint(line());
        expect(lineFingerprint(line({ waiting: 99 }))).toBe(base);
        const moved = line();
        moved.fixes[2] = { ...moved.fixes[2], state: "carrying" };
        expect(lineFingerprint(moved)).not.toBe(base);
        expect(lineFingerprint(null)).toBe("");
    });
});

describe("a project with no open RC is as it was (AC-6)", () => {
    it("has no lane, keeps every station on main and routes to the release from develop", () => {
        const model = buildLineMap({ git: makeGit(), now: NOW, days: 14 });
        expect(model.line).toBeNull();
        expect(model.stations.map((s) => s.name)).toEqual(["v1.1.0", "v1.2.0-1"]);
        expect(model.terminus.fromLine).toBeUndefined();
    });

    it("gives the geometry no lane and no more room between main and develop", () => {
        const without = layoutLineMap(buildLineMap({ git: makeGit(), now: NOW, days: 14 }), { width: 900 });
        expect(without.rc).toBeNull();
        expect(lineMapVertical({ single: false, slantRoom: 60, rows: 2 }).rcOffset).toBeNull();
        expect(lineMapVertical({ single: false, slantRoom: 60, rows: 2, line: true }).lineGap).toBeGreaterThan(
            lineMapVertical({ single: false, slantRoom: 60, rows: 2 }).lineGap
        );
    });

    it("draws no lane for a project with a single branch", () => {
        const git = makeGit({ release: "develop" });
        expect(buildLineMap({ git, line: line(), now: NOW, days: 14 }).line).toBeNull();
    });
});

describe("a closed RC", () => {
    const merge = c("m9", "2026-12-14T09:00:00Z", "Merge pull request #9 from acme/rc-1.2.0", {
        parents: ["d3333333aaaa", "sideNine"],
    });
    const git = makeGit({
        branches: [
            { name: "main", sha: "m1", date: "2026-12-01T00:00:00Z", commits: [], fork: null },
            { name: "develop", sha: "m9", date: "2026-12-14T09:00:00Z", commits: [merge, ...Trunk], fork: null },
        ],
        merges: [
            {
                sha: "m9",
                date: "2026-12-14T09:00:00Z",
                subject: "Merge pull request #9 from acme/rc-1.2.0",
                fork: { sha: "d2222222aaaa", date: "2026-12-10T09:00:00Z" },
                commits: 3,
            },
        ],
    });
    const model = buildLineMap({ git, now: NOW, days: 14 });

    it("is drawn rejoining develop like a merged branch, named for its version", () => {
        expect(model.line).toMatchObject({ name: "rc-1.2.0", version: "1.2.0", closed: true, tag: "v1.2.0" });
        expect(model.line.forkAt).toBe(Date.parse("2026-12-10T09:00:00Z"));
        expect(model.line.closedAt).toBe(Date.parse("2026-12-14T09:00:00Z"));
        expect(model.line.fixes).toEqual([]);
    });

    it("keeps its candidates on the lane, and is not also a branch under develop", () => {
        expect(model.line.stations.map((s) => s.name)).toEqual(["v1.2.0-1"]);
        expect(model.branches.map((b) => b.name)).not.toContain("rc-1.2.0");
    });

    it("does not send the route out of a closed lane", () => {
        expect(model.terminus.fromLine).toBeUndefined();
        const geo = layoutLineMap(model, { width: 900 });
        expect(geo.rc.merge).not.toBeNull();
        expect(geo.rc.head).toBeNull();
    });
});

describe("the lane's geometry", () => {
    const model = buildLineMap({ git: makeGit(), line: line(), now: NOW, days: 14 });
    const geo = layoutLineMap(model, { width: 900 });

    it("stands between main and develop", () => {
        expect(geo.rc.y).toBeGreaterThan(geo.mainY);
        expect(geo.rc.y).toBeLessThan(geo.devY);
    });

    it("forks from develop at the freeze commit and runs to now", () => {
        expect(geo.rc.fork).toEqual({ x: geo.rc.x1, y: geo.devY });
        expect(geo.rc.head).toEqual({ x: geo.nowX, y: geo.rc.y });
        expect(geo.rc.clipped).toBe(false);
    });

    it("keeps the ticks and stations of the lane apart, in time order", () => {
        const xs = [...geo.rc.fixes.map((f) => f.x), ...geo.rc.stations.map((s) => s.x)].sort((a, b) => a - b);
        for (let i = 1; i < xs.length; i++) {
            expect(xs[i] - xs[i - 1]).toBeGreaterThanOrEqual(29);
        }
    });

    it("links a carried or carrying fix down to develop, and a waiting one to nothing", () => {
        const byTicket = Object.fromEntries(geo.rc.fixes.map((f) => [f.fix.ticket, f]));
        expect(byTicket[3012].carry).toMatchObject({ open: false });
        expect(byTicket[3012].carry.end.y).toBe(geo.devY);
        expect(byTicket[3018].carry).toMatchObject({ open: true });
        expect(byTicket[3024].carry).toBeNull();
    });

    it("starts the route to the release at the RC's head, not at develop's", () => {
        expect(geo.route.startsWith(`M ${geo.nowX} ${geo.rc.y} `)).toBe(true);
    });

    it("enters from the left edge when the freeze was before the window", () => {
        const old = buildLineMap({
            git: makeGit(),
            line: line({ cutdate: "2026-10-01T00:00:00Z" }),
            now: NOW,
            days: 14,
        });
        const lane = layoutLineMap(old, { width: 900 }).rc;
        expect(lane.clipped).toBe(true);
        expect(lane.fork).toBeNull();
    });

    it("draws a fix out of the window nowhere", () => {
        const early = line({ fixes: [fix({ at: new Date(NOW - 40 * Day).toISOString() })] });
        const lane = layoutLineMap(buildLineMap({ git: makeGit(), line: early, now: NOW, days: 14 }), {
            width: 900,
        }).rc;
        expect(lane.fixes).toEqual([]);
    });

    it("lays the lane out on its own with layoutLine", () => {
        const lane = layoutLine(model.line, {
            y: 60,
            devY: 120,
            left: 0,
            nowX: 800,
            start: model.start,
            xOf: (t) => ((t - model.start) / Day) * 50,
        });
        expect(lane.y).toBe(60);
        expect(lane.fixes).toHaveLength(3);
    });
});

describe("a local build made from a commit of the RC", () => {
    const gold = (commit: string): LocalBuild => ({
        id: "gold",
        kind: "gold",
        title: "Gold",
        artifact: "/builds/gold/App",
        manifest: { commit, builtAt: "2026-12-13T12:00:00Z", buildId: 1 },
    });

    it("stands on the lane, and counts the fixes the RC took since", () => {
        const model = buildLineMap({
            git: makeGit(),
            line: line(),
            builds: [gold("f3012aaaaaaa")],
            now: NOW,
            days: 14,
        });
        expect(model.builds[0]).toMatchObject({ place: "line", line: "rc-1.2.0", fixesSince: 2 });
        const geo = layoutLineMap(model, { width: 900 });
        expect(geo.builds[0].y).toBeLessThan(geo.rc.y);
    });

    it("is up to date when it was made from the RC's last fix", () => {
        const model = buildLineMap({
            git: makeGit(),
            line: line(),
            builds: [gold("f3024aaaaaaa")],
            now: NOW,
            days: 14,
        });
        expect(model.builds[0]).toMatchObject({ place: "line", fixesSince: 0 });
    });

    it("stands on the lane, up to date, when it was made from a head that a carry merged into the RC", () => {
        const carried = line({
            commit: "c4000aaaaaaa",
            commitdate: "2026-12-16T08:00:00Z",
            commitsubject: "Merge pull request #3030 from acme/fix/2998-carry-to-rc",
        });
        const fromHead = buildLineMap({
            git: makeGit(),
            line: carried,
            builds: [gold("c4000aaaaaaa")],
            now: NOW,
            days: 14,
        });
        expect(fromHead.builds[0]).toMatchObject({
            place: "line",
            line: "rc-1.2.0",
            fixesSince: 0,
            subject: "Merge pull request #3030 from acme/fix/2998-carry-to-rc",
        });
        const fromFix = buildLineMap({
            git: makeGit(),
            line: carried,
            builds: [gold("f3024aaaaaaa")],
            now: NOW,
            days: 14,
        });
        expect(fromFix.builds[0]).toMatchObject({ place: "line", fixesSince: 0 });
    });

    it("has no head to place a build by when the collector did not read its date", () => {
        const model = buildLineMap({ git: makeGit(), line: line({ commit: "c4000aaaaaaa" }), now: NOW, days: 14 });
        expect(model.line.head).toBeNull();
    });

    it("stays on develop when it was made from a commit develop holds", () => {
        const model = buildLineMap({
            git: makeGit(),
            line: line(),
            builds: [gold("d3333333aaaa")],
            now: NOW,
            days: 14,
        });
        expect(model.builds[0].place).toBe("develop");
    });
});
