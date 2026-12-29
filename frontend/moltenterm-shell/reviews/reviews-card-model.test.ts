// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The Reviews card's one state (#1060, FR-REV-001 AC11): every state of the mockup's table, the precedence between
// them, the one primary action, the menu and the facts.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { I18nModel } from "../i18n/i18n";
import { wordPhrase } from "../i18n/phrase";
import { CardInput, cardState, CardStateKind, CardStateKinds } from "./reviews-card-model";
import type { ReviewCheck, ReviewPr } from "./reviews-model";
import type { SecurityReason } from "./reviews-security-model";
import type { PrTask } from "./reviews-task-model";
import type { AgentBarFacts } from "./reviews-upcoming-model";
import type { SecurityCardFacts } from "./security-card-model";
import type { SecurityFix } from "./security-fix-model";

const Green: ReviewCheck[] = [
    { name: "Backend", state: "success" },
    { name: "Build", state: "success" },
    { name: "Frontend", state: "success" },
    { name: "Lint", state: "success" },
];

function pr(over: Partial<ReviewPr> = {}, checks: ReviewCheck[] = Green): ReviewPr {
    const count = (s: string) => checks.filter((c) => c.state === s).length;
    const failure = count("failure");
    const pending = count("pending");
    return {
        number: 1101,
        title: "Workspace colours from the logo",
        url: "https://github.com/acme/app/pull/1101",
        branch: "feature/1101-colours",
        base: "develop",
        headoid: "abc1234",
        createdat: "",
        updatedat: "",
        merge: "clean",
        ci: {
            state: failure > 0 ? "failure" : pending > 0 ? "pending" : checks.length > 0 ? "success" : "none",
            success: count("success"),
            failure,
            pending,
            checks,
        },
        report: { state: "present" },
        unpublished: 0,
        ...over,
    };
}

const Nathan: AgentBarFacts = { kind: "panel", blockId: "nathan", name: "Nathan", state: "working", since: 1 };
const Diane: AgentBarFacts = { kind: "panel", blockId: "diane", name: "Diane", state: "waiting", since: 1 };
const Jeanne: AgentBarFacts = { kind: "panel", blockId: "jeanne", name: "Jeanne", state: "idle", since: 1 };
const Background: AgentBarFacts = {
    kind: "background",
    name: "",
    state: "background",
    since: 1,
    parentBlockId: "salome",
    parentName: "Salomé",
};
const Rebase: PrTask = { kind: "rebase", name: "Jeanne", blockId: "jeanne", head: "abc1234", at: 1 };
const Fix: PrTask = { kind: "investigate", name: "Salomé", blockId: "salome", head: "abc1234", at: 1 };

const Failed = (name = "Backend"): ReviewCheck => ({ name, state: "failure", runid: 7 });
const Scan = "Dependency security / Scan dependencies";
const fixInFlight: SecurityFix = {
    fingerprint: "aaaa",
    ids: ["GO-2026-9101"],
    dir: "/p",
    state: "working",
    auto: true,
    ticket: 4109,
    pr: 4110,
    startedat: 1,
    updatedat: 2,
};

// What the answer says of a pull request held by the shared scan block: the fix in flight that stands for it, or none.
function blockedBy(
    fix: SecurityFix,
    reasons: SecurityReason[] = ["trunk"],
    merged: SecurityFix = null
): SecurityCardFacts {
    return { blocked: { fingerprint: "aaaa", checks: [Scan], reasons, fix, merged } };
}
// #1713: the agent's "AI testing / Local CI" status, as wavesrv rereads it with the local CI.
const WaitingLocal: ReviewCheck = { name: "AI testing / Local CI", state: "untrusted" };
const StoppedAt = Date.UTC(2026, 9, 28, 13, 7);
const StoppedLocal: ReviewCheck = { name: "AI testing / Local CI", state: "interrupted", stoppedat: StoppedAt };
const ElsewhereLocal: ReviewCheck = {
    name: "AI testing / Local CI",
    state: "notlocal",
    startedat: "2026-10-28T13:07:40Z",
};

function state(input: Partial<CardInput> & { pr: ReviewPr }) {
    return cardState({ agents: [], ...input });
}

function words(input: Partial<CardInput> & { pr: ReviewPr }) {
    const s = state(input);
    return {
        kind: s.kind,
        sentence: wordPhrase(s.sentence),
        why: wordPhrase(s.why),
        primary: wordPhrase(s.primary?.label),
        molten: s.molten,
        menu: s.menu.map((a) => (a.disabled ? `${wordPhrase(a.label)} (off)` : wordPhrase(a.label))),
        facts: s.facts.map((f) => wordPhrase(f.text)),
        history: wordPhrase(s.history),
    };
}

// One case per state of the mockup, each the only thing that applies.
const Cases: { kind: CardStateKind; input: Partial<CardInput> & { pr: ReviewPr } }[] = [
    // #2712: the mandatory fix's own pull request, green.
    {
        kind: "fix-merge",
        input: { pr: pr(), security: { own: { fix: { ...fixInFlight, state: "ready" }, unblocks: [] } } },
    },
    { kind: "agent-waiting", input: { pr: pr(), agents: [Diane] } },
    { kind: "agent-working", input: { pr: pr({ merge: "conflicts", draft: true }), agents: [Nathan] } },
    // #1841: a draft held until another PR merges.
    {
        kind: "waiting-on",
        input: {
            pr: pr({ draft: true }),
            agents: [Jeanne],
            agentReadies: true,
            waitsOn: [{ number: 1099, title: "Logo palette", kind: "pr", state: "open", from: "body" }],
        },
    },
    // FR-REV-036: the one failed check is the shared dependency scan; a fix is on it, or the block above asks.
    {
        kind: "security-blocked",
        input: { pr: pr({ merge: "failing" }, [Failed(Scan), ...Green.slice(1)]), security: blockedBy(fixInFlight) },
    },
    { kind: "agent-finish", input: { pr: pr({ draft: true }), agents: [Jeanne], agentReadies: true } },
    {
        kind: "interrupted",
        input: {
            pr: pr({ merge: "conflicts" }),
            agents: [Jeanne],
            task: Rebase,
            taskState: "stuck",
            taskOwner: Jeanne,
            taskLive: true,
        },
    },
    { kind: "conflicts", input: { pr: pr({ merge: "conflicts" }) } },
    {
        kind: "security-alert",
        input: { pr: pr({ merge: "failing" }, [Failed(Scan), ...Green.slice(1)]), security: blockedBy(null) },
    },
    { kind: "failing", input: { pr: pr({ merge: "failing" }, [Failed(), ...Green.slice(1)]), rerunnable: true } },
    // #2712: a mandatory fix in flight on its base holds a PR nothing is wrong with.
    { kind: "fix-held", input: { pr: pr(), security: { held: { fix: fixInFlight } } } },
    // #1876: the merge queue stopped on a PR that is otherwise fine.
    { kind: "queue-stopped", input: { pr: pr(), batchStopped: true } },
    { kind: "ci-trust", input: { pr: pr({ merge: "failing" }, [WaitingLocal, ...Green]) } },
    { kind: "ci-stopped", input: { pr: pr({ merge: "failing" }, [StoppedLocal, ...Green]) } },
    { kind: "review-required", input: { pr: pr({ merge: "blocked", reviewdecision: "REVIEW_REQUIRED" }) } },
    // FR-REV-037: a review thread still open holds the merge back, and so do threads nobody could read.
    { kind: "threads-open", input: { pr: pr({ threads: { read: true, unresolved: 2 } }) } },
    { kind: "ci-elsewhere", input: { pr: pr({ merge: "failing" }, [ElsewhereLocal, ...Green]) } },
    { kind: "threads-unread", input: { pr: pr({ threads: { read: false } }) } },
    { kind: "draft-ready", input: { pr: pr({ draft: true, report: { state: "missing" } }) } },
    {
        kind: "ci-running",
        input: {
            pr: pr({ merge: "behind" }, [
                { name: "Backend", state: "pending" },
                { name: "Build", state: "pending" },
                ...Green.slice(2),
            ]),
        },
    },
    { kind: "ready", input: { pr: pr() } },
];

