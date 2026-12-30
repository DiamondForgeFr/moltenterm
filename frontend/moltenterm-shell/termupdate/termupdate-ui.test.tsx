// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The confirmation before an agent restarts (#3041): what the restart would lose is said before the click, by name and never by
// value, and Enter by habit then cancels.

import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { TermUpdateDialog } from "./termupdate-ui";

vi.mock("../i18n/i18n", async (original) => {
    const real = await original<typeof import("../i18n/i18n")>();
    return { ...real, useT: () => real.t };
});
vi.mock("../dialog-frame", () => ({
    DialogFrame: ({ title, children, buttons }: any) => (
        <section data-title={title}>
            {children}
            <footer>{buttons}</footer>
        </section>
    ),
}));

const Losses = ["run:200:4000", "option:--disallowedTools"];
const LostText = {
    code: "termupdate.restart.options",
    vars: { agent: "Claude Code", options: "--disallowedTools, --settings" },
};

function draw(outcome: Partial<React.ComponentProps<typeof TermUpdateDialog>["state"]["outcome"]>): string {
    return renderToStaticMarkup(
        <TermUpdateDialog
            state={{
                kind: "confirm",
                outcome: {
                    status: "needconfirm",
                    message: "raw",
                    agent: "claude",
                    agentname: "Claude Code",
                    ...outcome,
                },
            }}
            reason={null}
            pending={false}
            onConfirm={() => {}}
            onClose={() => {}}
        />
    );
}

const buttons = (html: string) => html.split("<footer>")[1].split("</button>").slice(0, 2);

describe("the confirmation of an update that restarts the agent", () => {
    it("says what the restart would lose, and leaves the focus on Cancel", () => {
        const html = draw({ losses: Losses, messagetext: LostText });
        expect(html).toContain('data-role="molten-termupdate-losses"');
        expect(html.replace(/<[^>]*>/g, "")).toContain("--disallowedTools, --settings");
        expect(html.match(/data-option-name/g)).toHaveLength(2);
        const [cancel, go] = buttons(html);
        expect(cancel).toContain("autofocus");
        expect(go).not.toContain("autofocus");
        expect(go).toContain("Claude Code");
    });

    it("asks as before when nothing would be lost", () => {
        const html = draw({});
        expect(html).not.toContain("molten-termupdate-losses");
        const [cancel, go] = buttons(html);
        expect(cancel).not.toContain("autofocus");
        expect(go).toContain("autofocus");
    });
});
