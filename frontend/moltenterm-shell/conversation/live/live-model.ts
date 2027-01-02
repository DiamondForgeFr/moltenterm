// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// When the agent's live screen takes the message field's place (FR-CONV-011, #3221). The terminal's own rows decide: the
// screen opens once one that waits for the developer has stood for OpenAfterMs, and leaves once the agent's prompt is back.
// A screen that is neither opens only when something else says the agent waits, or when it stands while the agent rests, for
// UnknownAfterMs, in a run whose prompt was recognised before: a prompt this version cannot tell must never close the field.
// A request the gate knows has its card, and no live screen. Nothing here types, but closeFromScreen, which the close control
// alone calls.

import { globalStore } from "@/app/store/jotaiStore";
import { atom, type Atom, type PrimitiveAtom } from "jotai";
import {
    type AgentScreen,
    type AgentScreenKind,
    type AgentScreenProfile,
    readAgentScreen,
} from "../../agent-screen/agent-screen";
import { LiveKeyboard } from "./live-keyboard";
import { ListReader, type ListWord } from "./live-list";
import { PromptProof, type PromptSeenAnswer } from "./live-proof";
import { type LiveTerm, onceDrawn, rowsOf } from "./live-term";

export const OpenAfterMs = 400;
// Longer than the moment the agent's prompt leaves the screen for the editor that reads it (#3197).
export const UnknownAfterMs = 3000;
export const CloseAfterMs = 120;
// How long the prompt stands after a command that opens a menu before the menu is no longer expected.
const MenuForgetMs = 3000;
// The rows are read at most this often, and at every frame while they are drawn in the conversation.
const ReadEveryMs = 120;
const ReadOpenMs = 16;

// A second Escape within this time is a double press for the same screen: at the agent's prompt it would do something else.
const EscapeAgainMs = 1000;

const EscapeKey = "\x1b";

// none: the terminal cannot be read. reads: it is, and the field stands. open: its screen takes the field's place.
export type LiveView = {
    state: "none" | "reads" | "open";
    screen: AgentScreen;
    // When the screen that is open came.
    since: number;
    // Escape only closes it.
    closes: boolean;
};

export const NoLive: LiveView = { state: "none", screen: null, since: 0, closes: false };

export type LiveFacts = {
    agent: string;
    run: string;
    working: boolean;
    waiting: boolean;
};

export type LiveHost = {
    term: Atom<LiveTerm>;
    facts: Atom<LiveFacts>;
    // A request or a question of the agent has its card.
    asked: Atom<boolean>;
    // The gate holds a request of the agent, whether or not a card can show it: the agent's prompt proves nothing of it.
    held?: Atom<boolean>;
    // A command left the field: the screen that takes the prompt's place is the one it opened.
    menu: Atom<boolean>;
    forgetMenu: () => void;
    // Tells wavesrv that the prompt is back on the screen (live-proof.ts).
    tellPrompt?: (mark: string, empty: boolean) => Promise<PromptSeenAnswer>;
    // A message waits for the agent. held: wavesrv says that it waits for the keyboard to leave the list of background agents, which
    // it is told of (live-list.ts).
    outbox?: Atom<"" | "waits" | "held">;
    tellList?: (mark: string, word: ListWord) => Promise<PromptSeenAnswer>;
    profile: (agent: string) => AgentScreenProfile;
    now: () => number;
    after: (ms: number, run: () => void) => () => void;
};

type Target = "open" | "field" | "keep";

export class LiveScreenModel {
    host: LiveHost;
    viewAtom = atom(NoLive) as PrimitiveAtom<LiveView>;
    proof: PromptProof;
    list: ListReader;
    // Whether the screen has the keyboard, over the views that come and go.
    keyboard = new LiveKeyboard();
    private stops: (() => void)[] = null;
    private offTerm: () => void = null;
    private pending: { target: Target; at: number } = null;
    private escapedAt = Number.NEGATIVE_INFINITY;
    private cancelPending: () => void = null;
    private cancelRead: () => void = null;
    private cancelForget: () => void = null;
    // The run whose prompt was recognised.
    private promptSeenIn = "";
    // The run whose own prompt has something under it that reads as a screen's (a status line that starts with the choice mark):
    // in it, such a prompt is the prompt all the same.
    private doubtIn = "";
    // The run of the screen that was open when the view left, and since when.
    private kept = { run: "", since: 0 };

