// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The window's side of Brokk's own terminal session (FR-BOSS-009, AC15, AC23 and AC99, #2003, #2033, #2382): his talk.
// There is one Brokk, so one conversation: wavesrv keeps it (pkg/molten/brokksession/talk.go), with the exchange, the
// state of the last message, the message waiting for him and the request his agent waits on, and follows his answers
// there. Every tab of every window and workspace is a page of its own; each one shows that same talk. A page reads it
// after each signal (TalkEvent, a revision number only) and after each of its own moves, and its atoms hold what it
// read. Nothing starts without a message the developer sends.
//
// What a page's own brainstorm listens to (his answers as they are read, the messages his agent took) is told in the
// page that sent the message alone, as it was before the talk moved to wavesrv: another page shows the exchange, and
// leaves the brainstorm's turns to the page that holds them.
//
// It is part of the bubble's up-front JavaScript: it imports nothing of the portrait.

import { atoms } from "@/app/store/global";
import { globalStore } from "@/app/store/jotaiStore";
import { waveEventSubscribeSingle } from "@/app/store/wps";
import { TabRpcClient } from "@/app/store/wshrpcutil";
import { atom, PrimitiveAtom } from "jotai";
import { TabActivity, whileShown } from "../tab-activity";
import { BossBubbleModel } from "./boss-store";
import { ExchangeItem, parseReply } from "./brokk-exchange-model";
import { BrokkHubModel } from "./brokk-hub-store";
import {
    AutoApproval,
    IdleTalk,
    PermissionAsk,
    PermitDecision,
    PermitStatus,
    QueuedMessage,
    SendingTalk,
    TalkState,
    talkStateOfWire,
    TalkStateWire,
} from "./brokk-talk-model";

// must match pkg/molten/brokksession/live.go and talk.go
export const SessionRouteId = "molten:brokk";
export const SessionCommand = "moltenbrokksession";
export const PermitCommand = "moltenbrokkpermit";
export const TalkCommand = "moltenbrokktalk";
export const TalkSayCommand = "moltenbrokktalksay";
export const TalkOpCommand = "moltenbrokktalkop";
export const SignInCommand = "moltenbrokksignin";
export const SignedInCommand = "moltenbrokksignedin";
export const TalkEvent = "molten:brokktalk";

const FindTimeoutMs = 8000;
// A claim of the text given back that did not reach wavesrv is asked again this many times, with the same claim.
const ClaimTries = 3;
// wavesrv waits up to 90 s for an agent just started to show its prompt, and may read the answer before to its end.
const SayTimeoutMs = 130000;
// A page whose talk window stays open says so again this often: wavesrv forgets an open window after 5 minutes.
const WindowRenewMs = 60000;
// A window that opens within this long of the developer's gesture was opened by it.
const GestureMs = 1500;

type Call = (command: string, data: Record<string, unknown>, timeoutMs: number) => Promise<any>;

// SignInTarget of pkg/molten/brokksession/signedout.go: agent is the runtime id ("claude"), profile its id in the sign-in
// catalog ("claude-code"), account an account id, "default" for the agent's usual folder, or "" when it cannot be told.
export type SignInTargetWire = { agent?: string; agentname?: string; profile?: string; account?: string };

const LiveCall: Call = (command, data, timeout) =>
    TabRpcClient.wshRpcCall(command, data, { route: SessionRouteId, timeout });

// His answer as it is read, for what follows his conversation (the brainstorm of FR-BOSS-010, #2246): the message it
// answers, what he has written so far, its turn in his transcript, and whether his agent is done with it.
export type AnswerRead = {
    id: string;
    // What the developer typed, and only that: it is what the exchange shows and saves as his words.
    you: string;
    // What his agent was given when that is more than he typed (the lead, the note of his graph changes, #3108).
    sent?: string;
    markdown: string;
    turn: number;
    final: boolean;
    // The conversation the message was written in; a session left sends it too, though it shows nowhere.
    conversation?: ConversationKey;
    // What this page said the message was written for (setTagger), given back with its answer: the brainstorm saves the
    // exchange where it was written, whatever it shows by now (#3108).
    tag?: string;
};

