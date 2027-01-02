// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What the developer does with a question or a permission request in the message field's place (FR-CONV-003, #3070, AC-3, AC-4,
// AC-12, AC-13, AC-14): the questions one at a time with the way back, nothing sent before the last answer and then one call
// with the picks, the choice among one or several, the developer's own words, the decline, and the rules that keep an answer
// on the request that was on screen. The tests run on a fake wavesrv; the clock is theirs.

import { globalStore } from "@/app/store/jotaiStore";
import { describe, expect, it, vi } from "vitest";
import type {
    PermitAnswerResult,
    PermitConfirmResult,
    PermitDecision,
    PermitPick,
    PermitRequest,
} from "../../companion/companion-permit-model";
import { partsToRead, progressOf, riskOpen } from "../../companion/companion-permit-steps";
import { CardModel, pickAnswered, stepOf } from "./composer-card";
import { Freshness, Gesture, SettleMs } from "./composer-fresh";

const fresh = new Freshness();
fresh.draw(0);
const gesture = (): Gesture => fresh.acceptKey(SettleMs, false);

// The calls of a card are promises nobody holds: a few turns of the microtask queue let the answer of the fake wavesrv come back.
async function flush() {
    for (let i = 0; i < 10; i++) {
        await Promise.resolve();
    }
}

function questionRequest(extra: Partial<PermitRequest> = {}): PermitRequest {
    return {
        id: "r1",
        blockid: "b1",
        tool: "AskUserQuestion",
        at: 1,
        state: "held",
        kind: "question",
        deadline: 1_000_000,
        questions: [
            {
                question: "Can a promo code also give free shipping?",
                header: "Shipping",
                options: [
                    { label: "No, never", description: "The discount applies to items only." },
                    { label: "Yes, for some codes", description: "I add an option to the promo code." },
                ],
            },
            {
                question: "Which cases do I test too?",
                multiselect: true,
                options: [{ label: "An expired code" }, { label: "An empty cart" }, { label: "Two codes in a row" }],
            },
        ],
        ...extra,
    };
}

function permissionRequest(extra: Partial<PermitRequest> = {}): PermitRequest {
    return {
        id: "p1",
        blockid: "b1",
        tool: "Bash",
        toolinput: { command: "npm test -- cart" },
        cwd: "/work/demo-shop",
        at: 1,
        state: "held",
        deadline: 1_000_000,
        ...extra,
    };
}

const Risks = [{ code: "keepawake.risk.forcepush", vars: { branch: "main" } }];

function sensitiveRequest(extra: Partial<PermitRequest> = {}): PermitRequest {
    return permissionRequest({
        toolinput: { command: "git push --force origin main" },
        confirm: true,
        risks: Risks,
        ...extra,
    });
}

type Sent = { id: string; blockid: string; decision: PermitDecision; picks?: PermitPick[]; word?: string };

function makeCard(initial: PermitRequest) {
    const world = {
        current: initial as PermitRequest,
        now: 1000,
        live: true,
        reply: { status: "answered" } as PermitAnswerResult | Error,
        sent: [] as Sent[],
        said: [] as string[],
        visits: 0,
        opened: { status: "opened", word: "word-1", risks: Risks } as PermitConfirmResult | Error,
        confirms: [] as string[],
        // Runs while wavesrv's answer is on its way.
        meanwhile: () => {},
    };
    const card = new CardModel({
        request: () => world.current,
        confirm: async (request) => {
            world.confirms.push(request.id);
            world.meanwhile();
            if (world.opened instanceof Error) {
                throw world.opened;
            }
            return world.opened;
        },
        answer: async (request, decision, picks, word) => {
            world.sent.push({
                id: request.id,
                blockid: request.blockid,
                decision,
                picks,
                ...(word == null ? {} : { word }),
            });
            world.meanwhile();
            if (world.reply instanceof Error) {
                throw world.reply;
            }
            return world.reply;
        },
        now: () => world.now,
        gotoTerminal: () => {
            world.visits++;
        },
        say: (reason, key) => {
            if (reason !== "") {
                world.said.push(`${reason}:${key}`);
            }
        },
        live: () => world.live,
    });
    const step = () => stepOf(globalStore.get(card.stepAtom), world.current);
    const progress = () => progressOf(globalStore.get(card.permit.progressAtom), world.current);
    // The end of every text of the request is on screen.
    const read = () => partsToRead(world.current).forEach((part) => card.permit.saw(world.current, part, true));
    if (initial.kind !== "question") {
        read();
    }
    return { card, world, step, progress, read, risk: () => riskOpen(world.current, progress()) };
}

