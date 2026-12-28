// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// FR-REV-039: how the Validate window reads and asks the explanation through its source: what it passes (the tickets it
// knows, the head it shows, the interface language), that it listens to the source only while it is open, and that an
// answer for another pull request, head or language, or a slower one, never shows.

import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("./review-client", () => ({
    reviewExplainFacts: vi.fn(async () => ({ number: 7, files: 0 }) as any),
    reviewMerge: vi.fn(),
    reviewMergeCancel: vi.fn(async () => {}),
    reviewMergePlan: vi.fn(async () => ({ id: "p1", canmerge: true, methods: ["rebase"] }) as any),
    reviewState: vi.fn(async () => ({ updatedat: 1 }) as any),
    subscribeReviewState: () => () => {},
}));
vi.mock("../reviews/reviews-client", () => ({ reviewsGet: vi.fn(async () => null as any) }));
vi.mock("./review-cleanup", () => ({
    removeKeptWorktree: vi.fn(async () => {}),
    removeLeftover: vi.fn(async () => {}),
}));
vi.mock("./review-panels", () => ({ closePanels: vi.fn(async () => {}) }));

import { globalStore } from "@/app/store/jotaiStore";
import { atom, PrimitiveAtom } from "jotai";
import { getLocale, I18nModel } from "../i18n/i18n";
import type { ReviewPrInfo, ReviewState } from "./review-client";
import { reviewExplainFacts } from "./review-client";
import type { PrExplanation } from "./review-explanation";
import {
    ExplanationHint,
    ExplanationSource,
    knownTickets,
    sameLanguage,
    setExplanationSource,
} from "./review-explanation-source";
import { ReviewValidateModel } from "./review-validate-model";

afterEach(() => {
    setExplanationSource(null);
    I18nModel.getInstance().setLanguageSetting("en");
});

const Head = "a".repeat(40);
const Pr: ReviewPrInfo = {
    dir: "/p",
    repo: "o/r",
    number: 7,
    headref: "fix/7-x",
    baseref: "develop",
    headoid: Head,
    ticket: 7,
};

type Deferred = { promise: Promise<PrExplanation>; resolve(value: PrExplanation): void; reject(error: unknown): void };

function deferred(): Deferred {
    const rtn = {} as Deferred;
    rtn.promise = new Promise<PrExplanation>((resolve, reject) => {
        rtn.resolve = resolve;
        rtn.reject = reject;
    });
    return rtn;
}

// A source that answers what each test hands it, and remembers what it was asked and who listens.
function makeSource() {
    const rtn = {
        reads: [] as { pr: ReviewPrInfo; hint: ExplanationHint }[],
        asks: [] as { pr: ReviewPrInfo; language: string; hint: ExplanationHint }[],
        subscriptions: 0,
        stops: 0,
        listener: null as (explanation: PrExplanation | null) => void,
        hintOf: null as () => ExplanationHint,
        nextRead: (): Promise<PrExplanation> => Promise.resolve({ state: "none" }),
        nextAsk: (): Promise<PrExplanation> => Promise.resolve({ state: "writing" }),
        source: null as ExplanationSource,
    };
    rtn.source = {
        read: (pr, hint) => {
            rtn.reads.push({ pr, hint });
            return rtn.nextRead();
        },
        ask: (pr, language, hint) => {
            rtn.asks.push({ pr, language, hint });
            return rtn.nextAsk();
        },
        subscribe: (_pr, listener, hint) => {
            rtn.hintOf = hint;
            rtn.subscriptions++;
            rtn.listener = listener;
            return () => {
                rtn.stops++;
                rtn.listener = null;
            };
        },
    };
    setExplanationSource(rtn.source);
    return rtn;
}

function makeModel(pr: ReviewPrInfo = Pr, lang = "en") {
    I18nModel.getInstance().setLanguageSetting(lang);
    const prAtom = atom(pr) as PrimitiveAtom<ReviewPrInfo>;
    const state = atom({
        repo: pr.repo,
        number: pr.number,
        viewed: {},
        rounds: [],
    } as ReviewState) as PrimitiveAtom<ReviewState>;
    const model = new ReviewValidateModel(prAtom, state, {
        inTab: false,
        reviewNewCommits: async () => {},
        panel: { ticket: { number: 9 } },
    });
    globalStore.set(model.validateAtom, { open: true, loading: false, override: false });
    return { model, prAtom };
}

const explanationOf = (model: ReviewValidateModel) => globalStore.get(model.validateAtom).explanation;

