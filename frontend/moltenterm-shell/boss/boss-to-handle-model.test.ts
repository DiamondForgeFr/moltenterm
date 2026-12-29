// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from "vitest";
import { PendingHandoff } from "../agent-handoff-types";
import { AgentStateInfo, AgentStatesData } from "../agent-state-model";
import en from "../i18n/locales/en.json";
import fr from "../i18n/locales/fr.json";
import { MoltentermNotification } from "../notifications-model";
import { ReviewPr, ReviewsAnswer } from "../reviews/reviews-model";
import { DurableSession } from "../sessions/sessions-model";
import { markRowHandled } from "./boss-handled";
import { buildToHandle, toHandleBadge, ToHandleInput } from "./boss-to-handle-model";

function agent(blockid: string, state: AgentStateInfo["state"], extra: Partial<AgentStateInfo> = {}): AgentStateInfo {
    return {
        blockid,
        workspaceid: "w1",
        agent: "claude",
        agentname: "Claude Code",
        firstname: `Agent ${blockid}`,
        state,
        since: 100,
        version: 1,
        ...extra,
    };
}

function states(...list: AgentStateInfo[]): AgentStatesData {
    return { states: Object.fromEntries(list.map((info) => [info.blockid, info])) } as AgentStatesData;
}

function session(blockid: string, id: string): DurableSession {
    return { id, blockid, workspacename: "Forge" } as DurableSession;
}

function notice(id: string, blockid: string, extra: Partial<MoltentermNotification> = {}): MoltentermNotification {
    return {
        id,
        time: 200,
        updated: 200,
        source: "agent",
        title: "Question",
        kind: "warning",
        read: false,
        blockid,
        ...extra,
    } as MoltentermNotification;
}

function pr(number: number, extra: Partial<ReviewPr> = {}): ReviewPr {
    return {
        number,
        title: `PR ${number}`,
        url: `https://example.test/pull/${number}`,
        branch: `feature/${number}-x`,
        base: "develop",
        createdat: "2026-11-01T10:00:00Z",
        updatedat: "2026-11-01T10:00:00Z",
        draft: false,
        merge: "clean",
        ci: { state: "success", success: 1, failure: 0, pending: 0, checks: [] },
        report: { state: "present" },
        unpublished: 0,
        ...extra,
    } as ReviewPr;
}

function answers(dir: string, ...list: ReviewPr[]): Record<string, ReviewsAnswer> {
    return { [dir]: { dir, state: "ok", ready: list, drafts: [] } as ReviewsAnswer };
}

function input(extra: Partial<ToHandleInput> = {}): ToHandleInput {
    return {
        states: states(),
        notifications: [],
        answers: {},
        readied: {},
        sessions: [],
        parked: {},
        ...extra,
    };
}

describe("buildToHandle: agents", () => {
    it("lists every agent that waits or stopped, the failed first, then the oldest wait", () => {
        const list = buildToHandle(
            input({
                states: states(
                    agent("b1", "waiting", { since: 300 }),
                    agent("b2", "error", { since: 500 }),
                    agent("b3", "waiting", { since: 200 }),
                    agent("b4", "working")
                ),
                sessions: [session("b1", "s1"), session("b2", "s2"), session("b3", "s3")],
            })
        );
        expect(list.items.map((item) => item.key)).toEqual(["agent:b2", "agent:b3", "agent:b1"]);
        expect(list.items[0].tone).toBe("error");
        expect(list.items[1].tone).toBe("waiting");
    });

    it("leads each agent row to its pane, and disables Go to when no session shows it", () => {
        const list = buildToHandle(
            input({ states: states(agent("b1", "waiting"), agent("b2", "waiting")), sessions: [session("b1", "s1")] })
        );
        const byKey = Object.fromEntries(list.items.map((item) => [item.key, item]));
        const goOf = (key: string) => byKey[key].actions.find((a) => a.id === "goto");
        expect(goOf("agent:b1").run).toEqual({ kind: "goto", sessionId: "s1" });
        expect(goOf("agent:b1").disabled).toBe(false);
        expect(goOf("agent:b2").disabled).toBe(true);
    });

    it("gives the row the question its notification asks, answered by the notification's own buttons", () => {
        const question = notice("n1", "b1", {
            actions: [
                { id: "yes", label: "Yes", kind: "gesture", gesture: "answer" },
                { id: "no", label: "No", kind: "gesture", gesture: "answer" },
            ],
        });
        const list = buildToHandle(
            input({
                states: states(agent("b1", "waiting")),
                sessions: [session("b1", "s1")],
                notifications: [question],
            })
        );
        expect(list.items.map((item) => item.key)).toEqual(["agent:b1"]);
        const row = list.items[0];
        expect(row.lineFromNotice).toBe(true);
        expect(row.actions.map((a) => a.id)).toEqual(["answer:yes", "answer:no", "goto", "later", "ignore"]);
        expect(row.actions[0].primary).toBe(true);
        expect(row.actions[0].run).toEqual({ kind: "answer", entry: question, action: question.actions[0] });
    });
});

