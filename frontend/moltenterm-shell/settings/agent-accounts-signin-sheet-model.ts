// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What the sign-in sheet decides (FR-ACCT-002, #2904), apart from any component so it tests without a window: where the
// sheet sits, what it shows for the procedure of the catalog and the state of the run, whether its terminal is folded, and
// the device code a terminal prints.

import type { SignInRun } from "../../moltenterm-onboarding/onboarding-signin-model";
import type { AccountSignInProcedure } from "./agent-accounts-model";

// Under this width Settings and the sheet do not fit side by side: the same sheet is a dialog over Settings.
export const DockMinWidth = 1100;

export function sheetFits(width: number): boolean {
    return width >= DockMinWidth;
}

export type SheetPlacement = "docked" | "dialog";

// What the sheet shows: the page the agent opened, the page it is about to open, the device code, the terminal's prompt, or
// the end of a sign-in that did not finish.
export type SheetMode = "opening" | "page" | "code" | "prompt" | "failed";

export type DeviceCode = { code: string; url?: string };

// An agent whose command opens a page by itself: until the page arrives the sheet says so, with the terminal folded.
export function waitsForPage(procedure: AccountSignInProcedure): boolean {
    return procedure?.kind === "command" && procedure?.opens === "browser";
}

export function runFailed(run: SignInRun): boolean {
    return run?.state === "notfinished" || run?.state === "ended" || run?.state === "failed";
}

export function sheetMode(input: {
    procedure: AccountSignInProcedure;
    run: SignInRun;
    hasPage: boolean;
    code: DeviceCode;
}): SheetMode {
    if (runFailed(input.run)) {
        return "failed";
    }
    if (input.hasPage) {
        return "page";
    }
    if (input.code != null) {
        return "code";
    }
    return waitsForPage(input.procedure) ? "opening" : "prompt";
}

// The terminal is folded while a page or a code does the work, unfolded for a prompt or an error; the developer's own
// choice (a click on its head) wins.
export function terminalOpen(mode: SheetMode, choice: boolean | null): boolean {
    if (choice != null) {
        return choice;
    }
    return mode === "prompt" || mode === "failed";
}

// The one line above the terminal of a prompt: which key leads the sign-in. accounts.signInSheet.hint.<kind>.
export function promptHintKey(procedure: AccountSignInProcedure): string {
    if (procedure?.kind === "slash" && procedure.slash) {
        return "accounts.signInSheet.hint.slash";
    }
    if (procedure?.kind === "firstrun") {
        return "accounts.signInSheet.hint.firstRun";
    }
    if (procedure?.opens === "browserorkey") {
        return "accounts.signInSheet.hint.choose";
    }
    return "accounts.signInSheet.hint.follow";
}

// The sheet adapts to the procedure: a step strip tells where a page sign-in stands.
export function showsSteps(mode: SheetMode): boolean {
    return mode === "opening" || mode === "page";
}

// ---- the device code of an agent's output -------------------------------------------------------------------------------

const UrlRe = /https?:\/\/[^\s"'<>)\]]+/i;
const GroupedCodeRe = /\b[A-Z0-9]{3,5}(?:-[A-Z0-9]{3,5})+\b/;
const LabelledCodeRe = /\bcode\b[^A-Za-z0-9\n]{0,6}([A-Z0-9]{6,12})\b/i;

// What an agent's terminal prints when it signs in with a device code: the code (WDJB-MJHT, or a labelled "code: XXXXXXXX")
// and the address of the page to enter it in. Only the last lines are read, newest first, so a code printed again is the
// one shown. Null while no code is there. ANSI escapes are dropped.
export function deviceCodeOf(lines: string[]): DeviceCode {
    const clean = (lines ?? []).map((l) => stripAnsi(l ?? "")).filter((l) => l.trim() !== "");
    let url: string = null;
    for (const line of clean) {
        const found = UrlRe.exec(line);
        if (found != null) {
            url = found[0].replace(/[.,;:]+$/, "");
        }
    }
    for (let i = clean.length - 1; i >= 0; i--) {
        const grouped = GroupedCodeRe.exec(stripUrls(clean[i]));
        // A date (2026-11-30) or a version is all digits: a code has a letter.
        if (grouped != null && /[A-Z]/.test(grouped[0])) {
            return url != null ? { code: grouped[0], url } : { code: grouped[0] };
        }
        const labelled = LabelledCodeRe.exec(stripUrls(clean[i]));
        if (labelled != null && /[0-9]/.test(labelled[1]) && labelled[1] === labelled[1].toUpperCase()) {
            return url != null ? { code: labelled[1], url } : { code: labelled[1] };
        }
    }
    return null;
}

function stripUrls(line: string): string {
    return line.replace(new RegExp(UrlRe.source, "gi"), " ");
}

// Escape sequences (colours, cursor moves) a terminal's text may still carry.
// eslint-disable-next-line no-control-regex
const AnsiRe = /\u001b\[[0-9;?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/g;

export function stripAnsi(text: string): string {
    return text.replace(AnsiRe, "");
}

// ---- a sentence with key caps in it ---------------------------------------------------------------------------------------

// The sentence is translated whole, the keys being its {slash} and {enter} values: they come back wrapped in this mark so the
// component can draw them as key caps wherever the language puts them.
export const KeyMark = "\u2063";

export function keyParts(text: string): { text: string; key: boolean }[] {
    return text
        .split(KeyMark)
        .map((part, i) => ({ text: part, key: i % 2 === 1 }))
        .filter((part) => part.text !== "");
}

export function marked(value: string): string {
    return KeyMark + value + KeyMark;
}
