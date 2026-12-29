// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What the give dialog decides (FR-FILE-006 AC-13..17, TC-FILE-009): the text it shows under "What the agent receives" is
// the text wavesrv types, so both sides read the same cases (give-cases.json, which pkg/molten/filegive and
// pkg/molten/termupdate read too). Synthetic names and paths only. No clock.

import { describe, expect, it } from "vitest";
import type { AgentStateInfo } from "../agent-state-model";
import Golden from "./give-cases.json";
import {
    agentsKey,
    canReceive,
    cleanInstruction,
    composeMessage,
    DefaultMessageLimit,
    fileFolder,
    fileName,
    FilesHeading,
    giveAgentRows,
    isFolderPath,
    messageLength,
    NameTail,
    outcomeKind,
    outsideCount,
    sendableTexts,
    sendBlock,
    splitName,
    visibleMessage,
    visibleText,
    type GiveCheck,
} from "./give-model";

function agent(
    blockid: string,
    firstname: string,
    state: AgentStateInfo["state"] = "idle",
    extra = {}
): AgentStateInfo {
    return { blockid, firstname, agent: "claude", agentname: "Claude Code", state, version: 1, ...extra };
}

function check(partial: Partial<GiveCheck> = {}): GiveCheck {
    return {
        files: [
            { path: "/home/sam/atlas/docs/api-notes.md", text: "/home/sam/atlas/docs/api-notes.md", status: "ok" },
            { path: "/home/sam/atlas/docs/changelog.md", text: "/home/sam/atlas/docs/changelog.md", status: "ok" },
        ],
        agents: [],
        limit: DefaultMessageLimit,
        ...partial,
    };
}

describe("the message, as wavesrv builds it", () => {
    it("agrees with the golden file on the limit and the Files: line", () => {
        expect(Golden.limit).toBe(DefaultMessageLimit);
        expect(Golden.heading).toBe(FilesHeading);
    });

    for (const c of Golden.compose) {
        it(`golden: ${c.name}`, () => {
            expect(cleanInstruction(c.instruction)).toBe(c.cleaned);
            expect(composeMessage(c.instruction, c.texts)).toBe(c.message);
            if ("length" in c) {
                expect(messageLength(c.message)).toBe(c.length);
            }
        });
    }

    it("is the instruction as typed, the Files: line, then one path per line in the given order", () => {
        const texts = ["/home/sam/atlas/docs/b.md", "/home/sam/atlas/docs/a.md"];
        expect(composeMessage("Compare these", texts)).toBe(
            "Compare these\nFiles:\n/home/sam/atlas/docs/b.md\n/home/sam/atlas/docs/a.md"
        );
    });

    it("never carries a key: nothing a message holds is a control character but its own line breaks and tabs", () => {
        const hostile = "x\u001b[201~y\u0003z\r\u0000\u007f\u0085\ttail";
        const message = composeMessage(hostile, ["/a/b"]);
        // eslint-disable-next-line no-control-regex
        expect(message).not.toMatch(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/);
        expect(message).not.toContain("\r");
        expect(message).toContain("\ttail");
    });

    it("splits a line or paragraph separator inside the instruction into line feeds, like wavesrv", () => {
        expect(cleanInstruction("a\u2028b\u2029c")).toBe("a\nb\nc");
        expect(composeMessage("a\u2028b", ["/a/b"])).toBe("a\nb\nFiles:\n/a/b");
    });

    it("keeps a tab as text, and trims one at the edges like any other white space", () => {
        expect(cleanInstruction("a\tb")).toBe("a\tb");
        expect(cleanInstruction("\t a\tb \t")).toBe("a\tb");
    });
});

