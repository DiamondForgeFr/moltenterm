// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What the developer reads and sees of a private page (#2727): the mark, the start page and the question before an agent
// reads the page. Every word comes from a key in English and in French, and the question names what the agent will see.

import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, describe, expect, it, vi } from "vitest";
import en from "../i18n/locales/en.json";
import fr from "../i18n/locales/fr.json";

vi.mock("react-dom", async (importOriginal) => {
    const actual = await importOriginal<typeof import("react-dom")>();
    return { ...actual, createPortal: (node: React.ReactNode) => node };
});

import { PrivateAskDialog, type PrivateAsk } from "./private-page-dialog";
import { PrivateModeTag } from "./private-page-mark";
import { PrivateStartPage } from "./private-start-page";

beforeAll(() => {
    vi.stubGlobal("document", { body: {} });
});

const ask = (patch: Partial<PrivateAsk> = {}): PrivateAsk => ({
    kind: "share",
    name: "Victoire",
    host: "bank.invented.example",
    answer: () => {},
    ...patch,
});

function words(html: string): string {
    return html
        .replace(/<[^>]+>/g, " ")
        .replace(/&#x27;/g, "'")
        .replace(/\s+/g, " ");
}

describe("the mark of a private page", () => {
    it("is a sunk tag with its icon and word for private, and a dashed one for discreet, with no colour of its own", () => {
        const priv = renderToStaticMarkup(<PrivateModeTag mode="private" />);
        expect(priv).toContain('data-tone="sunk"');
        expect(priv).not.toContain("data-pattern");
        expect(priv).toContain("Private");
        expect(priv).toContain("<svg");
        const discreet = renderToStaticMarkup(<PrivateModeTag mode="discreet" />);
        expect(discreet).toContain('data-tone="neutral"');
        expect(discreet).toContain('data-pattern="dashed"');
        expect(discreet).toContain("Discreet");
        for (const html of [priv, discreet]) {
            expect(html).toContain('class="df-tag"');
            expect(html).toContain("data-tip=");
            expect(html).not.toMatch(/style=|#[0-9a-f]{3,6}|rgb|hsl/i);
        }
    });
});

describe("the start page of a private page", () => {
    it("says what stays and what does not, in two blocks of the suite", () => {
        const html = renderToStaticMarkup(<PrivateStartPage mode="private" />);
        const text = words(html);
        expect(text).toContain("Private page");
        expect(text).toContain("Nothing stays");
        expect(text).toContain("Still visible");
        for (const key of ["startGoneSaved", "startGoneData", "startGoneSignIn", "startGoneClose"]) {
            expect(text).toContain(en.browser.private[key as keyof typeof en.browser.private]);
        }
        for (const key of ["startSeenDownloads", "startSeenBookmarks", "startSeenNetwork", "startSeenAgents"]) {
            expect(text).toContain(en.browser.private[key as keyof typeof en.browser.private]);
        }
        expect(html.match(/class="df-block"/g)).toHaveLength(2);
        expect(html).toContain('data-testid="browser-private-start-page"');
        expect(html).toContain("mt-icon-tile");
    });

    it("words the discreet page as one the site still knows", () => {
        const text = words(renderToStaticMarkup(<PrivateStartPage mode="discreet" />));
        expect(text).toContain("Discreet page");
        expect(text).toContain("the site still knows you");
    });
});

describe("the question before an agent reads a private page", () => {
    it("names the agent and the site, what the agent can do and what stays with it, and cancels by default", () => {
        const html = renderToStaticMarkup(<PrivateAskDialog ask={ask()} />);
        const text = words(html);
        expect(text).toContain("Share this private page with Victoire?");
        expect(text).toContain("Victoire will be able to:");
        expect(text).toContain("bank.invented.example");
        expect(text).toContain("click, type and take captures");
        expect(text).toContain("open other pages of this session");
        expect(text).toContain("outside MoltenTerm");
        expect(html).toMatch(
            /data-testid="private-ask-cancel"[^>]*autofocus|autofocus=""[^>]*data-testid="private-ask-cancel"/
        );
        expect(html).toContain('data-testid="private-ask-confirm"');
        expect(text).toContain("Share the private page");
    });

    it("asks about the comment mode in its own words, naming the site", () => {
        const text = words(renderToStaticMarkup(<PrivateAskDialog ask={ask({ kind: "comment", name: "" })} />));
        expect(text).toContain("Comment on this private page?");
        expect(text).toContain("bank.invented.example");
        expect(text).toContain("Comment on the page");
        expect(text).not.toContain("will be able to");
    });

    it("names no site when the page has none", () => {
        const text = words(renderToStaticMarkup(<PrivateAskDialog ask={ask({ host: "" })} />));
        expect(text).toContain("this page");
    });
});

describe("the words of a private page", () => {
    const keys = Object.keys(en.browser.private) as (keyof typeof en.browser.private)[];

    it("exist in French with the same placeholders", () => {
        const placeholders = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
        for (const key of keys) {
            const french = (fr.browser.private as Record<string, string>)[key];
            expect(french, key).toBeTruthy();
            expect(placeholders(french), key).toEqual(placeholders(en.browser.private[key]));
        }
        expect(Object.keys(fr.browser.private).sort()).toEqual([...keys].sort());
    });

    it("name neither the machine nor the system, and use no emoji", () => {
        const all = [...Object.values(en.browser.private), ...Object.values(fr.browser.private)].join(" ");
        expect(all).not.toMatch(/\b(Mac|macOS|Finder|Windows|Linux)\b/);
        expect(all).not.toMatch(/\p{Extended_Pictographic}/u);
    });
});
