// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The account on the agent's card in the side panel (FR-ACCT-015, #2906): the tag after the agent's first name, the row
// "Account" of the unfolded card, the state line that says when the agent is not on its workspace's account, and the way
// out, "Reopen on ...". They are drawn only while an agent has two accounts, so the card reaches them through
// settings/agent-accounts-lazy.tsx and the startup JavaScript does not carry them.

import { RotateCcw } from "lucide-react";
import type { AgentStateInfo } from "../agent-state-model";
import { useT } from "../i18n/i18n";
import { reopenOnAccount } from "../settings/agent-accounts-actions";
import { accountTagProps } from "../settings/agent-accounts-model";
import { useScopedAccount } from "../settings/agent-accounts-view";
import { AccountNamed, AccountOffMark, AccountTag } from "../suite/account-tag";
import { MoltenButton } from "../suite/button";

// Where the account of the agent goes, read from the scope the card sits in (AgentAccountScope, which reads nothing while no
// agent has two accounts): the tag after its first name on the head ("tag", with the warning mark when the agent is not on
// its workspace's account), and its own row, "Account", among the facts of the unfolded card ("row"). An agent with fewer
// than two accounts has neither.
export function AgentAccountSlot({ place, name }: { place: "tag" | "row"; name: string }) {
    const t = useT();
    const view = useScopedAccount();
    if (view == null) {
        return null;
    }
    if (place === "row") {
        return (
            <dl className="mt-sb-acard-facts" data-testid="sidebar-agent-account">
                <dt>{t("accounts.card.account")}</dt>
                <dd>
                    {view.account ? <AccountNamed name={view.name} {...accountTagProps(view.account, t)} /> : view.name}
                </dd>
            </dl>
        );
    }
    return (
        <>
            {view.account ? (
                <AccountTag
                    {...accountTagProps(view.account, t)}
                    data-tip={t("accounts.card.tip", { name, agent: view.agentName, account: view.name })}
                    data-testid="sidebar-agent-account-tag"
                />
            ) : null}
            {view.framed ? <AccountOffMark aria-label={t("accounts.tag.off")} /> : null}
        </>
    );
}

// The card's state line (AC-7): the sentence of what the agent does, and, when the agent runs on another account than its
// workspace names, the words that say so, in the warning tone.
export function AgentStateLine({ sentence }: { sentence: string }) {
    const t = useT();
    const view = useScopedAccount();
    const off = view?.framed === true;
    return (
        <span className="mt-sb-acard-ss mt-sb-agent-ss" data-tone={off ? "warning" : undefined}>
            {off ? t("accounts.card.on", { name: view.name, space: view.spaceName }) : sentence}
        </span>
    );
}

// "Reopen on Personal", in the unfolded card's actions: the one way out of a mismatch, never done unasked.
export function AgentReopenLink({ info }: { info: AgentStateInfo }) {
    const t = useT();
    const view = useScopedAccount();
    if (view?.framed !== true) {
        return null;
    }
    return (
        <MoltenButton
            variant="link"
            size="md"
            className="inline-flex items-center gap-1"
            data-testid="sidebar-agent-reopen"
            onClick={() =>
                reopenOnAccount(
                    info.blockid,
                    { id: view.agent, name: view.agentName },
                    { id: view.spaceAccountId, name: view.spaceName }
                )
            }
        >
            <RotateCcw className="h-3 w-3" aria-hidden="true" />
            {t("accounts.mismatch.reopen", { name: view.spaceName })}
        </MoltenButton>
    );
}
