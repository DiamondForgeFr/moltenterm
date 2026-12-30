// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What the Context block says of an agent (FR-LRN-009, #3041): a share where the agent gave a figure, the plain word that it
// did not tell, or was not asked, where it did not, and the state of each skill and server.

import { describe, expect, it } from "vitest";
import {
    contextRoom,
    filesContext,
    fullContext,
    server,
    silentContext,
    skill,
    totalContext,
    unsureContext,
    waitingContext,
} from "./companion-context-fixture";
import {
    ContextListLimit,
    contextRows,
    hasSwitch,
    onCount,
    orderedParts,
    partKey,
    partLine,
    shareOf,
    shownCount,
    switchedOn,
    untoldKey,
    type ContextView,
} from "./companion-context-model";

const kinds = (view: ContextView) => Object.fromEntries(contextRows(view).map((r) => [r.key, r.value.kind]));

describe("the room of each part", () => {
    it("is a share of the window, its bar drawn against the largest part", () => {
        const rows = contextRows(fullContext(1));
        expect(rows.map((r) => r.key)).toEqual(["conversation", "files", "instructions", "skills", "servers", "own"]);
        expect(rows[0].value).toEqual({ kind: "share", tokens: 34_000, share: 17, bar: 100 });
        expect(rows[2].value).toMatchObject({ kind: "share", share: 4 });
        expect(rows[5].value).toMatchObject({ kind: "share", share: 9 });
    });

    it("never gives the files a figure of their own: they are part of the conversation", () => {
        expect(kinds(fullContext(1)).files).toBe("inconversation");
        expect(kinds(totalContext()).files).toBe("untold");
    });

    it("is not asked yet for an agent that tells it on demand, and not told by one that never does", () => {
        const { files, ...unasked } = kinds(fullContext(0));
        expect(files).toBe("inconversation");
        expect(new Set(Object.values(unasked))).toEqual(new Set(["unmeasured"]));
        expect(new Set(Object.values(kinds(totalContext())))).toEqual(new Set(["untold"]));
        expect(new Set(Object.values(kinds(silentContext())))).toEqual(new Set(["untold"]));
    });

    it("has no share of a window whose size is unknown, and no bar when nothing was counted", () => {
        const room = { ...contextRoom(1), window: 0 };
        expect(shareOf(5000, room)).toBe(0);
        expect(shareOf(5000, null)).toBe(0);
        const empty = { ...room, conversation: 0, instructions: 0, skills: 0, servers: 0, own: 0 };
        const value = contextRows({ ...fullContext(1), room: empty })[0].value;
        expect(value).toEqual({ kind: "share", tokens: 0, share: 0, bar: 0 });
    });
});

describe("what the agent does not tell", () => {
    it("is one sentence, by what is missing", () => {
        expect(untoldKey(fullContext(1).tells)).toBe("");
        expect(untoldKey(fullContext(0).tells)).toBe("");
        expect(untoldKey(totalContext().tells)).toBe("files");
        expect(untoldKey(filesContext().tells)).toBe("total");
        expect(untoldKey(silentContext().tells)).toBe("all");
    });
});

describe("the skills and the servers", () => {
    it("are told apart by their plugin, and the used ones come first in the order they were given", () => {
        expect(partKey(skill("a", { plugin: "x" }))).not.toBe(partKey(skill("a")));
        expect(partKey(skill("a"))).not.toBe(partKey(server("a", [])));
        const parts = [skill("a"), skill("b", { used: true }), skill("c"), skill("d", { used: true })];
        expect(orderedParts(parts).map((p) => p.name)).toEqual(["b", "d", "a", "c"]);
        expect(orderedParts(undefined)).toEqual([]);
    });

    it("count the ones the running agent has, not the ones that will change", () => {
        expect(onCount(fullContext(1).skills)).toBe(3);
        expect(onCount(waitingContext(1).skills)).toBe(3);
        expect(onCount(undefined)).toBe(0);
        // One nobody can vouch for is not counted among those that are on.
        expect(onCount(fullContext(1).servers)).toBe(3);
        expect(onCount(unsureContext(1).servers)).toBe(2);
    });

    it("say the change that waits first, then why one is still on, why it has no switch, that it is off", () => {
        const view = fullContext(1);
        expect(partLine(view, skill("a", { wantoff: true, waiting: true }))).toEqual({ kind: "goesoff" });
        expect(partLine(view, skill("a", { off: true, waiting: true }))).toEqual({ kind: "comeson" });
        const text = { code: "integration.reason.offmanaged" };
        expect(partLine(view, skill("a", { wantoff: true, kepton: "kept", keptontext: text }))).toEqual({
            kind: "kept",
            text,
            fallback: "kept",
        });
        expect(partLine(view, skill("a", { noswitch: "plugin", plugin: "x" }))).toEqual({
            kind: "noswitch",
            reason: "plugin",
        });
        expect(partLine(view, skill("a", { off: true, wantoff: true }))).toEqual({ kind: "off" });
        expect(partLine(view, skill("a", { description: "Does a" }))).toEqual({ kind: "description", text: "Does a" });
        expect(partLine(view, server("s", ["one", "two"]))).toEqual({ kind: "tools", used: 2, listed: 2 });
    });

    // The reason of the whole agent is said once under the lists, never on each row.
    it("keep a part's own words when the agent has no way to turn anything off", () => {
        const part = skill("a", { noswitch: "agent", description: "Does a" });
        expect(partLine(filesContext(), part)).toEqual({ kind: "description", text: "Does a" });
        expect(hasSwitch(filesContext(), part)).toBe(false);
    });

    it("have a switch only where the next start would apply it, on the developer's choice", () => {
        const view = fullContext(1);
        expect(hasSwitch(view, skill("a"))).toBe(true);
        expect(hasSwitch(view, skill("a", { noswitch: "plugin" }))).toBe(false);
        expect(hasSwitch(view, server("s", [], { noswitch: "unknown" }))).toBe(false);
        expect(hasSwitch(view, skill("a", { noswitch: "alias" }))).toBe(false);
        expect(hasSwitch({ ...view, noswitch: "launcher" }, skill("a"))).toBe(false);
        expect(switchedOn(skill("a", { wantoff: true, waiting: true }))).toBe(false);
        expect(switchedOn(skill("a", { off: true, waiting: true }))).toBe(true);
    });

    it("show a few rows of a long list, and never a line for one row more", () => {
        expect(shownCount(ContextListLimit, false)).toBe(ContextListLimit);
        expect(shownCount(ContextListLimit + 1, false)).toBe(ContextListLimit + 1);
        expect(shownCount(ContextListLimit + 2, false)).toBe(ContextListLimit);
        expect(shownCount(40, true)).toBe(40);
    });
});
