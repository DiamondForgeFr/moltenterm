// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The identity of an account as Settings edits it (FR-ACCT-015, #2906): the colour (one of the palette's eight), the label (1
// to 3 characters) or one of eight icons that replaces it, and a live preview of the tag. The fields are one piece, shown
// in two places: unfolded under an account's row ("Colour and label…", saved with Save, kept on this computer like the
// name) and in the add form, where they follow the name until the developer changes them.

import { fireAndForget } from "@/util/util";
import { useId, useState } from "react";
import { useT } from "../i18n/i18n";
import { serverErrorText } from "../i18n/server-text";
import { AccountColors, AccountIconNames } from "../suite/account-palette";
import { accountIconGlyph, AccountNamed, AccountSwatch, AccountTag } from "../suite/account-tag";
import { MoltenButton } from "../suite/button";
import { TextField } from "../suite/fields";
import { GroupHeader } from "../suite/group-header";
import {
    AccountIdentity,
    defaultAccountLabel,
    identityOf,
    MaxLabelChars,
    usedAccountColors,
    validAccountLabel,
} from "./agent-accounts-identity-model";
import { AccountInfo, AccountsList } from "./agent-accounts-model";
import { AgentAccounts } from "./agent-accounts-store";
import "./agent-accounts.css";

// The two or three names of the other accounts that use a colour, for a tip.
function namesText(names: string[]): string {
    return names.join(", ");
}

// The key that follows a radio's, in the order of the group, wrapping round.
function stepped(keys: readonly string[], current: string, key: string): string {
    const at = keys.indexOf(current);
    if (key === "ArrowRight" || key === "ArrowDown") {
        return keys[(at + 1) % keys.length];
    }
    if (key === "ArrowLeft" || key === "ArrowUp") {
        return keys[(at - 1 + keys.length) % keys.length];
    }
    return null;
}

function moveRadioFocus(group: HTMLElement, index: number): void {
    group.querySelectorAll<HTMLElement>("button")[index]?.focus();
}

export function AccountIdentityFields({
    agentName,
    name,
    value,
    used,
    onChange,
    labelInvalid,
}: {
    agentName: string;
    // The account's name as typed or saved: it names the tag and gives the default label of an empty preview.
    name: string;
    value: AccountIdentity;
    // The colours the agent's other accounts use, each with the names of the accounts that carry it.
    used: Map<string, string[]>;
    onChange: (next: AccountIdentity) => void;
    labelInvalid: boolean;
}) {
    const t = useT();
    const labelId = useId();
    const errorId = useId();
    const takenNames = [...new Set([...used.values()].flat())];
    const allTaken = AccountColors.every((key) => used.has(key));
    const previewLabel = value.label.trim() || defaultAccountLabel(name);
    const tagName = t("accounts.tag.label", { name });
    return (
        <>
            <div className="mt-acct-idrow">
                <span className="mt-acct-idk">{t("accounts.identity.colour")}</span>
                <span className="mt-acct-idv">
                    <span
                        className="mt-acct-swatches"
                        role="radiogroup"
                        aria-label={t("accounts.identity.colour")}
                        onKeyDown={(e) => {
                            const next = stepped(AccountColors, value.color, e.key);
                            if (next == null) {
                                return;
                            }
                            e.preventDefault();
                            onChange({ ...value, color: next });
                            moveRadioFocus(
                                e.currentTarget,
                                AccountColors.indexOf(next as (typeof AccountColors)[number])
                            );
                        }}
                    >
                        {AccountColors.map((key) => {
                            const by = used.get(key);
                            return (
                                <AccountSwatch
                                    key={key}
                                    color={key}
                                    checked={value.color === key}
                                    used={by != null}
                                    tabIndex={value.color === key ? 0 : -1}
                                    aria-label={t("accounts.identity.swatch", { number: key })}
                                    data-tip={by ? t("accounts.identity.usedBy", { names: namesText(by) }) : undefined}
                                    data-testid={`account-swatch-${key}`}
                                    onClick={() => onChange({ ...value, color: key })}
                                />
                            );
                        })}
                    </span>
                    {allTaken ? (
                        <span className="mt-acct-idnote" data-testid="account-colours-shared">
                            {t("accounts.identity.shared", {
                                agent: agentName,
                                name,
                                other: namesText(used.get(value.color) ?? takenNames),
                            })}
                        </span>
                    ) : takenNames.length > 0 ? (
                        <span className="mt-acct-idnote">
                            {t("accounts.identity.usedNote", { names: namesText(takenNames) })}
                        </span>
                    ) : null}
                </span>
            </div>
            <div className="mt-acct-idrow">
                <label className="mt-acct-idk" htmlFor={labelId}>
                    {t("accounts.identity.label")}
                </label>
                <span className="mt-acct-idv">
                    <TextField
                        id={labelId}
                        fill="sunk"
                        value={value.label}
                        maxLength={MaxLabelChars}
                        className="mt-acct-labelfield"
                        aria-label={t("accounts.identity.labelAria")}
                        aria-invalid={labelInvalid ? true : undefined}
                        aria-describedby={labelInvalid ? errorId : undefined}
                        data-testid="account-label"
                        onChange={(e) => onChange({ ...value, label: e.target.value })}
                    />
                    {labelInvalid ? (
                        <span className="mt-acct-err" id={errorId} role="alert" data-testid="account-label-error">
                            {t("accounts.identity.labelError")}
                        </span>
                    ) : null}
                    <span className="mt-acct-idnote">{t("accounts.identity.orIcon")}</span>
                    <span className="mt-acct-iconpick" role="group" aria-label={t("accounts.identity.icon")}>
                        {AccountIconNames.map((icon) => {
                            const Glyph = accountIconGlyph(icon);
                            const checked = value.icon === icon;
                            const text = t(`accounts.icon.${icon}`);
                            return (
                                <MoltenButton
                                    key={icon}
                                    variant="icon"
                                    size="sm"
                                    type="button"
                                    aria-pressed={checked}
                                    aria-label={text}
                                    data-tip={text}
                                    data-testid={`account-icon-${icon}`}
                                    className={checked ? "mt-selected" : undefined}
                                    onClick={() => onChange({ ...value, icon: checked ? "" : icon })}
                                >
                                    <Glyph aria-hidden />
                                </MoltenButton>
                            );
                        })}
                    </span>
                </span>
            </div>
            <div className="mt-acct-idrow">
                <span className="mt-acct-idk">{t("accounts.identity.preview")}</span>
                <span className="mt-acct-idv" data-testid="account-identity-preview">
                    <AccountTag
                        color={value.color}
                        label={previewLabel}
                        icon={value.icon}
                        size="md"
                        aria-label={tagName}
                    />
                    <span className="mt-acct-idnote">{t("accounts.identity.previewAgent", { agent: agentName })}</span>
                    <AccountNamed
                        name={name}
                        color={value.color}
                        label={previewLabel}
                        icon={value.icon}
                        aria-label={tagName}
                        className="mt-acct-preview-named"
                    />
                </span>
            </div>
        </>
    );
}

