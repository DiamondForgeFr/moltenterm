// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The tables of the agent's text (#3227): what each cell says it holds, what stays of the agent's words, and the rows that come
// in once. The layout itself was measured in a browser on the preview server (conversation-tables.preview.tsx), a unit run
// having none.

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { makeShownTexts, rowDelay, type ShownTexts } from "./conversation-arrivals";
import { ConversationEnvContext } from "./conversation-env";
import { makeFoldStore } from "./conversation-folds";
import type { ProjectThing } from "./conversation-links";
import { ConversationLinksContext } from "./conversation-links-env";
import { ConversationMarkdown } from "./conversation-markdown";
import type { ConvTurn } from "./conversation-model";
import { TextPlaceContext } from "./conversation-table";
import { isNumber } from "./conversation-table-layout";
import { TurnView } from "./conversation-turn";

const Shop = "https://github.com/acme/shop";
const pr = (number: number): [number, ProjectThing] => [number, { kind: "pr", number, url: `${Shop}/pull/${number}` }];
const links = { project: { url: Shop, things: new Map([pr(41), pr(42)]) }, openThing: () => {}, openFile: () => {} };

function md(text: string, place = { itemKey: "a", latest: false }, shown?: ShownTexts): string {
    return renderToStaticMarkup(
        <ConversationEnvContext.Provider value={{ folds: makeFoldStore(), shown }}>
            <ConversationLinksContext.Provider value={links}>
                <TextPlaceContext.Provider value={place}>
                    <ConversationMarkdown text={text} onLink={() => {}} />
                </TextPlaceContext.Provider>
            </ConversationLinksContext.Provider>
        </ConversationEnvContext.Provider>
    );
}

const table = (...rows: string[]) =>
    [rows[0], rows[0].replace(/[^|]+/g, " --- "), ...rows.slice(1)].map((row) => `| ${row} |`).join("\n");

const cellsOf = (html: string) =>
    [...html.matchAll(/<td ([^>]*)>([^]*?)<\/td>/g)].map((m) => ({ data: m[1], body: m[2] }));

// What a selection reads: the text of the page, the marks' own words apart.
const copied = (html: string) =>
    html
        .replace(/<(a|span)[^>]*class="df-link-mark"[^]*?<\/\1>(?=<span class="mt-conv-md-raw|[^<]|<\/)/g, "")
        .replace(/<[^>]*>/g, "");

describe("what a column holds", () => {
    it("reads a number, a duration and their units, and nothing else", () => {
        for (const text of [
            "1",
            "21 896",
            "1,200,345",
            "6 min 10 s",
            "+12 %",
            "€20",
            "3.5 MB",
            "10:42",
            "3 – 5",
            "2 ans",
        ]) {
            expect(isNumber(text), text).toBe(true);
        }
        for (const text of ["", "v2", "1.2.0", "3 files", "#41", "1st", "1 then 2", "9".repeat(41)]) {
            expect(isNumber(text), text).toBe(false);
        }
    });

    it("gives up at once on a crafted cell", () => {
        // A pattern that could read it in as many ways as it can be cut would never answer.
        expect(isNumber(`${"1".repeat(39)}?`)).toBe(false);
        expect(isNumber(`${"1 ".repeat(19)}?`)).toBe(false);
    });

    it("aligns the numbers, heading included, and never the first column", () => {
        const html = md(table("Row | Tests | Time", "1 | 21 896 | 41 s", "2 | – | 2 min 05 s", "3 | | 9 s"));
        expect(cellsOf(html).map((cell) => cell.data.includes('data-col="num"'))).toEqual(
            [1, 2, 3].flatMap(() => [false, true, true])
        );
        expect(html.match(/<th [^>]*data-col="num"/g)).toHaveLength(2);
    });

    it("keeps short states together, and lets a long text wrap", () => {
        const html = md(table("Row | State | Note", `a | In progress | ${"some words ".repeat(5)}`, "b | Done | ok"));
        expect(cellsOf(html).map((cell) => /data-col="(\w+)"/.exec(cell.data)?.[1])).toEqual([
            undefined,
            "short",
            undefined,
            undefined,
            "short",
            undefined,
        ]);
    });

    it("keeps the side the agent chose", () => {
        expect(md("| a | b |\n| --- | :-: |\n| x | 1 |")).toMatch(/<td [^>]*data-align="center"[^>]*data-h="b"/);
    });

    it("says each value's column, for a card", () => {
        const html = md(table("Row | **What** it is | ", "a | b | c"));
        expect(cellsOf(html).map((cell) => /data-h="([^"]*)"/.exec(cell.data)?.[1])).toEqual([
            undefined,
            "What it is",
            undefined,
        ]);
    });
});