describe("what a name looks like in the dialog", () => {
    it("shows a control character as its picture, so a crafted name cannot pass for another", () => {
        expect(visibleText("notes\u001b[2K.md")).toBe("notes\u241b[2K.md");
        expect(visibleText("a\nb\tc")).toBe("a\u240ab\u2409c");
        expect(visibleText("a\u007fb")).toBe("a\u2421b");
    });

    it("shows what draws nothing or turns the text round as its code point", () => {
        expect(visibleText("invoice\u202efdp.exe")).toBe("invoice\u27e8U+202E\u27e9fdp.exe");
        expect(visibleText("a\u200bb\ufeffc\u0085d")).toBe(
            "a\u27e8U+200B\u27e9b\u27e8U+FEFF\u27e9c\u27e8U+0085\u27e9d"
        );
    });

    it("shows every character that draws nothing, as the code point, the astral ones included", () => {
        expect(visibleText("ta\u{e0067}g")).toBe("ta\u27e8U+E0067\u27e9g");
        expect(visibleText("v\u{e0100}")).toBe("v\u27e8U+E0100\u27e9");
        expect(visibleText("a\u3164b")).toBe("a\u27e8U+3164\u27e9b");
        expect(visibleText("co\u00adop")).toBe("co\u27e8U+00AD\u27e9op");
        expect(visibleText("a\u061cb")).toBe("a\u27e8U+061C\u27e9b");
        expect(visibleText("\ud83d\udc68\u200d\ud83d\udc69")).toBe("\ud83d\udc68\u27e8U+200D\u27e9\ud83d\udc69");
        expect(visibleText("a\u2028b\u2029c")).toBe("a\u27e8U+2028\u27e9b\u27e8U+2029\u27e9c");
    });

    describe("emoji", () => {
        const Wholes = [
            "\ud83d\udc68\u200d\ud83d\udc69\u200d\ud83d\udc67",
            "\u2764\ufe0f",
            "1\ufe0f\u20e3",
            "\ud83c\udff3\ufe0f\u200d\ud83c\udf08",
            "\ud83d\udc4d\ud83c\udffd",
            "\ud83c\uddeb\ud83c\uddf7",
        ];

        it("draws a grapheme that is a whole standard emoji as it is", () => {
            for (const emoji of Wholes) {
                expect(visibleText(`${emoji} notes.md`)).toBe(`${emoji} notes.md`);
                expect(visibleText(`report-${emoji}`)).toBe(`report-${emoji}`);
            }
        });

        it("tells every other joiner, selector or mark, next to an emoji or not", () => {
            const crafted = [
                "rep\u200dort.md",
                "report\ufe0f.md",
                "report\ufe00\ufe01\ufe02.md",
                "\u2764\ufe0f\ufe0f.md",
                "\ud83d\udc68\u200d.md",
                "\u200d\ud83d\udc68.md",
                "report\u202e\u2066dm.exe",
                "report\u{e0072}\u{e0075}\u{e006e}.md",
            ];
            for (const name of crafted) {
                expect(visibleText(name), name).toContain("\u27e8U+");
            }
            expect(visibleText("\u2764\ufe0f\ufe0f.md")).toBe("\u2764\u27e8U+FE0F\u27e9\u27e8U+FE0F\u27e9.md");
            expect(visibleText("rep\u200dort.md")).toBe("rep\u27e8U+200D\u27e9ort.md");
        });

        it("keeps telling the flag of a region, whose tag characters wavesrv leaves out", () => {
            const england = "\ud83c\udff4\u{e0067}\u{e0062}\u{e0065}\u{e006e}\u{e0067}\u{e007f}";
            const shown = visibleText(england);
            expect(shown).toContain("\u27e8U+E0067\u27e9");
            expect(shown).toContain("\u27e8U+E007F\u27e9");
        });

        it("tells the characters around an emoji, and draws the emoji", () => {
            expect(visibleText("a\u200bb \u2764\ufe0f \u202ec")).toBe(
                "a\u27e8U+200B\u27e9b \u2764\ufe0f \u27e8U+202E\u27e9c"
            );
        });

        it("keeps a whole emoji together when a long name is cut for a short line", () => {
            const family = "\ud83d\udc68\u200d\ud83d\udc69\u200d\ud83d\udc67";
            // The family is 5 characters: counted by characters, the last NameTail would start inside it.
            const name = `${"x".repeat(15)}${family}${"y".repeat(NameTail - 3)}`;
            const [head, tail] = splitName(name);
            expect(head + tail).toBe(name);
            expect(head).not.toContain("\u200d");
            expect(tail).toContain(family);
        });
    });

    for (const c of Golden.files) {
        if ("shown" in c) {
            it(`golden: ${c.name}`, () => {
                expect(visibleText(c.path)).toBe(c.shown);
            });
        }
    }

    it("leaves ordinary text as it is, accents and emoji included", () => {
        expect(visibleText("Éléonore – résumé 日本語 \ud83d\udc4d.md")).toBe(
            "Éléonore – résumé 日本語 \ud83d\udc4d.md"
        );
    });

    it("shows a message line by line: its own line breaks stay", () => {
        expect(visibleMessage("go\nFiles:\n/a/b\u202ec")).toBe("go\nFiles:\n/a/b\u27e8U+202E\u27e9c");
    });
});

