// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What the window gives the message field of a terminal (FR-CONV-003, #3070): the facts it reads of the agent, one model per
// terminal while the terminal lives, and nothing left of it once the terminal's conversation is forgotten.

import { globalStore } from "@/app/store/jotaiStore";
import { atom } from "jotai";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AgentStateInfo } from "../../agent-state-model";
import { forgetKept, keep, keptOf } from "../conversation-kept";
import { ComposerDeps, NoFacts, NoGate, sameFacts } from "./composer-model";
import {
    composerOf,
    factsOf,
    forgetComposer,
    resetComposers,
    setComposerDeps,
    windowComposerDeps,
} from "./composer-window";

vi.mock("./composer-wire", () => ({ sendConversationMessage: vi.fn(), interruptAgent: vi.fn() }));
vi.mock("../../agent-state-store", () => ({
    AgentStates: { getInstance: () => ({ blockAtom: () => atom(null) }) },
}));

const claude: AgentStateInfo = {
    blockid: "b1",
    agent: "claude",
    agentname: "Claude Code",
    firstname: "Jules",
    state: "idle",
    started: 7,
    hooked: true,
    version: 1,
};

afterEach(() => {
    resetComposers();
    setComposerDeps(windowComposerDeps);
});

describe("the facts the field reads of the agent", () => {
    it("are none without an agent", () => {
        expect(factsOf(null)).toBe(NoFacts);
        expect(factsOf({ blockid: "b1", version: 1 })).toBe(NoFacts);
    });

    it("name the agent by its first name, else by its tool", () => {
        expect(factsOf(claude).name).toBe("Jules");
        expect(factsOf({ ...claude, firstname: "" }).name).toBe("Claude Code");
    });

    it("say it works only when its own prompt works", () => {
        expect(factsOf(claude).working).toBe(false);
        expect(factsOf({ ...claude, state: "working" }).working).toBe(true);
        expect(factsOf({ ...claude, state: "working", background: true }).working).toBe(false);
    });

    it("say the conversation's state line draws its loader while the agent works, in its prompt or in the background", () => {
        expect(factsOf(claude).lineLoads).toBe(false);
        expect(factsOf({ ...claude, state: "working" }).lineLoads).toBe(true);
        expect(factsOf({ ...claude, state: "working", background: true })).toMatchObject({
            working: false,
            lineLoads: true,
        });
        expect(factsOf({ ...claude, state: "waiting" }).lineLoads).toBe(false);
    });

    it("are the same facts only while the loader of the state line is the same too", () => {
        const idle = factsOf(claude);
        expect(sameFacts(idle, factsOf({ ...claude }))).toBe(true);
        expect(sameFacts(idle, factsOf({ ...claude, state: "working", background: true }))).toBe(false);
    });

    it("say it waits for an answer", () => {
        expect(factsOf({ ...claude, state: "waiting" })).toMatchObject({ waiting: true, working: false });
    });

    it("tell one run from another", () => {
        const first = factsOf(claude).run;
        expect(first).not.toBe("");
        expect(factsOf({ ...claude, started: 8 }).run).not.toBe(first);
        expect(factsOf({ ...claude, state: "working" }).run).toBe(first);
    });

    it("carry the start of the run, which a message names so that another run is never typed into", () => {
        expect(factsOf(claude).started).toBe(7);
        expect(factsOf({ ...claude, started: undefined }).started).toBe(0);
    });
});

describe("the windows' own dependencies", () => {
    it("read the agent of the terminal through atoms that stay the same while the facts do", () => {
        const deps = windowComposerDeps("b1");
        const first = globalStore.get(deps.facts);
        expect(first).toBe(NoFacts);
        expect(globalStore.get(deps.facts)).toBe(first);
    });
});

describe("the model of each terminal", () => {
    const fake = (): ComposerDeps => ({
        ...NoGate,
        facts: atom(NoFacts),
        send: vi.fn(),
        interrupt: vi.fn(),
        now: () => 0,
        after: () => () => {},
        gotoTerminal: () => {},
    });

    it("is one per terminal, found again", () => {
        setComposerDeps(fake);
        expect(composerOf("t1")).toBe(composerOf("t1"));
        expect(composerOf("t1")).not.toBe(composerOf("t2"));
    });

    it("is dropped, with the text kept for the terminal, when the terminal's conversation is forgotten", () => {
        setComposerDeps(fake);
        const model = composerOf("t3");
        model.edit("a text");
        expect(keptOf("t3").draft).toBe("a text");
        forgetKept("t3");
        expect(keptOf("t3")).toBeNull();
        expect(composerOf("t3")).not.toBe(model);
        expect(globalStore.get(composerOf("t3").draftAtom)).toBe("");
        forgetComposer("t3");
    });

    it("finds the text kept before it existed", () => {
        setComposerDeps(fake);
        keep("t4", { draft: "written before" });
        expect(globalStore.get(composerOf("t4").draftAtom)).toBe("written before");
        forgetKept("t4");
    });
});