describe("buildToHandle: notifications", () => {
    it("lists a notification that needs an answer, with its buttons first", () => {
        const permission = notice("n2", "", {
            source: "trust",
            blockid: undefined,
            actions: [{ id: "allow", label: "Allow", kind: "gesture", gesture: "allow" }],
        });
        const list = buildToHandle(input({ notifications: [permission] }));
        expect(list.items.map((item) => item.key)).toEqual(["notif:n2"]);
        expect(list.items[0].actions[0].id).toBe("answer:allow");
        expect(list.items[0].actions[0].primary).toBe(true);
    });

    it("offers Open as the primary action of a notification with no button, and Done next to Later", () => {
        const warning = notice("n3", "", { blockid: undefined, source: "moltenterm" });
        const list = buildToHandle(input({ notifications: [warning] }));
        expect(list.items[0].actions.map((a) => a.id)).toEqual(["open", "done", "later", "ignore"]);
        expect(list.items[0].actions[0].primary).toBe(true);
    });

    it("leaves out the notifications that tell and ask nothing", () => {
        const info = notice("n4", "", { kind: "info", blockid: undefined });
        const resolved = notice("n5", "", { resolved: 1, blockid: undefined });
        const list = buildToHandle(input({ notifications: [info, resolved] }));
        expect(list.items).toEqual([]);
    });
});

describe("buildToHandle: pull requests", () => {
    it("lists a failing CI with See the failure first and Rerun the CI beside it", () => {
        const failing = pr(1925, {
            ci: {
                state: "failure",
                success: 0,
                failure: 1,
                pending: 0,
                checks: [{ name: "Frontend", state: "failure" }] as ReviewPr["ci"]["checks"],
            },
        });
        const list = buildToHandle(input({ answers: answers("/work/moltenterm", failing) }));
        expect(list.items.map((item) => item.key)).toEqual(["ci:/work/moltenterm:1925"]);
        const row = list.items[0];
        expect(row.tone).toBe("error");
        expect(row.place).toBe("moltenterm");
        expect(row.actions.map((a) => a.labelKey)).toEqual([
            "boss.todo.seeFailure",
            "boss.todo.rerunCi",
            "boss.todo.later",
            "boss.todo.ignore",
        ]);
        expect(row.actions[0].run).toEqual({ kind: "integration", dir: "/work/moltenterm", number: 1925 });
        expect(row.actions[1].run).toEqual({ kind: "rerun", dir: "/work/moltenterm", number: 1925 });
    });

    it("lists a PR ready to merge, opened in Integration first", () => {
        const ready = pr(1928);
        const list = buildToHandle(input({ answers: answers("/work/moltenterm", ready) }));
        expect(list.items.map((item) => item.key)).toEqual(["ready:/work/moltenterm:1928"]);
        const row = list.items[0];
        expect(row.tone).toBe("success");
        expect(row.actions[0].labelKey).toBe("boss.todo.openIntegration");
        expect(row.actions[1].run).toEqual({ kind: "external", url: ready.url });
    });

    it("leaves out a PR whose checks still run, a draft, or an answer GitHub did not give", () => {
        const pending = pr(1, { ci: { state: "pending", success: 0, failure: 0, pending: 1, checks: [] } });
        const running = pr(2, {
            merge: "running",
            ci: { state: "pending", success: 0, failure: 0, pending: 1, checks: [] },
        });
        const draft = pr(4, { draft: true, merge: "conflicts" });
        const broken: Record<string, ReviewsAnswer> = {
            "/work/x": { dir: "/work/x", state: "error", ready: [pr(3)], drafts: [] } as ReviewsAnswer,
        };
        const list = buildToHandle(
            input({ answers: { ...answers("/work/moltenterm", pending, running, draft), ...broken } })
        );
        expect(list.items).toEqual([]);
    });

    it("lists a PR that waits for the developer's gesture as an unblock row, whatever blocks it (FR-BOSS-016)", () => {
        const conflicting = pr(2, { merge: "conflicts" });
        const changes = pr(3, { reviewdecision: "CHANGES_REQUESTED" });
        const behind = pr(4, { merge: "behind" });
        const blocked = pr(5, { merge: "blocked" });
        const list = buildToHandle(
            input({ answers: answers("/work/moltenterm", conflicting, changes, behind, blocked) })
        );
        expect(list.items.map((item) => item.key)).toEqual(["card:prUnblock:/work/moltenterm"]);
        const members = list.items[0].card.members;
        expect(members.map((item) => item.key).sort()).toEqual([
            "unblock:/work/moltenterm:2",
            "unblock:/work/moltenterm:3",
            "unblock:/work/moltenterm:4",
            "unblock:/work/moltenterm:5",
        ]);
        const byNumber = Object.fromEntries(members.map((item) => [item.pr.number, item]));
        expect(byNumber[2].pr.state).toBe("waiting");
        expect(byNumber[2].pr.reason).toEqual({ key: "reviews.merge.why.conflicts", vars: { base: "develop" } });
        expect(byNumber[3].pr.reason).toEqual({ key: "reviews.merge.why.changes" });
        expect(byNumber[4].pr.reason).toEqual({ key: "boss.todo.prBehind", vars: { base: "develop" } });
        expect(byNumber[5].pr.reason).toEqual({ key: "reviews.merge.why.rule" });
        expect(byNumber[2].tone).toBe("waiting");
    });

    it("keeps a failing CI red even when the PR also conflicts: one state per PR, the gravest", () => {
        const both = pr(7, {
            merge: "conflicts",
            ci: {
                state: "failure",
                success: 0,
                failure: 1,
                pending: 0,
                checks: [{ name: "Go", state: "failure" }] as ReviewPr["ci"]["checks"],
            },
        });
        const list = buildToHandle(input({ answers: answers("/work/moltenterm", both) }));
        expect(list.items.map((item) => item.key)).toEqual(["ci:/work/moltenterm:7"]);
        expect(list.items[0].pr.state).toBe("blocked");
    });
});

