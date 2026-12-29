// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The AI accounts block of Settings › Agents (FR-ACCT-001, FR-ACCT-002, #2688): one group per agent that can have accounts
// (Claude Code, Codex, Kimi Code), each with its accounts as rows: the name and its folder, whether it is signed in, where
// it is used, and its actions (Sign in, and a menu to rename or remove it). With a single account, the agent's line
// carries the one discreet way in to a second one: the only entry to the multi-account screens, which stay as they were
// until an agent has two accounts. The block replaces the raw JSON row of the setting; Advanced still shows the list.

import { ContextMenuModel } from "@/app/store/contextmenu";
import { globalStore } from "@/app/store/jotaiStore";
import { WorkspaceService } from "@/app/store/services";
import { fireAndForget } from "@/util/util";
import { useAtomValue } from "jotai";
import { Ellipsis, LogIn, Plus, ShieldCheck } from "lucide-react";
import { Fragment, useEffect, useRef, useState } from "react";
import { DialogFrame } from "../dialog-frame";
import { useT, useTCount } from "../i18n/i18n";
import { serverErrorText } from "../i18n/server-text";
import { anchoredMenuEvent, buttonMenuAnchor } from "../menu/menu-anchor";
import { AccountTag } from "../suite/account-tag";
import { MoltenButton } from "../suite/button";
import { SelectField, TextField } from "../suite/fields";
import { GroupHeader } from "../suite/group-header";
import { Callout, Tag } from "../suite/labels";
import { BlockRows, SectionBlock } from "../suite/suite";
import { suiteIcon } from "../suite/suite-icons";
import { workspaceShownName } from "../workspace-default-name";
import { AccountIdentityEditor } from "./agent-accounts-identity";
import {
    AccountAgent,
    accountBindingsText,
    accountFolder,
    AccountGroup,
    accountGroups,
    AccountInfo,
    accountIsUnused,
    accountNeedsSignIn,
    accountProblemKey,
    accountProblemTitleKey,
    AccountsList,
    accountsOf,
    accountStateKey,
    accountUseText,
    agentShortName,
    ReplaceInherit,
    shortFolder,
} from "./agent-accounts-model";
import { AccountSignIn } from "./agent-accounts-signin";
import { AgentAccounts, useAgentAccounts } from "./agent-accounts-store";
import { AccountStateMark, InlineAddAccount } from "./agent-accounts-ui";
import "./agent-accounts.css";
import { BlockScopeTag } from "./settings-scope";

type RowActions = {
    signIn: (account: AccountInfo) => void;
    rename: (account: AccountInfo) => void;
    identity: (account: AccountInfo) => void;
    remove: (account: AccountInfo) => void;
};

// "Colour and label…" follows "Rename…": both change how the account is named. It is offered where the account has a tag,
// which is once its agent has two accounts (FR-ACCT-015).
export function rowMenuItems(
    account: AccountInfo,
    t: ReturnType<typeof useT>,
    actions: RowActions,
    tagged: boolean
): ContextMenuItem[] {
    return [
        { label: t("accounts.row.rename"), icon: "pen", click: () => actions.rename(account) },
        ...(tagged
            ? [{ label: t("accounts.row.identity"), icon: "palette", click: () => actions.identity(account) }]
            : []),
        {
            label: t("accounts.signIn.again"),
            icon: "right-to-bracket",
            enabled: account.state !== "checking",
            click: () => actions.signIn(account),
        },
        { type: "separator" },
        { label: t("accounts.row.remove"), icon: "trash", destructive: true, click: () => actions.remove(account) },
    ];
}

