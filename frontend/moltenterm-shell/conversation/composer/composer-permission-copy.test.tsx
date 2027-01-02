// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The permission card in the message field's place (FR-CONV-003, #3070): the companion's own card, drawn as a variant for the
// conversation, with its sentence as the card's title and a control that copies the command. The companion's card keeps its look
// and its rules: it has no such control. The control is replaced by a recorder here, so that the test reads exactly what a click
// would put on the clipboard.

import { globalStore } from "@/app/store/jotaiStore";
import { atom, PrimitiveAtom, Provider } from "jotai";
import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { PermitRequestCard } from "../../companion/companion-permission";
import type { PermitRequest } from "../../companion/companion-permit-model";
import { requestText } from "../../companion/companion-permit-model";
import { t } from "../../i18n/i18n";
import { emptyConversation } from "../conversation-model";
import { ComposerDeps, ComposerFacts, ComposerModel } from "./composer-model";
import { ComposerView } from "./composer-view";

const Copies = vi.hoisted(() => [] as { text: string; marked: boolean; label: string; testId: string }[]);

vi.mock("../conversation-parts", () => ({
    CopyButton: (props: { text: string; marked?: boolean; label: string; testId?: string }) => {
        Copies.push({ text: props.text, marked: props.marked === true, label: props.label, testId: props.testId });
        return <button type="button" aria-label={props.label} data-testid={props.testId} />;
    },
}));

const Idle: ComposerFacts = { agent: "claude", name: "Jules", working: false, waiting: false, run: "claude|1|1" };
let sequence = 0;

const permission = (extra: Partial<PermitRequest> = {}): PermitRequest => ({
    id: "p1",
    blockid: "",
    tool: "Bash",
    toolinput: { command: "npm test -- cart" },
    cwd: "/work/demo-shop",
    at: 1,
    state: "held",
    deadline: Date.now() + 3_600_000,
    ...extra,
});

function makeModel() {
    sequence += 1;
    const blockId = `copy-block-${sequence}`;
    const facts = atom({ ...Idle }) as PrimitiveAtom<ComposerFacts>;
    const request = atom(null as PermitRequest) as PrimitiveAtom<PermitRequest>;
    const deps: ComposerDeps = {
        facts,
        send: (() => new Promise(() => {})) as never,
        interrupt: () => new Promise(() => {}),
        now: () => Date.now(),
        after: () => () => {},
        gotoTerminal: () => {},
        request,
        answer: () => Promise.resolve({ status: "answered" as const }),
        watch: () => () => {},
    };
    const model = new ComposerModel(blockId, deps);
    const ask = (r: PermitRequest) => globalStore.set(request, { ...r, blockid: blockId });
    return { model, ask };
}

function drawConversation(r: PermitRequest): string {
    const { model, ask } = makeModel();
    ask(r);
    return renderToStaticMarkup(
        <Provider store={globalStore}>
            <ComposerView model={model} state={emptyConversation("ready")} />
        </Provider>
    );
}

function drawCard(r: PermitRequest, extra: { variant?: "companion" | "conversation"; copy?: boolean } = {}): string {
    const renderCopy = extra.copy ? () => <button type="button" data-testid="copy-here" /> : undefined;
    return renderToStaticMarkup(
        <PermitRequestCard
            request={r}
            t={t}
            agent="Jules"
            now={Date.now()}
            read
            onSeen={() => {}}
            onOpenRisk={() => {}}
            onBack={() => {}}
            onAnswer={() => {}}
            onShowTerminal={() => {}}
            variant={extra.variant}
            renderCopy={renderCopy}
        />
    );
}

