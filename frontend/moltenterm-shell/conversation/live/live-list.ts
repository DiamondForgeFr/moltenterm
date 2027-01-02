// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The keyboard is in the agent's list of background agents while a message waits (#3212). wavesrv brings it back to the prompt, one
// Up at a time (pkg/molten/termupdate/agentlist.go, which decides), and each one needs a fresh reading of the rendered screen:
// this reads it again and again while there is something to tell. It types nothing.

import type { PromptSeenAnswer } from "./live-proof";

// The row the keyboard is on and how many there are, or that it is back in the prompt. must match AgentListWord in
// pkg/molten/termupdate/agentlist.go
export type ListWord = { row: number; rows: number } | { left: true };

export type ListHost = {
    // The answer's mark goes back with the next reading.
    tell: (mark: string, word: ListWord) => Promise<PromptSeenAnswer>;
    // What the screen shows now, read afresh: null for neither the list nor the prompt.
    reads: () => ListWord;
    drawn: (run: (whole: boolean) => void) => void;
    after: (ms: number, run: () => void) => () => void;
};

export const ListEveryMs = 250;
// A list that keeps the keyboard, or a developer who uses it, is looked at less often after this many rounds.
export const ListQuickRounds = 60;
export const ListSlowMs = 2000;
const UnreachedMs = 3000;

export class ListReader {
    host: ListHost;
    private round = 0;
    private runs = false;
    private told = 0;
    private mark = "";
    private cancel: () => void = null;

    constructor(host: ListHost) {
        this.host = host;
    }

    // At each reading of the screen: whether there is something to tell.
    see(wanted: boolean) {
        if (wanted === this.runs) {
            return;
        }
        this.stop();
        if (wanted) {
            this.runs = true;
            this.look(this.round);
        }
    }

    stop() {
        this.round++;
        this.runs = false;
        this.told = 0;
        this.mark = "";
        this.cancel?.();
        this.cancel = null;
    }

    private later(round: number, ms: number) {
        if (round === this.round) {
            this.cancel = this.host.after(ms, () => this.look(round));
        }
    }

    // The mark was given before the screen is read: a key typed since makes the word worth nothing.
    private look(round: number) {
        this.host.drawn((whole) => {
            if (round !== this.round) {
                return;
            }
            const word = whole ? this.host.reads() : null;
            const every = ++this.told > ListQuickRounds ? ListSlowMs : ListEveryMs;
            if (word == null) {
                this.later(round, every);
                return;
            }
            this.host.tell(this.mark, word).then(
                (answer) => {
                    if (round === this.round) {
                        this.mark = answer?.mark ?? "";
                        this.later(round, every);
                    }
                },
                () => this.later(round, UnreachedMs)
            );
        });
    }
}
