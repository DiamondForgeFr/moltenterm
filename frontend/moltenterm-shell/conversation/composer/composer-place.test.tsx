// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Where what the agent asks is answered in the conversation (FR-CONV-003, FR-CONV-011, #3221): a card for what the gate holds
// and the card shows whole, the agent's own screen for everything else, never both and never an empty field. The terminal, the
// clock and wavesrv are the test's.

import { globalStore } from "@/app/store/jotaiStore";
import { atom, PrimitiveAtom, Provider } from "jotai";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { PermitRequest } from "../../companion/companion-permit-model";
import { emptyConversation } from "../conversation-model";
import { OpenAfterMs } from "../live/live-model";
import { holdLiveTerm, type LiveTerm } from "../live/live-term";
import { ComposerFacts, ComposerModel, ShownWhy } from "./composer-model";
import { ComposerView } from "./composer-view";

const Cols = 40;
const Rule = "─".repeat(Cols);
const Prompt = [Rule, "❯ ", Rule, "  ? for shortcuts"];
const Dialog = [Rule, "  Do you want to proceed?", "❯ 1. Yes", "  2. No", "", "  Esc to cancel"];

let sequence = 0;

function makePlace(rows: string[], facts: Partial<ComposerFacts> = {}) {
    sequence += 1;
    const blockId = `place-block-${sequence}`;
    let now = 1000;
    let timers: { at: number; run: () => void }[] = [];
    let drawn = rows;
    const heard = new Set<() => void>();
    const terminal = {
        write: () => {},
        cols: Cols,
        rows: 20,
        buffer: {
            active: { type: "normal", baseY: 0, getLine: (y: number) => ({ translateToString: () => drawn[y] ?? "" }) },
        },
        onWriteParsed: (run: () => void) => {
            heard.add(run);
            return { dispose: () => heard.delete(run) };
        },
        onResize: () => ({ dispose: () => {} }),
    };
    holdLiveTerm(blockId, { terminal, connectElem: null } as unknown as LiveTerm);
    const request = atom(null as PermitRequest) as PrimitiveAtom<PermitRequest>;
    const model = new ComposerModel(blockId, {
        facts: atom({
            agent: "claude",
            name: "Jules",
            working: false,
            waiting: true,
            run: "claude|1|1",
            ...facts,
        }),
        interrupt: () => new Promise(() => {}),
        now: () => now,
        after: (ms, run) => {
            const timer = { at: now + ms, run };
            timers.push(timer);
            return () => (timers = timers.filter((t) => t !== timer));
        },
        gotoTerminal: () => {},
        request,
        answer: () => Promise.resolve({ status: "answered" }),
        confirm: () => Promise.resolve({ status: "gone" }),
        watch: () => () => {},
    });
    const pass = (ms: number) => {
        const end = now + ms;
        for (;;) {
            const next = timers.filter((t) => t.at <= end).sort((a, b) => a.at - b.at)[0];
            if (next == null) {
                break;
            }
            timers = timers.filter((t) => t !== next);
            now = Math.max(now, next.at);
            next.run();
        }
        now = end;
        model.timePasses();
    };
    return {
        model,
        pass,
        ask: (r: Partial<PermitRequest>) =>
            globalStore.set(
                request,
                r == null
                    ? null
                    : ({
                          id: "r1",
                          blockid: blockId,
                          tool: "Bash",
                          toolinput: { command: "npm test" },
                          at: 1,
                          state: "held",
                          deadline: 3_600_000,
                          ...r,
                      } as PermitRequest)
            ),
        draw: (next: string[]) => {
            drawn = next;
            heard.forEach((run) => run());
            pass(OpenAfterMs * 2);
        },
        slot: () => globalStore.get(model.slotAtom),
    };
}

const Questions = [{ question: "Which?", options: [{ label: "a" }, { label: "b" }] }];
const asksQuestion = { kind: "question", tool: "AskUserQuestion", toolinput: undefined as any, questions: Questions };
const Late = { deadline: 500 };

describe("where a request of the agent is answered", () => {
    // The agent's dialog is on its screen in every one of them: the gate holds the request beside it, or gave it up.
    const cases: [string, Partial<PermitRequest>, ShownWhy][] = [
        ["a request the gate holds", {}, "permission"],
        ["one that is always asked", { confirm: true, risks: [{ code: "keepawake.risk.remove" }] }, "permission"],
        ["a long one, whole", { toolinput: { command: "echo a\n".repeat(5000) } }, "permission"],
        ["one that is not whole", { clipped: true }, "live"],
        ["one whose names read the same", { toolinput: { command: "ls", "x\u200B": 1, "x<U+200B>": 2 } }, "live"],
        ["one whose time is over", Late, "live"],
        ["one the gate could not hold", { state: "terminal", deadline: undefined }, "live"],
        ["one held for as long as it could be", { state: "terminal", expired: true, deadline: undefined }, "live"],
        ["a question the gate holds", asksQuestion, "question"],
        ["a question whose time is over", { ...asksQuestion, ...Late }, "live"],
        [
            "a question with one choice only",
            { ...asksQuestion, questions: [{ question: "Which?", options: [{ label: "a" }] }] },
            "live",
        ],
        ["no request the gate knows", null, "live"],
    ];
    for (const [name, request, slot] of cases) {
        it(`${name}: ${slot === "live" ? "on the agent's own screen" : "on the card"}`, () => {
            const p = makePlace(Dialog);
            p.ask(request);
            const stop = p.model.live.start();
            p.pass(OpenAfterMs * 2);
            expect(p.slot()).toBe(slot);
            expect(p.model.live.view().state === "open").toBe(slot === "live");
            stop();
        });
    }

    it("leaves the card for the agent's screen as the time to answer passes, with nothing said of the terminal", () => {
        const p = makePlace(Dialog);
        p.ask({ deadline: 60_000 });
        const stop = p.model.live.start();
        p.pass(30_000);
        expect(p.slot()).toBe("permission");
        p.pass(31_000);
        p.pass(OpenAfterMs);
        expect(p.slot()).toBe("live");
        stop();
    });

    it("shows the card alone, over the agent's dialog, and the field once both are gone", () => {
        const p = makePlace(Dialog);
        const stop = p.model.live.start();
        p.pass(OpenAfterMs * 2);
        expect(p.slot()).toBe("live");
        p.ask({});
        expect(p.slot()).toBe("permission");
        expect(p.model.live.view().state).toBe("reads");
        p.ask(null);
        p.draw(Prompt);
        expect(p.slot()).toBe("");
        stop();
    });

    it("lets a request that cannot be shown whole be refused while the agent shows no dialog of its own", () => {
        const p = makePlace(["  Running"], { waiting: false, working: true });
        p.ask({ clipped: true, deadline: undefined });
        const stop = p.model.live.start();
        p.pass(OpenAfterMs * 2);
        expect(p.slot()).toBe("permission");
        const html = renderToStaticMarkup(
            <Provider store={globalStore}>
                <ComposerView model={p.model} state={emptyConversation("ready")} />
            </Provider>
        );
        expect(html).toContain('data-testid="companion-permit-deny"');
        expect(html).not.toContain('data-testid="companion-permit-allow"');
        expect(html).toContain("cannot show this request in full");
        expect(html).not.toMatch(/the terminal/i);
        stop();
    });
});
