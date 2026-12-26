// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The brainstorm mode in a view (FR-BOSS-010 AC2, AC3, AC7, DS-BOSS-011, #2246). Its state lives in wavesrv
// (pkg/molten/brainstorm), so every view of every window shows the same layer and a tab switch keeps it; the event only
// says it changed, and the view reads it back from the route. This model:
// - opens it when the developer starts a brainstorm (Brokk's menu) or when his answer opens one;
// - gives each answer of his conversation to wavesrv while it is on, with the graph block it carries;
// - holds the toasts, the system notifications and his visits, lets only what is critical break through at the edge,
//   and says in one line on exit how many things arrived;
// - slides the sidebar in, and brings it back on exit unless the developer showed it meanwhile;
// - ends it when his card closes (Escape, a click on the dim, his square).
//
// It loads on demand (brainstorm-boot.ts), the first time the mode is needed in a view; the 3D scene loads later still,
// behind the stage's own import().

import { atoms, getApi } from "@/app/store/global";
import { globalStore } from "@/app/store/jotaiStore";
import { waveEventSubscribeSingle } from "@/app/store/wps";
import { RpcApi } from "@/app/store/wshclientapi";
import { TabRpcClient } from "@/app/store/wshrpcutil";
import { atom, Atom, PrimitiveAtom } from "jotai";
import type { AgentStatesData } from "../agent-state-model";
import { AgentStates } from "../agent-state-store";
import { BossBubbleModel } from "../boss/boss-store";
import { AnswerRead, BrokkSession } from "../boss/brokk-session";
import { currentBrainstormAllowed } from "../build/current-build";
import type { SystemNotifyApi } from "../handoff-system-notify";
import { t, tCount } from "../i18n/i18n";
import { notificationTitle, type MoltentermNotification } from "../notifications-model";
import { MoltentermNotifications } from "../notifications-store";
import { SidebarModel } from "../sidebar/sidebar-store";
import { TabActivity } from "../tab-activity";
import { showToast } from "../toast-store";
import {
    BrainstormEvent,
    BrainstormLastLeftAtom,
    BrainstormPromptAtom,
    BrainstormRouteId,
    BrainstormState,
    BrainstormStateAtom,
    BrainstormSummary,
    CallTimeoutMs,
    CloseCommand,
    DeleteCommand,
    EditCommand,
    FindCommand,
    ForkCommand,
    HistoryNote,
    ListCommand,
    LoadCommand,
    NewCommand,
    OpenCommand,
    RenameCommand,
    StateCommand,
    ToldCommand,
    TurnCommand,
    UndoCommand,
} from "./brainstorm-boot";
import type { CameraMode } from "./brainstorm-camera-model";
import {
    ChangesNote,
    changesNote,
    developerChangeOnly,
    lastOwnChange,
    lastSeq,
    NoNote,
    toldBy,
    typedText,
    undoOffer,
    withNote,
} from "./brainstorm-edit-model";
import type { GraphOp, NodeKind } from "./brainstorm-graph-model";
import { setBrainstormHold } from "./brainstorm-hold";
import {
    answerQuestions,
    answerStep,
    breaksThrough,
    EmptyTally,
    newlyCrashed,
    pickerOf,
    sidebarOnClose,
    sidebarOnOpen,
    tallied,
    Tally,
} from "./brainstorm-model";

export {
    CloseCommand,
    DeleteCommand,
    EditCommand,
    FindCommand,
    ForkCommand,
    ListCommand,
    LoadCommand,
    NewCommand,
    OpenCommand,
    RenameCommand,
    StateCommand,
    ToldCommand,
    TurnCommand,
    UndoCommand,
} from "./brainstorm-boot";
export type { BrainstormPrompt, BrainstormState, BrainstormSummary, HistoryNote } from "./brainstorm-boot";

// The layer's Undo bar (FR-BOSS-010 AC27, #2247): a removal or a merge it offers to put back for 5 s, or why the
// developer's change or undo did not go. The pause of the mode holds the app's toasts, so the bar is the layer's own.
export type UndoBar =
    | { kind: "offer"; key: string; note: HistoryNote }
    | { kind: "failed"; key: string; reason: string };

// must match the Reason… codes of pkg/molten/brainstorm/service_folders.go
export type FolderFailure = "unknown" | "notsaved" | "noidea" | "invalid" | "trash" | "notrash" | "failed";

// His fork (AC11): the other project he heard, asked in the widget until the developer answers.
export type ForkAsk = { key: string; title: string; reason: string };

// The header's Recentre and Follow Brokk, for the stage's scene (#2283): each ask has its own number, so a stage that
// mounts later never replays an old one.
export type CameraAsk = { kind: "recentre" | "follow"; seq: number };

// What the widget says of the developer's last action on a folder that did not go through, or of a forget.
export type FolderNotice =
    | { kind: "failed"; failure: FolderFailure }
    | { kind: "forgot"; title: string; trashed: boolean };

// Set on the window's meta while the mode keeps the sidebar slid in: the views of the window bring it back on exit.
export const SidebarSlidMetaKey = "molten:brainstormsidebar";

const SummaryToastId = "brainstorm-summary";

// What broke through the pause: one line at the layer's edge, the latest.
export type Breakthrough = { key: string; kind: "trust" | "crash"; text: string; at: number };

type Call = (command: string, data: Record<string, unknown>) => Promise<any>;

const LiveCall: Call = (command, data) =>
    TabRpcClient.wshRpcCall(command, data, { route: BrainstormRouteId, timeout: CallTimeoutMs });

function notifyApi(): SystemNotifyApi {
    try {
        return getApi() as unknown as SystemNotifyApi;
    } catch {
        return null;
    }
}

// The brainstorm a message is written for, sent with it and given back with its answer (#3108): its swap and, once its
// folder exists, its slug. A slug is lowercase letters, digits and hyphens, so "|" never cuts it.
export function makeTag(swap: number, slug: string): string {
    return `${swap}|${slug}`;
}

