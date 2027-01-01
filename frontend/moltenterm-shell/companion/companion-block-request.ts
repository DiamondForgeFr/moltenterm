// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// A request to the companion of a terminal to bring one of its blocks in front of the developer: the message field's context
// figure asks for the Context block (#3041), its agents for the Agents block (#3211). The block answers it once it is drawn
// (companion-reveal.ts), and forgets it. As the request of the list of sessions (companion-pick-request.ts), it is for the
// opening that asked for it: one that was never answered is forgotten at the next opening of a companion that is not its own
// (companion-open.ts).

import { globalStore } from "@/app/store/jotaiStore";
import { atom, PrimitiveAtom } from "jotai";

export type AskedBlock = "context" | "agents";

export type BlockRequest = { blockid: string; section: AskedBlock; at: number };

export const blockRequestAtom = atom(null) as PrimitiveAtom<BlockRequest>;

export function requestBlock(terminalBlockId: string, section: AskedBlock) {
    globalStore.set(blockRequestAtom, { blockid: terminalBlockId, section, at: Date.now() });
}

export function answerBlockRequest(request: BlockRequest) {
    if (globalStore.get(blockRequestAtom) === request) {
        globalStore.set(blockRequestAtom, null);
    }
}

export function forgetBlockRequest() {
    if (globalStore.get(blockRequestAtom) != null) {
        globalStore.set(blockRequestAtom, null);
    }
}
