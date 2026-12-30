// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Who an "@" offers, in which order, for which words, and what became of the agents a message names already (FR-CONT-020,
// #842). Invented agents, projects and workspaces.

import { describe, expect, it } from "vitest";
import type { AgentStateInfo, AgentStatesData } from "../../agent-state-model";
import {
    markForAgent,
    mentionAgentsOf,
    mentionNow,
    mentionWords,
    namedFirst,
    readsAsPath,
    sameMentionAgents,
    visibleAgents,
    type HeldMention,
    type MentionAgent,
    type MentionPlace,
} from "./composer-agents";
import { AgentMarkSlots, AgentMarkWidths, isAgentMark } from "./composer-marks";

function info(blockid: string, workspaceid: string, firstname: string, patch: Partial<AgentStateInfo> = {}) {
    return {
        blockid,
        workspaceid,
        firstname,
        agent: "claude",
        agentname: "Claude Code",
        state: "idle",
        started: 100,
        version: 1,
        ...patch,
    } as AgentStateInfo;
}

function data(...infos: AgentStateInfo[]): AgentStatesData {
    return { states: Object.fromEntries(infos.map((one) => [one.blockid, one])), versions: {} };
}

const Shop: MentionPlace = { id: "ws-shop", name: "Demo shop", colour: "#58c142", own: false, listed: true };
const Docs: MentionPlace = { id: "ws-docs", name: "Docs", colour: "#4c8dff", own: true, listed: true };
const Lab: MentionPlace = { id: "ws-lab", name: "Lab", colour: "", own: false, listed: false };

const Everyone = data(
    info("b-jules", "ws-docs", "Jules"),
    info("b-ines", "ws-docs", "Inès", { started: 300, state: "waiting", message: "wants to run the tests" }),
    info("b-marius", "ws-docs", "Marius", { started: 200, agent: "codex", agentname: "Codex" }),
    info("b-zoe", "ws-shop", "Zoé", { state: "working", message: "fixing the cart", project: "/work/demo-shop" }),
    info("b-ambre", "ws-lab", "Ambre")
);

const agents = () => mentionAgentsOf(Everyone, [Shop, Docs, Lab], "b-jules");
const named = (list: MentionAgent[]) => list.map((agent) => agent.name);

describe("the agents an @ offers", () => {
    it("come workspace by workspace, the writer's own first, in the side panel's order in each", () => {
        expect(named(visibleAgents(agents(), ""))).toEqual(["Marius", "Inès", "Zoé"]);
        expect(visibleAgents(agents(), "").map((agent) => agent.workspace)).toEqual(["Docs", "Docs", "Demo shop"]);
    });

    it("leave out the agent of this very conversation and those of another context, whose names are still known", () => {
        expect(agents().filter((agent) => !agent.listed)).toMatchObject([{ name: "Jules" }, { name: "Ambre" }]);
    });

    it("say the tool, the project, what the agent does and its state, and nothing the agent did not say", () => {
        const byName = Object.fromEntries(agents().map((agent) => [agent.name, agent]));
        expect(byName["Zoé"]).toMatchObject({
            agent: "claude",
            tool: "Claude Code",
            project: "demo-shop",
            doing: "fixing the cart",
            state: "working",
            colour: "#58c142",
            own: false,
        });
        expect(byName["Marius"]).toMatchObject({ tool: "Codex", project: "", doing: "", state: "idle", own: true });
    });

    it("never pass a state that is not known for another one", () => {
        const odd = data(
            info("b1", "ws-docs", "Lou", { state: undefined }),
            info("b2", "ws-docs", "Tom", { state: "napping" as never })
        );
        expect(mentionAgentsOf(odd, [Docs], "").map((agent) => agent.state)).toEqual(["", ""]);
    });

    it("leave out who has no first name to be called by, and whoever stopped being an agent", () => {
        const some = data(info("b1", "ws-docs", ""), info("b2", "ws-docs", "Tom", { agent: "", agentname: "" }));
        expect(mentionAgentsOf(some, [Docs], "")).toEqual([]);
    });

    it("keep those of a workspace the window knows nothing of, after the others and under no name", () => {
        const some = data(info("b1", "ws-gone", "Lou"), info("b2", "ws-docs", "Tom"));
        const found = mentionAgentsOf(some, [Docs], "");
        expect(named(found)).toEqual(["Tom", "Lou"]);
        expect(found[1]).toMatchObject({ workspaceid: "", workspace: "", listed: true });
    });

    it("are the same list while nobody says anything new", () => {
        const [a, b] = [agents(), agents()].map((list) => ({ known: true, agents: list }));
        expect(sameMentionAgents(a, b)).toBe(true);
        expect(sameMentionAgents(a, { known: false, agents: b.agents })).toBe(false);
        expect(sameMentionAgents(a, { known: true, agents: b.agents.slice(1) })).toBe(false);
        const moved = b.agents.map((agent) => (agent.name === "Zoé" ? { ...agent, state: "done" } : agent));
        expect(sameMentionAgents(a, { known: true, agents: moved })).toBe(false);
    });
});

