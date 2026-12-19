// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The sign-in sheet of an AI account on invented data for the preview server (FR-ACCT-002, #2904). The server has no wavesrv,
// so no terminal starts and no page loads: the sheet's own layout, text and states are the real components', and its
// terminal and browser are stand-ins that draw what an agent and a sign-in page would. One state per page:
// ?signin=opening|page|code|codepage|prompt|failed|confirm|away|done   where the sign-in stands (away: the sheet was put away,
//                                                             done: it ended well, the row is in focus: // ?signin=opening|page|code|codepage|prompt|failed|confirm   where the sign-in standsaccounts=workdone)
// &form=dialog                                                the sheet as the dialog a narrow window shows (default: docked)
// The Settings screen under it is the real one (&accounts=work gives the account that signs in).

import { globalStore } from "@/app/store/jotaiStore";
import { mockObjectForPreview } from "@/app/store/wos";
import { useEffect, useState } from "react";
import type { SignInRun } from "../../moltenterm-onboarding/onboarding-signin-model";
import { SignInSheetBar } from "../../moltenterm-shell/browser/signin-sheet-bar";
import { AgentAccountsHost } from "../../moltenterm-shell/settings/agent-accounts-host";
import type { AccountInfo, AccountSignInProcedure } from "../../moltenterm-shell/settings/agent-accounts-model";
import { AccountSignIn, type SignInSheet } from "../../moltenterm-shell/settings/agent-accounts-signin";
import { SheetViews } from "../../moltenterm-shell/settings/agent-accounts-signin-sheet";

export type SignInState = "opening" | "page" | "code" | "codepage" | "prompt" | "failed" | "confirm" | "away" | "done";

const Home = "/Users/example";
const PageUrl = "https://sign-in.example/oauth/authorize?client=moltenterm&scope=profile";
const DeviceUrl = "https://sign-in.example/device";
const TerminalId = "preview-signin-term";
const PaneId = "preview-signin-pane";

const Claude: AccountInfo = {
    id: "work",
    agent: "claude",
    agentname: "Claude Code",
    name: "Work",
    folder: `${Home}/.claude-work`,
    var: "CLAUDE_CONFIG_DIR",
    defaultfolder: false,
    color: "2",
    label: "W",
    state: "checking",
    usedby: {},
};
const Kimi: AccountInfo = {
    ...Claude,
    id: "kimi-work",
    agent: "kimi",
    agentname: "Kimi Code",
    folder: `${Home}/.kimi-work`,
    var: "KIMI_CODE_HOME",
};
const Qwen: AccountInfo = {
    ...Claude,
    id: "qwen-work",
    agent: "qwen",
    agentname: "Qwen Code",
    folder: `${Home}/.qwen-work`,
    var: "QWEN_HOME",
};

const PageProcedure: AccountSignInProcedure = { kind: "command", opens: "browser", command: "claude auth login" };
const DeviceProcedure: AccountSignInProcedure = { kind: "slash", opens: "device", slash: "/login", command: "kimi" };
const PromptProcedure: AccountSignInProcedure = { kind: "slash", opens: "none", slash: "/auth", command: "qwen" };

type Scenario = {
    account: AccountInfo;
    procedure: AccountSignInProcedure;
    run: SignInRun;
    pageUrl?: string;
    code?: { code: string; url?: string };
    confirming?: boolean;
    away?: boolean;
    done?: boolean;
    lines: string[];
};