describe("the command on the conversation's permission card", () => {
    it("has a control that copies it, next to the command and named for it", () => {
        Copies.length = 0;
        const html = drawConversation(permission());
        expect(html).toContain('data-testid="composer-permission-copy"');
        expect(html).toContain('aria-label="Copy the command"');
        expect(html).toContain('data-variant="conversation"');
        expect(html).toMatch(/class="mt-ask-code"[^>]*>\s*<pre[^>]*data-testid="companion-permit-text"/);
        expect(Copies).toHaveLength(1);
    });

    it("copies exactly the command: its quotes, its spaces, its lines and the end of its lines", () => {
        const command = `printf '%s\\n' "a  b" \\\n  | tee out.txt\t# two  spaces  `;
        Copies.length = 0;
        drawConversation(permission({ toolinput: { command } }));
        expect(Copies.map((c) => c.text)).toEqual([command]);
        expect(Copies[0].text).toBe(requestText(permission({ toolinput: { command } })));
    });

    it("copies a command that Codex gives as words, joined as they are shown", () => {
        Copies.length = 0;
        drawConversation(permission({ tool: "shell", toolinput: { command: ["git", "status", "--short"] } }));
        expect(Copies.map((c) => c.text)).toEqual(["git status --short"]);
    });

    it("copies a hidden character as a mark, as it is shown, and says so to the control", () => {
        Copies.length = 0;
        const html = drawConversation(permission({ toolinput: { command: "cat notes\u202Etxt.exe" } }));
        expect(html).not.toContain("\u202E");
        expect(Copies.map((c) => c.text)).toEqual(["cat notes<U+202E>txt.exe"]);
        expect(Copies[0].marked).toBe(true);
    });

    it("offers no copy of a command shown cut, which is not the command that would run", () => {
        Copies.length = 0;
        const html = drawConversation(permission({ clipped: true }));
        expect(html).not.toContain('data-testid="composer-permission-copy"');
        expect(html).not.toContain('data-testid="companion-permit-allow"');
        expect(Copies).toHaveLength(0);
    });

    it("offers no copy when there is no command to show", () => {
        Copies.length = 0;
        const html = drawConversation(permission({ toolinput: undefined }));
        expect(html).not.toContain('data-testid="composer-permission-copy"');
        expect(Copies).toHaveLength(0);
    });

    it("keeps the allow and deny controls as they are", () => {
        const html = drawConversation(permission());
        expect(html).toContain('data-testid="companion-permit-allow"');
        expect(html).toContain('data-testid="companion-permit-deny"');
    });
});

describe("the companion's card", () => {
    it("is unchanged: no variant mark, no copy control, the command alone in its box", () => {
        const plain = drawCard(permission());
        expect(plain).not.toContain("data-variant");
        expect(plain).not.toContain("mt-ask-code");
        expect(plain).toContain('data-testid="companion-permit-text"');
        expect(drawCard(permission(), { variant: "companion", copy: true })).toBe(plain);
    });

    it("draws the control only in the conversation's variant, and only for a request shown whole", () => {
        expect(drawCard(permission(), { variant: "conversation", copy: true })).toContain('data-testid="copy-here"');
        expect(drawCard(permission(), { variant: "conversation" })).not.toContain('data-testid="copy-here"');
        expect(drawCard(permission({ clipped: true }), { variant: "conversation", copy: true })).not.toContain(
            'data-testid="copy-here"'
        );
    });
});

describe("the title of the conversation's card", () => {
    const css = readFileSync(new URL("./composer-ask.css", import.meta.url), "utf8");

    it("is bold in the conversation's card only", () => {
        expect(css).toMatch(
            /\.mt-ask-permission \.mt-cdash-perm-line\s*\{[^}]*font-weight:\s*var\(--mt-weight-semibold\);/
        );
        const dashboard = readFileSync(new URL("../../companion/companion-dashboard.css", import.meta.url), "utf8");
        expect(/\.mt-cdash-perm-line\s*\{([^}]*)\}/.exec(dashboard)?.[1] ?? "").not.toContain("font-weight");
    });

    it("keeps clear of the control that copies, which sits in the corner of the box", () => {
        expect(css).toMatch(/\.mt-ask-permission \.mt-ask-code > \.mt-cdash-perm-args\s*\{[^}]*padding-right:/);
        expect(css).toMatch(/\.mt-ask-code-copy\s*\{[^}]*position:\s*absolute;/);
    });
});
