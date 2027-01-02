// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The message field of a terminal's conversation (FR-CONV-003, #3070), as the window holds it: the text being written, the
// messages on their way, the reason a message was refused, and what stands in the field's place when the agent asks for
// something in its terminal. It lives in the window's memory, not in the view, so that a switch to the terminal and back, or
// a view that unmounts, loses nothing.
//
// A message is typed into the agent's terminal by wavesrv behind its checks, and the window never decides it may be: a refusal
// gives the text back with the reason. "Sent" is the session's word: the message shows as sent once its record is in the
// conversation (composer-echo.ts). One that never shows is "not seen", and is never sent again by itself, since the first
// time may only have been late: the writer looks in the terminal and decides.
//
// An agent the message names by an "@" is called by the name it has when the message leaves. One that left, or whose name
// another agent has too, is told before anything is typed, and the writer decides (#842).
//
// In the app a message is never refused for what the agent does (#3212): it goes to the outbox that wavesrv holds (outbox.ts), which
// sends it by itself in its turn, and the writer can take it back until the agent read it. What is said above of a refusal is then
// for a message that cannot be sent as it is.
//
// sendFromField, sendFromFieldAnyway, sendFromFieldAfterClearing, sendAgainFromField, sendFromOutbox, cancelFromOutbox and
// stopFromField are the only ways to send, take back or stop, and the guard test (composer-guard.test.ts) fails when anything but a key or click handler of the field calls them: no effect, subscription
// or timer does.

import { globalStore } from "@/app/store/jotaiStore";
import { atom, Atom, PrimitiveAtom } from "jotai";
import { agentScreenProfile } from "../../agent-screen/agent-screen";
import {
    answerable,
    isQuestion,
    PermitAnswerResult,
    PermitConfirmResult,
    PermitDecision,
    PermitPick,
    PermitRequest,
} from "../../companion/companion-permit-model";
import type { ServerText } from "../../i18n/server-text";
import { noteSent } from "../conversation-draft";
import { draftOf, keep, watchDraft } from "../conversation-kept";
import type { ConversationState } from "../conversation-model";
import type { ListWord } from "../live/live-list";
import { LiveScreenModel } from "../live/live-model";
import type { PromptSeenAnswer } from "../live/live-proof";
import { liveTermAtom } from "../live/live-term";
import type { Look } from "../look-model";
import { holdSentPicture, tellSentPictures } from "../sent-pictures";
import type { Mention, MentionFate } from "./composer-agents";
import { questionsShownWhole, requestShownWhole } from "./composer-ask";
import type { AtWorkDeps } from "./composer-at-work";
import { AttachDeps, AttachModel, DraftImage, NoAttach } from "./composer-attach";
import { CardModel } from "./composer-card";
import { echoText, findEchoes, imagesInRecord } from "./composer-echo";
import { endsOnAgent, imageMarksOf, spelledParts, textToSend, textWithImages, wordsSent } from "./composer-marks";
import {
    ConversationKind,
    ConversationSendRequest,
    ConversationSendResult,
    MaxImages,
    MaxMessageChars,
    StopResult,
} from "./composer-types";
import { AgentListReason, type OutboxItem, type OutboxRead, type OutMessage, shownInSession } from "./outbox";
import {
    changeTo,
    DraftBehind,
    DraftDeps,
    imageKey,
    isKeptKey,
    ofKey,
    SharedDraft,
    SharedEdit,
    SharedImage,
    SharedText,
    SharedView,
} from "./shared-draft";

// How long a message that was typed waits for its record before it is "not seen in the session". Generous: the agent writes
// the record as it takes the message, a turn that runs long included, since a message typed while it works is held and
// recorded at once.
export const UnseenAfterMs = 20000;

// Messages in a run that never showed in the session: after this many, the field stops offering to write, since what it types
// does not reach the session, and says so.
export const MissesToTurnOff = 3;

// How long the line that says a message was cancelled too late stays.
export const LateMs = 8000;

const MaxClaimed = 200;

// Why a card's answer did not go through (composer-card.ts).
const CardReasons = new Set(["gone", "again", "refused", "unreachable"]);

// What the window knows of the terminal's agent.
export type ComposerFacts = {
    // The agent's id ("claude"), "" when none runs.
    agent: string;
    // What a sentence calls it: its first name, else the agent's name.
    name: string;
    // The program that runs ("Claude Code"), whose commands the "/" list names.
    tool?: string;
    // The main prompt works (a pane that works only through its sub-agents has an idle prompt).
    working: boolean;
    // The agent waits for an answer in its terminal: a question, a permission, a menu.
    waiting: boolean;
    // What identifies the agent's run, so that nothing known of one run is carried to another.
    run: string;
    // When the run started (the agent state's `started`), 0 when unknown. A message carries it, and wavesrv types it only into
    // the run it was written for: another agent that took the terminal meanwhile gets nothing.
    started?: number;
    // The conversation's own state line draws the waiting domino (the agent works, in its prompt or in the background): the
    // field draws none, so that the page never shows two (#3070, joined with the strip of #3069).
    lineLoads?: boolean;
    // MoltenTerm types nothing into this agent's terminal from here (the matrix's conversationwrite cell, FR-CONV-004): the
    // field says so and sends the writer to the terminal, and neither a message nor a stop is ever asked of wavesrv.
    readonly?: boolean;
    // The view answers this agent's permission requests (the matrix's conversationanswer cell), through a hook the run
    // calls as a request opens. Such an agent that the view does not write to has its own questions answered in the
    // terminal with no hook (#3104): only the transcript tells the answer.
    answers?: boolean;
};

export const NoFacts: ComposerFacts = { agent: "", name: "", working: false, waiting: false, run: "" };

export function sameFacts(a: ComposerFacts, b: ComposerFacts): boolean {
    return (
        a.agent === b.agent &&
        a.name === b.name &&
        a.working === b.working &&
        a.waiting === b.waiting &&
        a.run === b.run &&
        (a.started ?? 0) === (b.started ?? 0) &&
        (a.lineLoads ?? false) === (b.lineLoads ?? false) &&
        (a.tool ?? "") === (b.tool ?? "") &&
        (a.readonly ?? false) === (b.readonly ?? false) &&
        (a.answers ?? false) === (b.answers ?? false)
    );
}