export function parseTag(tag: string): { swap: number; slug: string } {
    if (!tag) {
        return null;
    }
    const cut = tag.indexOf("|");
    const swap = Number(cut < 0 ? tag : tag.slice(0, cut));
    if (!Number.isFinite(swap)) {
        return null;
    }
    return { swap, slug: cut < 0 ? "" : tag.slice(cut + 1) };
}

export class BrainstormModel {
    private static instance: BrainstormModel = null;

    // The atom the layer reads up front (brainstorm-boot.ts): this model writes it.
    stateAtom = BrainstormStateAtom;
    openAtom: Atom<boolean>;
    // When he last spoke or the graph last grew in this view: the camera follows the topic until a pause.
    talkAtAtom = atom(0) as PrimitiveAtom<number>;
    breakthroughAtom = atom(null) as PrimitiveAtom<Breakthrough>;
    // Where the camera looks, as the stage's scene says (the header's last words, #2257); free while the developer holds
    // it, when the header shows Follow Brokk (#2283).
    cameraModeAtom = atom("overview") as PrimitiveAtom<CameraMode>;
    // The Follow Brokk chip pulses once for each count; back to 0 when Brokk holds the camera again.
    followPulseAtom = atom(0) as PrimitiveAtom<number>;
    cameraAskAtom = atom(null) as PrimitiveAtom<CameraAsk>;
    tallyAtom = atom(EmptyTally) as PrimitiveAtom<Tally>;
    // The folders (#2248): the question in his talk window, the brainstorm panel's list (#2285) and how many times the
    // developer asked for it (All brainstorms…, which brings it forward), his fork's question, and the line about the
    // last action.
    promptAtom = BrainstormPromptAtom;
    listAtom = atom([]) as PrimitiveAtom<BrainstormSummary[]>;
    listAskedAtom = atom(0) as PrimitiveAtom<number>;
    forkAtom = atom(null) as PrimitiveAtom<ForkAsk>;
    noticeAtom = atom(null) as PrimitiveAtom<FolderNotice>;
    // The living graph (#2247): the node whose text the developer edits in place, the node Link to… started from (a
    // click on another plate ties them), and the layer's Undo bar.
    editingAtom = atom(null) as PrimitiveAtom<string>;
    linkingAtom = atom(null) as PrimitiveAtom<string>;
    undoBarAtom = atom(null) as PrimitiveAtom<UndoBar>;

    private call: Call = LiveCall;
    // The newest history line this view saw; -1 before the brainstorm's first state, which offers no Undo.
    private historySeen = -1;
    // The brainstorm that history is of: the swap and the folder's id (a new idea of his keeps the swap).
    private historyOf: string = null;
    // The note of the developer's changes now before their next message, and the last ones put there.
    private note: ChangesNote = NoNote;
    private notes: ChangesNote[] = [];
    private noteChecked = new Set<string>();
    private started = false;
    private paused = false;
    private sent = new Set<string>();
    // The swap each answer began in, by the answer's id (review of #2248).
    private swapOf = new Map<string, number>();
    // Whether the mode was open when each answer began, by the answer's id (#2284).
    private beganOpen = new Map<string, boolean>();
    // The brainstorm an answer began in, for a late turn of one left for another (#3108).
    private slugOf = new Map<string, string>();
    // The final answers of the brainstorm's session, the turns of each still on their way to wavesrv, and the answers
    // wavesrv did not keep: a session left ends once its final answer is kept (#3108).
    private finals = new Set<string>();
    private turnsOut = new Map<string, number>();
    private unkept = new Set<string>();
    private asked = new Set<string>();
    private listRev = -1;
    private seen = new Map<string, number>();
    private agentsBefore: AgentStatesData = null;
    private cardWasOpen = false;
    // The mode opened his card in this view (a tab switch onto it): it closes it again when it ends.
    private cardOpenedByMode = false;
    // The answer whose turn may open the mode (his central idea, outside it): its message and the answer move into the
    // brainstorm's conversation when it opens (#2285), whether the turn's reply or wavesrv's event says so first.
    private openingAnswer: string = null;
    private stops: (() => void)[] = [];

    private constructor() {
        this.openAtom = atom((get) => get(this.stateAtom)?.open === true);
    }

    static getInstance(): BrainstormModel {
        if (BrainstormModel.instance == null) {
            BrainstormModel.instance = new BrainstormModel();
        }
        return BrainstormModel.instance;
    }

    static resetInstance(): void {
        BrainstormModel.instance?.stop();
        BrainstormModel.instance = null;
        globalStore.set(BrainstormStateAtom, null);
        globalStore.set(BrainstormPromptAtom, null);
        globalStore.set(BrainstormLastLeftAtom, null);
    }

    useCall(call: Call): void {
        this.call = call;
    }

    // The header's Recentre and Follow Brokk: the stage on screen hands the ask to its scene (#2283).
    askCamera(kind: CameraAsk["kind"]): void {
        const seq = (globalStore.get(this.cameraAskAtom)?.seq ?? 0) + 1;
        globalStore.set(this.cameraAskAtom, { kind, seq });
    }

    allowed(): boolean {
        return currentBrainstormAllowed();
    }

    isOpen(): boolean {
        return globalStore.get(this.openAtom);
    }

    private onScreen(): boolean {
        return globalStore.get(TabActivity.getInstance().onScreenAtom) !== false;
    }

