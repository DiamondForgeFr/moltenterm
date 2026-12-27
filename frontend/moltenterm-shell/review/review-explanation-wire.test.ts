// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// FR-REV-039: the Validate window's source of explanations over wavesrv's route (explanation-client.ts). What the source
// asks is the window's own knowledge; that the client loads on demand only is guarded by build/on-demand-imports.test.ts.

import { afterEach, describe, expect, it, vi } from "vitest";

const Client = vi.hoisted(() => ({
    ask: vi.fn(async (_request: any) => ({ state: "writing" }) as any),
    stop: vi.fn(),
    handler: null as (signal: any) => void,
    subscribe: vi.fn(),
}));

vi.mock("./explanation-client", () => ({
    askExplanation: Client.ask,
    subscribeExplanation: (repo: string, number: number, handler: (signal: any) => void) => {
        Client.subscribe(repo, number);
        Client.handler = handler;
        return Client.stop;
    },
}));

import { I18nModel } from "../i18n/i18n";
import type { ReviewPrInfo } from "./review-client";
import type { PrExplanation } from "./review-explanation";
import { explanationSource, setExplanationSource } from "./review-explanation-source";
import { WiredExplanationSource, wireExplanationSource } from "./review-explanation-wire";

const Head = "a".repeat(40);
const Pr: ReviewPrInfo = { dir: "/p", repo: "o/r", number: 7, headref: "fix/7-x", baseref: "develop" };

type Deferred = { promise: Promise<PrExplanation>; resolve(value: PrExplanation): void };

function deferred(): Deferred {
    const rtn = {} as Deferred;
    rtn.promise = new Promise<PrExplanation>((resolve) => {
        rtn.resolve = resolve;
    });
    return rtn;
}

afterEach(() => {
    setExplanationSource(null);
    I18nModel.getInstance().setLanguageSetting("en");
    Client.ask.mockReset();
    Client.ask.mockImplementation(async () => ({ state: "writing" }) as any);
    Client.stop.mockClear();
    Client.subscribe.mockClear();
    Client.handler = null;
});

describe("the source over the route", () => {
    it("is registered for the window by wireExplanationSource", () => {
        expect(explanationSource()).toBeNull();
        wireExplanationSource();
        expect(explanationSource()).toBe(WiredExplanationSource);
    });

    it("reads in the language the interface shows, with the hint the window gave: written by itself when agreed", async () => {
        I18nModel.getInstance().setLanguageSetting("fr");
        const answer = await WiredExplanationSource.read(Pr, { headoid: Head, tickets: [7, 9] });
        expect(answer).toEqual({ state: "writing" });
        expect(Client.ask).toHaveBeenCalledWith({
            dir: "/p",
            repo: "o/r",
            number: 7,
            lang: "fr",
            headoid: Head,
            tickets: [7, 9],
            auto: true,
        });
    });

    it("asks on the developer's click, in the language of the click, for this pull request alone", async () => {
        await WiredExplanationSource.ask(Pr, "fr", { headoid: Head, tickets: [7] });
        const request = Client.ask.mock.calls[0][0];
        expect(request).toMatchObject({
            repo: "o/r",
            number: 7,
            lang: "fr",
            headoid: Head,
            tickets: [7],
            explain: true,
        });
        expect(request.auto).toBeUndefined();
    });

    it("works with no hint at all, and takes the head the pull request carries", async () => {
        await WiredExplanationSource.read({ ...Pr, headoid: Head });
        await WiredExplanationSource.read(Pr);
        const [withHead, bare] = Client.ask.mock.calls.map((c) => c[0]);
        expect(withHead.headoid).toBe(Head);
        expect(bare.headoid).toBeUndefined();
        expect(bare.tickets).toBeUndefined();
    });

    it("sends no tickets the window does not know", async () => {
        await WiredExplanationSource.ask(Pr, "en", { tickets: [] });
        expect(Client.ask.mock.calls[0][0].tickets).toBeUndefined();
    });
});

