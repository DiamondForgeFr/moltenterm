// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The pieces every surface of the agent accounts shares (#2688): the button that opens an account menu, the form that adds
// an account (inline in a block, or in a dialog from a menu), and the two dialogs a menu can ask for, which one host shows.
// All of them are the kit's: MenuSelectField, TextField, MoltenButton, StatusDot, Callout and DialogFrame.

import { fireAndForget } from "@/util/util";
import { useAtomValue } from "jotai";
import { LogIn } from "lucide-react";
import { useId, useState } from "react";
import { DialogFrame } from "../dialog-frame";
import { useT } from "../i18n/i18n";
import { serverErrorText } from "../i18n/server-text";
import { MenuSelect } from "../menu/menu-select";
import { StateMark } from "../state-mark";
import { AccountTag } from "../suite/account-tag";
import { MoltenButton } from "../suite/button";
import { TextField } from "../suite/fields";
import { Callout } from "../suite/labels";
import { DominoLoader } from "../suite/suite";
import { chooseMoltentermPath } from "../workspace-project-store";
import { AccountsDialogs, closeAddAccount } from "./agent-accounts-actions";
import { AccountIdentityFields } from "./agent-accounts-identity";
import {
    AccountIdentity,
    addFormIdentities,
    applyIdentity,
    defaultAccountLabel,
    IdentityDraft,
    validAccountLabel,
} from "./agent-accounts-identity-model";
import {
    AccountAddRequest,
    AccountAgent,
    AccountInfo,
    accountMarkKind,
    AccountsList,
    accountsOf,
    agentOf,
    proposedFolder,
    shortFolder,
} from "./agent-accounts-model";
import { AccountSignIn } from "./agent-accounts-signin";
import { AgentAccounts, useAgentAccounts } from "./agent-accounts-store";

const MaxNameChars = 24;
const FormLabelClass = "mb-1.5 block text-12 text-secondary";

// The select's frame on a button that opens an account menu: the menu is the app's, under the button (MenuSelect, #2752).
export const AccountMenuSelect = MenuSelect;

// The mark of an account's sign-in: the heat scale's ready or hollow dot, and the domino loader while a sign-in runs
// (waiting is domino, DS-SHELL-154).
export function AccountStateMark({ account }: { account: AccountInfo }) {
    return account.state === "checking" ? <DominoLoader /> : <StateMark kind={accountMarkKind(account)} />;
}

// An account as the value of a select: its tag (FR-ACCT-015, which takes the place the sign-in's mark had; the menu rows keep
// that mark in their own column) and its name.
export function AccountValue({ account, text, suffix }: { account?: AccountInfo; text: string; suffix?: string }) {
    const t = useT();
    return (
        <>
            {account ? (
                <AccountTag
                    color={account.color}
                    label={account.label}
                    icon={account.icon}
                    aria-label={t("accounts.tag.label", { name: account.name })}
                />
            ) : null}
            <span className="min-w-0 truncate">{text}</span>
            {suffix ? <span className="df-select-note shrink-0">{suffix}</span> : null}
        </>
    );
}

// One account's identity in the add form: what the tag shows, the colours the others take, and whether its editor is unfolded.
export type AddIdentityPart = {
    value: AccountIdentity;
    used: Map<string, string[]>;
    invalid: boolean;
    open: boolean;
    toggle: () => void;
    change: (next: AccountIdentity) => void;
};

export type AddAccountState = {
    agent: AccountAgent;
    list: AccountsList;
    // The agent has no account yet: the add also names the one it already has, its usual folder.
    first: boolean;
    name: string;
    setName: (name: string) => void;
    currentName: string;
    setCurrentName: (name: string) => void;
    // The identity of the new account, and of the usual folder's when the add names it too (FR-ACCT-015).
    identity: AddIdentityPart;
    currentIdentity: AddIdentityPart;
    folder: string;
    shownFolder: string;
    usualFolder: string;
    chooseFolder: () => void;
    ready: boolean;
    busy: boolean;
    error: string;
    submit: () => void;
};

