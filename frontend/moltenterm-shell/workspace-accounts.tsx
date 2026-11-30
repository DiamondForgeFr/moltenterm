// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The AI accounts block of the workspace sheet (FR-ACCT-003, #2688): once an agent has two accounts or more, one menu for
// that agent chooses the account a new terminal of this workspace starts on: "Like the context" (the account its context
// names), or one of the accounts, with "Sign in" on one that is not signed in and "Add a … account" in the menu, which
// opens the form in the block and, once the account is signed in, chooses it for the workspace. With no agent at that
// point the block is not drawn, and the sheet is as it was. The choice is saved as soon as it is made, as the rest of the
// sheet is; a terminal already open keeps the account it started on, and the callout says how many do.

import { fireAndForget } from "@/util/util";
import { useAtomValue } from "jotai";
import { useId, useState } from "react";
import { contextShownName } from "./contexts/context-model";
import { useContextOf } from "./contexts/context-store";
import { useT, useTCount } from "./i18n/i18n";
import { serverErrorText } from "./i18n/server-text";
import { accountChoiceItems } from "./settings/agent-accounts-menu";
import {
    AccountAgent,
    AccountInfo,
    AccountsList,
    accountsOf,
    keptPanesParts,
    likeContextHint,
    multiAccountAgents,
    readChoices,
    WorkspaceAccountsMetaKey,
    workspaceChoiceValue,
    workspaceChoiceView,
} from "./settings/agent-accounts-model";
import { AccountSignIn } from "./settings/agent-accounts-signin";
import { AgentAccounts, useAgentAccounts } from "./settings/agent-accounts-store";
import { AccountMenuSelect, AccountValue, InlineAddAccount } from "./settings/agent-accounts-ui";
import { BlockScopeTag } from "./settings/settings-scope";
import { Callout } from "./suite/labels";
import { DominoLoader, SectionBlock } from "./suite/suite";
import { suiteIcon } from "./suite/suite-icons";

type Kept = { agent: string; count: number; previous: string };

function AgentLine({
    ws,
    list,
    agent,
    onAdd,
    onChosen,
    onFailed,
}: {
    ws: Workspace;
    list: AccountsList;
    agent: AccountAgent;
    onAdd: () => void;
    onChosen: (kept: Kept) => void;
    onFailed: (text: string) => void;
}) {
    const t = useT();
    const labelId = useId();
    const context = useContextOf(ws);
    const runs = useAtomValue(AccountSignIn.getInstance().runsAtom);
    const own = readChoices(ws?.meta, WorkspaceAccountsMetaKey)[agent.id] ?? "";
    const view = workspaceChoiceView(
        list,
        agent.id,
        own,
        context?.accounts?.[agent.id] ?? "",
        contextShownName(context, t)
    );
    const value = workspaceChoiceValue(view, t);
    // A sign-in that runs for one of the agent's accounts says so where the choice is: the account is chosen once it ends.
    const signing = accountsOf(list, agent.id).find((a) => {
        const run = runs[a.id];
        return a.state === "checking" || run?.state === "opening" || run?.state === "running";
    });
    const choose = (next: string) =>
        fireAndForget(async () => {
            const previous = view.resolved.account?.name ?? "";
            try {
                const res = await AgentAccounts.getInstance().bindWorkspace(ws.oid, agent.id, next);
                onChosen({ agent: agent.id, count: res?.paneskept ?? 0, previous });
            } catch (e) {
                onFailed(serverErrorText(e));
            }
        });
    const signIn = (account: AccountInfo) =>
        fireAndForget(() => AccountSignIn.getInstance().start(account, { workspaceId: ws.oid }));
    return (
        <div className="flex items-center gap-3" data-testid="workspace-account-line" data-agent={agent.id}>
            <b id={labelId} className="min-w-0 flex-1 text-12 font-medium">
                {t("accounts.sheet.label", { agent: agent.name })}
            </b>
            <AccountMenuSelect
                aria-labelledby={labelId}
                className="min-w-[210px]"
                data-testid="workspace-account-select"
                items={() =>
                    accountChoiceItems({
                        list,
                        agent,
                        selected: view.selected,
                        likeHint: likeContextHint(view, t),
                        actions: { choose, signIn, add: onAdd },
                        t,
                    })
                }
            >
                {signing != null ? (
                    <>
                        <DominoLoader />
                        <span className="min-w-0 truncate">{t("accounts.state.checking")}</span>
                    </>
                ) : (
                    <AccountValue account={value.account} text={value.text} suffix={value.suffix} />
                )}
            </AccountMenuSelect>
        </div>
    );
}

export function WorkspaceAccountsPart({ ws }: { ws: Workspace }) {
    const t = useT();
    const tc = useTCount();
    const list = useAgentAccounts({ refresh: true });
    const [adding, setAdding] = useState<string>(null);
    const [kept, setKept] = useState<Kept>(null);
    const [error, setError] = useState<string>(null);
    const agents = multiAccountAgents(list);
    if (agents.length === 0) {
        return null;
    }
    const sentence = kept != null ? keptPanesParts(kept.count, kept.previous, tc) : null;
    return (
        <SectionBlock
            title={t("accounts.title")}
            count={<BlockScopeTag scope="workspace" />}
            icon={suiteIcon("accounts")}
            data-section={t("accounts.title")}
            data-block="aiaccounts"
            className="min-w-0"
        >
            <div className="flex min-w-0 flex-col gap-3.5">
                {agents.map((agent) =>
                    adding === agent.id ? (
                        <div key={agent.id} className="flex flex-col gap-3">
                            <b className="text-12 font-medium">{t("accounts.add.title", { agent: agent.name })}</b>
                            <InlineAddAccount
                                agent={agent}
                                list={list}
                                workspaceId={ws.oid}
                                onDone={() => setAdding(null)}
                                onCancel={() => setAdding(null)}
                            />
                        </div>
                    ) : (
                        <AgentLine
                            key={agent.id}
                            ws={ws}
                            list={list}
                            agent={agent}
                            onAdd={() => setAdding(agent.id)}
                            onChosen={(next) => {
                                setError(null);
                                setKept(next);
                            }}
                            onFailed={setError}
                        />
                    )
                )}
                {error ? (
                    <Callout tone="danger" compact role="alert" data-testid="workspace-account-error">
                        {error}
                    </Callout>
                ) : null}
                {adding == null ? (
                    <Callout data-testid="workspace-account-callout">
                        {t("accounts.sheet.callout")}
                        {sentence != null ? (
                            <>
                                {" "}
                                <strong className="font-medium text-primary">{sentence.lead}</strong> {sentence.rest}
                            </>
                        ) : null}
                    </Callout>
                ) : null}
            </div>
        </SectionBlock>
    );
}
