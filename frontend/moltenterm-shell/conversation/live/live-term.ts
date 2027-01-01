// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The terminal under a conversation, as the agent's live screen uses it (FR-CONV-011, #3221): its rows, and whether its
// element shows through the conversation. The terminal's view says which terminal it drew; every terminal holds this file,
// so it holds no more than that.

import { globalStore } from "@/app/store/jotaiStore";
import type { Terminal } from "@xterm/xterm";
import { atom, type Atom, type PrimitiveAtom } from "jotai";

// What TermWrap is, for this.
export type LiveTerm = {
    terminal: Terminal;
    connectElem: HTMLElement;
    // Its past was read, and all that came since was given to it (term-feed.ts).
    loaded?: boolean;
    feed?: { parked: boolean; catchingUp: boolean };
};

const terms = new Map<string, PrimitiveAtom<LiveTerm>>();
const shown = new Map<string, PrimitiveAtom<boolean>>();

function atomOf<T>(atoms: Map<string, PrimitiveAtom<T>>, blockId: string, initial: T): PrimitiveAtom<T> {
    let rtn = atoms.get(blockId);
    if (rtn == null) {
        rtn = atom(initial) as PrimitiveAtom<T>;
        atoms.set(blockId, rtn);
    }
    return rtn;
}

export function liveTermAtom(blockId: string): Atom<LiveTerm> {
    return atomOf(terms, blockId, null);
}

// The terminal's view made its terminal; the returned function says that it is gone.
export function holdLiveTerm(blockId: string, term: LiveTerm): () => void {
    const held = atomOf(terms, blockId, null);
    globalStore.set(held, term);
    return () => {
        if (globalStore.get(held) === term) {
            globalStore.set(held, null);
        }
    };
}

// The agent's live screen is drawn in the conversation: the terminal's element shows there, and takes keys and clicks.
export function liveShownAtom(blockId: string): PrimitiveAtom<boolean> {
    return atomOf(shown, blockId, false);
}

export function liveHoldsFocus(blockId: string): boolean {
    if (!globalStore.get(liveShownAtom(blockId))) {
        return false;
    }
    return globalStore.get(liveTermAtom(blockId))?.connectElem.contains(document.activeElement) === true;
}

// Calls back once the terminal drew all that it was given: false when it holds something back, whose screen says nothing sure.
export function onceDrawn(term: LiveTerm, run: (whole: boolean) => void) {
    const whole = () => term != null && term.loaded !== false && !term.feed?.parked && !term.feed?.catchingUp;
    if (!whole()) {
        run(false);
        return;
    }
    term.terminal.write("", () => run(whole()));
}

// The rows the program draws on, whatever the developer scrolled to.
export function rowsOf(terminal: Terminal): string[] {
    const buffer = terminal.buffer.active;
    return Array.from(
        { length: terminal.rows },
        (_, y) => buffer.getLine(buffer.baseY + y)?.translateToString(true) ?? ""
    );
}