// "Colour and label…" of an account, unfolded under its row (FR-ACCT-015): the fields, then Save and Cancel. Save applies it
// on every open surface at once, since the list is read again after the write; Cancel folds it back with nothing changed.
export function AccountIdentityEditor({
    list,
    account,
    onDone,
}: {
    list: AccountsList;
    account: AccountInfo;
    onDone: () => void;
}) {
    const t = useT();
    const [value, setValue] = useState<AccountIdentity>(() => identityOf(account));
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string>(null);
    const used = usedAccountColors(list, account.agent, account.id);
    const valid = validAccountLabel(value.label);
    const title = t("accounts.identity.title", { name: account.name });
    const save = () => {
        if (!valid || busy) {
            return;
        }
        setBusy(true);
        setError(null);
        fireAndForget(async () => {
            try {
                await AgentAccounts.getInstance().setIdentity({
                    id: account.id,
                    color: value.color,
                    label: value.label.trim(),
                    icon: value.icon,
                });
                onDone();
            } catch (e) {
                setError(serverErrorText(e));
                setBusy(false);
            }
        });
    };
    return (
        <div
            className="mt-acct-identity"
            role="group"
            aria-label={title}
            data-testid="account-identity"
            data-account={account.id}
            data-invalid={valid ? undefined : ""}
            onKeyDown={(e) => {
                if (e.key === "Escape") {
                    e.preventDefault();
                    e.stopPropagation();
                    onDone();
                } else if (e.key === "Enter" && (e.target as HTMLElement).tagName === "INPUT") {
                    e.preventDefault();
                    save();
                }
            }}
        >
            <GroupHeader form="label" title={title} />
            <AccountIdentityFields
                agentName={account.agentname}
                name={account.name}
                value={value}
                used={used}
                labelInvalid={!valid}
                onChange={setValue}
            />
            {error ? (
                <span className="mt-acct-err" role="alert">
                    {error}
                </span>
            ) : null}
            <div className="mt-acct-identity-acts">
                <span className="mt-acct-idnote mt-acct-identity-kept">{t("accounts.identity.kept")}</span>
                <MoltenButton
                    variant="secondary"
                    size="sm"
                    type="button"
                    data-testid="account-identity-cancel"
                    onClick={onDone}
                >
                    {t("common.cancel")}
                </MoltenButton>
                <MoltenButton
                    variant="primary"
                    size="sm"
                    type="button"
                    disabled={!valid || busy}
                    data-testid="account-identity-save"
                    onClick={save}
                >
                    {t("common.save")}
                </MoltenButton>
            </div>
        </div>
    );
}