function RenameField({
    account,
    onDone,
    onFailed,
}: {
    account: AccountInfo;
    onDone: () => void;
    onFailed: (text: string) => void;
}) {
    const t = useT();
    const [name, setName] = useState(account.name);
    const save = () => {
        const next = name.trim();
        if (next === "" || next === account.name) {
            onDone();
            return;
        }
        fireAndForget(async () => {
            try {
                await AgentAccounts.getInstance().rename(account.id, next);
                onDone();
            } catch (e) {
                onFailed(serverErrorText(e));
            }
        });
    };
    return (
        <TextField
            fill="sunk"
            value={name}
            maxLength={24}
            autoFocus
            aria-label={t("accounts.rename.label", { name: account.name })}
            className="w-44"
            data-testid="account-rename"
            onChange={(e) => setName(e.target.value)}
            onFocus={(e) => e.currentTarget.select()}
            onBlur={onDone}
            onKeyDown={(e) => {
                if (e.key === "Enter") {
                    e.preventDefault();
                    save();
                } else if (e.key === "Escape") {
                    e.preventDefault();
                    e.stopPropagation();
                    onDone();
                }
            }}
        />
    );
}

// What the account's sign-in says: the run that opened from here wins over the list, which catches up a read later.
function effectiveState(account: AccountInfo, active: boolean): AccountInfo {
    return active ? { ...account, state: "checking" } : account;
}

// "Use in a workspace…" (#2904), the next step offered by the row that has just been signed in: a menu of the workspaces, the
// one chosen takes the account as its default for this agent.
function useInWorkspaceMenu(
    account: AccountInfo,
    t: ReturnType<typeof useT>,
    onFailed: (text: string) => void
): (e: React.MouseEvent<HTMLButtonElement>) => void {
    return (e) => {
        const anchored = anchoredMenuEvent(e, buttonMenuAnchor(e.currentTarget));
        fireAndForget(async () => {
            const entries = (await WorkspaceService.ListWorkspaces()) ?? [];
            const spaces = await Promise.all(
                entries.map((entry) => WorkspaceService.GetWorkspace(entry.workspaceid).catch((): Workspace => null))
            );
            const items: ContextMenuItem[] = spaces
                .filter((ws) => ws != null)
                .map((ws) => ({
                    label: workspaceShownName(ws.name ?? "", t),
                    click: () =>
                        fireAndForget(async () => {
                            try {
                                await AgentAccounts.getInstance().bindWorkspace(ws.oid, account.agent, account.id);
                            } catch (err) {
                                onFailed(serverErrorText(err));
                            }
                        }),
                }));
            if (items.length > 0) {
                ContextMenuModel.getInstance().showContextMenu(items, anchored);
            }
        });
    };
}