describe("what the window passes to its source", () => {
    it("reads with GitHub's head, which wins over the row's older one, and the tickets it knows", async () => {
        const source = makeSource();
        const { model } = makeModel();
        globalStore.set(model.validateAtom, (v) => ({
            ...v,
            facts: { number: 7, closing: [11, 7, 12, 13], ticket: 11, headoid: "b".repeat(40) } as any,
        }));
        await model.loadExplanation();
        expect(source.reads).toHaveLength(1);
        expect(source.reads[0].hint).toEqual({ headoid: "b".repeat(40), tickets: [7, 9, 11] });
    });

    it("reads again for GitHub's head when the facts arrive after the first read, and not for the same head", async () => {
        const source = makeSource();
        const { model } = makeModel();
        await model.loadExplanation();
        expect(source.reads.map((r) => r.hint.headoid)).toEqual([Head]);
        vi.mocked(reviewExplainFacts).mockResolvedValueOnce({ number: 7, files: 0, headoid: Head } as any);
        await model.loadFacts();
        expect(source.reads).toHaveLength(1);
        vi.mocked(reviewExplainFacts).mockResolvedValueOnce({ number: 7, files: 0, headoid: "b".repeat(40) } as any);
        await model.loadFacts();
        await vi.waitFor(() => expect(source.reads).toHaveLength(2));
        expect(source.reads[1].hint.headoid).toBe("b".repeat(40));
    });

    it("gives the source the hint as it is at each event, not as it was when it started to follow", async () => {
        const source = makeSource();
        const { model } = makeModel();
        await model.loadExplanation();
        expect(source.hintOf().headoid).toBe(Head);
        globalStore.set(model.validateAtom, (v) => ({
            ...v,
            facts: { number: 7, closing: [11], headoid: "c".repeat(40) } as any,
        }));
        expect(source.hintOf()).toEqual({ headoid: "c".repeat(40), tickets: [7, 9, 11] });
    });

    it("falls back to the head GitHub gave when the pull request carries none", async () => {
        const source = makeSource();
        const { model } = makeModel({ ...Pr, headoid: undefined });
        globalStore.set(model.validateAtom, (v) => ({
            ...v,
            facts: { number: 7, closing: [], headoid: "c".repeat(40) } as any,
        }));
        await model.loadExplanation();
        expect(source.reads[0].hint.headoid).toBe("c".repeat(40));
    });

    it("asks in the language of the click, and says so while it waits", async () => {
        const source = makeSource();
        const { model } = makeModel(Pr, "fr");
        const pending = deferred();
        source.nextAsk = () => pending.promise;
        const asking = model.askExplanation("fr");
        expect(globalStore.get(model.validateAtom).explaining).toBe(true);
        pending.resolve({ state: "writing", lang: "fr" });
        await asking;
        expect(source.asks[0].language).toBe("fr");
        expect(source.asks[0].hint).toEqual({ headoid: Head, tickets: [7, 9] });
        expect(globalStore.get(model.validateAtom).explaining).toBe(false);
        expect(explanationOf(model)).toEqual({ state: "writing", lang: "fr" });
    });

    it("keeps the tickets to the three the route reads, each once and only real numbers", () => {
        expect(knownTickets(7, 7, undefined, [9, 0, -1, 1.5, 11, 12], 13)).toEqual([7, 9, 11]);
        expect(knownTickets()).toEqual([]);
        expect(knownTickets(undefined, [])).toEqual([]);
    });

    it("compares languages the way wavesrv writes them", () => {
        expect(sameLanguage("fr", "FR")).toBe(true);
        expect(sameLanguage("pt-br", "pt-BR")).toBe(true);
        expect(sameLanguage("fr", "en")).toBe(false);
        expect(sameLanguage(undefined, "")).toBe(true);
    });
});

