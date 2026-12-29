// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What the developer sees of the sign-in sheet (FR-ACCT-002, TC-ACCT-024 to 026, #2904): the title with the account, the page
// of the agent in the sheet's browser, the code of a device sign-in, the prompt of a typed one, and the error that keeps the
// sheet open. The terminal and the browser pane are views of the tab drawn by Wave's own SubBlock: it is a stand-in here, that
// says which block it was asked to draw.

import { globalStore } from "@/app/store/jotaiStore";
import { Provider } from "jotai";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ paneMeta: {} as Record<string, any> }));

vi.mock("react-dom", async (importOriginal) => {
    const actual = await importOriginal<typeof import("react-dom")>();
    return { ...actual, createPortal: (node: React.ReactNode) => node };
});
vi.mock("@/app/block/block", () => ({
    SubBlock: ({ nodeModel }: { nodeModel: { blockId: string } }) => <div data-subblock={nodeModel.blockId} />,
}));
vi.mock("@/app/store/global", async () => {
    const { atom } = await import("jotai");
    return {
        atoms: { staticTabId: atom("tab1") },
        getBlockComponentModel: () => null,
        WOS: {
            makeORef: (otype: string, oid: string) => `${otype}:${oid}`,
            getWaveObjectAtom: () => atom({ meta: m.paneMeta }),
        },
    };
});
vi.mock("@/app/store/services", () => ({ BlockService: {}, ObjectService: {} }));
vi.mock("@/app/store/wshclientapi", () => ({ RpcApi: {} }));
vi.mock("@/app/store/wshrpcutil", () => ({ TabRpcClient: {} }));

import type { AccountInfo } from "./agent-accounts-model";
import { AccountSignIn, type SignInSheet as SheetState } from "./agent-accounts-signin";
import { SignInSheet } from "./agent-accounts-signin-sheet";

beforeAll(() => {
    vi.stubGlobal("document", { body: {}, activeElement: null });
});

beforeEach(() => {
    AccountSignIn.resetInstance();
    m.paneMeta = {};
});

afterEach(() => {
    AccountSignIn.resetInstance();
});

const work: AccountInfo = {
    id: "work",
    agent: "claude",
    agentname: "Claude Code",
    name: "Work",
    folder: "/h/.claude-work",
    var: "CLAUDE_CONFIG_DIR",
    defaultfolder: false,
    color: "2",
    label: "W",
    state: "notsignedin",
    usedby: {},
};

const Page = { kind: "command", opens: "browser", command: "claude auth login" };
const Slash = { kind: "slash", opens: "device", slash: "/login", command: "kimi" };

function sheetOf(patch: Partial<SheetState> = {}): SheetState {
    return {
        accountId: "work",
        account: work,
        agentId: "claude",
        agentName: "Claude Code",
        folder: "~/.claude-work",
        terminalId: "term1",
        paneId: "pane2",
        procedure: Page,
        placement: "docked",
        shown: true,
        termOpen: null,
        code: null,
        confirming: false,
        ...patch,
    };
}

function draw(opts: {
    sheet?: Partial<SheetState>;
    run?: { state: string; exitCode?: number };
    form?: "docked" | "dialog";
    pane?: Record<string, any>;
}): string {
    const model = AccountSignIn.getInstance();
    globalStore.set(model.sheetsAtom, { work: sheetOf(opts.sheet) });
    globalStore.set(model.runsAtom, { work: (opts.run ?? { state: "running" }) as any });
    m.paneMeta = opts.pane ?? {};
    return renderToStaticMarkup(
        <Provider store={globalStore}>
            <SignInSheet id="work" form={opts.form ?? "docked"} />
        </Provider>
    );
}