describe("the word typed after an @", () => {
    it("finds an agent by its first name, whatever the case and the accents", () => {
        expect(named(visibleAgents(agents(), "ZO"))).toEqual(["Zoé"]);
        expect(named(visibleAgents(agents(), "zoe"))).toEqual(["Zoé"]);
        expect(named(visibleAgents(agents(), "ines"))).toEqual(["Inès"]);
        expect(visibleAgents(agents(), "nobody")).toEqual([]);
        expect(visibleAgents(agents(), "ambre")).toEqual([]);
    });

    it("finds an agent by its project too", () => {
        expect(named(visibleAgents(agents(), "Shop"))).toEqual(["Zoé"]);
    });

    it("puts the names that start with it before those that hold it, in each workspace", () => {
        const some = data(
            info("b1", "ws-docs", "Romane", { started: 1 }),
            info("b2", "ws-docs", "Lou", { started: 2, project: "/work/man-pages" }),
            info("b3", "ws-docs", "Manon", { started: 3 }),
            info("b4", "ws-shop", "Manu", { started: 4 })
        );
        const found = visibleAgents(mentionAgentsOf(some, [Docs, Shop], ""), "man");
        expect(named(found)).toEqual(["Manon", "Romane", "Lou", "Manu"]);
    });

    it("opens the list on the first agent it names, whichever its workspace, and on none for a project alone", () => {
        const some = data(info("b1", "ws-docs", "Romane"), info("b2", "ws-shop", "Manon"));
        const found = visibleAgents(mentionAgentsOf(some, [Docs, Shop], ""), "man");
        expect(named(found)).toEqual(["Romane", "Manon"]);
        expect(namedFirst(found, "man")).toBe(1);
        expect(namedFirst(found, "")).toBe(-1);
        expect(namedFirst(visibleAgents(agents(), "shop"), "shop")).toBe(-1);
    });

    it("reads as a place in the project with a dot or a slash", () => {
        expect(["src/", "app.ts", "."].map(readsAsPath)).toEqual([true, true, true]);
        expect(["", "zoe", "app"].map(readsAsPath)).toEqual([false, false, false]);
    });
});

describe("an agent a message names already", () => {
    const zoe = agents().find((agent) => agent.name === "Zoé");
    const held: HeldMention = { mark: "x", agent: zoe };
    const now = (...infos: AgentStateInfo[]) => ({
        known: true,
        agents: mentionAgentsOf(data(...infos), [Docs, Shop, Lab], "b-jules"),
    });

    it("is followed through a change of name, and called by the name it has now", () => {
        const mention = mentionNow(held, now(info("b-zoe", "ws-shop", "Lina", { state: "done" })));
        expect(mention).toMatchObject({ mark: "x", fate: "here", agent: { name: "Lina", state: "done" } });
        expect(mentionWords(mention.agent)).toBe("@Lina");
    });

    it("is itself when its session was started again under its name", () => {
        expect(mentionNow(held, now(info("b-zoe", "ws-shop", "Zoé", { started: 900 }))).fate).toBe("here");
    });

    it("left when its terminal runs nothing, another agent, or another tool", () => {
        for (const present of [
            now(),
            now(info("b-zoe", "ws-shop", "Lina", { started: 900 })),
            now(info("b-zoe", "ws-shop", "Lina", { agent: "codex" })),
        ]) {
            expect(mentionNow(held, present)).toMatchObject({ fate: "gone", agent: { name: "Zoé" } });
        }
    });

    it("left, and its name is another's now", () => {
        expect(mentionNow(held, now(info("b-new", "ws-docs", "zoé"))).fate).toBe("taken");
    });

    it("shares its name with an agent the list does not show: the name alone would not say which", () => {
        const itself = info("b-zoe", "ws-shop", "Zoé");
        expect(mentionNow(held, now(itself, info("b-far", "ws-lab", "ZOÉ"))).fate).toBe("shared");
        // An accent makes another name, which MoltenTerm tells apart too.
        expect(mentionNow(held, now(itself, info("b-far", "ws-lab", "Zoe"))).fate).toBe("here");
    });

    it("is what it was while the window does not know who runs yet", () => {
        expect(mentionNow(held, { known: false, agents: [] })).toEqual({ ...held, fate: "here" });
    });
});

describe("the mark an agent is given", () => {
    const some = (n: number): MentionAgent => ({ ...agents()[0], blockid: `b${n}`, name: "Lou", started: n });

    it("is its own at a width, and never another agent's", () => {
        const held: HeldMention[] = [];
        const marks = Array.from({ length: AgentMarkSlots * 2 }, (_, n) => {
            const mark = markForAgent(held, some(n + 1), 40);
            held.push({ mark, agent: some(n + 1) });
            return mark;
        });
        expect(marks.every(isAgentMark)).toBe(true);
        expect(new Set(marks).size).toBe(marks.length);
        // Named again, it has the mark it has.
        expect(markForAgent(held, some(1), 40)).toBe(marks[0]);
        expect(markForAgent(held, some(AgentMarkSlots + 1), 40)).toBe(marks[AgentMarkSlots]);
    });

    it("is wider for a longer name when nothing can measure it", () => {
        const longer = markForAgent([], { ...some(1), name: "Maximilienne" }, 0);
        expect(longer.codePointAt(0)).toBeGreaterThan(markForAgent([], some(1), 0).codePointAt(0));
    });

    it("is none when every mark is another agent's: the name is then a word", () => {
        const held = Array.from({ length: AgentMarkWidths * AgentMarkSlots }, (_, n) => n + 1).reduce(
            (all: HeldMention[], n) => [...all, { mark: markForAgent(all, some(n), 0), agent: some(n) }],
            []
        );
        expect(held.some((mention) => mention.mark === "")).toBe(true);
        expect(markForAgent(held, some(9999), 200)).toBe("");
    });
});
