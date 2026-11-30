// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The AI accounts block of Manage contexts (FR-ACCT-014, #2688): once an agent has two accounts or more, one menu for that
// agent chooses the account the workspaces of the context use by default, the same menu as the workspace sheet's without
// "Like the context" (nothing is above a context). Like the rest of the form, a choice is kept when the form is saved. A
// workspace that names an account of its own keeps it, so the line under the menu says where to change it.

import { fireAndForget } from "@/util/util";
import { useId, useState } from "react";
import { useT } from "../i18n/i18n";
import { accountChoiceItems } from "../settings/agent-accounts-menu";
import { AccountAgent, AccountsList, contextChoiceValue, normalizeChoice } from "../settings/agent-accounts-model";
import { AccountSignIn } from "../settings/agent-accounts-signin";
import { AccountMenuSelect, AccountValue, InlineAddAccount } from "../settings/agent-accounts-ui";
import { SectionBlock } from "../suite/suite";
import { suiteIcon } from "../suite/suite-icons";
import { BlockTag } from "../settings/settings-scope";

function AgentLine({
    list,
    agent,
    value,
    onChange,
    onAdd,
}: {
    list: AccountsList;
    agent: AccountAgent;
    // What the form holds for the agent: an account id, "default", or "" for none.
    value: string;
    onChange: (value: string) => void;
    onAdd: () => void;
}) {
    const t = useT();
    const labelId = useId();
    const shown = contextChoiceValue(list, agent.id, value, t);
    const selected = normalizeChoice(list, agent.id, value);
    return (
        <div className="flex items-center gap-3" data-testid="context-account-line" data-agent={agent.id}>
            <b id={labelId} className="min-w-0 flex-1 text-12 font-medium">
                {t("accounts.context.label", { agent: agent.name })}
            </b>
            <AccountMenuSelect
                aria-labelledby={labelId}
                className="min-w-[150px]"
                data-testid="context-account-select"
                items={() =>
                    accountChoiceItems({
                        list,
                        agent,
                        selected,
                        actions: {
                            choose: onChange,
                            signIn: (account) => fireAndForget(() => AccountSignIn.getInstance().start(account)),
                            add: onAdd,
                        },
                        t,
                    })
                }
            >
                {shown.none ? (
                    <span className="df-select-note min-w-0 truncate">{shown.text}</span>
                ) : (
                    <AccountValue account={shown.account} text={shown.text} />
                )}
            </AccountMenuSelect>
        </div>
    );
}

export function ContextAccountsBlock({
    list,
    agents,
    values,
    onChange,
    className,
}: {
    list: AccountsList;
    agents: AccountAgent[];
    values: Record<string, string>;
    onChange: (agent: string, value: string) => void;
    className?: string;
}) {
    const t = useT();
    const [adding, setAdding] = useState<string>(null);
    if (agents.length === 0) {
        return null;
    }
    return (
        <SectionBlock
            title={t("accounts.title")}
            count={<BlockTag>{t("contexts.manage.scopeContext")}</BlockTag>}
            icon={suiteIcon("accounts")}
            data-block="aiaccounts"
            className={className}
        >
            <div className="flex min-w-0 flex-col gap-3">
                {agents.map((agent) =>
                    adding === agent.id ? (
                        <div key={agent.id} className="flex flex-col gap-3">
                            <b className="text-12 font-medium">{t("accounts.add.title", { agent: agent.name })}</b>
                            <InlineAddAccount
                                agent={agent}
                                list={list}
                                onDone={(account) => {
                                    onChange(agent.id, account.id);
                                    setAdding(null);
                                }}
                                onCancel={() => setAdding(null)}
                            />
                        </div>
                    ) : (
                        <AgentLine
                            key={agent.id}
                            list={list}
                            agent={agent}
                            value={values[agent.id] ?? ""}
                            onChange={(value) => onChange(agent.id, value)}
                            onAdd={() => setAdding(agent.id)}
                        />
                    )
                )}
                <p className="m-0 text-12 text-secondary">{t("accounts.context.hint")}</p>
            </div>
        </SectionBlock>
    );
}