function failingPr(number: number, extra: Partial<ReviewPr> = {}): ReviewPr {
    return pr(number, {
        ci: {
            state: "failure",
            success: 0,
            failure: 1,
            pending: 0,
            checks: [{ name: "Go", state: "failure" }] as ReviewPr["ci"]["checks"],
        },
        ...extra,
    });
}

describe("buildToHandle: one card per kind of wait and place (FR-BOSS-016)", () => {
    const dir = "/work/moltenterm";

    it("makes 2 cards of 4 blocked and 4 ready pull requests, not 8 rows (AC-1)", () => {
        const list = buildToHandle(
            input({
                answers: answers(
                    dir,
                    failingPr(1),
                    failingPr(2),
                    pr(3, { merge: "conflicts" }),
                    pr(4, { merge: "behind" }),
                    pr(5),
                    pr(6),
                    pr(7),
                    pr(8)
                ),
            })
        );
        expect(list.items.map((item) => item.key).sort()).toEqual([`card:prMerge:${dir}`, `card:prUnblock:${dir}`]);
        const unblock = list.items.find((item) => item.key === `card:prUnblock:${dir}`);
        const merge = list.items.find((item) => item.key === `card:prMerge:${dir}`);
        expect(unblock.card.members.map((m) => m.pr.number)).toEqual([1, 2, 3, 4]);
        expect(unblock.card.members.map((m) => m.pr.state)).toEqual(["blocked", "blocked", "waiting", "waiting"]);
        expect(merge.card.members.map((m) => m.pr.number)).toEqual([5, 6, 7, 8]);
    });

    it("sorts the numbers by state, the gravest first, then by number", () => {
        const list = buildToHandle(
            input({
                answers: answers(
                    dir,
                    pr(9, { merge: "conflicts" }),
                    failingPr(12),
                    pr(3, { merge: "behind" }),
                    failingPr(4)
                ),
            })
        );
        const card = list.items[0].card;
        expect(card.members.map((m) => `${m.pr.state}:${m.pr.number}`)).toEqual([
            "blocked:4",
            "blocked:12",
            "waiting:3",
            "waiting:9",
        ]);
    });

    it("keeps places apart: one card per project", () => {
        const list = buildToHandle(
            input({
                answers: {
                    ...answers("/work/a", pr(1), pr(2)),
                    ...answers("/work/b", pr(3), pr(4)),
                },
            })
        );
        expect(list.items.map((item) => item.key).sort()).toEqual(["card:prMerge:/work/a", "card:prMerge:/work/b"]);
    });

    it("keeps the row of a kind that holds one item as it is today (AC-6)", () => {
        const list = buildToHandle(input({ answers: answers(dir, failingPr(1), pr(5)) }));
        expect(list.items.map((item) => item.key).sort()).toEqual([`ci:${dir}:1`, `ready:${dir}:5`]);
        expect(list.items.every((item) => item.card == null)).toBe(true);
    });

    it("keeps a card that was grouped in the singular until it goes away", () => {
        const grouped = { [`card:prMerge:${dir}`]: { at: 1, grouped: true, seen: {} } };
        const list = buildToHandle(input({ answers: answers(dir, pr(5)), cards: grouped }));
        expect(list.items.map((item) => item.key)).toEqual([`card:prMerge:${dir}`]);
        expect(list.items[0].card.members.map((m) => m.pr.number)).toEqual([5]);
    });

    it("names the card by its kind, in the singular and the plural", () => {
        const two = buildToHandle(input({ answers: answers(dir, pr(5), pr(6)) })).items[0];
        expect(two.line).toEqual({ key: "boss.group.notes.prMerge" });
        const grouped = { [`card:prMerge:${dir}`]: { at: 1, grouped: true, seen: {} } };
        const one = buildToHandle(input({ answers: answers(dir, pr(5)), cards: grouped })).items[0];
        expect(one.card.members).toHaveLength(1);
    });

    it("is unread until the developer saw its pull requests, and unread again when one joins or gets worse", () => {
        const seen = {
            [`card:prMerge:${dir}`]: { at: 1, grouped: true, seen: { "5": "ready", "6": "ready" } as const },
        };
        const same = buildToHandle(input({ answers: answers(dir, pr(5), pr(6)), cards: seen })).items[0];
        expect(same.seen).toBe(true);
        expect(same.card.news).toEqual([]);
        const joined = buildToHandle(input({ answers: answers(dir, pr(5), pr(6), pr(7)), cards: seen })).items[0];
        expect(joined.seen).toBe(false);
        expect(joined.card.news).toEqual([7]);
        const left = buildToHandle(input({ answers: answers(dir, pr(5), pr(6)), cards: seen })).items[0];
        expect(left.seen).toBe(true);
        const onlyOne = buildToHandle(input({ answers: answers(dir, pr(5)), cards: seen })).items[0];
        expect(onlyOne.seen).toBe(true);
    });

    it("does not make a card unread when a pull request gets better, and does when one gets worse", () => {
        const seen = {
            [`card:prUnblock:${dir}`]: { at: 1, grouped: true, seen: { "1": "blocked", "2": "blocked" } as const },
        };
        const better = buildToHandle(
            input({ answers: answers(dir, pr(1, { merge: "conflicts" }), failingPr(2)), cards: seen })
        ).items[0];
        expect(better.seen).toBe(true);
        const mixed = {
            [`card:prUnblock:${dir}`]: { at: 1, grouped: true, seen: { "1": "waiting", "2": "waiting" } as const },
        };
        const worse = buildToHandle(
            input({ answers: answers(dir, failingPr(1), pr(2, { merge: "conflicts" })), cards: mixed })
        ).items[0];
        expect(worse.seen).toBe(false);
        expect(worse.card.news).toEqual([1]);
    });

    it("does not make the merge card unread for a pull request that got better and moved over from the unblock card", () => {
        const marks = {
            [`card:prUnblock:${dir}`]: { at: 1, grouped: true, seen: { "1": "blocked", "2": "blocked" } as const },
            [`card:prMerge:${dir}`]: { at: 1, grouped: true, seen: { "5": "ready", "6": "ready" } as const },
        };
        const list = buildToHandle(
            input({ answers: answers(dir, pr(1), failingPr(2), failingPr(3), pr(5), pr(6)), cards: marks })
        );
        const merge = list.items.find((item) => item.key === `card:prMerge:${dir}`);
        expect(merge.card.members.map((m) => m.pr.number)).toEqual([1, 5, 6]);
        expect(merge.seen).toBe(true);
    });

    it("counts a card once in the badge, however many pull requests it holds, and none once seen", () => {
        const unseen = buildToHandle(
            input({ answers: answers(dir, failingPr(1), failingPr(2), pr(3, { merge: "conflicts" })) })
        );
        expect(toHandleBadge(unseen)).toMatchObject({ count: 1, tone: "error" });
        const marks = {
            [`card:prUnblock:${dir}`]: {
                at: 1,
                grouped: true,
                seen: { "1": "blocked", "2": "blocked", "3": "waiting" } as const,
            },
        };
        const seen = buildToHandle(
            input({ answers: answers(dir, failingPr(1), failingPr(2), pr(3, { merge: "conflicts" })), cards: marks })
        );
        expect(seen.items).toHaveLength(1);
        expect(toHandleBadge(seen).count).toBe(0);
    });

    it("sets the whole card aside with Later, and a single pull request aside out of its card", () => {
        const whole = buildToHandle(
            input({ answers: answers(dir, pr(5), pr(6)), parked: { [`card:prMerge:${dir}`]: true } })
        );
        expect(whole.items).toEqual([]);
        expect(whole.parked).toBe(1);
        const one = buildToHandle(input({ answers: answers(dir, pr(5), pr(6)), parked: { [`ready:${dir}:5`]: true } }));
        expect(one.items.map((item) => item.key)).toEqual([`ready:${dir}:6`]);
        expect(one.parked).toBe(1);
    });

    it("leaves a pull request the developer archived out of its card, for the episode it showed", () => {
        const handled = markRowHandled(
            {},
            { key: `ready:${dir}:5`, since: Date.parse("2026-11-01T10:00:00Z"), tone: "success" },
            1000
        );
        const list = buildToHandle(input({ answers: answers(dir, pr(5), pr(6), pr(7)), handled }));
        expect(list.items[0].card.members.map((m) => m.pr.number)).toEqual([6, 7]);
    });

    it("has no card when the last pull request left, and tells the groups and the projects read", () => {
        const list = buildToHandle(input({ answers: answers(dir, pr(5)) }));
        expect(list.groups.map((g) => g.cardKey)).toEqual([`card:prMerge:${dir}`]);
        expect(list.loadedDirs).toEqual([dir]);
        const empty = buildToHandle(input({ answers: answers(dir) }));
        expect(empty.items).toEqual([]);
        expect(empty.groups).toEqual([]);
        expect(empty.loadedDirs).toEqual([dir]);
    });

    it("offers one action that opens the place, and a rerun of the failing CI when the card holds some", () => {
        const list = buildToHandle(
            input({ answers: answers(dir, failingPr(1), failingPr(2), pr(3, { merge: "conflicts" })) })
        );
        const card = list.items[0];
        expect(card.actions.map((a) => a.id)).toEqual(["integration", "rerunall", "later"]);
        expect(card.actions[0].primary).toBe(true);
        expect(card.actions[0].run).toEqual({ kind: "integration", dir, number: 1 });
        expect(card.actions[1].labelVars).toEqual({ count: 2 });
        expect(card.actions[1].run).toEqual({ kind: "rerunall", dir, numbers: [1, 2] });
        const merge = buildToHandle(input({ answers: answers(dir, pr(5), pr(6)) })).items[0];
        expect(merge.actions.map((a) => a.id)).toEqual(["integration", "later"]);
    });
});