describe("the questions, one at a time", () => {
    it("start at the first, with nothing picked", () => {
        const { step } = makeCard(questionRequest());
        expect(step()).toMatchObject({ index: 0, sent: false });
        expect(step().picks).toEqual([
            { choices: [], text: "" },
            { choices: [], text: "" },
        ]);
    });

    it("go on to the next when the choice of one that takes one answers it, and send nothing yet", () => {
        const { card, world, step } = makeCard(questionRequest());
        card.pickFromCard(world.current, 0, 1, gesture());
        expect(step().index).toBe(1);
        expect(step().picks[0]).toEqual({ choices: [1], text: "" });
        expect(world.sent).toEqual([]);
    });

    it("send nothing before the last is answered, and then everything in one call: places and words, never labels", async () => {
        const { card, world } = makeCard(questionRequest());
        card.pickFromCard(world.current, 0, 0, gesture());
        card.pickFromCard(world.current, 1, 2, gesture());
        card.pickFromCard(world.current, 1, 0, gesture());
        card.writeWords(world.current, 1, "  and a card in two tabs ");
        expect(world.sent).toEqual([]);
        card.confirmFromCard(world.current, gesture());
        await flush();
        expect(world.sent).toEqual([
            {
                id: "r1",
                blockid: "b1",
                decision: "answer",
                picks: [
                    { choices: [0], text: "" },
                    { choices: [0, 2], text: "and a card in two tabs" },
                ],
            },
        ]);
    });

    it("go back to the previous question and keep what was picked there", () => {
        const { card, world, step } = makeCard(questionRequest());
        card.pickFromCard(world.current, 0, 1, gesture());
        card.backFromCard(world.current, gesture());
        expect(step().index).toBe(0);
        expect(step().picks[0].choices).toEqual([1]);
        card.pickFromCard(world.current, 0, 0, gesture());
        expect(step().picks[0].choices).toEqual([0]);
        expect(step().index).toBe(1);
        card.backFromCard(world.current, gesture());
        card.backFromCard(world.current, gesture());
        expect(step().index).toBe(0);
    });

    it("answer a single question with one call at once", async () => {
        const request = questionRequest({ questions: [questionRequest().questions[0]] });
        const { card, world } = makeCard(request);
        card.pickFromCard(request, 0, 1, gesture());
        await flush();
        expect(world.sent).toHaveLength(1);
        expect(world.sent[0]).toMatchObject({ decision: "answer", picks: [{ choices: [1], text: "" }] });
    });

    it("take the developer's own words in place of a choice for a question that takes one answer, and a choice in place of the words", () => {
        const { card, world, step } = makeCard(questionRequest());
        card.writeWords(world.current, 0, "Only for the codes that say so");
        expect(step().picks[0]).toEqual({ choices: [], text: "Only for the codes that say so" });
        card.confirmFromCard(world.current, gesture());
        expect(step().index).toBe(1);
        card.backFromCard(world.current, gesture());
        card.pickFromCard(world.current, 0, 0, gesture());
        expect(step().picks[0]).toEqual({ choices: [0], text: "" });
    });

    it("clear the choice for the words, and keep the choices with the words for a question that takes several", () => {
        const { card, world, step } = makeCard(questionRequest());
        card.pickFromCard(world.current, 0, 0, gesture());
        card.backFromCard(world.current, gesture());
        card.writeWords(world.current, 0, "x");
        expect(step().picks[0]).toEqual({ choices: [], text: "x" });
        card.writeWords(world.current, 0, "");
        expect(step().picks[0]).toEqual({ choices: [], text: "" });
        card.pickFromCard(world.current, 0, 1, gesture());
        card.pickFromCard(world.current, 1, 1, gesture());
        card.writeWords(world.current, 1, "also this");
        expect(step().picks[1]).toEqual({ choices: [1], text: "also this" });
    });

    it("tick and untick the choices of a question that takes several, in the order of the question", () => {
        const { card, world, step } = makeCard(questionRequest());
        card.pickFromCard(world.current, 0, 0, gesture());
        card.pickFromCard(world.current, 1, 2, gesture());
        card.pickFromCard(world.current, 1, 0, gesture());
        expect(step().picks[1].choices).toEqual([0, 2]);
        card.pickFromCard(world.current, 1, 2, gesture());
        expect(step().picks[1].choices).toEqual([0]);
        expect(step().index).toBe(1);
    });

    it("do not go on with a question that has no answer", () => {
        const { card, world, step } = makeCard(questionRequest());
        card.confirmFromCard(world.current, gesture());
        expect(step().index).toBe(0);
        card.writeWords(world.current, 0, "   ");
        card.confirmFromCard(world.current, gesture());
        expect(step().index).toBe(0);
        expect(pickAnswered({ choices: [], text: " " })).toBe(false);
    });

    it("refuse a choice that does not exist, one of another question than the one shown, and words past the limit", () => {
        const { card, world, step } = makeCard(questionRequest());
        card.pickFromCard(world.current, 0, 5, gesture());
        card.pickFromCard(world.current, 0, -1, gesture());
        card.pickFromCard(world.current, 1, 0, gesture());
        card.pickFromCard(world.current, 7, 0, gesture());
        expect(step().picks.flatMap((p) => p.choices)).toEqual([]);
        expect(step().index).toBe(0);
        card.writeWords(world.current, 0, "x".repeat(5000));
        expect(Array.from(step().picks[0].text)).toHaveLength(4000);
    });

    it("send once, whatever the number of clicks", async () => {
        const { card, world } = makeCard(questionRequest());
        card.pickFromCard(world.current, 0, 0, gesture());
        card.pickFromCard(world.current, 1, 0, gesture());
        card.confirmFromCard(world.current, gesture());
        card.confirmFromCard(world.current, gesture());
        card.pickFromCard(world.current, 1, 1, gesture());
        await flush();
        expect(world.sent).toHaveLength(1);
    });

    it("do not carry the picks of one request to another", () => {
        const { card, world, step } = makeCard(questionRequest());
        card.pickFromCard(world.current, 0, 1, gesture());
        world.current = questionRequest({ id: "r2" });
        expect(step()).toMatchObject({ id: "r2", index: 0 });
        expect(step().picks[0].choices).toEqual([]);
    });
});