    // Listens while the view lives. Does nothing where the channel is not known: the layer, the graph and the pause do not exist.
    start(): () => void {
        if (this.started || !this.allowed()) {
            return () => {};
        }
        this.started = true;
        const boss = BossBubbleModel.getInstance();
        try {
            this.stops.push(
                waveEventSubscribeSingle({
                    eventType: BrainstormEvent as WaveEventName,
                    handler: () => void this.refresh(),
                })
            );
        } catch (e) {
            console.log("brainstorm: no event bus", e);
        }
        // Each reading of his answer that brings words is him speaking: the camera follows the topic (#2259: the session
        // no longer holds a speaking flag, his face's speech is brokk-speech.ts's).
        this.stops.push(
            BrokkSession.getInstance().listenAnswers((answer) => {
                globalStore.set(this.talkAtAtom, Date.now());
                void this.onAnswer(answer);
            })
        );
        // The developer's message that carried the note of their graph changes: wavesrv marks them told (#2247).
        this.stops.push(BrokkSession.getInstance().listenAnswers((answer) => this.noteWent(answer)));
        BrokkSession.getInstance().setTagger((conversation) => this.tagOfMessage(conversation));
        this.stops.push(() => BrokkSession.getInstance().setTagger(null));
        this.stops.push(
            BrokkSession.getInstance().listenTaken((id, conversation, tag) => {
                // A message written in the brainstorm and taken after the developer left it is the brainstorm's all the
                // same (#2285): its answer is saved there, as a late one. The brainstorm it was written for is the one its
                // tag names, when the developer has moved on since, and not the one open when his agent takes it (#3108).
                this.beganOpen.set(id, this.isOpen() || conversation === "brainstorm");
                const state = globalStore.get(this.stateAtom);
                const written = parseTag(tag);
                const swap = written != null ? written.swap : state?.swap;
                if (swap != null) {
                    this.swapOf.set(id, swap);
                }
                const slug = written != null ? written.slug : state?.brainstorm?.slug;
                if (conversation === "brainstorm" && slug) {
                    this.slugOf.set(id, slug);
                }
            })
        );
        this.cardWasOpen = globalStore.get(boss.cardOpenAtom);
        this.stops.push(globalStore.sub(boss.cardOpenAtom, () => this.onCard(globalStore.get(boss.cardOpenAtom))));
        const notifications = MoltentermNotifications.getInstance();
        this.stops.push(globalStore.sub(notifications.entriesAtom, () => this.onEntries(notifications.entries())));
        const agents = AgentStates.getInstance();
        this.stops.push(globalStore.sub(agents.dataAtom, () => this.onAgents(globalStore.get(agents.dataAtom))));
        const activity = TabActivity.getInstance();
        this.stops.push(globalStore.sub(activity.onScreenAtom, () => this.onScreenChange()));
        void this.refresh();
        return () => this.stop();
    }

    stop(): void {
        this.stops.splice(0).forEach((stop) => stop());
        this.started = false;
    }

    private async ask(command: string, data: Record<string, unknown>): Promise<any> {
        try {
            return await this.call(command, data);
        } catch (e) {
            console.log("brainstorm: wavesrv did not answer", command, e);
            return null;
        }
    }

    async refresh(): Promise<void> {
        this.apply(await this.ask(StateCommand, {}));
    }

    // A state read back from wavesrv; an older one than the view has is dropped. A restarted wavesrv counts its versions
    // from 0 again, so only a state of the same wavesrv is compared.
    apply(next: BrainstormState): void {
        if (next == null) {
            return;
        }
        const current = globalStore.get(this.stateAtom);
        if (current != null && next.session === current.session && next.version < current.version) {
            return;
        }
        const wasOpen = current?.open === true;
        // The developer's own change to the graph never moves the camera (#2247): only Brokk's growth does, read from the
        // lines this state added to the same brainstorm.
        const same = current?.swap === next.swap && current?.brainstorm?.id === next.brainstorm?.id;
        const grew =
            (next.graph?.rev ?? 0) !== (current?.graph?.rev ?? 0) &&
            !(same && developerChangeOnly(current?.history, next.history));
        globalStore.set(this.stateAtom, next);
        // The developer moved to another brainstorm (#2285): a message still waiting from the one before never goes to
        // this one; it comes back to the field.
        if (current != null && next.session === current.session && (next.swap ?? 0) !== (current.swap ?? 0)) {
            BrokkSession.getInstance().returnWaiting("brainstorm");
        }
        if (grew && next.open) {
            globalStore.set(this.talkAtAtom, Date.now());
        }
        if (!wasOpen && next.open) {
            this.opened();
        } else if (wasOpen && !next.open) {
            this.closed();
            this.leaveEdits();
        }
        if (next.open) {
            this.onHistory(next);
        }
        if (next.open && (next.listrev ?? 0) !== this.listRev) {
            this.listRev = next.listrev ?? 0;
            void this.refreshList();
        }
    }

    // The widget's list, read again when it changed.
    async refreshList(): Promise<BrainstormSummary[]> {
        const result = await this.ask(ListCommand, {});
        const list: BrainstormSummary[] = result?.brainstorms ?? [];
        globalStore.set(this.listAtom, list);
        return list;
    }

    // The developer starts a brainstorm (Brokk's menu, the palette, `/brainstorm`, FR-BOSS-010 AC2): his card opens and the
    // layer dims at once. With no idea his talk window offers the saved ones first (the picker of AC10a, #2248); with
    // none saved, he says his opening line and the next message tells his session it is a brainstorm.
    // With an idea (`/brainstorm <idea>`, #2257) the developer's next message is that idea, so he says no opening line of
    // his own: his answer puts it at the centre. Unless one of nearly that title is saved: he asks first (AC10a), and the
    // field does not send it. Resolves true when the field sends the idea now.
    async begin(idea = ""): Promise<boolean> {
        if (!this.allowed()) {
            return false;
        }
        const boss = BossBubbleModel.getInstance();
        boss.openCard(undefined, { force: true });
        boss.pinCard();
        const wasOpen = this.isOpen();
        const lastSlug = globalStore.get(BrainstormLastLeftAtom)?.slug ?? "";
        const state: BrainstormState = await this.ask(OpenCommand, { by: "you" });
        this.apply(state);
        if (state == null) {
            return false;
        }
        globalStore.set(this.promptAtom, null);
        if (idea !== "") {
            const found = await this.ask(FindCommand, { title: idea });
            if (found?.match != null) {
                globalStore.set(this.promptAtom, { kind: "duplicate", idea, match: found.match });
                focusTalkField();
                return false;
            }
            // `/brainstorm idea` is a new brainstorm, also from inside one: the open one stays saved, and its session
            // is left (#3108, AC-4, AC-8).
            if (wasOpen && !(await this.startNew(false))) {
                return false;
            }
            this.leadKeepingNote(t("boss.brainstorm.lead"));
            return true;
        }
        const picker = pickerOf(await this.refreshList(), lastSlug);
        if (picker != null) {
            globalStore.set(this.promptAtom, picker);
        } else if (!wasOpen) {
            this.sayOpening();
        }
        focusTalkField();
        return false;
    }

