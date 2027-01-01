// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The companion's card answers the request the developer aimed at, and no other (#3203): a request that takes the place of
// another under the pointer, or under the key held down on the button, is not answered by that click. Synthetic data only.

import { globalStore } from "@/app/store/jotaiStore";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runComponent } from "../component-fixture";
import { SettleMs } from "../conversation/composer/composer-fresh";
import { PermissionBlock } from "./companion-permit-block";
import type { PermitRequest, PermitState } from "./companion-permit-model";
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
        await card.click("allow", 0);
        clock += SettleMs;
        await card.click("allow", 0);
        await card.answer("allow");
        expect(answers()).toEqual([]);
        card.key();
        await card.click("allow", 0);
        expect(answers()).toEqual([expect.objectContaining({ id: "two", decision: "allow" })]);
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
