// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The account part of a live pane header (#2702): it is a child of the header, mounted only while the setting gives an
// agent two accounts, so a header with fewer reads no list and no context; and the pane's account is asked again when its
// agent starts, not at each working and idle flip.

import { initGlobalAtoms } from "@/app/store/global-atoms";
import { globalStore } from "@/app/store/jotaiStore";
import { Provider } from "jotai";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
    lists: 0,
    contexts: 0,
    runKeys: [] as string[],
}));

vi.mock("@/util/fetchutil", () => ({ fetch: () => new Promise(() => {}) }));
vi.mock("../settings/agent-accounts-store", async (original) => ({
    ...(await original<typeof import("../settings/agent-accounts-store")>()),
    useAgentAccounts: () => {
        h.lists++;
        return { agents: [], accounts: [] };
    },
}));
vi.mock("../contexts/context-store", async (original) => ({
    ...(await original<typeof import("../contexts/context-store")>()),
    useContextOf: () => {
        h.contexts++;
        return null;
    },
}));
vi.mock("../settings/agent-accounts-pane", () => ({
    usePaneAccount: (_blockId: string, _enabled: boolean, runKey: string) => {
        h.runKeys.push(runKey);
        return null;
    },
}));

import type { AgentStateInfo } from "../agent-state-model";
import { MoltenHeaderLead, type MoltenHeaderState } from "./panel-header";

beforeAll(() => {
    initGlobalAtoms({ tabId: "tab-a", windowId: "win-a", clientId: "c", platform: "darwin" } as any);
});

beforeEach(() => {
    h.lists = 0;
    h.contexts = 0;
    h.runKeys = [];
});

function state(fields: Partial<MoltenHeaderState>): MoltenHeaderState {
    return {
        blockId: "blk-1",
        title: "Flore · Claude Code",
        titleHint: "",
        agentTitle: true,
        lockedFor: "",
        lockedName: "",
        local: true,
        remoteConnection: "",
        remoteTitle: "",
        context: [],
        model: "",
        modelTitle: "",
        modelUnavailable: false,
        effort: "",
        effortTitle: "",
        pill: null,
        working: false,
        termHeader: true,
        preview: false,
        openConnection: () => {},
        ...fields,
    };
}

function render(s: MoltenHeaderState) {
    return renderToStaticMarkup(
        <Provider store={globalStore}>
            <MoltenHeaderLead
                state={s}
                iconElem={<i />}
                iconName="terminal"
                iconColor=""
                manageConnection={false}
                localHostName=""
                connBtnRef={{ current: null }}
                preIcon={null}
            />
        </Provider>
    );
}

const agent = (over: Partial<AgentStateInfo>) => ({ agent: "claude", started: 1764500000000, ...over }) as AgentStateInfo;

describe("the account part of a pane header (#2702)", () => {
    it("is not mounted while no agent has two accounts: no list, no context, no pane read", () => {
        render(state({ accountPart: null }));
        expect(h.lists).toBe(0);
        expect(h.contexts).toBe(0);
        expect(h.runKeys).toEqual([]);
    });

    it("is mounted once an agent has two accounts", () => {
        render(state({ accountPart: { agent: agent({ state: "idle" }) } }));
        expect(h.lists).toBeGreaterThan(0);
        expect(h.contexts).toBeGreaterThan(0);
        expect(h.runKeys).toHaveLength(1);
    });

    it("asks the pane's account again when its agent starts, not when it turns working or idle", () => {
        render(state({ accountPart: { agent: agent({ state: "idle" }) } }));
        render(state({ accountPart: { agent: agent({ state: "working" }) } }));
        render(state({ accountPart: { agent: agent({ state: "waiting" }) } }));
        expect(new Set(h.runKeys).size).toBe(1);
        render(state({ accountPart: { agent: agent({ state: "idle", started: 1764500009999 }) } }));
        expect(new Set(h.runKeys).size).toBe(2);
    });

    it("is not drawn in a preview", () => {
        render(state({ preview: true, accountPart: { agent: agent({}) } }));
        expect(h.lists).toBe(0);
    });
});
