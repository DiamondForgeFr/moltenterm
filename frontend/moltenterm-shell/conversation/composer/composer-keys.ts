// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What a key does in the message field (FR-CONV-003, #3070). Pure: the field's handler asks it and acts on the answer.

export type KeyFacts = {
    key: string;
    // The physical key (KeyboardEvent.code): the same on every layout, where `key` is what the layout makes of it.
    code?: string;
    shiftKey?: boolean;
    altKey?: boolean;
    ctrlKey?: boolean;
    metaKey?: boolean;
    // The key belongs to an input method's composition (Japanese, Chinese, Korean, accents): it confirms a candidate, not
    // the message.
    isComposing?: boolean;
    // 229 is what a browser reports for the key that ends a composition when it no longer says isComposing.
    keyCode?: number;
};

const ComposingKeyCode = 229;

export type KeyIntent = "send" | "none";

// The number a key of the number row stands for, 1 to 9, or null. Without Shift the physical key says it (Digit1 to Digit9): a
// French AZERTY keyboard writes "&", "é" or '"' there, and its digits need Shift, so the key's own text would refuse the row as
// it is typed. With Shift held the text is read instead, which gives a digit on AZERTY and a symbol ("!", "@") on QWERTY, where
// Shift+1 is not the choice 1. The keypad (Numpad1 to Numpad9) is read by its text only: with NumLock off it is Home, End and
// the arrows, which choose nothing.
function digitOf(e: KeyFacts): number | null {
    const row = e.shiftKey === true ? null : /^Digit([1-9])$/.exec(e.code ?? "");
    if (row != null) {
        return Number(row[1]);
    }
    return /^[1-9]$/.test(e.key) ? Number(e.key) : null;
}

// What a key does in the card of a question: Escape declines it, and the number of a choice picks it, or goes to the row for
// the developer's own words, unless the key is typed in that row, where a digit is a digit. A key that belongs to an input
// method's composition, or holds Alt, Ctrl or Meta, is not the card's. Whether the key may act at all is the freshness rule's
// (composer-fresh.ts), asked by the handler.
export type CardKeyIntent = { kind: "decline" } | { kind: "place"; place: number } | { kind: "none" };

export function cardKeyIntent(e: KeyFacts & { inWords: boolean }): CardKeyIntent {
    if (
        e.isComposing === true ||
        e.keyCode === ComposingKeyCode ||
        e.altKey === true ||
        e.ctrlKey === true ||
        e.metaKey === true
    ) {
        return { kind: "none" };
    }
    if (e.key === "Escape") {
        return { kind: "decline" };
    }
    const digit = e.inWords ? null : digitOf(e);
    if (digit == null) {
        return { kind: "none" };
    }
    return { kind: "place", place: digit - 1 };
}

// Enter in the row for the developer's own words ends the answer, as Enter in the message field sends: a line break is
// Shift+Enter's, which a single line has none of, and a composition's Enter is the composition's.
export function wordsKeyIntent(e: KeyFacts): "confirm" | "none" {
    if (e.key !== "Enter" || e.shiftKey === true || e.isComposing === true || e.keyCode === ComposingKeyCode) {
        return "none";
    }
    return "confirm";
}

// Enter sends; Shift+Enter starts a line (the field's own behaviour, left alone); Enter that belongs to a composition sends
// nothing. Escape does nothing here: it never stops the agent, since a stray key must not cut a turn and the stop control is
// one click away.
export function keyIntent(e: KeyFacts): KeyIntent {
    if (e.key !== "Enter") {
        return "none";
    }
    if (e.isComposing === true || e.keyCode === ComposingKeyCode) {
        return "none";
    }
    if (e.shiftKey === true || e.altKey === true) {
        return "none";
    }
    return "send";
}