// What the model needs of the window: the real ones in the app, plain ones in a test and in the preview server.
export type ComposerDeps = {
    facts: Atom<ComposerFacts>;
    // Types a message at once, and refuses what cannot go now. Without it, as in the app, a message goes to the outbox of the
    // terminal's draft (outbox.ts), which is always there then.
    send?: (req: ConversationSendRequest) => Promise<ConversationSendResult>;
    interrupt: (agent: string) => Promise<StopResult>;
    // Says that the agent's prompt is back on the terminal's screen (../live/live-proof.ts).
    tellPrompt?: (mark: string, empty: boolean) => Promise<PromptSeenAnswer>;
    // Says where the keyboard is in the list of background agents (../live/live-list.ts).
    tellList?: (mark: string, word: ListWord) => Promise<PromptSeenAnswer>;
    now: () => number;
    // Runs run once after ms; the returned function cancels it.
    after: (ms: number, run: () => void) => () => void;
    gotoTerminal: () => void;
    // Update terminal for an agent that started before an update (#3240): offered while the terminal has it, and ask opens its
    // dialog, which restarts nothing by itself.
    restart?: { offered: Atom<boolean>; ask: () => void };
    // The gate's newest request of the terminal, null when it has none: what stands in the field's place while it is there.
    request: Atom<PermitRequest>;
    // The developer's decision on a request of the gate, bound to its id (a question's answers go with picks).
    answer: (
        request: { id: string; blockid: string },
        decision: PermitDecision,
        picks?: PermitPick[],
        word?: string
    ) => Promise<PermitAnswerResult>;
    // Opens the second step of a request that is always asked; without it, no such request is allowed.
    confirm?: (request: { id: string; blockid: string }) => Promise<PermitConfirmResult>;
    // Tells wavesrv, until the returned function is called, that a window shows this conversation: it holds the terminal's
    // requests and the agent's questions for it only then.
    watch: () => () => void;
    // Brings the terminal's companion into view, which shows what fills the context. It is never closed by it.
    showContext?: () => void;
    // The agents at work beside it (composer-at-work.tsx); none without it.
    atWork?: AtWorkDeps;
    // What reads wavesrv for the images, the files and the commands of a message (composer-attach.ts); none without it.
    attach?: AttachDeps;
    // The draft the terminal's prompt and the other windows share (shared-draft.ts); without it, the draft is this window's own.
    draft?: DraftDeps;
};

// What a window without the permission gate gives: the agent asks nothing there, and nothing is answered.
export const NoGate: Pick<ComposerDeps, "request" | "answer" | "watch"> = {
    request: atom(null as PermitRequest),
    answer: () => Promise.resolve({ status: "gone" }),
    watch: () => () => {},
};

export type PendingPhase = "sending" | "waiting" | "unseen";

// A message on its way. sending: wavesrv is typing it. waiting: Enter was pressed, the session does not show it yet.
// unseen: it never showed (see UnseenAfterMs): it stays until it shows, or the writer closes it.
export type PendingMessage = {
    id: string;
    // As it was written, with the marks of its images and of the agents it names.
    text: string;
    norm: string;
    phase: PendingPhase;
    // When it left the field, and when wavesrv pressed Enter (0 while sending).
    leftAt?: number;
    sentAt: number;
    run: string;
    kind: ConversationKind;
    // The images the message holds: shown with it while it is on its way, given back if it is refused, and their copies taken
    // away once the session shows the message.
    images?: DraftImage[];
    // The numbers the agent gave them, once it was sent.
    numbers?: number[];
    // The agents it names, as they were when it left: under the names the message calls them by.
    mentions?: Mention[];
    // What wavesrv was asked, which a second send asks again.
    request?: ConversationSendRequest;
    // It left the outbox: the agent has it, whatever the session shows, and nothing is said of it.
    taken?: boolean;
    // What the outbox was given, and the call that gives it once more.
    sent?: SharedText;
    again?: { id: string; edit: SharedEdit };
};

export type NoticeOffer = "" | "clear" | "interrupt" | "goto" | "restart" | "anyway" | "again";

// Why a message or a stop was refused, in words, with what the writer may do about it.
export type ComposerNotice = {
    id: number;
    reason: string;
    message: string;
    messagetext?: ServerText;
    // A key of the window's own words, for what no server sentence says, and what goes in them.
    localKey?: string;
    localVars?: Record<string, string>;
    // How many images the message holds: above what one message may, the notice says how many to take out.
    images?: number;
    offer: NoticeOffer;
    // The text was typed into the agent's prompt, where it waits, but not sent.
    typed: boolean;
    // What was pasted for the images is, or may be, in the prompt too, and the next send is not a plain replacement of it: the
    // watch no longer follows that prompt, so a send asks for the writer's gesture until it is seen emptied.
    pasted: boolean;
    // The run the refusal was about. A refusal is shown only while that run is the terminal's agent: what it offers (to clear
    // the prompt) was made for that run's prompt, never for another's.
    run?: string;
};

// What stands in the field's place: a question the agent asks (question) or a permission it needs (permission), which the gate
// knows and a card answers; the agent asks for something in its terminal that the window cannot show
// (waiting), a command opened a menu there (menu), or what is typed from here does not reach its session (off); or the agent is one
// whose terminal takes nothing from here (readonly), with its words and the way to the terminal. "" when the field shows.
// live: the agent's own screen (../live/live-model.ts), for what it shows that no card draws. Where the window reads that screen,
// it says what the agent asks, and neither waiting nor menu is ever told.
export type ShownWhy = "" | "question" | "permission" | "live" | "waiting" | "menu" | "off" | "readonly";

// What a line of the field's place says: the same three; a request whose time to answer here has passed (expired), which the
// gate goes on holding for a moment before it gives it back to the agent's own prompt; and a question the card cannot show in
// full (cut). Each is said only where the window cannot read the agent's screen (live). The read-only field has a box of its own (composer-view.tsx).
export type ShownLine = "waiting" | "menu" | "off" | "expired" | "cut";

// The controls at the right of the field's foot: null for one that is not there. The stop stands as long as the agent works,
// beside the send while there is something to send. disabled: a message or a stop is on its way, so that pressing again does
// nothing, and a double click on "send", whose place the stop takes once the text has left the field, never stops the agent.
export type ComposerControl = { send: { disabled: boolean }; stop: { disabled: boolean } };

function offerOf(offer: string): NoticeOffer {
    return offer === "clear" || offer === "interrupt" || offer === "goto" ? offer : "";
}

function charCount(text: string): number {
    return Array.from(text).length;
}

// Why a message that names an agent waits for the writer. None is sent without them: the name would reach nobody, or another.
const MentionProblems: Record<Exclude<MentionFate, "here">, { message: string; localKey: string }> = {
    gone: { message: "This agent is no longer running.", localKey: "conversation.composer.agentGone" },
    taken: { message: "This agent left, and another has its name.", localKey: "conversation.composer.agentTaken" },
    shared: { message: "Several agents have this name.", localKey: "conversation.composer.agentShared" },
};

// What the terminal's prompt and the field do not share, and why (#3197).
const BehindNotices: Record<Exclude<DraftBehind, "">, Pick<ComposerNotice, "message" | "localKey" | "offer">> = {
    unread: {
        message: "What is written in the terminal cannot be read.",
        localKey: "conversation.composer.draftUnread",
        offer: "goto",
    },
    older: {
        message: "The agent started before MoltenTerm's update: what is written in the terminal cannot be read.",
        localKey: "conversation.composer.draftOlder",
        offer: "restart",
    },
    waiting: {
        message: "What is written in the terminal comes here as soon as it can be read.",
        localKey: "conversation.composer.draftWaiting",
        offer: "",
    },
    unsent: {
        message: "Some of this draft did not go to the terminal.",
        localKey: "conversation.composer.draftUnsent",
        offer: "",
    },
};