// What the add form holds and does (FR-ACCT-001, FR-ACCT-002): the name, the folder (proposed from the name, or chosen),
// and, for the agent's first extra account, the name of the account it already has. Creating makes the account, then opens
// the agent's own sign-in in a terminal: MoltenTerm never takes a credential. workspaceId names a workspace that takes the
// account once it is signed in.
export function useAddAccount(
    agent: AccountAgent,
    list: AccountsList,
    workspaceId: string,
    onDone: (account: AccountInfo) => void
): AddAccountState {
    const t = useT();
    const first = accountsOf(list, agent.id).length === 0;
    const [name, setName] = useState("");
    const [currentName, setCurrentName] = useState(() => t("accounts.defaultName"));
    const [folder, setFolder] = useState("");
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string>(null);
    const [draft, setDraft] = useState<IdentityDraft>({});
    const [currentDraft, setCurrentDraft] = useState<IdentityDraft>({});
    const [open, setOpen] = useState<"new" | "current">(null);
    const usualFolder = shortFolder(list, agent.defaultfolder);
    const shownFolder = folder || proposedFolder(usualFolder, name) || `${usualFolder}-…`;
    const shown = addFormIdentities({
        list,
        agentId: agent.id,
        first,
        name,
        currentName,
        shownName: name.trim() || t("accounts.add.name"),
        shownCurrentName: currentName.trim() || t("accounts.defaultName"),
        draft,
        currentDraft,
    });
    const identity: AddIdentityPart = {
        value: shown.identity,
        used: shown.used,
        invalid: draft.label != null && !validAccountLabel(draft.label),
        open: open === "new",
        toggle: () => setOpen((o) => (o === "new" ? null : "new")),
        change: (next) => setDraft((d) => applyIdentity(d, shown.identity, next)),
    };
    const currentPart: AddIdentityPart = {
        value: shown.currentIdentity,
        used: shown.currentUsed,
        invalid: first && currentDraft.label != null && !validAccountLabel(currentDraft.label),
        open: open === "current",
        toggle: () => setOpen((o) => (o === "current" ? null : "current")),
        change: (next) => setCurrentDraft((d) => applyIdentity(d, shown.currentIdentity, next)),
    };
    const ready =
        name.trim() !== "" && (!first || currentName.trim() !== "") && !identity.invalid && !currentPart.invalid;
    const chooseFolder = () =>
        fireAndForget(async () => {
            const dir = await chooseMoltentermPath({
                kind: "folder",
                title: t("accounts.add.folderDialog", { agent: agent.name }),
                defaultPath: undefined,
            });
            if (dir) {
                setFolder(dir);
            }
        });
    const submit = () => {
        if (!ready || busy) {
            return;
        }
        setBusy(true);
        setError(null);
        fireAndForget(async () => {
            try {
                const rtn = await AgentAccounts.getInstance().add({
                    agent: agent.id,
                    name: name.trim(),
                    folder: folder || undefined,
                    defaultname: first ? currentName.trim() : undefined,
                    restrict: true,
                    ...requestedIdentity(draft),
                    ...(first ? requestedIdentity(currentDraft, "default") : {}),
                });
                fireAndForget(() => AccountSignIn.getInstance().start(rtn.account, { workspaceId }));
                onDone(rtn.account);
            } catch (e) {
                setError(serverErrorText(e));
            } finally {
                setBusy(false);
            }
        });
    };
    return {
        agent,
        list,
        first,
        name,
        setName,
        currentName,
        setCurrentName,
        identity,
        currentIdentity: currentPart,
        folder,
        shownFolder,
        usualFolder,
        chooseFolder,
        ready,
        busy,
        error,
        submit,
    };
}

// What the add request says of an identity: only what the developer changed, so wavesrv chooses the rest the same way the
// form showed it.
function requestedIdentity(draft: IdentityDraft, prefix: "" | "default" = ""): Partial<AccountAddRequest> {
    const rtn: Record<string, string> = {};
    if (draft.color != null) {
        rtn[`${prefix}color`] = draft.color;
    }
    if (draft.label != null) {
        rtn[`${prefix}label`] = draft.label.trim();
    }
    if (draft.icon != null && draft.icon !== "") {
        rtn[`${prefix}icon`] = draft.icon;
    }
    return rtn;
}

