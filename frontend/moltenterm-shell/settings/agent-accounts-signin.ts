// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Sign in on an agent account (FR-ACCT-002, #2688, #2904), as the agent's card does for its default folder (#1723): a
// terminal runs the agent's own sign-in with the account's folder in its environment, the command being the one wavesrv
// builds from its catalog by the account's id. Nothing runs before the click.
//
// The whole sign-in happens where it started (#2904): the terminal, and the browser pane the page it opens loads in, are two
// hidden blocks of the tab (molten:hidden, no layout node), so no panel is added to any workspace. A sheet beside Settings
// (a dialog in a narrow window or outside Settings) hosts them: agent-accounts-signin-sheet.tsx. The terminal names the pane
// (SignInPaneMetaKey) and the pane names the terminal back, so `wsh molten open` and BROWSER send the pages of that terminal
// to its pane and no other terminal's. What keeps another terminal of the workspace from writing a page into the pane
// itself is wavesrv: it refuses every write on a sheet's pane that does not come from its own sign-in terminal
// (pkg/molten/metaguard, CheckWriteOn).
//
// While the terminal runs MoltenTerm asks wavesrv again whether the sign-in happened (an agent with no status command is
// checked by its credentials file, which appears before its terminal ends), and when the command ends wavesrv confirms it
// from the exit code and the agent's status command and records it. A confirmed sign-in closes the sheet and focuses the
// account's row; an error keeps the sheet open on the terminal's last words. Closing the sheet while the command runs asks
// first, then stops it and records nothing. MoltenTerm never sees the credential.

import { atoms, getBlockComponentModel } from "@/app/store/global";
import { globalStore } from "@/app/store/jotaiStore";
import { BlockService, ObjectService } from "@/app/store/services";
import { makeORef } from "@/app/store/wos";
import { RpcApi } from "@/app/store/wshclientapi";
import { TabRpcClient } from "@/app/store/wshrpcutil";
import { fireAndForget } from "@/util/util";
import { atom, PrimitiveAtom } from "jotai";
import {
    isSignInActive,
    signInEnded,
    signInOutcome,
    type SignInRun,
} from "../../moltenterm-onboarding/onboarding-signin-model";
import { BrowserSignInSheetMetaKey, forgetSheetPane, isSignInSheetPane } from "../browser/private-page";
import { HiddenMetaKey, isHiddenMeta } from "../hidden-panel-meta";
import { t } from "../i18n/i18n";
import { serverErrorText } from "../i18n/server-text";
import { TabActivity, whileShown } from "../tab-activity";
import {
    accountFolder,
    AccountInfo,
    AccountSignInCancelCommand,
    AccountSignInCommand,
    AccountSignInDone,
    AccountSignInDoneCommand,
    AccountSignInProcedure,
    agentShortName,
    SignInAccountMetaKey,
    SignInPaneMetaKey,
} from "./agent-accounts-model";
import { DeviceCode, deviceCodeOf, SheetPlacement } from "./agent-accounts-signin-sheet-model";
import { AgentAccounts, callAccounts } from "./agent-accounts-store";

const SignInPollMs = 2000;
// How often the terminal's last lines are read for a device code.
const CodePollMs = 500;
// Only bounds a sign-in left open: the sheet stays on the terminal, and the row says Sign in again.
const SignInFollowLimitMs = 30 * 60 * 1000;
// The view of a block of the sheet is the size of a terminal the window gives it at the first fit.
const SheetTermSize = { rows: 25, cols: 80 };
// The browser panel's view: must match BrowserView in pkg/molten/browser.go.
const BrowserPaneView = "molten-browser";
const CodeLinesRead = 60;

export type SignInOptions = {
    // A workspace that takes the account once it is signed in (the add form of the workspace sheet).
    workspaceId?: string;
};

// The sheet of one account's sign-in: its two blocks, what the agent's procedure is, and what the developer did to it.
export type SignInSheet = {
    accountId: string;
    account: AccountInfo;
    agentId: string;
    // "Claude Code", "Codex", "Kimi Code": the agent's own name, as the sheet's title says it.
    agentName: string;
    folder: string;
    terminalId: string;
    paneId: string;
    procedure: AccountSignInProcedure;
    placement: SheetPlacement;
    // False once the developer left the sheet's place (Settings closed): the sign-in goes on, the row says Show.
    shown: boolean;
    // The developer's own choice for the terminal: folded or not. Null until they choose.
    termOpen: boolean;
    code: DeviceCode;
    // The developer pressed Cancel or the close button while the command runs: the sheet asks before it stops it.
    confirming: boolean;
    workspaceId?: string;
};

