// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The window a click on a pull request's row opens (FR-REV-040): what it reads as it opens, how it follows the row without a
// timer of its own, and what its buttons do (AC-5, AC-7, AC-8). The reads are answered here; nothing asks GitHub or an agent.

import { describe, expect, it, vi } from "vitest";

// A condition is polled until it holds: the deadline only bounds a run that fails, so it is generous.
vi.setConfig({ testTimeout: 60_000 });
const until = (check: () => unknown) => vi.waitFor(check, { timeout: 30_000 });

const Reads = vi.hoisted(() => ({ facts: vi.fn() }));
vi.mock("./review-client", async (importOriginal) => ({
    ...(await importOriginal<typeof import("./review-client")>()),
    reviewExplainFacts: Reads.facts,
}));

import { globalStore } from "@/app/store/jotaiStore";
import { I18nModel } from "../i18n/i18n";
import { translate } from "../i18n/i18n-core";
import type { PrExplanation } from "./review-explanation";
import { buildExplanation } from "./review-explanation-model";
import { type ExplanationSource, setExplanationSource } from "./review-explanation-source";
import { facts, Head, Pr } from "./review-validate-kit";
import { openSheetExplanation } from "./review-validate-model";

const NewHead = "b".repeat(40);

const Written: PrExplanation = {
    state: "ready",
    lang: "en",
    head: Head,
    title: "Your logo shows on the PDFs",
    goal: "Give the invoices your company's image.",
    done: "The logo is placed at the top of every page.",
};

function source(over: Partial<ExplanationSource> = {}) {
    const unsubscribe = vi.fn();
    const listeners: ((e: PrExplanation | null) => void)[] = [];
    const src = {
        read: vi.fn(async () => Written),
        ask: vi.fn(async () => ({ state: "writing", lang: "en" }) as PrExplanation),
        subscribe: vi.fn((_pr, listener) => {
            listeners.push(listener);
            return unsubscribe;
        }),
        ...over,
    } as ExplanationSource & {
        read: ReturnType<typeof vi.fn>;
        ask: ReturnType<typeof vi.fn>;
        subscribe: ReturnType<typeof vi.fn>;
    };
    setExplanationSource(src);
    return { src, unsubscribe, emit: (e: PrExplanation) => listeners.forEach((l) => l(e)) };
}

function open(row = {}) {
    I18nModel.getInstance().setLanguageSetting("en");
    Reads.facts.mockReset();
    Reads.facts.mockResolvedValue(facts({ headoid: Head }));
    const s = source();
    const opened = openSheetExplanation({ ...Pr, headoid: Head }, row);
    return { ...s, ...opened, state: () => globalStore.get(opened.model.validateAtom) };
}

describe("what the window reads as it opens (AC-7)", () => {
    it("opens on the explanation with no plan, reads GitHub's facts and the explanation once, and asks for none", async () => {
        const w = open({ panel: { agent: "Augustin" } });
        expect(w.state()).toMatchObject({ open: true, loading: false });
        expect(w.state().plan).toBeUndefined();
        await until(() => expect(w.state().explanation).toEqual(Written));
        expect(w.state().facts?.number).toBe(415);
        expect(Reads.facts).toHaveBeenCalledTimes(1);
        expect(w.src.read).toHaveBeenCalledTimes(1);
        expect(w.src.ask).not.toHaveBeenCalled();
        w.stop();
    });

    it("reads it in the language of the interface, and drops one written in another", async () => {
        const w = open();
        await until(() => expect(w.src.read).toHaveBeenCalled());
        w.stop();
        const other = source({ read: vi.fn(async () => ({ ...Written, lang: "fr" })) });
        const again = openSheetExplanation({ ...Pr, headoid: Head });
        await until(() => expect(other.src.read).toHaveBeenCalled());
        await until(() => expect(globalStore.get(again.model.validateAtom).facts).toBeDefined());
        expect(globalStore.get(again.model.validateAtom).explanation).toBeUndefined();
        again.stop();
    });

    it("tells a text written for a former commit as former, once a new commit is read", async () => {
        const w = open();
        await until(() => expect(w.state().explanation).toEqual(Written));
        Reads.facts.mockResolvedValue(facts({ headoid: NewHead }));
        w.follow({ ...Pr, headoid: NewHead });
        await until(() => expect(w.state().facts?.headoid).toBe(NewHead));
        await until(() => expect(w.src.read).toHaveBeenCalledTimes(2));
        const view = buildExplanation((key, vars) => translate("en", key, vars), {
            prNumber: 415,
            prTitle: Pr.title,
            facts: w.state().facts,
            explanation: w.state().explanation,
            headoid: w.model.explanationHint().headoid,
            agent: "",
            canAsk: true,
            explainOn: true,
            language: "English",
        });
        expect(view.note?.code).toBe("stale");
        expect(view.note?.about).toBe("Written for commit aaaaaaa.");
        w.stop();
    });
});