describe("the window listens to its source only while it is open", () => {
    it("follows the source once, shows what it tells at each signal and stops at the close", async () => {
        const source = makeSource();
        const { model } = makeModel();
        await model.loadExplanation();
        expect(source.subscriptions).toBe(1);
        await model.loadExplanation();
        expect(source.subscriptions).toBe(1);

        source.listener({ state: "ready", lang: "en", title: "Written" });
        expect(explanationOf(model)?.title).toBe("Written");
        source.listener({ state: "failed", lang: "en", reason: "timeout", retry: true });
        expect(explanationOf(model)?.state).toBe("failed");

        model.closeValidate();
        expect(source.stops).toBe(1);
        expect(source.listener).toBeNull();
    });

    it("follows nothing while the window is closed", async () => {
        const source = makeSource();
        const { model } = makeModel();
        globalStore.set(model.validateAtom, { open: false, loading: false, override: false });
        await model.loadExplanation();
        expect(source.subscriptions).toBe(0);
        expect(explanationOf(model)).toBeUndefined();
    });

    it("follows again when the window opens again", async () => {
        const source = makeSource();
        const { model } = makeModel();
        await model.loadExplanation();
        model.closeValidate();
        globalStore.set(model.validateAtom, { open: true, loading: false, override: false });
        await model.loadExplanation();
        expect(source.subscriptions).toBe(2);
        expect(source.stops).toBe(1);
        model.closeValidate();
        expect(source.stops).toBe(2);
    });

    it("listens anew when the open window is validated again, and shows what the source tells for that opening", async () => {
        const source = makeSource();
        source.nextRead = () => Promise.resolve({ state: "writing", lang: "en" });
        const { model } = makeModel();
        await model.openValidate();
        expect(source.subscriptions).toBe(1);
        source.listener({ state: "writing", lang: "en" });

        await model.openValidate();
        expect(source.subscriptions).toBe(2);
        expect(source.stops).toBe(1);
        expect(explanationOf(model)).toEqual({ state: "writing", lang: "en" });

        source.listener({ state: "ready", lang: "en", title: "Written" });
        expect(explanationOf(model)?.title).toBe("Written");
        model.closeValidate();
        expect(source.stops).toBe(2);
        expect(source.listener).toBeNull();
    });

    it("listens anew when a sheet request opens the window that is already open on a step", async () => {
        const source = makeSource();
        source.nextRead = () => Promise.resolve({ state: "writing", lang: "en" });
        const { model } = makeModel();
        await model.openValidate("explain");
        const formerListener = source.listener;

        await model.openValidate("merge");
        expect(source.subscriptions).toBe(2);
        expect(source.stops).toBe(1);
        expect(source.listener).not.toBe(formerListener);

        // The agent ends: only the listener of the opening that stands may show it, and the one of the former opening is gone.
        source.listener({ state: "failed", lang: "en", reason: "timeout", retry: true });
        expect(explanationOf(model)?.state).toBe("failed");
        model.closeValidate();
    });

    it("stops listening when the host that made the window is stopped", async () => {
        const source = makeSource();
        const { model } = makeModel();
        await model.loadExplanation();
        model.stopExplanation();
        expect(source.stops).toBe(1);
        expect(source.listener).toBeNull();
    });

    it("lets a source with no events be: the window shows what it read", async () => {
        const source = makeSource();
        source.source.subscribe = undefined;
        source.nextRead = () => Promise.resolve({ state: "ready", lang: "en", title: "Written" });
        const { model } = makeModel();
        await model.loadExplanation();
        expect(explanationOf(model)?.title).toBe("Written");
        model.closeValidate();
    });

    it("never shows an answer that comes after the window closed", async () => {
        const source = makeSource();
        const { model } = makeModel();
        const pending = deferred();
        source.nextRead = () => pending.promise;
        const reading = model.loadExplanation();
        model.closeValidate();
        pending.resolve({ state: "ready", lang: "en", title: "Too late" });
        await reading;
        expect(globalStore.get(model.validateAtom).open).toBe(false);
        expect(explanationOf(model)).toBeUndefined();
    });

    it("never shows an answer of a former opening after the window opened again", async () => {
        const source = makeSource();
        const { model } = makeModel();
        const former = deferred();
        source.nextRead = () => former.promise;
        const formerRead = model.loadExplanation();
        model.closeValidate();
        globalStore.set(model.validateAtom, { open: true, loading: false, override: false });
        source.nextRead = () => Promise.resolve({ state: "none", lang: "en" });
        await model.loadExplanation();
        former.resolve({ state: "ready", lang: "en", title: "Of the former opening" });
        await formerRead;
        expect(explanationOf(model)).toEqual({ state: "none", lang: "en" });
    });
});