type LiveRun = { cancelled: boolean; stopCode: () => void };

export class AccountSignIn {
    private static instance: AccountSignIn = null;

    runsAtom = atom({}) as PrimitiveAtom<Record<string, SignInRun>>;
    sheetsAtom = atom({}) as PrimitiveAtom<Record<string, SignInSheet>>;
    // The Settings screen that holds the dock while the window is wide enough for it (its owner), or null: a sheet that starts
    // meanwhile is docked. One screen at a time, so a sheet's terminal is never drawn twice.
    dockAtom = atom(null) as PrimitiveAtom<string>;
    // The account whose row takes the focus: the one that was just signed in.
    focusAtom = atom(null) as PrimitiveAtom<string>;

    private live = new Map<string, LiveRun>();
    // The blocks of sign-ins that are starting: created, and not in a sheet yet. A sweep from another sign-in or from the
    // load of the model must not take them for blocks nobody follows.
    private starting = new Set<string>();

    private constructor() {}

    // A window that was reloaded, or a tab that was closed and opened again, does not follow the sign-ins its tab still holds:
    // the first load of the model closes them, whatever surface asked for it first (Settings, the add dialog, a workspace's
    // sheet), so no login process runs behind a row that says it is checking.
    static getInstance(): AccountSignIn {
        if (AccountSignIn.instance == null) {
            const instance = new AccountSignIn();
            AccountSignIn.instance = instance;
            instance.sweep().catch((e) => console.log("agent account sign-in: sweep at load failed", e));
        }
        return AccountSignIn.instance;
    }

    static resetInstance(): void {
        AccountSignIn.instance?.releaseAll();
        AccountSignIn.instance = null;
    }

    setRun(id: string, run: SignInRun) {
        globalStore.set(this.runsAtom, { ...globalStore.get(this.runsAtom), [id]: run });
    }

    clearRun(id: string) {
        const rest = { ...globalStore.get(this.runsAtom) };
        delete rest[id];
        globalStore.set(this.runsAtom, rest);
    }

    run(id: string): SignInRun {
        return globalStore.get(this.runsAtom)[id];
    }

    sheet(id: string): SignInSheet {
        return globalStore.get(this.sheetsAtom)[id];
    }

    private setSheet(sheet: SignInSheet) {
        globalStore.set(this.sheetsAtom, { ...globalStore.get(this.sheetsAtom), [sheet.accountId]: sheet });
    }

    private patchSheet(id: string, patch: Partial<SignInSheet>) {
        const sheet = this.sheet(id);
        if (sheet == null) {
            return;
        }
        this.setSheet({ ...sheet, ...patch });
    }

    private dropSheet(id: string) {
        const rest = { ...globalStore.get(this.sheetsAtom) };
        delete rest[id];
        globalStore.set(this.sheetsAtom, rest);
    }

    // ---- where the sheet sits ------------------------------------------------------------------------------------------

    // A Settings screen tells it has room for the dock (mounted, and the window wide enough). A sheet that was put away while
    // Settings was closed comes back in it.
    claimDock(owner: string): boolean {
        if (globalStore.get(this.dockAtom) != null) {
            return false;
        }
        globalStore.set(this.dockAtom, owner);
        for (const sheet of Object.values(globalStore.get(this.sheetsAtom))) {
            if (!sheet.shown) {
                this.patchSheet(sheet.accountId, { shown: true, placement: "docked" });
            }
        }
        return true;
    }

    // The dock goes. A docked sheet whose dock goes because the window narrowed becomes a dialog; one whose dock goes because
    // Settings closed is put away and its row says Show.
    releaseDock(owner: string, reason: "narrow" | "gone") {
        if (globalStore.get(this.dockAtom) !== owner) {
            return;
        }
        globalStore.set(this.dockAtom, null);
        for (const sheet of Object.values(globalStore.get(this.sheetsAtom))) {
            if (sheet.placement !== "docked") {
                continue;
            }
            this.patchSheet(
                sheet.accountId,
                reason === "narrow" ? { placement: "dialog" } : { shown: false, placement: "dialog" }
            );
        }
    }

    placementNow(): SheetPlacement {
        return globalStore.get(this.dockAtom) != null ? "docked" : "dialog";
    }

    // The row's Show: the sheet comes back where it can be seen now.
    show(id: string) {
        this.patchSheet(id, { shown: true, placement: this.placementNow() });
    }