describe("declining a question", () => {
    it("sends a deny, and no picks", async () => {
        const { card, world } = makeCard(questionRequest());
        card.pickFromCard(world.current, 0, 1, gesture());
        card.declineFromCard(world.current, gesture());
        await flush();
        expect(world.sent).toEqual([{ id: "r1", blockid: "b1", decision: "deny", picks: undefined }]);
    });

    it("sends once", async () => {
        const { card, world } = makeCard(questionRequest());
        card.declineFromCard(world.current, gesture());
        card.declineFromCard(world.current, gesture());
        card.pickFromCard(world.current, 0, 0, gesture());
        await flush();
        expect(world.sent).toHaveLength(1);
    });

    it("is not a way to deny a question as a permission is denied, nor to allow it", () => {
        const { card, world } = makeCard(questionRequest());
        card.decideFromCard(world.current, "allow", gesture());
        card.decideFromCard(world.current, "deny", gesture());
        card.decideFromCard(world.current, "answer", gesture());
        expect(world.sent).toEqual([]);
    });
});

describe("giving a permission back to the agent's own prompt", () => {
    it("sends the decision, and goes to the terminal once wavesrv took it", async () => {
        const { card, world } = makeCard(permissionRequest());
        card.decideFromCard(world.current, "terminal", gesture());
        await flush();
        expect(world.sent).toMatchObject([{ id: "p1", decision: "terminal" }]);
        expect(world.visits).toBe(1);
    });

    it("is nothing a question offers: its card answers it or declines it", async () => {
        const { card, world } = makeCard(questionRequest());
        card.decideFromCard(world.current, "terminal", gesture());
        await flush();
        expect(world.sent).toEqual([]);
        expect(world.visits).toBe(0);
    });

    it("does not go to the terminal when the request was gone", async () => {
        const { card, world } = makeCard(permissionRequest());
        world.reply = { status: "gone" };
        card.decideFromCard(world.current, "terminal", gesture());
        await flush();
        expect(world.visits).toBe(0);
    });
});