function caseOf(kind: CardStateKind) {
    return Cases.find((c) => c.kind === kind).input;
}

describe("cardState: the nine states (#1060)", () => {
    it("covers every state of the table", () => {
        expect(Cases.map((c) => c.kind)).toEqual([...CardStateKinds]);
    });

    it.each(Cases)("$kind", ({ kind, input }) => {
        expect(state(input).kind).toBe(kind);
    });

    it("an agent waits: Answer {name}, molten, its work and Stop in the menu", () => {
        const w = words({ pr: pr(), agents: [Diane] });
        expect(w.sentence).toBe("Diane is waiting for you");
        expect(w.primary).toBe("Answer Diane");
        expect(w.molten).toBe(true);
        expect(w.menu).toEqual(["Open its work", "Stop Diane", "Open on GitHub"]);
        expect(state({ pr: pr(), agents: [Diane] }).primary.blockId).toBe("diane");
    });

    it("an agent on it: Follow {name}, calm; conflicts are its reason, not an alarm; only follow, stop and read (#2712)", () => {
        const s = state({ pr: pr({ merge: "conflicts", draft: true }), agents: [Nathan, Jeanne], task: Rebase });
        const w = words({ pr: pr({ merge: "conflicts", draft: true }), agents: [Nathan, Jeanne], task: Rebase });
        expect(w.sentence).toBe("Nathan is on it");
        expect(w.why).toBe("conflicts with develop");
        expect(w.primary).toBe("Follow Nathan");
        expect(s.molten).toBe(false);
        expect(s.tone).toBe("agent");
        expect(s.turn).toBe("waiting");
        expect(w.facts).not.toContain("conflicts with develop");
        const ready = s.menu.find((a) => a.id === "mark-ready");
        expect(wordPhrase(ready.disabled)).toBe("Nathan is still working on it: follow it, or stop it first.");
        expect(w.menu).toEqual([
            "Mark ready for review: the PR leaves draft (off)",
            "Open its work",
            "Stop Nathan",
            "Open on GitHub",
        ]);
    });

    it("an agent on its own task names it", () => {
        const task: PrTask = { kind: "rebase", name: "Simon", blockId: "nathan", head: "h", at: 1 };
        const w = words({
            pr: pr({ merge: "conflicts" }),
            agents: [Nathan],
            task,
            taskState: "running",
            taskOwner: Nathan,
        });
        expect(w.sentence).toBe("Nathan is rebasing onto develop");
        expect(w.why).toBe("");
        expect(w.facts).not.toContain("conflicts with develop");
    });

    it("a sub-agent or a background agent is followed through its parent session", () => {
        const s = state({ pr: pr({ draft: true }), agents: [Background] });
        expect(s.kind).toBe("agent-working");
        expect(wordPhrase(s.primary.label)).toBe("Follow Salomé");
        expect(s.primary.blockId).toBe("salome");
    });

    // #2879: the background agent is a guess from its worktree's recent changes; it never outranks a pull request that
    // is ready, green and mergeable, which is the developer's to merge.
    describe("a ready, green, mergeable pull request whose worktree changed lately (#2879)", () => {
        const Now = Date.UTC(2026, 11, 7, 10, 0);
        const lately: AgentBarFacts = { ...Background, since: Now - 3 * 60_000 };

        it("is ready to merge, not in progress, and its merge is offered", () => {
            const s = state({ pr: pr(), agents: [lately], now: Now });
            expect(s.kind).toBe("ready");
            expect(s.turn).toBe("ready");
            expect(s.primary.id).toBe("validate");
            expect(s.primary.disabled).toBeUndefined();
            expect(s.molten).toBe(true);
        });

        it("says what truly runs on it: nothing, its CI green", () => {
            const s = state({ pr: pr(), agents: [lately], now: Now });
            expect(s.status.running).toBe(false);
            expect(s.works).toBe(false);
            expect(wordPhrase(s.status.line)).toMatch(/^Nothing runs/);
        });

        it("the mandatory fix's own green pull request stays the merge to make", () => {
            const own = { own: { fix: { ...fixInFlight, state: "ready" as const }, unblocks: [] } };
            expect(state({ pr: pr(), agents: [lately], security: own, now: Now }).kind).toBe("fix-merge");
        });

        it("keeps the guess while the pull request is not the developer's to merge yet", () => {
            expect(state({ pr: pr({ draft: true }), agents: [lately], now: Now }).kind).toBe("agent-working");
            expect(state({ pr: pr({ merge: "conflicts" }), agents: [lately], now: Now }).kind).toBe("agent-working");
            expect(state({ pr: pr({}, [Failed()]), agents: [lately], now: Now }).kind).toBe("agent-working");
            const running = pr({}, [{ name: "Backend", state: "pending" }]);
            expect(state({ pr: running, agents: [lately], now: Now }).kind).toBe("agent-working");
        });

        it("an agent at work on evidence still holds it (#2712)", () => {
            expect(state({ pr: pr(), agents: [Nathan, lately], now: Now }).kind).toBe("agent-working");
        });
    });

    it("Validate while an agent works waits for it, and says why (#2712, in place of #943's confirmation)", () => {
        const s = state({ pr: pr(), agents: [Nathan] });
        const validate = s.menu.find((a) => a.id === "validate");
        expect(wordPhrase(validate.disabled)).toBe("Nathan is still working on it: follow it, or stop it first.");
        expect(s.menu.map((a) => a.id)).toEqual(["open-work", "stop", "validate", "github"]);
    });

    it("a draft in an agent's board column without a visible agent: an agent is on it, calm", () => {
        const w = words({
            pr: pr({ draft: true }),
            boardTurn: { owner: "agent", kind: "agent", status: "AI Testing" },
            boardStatus: "AI Testing",
        });
        expect(w.kind).toBe("agent-working");
        expect(w.sentence).toBe("An agent is on it");
        expect(w.why).toBe("column AI Testing");
        expect(w.molten).toBe(false);
    });

    it("an agent works without a terminal here: the card asks nothing, Mark ready first in the menu (#1085)", () => {
        const input = {
            pr: pr({ draft: true }),
            boardTurn: { owner: "agent" as const, kind: "agent" as const, status: "In Progress" },
            boardStatus: "In Progress",
        };
        expect(state(input).primary).toBeNull();
        expect(words(input).menu).toEqual([
            "Mark ready for review: the PR leaves draft",
            "Assisted review",
            "Launch this version",
            "Open on GitHub",
        ]);
        const commit = state({ pr: pr({ draft: true }), boardTurn: { owner: "agent", kind: "agent" } });
        expect(commit.primary).toBeNull();
        expect(commit.menu[0].id).toBe("mark-ready");
        const ready = state({ pr: pr(), boardTurn: { owner: "agent", kind: "agent" } });
        expect(ready.kind).toBe("ready");
    });

    it("an agent with a terminal to follow keeps Follow, not a task (#1085)", () => {
        expect(state({ pr: pr({ draft: true }), agents: [Nathan] }).primary.id).toBe("follow");
        expect(state({ pr: pr({ draft: true }), agents: [Nathan] }).menu[0].id).toBe("mark-ready");
    });

    it("work interrupted, session open: Relaunch {name}, molten", () => {
        const w = words(caseOf("interrupted"));
        expect(w.sentence).toBe("Work interrupted");
        expect(w.why).toBe("Jeanne stopped before finishing the rebase");
        expect(w.primary).toBe("Relaunch Jeanne");
        expect(w.molten).toBe(true);
    });

    it("conflicts, nobody on it: Hand the rebase over; Validate is shown off with GitHub's reason", () => {
        const s = state({ pr: pr({ merge: "conflicts" }) });
        expect(wordPhrase(s.primary.label)).toBe("Hand the rebase over");
        expect(s.tone).toBe("broken");
        expect(s.turn).toBe("yours");
        const validate = s.menu.find((a) => a.id === "validate");
        expect(wordPhrase(validate.disabled)).toBe("Conflicts with develop: ask for a rebase first.");
        expect(s.menu.some((a) => a.id === "investigate")).toBe(false);
    });

    it("CI failing: one mention of the failure, Analyze and resolve, Rerun named apart from Relaunch", () => {
        const input = {
            pr: pr({ merge: "failing" }, [Failed(), ...Green.slice(1)]),
            rerunnable: true,
            task: Fix,
            taskState: "stuck" as const,
            taskLive: false,
            headFails: ["Backend"],
        };
        const w = words(input);
        expect(w.kind).toBe("failing");
        expect(w.sentence).toBe("CI failing: Backend");
        expect(w.why).toBe("on the latest commit");
        expect(w.primary).toBe("Analyze and resolve");
        expect(w.facts).toEqual(["3 other checks green", "report"]);
        expect(w.history).toBe("Salomé stopped before finishing the resolution of what blocks it.");
        expect(w.menu).toEqual([
            "Rerun failed jobs: Backend",
            "Start an agent",
            "Validate",
            "Assisted review",
            "Open on GitHub",
        ]);
    });

    it("changes requested is agent-fixable: Analyze and resolve", () => {
        const w = words({ pr: pr({ reviewdecision: "CHANGES_REQUESTED", merge: "blocked" }) });
        expect(w.kind).toBe("failing");
        expect(w.sentence).toBe("Changes requested");
        expect(w.primary).toBe("Analyze and resolve");
    });

    it("review required is amber and the developer's: Assisted review, no Analyze and resolve", () => {
        const s = state({ pr: pr({ merge: "blocked", reviewdecision: "REVIEW_REQUIRED" }) });
        expect(wordPhrase(s.sentence)).toBe("Review required");
        expect(wordPhrase(s.why)).toBe("GitHub awaits an approval");
        expect(s.tone).toBe("you");
        expect(s.primary.id).toBe("assisted-review");
        expect(s.molten).toBe(true);
        expect(s.menu.map((a) => a.id)).toEqual(["validate", "launch", "github"]);
        expect(s.menu[0].disabled).toBeTruthy();
    });

    // #1212: in a workflow without Human Testing a draft is its agent's even with its agent idle, its quick checks
    // green or its CI red: Resume {name}, calm, in Agents on it; the developer can still take it over from the menu.
    it("a draft its agent stopped before marking ready: Resume {name}, never the developer's", () => {
        const w = words({ pr: pr({ draft: true }), agents: [Jeanne], agentReadies: true });
        expect(w.kind).toBe("agent-finish");
        expect(w.sentence).toBe("Jeanne still has to mark it ready");
        expect(w.why).toBe("your workflow has no Human Testing: the agent marks its draft ready itself");
        expect(w.primary).toBe("Resume Jeanne");
        expect(w.molten).toBe(false);
        expect(w.menu[0]).toBe("Mark ready for review: the PR leaves draft");
        const s = state({ pr: pr({ draft: true }), agents: [Jeanne], agentReadies: true });
        expect([s.turn, s.works, s.motion]).toEqual(["agents", false, null]);
        const red = words({ pr: pr({ draft: true }, [Failed()]), agentReadies: true });
        expect([red.kind, red.why, red.primary]).toEqual(["agent-finish", "CI failing: Backend", "Resume an agent"]);
        const conflicts = words({ pr: pr({ draft: true, merge: "conflicts" }), agentReadies: true });
        expect([conflicts.kind, conflicts.why]).toEqual(["agent-finish", "conflicts with develop"]);
        const workflowOnly = state({
            pr: pr({ draft: true }),
            agentReadies: true,
            boardTurn: { owner: "agent", kind: "agent", workflow: true },
        });
        expect(workflowOnly.kind).toBe("agent-finish");
        // Its AI Testing column says nothing of an agent at work in this workflow; a recent commit does.
        const aiTesting = { owner: "agent" as const, kind: "agent" as const, status: "AI Testing" };
        expect(state({ pr: pr({ draft: true }), agentReadies: true, boardTurn: aiTesting }).kind).toBe("agent-finish");
        expect(
            state({ pr: pr({ draft: true }), agentReadies: true, boardTurn: aiTesting, recentCommit: true }).kind
        ).toBe("agent-working");
        expect(state({ pr: pr({ draft: true }), boardTurn: aiTesting }).kind).toBe("agent-working");
        expect(state({ pr: pr({ draft: true }), agents: [Nathan], agentReadies: true }).kind).toBe("agent-working");
        expect(state({ pr: pr({ draft: true }), agents: [Diane], agentReadies: true }).kind).toBe("agent-waiting");
    });

    // #1790: a sub-agent that finished on a green draft in AI Testing, its commit still recent: the card says whose
    // turn it is, with Resume and no dominoes; the dominoes stay while an agent really works on the PR.
    describe("a finished agent's draft says whose turn it is (#1790)", () => {
        const sub = (state: AgentBarFacts["state"]): AgentBarFacts => ({
            kind: "subagent",
            name: "",
            state,
            since: 1,
            parentBlockId: "arthur",
            parentName: "Arthur",
            subState: state === "done" ? "done" : "running",
        });
        const signed = { agents: [{ firstname: "Arthur", agent: "claude" }] } as Partial<ReviewPr>;
        const aiTesting = { owner: "agent" as const, kind: "agent" as const, status: "AI Testing" };

        it("an agent working: on it, with the dominoes", () => {
            const s = state({
                pr: pr({ draft: true, ...signed }),
                agents: [sub("working")],
                agentReadies: true,
                recentCommit: true,
            });
            expect(s.kind).toBe("agent-working");
            expect(wordPhrase(s.sentence)).toBe("Arthur is on it");
            expect(s.works).toBe(true);
            expect(s.motion).not.toBeNull();
        });

        it("finished on a green draft: Done · Arthur has to mark it ready, Resume Arthur, no dominoes", () => {
            const input = {
                pr: pr({ draft: true, ...signed }),
                agents: [sub("done")],
                agentReadies: true,
                recentCommit: true,
                boardStatus: "AI Testing",
            };
            const s = state(input);
            const w = words(input);
            expect(s.kind).toBe("agent-finish");
            expect(w.sentence).toBe("Done · Arthur has to mark it ready");
            expect(w.sentence).not.toBe("An agent is on it");
            expect(w.primary).toBe("Resume Arthur");
            expect(s.lead?.name).toBe("Arthur");
            expect([s.turn, s.works, s.motion, s.molten]).toEqual(["agents", false, null, false]);
        });

        it("finished on a red CI: Done · Arthur has to pick it up again, the failure as its reason", () => {
            const input = {
                pr: pr({ draft: true, ...signed }, [Failed(), ...Green.slice(1)]),
                agents: [sub("done")],
                agentReadies: true,
                recentCommit: true,
            };
            const s = state(input);
            const w = words(input);
            expect(s.kind).toBe("agent-finish");
            expect(w.sentence).toBe("Done · Arthur has to pick it up again");
            expect(w.why).toBe("CI failing: Backend");
            expect(w.primary).toBe("Resume Arthur");
            expect([s.works, s.motion]).toEqual([false, null]);
        });

        it("finished without a name: Done · the agent has to mark it ready", () => {
            const anon: AgentBarFacts = { ...sub("done"), parentName: "", parentBlockId: "" };
            const s = state({ pr: pr({ draft: true }), agents: [anon], agentReadies: true, recentCommit: true });
            expect(s.kind).toBe("agent-finish");
            expect(wordPhrase(s.sentence)).toBe("Done · the agent has to mark it ready");
        });

        it("no agent known: a recent commit or an agent's column still reads as an agent on it", () => {
            const commit = state({ pr: pr({ draft: true }), agentReadies: true, recentCommit: true });
            expect([commit.kind, wordPhrase(commit.sentence), commit.works]).toEqual([
                "agent-working",
                "An agent is on it",
                true,
            ]);
            expect(state({ pr: pr({ draft: true }), boardTurn: aiTesting }).kind).toBe("agent-working");
        });

        it("finished with Human Testing: the draft is the developer's to test", () => {
            const s = state({ pr: pr({ draft: true, ...signed }), agents: [sub("done")], recentCommit: true });
            expect(s.kind).toBe("draft-ready");
            expect(s.turn).toBe("yours");
            expect(s.works).toBe(false);
        });
    });

    it("no draft reads Ready, whatever its quick checks say (#1212)", () => {
        const quick: ReviewCheck[] = [...Green, { name: "Build", state: "neutral" }];
        for (const agentReadies of [false, true]) {
            const s = words({ pr: pr({ draft: true }, quick), agentReadies });
            expect(s.sentence).not.toMatch(/ready for review|ready to merge/i);
            expect(s.kind).not.toBe("ready");
        }
        expect(words({ pr: pr() }).sentence).toBe("Ready to merge");
    });

    it("a draft to test: Mark ready, its confirmation names the missing report", () => {
        const s = state({ pr: pr({ draft: true, report: { state: "missing" } }) });
        expect(wordPhrase(s.sentence)).toBe("Draft to test");
        expect(s.primary.id).toBe("mark-ready");
        expect(wordPhrase(s.primary.confirm)).toBe("No test report yet.");
        // Grey with its meaning on hover, never the warning colour (#1351, FR-REV-032 AC3).
        const report = s.facts.find((f) => f.id === "report");
        expect(report.tone).toBe("muted");
        expect(wordPhrase(report.title)).toContain("No test report comment on this pull request yet.");
    });

    it("without SaaSFoundry a test report is optional: no fact, no confirmation (#2701)", () => {
        const draft = state({ pr: pr({ draft: true, report: { state: "optional" } }) });
        expect(draft.primary.id).toBe("mark-ready");
        expect(draft.primary.confirm).toBeUndefined();
        expect(draft.facts.find((f) => f.id === "report")).toBeUndefined();
        expect(
            state({ pr: pr({ report: { state: "optional" } }) }).facts.find((f) => f.id === "report")
        ).toBeUndefined();
    });

    it("CI running: no action beside it, Validate waits for it, behind is a fact (#2712)", () => {
        const w = words(caseOf("ci-running"));
        expect(w.sentence).toBe("Waiting for the CI");
        expect(w.why).toBe("");
        expect(wordPhrase(state(caseOf("ci-running")).status.line)).toBe("CI running · 2/4 · Backend, Build");
        expect(w.primary).toBe("");
        expect(w.molten).toBe(false);
        expect(w.menu).toEqual(["Validate (off)", "Open on GitHub"]);
        expect(wordPhrase(state(caseOf("ci-running")).menu[0].disabled)).toBe("Its checks still run: wait for them.");
        expect(w.facts).toContain("behind develop, GitHub will update it");
    });

    it("ready to merge: Validate, molten, green facts", () => {
        const w = words({ pr: pr() });
        expect(w.sentence).toBe("Ready to merge");
        expect(w.primary).toBe("Validate");
        expect(w.molten).toBe(true);
        expect(w.facts).toEqual(["CI 4/4", "report"]);
        expect(w.menu).toEqual(["Assisted review", "Launch this version", "Open on GitHub"]);
    });
});

