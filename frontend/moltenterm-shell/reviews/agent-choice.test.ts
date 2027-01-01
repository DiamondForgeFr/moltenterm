// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

import { globalStore } from "@/app/store/jotaiStore";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { StartAdvice, StartPrompt, StartQuestion } from "../agent-start/agent-start-model";
import { hiddenTabIds, visibleTabIds } from "../hidden-tabs";
import { translate } from "../i18n/i18n-core";
import { errorPhrase, wordPhrase } from "../i18n/phrase";
import { askReviewRebase } from "../review/review-client";
import { restartOutcome } from "../review/review-restart";
import {
    AgentChoiceModel,
    agentChoiceOf,
    agentStartOf,
    askAgentChoice,
    pickedAgent,
    validateAgentChoice,
} from "./agent-choice";
import { originText, readOrigin } from "./agent-origin";
import { rebaseOutcome as outcomeOf, ReviewPr } from "./reviews-model";
import { ReviewsModel } from "./reviews-store";

// The outcome with its text worded, as a row shows it (#1058).
function rebaseOutcome(
    result: Parameters<typeof outcomeOf>[0],
    error?: string,
    what?: Parameters<typeof outcomeOf>[2]
) {
    const outcome = outcomeOf(result, error == null ? null : errorPhrase(error), what);
    return outcome == null ? outcome : { ...outcome, text: wordPhrase(outcome.text) };
}

const setActiveTab = vi.fn();

vi.mock("@/app/store/global", async (importOriginal) => {
    const actual = await importOriginal<typeof import("@/app/store/global")>();
    const { atom } = await import("jotai");
    return {
        ...actual,
        atoms: { ...actual.atoms, workspace: atom({ oid: "ws-1" }) },
        getApi: () => ({ setActiveTab }),
    };
});

// opener-tab is loaded through global.ts's own imports, before the mock above applies (opener-tab.test.ts covers it).
vi.mock("../opener-tab", () => ({ showTabFromHere: (tabId: string) => setActiveTab(tabId) }));

vi.mock("../review/review-client", async (importOriginal) => {
    const actual = await importOriginal<typeof import("../review/review-client")>();
    return { ...actual, askReviewRebase: vi.fn(), openReviewTab: vi.fn(async () => ({ tabid: "review-tab" })) };
});

const en = (key: string, vars?: Record<string, any>) => translate("en", key, vars);
const fr = (key: string, vars?: Record<string, any>) => translate("fr", key, vars);

function pr(): ReviewPr {
    return {
        number: 737,
        title: "Fix x",
        url: "https://github.com/acme/app/pull/737",
        branch: "feature/733-x",
        base: "develop",
        headoid: "abc",
        createdat: "",
        updatedat: "",
        merge: "conflicts",
        ci: null,
        report: null,
        unpublished: 0,
    };
}

describe("hidden agent tabs (#758)", () => {
    it("leaves the hidden tabs out of the tab bars, in order", () => {
        const ws = { tabids: ["a", "h", "b"], meta: { "molten:hiddentabs": ["h", 3] } };
        expect(hiddenTabIds(ws)).toEqual(["h"]);
        expect(visibleTabIds(ws)).toEqual(["a", "b"]);
        expect(visibleTabIds({ tabids: ["a"] })).toEqual(["a"]);
        expect(visibleTabIds(null)).toEqual([]);
    });
});