describe("a permission request", () => {
    it("is allowed, denied, or answered in the terminal, by its id", async () => {
        const { card, world } = makeCard(permissionRequest());
        card.decideFromCard(world.current, "allow", gesture());
        await flush();
        expect(world.sent).toEqual([{ id: "p1", blockid: "b1", decision: "allow", picks: undefined }]);
        const second = makeCard(permissionRequest());
        second.card.decideFromCard(second.world.current, "deny", gesture());
        await flush();
        expect(second.world.sent[0].decision).toBe("deny");
    });

    it("is never allowed when it is shown cut, but may be denied", async () => {
        const { card, world } = makeCard(permissionRequest({ clipped: true }));
        card.decideFromCard(world.current, "allow", gesture());
        expect(world.sent).toEqual([]);
        card.decideFromCard(world.current, "deny", gesture());
        await flush();
        expect(world.sent).toHaveLength(1);
        expect(world.sent[0].decision).toBe("deny");
    });

    it("is never allowed when two names of its input read the same on screen, and may be denied", async () => {
        const toolinput = { command: "npm test", "run\u200B": "1", "run<U+200B>": "2" };
        const { card, world } = makeCard(permissionRequest({ toolinput }));
        card.decideFromCard(world.current, "allow", gesture());
        expect(world.sent).toEqual([]);
        card.decideFromCard(world.current, "deny", gesture());
        await flush();
        expect(world.sent.map((s) => s.decision)).toEqual(["deny"]);
    });

    it("is allowed when its input holds a name that is only __proto__ and is shown whole", async () => {
        const toolinput = JSON.parse('{"command":"npm test","__proto__":{"x":"y"}}');
        const { card, world } = makeCard(permissionRequest({ toolinput }));
        card.decideFromCard(world.current, "allow", gesture());
        await flush();
        expect(world.sent.map((s) => s.decision)).toEqual(["allow"]);
    });

    it("is never allowed once the request is one the gate keeps for the terminal", () => {
        const { card, world } = makeCard(permissionRequest({ state: "terminal", reason: "forcepush" }));
        card.decideFromCard(world.current, "allow", gesture());
        card.decideFromCard(world.current, "deny", gesture());
        card.decideFromCard(world.current, "terminal", gesture());
        expect(world.sent).toEqual([]);
    });
});