describe("cardState: precedence (#1060)", () => {
    it("a waiting agent wins over a working one, conflicts and a failure", () => {
        const s = state({ pr: pr({ merge: "conflicts" }, [Failed()]), agents: [Nathan, Diane] });
        expect(s.kind).toBe("agent-waiting");
    });

    it("a working agent wins over a stuck task, conflicts and a failure", () => {
        const s = state({
            pr: pr({ merge: "conflicts" }, [Failed()]),
            agents: [Nathan, Jeanne],
            task: Rebase,
            taskState: "stuck",
            taskOwner: Jeanne,
            taskLive: true,
        });
        expect(s.kind).toBe("agent-working");
    });

    it("an open stopped task wins over conflicts; a gone one leaves them the state, with a history line", () => {
        const pr1 = pr({ merge: "conflicts" });
        expect(state({ pr: pr1, task: Rebase, taskState: "stuck", taskLive: true, taskOwner: Jeanne }).kind).toBe(
            "interrupted"
        );
        const gone = state({ pr: pr1, task: Rebase, taskState: "stuck", taskLive: false });
        expect(gone.kind).toBe("conflicts");
        expect(gone.history).toBeTruthy();
    });

    it("a gone stopped task with nothing else left reads interrupted: Start an agent", () => {
        const s = state({ pr: pr(), task: Rebase, taskState: "stuck", taskLive: false });
        expect(s.kind).toBe("interrupted");
        expect(s.primary.id).toBe("start-agent");
    });

    it("conflicts win over a failure", () => {
        expect(state({ pr: pr({ merge: "conflicts" }, [Failed()]) }).kind).toBe("conflicts");
    });

    it("a failure wins over a required review", () => {
        expect(state({ pr: pr({ merge: "blocked", reviewdecision: "REVIEW_REQUIRED" }, [Failed()]) }).kind).toBe(
            "failing"
        );
    });

    it("a block with only running checks reads CI running, not a rule", () => {
        const s = state({ pr: pr({ merge: "blocked" }, [{ name: "Backend", state: "pending" }]) });
        expect(s.kind).toBe("ci-running");
    });

    it("running checks win over a draft's Mark ready and a ready PR's Validate", () => {
        const running: ReviewCheck[] = [{ name: "Backend", state: "pending" }];
        expect(state({ pr: pr({ draft: true }, running) }).kind).toBe("ci-running");
        expect(state({ pr: pr({}, running) }).kind).toBe("ci-running");
    });

    it("GitHub still computing the merge reads as waiting", () => {
        const s = state({ pr: pr({ merge: "unknown" }) });
        expect(s.kind).toBe("ci-running");
        expect(wordPhrase(s.sentence)).toBe("GitHub is checking the merge");
    });
});

