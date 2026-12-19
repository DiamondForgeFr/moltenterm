// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ loaded: null as any }));
// The dialog loads its facts in an effect, which a static render never runs: the state it would hold is given instead.
vi.mock("react", async (original) => ({
    ...(await original<typeof import("react")>()),
    useState: (init: any) => {
        const value = typeof init === "function" ? init() : init;
        const isLoaded = value != null && typeof value === "object" && "done" in value && "preview" in value;
        return [isLoaded ? mocks.loaded : value, vi.fn()];
    },
}));
vi.mock("../dialog-frame", () => ({
    DialogFrame: ({
        title,
        subtitle,
        children,
        buttons,
    }: {
        title: string;
        subtitle?: string;
        children: React.ReactNode;
        buttons: React.ReactNode;
    }) => (
        <section data-title={title} data-subtitle={subtitle}>
            {children}
            {buttons}
        </section>
    ),
}));

import type { GoldFreezePreview } from "./builds-model";
import { GoldForReleaseDialog } from "./gold-release-dialog";

const Preview: GoldFreezePreview = {
    version: "1.2.0",
    line: "rc-1.2.0",
    milestone: "1.2.0",
    url: "https://github.com/o/r/milestone/13",
    commit: "7c2e4b1d0f3a9e8b6c5d4a3b2c1d0e9f8a7b6c5d",
    subject: "fix(#31): a crash on the line",
    since: "v1.1.0",
    tickets: [
        { number: 31, title: "A crash on start", types: ["fix"] },
        { number: 30, title: "A new menu", types: ["feat"] },
        { number: 29, title: "A chore with no kind", types: ["chore"] },
    ],
    moretickets: 2,
    open: [],
    opencount: 0,
};

function dialog(loaded: object): string {
    mocks.loaded = loaded;
    return renderToStaticMarkup(
        <GoldForReleaseDialog dir="/p" trunk="develop" onClose={() => {}} onConfirm={async () => ""} />
    );
}

function confirmDisabled(html: string): boolean {
    const tag = html.match(/<button[^>]*gold-for-release-go[^>]*>/)?.[0];
    expect(tag).toBeTruthy();
    return /\sdisabled(=|\s|>)/.test(tag);
}

describe("the confirmation of a gold for a release (FR-REL-009 AC-3)", () => {
    it("says it is reading while the milestone and the commits load, and confirms nothing yet", () => {
        const html = dialog({ preview: null, error: "", done: false });
        expect(html).toContain("Reading the milestone and the commits…");
        expect(html).toContain('data-title="Gold for the next release"');
        expect(confirmDisabled(html)).toBe(true);
        expect(html).toContain("Nothing is created before your click.");
    });

    it("names the version, the commit and the tickets it freezes, then offers the one click", () => {
        const html = dialog({ preview: Preview, error: "", done: true });
        expect(html).toContain('data-title="Gold for release 1.2.0"');
        expect(html).toContain("The release line rc-1.2.0 keeps the milestone as it is at the commit below.");
        expect(html).toContain("7c2e4b1");
        expect(html).toContain("fix(#31): a crash on the line");
        expect(html).toContain("Freeze 1.2.0 and build");
        expect(confirmDisabled(html)).toBe(false);
        expect(html).not.toContain("gold-for-release-blocked");
    });

    it("lists the tickets newest first with their kind, and counts the ones it does not list", () => {
        const html = dialog({ preview: Preview, error: "", done: true });
        expect(html.match(/data-testid="gold-for-release-ticket"/g)).toHaveLength(3);
        expect(html.indexOf("#31")).toBeLessThan(html.indexOf("#30"));
        expect(html).toContain("A crash on start");
        expect(html).toContain(">fix<");
        expect(html).toContain(">feature<");
        expect(html).toContain("5 tickets");
        expect(html).toContain("and 2 more tickets");
        expect(html).toContain("Since v1.1.0, up to 7c2e4b1.");
    });

    it("says the history from its start when no release was made yet, and when no commit names a ticket", () => {
        const first = dialog({
            preview: { ...Preview, since: "", tickets: [], moretickets: 0 },
            error: "",
            done: true,
        });
        expect(first).toContain("From the start of the history, up to 7c2e4b1.");
        expect(first).toContain("No commit names a ticket since the last release.");
        expect(first).toContain("0 tickets");
    });

    it("refuses to confirm while tickets of the milestone are open, and names them", () => {
        const html = dialog({
            preview: {
                ...Preview,
                opencount: 2,
                open: [
                    { number: 41, title: "An open bug", url: "https://github.com/o/r/issues/41" },
                    { number: 42, title: "Another open bug", url: "https://github.com/o/r/issues/42" },
                ],
            },
            error: "",
            done: true,
        });
        expect(html).toContain("gold-for-release-blocked");
        expect(html).toContain("1.2.0 cannot be frozen while these 2 tickets are open.");
        expect(html.match(/data-testid="gold-for-release-open"/g)).toHaveLength(2);
        expect(html).toContain("An open bug");
        expect(confirmDisabled(html)).toBe(true);
        expect(html).toContain("2 open tickets first");
    });

    it("says there is nothing to freeze when no milestone names a version to come", () => {
        const html = dialog({ preview: null, error: "", done: true });
        expect(html).toContain("gold-for-release-none");
        expect(html).toContain("No open milestone names a version to come, so there is nothing to freeze.");
        expect(confirmDisabled(html)).toBe(true);
    });

    it("says what went wrong when the milestone or the commits could not be read", () => {
        const html = dialog({ preview: null, error: "could not list the branches of origin", done: true });
        expect(html).toContain("gold-for-release-error");
        expect(html).toContain("could not list the branches of origin");
        expect(html).not.toContain("gold-for-release-none");
    });
});