    private sayOpening(): void {
        const session = BrokkSession.getInstance();
        session.addLocalLine(
            t("boss.brainstorm.opening", { name: globalStore.get(BossBubbleModel.getInstance().nameAtom) })
        );
        this.leadKeepingNote(t("boss.brainstorm.lead"));
    }

    // Words the brainstorm puts before the developer's next message (its lead, a resume's): the note of their graph
    // changes not told yet stays after them (#2247), or a Resume would leave Brokk unaware of them.
    private leadKeepingNote(lead: string, resumeFile = ""): void {
        BrokkSession.getInstance().setLead(withNote(lead, "", this.note.text), resumeFile);
    }

    // What a message of the page says of the brainstorm it is written for: the swap and the slug of the one on screen. A
    // message taken by his agent after the developer moved on is still that brainstorm's (#3108).
    private tagOfMessage(conversation: "main" | "brainstorm"): string {
        if (conversation !== "brainstorm") {
            return undefined;
        }
        const state = globalStore.get(this.stateAtom);
        if (state?.swap == null) {
            return undefined;
        }
        return makeTag(state.swap, state.brainstorm?.slug ?? "");
    }

    dismissPrompt(): void {
        globalStore.set(this.promptAtom, null);
    }

    private failed(failure: FolderFailure): void {
        globalStore.set(this.noticeAtom, { kind: "failed", failure });
    }

    // Moves to a saved brainstorm (AC10, AC10c): the developer's click on Resume, Load or a chip. wavesrv saves the one
    // open first; then the graph swaps, his talk window shows that brainstorm's conversation, he says where it was, and
    // the next message tells his session to read the resume brief wavesrv put in his folder.
    async load(slug: string): Promise<boolean> {
        if (!this.allowed() || !slug) {
            return false;
        }
        this.dismissPrompt();
        globalStore.set(this.forkAtom, null);
        const boss = BossBubbleModel.getInstance();
        boss.openCard(undefined, { force: true });
        boss.pinCard();
        const swapBefore = globalStore.get(this.stateAtom)?.swap;
        const result = await this.ask(LoadCommand, { slug });
        if (result?.state == null) {
            this.failed("failed");
            return false;
        }
        this.apply(result.state);
        if (result.error) {
            this.failed(result.error);
            return false;
        }
        globalStore.set(this.noticeAtom, null);
        const title = result.state.brainstorm?.title ?? "";
        const session = BrokkSession.getInstance();
        // The brainstorm just left opens again with no swap (#2284): his answer still coming in is its own, so it is
        // followed on and comes in after the conversation.
        if (swapBefore == null || result.state.swap !== swapBefore) {
            session.stopFollowing();
        }
        session.showConversation(result.turns ?? []);
        session.addLocalLine(t("boss.brainstorm.resume", { title }));
        this.leadInto(title, result.resumefile ?? "");
        focusTalkField();
        return true;
    }

    // The next message tells his session it is this brainstorm: to read its resume brief, the file wavesrv wrote for this
    // very resume, else only that it is a brainstorm (no other brief in his folder is ever pointed to).
    private leadInto(title: string, resumeFile: string): void {
        this.leadKeepingNote(
            resumeFile ? t("boss.brainstorm.resumedLead", { title, file: resumeFile }) : t("boss.brainstorm.lead"),
            resumeFile
        );
    }

    // A new idea (AC10): the one open stays saved, his talk window starts over with his opening line, and the folder is
    // made at his first central idea.
    async newIdea(): Promise<boolean> {
        return this.startNew(true);
    }

    // opening: his opening line, which asks for the idea; a brainstorm that starts with the idea he gave has none.
    private async startNew(opening: boolean): Promise<boolean> {
        if (!this.allowed()) {
            return false;
        }
        this.dismissPrompt();
        globalStore.set(this.forkAtom, null);
        const result = await this.ask(NewCommand, {});
        if (result?.state == null) {
            this.failed("failed");
            return false;
        }
        this.apply(result.state);
        if (result.error) {
            this.failed(result.error);
            return false;
        }
        globalStore.set(this.noticeAtom, null);
        // The session of the brainstorm left is left with it, and a new one starts at the next message.
        BrokkSession.getInstance().stopFollowing();
        BrokkSession.getInstance().showConversation([]);
        if (opening) {
            this.sayOpening();
        }
        focusTalkField();
        return true;
    }

    // The duplicate's Start fresh: a new idea, and the idea goes as the message whose answer puts it at the centre.
    async startFresh(idea: string): Promise<void> {
        if (!(await this.newIdea())) {
            return;
        }
        this.leadKeepingNote(t("boss.brainstorm.lead"));
        await BrokkSession.getInstance().say(idea);
    }

    // All brainstorms… brings the brainstorm panel's list forward (AC10a, #2285).
    showAll(): void {
        this.dismissPrompt();
        globalStore.set(this.listAskedAtom, (asked) => asked + 1);
        void this.refreshList();
    }

    async rename(slug: string, title: string): Promise<boolean> {
        const clean = (title ?? "").trim();
        if (!this.allowed() || !slug || clean === "") {
            return false;
        }
        const result = await this.ask(RenameCommand, { slug, title: clean });
        if (result?.state == null) {
            this.failed("failed");
            return false;
        }
        this.apply(result.state);
        if (result.error) {
            this.failed(result.error);
            return false;
        }
        globalStore.set(this.noticeAtom, null);
        void this.refreshList();
        return true;
    }

