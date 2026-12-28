// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The Validate window's source of explanations (FR-REV-039, #3129): wavesrv's `molten:prexplain` route, through the client
// (explanation-client.ts). The client loads the first time a window reads or asks, never with the startup, so the bundle
// the first paint needs does not grow (on-demand-imports.test.ts). A window registers the source when it is made.

import { getLocale } from "../i18n/i18n";
import type { ReviewPrInfo } from "./review-client";
import type { PrExplanation } from "./review-explanation";
import { ExplanationHint, ExplanationSource, setExplanationSource } from "./review-explanation-source";

type Client = typeof import("./explanation-client");

let loading: Promise<Client> = null;

// One load for every caller; a load that failed (a chunk that did not arrive) is tried again by the next one.
function loadClient(): Promise<Client> {
    loading ??= import("./explanation-client").catch((e) => {
        loading = null;
        throw e;
    });
    return loading;
}

// What the window shows when the client could not even be loaded. The client's own `failedAnswer` is the same state, but
// the client is not imported here, so it stays out of the startup bundle.
function unavailable(lang: string): PrExplanation {
    return { state: "failed", lang, reason: "unavailable", retry: true };
}

function requestOf(pr: ReviewPrInfo, lang: string, hint?: ExplanationHint) {
    const tickets = hint?.tickets ?? [];
    return {
        dir: pr.dir,
        repo: pr.repo,
        number: pr.number,
        lang,
        headoid: hint?.headoid || pr.headoid || undefined,
        tickets: tickets.length > 0 ? tickets : undefined,
    };
}

async function answerOf(
    pr: ReviewPrInfo,
    lang: string,
    hint: ExplanationHint,
    how: { auto?: boolean; explain?: boolean }
): Promise<PrExplanation> {
    let client: Client;
    try {
        client = await loadClient();
    } catch (e) {
        console.log("[review] the explanation's client could not be loaded", e);
        return unavailable(lang);
    }
    return client.askExplanation({ ...requestOf(pr, lang, hint), ...how });
}

// read: the window is open on the pull request, so wavesrv writes the text by itself unless the developer turned the
// explanations off, and while the cap allows. ask: the developer's click, for this pull request alone.
export const WiredExplanationSource: ExplanationSource = {
    read(pr, hint) {
        return answerOf(pr, getLocale(), hint, { auto: true });
    },
    ask(pr, language, hint) {
        return answerOf(pr, language, hint, { explain: true });
    },
    // The event holds no text, so the source reads the state itself, with no run started and with the window's hint (the
    // head it shows, the tickets it knows) as at a read: a window that gets it in the language it shows. An answer of
    // wavesrv that did not come (`unavailable`) leaves the window with what it shows.
    subscribe(pr, listener, hint) {
        let stopped = false;
        let stop: () => void = null;
        let latest = 0;
        loadClient()
            .then((client) => {
                if (stopped) {
                    return;
                }
                stop = client.subscribeExplanation(pr.repo, pr.number, () => {
                    const mine = ++latest;
                    client
                        .askExplanation(requestOf(pr, getLocale(), hint?.()))
                        .then((explanation) => {
                            if (stopped || mine !== latest || explanation.reason === "unavailable") {
                                return;
                            }
                            listener(explanation);
                        })
                        .catch((e) => console.log("[review] the explanation could not be read after its event", e));
                });
            })
            .catch((e) => console.log("[review] the explanation's events could not be followed", e));
        return () => {
            stopped = true;
            stop?.();
            stop = null;
        };
    },
};

export function wireExplanationSource(): void {
    setExplanationSource(WiredExplanationSource);
}