function freezeDialog(loaded: object): string {
    mocks.loaded = loaded;
    return renderToStaticMarkup(
        <GoldForReleaseDialog dir="/p" trunk="develop" mode="freeze" onClose={() => {}} onConfirm={async () => ""} />
    );
}

const Choice: GoldFreezePreview = {
    ...Preview,
    defaultcommit: "5a4b3c2d1e0f9a8b7c6d5e4f3a2b1c0d9e8f7a6b",
    defaultsubject: "fix(#29): the gold's commit",
    defaultkind: "gold",
    head: "9e8d7c6b5a4f3e2d1c0b9a8f7e6d5c4b3a291807",
    headsubject: "feat(#33): after the gold",
    headahead: 3,
};

describe("the confirmation of a freeze from the Release menu (FR-REL-010 AC-3)", () => {
    it("names the version, builds nothing and says what the RC will keep", () => {
        const html = freezeDialog({ preview: Choice, error: "", done: true });
        expect(html).toContain('data-title="Freeze 1.2.0"');
        expect(html).toContain("Sets the milestone aside as an RC. Nothing is built.");
        expect(html).toContain("The RC 1.2.0 keeps the milestone as it is at the commit chosen below.");
        expect(html).toContain("What the RC 1.2.0 holds");
        expect(html).not.toContain("Freeze 1.2.0 and build");
        expect(confirmDisabled(html)).toBe(false);
    });

    it("offers the commit of the gold by default and the head of the trunk, with the commits it holds past it", () => {
        const html = freezeDialog({ preview: Choice, error: "", done: true });
        expect(html).toContain("freeze-commit-choice");
        expect(html).toContain("5a4b3c2 · the commit of your gold");
        expect(html).toContain("default");
        expect(html).toContain("9e8d7c6 · the head of develop");
        expect(html).toContain("3 more commits");
        expect(html.match(/name="freeze-commit"/g)).toHaveLength(2);
    });

    it("offers the head alone, with no second choice, when no gold is installed to follow", () => {
        const html = freezeDialog({
            preview: { ...Choice, defaultkind: "head", defaultcommit: Choice.head, head: undefined },
            error: "",
            done: true,
        });
        expect(html).toContain("the head of develop");
        expect(html.match(/name="freeze-commit"/g)).toHaveLength(1);
    });

    it("shows the tickets of the commit it freezes, and refuses while tickets of the milestone are open", () => {
        const open = freezeDialog({
            preview: {
                ...Choice,
                opencount: 1,
                open: [{ number: 41, title: "An open bug", url: "https://github.com/o/r/issues/41" }],
            },
            error: "",
            done: true,
        });
        expect(open.match(/data-testid="gold-for-release-ticket"/g)).toHaveLength(3);
        expect(open).toContain("An open bug");
        expect(confirmDisabled(open)).toBe(true);
    });

    it("confirms nothing while the commits are read again after a pick", () => {
        const html = freezeDialog({ preview: Choice, error: "", done: false });
        expect(confirmDisabled(html)).toBe(true);
    });

    it("keeps the gold form as it was: its commit, its note about the line, its build", () => {
        const html = dialog({ preview: Choice, error: "", done: true });
        expect(html).not.toContain("freeze-commit-choice");
        expect(html).toContain("Freeze 1.2.0 and build");
    });
});