    toggleTerminal(id: string, open: boolean) {
        this.patchSheet(id, { termOpen: open });
    }

    // ---- the run -------------------------------------------------------------------------------------------------------

    async start(account: AccountInfo, opts: SignInOptions = {}): Promise<void> {
        if (isSignInActive(this.run(account.id))) {
            this.show(account.id);
            return;
        }
        // The sheet of an earlier sign-in that did not finish gives way to this one.
        await this.discard(this.sheet(account.id));
        globalStore.set(this.focusAtom, null);
        this.setRun(account.id, { state: "opening" });
        // The folder is said with a tilde, which only the list knows how to write.
        await AgentAccounts.getInstance().ensureLoaded();
        const list = AgentAccounts.getInstance().list();
        const agent = agentShortName(account.agentname);
        const folder = accountFolder(list, account);
        let terminalId: string = null;
        let paneId: string = null;
        let procedure: AccountSignInProcedure = {};
        try {
            await this.sweep(account.id);
            const note = t("accounts.signIn.note", { agent, name: account.name, folder });
            const result = await callAccounts(AccountSignInCommand, { id: account.id, note });
            procedure = result?.procedure ?? {};
            terminalId = await ObjectService.CreateBlock(
                {
                    meta: {
                        ...(result?.meta ?? {}),
                        "frame:title": t("accounts.signIn.title", { agent, name: account.name }),
                        "frame:text": folder,
                        [HiddenMetaKey]: true,
                    } as MetaType,
                },
                { termsize: SheetTermSize }
            );
            this.starting.add(terminalId);
            paneId = await ObjectService.CreateBlock(
                {
                    meta: {
                        view: BrowserPaneView,
                        [HiddenMetaKey]: true,
                        [BrowserSignInSheetMetaKey]: terminalId,
                    } as MetaType,
                },
                { termsize: SheetTermSize }
            );
            this.starting.add(paneId);
            await RpcApi.SetMetaCommand(TabRpcClient, {
                oref: makeORef("block", terminalId),
                meta: { [SignInPaneMetaKey]: paneId } as MetaType,
            });
        } catch (e) {
            await this.removeBlocks(terminalId, paneId);
            this.starting.delete(terminalId);
            this.starting.delete(paneId);
            await this.tellStopped(account.id);
            this.setRun(account.id, { state: "failed", error: serverErrorText(e) });
            await AgentAccounts.getInstance().load();
            return;
        }
        this.live.set(account.id, { cancelled: false, stopCode: null });
        this.setSheet({
            accountId: account.id,
            account,
            agentId: account.agent,
            agentName: account.agentname,
            folder,
            terminalId,
            paneId,
            procedure,
            placement: this.placementNow(),
            shown: true,
            termOpen: null,
            code: null,
            confirming: false,
            workspaceId: opts.workspaceId,
        });
        this.starting.delete(terminalId);
        this.starting.delete(paneId);
        this.setRun(account.id, { state: "running", blockId: terminalId });
        this.watchCode(account.id);
        await AgentAccounts.getInstance().load();
        await this.follow(account.id, terminalId, opts.workspaceId);
    }

    private check(id: string, blockId: string, workspaceId: string): Promise<AccountSignInDone> {
        return callAccounts(
            AccountSignInDoneCommand,
            workspaceId ? { id, blockid: blockId, workspaceid: workspaceId } : { id, blockid: blockId }
        ).catch((e): AccountSignInDone => {
            console.log("agent account sign-in: check failed", e);
            return null;
        });
    }

    private stopped(id: string, live: LiveRun): boolean {
        return live == null || live.cancelled || this.live.get(id) !== live;
    }

    // Follows the terminal until its command ends. A sign-in seen meanwhile updates the lists at once, but the terminal is
    // not closed on the first sight of it: the agent may still be writing the sign-in, so it is seen twice, or the command
    // ends first.
    async follow(id: string, blockId: string, workspaceId?: string): Promise<void> {
        const live = this.live.get(id);
        const deadline = Date.now() + SignInFollowLimitMs;
        let seenRunning = false;
        let confirmed = 0;
        while (Date.now() < deadline) {
            await new Promise((resolve) => setTimeout(resolve, SignInPollMs));
            if (this.stopped(id, live)) {
                return;
            }
            const [status, block] = await Promise.all([
                BlockService.GetControllerStatus(blockId).catch((): BlockControllerRuntimeStatus => null),
                ObjectService.GetObject(makeORef("block", blockId)).catch((): WaveObj => null),
            ]);
            if (this.stopped(id, live)) {
                return;
            }
            const procStatus = status?.shellprocstatus ?? null;
            seenRunning = seenRunning || procStatus === "running";
            const blockGone = block == null;
            if (signInEnded(seenRunning, procStatus, blockGone)) {
                await this.finish(id, blockId, blockGone, workspaceId);
                return;
            }
            const done = await this.check(id, blockId, workspaceId);
            if (this.stopped(id, live)) {
                return;
            }
            if (done?.signedin) {
                confirmed++;
                await AgentAccounts.getInstance().load();
                if (confirmed >= 2) {
                    await this.complete(id);
                    return;
                }
            }
        }
        this.releaseTimer(id);
        this.setRun(id, { state: "ended", blockId });
        await AgentAccounts.getInstance().load();
    }

