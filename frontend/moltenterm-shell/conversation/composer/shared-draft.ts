// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The draft of a terminal as a window's message field takes part in it (#3197). The draft is wavesrv's
// (pkg/molten/termupdate/draftdesk.go): one per terminal, shown by every window on it and handed to the agent's prompt and back
// when the display switches. The window never says what the draft is, only what the writer changed in the text it showed, so
// that what another window or the terminal wrote meanwhile stays.
//
// The rules that keep every word:
//   - one question is out at a time, and a change says which answer it follows: one that arrived while its answer was lost is not
//     made twice;
//   - what comes back is shown only while the field holds nothing that wavesrv was not told;
//   - what the field then holds is what was agreed on, so that an image or a character it cannot show is never taken out;
//   - a message that leaves goes with the change that puts it in the draft, and nothing else is told until its answer is there.
//
// No text is ever written in a log.

import { globalStore } from "@/app/store/jotaiStore";
import { atom, PrimitiveAtom } from "jotai";
import type { ServerText } from "../../i18n/server-text";
import type { Look } from "../look-model";
import { EndsInWord, isImageMark, type SpelledPart, StartsWithWord } from "./composer-marks";
import type { OutboxAsk, OutboxItem, OutboxRead } from "./outbox";

// must match DraftImage in pkg/molten/termupdate/drafttext.go. id: the copy MoltenTerm has. n: the number of an image that only
// the agent's prompt holds; gone: it holds it no more.
export type SharedImage = {
    id?: string;
    n?: number;
    gone?: boolean;
    mime?: string;
    bytes?: number;
    width?: number;
    height?: number;
    name?: string;
    page?: string;
    // Why the agent did not take it: wavesrv says it, a window never does.
    refused?: string;
};

// must match DraftText in pkg/molten/termupdate/draftdesk.go: one ImageSlot (composer-marks.ts) in text for each of images.
export type SharedText = { text: string; images?: SharedImage[] };

// must match DraftEdit in pkg/molten/termupdate/draftdesk.go
export type SharedEdit = { client: string; seq: number; heard: number; was: SharedText; now: SharedText };

// must match the DraftBehind constants in pkg/molten/termupdate/draftdesk.go: why one side holds what the other does not.
export type DraftBehind = "" | "unread" | "older" | "waiting" | "unsent";

// must match DraftView in pkg/molten/termupdate/draftdesk.go
export type SharedView = SharedText & {
    rev: number;
    behind?: DraftBehind;
    // The agent recorded other words than those of the message sent at that time (ConversationSendResult.sentat).
    differs?: number;
    // What was kept for this terminal could not be read: its file is put aside.
    aside?: boolean;
    // The disk does not take the last changes: they would be lost if the app stopped.
    unkept?: boolean;
    // The messages that wait for the agent, in their order, and those it took last (outbox.ts).
    outbox?: OutboxItem[];
    read?: OutboxRead[];
    // Why a message that was to be sent stays in the field.
    refused?: { reason?: string; message?: string; messagetext?: ServerText };
};

export type DraftDeps = {
    // Makes a change, says which display the terminal switched to, asks for a refused image to be laid again or for something of the
    // outbox, and gives the draft.
    ask: (edit: SharedEdit, shows: Look, retry?: string, out?: OutboxAsk) => Promise<SharedView>;
    // heard is called with the revision of each change of the draft, until the returned function is.
    follow: (heard: (rev: number) => void) => () => void;
};

// The field of the window, as the draft sees it.
export type DraftField = {
    read: () => SharedText;
    // An image of the field is still being kept, or an input method is at work in it: the field is not written, and the switch to
    // the terminal waits for the image.
    busy: () => boolean;
    show: (view: SharedView) => void;
    // The messages that wait, told before the field shows what one of them gave back.
    waits?: (view: SharedView) => void;
    // What became of a message whose answer was lost: it is in the draft, so it did not leave; or it is not.
    found: (inDraft: boolean) => void;
    // See SharedView.differs: said again with each answer.
    differs: (sentAt: number) => void;
    // See SharedView.aside: said again with each answer.
    aside: () => void;
    // See SharedView.unkept: told with each answer.
    unkept?: (now: boolean) => void;
};