describe("the events of the route", () => {
    it("reads the state again in the interface language at each signal of its pull request, with no run started", async () => {
        I18nModel.getInstance().setLanguageSetting("fr");
        const listener = vi.fn();
        const stop = WiredExplanationSource.subscribe({ ...Pr, headoid: Head }, listener);
        await vi.waitFor(() => expect(Client.subscribe).toHaveBeenCalledWith("o/r", 7));
        Client.ask.mockImplementation(async () => ({ state: "ready", lang: "fr", title: "Écrit" }) as any);
        Client.handler({ repo: "o/r", number: 7, rev: 3 });
        await vi.waitFor(() => expect(listener).toHaveBeenCalledTimes(1));
        expect(listener).toHaveBeenCalledWith({ state: "ready", lang: "fr", title: "Écrit" });
        const request = Client.ask.mock.calls[0][0];
        expect(request).toMatchObject({ repo: "o/r", number: 7, lang: "fr", headoid: Head });
        expect(request.auto).toBeUndefined();
        expect(request.explain).toBeUndefined();
        stop();
        expect(Client.stop).toHaveBeenCalledTimes(1);
    });

    it("sends the window's hint with the read that follows an event, as it is then", async () => {
        const fresh = "b".repeat(40);
        let hint = { headoid: Head, tickets: [41] };
        const stop = WiredExplanationSource.subscribe({ ...Pr, headoid: Head }, vi.fn(), () => hint);
        await vi.waitFor(() => expect(Client.subscribe).toHaveBeenCalled());
        Client.handler({ repo: "o/r", number: 7, rev: 1 });
        await vi.waitFor(() => expect(Client.ask).toHaveBeenCalledTimes(1));
        expect(Client.ask.mock.calls[0][0]).toMatchObject({ headoid: Head, tickets: [41] });

        // The head the window shows changes (GitHub's arrived): the next event's read carries it.
        hint = { headoid: fresh, tickets: [41, 52] };
        Client.handler({ repo: "o/r", number: 7, rev: 2 });
        await vi.waitFor(() => expect(Client.ask).toHaveBeenCalledTimes(2));
        expect(Client.ask.mock.calls[1][0]).toMatchObject({ headoid: fresh, tickets: [41, 52] });
        expect(Client.ask.mock.calls[1][0].auto).toBeUndefined();
        stop();
    });

    it("tells nothing when wavesrv did not answer: the window keeps what it shows", async () => {
        const listener = vi.fn();
        const stop = WiredExplanationSource.subscribe(Pr, listener);
        await vi.waitFor(() => expect(Client.subscribe).toHaveBeenCalled());
        Client.ask.mockImplementation(async () => ({ state: "failed", reason: "unavailable", retry: true }) as any);
        Client.handler({ repo: "o/r", number: 7, rev: 1 });
        Client.ask.mockImplementation(async () => ({ state: "ready", title: "Next" }) as any);
        Client.handler({ repo: "o/r", number: 7, rev: 2 });
        await vi.waitFor(() => expect(listener).toHaveBeenCalledTimes(1));
        expect(listener).toHaveBeenCalledWith({ state: "ready", title: "Next" });
        stop();
    });

    it("lets the latest read win when a signal comes before the answer of the last one", async () => {
        const listener = vi.fn();
        const stop = WiredExplanationSource.subscribe(Pr, listener);
        await vi.waitFor(() => expect(Client.subscribe).toHaveBeenCalled());
        const first = deferred();
        const second = deferred();
        Client.ask.mockImplementationOnce(() => first.promise as any);
        Client.ask.mockImplementationOnce(() => second.promise as any);
        Client.handler({ repo: "o/r", number: 7, rev: 1 });
        Client.handler({ repo: "o/r", number: 7, rev: 2 });
        second.resolve({ state: "ready", title: "The latest" });
        await vi.waitFor(() => expect(listener).toHaveBeenCalledTimes(1));
        first.resolve({ state: "writing" });
        await first.promise;
        await Promise.resolve();
        expect(listener).toHaveBeenCalledTimes(1);
        expect(listener).toHaveBeenCalledWith({ state: "ready", title: "The latest" });
        stop();
    });

    it("tells nothing once stopped, even for an answer that was on its way", async () => {
        const listener = vi.fn();
        const stop = WiredExplanationSource.subscribe(Pr, listener);
        await vi.waitFor(() => expect(Client.subscribe).toHaveBeenCalled());
        const pending = deferred();
        Client.ask.mockImplementationOnce(() => pending.promise as any);
        Client.handler({ repo: "o/r", number: 7, rev: 1 });
        stop();
        pending.resolve({ state: "ready", title: "Too late" });
        await pending.promise;
        await Promise.resolve();
        expect(listener).not.toHaveBeenCalled();
    });

    it("never listens when it is stopped before the client has loaded", async () => {
        const stop = WiredExplanationSource.subscribe(Pr, vi.fn());
        stop();
        // A read made after waits for the same load, which the subscription's own continuation has followed by then.
        await WiredExplanationSource.read(Pr);
        expect(Client.subscribe).not.toHaveBeenCalled();
        expect(Client.stop).not.toHaveBeenCalled();
    });
});