describe("the files of the list", () => {
    it("names an entry by its last part, a folder listed with its separator included", () => {
        expect(fileName("/home/sam/atlas/docs/api-notes.md")).toBe("api-notes.md");
        expect(fileName("/home/sam/atlas/docs/")).toBe("docs");
        expect(fileName("/")).toBe("/");
        expect(isFolderPath("/home/sam/atlas/docs/")).toBe(true);
        expect(isFolderPath("/home/sam/atlas/docs/a.md")).toBe(false);
        expect(isFolderPath("/")).toBe(false);
    });

    it("cuts a long name in the middle: its end shows as well as its start", () => {
        expect(splitName("api-notes.md")).toEqual(["api-notes.md", ""]);
        expect(splitName("x".repeat(24))).toEqual(["x".repeat(24), ""]);
        const long = `${"quarterly-report-".repeat(3)}final-draft.docx`;
        const [head, tail] = splitName(long);
        expect(head + tail).toBe(long);
        expect(tail).toBe(long.slice(-12));
        expect(tail.endsWith(".docx")).toBe(true);
        const [emojiHead, emojiTail] = splitName("\ud83d\udc4d".repeat(30));
        expect(Array.from(emojiTail)).toHaveLength(12);
        expect(emojiHead + emojiTail).toBe("\ud83d\udc4d".repeat(30));
    });

    it("lists a path of the home folder as the panel sends it, with its ~", () => {
        expect(fileName("~/atlas/docs/api-notes.md")).toBe("api-notes.md");
        expect(fileName("~/atlas/docs/")).toBe("docs");
        expect(isFolderPath("~/atlas/docs/")).toBe(true);
        expect(fileFolder("~/atlas/docs/api-notes.md", "/home/sam", false)).toBe("~/atlas/docs");
        expect(fileFolder("~/api-notes.md", "/home/sam", false)).toBe("~");
        expect(fileFolder("~/atlas/api-notes.md", "/home/sam", true)).toBe("~/atlas");
        expect(visibleText("~/atlas/a\u202eb.md")).toBe("~/atlas/a\u27e8U+202E\u27e9b.md");
    });

    it("shows the folder with the home folder as ~, never for another computer", () => {
        expect(fileFolder("/home/sam/atlas/docs/a.md", "/home/sam", false)).toBe("~/atlas/docs");
        expect(fileFolder("/home/sam/a.md", "/home/sam", false)).toBe("~");
        expect(fileFolder("/home/samuel/a.md", "/home/sam", false)).toBe("/home/samuel");
        expect(fileFolder("/srv/atlas/a.md", "/home/sam", false)).toBe("/srv/atlas");
        expect(fileFolder("/home/sam/atlas/a.md", "/home/sam", true)).toBe("/home/sam/atlas");
        expect(fileFolder("/a.md", "/home/sam", false)).toBe("/");
        expect(fileFolder("/home/sam/atlas/a.md", "", false)).toBe("/home/sam/atlas");
    });

    it("sends the files the check named and counts those outside the bound among them only", () => {
        const c = check({
            files: [
                { path: "/home/sam/atlas/a.md", text: "/home/sam/atlas/a.md", status: "ok" },
                { path: "/home/sam/other/b.md", text: "/home/sam/other/b.md", status: "ok", outside: true },
                { path: "/home/sam/other/c\u001b.md", text: "", status: "control", outside: true },
            ],
        });
        expect(sendableTexts(c)).toEqual(["/home/sam/atlas/a.md", "/home/sam/other/b.md"]);
        expect(outsideCount(c)).toBe(1);
        expect(sendableTexts(null)).toEqual([]);
        expect(outsideCount(null)).toBe(0);
    });
});

describe("the agents of the dialog", () => {
    it("lists the agents it is given, never Brokk's own, each with its state before wavesrv answers", () => {
        const rows = giveAgentRows(
            [
                agent("b1", "Albane", "idle"),
                agent("b2", "Hector", "working"),
                agent("b3", "Ondine", "waiting"),
                agent("b4", "Gaspard", "error"),
                agent("b5", "Brokk", "idle", { own: true }),
            ],
            null
        );
        expect(rows.map((r) => [r.blockId, r.status])).toEqual([
            ["b1", "ready"],
            ["b2", "working"],
            ["b3", "waiting"],
            ["b4", "error"],
        ]);
        expect(rows.filter(canReceive).map((r) => r.blockId)).toEqual(["b1"]);
    });

    it("takes wavesrv's answer over the window's own reading, for each agent", () => {
        const rows = giveAgentRows([agent("b1", "Albane", "idle"), agent("b2", "Hector", "idle")], {
            ...check(),
            agents: [
                { blockid: "b1", status: "notlocal" },
                { blockid: "b2", status: "ready" },
            ],
        });
        expect(rows.map((r) => [r.blockId, r.status, canReceive(r)])).toEqual([
            ["b1", "notlocal", false],
            ["b2", "ready", true],
        ]);
    });

    it("lets only an agent that is ready receive: every other state is listed with its reason", () => {
        for (const status of ["working", "waiting", "error", "notlocal", "noadapter", "noagent", "othertab", "gone"]) {
            const [row] = giveAgentRows([agent("b1", "Albane")], {
                ...check(),
                agents: [{ blockid: "b1", status: status as GiveCheck["agents"][number]["status"] }],
            });
            expect(canReceive(row)).toBe(false);
        }
    });

    it("reads a working agent that only works through its sub-agents as it is at its prompt", () => {
        const [row] = giveAgentRows([agent("b1", "Albane", "working", { background: true })], null);
        expect(row.status).toBe("ready");
    });

    it("changes its key when an agent comes, goes or changes state, so the check is asked again", () => {
        const a = [agent("b1", "Albane", "idle")];
        expect(agentsKey(a)).toBe(agentsKey([agent("b1", "Albane", "idle")]));
        expect(agentsKey(a)).not.toBe(agentsKey([agent("b1", "Albane", "working")]));
        expect(agentsKey(a)).not.toBe(agentsKey([...a, agent("b2", "Hector")]));
        expect(agentsKey([agent("b1", "Albane"), agent("b9", "Brokk", "idle", { own: true })])).toBe(
            agentsKey([agent("b1", "Albane")])
        );
    });
});