describe("how the window follows the row (AC-8)", () => {
    it("reads nothing again while the head and the ticket stay as they were", async () => {
        const w = open();
        await until(() => expect(w.state().explanation).toEqual(Written));
        w.follow({ ...Pr, headoid: Head });
        w.follow({ ...Pr, headoid: Head, title: "Another title" });
        await Promise.resolve();
        expect(Reads.facts).toHaveBeenCalledTimes(1);
        expect(w.src.read).toHaveBeenCalledTimes(1);
        w.stop();
    });

    it("reads GitHub's facts again for a new head, and again for a new ticket", async () => {
        const w = open();
        await until(() => expect(Reads.facts).toHaveBeenCalledTimes(1));
        w.follow({ ...Pr, headoid: NewHead });
        await until(() => expect(Reads.facts).toHaveBeenCalledTimes(2));
        w.follow({ ...Pr, headoid: NewHead, ticket: 420 });
        await until(() => expect(Reads.facts).toHaveBeenCalledTimes(3));
        expect(Reads.facts.mock.calls[2][0]).toMatchObject({ number: 415, ticket: 420 });
        w.stop();
    });

    it("has no timer of its own: it listens to the source and to the row, nothing else", async () => {
        const interval = vi.spyOn(globalThis, "setInterval");
        const w = open();
        await until(() => expect(w.state().explanation).toEqual(Written));
        w.follow({ ...Pr, headoid: NewHead });
        await until(() => expect(Reads.facts).toHaveBeenCalledTimes(2));
        expect(interval).not.toHaveBeenCalled();
        interval.mockRestore();
        w.stop();
    });

    it("shows what the source tells while it is open, and listens no more once closed", async () => {
        const w = open();
        await until(() => expect(w.src.subscribe).toHaveBeenCalledTimes(1));
        w.emit({ ...Written, title: "The agent finished" });
        expect(w.state().explanation?.title).toBe("The agent finished");
        w.stop();
        expect(w.unsubscribe).toHaveBeenCalledTimes(1);
        expect(w.state().open).toBe(false);
        w.emit({ ...Written, title: "After the close" });
        expect(w.state().explanation?.title).not.toBe("After the close");
    });

    it("drops a slower answer of a window closed since", async () => {
        let answer: (e: PrExplanation) => void = () => {};
        I18nModel.getInstance().setLanguageSetting("en");
        Reads.facts.mockReset();
        Reads.facts.mockResolvedValue(facts({ headoid: Head }));
        const s = source({ read: vi.fn(() => new Promise<PrExplanation>((resolve) => (answer = resolve))) });
        const opened = openSheetExplanation({ ...Pr, headoid: Head });
        await until(() => expect(s.src.read).toHaveBeenCalled());
        opened.stop();
        answer(Written);
        await Promise.resolve();
        await Promise.resolve();
        expect(globalStore.get(opened.model.validateAtom).explanation).toBeUndefined();
    });
});

describe("what the window's buttons do (AC-5)", () => {
    it("See the changes opens the review as a click on the row did, and gives way", async () => {
        const openReview = vi.fn(async () => {});
        const w = open({ openReview });
        await w.model.showChanges();
        expect(openReview).toHaveBeenCalledTimes(1);
        expect(w.state().open).toBe(false);
    });

    it("Assisted review gives way only once the review opened; a cancelled one leaves the window", async () => {
        const assistedReview = vi.fn(async () => false);
        const w = open({ assistedReview });
        await w.model.assistedReview();
        expect(w.state().open).toBe(true);
        assistedReview.mockResolvedValue(true);
        await w.model.assistedReview();
        expect(assistedReview).toHaveBeenCalledTimes(2);
        expect(w.state().open).toBe(false);
    });

    it("a click on a file of the technical summary opens the review on that file", async () => {
        const showFile = vi.fn(async () => {});
        const w = open({ showFile });
        await w.model.showFile("server/invoices/invoice-pdf.ts");
        expect(showFile).toHaveBeenCalledWith("server/invoices/invoice-pdf.ts");
        expect(w.state().open).toBe(false);
    });

    it("offers none of them where the host has none", async () => {
        const w = open();
        await w.model.showChanges();
        await w.model.assistedReview();
        await w.model.showFile("a.ts");
        expect(w.state().open).toBe(true);
        w.stop();
    });
});