describe("a permission request that is always asked (#3221)", () => {
    it("is allowed in two steps, with the word wavesrv gave for that one request", async () => {
        const { card, world, risk } = makeCard(sensitiveRequest());
        card.decideFromCard(world.current, "allow", gesture());
        await flush();
        expect(world.sent).toEqual([]);
        card.openRiskFromCard(world.current, gesture());
        await flush();
        expect(world.confirms).toEqual(["p1"]);
        expect(world.sent).toEqual([]);
        expect(risk()).toBe(true);
        card.decideFromCard(world.current, "allow", gesture());
        await flush();
        expect(world.sent).toEqual([{ id: "p1", blockid: "b1", decision: "allow", picks: undefined, word: "word-1" }]);
    });

    it("is refused in one step, from both", async () => {
        const first = makeCard(sensitiveRequest());
        first.card.decideFromCard(first.world.current, "deny", gesture());
        await flush();
        expect(first.world.sent.map((s) => s.decision)).toEqual(["deny"]);
        const second = makeCard(sensitiveRequest());
        second.card.openRiskFromCard(second.world.current, gesture());
        await flush();
        second.card.decideFromCard(second.world.current, "deny", gesture());
        await flush();
        expect(second.world.sent.map((s) => s.decision)).toEqual(["deny"]);
    });

    it("forgets the word with Back, and asks for another", async () => {
        const { card, world, risk } = makeCard(sensitiveRequest());
        card.openRiskFromCard(world.current, gesture());
        await flush();
        card.leaveRiskFromCard(world.current, gesture());
        expect(risk()).toBe(false);
        card.decideFromCard(world.current, "allow", gesture());
        await flush();
        expect(world.sent).toEqual([]);
        card.openRiskFromCard(world.current, gesture());
        await flush();
        expect(world.confirms).toHaveLength(2);
    });

    it("drops the risk that was open when the request, its text or its risk is another", async () => {
        const others: Partial<PermitRequest>[] = [
            { id: "p2" },
            { toolinput: { command: "git push --force origin release" } },
            { risks: [{ code: "keepawake.risk.remove" }] },
            { sandbox: "outside" },
        ];
        for (const other of others) {
            const { card, world, risk } = makeCard(sensitiveRequest());
            const shown = world.current;
            card.openRiskFromCard(shown, gesture());
            await flush();
            expect(risk()).toBe(true);
            world.current = sensitiveRequest(other);
            expect(risk()).toBe(false);
            card.decideFromCard(shown, "allow", gesture());
            card.decideFromCard(world.current, "allow", gesture());
            await flush();
            expect(world.sent).toEqual([]);
        }
    });

    it("keeps no word that comes for a request that left the card meanwhile", async () => {
        const { card, world, risk } = makeCard(sensitiveRequest());
        world.meanwhile = () => (world.current = sensitiveRequest({ id: "p2" }));
        card.openRiskFromCard(world.current, gesture());
        await flush();
        expect(risk()).toBe(false);
        world.current = sensitiveRequest();
        expect(risk()).toBe(false);
    });

    it("is still refused when it comes back to the card after another took its place during a call", async () => {
        const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
        for (const call of ["confirm", "answer", "no answer"]) {
            const { card, world, progress, read, risk } = makeCard(sensitiveRequest());
            const shown = world.current;
            if (call !== "confirm") {
                card.openRiskFromCard(shown, gesture());
                await flush();
            }
            world.reply = call === "answer" ? { status: "invalid" } : new Error("no route");
            world.meanwhile = () => (world.current = sensitiveRequest({ id: "p2" }));
            if (call === "confirm") {
                card.openRiskFromCard(shown, gesture());
            } else {
                card.decideFromCard(shown, "allow", gesture());
            }
            await flush();
            world.meanwhile = () => {};
            world.sent = [];
            world.current = shown;
            expect(progress().sending).toBe(false);
            expect(risk()).toBe(false);
            card.decideFromCard(shown, "deny", gesture());
            await flush();
            expect(world.sent.map((s) => s.decision)).toEqual(["deny"]);
            read();
        }
        quiet.mockRestore();
    });

    it("leaves the other request's own call alone when a call before it ends", async () => {
        const { card, world, read, progress } = makeCard(sensitiveRequest());
        let end = (_: PermitConfirmResult) => {};
        const first = new Promise<PermitConfirmResult>((resolve) => (end = resolve));
        world.opened = first as never;
        card.openRiskFromCard(world.current, gesture());
        world.current = sensitiveRequest({ id: "p2" });
        read();
        world.opened = new Promise(() => {}) as never;
        card.openRiskFromCard(world.current, gesture());
        expect(progress().sending).toBe(true);
        end({ status: "opened", word: "word-1", risks: Risks });
        await flush();
        expect(progress().sending).toBe(true);
    });

    it("keeps no word for a risk this window does not show", async () => {
        const { card, world, risk } = makeCard(sensitiveRequest());
        world.opened = { status: "opened", word: "word-1", risks: [{ code: "keepawake.risk.credential" }] };
        card.openRiskFromCard(world.current, gesture());
        await flush();
        expect(risk()).toBe(false);
        expect(world.said).toEqual(["again:companion.permit.again"]);
    });

    it("says why the second step did not open, and stays at the first", async () => {
        const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
        const cases: [PermitConfirmResult | Error, string][] = [
            [{ status: "gone" }, "gone:conversation.composer.gone"],
            [{ status: "invalid" }, "refused:conversation.composer.answerFailed"],
            [{ status: "opened", word: "" }, "refused:conversation.composer.answerFailed"],
            [new Error("no route"), "unreachable:conversation.composer.answerFailed"],
        ];
        for (const [opened, said] of cases) {
            const { card, world, risk } = makeCard(sensitiveRequest());
            world.opened = opened;
            card.openRiskFromCard(world.current, gesture());
            await flush();
            expect(risk()).toBe(false);
            expect(world.said).toEqual([said]);
        }
        quiet.mockRestore();
    });

    it("starts again from the first step when wavesrv refuses the yes", async () => {
        const { card, world, risk } = makeCard(sensitiveRequest());
        card.openRiskFromCard(world.current, gesture());
        await flush();
        world.reply = { status: "invalid" };
        card.decideFromCard(world.current, "allow", gesture());
        await flush();
        expect(risk()).toBe(false);
        expect(world.said).toEqual(["again:companion.permit.again"]);
    });
});

