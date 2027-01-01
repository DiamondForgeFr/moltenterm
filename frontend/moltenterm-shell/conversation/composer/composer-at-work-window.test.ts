// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What the window gives the agents element of the message field (#3211): the state of the agent of its own terminal, the
// failures its developer saw, and the companion's own block when it is pressed.

import { globalStore } from "@/app/store/jotaiStore";
import { atom } from "jotai";
import { expect, it, vi } from "vitest";
import { AgentStates } from "../../agent-state-store";
import { showAgents } from "../../companion/companion-open";
import { FailuresSeenMetaKey } from "../../companion/failures-seen";
import { windowAtWorkDeps } from "./composer-at-work-window";

const Wait = { timeout: 30000 };

vi.mock("@/app/store/global", async (original) => ({
    ...(await original<object>()),
    getBlockMetaKeyAtom: (id: string, key: string) => atom(`${id} ${key}`),
}));
vi.mock("@/app/store/wps", () => ({ waveEventSubscribeSingle: () => () => {} }));
vi.mock("../../companion/companion-open", () => ({ showAgents: vi.fn(), showContext: vi.fn() }));

it("reads the terminal's own agent and failures, and a press opens its companion at the agents", async () => {
    const info = { blockid: "b1", version: 1, state: "working" as const, asking: ["a1"] };
    globalStore.set(AgentStates.getInstance().dataAtom, { states: { b1: info }, versions: { b1: 1 } });
    const deps = windowAtWorkDeps("b1");
    expect(globalStore.get(deps.agent)).toEqual(info);
    expect(globalStore.get(windowAtWorkDeps("b2").agent)).toBeFalsy();
    expect(globalStore.get(deps.seen)).toBe(`b1 ${FailuresSeenMetaKey}`);
    expect(showAgents).not.toHaveBeenCalled();
    deps.show();
    await vi.waitFor(() => expect(showAgents).toHaveBeenCalledWith("b1"), Wait);
});