describe("an answer for another pull request, language, head or read never shows", () => {
    it("drops an answer written in another language than the one asked", async () => {
        const source = makeSource();
        const { model } = makeModel();
        source.nextRead = () => Promise.resolve({ state: "ready", lang: "fr", title: "En français" });
        await model.loadExplanation();
        expect(explanationOf(model)).toBeUndefined();
    });

    it("drops an answer that comes after the interface changed language", async () => {
        const source = makeSource();
        const { model } = makeModel();
        const pending = deferred();
        source.nextRead = () => pending.promise;
        const reading = model.loadExplanation();
        I18nModel.getInstance().setLanguageSetting("fr");
        expect(getLocale()).toBe("fr");
        pending.resolve({ state: "ready", lang: "en", title: "In English" });
        await reading;
        expect(explanationOf(model)).toBeUndefined();
    });

    it("drops an answer for a head the window no longer shows", async () => {
        const source = makeSource();
        const { model, prAtom } = makeModel();
        const pending = deferred();
        source.nextRead = () => pending.promise;
        const reading = model.loadExplanation();
        globalStore.set(prAtom, { ...Pr, headoid: "d".repeat(40) });
        pending.resolve({ state: "ready", lang: "en", title: "For the old head" });
        await reading;
        expect(explanationOf(model)).toBeUndefined();
    });

    it("drops an answer for a pull request the window no longer shows", async () => {
        const source = makeSource();
        const { model, prAtom } = makeModel();
        const pending = deferred();
        source.nextRead = () => pending.promise;
        const reading = model.loadExplanation();
        globalStore.set(prAtom, { ...Pr, number: 8 });
        pending.resolve({ state: "ready", lang: "en", title: "For the other pull request" });
        await reading;
        expect(explanationOf(model)).toBeUndefined();
    });

    it("drops what the source tells for another language or after the window changed pull request", async () => {
        const source = makeSource();
        const { model, prAtom } = makeModel();
        await model.loadExplanation();
        source.listener({ state: "ready", lang: "fr", title: "En français" });
        expect(explanationOf(model)).toEqual({ state: "none" });
        globalStore.set(prAtom, { ...Pr, number: 8 });
        source.listener({ state: "ready", lang: "en", title: "Of the other pull request" });
        expect(explanationOf(model)).toEqual({ state: "none" });
    });

    it("drops the answer of an earlier read when a later one was made", async () => {
        const source = makeSource();
        const { model } = makeModel();
        const first = deferred();
        const second = deferred();
        source.nextRead = () => first.promise;
        const firstRead = model.loadExplanation();
        source.nextRead = () => second.promise;
        const secondRead = model.loadExplanation();
        second.resolve({ state: "ready", lang: "en", title: "The latest" });
        await secondRead;
        first.resolve({ state: "writing", lang: "en" });
        await firstRead;
        expect(explanationOf(model)?.title).toBe("The latest");
    });

    it("drops the answer of a read that an ask overtook", async () => {
        const source = makeSource();
        const { model } = makeModel();
        const read = deferred();
        source.nextRead = () => read.promise;
        const reading = model.loadExplanation();
        await model.askExplanation("en");
        read.resolve({ state: "none", lang: "en" });
        await reading;
        expect(explanationOf(model)?.state).toBe("writing");
    });

    it("drops the answer of a read that what the source told overtook", async () => {
        const source = makeSource();
        const { model } = makeModel();
        const read = deferred();
        source.nextRead = () => read.promise;
        const reading = model.loadExplanation();
        expect(source.listener).not.toBeNull();
        source.listener({ state: "ready", lang: "en", title: "Told by the source" });
        read.resolve({ state: "none", lang: "en" });
        await reading;
        expect(explanationOf(model)?.title).toBe("Told by the source");
    });
});

describe("when the interface language changes while the window is open", () => {
    it("takes the text of the other language off and reads again in the new one", async () => {
        const source = makeSource();
        const { model } = makeModel();
        source.nextRead = () => Promise.resolve({ state: "ready", lang: "en", title: "In English" });
        await model.loadExplanation();
        expect(explanationOf(model)?.title).toBe("In English");

        I18nModel.getInstance().setLanguageSetting("fr");
        source.nextRead = () => Promise.resolve({ state: "none", lang: "fr" });
        model.languageChanged("fr");
        expect(explanationOf(model)).toBeUndefined();
        await vi.waitFor(() => expect(explanationOf(model)?.state).toBe("none"));
        expect(source.reads).toHaveLength(2);
        expect(source.subscriptions).toBe(1);
    });

    it("reads nothing again for the same language, before a first read, or once closed", async () => {
        const source = makeSource();
        const { model } = makeModel();
        model.languageChanged("fr");
        expect(source.reads).toHaveLength(0);
        await model.loadExplanation();
        model.languageChanged("en");
        model.languageChanged("EN");
        expect(source.reads).toHaveLength(1);
        model.closeValidate();
        model.languageChanged("fr");
        expect(source.reads).toHaveLength(1);
    });
});

describe("a source that fails leaves a state that can be tried again, never an error", () => {
    it("says the service did not answer, with no word of the error", async () => {
        const source = makeSource();
        const { model } = makeModel();
        source.nextAsk = () => Promise.reject(new Error("dial tcp 10.0.0.9:7733: secret detail"));
        await model.askExplanation("en");
        const shown = explanationOf(model);
        expect(shown).toEqual({ state: "failed", lang: "en", reason: "unavailable", retry: true });
        expect(JSON.stringify(shown)).not.toContain("secret detail");
        expect(globalStore.get(model.validateAtom).explaining).toBe(false);
    });

    it("leaves the ticket's text when a read fails", async () => {
        const source = makeSource();
        const { model } = makeModel();
        source.nextRead = () => Promise.reject(new Error("no route"));
        await model.loadExplanation();
        expect(explanationOf(model)).toBeUndefined();
    });

    it("does nothing without a source", async () => {
        setExplanationSource(null);
        const { model } = makeModel();
        await model.loadExplanation();
        await model.askExplanation("en");
        expect(model.canExplain()).toBe(false);
        expect(explanationOf(model)).toBeUndefined();
        model.languageChanged("fr");
    });
});
