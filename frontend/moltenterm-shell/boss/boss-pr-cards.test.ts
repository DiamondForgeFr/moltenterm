// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from "vitest";
import type { AgentSeenView } from "../agent-state-model";
import {
    CardKeepMs,
    CardRefreshMs,
    CardState,
    cardDirOf,
    cardKeyOf,
    cardKindOf,
    cardNews,
    prGroupsOf,
    readCardMarks,
    reconcileCardMarks,
    siblingKeyOf,
    sortMembers,
} from "./boss-pr-cards";
import type { ToHandleItem } from "./boss-to-handle-model";

const Dir = "/work/moltenterm";
const Now = 1_700_000_000_000;

function member(number: number, state: CardState, dir = Dir): ToHandleItem {
    return {
        key: `${state === "blocked" ? "ci" : state === "waiting" ? "unblock" : "ready"}:${dir}:${number}`,
        tone: state === "blocked" ? "error" : state === "waiting" ? "waiting" : "success",
        notice: null,
        lineFromNotice: false,
        name: `#${number}`,
        line: { text: "" },
        place: "moltenterm",
        dir,
        since: Now - number,
        rank: 1,
        seen: false,
        actions: [],
        pr: { number, title: `PR ${number}`, state, reason: { text: "" } },
    };
}

function groupsOf(...members: ToHandleItem[]) {
    return prGroupsOf(members);
}

const Nothing: AgentSeenView = { active: false, blockIds: [], focusedBlockId: null };
const InView: AgentSeenView = { active: true, blockIds: [], focusedBlockId: null, prDirs: [Dir] };

function mark(seen: Record<string, CardState>, at = Now, grouped = true) {
    return { at, grouped, seen };
}

describe("the kinds of wait", () => {
    it("puts a pull request ready to merge in the merge card, every other state in the unblock card", () => {
        expect(cardKindOf("ready")).toBe("prMerge");
        expect(cardKindOf("blocked")).toBe("prUnblock");
        expect(cardKindOf("waiting")).toBe("prUnblock");
    });

    it("names a card by its kind and its place, and finds the place again when the folder holds a colon", () => {
        expect(cardKeyOf("prMerge", Dir)).toBe(`card:prMerge:${Dir}`);
        expect(cardDirOf(`card:prUnblock:${Dir}`)).toBe(Dir);
        expect(cardDirOf("card:prMerge:C:/work/p")).toBe("C:/work/p");
        expect(cardDirOf("ci:/p:1")).toBe("");
        expect(siblingKeyOf(`card:prMerge:${Dir}`)).toBe(`card:prUnblock:${Dir}`);
        expect(siblingKeyOf(`card:prUnblock:${Dir}`)).toBe(`card:prMerge:${Dir}`);
    });
});

describe("grouping by kind and place (AC-1)", () => {
    it("makes one group per kind of wait and place: 4 blocked and 4 ready are 2 groups, not 8", () => {
        const groups = groupsOf(
            member(1, "blocked"),
            member(2, "blocked"),
            member(3, "waiting"),
            member(4, "waiting"),
            member(5, "ready"),
            member(6, "ready"),
            member(7, "ready"),
            member(8, "ready")
        );
        expect(groups.map((g) => [g.cardKey, g.members.length])).toEqual([
            [`card:prUnblock:${Dir}`, 4],
            [`card:prMerge:${Dir}`, 4],
        ]);
    });

    it("keeps two places apart, whatever the order the pull requests come in", () => {
        const groups = groupsOf(member(1, "ready", "/a"), member(2, "ready", "/b"), member(3, "ready", "/a"));
        expect(groups.map((g) => [g.cardKey, g.members.map((m) => m.pr.number)])).toEqual([
            ["card:prMerge:/a", [1, 3]],
            ["card:prMerge:/b", [2]],
        ]);
    });

    it("sorts the numbers by state, the gravest first, then by number", () => {
        const sorted = sortMembers([
            member(9, "waiting"),
            member(12, "blocked"),
            member(3, "waiting"),
            member(4, "blocked"),
        ]);
        expect(sorted.map((m) => `${m.pr.state}:${m.pr.number}`)).toEqual([
            "blocked:4",
            "blocked:12",
            "waiting:3",
            "waiting:9",
        ]);
    });

    it("leaves out the rows that are no pull request", () => {
        const stray = { ...member(1, "ready"), pr: undefined };
        expect(prGroupsOf([stray])).toEqual([]);
    });
});