describe("buildToHandle: info and Later", () => {
    it("keeps finished agents apart as info rows with no action", () => {
        const list = buildToHandle(input({ states: states(agent("b9", "done")), sessions: [session("b9", "s9")] }));
        expect(list.items).toEqual([]);
        expect(list.info.map((row) => row.key)).toEqual(["done:b9"]);
    });

    it("sets aside the rows parked with Later, and counts them", () => {
        const list = buildToHandle(
            input({
                states: states(agent("b1", "waiting"), agent("b2", "waiting")),
                parked: { "agent:b1": true },
            })
        );
        expect(list.items.map((item) => item.key)).toEqual(["agent:b2"]);
        expect(list.parked).toBe(1);
    });
});

describe("toHandleBadge", () => {
    it("counts the rows to handle, never the info rows or the rows set aside", () => {
        const list = buildToHandle(
            input({
                states: states(agent("b1", "waiting"), agent("b2", "done"), agent("b3", "waiting")),
                parked: { "agent:b3": true },
            })
        );
        const badge = toHandleBadge(list);
        expect(badge.count).toBe(1);
        expect(badge.tone).toBe("waiting");
    });

    it("turns red when one row is an error, and counts nothing for nobody", () => {
        const failing = pr(7, {
            ci: { state: "failure", success: 0, failure: 1, pending: 0, checks: [] },
        });
        const list = buildToHandle(input({ states: states(agent("b1", "waiting")), answers: answers("/w", failing) }));
        expect(toHandleBadge(list)).toMatchObject({ count: 2, tone: "error" });
        expect(toHandleBadge(buildToHandle(input()))).toMatchObject({ count: 0 });
    });
});

