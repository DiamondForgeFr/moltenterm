// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What a copy puts on the clipboard (FR-CONV-002, #3069, AC-11): the text itself, with no mark of a diff, and no hidden
// character that would make the developer paste what they did not read.

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
    answerText,
    commandOf,
    copyText,
    diffLines,
    isHiddenCodePoint,
    lineSaysCommand,
    newCodeOf,
    ShortCommandChars,
} from "./conversation-copy";

describe("copying text", () => {
    it("is the text itself", () => {
        expect(copyText("go test ./...\necho done")).toEqual({ text: "go test ./...\necho done", hidden: 0 });
        expect(copyText("")).toEqual({ text: "", hidden: 0 });
        expect(copyText(undefined)).toEqual({ text: "", hidden: 0 });
    });

    it("shows every hidden character as a mark, and says how many", () => {
        expect(copyText("report\u202Efdp.exe")).toEqual({ text: "report<U+202E>fdp.exe", hidden: 1 });
        expect(copyText("a\u200Bb\u200Dc\u00ADd\uFEFF").text).toBe("a<U+200B>b<U+200D>c<U+00AD>d<U+FEFF>");
        expect(copyText("a\u2066b\u2069").hidden).toBe(2);
        expect(copyText("a\u3164b\u115F\u{E0041}\r\u001B\u0085c").text).toBe(
            "a<U+3164>b<U+115F><U+E0041><U+000D><U+001B><U+0085>c"
        );
        expect(copyText("a\tb\nc")).toEqual({ text: "a\tb\nc", hidden: 0 });
        expect(copyText("a\u2028b\u2029c").text).toBe("a<U+2028>b<U+2029>c");
    });

    it("leaves the line ends of a Windows file, and marks a carriage return alone", () => {
        expect(copyText("a\r\nb\r\n")).toEqual({ text: "a\r\nb\r\n", hidden: 0 });
        expect(copyText("a\r\r\nb\r")).toEqual({ text: "a<U+000D>\r\nb<U+000D>", hidden: 2 });
    });

    it("keeps the joiner of an emoji sequence, which is part of the emoji", () => {
        const family = "\u{1F468}\u200D\u{1F469}\u200D\u{1F467}";
        expect(copyText(family)).toEqual({ text: family, hidden: 0 });
        expect(copyText("a\u200Db").hidden).toBe(1);
        expect(copyText("\u{1F468}\u200Db").hidden).toBe(1);
    });

    it("marks a variation selector, but the one that says how an emoji is drawn", () => {
        expect(copyText("a\uFE0Fb\u{E0100} 1\uFE0F2").text).toBe("a<U+FE0F>b<U+E0100> 1<U+FE0F>2");
        const drawn = "\u26A0\uFE0F \u00A9\uFE0F 1\uFE0F\u20E3 \u260E\uFE0E \u2764\uFE0F\u200D\u{1F525}";
        expect(copyText(drawn)).toEqual({ text: drawn, hidden: 0 });
        expect(copyText("\u26A0\uFE0F\uFE0F").hidden).toBe(1);
    });

    it("marks every character Unicode says to ignore where a font draws nothing for it", () => {
        const missed: string[] = [];
        for (let cp = 0; cp <= 0x10ffff; cp++) {
            if (/\p{Default_Ignorable_Code_Point}/u.test(String.fromCodePoint(cp)) && !isHiddenCodePoint(cp)) {
                missed.push(`U+${cp.toString(16)}`);
            }
        }
        expect(missed).toEqual([]);
    });

    it("marks the blanks that are no space, and leaves the spaces an ordinary text is written with", () => {
        expect(copyText("a\u2800b\uFFFCc\u{1D159}d\u{13441}e\u{16FE4}f").text).toBe(
            "a<U+2800>b<U+FFFC>c<U+1D159>d<U+13441>e<U+16FE4>f"
        );
        const written = "\u2801\u28FF a\u00A0: b\u202F! \u3000";
        expect(copyText(written)).toEqual({ text: written, hidden: 0 });
    });

    it("counts the marks wavesrv already made of a command's hidden characters", () => {
        expect(copyText("rm report<U+202E>fdp", true)).toEqual({ text: "rm report<U+202E>fdp", hidden: 1 });
        expect(copyText("rm report<U+202E>fdp").hidden).toBe(0);
    });

    // The one set of hidden characters: wavesrv's (pkg/molten/termtext/termtext.go) and this one are the same, so the
    // text that went through one is untouched by the other.
    it("hides the same characters as wavesrv does", () => {
        const source = readFileSync(new URL("../../../pkg/molten/termtext/termtext.go", import.meta.url), "utf8");
        const body = /func isHiddenRune\(r rune\) bool \{([\s\S]*?)\n\}/.exec(source)?.[1] ?? "";
        const ranges: [number, number][] = [];
        for (const m of body.matchAll(/r >= 0x([0-9a-f]+) && r <= 0x([0-9a-f]+)/g)) {
            ranges.push([parseInt(m[1], 16), parseInt(m[2], 16)]);
        }
        const singles = [...body.matchAll(/r == 0x([0-9a-f]+)/g)].map((m) => parseInt(m[1], 16));
        expect(ranges.length).toBeGreaterThan(3);
        expect(singles.length).toBeGreaterThan(2);
        const goHides = (cp: number) => singles.includes(cp) || ranges.some(([lo, hi]) => cp >= lo && cp <= hi);
        // Every character wavesrv hides, and the ones on each side of every one of its ranges.
        const probes = new Set<number>();
        for (const [lo, hi] of ranges) {
            for (let cp = lo - 1; cp <= hi + 1; cp++) {
                probes.add(cp);
            }
        }
        for (const cp of singles) {
            probes.add(cp - 1);
            probes.add(cp);
            probes.add(cp + 1);
        }
        const wrong = [...probes].filter((cp) => isHiddenCodePoint(cp) !== goHides(cp));
        expect(wrong.map((cp) => `U+${cp.toString(16)}`)).toEqual([]);
    });
});

