// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What the entries of the requests read (FR-CONV-007, #3166): which message of the conversation is a request, what the agent
// does now, and the way to read a whole request and the pictures of its comments. The view provides it round the list; a turn
// drawn without it (a test, another surface) shows its messages as they are.

import { createContext, lazy, Suspense, useContext, useEffect, useMemo, useState } from "react";
import type { AgentStateInfo } from "../agent-state-model";
import { CompanionImage, ImageCache } from "../companion/companion-tips-model";
import { serverText } from "../i18n/server-text";
import { turnWaits } from "./conversation-live";
import { ConversationState, ConvTurn, EarlierHeld, waitingQuestions } from "./conversation-model";
import { tellsItself } from "./request-brokk";
import { ConvRequest, ConvRequests, lastOwnWords, RequestReader, requestsByKey, RequestStand } from "./request-model";

const PictureDialog = lazy(() => import("./request-picture-dialog").then((m) => ({ default: m.PictureDialog })));

export type RequestPicture = { id: string; n: number; comment: string };

export type RequestsEnv = {
    byKey: Map<string, ConvRequests>;
    // What the agent does now: where a request of the turn that goes on stands. null when it does nothing the entry may say.
    stand: RequestStand;
    // When the developer last wrote to the agent themselves.
    ownWords: number;
    // The name of the foreman who speaks for MoltenTerm (FR-BOSS-005, #2149). Without one, the developer hid him: its requests
    // come from MoltenTerm.
    brokk?: string;
    // The turn the end of the session cut, by its key.
    cutTurn?: string;
    // The whole request: null once it is no longer kept. Without it nothing can be unfolded but the raw text.
    whole?: RequestReader["whole"];
    // A picture of a request's comment, read once and kept for a while: null when it cannot be read.
    picture?: (id: string, n: number) => Promise<CompanionImage>;
    enlarge?: (picture: RequestPicture) => void;
};

const None: RequestsEnv = { byKey: new Map(), stand: null, ownWords: 0 };

const RequestsContext = createContext<RequestsEnv>(None);

export function useRequestsEnv(): RequestsEnv {
    return useContext(RequestsContext);
}

// The requests the message of a key is made of, null for a message that is the developer's.
export function useRequestsOf(key: string): ConvRequests {
    return useContext(RequestsContext).byKey.get(key) ?? null;
}

// The entry of a request of this turn already says the agent is on it, and since when: the turn does not say it again.
export function useRequestSaysWorking(turn: ConvTurn): boolean {
    const { byKey, stand, brokk } = useRequestsEnv();
    if (stand?.state !== "running") {
        return false;
    }
    const silent = (request: ConvRequest) => isBrokks(request, brokk) && tellsItself(request);
    return (turn.items ?? []).some((item) =>
        (byKey.get(item.key)?.requests ?? []).some((request) => request.outcome == null && !silent(request))
    );
}

// The turn the session ended in the middle of. Not every transcript closes its last turn: one whose last word is the
// agent's answer may well be finished, so nothing is said of it.
function cutBySession(state: ConversationState): string {
    const last = state.turns[state.turns.length - 1];
    if (!state.ended || last == null || last.ended || last.items[last.items.length - 1]?.kind === "text") {
        return undefined;
    }
    return last.key;
}

// A request of MoltenTerm's own, which Brokk tells while he is shown.
export function isBrokks(request: ConvRequest, brokk: string): boolean {
    return request.from == null && !!brokk;
}

// What the agent's state says for the request it works on. The reason is a question it asked, else the words of its own
// notice; while a card of the message field asks the developer, the card says it. Work left in the background is not the
// request's: its turn is over.
export function requestStand(state: ConversationState, agent: AgentStateInfo, asking: boolean): RequestStand {
    if (turnWaits(agent, asking)) {
        const question = waitingQuestions(state)[0];
        const notice = agent?.state === "waiting" && !asking ? serverText(agent.messagetext, agent.message) : "";
        const reason = question ?? notice ?? "";
        const worded = question == null && agent?.messagetext?.code != null;
        return worded ? { state: "waiting", reason, worded } : { state: "waiting", reason };
    }
    return agent?.state === "working" && !agent.background ? { state: "running" } : null;
}

export function RequestsProvider({
    state,
    earlier,
    agent,
    asking,
    brokk,
    reader,
    children,
}: {
    state: ConversationState;
    earlier: EarlierHeld;
    agent: AgentStateInfo;
    asking: boolean;
    brokk?: string;
    reader?: RequestReader;
    children: React.ReactNode;
}) {
    const [full, setFull] = useState<RequestPicture>(null);
    const cache = useMemo(() => new ImageCache(), []);
    useEffect(() => () => cache.clear(), [cache]);
    const byKey = useMemo(() => requestsByKey(earlier.requests, state.requests), [earlier.requests, state.requests]);
    const now = requestStand(state, agent, asking);
    const reason = now?.state === "waiting" ? now.reason : "";
    const worded = now?.state === "waiting" && now.worded === true;
    const stand = useMemo(() => now, [now?.state, reason, worded]);
    const ownWords = useMemo(() => (byKey.size === 0 ? 0 : lastOwnWords(state.turns, byKey)), [state.turns, byKey]);
    const cutTurn = cutBySession(state);
    const env = useMemo<RequestsEnv>(
        () => ({
            byKey,
            stand,
            ownWords,
            brokk,
            cutTurn,
            whole: reader?.whole,
            picture: reader == null ? undefined : (id, n) => cache.load(`${id}|${n}`, () => reader.picture(id, n)),
            enlarge: setFull,
        }),
        [byKey, stand, ownWords, brokk, cutTurn, reader, cache]
    );
    return (
        <RequestsContext.Provider value={env}>
            {children}
            {full != null ? (
                <Suspense fallback={null}>
                    <PictureDialog picture={full} load={env.picture} onClose={() => setFull(null)} />
                </Suspense>
            ) : null}
        </RequestsContext.Provider>
    );
}

// A picture of a comment: undefined while it is being read, null when it cannot be read or there is none to read.
export function useRequestPicture(id: string, n: number, there: boolean): CompanionImage {
    const { picture } = useRequestsEnv();
    const [found, setFound] = useState<CompanionImage>(there && picture != null ? undefined : null);
    useEffect(() => {
        if (!there || picture == null) {
            setFound(null);
            return;
        }
        let gone = false;
        setFound(undefined);
        picture(id, n).then(
            (image) => !gone && setFound(image?.data ? image : null),
            () => !gone && setFound(null)
        );
        return () => {
            gone = true;
        };
    }, [picture, id, n, there]);
    return found;
}