function request(requestid: string, extra: Partial<PendingHandoff> = {}): PendingHandoff {
    return {
        requestid,
        fromblockid: "bs",
        toblockid: "br",
        from: "Chloé",
        to: "Léa",
        goal: "Propose characters for MoltenTerm",
        createdat: 1000,
        fromworkspace: "DiamondForge",
        toworkspace: "MoltenTerm",
        brief: {
            goal: "Propose characters for MoltenTerm,\nin the style of Geargrim",
            context: "See the notes",
            files: [
                { path: "/work/df/characters.md" },
                { path: "/work/df/geargrim/README.md", lines: "4-9", note: "the style" },
            ],
            links: [{ url: "https://example.test/ticket/7", title: "Ticket 7", kind: "ticket" }],
            reply: true,
        },
        ...extra,
    };
}

function handoffNotice(requestid: string, extra: Partial<MoltentermNotification> = {}): MoltentermNotification {
    return notice(`notif-${requestid}`, "bs", {
        key: `agenthandoff:${requestid}`,
        source: "agents" as MoltentermNotification["source"],
        actions: [
            { id: "once", label: "Allow once", kind: "gesture", gesture: "molten:agenthandoff" },
            { id: "always", label: "Always for this pair", kind: "gesture", gesture: "molten:agenthandoff" },
            { id: "block", label: "Block", kind: "gesture", gesture: "molten:agenthandoff" },
        ],
        ...extra,
    });
}

