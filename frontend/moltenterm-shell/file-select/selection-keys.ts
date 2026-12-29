// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The keys of the file panel's selection (FR-FILE-006 AC-2). They read the modifiers the event carries (the platform's
// own: Command is `meta` on macOS, Ctrl is `control` elsewhere), never Wave's "Cmd" of checkKeyPressed, which is Alt
// off macOS. The listing's other keys (Enter, Space, typing) stay where they were.
//
//   arrows, Page Up, Page Down, Home, End       one entry (Home and End are new, the others are today's)
//   Shift + those                               extend the range from the anchor
//   Option (macOS) or Ctrl + Up, Down, Home, End  move the cursor alone, the selection stays
//   Cmd or Ctrl + Enter                         add or remove the entry under the cursor (Enter opens it)
//   Cmd or Ctrl + A                             select every entry shown
//   Escape                                      clear a selection of two or more
//   Cmd + Backspace (macOS), Delete (elsewhere)  Move to trash, or Delete permanently on a connection: they ask first
//                                               when the rule says so (file-remove.ts)
//   Cmd or Ctrl + C, X, V                       copy as files, cut, paste into the folder shown (file-transfer.ts)
//
// The cursor keys are not Cmd on macOS because the panel's own Cmd+Up is "Parent folder" and Cmd+Left and Cmd+Right
// are its history (preview-model.tsx), and not Ctrl+Page Up or Ctrl+Page Down off macOS, which are the window's
// previous and next panel. selection-keys.test.ts checks every key against the shortcut registry.

import type { MoveHow } from "./selection";

export type SelectionKeyEvent = {
    key: string;
    shift?: boolean;
    meta?: boolean;
    control?: boolean;
    alt?: boolean;
};

export type CursorTarget = "up" | "down" | "pageup" | "pagedown" | "home" | "end";

export type SelectionKey =
    | { kind: "move"; to: CursorTarget; how: MoveHow }
    | { kind: "toggle" }
    | { kind: "all" }
    | { kind: "escape" }
    | { kind: "trash" }
    | { kind: "copy" }
    | { kind: "cut" }
    | { kind: "paste" };

export const PageJumpSize = 20;

const MoveKeys: Record<string, CursorTarget> = {
    ArrowUp: "up",
    ArrowDown: "down",
    PageUp: "pageup",
    PageDown: "pagedown",
    Home: "home",
    End: "end",
};

// The cursor keys that do not clash with a window key off macOS (Ctrl+Page Up and Page Down switch panels).
const CursorOnlyTargets: CursorTarget[] = ["up", "down", "home", "end"];

// The platform's modifier of a selection gesture, read from a mouse or a keyboard event.
export function platformMod(isMac: boolean, e: { metaKey: boolean; ctrlKey: boolean }): boolean {
    return isMac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
}

export function selectionKey(e: SelectionKeyEvent, isMac: boolean): SelectionKey {
    const mod = isMac ? e.meta : e.control;
    // The modifiers of the other platform's gesture, and Alt where Alt is Wave's Cmd, are never part of ours.
    const foreign = isMac ? e.control : e.meta;
    const plainTo = MoveKeys[e.key];
    if (e.key === "Escape") {
        return !e.shift && !e.meta && !e.control && !e.alt ? { kind: "escape" } : null;
    }
    if (foreign) {
        return null;
    }
    if (plainTo != null) {
        if (!mod && !e.alt) {
            return { kind: "move", to: plainTo, how: e.shift ? "extend" : "single" };
        }
        const cursorMod = isMac ? e.alt && !e.meta : e.control && !e.alt;
        if (cursorMod && !e.shift && CursorOnlyTargets.includes(plainTo)) {
            return { kind: "move", to: plainTo, how: "cursor" };
        }
        return null;
    }
    if (mod && !e.shift && !e.alt) {
        if (e.key === "Enter") {
            return { kind: "toggle" };
        }
        if (e.key === "a" || e.key === "A") {
            return { kind: "all" };
        }
        const letter = (e.key ?? "").toLowerCase();
        if (letter === "c") {
            return { kind: "copy" };
        }
        if (letter === "x") {
            return { kind: "cut" };
        }
        if (letter === "v") {
            return { kind: "paste" };
        }
    }
    // Command with Backspace on macOS, as in the file manager; Delete alone elsewhere. Backspace alone edits the filter.
    const trashing = isMac ? e.meta && e.key === "Backspace" : e.key === "Delete" && !e.meta;
    if (trashing && !e.shift && !e.alt && !e.control) {
        return { kind: "trash" };
    }
    return null;
}

// The index a move key goes to, clamped to the listing.
export function targetIndex(to: CursorTarget, from: number, count: number): number {
    const last = Math.max(0, count - 1);
    const at = Math.min(Math.max(from, 0), last);
    switch (to) {
        case "up":
            return Math.max(at - 1, 0);
        case "down":
            return Math.min(at + 1, last);
        case "pageup":
            return Math.max(at - PageJumpSize, 0);
        case "pagedown":
            return Math.min(at + PageJumpSize, last);
        case "home":
            return 0;
        default:
            return last;
    }
}

// A field the developer types into, as opposed to the listing's own focus holder (a hidden field the block keeps to
// receive keys). A key aimed at a real field is the field's: Cmd/Ctrl+A selects its text.
export function isTextField(el: Element): boolean {
    if (el == null || !(el instanceof HTMLElement)) {
        return false;
    }
    if (el.classList.contains("dummy-focus") || el.classList.contains("dummy")) {
        return false;
    }
    return el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.isContentEditable || el.contentEditable === "true";
}