function AccountRow({
    list,
    account,
    group,
    renaming,
    onRenameDone,
    onAddSecond,
    actions,
}: {
    list: AccountsList;
    account: AccountInfo;
    group: AccountGroup;
    renaming: boolean;
    onRenameDone: () => void;
    onAddSecond: () => void;
    actions: RowActions;
}) {
    const t = useT();
    const tc = useTCount();
    const signIn = AccountSignIn.getInstance();
    const runs = useAtomValue(signIn.runsAtom);
    const sheets = useAtomValue(signIn.sheetsAtom);
    const focusedId = useAtomValue(signIn.focusAtom);
    const run = runs[account.id];
    const sheet = sheets[account.id];
    const active = run?.state === "opening" || run?.state === "running";
    const shown = effectiveState(account, active);
    const [error, setError] = useState<string>(null);
    const [focusing, setFocusing] = useState(false);
    const rowRef = useRef<HTMLDivElement>(null);
    // The sign-in of this row ended well: the row is the one in focus, and offers the next step.
    useEffect(() => {
        if (focusedId !== account.id) {
            return;
        }
        globalStore.set(signIn.focusAtom, null);
        setFocusing(true);
        rowRef.current?.focus();
    }, [focusedId, account.id, signIn]);
    const needsSignIn = accountNeedsSignIn(shown);
    const folder = accountFolder(list, account);
    const only = group.accounts.length === 1;
    const unused = accountIsUnused(account);
    const docked = active && sheet != null && sheet.shown && sheet.placement === "docked";
    const away = active && sheet != null && !sheet.shown;
    const useIn = useInWorkspaceMenu(account, t, setError);
    return (
        <div
            ref={rowRef}
            className="mt-acct-row"
            data-testid="account-row"
            data-account={account.id}
            data-state={shown.state}
            data-signing={active ? "" : undefined}
            data-focus={focusing ? "" : undefined}
            tabIndex={-1}
            onBlur={(e) => {
                if (!e.currentTarget.contains(e.relatedTarget as Node)) {
                    setFocusing(false);
                }
            }}
        >
            <div className="mt-acct-name">
                <div className="mt-acct-title">
                    {group.multi ? (
                        <AccountTag
                            color={account.color}
                            label={account.label}
                            icon={account.icon}
                            size="md"
                            aria-label={t("accounts.tag.label", { name: account.name })}
                        />
                    ) : null}
                    {renaming ? (
                        <RenameField account={account} onDone={onRenameDone} onFailed={setError} />
                    ) : (
                        <span className="truncate">{account.name}</span>
                    )}
                    {account.problem ? (
                        <Tag tone="warning" data-tip={t(accountProblemTitleKey(account.problem))}>
                            {t(accountProblemKey(account.problem))}
                        </Tag>
                    ) : null}
                </div>
                <div className="mt-acct-path" data-tip={folder}>
                    {folder}
                    {account.defaultfolder ? <span> · {t("accounts.hint.usual")}</span> : null}
                </div>
                {error || run?.state === "failed" ? (
                    <div className="mt-acct-flag text-12 text-danger" role="alert">
                        {error ?? t("accounts.signIn.failed", { error: run.error })}
                    </div>
                ) : null}
            </div>
            <span className="mt-acct-state">
                <AccountStateMark account={shown} />
                {docked ? t("accounts.state.checkingDocked") : t(accountStateKey(shown))}
            </span>
            <span className="mt-acct-where" data-none={!account.defaultfolder && unused ? "" : undefined}>
                {only ? (
                    <MoltenButton variant="link" type="button" onClick={onAddSecond} data-testid="account-add-second">
                        {t("accounts.add.second")}
                    </MoltenButton>
                ) : (
                    accountUseText(account, t, tc)
                )}
            </span>
            <span className="mt-acct-acts">
                {away ? (
                    <MoltenButton
                        variant="secondary"
                        size="sm"
                        type="button"
                        data-testid="account-show-signin"
                        onClick={() => signIn.show(account.id)}
                    >
                        {t("accounts.signIn.show")}
                    </MoltenButton>
                ) : null}
                {focusing && !active && account.state === "signedin" ? (
                    <MoltenButton
                        variant="secondary"
                        size="sm"
                        type="button"
                        data-testid="account-use-workspace"
                        onClick={useIn}
                    >
                        {t("accounts.signIn.useIn")}
                    </MoltenButton>
                ) : null}
                {needsSignIn ? (
                    <MoltenButton
                        variant="secondary"
                        size="sm"
                        type="button"
                        className="inline-flex items-center gap-1.5"
                        onClick={() => actions.signIn(account)}
                    >
                        <LogIn className="h-3.5 w-3.5" aria-hidden />
                        {t("accounts.signIn.action")}
                    </MoltenButton>
                ) : null}
                <MoltenButton
                    variant="icon"
                    type="button"
                    aria-label={t("accounts.row.more", { name: account.name })}
                    data-tip={t("accounts.row.more", { name: account.name })}
                    onClick={(e) =>
                        ContextMenuModel.getInstance().showContextMenu(
                            rowMenuItems(shown, t, actions, group.multi),
                            anchoredMenuEvent(e, buttonMenuAnchor(e.currentTarget))
                        )
                    }
                >
                    <Ellipsis className="h-3.5 w-3.5" aria-hidden />
                </MoltenButton>
            </span>
        </div>
    );
}

