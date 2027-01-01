// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The marks of the conversation (FR-CONV-009, #3172), drawn in the agent's Markdown over an invented project: what shows, what
// a click and the keyboard open, and what a selection copies.

import { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { I18nModel } from "../i18n/i18n";
import { LinkMark, type LinkMarkProps } from "../suite/link-mark";
import type { LinkProject, ProjectThing } from "./conversation-links";
import { ConversationLinks, ConversationLinksContext } from "./conversation-links-env";
import { ConversationMarkdown } from "./conversation-markdown";

const Shop = "https://github.com/acme/shop";

const thing = (kind: ProjectThing["kind"], number: number, extra: Partial<ProjectThing>): [number, ProjectThing] => [
    number,
    { kind, number, url: `${Shop}/${kind === "pr" ? "pull" : "issues"}/${number}`, ...extra },
];

const project: LinkProject = {
    url: Shop,
    things: new Map([
        thing("pr", 412, { title: "Fix the total", state: "ready", checks: 4, listed: true }),
        thing("pr", 405, { title: "Split the shipping", state: "merged" }),
        thing("pr", 406, { state: "closed" }),
        thing("pr", 407, { state: "draft", listed: true }),
        thing("ticket", 398, { title: "The total ignores the code", state: "open", status: "In Review" }),
        thing("ticket", 399, { title: "No state read" }),
    ]),
};

const everything: ConversationLinks = { project, openThing: () => {}, openFile: () => {} };

function md(text: string, links: ConversationLinks = everything): string {
    return renderToStaticMarkup(
        <ConversationLinksContext.Provider value={links}>
            <ConversationMarkdown text={text} onLink={() => {}} />
        </ConversationLinksContext.Provider>
    );
}

const marks = (html: string) =>
    [...html.matchAll(/data-kind="(\w+)"(?: data-state="(\w+)")?/g)].map((m) => (m[2] ? `${m[1]} ${m[2]}` : m[1]));

afterEach(async () => {
    I18nModel.getInstance().setLanguageSetting("en");
    await I18nModel.getInstance().whenReady();
});

describe("a hostile text around a link", () => {
    it("shows a character nobody sees beside a local page as its mark", () => {
        expect(md("[my\u200b cart](http://localhost:5173/cart)")).toContain("my&lt;U+200B&gt; cart ");
    });

    it("keeps the start of a very long address in the tip, and the whole of it in the link", () => {
        const href = `https://docs.example.org/${"a".repeat(3000)}`;
        const html = md(`[the guide](${href})`);
        expect(html).toContain(`data-tip="${href.slice(0, 400)}…"`);
        expect(html).toContain(`href="${href}"`);
    });
});

describe("a pull request and a ticket in the agent's text", () => {
    it("show the same mark from a link and from the bare number", () => {
        const link = md(`[PR #412](${Shop}/pull/412)`);
        expect(md("PR #412")).toBe(link);
        expect(marks(link)).toEqual(["pr ready"]);
        expect(link).toContain(`href="${Shop}/pull/412"`);
        expect(link).toContain('<span class="df-link-mark-label">PR #412</span>');
        expect(link).toContain('<span class="df-sr-only">, Ready to merge</span>');
    });

    it("show the state that is known, and none that is not", () => {
        expect(marks(md("#405 #406 #407 #398 #399"))).toEqual([
            "pr merged",
            "pr closed",
            "pr open",
            "ticket open",
            "ticket",
        ]);
    });

    it("say the title, the state and the address on hover and on focus", () => {
        expect(md("#412")).toContain(
            'data-tip="Fix the total\nReady to merge · 4 green checks\ngithub.com/acme/shop/pull/412"'
        );
        expect(md("#398")).toContain(
            'data-tip="The total ignores the code\nOpen · In review\ngithub.com/acme/shop/issues/398"'
        );
        expect(md("#399")).toContain('data-tip="No state read\ngithub.com/acme/shop/issues/399"');
    });

    it("leave a number MoltenTerm does not know as the text it is", () => {
        expect(md("See #7, PR #398 and #412.", { ...everything, project: undefined })).toBe(
            "<p>See #7, PR #398 and #412.</p>"
        );
        expect(md("See #7 and PR #398.")).toBe("<p>See #7 and PR #398.</p>");
    });

    it("are read in prose only: never in code, in raw HTML or in the text of a link", () => {
        expect(marks(md("`#412`\n\n```\n#412\n```\n\n<b title='#412'>"))).toEqual([]);
        expect(marks(md("[see #412](https://docs.example.org/x)"))).toEqual([]);
        expect(marks(md("- **#412**\n\n| a |\n| - |\n| #398 |"))).toEqual(["pr ready", "ticket open"]);
    });

    it("keep the agent's own text for a selection", () => {
        expect(md("closes #398")).toContain('<span class="mt-conv-md-raw" aria-hidden="true">#398</span>');
        expect(md(`${Shop}/pull/412`)).toContain(
            `<span class="mt-conv-md-raw" aria-hidden="true">${Shop}/pull/412</span>`
        );
        expect(md(`[the fix (PR #412) of it](${Shop}/pull/412)`)).toMatch(
            /the fix \(<span class="mt-conv-md-raw" aria-hidden="true">PR #412<\/span><a [^]*<\/a>\) of it/
        );
    });

    it("cannot be asked for by the agent's Markdown", () => {
        const html = md('[x](https://evil.example.net "data-mt-number=412") <a data-mt-number="412">y</a>');
        expect(marks(html)).toEqual([]);
    });
});

describe("a file and a local page", () => {
    it("show their name, and where they open", () => {
        const file = md("[total](src/cart/total.ts:42)");
        expect(file).toContain("total <span");
        expect(file).toContain('data-tip="src/cart/total.ts, line 42\nOpens in the file panel"');
        expect(file).toMatch(/role="link" tabindex="0".*total\.ts:42/);
        const page = md("http://localhost:5173/cart");
        expect(page).toContain("Local page /cart");
        expect(page).toContain('data-tip="http://localhost:5173/cart\nOpens in MoltenTerm&#x27;s browser"');
        expect(marks(md("[the folder](src/cart/)"))).toEqual(["folder"]);
    });
});

describe("a GitHub page of any repository", () => {
    const Other = "https://github.com/acme/other";
    const labelOf = (html: string) =>
        [
            ...html.matchAll(
                /class="df-link-mark-label">([^<]*)<\/span>(?:<span class="df-link-mark-where">([^<]*))?/g
            ),
        ].map((m) => m[1] + (m[2] ?? ""));

    it("is one short mark, with its repository when it is another one", () => {
        for (const [path, kind, label] of [
            ["/actions/runs/123456789", "run", "GitHub run"],
            ["/actions/runs/123456789/job/987654", "job", "GitHub job"],
            ["/pull/88", "pr", "PR #88"],
            ["/issues/21", "ticket", "Ticket #21"],
            ["/commit/a1b2c3d4e5f60718293a4b5c6d7e8f9012345678", "commit", "Commit a1b2c3d"],
            ["/releases/tag/v2.4.0", "version", "v2.4.0"],
            ["/tree/feature/88-code-promo", "branch", "feature/88-code-promo"],
            ["/compare/v2.3.0...v2.4.0", "compare", "v2.3.0 → v2.4.0"],
            ["/blob/main/src/cart/total.ts#L42", "file", "total.ts:42"],
        ]) {
            const there = md(`See ${Other}${path}, then`);
            expect(marks(there), path).toEqual([kind]);
            expect(labelOf(there), path).toEqual([`${label} acme/other`]);
            const here = md(`See ${Shop}${path}, then`);
            expect(marks(here), path).toEqual([kind]);
            expect(labelOf(here), path).toEqual([kind === "file" ? `${label} GitHub` : label]);
        }
        expect(labelOf(md(`${Other} and ${Shop}`))).toEqual(["acme/other", "acme/shop"]);
    });

    it("says what it is, whose it is, its whole address and where it opens on hover", () => {
        expect(md(`${Other}/actions/runs/123456789`)).toContain(
            'data-tip="GitHub run · acme/other\ngithub.com/acme/other/actions/runs/123456789\nOpens in MoltenTerm&#x27;s browser"'
        );
        expect(md(`${Shop}/blob/main/src/total.ts#L42`)).toContain(
            'data-tip="File on GitHub\ngithub.com/acme/shop/blob/main/src/total.ts#L42\nOpens in MoltenTerm&#x27;s browser"'
        );
        expect(md(`${Shop}/pull/7`)).toContain(
            'data-tip="Pull request\ngithub.com/acme/shop/pull/7\nOpens in MoltenTerm&#x27;s browser"'
        );
        expect(md(Other)).toContain(
            'data-tip="GitHub repository\ngithub.com/acme/other\nOpens in MoltenTerm&#x27;s browser"'
        );
    });

    it("shows a state only for the open project, where MoltenTerm knows it", () => {
        expect(marks(md(`${Shop}/pull/412 ${Other}/pull/412 ${Shop}/actions/runs/1`))).toEqual([
            "pr ready",
            "pr",
            "run",
        ]);
    });

    it("keeps the address for a selection, and the agent's words in the sentence", () => {
        const run = `${Other}/actions/runs/123456789`;
        expect(md(run)).toContain(`<span class="mt-conv-md-raw" aria-hidden="true">${run}</span>`);
        expect(md(`I followed [the release](${run}).`)).toMatch(/^<p>I followed the release <a [^]*<\/a>\.<\/p>$/);
        expect(md(`I followed [my\u200b release](${run}).`)).toContain("my&lt;U+200B&gt; release <a ");
    });

    it("opens the address itself", () => {
        const long = `${Other}/blob/main/src/checkout-summary-with-promo-codes-and-shipping.test.tsx#L128`;
        const html = md(long);
        expect(html).toContain(`href="${long}"`);
        expect(labelOf(html)).toEqual(["checkout-summary-wi…g.test.tsx:128 acme/other"]);
    });

    it("is the address it was when it cannot be told, and the warning when the text names another place", () => {
        for (const href of [
            `${Other}/settings/environments`,
            `${Other}/tree/a%2Fb`,
            "https://github.com.example.net/acme/other/actions/runs/123456789",
        ]) {
            const html = md(href);
            expect(marks(html), href).toEqual([]);
            expect(html).toContain(`<span class="mt-conv-md-label">${href}</span></a>`);
        }
        const html = md("[acme/other#88](https://github.com/acme-pay/other/pull/88)");
        expect(marks(html)).toEqual([]);
        expect(html).toContain("Really opens github.com/acme-pay/other/pull/88");
    });
});

describe("in French", () => {
    it("uses the mockup's words", async () => {
        I18nModel.getInstance().setLanguageSetting("fr");
        await I18nModel.getInstance().whenReady();
        expect(md("#412")).toContain("Prête à fusionner · 4 vérifications vertes");
        expect(md("http://localhost:5173/cart")).toContain("Page locale /cart");
        expect(md("[github.com/acme/shop](https://evil.example.net/acme)")).toContain(
            "Ouvre en réalité evil.example.net/acme"
        );
        expect(md("[total](src/total.ts:42)")).toContain(
            "src/total.ts, ligne 42\nS&#x27;ouvre dans le panneau de fichiers"
        );
        expect(md("https://github.com/acme/other/actions/runs/123456789")).toContain(
            'data-tip="Exécution GitHub · acme/other\ngithub.com/acme/other/actions/runs/123456789\nS&#x27;ouvre dans le navigateur de MoltenTerm"'
        );
    });
});

describe("the suite's mark", () => {
    const element = (props: Partial<LinkMarkProps>) =>
        LinkMark({ kind: "file", label: "total.ts", ...props }) as ReactElement<Record<string, any>>;

    it("opens by a click, and by Enter when it has no address of its own", () => {
        const onOpen = vi.fn();
        const click = { preventDefault: vi.fn() };
        element({ onOpen, href: `${Shop}/pull/1` }).props.onClick(click);
        expect(click.preventDefault).toHaveBeenCalled();
        const file = element({ onOpen });
        expect(file.props).toMatchObject({ role: "link", tabIndex: 0 });
        file.props.onClick(click);
        file.props.onKeyDown({ key: "Enter", preventDefault: () => {} });
        file.props.onKeyDown({ key: "a", preventDefault: () => {} });
        expect(onOpen).toHaveBeenCalledTimes(3);
    });

    it("is no control when it opens nothing", () => {
        const props = element({}).props;
        expect(props.role).toBeUndefined();
        expect(props["data-clickable"]).toBeUndefined();
    });
});
