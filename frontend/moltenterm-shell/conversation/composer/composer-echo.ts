// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// "Sent" only once the agent took the message (FR-CONV-003, #3070): wavesrv says Enter was pressed, and the message counts as
// sent when the session's own record shows it, a message of the developer or one the agent holds for its next turn, with the
// same words, dated after the key. Pure: the window's model asks it with what it holds.

import type { ConvTurn } from "../conversation-model";

// The agent dates its record with the clock of the same computer; a little slack keeps a record written in the instant
// before the window read the time of the key. Two messages written one after the other are further apart than this, and an
// item that served a message is never given to another (claimed).
export const EchoSlackMs = 500;

// The agent records a message as it takes it, so the record that shows a message is dated within moments of the key. A record
// of the same words dated much later is not that message: it is another one, typed by someone else in the terminal, and it
// must not stand for a message that never landed (the review of #3088). What the records cannot tell apart: a person who
// types the same words in the terminal within this window of a message that never landed.
export const EchoWindowMs = 30000;

// What a message says to the session: the characters wavesrv types (no control character but the line feed, which the
// paste keeps), and its words with one space between them, as the timeline compares them.
export function echoText(text: string): string {
    const typed = (text ?? "")
        .replace(/\r\n?/g, "\n")
        // eslint-disable-next-line no-control-regex
        .replace(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/g, "");
    return typed.split(/\s+/).filter(Boolean).join(" ");
}

export type EchoWanted = {
    id: string;
    // echoText of the message.
    norm: string;
    // When wavesrv pressed Enter, Unix milliseconds.
    sentAt: number;
};

type Candidate = { key: string; at: number; norm: string; cut: boolean };

function candidatesOf(turns: ConvTurn[], since: number, claimed: ReadonlySet<string>): Candidate[] {
    const found: Candidate[] = [];
    for (let t = turns.length - 1; t >= 0; t--) {
        const items = turns[t].items ?? [];
        let reachedOlder = false;
        for (let i = items.length - 1; i >= 0; i--) {
            const item = items[i];
            if (item.at != null && item.at < since) {
                reachedOlder = true;
                break;
            }
            if ((item.kind !== "user" && item.kind !== "queued") || item.at == null || claimed.has(item.key)) {
                continue;
            }
            const norm = echoText(item.text);
            if (norm !== "") {
                found.push({ key: item.key, at: item.at, norm, cut: item.cut === true });
            }
        }
        if (reachedOlder) {
            break;
        }
    }
    return found.reverse();
}

function sameWords(candidate: Candidate, wanted: EchoWanted): boolean {
    // The timeline shortens a very long message to its cap: what it kept is the start of what was sent.
    return candidate.cut ? wanted.norm.startsWith(candidate.norm) : candidate.norm === wanted.norm;
}

// The item that shows each message, by the message's id: a message of the developer or a queued one, with the same words,
// dated after the key. The messages are taken in the order they were sent, each given the earliest item that shows it. An
// item already given to a message (claimed) shows no other, and a message with no such item is not in the answer.
export function findEchoes(
    wanted: EchoWanted[],
    turns: ConvTurn[],
    claimed: ReadonlySet<string> = new Set()
): Map<string, string> {
    const answer = new Map<string, string>();
    if (wanted.length === 0 || turns == null || turns.length === 0) {
        return answer;
    }
    const since = Math.min(...wanted.map((w) => w.sentAt)) - EchoSlackMs;
    const candidates = candidatesOf(turns, since, claimed);
    const taken = new Set<string>();
    for (const w of [...wanted].sort((a, b) => a.sentAt - b.sentAt)) {
        const hit = candidates.find(
            (c) =>
                !taken.has(c.key) &&
                c.at >= w.sentAt - EchoSlackMs &&
                c.at <= w.sentAt + EchoWindowMs &&
                sameWords(c, w)
        );
        if (hit != null) {
            taken.add(hit.key);
            answer.set(w.id, hit.key);
        }
    }
    return answer;
}