// The line of a name in the add form (FR-ACCT-015): the tag the account will have, proposed from the name and the colours
// already taken, the field, and "Colour and label…", which unfolds the same editor Settings has under a row.
function AddNameLine({
    part,
    name,
    field,
    agentName,
    testid,
}: {
    part: AddIdentityPart;
    name: string;
    field: React.ReactNode;
    agentName: string;
    testid: string;
}) {
    const t = useT();
    const panelId = useId();
    const shownName = name.trim() || t("accounts.add.name");
    const label = part.value.label.trim() || defaultAccountLabel(name);
    return (
        <>
            <div className="mt-acct-addline" data-testid={`${testid}-line`}>
                <AccountTag
                    color={part.value.color}
                    label={label}
                    icon={part.value.icon}
                    size="md"
                    aria-label={t("accounts.tag.label", { name: shownName })}
                />
                {field}
                <MoltenButton
                    variant="link"
                    type="button"
                    className="shrink-0"
                    aria-expanded={part.open}
                    aria-controls={part.open ? panelId : undefined}
                    data-testid={`${testid}-identity`}
                    onClick={part.toggle}
                >
                    {t("accounts.identity.menu")}
                </MoltenButton>
            </div>
            {part.open ? (
                <div
                    className="mt-acct-identity"
                    id={panelId}
                    role="group"
                    aria-label={t("accounts.identity.title", { name: shownName })}
                >
                    <AccountIdentityFields
                        agentName={agentName}
                        name={shownName}
                        value={part.value}
                        used={part.used}
                        labelInvalid={part.invalid}
                        onChange={part.change}
                    />
                </div>
            ) : null}
        </>
    );
}

export function AddAccountFields({ form }: { form: AddAccountState }) {
    const t = useT();
    const nameId = useId();
    const currentId = useId();
    const folderId = useId();
    const { agent } = form;
    return (
        <div className="flex min-w-0 flex-col" data-testid="account-add-form" data-agent={agent.id}>
            {form.first ? (
                <div className="mb-3">
                    <label htmlFor={currentId} className={FormLabelClass}>
                        {t("accounts.add.currentName")}
                    </label>
                    <AddNameLine
                        part={form.currentIdentity}
                        name={form.currentName}
                        agentName={agent.name}
                        testid="account-add-current"
                        field={
                            <TextField
                                id={currentId}
                                fill="sunk"
                                value={form.currentName}
                                maxLength={MaxNameChars}
                                className="min-w-0 flex-1"
                                data-testid="account-add-current"
                                onChange={(e) => form.setCurrentName(e.target.value)}
                            />
                        }
                    />
                    <p className="mt-1 mb-0 text-12 text-muted">
                        {t("accounts.add.currentHint", { folder: form.usualFolder, agent: agent.name })}
                    </p>
                </div>
            ) : null}
            <label htmlFor={nameId} className={FormLabelClass}>
                {t("accounts.add.name")}
            </label>
            <AddNameLine
                part={form.identity}
                name={form.name}
                agentName={agent.name}
                testid="account-add-name"
                field={
                    <TextField
                        id={nameId}
                        fill="sunk"
                        value={form.name}
                        maxLength={MaxNameChars}
                        autoFocus
                        placeholder={t("accounts.add.namePlaceholder")}
                        className="min-w-0 flex-1"
                        data-testid="account-add-name"
                        onChange={(e) => form.setName(e.target.value)}
                    />
                }
            />
            <label htmlFor={folderId} className={FormLabelClass + " mt-3"}>
                {t("accounts.add.folder")}
            </label>
            <div className="flex gap-2">
                <TextField
                    id={folderId}
                    fill="sunk"
                    mono
                    readOnly
                    value={form.shownFolder}
                    className="min-w-0 flex-1"
                    data-testid="account-add-folder"
                />
                <MoltenButton
                    variant="secondary"
                    type="button"
                    className="shrink-0 rounded-4"
                    onClick={form.chooseFolder}
                >
                    {t("accounts.add.folderChange")}
                </MoltenButton>
            </div>
            <p className="mt-1 mb-0 text-12 text-muted">{t("accounts.add.folderHint", { agent: agent.name })}</p>
            {form.error ? (
                <Callout tone="danger" compact className="mt-3" role="alert" data-testid="account-add-error">
                    {form.error}
                </Callout>
            ) : null}
        </div>
    );
}

