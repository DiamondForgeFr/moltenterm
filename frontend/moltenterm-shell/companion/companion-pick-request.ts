// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// A request to the companion of a terminal to open its list of sessions (#3068): the conversation of a terminal whose
// session MoltenTerm cannot tell sends the developer to the one place they choose it. The companion that shows the
// terminal answers the request when it sees it, and forgets it. A request is for the opening that asked for it: one the
// companion never answered is forgotten at the next opening of a companion that is not its own (companion-open.ts), so it
// never opens the list of a companion the developer opened for something else.

import { globalStore } from "@/app/store/jotaiStore";
import { atom, PrimitiveAtom } from "jotai";

export type SessionPickRequest = { blockid: string; at: number };

export const sessionPickRequestAtom = atom(null) as PrimitiveAtom<SessionPickRequest>;

export function requestSessionPicker(terminalBlockId: string) {
    globalStore.set(sessionPickRequestAtom, { blockid: terminalBlockId, at: Date.now() });
}

export function answerSessionPicker(request: SessionPickRequest) {
    if (globalStore.get(sessionPickRequestAtom) === request) {
        globalStore.set(sessionPickRequestAtom, null);
    }
}

export function forgetSessionPicker() {
    if (globalStore.get(sessionPickRequestAtom) != null) {
        globalStore.set(sessionPickRequestAtom, null);
    }
}