export type AnswerListener = (answer: AnswerRead) => void;
export type TakenListener = (id: string, conversation: ConversationKey, tag?: string) => void;

// What a page says of the message it sends, from the conversation it is written in; nothing for a message that is no
// brainstorm's.
export type Tagger = (conversation: ConversationKey) => string | undefined;

// The conversations of his talk window (FR-BOSS-010 AC24, #2285): his ordinary one, and the brainstorm's, which never
// shows in the other.
export type ConversationKey = "main" | "brainstorm";

// must match TalkEntry and TalkView in pkg/molten/brokksession/talk.go
export type TalkEntry = {
    id: string;
    role: "you" | "brokk";
    text?: string;
    sent?: string;
    markdown?: string;
    turn?: number;
    at: number;
    final?: boolean;
    still?: boolean;
    taken?: boolean;
    origin?: string;
    cut?: boolean;
    // With the answers of a session left (TalkView.left): the conversation the message was written in.
    conversation?: ConversationKey;
    tag?: string;
};

export type TalkView = {
    rev: number;
    instance: string;
    conversation: ConversationKey;
    main: TalkEntry[];
    brainstorm: TalkEntry[];
    // The exchanges of the sessions left whose answer is still read or not saved yet (#3108): they show in no window; the
    // page that sent each one hears its answer, to save it, and says when it did.
    left?: TalkEntry[];
    // The epoch of the session of the conversation on screen: a message names it, so that one written for a session left
    // since goes nowhere (#3108).
    epoch?: number;
    blocks?: string[];
    state: TalkStateWire;
    waiting?: { text: string; since: number; conversation: ConversationKey }[];
    returned?: Partial<Record<ConversationKey, string>>;
    lead?: string;
    leadresume?: string;
    permission?: PermissionAsk;
    permissiongone?: boolean;
    approved?: AutoApproval[];
    unseen?: string;
    blockid?: string;
    inflight?: ConversationKey[];
};

// The same state read again draws nothing again.
function sameTalkState(a: TalkState, b: TalkState): boolean {
    return (
        a.phase === b.phase &&
        a.reason === b.reason &&
        a.agentName === b.agentName &&
        a.started === b.started &&
        a.reply === b.reply &&
        a.where?.blockid === b.where?.blockid &&
        a.where?.tabid === b.where?.tabid &&
        a.where?.workspaceid === b.where?.workspaceid
    );
}

// What a page has told its listeners of an entry: an answer's words, its turn and whether it was complete.
function heardOf(entry: TalkEntry): string {
    return `${entry.turn ?? 0}|${entry.final === true}|${entry.markdown ?? ""}`;
}

// The exchange as the window shows it, the items kept as they were while their entry did not change.
export function itemsOf(entries: TalkEntry[], before: ExchangeItem[]): ExchangeItem[] {
    const known = new Map<string, ExchangeItem>((before ?? []).map((item) => [`${item.role}:${item.id}`, item]));
    let same = (before?.length ?? -1) === (entries?.length ?? 0);
    const items = (entries ?? []).map((entry, i) => {
        const prior = known.get(`${entry.role}:${entry.id}`);
        const item = itemOf(entry, prior);
        same = same && item === before[i];
        return item;
    });
    return same ? before : items;
}

function itemOf(entry: TalkEntry, prior: ExchangeItem): ExchangeItem {
    if (entry.role === "you") {
        const text = entry.text ?? "";
        if (prior?.role === "you" && prior.text === text && prior.at === entry.at) {
            return prior;
        }
        return { id: entry.id, role: "you", text, at: entry.at };
    }
    const final = entry.final === true;
    const parsed = parseReply(entry.markdown ?? "", final);
    const actions = final && entry.still !== true && entry.cut !== true ? parsed.actions : [];
    const cut = entry.cut === true;
    if (
        prior?.role === "brokk" &&
        prior.text === parsed.text &&
        prior.final === final &&
        prior.turn === (entry.turn ?? 0) &&
        prior.tone === parsed.tone &&
        (prior.cut === true) === cut &&
        prior.actions.length === actions.length
    ) {
        return prior;
    }
    return {
        id: entry.id,
        role: "brokk",
        text: parsed.text,
        actions,
        at: entry.at,
        turn: entry.turn ?? 0,
        final,
        tone: parsed.tone,
        cut,
    };
}

