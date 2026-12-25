// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What a file panel keeps of the dialog that gives its selection to an agent (FR-FILE-006 AC-13..17), on the panel's
// model, outside every view of it: a folder change (the panel mounts its listing again) or a hidden tab takes the
// dialog's window away, never what it holds. The files, the developer's words, the agent chosen and the answer of a
// giving that went out live here, so that the dialog opens again as it was and the answer of a giving is always said.
// It stays small and light: the panel's model is in the entry bundle, the dialog is not.

import { globalStore } from "@/app/store/jotaiStore";
import { atom, type PrimitiveAtom } from "jotai";
import type { createStore } from "jotai/vanilla";
import { t } from "../i18n/i18n";
import { serverErrorText } from "../i18n/server-text";
import type { GiveClient } from "./give-client";
import type { GiveAgentPin } from "./give-model";
import { GiveSession, type GiveVerdict } from "./give-session";
import type { ActionDone } from "./selection-actions";

export type GiveNotice = { text: string; name?: string };

export type GiveDraft = {
    panelBlockId: string;
    paths: string[];
    conn: string;
    instruction: string;
    chosenId: string;
    open: boolean;
    sending: boolean;
    // wavesrv's sentence when it typed nothing.
    refusal: GiveNotice;
    // The sentence when it typed without Enter.
    typed: GiveNotice;
    // The message went out and was submitted while the panel's bar, which would have said so, is gone.
    sent: GiveNotice;
    // Asks wavesrv to check again (a refusal changes what it knows).
    round: number;
};

export type GiveChoice = { blockId: string; pin: GiveAgentPin; name: string };

// Must match CodeChanged in pkg/molten/filegive/filegive.go.
const ChangedCode = "changed";

type Store = ReturnType<typeof createStore>;

async function rpcClient(): Promise<GiveClient> {
    return (await import("./give-client")).RpcGiveClient;
}

export type GiveHostOptions = {
    store?: Store;
    // The client the giving goes through, loaded when the first giving starts.
    loadClient?: () => Promise<GiveClient>;
};

export class GiveHostModel {
    blockId: string;
    draftAtom = atom(null) as PrimitiveAtom<GiveDraft>;
    store: Store;
    loadClient: () => Promise<GiveClient>;
    session: GiveSession = null;
    settle: (done: ActionDone | void) => void = null;
    attended: () => boolean = null;

    constructor(blockId: string, opts: GiveHostOptions = {}) {
        this.blockId = blockId;
        this.store = opts.store ?? globalStore;
        this.loadClient = opts.loadClient ?? rpcClient;
    }

    get draft(): GiveDraft {
        return this.store.get(this.draftAtom);
    }

    // `attended` tells whether the selection that asked still shows its bar: it is where a giving that went out is said
    // when the dialog closes, and the dialog says it itself when that place is gone. The promise settles once the dialog
    // is closed, with the label for the bar when something was typed.
    open(paths: string[], conn: string, attended?: () => boolean): Promise<ActionDone | void> {
        if (this.draft != null) {
            return Promise.resolve();
        }
        this.session = null;
        this.attended = attended ?? (() => true);
        return new Promise<ActionDone | void>((settle) => {
            this.settle = settle;
            this.store.set(this.draftAtom, {
                panelBlockId: this.blockId,
                paths,
                conn,
                instruction: "",
                chosenId: null,
                open: false,
                sending: false,
                refusal: null,
                typed: null,
                sent: null,
                round: 0,
            });
        });
    }

    patch(change: Partial<GiveDraft>) {
        const draft = this.draft;
        if (draft == null) {
            return;
        }
        this.store.set(this.draftAtom, { ...draft, ...change });
    }

    // Types once: a giving that runs, or that typed, is never asked again. The dialog stays open while it runs.
    async send(choice: GiveChoice): Promise<void> {
        const draft = this.draft;
        if (draft == null || draft.sending || draft.typed != null || draft.sent != null) {
            return;
        }
        this.patch({ sending: true, refusal: null });
        let verdict: GiveVerdict;
        try {
            if (this.session == null) {
                this.session = new GiveSession(await this.loadClient(), draft.panelBlockId, draft.paths, draft.conn);
            }
            verdict = await this.session.give(choice.blockId, choice.pin, draft.instruction);
        } catch (e) {
            verdict = { kind: "refused", response: { result: "refused", message: "" }, text: serverErrorText(e) };
        }
        if (this.draft == null) {
            return;
        }
        if (verdict == null) {
            this.patch({ sending: false });
            return;
        }
        this.settleVerdict(verdict, choice.name);
    }

    settleVerdict(verdict: GiveVerdict, name: string) {
        switch (verdict.kind) {
            case "sent": {
                const done = t("fileSelect.given", { name });
                if (this.attended()) {
                    this.finish({ done });
                    return;
                }
                this.patch({ sending: false, sent: { text: done, name } });
                return;
            }
            case "typed":
                this.patch({ sending: false, typed: { text: verdict.text, name } });
                return;
        }
        // Another agent took the pane: the developer picks again, seeing the one that is there, instead of the next Send
        // naming it on the strength of a choice made for the one that left.
        const changed = verdict.response?.code === ChangedCode ? { chosenId: null as string } : {};
        this.patch({ sending: false, refusal: { text: verdict.text }, round: this.draft.round + 1, ...changed });
    }

    // The dialog cannot be left while a message is being typed: its answer would have nowhere to go.
    close() {
        const draft = this.draft;
        if (draft == null || draft.sending) {
            return;
        }
        if (draft.typed != null) {
            this.finish({ done: t("fileSelect.giveTyped", { name: draft.typed.name }) });
            return;
        }
        this.finish(draft.sent != null ? { done: draft.sent.text } : undefined);
    }

    finish(done: ActionDone | void) {
        const settle = this.settle;
        this.settle = null;
        this.session = null;
        this.store.set(this.draftAtom, null);
        settle?.(done);
    }

    dispose() {
        this.finish(undefined);
    }
}
