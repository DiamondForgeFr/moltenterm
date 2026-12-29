// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// FR-REL-008 AC3 (#2912): Hand it to the agent, on the notification of a carry that conflicts, starts the project's coding
// agent out of sight with what the watch put in the action, and says nothing is started when the notification lacks it.

import { beforeEach, describe, expect, it, vi } from "vitest";

const app = vi.hoisted(() => ({
    asked: [] as any[],
    answer: { status: "started" } as any,
}));

vi.mock("@/app/store/global", async () => {
    const { atom } = await import("jotai");
    return { atoms: { workspace: atom(null) } };
});
vi.mock("@/app/store/wshrpcutil", () => ({ TabRpcClient: {} }));
vi.mock("../review/review-client", () => ({
    askCarryResolve: async (req: any) => {
        app.asked.push(req);
        return app.answer;
    },
}));

import { atoms } from "@/app/store/global";
import { globalStore } from "@/app/store/jotaiStore";
import { carryGesture, CarryGesture, carryOutcome } from "./carry-gesture";

function inWorkspace(oid: string | null) {
    globalStore.set(atoms.workspace as any, oid == null ? null : { oid });
}

const Args = {
    dir: "/work/app",
    workspaceid: "ws-notified",
    pr: 50,
    ticket: 2,
    from: "rc-1.1.0",
    to: "develop",
    branch: "fix/2-carry-to-develop",
    title: "fix: the crash",
    prtitle: "fix(#2): carry to develop: the crash",
    source: "#50 fix: the crash",
    commits: ["0123456789abcdef0123456789abcdef01234567"],
    mainline: 1,
    files: ["app.txt"],
};

beforeEach(() => {
    app.asked = [];
    app.answer = { status: "started" };
    inWorkspace("ws-here");
});

describe("the carry's action", () => {
    it("is the gesture the watch's notification names", () => {
        expect(CarryGesture).toBe("release:carry");
    });

    it("hands the carry to the agent out of sight, in this window's workspace, and resolves the notification", async () => {
        expect(await carryGesture(Args)).toEqual({ ok: true, resolve: true });
        expect(app.asked).toEqual([
            {
                dir: "/work/app",
                ticket: 2,
                pr: 50,
                from: "rc-1.1.0",
                to: "develop",
                branch: "fix/2-carry-to-develop",
                title: "fix: the crash",
                prtitle: "fix(#2): carry to develop: the crash",
                source: "#50 fix: the crash",
                commits: ["0123456789abcdef0123456789abcdef01234567"],
                mainline: 1,
                files: ["app.txt"],
                mode: "background",
                workspaceid: "ws-here",
                tabname: "Carry #50",
            },
        ]);
    });

    it("falls back on the workspace the notification names when no window workspace is known", async () => {
        inWorkspace(null);
        expect(await carryGesture(Args)).toEqual({ ok: true, resolve: true });
        expect(app.asked[0].workspaceid).toBe("ws-notified");
    });

    it("starts nothing when the notification lacks what the carry needs", async () => {
        for (const args of [{}, { ...Args, dir: "" }, { ...Args, pr: 0 }, { ...Args, commits: [] }, { ...Args, commits: [3] }]) {
            const result = await carryGesture(args);
            expect(result.ok).toBe(false);
            expect(result.error).toContain("can no longer be handed over");
        }
        expect(app.asked).toEqual([]);
    });

    it("keeps the notification and says why when the agent did not start", () => {
        const result = carryOutcome({ status: "failed", message: "No coding agent is installed." } as any);
        expect(result).toEqual({ ok: false, error: "The agent was not started: No coding agent is installed." });
        expect(carryOutcome({ status: "busy", message: "An agent is already being started for this carry." } as any).ok).toBe(false);
    });
});
