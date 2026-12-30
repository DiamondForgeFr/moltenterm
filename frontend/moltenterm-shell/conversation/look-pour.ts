// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// When a change of look pours (FR-CONV-008, #3171): only the one the developer asked for (the switch, the shortcut, the
// command, a button that goes to the terminal), on a panel that shows, without reduced motion. The look is a block's meta, which comes back from wavesrv, so the
// gesture is noted when it is made and taken when the look changes; a change nobody asked for finds no note and shows at once.
//
// This is the little every terminal's view holds. What draws (pour/pour-play.ts) loads at a quiet moment once a conversation has
// shown, and a switch never waits for it: one that comes before is made at once.

import { globalStore } from "@/app/store/jotaiStore";
import { atom, Atom, PrimitiveAtom } from "jotai";
import { prefersReducedMotion } from "../molten-motion";
import type { Look } from "./look-model";
import { LookStore } from "./look-store";
import type * as PourPlay from "./pour/pour-play";

export type Pour = {
    id: number;
    // The view asked for, which is in front already; the other one leaves.
    to: Look;
    // The lava has left the panel: only the steam is still there.
    poured: boolean;
};

// A gesture of the developer, told apart from a later one for the same look.
export type Ask = { look: Look };

export type PourEffect = Pick<typeof PourPlay, "playPour">;

export type PourDeps = {
    load: () => Promise<PourEffect>;
    reducedMotion: () => boolean;
    whenQuiet: (fn: () => void) => void;
};

const QuietFallbackMs = 1000;

const windowPourDeps: PourDeps = {
    load: () => import("./pour/pour-play"),
    reducedMotion: () => prefersReducedMotion(),
    whenQuiet: (fn) => {
        if (window.requestIdleCallback != null) {
            window.requestIdleCallback(() => fn());
            return;
        }
        setTimeout(fn, QuietFallbackMs);
    },
};

// The view that leaves is still to be seen under the lava.
export function leavingLook(pour: Pour): Look {
    if (pour == null || pour.poured) {
        return null;
    }
    return pour.to === "conversation" ? "terminal" : "conversation";
}

// The look the panel's own ground is for. While both views show, it stays the conversation's, whose theme is the app's: the
// terminal brings its ground with it (look-pour-view.tsx), and a dark terminal in the light theme does not turn the conversation
// that leaves dark.
export function groundLook(look: Look, pour: Pour): Look {
    return leavingLook(pour) == null ? look : "conversation";
}

export class LookPours {
    private static instance: LookPours = null;

    deps: PourDeps;
    // The look the developer asked for in each block, until the look changes.
    asked = new Map<string, Ask>();
    // The pour each block plays now.
    playingAtom = atom({} as Record<string, Pour>) as PrimitiveAtom<Record<string, Pour>>;
    pourAtoms = new Map<string, Atom<Pour>>();
    effect: PourEffect = null;
    preparing = false;
    lastId = 0;

    constructor(deps: PourDeps = windowPourDeps) {
        this.deps = deps;
    }

    static getInstance(): LookPours {
        if (LookPours.instance == null) {
            LookPours.instance = new LookPours();
        }
        return LookPours.instance;
    }

    static resetInstance(): void {
        LookPours.instance = null;
    }

    pourAtom(blockId: string): Atom<Pour> {
        let rtn = this.pourAtoms.get(blockId);
        if (rtn == null) {
            rtn = atom((get) => get(this.playingAtom)[blockId] ?? null);
            this.pourAtoms.set(blockId, rtn);
        }
        return rtn;
    }

    pour(blockId: string): Pour {
        return globalStore.get(this.playingAtom)[blockId] ?? null;
    }

    // A conversation shows: the next switch can pour. A load that failed is tried again the next time.
    prepare() {
        if (this.effect != null || this.preparing) {
            return;
        }
        this.preparing = true;
        this.deps.whenQuiet(() => void this.load());
    }

    private async load() {
        try {
            this.effect = await this.deps.load();
        } catch (e) {
            console.log("the pour of a look did not load", e);
        } finally {
            this.preparing = false;
        }
    }

    // The developer asks for a look. Said before the choice is made, since the look can change during it.
    ask(blockId: string, look: Look): Ask {
        if (LookStore.getInstance().state(blockId).displayed === look) {
            this.asked.delete(blockId);
            return null;
        }
        const ask = { look };
        this.asked.set(blockId, ask);
        return ask;
    }

    // The developer chose a look: the change it makes pours. A choice that could not be saved changes nothing, so its note goes
    // too, or the next change nobody asked for would pour; a gesture made since keeps its own.
    async choose(blockId: string, look: Look, store: Pick<LookStore, "choose"> = LookStore.getInstance()) {
        const ask = this.ask(blockId, look);
        try {
            await store.choose(blockId, look);
        } catch (e) {
            if (ask != null && this.asked.get(blockId) === ask) {
                this.asked.delete(blockId);
            }
            console.log("the look chosen was not saved", e);
        }
    }

    // The look asked for cannot show now, or MoltenTerm changes the look itself: what comes is no longer that gesture's.
    forgetAsk(blockId: string) {
        this.asked.delete(blockId);
    }

    // The look in front changed. Said before the page draws it, so that its first frame has the view that leaves.
    changed(blockId: string, to: Look, showing: boolean) {
        const asked = this.asked.get(blockId)?.look === to;
        this.asked.delete(blockId);
        if (!asked || !showing || this.effect == null || this.deps.reducedMotion()) {
            this.end(blockId);
            return;
        }
        this.set(blockId, { id: ++this.lastId, to, poured: false });
    }

    poured(blockId: string, id: number) {
        const pour = this.pour(blockId);
        if (pour?.id === id) {
            this.set(blockId, { ...pour, poured: true });
        }
    }

    // id: the pour that ended, none for whichever plays.
    end(blockId: string, id?: number) {
        const pour = this.pour(blockId);
        if (pour != null && (id == null || pour.id === id)) {
            this.set(blockId, null);
        }
    }

    // The terminal's view went away.
    forget(blockId: string) {
        this.asked.delete(blockId);
        this.end(blockId);
        this.pourAtoms.delete(blockId);
    }

    private set(blockId: string, pour: Pour) {
        const { [blockId]: _, ...others } = globalStore.get(this.playingAtom);
        globalStore.set(this.playingAtom, pour == null ? others : { ...others, [blockId]: pour });
    }
}
