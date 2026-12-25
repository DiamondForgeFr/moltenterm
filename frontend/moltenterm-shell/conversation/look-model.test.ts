// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Which look a terminal is given and what it shows while the conversation cannot (FR-CONV-001, #3068), from its inputs:
// pure, no window. The Terminal is the default, the conversation is never shown on a guess, and a reason is always in
// words.

import { describe, expect, it } from "vitest";
import { matrixWith } from "../agent-info/agent-features-fixture";
import type { AgentFeatures } from "../agent-info/agent-features-model";
import {
    Availability,
    EmptyRecord,
    LookInputs,
    LookRecord,
    availabilityReason,
    lookState,
    mayBecomeAvailable,
    readLook,
    readsConversation,
    refusalOf,
    runKey,
    wantedLook,
    writesConversation,
} from "./look-model";

const available: Availability = { blockid: "b1", status: "available" };
const searching: Availability = {
    blockid: "b1",
    status: "searching",
    message: "MoltenTerm has not found this agent's session yet.",
    messagetext: { code: "conversation.searching" },
    choose: true,
};

function inputs(extra: Partial<LookInputs> = {}): LookInputs {
    return {
        preview: true,
        agent: "claude",
        remote: false,
        wanted: "terminal",
        availability: available,
        refusal: null,
        ...extra,
    };
}

describe("the look a terminal is given", () => {
    it("is the Terminal unless the developer chose otherwise or the agent opens as a conversation", () => {
        expect(wantedLook(undefined, "claude", undefined)).toBe("terminal");
        expect(wantedLook(null, "claude", [])).toBe("terminal");
        expect(wantedLook(undefined, "claude", ["codex"])).toBe("terminal");
        expect(wantedLook(undefined, "claude", ["claude"])).toBe("conversation");
        expect(wantedLook(undefined, "", ["claude"])).toBe("terminal");
    });

    it("keeps what the developer chose over the agent's default, in both directions", () => {
        expect(wantedLook("terminal", "claude", ["claude"])).toBe("terminal");
        expect(wantedLook("conversation", "claude", [])).toBe("conversation");
    });

    it("ignores a value of the terminal's meta that is not a look", () => {
        expect(readLook("table")).toBeNull();
        expect(readLook(3)).toBeNull();
        expect(wantedLook("table", "claude", ["claude"])).toBe("conversation");
        expect(wantedLook({}, "claude", undefined)).toBe("terminal");
    });

    it("reads only the agents whose session MoltenTerm reads, as the compatibility matrix says it", () => {
        expect(readsConversation("claude")).toBe(true);
        expect(readsConversation("codex")).toBe(true);
        expect(readsConversation("kimi")).toBe(false);
        expect(readsConversation("gemini")).toBe(false);
        expect(readsConversation("")).toBe(false);
        expect(readsConversation(null)).toBe(false);
    });

    // FR-CONV-004, AC-3: the view holds no agent's name. An agent whose adapter reads its session has the cell, and nothing else of
    // the view changes: its switch, its field and its look follow.
    it("follows the matrix's cell for an agent the view has never heard of", () => {
        const row = (level: "adapted" | "none"): AgentFeatures => ({
            id: "newagent",
            name: "New Agent",
            adapter: true,
            features: {
                conversation: { level, ...(level === "none" ? { reason: "agentspecific" as const } : {}) },
                conversationwrite: { level: "none", reason: "agentspecific" },
            },
        });
        const reads = matrixWith(row("adapted"));
        const doesNot = matrixWith(row("none"));
        expect(readsConversation("newagent", reads)).toBe(true);
        expect(readsConversation("newagent", doesNot)).toBe(false);
        expect(readsConversation("newagent")).toBe(false);
        expect(lookState(inputs({ agent: "newagent", wanted: "conversation", matrix: reads }))).toMatchObject({
            shown: true,
            displayed: "conversation",
        });
        expect(lookState(inputs({ agent: "newagent", wanted: "conversation", matrix: doesNot })).shown).toBe(false);
        expect(writesConversation("newagent", reads)).toBe(false);
    });

    it("writes only where the matrix says the field may type into the terminal", () => {
        expect(writesConversation("claude")).toBe(true);
        expect(writesConversation("codex")).toBe(false);
        expect(writesConversation("kimi")).toBe(false);
        expect(writesConversation("")).toBe(false);
        expect(writesConversation(null)).toBe(false);
    });
});

describe("what identifies an agent's run", () => {
    it("changes with the agent, its start and its hook, and is empty with no agent", () => {
        expect(runKey(null)).toBe("");
        expect(runKey({})).toBe("");
        const base = runKey({ agent: "claude", started: 10, hooked: false });
        expect(runKey({ agent: "claude", started: 11, hooked: false })).not.toBe(base);
        expect(runKey({ agent: "claude", started: 10, hooked: true })).not.toBe(base);
        expect(runKey({ agent: "codex", started: 10, hooked: false })).not.toBe(base);
        expect(runKey({ agent: "claude", started: 10, hooked: false })).toBe(base);
    });
});