export class BrokkSession {
    private static instance: BrokkSession = null;

    // The status of the last message, for the notes of the window.
    stateAtom = atom(IdleTalk) as PrimitiveAtom<TalkState>;
    // The developer's messages and his answers in the conversation on screen, oldest first, for as long as MoltenTerm
    // runs.
    exchangeAtom = atom([]) as PrimitiveAtom<ExchangeItem[]>;
    // Which conversation the window shows (#2285).
    conversationAtom = atom("main") as PrimitiveAtom<ConversationKey>;
    // His answer that changed while no window had the talk open: his line under the square (AC25). Null when seen.
    unseenIdAtom = atom(null) as PrimitiveAtom<string>;
    // What his agent asks the developer now, a permission or a question, answered in his talk window (#2257, AC100).
    permissionAtom = atom(null) as PrimitiveAtom<PermissionAsk>;
    // The developer's answer did not reach it: the request was over (answered in his terminal, or no longer asked).
    permissionGoneAtom = atom(false) as PrimitiveAtom<boolean>;
    // What boss:autoapprove let through, each shown once as a line in his talk window.
    approvedAtom = atom([]) as PrimitiveAtom<AutoApproval[]>;
    // The message waiting for him in the conversation on screen (#2284, #2285); null when none waits there.
    queuedAtom = atom(null) as PrimitiveAtom<QueuedMessage>;
    // Text a Cancel or a failure gave back to the field of the conversation on screen, until a field takes it.
    returnedAtom = atom(null) as PrimitiveAtom<string>;
    // The idea of a `/brainstorm idea` typed in the search field that his agent could not take: the search field is empty
    // by then, so it goes to the talk field, which takes it when it shows (#3108).
    givenBackAtom = atom(null) as PrimitiveAtom<string>;

    private call: Call = LiveCall;
    private instanceId: string = null;
    private rev = -1;
    private view: TalkView = null;
    private reading: Promise<void> = null;
    private readAgain = false;
    private started = 0;
    private stopSignal: () => void = null;
    private answerListeners = new Set<AnswerListener>();
    private takenListeners = new Set<TakenListener>();
    private tagger: Tagger = null;
    // What this page told its listeners, by entry; filled silently by the first reading.
    private heard = new Map<string, string>();
    // The moves of the brainstorm go in the order they were made, and a message after them.
    private moves: Promise<unknown> = Promise.resolve();
    private lead = "";
    private leadResume = "";
    // The conversation returnedAtom's text was given back to, the claims of the text a field took, and the ones whose answer
    // never reached this page (takeReturned).
    private offeredFor: ConversationKey = "main";
    private claimSeq = 0;
    private unreached: { id: string; conversation: ConversationKey }[] = [];
    private windowOpen = false;
    private gestureAt = 0;
    private beginOnOpen = false;
    private windowTimer: () => void = null;
    private clearing = false;

    static getInstance(): BrokkSession {
        if (BrokkSession.instance == null) {
            BrokkSession.instance = new BrokkSession();
        }
        return BrokkSession.instance;
    }

    static resetInstance(): void {
        BrokkSession.instance?.stop();
        BrokkSession.instance = null;
    }

    // Tests give a call of their own.
    useCall(call: Call): void {
        this.call = call;
    }

    // This page, by its tab: its listeners alone hear what it sent.
    private origin(): string {
        return globalStore.get(atoms.staticTabId) ?? "";
    }

    // Each reading of his answer to a message this page sent, while it comes in and once it is complete. Returns the
    // stop.
    listenAnswers(listener: AnswerListener): () => void {
        this.answerListeners.add(listener);
        return () => this.answerListeners.delete(listener);
    }

