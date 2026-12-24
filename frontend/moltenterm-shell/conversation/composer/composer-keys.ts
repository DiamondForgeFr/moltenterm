// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What a key does in the message field (FR-CONV-003, #3070). Pure: the field's handler asks it and acts on the answer.

export type KeyFacts = {
    key: string;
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