describe("buildToHandle: hand-off requests (FR-BOSS-005)", () => {
    it("lists one row per pending request, oldest first, with who asks whom and from where", () => {
        const list = buildToHandle(
            input({ handoffs: [request("r2", { createdat: 3000 }), request("r1", { createdat: 1000 })] })
        );
        expect(list.items.map((item) => item.key)).toEqual(["handoff:r1", "handoff:r2"]);
        const row = list.items[0];
        expect(row.tone).toBe("waiting");
        expect(row.since).toBe(1000);
        expect(row.handoff).toMatchObject({
            requestid: "r1",
            from: "Chloé",
            to: "Léa",
            fromPlace: "DiamondForge",
            toPlace: "MoltenTerm",
            goal: "Propose characters for MoltenTerm",
        });
    });

    it("names what is attached and keeps the whole brief for Read the brief", () => {
        const row = buildToHandle(input({ handoffs: [request("r1")] })).items[0];
        expect(row.handoff.files).toEqual([
            { name: "characters.md", detail: "/work/df/characters.md" },
            { name: "README.md", detail: "/work/df/geargrim/README.md:4-9" },
        ]);
        expect(row.handoff.links).toEqual([{ name: "Ticket 7", detail: "https://example.test/ticket/7" }]);
        expect(row.handoff.brief).toMatchObject({ context: "See the notes", reply: true });
        expect(row.handoff.brief.goal).toContain("in the style of Geargrim");
    });

    it("offers Allow once first, then Always for this pair, Refuse and Read the brief", () => {
        const row = buildToHandle(input({ handoffs: [request("r1")] })).items[0];
        expect(row.actions.map((a) => [a.id, a.labelKey, a.primary])).toEqual([
            ["once", "boss.todo.handoff.once", true],
            ["always", "boss.todo.handoff.always", false],
            ["refuse", "boss.todo.handoff.refuse", false],
            ["brief", "boss.todo.handoff.brief", false],
        ]);
        expect(row.actions.slice(0, 3).map((a) => a.run)).toEqual([
            { kind: "handoff", requestid: "r1", decision: "once" },
            { kind: "handoff", requestid: "r1", decision: "always" },
            { kind: "handoff", requestid: "r1", decision: "block" },
        ]);
        expect(row.actions[3].run).toEqual({ kind: "brief" });
        expect(row.actions.some((a) => a.run.kind === "later")).toBe(false);
        expect(row.actions.some((a) => a.run.kind === "ignore")).toBe(false);
    });

    it("counts in the badge, as a wait, with the other rows", () => {
        const list = buildToHandle(
            input({ handoffs: [request("r1"), request("r2")], states: states(agent("b1", "waiting")) })
        );
        expect(toHandleBadge(list)).toMatchObject({ count: 3, tone: "waiting" });
        expect(toHandleBadge(buildToHandle(input({ handoffs: [] })))).toMatchObject({ count: 0 });
    });

    it("stands for the request's notification: one request is one row, not two", () => {
        const list = buildToHandle(
            input({ handoffs: [request("r1")], notifications: [handoffNotice("r1"), handoffNotice("r2")] })
        );
        // r2 has no pending request in the list yet: its notification keeps its own row and buttons.
        expect(list.items.map((item) => item.key).sort()).toEqual(["handoff:r1", "notif:notif-r2"]);
    });

    it("never takes the request's notification for its sender's question", () => {
        const list = buildToHandle(
            input({
                handoffs: [request("r1")],
                notifications: [handoffNotice("r1")],
                states: states(agent("bs", "waiting")),
                sessions: [session("bs", "s1")],
            })
        );
        const agentRow = list.items.find((item) => item.key === "agent:bs");
        expect(agentRow.notice).toBeNull();
        expect(agentRow.actions.map((a) => a.id)).toEqual(["goto", "later", "ignore"]);
        expect(list.items.some((item) => item.key.startsWith("notif:"))).toBe(false);
    });

    it("keeps the row when its notification was archived or filtered out", () => {
        const list = buildToHandle(input({ handoffs: [request("r1")], notifications: [] }));
        expect(list.items.map((item) => item.key)).toEqual(["handoff:r1"]);
    });

    it("leaves the list once the request is answered, wherever it was answered", () => {
        const waiting = buildToHandle(input({ handoffs: [request("r1")], notifications: [handoffNotice("r1")] }));
        expect(waiting.items).toHaveLength(1);
        const answered = buildToHandle(input({ handoffs: [], notifications: [handoffNotice("r1", { resolved: 5 })] }));
        expect(answered.items).toEqual([]);
    });

    it("names an unnamed terminal with an empty name, and a workspace with its project when it has none", () => {
        const row = buildToHandle(
            input({
                handoffs: [request("r1", { from: "", fromworkspace: "", fromproject: "forge", toworkspace: "" })],
            })
        ).items[0];
        expect(row.handoff).toMatchObject({ from: "", fromPlace: "forge", toPlace: "" });
    });

    it("reads a request without a brief by its goal", () => {
        const row = buildToHandle(input({ handoffs: [request("r1", { brief: undefined })] })).items[0];
        expect(row.handoff.brief).toEqual({ goal: "Propose characters for MoltenTerm" });
        expect(row.handoff.files).toEqual([]);
        expect(row.handoff.links).toEqual([]);
    });
});