    // Each message this page sent that his agent took, by the id its answer will carry and the conversation it was
    // written in, before any word of it (the brainstorm notes where it began, #2284, #2285). Returns the stop.
    listenTaken(listener: TakenListener): () => void {
        this.takenListeners.add(listener);
        return () => this.takenListeners.delete(listener);
    }

    // What this page says of each message it sends (see Tagger): wavesrv keeps it with the message and its answer, whatever
    // the page shows when they come back.
    setTagger(tagger: Tagger): void {
        this.tagger = tagger;
    }

    // Starts reading the talk: at once, after each signal, and when the page comes back in view (a signal may have been
    // missed while it was away). Returns the stop.
    start(): () => void {
        this.started++;
        if (this.started === 1) {
            try {
                this.stopSignal = waveEventSubscribeSingle({
                    eventType: TalkEvent as WaveEventName,
                    handler: (event) => this.signal((event?.data as { rev?: number })?.rev),
                });
            } catch (e) {
                console.log("brokk session: no event bus", e);
            }
            globalThis.document?.addEventListener("visibilitychange", this.onVisibility);
            void this.refresh();
        }
        return () => {
            this.started--;
            if (this.started === 0) {
                this.stop();
            }
        };
    }

    private stop(): void {
        this.stopSignal?.();
        this.stopSignal = null;
        globalThis.document?.removeEventListener("visibilitychange", this.onVisibility);
        this.setWindowTimer(false);
    }

    private onVisibility = () => {
        if (globalThis.document?.visibilityState === "visible") {
            void this.refresh();
        }
        this.tellWindow();
    };

    private signal(rev: number): void {
        if (typeof rev === "number" && this.instanceId != null && rev <= this.rev) {
            return;
        }
        void this.refresh();
    }

    // Reads the talk, one reading at a time: a signal during a reading reads once more after it.
    refresh(): Promise<void> {
        if (this.reading != null) {
            this.readAgain = true;
            return this.reading;
        }
        this.reading = this.readLoop();
        return this.reading;
    }

    // The loop ends and lets the next signal read in the same step: a signal never falls between them.
    private async readLoop(): Promise<void> {
        try {
            do {
                this.readAgain = false;
                try {
                    this.apply(await this.call(TalkCommand, {}, FindTimeoutMs));
                } catch (e) {
                    console.log("brokk session: his talk could not be read", e);
                }
            } while (this.readAgain);
        } finally {
            this.reading = null;
        }
    }

    // A talk read from wavesrv; an older one than the page has is dropped. A restarted wavesrv counts its revisions from
    // 0 again, so only a talk of the same wavesrv is compared.
    apply(view: TalkView): void {
        if (view == null || typeof view.rev !== "number") {
            return;
        }
        const sameServer = view.instance === this.instanceId;
        if (sameServer && view.rev < this.rev) {
            return;
        }
        const first = this.instanceId == null;
        this.instanceId = view.instance;
        this.rev = view.rev;
        this.view = view;
        this.tell(view, first || !sameServer);
        const key: ConversationKey = view.conversation === "brainstorm" ? "brainstorm" : "main";
        const entries = key === "brainstorm" ? view.brainstorm : view.main;
        if (globalStore.get(this.conversationAtom) !== key) {
            globalStore.set(this.conversationAtom, key);
        }
        const before = globalStore.get(this.exchangeAtom);
        const items = itemsOf(entries ?? [], before);
        if (items !== before) {
            globalStore.set(this.exchangeAtom, items);
        }
        const state = talkStateOfWire(view.state);
        if (!sameTalkState(globalStore.get(this.stateAtom), state)) {
            globalStore.set(this.stateAtom, state);
        }
        const mine = (view.waiting ?? []).find((w) => w.conversation === key);
        const queued = globalStore.get(this.queuedAtom);
        if (mine == null) {
            globalStore.set(this.queuedAtom, null);
        } else if (queued?.text !== mine.text || queued?.since !== mine.since) {
            globalStore.set(this.queuedAtom, { text: mine.text, since: mine.since });
        }
        this.offeredFor = key;
        globalStore.set(this.returnedAtom, view.returned?.[key] ?? null);
        if (this.unreached.length > 0) {
            this.retryUnreached();
        }
        const ask = view.permission ?? null;
        if (globalStore.get(this.permissionAtom)?.id !== ask?.id) {
            globalStore.set(this.permissionAtom, ask);
        }
        globalStore.set(this.permissionGoneAtom, view.permissiongone === true);
        const approved = view.approved ?? [];
        if (approved.length !== globalStore.get(this.approvedAtom).length) {
            globalStore.set(this.approvedAtom, approved);
        }
        globalStore.set(this.unseenIdAtom, view.unseen || null);
        this.lead = view.lead ?? "";
        this.leadResume = view.leadresume ?? "";
        if (view.blockid) {
            globalStore.set(BrokkHubModel.getInstance().sessionBlockAtom, view.blockid);
        }
        // A page that shows the talk open sees his answer: his line goes. A hidden page says nothing of it.
        if (view.unseen && this.windowOpen && this.visible()) {
            this.tellWindow();
        }
    }