describe("Analyze and resolve only for what an agent can fix (#1060, FR-REV-028 AC12)", () => {
    const offers = (p: ReviewPr) => {
        const s = state({ pr: p });
        return s.primary.id === "investigate" || s.menu.some((a) => a.id === "investigate");
    };

    it("not for a branch only behind its base, a missing report alone or a required review", () => {
        expect(offers(pr({ merge: "behind" }))).toBe(false);
        expect(offers(pr({ report: { state: "missing" } }))).toBe(false);
        expect(offers(pr({ merge: "blocked", reviewdecision: "REVIEW_REQUIRED" }))).toBe(false);
    });

    it("not beside the rebase on conflicts", () => {
        expect(offers(pr({ merge: "conflicts" }))).toBe(false);
    });

    it("for failed checks, local ones included, and requested changes", () => {
        expect(offers(pr({}, [{ name: "local-e2e", state: "failure", local: true }]))).toBe(true);
        expect(offers(pr({ reviewdecision: "CHANGES_REQUESTED" }))).toBe(true);
    });
});

describe("one orange button per card, only on the developer's turn", () => {
    it("molten only for the developer's moves", () => {
        const molten = Cases.filter((c) => state(c.input).molten).map((c) => c.kind);
        expect(molten).toEqual([
            "fix-merge",
            "agent-waiting",
            "interrupted",
            "conflicts",
            "failing",
            "ci-trust",
            "ci-stopped",
            "review-required",
            "threads-open",
            "draft-ready",
            "ready",
        ]);
    });
});