describe("copying the new code of a diff", () => {
    const diff =
        "@@ -1,3 +1,4 @@\n package main\n-func greet() {}\n+func hello() {}\n+\n var x = 1\n\\ No newline at end of file\n";

    it("is the lines as they stand after the change, with no mark of the diff", () => {
        expect(newCodeOf(diff)).toBe("package main\nfunc hello() {}\n\nvar x = 1");
        expect(newCodeOf(diff)).not.toMatch(/^[+-]/m);
        expect(newCodeOf(diff)).not.toContain("@@");
        expect(newCodeOf("")).toBe("");
    });

    it("keeps a line that itself starts with a plus or a minus", () => {
        expect(newCodeOf("@@ -1 +1 @@\n-a\n++b\n+--c\n")).toBe("+b\n--c");
    });

    it("reads the lines of a diff for the drawing", () => {
        expect(diffLines(diff).map((l) => l.kind)).toEqual(["hunk", "ctx", "del", "add", "add", "ctx", "note"]);
        expect(diffLines("@@ -1 +1 @@\n+x\n")).toHaveLength(2);
    });
});

describe("copying a command", () => {
    it("is the command of the call, whole", () => {
        const call = {
            name: "Bash",
            family: "command" as const,
            input: '{"command":"go test ./...\\necho done","description":"Run"}',
        };
        expect(commandOf(call)).toEqual({ text: "go test ./...\necho done", cut: false });
    });

    it("is read from a call whose input was cut, and says so", () => {
        const call = {
            name: "Bash",
            family: "command" as const,
            input: '{"command":"echo \\"a\\" && printf \\u00e9\\u00',
            inputcut: true,
        };
        expect(commandOf(call)).toEqual({ text: 'echo "a" && printf é', cut: true });
    });

    it("falls back to the target of a call with no command in its input", () => {
        expect(commandOf({ name: "Bash", family: "command", target: "ls", input: "{}" })).toEqual({
            text: "ls",
            cut: false,
        });
        expect(commandOf(undefined)).toEqual({ text: "", cut: false });
    });
});

describe("a command the line of its call says whole", () => {
    const call = (command: string, target: string, extra = {}) => ({
        name: "Bash",
        family: "command" as const,
        target,
        input: JSON.stringify({ command }),
        ...extra,
    });

    it("is one short line that the call's target already is", () => {
        const one = call("go test ./...", "go test ./...");
        expect(lineSaysCommand(one, commandOf(one))).toBe(true);
    });

    it("is not a command of several lines, a cut one, a long one, or one the target does not say", () => {
        const several = call("go test ./...\necho done", "go test ./...");
        expect(lineSaysCommand(several, commandOf(several))).toBe(false);
        const cut = call("go test ./...", "go test ./...", { inputcut: true, input: '{"command":"go test ./...' });
        expect(lineSaysCommand(cut, commandOf(cut))).toBe(false);
        const long = "echo " + "x".repeat(ShortCommandChars);
        const tall = call(long, long);
        expect(lineSaysCommand(tall, commandOf(tall))).toBe(false);
        const other = call("go test ./...", "Run the tests");
        expect(lineSaysCommand(other, commandOf(other))).toBe(false);
        const none = call("", "");
        expect(lineSaysCommand(none, commandOf(none))).toBe(false);
    });
});

describe("copying an answer", () => {
    it("is the agent's text, one blank line between its parts", () => {
        expect(answerText(["First.", "", "## Second\n\n- a"])).toBe("First.\n\n## Second\n\n- a");
        expect(answerText([])).toBe("");
    });
});