    // Forgets a brainstorm (AC10d). Called only from the confirm button of a question that showed its title and last
    // change: Brokk's forget operation, or the widget's Delete, only ask it. It names the brainstorm by its slug and id,
    // so that a folder renamed meanwhile is never the one taken. Its folder goes to the trash, or, where the system has
    // none, is removed for good as that question said; wavesrv takes away its resume brief, and its title leaves his
    // brief's list.
    async forgetFolder(summary: BrainstormSummary): Promise<boolean> {
        if (!this.allowed() || !summary?.slug) {
            return false;
        }
        this.dismissPrompt();
        const state = globalStore.get(this.stateAtom);
        const wasOpen = state?.brainstorm?.slug === summary.slug;
        const result = await this.ask(DeleteCommand, {
            slug: summary.slug,
            id: summary.id ?? "",
            permanent: state?.cantrash !== true,
        });
        if (result?.state == null) {
            this.failed("failed");
            return false;
        }
        this.apply(result.state);
        if (result.error) {
            this.failed(result.error);
            return false;
        }
        if (wasOpen) {
            BrokkSession.getInstance().stopFollowing();
        }
        const title = result.summary?.title ?? "";
        globalStore.set(this.noticeAtom, { kind: "forgot", title, trashed: result.trashed === true });
        BrokkSession.getInstance().addLocalLine(
            t(result.trashed ? "boss.brainstorm.forgotTrash" : "boss.brainstorm.forgotRemoved", { title })
        );
        void this.refreshList();
        return true;
    }

    // Yes to his fork (AC11): its own folder, both graphs keep a reference, and the mode moves to it.
    async forkYes(): Promise<boolean> {
        const ask = globalStore.get(this.forkAtom);
        if (ask == null || !this.allowed()) {
            return false;
        }
        globalStore.set(this.forkAtom, null);
        const result = await this.ask(ForkCommand, { title: ask.title, reason: ask.reason });
        if (result?.state == null) {
            this.failed("failed");
            return false;
        }
        this.apply(result.state);
        if (result.error) {
            this.failed(result.error);
            return false;
        }
        const title = result.state.brainstorm?.title ?? ask.title;
        const session = BrokkSession.getInstance();
        session.stopFollowing();
        session.showConversation([]);
        session.addLocalLine(t("boss.brainstorm.forked", { title }));
        this.leadInto(title, result.resumefile ?? "");
        focusTalkField();
        return true;
    }

    // No, we stay here: nothing moves.
    forkNo(): void {
        globalStore.set(this.forkAtom, null);
    }

    // The developer's changes from a plate's menu (FR-BOSS-010 AC27, #2247), on the brainstorm on screen: wavesrv applies
    // them with a block's rules and keeps them in the history; a removal gets the Undo bar from the state that follows.
    async editGraph(ops: GraphOp[]): Promise<boolean> {
        if (!this.allowed() || !this.isOpen() || (ops?.length ?? 0) === 0) {
            return false;
        }
        const result = await this.ask(EditCommand, { ops, ...this.onScreenBrainstorm() });
        this.apply(result?.state);
        if (result == null || result.stale) {
            return false;
        }
        if (result.error) {
            this.changeFailed(result.error);
            return false;
        }
        return true;
    }

    // A change of the history put back (the bar's Undo, Ctrl/⌘ + Z), unless a later change touched the same nodes.
    async undo(seq: number): Promise<boolean> {
        if (!this.allowed() || !this.isOpen() || !seq) {
            return false;
        }
        globalStore.set(this.undoBarAtom, null);
        const result = await this.ask(UndoCommand, { seq, ...this.onScreenBrainstorm() });
        this.apply(result?.state);
        if (result == null || result.stale) {
            return false;
        }
        if (result.error) {
            this.changeFailed(result.error);
            return false;
        }
        return true;
    }

    // Ctrl/⌘ + Z on the graph: the developer's last change that can still be put back, after a reload too (AC28).
    undoLast(): Promise<boolean> {
        const note = lastOwnChange(globalStore.get(this.stateAtom)?.history);
        return note == null ? Promise.resolve(false) : this.undo(note.seq);
    }

    dismissUndo(): void {
        globalStore.set(this.undoBarAtom, null);
    }

    // The brainstorm a change is made on: the swap and the folder's id. wavesrv refuses a change of another one, since
    // a new idea of Brokk's starts another folder in the same swap, with its own history from 1.
    private onScreenBrainstorm(): { swap: number; id: string } {
        const state = globalStore.get(this.stateAtom);
        return { swap: state?.swap, id: state?.brainstorm?.id ?? "" };
    }

    private changeFailed(reason: string): void {
        globalStore.set(this.undoBarAtom, { kind: "failed", key: `failed:${Date.now()}`, reason });
    }

    // Edit text: the plate's text is edited in place; saving sends it only when it changed.
    startEdit(id: string): void {
        globalStore.set(this.linkingAtom, null);
        globalStore.set(this.editingAtom, id);
    }

    async saveText(id: string, text: string): Promise<boolean> {
        if (globalStore.get(this.editingAtom) === id) {
            globalStore.set(this.editingAtom, null);
        }
        const clean = typedText(text);
        const node = globalStore.get(this.stateAtom)?.graph?.nodes?.find((n) => n.id === id);
        if (clean === "" || node == null || node.text === clean) {
            return false;
        }
        return this.editGraph([{ op: "edit", id, text: clean }]);
    }

    cancelEdit(): void {
        globalStore.set(this.editingAtom, null);
    }

    retype(id: string, kind: NodeKind): Promise<boolean> {
        return this.editGraph([{ op: "retype", id, kind }]);
    }

    remove(id: string): Promise<boolean> {
        return this.editGraph([{ op: "remove", id }]);
    }

    // Link to…: the next click on another plate ties the two; Escape or a click on the background cancels.
    startLink(id: string): void {
        globalStore.set(this.editingAtom, null);
        globalStore.set(this.linkingAtom, id);
    }

    cancelLink(): void {
        globalStore.set(this.linkingAtom, null);
    }

