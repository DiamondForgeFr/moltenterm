// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Settings > Secrets (#534): the secrets of the system's secret store, in the settings' own language, on the calls
// of Wave's settings model (WaveConfigViewModel: list, show, save, delete, add). A value is never shown until the
// user asks for it, nothing here logs a value, and without a proper secret store nothing is offered.

import type { WaveConfigViewModel } from "@/app/view/waveconfig/waveconfig-model";
import { cn, fireAndForget } from "@/util/util";
import { useAtomValue, useSetAtom } from "jotai";
import { useEffect, useMemo, useState } from "react";
import { useT } from "../i18n/i18n";
import { MoltenButton } from "../suite/button";
import { TextArea, TextField } from "../suite/fields";
import { DominoLoader } from "../suite/suite";
import { suiteIcon } from "../suite/suite-icons";
import { PageCard, PageRowClass } from "./settings-page";

function Notice({ text, tone }: { text: string; tone: "error" | "warning" }) {
    return (
        <div
            role="alert"
            className={cn(
                "flex items-center gap-2 rounded-4 border px-3 py-2 text-12",
                tone === "error" ? "border-error/40 text-danger" : "border-warning/40 text-warning"
            )}
        >
            <i
                className={cn(
                    "fa fa-solid text-icon-14",
                    tone === "error" ? "fa-circle-exclamation" : "fa-triangle-exclamation"
                )}
                aria-hidden
            />
            <span>{text}</span>
        </div>
    );
}

function AddSecret({ model, busy }: { model: WaveConfigViewModel; busy: boolean }) {
    const t = useT();
    const name = useAtomValue(model.newSecretNameAtom);
    const value = useAtomValue(model.newSecretValueAtom);
    const setName = useSetAtom(model.newSecretNameAtom);
    const setValue = useSetAtom(model.newSecretValueAtom);
    const canAdd = useAtomValue(model.secretCanAddAtom);
    return (
        <PageCard
            title={t("settings.secrets.new.title")}
            icon={suiteIcon("secrets")}
            hint={t("settings.secrets.new.hint")}
            scope="app"
        >
            <div
                className="flex flex-col gap-3 px-5 py-3"
                onKeyDown={(event) => {
                    if (event.key === "Escape") model.cancelAddingSecret();
                }}
            >
                <label className="flex flex-col gap-1 text-12 text-secondary">
                    {t("settings.secrets.name")}
                    <TextField
                        autoFocus
                        mono
                        value={name}
                        spellCheck={false}
                        disabled={busy}
                        placeholder="GITHUB_TOKEN"
                        onChange={(e) => setName(e.target.value)}
                        data-testid="secret-new-name"
                    />
                </label>
                <label className="flex flex-col gap-1 text-12 text-secondary">
                    {t("settings.secrets.value")}
                    <TextArea
                        mono
                        value={value}
                        spellCheck={false}
                        disabled={busy}
                        onChange={(e) => setValue(e.target.value)}
                        className="min-h-[96px] w-full"
                    />
                </label>
                <div className="flex justify-end gap-2">
                    <MoltenButton
                        type="button"
                        variant="secondary"
                        className="rounded-4"
                        onClick={() => model.cancelAddingSecret()}
                    >
                        {t("common.cancel")}
                    </MoltenButton>
                    <MoltenButton
                        type="button"
                        variant="primary"
                        disabled={!canAdd}
                        className="rounded-4 font-medium"
                        onClick={() => fireAndForget(() => model.addNewSecret())}
                    >
                        {t("settings.secrets.new.add")}
                    </MoltenButton>
                </div>
            </div>
        </PageCard>
    );
}