export const TellAfterMs = 400;
const RetryMaxMs = 5000;
const NoText: SharedText = { text: "" };

// What tells an image from another. must match DraftImage.key in pkg/molten/termupdate/drafttext.go
export function imageKey(image: SharedImage): string {
    if (image.id) {
        return image.id;
    }
    return `${image.gone ? "gone" : ""}#${image.n ?? 0}`;
}

const PromptKey = /^(gone)?#(\d+)$/;

// An image that MoltenTerm has a copy of, by its key.
export function isKeptKey(key: string): boolean {
    return key !== "" && !PromptKey.test(key);
}

export function ofKey(key: string): SharedImage {
    const prompt = PromptKey.exec(key);
    if (prompt == null) {
        return { id: key };
    }
    return { n: Number(prompt[2]), ...(prompt[1] ? { gone: true } : {}) };
}

function keysOf(text: SharedText): string[] {
    return (text.images ?? []).map(imageKey);
}

export function sameText(a: SharedText, b: SharedText): boolean {
    return a.text === b.text && keysOf(a).join(" ") === keysOf(b).join(" ");
}

function joined(a: SharedText, b: SharedText): SharedText {
    if (b.text.trim() === "") {
        return a;
    }
    return { text: `${a.text}\n${b.text}`, images: [...(a.images ?? []), ...(b.images ?? [])] };
}

function holds(draft: SharedText, message: SharedText): boolean {
    const keys = keysOf(draft);
    return draft.text.includes(message.text.trim()) && keysOf(message).every((key) => keys.includes(key));
}

function isHigh(unit: number): boolean {
    return unit >= 0xd800 && unit < 0xdc00;
}

// The one stretch of the field to write over so that its parts read as target. Everything before and after it stays as it is in
// the field, the agents by their marks: one whose words change goes whole. null: they read so already.
export function changeTo(parts: SpelledPart[], target: string): { from: number; to: number; text: string } {
    const words = parts.map((part) => part.words).join("");
    if (words === target) {
        return null;
    }
    const most = Math.min(words.length, target.length);
    let head = 0;
    while (head < most && words[head] === target[head]) {
        head++;
    }
    if (head > 0 && isHigh(words.charCodeAt(head - 1))) {
        head--;
    }
    const first = startsAt(parts, head, target);
    head = first.at;
    let tail = 0;
    while (tail < most - head && words[words.length - 1 - tail] === target[target.length - 1 - tail]) {
        tail++;
    }
    if (tail > 0 && isHigh(words.charCodeAt(words.length - tail - 1))) {
        tail--;
    }
    const last = endsAt(parts, words.length - tail, target, target.length - words.length);
    tail = words.length - last.at;
    return { from: first.place, to: Math.max(first.place, last.place), text: target.slice(head, target.length - tail) };
}

type Place = { at: number; place: number };

// A mark says where an agent's name ends, and words do not: beside a word it is read with a space that is not in the field
// (spelledParts). A change beside an agent writes that space itself, and one whose letters would go on with the name takes the
// agent with it, since the name that is read there is another's.
function isAgentPart(part: SpelledPart): boolean {
    return !part.plain && part.words !== "" && !isImageMark(part.words);
}

// Where a change that starts at this place of the words starts in the field: there, or before the mark it is in.
function startsAt(parts: SpelledPart[], at: number, target: string): Place {
    let start = 0;
    for (const part of parts) {
        const end = start + part.words.length;
        if (at === start && at < end) {
            return { at, place: part.from };
        }
        if (isAgentPart(part) && at <= end) {
            const name = start + part.words.trimEnd().length;
            return at < name || StartsWithWord.test(target.slice(name))
                ? startsAt(parts, start, target)
                : { at: name, place: part.to };
        }
        if (at < end) {
            return part.plain ? { at, place: part.from + at - start } : { at: start, place: part.from };
        }
        start = end;
    }
    return { at, place: parts.at(-1)?.to ?? 0 };
}

