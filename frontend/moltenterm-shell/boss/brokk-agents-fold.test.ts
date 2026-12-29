// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

import { beforeEach, describe, expect, it, vi } from "vitest";

const setMeta = vi.fn(async (..._args: unknown[]) => {});

vi.mock("@/app/store/jotaiStore", async () => ({ globalStore: (await import("jotai")).createStore() }));
vi.mock("@/app/store/wos", () => ({ makeORef: (type: string, id: string) => `${type}:${id}` }));
vi.mock("@/app/store/wshclientapi", () => ({ RpcApi: { SetMetaCommand: (...args: unknown[]) => setMeta(...args) } }));
vi.mock("@/app/store/wshrpcutil", () => ({ TabRpcClient: {} }));

import { globalStore } from "@/app/store/jotaiStore";
import { AgentsFoldMetaKey, AgentsFoldModel, choiceOf, isOpen, readFoldChoice } from "./brokk-agents-fold";

beforeEach(() => {
    setMeta.mockClear();
    AgentsFoldModel.resetInstance();
});

describe("the fold of a workspace in the Agents panel (AC122)", () => {
    it("reads only the two choices the panel writes", () => {
        expect(readFoldChoice({ [AgentsFoldMetaKey]: "open" })).toBe("open");
        expect(readFoldChoice({ [AgentsFoldMetaKey]: "folded" })).toBe("folded");
        expect(readFoldChoice({ [AgentsFoldMetaKey]: "maybe" })).toBe("");
        expect(readFoldChoice({})).toBe("");
        expect(readFoldChoice(null)).toBe("");
    });

    it("opens an active workspace and folds a resting one, unless the developer chose", () => {
        expect(isOpen("", true)).toBe(true);
        expect(isOpen("", false)).toBe(false);
        expect(isOpen("folded", true)).toBe(false);
        expect(isOpen("open", false)).toBe(true);
    });

    it("takes a choice made since the window opened before the one the workspace held then", () => {
        const workspaces = new Map<string, Workspace>([
            ["wsA", { oid: "wsA", meta: { [AgentsFoldMetaKey]: "folded" } } as any],
            ["wsB", { oid: "wsB", meta: {} } as any],
        ]);
        expect(choiceOf({}, "wsA", workspaces)).toBe("folded");
        expect(choiceOf({ wsA: "open" }, "wsA", workspaces)).toBe("open");
        expect(choiceOf({}, "wsB", workspaces)).toBe("");
        expect(choiceOf({}, "missing", workspaces)).toBe("");
    });

    it("remembers a workspace's choice on its meta, and nothing else", async () => {
        const model = AgentsFoldModel.getInstance();
        model.set("wsA", false, true);
        expect(globalStore.get(model.overlayAtom)).toEqual({ wsA: "folded" });
        expect(setMeta).toHaveBeenCalledTimes(1);
        expect(setMeta.mock.calls[0][1]).toEqual({
            oref: "workspace:wsA",
            meta: { [AgentsFoldMetaKey]: "folded" },
        });
    });

    it("keeps the choice of a group that is no workspace for the window only", () => {
        const model = AgentsFoldModel.getInstance();
        model.set("queue-no-workspace", true, false);
        expect(globalStore.get(model.overlayAtom)).toEqual({ "queue-no-workspace": "open" });
        expect(setMeta).not.toHaveBeenCalled();
    });

    it("does not break the panel when the write fails", async () => {
        setMeta.mockRejectedValueOnce(new Error("no backend"));
        const log = vi.spyOn(console, "log").mockImplementation(() => {});
        AgentsFoldModel.getInstance().set("wsA", true, true);
        await vi.waitFor(() => expect(log).toHaveBeenCalled());
        log.mockRestore();
    });
});
