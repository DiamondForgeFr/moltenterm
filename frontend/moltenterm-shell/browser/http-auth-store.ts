// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The HTTP sign-in questions of a browser panel (#2726). Kept apart from the dialog so the panel holds the questions
// without loading the dialog's code, which only arrives once a page asks (NFR-PERF-003, bundle.initialJsMB).
//
// A question here is the ask main sent: a host, a scheme, whether it is a retry and the user name of the last try. The
// answer is never kept: answer() hands the credentials to the preload and keeps nothing, so no atom, no store and no
// setting ever holds a password, and no RPC carries it.

import { getApi } from "@/app/store/global";
import { globalStore } from "@/app/store/jotaiStore";
import { atom, PrimitiveAtom } from "jotai";
import { HttpAuthAsk, HttpAuthDismiss, HttpAuthSignIn } from "./http-auth";
import { TabAsks } from "./tab-asks";

type HttpAuthApi = {
    moltentermHttpAuthAnswer?: (requestId: string, decision: string, username?: string, password?: string) => void;
};

// The panels that hold a sign-in question, by block id, with how many: the carpet's tab strip marks a panel that waits
// for the developer's sign-in even when another tab or panel is in front.
export const SignInWaitingAtom = atom({}) as PrimitiveAtom<Record<string, number>>;

export class HttpAuthModel extends TabAsks<HttpAuthAsk> {
    blockId: string;

    constructor(blockId = "") {
        super();
        this.blockId = blockId;
    }

    add(tabId: string, ask: HttpAuthAsk): void {
        super.add(tabId, ask);
        this.publish();
    }

    remove(requestId: string): void {
        super.remove(requestId);
        this.publish();
    }

    // Sign in sends the credentials to main, which gives them to the one request. Anything else is a cancel and sends none.
    answer(requestId: string, decision: string, username = "", password = ""): void {
        this.remove(requestId);
        const api = getApi() as HttpAuthApi;
        if (decision === HttpAuthSignIn) {
            api.moltentermHttpAuthAnswer?.(requestId, decision, username, password);
            return;
        }
        api.moltentermHttpAuthAnswer?.(requestId, HttpAuthDismiss);
    }

    // A closed tab cancels what its pages asked.
    forgetTab(tabId: string): void {
        for (const ask of this.asksOf(tabId)) {
            this.answer(ask.requestid, HttpAuthDismiss);
        }
    }

    // The panel is gone: every question it held is cancelled, and its mark goes.
    dispose(): void {
        for (const tabId of Object.keys(globalStore.get(this.asksAtom))) {
            this.forgetTab(tabId);
        }
    }

    private publish(): void {
        if (this.blockId === "") {
            return;
        }
        let count = 0;
        for (const list of Object.values(globalStore.get(this.asksAtom))) {
            count += list.length;
        }
        const all = globalStore.get(SignInWaitingAtom);
        if ((all[this.blockId] ?? 0) === count) {
            return;
        }
        const { [this.blockId]: _gone, ...rest } = all;
        globalStore.set(SignInWaitingAtom, count > 0 ? { ...rest, [this.blockId]: count } : rest);
    }
}
