// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The companion's card answers the request the developer aimed at, and no other (#3203): a request that takes the place of
// another under the pointer, or under the key held down on the button, is not answered by that click. Synthetic data only.

import { globalStore } from "@/app/store/jotaiStore";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runComponent } from "../component-fixture";
import { SecondStepSettleMs, SettleMs } from "../conversation/composer/composer-fresh";
import { PermissionBlock } from "./companion-permit-block";
import { PermitConfirmCommand, type PermitRequest, type PermitState } from "./companion-permit-model";
import { PermitModel } from "./companion-permit-store";

const m = vi.hoisted(() => ({ rpc: vi.fn(), goToAgent: vi.fn() }));
vi.mock("react", async (original) => (await import("../component-fixture")).withHooks(await original<object>()));
vi.mock("jotai", async (original) => (await import("../component-fixture")).withAtoms(await original<object>()));
vi.mock("@/app/store/wps", () => ({ waveEventSubscribeSingle: () => () => {} }));
vi.mock("@/app/store/wshrpcutil", () => ({ TabRpcClient: { wshRpcCall: m.rpc } }));
vi.mock("../agent-info/agent-info-hooks", () => ({ goToAgent: m.goToAgent }));
vi.mock("./companion-tick", () => ({ useTick: () => 0 }));

function request(id: string, over: Partial<PermitRequest> = {}): PermitRequest {
    return { id, blockid: "b1", tool: "Bash", toolinput: { command: `make ${id}` }, at: 1, state: "held", ...over };
}

let clock = 0;
let version = 0;

function show(...requests: PermitRequest[]) {
    globalStore.set(PermitModel.getInstance().stateAtom, { version: ++version, requests, autonomy: [] } as PermitState);
}

function open() {
    const block = runComponent(
        PermissionBlock,
        { target: "b1", view: { pending: [] } as any, agentState: null, lead: "Lena" },
        globalStore
    );
    const event = (detail = 1) => ({ timeStamp: clock, detail, preventDefault: vi.fn(), stopPropagation: vi.fn() });
    const card = () => block.one("companion-permit-fresh").props;
    const answer = (decision: string) =>
        block.one((e) => typeof e.props.onAnswer === "function").props.onAnswer(decision) as Promise<void>;
    return {
        press: () => card().onPointerDownCapture(event()),
        key: () => card().onKeyDownCapture(event()),
        // What the page does with a click: the card's own look first, then the button, unless the card stopped it.
        click: async (decision: string, detail = 1) => {
            const e = event(detail);
            card().onClickCapture(e);
            if (e.stopPropagation.mock.calls.length === 0) {
                await answer(decision);
            }
        },
        answer,
        // The end of the text is on screen.
        see: (seen = true) =>
            block.one((e) => typeof e.props.onAnswer === "function").props.onSeen("text", seen) as void,
        // What the card does once the page let the click through.
        step: async (what: "onOpenRisk" | "onBack", detail = 1) => {
            const e = event(detail);
            card().onClickCapture(e);
            if (e.stopPropagation.mock.calls.length === 0) {
                block.one((el) => typeof el.props.onAnswer === "function").props[what]();
                for (let i = 0; i < 10; i++) {
                    await Promise.resolve();
                }
            }
        },
        props: () => block.one((e) => typeof e.props.onAnswer === "function").props,
        shown: () => block.one((e) => typeof e.props.onAnswer === "function").props.request as PermitRequest,
        redraw: () => block.tree(),
    };
}

const answers = () => m.rpc.mock.calls.filter(([, data]) => data?.decision != null).map(([, data]) => data);