// #1938: a handoff typed into a prompt that held text (pkg/molten/agenthandoff notifyTyped).
function typedNotice(extra: Partial<MoltentermNotification> = {}): MoltentermNotification {
    return notice("t1", "b2", {
        key: "agenthandofftyped:b2",
        source: "agents" as any,
        title: "Typed in Chloé's prompt: press Enter in its terminal to start",
        actions: [{ id: "goto", label: "Go to Chloé", kind: "open", workspaceid: "w1", tabid: "t", blockid: "b2" }],
        ...extra,
    });
}

describe("buildToHandle: a notification that only takes the developer somewhere (#1938)", () => {
    it("is listed with its way there, Done and Later, and counted while unread", () => {
        const list = buildToHandle(input({ notifications: [typedNotice()] }));
        expect(list.items.map((item) => item.key)).toEqual(["notif:t1"]);
        const row = list.items[0];
        expect(row.seen).toBe(false);
        expect(row.actions.map((a) => a.id)).toEqual(["answer:goto", "done", "later", "ignore"]);
        expect(row.actions[0].primary).toBe(true);
        expect(row.actions[1]).toMatchObject({
            labelKey: "boss.todo.done",
            run: { kind: "done", entry: typedNotice() },
        });
        expect(toHandleBadge(list).count).toBe(1);
    });

    it("counts as seen once read (Go to reads it): still listed, after what is unseen, and no longer counted", () => {
        const waiting = notice("q1", "", {
            blockid: undefined,
            source: "trust",
            time: 900,
            updated: 900,
            actions: [{ id: "allow", label: "Allow", kind: "gesture", gesture: "allow" }],
        });
        const list = buildToHandle(input({ notifications: [typedNotice({ read: true }), waiting] }));
        expect(list.items.map((item) => [item.key, item.seen])).toEqual([
            ["notif:q1", false],
            ["notif:t1", true],
        ]);
        expect(list.items[1].actions.map((a) => a.id)).toEqual(["answer:goto", "done", "later", "ignore"]);
        expect(toHandleBadge(list)).toMatchObject({ count: 1, text: "1" });
    });

    it("never stops counting a question its buttons answer, read or not, and offers it no Done", () => {
        const question = notice("q1", "", {
            blockid: undefined,
            source: "trust",
            read: true,
            actions: [{ id: "allow", label: "Allow", kind: "gesture", gesture: "allow" }],
        });
        const list = buildToHandle(input({ notifications: [question] }));
        expect(list.items[0].seen).toBe(false);
        expect(list.items[0].actions.map((a) => a.id)).not.toContain("done");
        expect(toHandleBadge(list).count).toBe(1);
    });

    it("leaves the list once resolved: the prompt was submitted, or the developer said Done", () => {
        const list = buildToHandle(input({ notifications: [typedNotice({ resolved: 300, read: true })] }));
        expect(list.items).toEqual([]);
        expect(toHandleBadge(list).count).toBe(0);
    });

    it("shows a badge of nothing when every row left is seen", () => {
        const list = buildToHandle(input({ notifications: [typedNotice({ read: true })] }));
        expect(list.items).toHaveLength(1);
        expect(toHandleBadge(list)).toMatchObject({ count: 0 });
    });
});