// The same for where it ends. longer: how much longer the target is than the words.
function endsAt(parts: SpelledPart[], at: number, target: string, longer: number): Place {
    let end = parts.reduce((sum, part) => sum + part.words.length, 0);
    for (const part of [...parts].reverse()) {
        const start = end - part.words.length;
        if (at === end && at > start) {
            return { at, place: part.to };
        }
        if (isAgentPart(part) && at >= start) {
            const name = end - part.words.trimStart().length;
            return at > name || EndsInWord.test(target.slice(0, name + longer))
                ? endsAt(parts, end, target, longer)
                : { at: name, place: part.from };
        }
        if (at > start) {
            return part.plain ? { at, place: part.from + at - start } : { at: end, place: part.to };
        }
        end = start;
    }
    return { at, place: 0 };
}

export class SharedDraft {
    deps: DraftDeps;
    field: DraftField;
    client = crypto.randomUUID();
    behindAtom = atom("") as PrimitiveAtom<DraftBehind>;
    private after: (ms: number, run: () => void) => () => void;
    // The text the field and wavesrv had last in common.
    private agreed = NoText;
    // The changes told, and the last one that had its answer. unsure: one is out whose answer never came.
    private seq = 0;
    private heard = 0;
    private unsure = false;
    // The newest draft that came, and the newest one heard of while a question is out.
    private rev = 0;
    private newest = 0;
    // The draft is to be read: it changed, or the field could not show it as it came.
    private stale = true;
    private shows: Look = null;
    // The refused images to try again, by their ids: one a call.
    private retries: string[] = [];
    // What the writer asked of the outbox, one a call.
    private outs: OutboxAsk[] = [];
    private asking = false;
    // A message is on its way. leaves counts them: what was asked before one left says nothing of the field after it.
    private leaving: { seq: number; was: SharedText; message: SharedText } = null;
    private leaves = 0;
    private paused = false;
    // The message whose answer was lost, until the draft says whether it holds it.
    private lost: { was: SharedText; message: SharedText } = null;
    private failures = 0;
    private cancel: () => void = null;
    private unfollow: () => void;
    private disposed = false;

    constructor(deps: DraftDeps, field: DraftField, after: (ms: number, run: () => void) => () => void) {
        this.deps = deps;
        this.field = field;
        this.after = after;
        this.unfollow = deps.follow((rev) => {
            if (rev > this.rev) {
                this.newest = Math.max(this.newest, rev);
                this.stale = true;
                this.now();
            }
        });
        this.now();
    }

    // The field changed. What is typed is told a few times a second at most.
    changed() {
        this.soon(TellAfterMs);
    }

    // The terminal shows this from now on: the draft follows it there. What the field holds goes first.
    follows(look: Look) {
        this.shows = look;
        this.now();
    }

    // The writer wants a refused image to be tried again.
    retry(id: string) {
        this.retries = [...this.retries.filter((other) => other !== id), id];
        this.now();
    }

    // The writer takes a message of the outbox back, or answers what is asked of it.
    asksOut(out: OutboxAsk) {
        this.outs = [...this.outs, out];
        this.now();
    }

    // Nothing says yet what became of the last message: another one waits.
    unsettled(): boolean {
        return this.lost != null;
    }

    // A message leaves the field, which is emptied next: what its call carries. Every word of the field is the message's.
    leave(): SharedEdit {
        this.leaves++;
        this.seq++;
        const message = this.field.read();
        this.leaving = { seq: this.seq, was: this.agreed, message };
        this.agreed = NoText;
        return { client: this.client, seq: this.seq, heard: this.heard, was: this.leaving.was, now: message };
    }

    // The call of the message is over. Answered, the draft holds what it left: the message, if it was refused. Not answered,
    // wavesrv is told once more of the message, as of a change whose answer was lost: the draft then says what it holds of it.
    settled(answered: boolean) {
        const { seq, was, message } = this.leaving;
        this.leaving = null;
        if (answered) {
            this.heard = seq;
            this.unsure = false;
        } else {
            this.lost = { was, message };
            this.unsure = true;
        }
        this.stale = true;
        this.now();
    }

