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