// What the writer closes: an agent that started before an update is said once for its run, and the others until the draft is whole
// again.
function closedKey(behind: DraftBehind, run: string): string {
    return behind === "older" ? `older ${run}` : behind;
}

function problemKey(mention: Mention): string {
    return `${mention.fate} ${mention.mark}`;
}

export class ComposerModel {
    blockId: string;
    deps: ComposerDeps;
    // The text being written is the window's kept draft (conversation-kept.ts) and nothing else: this atom only reads it, and
    // is told when anyone writes it, the field, a starting point or a hand-off.
    draftAtom: Atom<string>;
    private draftVersion = atom(0) as PrimitiveAtom<number>;
    // The draft as the field last had it, and whether it is this model that writes it now: a text written from outside takes the
    // place of the words, never of the images.
    private lastDraft = "";
    private writing = false;
    private unwatch: () => void;
    // The part this field takes in the terminal's draft, null when the draft is the window's own. sharing: what is written in the
    // field now comes from there.
    private shared: SharedDraft = null;
    private sharing = false;
    // What the writer closed the line of (closedKey): it is not said again until something else is.
    private unsaidAtom = atom("") as PrimitiveAtom<string>;
    pendingAtom = atom([] as PendingMessage[]) as PrimitiveAtom<PendingMessage[]>;
    // The messages that wait for the agent, in their order.
    outAtom = atom([] as OutMessage[]) as PrimitiveAtom<OutMessage[]>;
    // The writer cancelled a message that the agent had read already: a line says so for a moment.
    lateAtom = atom(false) as PrimitiveAtom<boolean>;
    private cancelled = new Set<string>();
    // The text Enter was pressed on while the message before was still on its way to wavesrv.
    private next = "";
    noticeAtom = atom(null as ComposerNotice) as PrimitiveAtom<ComposerNotice>;
    // The notice while it is still about the terminal's agent.
    shownNoticeAtom: Atom<ComposerNotice>;
    // A message is being typed (the call to wavesrv is out).
    busyAtom = atom(false) as PrimitiveAtom<boolean>;
    stoppingAtom = atom(false) as PrimitiveAtom<boolean>;
    // The run a menu command was sent in: its menu is shown in the terminal until the writer comes back, or the run ends.
    menuAtom = atom("") as PrimitiveAtom<string>;
    // The run a command left the field for, from the moment it left: wavesrv's answer, which says what it opens, comes after the
    // agent drew it.
    private commandAtom = atom("") as PrimitiveAtom<string>;
    // The run whose messages never showed in the session.
    offAtom = atom("") as PrimitiveAtom<string>;
    // The card that answers the gate's request here: the gate holds it, its time is not over, and the card shows it whole.
    // "" leaves it to the agent's own screen.
    cardAtom: Atom<"" | "question" | "permission">;
    // The request whose time to answer here is over.
    private lapsedAtom = atom("") as PrimitiveAtom<string>;
    slotAtom: Atom<ShownWhy>;
    controlAtom: Atom<ComposerControl>;
    // What the developer does with the question or the permission request in the field's place.
    card: CardModel;
    // The agent's own screen, for what it asks that no card draws.
    live: LiveScreenModel;
    // The images, the files and the commands the draft may hold besides its words.
    attach: AttachModel;
    private sequence = 0;
    // The message whose call was lost, until the terminal's draft says whether it left.
    private lostId = "";
    // The message that the agent recorded with other words, while the notice offers to send it again, and when the last one that was
    // said left.
    private differed: PendingMessage = null;
    private saidDiffers = 0;
    private saidAside = false;
    private saidUnkept = false;
    private noticeSequence = 0;
    private timers = new Map<string, () => void>();
    private misses = new Map<string, number>();
    // The items of the session that showed a message: none shows another.
    private claimed = new Set<string>();
    // What the writer said to send all the same, for the text they said it of and no other ("this agent left"), and the problem
    // they were told last.
    private allowed = { text: "", problems: new Set<string>() };
    private told = "";
    private lastState: ConversationState = null;
    private disposed = false;

    constructor(blockId: string, deps: ComposerDeps) {
        this.blockId = blockId;
        this.deps = deps;
        this.draftAtom = atom((get) => {
            get(this.draftVersion);
            return draftOf(blockId);
        });
        this.lastDraft = draftOf(blockId);
        this.unwatch = watchDraft(blockId, () => this.draftChanged());
        this.shownNoticeAtom = atom((get) => {
            const notice = get(this.noticeAtom);
            const facts = get(deps.facts);
            if (notice != null && (notice.run == null || notice.run === facts.run)) {
                return notice;
            }
            const behind = this.shared == null ? "" : get(this.shared.behindAtom);
            if (behind === "" || closedKey(behind, facts.run) === get(this.unsaidAtom) || get(this.slotAtom) !== "") {
                return null;
            }
            // A restart is offered only where Update terminal has one to make.
            const told = behind === "older" && !(deps.restart != null && get(deps.restart.offered)) ? "unread" : behind;
            return {
                id: 0,
                reason: `draft${told}`,
                localVars: { name: facts.name },
                typed: false,
                pasted: false,
                ...BehindNotices[told],
            };
        });
        const holds = (ask: PermitRequest, lapsed: string) =>
            ask != null && ask.id !== lapsed && answerable(ask, deps.now());
        this.cardAtom = atom((get) => {
            const ask = get(deps.request);
            if (!holds(ask, get(this.lapsedAtom))) {
                return "";
            }
            if (isQuestion(ask)) {
                return questionsShownWhole(ask.questions) ? "question" : "";
            }
            return ask.clipped !== true && requestShownWhole(ask) ? "permission" : "";
        });
        this.live = new LiveScreenModel({
            term: liveTermAtom(blockId),
            facts: deps.facts,
            asked: atom((get) => get(this.cardAtom) !== ""),
            held: atom((get) => get(deps.request)?.state === "held"),
            menu: atom((get) => {
                const { run } = get(deps.facts);
                return run !== "" && (get(this.menuAtom) === run || get(this.commandAtom) === run);
            }),
            // A command still being typed has opened nothing yet.
            forgetMenu: () => (this.read(this.busyAtom) || this.typesCommand() ? undefined : this.leaveMenu()),
            tellPrompt: deps.tellPrompt,
            outbox: atom((get) => {
                const first = get(this.outAtom)[0]?.item;
                return first == null ? "" : first.reason === AgentListReason ? "held" : "waits";
            }),
            tellList: deps.tellList,
            profile: agentScreenProfile,
            now: () => deps.now(),
            after: (ms, run) => deps.after(ms, run),
        });
        this.slotAtom = atom((get) => {
            const facts = get(deps.facts);
            // The gate decides what the agent waits on, not the agent's state, which can still say it works while the gate
            // holds its request. What no card answers, the agent asks on its own screen.
            const card = get(this.cardAtom);
            if (card !== "") {
                return card;
            }
            const live = get(this.live.viewAtom).state;
            if (live === "open") {
                return "live";
            }
            // An agent whose screen cannot be read has the same card without the answers, which says where it asks.
            const ask = get(deps.request);
            if (live === "none" && ask != null && (ask.state === "held" || facts.waiting)) {
                return ask.state === "held" && isQuestion(ask) ? "question" : "permission";
            }
            // Held, not shown whole, and no screen of the agent shows it: it can still be refused.
            if (holds(ask, get(this.lapsedAtom)) && !isQuestion(ask)) {
                return "permission";
            }
            if (live === "none" && facts.waiting) {
                return "waiting";
            }
            if (live === "none" && facts.run !== "" && get(this.menuAtom) === facts.run) {
                return "menu";
            }
            if (facts.run !== "" && get(this.offAtom) === facts.run) {
                return "off";
            }
            if (facts.readonly === true) {
                return "readonly";
            }
            return "";
        });
        this.card = new CardModel({
            request: () => this.read(deps.request),
            answer: (request, decision, picks, word) => deps.answer(request, decision, picks, word),
            confirm: (request) => deps.confirm?.(request) ?? Promise.resolve({ status: "gone" }),
            now: () => deps.now(),
            gotoTerminal: () => deps.gotoTerminal(),
            say: (reason, localKey) => {
                if (reason === "") {
                    if (CardReasons.has(this.read(this.noticeAtom)?.reason)) {
                        this.clearNotice();
                    }
                    return;
                }
                const unsaid = reason === "gone" || reason === "again";
                this.say({
                    reason,
                    message: "",
                    localKey,
                    offer: unsaid || this.showsScreen() ? "" : "goto",
                    typed: false,
                    pasted: false,
                    run: this.read(deps.facts).run,
                });
            },
            live: () => !this.disposed,
        });
        this.attach = new AttachModel({
            deps: deps.attach ?? NoAttach,
            draftAtom: this.draftAtom,
            writeDraft: (text) => this.edit(text),
            say: (said) => this.say({ ...said, offer: "", typed: false, pasted: false }),
            elsewhere: () =>
                [
                    ...this.pending(),
                    ...this.read(this.outAtom),
                    ...(this.differed == null ? [] : [this.differed]),
                ].flatMap((p) => p.images ?? []),
        });
        this.controlAtom = atom((get) => {
            const facts = get(deps.facts);
            if (facts.readonly === true) {
                return { send: null, stop: null };
            }
            const busy = get(this.busyAtom) || get(this.stoppingAtom);
            const staging = get(this.attach.imagesAtom).some((image) => image.id === "");
            const written = textToSend(get(this.draftAtom), () => "@").trim() !== "";
            return {
                send: written || get(this.busyAtom) ? { disabled: busy || staging } : null,
                stop: facts.working ? { disabled: busy } : null,
            };
        });
        if (deps.draft != null) {
            this.shareDraft(deps.draft);
        }
    }

