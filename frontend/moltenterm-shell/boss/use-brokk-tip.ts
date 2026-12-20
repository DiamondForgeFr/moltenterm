// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// A tip shows itself (FR-BOSS-015, #2941): when nothing else is up or waiting, the developer is here and is not typing,
// none was seen today and one is left to tell (brokk-tips.ts), Brokk smiles and his line stands beside the avatar for as
// long as it takes to read. It is seen when its time ran out, or when it was closed or dismissed; whatever comes up over
// it (a menu, a dialog, a visit, the hello, his group) sends it away at once and spends nothing: it comes back once
// things are calm. "Don't show tips again" turns the tips off and the same bubble says where to turn them back on.

import { globalStore } from "@/app/store/jotaiStore";
import { useAtomValue } from "jotai";
import { useCallback, useEffect, useRef, useState } from "react";
import type { QueueQuestion } from "../agent-queue/queue-model";
import { QueueManager } from "../agent-queue/queue-store";
import { useT } from "../i18n/i18n";
import { prefersReducedMotion } from "../molten-motion";
import { BossBubbleModel } from "./boss-store";
import { AgentsViewModel } from "./brokk-agents-view";
import { BubbleLeaveMs, speechDuration } from "./brokk-bubble-model";
import { BrokkColleagueModel } from "./brokk-colleague-store";
import { BrokkExpressionsModel } from "./brokk-expressions";
import { tipWords } from "./brokk-tip-words";
import { IdleCheckMs, TipBubble, tipCue, TipEntry, TipFacts, TipMemory, tipsCalm, UpCheckMs } from "./brokk-tips";
import { BrokkTipsModel, TipSurfaceFacts } from "./brokk-tips-store";

export type TipShowDeps = {
    now: () => number;
    facts: () => TipFacts;
    memory: () => TipMemory;
    // The tip was seen: its day is spent and the round moves on.
    seen: (entry: TipEntry, now: number) => void;
    // The question about the queue was put (answered or closed): it is not put again. `answer` opens what answers it.
    asked: (question: QueueQuestion, now: number) => void;
    answer: (question: QueueQuestion) => void;
    turnOff: () => void;
    smile: () => void;
    // Reduced motion keeps the bubble and drops the smile and the leave animation.
    motion: () => boolean;
    // The line as the developer reads it: its length decides how long it stays.
    text: (bubble: TipBubble) => string;
    onBubble: (bubble: TipBubble) => void;
    // The strip of the collapsed sidebar stays out while the bubble is up, and until it has left.
    onUp: (up: boolean) => void;
    setTimer: (run: () => void, ms: number) => unknown;
    clearTimer: (timer: unknown) => void;
};

// One avatar's showing of the tips, apart from React so that its rules are tested without a page.
export class TipShow {
    deps: TipShowDeps;
    bubble: TipBubble = null;
    endTimer: unknown = null;
    checkTimer: unknown = null;
    leaveTimer: unknown = null;

    constructor(deps: TipShowDeps) {
        this.deps = deps;
    }

    private clear(timer: unknown): null {
        if (timer != null) {
            this.deps.clearTimer(timer);
        }
        return null;
    }

    private armCheck(ms: number): void {
        this.checkTimer = this.clear(this.checkTimer);
        this.checkTimer = this.deps.setTimer(() => {
            this.checkTimer = null;
            this.update();
        }, ms);
    }

    private armEnd(): void {
        this.endTimer = this.clear(this.endTimer);
        this.endTimer = this.deps.setTimer(
            () => {
                this.endTimer = null;
                this.close();
            },
            speechDuration(this.deps.text(this.bubble), false)
        );
    }

    // Looks at the world again: called when something it depends on changed, and by its own timer for what has no event.
    update(): void {
        this.checkTimer = this.clear(this.checkTimer);
        const facts = this.deps.facts();
        if (this.bubble != null) {
            if (tipsCalm(facts, { ignoreOff: this.bubble.kind === "off" }) && !this.questionGone(facts)) {
                this.armCheck(UpCheckMs);
                return;
            }
            this.leave();
        }
        const cue = tipCue(this.deps.memory(), facts);
        if (cue.ask != null) {
            this.show({ kind: "ask", question: cue.ask });
            return;
        }
        if (cue.tip != null) {
            this.show({ kind: "tip", entry: cue.tip });
            return;
        }
        if (!facts.on || !facts.visible) {
            return;
        }
        this.armCheck(cue.wakeAt != null ? Math.max(cue.wakeAt - facts.now, 0) + 1 : IdleCheckMs);
    }

    // The question that is up was answered somewhere else (the priorities were set): the bubble has nothing left to ask.
    private questionGone(facts: TipFacts): boolean {
        return this.bubble?.kind === "ask" && facts.queue?.ask !== this.bubble.question.ask;
    }

    private show(bubble: TipBubble): void {
        this.leaveTimer = this.clear(this.leaveTimer);
        this.bubble = bubble;
        this.deps.onUp(true);
        this.deps.onBubble(this.bubble);
        if (this.deps.motion()) {
            this.deps.smile();
        }
        this.armEnd();
        this.armCheck(UpCheckMs);
    }