    async linkTo(id: string): Promise<boolean> {
        const from = globalStore.get(this.linkingAtom);
        this.cancelLink();
        if (from == null || from === id) {
            return false;
        }
        return this.editGraph([{ op: "link", a: from, b: id }]);
    }

    // The history of the brainstorm on screen came with a state (#2247): a removal or a merge since the last one seen
    // gets the Undo bar, an offer already put back leaves it, and the note before the developer's next message follows
    // their changes not told yet.
    private onHistory(next: BrainstormState): void {
        const history = next.history ?? [];
        const swap = next.swap ?? 0;
        const id = next.brainstorm?.id ?? "";
        const of = `${swap}:${id || (next.brainstorm?.slug ?? "")}`;
        if (this.historyOf !== of) {
            // Another brainstorm: its past is not offered, and a note of the one before never marks its lines told.
            this.historyOf = of;
            this.historySeen = -1;
            this.notes = [];
            globalStore.set(this.undoBarAtom, null);
        }
        const bar = globalStore.get(this.undoBarAtom);
        if (bar?.kind === "offer" && !history.some((note) => note.seq === bar.note.seq && note.undoable)) {
            globalStore.set(this.undoBarAtom, null);
        }
        if (this.historySeen >= 0) {
            const offer = undoOffer(history, this.historySeen);
            if (offer != null) {
                globalStore.set(this.undoBarAtom, { kind: "offer", key: `${swap}:${offer.seq}`, note: offer });
            }
        }
        this.historySeen = Math.max(this.historySeen, lastSeq(history), 0);
        this.followNote(history, id, swap);
    }

    // The note of the developer's changes goes before their next message, in place of the one before (AC27). It keeps
    // the brainstorm it is of, which its Told names.
    private followNote(history: HistoryNote[], id: string, swap: number): void {
        const note = { ...changesNote(history, t, (kind) => t(`boss.brainstorm.kinds.${kind}`)), id, swap };
        if (note.text === this.note.text) {
            this.note = note;
            return;
        }
        const session = BrokkSession.getInstance();
        session.setLead(withNote(session.leadOf(), this.note.text, note.text));
        this.note = note;
        if (note.text !== "") {
            this.notes = [...this.notes.slice(-9), note];
        }
    }

    // His answer names the message it answers: when that message carried a note, Brokk was told of those changes.
    private noteWent(answer: AnswerRead): void {
        if (this.notes.length === 0 || this.noteChecked.has(answer.id)) {
            return;
        }
        this.noteChecked.add(answer.id);
        const went = toldBy(answer.sent || answer.you, this.notes);
        if (went == null) {
            return;
        }
        void this.ask(ToldCommand, { seq: went.seq, swap: went.swap, id: went.id }).then((state) => this.apply(state));
    }

    // The mode ended: what the living graph held in this view goes with it, and the note leaves the next message.
    private leaveEdits(): void {
        globalStore.set(this.editingAtom, null);
        globalStore.set(this.linkingAtom, null);
        globalStore.set(this.undoBarAtom, null);
        this.historySeen = -1;
        this.historyOf = null;
        if (this.note.text !== "") {
            const session = BrokkSession.getInstance();
            session.setLead(withNote(session.leadOf(), this.note.text, ""));
        }
        this.note = NoNote;
        this.notes = [];
    }

    // His questions about the folders in a complete answer (#2248): each becomes a question to the developer, once per
    // answer. resume and forget name a saved title: wavesrv finds it, and nothing is asked for a title it does not have.
    private async onQuestions(answer: AnswerRead): Promise<void> {
        const questions = answerQuestions({ markdown: answer.markdown, final: answer.final, allowed: this.allowed() });
        if (questions == null) {
            return;
        }
        const key = `${answer.turn}:${answer.id}`;
        if (this.asked.has(key)) {
            return;
        }
        this.asked.add(key);
        if (questions.fork != null && this.isOpen() && globalStore.get(this.stateAtom)?.brainstorm != null) {
            globalStore.set(this.forkAtom, { key, ...questions.fork });
        }
        const title = questions.forget ?? questions.resume;
        if (title == null) {
            return;
        }
        const found = await this.ask(FindCommand, { title });
        const match: BrainstormSummary = found?.match;
        if (match == null) {
            return;
        }
        if (questions.forget != null) {
            globalStore.set(this.promptAtom, { kind: "forget", match });
            return;
        }
        if (globalStore.get(this.stateAtom)?.brainstorm?.slug === match.slug && this.isOpen()) {
            return;
        }
        globalStore.set(this.promptAtom, { kind: "resume", match });
    }

    async end(): Promise<void> {
        if (!this.isOpen()) {
            return;
        }
        this.apply(await this.ask(CloseCommand, {}));
    }