    // The command ended: wavesrv checks the exit code (and the agent's status command) and records the sign-in. A confirmed
    // one closes the sheet; an error keeps it open on the terminal's last words, with Try again and Close.
    async finish(id: string, blockId: string, blockGone: boolean, workspaceId?: string): Promise<void> {
        const done = blockGone ? null : await this.check(id, blockId, workspaceId);
        const outcome = signInOutcome(done as any);
        if (outcome.close) {
            await this.complete(id);
            return;
        }
        this.releaseTimer(id);
        if (blockGone) {
            // Nobody else closes a hidden block: it is gone because a sweep or a reload took it, and there is nothing to read.
            await this.discard(this.sheet(id));
            this.setRun(id, { state: "ended", blockId, exitCode: outcome.exitCode });
        } else {
            this.setRun(id, { state: outcome.state, blockId, exitCode: outcome.exitCode });
        }
        await AgentAccounts.getInstance().load();
    }

    // The sign-in is confirmed: the sheet's blocks go (the terminal ends with them), the sheet closes, and the account's row
    // is the one in focus.
    private async complete(id: string): Promise<void> {
        const sheet = this.sheet(id);
        this.releaseTimer(id);
        this.live.delete(id);
        await this.removeBlocks(sheet?.terminalId, sheet?.paneId);
        this.dropSheet(id);
        this.setRun(id, { state: "signedin" });
        globalStore.set(this.focusAtom, id);
        await AgentAccounts.getInstance().load();
    }

    // ---- closing -------------------------------------------------------------------------------------------------------

    // The close button and Cancel: while the command runs the sheet asks first; once it ended there is nothing to stop.
    requestClose(id: string) {
        const run = this.run(id);
        if (isSignInActive(run)) {
            this.patchSheet(id, { confirming: true });
            return;
        }
        fireAndForget(() => this.close(id));
    }

    keepSigningIn(id: string) {
        this.patchSheet(id, { confirming: false });
    }

    // Stops a running sign-in: the blocks go, so the agent's terminal ends (its input closed), and nothing is recorded.
    async cancel(id: string): Promise<void> {
        const live = this.live.get(id);
        if (live != null) {
            live.cancelled = true;
        }
        await this.discard(this.sheet(id));
        this.live.delete(id);
        await this.tellStopped(id);
        this.clearRun(id);
        await AgentAccounts.getInstance().load();
    }

    // Close on a sign-in that ended with an error: the sheet goes and the row reads what the list says.
    async close(id: string): Promise<void> {
        if (isSignInActive(this.run(id))) {
            await this.cancel(id);
            return;
        }
        await this.discard(this.sheet(id));
        this.live.delete(id);
        this.clearRun(id);
        await AgentAccounts.getInstance().load();
    }

    // Try again: the same sign-in from the start, in a new terminal.
    async retry(id: string): Promise<void> {
        const sheet = this.sheet(id);
        if (sheet == null) {
            return;
        }
        const account =
            AgentAccounts.getInstance()
                .list()
                .accounts.find((a) => a.id === id) ?? sheet.account;
        const workspaceId = sheet.workspaceId;
        await this.discard(sheet);
        this.live.delete(id);
        this.clearRun(id);
        await this.start(account, { workspaceId });
    }

    private async discard(sheet: SignInSheet): Promise<void> {
        if (sheet == null) {
            return;
        }
        this.releaseTimer(sheet.accountId);
        await this.removeBlocks(sheet.terminalId, sheet.paneId);
        this.dropSheet(sheet.accountId);
    }

    private async removeBlocks(...blockIds: string[]): Promise<void> {
        for (const blockId of blockIds) {
            if (!blockId) {
                continue;
            }
            forgetSheetPane(blockId);
            await ObjectService.DeleteBlock(blockId).catch((e) =>
                console.log("agent account sign-in: close failed", e)
            );
        }
    }