describe("what the developer saw of a card (AC-4)", () => {
    const merge = (...numbers: number[]) => numbers.map((n) => member(n, "ready"));

    it("is all news before anything was seen", () => {
        expect(cardNews(merge(1, 2), undefined)).toEqual([1, 2]);
    });

    it("is no news when the developer saw every pull request in the state it is in", () => {
        expect(cardNews(merge(1, 2), mark({ "1": "ready", "2": "ready" }))).toEqual([]);
    });

    it("is news when a pull request joins", () => {
        expect(cardNews(merge(1, 2, 3), mark({ "1": "ready", "2": "ready" }))).toEqual([3]);
    });

    it("is no news when a pull request leaves", () => {
        expect(cardNews(merge(1), mark({ "1": "ready", "2": "ready" }))).toEqual([]);
    });

    it("is no news when a pull request gets better, and news when it gets worse", () => {
        const members = [member(1, "waiting"), member(2, "blocked")];
        expect(cardNews(members, mark({ "1": "blocked", "2": "blocked" }))).toEqual([]);
        expect(cardNews(members, mark({ "1": "waiting", "2": "waiting" }))).toEqual([2]);
    });

    it("is no news for a pull request that got better in the other card of the place, and news when it got worse there", () => {
        const sibling = mark({ "7": "blocked", "8": "ready" });
        expect(cardNews([member(7, "ready")], mark({}), sibling)).toEqual([]);
        expect(cardNews([member(8, "blocked")], mark({}), sibling)).toEqual([8]);
        expect(cardNews([member(9, "ready")], mark({}), sibling)).toEqual([9]);
    });
});

