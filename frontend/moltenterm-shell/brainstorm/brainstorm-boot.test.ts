// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

import { beforeEach, describe, expect, it, vi } from "vitest";

const gate = { allowed: true };
const model = { start: vi.fn(), onAnswer: vi.fn(), begin: vi.fn() };
const say = vi.fn();
const giveBack = vi.fn();
const listeners = new Set<(answer: any) => void>();
const rpc = { open: false, calls: 0 };

vi.mock("@/app/store/wshrpcutil", () => ({
    TabRpcClient: {
        wshRpcCall: async () => {
            rpc.calls++;
            return { allowed: true, open: rpc.open, version: 1 };
        },
    },
}));
vi.mock("@/app/store/wps", () => ({ waveEventSubscribeSingle: () => () => {} }));
vi.mock("../build/current-build", () => ({ currentBrainstormAllowed: () => gate.allowed }));
vi.mock("../boss/brokk-session", () => ({
    BrokkSession: {
        getInstance: () => ({
            listenAnswers: (fn: (a: any) => void) => {
                listeners.add(fn);
                return () => listeners.delete(fn);
            },
            say,
            giveBack,
        }),
    },
}));
vi.mock("./brainstorm-store", () => ({ BrainstormModel: { getInstance: () => model } }));

// The module graph loads once while the file is collected; each test then takes a fresh copy of the watch.
import "./brainstorm-boot";

async function settle(): Promise<void> {
    for (let i = 0; i < 20; i++) {
        await Promise.resolve();
    }
}

beforeEach(() => {
    vi.resetModules();
    listeners.clear();
    model.start.mockClear();
    model.onAnswer.mockClear();
    model.begin.mockReset();
    say.mockReset();
    giveBack.mockReset();
    rpc.open = false;
    rpc.calls = 0;
    gate.allowed = true;
});

// FR-BOSS-010 AC19, NFR-BOSS-009 (#2246): the brainstorm loads only when it is needed.
describe("the brainstorm's watch", () => {
    it("watches nothing on a release channel", async () => {
        gate.allowed = false;
        const boot = await import("./brainstorm-boot");
        boot.bootBrainstorm();
        await boot.openBrainstorm();
        await settle();
        expect(listeners.size).toBe(0);
        expect(rpc.calls).toBe(0);
        expect(model.start).not.toHaveBeenCalled();
        expect(model.begin).not.toHaveBeenCalled();
    });

    it("leaves a plain answer alone and loads the brainstorm for a graph block, which it reads first", async () => {
        const boot = await import("./brainstorm-boot");
        boot.bootBrainstorm();
        await settle();
        expect(model.start).not.toHaveBeenCalled();
        listeners.forEach((fn) => fn({ id: "m1", you: "Time?", markdown: "Ten past two.", turn: 1, final: true }));
        await settle();
        expect(model.start).not.toHaveBeenCalled();
        const answer = { id: "m2", you: "An idea", markdown: "Go.\n\n```brokk-graph\n{}\n```", turn: 2, final: false };
        listeners.forEach((fn) => fn(answer));
        await settle();
        expect(model.start).toHaveBeenCalledTimes(1);
        expect(model.onAnswer).toHaveBeenCalledWith(answer);
        // From then on the brainstorm follows the answers itself.
        expect(listeners.size).toBe(0);
    });

    it("loads the brainstorm in a view opened while the mode is on, and for the developer's start", async () => {
        rpc.open = true;
        const boot = await import("./brainstorm-boot");
        boot.bootBrainstorm();
        await settle();
        expect(model.start).toHaveBeenCalledTimes(1);
        await boot.openBrainstorm();
        expect(model.begin).toHaveBeenCalledTimes(1);
        expect(model.start).toHaveBeenCalledTimes(1);
    });
});

// #3108 (AC-8): `/brainstorm [idea]` takes one path, from his talk field and from the search field.
describe("the /brainstorm command", () => {
    it("opens the brainstorm and sends nothing when there is no idea", async () => {
        model.begin.mockResolvedValue(false);
        const boot = await import("./brainstorm-boot");
        expect(await boot.startBrainstormCommand("")).toBeNull();
        expect(model.begin).toHaveBeenCalledWith("");
        expect(say).not.toHaveBeenCalled();
    });

    it("sends the idea as his message once the brainstorm took it", async () => {
        model.begin.mockResolvedValue(true);
        say.mockResolvedValue({ phase: "sending" });
        const boot = await import("./brainstorm-boot");
        expect(await boot.startBrainstormCommand("a pet app")).toEqual({ phase: "sending" });
        expect(model.begin).toHaveBeenCalledWith("a pet app");
        expect(say).toHaveBeenCalledWith("a pet app");
    });

    it("sends nothing while he is asked about a brainstorm of nearly that title", async () => {
        model.begin.mockResolvedValue(false);
        const boot = await import("./brainstorm-boot");
        expect(await boot.startBrainstormCommand("a pet app")).toBeNull();
        expect(say).not.toHaveBeenCalled();
    });

    it("does nothing where the build has no brainstorm", async () => {
        gate.allowed = false;
        const boot = await import("./brainstorm-boot");
        expect(await boot.startBrainstormCommand("a pet app")).toBeNull();
        expect(model.begin).not.toHaveBeenCalled();
        expect(say).not.toHaveBeenCalled();
    });
});

// Review of #3108: the search field is empty once `/brainstorm idea` runs, so an idea his agent could not take must not
// be lost: it goes to his talk field, as his own field keeps it.
describe("the /brainstorm command typed in the search field", () => {
    it("gives the idea back to his talk field when his agent could not take it", async () => {
        model.begin.mockResolvedValue(true);
        say.mockResolvedValue({ phase: "failed", reason: "unreachable" });
        const boot = await import("./brainstorm-boot");
        expect(await boot.startBrainstormFromSearch("a pet app")).toEqual({ phase: "failed", reason: "unreachable" });
        expect(giveBack).toHaveBeenCalledTimes(1);
        expect(giveBack).toHaveBeenCalledWith("a pet app");
    });

    it("keeps nothing back once the idea is taken, nor while he is asked first, nor with no idea", async () => {
        const boot = await import("./brainstorm-boot");
        model.begin.mockResolvedValue(true);
        say.mockResolvedValue({ phase: "answering" });
        await boot.startBrainstormFromSearch("a pet app");
        model.begin.mockResolvedValue(false);
        await boot.startBrainstormFromSearch("a pet app");
        await boot.startBrainstormFromSearch("");
        expect(giveBack).not.toHaveBeenCalled();
    });
});
