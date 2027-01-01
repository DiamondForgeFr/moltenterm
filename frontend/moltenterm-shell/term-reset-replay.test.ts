// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// A terminal drawn again from its saved output (#3222): the alternate screen of a program that is gone does not stay, or the
// wheel would send arrow keys to the next one. Read on xterm itself, with the sequence wavesrv writes.

import { handleOsc16162Command } from "@/app/view/term/osc-handlers";
import { Terminal } from "@xterm/xterm";
import { readFileSync } from "fs";
import { atom } from "jotai";
import path from "path";
import { describe, expect, it } from "vitest";

const FullScreen = "\x1b[?1049h\x1b[?1000h\x1b[?1002h\x1b[?1003h\x1b[?1006h";

// The sequences of GetTerminalResetSeq, read from its source so that the two never part.
function resetSeq(): string {
    const source = readFileSync(path.resolve(__dirname, "../../pkg/util/shellutil/shellutil.go"), "utf8");
    const body = /func GetTerminalResetSeq\(\) string \{([\s\S]*?)\n\}/.exec(source)[1];
    const plain = [...body.matchAll(/resetSeq \+?:?= "([^"]*)"/g)].map((m) => m[1].replaceAll("\\x1b", "\x1b"));
    return plain.join("") + "\x1b]16162;R\x07\r\n";
}

function makeTerminal(loaded: boolean): Terminal {
    const terminal = new Terminal({ allowProposedApi: true, rows: 10, cols: 40, scrollback: 100 });
    const termWrap: any = {
        terminal,
        promptMarkers: [],
        shellIntegrationStatusAtom: atom(null),
        claudeCodeActiveAtom: atom(false),
    };
    terminal.parser.registerOscHandler(16162, (data) => handleOsc16162Command(data, "b1", loaded, termWrap));
    return terminal;
}

function written(terminal: Terminal, data: string): Promise<void> {
    return new Promise((resolve) => terminal.write(data, resolve));
}

function lineAt(terminal: Terminal, y: number): string {
    return terminal.buffer.active.getLine(y)?.translateToString(true);
}

describe("the reset of a terminal whose program is gone", () => {
    it("leaves the alternate screen when the saved output is replayed", async () => {
        const terminal = makeTerminal(false);
        await written(terminal, `$ agent\r\n${FullScreen}the agent's screen${resetSeq()}next program`);
        expect(terminal.buffer.active.type).toBe("normal");
        expect(terminal.modes.mouseTrackingMode).toBe("none");
        expect(lineAt(terminal, 0)).toBe("$ agent");
        expect(lineAt(terminal, 2)).toBe("next program");
    });

    it("keeps the full screen of the program that runs now", async () => {
        const terminal = makeTerminal(false);
        await written(terminal, `${FullScreen}one${resetSeq()}${FullScreen}two`);
        expect(terminal.buffer.active.type).toBe("alternate");
        expect(terminal.modes.mouseTrackingMode).toBe("any");
    });

    it("moves nothing in a terminal that shows its normal screen", async () => {
        const terminal = makeTerminal(true);
        await written(terminal, `one\r\ntwo\r\nthree${resetSeq()}four`);
        expect([0, 1, 2, 3].map((y) => lineAt(terminal, y))).toEqual(["one", "two", "three", "four"]);
    });
});

describe("a prompt in a terminal left in the alternate screen", () => {
    it("brings the normal screen back", async () => {
        const terminal = makeTerminal(true);
        await written(terminal, "before\r\n\x1b[?1049h");
        await written(terminal, "\x1b]16162;A\x07");
        await written(terminal, "$ ");
        expect(terminal.buffer.active.type).toBe("normal");
        expect(lineAt(terminal, 0)).toBe("before");
    });
});