    private shareDraft(draft: DraftDeps) {
        this.shared = new SharedDraft(
            draft,
            {
                read: () => this.sharedText(),
                busy: () => this.attach.busy(),
                show: (view) => this.showShared(view),
                waits: (view) => this.showOutbox(view),
                found: (inDraft) => this.foundLost(inDraft),
                differs: (sentAt) => this.foundDiffers(sentAt),
                aside: () => this.foundAside(),
                unkept: (now) => this.foundUnkept(now),
            },
            this.deps.after
        );
        const stops = [
            // An image is in the draft once it is kept, which changes no text.
            globalStore.sub(this.attach.imagesAtom, () => this.shared.changed()),
            globalStore.sub(this.shared.behindAtom, () => {
                if (this.read(this.shared.behindAtom) === "" && !this.read(this.unsaidAtom).startsWith("older")) {
                    this.write(this.unsaidAtom, "");
                }
            }),
        ];
        const unwatch = this.unwatch;
        this.unwatch = () => {
            unwatch();
            stops.forEach((stop) => stop());
            this.shared.dispose();
        };
    }

    // The terminal shows this from now on: the draft goes with it.
    follows(look: Look) {
        this.attach.switched();
        this.shared?.follows(look);
    }

    // A click or Enter on the mark of an image: it shows full size, and one that the agent did not take is tried again.
    openImage(mark: string) {
        const image = this.attach.imageOf(mark);
        if (!image?.refused) {
            this.attach.openViewer(mark);
            return;
        }
        this.attach.setRefused(mark);
        this.shared?.retry(image.id);
    }

    // What the field holds, as the terminal's draft has it: the agents by their names, and no image that is still being kept.
    private sharedText(): SharedText {
        const images: SharedImage[] = [];
        const text = textToSend(
            this.text(),
            (mark) => this.attach.wordsOfAgent(mark),
            (mark) => {
                const image = this.attach.imageOf(mark);
                if (image == null || image.id === "") {
                    return false;
                }
                const { mime, bytes, width, height, name, page } = image;
                images.push({ ...ofKey(image.id), mime, bytes, width, height, name, page });
                return true;
            }
        );
        return { text, images };
    }

    // The draft as another window or the agent's prompt changed it. Only what differs is written over, so that the agents named
    // here, the caret and the undo of the field stay.
    private showShared(view: SharedText) {
        const marks = (view.images ?? []).map((image) => this.attach.markOfShared(image));
        const parts = spelledParts(
            this.text(),
            (mark) => this.attach.wordsOfAgent(mark),
            (mark) => mark
        );
        const change = changeTo(parts, textWithImages(view.text, marks));
        if (change == null) {
            return;
        }
        this.sharing = true;
        try {
            this.attach.writeShared(change.from, change.to, change.text);
        } finally {
            this.sharing = false;
        }
    }

    private usesOutbox(): boolean {
        return this.deps.send == null && this.shared != null;
    }

    // A command of the outbox is being typed: its menu may be drawn before anything says so.
    private typesCommand(): boolean {
        return this.read(this.outAtom).some(({ item }) => item.text.startsWith("/") && item.phase === "typing");
    }

    // The messages that wait, as wavesrv has them. One that is there no more was read by the agent, and stands as sent until the
    // conversation shows it, or came back to the draft, which the field shows next with its images.
    private showOutbox(view: SharedView) {
        const before = this.read(this.outAtom);
        const items = view.outbox ?? [];
        const now = items.map((item) => this.outMessageOf(item, before));
        if (before.length > 0 || now.length > 0) {
            this.write(this.outAtom, now);
        }
        if (this.typesCommand()) {
            this.write(this.commandAtom, this.read(this.deps.facts).run);
        }
        for (const one of before) {
            if (items.some((item) => item.id === one.item.id)) {
                continue;
            }
            const read = (view.read ?? []).find((r) => r.id === one.item.id);
            if (read == null) {
                this.attach.restoreImages(one.images);
            } else {
                this.leftOutbox(one, read);
            }
        }
        if ((view.read ?? []).some((read) => read.late && this.cancelled.delete(read.id))) {
            this.write(this.lateAtom, true);
            this.timers.get("late")?.();
            this.timers.set(
                "late",
                this.deps.after(LateMs, () => this.write(this.lateAtom, false))
            );
        }
    }

