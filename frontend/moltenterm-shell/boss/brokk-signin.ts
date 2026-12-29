// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// "Sign in again" of Brokk (FR-BOSS-018): his agent must be signed in again, and the developer's own click opens the sign-in
// that already exists, on the account his agent runs on, never another. From the note of the message that was refused, or
// from his menu without waiting for a failure. wavesrv names the agent and the account (SignInTarget): an account of the
// developer's goes through the accounts' sign-in (FR-ACCT-002), the agent's usual folder, where no account is set up, through
// the card's (FR-ONB-007). MoltenTerm never sees the credential: only whether the sign-in was confirmed.
//
// It is part of the bubble's up-front JavaScript, so the sign-ins load the first time one is asked.

import { globalStore } from "@/app/store/jotaiStore";
import { fireAndForget } from "@/util/util";
import type { BrokkSession, SignInTargetWire } from "./brokk-session";
import { resendsAfterSignIn, type TalkState } from "./brokk-talk-model";

// must match AccountUsual of pkg/molten/brokksession/signedout.go and AccountDefault of the accounts
export const UsualAccount = "default";

// signedin: confirmed. notsignedin: cancelled, failed or not finished. settings: the account cannot be told, or no agent can
// start, so Settings opens where the agent and its accounts are, and nothing is guessed.
export type SignInOutcome = "signedin" | "notsignedin" | "settings";

type SignInRoute = "account" | "usual" | "settings";

// Which of the two sign-ins serves the target: an account of the list (the accounts' sign-in), the agent's usual folder with
// no account that names it (the card's), or none that can be told.
export function signInRouteOf(target: SignInTargetWire, accountFound: boolean): SignInRoute {
    if (target?.agent == null || target.agent === "" || target.account == null || target.account === "") {
        return "settings";
    }
    if (accountFound) {
        return "account";
    }
    return target.account === UsualAccount && (target.profile ?? "") !== "" ? "usual" : "settings";
}

let running: Promise<SignInOutcome> = null;

// One sign-in at a time: a second click while one is open joins it, and opens none.
export function signInAgain(session: BrokkSession): Promise<SignInOutcome> {
    if (running != null) {
        return running;
    }
    running = ask(session).finally(() => {
        running = null;
    });
    return running;
}

async function ask(session: BrokkSession): Promise<SignInOutcome> {
    const target = await session.signInTarget();
    const outcome = await signInOn(target);
    if (outcome === "signedin" && (await session.signedIn())) {
        tell();
    }
    return outcome;
}

async function signInOn(target: SignInTargetWire): Promise<SignInOutcome> {
    const { AgentAccounts } = await import("../settings/agent-accounts-store");
    const { accountById } = await import("../settings/agent-accounts-model");
    const accounts = AgentAccounts.getInstance();
    await accounts.ensureLoaded();
    const account = target?.agent && target.account ? accountById(accounts.list(), target.agent, target.account) : null;
    const route = signInRouteOf(target, account != null);
    if (route === "account") {
        const { AccountSignIn } = await import("../settings/agent-accounts-signin");
        const signIn = AccountSignIn.getInstance();
        await signIn.start(account);
        return signIn.run(account.id)?.state === "signedin" ? "signedin" : "notsignedin";
    }
    if (route === "usual") {
        return await signInUsualFolder(target);
    }
    const { openSettingsSection } = await import("../settings/settings-open");
    fireAndForget(() => openSettingsSection("agents"));
    return "settings";
}

async function signInUsualFolder(target: SignInTargetWire): Promise<SignInOutcome> {
    const { listOnboardingAgents } = await import("../../moltenterm-onboarding/onboarding-client");
    const { AgentSignInModel } = await import("../../moltenterm-onboarding/onboarding-signin");
    const list = await listOnboardingAgents();
    const card = list?.agents?.find((a) => a.id === target.profile);
    if (card == null) {
        const { openSettingsSection } = await import("../settings/settings-open");
        fireAndForget(() => openSettingsSection("agents"));
        return "settings";
    }
    const model = AgentSignInModel.getInstance();
    await model.start({ id: card.id, name: card.name, signIn: card.signin }, { onList: () => {} });
    return globalStore.get(model.runsAtom)[card.id]?.state === "signedin" ? "signedin" : "notsignedin";
}

// ---- what follows a confirmed sign-in ---------------------------------------------------------------------------------

type Listener = () => void;

const listeners = new Set<Listener>();

// A window listens for a sign-in that was confirmed, whoever asked for it (the note, the menu): it sends the message that
// was refused once (takeResend).
export function onSignedInAgain(listener: Listener): () => void {
    listeners.add(listener);
    return () => {
        listeners.delete(listener);
    };
}

function tell(): void {
    for (const listener of [...listeners]) {
        listener();
    }
}

// The message the last send gave, kept for the sign-in that may follow its refusal.
let lastSent = "";

export function rememberSent(text: string): void {
    lastSent = text;
}

// The message to send once after a confirmed sign-in, "" for none. The memory is used up either way: a sign-in made later
// never sends an old message.
export function takeResend(field: string, state: TalkState): string {
    const message = lastSent;
    lastSent = "";
    return resendsAfterSignIn(message, field, state) ? message.trim() : "";
}
