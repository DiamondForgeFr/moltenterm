// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The word of the draft a list completes, and what a choice writes (FR-CONV-003, AC-9, #3070). Pure functions over invented
// text, so these tests hold no window and no clock.

import { describe, expect, it } from "vitest";
import {
    completeToken,
    serverQueryOf,
    tokenAt,
    visibleCommands,
    visibleFiles,
    withMentionSign,
} from "./composer-picker";
import type { MentionFile, SlashCommandInfo } from "./composer-types";

describe("tokenAt: the word the writer is completing", () => {
    it("opens a command list for a slash that starts the draft, as long as the caret is in its first word", () => {
        expect(tokenAt("/", 1)).toEqual({ kind: "slash", from: 0, to: 1, query: "" });
        expect(tokenAt("/rev", 4)).toEqual({ kind: "slash", from: 0, to: 4, query: "rev" });
        expect(tokenAt("/review 12", 3)).toEqual({ kind: "slash", from: 0, to: 7, query: "re" });
    });

    it("completes no command once the caret leaves the first word, or when the slash does not start the draft", () => {
        expect(tokenAt("/review 12", 9)).toBeNull();
        expect(tokenAt("please /review", 14)).toBeNull();
        expect(tokenAt("/review", 0)).toBeNull();
    });

    it("opens a file list for an @ at the start of a word", () => {
        expect(tokenAt("@", 1)).toEqual({ kind: "files", from: 0, to: 1, query: "" });
        expect(tokenAt("look at @src/ap", 15)).toEqual({ kind: "files", from: 8, to: 15, query: "src/ap" });
        expect(tokenAt("look at\n@docs", 13)).toEqual({ kind: "files", from: 8, to: 13, query: "docs" });
    });

    it("is not fooled by an @ inside a word: an address is no mention", () => {
        expect(tokenAt("mail me@example.test", 20)).toBeNull();
        expect(tokenAt("@a@b", 4)).toBeNull();
    });

    it("completes the word the caret is in, from its start to the caret", () => {
        expect(tokenAt("see @src/app and more", 10)).toEqual({ kind: "files", from: 4, to: 12, query: "src/a" });
    });

    it("completes nothing before the sign, after a space or with a caret out of the text", () => {
        expect(tokenAt("see @src", 4)).toBeNull();
        expect(tokenAt("see @src ", 9)).toBeNull();
        expect(tokenAt("see", 9)).toBeNull();
        expect(tokenAt("see", -1)).toBeNull();
        expect(tokenAt(null, 0)).toBeNull();
    });

    it("lets a slash command's own word hold an @ of a file after it", () => {
        expect(tokenAt("/review @src/a", 14)?.kind).toBe("files");
    });
});

describe("serverQueryOf: what wavesrv is asked", () => {
    it("is the last part of the typed path, the one the file panel's search matches", () => {
        expect(serverQueryOf("")).toBe("");
        expect(serverQueryOf("app")).toBe("app");
        expect(serverQueryOf("src/app")).toBe("app");
        expect(serverQueryOf("src/lib/util.ts")).toBe("util.ts");
    });

    it("is empty after a slash, and never holds a character a search reads as a pattern", () => {
        expect(serverQueryOf("src/")).toBe("");
        expect(serverQueryOf("a*b")).toBe("ab");
        expect(serverQueryOf("[x]?")).toBe("x");
        expect(serverQueryOf("a\\b")).toBe("ab");
    });
});

describe("visibleFiles and visibleCommands", () => {
    const files: MentionFile[] = [
        { path: "docs/readme.md" },
        { path: "src/app.ts" },
        { path: "src/", isdir: true },
        { path: "src/lib/app-util.ts" },
    ];
    const commands: SlashCommandInfo[] = [
        { name: "/clear", source: "builtin" },
        { name: "/deploy", source: "command", description: "Ship the build" },
        { name: "/design:critique", source: "skill", plugin: "design", description: "Critique a design" },
    ];

    it("keeps every file for an empty query, and the ones whose path holds the typed path otherwise", () => {
        expect(visibleFiles(files, "")).toHaveLength(4);
        expect(visibleFiles(files, "src/ap").map((f) => f.path)).toEqual(["src/app.ts"]);
        expect(visibleFiles(files, "APP").map((f) => f.path)).toEqual(["src/app.ts", "src/lib/app-util.ts"]);
        expect(visibleFiles(files, "nothing")).toEqual([]);
    });

    it("puts the files that start with the query first", () => {
        expect(visibleFiles(files, "src/").map((f) => f.path)).toEqual(["src/app.ts", "src/", "src/lib/app-util.ts"]);
    });

    it("ignores the characters of a pattern in what is typed", () => {
        expect(visibleFiles(files, "sr*c/a?p").map((f) => f.path)).toEqual(["src/app.ts"]);
    });

    it("keeps the commands whose name starts with the typed word first, then those that hold it or whose description does", () => {
        expect(visibleCommands(commands, "").map((c) => c.name)).toEqual(["/clear", "/deploy", "/design:critique"]);
        expect(visibleCommands(commands, "de").map((c) => c.name)).toEqual(["/deploy", "/design:critique"]);
        expect(visibleCommands(commands, "ship").map((c) => c.name)).toEqual(["/deploy"]);
        expect(visibleCommands(commands, "ITIQ").map((c) => c.name)).toEqual(["/design:critique"]);
        expect(visibleCommands(commands, "zzz")).toEqual([]);
    });
});

describe("completeToken: what a choice writes", () => {
    it("replaces the word with the choice and a space, and puts the caret after them", () => {
        const text = "look at @sr and more";
        const token = tokenAt(text, 11);
        expect(completeToken(text, token, "@src/app.ts")).toEqual({ text: "look at @src/app.ts and more", caret: 20 });
    });

    it("adds a space when the word ends the draft, so that a mention never ends a message", () => {
        const token = tokenAt("see @sr", 7);
        expect(completeToken("see @sr", token, "@src/app.ts")).toEqual({ text: "see @src/app.ts ", caret: 16 });
    });

    it("never doubles a space that is there already", () => {
        const text = "see @sr tomorrow";
        expect(completeToken(text, tokenAt(text, 7), "@src/app.ts").text).toBe("see @src/app.ts tomorrow");
    });

    it("completes a command with the space the arguments start after", () => {
        expect(completeToken("/de", tokenAt("/de", 3), "/deploy")).toEqual({ text: "/deploy ", caret: 8 });
    });
});

describe("withMentionSign: the menu's Project file", () => {
    it("appends an @ to an empty draft", () => {
        expect(withMentionSign("")).toEqual({
            text: "@",
            token: { kind: "files", from: 0, to: 1, query: "" },
        });
    });

    it("keeps what is written and puts a space before the @ when there is none, so that it starts a word", () => {
        expect(withMentionSign("look at").text).toBe("look at @");
        expect(withMentionSign("look at ").text).toBe("look at @");
        expect(withMentionSign("look at\n").text).toBe("look at\n@");
        const done = withMentionSign("look at");
        expect(tokenAt(done.text, done.text.length)).toEqual(done.token);
    });
});