    private outMessageOf(item: OutboxItem, before: OutMessage[]): OutMessage {
        const known = before.find((one) => one.item.id === item.id);
        if (known != null) {
            return { ...known, item };
        }
        const images = (item.images ?? []).map((image) =>
            this.attach.pictureOf(image, (shows) => this.outImage(image, shows))
        );
        const text = textWithImages(
            item.text,
            images.map((image) => image.mark)
        );
        return { item, text, images, run: this.read(this.deps.facts).run };
    }

    // The bytes of an image that another window put in a message came.
    private outImage(shared: SharedImage, shows: Partial<DraftImage>) {
        const id = imageKey(shared);
        const drawn = (images: DraftImage[]) =>
            images?.map((image) => (image.id === id ? { ...image, ...shows } : image));
        this.write(
            this.outAtom,
            this.read(this.outAtom).map((one) => ({ ...one, images: drawn(one.images) }))
        );
        this.write(
            this.pendingAtom,
            this.pending().map((p) => ({ ...p, images: drawn(p.images) }))
        );
    }

    private leftOutbox(one: OutMessage, read: OutboxRead) {
        const { run } = this.read(this.deps.facts);
        if (one.item.text.startsWith("/")) {
            this.write(this.commandAtom, run);
        }
        if (read.kind === "menu") {
            this.attach.release(one.images);
            this.write(this.menuAtom, run);
            return;
        }
        const message: PendingMessage = {
            id: one.item.id,
            text: one.text,
            norm: echoText(wordsSent(one.item.text)),
            phase: "waiting",
            sentAt: read.sentat,
            run: one.run,
            kind: read.kind ?? "",
            images: one.images,
            numbers: read.numbers,
            mentions: one.mentions,
            taken: true,
            sent: { text: one.item.text, images: one.item.images },
        };
        this.write(this.pendingAtom, [...this.pending(), message]);
        this.timers.set(
            message.id,
            this.deps.after(UnseenAfterMs, () => this.expire(message.id))
        );
        if (this.lastState != null) {
            this.observe(this.lastState);
        }
    }

    // The messages that wait and that the conversation does not show yet.
    outboxIn(state: ConversationState, out: OutMessage[]): OutMessage[] {
        const shown = shownInSession(out, state?.turns, this.claimed);
        return out.filter(({ item }) => !shown.has(item.id) || shown.get(item.id).kind === "queued");
    }

    // The writer takes a message back: its text and its images return to the field, before what it holds.
    cancelFromOutbox(id: string) {
        this.cancelled.add(id);
        this.updateOut(id, { cancelling: true });
        this.shared?.asksOut({ cancel: id });
    }

    // The writer read why a message did not leave, and sends it.
    sendFromOutbox(id: string) {
        this.updateOut(id, { phase: "waiting", reason: undefined });
        this.shared?.asksOut({ resend: id });
    }

    private updateOut(id: string, patch: Partial<OutboxItem>) {
        this.write(
            this.outAtom,
            this.read(this.outAtom).map((one) =>
                one.item.id === id ? { ...one, item: { ...one.item, ...patch } } : one
            )
        );
    }

    // The message goes to the outbox, where it waits for its turn: it is there, and out of the field, before wavesrv answers.
    private async intoOutbox(text: string, sent: string) {
        const facts = this.read(this.deps.facts);
        const id = crypto.randomUUID();
        const edit = this.shared.leave();
        // A space closes a mention that ends the message (see submit).
        edit.now = { ...edit.now, text: endsOnAgent(text) ? `${sent} ` : sent };
        const mentions = this.attach.mentions();
        const images = this.attach.takeImages();
        const item: OutboxItem = {
            id,
            text: edit.now.text,
            images: edit.now.images,
            at: this.deps.now(),
            phase: "waiting",
        };
        this.write(this.outAtom, [...this.read(this.outAtom), { item, text, images, mentions, run: facts.run }]);
        this.writeDraft("");
        this.attach.closePicker();
        this.clearNotice();
        this.write(this.busyAtom, true);
        noteSent(this.blockId);
        let view: SharedView = null;
        try {
            view = await this.deps.draft.ask(edit, null, undefined, { send: { id, agent: facts.agent } });
        } catch (e) {
            console.error("conversation message", e);
        }
        this.write(this.busyAtom, false);
        if (view?.refused != null) {
            this.say({
                reason: view.refused.reason ?? "refused",
                message: view.refused.message ?? "",
                messagetext: view.refused.messagetext,
                images: images.length,
                offer: "",
                typed: false,
                pasted: false,
                run: facts.run,
            });
        }
        this.shared.settled(view != null);
        const next = this.next;
        this.next = "";
        if (view != null && view.refused == null && next !== "" && next === this.text()) {
            void this.submit(false);
        }
    }

    // The agent was given other words than those of this message: it goes once more, beside what the field holds. A call that is
    // lost is made again as it was, for the message to be taken once.
    private async intoOutboxAgain(message: PendingMessage) {
        const facts = this.read(this.deps.facts);
        message.again ??= { id: crypto.randomUUID(), edit: this.shared.leaveAgain(message.sent) };
        const { id, edit } = message.again;
        this.write(this.busyAtom, true);
        let view: SharedView = null;
        try {
            view = await this.deps.draft.ask(edit, null, undefined, { send: { id, agent: facts.agent } });
        } catch (e) {
            console.error("conversation message", e);
        }
        this.write(this.busyAtom, false);
        if (view != null) {
            this.clearNotice();
        }
        this.shared.settledAgain();
    }

    // The draft says what became of the message whose call was lost. In the draft, it did not leave: it is in the field again, and
    // not on its way any more.
    private foundLost(inDraft: boolean) {
        const message = this.pending().find((p) => p.id === this.lostId);
        this.lostId = "";
        if (!inDraft) {
            return;
        }
        if (message != null) {
            this.dropPending([message.id], false);
            this.attach.restoreImages(message.images ?? []);
        }
        this.sayNotSent("unreachable", "conversation.composer.unreachable", this.read(this.deps.facts).run);
    }

    // The agent was given other words than the message's, for sure: it is said once, in the window the message left from.
    private foundDiffers(sentAt: number) {
        const message = this.pending().find((p) => p.sentAt === sentAt && p.phase !== "sending");
        if (message == null || this.saidDiffers === sentAt) {
            return;
        }
        this.saidDiffers = sentAt;
        this.dropPending([message.id], false);
        // An image that only the prompt held left with it.
        const whole = (message.images ?? []).every((image) => isKeptKey(image.id));
        this.say({
            reason: "differs",
            message: "The agent did not receive this message as it was written.",
            localKey: whole ? "conversation.composer.sentDiffers" : "conversation.composer.sentDiffersImage",
            localVars: { name: this.read(this.deps.facts).name },
            offer: whole ? "again" : "",
            typed: false,
            pasted: false,
            run: message.run,
        });
        this.differed = message;
    }

    // What the terminal's file held may be messages that wait: the writer hears that they are not here.
    private foundAside() {
        if (this.saidAside) {
            return;
        }
        this.saidAside = true;
        this.say({
            reason: "aside",
            message: "What was written here before could not be read.",
            localKey: "conversation.composer.keptAside",
            offer: "",
            typed: false,
            pasted: false,
            run: this.read(this.deps.facts).run,
        });
    }