function words(html: string): string {
    return html
        .replace(/<[^>]+>/g, " ")
        .replace(/&#x27;/g, "'")
        .replace(/\s+/g, " ");
}

const PageOpen = { url: "https://example.test/oauth" };

describe("a sign-in that opens a page (TC-ACCT-024)", () => {
    it("is titled with the agent and the account, and says which folder it signs in", () => {
        const html = draw({ pane: PageOpen });
        expect(words(html)).toContain("Sign in · Claude Code · Work");
        expect(words(html)).toContain("The agent signs in to its folder ~/.claude-work . Its page opens here.");
        expect(html).toContain("<code>~/.claude-work</code>");
        expect(html).toContain('data-form="docked"');
    });

    it("draws the page in the sheet's browser pane, and the terminal beside it, folded", () => {
        const html = draw({ pane: PageOpen });
        expect(html).toContain('data-mode="page"');
        expect(html).toContain('data-subblock="pane2"');
        expect(html).toContain('data-subblock="term1"');
        const term = html.slice(html.indexOf('data-testid="signin-sheet-terminal"') - 80);
        expect(term).not.toMatch(/^[^>]*data-open/);
        expect(html).toContain('aria-expanded="false"');
        expect(words(html)).toContain("Terminal of the sign-in claude auth login");
    });

    it("tells where the sign-in stands, and that the browser shares the sessions of MoltenTerm's", () => {
        const text = words(draw({ pane: PageOpen }));
        expect(text).toContain("Agent started");
        expect(text).toContain("Sign in on the page");
        expect(text).toContain("Back to your accounts");
        expect(text).toContain("This browser shares the sessions of MoltenTerm's browser.");
    });

    it("waits for the page with the terminal drawn already, since the agent lives in it", () => {
        const html = draw({});
        expect(html).toContain('data-testid="signin-sheet-opening"');
        expect(words(html)).toContain("Claude Code is opening its sign-in page…");
        expect(html).toContain('data-subblock="term1"');
        expect(html).not.toContain('data-subblock="pane2"');
        expect(html).toContain("df-domino-loader");
    });

    it("asks to cancel while the sign-in runs, with the close button saying the same", () => {
        const html = draw({ pane: PageOpen });
        expect(html).toContain('data-testid="signin-sheet-cancel"');
        expect(html).toContain('aria-label="Cancel the sign-in of Work"');
        expect(html).not.toContain('data-testid="signin-sheet-retry"');
    });
});

describe("a sign-in typed in the terminal (TC-ACCT-025)", () => {
    it("shows the terminal, unfolded, under a hint that says what to type", () => {
        const html = draw({ sheet: { procedure: Slash } });
        expect(html).toContain('data-mode="prompt"');
        expect(html).toContain("<kbd>/login</kbd>");
        expect(html).toContain("<kbd>Enter</kbd>");
        expect(words(html)).toContain("Type /login and press Enter , then follow the agent.");
        expect(html).toContain('aria-expanded="true"');
        expect(html).toContain('data-subblock="term1"');
        expect(html).not.toContain('data-subblock="pane2"');
        expect(html).not.toContain("signin-sheet-steps");
    });

    it("tells the first run of an agent that asks to sign in as it starts", () => {
        const text = words(draw({ sheet: { procedure: { kind: "firstrun" } } }));
        expect(text).toContain("The agent asks you to sign in as it starts: follow it in the terminal.");
    });

    it("shows the device code large, with the way to copy it and to open the page, and folds the terminal", () => {
        const html = draw({
            sheet: { procedure: Slash, code: { code: "WDJB-MJHT", url: "https://sign-in.example/device" } },
        });
        expect(html).toContain('data-mode="code"');
        expect(html).toContain('data-testid="signin-sheet-code-value"');
        expect(words(html)).toContain("WDJB-MJHT");
        expect(words(html)).toContain("Open the page and enter this code to let Claude Code use your Work account.");
        expect(html).toContain('data-testid="signin-sheet-open-page"');
        expect(html).toContain('data-testid="signin-sheet-copy-code"');
        expect(words(html)).toContain("Waiting for the agent to see the sign-in");
        expect(html).toContain('aria-expanded="false"');
        expect(html).toContain('data-subblock="term1"');
    });

    it("keeps the code in sight beside the page once it is opened, and offers to open it no more", () => {
        const html = draw({
            sheet: { procedure: Slash, code: { code: "WDJB-MJHT", url: "https://sign-in.example/device" } },
            pane: { url: "https://sign-in.example/device" },
        });
        expect(html).toContain('data-mode="page"');
        expect(html).toContain("mt-signin-code-strip");
        expect(words(html)).toContain("WDJB-MJHT");
        expect(html).not.toContain('data-testid="signin-sheet-open-page"');
        expect(html).toContain('data-subblock="pane2"');
    });

    it("asks nothing of a page when the agent names none", () => {
        const html = draw({ sheet: { procedure: Slash, code: { code: "4F7K2M9Q" } } });
        expect(html).not.toContain('data-testid="signin-sheet-open-page"');
        expect(html).toContain('data-testid="signin-sheet-copy-code"');
        expect(words(html)).toContain("Enter this code where Claude Code asks for it");
    });
});

describe("a sign-in that did not finish (TC-ACCT-026)", () => {
    it("stays open on the terminal's last words, with the reason, Try again and Close", () => {
        const html = draw({ run: { state: "notfinished", exitCode: 1 }, pane: PageOpen });
        expect(html).toContain('data-mode="failed"');
        expect(html).toContain('role="alert"');
        expect(words(html)).toContain("The sign-in did not finish: the agent stopped with an error (code 1).");
        expect(html).toContain('aria-expanded="true"');
        expect(html).toContain('data-subblock="term1"');
        expect(html).toContain('data-testid="signin-sheet-retry"');
        expect(html).toContain('data-testid="signin-sheet-close"');
        expect(html).not.toContain('data-testid="signin-sheet-cancel"');
        expect(html).toContain('aria-label="Close"');
    });

    it("says it when the agent stopped with no error code", () => {
        const text = words(draw({ run: { state: "ended" } }));
        expect(text).toContain("The sign-in did not finish: the agent stopped before it was confirmed.");
    });

    it("asks before it stops a sign-in that runs", () => {
        const html = draw({ sheet: { confirming: true }, pane: PageOpen });
        expect(html).toContain('role="alertdialog"');
        expect(words(html)).toContain("Stop signing in to Work?");
        expect(html).toContain('data-testid="signin-sheet-keep"');
        expect(html).toContain('data-testid="signin-sheet-stop"');
        expect(words(html)).toContain("Keep signing in");
        expect(words(html)).toContain("Stop signing in");
        expect(html).not.toContain('data-testid="signin-sheet-cancel"');
    });
});

describe("the sheet as a dialog (a window under 1100 px)", () => {
    it("is the same sheet, in a modal frame over the window", () => {
        const html = draw({ form: "dialog", pane: PageOpen });
        expect(html).toContain('role="dialog"');
        expect(html).toContain('aria-modal="true"');
        expect(html).toContain('data-form="dialog"');
        expect(html).toContain("mt-signin-dialog");
        expect(words(html)).toContain("Sign in · Claude Code · Work");
        expect(html).toContain('data-subblock="pane2"');
        expect(html).toContain('data-subblock="term1"');
    });

    it("is no modal when it is docked", () => {
        const html = draw({ form: "docked", pane: PageOpen });
        expect(html).not.toContain('role="dialog"');
        expect(html).not.toContain("aria-modal");
    });

    it("draws nothing for a sign-in that is over", () => {
        const model = AccountSignIn.getInstance();
        globalStore.set(model.sheetsAtom, {});
        const html = renderToStaticMarkup(
            <Provider store={globalStore}>
                <SignInSheet id="work" form="docked" />
            </Provider>
        );
        expect(html).toBe("");
    });
});

describe("what the sheet is made of", () => {
    it("draws no colour, no weight and no tip of its own: the kit's classes and tokens only", () => {
        // The provider's mark is the kit's own image, sized by its component.
        const html = draw({ pane: PageOpen }).replace(/<span class="mt-pmark".*?<\/span>/, "");
        expect(html).not.toMatch(/style=|#[0-9a-f]{3,6}\b|rgb|hsl|\btitle="/i);
        expect(html).toContain("molten-btn");
        expect(html).toContain("data-tip=");
    });
});