function SecretDetail({ model, name, busy }: { model: WaveConfigViewModel; name: string; busy: boolean }) {
    const t = useT();
    const value = useAtomValue(model.secretValueAtom);
    const shown = useAtomValue(model.secretShownAtom);
    const edited = useAtomValue(model.secretEditedAtom);
    const canSave = useAtomValue(model.secretCanSaveAtom);
    const [confirmDelete, setConfirmDelete] = useState(false);
    return (
        <PageCard
            title={name}
            titleCase="as-is"
            icon={suiteIcon("secrets")}
            hint={t("settings.secrets.detail.hint")}
            scope="app"
        >
            <div
                className="flex flex-col gap-3 px-5 py-3"
                onKeyDown={(event) => {
                    if (event.key === "Escape") model.closeSecretView();
                }}
            >
                <TextArea
                    ref={(ref) => {
                        model.secretValueRef = ref;
                    }}
                    mono
                    value={value}
                    spellCheck={false}
                    disabled={busy}
                    placeholder={shown ? "" : t("settings.secrets.detail.placeholder")}
                    onChange={(e) => model.editSecretValue(e.target.value)}
                    className="min-h-[96px] w-full"
                    data-testid="secret-value"
                />
                {!shown ? (
                    <div className="flex items-center gap-2 text-12 text-muted">
                        <i className="fa fa-solid fa-eye-slash text-11" aria-hidden />
                        {t("settings.secrets.detail.hidden")}
                        <MoltenButton
                            type="button"
                            variant="link"
                            tone="accent"
                            disabled={busy || edited}
                            onClick={() => fireAndForget(() => model.showSecret())}
                        >
                            {t("settings.secrets.detail.show")}
                        </MoltenButton>
                    </div>
                ) : null}
                <div className="flex items-center gap-2">
                    {confirmDelete ? (
                        <>
                            <MoltenButton
                                type="button"
                                variant="destructive"
                                disabled={busy}
                                className="rounded-4 font-medium"
                                onClick={() => fireAndForget(() => model.deleteSecret())}
                            >
                                {t("settings.secrets.detail.deleteName", { name })}
                            </MoltenButton>
                            <MoltenButton
                                type="button"
                                variant="secondary"
                                className="rounded-4"
                                onClick={() => setConfirmDelete(false)}
                            >
                                {t("settings.secrets.detail.keep")}
                            </MoltenButton>
                        </>
                    ) : (
                        <MoltenButton
                            type="button"
                            variant="ghost"
                            size="sm"
                            disabled={busy}
                            className="py-1.5 text-12 text-danger"
                            onClick={() => setConfirmDelete(true)}
                        >
                            <i className="fa fa-solid fa-trash mr-1.5 text-11" aria-hidden />
                            {t("settings.secrets.detail.delete")}
                        </MoltenButton>
                    )}
                    <span className="flex-1" />
                    <MoltenButton
                        type="button"
                        variant="secondary"
                        className="rounded-4"
                        onClick={() => model.closeSecretView()}
                    >
                        {t("common.cancel")}
                    </MoltenButton>
                    <MoltenButton
                        type="button"
                        variant="primary"
                        disabled={!canSave}
                        className="rounded-4 font-medium"
                        onClick={() => fireAndForget(() => model.saveSecret())}
                    >
                        {t("common.save")}
                    </MoltenButton>
                </div>
            </div>
        </PageCard>
    );
}

export function SecretsSection({ model }: { model: WaveConfigViewModel }) {
    const t = useT();
    const names = useAtomValue(model.secretNamesAtom);
    const selected = useAtomValue(model.selectedSecretAtom);
    const busy = useAtomValue(model.secretOperationBusyAtom);
    const loading = useAtomValue(model.secretsLoadingAtom);
    const namesReady = useAtomValue(model.secretNamesReadyAtom);
    const error = useAtomValue(model.secretErrorAtom);
    const backendError = useAtomValue(model.storageBackendErrorAtom);
    const adding = useAtomValue(model.isAddingNewAtom);
    const sorted = useMemo(() => [...names].sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase())), [names]);

    useEffect(() => {
        fireAndForget(() => model.checkStorageBackend());
        fireAndForget(() => model.refreshSecrets());
        return () => model.closeSecretView();
    }, [model]);

    if (backendError) {
        return (
            <div className="pt-6">
                <Notice text={backendError} tone="warning" />
            </div>
        );
    }
    return (
        <div className="flex flex-col" data-testid="settings-secrets">
            {error ? (
                <div className="pt-4">
                    <Notice text={error} tone="error" />
                </div>
            ) : null}
            {adding ? <AddSecret model={model} busy={busy} /> : null}
            {selected ? <SecretDetail key={selected} model={model} name={selected} busy={busy} /> : null}
            <PageCard
                title={t("settings.secrets.stored")}
                hint={sorted.length === 0 ? null : `${sorted.length}`}
                label={t("settings.secrets.stored")}
                icon={suiteIcon("secrets")}
                scope="app"
                footer={
                    !adding ? (
                        <MoltenButton
                            type="button"
                            variant="primary"
                            disabled={!namesReady || loading}
                            className="rounded-4 font-medium"
                            onClick={() => model.startAddingSecret()}
                            data-testid="secret-add"
                        >
                            <i className="fa fa-solid fa-plus mr-1.5 text-11" aria-hidden />
                            {t("settings.secrets.addOne")}
                        </MoltenButton>
                    ) : null
                }
            >
                {sorted.length === 0 ? (
                    <div className="flex items-center gap-3 px-5 py-4 text-12 text-muted">
                        {loading ? <DominoLoader /> : <i className="fa fa-solid fa-key text-icon-14" aria-hidden />}
                        {loading ? t("settings.secrets.loading") : t("settings.secrets.none")}
                    </div>
                ) : (
                    sorted.map((name) => (
                        <div key={name} className={cn(PageRowClass, name === selected && "bg-surface-2")}>
                            <i className="fa fa-solid fa-key text-11 text-muted" aria-hidden />
                            <span className="min-w-0 flex-1 truncate font-mono text-12 text-primary">{name}</span>
                            <MoltenButton
                                type="button"
                                variant="ghost"
                                size="sm"
                                className="py-1 text-12"
                                onClick={() => fireAndForget(() => model.viewSecret(name))}
                            >
                                {t("settings.secrets.edit")}
                            </MoltenButton>
                        </div>
                    ))
                )}
            </PageCard>
        </div>
    );
}