    // A message that left goes once more: it is put in the draft beside what the field holds, as another window would, and nothing
    // is told nor shown until its call is over.
    leaveAgain(message: SharedText): SharedEdit {
        this.leaves++;
        this.paused = true;
        return { client: crypto.randomUUID(), seq: 1, heard: 0, was: NoText, now: message };
    }

    settledAgain() {
        this.paused = false;
        this.stale = true;
        this.now();
    }

    dispose() {
        this.disposed = true;
        this.cancel?.();
        this.unfollow?.();
    }

    private soon(ms: number) {
        if (this.cancel != null || this.disposed) {
            return;
        }
        this.cancel = this.after(ms, () => {
            this.cancel = null;
            void this.tell();
        });
    }

    private now() {
        this.cancel?.();
        this.cancel = null;
        void this.tell();
    }

    private async tell() {
        if (this.asking || this.leaving != null || this.paused || this.disposed) {
            return;
        }
        if (this.shows === "terminal" && this.field.busy()) {
            this.soon(TellAfterMs);
            return;
        }
        const held = this.field.read();
        const { shows, leaves, lost } = this;
        const [retry] = this.retries;
        const [out] = this.outs;
        const was = lost?.was ?? this.agreed;
        const now = lost == null ? held : joined(lost.message, held);
        const edits = this.unsure || !sameText(was, now);
        if (!edits && !this.stale && shows == null && retry == null && out == null) {
            return;
        }
        if (edits) {
            this.seq++;
        }
        const seq = this.seq;
        this.shows = null;
        this.retries = this.retries.slice(1);
        this.outs = this.outs.slice(1);
        this.stale = false;
        this.newest = 0;
        this.asking = true;
        let view: SharedView = null;
        try {
            view = await this.deps.ask(
                edits ? { client: this.client, seq, heard: this.heard, was, now } : undefined,
                shows,
                retry,
                ...(out == null ? [] : [out])
            );
        } catch (e) {
            console.error("conversation draft", e);
        }
        this.asking = false;
        if (this.disposed) {
            return;
        }
        if (view == null) {
            this.shows = this.shows ?? shows;
            this.retries = retry == null ? this.retries : [retry, ...this.retries.filter((id) => id !== retry)];
            // Taken back twice, a message is taken back once. Sent twice, it may be asked about again in between: never by itself.
            this.outs = out?.cancel == null ? this.outs : [out, ...this.outs];
        }
        if (leaves !== this.leaves) {
            this.stale = true;
            this.now();
            return;
        }
        if (view == null) {
            this.unsure = this.unsure || edits;
            this.stale = true;
            this.failures++;
            this.soon(Math.min(TellAfterMs * 2 ** this.failures, RetryMaxMs));
            return;
        }
        this.failures = 0;
        this.heard = seq;
        this.unsure = false;
        this.agreed = held;
        this.rev = Math.max(this.rev, view.rev);
        globalStore.set(this.behindAtom, view.behind ?? "");
        if (lost != null) {
            this.lost = null;
            this.field.found(holds(view, lost.message));
        }
        // The news of a change comes before the answer that holds it.
        const missed = this.newest > view.rev;
        this.field.waits?.(view);
        this.show(view);
        if (view.differs > 0) {
            this.field.differs(view.differs);
        }
        this.field.unkept?.(view.unkept === true);
        if (view.aside) {
            this.field.aside();
        }
        if (this.shows != null || this.retries.length > 0 || this.outs.length > 0 || missed) {
            this.stale ||= missed;
            this.now();
        }
    }

    private show(view: SharedView) {
        const told = sameText(this.field.read(), this.agreed);
        this.stale = !sameText(view, this.agreed) && (this.field.busy() || !told);
        if (this.stale || !told) {
            this.soon(TellAfterMs);
            return;
        }
        this.field.show(view);
        this.agreed = this.field.read();
    }
}
