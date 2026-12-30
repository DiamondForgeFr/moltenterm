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
import { ConvRequests, lastOwnWords, RequestReader, requestsByKey, RequestStand } from "./request-model";

const PictureDialog = lazy(() => import("./request-picture-dialog").then((m) => ({ default: m.PictureDialog })));

export type RequestPicture = { id: string; n: number; comment: string };

export type RequestsEnv = {
    byKey: Map<string, ConvRequests>;
    // What the agent does now: where a request of the turn that goes on stands. null when it does nothing the entry may say.
    stand: RequestStand;
    // When the developer last wrote to the agent themselves.
    ownWords: number;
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
    const { byKey, stand } = useRequestsEnv();
    if (stand?.state !== "running") {
        return false;
    }
    return (turn.items ?? []).some((item) =>
        (byKey.get(item.key)?.requests ?? []).some((request) => request.outcome == null)
    );
}

// What the agent's state says for the request it works on. The reason is a question it asked, else the words of its own
// notice; while a card of the message field asks the developer, the card says it. Work left in the background is not the
// request's: its turn is over.
export function requestStand(state: ConversationState, agent: AgentStateInfo, asking: boolean): RequestStand {
    if (turnWaits(agent, asking)) {
        const question = waitingQuestions(state)[0];
        const notice = agent?.state === "waiting" && !asking ? serverText(agent.messagetext, agent.message) : "";
        return { state: "waiting", reason: question ?? notice ?? "" };
    }
    return agent?.state === "working" && !agent.background ? { state: "running" } : null;
}

export function RequestsProvider({
    state,
    earlier,
    agent,
    asking,
    reader,
    children,
}: {
    state: ConversationState;
    earlier: EarlierHeld;
    agent: AgentStateInfo;
    asking: boolean;
    reader?: RequestReader;
    children: React.ReactNode;
}) {
    const [full, setFull] = useState<RequestPicture>(null);
    const cache = useMemo(() => new ImageCache(), []);
    useEffect(() => () => cache.clear(), [cache]);
    const byKey = useMemo(() => requestsByKey(earlier.requests, state.requests), [earlier.requests, state.requests]);
    const now = requestStand(state, agent, asking);
    const reason = now?.state === "waiting" ? now.reason : "";
    const stand = useMemo(() => now, [now?.state, reason]);
    const ownWords = useMemo(() => (byKey.size === 0 ? 0 : lastOwnWords(state.turns, byKey)), [state.turns, byKey]);
    const env = useMemo<RequestsEnv>(
        () => ({
            byKey,
            stand,
            ownWords,
            whole: reader?.whole,
            picture: reader == null ? undefined : (id, n) => cache.load(`${id}|${n}`, () => reader.picture(id, n)),
            enlarge: setFull,
        }),
        [byKey, stand, ownWords, reader, cache]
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