describe("when Send is on", () => {
    const answered = check({
        agents: [{ blockid: "b1", status: "ready", agent: "claude", started: 1700, sessionid: "s1" }],
    });
    const ready = giveAgentRows([agent("b1", "Albane")], answered)[0];
    const busy = giveAgentRows([agent("b2", "Hector", "working")], null)[0];

    it("waits for the run wavesrv saw in the pane: the giving names it, and nothing else", () => {
        const unnamed = giveAgentRows([agent("b1", "Albane")], null)[0];
        expect(unnamed.pin).toBeNull();
        expect(sendBlock("Compare these", unnamed, check(), 4000)).toBe("checking");
        expect(ready.pin).toEqual({ agent: "claude", started: 1700, sessionid: "s1" });
    });

    it("waits for words: an empty instruction, or one that cleans to nothing, is no instruction", () => {
        expect(sendBlock("", ready, check(), 4000)).toBe("need");
        expect(sendBlock("   \n\t ", ready, check(), 4000)).toBe("need");
        expect(sendBlock("\u001b\u0003", ready, check(), 4000)).toBe("need");
    });

    it("waits for an agent, and for an agent that can receive", () => {
        expect(sendBlock("Compare these", null, check(), 4000)).toBe("need");
        expect(sendBlock("Compare these", busy, check(), 4000)).toBe("need");
    });

    it("waits for wavesrv's check of the files and the agents", () => {
        expect(sendBlock("Compare these", ready, null, 4000)).toBe("checking");
    });

    it("is off when none of the files can be named to an agent", () => {
        const none = check({ files: [{ path: "/a/b\u001b", text: "", status: "control" }] });
        expect(sendBlock("Compare these", ready, none, 4000)).toBe("nofiles");
    });

    it("is off for a message over the limit, at the character that passes it and not before", () => {
        const c = check({ files: [{ path: "/a/b", text: "/a/b", status: "ok" }] });
        const fixed = messageLength(composeMessage("", ["/a/b"]));
        expect(sendBlock("x".repeat(4000 - fixed), ready, c, 4000)).toBeNull();
        expect(sendBlock("x".repeat(4000 - fixed + 1), ready, c, 4000)).toBe("toolong");
    });

    it("counts characters, not bytes or code units, as wavesrv does", () => {
        const c = check({ files: [{ path: "/a/b", text: "/a/b", status: "ok" }] });
        const fixed = messageLength(composeMessage("", ["/a/b"]));
        expect(sendBlock("\ud83d\udc4d".repeat(4000 - fixed), ready, c, 4000)).toBeNull();
        expect(sendBlock("é".repeat(4000 - fixed + 1), ready, c, 4000)).toBe("toolong");
    });

    it("is on with words, an agent that can receive and files to name", () => {
        expect(sendBlock("Compare these", ready, check(), 4000)).toBeNull();
    });
});

describe("what happened when wavesrv was asked to type", () => {
    it("is sent when typed and submitted, typed when it was typed without Enter, refused otherwise", () => {
        expect(outcomeKind({ result: "sent", submitted: true, message: "" })).toBe("sent");
        expect(outcomeKind({ result: "sent", message: "" })).toBe("typed");
        expect(outcomeKind({ result: "sent", submitted: false, message: "" })).toBe("typed");
        expect(outcomeKind({ result: "refused", message: "no" })).toBe("refused");
        expect(outcomeKind({ result: "anything else", message: "" })).toBe("refused");
        expect(outcomeKind(null)).toBe("refused");
    });
});