describe("a text that is not read to its end (#3221)", () => {
    it("is not allowed, in one step or two, and may be refused", async () => {
        const plain = makeCard(permissionRequest());
        plain.card.permit.saw(plain.world.current, "text", false);
        plain.card.decideFromCard(plain.world.current, "allow", gesture());
        const sensitive = makeCard(sensitiveRequest());
        sensitive.card.permit.saw(sensitive.world.current, "text", false);
        sensitive.card.openRiskFromCard(sensitive.world.current, gesture());
        await flush();
        expect(plain.world.sent).toEqual([]);
        expect(sensitive.world.confirms).toEqual([]);
        plain.card.decideFromCard(plain.world.current, "deny", gesture());
        await flush();
        expect(plain.world.sent.map((s) => s.decision)).toEqual(["deny"]);
    });

    it("is not allowed once its box changed size after the risk was open, until its end was on screen again", async () => {
        const { card, world, read } = makeCard(sensitiveRequest());
        card.openRiskFromCard(world.current, gesture());
        await flush();
        card.permit.saw(world.current, "text", false);
        card.decideFromCard(world.current, "allow", gesture());
        await flush();
        expect(world.sent).toEqual([]);
        read();
        card.decideFromCard(world.current, "allow", gesture());
        await flush();
        expect(world.sent).toHaveLength(1);
    });

    it("counts each text of the request, and the end of one request for no other", () => {
        const toolinput = { command: "ls", scope: "all", other: 1 };
        const { card, world } = makeCard(permissionRequest({ toolinput }));
        expect(partsToRead(world.current)).toEqual(["text", "option0", "option1"]);
        card.permit.saw(world.current, "option1", false);
        card.decideFromCard(world.current, "allow", gesture());
        expect(world.sent).toEqual([]);
        world.current = permissionRequest({ toolinput: { command: "ls -a" } });
        card.decideFromCard(world.current, "allow", gesture());
        expect(world.sent).toEqual([]);
    });
});