    // The disk does not take the last changes: a cancel, or what is written here, would be undone if the app stopped now.
    private foundUnkept(now: boolean) {
        if (now === this.saidUnkept) {
            return;
        }
        this.saidUnkept = now;
        const reason = this.read(this.noticeAtom)?.reason;
        if (!now) {
            if (reason === "unkept") {
                this.clearNotice();
            }
            return;
        }
        if (reason === "notkept") {
            // The refusal of a message says it already.
            return;
        }
        this.say({
            reason: "unkept",
            message: "MoltenTerm cannot write on the disk.",
            localKey: "conversation.composer.unkept",
            offer: "",
            typed: false,
            pasted: false,
            run: this.read(this.deps.facts).run,
        });
    }

    // Nothing offers to send that message again any more.
    private letDifferedGo() {
        const message = this.differed;
        this.differed = null;
        if (message != null) {
            this.attach.release(message.images ?? []);
        }
    }

    private clearNotice() {
        this.write(this.noticeAtom, null);
        this.letDifferedGo();
    }

    private read<T>(a: Atom<T>): T {
        return globalStore.get(a);
    }

    private write<T>(a: PrimitiveAtom<T>, value: T) {
        if (!this.disposed) {
            globalStore.set(a, value);
        }
    }

    pending(): PendingMessage[] {
        return this.read(this.pendingAtom);
    }

    private updatePending(id: string, patch: Partial<PendingMessage>) {
        this.write(
            this.pendingAtom,
            this.pending().map((p) => (p.id === id ? { ...p, ...patch } : p))
        );
    }

    // release: the images of the messages leave with them, their copies taken away; a message that is refused keeps them, to give
    // them back.
    private dropPending(ids: string[], release = true) {
        const dropped = this.pending().filter((p) => ids.includes(p.id));
        for (const id of ids) {
            this.timers.get(id)?.();
            this.timers.delete(id);
        }
        this.write(
            this.pendingAtom,
            this.pending().filter((p) => !ids.includes(p.id))
        );
        if (release) {
            this.attach.release(dropped.flatMap((p) => p.images ?? []));
        }
    }

    private writeDraft(text: string) {
        if (this.disposed) {
            return;
        }
        this.writing = true;
        try {
            keep(this.blockId, { draft: text });
        } finally {
            this.writing = false;
        }
    }

    // The kept draft changed, by the field or from outside (a starting point, a hand-off): the field shows it, and what was
    // said about the last try is no longer about the text in it. A text from outside knows nothing of the images the draft held:
    // they stay, after it. The agents it named were words of the text it replaces.
    private draftChanged() {
        const text = draftOf(this.blockId);
        if (!this.writing) {
            const lost = imageMarksOf(this.lastDraft).filter((mark) => !text.includes(mark));
            const next = this.attach.known([text, ...lost].filter((part) => part !== "").join(" "));
            if (next !== text) {
                this.writeDraft(next);
                return;
            }
        }
        this.lastDraft = text;
        this.write(this.draftVersion, this.read(this.draftVersion) + 1);
        this.textChanged();
    }

    // What was said about the last try is no longer about what is in the field, unless it is a refusal that gives its text back by
    // the terminal's draft.
    private textChanged() {
        if (this.sharing) {
            return;
        }
        this.attach.writes();
        this.shared?.changed();
        // What the agent made of a message that left is not about the field, and neither is what an earlier file held, or the disk.
        const notice = this.read(this.noticeAtom);
        if (notice != null && !["differs", "aside", "unkept"].includes(notice.reason)) {
            // The refusal said that the disk takes nothing: once it is gone, the next answer says so.
            this.saidUnkept &&= notice.reason !== "notkept";
            this.clearNotice();
        }
    }

    // The writer edits the text: what was said about the last try is no longer about what is in the field. A mark that stands for
    // nothing (pasted from another field, brought back by an undo once its image is gone) does not stay in it.
    edit(text: string, caret?: number) {
        const kept = this.attach.known(text);
        this.writeDraft(kept);
        if (kept !== text && caret != null) {
            this.attach.putCaret(this.attach.known(text.slice(0, caret)).length);
        }
        this.textChanged();
    }

    // The draft as it stands.
    text(): string {
        return this.read(this.draftAtom);
    }

    // Brings the companion into view, where what fills the context is shown.
    showContext() {
        this.deps.showContext?.();
    }

    private say(notice: Omit<ComposerNotice, "id">) {
        this.noticeSequence++;
        this.write(this.noticeAtom, { ...notice, id: this.noticeSequence });
        this.letDifferedGo();
    }

    private sayNotSent(reason: string, localKey: string, run: string) {
        this.say({ reason, message: "Nothing was sent.", localKey, offer: "", typed: false, pasted: false, run });
    }

    dismissNotice() {
        if (this.read(this.shownNoticeAtom) !== this.read(this.noticeAtom)) {
            this.write(this.unsaidAtom, closedKey(this.read(this.shared.behindAtom), this.read(this.deps.facts).run));
        }
        this.clearNotice();
    }

    // The writer closes a message that was not seen: it was typed, and nothing says it is not in the session after all.
    dismissPending(id: string) {
        this.dropPending([id]);
    }

    leaveMenu() {
        this.write(this.menuAtom, "");
        this.write(this.commandAtom, "");
    }

    goToTerminal() {
        this.deps.gotoTerminal();
    }

    asksRestart() {
        this.deps.restart?.ask();
    }

    // The agent's own screen shows here for what no card answers: nothing sends the developer to the terminal for it.
    showsScreen(): boolean {
        return agentScreenProfile(this.read(this.deps.facts).agent) != null;
    }

    // Told as the time passes, by the view: the card of a request whose time is over leaves its place.
    timePasses() {
        const ask = this.read(this.deps.request);
        if (ask?.state === "held" && !answerable(ask, this.deps.now())) {
            this.write(this.lapsedAtom, ask.id);
        }
    }

    // While a view shows this conversation: the gate holds what the agent waits on for it.
    startWatching(): () => void {
        return this.deps.watch();
    }

    // Only a key or a click of the writer sends, and only what is in the field.
    sendFromField() {
        void this.submit(false);
    }

    // The writer chose "clear the terminal's prompt and send" for what is in the field.
    sendFromFieldAfterClearing() {
        void this.submit(true);
    }

    // The writer read that an agent of the message left, or that its name is another's too, and sends it all the same. It is said
    // of that agent alone: another problem of the message, there already or come since, is told in turn.
    sendFromFieldAnyway() {
        if (this.read(this.shownNoticeAtom)?.offer !== "anyway") {
            return;
        }
        const text = this.text().trim();
        const before = this.allowed.text === text ? this.allowed.problems : [];
        this.allowed = { text, problems: new Set([...before, this.told]) };
        void this.submit(false);
    }

    // The writer read that the agent was given other words than those of a message, and sends that message again. What is in the
    // field stays there.
    sendAgainFromField() {
        void this.submitAgain();
    }