describe("the origin line (#758)", () => {
    const at = new Date(2026, 9, 16, 11, 21).getTime();

    it("says who started the agent, when and why", () => {
        const origin = readOrigin({
            kind: "rebase",
            repo: "acme/app",
            number: 737,
            branch: "b",
            base: "develop",
            mergedpr: 736,
            mode: "together",
            at,
        });
        expect(originText(origin, en, "en-GB")).toBe(
            "Started by you at 11:21 after merging #736, to rebase #737 on develop"
        );
        expect(originText({ ...origin, mergedpr: 0 }, fr, "fr-FR")).toBe(
            "Lancé par vous à 11:21 pour rebaser #737 sur develop"
        );
        expect(originText({ ...origin, kind: "restart", round: 2 }, en, "en-GB")).toBe(
            "Started by you at 11:21 to apply review round 2's comments on #737"
        );
    });

    // #2589: the terminal of a security fix says whether the developer clicked or the consent started it.
    it("says what a security fix's agent works on, and whether it started on its own", () => {
        const origin = readOrigin({
            kind: "security",
            repo: "acme/app",
            number: 0,
            branch: "fix/101-ghsa-aaaa-bbbb-cccc",
            base: "develop",
            ticket: 101,
            advisories: "GHSA-aaaa-bbbb-cccc, GO-2026-1",
            mode: "background",
            at,
        });
        expect(originText(origin, en, "en-GB")).toBe(
            "Started by you at 11:21 to fix the dependency advisories GHSA-aaaa-bbbb-cccc, GO-2026-1 (ticket #101)"
        );
        expect(originText({ ...origin, auto: true }, en, "en-GB")).toBe(
            "Started by MoltenTerm at 11:21, with your consent, to fix the dependency advisories GHSA-aaaa-bbbb-cccc, GO-2026-1 (ticket #101)"
        );
        expect(originText({ ...origin, auto: true }, fr, "fr-FR")).toContain("avec votre accord");
    });

    // #2985: the terminal of a queued launch says whether the queue or the developer's "start now" started it.
    it("says that the agent queue started an agent, or the developer did", () => {
        const origin = readOrigin({
            kind: "queue",
            repo: "",
            number: 0,
            branch: "feature/42-queue",
            base: "develop",
            ticket: 42,
            launch: "q0123456789",
            mode: "background",
            auto: true,
            at,
        });
        expect(origin?.launch).toBe("q0123456789");
        expect(originText(origin, en, "en-GB")).toBe(
            "Started by MoltenTerm at 11:21 from the agent queue, once this computer had room, to work on ticket #42"
        );
        expect(originText({ ...origin, auto: false }, fr, "fr-FR")).toBe(
            "Lancé par vous à 11:21 depuis la file d'agents, pour travailler sur le ticket #42"
        );
    });

    it("ignores what is not an origin", () => {
        expect(readOrigin(null)).toBeNull();
        expect(readOrigin({ kind: "review", number: 1, at: 1 })).toBeNull();
        expect(readOrigin({ kind: "rebase", number: "1", at: 1 })).toBeNull();
    });
});

describe("wavesrv's notifications about the agents it started (#758)", () => {
    it("are worded in both languages", () => {
        const vars = {
            name: "Bruno",
            number: "737",
            base: "develop",
            branch: "feature/733-x",
            count: "2",
            names: "a, b",
            pr: " (PR #740)",
        };
        expect(en("server.notif.review.rebasedTitle", vars)).toBe("#737 (PR #740) is up to date");
        expect(fr("server.notif.review.rebasedTitle", vars)).toBe("#737 (PR #740) est à jour");
        expect(en("server.notif.review.rebased", vars)).toBe("Bruno rebased it on develop: it is ready for review.");
        expect(fr("server.notif.review.rebased", vars)).toBe(
            "Bruno l'a remise à jour sur develop, et elle est prête pour la revue."
        );
        expect(en("server.notif.review.changes", vars)).toBe(
            "Bruno pushed, but its copy of feature/733-x has uncommitted files (2): a, b"
        );
        expect(fr("server.notif.review.openReview")).toBe("Ouvrir la revue");
    });
});