describe("an answer goes to the request on screen and to no other", () => {
    it("is not sent when a newer request took the place of the one the card shows", () => {
        const { card, world } = makeCard(permissionRequest());
        const shown = world.current;
        world.current = permissionRequest({ id: "p2", at: 2 });
        card.decideFromCard(shown, "allow", gesture());
        card.decideFromCard(shown, "deny", gesture());
        expect(world.sent).toEqual([]);
    });

    it("is not sent for a question when another request is the terminal's now, or when it is gone", () => {
        const { card, world } = makeCard(questionRequest());
        const shown = world.current;
        world.current = permissionRequest();
        card.declineFromCard(shown, gesture());
        world.current = null;
        card.declineFromCard(shown, gesture());
        expect(world.sent).toEqual([]);
    });

    it("is not sent for a request of another terminal", () => {
        const { card, world } = makeCard(permissionRequest());
        card.decideFromCard({ ...world.current, blockid: "b2" }, "allow", gesture());
        expect(world.sent).toEqual([]);
    });

    it("is not sent once its time to answer here has passed", () => {
        const { card, world } = makeCard(permissionRequest({ deadline: 2000 }));
        world.now = 2000;
        card.decideFromCard(world.current, "allow", gesture());
        card.decideFromCard(world.current, "terminal", gesture());
        expect(world.sent).toEqual([]);
        const asked = makeCard(questionRequest({ deadline: 2000 }));
        asked.world.now = 2001;
        asked.card.declineFromCard(asked.world.current, gesture());
        expect(asked.world.sent).toEqual([]);
    });

    it("says so when wavesrv says the request is gone, and lets nothing be answered twice", async () => {
        const { card, world, progress } = makeCard(permissionRequest());
        world.reply = { status: "gone" };
        card.decideFromCard(world.current, "allow", gesture());
        await flush();
        expect(world.said).toEqual(["gone:conversation.composer.gone"]);
        expect(progress().sending).toBe(false);
        world.reply = { status: "answered" };
        card.decideFromCard(world.current, "deny", gesture());
        card.decideFromCard(world.current, "deny", gesture());
        card.decideFromCard(world.current, "allow", gesture());
        await flush();
        expect(world.sent.map((s) => s.decision)).toEqual(["allow", "deny"]);
    });

    it("says so when the answer did not go through, and leaves the request to be answered again", async () => {
        const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
        const { card, world, step } = makeCard(questionRequest());
        world.reply = new Error("no route");
        card.declineFromCard(world.current, gesture());
        await flush();
        quiet.mockRestore();
        expect(world.said).toEqual(["unreachable:conversation.composer.answerFailed"]);
        expect(step().sent).toBe(false);
        world.reply = { status: "invalid" };
        card.declineFromCard(world.current, gesture());
        await flush();
        expect(world.said[1]).toBe("refused:conversation.composer.answerFailed");
    });

    it("keeps nothing of the picks in a card that was forgotten", () => {
        const { card, world, step } = makeCard(questionRequest());
        world.live = false;
        card.pickFromCard(world.current, 0, 0, gesture());
        expect(step().index).toBe(0);
    });
});

describe("a card never acts without the proof of a gesture", () => {
    it("does nothing for a call that has none", () => {
        const { card, world } = makeCard(questionRequest());
        const none = null as Gesture;
        card.pickFromCard(world.current, 0, 0, none);
        card.confirmFromCard(world.current, none);
        card.backFromCard(world.current, none);
        card.declineFromCard(world.current, none);
        card.decideFromCard(world.current, "terminal", none);
        const permission = makeCard(permissionRequest());
        permission.card.decideFromCard(permission.world.current, "allow", none);
        permission.card.decideFromCard(permission.world.current, "deny", none);
        permission.card.decideFromCard(permission.world.current, "terminal", none);
        const sensitive = makeCard(sensitiveRequest());
        sensitive.card.openRiskFromCard(sensitive.world.current, none);
        expect(sensitive.world.confirms).toEqual([]);
        expect(world.sent).toEqual([]);
        expect(permission.world.sent).toEqual([]);
    });
});