    private async submitAgain() {
        const message = this.differed;
        const facts = this.read(this.deps.facts);
        if (message == null || this.read(this.busyAtom) || this.read(this.shownNoticeAtom)?.offer !== "again") {
            return;
        }
        if (facts.agent === "" || facts.readonly === true || this.read(this.slotAtom) !== "") {
            return;
        }
        if (this.usesOutbox()) {
            await this.intoOutboxAgain(message);
            return;
        }
        if (this.live.holdsField()) {
            return;
        }
        this.differed = null;
        this.sequence++;
        const id = `m${this.sequence}`;
        const { numbers: _, ...again } = message;
        const left: PendingMessage = { ...again, id, phase: "sending", leftAt: this.deps.now(), sentAt: 0, kind: "" };
        const { draft, clearconfirmed: __, ...request } = message.request;
        await this.type(left, {
            ...request,
            runstarted: facts.started > 0 ? facts.started : undefined,
            draft: draft == null ? undefined : this.shared?.leaveAgain(draft.now),
        });
        this.shared?.settledAgain();
    }

    // The first agent of the message that left, or whose name is another's too, and that the writer did not say to send.
    private untoldMention(): Mention {
        const allowed = this.allowed.text === this.text().trim() ? this.allowed.problems : new Set<string>();
        return this.attach.mentions().find((m) => m.fate !== "here" && !allowed.has(problemKey(m)));
    }

    stopFromField() {
        void this.interrupt();
    }

    private async submit(clear: boolean) {
        if (this.read(this.busyAtom)) {
            this.next = this.usesOutbox() ? this.text() : "";
            return;
        }
        const facts = this.read(this.deps.facts);
        if (facts.agent === "" || facts.readonly === true || this.read(this.slotAtom) !== "") {
            return;
        }
        // The agent's screen is about to take the field's place: the text stays in the field. The outbox holds it until then.
        if (!this.usesOutbox() && this.live.holdsField()) {
            return;
        }
        // "Clear and send" answers an offer that was made for this agent's prompt: once the agent is another, or the offer is gone,
        // it sends nothing, and says so (#3194).
        if (clear && this.read(this.shownNoticeAtom)?.offer !== "clear") {
            this.sayNotSent("cleargone", "conversation.composer.clearGone", facts.run);
            return;
        }
        // An image still being kept would leave the message behind: the message waits for it. The send button is held then, but
        // Enter and the offers of a notice are not.
        if (this.attach.keeping()) {
            this.sayNotSent("imagekeeping", "conversation.composer.imageKeeping", facts.run);
            return;
        }
        const text = this.read(this.draftAtom).trim();
        const sent = textToSend(text, (mark) => this.attach.wordsOfAgent(mark)).trim();
        if (sent === "") {
            return;
        }
        const untold = this.untoldMention();
        if (untold != null && untold.fate !== "here") {
            this.told = problemKey(untold);
            this.say({
                reason: `agent${untold.fate}`,
                ...MentionProblems[untold.fate],
                localVars: { name: untold.agent.name },
                offer: "anyway",
                typed: false,
                pasted: false,
                run: facts.run,
            });
            return;
        }
        if (this.attach.images().length > MaxImages) {
            this.say({
                reason: "imagetoomany",
                message: "Nothing was sent.",
                localKey: "conversation.composer.imageNotSent",
                images: this.attach.images().length,
                offer: "",
                typed: false,
                pasted: false,
                run: facts.run,
            });
            return;
        }
        if (!this.usesOutbox() && charCount(sent) > MaxMessageChars) {
            this.say({
                reason: "toolong",
                message: `This message is longer than ${MaxMessageChars} characters: shorten it. Nothing was typed.`,
                messagetext: { code: "termupdate.conversation.toolong", vars: { max: String(MaxMessageChars) } },
                offer: "",
                typed: false,
                pasted: false,
                run: facts.run,
            });
            return;
        }
        // Until the draft says whether the last message left, this one could send it again.
        if (this.shared?.unsettled()) {
            this.sayNotSent("unreachable", "conversation.composer.unreachable", facts.run);
            return;
        }
        if (this.usesOutbox()) {
            await this.intoOutbox(text, sent);
            return;
        }
        this.sequence++;
        const id = `m${this.sequence}`;
        const draft = this.shared?.leave();
        const ids = this.attach.idsIn(text);
        const held = this.attach.takeImages();
        const mentions = this.attach.mentions();
        // From what wavesrv is given, not from the draft: the record holds what was typed, without a slot the writer pasted.
        const norm = echoText(wordsSent(sent));
        const leftAt = this.deps.now();
        this.writeDraft("");
        this.attach.closePicker();
        const answered = await this.type(
            { id, text, norm, phase: "sending", leftAt, sentAt: 0, run: facts.run, kind: "", images: held, mentions },
            {
                blockid: this.blockId,
                agent: facts.agent,
                // A space closes a mention that ends the message: wavesrv types it, so that Enter sends instead of choosing in
                // the list of files the agent shows for an "@". must match closesMention in pkg/molten/termupdate/conversation.go
                text: endsOnAgent(text) ? `${sent} ` : sent,
                images: ids.length > 0 ? ids : undefined,
                runstarted: facts.started > 0 ? facts.started : undefined,
                clearconfirmed: clear ? true : undefined,
                draft,
            },
            () => (this.lostId = id)
        );
        this.shared?.settled(answered);
    }

    // The message is on its way until wavesrv answers. false: no answer came.
    private async type(
        message: PendingMessage,
        request: ConversationSendRequest,
        lost: () => void = () => {}
    ): Promise<boolean> {
        this.write(this.pendingAtom, [...this.pending(), { ...message, request }]);
        this.clearNotice();
        this.write(this.busyAtom, true);
        if (request.text.startsWith("/")) {
            this.write(this.commandAtom, this.read(this.deps.facts).run);
        }
        noteSent(this.blockId);
        let result: ConversationSendResult = null;
        try {
            result = await this.deps.send(request);
        } catch (e) {
            console.error("conversation message", e);
        }
        this.write(this.busyAtom, false);
        if (result == null) {
            lost();
        }
        this.settle(message.id, message.text, result);
        return result != null;
    }