    private visible(): boolean {
        return globalThis.document == null || globalThis.document.visibilityState !== "hidden";
    }

    // Tells this page's listeners what changed in the messages it sent; the first reading only learns what is there.
    private tell(view: TalkView, silent: boolean): void {
        const origin = this.origin();
        for (const lane of ["main", "brainstorm", "left"] as const) {
            const entries = (lane === "brainstorm" ? view.brainstorm : lane === "left" ? view.left : view.main) ?? [];
            for (const entry of entries) {
                if (!entry.origin || entry.origin !== origin) {
                    continue;
                }
                // An exchange of a session left is read where its message was written.
                const key: ConversationKey = lane === "left" ? (entry.conversation ?? "brainstorm") : lane;
                const mark = `${entry.role}:${entry.id}`;
                const now = entry.role === "you" ? (entry.taken ? "taken" : "sent") : heardOf(entry);
                if (this.heard.get(mark) === now) {
                    continue;
                }
                const was = this.heard.get(mark);
                this.heard.set(mark, now);
                if (silent) {
                    continue;
                }
                if (entry.role === "you") {
                    if (entry.taken && was !== "taken") {
                        this.takenListeners.forEach((listener) =>
                            this.safely(() => listener(entry.id, key, entry.tag || undefined))
                        );
                    }
                    continue;
                }
                const asked = entries.find((e) => e.role === "you" && e.id === entry.id);
                const answer: AnswerRead = {
                    id: entry.id,
                    you: asked?.text ?? "",
                    sent: asked?.sent || undefined,
                    markdown: entry.markdown ?? "",
                    turn: entry.turn ?? 0,
                    final: entry.final === true,
                    conversation: key,
                    tag: asked?.tag || undefined,
                };
                this.answerListeners.forEach((listener) => this.safely(() => listener(answer)));
            }
        }
    }

    private safely(fn: () => void): void {
        try {
            fn();
        } catch (e) {
            console.log("brokk session: a listener of his talk failed", e);
        }
    }

    private async op(data: Record<string, unknown>): Promise<string> {
        try {
            const result = await this.call(TalkOpCommand, data, FindTimeoutMs);
            this.apply(result?.view);
            return result?.text ?? null;
        } catch (e) {
            console.log("brokk session: a move on his talk did not go", data.op, e);
            return null;
        }
    }

    // A move of the brainstorm, after the ones before it.
    private move(data: Record<string, unknown>): Promise<string> {
        const next = this.moves.then(() => this.op(data));
        this.moves = next.catch(() => null);
        return next;
    }

    // The words the developer's next message starts with (setLead): the brainstorm puts the note of their graph changes
    // after its own (#2247).
    leadOf(): string {
        return this.lead;
    }