    constructor(host: LiveHost) {
        this.host = host;
        this.proof = new PromptProof({
            // The screen was read whole in the same turn, when there is a mark to give back.
            ask:
                host.tellPrompt == null
                    ? null
                    : (mark) => host.tellPrompt(mark, mark !== "" && this.read()?.promptEmpty === true),
            stands: () => this.read()?.atPrompt === true,
            drawn: (run) => onceDrawn(globalStore.get(host.term), run),
            after: host.after,
        });
        this.list = new ListReader({
            tell: (mark, word) => host.tellList(mark, word),
            reads: () => this.placeInList(),
            drawn: (run) => onceDrawn(globalStore.get(host.term), run),
            after: host.after,
        });
    }

    private placeInList(): ListWord {
        const screen = this.read();
        return screen?.list ?? (screen?.atPrompt === true ? { left: true } : null);
    }

    view(): LiveView {
        return globalStore.get(this.viewAtom);
    }

    // While a view shows the conversation.
    start(): () => void {
        if (this.stops != null) {
            return () => {};
        }
        const { term, facts, asked, menu, outbox } = this.host;
        this.stops = [
            globalStore.sub(term, () => this.follow()),
            globalStore.sub(facts, () => this.check()),
            globalStore.sub(asked, () => this.check()),
            globalStore.sub(menu, () => this.check()),
            ...(outbox == null ? [] : [globalStore.sub(outbox, () => this.check())]),
        ];
        this.follow(true);
        return () => this.stop();
    }

    private stop() {
        const view = this.view();
        this.kept =
            view.state === "open"
                ? { run: globalStore.get(this.host.facts).run, since: view.since }
                : { run: "", since: 0 };
        this.stops?.forEach((stop) => stop());
        this.stops = null;
        this.offTerm?.();
        this.offTerm = null;
        this.cancelRead?.();
        this.cancelRead = null;
        this.cancelForget?.();
        this.cancelForget = null;
        this.settle(null);
        this.proof.stop();
        this.list.stop();
        this.show(NoLive);
    }

    private follow(first = false) {
        this.offTerm?.();
        this.proof.stop();
        this.list.stop();
        const term = globalStore.get(this.host.term);
        const writes = term?.terminal.onWriteParsed(() => this.readSoon());
        const sizes = term?.terminal.onResize(() => this.readSoon());
        this.offTerm = () => {
            writes?.dispose();
            sizes?.dispose();
        };
        this.check(first);
    }

    private readSoon() {
        this.cancelRead ??= this.host.after(this.view().state === "open" ? ReadOpenMs : ReadEveryMs, () => {
            this.cancelRead = null;
            this.check();
        });
    }

    private read(): AgentScreen {
        const term = globalStore.get(this.host.term);
        const profile = this.host.profile(globalStore.get(this.host.facts).agent);
        if (term == null || profile == null) {
            return null;
        }
        const { terminal } = term;
        return readAgentScreen(rowsOf(terminal), terminal.cols, terminal.buffer.active.type === "alternate", profile);
    }

    // A prompt with more than its footer under it, when a screen is expected, is one that a text quotes or that was left above
    // that screen.
    private kindOf(screen: AgentScreen, facts: LiveFacts): AgentScreenKind {
        const expected = facts.waiting || globalStore.get(this.host.menu);
        const covered = screen.kind === "prompt" && !screen.atPrompt && expected && this.doubtIn !== facts.run;
        return covered ? "other" : screen.kind;
    }

    // What the field's place holds for this screen, and how long the screen stands before it does.
    private wants(screen: AgentScreen, facts: LiveFacts): { target: Target; after: number } {
        const kind = this.kindOf(screen, facts);
        if (kind === "prompt") {
            return { target: "field", after: CloseAfterMs };
        }
        if (kind === "asks") {
            return { target: "open", after: OpenAfterMs };
        }
        if (kind === "blank") {
            return { target: "keep", after: 0 };
        }
        if (facts.waiting || globalStore.get(this.host.menu)) {
            return { target: "open", after: OpenAfterMs };
        }
        return !facts.working && this.promptSeenIn === facts.run
            ? { target: "open", after: UnknownAfterMs }
            : { target: "keep", after: 0 };
    }