describe("the choice before an agent starts (#758)", () => {
    beforeEach(() => {
        vi.mocked(askReviewRebase).mockReset();
        setActiveTab.mockReset();
        globalStore.set(AgentChoiceModel.getInstance().pendingAtom, null);
    });

    it("answers the developer's choice, and cancels an older ask", async () => {
        const first = askAgentChoice({ kind: "rebase", number: 1, branch: "b", base: "develop" });
        const second = askAgentChoice({ kind: "restart", number: 2, branch: "b", base: "develop" });
        await expect(first).resolves.toBeNull();
        globalStore.get(AgentChoiceModel.getInstance().pendingAtom).answer("together");
        await expect(second).resolves.toEqual({ mode: "together" });
        expect(globalStore.get(AgentChoiceModel.getInstance().pendingAtom)).toBeNull();
    });

    it("names the agent's tab in the interface language", () => {
        expect(agentStartOf("rebase", 737, "background")).toMatchObject({
            start: true,
            mode: "background",
            tabname: "Rebase #737",
        });
    });

    it("AC1: with no agent on the branch, asks, then starts out of sight without moving the window", async () => {
        vi.mocked(askReviewRebase)
            .mockResolvedValueOnce({ status: "offer", agentname: "Claude Code" })
            .mockResolvedValueOnce({
                status: "started",
                agentname: "Claude Code",
                tabid: "t1",
                hidden: true,
                branch: "feature/733-x",
            });
        const outcome = ReviewsModel.getInstance().askRebase("/p", pr(), "acme/app", 736);
        await vi.waitFor(() => expect(globalStore.get(AgentChoiceModel.getInstance().pendingAtom)).not.toBeNull());
        const pending = globalStore.get(AgentChoiceModel.getInstance().pendingAtom);
        expect(pending).toMatchObject({ kind: "rebase", number: 737, base: "develop", agent: "Claude Code" });
        pending.answer("background");
        expect(await outcome).toMatchObject({ kind: "asked", note: true });
        expect(vi.mocked(askReviewRebase).mock.calls[1][0]).toMatchObject({
            start: true,
            mode: "background",
            mergedpr: 736,
        });
        expect(setActiveTab).not.toHaveBeenCalled();
    });

    it("AC2: together, the window shows the agent's own tab", async () => {
        vi.mocked(askReviewRebase)
            .mockResolvedValueOnce({ status: "offer" })
            .mockResolvedValueOnce({ status: "started", tabid: "t2", hidden: false });
        const outcome = ReviewsModel.getInstance().askRebase("/p", pr(), "acme/app");
        await vi.waitFor(() => expect(globalStore.get(AgentChoiceModel.getInstance().pendingAtom)).not.toBeNull());
        globalStore.get(AgentChoiceModel.getInstance().pendingAtom).answer("together");
        await outcome;
        expect(setActiveTab).toHaveBeenCalledWith("t2");
    });

    // #3141: the window a row's click opened is drawn over the whole window, so one that stays open would stay over the agent's tab.
    describe("the window of the row an ask comes from", () => {
        const model = ReviewsModel.getInstance();
        const open = () =>
            globalStore.set(model.explainSheetAtom, { dir: "/p", repo: "acme/app", number: 737 } as never);

        it("closes when the ask took the developer to the agent's tab", async () => {
            vi.mocked(askReviewRebase)
                .mockResolvedValueOnce({ status: "offer" })
                .mockResolvedValueOnce({ status: "started", tabid: "t2", hidden: false });
            open();
            const outcome = model.askRebase("/p", pr(), "acme/app");
            await vi.waitFor(() => expect(globalStore.get(AgentChoiceModel.getInstance().pendingAtom)).not.toBeNull());
            expect(globalStore.get(model.explainSheetAtom)).not.toBeNull();
            globalStore.get(AgentChoiceModel.getInstance().pendingAtom).answer("together");
            await outcome;
            expect(setActiveTab).toHaveBeenCalledWith("t2");
            expect(globalStore.get(model.explainSheetAtom)).toBeNull();
        });

        it("stays open when the agent started out of sight and nothing moved", async () => {
            vi.mocked(askReviewRebase)
                .mockResolvedValueOnce({ status: "offer" })
                .mockResolvedValueOnce({ status: "started", tabid: "t3", hidden: true });
            open();
            const outcome = model.askRebase("/p", pr(), "acme/app");
            await vi.waitFor(() => expect(globalStore.get(AgentChoiceModel.getInstance().pendingAtom)).not.toBeNull());
            globalStore.get(AgentChoiceModel.getInstance().pendingAtom).answer("background");
            await outcome;
            expect(setActiveTab).not.toHaveBeenCalled();
            expect(globalStore.get(model.explainSheetAtom)).not.toBeNull();
            model.closeExplanation();
        });
    });

    it("cancelled, nothing starts", async () => {
        vi.mocked(askReviewRebase).mockResolvedValueOnce({ status: "offer" });
        const outcome = ReviewsModel.getInstance().askRebase("/p", pr(), "acme/app");
        await vi.waitFor(() => expect(globalStore.get(AgentChoiceModel.getInstance().pendingAtom)).not.toBeNull());
        globalStore.get(AgentChoiceModel.getInstance().pendingAtom).answer(null);
        expect(await outcome).toBeNull();
        expect(askReviewRebase).toHaveBeenCalledTimes(1);
    });

    it("#845 AC3: the dialog switches the agent for one run, and the start carries it", async () => {
        const agents = [
            { id: "claude", name: "Claude Code", installed: true },
            { id: "codex", name: "Codex", installed: true },
        ];
        vi.mocked(askReviewRebase)
            .mockResolvedValueOnce({ status: "offer", agent: "codex", agentname: "Codex", agents })
            .mockResolvedValueOnce({ status: "started", agent: "claude", agentname: "Claude Code", hidden: true });
        const outcome = ReviewsModel.getInstance().askRebase("/p", pr(), "acme/app");
        await vi.waitFor(() => expect(globalStore.get(AgentChoiceModel.getInstance().pendingAtom)).not.toBeNull());
        const pending = globalStore.get(AgentChoiceModel.getInstance().pendingAtom);
        expect(pending).toMatchObject({ agent: "Codex", agentid: "codex", agents });
        expect(pickedAgent(pending, null)).toBe("codex");
        pending.answer("background", pickedAgent(pending, "claude"));
        await outcome;
        expect(vi.mocked(askReviewRebase).mock.calls[1][0]).toMatchObject({ start: true, agent: "claude" });
    });

    it("#845: a chosen agent that is not installed starts nothing until another is picked", () => {
        const req = agentChoiceOf({
            agentmissing: true,
            chosenagent: "codex",
            chosenname: "Codex",
            agents: [
                { id: "claude", name: "Claude Code", installed: true },
                { id: "codex", name: "Codex", installed: false },
            ],
        });
        expect(req.missing).toBe("Codex");
        expect(pickedAgent({ kind: "rebase", number: 1, branch: "b", base: "d", ...req }, null)).toBe("");
        expect(pickedAgent({ kind: "rebase", number: 1, branch: "b", base: "d", ...req }, "claude")).toBe("claude");
        expect(agentStartOf("rebase", 1, "background")).not.toHaveProperty("agent");
        expect(rebaseOutcome({ status: "noagent", reason: "agentmissing", chosenname: "Codex" }).text).toBe(
            "Codex, the agent you chose, is not installed on this computer: choose an installed agent in the panel's options (Agent)."
        );
    });

    it("#845: an agent already on the branch keeps the work, and the outcome names the chosen one", () => {
        const sent = rebaseOutcome({
            status: "sent",
            agent: "claude",
            agentname: "Claude Code",
            chosenagent: "codex",
            chosenname: "Codex",
            branch: "b",
        });
        expect(sent.text).toContain("Claude Code was already working on the branch, so it got it rather than Codex.");
        expect(sent.note).toBe(true);
        expect(
            restartOutcome({
                status: "sent",
                agent: "claude",
                agentname: "Claude Code",
                chosenagent: "codex",
                chosenname: "Codex",
            })
        ).toContain("rather than Codex");
        expect(rebaseOutcome({ status: "sent", agent: "codex", agentname: "Codex", branch: "b" }).text).not.toContain(
            "rather than"
        );
    });

    it("says where an agent started out of sight went", () => {
        expect(
            rebaseOutcome({ status: "started", hidden: true, agentname: "Claude Code", branch: "b" }).text
        ).toContain("out of sight");
        expect(
            restartOutcome({ status: "started", hidden: true, agentname: "Claude Code", worktree: "/x/work-9" })
        ).toContain("out of sight in work-9");
    });
});