// An agent with no account yet: its usual folder, which is the one account it has, unnamed until a second one is added.
function UsualFolderRow({
    list,
    agent,
    onAddSecond,
}: {
    list: AccountsList;
    agent: AccountAgent;
    onAddSecond: () => void;
}) {
    const t = useT();
    return (
        <div className="mt-acct-row" data-testid="account-row-usual" data-agent={agent.id}>
            <div className="mt-acct-name">
                <div className="mt-acct-title">
                    <span className="truncate">{t("accounts.usualFolder")}</span>
                </div>
                <div className="mt-acct-path" data-tip={shortFolder(list, agent.defaultfolder)}>
                    {shortFolder(list, agent.defaultfolder)}
                </div>
            </div>
            <span className="mt-acct-state" />
            <span className="mt-acct-where">
                <MoltenButton variant="link" type="button" onClick={onAddSecond} data-testid="account-add-second">
                    {t("accounts.add.second")}
                </MoltenButton>
            </span>
            <span className="mt-acct-acts" />
        </div>
    );
}

function RemoveAccountDialog({
    list,
    account,
    onClose,
}: {
    list: AccountsList;
    account: AccountInfo;
    onClose: () => void;
}) {
    const t = useT();
    const tc = useTCount();
    const [replacement, setReplacement] = useState(ReplaceInherit);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string>(null);
    const bindings = accountBindingsText(account, t, tc);
    const others = accountsOf(list, account.agent).filter((a) => a.id !== account.id);
    const remove = () => {
        if (busy) {
            return;
        }
        setBusy(true);
        fireAndForget(async () => {
            try {
                await AgentAccounts.getInstance().remove(account.id, bindings ? replacement : undefined);
                onClose();
            } catch (e) {
                setError(serverErrorText(e));
                setBusy(false);
            }
        });
    };
    return (
        <DialogFrame
            role="account-remove"
            title={t("accounts.remove.title", { name: account.name })}
            onEscape={onClose}
            onBackdrop={onClose}
            buttons={
                <>
                    <MoltenButton variant="secondary" type="button" className="rounded-4" autoFocus onClick={onClose}>
                        {t("common.cancel")}
                    </MoltenButton>
                    <MoltenButton
                        variant="destructive"
                        type="button"
                        className="rounded-4"
                        disabled={busy}
                        data-testid="account-remove-confirm"
                        onClick={remove}
                    >
                        {t("accounts.remove.confirm")}
                    </MoltenButton>
                </>
            }
        >
            <p className="m-0">
                {t("accounts.remove.folderStays", {
                    folder: accountFolder(list, account),
                    agent: account.agentname,
                })}
            </p>
            {bindings ? (
                <div className="flex flex-col gap-1.5">
                    <span>{t("accounts.remove.inUse", { name: account.name, uses: bindings })}</span>
                    <SelectField
                        fill="sunk"
                        value={replacement}
                        className="w-full"
                        data-testid="account-remove-replacement"
                        onChange={(e) => setReplacement(e.target.value)}
                    >
                        <option value={ReplaceInherit}>{t("accounts.remove.inherit")}</option>
                        {others.map((a) => (
                            <option key={a.id} value={a.id}>
                                {a.name}
                            </option>
                        ))}
                    </SelectField>
                </div>
            ) : null}
            {error ? (
                <Callout tone="danger" compact role="alert">
                    {error}
                </Callout>
            ) : null}
        </DialogFrame>
    );
}

// What the list says is wrong with the accounts as a whole: what could not be read, an entry that is not used, and a
// credential in the environment that outranks a folder's sign-in. Each is a banner, never a refusal.
function AccountWarnings({ list }: { list: AccountsList }) {
    const t = useT();
    const ignored = list.ignored ?? [];
    const vars = list.credentialvars ?? [];
    return (
        <>
            {list.unreadable ? (
                <div className="mt-acct-warn">
                    <Callout tone="danger" compact role="alert" data-testid="accounts-unreadable">
                        {t("accounts.warn.unreadable")}
                    </Callout>
                </div>
            ) : null}
            {ignored.length > 0 ? (
                <div className="mt-acct-warn">
                    <Callout tone="warning" compact plain data-testid="accounts-ignored">
                        <div>{t("accounts.warn.ignored")}</div>
                        <ul className="m-0 list-none p-0">
                            {ignored.map((entry) => (
                                <li key={`${entry.index}:${entry.id ?? ""}`}>
                                    {t("accounts.warn.ignoredItem", {
                                        name: entry.name || entry.id || "?",
                                        agent: entry.agent ?? "",
                                        reason: t(`accounts.ignored.${entry.code}`),
                                    })}
                                </li>
                            ))}
                        </ul>
                    </Callout>
                </div>
            ) : null}
            {vars.length > 0 ? (
                <div className="mt-acct-warn">
                    <Callout tone="warning" compact plain data-testid="accounts-credential-vars">
                        {t("accounts.warn.credentialVars", { names: vars.join(", ") })}
                    </Callout>
                </div>
            ) : null}
        </>
    );
}