describe("the dominoes mean work in progress (#1085, FR-REV-022 AC13)", () => {
    const Running: ReviewCheck[] = [
        ...Green.slice(0, 3),
        ...Array.from({ length: 10 }, (_, i): ReviewCheck => ({ name: `Job ${i}`, state: "pending" })),
    ];
    const InProgress = { boardTurn: { owner: "agent" as const, kind: "agent" as const, status: "In Progress" } };

    it("an agent inferred from the board column: the state line shows them", () => {
        const s = state({ pr: pr({ draft: true }, Running), ...InProgress, boardStatus: "In Progress" });
        expect(s.kind).toBe("agent-working");
        expect([s.works, s.motion]).toEqual([true, "state"]);
    });

    it("an agent inferred from a recent commit: the state line shows them", () => {
        const s = state({ pr: pr({ draft: true }), boardTurn: { owner: "agent", kind: "agent" } });
        expect([s.kind, s.motion]).toEqual(["agent-working", "state"]);
    });

    it("a live working agent or a background agent: their line shows them, the state keeps its dot", () => {
        expect(state({ pr: pr(), agents: [Nathan] }).motion).toBe("agent");
        // #2879: on a draft; a ready, green, mergeable PR is the developer's whatever the guess says.
        expect(state({ pr: pr({ draft: true }), agents: [Background] }).motion).toBe("agent");
        expect(state({ pr: pr({ draft: true }), agents: [Background] }).works).toBe(true);
    });

    it("CI running with nothing asked: the state line shows them", () => {
        const s = state(caseOf("ci-running"));
        expect([s.kind, s.works, s.motion]).toEqual(["ci-running", true, "state"]);
        expect(state({ ...caseOf("ci-running"), agents: [Jeanne] }).motion).toBe("state");
    });

    it("nothing works: no dominoes", () => {
        for (const kind of [
            "agent-waiting",
            "interrupted",
            "conflicts",
            "failing",
            "review-required",
            "draft-ready",
            "ready",
        ]) {
            const s = state(Cases.find((c) => c.kind === kind).input);
            expect([kind, s.works, s.motion]).toEqual([kind, false, null]);
        }
    });

    it("never two animations on one card", () => {
        const inputs: (Partial<CardInput> & { pr: ReviewPr })[] = [
            ...Cases.map((c) => c.input),
            { pr: pr({ draft: true }, Running), agents: [Nathan], ...InProgress },
            { pr: pr({}, Running), agents: [Nathan, Background] },
            { pr: pr({ draft: true }, Running), ...InProgress },
        ];
        for (const input of inputs) {
            const s = state(input);
            const barMoves = (input.agents ?? []).some((a) => a.state === "working" || a.state === "background");
            expect(barMoves && s.motion === "state").toBe(false);
        }
    });

    it("a stopped task's line does not animate: the state line may", () => {
        const s = state({
            pr: pr({}, Running),
            agents: [Background],
            task: Fix,
            taskState: "stuck",
            taskOwner: Background,
            taskLive: true,
        });
        expect([s.kind, s.motion]).toEqual(["agent-working", "state"]);
    });

    it("while checks run the status line says so, and the facts carry no green check for them (#1876)", () => {
        const s = state({ pr: pr({ draft: true }, Running), ...InProgress });
        expect(wordPhrase(s.status.line)).toBe("CI running · 3/13 · Job 0, Job 1 +8");
        expect(s.status.running).toBe(true);
        expect(s.facts.find((f) => f.id === "ci")).toBeUndefined();
    });

    it("the CI fact once every check passed: the check mark", () => {
        const ci = state({ pr: pr() }).facts.find((f) => f.id === "ci");
        expect([wordPhrase(ci.text), ci.tone]).toEqual(["CI 4/4", "ok"]);
    });

    it("skipped checks are done but not green: named, no check mark", () => {
        const skipped: ReviewCheck[] = [
            ...Green.slice(0, 3),
            ...Array.from({ length: 10 }, (_, i): ReviewCheck => ({ name: `Job ${i}`, state: "neutral" })),
        ];
        const ci = state({ pr: pr({}, skipped) }).facts.find((f) => f.id === "ci");
        // FR-REV-037 AC9: a skipped check is not a missing one, so the count is of the checks that ran.
        expect([wordPhrase(ci.text), ci.tone]).toEqual(["CI 3/3, 10 skipped", "muted"]);
    });
});