    // Each reading of his answer: the turn goes to wavesrv once, as soon as its graph block is complete, else once his
    // agent is done (a turn of words alone). Outside the mode only an answer that opens a brainstorm goes.
    async onAnswer(answer: AnswerRead): Promise<void> {
        // The brainstorm this answer began in: wavesrv refuses its turn once the developer moved to another one.
        const open = globalStore.get(this.stateAtom);
        const swap = open?.swap;
        // The brainstorm the message was written for, as the page that sent it said (#3108): the one open when its answer
        // is read may be another.
        const written = parseTag(answer.tag);
        if (written != null) {
            if (written.swap != null && !this.swapOf.has(answer.id)) {
                this.swapOf.set(answer.id, written.swap);
            }
            if (written.slug && !this.slugOf.has(answer.id)) {
                this.slugOf.set(answer.id, written.slug);
            }
            if (!this.beganOpen.has(answer.id)) {
                this.beganOpen.set(answer.id, true);
            }
        }
        if (!this.swapOf.has(answer.id) && swap != null) {
            this.swapOf.set(answer.id, swap);
        }
        if (!this.beganOpen.has(answer.id)) {
            this.beganOpen.set(answer.id, this.isOpen());
        }
        // The open brainstorm is the answer's own only while the state is the one the answer began in: read after the
        // developer moved, it would put the exchange of one brainstorm in another (review of #3108).
        if (
            !this.slugOf.has(answer.id) &&
            this.beganOpen.get(answer.id) === true &&
            this.swapOf.get(answer.id) === swap &&
            open?.brainstorm?.slug
        ) {
            this.slugOf.set(answer.id, open.brainstorm.slug);
        }
        void this.onQuestions(answer);
        // Leaving never cuts his work (AC2a, #2284): an answer begun in the brainstorm, and finished after the developer
        // left it, still goes to that brainstorm, as a late turn wavesrv saves without opening the mode again. When he
        // left for another brainstorm (a new idea, a load, a fork), it goes to the one it began in, named by its slug, and
        // never to the one now open (#3108, AC-7).
        const began = this.beganOpen.get(answer.id) === true;
        const moved = began && this.swapOf.get(answer.id) !== swap && this.slugOf.has(answer.id);
        const late = (!this.isOpen() && began && this.swapOf.get(answer.id) === swap) || moved;
        if (answer.final && answer.conversation === "brainstorm") {
            this.finals.add(answer.id);
        }
        const step = answerStep({
            markdown: answer.markdown,
            turn: answer.turn,
            final: answer.final,
            open: this.isOpen() || late,
            allowed: this.allowed(),
        });
        if (step.kind !== "turn" || this.sent.has(step.key)) {
            this.settle(answer.id);
            return;
        }
        this.sent.add(step.key);
        if (step.dropped !== "") {
            // Never the content (FR-BOSS-010 AC8): the reason alone.
            console.log("brainstorm: a graph block was dropped:", step.dropped);
        }
        globalStore.set(this.talkAtAtom, Date.now());
        if (!this.isOpen()) {
            this.openingAnswer = answer.id;
        }
        this.turnsOut.set(answer.id, (this.turnsOut.get(answer.id) ?? 0) + 1);
        const result = await this.ask(TurnCommand, {
            key: step.key,
            you: answer.you,
            brokk: step.text,
            block: step.block,
            at: Date.now(),
            swap: this.swapOf.get(answer.id),
            late: late || undefined,
            slug: late ? this.slugOf.get(answer.id) : undefined,
        });
        this.turnsOut.set(answer.id, (this.turnsOut.get(answer.id) ?? 1) - 1);
        // Only a write that failed, or an answer that never reached wavesrv, holds the end of a session back: "nothing to
        // keep" (a brainstorm left before its first central idea has no folder, an answer that is stale has nowhere to go)
        // is no loss, and a session that waited for a save that will not come would never end (review of #3108, N3).
        if ((result == null || result.failed === true) && answer.conversation === "brainstorm") {
            this.unkept.add(answer.id);
        }
        this.apply(result?.state);
        if (this.openingAnswer === answer.id) {
            this.openingAnswer = null;
        }
        // This answer opened the brainstorm: its own session, which starts clean, reads the exchange and the graph from the
        // resume brief wavesrv wrote, as the first message of that conversation says (#3108, AC-5).
        if (result?.resumefile && !result.kept && result.resumed !== true) {
            this.leadInto(result.state?.brainstorm?.title ?? "", result.resumefile);
        }
        // A late answer applied to the brainstorm opened again: its exchange shows in the window of that brainstorm, in its
        // place and once (before the session of the answer may end), and a resume lead not read yet names the brief that
        // holds it.
        if (result?.resumed === true) {
            const session = BrokkSession.getInstance();
            session.attach(answer.id);
            if (result.resumefile && session.leadResumeOf() !== "") {
                this.leadInto(result.state?.brainstorm?.title ?? "", result.resumefile);
            }
        }
        this.settle(answer.id);
    }

    // The final answer of a brainstorm's session has been given to wavesrv, every turn of it: that session may end, if it
    // was left (#3108, AC-7, AC-9). An answer wavesrv did not keep is not told as saved: its session stays.
    private settle(id: string): void {
        if (!this.finals.has(id) || (this.turnsOut.get(id) ?? 0) > 0) {
            return;
        }
        this.finals.delete(id);
        if (this.unkept.delete(id)) {
            return;
        }
        BrokkSession.getInstance().saved(id);
    }

    private opened(): void {
        // His talk window shows the brainstorm's own conversation (AC24, #2285); his answer that opened it comes along. It
        // starts over unless a message of it still waits or is still answered.
        const session = BrokkSession.getInstance();
        session.switchConversation("brainstorm", {
            fresh: !session.hasInFlight("brainstorm"),
            carry: this.openingAnswer,
        });
        this.openingAnswer = null;
        this.pause(true);
        globalStore.set(BrainstormLastLeftAtom, null);
        this.sent.clear();
        this.seen = new Map(
            MoltentermNotifications.getInstance()
                .entries()
                .map((e) => [e.id, e.updated])
        );
        globalStore.set(this.tallyAtom, EmptyTally);
        globalStore.set(this.breakthroughAtom, null);
        globalStore.set(this.cameraModeAtom, "overview");
        this.agentsBefore = globalStore.get(AgentStates.getInstance().dataAtom);
        globalStore.set(this.talkAtAtom, Date.now());
        if (this.onScreen()) {
            this.takeTheScreen();
        }
    }

    // On screen while the mode is on: his card is open and pinned, and the sidebar slides in.
    private takeTheScreen(): void {
        const boss = BossBubbleModel.getInstance();
        if (!globalStore.get(boss.cardOpenAtom)) {
            boss.openCard(undefined, { force: true });
            this.cardOpenedByMode = true;
        }
        boss.pinCard();
        this.cardWasOpen = true;
        const sidebar = SidebarModel.getInstance();
        if (sidebarOnOpen(sidebar.isEnabled(), sidebar.isHidden()) === "slide") {
            sidebar.setHidden(true);
            void writeWindowMeta({ [SidebarSlidMetaKey]: true });
        }
    }

