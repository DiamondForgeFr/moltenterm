// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Sign in on an agent account (FR-ACCT-002, #2688), as the agent's card does for its default folder (#1723): a terminal
// panel in the current workspace runs the agent's own sign-in with the account's folder in its environment, the command
// being the one wavesrv builds from its catalog by the account's id. Nothing runs before the click. While the terminal runs
// MoltenTerm asks wavesrv again whether the sign-in happened (an agent with no status command is checked by its credentials
// file, which appears before its terminal ends), and when the command ends wavesrv confirms it from the exit code and the
// agent's status command and records it. A confirmed sign-in closes the terminal; an error leaves it open on its last words.
// MoltenTerm never sees the credential.

import { createBlock } from "@/app/store/global";
import { globalStore } from "@/app/store/jotaiStore";
import { BlockService, ObjectService } from "@/app/store/services";
import { makeORef } from "@/app/store/wos";
import { atom, PrimitiveAtom } from "jotai";
import {
    isSignInActive,
    signInEnded,
    signInOutcome,
    type SignInRun,
} from "../../moltenterm-onboarding/onboarding-signin-model";
import { t } from "../i18n/i18n";
import { serverErrorText } from "../i18n/server-text";
import {
    accountFolder,
    AccountInfo,
    AccountSignInCommand,
    AccountSignInDone,
    AccountSignInDoneCommand,
    agentShortName,
} from "./agent-accounts-model";
import { AgentAccounts, callAccounts } from "./agent-accounts-store";

const SignInPollMs = 2000;
// Only bounds a sign-in left open: the terminal stays, and the row says Sign in again.
const SignInFollowLimitMs = 30 * 60 * 1000;

export type SignInOptions = {
    // A workspace that takes the account once it is signed in (the add form of the workspace sheet).
    workspaceId?: string;
};

export class AccountSignIn {
    private static instance: AccountSignIn = null;

    runsAtom = atom({}) as PrimitiveAtom<Record<string, SignInRun>>;

    private constructor() {}

    static getInstance(): AccountSignIn {
        if (AccountSignIn.instance == null) {
            AccountSignIn.instance = new AccountSignIn();
        }
        return AccountSignIn.instance;
    }

    static resetInstance(): void {
        AccountSignIn.instance = null;
    }

    setRun(id: string, run: SignInRun) {
        globalStore.set(this.runsAtom, { ...globalStore.get(this.runsAtom), [id]: run });
    }

    run(id: string): SignInRun {
        return globalStore.get(this.runsAtom)[id];
    }

    async start(account: AccountInfo, opts: SignInOptions = {}): Promise<void> {
        if (isSignInActive(this.run(account.id))) {
            return;
        }
        this.setRun(account.id, { state: "opening" });
        // The folder is said with a tilde, which only the list knows how to write.
        await AgentAccounts.getInstance().ensureLoaded();
        const list = AgentAccounts.getInstance().list();
        const agent = agentShortName(account.agentname);
        const folder = accountFolder(list, account);
        let blockId: string;
        try {
            const note = t("accounts.signIn.note", { agent, name: account.name, folder });
            const result = await callAccounts(AccountSignInCommand, { id: account.id, note });
            blockId = await createBlock({
                meta: {
                    ...(result?.meta ?? {}),
                    "frame:title": t("accounts.signIn.title", { agent, name: account.name }),
                    "frame:text": folder,
                } as MetaType,
            });
        } catch (e) {
            this.setRun(account.id, { state: "failed", error: serverErrorText(e) });
            await AgentAccounts.getInstance().load();
            return;
        }
        this.setRun(account.id, { state: "running", blockId });
        await AgentAccounts.getInstance().load();
        await this.follow(account.id, blockId, opts.workspaceId);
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

    // Follows the terminal until its command ends. A sign-in seen meanwhile updates the lists at once, but the terminal is
    // never closed while its command runs: it may still be writing the sign-in.
    async follow(id: string, blockId: string, workspaceId?: string): Promise<void> {
        const deadline = Date.now() + SignInFollowLimitMs;
        let seenRunning = false;
        let announced = false;
        while (Date.now() < deadline) {
            await new Promise((resolve) => setTimeout(resolve, SignInPollMs));
            const [status, block] = await Promise.all([
                BlockService.GetControllerStatus(blockId).catch((): BlockControllerRuntimeStatus => null),
                ObjectService.GetObject(makeORef("block", blockId)).catch((): WaveObj => null),
            ]);
            const procStatus = status?.shellprocstatus ?? null;
            seenRunning = seenRunning || procStatus === "running";
            const blockGone = block == null;
            if (signInEnded(seenRunning, procStatus, blockGone)) {
                await this.finish(id, blockId, blockGone, announced ? undefined : workspaceId);
                return;
            }
            if (announced) {
                continue;
            }
            const done = await this.check(id, blockId, workspaceId);
            if (done?.signedin) {
                announced = true;
                await AgentAccounts.getInstance().load();
            }
        }
        this.setRun(id, { state: "ended", blockId });
        await AgentAccounts.getInstance().load();
    }

    // The command ended: wavesrv checks the exit code (and the agent's status command) and records the sign-in; the
    // terminal closes on a confirmed one and stays open on an error.
    async finish(id: string, blockId: string, blockGone: boolean, workspaceId?: string): Promise<void> {
        const done = blockGone ? null : await this.check(id, blockId, workspaceId);
        const outcome = signInOutcome(done as any);
        if (outcome.close) {
            await ObjectService.DeleteBlock(blockId).catch((e) =>
                console.log("agent account sign-in: close failed", e)
            );
        }
        this.setRun(id, { state: outcome.state, blockId, exitCode: outcome.exitCode });
        await AgentAccounts.getInstance().load();
    }
}