describe("the other branches of the PR's ticket (#1172)", () => {
    it("lists them on the card, never as upcoming", () => {
        expect(words({ pr: pr(), others: [{ branch: "test/1101-local" }] }).facts).toContain(
            "also on this ticket: the branch test/1101-local"
        );
        expect(words({ pr: pr(), others: [{ branch: "test/1101-a" }, { branch: "test/1101-b" }] }).facts).toContain(
            "also on this ticket: the branches test/1101-a, test/1101-b"
        );
        expect(words({ pr: pr(), others: [] }).facts.some((f) => f.startsWith("also on"))).toBe(false);
    });

    it("says a draft is the agents' by the workflow, not by a commit, when nothing else says so", () => {
        const w = words({ pr: pr({ draft: true }), boardTurn: { owner: "agent", kind: "agent", workflow: true } });
        expect(w.kind).toBe("agent-working");
        expect(w.why).toBe("your workflow leaves drafts to the agents until review");
    });
});

describe("a local CI nothing runs (#1713)", () => {
    it("waiting for approval: the developer's turn, Approve the commands, never CI running", () => {
        const s = state({ pr: pr({ merge: "failing" }, [WaitingLocal, ...Green]) });
        const w = words({ pr: pr({ merge: "failing" }, [WaitingLocal, ...Green]) });
        expect(s.turn).toBe("yours");
        expect(s.primary.id).toBe("approve-commands");
        expect(s.molten).toBe(true);
        expect(w.sentence).toBe("Local CI waiting for your approval");
        expect(w.why).toBe("its commands must be approved before the CI runs (AI testing / Local CI)");
        expect(w.primary).toBe("Approve the commands…");
        expect(w.facts.some((f) => f.includes("running"))).toBe(false);
    });

    it("waiting for approval comes before an interrupted check and GitHub's running ones", () => {
        const checks: ReviewCheck[] = [WaitingLocal, StoppedLocal, { name: "E2E", state: "pending" }, ...Green];
        expect(state({ pr: pr({ merge: "running" }, checks) }).kind).toBe("ci-trust");
        expect(state({ pr: pr({ merge: "running" }, checks.slice(1)) }).kind).toBe("ci-stopped");
    });

    it("interrupted: when it was last heard of, and Run the local CI again", () => {
        const s = state({ pr: pr({ merge: "failing" }, [StoppedLocal, ...Green]) });
        const w = words({ pr: pr({ merge: "failing" }, [StoppedLocal, ...Green]) });
        expect(s.kind).toBe("ci-stopped");
        expect(s.primary.id).toBe("run-ci");
        expect(w.sentence).toBe("Local CI interrupted");
        expect(w.why).toMatch(/^last heard of on .*2026.*, nothing runs it now \(AI testing \/ Local CI\)$/);
        expect(w.primary).toBe("Run the local CI again");
        const unknown = words({ pr: pr({}, [{ ...StoppedLocal, stoppedat: undefined }, ...Green]) });
        expect(unknown.why).toBe("nothing runs it now (AI testing / Local CI)");
    });

    it("no run of it on this computer: calm, neither running nor interrupted, Run it here", () => {
        const s = state({ pr: pr({ merge: "failing" }, [ElsewhereLocal, ...Green]) });
        const w = words({ pr: pr({ merge: "failing" }, [ElsewhereLocal, ...Green]) });
        expect(s.kind).toBe("ci-elsewhere");
        expect([s.molten, s.works, s.motion]).toEqual([false, false, null]);
        expect(s.primary.id).toBe("run-ci");
        expect(w.sentence).toBe("Local CI not running on this computer");
        expect(w.why).toMatch(/^status posted on .*2026.*, no run of it here \(AI testing \/ Local CI\)$/);
        expect(w.primary).toBe("Run it here");
        expect(`${w.sentence} ${w.why}`).not.toMatch(/interrupted|running it/);
        expect(words({ pr: pr({}, [{ ...ElsewhereLocal, startedat: undefined }, ...Green]) }).why).toBe(
            "no run of it here (AI testing / Local CI)"
        );
    });

    it("GitHub's own running checks come before a status with no run here", () => {
        const checks: ReviewCheck[] = [ElsewhereLocal, { name: "E2E", state: "pending" }, ...Green];
        expect(state({ pr: pr({ merge: "running" }, checks) }).kind).toBe("ci-running");
    });

    it("a real failure still wins", () => {
        expect(state({ pr: pr({ merge: "failing" }, [Failed(), WaitingLocal, ...Green.slice(1)]) }).kind).toBe(
            "failing"
        );
    });
});