    // The bubble goes: its words stay for its leave animation (the view keeps them), and the strip goes back after it.
    private leave(): void {
        this.endTimer = this.clear(this.endTimer);
        this.checkTimer = this.clear(this.checkTimer);
        if (this.bubble == null) {
            return;
        }
        this.bubble = null;
        this.deps.onBubble(null);
        this.leaveTimer = this.clear(this.leaveTimer);
        this.leaveTimer = this.deps.setTimer(
            () => {
                this.leaveTimer = null;
                this.deps.onUp(false);
            },
            this.deps.motion() ? BubbleLeaveMs : 0
        );
    }

    // The tip was seen: its time ran out, or it was closed or dismissed.
    close(): void {
        if (this.bubble == null) {
            return;
        }
        if (this.bubble.kind === "tip") {
            this.deps.seen(this.bubble.entry, this.deps.now());
        }
        if (this.bubble.kind === "ask") {
            this.deps.asked(this.bubble.question, this.deps.now());
        }
        this.leave();
        this.update();
    }

    // The developer clicked his question: it is answered where the answer is given, and it is not put again.
    answer(): void {
        if (this.bubble?.kind !== "ask") {
            return;
        }
        const question = this.bubble.question;
        this.deps.asked(question, this.deps.now());
        this.leave();
        this.deps.answer(question);
        this.update();
    }

    // "Don't show tips again": the setting goes off, the tip counts as seen, and the bubble says where to turn them back on.
    turnOff(): void {
        if (this.bubble?.kind !== "tip") {
            return;
        }
        this.deps.seen(this.bubble.entry, this.deps.now());
        this.deps.turnOff();
        this.bubble = { kind: "off" };
        this.deps.onBubble(this.bubble);
        this.armEnd();
        this.armCheck(UpCheckMs);
    }

    // The face leaves the page: nothing was seen, and nothing waits.
    dispose(): void {
        this.endTimer = this.clear(this.endTimer);
        this.checkTimer = this.clear(this.checkTimer);
        this.leaveTimer = this.clear(this.leaveTimer);
        this.bubble = null;
        this.deps.onUp(false);
    }
}

export type BrokkTip = { bubble: TipBubble; dismiss: () => void; answer: () => void; turnOff: () => void };

// Escape closes the bubble that is up. It is only read: the key goes on to the terminal that owns it.
export function escapeCloses(close: () => void) {
    return (e: { key: string }) => {
        if (e.key === "Escape") {
            close();
        }
    };
}

// `surface`: what only the avatar knows (brokk-tips-store.ts, TipSurfaceFacts). Returns the bubble to draw beside the
// avatar, or null, and what the bubble's buttons do.
export function useBrokkTip(surface: TipSurfaceFacts): BrokkTip {
    const t = useT();
    const model = BrokkTipsModel.getInstance();
    const boss = BossBubbleModel.getInstance();
    const on = useAtomValue(model.onAtom, { store: globalStore });
    const name = useAtomValue(boss.nameAtom, { store: globalStore });
    const groupOpen = useAtomValue(boss.cardOpenAtom, { store: globalStore });
    const talking = useAtomValue(boss.talkingAtom, { store: globalStore });
    const moments = useAtomValue(BrokkColleagueModel.getInstance().momentsAtom, { store: globalStore });
    // The question is part of what a look at the tips reads: it moves the look when it appears or goes.
    const queueAsk = useAtomValue(QueueManager.getInstance().questionAtom, { store: globalStore })?.ask ?? "";
    const [bubble, setBubble] = useState<TipBubble>(null);
    const latest = useRef({ surface, t, name });
    latest.current = { surface, t, name };
    const show = useRef<TipShow>(null);
    if (show.current == null) {
        show.current = new TipShow({
            now: () => model.deps.now(),
            facts: () => model.facts(latest.current.surface),
            memory: () => model.memory(),
            seen: (entry, at) => model.noteSeen(entry, at),
            asked: (question, at) => model.noteAsked(question, at),
            answer: (question) => AgentsViewModel.getInstance().answer(question),
            turnOff: () => model.turnOff(),
            smile: () => BrokkExpressionsModel.getInstance().ask("smile"),
            motion: () => !prefersReducedMotion(),
            text: (shown) => tipWords(shown, latest.current.t, latest.current.name).plain,
            onBubble: setBubble,
            onUp: (up) => model.setUp(up),
            setTimer: (run, ms) => setTimeout(run, ms),
            clearTimer: (timer) => clearTimeout(timer as ReturnType<typeof setTimeout>),
        });
    }
    const helloWaiting = moments.some((moment) => moment.kind === "hello" && moment.shownAt == null);

    useEffect(() => {
        show.current.update();
    }, [
        surface.visible,
        surface.sceneUp,
        surface.cue,
        surface.helloUp,
        on,
        groupOpen,
        talking,
        helloWaiting,
        queueAsk,
    ]);

    useEffect(() => () => show.current.dispose(), []);

    const up = bubble != null;
    useEffect(() => {
        if (!up) {
            return;
        }
        const onKey = escapeCloses(() => show.current.close());
        document.addEventListener("keydown", onKey, true);
        return () => document.removeEventListener("keydown", onKey, true);
    }, [up]);

    const dismiss = useCallback(() => show.current.close(), []);
    const answer = useCallback(() => show.current.answer(), []);
    const turnOff = useCallback(() => show.current.turnOff(), []);
    return { bubble, dismiss, answer, turnOff };
}
