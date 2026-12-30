// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// A request to the companion of a terminal to bring its Context block in front of the developer (#3041): the context figure
// of the message field asks for it. The block answers it once it is drawn, and forgets it. As the request of the list of
// sessions (companion-pick-request.ts), it is for the opening that asked for it: one that was never answered is forgotten at
// the next opening of a companion that is not its own (companion-open.ts).

import { globalStore } from "@/app/store/jotaiStore";
import { atom, PrimitiveAtom } from "jotai";

export type ContextRequest = { blockid: string; at: number };

export const contextRequestAtom = atom(null) as PrimitiveAtom<ContextRequest>;

export function requestContextBlock(terminalBlockId: string) {
    globalStore.set(contextRequestAtom, { blockid: terminalBlockId, at: Date.now() });
}

export function answerContextRequest(request: ContextRequest) {
    if (globalStore.get(contextRequestAtom) === request) {
        globalStore.set(contextRequestAtom, null);
    }
}

export function forgetContextRequest() {
    if (globalStore.get(contextRequestAtom) != null) {
        globalStore.set(contextRequestAtom, null);
    }
}