    // resume: the file of his folder the lead tells his agent to read (a resumed brainstorm's brief). A lead that changes
    // without naming one keeps the one it had, unless it ends (an empty lead names none), so the note of the developer's
    // graph changes never drops it.
    setLead(lead: string, resume?: string): void {
        this.lead = lead ?? "";
        this.leadResume = this.lead === "" ? "" : (resume ?? this.leadResume);
        void this.move({ op: "lead", text: this.lead, resume: this.leadResume || undefined });
    }

    leadResumeOf(): string {
        return this.leadResume;
    }

    // A line of his that MoltenTerm says for him, with no message behind it (the brainstorm's opening, #2246).
    addLocalLine(text: string): void {
        void this.move({ op: "local", text });
    }

    // The conversation of a brainstorm the developer moved to (#2248), each line as it was kept.
    showConversation(turns: { role: string; text: string; at: number }[]): void {
        void this.move({ op: "show", turns: turns ?? [] });
    }

    // A message of `key`'s conversation waits for him, or is still answered (#2285).
    hasInFlight(key: ConversationKey): boolean {
        return this.view?.inflight?.includes(key) === true;
    }

    // The developer moved to another brainstorm (#2248): the answer still coming belongs to the one left. Its session is
    // left too: it ends once that answer is read and saved, and the next message of the new brainstorm starts another
    // (#3108).
    stopFollowing(): void {
        void this.move({ op: "stop", epoch: this.epochOn("brainstorm") });
    }

    // The epoch of the session of a conversation as this page knows it, for a leave: another window's leave of the same
    // session moved it on, and a second one must not take the session a message started since.
    private epochOn(key: ConversationKey): number | undefined {
        return this.view?.conversation === key && this.view.epoch ? this.view.epoch : undefined;
    }

    // The developer is done with the session of a conversation (the brainstorm closed, #3108): no message reaches it any
    // more, the answer still coming is read to its end, and the next message starts a new session. detach: the
    // conversation on screen is replaced, so the answer still coming shows nowhere.
    leave(key: ConversationKey, detach = false): void {
        void this.move({ op: "leave", conversation: key, detach, epoch: this.epochOn(key) });
    }

    // This page saved the final answer of a message it sent: the session of that message, when it was left, can end.
    saved(id: string): void {
        void this.move({ op: "saved", key: id });
    }

    // This page saved the answer of a message of a session left in the brainstorm on screen (it was opened again since): the
    // exchange shows in that conversation, once, at its place by time.
    attach(id: string): void {
        void this.move({ op: "attach", key: id });
    }

    // The developer's own gesture (a click or a Tab into the field, a menu or a palette action) that is about to open the
    // talk window. Only a window opened right after one begins a new ordinary talk (#3108, AC-2): a refocus of the
    // operating system, a tab or workspace switch, or the window folding by itself never does.
    noteGesture(): void {
        this.gestureAt = Date.now();
    }

    // The window moves to another conversation (FR-BOSS-010 AC24, #2285); `carry` names a message whose exchange moves
    // with it (his answer that opened the brainstorm).
    switchConversation(key: ConversationKey, opts: { carry?: string; fresh?: boolean } = {}): void {
        void this.move({ op: "switch", conversation: key, carry: opts.carry ?? "", fresh: opts.fresh === true });
    }

    // The developer moved to another brainstorm (#2285): a message still waiting from the one left comes back.
    returnWaiting(key: ConversationKey): void {
        void this.move({ op: "return", conversation: key });
    }

    // The scripted replay of a brainstorm (dev and local builds, #2246), read the way a real answer is.
    replayStep(key: string, you: string, markdown: string, turn: number, final: boolean): void {
        void this.move({ op: "replay", key, you, markdown, turn, final, origin: this.origin() });
    }

    // Finds the session a restart left, so that the ring turns for it. Starts nothing.
    async find(): Promise<void> {
        try {
            const result = await this.call(SessionCommand, {}, FindTimeoutMs);
            if (result?.status === "ready" && result.blockid) {
                globalStore.set(BrokkHubModel.getInstance().sessionBlockAtom, result.blockid);
            }
        } catch (e) {
            console.log("brokk session: not found", e);
        }
    }