export function AddAccountActions({ form, onCancel }: { form: AddAccountState; onCancel: () => void }) {
    const t = useT();
    return (
        <>
            <MoltenButton variant="ghost" type="button" className="rounded-4" onClick={onCancel}>
                {t("common.cancel")}
            </MoltenButton>
            <MoltenButton
                variant="primary"
                type="button"
                className="inline-flex items-center gap-1.5 rounded-4"
                disabled={!form.ready || form.busy}
                data-testid="account-add-create"
                onClick={form.submit}
            >
                <LogIn className="h-3.5 w-3.5" aria-hidden />
                {t("accounts.add.create")}
            </MoltenButton>
        </>
    );
}

// The add form inside a block (the workspace sheet, Manage contexts, Settings): flat under a hairline, its buttons under it.
export function InlineAddAccount({
    agent,
    list,
    workspaceId,
    onDone,
    onCancel,
}: {
    agent: AccountAgent;
    list: AccountsList;
    workspaceId?: string;
    onDone: (account: AccountInfo) => void;
    onCancel: () => void;
}) {
    const form = useAddAccount(agent, list, workspaceId, onDone);
    return (
        <form
            className="flex min-w-0 flex-col border-t border-border pt-3.5"
            onSubmit={(e) => {
                e.preventDefault();
                form.submit();
            }}
        >
            <AddAccountFields form={form} />
            <div className="mt-3.5 flex justify-end gap-2">
                <AddAccountActions form={form} onCancel={onCancel} />
            </div>
        </form>
    );
}

// The add form as a dialog, from a menu (the + menu, a pane's header): where no block has room for it.
function AddAccountDialog({ agentId, workspaceId }: { agentId: string; workspaceId?: string }) {
    const t = useT();
    const list = useAgentAccounts({ refresh: true });
    const agent = agentOf(list, agentId);
    if (agent == null) {
        return null;
    }
    return (
        <AddAccountDialogBody
            agent={agent}
            list={list}
            workspaceId={workspaceId}
            title={t("accounts.add.title", { agent: agent.name })}
        />
    );
}

function AddAccountDialogBody({
    agent,
    list,
    workspaceId,
    title,
}: {
    agent: AccountAgent;
    list: AccountsList;
    workspaceId?: string;
    title: string;
}) {
    const form = useAddAccount(agent, list, workspaceId, closeAddAccount);
    return (
        <DialogFrame
            role="account-add"
            title={title}
            widthClass="w-[520px]"
            onEscape={closeAddAccount}
            onBackdrop={closeAddAccount}
            buttons={<AddAccountActions form={form} onCancel={closeAddAccount} />}
        >
            <AddAccountFields form={form} />
        </DialogFrame>
    );
}

// Asked before a terminal where an agent works is reopened on another account: it stops what runs, as closing it would.
function ReopenDialog({
    agentName,
    accountName,
    answer,
}: {
    agentName: string;
    accountName: string;
    answer: (ok: boolean) => void;
}) {
    const t = useT();
    return (
        <DialogFrame
            role="account-reopen"
            title={t("accounts.reopen.title")}
            onEscape={() => answer(false)}
            onBackdrop={() => answer(false)}
            buttons={
                <>
                    <MoltenButton
                        variant="secondary"
                        type="button"
                        className="rounded-4"
                        autoFocus
                        onClick={() => answer(false)}
                    >
                        {t("common.cancel")}
                    </MoltenButton>
                    <MoltenButton
                        variant="destructive"
                        type="button"
                        className="rounded-4"
                        data-testid="account-reopen-confirm"
                        onClick={() => answer(true)}
                    >
                        {t("accounts.reopen.confirm")}
                    </MoltenButton>
                </>
            }
        >
            <p className="m-0">{t("accounts.reopen.body", { agent: agentName, name: accountName })}</p>
        </DialogFrame>
    );
}

// The open dialogs, loaded by the host (agent-accounts-host.tsx) only when one is asked for.
export function AgentAccountsDialogs() {
    const model = AccountsDialogs.getInstance();
    const add = useAtomValue(model.addAtom);
    const reopen = useAtomValue(model.reopenAtom);
    return (
        <>
            {add != null ? (
                <AddAccountDialog key={add.agent} agentId={add.agent} workspaceId={add.workspaceId} />
            ) : null}
            {reopen != null ? (
                <ReopenDialog agentName={reopen.agentName} accountName={reopen.accountName} answer={reopen.answer} />
            ) : null}
        </>
    );
}
