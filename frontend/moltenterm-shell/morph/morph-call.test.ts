// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// #3104: the morph call types nothing into an agent wavesrv knows to be busy, or cannot tell of, whatever state the window
// shows, and the new view launcher keeps what was written then.

import { atom } from "jotai";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const calls = vi.hoisted(() => ({
    order: [] as string[],
    typed: [] as any[],
    toasts: [] as any[],
    // The answers in turn; the last one stays.
    infos: [] as any[],
    chooser: null as any,
}));

vi.mock("@/app/store/wshclientapi", () => ({
    RpcApi: {
        ControllerInputCommand: async (_client: any, data: any) => {
            calls.order.push("type");
            calls.typed.push(data);
        },
    },
}));
vi.mock("@/app/store/wshrpcutil", () => ({
    TabRpcClient: {
        wshRpcCall: async (command: string, data: any, opts: any) => {
            if (command !== "moltenagentinputinfo") {
                return null;
            }
            calls.order.push(`${command} ${data.blockid} ${opts.route}`);
            const info = calls.infos.length > 1 ? calls.infos.shift() : calls.infos[0];
            if (info instanceof Error) {
                throw info;
            }
            return info;
        },
    },
}));
vi.mock("@/app/store/global", () => ({
    atoms: { fullConfigAtom: atom({}), workspace: atom({ oid: "w1" }) },
    getSettingsKeyAtom: () => atom(null),
    WOS: { makeORef: () => "block:new", getWaveObjectAtom: () => atom({ meta: {} }) },
}));
vi.mock("../coding-agent/coding-agent", () => ({ useKnownCodingAgents: (): any[] => [] }));
vi.mock("../notifications-store", () => ({
    MoltentermNotifications: { getInstance: () => ({ goTo: async () => calls.order.push("goto") }) },
}));
vi.mock("../toast-store", () => ({ showToast: (toast: any) => calls.toasts.push(toast) }));
vi.mock("../newview/new-view", () => ({
    dismissNewView: async (blockId: string) => calls.order.push(`dismiss ${blockId}`),
    openInNewView: async () => {},
}));
vi.mock("../palette/command-palette", () => ({
    CommandPalette: (props: any): any => {
        calls.chooser = props.newView;
        return null;
    },
}));

import type { AgentStateInfo } from "../agent-state-model";
import { I18nModel } from "../i18n/i18n";
import { NewViewChooserView } from "../newview/new-view-chooser";
import { typeMorphCall } from "./morph-call";

const Ask = "moltenagentinputinfo b1 molten:termupdate";
const agent = { blockid: "b1", tabid: "t1", workspaceid: "w1", agent: "codex", state: "idle" } as AgentStateInfo;
const refusals: [string, any, string][] = [
    ["waiting", { blockid: "b1", held: "waiting" }, "waiting for your answer"],
    ["working", { blockid: "b1", held: "working" }, "wait for its turn to end"],
    ["unknown, wavesrv did not answer", new Error("timeout"), "not known"],
];

beforeAll(() => I18nModel.getInstance().whenReady(), 60000);

beforeEach(() => {
    calls.order = [];
    calls.typed = [];
    calls.toasts = [];
    calls.infos = [{ blockid: "b1" }];
    calls.chooser = null;
    vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("typeMorphCall", () => {
    it("types the call into a free agent, asked again last", async () => {
        await typeMorphCall(agent, "a board");
        expect(calls.order).toEqual([Ask, "goto", Ask, "type"]);
        expect(calls.toasts).toEqual([]);
    });

    it.each(refusals)("types nothing and says why: %s", async (_name, info, words) => {
        calls.infos = [info];
        await typeMorphCall(agent);
        expect(calls.order).toEqual([Ask]);
        expect(calls.toasts).toHaveLength(1);
        expect(calls.toasts[0].title).toContain(words);
    });

    it.each(refusals)("on the way to the terminal, gives the request back: %s", async (_name, info, words) => {
        calls.infos = [{ blockid: "b1" }, info];
        await typeMorphCall(agent, "a board");
        expect(calls.typed).toEqual([]);
        expect(calls.toasts).toHaveLength(1);
        expect(calls.toasts[0].title).toContain(words);
        expect(calls.toasts[0].message).toBe("a board");
    });
});

describe("the new view launcher's request", () => {
    const ask = async () => {
        renderToStaticMarkup(createElement(NewViewChooserView, { blockId: "new", inputRef: { current: null } }));
        await calls.chooser.onAskAgent(agent, "a board");
    };

    it.each(refusals)("keeps the launcher and its text: %s", async (_name, info, words) => {
        calls.infos = [info];
        await ask();
        expect(calls.order).toEqual([Ask]);
        expect(calls.toasts).toHaveLength(1);
        expect(calls.toasts[0].title).toContain(words);
    });

    it("closes once the agent can take it", async () => {
        await ask();
        expect(calls.order).toEqual([Ask, "dismiss new", "goto", Ask, "type"]);
    });
});