    // Where "Sign in again" goes (FR-BOSS-018): the agent and the account of the session of the talk he is in (the kind of the
    // talk goes with it), else the agent a start would use and its account in this window's workspace; never a token or an
    // address. Empty when no agent can start, or the call did not answer.
    async signInTarget(): Promise<SignInTargetWire> {
        try {
            const result = await this.call(
                SignInCommand,
                {
                    kind: globalStore.get(this.conversationAtom),
                    workspaceid: globalStore.get(atoms.workspace)?.oid ?? "",
                },
                FindTimeoutMs
            );
            return result ?? {};
        } catch (e) {
            console.log("brokk session: the sign-in could not be asked", e);
            return {};
        }
    }

    // The developer signed in again: a session of his whose agent reported its sign-in refused is left at the next message.
    // False: wavesrv did not answer, so nothing is said to be done.
    async signedIn(): Promise<boolean> {
        try {
            await this.call(SignedInCommand, {}, FindTimeoutMs);
            return true;
        } catch (e) {
            console.log("brokk session: the sign-in could not be told", e);
            return false;
        }
    }

    // The talk window opens or folds: while a page shows it open, his answers are seen there, and his line under the
    // square is for the answers nobody saw (AC25).
    setWindowOpen(open: boolean): void {
        if (this.windowOpen === open) {
            return;
        }
        this.windowOpen = open;
        this.beginOnOpen = open && this.gestureAt > 0 && Date.now() - this.gestureAt < GestureMs;
        this.gestureAt = 0;
        this.setWindowTimer(open);
        this.tellWindow();
    }

    private setWindowTimer(on: boolean): void {
        this.windowTimer?.();
        this.windowTimer = null;
        if (on) {
            this.windowTimer = TabActivity.getInstance().every(
                whileShown(WindowRenewMs),
                () => this.tellWindow(),
                "brokk-talk-window"
            );
        }
    }

    private tellWindow(): void {
        const open = this.windowOpen && this.visible();
        // Said once, with the window's opening: wavesrv decides whether a new talk begins (nothing in progress, no other
        // window open, nothing unread).
        const begin = open && this.beginOnOpen;
        if (open) {
            this.beginOnOpen = false;
        }
        void this.op({ op: "window", origin: this.origin(), open, begin: begin || undefined });
    }

    // Gives the message to his session, starting it when it does not exist; wavesrv then follows his answer. Resolves
    // with what came of the message. clearPrompt: the developer chose, with his own click, to empty his prompt (#2257).
    async say(typed: string, opts: { clearPrompt?: boolean } = {}): Promise<TalkState> {
        if (globalStore.get(this.queuedAtom) == null && globalStore.get(this.stateAtom).phase !== "queued") {
            globalStore.set(this.stateAtom, SendingTalk);
        }
        await this.moves;
        const data: Record<string, unknown> = {
            text: typed,
            workspaceid: globalStore.get(atoms.workspace)?.oid ?? "",
            name: globalStore.get(BossBubbleModel.getInstance().nameAtom),
            origin: this.origin(),
        };
        // The message is written for the session of the conversation on screen, as this page knows it: wavesrv sends it
        // nowhere when that session was left since (#3108).
        if (this.view?.epoch) {
            data.conversation = this.view.conversation === "brainstorm" ? "brainstorm" : "main";
            data.epoch = this.view.epoch;
        }
        if (opts.clearPrompt === true) {
            data.clearprompt = true;
        }
        const conversation: ConversationKey = this.view?.conversation === "brainstorm" ? "brainstorm" : "main";
        const tag = this.tagger?.(conversation);
        if (tag) {
            data.tag = tag;
        }
        let state: TalkState;
        try {
            state = talkStateOfWire(await this.call(TalkSayCommand, data, SayTimeoutMs));
        } catch (e) {
            console.log("brokk session: the message did not go", e);
            state = talkStateOfWire(null);
            globalStore.set(this.stateAtom, state);
        }
        void this.refresh();
        return state;
    }