describe("the switch and what is in front", () => {
    it("shows the Terminal, and no switch, while the preview is off", () => {
        const state = lookState(inputs({ preview: false, wanted: "conversation" }));
        expect(state).toMatchObject({ shown: false, displayed: "terminal", banner: null });
    });

    it("shows no switch for an agent whose session is not read, nor for a terminal that runs none", () => {
        expect(lookState(inputs({ agent: "kimi", wanted: "conversation" })).shown).toBe(false);
        expect(lookState(inputs({ agent: "", wanted: "conversation" })).shown).toBe(false);
        expect(lookState(inputs({ agent: "kimi", wanted: "conversation" })).displayed).toBe("terminal");
    });

    it("shows the same switch for an agent whose session is read, whichever it is", () => {
        const claude = lookState(inputs({ agent: "claude", wanted: "conversation" }));
        const codex = lookState(inputs({ agent: "codex", wanted: "conversation" }));
        expect(codex).toEqual(claude);
        expect(codex).toMatchObject({ shown: true, displayed: "conversation", conversationEnabled: true });
    });

    it("hides the switch when wavesrv says there is no agent or another agent", () => {
        for (const status of ["noagent", "agent"] as const) {
            const state = lookState(inputs({ wanted: "conversation", availability: { blockid: "b1", status } }));
            expect(state, status).toMatchObject({ shown: false, displayed: "terminal", banner: null });
        }
    });

    it("puts the conversation in front only when it is wanted and the session is the one wavesrv reads", () => {
        expect(lookState(inputs({ wanted: "terminal" }))).toMatchObject({
            shown: true,
            displayed: "terminal",
            banner: null,
        });
        expect(lookState(inputs({ wanted: "conversation" }))).toMatchObject({
            shown: true,
            wanted: "conversation",
            displayed: "conversation",
            banner: null,
            conversationEnabled: true,
        });
    });

    it("keeps the terminal in front, with the reason in words, while the session is not found", () => {
        const state = lookState(inputs({ wanted: "conversation", availability: searching }));
        expect(state.displayed).toBe("terminal");
        expect(state.wanted).toBe("conversation");
        expect(state.banner).toMatchObject({ message: searching.message, choose: true, retry: true });
        expect(state.reason).toBe(state.banner);
    });

    it("never shows the conversation before wavesrv has answered, and says nothing yet", () => {
        const state = lookState(inputs({ wanted: "conversation", availability: null }));
        expect(state).toMatchObject({ shown: true, displayed: "terminal", banner: null });
    });

    it("shows no banner when the terminal is the look that was asked for", () => {
        const state = lookState(inputs({ wanted: "terminal", availability: searching }));
        expect(state.banner).toBeNull();
        expect(state.reason).not.toBeNull();
    });

    it("keeps the terminal in front for a remote terminal, with its reason and without a way to try again", () => {
        const state = lookState(inputs({ remote: true, wanted: "conversation" }));
        expect(state.displayed).toBe("terminal");
        expect(state.conversationEnabled).toBe(false);
        expect(state.banner).toMatchObject({
            choose: false,
            retry: false,
            messagetext: { code: "conversation.remote" },
        });
    });

    it("puts wavesrv's reason before the view's own refusal, which cannot offer to choose the session", () => {
        const refusal = refusalOf("Claude Code 9.9 writes a session MoltenTerm cannot read.");
        const withBoth = lookState(inputs({ wanted: "conversation", availability: searching, refusal }));
        expect(withBoth.banner.choose).toBe(true);
        const refusedOnly = lookState(inputs({ wanted: "conversation", refusal }));
        expect(refusedOnly).toMatchObject({ displayed: "terminal" });
        expect(refusedOnly.banner).toMatchObject({ message: refusal.message, choose: false, retry: true });
    });
});

describe("the reason wavesrv gives", () => {
    it("is none for an available session, and carries the way out for the others", () => {
        expect(availabilityReason(available)).toBeNull();
        expect(availabilityReason(null)).toBeNull();
        expect(availabilityReason(searching)).toMatchObject({ choose: true, retry: true });
        expect(availabilityReason({ blockid: "b1", status: "gone", message: "gone" })).toMatchObject({
            choose: false,
            message: "gone",
        });
    });
});

describe("when wavesrv's word can change without the run changing", () => {
    const record = (extra: Partial<LookRecord>): LookRecord => ({ ...EmptyRecord, key: "claude|1|1", ...extra });

    it("is so while the session is searched for, guessed, gone or the window could not ask", () => {
        for (const status of ["searching", "guessed", "gone", "error"] as const) {
            expect(mayBecomeAvailable(record({ availability: { blockid: "b1", status } })), status).toBe(true);
        }
    });

    it("is so after the view refused the session", () => {
        expect(mayBecomeAvailable(record({ availability: available, refusal: refusalOf("x") }))).toBe(true);
    });

    it("is not so after a refusal that only the view can see: a format it cannot read does not change by itself", () => {
        const unreadable = refusalOf("Claude Code 9.9 writes a session MoltenTerm cannot read.", {
            code: "conversation.unsupported",
        });
        expect(unreadable.unseen).toBe(true);
        expect(refusalOf("x", { code: "conversation.searching" }).unseen).toBe(false);
        expect(mayBecomeAvailable(record({ availability: available, refusal: unreadable }))).toBe(false);
    });

    it("is not so for an available session, a terminal without an agent or one that is remote or not asked yet", () => {
        for (const status of ["available", "noagent", "agent", "remote"] as const) {
            expect(mayBecomeAvailable(record({ availability: { blockid: "b1", status } })), status).toBe(false);
        }
        expect(mayBecomeAvailable(EmptyRecord)).toBe(false);
    });
});