describe("the links of a cell", () => {
    const first = (cell: string) => cellsOf(md(table("Row | State", `${cell} | x`)))[0].body;

    it("go together under the words, and the brackets and commas stay for a selection alone", () => {
        const body = first("Two fixes (PR #41, #42)");
        expect(body).toMatch(/Two fixes <span class="mt-conv-md-refs" data-place="under">/);
        expect(body.match(/class="df-link-mark"/g)).toHaveLength(2);
        for (const mark of ["(", ",", ")"]) {
            expect(body).toContain(`<span class="mt-conv-md-raw" aria-hidden="true">${mark}</span>`);
        }
        expect(copied(body).trim()).toBe("Two fixes (PR #41, #42)");
    });

    it("have no line to go under when the cell is nothing else", () => {
        expect(first("#41, #42")).toContain('data-place="alone"');
    });

    it("stay in a sentence, with the bracket and the comma beside them", () => {
        const body = first("Waits for #41, then goes on (see #42).");
        expect(body).not.toContain("mt-conv-md-refs");
        expect(body.match(/<span class="mt-conv-md-keep">/g)).toHaveLength(2);
        expect(body).toMatch(/<\/a>,<\/span> then goes on \(see /);
        expect(copied(body).trim()).toBe("Waits for #41, then goes on (see #42).");
    });

    it("leave the brackets around a number MoltenTerm does not know", () => {
        expect(first("Two fixes (#7, #41)")).toMatch(/Two fixes \(#7, <span/);
    });
});

describe("the marks the agent writes", () => {
    it("are the state marks, with their words and the emoji for a selection", () => {
        const html = md(table("Row | State", "a | ✅ Done", "b | ⏳ Going", "c | 👉 You", "d | ❌ No", "e | ⬜ Later"));
        expect([...html.matchAll(/aria-label="([^"]*)" data-state="(\w+)"/g)].map((m) => `${m[2]}: ${m[1]}`)).toEqual([
            "ready: OK",
            "waiting: Waiting",
            "blocked: Not OK",
            "draft: To do",
        ]);
        expect(cellsOf(html)[1].data).toContain("data-marked");
        expect(copied(cellsOf(html)[1].body).trim()).toBe("✅ Done");
    });

    it("leave any other emoji, code and the text outside a table as they are", () => {
        const html = md(`✅ Done\n\n${table("Row | State", "a | 🚀 Gone", "b | `✅`")}`);
        expect(html).not.toContain("df-status-dot");
        expect(html).toContain("<p>✅ Done</p>");
        expect(html).toContain("🚀 Gone");
    });

    it("are the dominoes for what is in progress, which fall in the last answer alone", () => {
        const text = table("Row | State", "a | ⏳ Going");
        const mark = 'role="img" aria-label="In progress" data-tip="In progress"';
        expect(md(text, { itemKey: "a", latest: true })).toContain(`${mark}><span class="df-domino-loader"`);
        const before = md(text);
        expect(before).toContain(`${mark} data-still=""><span class="df-domino-loader"`);
        expect(copied(cellsOf(before)[1].body).trim()).toBe("⏳ Going");
        const css = readFileSync(resolve(__dirname, "conversation-table.css"), "utf8");
        expect(css).toMatch(/\[data-still\] > \.df-domino-loader > span \{\s*animation: none;/);
    });
});

describe("the last thing the agent said", () => {
    const text = table("Row | State", "a | ⏳ Going");
    const turn: ConvTurn = {
        key: "t",
        rev: 3,
        items: [
            { key: "a", rev: 1, kind: "text", text },
            { key: "b", rev: 2, kind: "tool", tool: { name: "Bash", family: "command", done: true } },
            { key: "c", rev: 3, kind: "text", text },
        ],
    };
    const beats = (last: boolean) => {
        const html = renderToStaticMarkup(<TurnView turn={turn} open={false} last={last} />);
        return html
            .split('data-testid="conversation-said"')
            .slice(1)
            .map((said) => said.includes("df-domino-loader") && !said.includes("data-still"));
    };

    it("is the only place where a mark moves, until the conversation goes on", () => {
        expect(beats(true)).toEqual([false, true]);
        expect(beats(false)).toEqual([false, false]);
    });
});

describe("a table for assistive technologies", () => {
    it("says it is one, whatever it is laid out as", () => {
        const html = md(table("Row | State", "a | b"));
        for (const role of ["table", "rowgroup", "row", "columnheader", "cell"]) {
            expect(html).toContain(`role="${role}"`);
        }
        expect(html).toContain('<th role="columnheader" scope="col"');
    });
});

describe("the rows that come in", () => {
    const turn = (text: string): ConvTurn => ({
        key: "t",
        rev: 1,
        items: [{ key: "a", rev: 1, kind: "text", text }],
    });
    const head = table("Row | State");
    const latest = { itemKey: "a", latest: true };
    const delays = (html: string) =>
        [...html.matchAll(/<tr role="row"( data-arrives="" style="animation-delay:(\d+)ms")?>/g)].map((m) => m[2]);

    it("do so one after the other, the heading apart", () => {
        const shown = makeShownTexts();
        shown.note([]);
        expect(delays(md(`${head}\n| a | b |\n| c | d |`, latest, shown))).toEqual([undefined, "0", "160"]);
    });

    it("do so once: not when the next record comes, nor for the half of a row that was shown", () => {
        const shown = makeShownTexts();
        shown.note([]);
        const half = `${head}\n| a | b |\n| c`;
        shown.note([turn(half)]);
        expect(delays(md(`${half} | d |\n| e | f |`, latest, shown))).toEqual([undefined, undefined, undefined, "0"]);
        shown.note([turn(`${half} | d |\n| e | f |`)]);
        expect(delays(md(`${half} | d |\n| e | f |`, latest, shown)).filter((delay) => delay != null)).toEqual([]);
    });

    it("do not when the conversation opens on them, nor in an answer that is not the last", () => {
        const text = `${head}\n| a | b |`;
        expect(md(text, latest, makeShownTexts())).not.toContain("data-arrives");
        const shown = makeShownTexts();
        shown.note([]);
        expect(md(text, { itemKey: "a", latest: false }, shown)).not.toContain("data-arrives");
    });

    it("are all there soon, however many", () => {
        const starts = Array.from({ length: 200 }, (_, i) => i * 10);
        expect(rowDelay(starts, 1990, 0)).toBe(1600);
    });

    it("do not move under reduced motion, the system's and MoltenTerm's", () => {
        const css = readFileSync(resolve(__dirname, "conversation-table.css"), "utf8");
        const still = /tr\[data-arrives\] \{\s*animation: none;/;
        expect(css.slice(css.indexOf("\n.prefers-reduced-motion"))).toMatch(still);
        expect(css.slice(css.indexOf("@media (prefers-reduced-motion: reduce)"))).toMatch(still);
    });
});
