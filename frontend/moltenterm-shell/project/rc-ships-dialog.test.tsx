// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The entry "What the RC ships" (FR-REL-010 AC-4): the list itself is FR-REL-011's; this entry says what the Project panel
// already knows of the RC, and says it true. Invented data only.

import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("../dialog-frame", () => ({
    DialogFrame: ({ title, subtitle, children, buttons }: any) => (
        <section data-title={title} data-subtitle={subtitle}>
            {children}
            {buttons}
        </section>
    ),
}));

import type { LineFacts } from "../mission/release-line-facts";
import { RcShipsDialog } from "./rc-ships-dialog";

const Line: LineFacts = {
    name: "rc-1.2.0",
    version: "1.2.0",
    trunk: "develop",
    commit: "f3024aaaaaaa",
    cut: "a3f9c21aaaaaaaa",
    tickets: 16,
    fixes: [
        { ticket: 3012, title: "A fix carried", source: "pr", sha: "a1", state: "carried", ref: "r1" },
        { title: "A push with no ticket", source: "push", sha: "b2b2b2b2b2", state: "pending", ref: "r2" },
    ],
    notontrunk: 1,
    toline: [],
    waiting: 0,
    waitingkinds: { feat: 0, fix: 0, other: 0 },
};

const render = (line: LineFacts) =>
    renderToStaticMarkup(<RcShipsDialog line={line} tag="v1.2.0" trunk="develop" onClose={() => {}} />);

describe("what the RC ships (AC-4)", () => {
    it("counts the tickets of the RC and the fixes it took since the freeze, in its title line", () => {
        const html = render(Line);
        expect(html).toContain('data-title="What v1.2.0 ships"');
        expect(html).toContain('data-subtitle="16 tickets · 2 fixes since the freeze"');
    });

    it("lists each fix by its ticket, else by its short commit, with where its carry stands", () => {
        const html = render(Line);
        expect(html.match(/data-testid="rc-ships-fix"/g)).toHaveLength(2);
        expect(html).toContain("#3012");
        expect(html).toContain("b2b2b2b");
        expect(html).toContain("on develop");
        expect(html).toContain("not carried to develop yet");
    });

    it("says so, and drops the ticket count, when git could not count the tickets", () => {
        const html = render({ ...Line, tickets: -1 });
        expect(html).toContain("rc-ships-uncounted");
        expect(html).toContain('data-subtitle="2 fixes since the freeze"');
    });

    it("says no fix came yet, and names the RC as the RC", () => {
        const html = render({ ...Line, fixes: [] });
        expect(html).toContain("rc-ships-no-fix");
        expect(html).toContain("No fix has entered the RC since the freeze.");
        expect(html.replace(/<[^>]*>/g, " ")).not.toMatch(/release line/i);
    });
});