    private async tellStopped(id: string): Promise<void> {
        await callAccounts(AccountSignInCancelCommand, { id }).catch((e) =>
            console.log("agent account sign-in: stop not told", e)
        );
    }

    // Whether a block belongs to a sign-in of this window: one that is starting, or one whose sheet is up.
    private holds(blockId: string): boolean {
        if (this.starting.has(blockId)) {
            return true;
        }
        return Object.values(globalStore.get(this.sheetsAtom)).some(
            (sheet) => sheet.terminalId === blockId || sheet.paneId === blockId
        );
    }

    // Hidden blocks of a sign-in that no window follows any more (the window was reloaded while it ran): the terminal keeps
    // running behind nothing. They are closed, and wavesrv is told those accounts no longer sign in. `except` is the account
    // that starts and takes its own old blocks away; the blocks of any other account that is signing in here are left alone,
    // and so are the ones of a sign-in that is starting (the terminal exists a moment before the window knows its id).
    // What a sign-in holds is asked again for each block, never copied before the reads: another sign-in may create its
    // two blocks while the tab and the blocks are being read.
    async sweep(except?: string): Promise<void> {
        const tabId = globalStore.get(atoms.staticTabId);
        if (!tabId) {
            return;
        }
        const tab = (await ObjectService.GetObject(makeORef("tab", tabId)).catch((): WaveObj => null)) as Tab;
        const accounts = new Set<string>();
        for (const blockId of tab?.blockids ?? []) {
            if (this.holds(blockId)) {
                continue;
            }
            const block = (await ObjectService.GetObject(makeORef("block", blockId)).catch(
                (): WaveObj => null
            )) as Block;
            const meta = block?.meta as Record<string, any>;
            if (meta == null || !isHiddenMeta(block.meta)) {
                continue;
            }
            const owner = meta[SignInAccountMetaKey];
            if (typeof owner === "string" && owner !== "") {
                if (owner !== except && isSignInActive(this.run(owner))) {
                    continue;
                }
                accounts.add(owner);
            } else if (!isSignInSheetPane(meta) || this.holds(meta[BrowserSignInSheetMetaKey])) {
                continue;
            }
            await this.removeBlocks(blockId);
        }
        let told = false;
        for (const owner of accounts) {
            if (owner !== except && !isSignInActive(this.run(owner))) {
                await this.tellStopped(owner);
                told = true;
            }
        }
        if (told) {
            await AgentAccounts.getInstance().load();
        }
    }

    // ---- the device code -----------------------------------------------------------------------------------------------

    // An agent that signs in with a device code prints it in its terminal: the last lines are read until the run ends.
    private watchCode(id: string) {
        const sheet = this.sheet(id);
        const live = this.live.get(id);
        if (live == null || sheet?.procedure?.opens !== "device") {
            return;
        }
        live.stopCode = TabActivity.getInstance().every(
            whileShown(CodePollMs),
            () => this.readCode(id),
            "account-signin-code"
        );
    }

    readCode(id: string) {
        const sheet = this.sheet(id);
        if (sheet == null) {
            return;
        }
        const found = deviceCodeOf(terminalLines(sheet.terminalId, CodeLinesRead));
        if (found?.code === sheet.code?.code && found?.url === sheet.code?.url) {
            return;
        }
        if (found != null) {
            this.patchSheet(id, { code: found });
        }
    }

    private releaseTimer(id: string) {
        const live = this.live.get(id);
        if (live?.stopCode != null) {
            live.stopCode();
            live.stopCode = null;
        }
    }

    private releaseAll() {
        for (const id of this.live.keys()) {
            this.releaseTimer(id);
        }
        this.live.clear();
    }
}

// The last lines of a terminal block the window shows, a wrapped line joined to its start. Empty when the terminal is not
// mounted (the sheet is put away): the agent's code is read again when it comes back.
export function terminalLines(blockId: string, count: number): string[] {
    const model = getBlockComponentModel(blockId)?.viewModel as any;
    const buffer = model?.termRef?.current?.terminal?.buffer?.active;
    if (buffer == null) {
        return [];
    }
    const lines: string[] = [];
    for (let i = Math.max(0, buffer.length - count); i < buffer.length; i++) {
        const line = buffer.getLine(i);
        const text: string = line?.translateToString(true) ?? "";
        if (line?.isWrapped && lines.length > 0) {
            lines[lines.length - 1] += text;
        } else {
            lines.push(text);
        }
    }
    return lines;
}