    // The answer of wavesrv. A refusal typed nothing, or left the text in the prompt without Enter: the text goes back to the
    // field. A call that failed, or an answer that does not say the key was pressed, may have typed it all: the message
    // stays, to be looked for in the session, and nothing sends it again.
    private settle(id: string, text: string, result: ConversationSendResult) {
        const message = this.pending().find((p) => p.id === id);
        if (message == null) {
            return;
        }
        if (result != null && result.result !== "sent") {
            this.write(this.commandAtom, "");
            this.dropPending([id], false);
            if (result.reason === "menuopen") {
                this.live.proof.again();
            }
            this.attach.restoreImages(message.images ?? []);
            // The terminal's draft holds the message that did not leave, and gives it back with what else it holds.
            if (this.shared == null) {
                this.giveBack(text);
            }
            this.say({
                reason: result.reason ?? "refused",
                message: result.message ?? "",
                messagetext: result.messagetext,
                images: this.attach.images().length,
                offer: offerOf(result.offer),
                typed: result.typed === true,
                pasted: result.pasted === true,
                run: message.run,
            });
            return;
        }
        if (result?.brought === true) {
            this.say({
                reason: "brought",
                message: "What was waiting in the terminal was not sent.",
                localKey: "conversation.composer.draftBrought",
                localVars: { name: this.read(this.deps.facts).name },
                offer: "",
                typed: false,
                pasted: false,
                run: message.run,
            });
        }
        if (result?.kind === "menu") {
            this.dropPending([id]);
            this.write(this.menuAtom, this.read(this.deps.facts).run);
            return;
        }
        const sentAt = result?.sentat > 0 ? result.sentat : this.deps.now();
        this.updatePending(id, {
            phase: "waiting",
            sentAt,
            kind: result?.kind ?? "",
            numbers: result?.imagenumbers,
        });
        this.timers.set(
            id,
            this.deps.after(UnseenAfterMs, () => this.expire(id))
        );
        if (this.lastState != null) {
            this.observe(this.lastState);
        }
    }

    // The refused text comes back with its images, before what the writer began meanwhile: nothing they wrote is lost. Together
    // they may hold more images than one message does: all of them stay, and the writer says which go (ComposerNotice.images).
    private giveBack(text: string) {
        const meanwhile = this.read(this.draftAtom);
        this.writeDraft(meanwhile.trim() === "" ? text : `${text}\n${meanwhile}`);
    }

    private expire(id: string) {
        this.timers.delete(id);
        const p = this.pending().find((m) => m.id === id);
        if (p == null || p.phase !== "waiting") {
            return;
        }
        if (p.taken) {
            this.dropPending([id]);
            return;
        }
        this.updatePending(id, { phase: "unseen" });
        if (p.kind !== "") {
            return;
        }
        const misses = (this.misses.get(p.run) ?? 0) + 1;
        this.misses.set(p.run, misses);
        if (misses >= MissesToTurnOff && p.run !== "") {
            this.write(this.offAtom, p.run);
        }
    }

    // The record of a message on its way is in the conversation: its pictures are the record's, by the numbers and the time it
    // gives them, so that the view draws them from the window's memory. It may be there before wavesrv's answer, which says the
    // numbers: the images of a record are then those of the message, in the same order. Called as the view is drawn: it changes
    // nothing that is drawn by itself, and tells whether a picture is new.
    handOver(state: ConversationState): boolean {
        const held = this.pending().filter((p) => (p.images?.length ?? 0) > 0);
        if (held.length === 0 || state?.status !== "ready") {
            return false;
        }
        const wanted = held.map((p) => ({
            id: p.id,
            norm: p.norm,
            sentAt: p.sentAt > 0 ? p.sentAt : p.leftAt,
            images: p.images.length,
            late: p.taken,
        }));
        let added = false;
        for (const [id, key] of findEchoes(wanted, state.turns, this.claimed)) {
            const { images, numbers, leftAt } = held.find((p) => p.id === id);
            const item = state.turns.flatMap((turn) => turn.items ?? []).find((one) => one.key === key);
            const recorded = item?.images ?? [];
            const known = (numbers?.length ?? 0) > 0;
            // The same words were maybe typed in the terminal a moment before: without the numbers, only a later record is ours.
            if (!known && !(item?.at >= leftAt)) {
                continue;
            }
            const named = known ? numbers : recorded.map((image) => image.n);
            if (named.length !== images.length || !named.every((n) => recorded.some((image) => image.n === n))) {
                continue;
            }
            images.forEach(({ mime, data }, i) => {
                const at = recorded.find((image) => image.n === named[i]).at ?? item.at;
                added = holdSentPicture(this.blockId, named[i], at, { mime, data }) || added;
            });
        }
        return added;
    }

    // The conversation changed: a message whose record is in it is sent, whether it was waiting or had been given up on.
    observe(state: ConversationState) {
        this.lastState = state;
        const waiting = this.pending().filter((p) => p.phase !== "sending");
        if (waiting.length === 0 || state?.status !== "ready") {
            return;
        }
        const found = findEchoes(
            waiting.map((p) => ({
                id: p.id,
                norm: p.norm,
                sentAt: p.sentAt,
                images: p.images?.length ?? 0,
                late: p.taken,
            })),
            state.turns,
            this.claimed
        );
        if (found.size === 0) {
            return;
        }
        if (this.handOver(state)) {
            tellSentPictures();
        }
        for (const key of found.values()) {
            this.claimed.add(key);
        }
        while (this.claimed.size > MaxClaimed) {
            this.claimed.delete(this.claimed.values().next().value);
        }
        for (const p of waiting) {
            if (!found.has(p.id)) {
                continue;
            }
            this.misses.delete(p.run);
            if (this.read(this.offAtom) === p.run) {
                this.write(this.offAtom, "");
            }
            // The last net (#3194): Enter was pressed once the agent drew a number for each image, and its record tells whether
            // those numbers were the images'.
            const images = imagesInRecord(state.turns, found.get(p.id), p.numbers);
            if (images !== "") {
                const more = images === "more";
                this.say({
                    reason: "imageunsure",
                    message: more
                        ? "The message left with another image that was in the prompt."
                        : "An image of this message may be missing.",
                    localKey: more ? "conversation.composer.imageMore" : "conversation.composer.imageUnsure",
                    offer: p.taken ? "" : "goto",
                    typed: false,
                    pasted: false,
                    run: p.run,
                });
            }
        }
        this.dropPending([...found.keys()]);
    }

    private async interrupt() {
        if (this.read(this.busyAtom) || this.read(this.stoppingAtom)) {
            return;
        }
        const facts = this.read(this.deps.facts);
        if (facts.agent === "" || !facts.working || facts.readonly === true) {
            return;
        }
        this.write(this.stoppingAtom, true);
        let result: StopResult = null;
        try {
            result = await this.deps.interrupt(facts.agent);
        } catch (e) {
            console.error("conversation stop", e);
        }
        this.write(this.stoppingAtom, false);
        if (result?.result === "sent") {
            this.clearNotice();
            return;
        }
        if (result == null) {
            this.say({
                reason: "unreachable",
                message: "MoltenTerm could not reach the terminal.",
                localKey: "conversation.composer.unreachable",
                offer: "",
                typed: false,
                pasted: false,
                run: facts.run,
            });
            return;
        }
        this.say({
            reason: result.reason ?? "refused",
            message: result.message ?? "",
            messagetext: result.messagetext,
            offer: offerOf(result.offer),
            typed: false,
            pasted: false,
            run: facts.run,
        });
    }

    dispose() {
        this.letDifferedGo();
        this.attach.release([...this.pending(), ...this.read(this.outAtom)].flatMap((p) => p.images ?? []));
        this.attach.dispose();
        this.disposed = true;
        this.unwatch();
        for (const cancel of this.timers.values()) {
            cancel();
        }
        this.timers.clear();
    }
}