const Scenarios: Record<SignInState, Scenario> = {
    opening: {
        account: Claude,
        procedure: PageProcedure,
        run: { state: "opening" } as SignInRun,
        lines: ["› claude auth login"],
    },
    page: {
        account: Claude,
        procedure: PageProcedure,
        run: { state: "running" } as SignInRun,
        pageUrl: PageUrl,
        lines: ["› claude auth login", "Opening the sign-in page in your browser…", "Waiting for you to sign in."],
    },
    away: {
        account: Claude,
        procedure: PageProcedure,
        run: { state: "running" } as SignInRun,
        pageUrl: PageUrl,
        away: true,
        lines: [],
    },
    done: {
        account: Claude,
        procedure: PageProcedure,
        run: { state: "signedin" } as SignInRun,
        done: true,
        lines: [],
    },
    confirm: {
        account: Claude,
        procedure: PageProcedure,
        run: { state: "running" } as SignInRun,
        pageUrl: PageUrl,
        confirming: true,
        lines: ["› claude auth login", "Opening the sign-in page in your browser…", "Waiting for you to sign in."],
    },
    code: {
        account: Kimi,
        procedure: DeviceProcedure,
        run: { state: "running" } as SignInRun,
        code: { code: "WDJB-MJHT", url: DeviceUrl },
        lines: ["› kimi", "› /login", "Enter this code on the page: WDJB-MJHT", DeviceUrl],
    },
    codepage: {
        account: Kimi,
        procedure: DeviceProcedure,
        run: { state: "running" } as SignInRun,
        pageUrl: DeviceUrl,
        code: { code: "WDJB-MJHT", url: DeviceUrl },
        lines: ["› kimi", "› /login", "Enter this code on the page: WDJB-MJHT", DeviceUrl],
    },
    prompt: {
        account: Qwen,
        procedure: PromptProcedure,
        run: { state: "running" } as SignInRun,
        lines: ["› Qwen Code 0.4 · ~/.qwen-work", "Not signed in.", "", "› /auth"],
    },
    failed: {
        account: Claude,
        procedure: PageProcedure,
        run: { state: "notfinished", exitCode: 1 } as SignInRun,
        pageUrl: PageUrl,
        lines: [
            "› claude auth login",
            "Opening the sign-in page…",
            "Error: the sign-in page was closed before it finished.",
        ],
    },
};

const Terminal = { lines: [] as string[] };

export function signInStateOf(value: string): SignInState {
    return value in Scenarios ? (value as SignInState) : null;
}

// The window under a docked sheet is wide; under a dialog it is the narrow window of the mockup's 1100 px rule.
export function seedSignIn(state: SignInState, form: "docked" | "dialog"): void {
    const scenario = Scenarios[state];
    const model = AccountSignIn.getInstance();
    if (scenario.done) {
        globalStore.set(model.focusAtom, scenario.account.id);
        return;
    }
    mockObjectForPreview<Block>(`block:${PaneId}`, {
        otype: "block",
        oid: PaneId,
        version: 1,
        meta: (scenario.pageUrl == null ? {} : { url: scenario.pageUrl }) as MetaType,
    } as Block);
    const sheet: SignInSheet = {
        accountId: scenario.account.id,
        account: scenario.account,
        agentId: scenario.account.agent,
        agentName: scenario.account.agentname,
        folder: scenario.account.folder.replace(Home, "~"),
        terminalId: TerminalId,
        paneId: PaneId,
        procedure: scenario.procedure,
        placement: scenario.away ? "dialog" : form,
        shown: !scenario.away,
        termOpen: null,
        code: scenario.code ?? null,
        confirming: scenario.confirming ?? false,
    };
    model.setRun(scenario.account.id, scenario.run);
    globalStore.set(model.sheetsAtom, { [scenario.account.id]: sheet });
    Terminal.lines = scenario.lines;
}

function StandInTerminal() {
    return (
        <pre
            className="h-full w-full overflow-hidden bg-[var(--mt-surface-term)] p-3 text-12 text-[var(--mt-white)]"
            style={{ fontFamily: "var(--df-font-mono)" }}
            data-testid="signin-standin-terminal"
        >
            {Terminal.lines.map((line, i) => (
                <div key={i}>{line === "" ? " " : line}</div>
            ))}
        </pre>
    );
}

function StandInPage() {
    return (
        <div className="flex h-full w-full flex-col" data-testid="signin-standin-page">
            <SignInSheetBar url={PageUrl} />
            <div className="flex flex-1 flex-col items-center justify-center gap-3 bg-surface-1 px-10">
                <span className="h-9 w-9 rounded-full bg-veil/10" />
                <span className="h-2.5 w-44 rounded-4 bg-veil/10" />
                <span className="h-8 w-56 rounded-4 border border-border" />
                <span className="h-8 w-56 rounded-4 bg-veil/20" />
            </div>
        </div>
    );
}

function drawStandIn(blockId: string): React.ReactNode {
    return blockId === PaneId ? <StandInPage /> : <StandInTerminal />;
}

// Wraps a surface: the stand-ins for the sheet's views, and the dialog host when the sheet is a dialog.
export function SignInStage({ children, form }: { children: React.ReactNode; form: "docked" | "dialog" }) {
    const [ready, setReady] = useState(false);
    useEffect(() => setReady(true), []);
    return (
        <SheetViews.Provider value={drawStandIn}>
            {children}
            {ready && form === "dialog" ? <AgentAccountsHost /> : null}
        </SheetViews.Provider>
    );
}
