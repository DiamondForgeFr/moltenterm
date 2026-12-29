// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What the sign-in sheet decides (FR-ACCT-002, TC-ACCT-024 to 026, #2904): where it sits, what it shows for the procedure and
// the state of the run, whether its terminal is folded, and the device code a terminal prints.

import { describe, expect, it } from "vitest";
import en from "../i18n/locales/en.json";
import fr from "../i18n/locales/fr.json";
import {
    deviceCodeOf,
    DockMinWidth,
    KeyMark,
    keyParts,
    marked,
    promptHintKey,
    runFailed,
    sheetFits,
    sheetMode,
    showsSteps,
    stripAnsi,
    terminalOpen,
    waitsForPage,
} from "./agent-accounts-signin-sheet-model";

const Browser = { kind: "command", opens: "browser", command: "claude auth login" };
const Device = { kind: "slash", opens: "device", slash: "/login", command: "kimi" };

describe("where the sheet sits (TC-ACCT-026)", () => {
    it("is docked from 1100 px and a dialog under it", () => {
        expect(DockMinWidth).toBe(1100);
        expect(sheetFits(1100)).toBe(true);
        expect(sheetFits(1440)).toBe(true);
        expect(sheetFits(1099)).toBe(false);
        expect(sheetFits(900)).toBe(false);
    });
});

describe("what the sheet shows", () => {
    const base = { procedure: Browser, run: { state: "running" as const }, hasPage: false, code: null as any };

    it("waits for the page of an agent that opens one by itself, then shows it", () => {
        expect(waitsForPage(Browser)).toBe(true);
        expect(sheetMode(base)).toBe("opening");
        expect(sheetMode({ ...base, hasPage: true })).toBe("page");
    });

    it("shows the terminal's prompt for an agent whose sign-in is typed", () => {
        expect(waitsForPage(Device)).toBe(false);
        expect(sheetMode({ ...base, procedure: Device })).toBe("prompt");
        expect(sheetMode({ ...base, procedure: { kind: "firstrun" } })).toBe("prompt");
    });

    it("shows the device code once the terminal prints it, and the page beside it once it is opened", () => {
        const code = { code: "WDJB-MJHT", url: "https://sign-in.example/device" };
        expect(sheetMode({ ...base, procedure: Device, code })).toBe("code");
        expect(sheetMode({ ...base, procedure: Device, code, hasPage: true })).toBe("page");
    });

    it("shows the end of a sign-in that did not finish, whatever else is there", () => {
        for (const state of ["notfinished", "ended", "failed"] as const) {
            expect(runFailed({ state })).toBe(true);
            expect(sheetMode({ ...base, run: { state }, hasPage: true, code: { code: "AAAA-BBBB" } })).toBe("failed");
        }
        expect(runFailed({ state: "running" })).toBe(false);
        expect(runFailed({ state: "opening" })).toBe(false);
        expect(runFailed(undefined)).toBe(false);
    });

    it("tells the steps of a page sign-in only", () => {
        expect(showsSteps("opening")).toBe(true);
        expect(showsSteps("page")).toBe(true);
        for (const mode of ["code", "prompt", "failed"] as const) {
            expect(showsSteps(mode)).toBe(false);
        }
    });
});

describe("the terminal of the sheet", () => {
    it("is folded while a page or a code does the work, unfolded for a prompt or an error", () => {
        expect(terminalOpen("opening", null)).toBe(false);
        expect(terminalOpen("page", null)).toBe(false);
        expect(terminalOpen("code", null)).toBe(false);
        expect(terminalOpen("prompt", null)).toBe(true);
        expect(terminalOpen("failed", null)).toBe(true);
    });

    it("follows the developer's own choice once there is one", () => {
        expect(terminalOpen("page", true)).toBe(true);
        expect(terminalOpen("prompt", false)).toBe(false);
    });
});

