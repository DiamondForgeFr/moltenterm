// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Which view of Brokk's Agents panel the developer asked for (FR-MC-055, #2986): the panel opens on Agents as it always did,
// and on Queue only when he asks, by the switch, a "See the queue" link, or Brokk's question. This file is on the startup
// path (the links of the companion and the Project view call it), so it holds the request and nothing of the queue itself.

import { globalStore } from "@/app/store/jotaiStore";
import { atom, PrimitiveAtom } from "jotai";
import type { QueueQuestion } from "../agent-queue/queue-model";
import { BossBubbleModel } from "./boss-store";

// His talk field takes the keyboard once his group is in (it arrives after two frames), so that his question and its
// replies show in the conversation window that opens with it. Written here and not imported from the brainstorm's store,
// which this startup module must not pull in.
function focusTalkInput(tries = 12): void {
    if (typeof document === "undefined") {
        return;
    }
    const field = document.querySelector<HTMLTextAreaElement>("[data-testid='brokk-talk-input']");
    if (field != null) {
        field.focus({ preventScroll: true });
        return;
    }
    if (tries > 0) {
        requestAnimationFrame(() => focusTalkInput(tries - 1));
    }
}

export type AgentsViewKind = "agents" | "queue";

// dir: the project whose tasks the view scrolls to ("" for none); edit: open the priority editor with Brokk's draft.
export type QueueRequest = { seq: number; dir: string; edit: boolean };

export class AgentsViewModel {
    private static instance: AgentsViewModel = null;

    requestAtom = atom(null) as PrimitiveAtom<QueueRequest>;
    // The question about a project that joined the queue, put in his talk window with its replies until it is answered.
    questionAtom = atom(null) as PrimitiveAtom<QueueQuestion>;
    // What Brokk said of the last answer to his question or his proposal, until the conversation window closes.
    noteAtom = atom(null) as PrimitiveAtom<string>;
    // The seq of the last request the panel took, so a request is read once however many panels mount.
    private takenSeq = 0;

    private constructor() {}

    static getInstance(): AgentsViewModel {
        if (!AgentsViewModel.instance) {
            AgentsViewModel.instance = new AgentsViewModel();
        }
        return AgentsViewModel.instance;
    }

    // The developer's click: Brokk's group opens on the Queue view, or goes to it when it is open already.
    openQueue(options: { dir?: string; edit?: boolean } = {}): void {
        const seq = (globalStore.get(this.requestAtom)?.seq ?? 0) + 1;
        globalStore.set(this.requestAtom, { seq, dir: options.dir ?? "", edit: options.edit === true });
        BossBubbleModel.getInstance().showPanel("agents");
    }

    // The developer's click on Brokk's question: the one about the priorities opens the Queue view on the editor with his
    // draft; the one about a project opens his talk window, where the replies are.
    answer(question: QueueQuestion): void {
        if (question.dir === "") {
            this.openQueue({ edit: true });
            return;
        }
        globalStore.set(this.questionAtom, question);
        BossBubbleModel.getInstance().openCard(undefined, { force: true });
        focusTalkInput();
    }

    closeQuestion(): void {
        globalStore.set(this.questionAtom, null);
    }

    say(note: string): void {
        globalStore.set(this.noteAtom, note);
    }

    // The request not read yet, once.
    take(): QueueRequest {
        const request = globalStore.get(this.requestAtom);
        if (request == null || request.seq <= this.takenSeq) {
            return null;
        }
        this.takenSeq = request.seq;
        return request;
    }
}
