// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The word of the draft a list completes, and what a choice writes (FR-CONV-003, AC-9, #3070). Pure functions over invented
// text, so these tests hold no window and no clock.

import { describe, expect, it } from "vitest";
import { markOf } from "./composer-marks";
import {
    matchedPart,
    replacementOf,
    serverQueryOf,
    startIndexOf,
    tokenAt,
    visibleAdds,
    visibleCommands,
    visibleFiles,
} from "./composer-picker";
import type { MentionFile, SlashCommandInfo } from "./composer-types";

describe("tokenAt: the word the writer is completing", () => {
    it("opens a command list for a slash that starts the draft, as long as the caret is in its first word", () => {
        expect(tokenAt("/", 1)).toEqual({ kind: "slash", from: 0, to: 1, query: "" });
        expect(tokenAt("/rev", 4)).toEqual({ kind: "slash", from: 0, to: 4, query: "rev" });
        expect(tokenAt("/review 12", 3)).toEqual({ kind: "slash", from: 0, to: 7, query: "re" });
    });

    it("completes nothing once the caret leaves the word, or before its slash", () => {
        expect(tokenAt("/review 12", 9)).toBeNull();
        expect(tokenAt("/review", 0)).toBeNull();
    });

    it("reads a slash inside a message, for what it adds, but never in a path", () => {
        expect(tokenAt("see /im", 7)).toEqual({ kind: "slash", from: 4, to: 7, query: "im" });
        expect(tokenAt("see /usr/bin", 12)).toBeNull();
        expect(tokenAt("see src/app", 11)).toBeNull();
    });

    it("ends a word at the mark of an image, on both sides", () => {
        const mark = markOf(7);
        expect(tokenAt(`${mark}@src`, 6)).toEqual({ kind: "files", from: 2, to: 6, query: "src" });
        expect(tokenAt(`@src${mark}`, 4)).toEqual({ kind: "files", from: 0, to: 4, query: "src" });
        expect(tokenAt(`@src${mark}`, 6)).toBeNull();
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

// What the interface calls the two things a slash adds, invented here in the words of a reader.
const Words: Record<string, string> = {
    "conversation.composer.addImage": "Une image",
    "conversation.composer.addImageHint": "ou la coller",
    "conversation.composer.addCapture": "Page capturée",
    "conversation.composer.addCaptureHint": "l'image de la page ouverte",
};
const words = (key: string) => Words[key];

describe("visibleAdds: what a slash adds to the message", () => {
    it("offers the image and the page, in the interface's words, and keeps those whose name holds what is typed", () => {
        expect(visibleAdds("", words).map((e) => [e.add, e.label])).toEqual([
            ["image", "Une image"],
            ["page", "Page capturée"],
        ]);
        expect(visibleAdds("ima", words).map((e) => e.add)).toEqual(["image"]);
        expect(visibleAdds("zzz", words)).toEqual([]);
    });

    it("finds a name without its accents or its capitals", () => {
        expect(visibleAdds("CAPTUREE", words).map((e) => e.add)).toEqual(["page"]);
        expect(visibleAdds("capturée", words).map((e) => e.add)).toEqual(["page"]);
    });
});

describe("matchedPart: the letters a row shows as found", () => {
    it("is where the typed word stands in the name, in the name's own letters", () => {
        expect(matchedPart("/review", "rev")).toEqual(["/", "rev", "iew"]);
        expect(matchedPart("Page capturée", "turee")).toEqual(["Page cap", "turée", ""]);
    });

    it("is nothing when the word was found elsewhere, or when nothing is typed", () => {
        expect(matchedPart("/deploy", "ship")).toEqual(["/deploy", "", ""]);
        expect(matchedPart("/deploy", "")).toEqual(["/deploy", "", ""]);
    });
});

describe("startIndexOf: the row a list opens on", () => {
    const image = { add: "image" as const, label: "An image", hint: "" };
    const imagine: SlashCommandInfo = { name: "/imagine", source: "command" };

    it("is the first command whose name starts with the typed word, else the first row", () => {
        expect(startIndexOf([image, imagine], "im")).toBe(1);
        expect(startIndexOf([image, imagine], "")).toBe(0);
        expect(startIndexOf([image, imagine], "image")).toBe(0);
        expect(startIndexOf([], "im")).toBe(0);
        expect(startIndexOf([{ path: "src/app.ts" }], "src")).toBe(0);
    });
});

describe("replacementOf: what a choice writes", () => {
    // The text once the word is replaced, and where the caret stands then.
    const chosen = (text: string, caret: number, choice: string) => {
        const { from } = tokenAt(text, caret);
        const next = replacementOf(text, from, choice);
        return { text: text.slice(0, from) + next.text + text.slice(next.to), caret: from + next.text.length };
    };

    it("replaces the word with the choice and a space, and puts the caret after them", () => {
        expect(chosen("look at @sr and more", 11, "@src/app.ts")).toEqual({
            text: "look at @src/app.ts and more",
            caret: 20,
        });
    });

    it("adds a space when the word ends the draft, so that a mention never ends a message", () => {
        expect(chosen("see @sr", 7, "@src/app.ts")).toEqual({ text: "see @src/app.ts ", caret: 16 });
    });

    it("never doubles a space that is there already, and keeps a new line that follows", () => {
        expect(chosen("see @sr tomorrow", 7, "@src/app.ts").text).toBe("see @src/app.ts tomorrow");
        expect(chosen("see @sr\ntomorrow", 7, "@src/app.ts").text).toBe("see @src/app.ts\ntomorrow");
    });

    it("completes a command with the space the arguments start after", () => {
        expect(chosen("/de", 3, "/deploy")).toEqual({ text: "/deploy ", caret: 8 });
    });

    it("never writes over the mark of an image that touches the word", () => {
        const mark = markOf(3);
        expect(chosen(`see @sr${mark}`, 7, "@src/app.ts").text).toBe(`see @src/app.ts ${mark}`);
    });
});