describe("a pull request held by a shared security block (FR-REV-036 AC17, #2591)", () => {
    const scanOnly = (extra: Partial<ReviewPr> = {}) => pr({ merge: "failing", ...extra }, [Failed(Scan), ...Green]);

    it("is blocked by the fix: grey, in progress, waits for it by name, one calm Follow the fix (#2712)", () => {
        const input = { pr: scanOnly(), security: blockedBy(fixInFlight), now: 22 * 60_000 + 1 };
        const s = state(input);
        const w = words(input);
        expect(s.kind).toBe("security-blocked");
        expect(s.tone).toBe("wait");
        expect(s.turn).toBe("waiting");
        expect(w.sentence).toBe("Waits for the fix #4109 · PR #4110");
        expect(w.why).toBe("the dependency scan fails on develop, not because of it");
        expect(w.primary).toBe("Follow the fix #4110");
        expect(s.primary.id).toBe("go-to-pr");
        expect(s.primary.target).toMatchObject({ number: 4110, kind: "pr" });
        expect(s.molten).toBe(false);
        expect(wordPhrase(s.status.line)).toBe("The fix: an agent is working on it · 22 min");
        expect(s.status.running).toBe(false);
        expect(s.works).toBe(false);
    });

    it("says what ran and which scan failed, and where its fix is", () => {
        expect(words({ pr: scanOnly(), security: blockedBy(fixInFlight) }).facts).toEqual([
            "CI 4/5",
            "Dependency security / Scan dependencies → #4110",
            "report",
        ]);
    });

    it("tags the card with the fix, and the alert when no fix is on it", () => {
        const fixed = state({ pr: scanOnly(), security: blockedBy(fixInFlight) });
        expect(fixed.tags.map((t) => [t.id, t.tone, wordPhrase(t.text)])).toEqual([
            ["security-fix", "bad", "fix #4110"],
        ]);
        const asking = state({ pr: scanOnly(), security: blockedBy(null) });
        expect(asking.tags.map((t) => [t.id, wordPhrase(t.text)])).toEqual([["security-alert", "security alert"]]);
    });

    it("points at the fix's ticket while it has no pull request, and at nothing before it has either", () => {
        const noPr = state({ pr: scanOnly(), security: blockedBy({ ...fixInFlight, pr: undefined }) });
        expect(wordPhrase(noPr.sentence)).toBe("Waits for the fix #4109");
        expect(noPr.primary.target).toMatchObject({ number: 4109, kind: "issue" });
        const nothing = state({
            pr: scanOnly(),
            security: blockedBy({ ...fixInFlight, pr: undefined, ticket: undefined }),
        });
        expect(wordPhrase(nothing.sentence)).toBe("Waits for the security fix");
        expect(nothing.primary).toBeNull();
    });

    it("says why the failure is not its own, by what the block found", () => {
        const why = (reasons: SecurityReason[]) =>
            words({ pr: scanOnly(), security: blockedBy(fixInFlight, reasons) }).why;
        expect(why(["trunk", "prs"])).toBe("the dependency scan fails on develop, not because of it");
        expect(why(["prs"])).toBe("the dependency scan fails on other pull requests too, not because of it");
        expect(why(["nodependencychange"])).toBe("it changes no dependency file: the scan fails, not because of it");
    });

    it("asks nothing of the card when no fix is on it: the block above holds the action, See the alert brings it", () => {
        const input = { pr: scanOnly(), security: blockedBy(null) };
        const s = state(input);
        const w = words(input);
        expect(s.kind).toBe("security-alert");
        expect(s.tone).toBe("broken");
        expect(s.turn).toBe("yours");
        expect(w.sentence).toBe("Blocked by the security alert above");
        expect(w.primary).toBe("See the alert");
        expect(s.primary.fingerprint).toBe("aaaa");
        expect(s.molten).toBe(false);
        expect(wordPhrase(s.status.line)).toMatch(/^Nothing runs · CI finished/);
        expect(wordPhrase(s.status.line)).toContain("red on Dependency security / Scan dependencies");
    });

    it("stays failing when something else fails besides the scan, with the fix as a fact", () => {
        const both = pr({ merge: "failing" }, [Failed(Scan), Failed("Backend"), ...Green.slice(1)]);
        const s = state({ pr: both, security: blockedBy(fixInFlight) });
        expect(s.kind).toBe("failing");
        expect(wordPhrase(s.sentence)).toBe("CI failing: Dependency security / Scan dependencies, Backend");
        expect(s.facts.map((f) => wordPhrase(f.text))).toContain("Dependency security / Scan dependencies → #4110");
        expect(s.tags.map((t) => t.id)).toEqual(["security-fix"]);
        expect(state({ pr: both, security: blockedBy(null) }).facts.map((f) => f.id)).not.toContain("scan");
    });

    it("stays failing when a review asked for changes", () => {
        const input = { pr: scanOnly({ reviewdecision: "CHANGES_REQUESTED" }), security: blockedBy(fixInFlight) };
        expect(state(input).kind).toBe("failing");
    });

    it("keeps an agent at work before it, and holds conflicts, a stopped task and a draft left to its agent (#2712)", () => {
        const working = state({ pr: scanOnly(), agents: [Nathan], security: blockedBy(fixInFlight) });
        expect(working.kind).toBe("agent-working");
        expect(working.tags.map((t) => t.id)).toEqual(["security-fix"]);
        expect(working.facts.map((f) => wordPhrase(f.text))).toContain(
            "Dependency security / Scan dependencies → #4110"
        );
        expect(wordPhrase(working.menu.find((a) => a.id === "validate").disabled)).toBe(
            "The fix #4109 · PR #4110 merges first: a mandatory fix runs on develop."
        );
        const held = [
            state({ pr: scanOnly({ merge: "conflicts" }), security: blockedBy(fixInFlight) }),
            state({
                pr: scanOnly(),
                security: blockedBy(fixInFlight),
                task: Rebase,
                taskState: "stuck",
                taskOwner: Jeanne,
                taskLive: true,
                agents: [Jeanne],
            }),
            state({
                pr: scanOnly({ draft: true }),
                agents: [Jeanne],
                agentReadies: true,
                security: blockedBy(fixInFlight),
            }),
        ];
        for (const s of held) {
            expect(s.kind).toBe("security-blocked");
            const ids = [s.primary?.id, ...s.menu.map((a) => a.id)];
            for (const competing of ["investigate", "rerun", "relaunch", "start-agent", "rebase", "resume", "launch"]) {
                expect(ids).not.toContain(competing);
            }
        }
    });

    it("is read again once the fix merged: the scan fails on the old head, which is the card's, with the fix named", () => {
        const merged: SecurityFix = { ...fixInFlight, state: "merged", mergedat: 5 };
        const s = state({ pr: scanOnly(), security: blockedBy(null, ["trunk"], merged) });
        expect(s.kind).toBe("security-alert");
        expect(s.tags.map((t) => wordPhrase(t.text))).toEqual(["fix #4110"]);
        expect(s.facts.map((f) => wordPhrase(f.text))).toContain("Dependency security / Scan dependencies → #4110");
    });

    it("is held when nothing fails while its fix is in flight (#2712), and not touched in no block", () => {
        expect(state({ pr: pr(), security: blockedBy(fixInFlight) }).kind).toBe("fix-held");
        expect(state({ pr: scanOnly() }).kind).toBe("failing");
        expect(state({ pr: pr() }).tags).toEqual([]);
    });

    it("is quiet: neither of its states takes the orange button, and the dots count them where they are listed", () => {
        expect(state({ pr: scanOnly(), security: blockedBy(fixInFlight) }).molten).toBe(false);
        expect(state({ pr: scanOnly(), security: blockedBy(null) }).molten).toBe(false);
        const inFlightTurn = state({ pr: scanOnly(), security: blockedBy(fixInFlight) }).turn;
        expect(inFlightTurn).toBe("waiting");
    });

    describe("the fix's own pull request", () => {
        const own = (state: SecurityFix["state"]): SecurityCardFacts => ({
            own: { fix: { ...fixInFlight, state }, unblocks: [4102, 4105, 4107] },
        });

        it("tells what its merge unblocks, as will unblock until it can be merged", () => {
            const ready = state({ pr: pr(), security: own("ready") });
            expect(ready.tags.map((t) => [t.id, t.tone, wordPhrase(t.text), wordPhrase(t.title)])).toEqual([
                ["unblocks", "good", "unblocks 3", "Merging it unblocks #4102, #4105, #4107"],
            ]);
            const draft = state({ pr: pr({ draft: true }), agents: [Nathan], security: own("working") });
            expect(draft.tags.map((t) => wordPhrase(t.text))).toEqual(["will unblock 3"]);
        });

        it("says that a security fix started on its own is what its agent works on", () => {
            const s = state({ pr: pr({ draft: true }), agents: [Nathan], security: own("working") });
            expect(s.kind).toBe("agent-working");
            expect(wordPhrase(s.why)).toBe("security fix started on its own");
            const byHand: SecurityCardFacts = { own: { fix: { ...fixInFlight, auto: false }, unblocks: [4102] } };
            expect(wordPhrase(state({ pr: pr({ draft: true }), agents: [Nathan], security: byHand }).why)).toBe(
                "security fix"
            );
        });

        it("keeps the conflicts and the failing checks as the reason, before the fix", () => {
            const conflicting = state({
                pr: pr({ draft: true, merge: "conflicts" }),
                agents: [Nathan],
                security: own("working"),
            });
            expect(wordPhrase(conflicting.why)).toBe("conflicts with develop");
        });

        it("has Stop in its menu in place of the agent's own, the one the block and the notification have", () => {
            const s = state({ pr: pr({ draft: true }), agents: [Nathan], security: own("working") });
            const ids = s.menu.map((a) => a.id);
            expect(ids).toContain("stop-security-fix");
            expect(ids).not.toContain("stop");
            expect(ids.indexOf("stop-security-fix")).toBeLessThan(ids.indexOf("github"));
            expect(s.menu.find((a) => a.id === "stop-security-fix").fingerprint).toBe("aaaa");
            expect(wordPhrase(s.menu.find((a) => a.id === "stop-security-fix").label)).toBe("Stop the security fix");
        });

        it("has no Stop for a fix that is someone else's, and keeps the agent's own", () => {
            const external: SecurityCardFacts = { own: { fix: { ...fixInFlight, external: true }, unblocks: [4102] } };
            const ids = state({ pr: pr({ draft: true }), agents: [Nathan], security: external }).menu.map((a) => a.id);
            expect(ids).not.toContain("stop-security-fix");
            expect(ids).toContain("stop");
        });
    });
});