describe("reconcileCardMarks: the marks follow the pull requests", () => {
    const merge = (...numbers: number[]) => numbers.map((n) => member(n, "ready"));

    it("groups a card for good once it holds two pull requests, and marks nothing for one alone", () => {
        const two = reconcileCardMarks({}, groupsOf(...merge(1, 2)), Nothing, [Dir], Now);
        expect(two).toEqual({ [`card:prMerge:${Dir}`]: { at: Now, grouped: true, seen: {} } });
        expect(reconcileCardMarks({}, groupsOf(...merge(1)), Nothing, [Dir], Now)).toEqual({});
    });

    it("keeps a card grouped while one pull request is left", () => {
        const before = { [`card:prMerge:${Dir}`]: mark({ "1": "ready", "2": "ready" }) };
        const after = reconcileCardMarks(before, groupsOf(...merge(1)), Nothing, [Dir], Now + 1);
        expect(after[`card:prMerge:${Dir}`]).toMatchObject({ grouped: true, seen: { "1": "ready" } });
    });

    it("is the very same object when nothing changed", () => {
        const before = { [`card:prMerge:${Dir}`]: mark({ "1": "ready", "2": "ready" }) };
        expect(reconcileCardMarks(before, groupsOf(...merge(1, 2)), Nothing, [Dir], Now + 5)).toBe(before);
    });

    it("sees every pull request of the card once its place is in view, and only then", () => {
        const groups = groupsOf(...merge(1, 2));
        const away = reconcileCardMarks({}, groups, Nothing, [Dir], Now);
        expect(away[`card:prMerge:${Dir}`].seen).toEqual({});
        const seen = reconcileCardMarks(away, groups, InView, [Dir], Now + 1);
        expect(seen[`card:prMerge:${Dir}`].seen).toEqual({ "1": "ready", "2": "ready" });
        const left = reconcileCardMarks(seen, groups, Nothing, [Dir], Now + 2);
        expect(left).toBe(seen);
    });

    it("sees nothing for a place that is not the one in view", () => {
        const other: AgentSeenView = { ...InView, prDirs: ["/elsewhere"] };
        const marks = reconcileCardMarks({}, groupsOf(...merge(1, 2)), other, [Dir], Now);
        expect(marks[`card:prMerge:${Dir}`].seen).toEqual({});
    });

    it("keeps what was seen when a pull request leaves, forgets the one that left, and gets news when it comes back", () => {
        const seen = { [`card:prMerge:${Dir}`]: mark({ "1": "ready", "2": "ready", "3": "ready" }) };
        const left = reconcileCardMarks(seen, groupsOf(...merge(1, 2)), Nothing, [Dir], Now + 1);
        expect(left[`card:prMerge:${Dir}`].seen).toEqual({ "1": "ready", "2": "ready" });
        const back = cardNews(merge(1, 2, 3), left[`card:prMerge:${Dir}`]);
        expect(back).toEqual([3]);
    });

    it("keeps a pull request that improved at its better state, so that it is news again if it gets worse", () => {
        const before = { [`card:prUnblock:${Dir}`]: mark({ "1": "blocked", "2": "blocked" }) };
        const improved = groupsOf(member(1, "waiting"), member(2, "blocked"));
        const after = reconcileCardMarks(before, improved, Nothing, [Dir], Now + 1);
        expect(after[`card:prUnblock:${Dir}`].seen).toEqual({ "1": "waiting", "2": "blocked" });
        expect(
            cardNews(
                improved.flatMap((g) => g.members),
                after[`card:prUnblock:${Dir}`]
            )
        ).toEqual([]);
        const worse = [member(1, "blocked"), member(2, "blocked")];
        expect(cardNews(worse, after[`card:prUnblock:${Dir}`])).toEqual([1]);
    });

    it("credits a pull request that moved over from the other card of the place at a worse state", () => {
        const before = {
            [`card:prUnblock:${Dir}`]: mark({ "1": "blocked", "2": "blocked" }),
            [`card:prMerge:${Dir}`]: mark({ "5": "ready", "6": "ready" }),
        };
        const groups = groupsOf(member(2, "blocked"), member(3, "blocked"), ...merge(1, 5, 6));
        const after = reconcileCardMarks(before, groups, Nothing, [Dir], Now + 1);
        expect(after[`card:prMerge:${Dir}`].seen).toEqual({ "1": "ready", "5": "ready", "6": "ready" });
        expect(after[`card:prUnblock:${Dir}`].seen).toEqual({ "2": "blocked" });
    });

    it("drops the mark of a card that holds nothing any more, once its project was read", () => {
        const before = { [`card:prMerge:${Dir}`]: mark({ "1": "ready" }) };
        expect(reconcileCardMarks(before, [], Nothing, [Dir], Now + 1)).toEqual({});
    });

    it("keeps the mark of a card whose project was not read yet: its pull requests are not gone, just unknown", () => {
        const before = { [`card:prMerge:${Dir}`]: mark({ "1": "ready" }) };
        expect(reconcileCardMarks(before, [], Nothing, [], Now + 1)).toBe(before);
        expect(reconcileCardMarks(before, [], Nothing, ["/another"], Now + 1)).toBe(before);
    });

    it("writes a card that lasts again once a day, so that it keeps what was seen", () => {
        const before = { [`card:prMerge:${Dir}`]: mark({ "1": "ready", "2": "ready" }, Now) };
        const after = reconcileCardMarks(before, groupsOf(...merge(1, 2)), Nothing, [Dir], Now + CardRefreshMs);
        expect(after).not.toBe(before);
        expect(after[`card:prMerge:${Dir}`]).toEqual({ ...before[`card:prMerge:${Dir}`], at: Now + CardRefreshMs });
    });
});

describe("reading the shared marks", () => {
    it("reads what is stored, as text or as an object, and anything odd as empty", () => {
        const stored = { [`card:prMerge:${Dir}`]: mark({ "1": "ready" }) };
        expect(readCardMarks(JSON.stringify(stored), Now)).toEqual(stored);
        expect(readCardMarks(stored, Now)).toEqual(stored);
        expect(readCardMarks("not json", Now)).toEqual({});
        expect(readCardMarks(null, Now)).toEqual({});
        expect(readCardMarks([1, 2], Now)).toEqual({});
        expect(readCardMarks(12, Now)).toEqual({});
    });

    it("drops what is not a card, a mark with no moment, an unknown state, and a month-old mark", () => {
        const raw = {
            "ci:/p:1": mark({}),
            [`card:prMerge:${Dir}`]: { at: "yesterday", grouped: true, seen: {} },
            [`card:prUnblock:${Dir}`]: { at: Now, grouped: true, seen: { "1": "ready", "2": "mystery" } },
            "card:prMerge:/old": mark({ "1": "ready" }, Now - CardKeepMs),
        };
        expect(readCardMarks(raw, Now)).toEqual({ [`card:prUnblock:${Dir}`]: mark({ "1": "ready" }) });
    });
});