describe("the hint above a prompt (TC-ACCT-025)", () => {
    it("says which key leads the sign-in", () => {
        expect(promptHintKey(Device)).toBe("accounts.signInSheet.hint.slash");
        expect(promptHintKey({ kind: "firstrun" })).toBe("accounts.signInSheet.hint.firstRun");
        expect(promptHintKey({ kind: "command", opens: "browserorkey" })).toBe("accounts.signInSheet.hint.choose");
        expect(promptHintKey({ kind: "command", opens: "browser" })).toBe("accounts.signInSheet.hint.follow");
        expect(promptHintKey(undefined)).toBe("accounts.signInSheet.hint.follow");
    });
});

describe("the device code of an agent's output", () => {
    it("reads a grouped code and the page to enter it in", () => {
        expect(
            deviceCodeOf([
                "To sign in, open https://sign-in.example/device",
                "and enter the code:",
                "",
                "    WDJB-MJHT",
            ])
        ).toEqual({ code: "WDJB-MJHT", url: "https://sign-in.example/device" });
    });

    it("reads a labelled code, and leaves the page out when there is none", () => {
        expect(deviceCodeOf(["Your code: 4F7K2M9Q"])).toEqual({ code: "4F7K2M9Q" });
    });

    it("takes the last code printed, so a code printed again is the one shown", () => {
        expect(deviceCodeOf(["code AAAA-BBBB", "that expired", "code CCCC-DDDD"])).toEqual({ code: "CCCC-DDDD" });
    });

    it("drops the full stop that ends a sentence from the address", () => {
        expect(deviceCodeOf(["Go to https://sign-in.example/device.", "WDJB-MJHT"]).url).toBe(
            "https://sign-in.example/device"
        );
    });

    it("reads through the escape sequences of colours", () => {
        expect(deviceCodeOf(["\u001b[1mWDJB-MJHT\u001b[0m"])).toEqual({ code: "WDJB-MJHT" });
        expect(stripAnsi("\u001b[32mok\u001b[0m")).toBe("ok");
    });

    it("finds no code in a date, a version or an address", () => {
        expect(deviceCodeOf(["Kimi Code 0.4.1 · 2026-11-30", "https://sign-in.example/abcd-efgh-1234"])).toBeNull();
        expect(deviceCodeOf([])).toBeNull();
        expect(deviceCodeOf(null)).toBeNull();
    });
});

// The sheet builds some keys from a mode or a step, which the dictionaries test cannot see: each one is asked for here.
describe("the words of the sheet", () => {
    const keys = [
        ...["slash", "firstRun", "choose", "follow"].map((k) => `accounts.signInSheet.hint.${k}`),
        ...["page", "code", "prompt", "failed"].map((k) => `accounts.signInSheet.sub.${k}`),
        ...["started", "page", "back"].map((k) => `accounts.signInSheet.step.${k}`),
        ...["notfinished", "ended"].map((k) => `accounts.signInSheet.failed.${k}`),
    ];

    function has(dict: unknown, key: string): boolean {
        let node: any = dict;
        for (const part of key.split(".")) {
            node = node?.[part];
        }
        return typeof node === "string" && node !== "";
    }

    it.each([
        ["en", en],
        ["fr", fr],
    ])("has every key of the sheet in %s", (_code, dict) => {
        expect(keys.filter((key) => !has(dict, key))).toEqual([]);
    });

    it("has the key of every hint the model can answer", () => {
        for (const procedure of [Device, { kind: "firstrun" }, { opens: "browserorkey" }, Browser, undefined]) {
            expect(has(en, promptHintKey(procedure))).toBe(true);
        }
    });
});

describe("a sentence with key caps in it", () => {
    it("is cut at the marks, whatever the language puts first", () => {
        const text = `Type ${marked("/login")} and press ${marked("Enter")}, then follow the agent.`;
        expect(text).toContain(KeyMark);
        expect(keyParts(text)).toEqual([
            { text: "Type ", key: false },
            { text: "/login", key: true },
            { text: " and press ", key: false },
            { text: "Enter", key: true },
            { text: ", then follow the agent.", key: false },
        ]);
        expect(keyParts(`${marked("Entrée")} puis suivez l'agent`)[0]).toEqual({ text: "Entrée", key: true });
    });

    it("leaves a sentence with no key whole", () => {
        expect(keyParts("Follow the agent.")).toEqual([{ text: "Follow the agent.", key: false }]);
    });
});