describe("in French", () => {
    beforeAll(() => I18nModel.getInstance().setLanguageSetting("fr"));
    afterAll(() => I18nModel.getInstance().setLanguageSetting("en"));

    it("words the states of a pull request held by a shared security block (FR-REV-036)", () => {
        const scan = pr({ merge: "failing" }, [Failed(Scan), ...Green]);
        const blocked = words({ pr: scan, security: blockedBy(fixInFlight) });
        expect(blocked.sentence).toBe("En attente du correctif #4109 · PR #4110");
        expect(blocked.why).toBe("l'analyse des dépendances échoue sur develop, pas à cause d'elle");
        expect(blocked.primary).toBe("Suivre le correctif #4110");
        expect(blocked.facts).toContain("Dependency security / Scan dependencies → #4110");
        expect(
            wordPhrase(state({ pr: scan, security: blockedBy({ ...fixInFlight, state: "ready" }) }).status.line)
        ).toBe("Le correctif : prêt à fusionner");
        const alert = words({ pr: scan, security: blockedBy(null) });
        expect(alert.sentence).toBe("Bloquée par l'alerte de sécurité ci-dessus");
        expect(alert.primary).toBe("Voir l'alerte");
        expect(
            state({
                pr: pr(),
                security: { own: { fix: { ...fixInFlight, state: "ready" }, unblocks: [4102, 4105] } },
            }).tags.map((t) => wordPhrase(t.text))
        ).toEqual(["débloque 2"]);
    });

    it("words a local CI nothing runs (#1713)", () => {
        expect(words({ pr: pr({}, [WaitingLocal, ...Green]) }).sentence).toBe(
            "CI locale en attente de votre approbation"
        );
        expect(words({ pr: pr({}, [WaitingLocal, ...Green]) }).primary).toBe("Approuver les commandes…");
        expect(words({ pr: pr({}, [StoppedLocal, ...Green]) }).primary).toBe("Relancer la CI locale");
        expect(words({ pr: pr({}, [ElsewhereLocal, ...Green]) }).sentence).toBe(
            "CI locale non lancée sur cet ordinateur"
        );
        expect(words({ pr: pr({}, [ElsewhereLocal, ...Green]) }).primary).toBe("La lancer ici");
    });

    it("names the ticket's other branches (#1172)", () => {
        expect(words({ pr: pr(), others: [{ branch: "test/1101-local" }] }).facts).toContain(
            "aussi sur ce ticket\u00a0: la branche test/1101-local"
        );
    });

    it("words the states as the mockup does", () => {
        expect(words({ pr: pr({ merge: "conflicts", draft: true }), agents: [Nathan] }).sentence).toBe(
            "Nathan s'en occupe"
        );
        expect(words({ pr: pr({ draft: true }) }).primary).toBe("Passer en revue");
        expect(words({ pr: pr() }).sentence).toBe("Prête à fusionner");
        expect(words({ pr: pr({ merge: "conflicts" }) }).primary).toBe("Confier le rebase");
        expect(words(caseOf("failing")).sentence).toBe("CI en échec\u00a0: Backend");
        expect(
            wordPhrase(
                state({
                    pr: pr({ draft: true }, [...Green, { name: "E2E", state: "pending" }]),
                    agents: [Nathan],
                    now: 60_001,
                }).status.line
            )
        ).toBe("Nathan travaille dessus · 1 min");
        expect(words({ pr: pr({}, [...Green, { name: "E2E", state: "neutral" }]) }).facts).toContain(
            "CI 4/4, ignorées\u00a0: 1"
        );
    });
});

describe("review threads hold a merge back (FR-REV-037 AC5, AC6)", () => {
    const merges = (s: ReturnType<typeof state>) => [s.primary, ...s.menu].some((a) => a?.id === "validate");
    const refused = (s: ReturnType<typeof state>) => s.menu.find((a) => a.id === "validate")?.disabled;

    it("an open thread is the developer's to settle: counted in the sentence, the merge refused with its reason", () => {
        const one = state({ pr: pr({ threads: { read: true, unresolved: 1 } }) });
        expect([one.kind, one.turn, one.tone]).toEqual(["threads-open", "yours", "you"]);
        expect(wordPhrase(one.sentence)).toBe("1 review thread to settle");
        expect(one.primary?.id).not.toBe("validate");
        expect(merges(one)).toBe(true);
        expect(wordPhrase(refused(one))).toBe("Review threads are still open (1): settle them first.");
        const many = state({ pr: pr({ threads: { read: true, unresolved: 3 } }) });
        expect(wordPhrase(many.sentence)).toBe("3 review threads to settle");
    });

    it("threads nobody could read are unknown, so never ready: the card waits and the merge is refused", () => {
        const s = state({ pr: pr({ threads: { read: false } }) });
        expect([s.kind, s.turn]).toEqual(["threads-unread", "waiting"]);
        expect(s.works).toBe(false);
        expect(refused(s)).not.toBeUndefined();
    });

    it("an answer from before the field holds nothing back", () => {
        expect(state({ pr: pr() }).kind).toBe("ready");
        expect(state({ pr: pr({ threads: { read: true, unresolved: 0 } }) }).kind).toBe("ready");
    });

    it("a requested change still comes before an open thread", () => {
        const s = state({
            pr: pr({ merge: "blocked", reviewdecision: "CHANGES_REQUESTED", threads: { read: true, unresolved: 1 } }),
        });
        expect(s.kind).not.toBe("ready");
        expect(wordPhrase(refused(s))).toContain("change");
    });
});