// #2770: the agents of Restart work and of the Integration panel (rebase, restart, investigate, finish) start through this
// dialog. Past what this computer takes, Validate asks once; nothing is refused.
describe("the choice past what this computer takes (#2770)", () => {
    const past: StartAdvice = { past: true, reason: "agentlimit", working: 6, max: 6, available: 0 };
    const kinds = ["rebase", "restart", "investigate", "finish"] as const;
    // Validate starts nothing while no agent can: the offers name the one that would start.
    const claude = {
        agentid: "claude",
        agent: "Claude Code",
        agents: [{ id: "claude", name: "Claude Code", installed: true }],
    };

    beforeEach(() => {
        vi.mocked(askReviewRebase).mockReset();
        setActiveTab.mockReset();
        globalStore.set(AgentChoiceModel.getInstance().pendingAtom, null);
    });

    function questionShown(prompt: StartPrompt): Promise<StartQuestion> {
        return new Promise((resolve) => {
            const unsubscribe = globalStore.sub(prompt.questionAtom, () => {
                const question = globalStore.get(prompt.questionAtom);
                if (question != null) {
                    unsubscribe();
                    resolve(question);
                }
            });
        });
    }

    it("a rebase from the Integration panel starts after Start anyway, with the choice made in the dialog", async () => {
        vi.mocked(askReviewRebase)
            .mockResolvedValueOnce({
                status: "offer",
                agent: "claude",
                agentname: "Claude Code",
                agents: claude.agents,
            })
            .mockResolvedValueOnce({ status: "started", agentname: "Claude Code", tabid: "t1", hidden: true });
        const outcome = ReviewsModel.getInstance().askRebase("/p", pr(), "acme/app", 736);
        await vi.waitFor(() => expect(globalStore.get(AgentChoiceModel.getInstance().pendingAtom)).not.toBeNull());
        const pending = globalStore.get(AgentChoiceModel.getInstance().pendingAtom);
        const prompt = new StartPrompt(async () => past);
        const validating = validateAgentChoice(pending, undefined, "background", prompt);
        const question = await questionShown(prompt);
        expect(question).toEqual({ kind: "limit", working: 6, max: 6 });
        expect(askReviewRebase).toHaveBeenCalledTimes(1);
        expect(globalStore.get(AgentChoiceModel.getInstance().pendingAtom)).not.toBeNull();
        prompt.answer(true);
        await validating;
        expect(await outcome).toMatchObject({ kind: "asked", note: true });
        expect(vi.mocked(askReviewRebase).mock.calls[1][0]).toMatchObject({
            start: true,
            mode: "background",
            mergedpr: 736,
        });
    });

    it("Not now closes the dialog and starts nothing", async () => {
        vi.mocked(askReviewRebase).mockResolvedValueOnce({ status: "offer" });
        const outcome = ReviewsModel.getInstance().askRebase("/p", pr(), "acme/app");
        await vi.waitFor(() => expect(globalStore.get(AgentChoiceModel.getInstance().pendingAtom)).not.toBeNull());
        const pending = globalStore.get(AgentChoiceModel.getInstance().pendingAtom);
        const prompt = new StartPrompt(async () => past);
        const validating = validateAgentChoice(pending, undefined, "background", prompt);
        await questionShown(prompt);
        prompt.answer(false);
        await validating;
        expect(await outcome).toBeNull();
        expect(askReviewRebase).toHaveBeenCalledTimes(1);
        expect(globalStore.get(AgentChoiceModel.getInstance().pendingAtom)).toBeNull();
    });

    it("a computer that takes one more agent asks nothing: Validate answers at once", async () => {
        const answer = askAgentChoice({ kind: "restart", number: 2, branch: "b", base: "develop", ...claude });
        const pending = globalStore.get(AgentChoiceModel.getInstance().pendingAtom);
        const prompt = new StartPrompt(async () => ({ past: false, working: 2, max: 6, available: 4 }));
        await validateAgentChoice(pending, undefined, "together", prompt);
        expect(await answer).toEqual({ mode: "together" });
        expect(globalStore.get(prompt.questionAtom)).toBeNull();
    });

    for (const kind of kinds) {
        it(`${kind}: the sixth agent past the budget starts after Start anyway, never before`, async () => {
            const answer = askAgentChoice({ kind, number: 9, branch: "b", base: "develop", ...claude });
            const pending = globalStore.get(AgentChoiceModel.getInstance().pendingAtom);
            const prompt = new StartPrompt(async () => past);
            const validating = validateAgentChoice(pending, undefined, "together", prompt);
            await questionShown(prompt);
            expect(globalStore.get(AgentChoiceModel.getInstance().pendingAtom)).toBe(pending);
            prompt.answer(true);
            await validating;
            expect(await answer).toEqual({ mode: "together" });
        });
    }
});