describe("buildToHandle: the rows settled or ignored (FR-BOSS-009, AC16, #2026)", () => {
    const waiting = () => states(agent("b1", "waiting", { since: 300 }), agent("b2", "waiting", { since: 400 }));
    const base = () => input({ states: waiting(), sessions: [session("b1", "s1"), session("b2", "s2")] });

    it("leaves out a row marked for the episode it is in, and counts the others", () => {
        const handled = markRowHandled({}, { key: "agent:b1", since: 300, tone: "waiting" }, 1);
        const list = buildToHandle({ ...base(), handled });
        expect(list.items.map((item) => item.key)).toEqual(["agent:b2"]);
        expect(toHandleBadge(list).count).toBe(1);
        expect(list.parked).toBe(0);
    });

    it("brings the row back when the fact is new: the agent waits again, or stopped on an error", () => {
        const handled = markRowHandled({}, { key: "agent:b1", since: 300, tone: "waiting" }, 1);
        const again = buildToHandle({
            ...base(),
            states: states(agent("b1", "waiting", { since: 900 }), agent("b2", "waiting")),
            handled,
        });
        expect(again.items.map((item) => item.key)).toContain("agent:b1");
        const failed = buildToHandle({
            ...base(),
            states: states(agent("b1", "error", { since: 300 }), agent("b2", "waiting")),
            handled,
        });
        expect(failed.items.map((item) => item.key)).toContain("agent:b1");
    });

    it("leaves out a failing CI and a PR ready that were marked, until the pull request changes", () => {
        const failing = pr(7, { ci: { state: "failure", success: 0, failure: 1, pending: 0, checks: [] } as any });
        const answer = answers("/work/p", failing);
        const handled = markRowHandled(
            {},
            { key: "ci:/work/p:7", since: Date.parse(failing.updatedat), tone: "error" },
            1
        );
        expect(buildToHandle({ ...base(), states: states(), answers: answer, handled }).items).toEqual([]);
        const pushed = pr(7, { ...failing, updatedat: "2026-11-02T10:00:00Z" });
        const again = buildToHandle({ ...base(), states: states(), answers: answers("/work/p", pushed), handled });
        expect(again.items.map((item) => item.key)).toEqual(["ci:/work/p:7"]);
    });

    it("hides the question of an agent row marked with it, instead of showing it as a row of its own", () => {
        const question = notice("n1", "b1", {
            actions: [
                { id: "yes", label: "Yes", kind: "gesture", gesture: "answer" },
                { id: "no", label: "No", kind: "gesture", gesture: "answer" },
            ],
        });
        const handled = markRowHandled({}, { key: "agent:b1", since: 300, tone: "waiting" }, 1);
        const list = buildToHandle({ ...base(), notifications: [question], handled });
        expect(list.items.map((item) => item.key)).toEqual(["agent:b2"]);
    });

    it("lets Later set a row aside and leaves its mark alone: it is still counted as set aside", () => {
        const list = buildToHandle({ ...base(), parked: { "agent:b1": true } });
        expect(list.items.map((item) => item.key)).toEqual(["agent:b2"]);
        expect(list.parked).toBe(1);
        expect(list.parkedKeys).toEqual(["agent:b1"]);
    });

    it("offers Ignore on every row but a hand-off request, next to Later", () => {
        const list = buildToHandle({ ...base(), notifications: [typedNotice()] });
        for (const item of list.items) {
            expect(item.actions.map((a) => a.run.kind).slice(-2)).toEqual(["later", "ignore"]);
        }
    });
});

describe("a waiting agent's row says the same in both languages (#2155)", () => {
    it("says the agent waits for the developer, not that it asks an approval", () => {
        expect(en.boss.todo.agentWaiting).toBe("{name} waits for you");
        expect(fr.boss.todo.agentWaiting).toBe("{name} vous attend");
    });
});