describe("a click on the companion's permission card", () => {
    beforeEach(() => {
        clock = 10_000;
        vi.spyOn(performance, "now").mockImplementation(() => clock);
        m.rpc.mockReset();
        m.rpc.mockResolvedValue({ status: "answered" });
        PermitModel.getInstance();
        m.rpc.mockClear();
    });
    afterEach(() => {
        PermitModel.resetInstance();
        vi.restoreAllMocks();
    });

    it("answers the request it was made on", async () => {
        show(request("one"));
        const card = open();
        card.see();
        clock += SettleMs;
        card.press();
        clock += 50;
        await card.click("allow");
        expect(answers()).toEqual([expect.objectContaining({ id: "one", decision: "allow" })]);
    });

    it("shows hidden characters as marks, in the command and in an option's value, and answers the request itself (#3205)", async () => {
        show(request("one", { toolinput: { command: "cat a\u202Etxt.exe", scope: "all\u200B" } }));
        const card = open();
        const shown = card.shown();
        expect(shown.toolinput).toEqual({ command: "cat a<U+202E>txt.exe", scope: "all<U+200B>" });
        card.see();
        card.props().onSeen("option0", true);
        clock += SettleMs;
        card.press();
        clock += 50;
        await card.click("allow");
        expect(answers()).toEqual([expect.objectContaining({ id: "one", decision: "allow" })]);
    });

    it("answers nothing when another request took its place meanwhile", async () => {
        show(request("one"));
        const card = open();
        clock += SettleMs;
        card.press();
        show(request("two"));
        card.redraw();
        clock += 50;
        await card.click("allow");
        expect(answers()).toEqual([]);

        // A click begun just after the change was aimed at the first too.
        clock += 50;
        card.press();
        await card.click("deny");
        expect(answers()).toEqual([]);

        clock += SettleMs;
        card.press();
        await card.click("deny");
        expect(answers()).toEqual([expect.objectContaining({ id: "two", decision: "deny" })]);
    });

    it("answers nothing to a key held down as the request changes, nor to a click nobody began", async () => {
        show(request("one"));
        const card = open();
        clock += SettleMs;
        card.key();
        show(request("two"));
        card.redraw();
        card.see();
        await card.click("allow", 0);
        clock += SettleMs;
        await card.click("allow", 0);
        await card.answer("allow");
        expect(answers()).toEqual([]);
        card.key();
        await card.click("allow", 0);
        expect(answers()).toEqual([expect.objectContaining({ id: "two", decision: "allow" })]);
    });

    it("allows nothing before the end of every text was on screen, and refuses at any time (#3221)", async () => {
        show(request("one", { toolinput: { command: "ls", scope: "all" } }));
        const card = open();
        clock += SettleMs;
        const click = async (decision: string) => {
            card.press();
            await card.click(decision);
        };
        await click("allow");
        card.see();
        await click("allow");
        expect(answers()).toEqual([]);
        // A box that changed size has its end to be seen again.
        card.props().onSeen("option0", true);
        expect(card.props().read).toBe(true);
        card.see(false);
        expect(card.props().read).toBe(false);
        await click("allow");
        expect(answers()).toEqual([]);
        await click("deny");
        expect(answers()).toEqual([expect.objectContaining({ id: "one", decision: "deny" })]);
    });

    describe("of a request that is always asked (#3221)", () => {
        const risks = [{ code: "keepawake.risk.remove" }];
        const sensitive = (id: string, over: Partial<PermitRequest> = {}) =>
            request(id, { confirm: true, risks, ...over });
        const confirms = () => m.rpc.mock.calls.filter(([command]) => command === PermitConfirmCommand);

        beforeEach(() => {
            m.rpc.mockImplementation(async (command: string) =>
                command === PermitConfirmCommand
                    ? { status: "opened", word: "word-1", risks }
                    : { status: "answered", requests: undefined }
            );
        });

        it("never allows in one click: the risk first, then the yes with wavesrv's word", async () => {
            show(sensitive("one"));
            const card = open();
            card.see();
            clock += SettleMs;
            card.press();
            await card.click("allow");
            expect(answers()).toEqual([]);

            card.press();
            await card.step("onOpenRisk");
            expect(confirms()).toHaveLength(1);
            expect(answers()).toEqual([]);
            expect(card.props().risk).toBe(true);

            // The second click of a double click, however slow, is not the yes.
            clock += SecondStepSettleMs - 1;
            card.press();
            await card.click("allow");
            expect(answers()).toEqual([]);

            clock += 1;
            card.press();
            await card.click("allow");
            expect(answers()).toEqual([expect.objectContaining({ id: "one", decision: "allow", confirm: "word-1" })]);
        });

        it("goes back to the first step, and forgets the word", async () => {
            show(sensitive("one"));
            const card = open();
            card.see();
            clock += SettleMs;
            card.press();
            await card.step("onOpenRisk");
            card.redraw();
            clock += SecondStepSettleMs;
            card.press();
            await card.step("onBack");
            expect(card.props().risk).toBe(false);
            clock += SettleMs;
            card.press();
            await card.click("allow");
            expect(answers()).toEqual([]);
        });
    });

    it("keeps the same rule for a question given back to the terminal", async () => {
        show(request("ask", { tool: "AskUserQuestion", kind: "question" }));
        const card = open();
        card.press();
        await card.click("terminal");
        expect(answers()).toEqual([]);
        clock += SettleMs;
        card.press();
        await card.click("terminal");
        expect(answers()).toEqual([expect.objectContaining({ id: "ask", decision: "terminal" })]);
    });
});
