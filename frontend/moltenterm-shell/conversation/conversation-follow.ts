// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Follows the conversation of a terminal's agent (FR-CONV-002, #3069). One view leases the block's session from wavesrv
// under its own id, renews the lease while the view shows, and asks for what changed since the revision it holds each
// time wavesrv's event says that something did. The event carries no text of the session: the text comes from the
// answer, to this window alone. Its collaborators are handed in, so the rules are tested without a window.

import { unwireError } from "../i18n/server-text";
import {
    ConversationCloseCommand,
    ConversationCommand,
    ConversationState,
    ConversationView,
    emptyConversation,
    foldConversation,
} from "./conversation-model";

export type ConversationDeps = {
    call: (command: string, data: unknown) => Promise<unknown>;
    // Calls the handler when wavesrv says the block's conversation changed.
    subscribe: (blockId: string, handler: () => void) => () => void;
    // Calls run every ms while the view shows; the lease lasts 45 s in wavesrv, so the period is well under it.
    every: (ms: number, run: () => void) => () => void;
    // Whether the view shows now (its tab on screen, the window not minimised), and the handler called each time it
    // comes back to show.
    shown: () => boolean;
    onShown: (handler: () => void) => () => void;
    // The error of a failed call, in the interface language.
    onError?: (e: unknown) => void;
};

// The lease wavesrv keeps a conversation view for is 45 s (pkg/molten/companion/manager.go, leaseDuration).
export const LeaseRenewMs = 15000;

export type ConversationFollow = {
    blockId: string;
    viewId: string;
    deps: ConversationDeps;
    onState: (state: ConversationState) => void;
    // What the window kept of this conversation while no view followed it (#3068): wavesrv's first answer is then only
    // what changed since, and what the view held stays where it is. Revisions only grow across leases, so a revision the
    // window holds is never ahead of wavesrv's.
    initial?: ConversationState;
};

// followConversation starts following and returns what ends it: the lease is closed in wavesrv, which frees the
// conversation it built once no other view holds it.
export function followConversation(follow: ConversationFollow): () => void {
    const { blockId, viewId, deps, onState } = follow;
    let state = follow.initial?.status === "ready" ? follow.initial : emptyConversation();
    let stopped = false;
    let running = false;
    let again = false;

    const publish = (next: ConversationState) => {
        if (stopped || next === state) {
            return;
        }
        state = next;
        onState(state);
    };

    const ask = async (since: number): Promise<ConversationView> => {
        return (await deps.call(ConversationCommand, { blockid: blockId, viewid: viewId, since })) as ConversationView;
    };

    // One answer at a time: two folded out of order would put an older revision over a newer one. An answer that does
    // not fit what the window holds is asked again from the start, once.
    const settle = async () => {
        const view = await ask(state.rev);
        if (stopped || view?.blockid !== blockId) {
            return;
        }
        const folded = foldConversation(state, view);
        publish(folded.state);
        if (!folded.reset) {
            return;
        }
        const whole = await ask(0);
        if (stopped || whole?.blockid !== blockId) {
            return;
        }
        publish(foldConversation(state, whole, true).state);
    };

    // A failed call keeps what the window shows; with nothing shown yet it says why, so the view is never empty and mute.
    const fail = (e: unknown) => {
        deps.onError?.(e);
        if (state.status === "ready") {
            return;
        }
        const { text, english } = unwireError(
            e instanceof Error ? e.message : String((e as { message?: string })?.message ?? e ?? "")
        );
        publish({ ...emptyConversation("reason"), message: english, messagetext: text ?? undefined });
    };

    const pull = () => {
        if (stopped) {
            return;
        }
        if (running) {
            again = true;
            return;
        }
        running = true;
        void (async () => {
            try {
                do {
                    again = false;
                    try {
                        await settle();
                    } catch (e) {
                        fail(e);
                    }
                } while (again && !stopped);
            } finally {
                running = false;
            }
        })();
    };

    // A view nobody looks at asks for nothing: a question renews its lease, which would keep wavesrv reading the session
    // for a view that is hidden while the agent works. An event that comes meanwhile leaves what the view holds stale,
    // and the view asks once when it shows again.
    const pullIfShown = () => {
        if (!deps.shown()) {
            return;
        }
        pull();
    };

    let unsubscribe = () => {};
    try {
        unsubscribe = deps.subscribe(blockId, pullIfShown);
    } catch (e) {
        deps.onError?.(e);
    }
    const stopRenew = deps.every(LeaseRenewMs, pullIfShown);
    // The lease may have lapsed while the view was away, whether or not anything changed: asking again renews it.
    const stopShown = deps.onShown(pull);
    pull();

    return () => {
        if (stopped) {
            return;
        }
        stopped = true;
        stopRenew();
        stopShown();
        unsubscribe();
        // wavesrv drops the lease when it ends anyway.
        deps.call(ConversationCloseCommand, { blockid: blockId, viewid: viewId }).catch(() => {});
    };
}