export function AgentAccountsCard({ glow, id }: { glow?: boolean; id?: string }) {
    const t = useT();
    const list = useAgentAccounts({ refresh: true });
    const groups = accountGroups(list);
    const [adding, setAdding] = useState<string>(null);
    const [renaming, setRenaming] = useState<string>(null);
    const [editing, setEditing] = useState<string>(null);
    const [removing, setRemoving] = useState<AccountInfo>(null);
    const actions: RowActions = {
        signIn: (account) => fireAndForget(() => AccountSignIn.getInstance().start(account)),
        rename: (account) => setRenaming(account.id),
        identity: (account) => setEditing(account.id),
        remove: (account) => setRemoving(account),
    };
    return (
        <>
            <SectionBlock
                id={id}
                title={t("accounts.title")}
                count={<BlockScopeTag scope="app" />}
                icon={suiteIcon("accounts")}
                glow={glow}
                data-block="accounts"
                className="min-w-0"
            >
                <BlockRows className="mt-acct-rows">
                    <p className="mt-acct-lead m-0">{t("accounts.lead")}</p>
                    <AccountWarnings list={list} />
                    {groups.map((group) => (
                        <Fragment key={group.agent.id}>
                            <div className="mt-acct-head" data-testid="account-group" data-agent={group.agent.id}>
                                <GroupHeader
                                    form="label"
                                    title={
                                        <>
                                            <span className="df-group-title">{group.agent.name}</span>
                                            <Tag>{group.agent.var}</Tag>
                                        </>
                                    }
                                    actions={
                                        group.multi ? (
                                            <MoltenButton
                                                variant="link"
                                                type="button"
                                                className="mt-acct-head-end inline-flex items-center gap-1.5"
                                                data-testid="account-add-more"
                                                onClick={() => setAdding(group.agent.id)}
                                            >
                                                <Plus className="h-3 w-3" aria-hidden />
                                                {t("accounts.add.menu", { agent: agentShortName(group.agent.name) })}
                                            </MoltenButton>
                                        ) : null
                                    }
                                />
                            </div>
                            {group.accounts.length === 0 ? (
                                <UsualFolderRow
                                    list={list}
                                    agent={group.agent}
                                    onAddSecond={() => setAdding(group.agent.id)}
                                />
                            ) : (
                                group.accounts.map((account) => (
                                    <Fragment key={account.id}>
                                        <AccountRow
                                            list={list}
                                            account={account}
                                            group={group}
                                            renaming={renaming === account.id}
                                            onRenameDone={() => setRenaming(null)}
                                            onAddSecond={() => setAdding(group.agent.id)}
                                            actions={actions}
                                        />
                                        {editing === account.id && group.multi ? (
                                            <AccountIdentityEditor
                                                list={list}
                                                account={account}
                                                onDone={() => setEditing(null)}
                                            />
                                        ) : null}
                                    </Fragment>
                                ))
                            )}
                            {adding === group.agent.id ? (
                                <div className="px-6 py-3">
                                    <InlineAddAccount
                                        agent={group.agent}
                                        list={list}
                                        onDone={() => setAdding(null)}
                                        onCancel={() => setAdding(null)}
                                    />
                                </div>
                            ) : null}
                        </Fragment>
                    ))}
                    <div className="mt-acct-foot">
                        <ShieldCheck aria-hidden />
                        <span>{t("accounts.footer")}</span>
                    </div>
                </BlockRows>
            </SectionBlock>
            {removing != null ? (
                <RemoveAccountDialog list={list} account={removing} onClose={() => setRemoving(null)} />
            ) : null}
        </>
    );
}