    // The developer's Cancel on the waiting message of the conversation on screen (#2284): it does not go, and its text
    // goes back to the field.
    cancelQueued(): void {
        void this.op({ op: "cancel" });
    }

    // A field takes the text a cancel, a leave or a failure gave back to the conversation on screen: it leaves wavesrv with
    // this page, and no other page gets it. The call names its claim, and is asked again with the same one when its answer
    // did not reach the page: wavesrv gives the same text again, so a text given back is never lost on the way to a field. A
    // claim that is still unanswered after the tries is asked again with each reading of the talk, and its text goes to the
    // field as the idea given back by the search field does (giveBack).
    async takeReturned(): Promise<string> {
        if (globalStore.get(this.returnedAtom) == null) {
            return null;
        }
        globalStore.set(this.returnedAtom, null);
        const claim = { id: `${this.origin()}:${++this.claimSeq}`, conversation: this.offeredFor };
        const text = await this.claim(claim);
        if (text === undefined) {
            this.unreached.push(claim);
            return null;
        }
        return text === "" ? null : text;
    }

    // undefined: wavesrv did not answer.
    private async claim(claim: { id: string; conversation: ConversationKey }): Promise<string | undefined> {
        for (let attempt = 0; attempt < ClaimTries; attempt++) {
            try {
                const result = await this.call(
                    TalkOpCommand,
                    { op: "take", conversation: claim.conversation, key: claim.id },
                    FindTimeoutMs
                );
                this.apply(result?.view);
                return result?.text ?? "";
            } catch (e) {
                console.log("brokk session: the text given back was not taken, asking again", e);
            }
        }
        return undefined;
    }

    private retryUnreached(): void {
        const claims = this.unreached.splice(0);
        for (const claim of claims) {
            void this.claim(claim).then((text) => {
                if (text === undefined) {
                    this.unreached.push(claim);
                    return;
                }
                if (text !== "") {
                    this.giveBack(text);
                }
            });
        }
    }

    // The idea of the search field's `/brainstorm idea`, which his agent could not take, goes to the talk field: after what
    // waits there already, which is never lost for it.
    giveBack(text: string): void {
        const waiting = globalStore.get(this.givenBackAtom);
        globalStore.set(this.givenBackAtom, waiting == null || waiting === "" ? text : `${waiting}\n${text}`);
    }

    // The talk field takes it, once.
    takeGivenBack(): string {
        const text = globalStore.get(this.givenBackAtom);
        globalStore.set(this.givenBackAtom, null);
        return text;
    }

    // The developer's answer to the request on screen, for that request alone: its id and his terminal's block.
    async permit(ask: PermissionAsk, decision: PermitDecision): Promise<PermitStatus> {
        return this.answerAsk(ask, { decision });
    }

    // The developer's answers to his agent's question (AC100), by the question's text.
    async answer(ask: PermissionAsk, answers: Record<string, string>): Promise<PermitStatus> {
        return this.answerAsk(ask, { decision: "answer", answers });
    }

    private async answerAsk(ask: PermissionAsk, data: Record<string, unknown>): Promise<PermitStatus> {
        let status: PermitStatus = "gone";
        try {
            const result = await this.call(PermitCommand, { id: ask.id, blockid: ask.blockid, ...data }, FindTimeoutMs);
            status = result?.status ?? "gone";
        } catch (e) {
            console.log("brokk session: the answer to his agent's request did not go", e);
        }
        // Answered here or over: the card goes. An answer that was not valid leaves the request waiting. Whether it was
        // over elsewhere is the talk's to say, in every window (a click just after another window's answer is no news).
        if (status !== "invalid" && globalStore.get(this.permissionAtom)?.id === ask.id) {
            globalStore.set(this.permissionAtom, null);
        }
        await this.refresh();
        return status;
    }

    // The developer writes again: the note of a failed message goes (wavesrv keeps an answer still coming, and a message
    // waiting for him, #2284).
    clearNote(): void {
        if (this.clearing) {
            return;
        }
        this.clearing = true;
        void this.op({ op: "clearnote" }).finally(() => {
            this.clearing = false;
        });
    }
}