    // first: the view has just come, and what stands on the screen stood there before it.
    private check(first = false) {
        if (this.stops == null) {
            return;
        }
        const facts = globalStore.get(this.host.facts);
        const screen = facts.run === "" ? null : this.read();
        this.prove(screen, facts);
        this.follows(screen);
        if (screen == null) {
            this.settle(null);
            this.show(NoLive);
            return;
        }
        const kind = this.kindOf(screen, facts);
        if (kind === "prompt") {
            this.promptSeenIn = facts.run;
            const expected = facts.waiting || globalStore.get(this.host.menu);
            if (!expected && this.view().state !== "open") {
                this.doubtIn = screen.atPrompt ? "" : facts.run;
            }
        }
        this.expectMenu(kind);
        const reads: LiveView = { ...NoLive, state: "reads" };
        if (globalStore.get(this.host.asked)) {
            this.settle(null);
            this.show(reads);
            return;
        }
        const open = this.view().state === "open";
        const { target, after } = this.wants(screen, facts);
        if (target === "keep" || (target === "open") === open) {
            this.settle(null);
            this.show(open ? this.opened(screen, facts, this.view().since) : reads);
            return;
        }
        // What says that the screen waits may come after it (a menu drawn in two parts, the word of wavesrv): it then opens
        // sooner than first meant, never later.
        const at = this.host.now() + (first && screen.kind === "asks" ? 0 : after);
        if (this.pending?.target !== target || at < this.pending.at) {
            this.settle({ target, at });
        }
        if (this.host.now() < this.pending.at) {
            this.show(open ? this.opened(screen, facts, this.view().since) : reads);
            return;
        }
        this.settle(null);
        if (target === "field") {
            this.show(reads);
            this.host.forgetMenu();
            return;
        }
        const since = this.kept.run === facts.run && this.kept.since > 0 ? this.kept.since : this.host.now();
        this.kept = { run: "", since: 0 };
        this.show(this.opened(screen, facts, since));
    }

    private prove(screen: AgentScreen, facts: LiveFacts) {
        const { asked, held } = this.host;
        const stands = screen?.atPrompt === true && !globalStore.get(asked) && (held == null || !globalStore.get(held));
        this.proof.see(stands ? `${facts.run}|${facts.working}|${facts.waiting}` : "");
    }

    private follows(screen: AgentScreen) {
        const { outbox, tellList } = this.host;
        const waits = outbox == null || tellList == null ? "" : globalStore.get(outbox);
        this.list.see(screen != null && (waits === "held" || (waits === "waits" && screen.list != null)));
    }

    private opened(screen: AgentScreen, facts: LiveFacts, since: number): LiveView {
        return { state: "open", screen, since, closes: this.mayClose(screen, facts) };
    }

    // Escape is the answer "no" of a dialog, and leaves the agent on some screens: it is offered for a menu of an agent at
    // rest, where it closes and nothing else.
    private mayClose(screen: AgentScreen, facts: LiveFacts): boolean {
        if (screen.kind !== "asks" || screen.subject !== "" || facts.waiting || facts.working) {
            return false;
        }
        return screen.closes === "close" || (screen.closes === "exit" && globalStore.get(this.host.menu));
    }

    private settle(pending: { target: Target; at: number }) {
        this.cancelPending?.();
        this.cancelPending = null;
        this.pending = pending;
        if (pending == null) {
            return;
        }
        const wait = pending.at - this.host.now();
        if (wait > 0) {
            this.cancelPending = this.host.after(wait, () => this.check());
        }
    }

    // A command that showed no menu (it answered at once) leaves none to expect.
    private expectMenu(kind: AgentScreenKind) {
        const expected = globalStore.get(this.host.menu) && kind === "prompt" && this.view().state !== "open";
        if (!expected) {
            this.cancelForget?.();
            this.cancelForget = null;
            return;
        }
        this.cancelForget ??= this.host.after(MenuForgetMs, () => {
            this.cancelForget = null;
            this.host.forgetMenu();
        });
    }

    private show(view: LiveView) {
        if (JSON.stringify(view) !== JSON.stringify(this.view())) {
            globalStore.set(this.viewAtom, view);
        }
    }

    // The screen that stands in the terminal while the field still shows, when it is sure to take the field's place: one that
    // asks, or whatever a command of the field opened. Null for none.
    private coming(): AgentScreen {
        if (this.stops == null || this.view().state !== "reads" || globalStore.get(this.host.asked)) {
            return null;
        }
        const screen = this.read();
        const kind = screen == null ? "" : this.kindOf(screen, globalStore.get(this.host.facts));
        const comes = kind === "asks" || (kind === "other" && globalStore.get(this.host.menu));
        return comes ? screen : null;
    }

    // Nothing leaves the field meanwhile: its keys would answer that screen.
    holdsField(): boolean {
        return this.coming() != null;
    }

    // The developer closes the menu, by the close control or their own Escape: the key goes to the screen that stands there now,
    // and only where the close control is offered. Says whether it was pressed.
    closeFromScreen(): boolean {
        this.check();
        const coming = this.coming();
        const closes = coming != null ? this.mayClose(coming, globalStore.get(this.host.facts)) : this.view().closes;
        if (!closes || this.host.now() - this.escapedAt < EscapeAgainMs) {
            return false;
        }
        this.escapedAt = this.host.now();
        globalStore.get(this.host.term).terminal.input(EscapeKey, true);
        return true;
    }
}
