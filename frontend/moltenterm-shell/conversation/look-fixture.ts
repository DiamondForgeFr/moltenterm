// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// A terminal whose conversation is in front, for the tests of what changes its look or its focus: the developer wants the
// conversation, and wavesrv says its session is there. The store is the app's own, over calls that stay in the test.

import { atom, type PrimitiveAtom } from "jotai";
import { expect, vi } from "vitest";
import { runKey } from "./look-model";
import { LookStore } from "./look-store";

export type ShownConversation = {
    store: LookStore;
    // What the terminal's meta holds, and what the store asks wavesrv to write there.
    chosen: PrimitiveAtom<unknown>;
    write: ReturnType<typeof vi.fn>;
};

// agent: one whose session the view reads. The store is the app's until LookStore.resetInstance().
export async function showConversation(blockId: string, agent: string): Promise<ShownConversation> {
    const chosen = atom("conversation" as unknown) as PrimitiveAtom<unknown>;
    const run = atom(runKey({ agent, started: 1, hooked: true }));
    const write = vi.fn(async () => {});
    const store = new LookStore(
        {
            call: async () => ({ blockid: blockId, status: "available" }),
            subscribe: () => () => {},
            write,
            subscribeClose: () => () => {},
        },
        {
            previewAtom: atom(true),
            openAsAtom: atom([] as string[]),
            chosenAtom: () => chosen,
            connectionAtom: () => atom(""),
            runKeyAtom: () => run,
            activityAtom: () => atom(""),
        }
    );
    (LookStore as unknown as { instance: LookStore }).instance = store;
    store.watch(blockId);
    await vi.waitFor(() => expect(store.state(blockId).displayed).toBe("conversation"), { timeout: 30000 });
    return { store, chosen, write };
}