    // The developer switched the brainstorm off in Features in test (FR-BOSS-011). The mode is wavesrv's, which now
    // refuses every view, so it can no longer tell this one that the mode ended: what the mode held here is let go as
    // when it ends (the pause, the slid sidebar, his pinned card), and the view forgets its state. Wavesrv's own state
    // is read again when the switch is back on.
    forget(): void {
        const was = this.isOpen();
        globalStore.set(this.stateAtom, null);
        if (was) {
            this.closed();
            this.leaveEdits();
        }
    }

    // The pause of the notifications, here and in Electron main: asked again for the state it is in, it does nothing, so
    // the mode opening again after this view let go of it holds once, and one end releases it.
    private pause(on: boolean): void {
        if (this.paused === on) {
            return;
        }
        this.paused = on;
        setBrainstormHold(on);
        notifyApi()?.moltentermSystemNotifyHold?.(on);
    }

    private closed(): void {
        this.pause(false);
        // The way back (AC10e, #2284): the brainstorm left is offered on his card and in his talk window.
        const left = globalStore.get(this.stateAtom)?.brainstorm;
        if (left?.slug) {
            globalStore.set(BrainstormLastLeftAtom, left);
        }
        // His ordinary conversation comes back as it was, and the brainstorm's lead never reaches his next ordinary
        // message (AC24, #2285).
        const session = BrokkSession.getInstance();
        // The brainstorm's session is left with it: a later start of this brainstorm, by any way in, begins a new one that
        // reads the saved project (#3108). Its answer still coming is read to its end and saved in the brainstorm.
        session.leave("brainstorm");
        session.switchConversation("main");
        session.setLead("");
        globalStore.set(this.breakthroughAtom, null);
        // The questions of the mode go with it; his offer to resume, asked outside it, stays.
        globalStore.set(this.forkAtom, null);
        globalStore.set(this.noticeAtom, null);
        const prompt = globalStore.get(this.promptAtom);
        if (prompt?.kind === "picker" || prompt?.kind === "duplicate") {
            globalStore.set(this.promptAtom, null);
        }
        const count = globalStore.get(this.tallyAtom).ids.size;
        globalStore.set(this.tallyAtom, EmptyTally);
        // His card goes with the mode in a view the mode opened it in (the mode ended in another view).
        if (this.cardOpenedByMode) {
            this.cardOpenedByMode = false;
            this.cardWasOpen = false;
            BossBubbleModel.getInstance().closeCard({ restoreFocus: false });
        }
        if (!this.onScreen()) {
            return;
        }
        const sidebar = SidebarModel.getInstance();
        const slid = globalStore.get(sidebar.windowMetaAtom)?.[SidebarSlidMetaKey] === true;
        if (slid) {
            if (sidebarOnClose(slid, sidebar.isHidden()) === "restore") {
                sidebar.setHidden(false);
            }
            void writeWindowMeta({ [SidebarSlidMetaKey]: null });
        }
        if (count > 0) {
            // One line for what arrived (AC3): the notifications are in the center, unread, as they came.
            showToast({
                id: SummaryToastId,
                kind: "info",
                title: tCount("boss.brainstorm.summary", count),
                actions: [
                    {
                        id: "show",
                        label: t("boss.brainstorm.summaryShow"),
                        run: () => BossBubbleModel.getInstance().showPanel("notifications"),
                    },
                ],
            });
        }
    }

    private onScreenChange(): void {
        if (this.isOpen() && this.onScreen()) {
            this.takeTheScreen();
        }
    }

    // His card closing ends the mode (AC2): Escape, a click on the dim, his square. Only the view on screen decides.
    private onCard(open: boolean): void {
        const was = this.cardWasOpen;
        this.cardWasOpen = open;
        if (was && !open && this.isOpen() && this.onScreen()) {
            void this.end();
        }
    }

    private onEntries(entries: MoltentermNotification[]): void {
        if (!this.isOpen()) {
            return;
        }
        const tally = globalStore.get(this.tallyAtom);
        const next = tallied(tally, entries, this.seen);
        if (next === tally) {
            return;
        }
        globalStore.set(this.tallyAtom, next);
        const critical = entries.filter((e) => next.ids.has(e.id) && !tally.ids.has(e.id) && breaksThrough(e));
        const latest = critical[critical.length - 1];
        if (latest != null) {
            globalStore.set(this.breakthroughAtom, {
                key: latest.id,
                kind: latest.source === "trust" ? "trust" : "crash",
                text: notificationTitle(latest),
                at: Date.now(),
            });
        }
    }

    private onAgents(data: AgentStatesData): void {
        const before = this.agentsBefore;
        this.agentsBefore = data;
        if (!this.isOpen() || before == null) {
            return;
        }
        const crashed = newlyCrashed(before, data);
        if (crashed.length === 0) {
            return;
        }
        const info = data.states[crashed[crashed.length - 1]];
        const name = info?.firstname || info?.agentname || "";
        globalStore.set(this.breakthroughAtom, {
            key: `crash:${info?.blockid}`,
            kind: "crash",
            text: name !== "" ? t("boss.brainstorm.crashedNamed", { name }) : t("boss.brainstorm.crashed"),
            at: Date.now(),
        });
    }
}

async function writeWindowMeta(meta: Record<string, any>): Promise<void> {
    const windowId = globalStore.get(atoms.uiContext)?.windowid;
    if (!windowId) {
        return;
    }
    try {
        await RpcApi.SetMetaCommand(TabRpcClient, { oref: `window:${windowId}`, meta: meta as MetaType });
    } catch (e) {
        console.log("brainstorm: the window's meta could not be written", e);
    }
}

// The talk field takes the keyboard once his group is in (it arrives after two frames): his conversation window opens
// with it, so the exchange shows beside the thought.
export function focusTalkField(tries = 12): void {
    if (typeof document === "undefined") {
        return;
    }
    const field = document.querySelector<HTMLTextAreaElement>("[data-testid='brokk-talk-input']");
    if (field != null) {
        field.focus({ preventScroll: true });
        return;
    }
    if (tries > 0) {
        requestAnimationFrame(() => focusTalkField(tries - 1));
    }
}
